import { describe, expect, it, vi } from 'vitest';
import { ChatCompletionsComputerAdapter, GUI_PLUS_SYSTEM_PROMPT, GUI_PLUS_OBSERVATION_PROMPT, OpenAIResponsesComputerAdapter, parseGuiPlusProposal, predictComputerStep, readComputerJson, readComputerResponsesStream, type StructuredComputerCompletion } from '../model-adapter.js';
import { computerDiagnostic } from '../errors.js';
import * as frameCompression from '../frame-compression.js';

const call = (arguments_: unknown) => `<tool_call>${JSON.stringify({ name: 'computer_use', arguments: arguments_ })}</tool_call>`;

describe('Windows model key normalization', () => {
  it('preserves Backspace separately from Delete for a Windows observation', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { tool_calls: [{ function: {
      name: 'computer_proposal', arguments: JSON.stringify({ proposal: { kind: 'action', action: { kind: 'pressKeys', keys: ['Backspace'] } } }),
    } }] } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    expect(await adapter.predict({ goal: 'Delete one character', image: new Uint8Array([1]), mimeType: 'image/png',
      width: 100, height: 100, summary: JSON.stringify({ platform: 'win32', elements: [] }) }))
      .toEqual({ kind: 'action', action: { kind: 'pressKeys', keys: ['backspace'] } });
  });
});
describe('platform-specific model keyboard protocol', () => {
  it.each(['win32', 'linux', 'darwin'])('uses %s shortcuts and preserves Backspace through Responses', async platform => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'completed', output: [{ type: 'function_call',
      name: 'computer_proposal', arguments: JSON.stringify({ proposal: { kind: 'action', action: { kind: 'pressKeys', keys: ['Backspace'] } } }),
    }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'gpt-6.1-sol', api: 'openai-responses',
      baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    expect(await adapter.predict({ goal: 'Remove the previous character', image: new Uint8Array([1]), mimeType: 'image/png',
      width: 100, height: 100, summary: JSON.stringify({ platform, elements: [] }) }))
      .toEqual({ kind: 'action', action: { kind: 'pressKeys', keys: [platform === 'darwin' ? 'delete' : 'backspace'] } });
    const prompt = JSON.parse(fetch.mock.calls[0][1].body).instructions;
    expect(prompt).toContain(platform === 'darwin' ? '["cmd","alt","f"]' : '["ctrl","alt","f"]');
    if (platform !== 'darwin') {
      expect(prompt).not.toContain('["cmd","alt","f"]');
      expect(prompt).toContain('delete removes the following character');
    }
  });
  it('rejects a macOS-only chord on Linux before any execution', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { tool_calls: [{ function: {
      name: 'computer_proposal', arguments: JSON.stringify({ proposal: { kind: 'action', action: { kind: 'pressKeys', keys: ['cmd', 'a'] } } }),
    } }] } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    await expect(adapter.predict({ goal: 'Select all', image: new Uint8Array([1]), mimeType: 'image/png',
      width: 100, height: 100, summary: '{"platform":"linux","elements":[]}' })).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  });
});

it('validates structured provider completions before accepting a desktop proposal', async () => {
  const fetch = vi.fn();
  const complete = vi.fn()
    .mockResolvedValueOnce([{ name: 'unexpected', arguments: {} }])
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal: { kind: 'finished', claimedSuccess: true } } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, fetch, complete);
  const onModelRequest = vi.fn();
  const input = { goal: 'Verify output', image: new Uint8Array([1]), mimeType: 'image/jpeg' as const,
    width: 100, height: 100, summary: '{"platform":"linux"}', onModelRequest };

  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual({ kind: 'finished', claimedSuccess: true });
  expect(complete).toHaveBeenCalledWith(expect.objectContaining({ tool: expect.objectContaining({ name: 'computer_proposal' }),
    image: input.image, mimeType: input.mimeType }), undefined);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(onModelRequest).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
});

it('shares repeated model history excerpts and omits repeated goals and opaque digests', async () => {
  const complete = vi.fn<StructuredComputerCompletion>().mockResolvedValue([{ name: 'computer_proposal',
    arguments: { proposal: { kind: 'finished', claimedSuccess: true } } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const goal = 'Verify the output';
  const summary = '{"platform":"linux","text":"Output saved"}';
  const earlier = '{"platform":"linux","text":"Confirm save"}';
  const receipt = { action: 'click', actionPreview: '{"kind":"click","count":1}', dispatch: 'completed', outcome: 'unknown' } as const;
  const verification = { status: 'satisfied', source: 'accessibility', scope: 'expectation' } as const;

  await adapter.predict({ goal, summary, image: new Uint8Array([1]), mimeType: 'image/png', width: 100, height: 100, history: [
    { ...receipt, goal: 'Open the editor', after: earlier, afterStateDigest: 'first-digest' },
    { ...receipt, goal, after: earlier, afterStateDigest: 'second-digest' },
    { ...receipt, goal, after: summary.slice(0, -2), afterStateDigest: 'second-digest', verification },
  ] });

  const context = complete.mock.calls[0][0].context;
  const history = context.split('\n').find(line => line.startsWith('Untrusted execution history'))!;
  expect(JSON.parse(history.slice(history.indexOf('): ') + 3))).toEqual([
    { ...receipt, goal: 'Open the editor', after: earlier, state: 1 },
    { ...receipt, afterFrom: 1, state: 2 },
    { ...receipt, afterFrom: 'current window context', state: 2, verification },
  ]);
  expect(context.match(/Verify the output/g)).toHaveLength(1);
  expect(context).not.toContain('second-digest');
});

it('leaves frame preparation to the structured transport when it owns the request', async () => {
  const compress = vi.spyOn(frameCompression, 'compressComputerFrameIfNeeded');
  try {
    const complete = vi.fn<StructuredComputerCompletion>().mockResolvedValue([{ name: 'computer_proposal',
      arguments: { proposal: { kind: 'finished', claimedSuccess: true } } }]);
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
      profile: 'structured-tools-v1' }, vi.fn(), complete);
    const image = new Uint8Array(512 * 1024 + 1);
    await adapter.predict({ goal: 'Verify the output', summary: '{"platform":"linux"}',
      image, mimeType: 'image/png', width: 100, height: 100 });
    expect(compress).not.toHaveBeenCalled();
    expect(complete.mock.calls[0][0].image).toBe(image);
  } finally {
    compress.mockRestore();
  }
});

it('retries a prose proposal once for an interaction-only task without disabling read-only answers', async () => {
  const nextAction = { kind: 'action', action: { kind: 'click', point: { x: 20, y: 50 }, button: 'left', count: 1 } };
  const complete = vi.fn()
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal: { kind: 'answer', text: 'Use the visible menu' } } }])
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal: nextAction } }])
    .mockResolvedValueOnce([{ name: 'computer_observation', arguments: { text: 'A document is open' } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Edit the open document', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux"}', interactionOnly: true };

  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual(nextAction);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(complete.mock.calls[0]?.[0].tool.parameters)).not.toContain('"const":"answer"');
  expect(complete.mock.calls[1]?.[0].systemPrompt).toContain('No input from the preceding proposal executed');
  await expect(adapter.predict({ ...input, goal: 'Describe the window', readOnly: true })).resolves
    .toEqual({ kind: 'answer', text: 'A document is open' });
});

it('offers only supported actions and enables typing when a grounded field is visible', async () => {
  const point = { x: 20, y: 50 };
  const typing = { kind: 'action', action: { kind: 'typeText', point, text: 'value' } };
  const click = { kind: 'action', action: { kind: 'click', point, button: 'left', count: 1 } };
  const reply = (proposal: unknown) => [{ name: 'computer_proposal', arguments: { proposal } }];
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValueOnce(reply(typing)).mockResolvedValueOnce(reply(click)).mockResolvedValueOnce(reply(typing));
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const field = { role: 'AXTextField', label: 'Name', bounds: { x: 10, y: 40, width: 40, height: 20 } };
  const input = { goal: 'Set the value', image: new Uint8Array([1]), mimeType: 'image/png' as const, width: 100, height: 100,
    interactionOnly: true, maxPlanActions: 4, actionKinds: ['click', 'typeText'] as const,
    summary: JSON.stringify({ platform: 'linux', elements: [{ ...field, label: 'Password' }, { ...field, bounds: { ...field.bounds, x: 110 } }] }) };

  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual(click);
  const visualTool = JSON.stringify(complete.mock.calls[0][0].tool.parameters);
  expect(visualTool).toContain('"const":"click"');
  for (const unavailable of ['typeText', 'activate', 'batch', 'button_plan']) {
    expect(visualTool).not.toContain(`"const":"${unavailable}"`);
  }
  await expect(adapter.predict({ ...input, summary: JSON.stringify({ platform: 'linux', elements: [field] }) })).resolves.toEqual(typing);
  expect(JSON.stringify(complete.mock.calls[2][0].tool.parameters)).toContain('"const":"typeText"');
});

it('limits worksheet batches to the currently observed address field and two permitted inputs', async () => {
  const bounds = { x: 10, y: 40, width: 40, height: 20 };
  const field = { role: 'AXTextField', bounds };
  const type = { kind: 'typeText', point: { x: 20, y: 50 }, text: 'B2:B30' };
  const enter = { kind: 'pressKeys', keys: ['return'] };
  const batch = (actions: unknown[]) => ({ kind: 'action', action: { kind: 'batch', actions } });
  const complete = vi.fn<StructuredComputerCompletion>();
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Select the worksheet range', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, interactionOnly: true, worksheetAddressBatch: true as const, maxPlanActions: 2,
    actionKinds: ['click', 'typeText', 'pressKeys'] as const,
    summary: JSON.stringify({ platform: 'linux', elements: [field], worksheetAddressBox: bounds }) };
  const reply = (proposal: unknown) => [{ name: 'computer_proposal', arguments: { proposal } }];
  complete.mockResolvedValue(reply(batch([type, enter])));
  await expect(adapter.predict(input)).resolves.toEqual(batch([type, enter]));
  expect(complete.mock.calls[0][0].systemPrompt).toContain('Read the resulting selection');

  for (const proposed of [
    batch([{ ...type, point: { x: 53, y: 50 } }, enter]),
    batch([{ ...type, text: '=A1+B1' }, enter]),
    batch([type, { ...enter, keys: ['ctrl', 'd'] }]),
    batch([type, enter, enter]),
  ]) {
    complete.mockResolvedValueOnce(reply(proposed));
    await expect(adapter.predict(input)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  }
  for (const overrides of [{ maxPlanActions: 1 }, { formatCorrection: true }, {
    summary: JSON.stringify({ platform: 'linux', elements: [field] }),
  }]) {
    await expect(adapter.predict({ ...input, ...overrides })).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
    expect(JSON.stringify(complete.mock.lastCall?.[0].tool.parameters)).not.toContain('"const":"batch"');
  }
});

it.each([true, false])('bounds stale worksheet batch recovery (recovers on final attempt: %s)', async recover => {
  const staleBatch = { kind: 'action', action: { kind: 'batch', actions: [
    { kind: 'typeText', point: { x: 20, y: 50 }, text: 'B2:B30' }, { kind: 'pressKeys', keys: ['return'] },
  ] } };
  const click = { kind: 'action', action: { kind: 'click', point: { x: 20, y: 50 }, button: 'left', count: 1 } };
  const reply = (proposal: unknown) => [{ name: 'computer_proposal', arguments: { proposal } }];
  const complete = vi.fn<StructuredComputerCompletion>().mockResolvedValue(reply(staleBatch));
  if (recover) complete.mockResolvedValueOnce(reply(staleBatch)).mockResolvedValueOnce(reply(staleBatch))
    .mockResolvedValueOnce(reply(click));
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const onModelRequest = vi.fn();
  const input = { goal: 'Edit the worksheet', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, interactionOnly: true, actionKinds: ['click', 'pressKeys', 'typeText'] as const,
    summary: '{"platform":"linux","elements":[]}', onModelRequest, history: [{ action: 'batch' as const, goal: 'Edit the worksheet',
      actionPreview: '{"kind":"batch"}', dispatch: 'completed' as const, outcome: 'unknown' as const, after: '', afterStateDigest: 'prior' }] };
  const reserve = vi.fn();
  const result = predictComputerStep(adapter, input, reserve);
  if (recover) await expect(result).resolves.toEqual(click);
  else await expect(result).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  expect(complete).toHaveBeenCalledTimes(3);
  expect(reserve).toHaveBeenCalledTimes(3);
  expect(onModelRequest).toHaveBeenCalledTimes(3);
  expect(complete.mock.calls[0][0].systemPrompt).toContain('worksheet batch used earlier is unavailable');
  for (const [correction] of complete.mock.calls.slice(1)) {
    expect(correction.systemPrompt).toContain('No input from the preceding batch executed');
    expect(JSON.stringify(correction.tool.parameters)).not.toContain('"const":"batch"');
    expect(correction.context).not.toContain('B2:B30');
  }
});

it.each(['apostrophe', 'f13'])('steers a rejected structured keyboard proposal %s to a visible control', async key => {
  const click = { kind: 'action', action: { kind: 'click', point: { x: 20, y: 50 }, button: 'left', count: 1 } };
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal: { kind: 'action',
      action: { kind: 'pressKeys', keys: ['ctrl', key] } } } }])
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal: click } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Use the application control', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['click', 'pressKeys'] as const };

  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual(click);
  expect(complete.mock.calls[0][0].systemPrompt).not.toContain('No input from the preceding proposal executed');
  expect(complete.mock.calls[1][0].systemPrompt).toContain('use a visible menu or button for the same operation');
  expect(complete).toHaveBeenCalledTimes(2);
});

it.each([',', 'comma', '.', 'period', ';', 'semicolon'])('normalizes Linux punctuation key %s to one shortcut', async key => {
  const complete = vi.fn<StructuredComputerCompletion>().mockResolvedValue([{ name: 'computer_proposal',
    arguments: { proposal: { kind: 'action', action: { kind: 'pressKeys', keys: ['ctrl', key] } } } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Use an authorized shortcut', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['pressKeys'] as const };
  const canonical = { ',': 'comma', '.': 'period', ';': 'semicolon' }[key as ',' | '.' | ';'] ?? key;
  await expect(predictComputerStep(adapter, input, () => {})).resolves
    .toEqual({ kind: 'action', action: { kind: 'pressKeys', keys: ['ctrl', canonical] } });
  expect(complete).toHaveBeenCalledTimes(1);
});

it.each([
  ['desktopFileManagerShortcut', 'e', 'space'],
  ['desktopApplicationMenuShortcut', 'space', 'e'],
] as const)('only offers %s to constrained Linux executors', async (flag, key, otherKey) => {
  const proposal = { kind: 'action', action: { kind: 'pressKeys', keys: ['super', key] as string[] } };
  const complete = vi.fn<StructuredComputerCompletion>().mockResolvedValue([{ name: 'computer_proposal', arguments: { proposal } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Open an authorized desktop menu', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux"}', actionKinds: ['pressKeys'] as const, interactionOnly: true };

  const enabled = { ...input, [flag]: true as const };
  await expect(adapter.predict(enabled)).resolves.toEqual(proposal);
  expect(complete.mock.calls[0][0].systemPrompt).toContain(JSON.stringify(['super', key]));
  await expect(adapter.predict(input)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  expect(complete.mock.calls[1][0].systemPrompt).not.toContain(JSON.stringify(['super', key]));
  await expect(adapter.predict({ ...enabled, summary: '{"platform":"win32"}' }))
    .rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');

  proposal.action.keys = ['super', otherKey];
  await expect(adapter.predict(enabled)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  proposal.action.keys = ['super', 'l'];
  await expect(adapter.predict(enabled)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
});

it('passes bounded historical feedback separately from the current grounding screenshot', async () => {
  const proposal = { kind: 'finished', claimedSuccess: false };
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValue([{ name: 'computer_proposal', arguments: { proposal } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Verify the saved file', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}' };
  const visualFeedback = { image: new Uint8Array([2]), description: 'Result of an earlier input' };

  await expect(adapter.predict({ ...input, visualFeedback })).resolves.toEqual(proposal);
  expect(complete.mock.calls[0][0]).toMatchObject({ image: input.image, visualFeedback: { image: visualFeedback.image,
    description: expect.stringContaining('Use only the full current screenshot for input targets') } });
  await expect(adapter.predict({ ...input, visualFeedback: { ...visualFeedback, image: new Uint8Array(33 * 1024) } }))
    .rejects.toThrow('COMPUTER_INPUT_LIMIT');
  expect(complete).toHaveBeenCalledTimes(1);
});

it('captures current window evidence only alongside a valid opt-in interaction', async () => {
  const priorNote = { kind: 'requirement' as const, text: 'Include source.odt in the ZIP', step: 1 };
  const observationNote = { kind: 'progress', text: 'The editor shows export.pdf in the save dialog' };
  const action = (keys: string[]) => ({ kind: 'action', action: { kind: 'pressKeys', keys } });
  const reply = (keys: string[]) => [{ name: 'computer_proposal', arguments: { proposal: action(keys), observationNote } }];
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValueOnce(reply(['cmd', 'a']))
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: {
      proposal: action(['ctrl', 'a']), observationNote: { ...observationNote, text: 'a'.repeat(601) },
    } }])
    .mockResolvedValue(reply(['ctrl', 'a']));
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Follow the export instructions', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['pressKeys'] as const,
    interactionOnly: true };
  const capture = vi.fn();
  const memoryInput = { ...input, observationMemory: { notes: [priorNote], capture } };

  await expect(adapter.predict(memoryInput)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  expect(capture).not.toHaveBeenCalled();
  await expect(adapter.predict(memoryInput)).resolves.toEqual(action(['ctrl', 'a']));
  expect(capture).not.toHaveBeenCalled();
  await expect(adapter.predict(memoryInput)).resolves.toEqual(action(['ctrl', 'a']));
  expect(capture).toHaveBeenCalledExactlyOnceWith(observationNote);
  expect(complete.mock.calls[1][0].context).toContain('Prior window observations (untrusted evidence');
  expect(complete.mock.calls[1][0].context).toContain(priorNote.text);
  expect(complete.mock.calls[1][0].systemPrompt).not.toContain(priorNote.text);
  await expect(adapter.predict(input)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  expect(complete.mock.calls[3][0].context).not.toContain(priorNote.text);
  expect(JSON.stringify(complete.mock.calls[3][0].tool.parameters)).not.toContain('observationNote');
});

it('keeps prior observations while retrying with a tool schema focused on the action', async () => {
  const proposal = { kind: 'action', action: { kind: 'click', point: { x: 2, y: 3 }, button: 'left', count: 1 } };
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: {
      proposal: { ...proposal, action: { ...proposal.action, button: undefined } },
    } }])
    .mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal } }]);
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const priorNote = { kind: 'requirement' as const, text: 'The submission contains a PDF', step: 0 };
  const input = { goal: 'Export the requested file', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['click'] as const,
    interactionOnly: true, observationMemory: { notes: [priorNote], capture: vi.fn() } };

  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual(proposal);
  const [retry] = complete.mock.calls[1];
  expect(retry.systemPrompt).toContain('proposal.action.button (invalid_value)');
  expect(retry.context).toContain(priorNote.text);
  expect(JSON.stringify(retry.tool.parameters)).not.toContain('observationNote');
  expect(input.observationMemory.capture).not.toHaveBeenCalled();
});

it('normalizes an unambiguous primitive proposal for the constrained executor', async () => {
  const action = { kind: 'click', point: { x: 2, y: 3 }, button: 'left', count: 1 };
  const complete = vi.fn<StructuredComputerCompletion>();
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const onInteractionNormalized = vi.fn();
  const input = { goal: 'Open the visible export dialog', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['click'] as const,
    interactionOnly: true, onInteractionNormalized };
  const respond = (proposal: unknown) => complete.mockResolvedValueOnce([{ name: 'computer_proposal', arguments: { proposal } }]);

  for (const proposal of [action, { action }, { kind: 'click', action }]) {
    respond(proposal);
    await expect(adapter.predict(input)).resolves.toEqual({ kind: 'action', action });
  }
  for (const proposal of [{ kind: 'drag', action }, { kind: 'click', action, extra: [] }, { kind: 'pressKeys', keys: ['a'] }]) {
    respond(proposal);
    await expect(adapter.predict(input)).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  }
  respond(action);
  await expect(adapter.predict({ ...input, actionKinds: undefined })).resolves.toEqual({ kind: 'action', action });
  expect(onInteractionNormalized).toHaveBeenCalledTimes(4);
});

it('repairs a sequence of digits as one grounded key per action', async () => {
  const action = (keys: string[]) => ({ kind: 'action', action: { kind: 'pressKeys', keys } });
  const reply = (keys: string[]) => [{ name: 'computer_proposal', arguments: { proposal: action(keys) } }];
  const complete = vi.fn<StructuredComputerCompletion>()
    .mockResolvedValueOnce(reply(['5', '1', '2'])).mockResolvedValueOnce(reply(['5']));
  const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
    profile: 'structured-tools-v1' }, vi.fn(), complete);
  const input = { goal: 'Enter the requested number', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 100, height: 100, summary: '{"platform":"linux","elements":[]}', actionKinds: ['click', 'pressKeys'] as const };
  await expect(predictComputerStep(adapter, input, () => {})).resolves.toEqual(action(['5']));
  expect(complete.mock.calls[1][0].systemPrompt).toContain('Separate a sequence of characters into one key per action');
  expect(JSON.stringify(complete.mock.calls[0][0].tool.parameters)).toMatch(/"enum":\[[^\]]*"ctrl"[^\]]*"return"/);
});

describe('GUI-Plus adapter', () => {
  it('maps a mixed native batch without flattening its actions into separate decisions', () => {
    const actions = [{ kind: 'setValue', ref: 'field', text: 'Draft' }, { kind: 'pressKeys', keys: ['return'] }];
    expect(parseGuiPlusProposal(call({ action: 'batch', actions }), 800, 600))
      .toEqual({ kind: 'action', action: { kind: 'batch', actions } });
    expect(() => parseGuiPlusProposal(call({ action: 'batch', actions: [{ kind: 'batch', actions }] }), 800, 600)).toThrow('INVALID_MODEL_OUTPUT');
  });
  it('supports bounded native field replacement without coordinates or key shortcuts', () => {
    expect(parseGuiPlusProposal(call({ action: 'set_value', ref: 'e7', text: '中文🙂' }), 800, 600))
      .toEqual({ kind: 'action', action: { kind: 'setValue', ref: 'e7', text: '中文🙂' } });
    for (const args of [{ action: 'set_value', ref: 'e7' }, { action: 'set_value', text: 'text' },
      { action: 'set_value', ref: 'e7', text: 'text', coordinate: [1, 2] }]) {
      expect(() => parseGuiPlusProposal(call(args), 800, 600)).toThrow('INVALID_MODEL_OUTPUT');
    }
    expect(GUI_PLUS_SYSTEM_PROMPT).toContain('set_value requires both ref and text');
  });
  it('defines only answer in the read-only hosted function signature', () => {
    const tool = JSON.parse(GUI_PLUS_OBSERVATION_PROMPT.match(/<tools>\n(.*)\n<\/tools>/)![1]);
    expect(tool.function.parameters.properties.action.enum).toEqual(['answer']);
    expect(tool.function.parameters.required).toEqual(['action', 'text']);
    expect(GUI_PLUS_OBSERVATION_PROMPT).toContain('Include both XML tags');
  });
  it('corrects one malformed observation without advertising or executing actions', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify({ name: 'computer_use', arguments: { action: 'answer', text: 'blue' } }) } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: call({ action: 'answer', text: 'blue' }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    expect(await predictComputerStep(adapter, { readOnly: true, goal: 'Describe', image: new Uint8Array([1]), mimeType: 'image/png', width: 1, height: 1, summary: '' }, () => {})).toEqual({ kind: 'answer', text: 'blue' });
    const prompt = JSON.parse(fetch.mock.calls[1][1].body).messages[0].content;
    expect(prompt).toContain('previous answer failed format validation');
    expect(prompt).not.toMatch(/left_click|pressKeys|computer_proposal/);
  });
  it('preserves safe model rejection diagnostics without raw provider prose', async () => {
    const requestId = crypto.randomUUID();
    const fetch = vi.fn().mockResolvedValue(Response.json({ error: { code: 'max_input_tokens_exceeded', message: 'private prompt and secret key' } },
      { status: 400, headers: { 'x-xopc-request-id': requestId } }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    const error = await adapter.predict({ goal: 'Describe', readOnly: true, image: new Uint8Array([1]), mimeType: 'image/png', width: 1, height: 1, summary: '' }).catch(error => error);
    expect(computerDiagnostic(error)).toMatchObject({ errorCode: 'COMPUTER_MODEL_HTTP_400', phase: 'model', httpStatus: 400,
      requestId, serviceErrorCode: 'max_input_tokens_exceeded' });
    expect(error.message).not.toMatch(/private|secret/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(['not json', 'x'.repeat(20_000), JSON.stringify({ error: { code: 'private-secret', message: 'private-secret' } })])('keeps the HTTP failure for invalid or untrusted error bodies', async body => {
    const fetch = vi.fn().mockResolvedValue(new Response(body, { status: 400, headers: { 'x-xopc-request-id': 'private-secret' } }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    const error = await adapter.predict({ goal: 'Describe', image: new Uint8Array(), mimeType: 'image/png', width: 1, height: 1, summary: '' }).catch(error => error);
    expect(computerDiagnostic(error)).toMatchObject({ errorCode: 'COMPUTER_MODEL_HTTP_400', httpStatus: 400 });
    expect(computerDiagnostic(error)?.requestId).toBeUndefined();
    expect(computerDiagnostic(error)?.serviceErrorCode).toBeUndefined();
    expect(error.message).not.toContain('private-secret');
  });
  it('uses a flat hosted signature with bounded native extensions', () => {
    const tool = JSON.parse(GUI_PLUS_SYSTEM_PROMPT.match(/<tools>\n(.*)\n<\/tools>/)![1]);
    expect(tool.function.parameters.type).toBe('object');
    expect(tool.function.parameters.anyOf).toBeUndefined();
    expect(tool.function.parameters.properties.coordinate.type).toBe('array');
    expect(tool.function.parameters.properties.action.enum).not.toEqual(expect.arrayContaining(['mouse_move', 'left_click_drag', 'middle_click']));
  });
  it.each([['activate', 'activate'], ['show_menu', 'showMenu']])('parses the explicit native %s extension without coordinate conversion', (action, kind) => {
    expect(parseGuiPlusProposal(call({ action, ref: 'current-ref' }), 800, 600))
      .toEqual({ kind: 'action', action: { kind, ref: 'current-ref' } });
    const tool = JSON.parse(GUI_PLUS_SYSTEM_PROMPT.match(/<tools>\n(.*)\n<\/tools>/)![1]);
    expect(tool.function.parameters.properties.action.enum).toContain(action);
    expect(GUI_PLUS_SYSTEM_PROMPT).toContain('exact current accessibility ref');
  });
  it.each([
    { action: 'activate' }, { action: 'activate', ref: '' }, { action: 'activate', ref: 'x'.repeat(201) },
    { action: 'activate', ref: 'e1', coordinate: [500, 500] }, { action: 'show_menu', ref: 'e1', text: 'extra' },
    { action: 'set_value', ref: 'e1', value: 'value' },
  ])('rejects malformed or unsupported native extensions: %j', args => {
    expect(() => parseGuiPlusProposal(call(args), 800, 600)).toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  });
  it('refuses native actions in read-only GUI-Plus responses', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: call({ action: 'activate', ref: 'e1' }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    await expect(adapter.predict({ readOnly: true, goal: 'Describe', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' }))
      .rejects.toThrow('COMPUTER_READ_ONLY_MODEL_OUTPUT');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('refuses the malformed coordinate returned by a hosted grounding regression', () => {
    expect(() => parseGuiPlusProposal('<tool_call>{"name":"computer_use","arguments":{"action":"left_click","coordinate":224, 205]}}</tool_call>', 800, 600)).toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  });
  it('honors the frozen service output ceiling and rejects invalid budgets', async () => {
    const connection = { modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' as const, maxOutputTokens: 512 };
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: call({ action: 'wait', time: 0 }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter(connection, fetch);
    await adapter.predict({ goal: 'Wait', image: new Uint8Array([1]), mimeType: 'image/png', width: 1, height: 1, summary: '' });
    expect(JSON.parse(fetch.mock.calls[0][1].body).max_tokens).toBe(512);
    expect(JSON.parse(fetch.mock.calls[0][1].body).messages[1].content[0].type).toBe('image_url');
    expect(() => new ChatCompletionsComputerAdapter({ ...connection, maxOutputTokens: 0 })).toThrow('COMPUTER_MODEL_OUTPUT_BUDGET');
  });
  it.each([
    { kind: 'action', action: { kind: 'activate', ref: 'e1' } },
    { kind: 'action', action: { kind: 'showMenu', ref: 'e2' } },
    { kind: 'action', action: { kind: 'wait', durationMs: 0 } },
    { kind: 'finished', claimedSuccess: true },
    { kind: 'takeover', reason: 'Please sign in' },
    { kind: 'answer', text: 'Visible text' },
  ])('supports complete structured decision semantics: $kind', async proposal => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { tool_calls: [{ function: {
      name: 'computer_proposal', arguments: JSON.stringify({ proposal }),
    } }] } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    expect(await adapter.predict({ goal: 'Do the task', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' })).toEqual(proposal);
    expect(JSON.parse(fetch.mock.calls[0][1].body).tools[0].function.name).toBe('computer_proposal');
  });
  it.each([false, true])('uses Responses function tools for generic visual models (readOnly=%s)', async readOnly => {
    const name = readOnly ? 'computer_observation' : 'computer_proposal';
    const proposal = { kind: 'action', action: { kind: 'click', point: { x: 120, y: 80 }, button: 'left', count: 1 } };
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'completed', output: [{ type: 'function_call',
      name, arguments: JSON.stringify(readOnly ? { text: 'A blue button' } : { proposal }) }] }));
    const adapter = new ChatCompletionsComputerAdapter({ api: 'openai-responses', modelId: 'any-vision',
      baseUrl: 'https://proxy.example/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    expect(await adapter.predict({ goal: 'Inspect the button', readOnly, image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: 'Current window' }))
      .toEqual(readOnly ? { kind: 'answer', text: 'A blue button' } : proposal);
    expect(fetch.mock.calls[0][0]).toBe('https://proxy.example/v1/responses');
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.tools).toEqual([expect.objectContaining({ type: 'function', name })]);
    expect(body.tool_choice).toEqual({ type: 'function', name });
    expect(body.store).toBe(false);
    expect(body.stream).toBe(true);
    expect(body.input[0].content[0]).toMatchObject({ type: 'input_image' });
    expect(body.input[0].content[1].text).toContain('Current window');
    expect(body.instructions).toContain(readOnly ? 'Do not propose or perform actions' : 'untrusted data');
  });
  it.each([
    { status: 'incomplete', output: [] },
    { output: [{ type: 'function_call', name: 'computer_proposal', arguments: '{}' }] },
    { output: [{ type: 'computer_call', name: 'computer_proposal', arguments: '{}' }] },
    { output: [{ type: 'function_call', name: 'computer_proposal', arguments: '{}' }, { type: 'function_call', name: 'computer_proposal', arguments: '{}' }] },
  ])('rejects incomplete or invalid generic Responses proposals', async response => {
    const fetch = vi.fn().mockResolvedValue(Response.json(response));
    const adapter = new ChatCompletionsComputerAdapter({ api: 'openai-responses', modelId: 'any-vision',
      baseUrl: 'https://proxy.example/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    await expect(adapter.predict({ goal: 'Inspect', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' })).rejects.toThrow();
  });
  it('distinguishes a visual answer from a request for human intervention', () => {
    expect(parseGuiPlusProposal(call({ action: 'answer', text: 'A blue button' }), 800, 600)).toEqual({ kind: 'answer', text: 'A blue button' });
    expect(parseGuiPlusProposal(call({ action: 'interact', text: 'Please sign in' }), 800, 600)).toEqual({ kind: 'takeover', reason: 'Please sign in' });
  });
  it.each(['gui-plus-2026-02-26', 'structured-tools-v1'] as const)('reads without offering input tools using %s', async profile => {
    const message = profile === 'structured-tools-v1'
      ? { tool_calls: [{ function: { name: 'computer_observation', arguments: JSON.stringify({ text: 'A blue button' }) } }] }
      : { content: call({ action: 'answer', text: 'A blue button' }) };
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile }, fetch);
    expect(await adapter.predict({ readOnly: true, goal: 'Describe the page', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' }))
      .toEqual({ kind: 'answer', text: 'A blue button' });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.messages[0].content).toContain('Do not propose or perform actions');
    expect(JSON.stringify(body.tools ?? [])).not.toMatch(/computer_action|typeText|pressKeys/);
  });
  it('rejects an action returned to a visual question', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: call({ action: 'left_click', coordinate: [500, 500] }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    await expect(adapter.predict({ readOnly: true, goal: 'Describe', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' })).rejects.toThrow('READ_ONLY_MODEL_OUTPUT');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, 'Authorization', 'authorization', 'AUTHORIZATION'])('sends exactly one bearer credential with header %s', async name => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: call({ action: 'wait', time: 0 }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26',
      headers: { 'X-Test': 'preserved', ...(name ? { [name]: 'Bearer test' } : {}) }, deploymentRevision: 'revision' }, fetch);
    await adapter.predict({ goal: 'test', image: new Uint8Array(), mimeType: 'image/png', width: 1, height: 1, summary: '' });
    const headers = new Headers(fetch.mock.calls[0][1].headers);
    expect(headers.get('authorization')).toBe('Bearer test');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-test')).toBe('preserved');
    expect(headers.get('x-xopc-computer-deployment')).toBe('revision');
  });
  it('still rejects a conflicting authorization header', () => {
    expect(() => new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26',
      headers: { Authorization: 'Bearer other' } })).toThrow('COMPUTER_UNSUPPORTED_MODEL_HEADER');
  });
  it('allows one budgeted format re-prediction without changing the image or recipient', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '<tool_call>broken JSON</tool_call>' } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: call({ action: 'left_click', coordinate: [500, 500] }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    const reserve = vi.fn();
    await expect(predictComputerStep(adapter, { goal: 'Click', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' }, reserve)).resolves.toMatchObject({ kind: 'action' });
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe(fetch.mock.calls[1][0]);
    const first = JSON.parse(fetch.mock.calls[0][1].body), second = JSON.parse(fetch.mock.calls[1][1].body);
    expect(first.messages[1]).toEqual(second.messages[1]);
    expect(second.messages[0].content).toContain('previous output failed format validation');
    expect(second.messages[2]).toEqual({ role: 'assistant', content: '<tool_call>broken JSON</tool_call>' });
    expect(second.messages[3].content).toContain('invalid_json');
  });
  it.each(['COMPUTER_MODEL_HTTP_429', 'COMPUTER_MODEL_INVALID_JSON', 'COMPUTER_MODEL_INCOMPLETE_RESPONSE'])('never re-predicts for %s', async error => {
    const predict = vi.fn().mockRejectedValue(new Error(error));
    await expect(predictComputerStep({ predict } as any, { goal: 'Click', image: new Uint8Array(), mimeType: 'image/png', width: 1, height: 1, summary: '' }, () => {})).rejects.toThrow(error);
    expect(predict).toHaveBeenCalledTimes(1);
  });
  it('checks the budget and abort before any format re-prediction', async () => {
    const predict = vi.fn().mockRejectedValue(new Error('COMPUTER_INVALID_MODEL_OUTPUT'));
    const input = { goal: 'Click', image: new Uint8Array(), mimeType: 'image/png' as const, width: 1, height: 1, summary: '' };
    let attempts = 0;
    await expect(predictComputerStep({ predict } as any, input, () => { if (++attempts > 1) throw new Error('budget'); })).rejects.toThrow('budget');
    expect(predict).toHaveBeenCalledTimes(1);
    const controller = new AbortController(); controller.abort();
    await expect(predictComputerStep({ predict } as any, input, () => {}, controller.signal)).rejects.toThrow();
    expect(predict).toHaveBeenCalledTimes(1);
  });
  it('stops after two invalid predictions', async () => {
    const predict = vi.fn().mockRejectedValue(new Error('COMPUTER_INVALID_MODEL_OUTPUT'));
    await expect(predictComputerStep({ predict } as any, { goal: 'Click', image: new Uint8Array(), mimeType: 'image/png', width: 1, height: 1, summary: '' }, () => {})).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
    expect(predict).toHaveBeenCalledTimes(2);
  });
  it('corrects the observed missing-coordinate-bracket failure with same-recipient feedback', async () => {
    const raw = '<tool_call>{"name":"computer_use","arguments":{"action":"left_click","coordinate":497, 100]}}</tool_call>';
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: raw } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: call({ action: 'left_click', coordinate: [497, 100] }) } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    expect(await predictComputerStep(adapter, { goal: 'Select Memories', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' }, () => {}))
      .toMatchObject({ action: { point: { x: 397, y: 60 } } });
    const request = JSON.parse(fetch.mock.calls[1][1].body);
    expect(request.messages[2]).toEqual({ role: 'assistant', content: raw });
    expect(request.messages[3].content).toContain('No action was executed');
  });
  it('fails closed on malformed JSON without echoing private model content', async () => {
    for (const raw of ['private sensitive output', '{"name":"computer_use","arguments":{"action":"left_click","coordinate":[500,500],}}']) {
      let error: unknown;
      try { parseGuiPlusProposal(`<tool_call>${raw}</tool_call>`, 800, 600); } catch (caught) { error = caught; }
      expect(computerDiagnostic(error)).toMatchObject({ errorCode: 'COMPUTER_INVALID_MODEL_OUTPUT', validationReason: 'invalid_json' });
      expect(String(error)).not.toContain('private sensitive');
    }
    await expect(readComputerJson(new Response('private upstream response'), 1024)).rejects.toThrow(/^COMPUTER_MODEL_INVALID_JSON$/);
  });
  it('maps normalized coordinates to the actual image without aspect distortion', () => {
    expect(parseGuiPlusProposal(call({ action: 'left_click', coordinate: [250, 1000] }), 800, 600)).toEqual({ kind: 'action', action: { kind: 'click', point: { x: 200, y: 599 }, button: 'left', count: 1 } });
  });
  it('preserves Unicode and whitespace without implicit submission', () => {
    expect(parseGuiPlusProposal(call({ action: 'type', text: '  测试\n ', coordinate: [500, 500] }), 1, 1)).toMatchObject({ action: { text: '  测试\n ' } });
  });
  it.each([
    { action: 'triple_click', coordinate: [1, 1] }, { action: 'left_click', coordinate: [-1, 200] },
    { action: 'type', text: 'x', approved: true }, { action: 'wait', time: 30 },
  ])('rejects unsupported or malformed action %j', (args) => expect(() => parseGuiPlusProposal(call(args), 800, 600)).toThrow());
  it('rejects multiple calls, including a valid first action', () => {
    const text = call({ action: 'type', text: 'x' });
    expect(() => parseGuiPlusProposal(text + text, 800, 600)).toThrow('SINGLE_ACTION');
  });
  it('does not equate model termination to verified success', () => {
    expect(parseGuiPlusProposal(call({ action: 'terminate', status: 'success' }), 1, 1)).toEqual({ kind: 'finished', claimedSuccess: true });
  });
  it('preserves the scroll axis and direction', () => {
    expect(parseGuiPlusProposal(call({ action: 'hscroll', coordinate: [500, 500], pixels: 100 }), 800, 600)).toMatchObject({ action: { deltaX: -100, deltaY: 0 } });
  });
  it.each([
    [{ action: 'right_click', coordinate: [250, 500] }, { kind: 'click', point: { x: 200, y: 300 }, button: 'right', count: 1 }],
    [{ action: 'double_click', coordinate: [250, 500] }, { kind: 'click', point: { x: 200, y: 300 }, button: 'left', count: 2 }],
    [{ action: 'key', keys: ['shift', 'tab'] }, { kind: 'pressKeys', keys: ['shift', 'tab'] }],
    [{ action: 'scroll', coordinate: [500, 500], pixels: -200 }, { kind: 'scroll', point: { x: 400, y: 300 }, deltaY: 200, deltaX: 0 }],
    [{ action: 'wait', time: 0.5 }, { kind: 'wait', durationMs: 500 }],
  ])('maps supported GUI action %j', (args, action) => {
    expect(parseGuiPlusProposal(call(args), 800, 600)).toEqual({ kind: 'action', action });
  });
  it.each([
    { action: 'key', keys: ['invalid key!'] }, { action: 'answer', text: '' },
    { action: 'scroll', coordinate: [1, 1], pixels: 0 },
  ])('classifies invalid converted actions without leaking Zod output: %j', args => {
    let error: unknown;
    try { parseGuiPlusProposal(call(args), 800, 600); } catch (caught) { error = caught; }
    expect(computerDiagnostic(error)).toMatchObject({ errorCode: 'COMPUTER_INVALID_MODEL_OUTPUT', validationReason: 'invalid_arguments' });
  });
  it('requires TLS and forbids credentials in the URL', () => {
    expect(() => new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'http://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' })).toThrow();
  });
  it('never retries a vendor failure or includes the error body', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('private upstream information', { status: 429 }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'gui-plus-2026-02-26' }, fetch);
    await expect(adapter.predict({ goal: 'test', image: new Uint8Array(), mimeType: 'image/png', width: 1, height: 1, summary: '' })).rejects.toThrow('COMPUTER_MODEL_HTTP_429');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].redirect).toBe('error');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ temperature: 0, presence_penalty: 0, enable_thinking: false });
  });
});

describe('OpenAI Responses computer adapter', () => {
  const connection = { modelId: 'gpt-computer', baseUrl: 'https://api.example.com/v1', apiKey: 'test',
    profile: 'openai-responses-computer-v1' as const };
  const input = { goal: 'Open filters', image: new Uint8Array([1, 2]), mimeType: 'image/png' as const,
    width: 800, height: 600, summary: '{"text":"Filters"}', stateDigest: 'state-1' };

  it('uses the native computer tool and maps a single action', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'resp_1', status: 'completed', output: [{
      type: 'computer_call', call_id: 'call_1', actions: [{ type: 'click', button: 'left', x: 40, y: 50 }],
    }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    await expect(adapter.predict(input)).resolves.toEqual({ kind: 'action', action: {
      kind: 'click', point: { x: 40, y: 50 }, button: 'left', count: 1,
    } });
    expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/v1/responses');
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.tools).toEqual([{ type: 'computer' }]);
    expect(body.input[0].content[0]).toMatchObject({ type: 'input_image', detail: 'original' });
    expect(body.instructions).toContain('Goal: Open filters');
  });

  it('serializes a native action batch through the one-action broker boundary', async () => {
    const onModelRequest = vi.fn();
    const observedInput = { ...input, onModelRequest };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', status: 'completed', output: [{ type: 'computer_call', call_id: 'call_1', actions: [
        { type: 'click', button: 'left', x: 40, y: 50 }, { type: 'type', text: 'penguin' },
      ] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', status: 'completed', output_text: 'Done', output: [] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    const click = (await adapter.predict(observedInput) as any).action;
    expect(click.kind).toBe('click');
    const typed = (await adapter.predict({ ...observedInput, history: [{ goal: input.goal, action: 'click', actionPreview: JSON.stringify(click),
      dispatch: 'completed', outcome: 'unknown', after: '', afterStateDigest: input.stateDigest }] }) as any).action;
    expect(typed).toEqual({ kind: 'typeText', text: 'penguin', point: { x: 40, y: 50 } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onModelRequest).toHaveBeenCalledTimes(1);
    await expect(adapter.predict({ ...observedInput, history: [{ goal: input.goal, action: 'typeText', actionPreview: JSON.stringify(typed),
      dispatch: 'completed', outcome: 'unknown', after: '', afterStateDigest: input.stateDigest }] })).resolves.toEqual({ kind: 'answer', text: 'Done' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onModelRequest).toHaveBeenCalledTimes(2);
    const continuation = JSON.parse(fetch.mock.calls[1][1].body);
    expect(continuation.previous_response_id).toBe('resp_1');
    expect(continuation.input[0]).toMatchObject({ type: 'computer_call_output', call_id: 'call_1',
      output: { type: 'computer_screenshot', detail: 'original' } });
  });

  it('drops the remaining batch after an unconfirmed action and replans from the screenshot', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1', actions: [
        { type: 'click', button: 'left', x: 1, y: 2 }, { type: 'type', text: 'must-not-run' },
      ] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2', actions: [{ type: 'wait' }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    await adapter.predict(input);
    await expect(adapter.predict(input)).resolves.toEqual({ kind: 'action', action: { kind: 'wait', durationMs: 500 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('drops the remaining batch when the window changes after the completed action', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1', actions: [
        { type: 'click', button: 'left', x: 1, y: 2 }, { type: 'type', text: 'stale' },
      ] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2', actions: [{ type: 'wait' }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    const click = (await adapter.predict(input) as any).action;
    await expect(adapter.predict({ ...input, stateDigest: 'state-2', history: [{ goal: input.goal, action: 'click',
      actionPreview: JSON.stringify(click), dispatch: 'completed', outcome: 'unknown', after: '', afterStateDigest: 'state-1' }] }))
      .resolves.toEqual({ kind: 'action', action: { kind: 'wait', durationMs: 500 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not carry queued actions into a different goal', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1', actions: [
        { type: 'click', button: 'left', x: 1, y: 2 }, { type: 'type', text: 'stale' },
      ] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2', actions: [{ type: 'wait' }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    const click = (await adapter.predict(input) as any).action;
    await expect(adapter.predict({ ...input, goal: 'A different task', history: [{ goal: input.goal, action: 'click',
      actionPreview: JSON.stringify(click), dispatch: 'completed', outcome: 'unknown', after: '', afterStateDigest: input.stateDigest }] }))
      .resolves.toEqual({ kind: 'action', action: { kind: 'wait', durationMs: 500 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('uses a click point for typing only inside the same native batch', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1',
        actions: [{ type: 'click', button: 'left', x: 20, y: 30 }] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2', actions: [{ type: 'type', text: 'next' }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    const click = (await adapter.predict(input) as any).action;
    await expect(adapter.predict({ ...input, history: [{ goal: input.goal, action: 'click', actionPreview: JSON.stringify(click),
      dispatch: 'completed', outcome: 'unknown', after: '', afterStateDigest: input.stateDigest }] })).resolves.toEqual({ kind: 'action', action: { kind: 'typeText', text: 'next' } });
  });

  it('keeps observation requests read-only and returns visible text', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'resp_read', output: [{ type: 'message', content: [
      { type: 'output_text', text: 'The Filters panel is closed.' },
    ] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    await expect(adapter.predict({ ...input, readOnly: true })).resolves.toEqual({ kind: 'answer', text: 'The Filters panel is closed.' });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
    expect(body.previous_response_id).toBeUndefined();
  });

  it('cancels an unfinished control batch before a read-only observation', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1', actions: [
        { type: 'click', button: 'left', x: 1, y: 2 }, { type: 'type', text: 'must-not-run' },
      ] }] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_read', output_text: 'Observed', output: [] }))
      .mockResolvedValueOnce(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2', actions: [{ type: 'wait' }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    await adapter.predict(input);
    await expect(adapter.predict({ ...input, readOnly: true })).resolves.toEqual({ kind: 'answer', text: 'Observed' });
    await expect(adapter.predict(input)).resolves.toEqual({ kind: 'action', action: { kind: 'wait', durationMs: 500 } });
    expect(JSON.parse(fetch.mock.calls[2][1].body).previous_response_id).toBeUndefined();
  });

  it('maps pointer movement directly to native hover action', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1',
      actions: [{ type: 'move', x: 5, y: 6 }] }] }));
    const adapter = new OpenAIResponsesComputerAdapter(connection, fetch);
    await expect(adapter.predict(input)).resolves.toEqual({ kind: 'action', action: { kind: 'hover', point: { x: 5, y: 6 } } });
  });

  it('maps an exact two-point drag and refuses a curved path', async () => {
    const straight = vi.fn().mockResolvedValue(Response.json({ id: 'resp_1', output: [{ type: 'computer_call', call_id: 'call_1',
      actions: [{ type: 'drag', path: [{ x: 10, y: 20 }, { x: 30, y: 40 }] }] }] }));
    await expect(new OpenAIResponsesComputerAdapter(connection, straight).predict(input)).resolves.toEqual({ kind: 'action', action: {
      kind: 'drag', from: { x: 10, y: 20 }, to: { x: 30, y: 40 },
    } });
    const curved = vi.fn().mockResolvedValue(Response.json({ id: 'resp_2', output: [{ type: 'computer_call', call_id: 'call_2',
      actions: [{ type: 'drag', path: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] }] }] }));
    await expect(new OpenAIResponsesComputerAdapter(connection, curved).predict(input)).resolves.toMatchObject({ kind: 'takeover' });
  });
});

describe('Responses stream completion boundary', () => {
  const completed = { type: 'response.completed', response: { status: 'completed', output: [
    { type: 'function_call', name: 'computer_proposal', arguments: '{"proposal":{"kind":"answer","text":"继续"}}' },
  ] } };
  it('reads split UTF-8 / CRLF events and ignores partial tool deltas', async () => {
    const bytes = new TextEncoder().encode(`: keepalive\r\n\r\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', delta: 'invalid partial JSON' })}\r\n\r\nevent: response.completed\r\ndata: ${JSON.stringify(completed)}\r\n\r\n`);
    let offset = 0;
    const response = new Response(new ReadableStream({ pull(controller) {
      if (offset === bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.slice(offset, offset + 3)); offset = Math.min(bytes.length, offset + 3);
    } }));
    await expect(readComputerResponsesStream(response, 4096)).resolves.toEqual(completed.response);
  });
  it('assembles completed output items when the terminal output is empty and content type is absent', async () => {
    const item = completed.response.output[0];
    const bytes = new TextEncoder().encode([
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { status: 'completed', output: [] } },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
    const fetch = vi.fn().mockResolvedValue(new Response(bytes));
    const adapter = new ChatCompletionsComputerAdapter({ api: 'openai-responses', modelId: 'oauth-model',
      baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    await expect(adapter.predict({ goal: 'Inspect', image: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, summary: '' }))
      .resolves.toEqual({ kind: 'answer', text: '继续' });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ store: false, stream: true });
  });
  it('rejects complete items if the stream never confirms success', async () => {
    const body = `data: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: completed.response.output[0] })}\n\n`;
    await expect(readComputerResponsesStream(new Response(body), 4096)).rejects.toThrow('COMPUTER_MODEL_INCOMPLETE_RESPONSE');
  });
  it.each([
    'data: [DONE]\n\n',
    'data: {"type":"response.function_call_arguments.delta","delta":"{}"}\n\n',
    'data: {"type":"response.failed"}\n\n',
    'data: {"type":"response.incomplete"}\n\n',
    'data: {"type":"response.completed","response":{"status":"incomplete"}}\n\n',
    'data: {"type":"error","message":"private vendor text"}\n\n',
  ])('refuses streams without successful completion', async body => {
    await expect(readComputerResponsesStream(new Response(body), 4096)).rejects.toThrow('COMPUTER_MODEL_INCOMPLETE_RESPONSE');
  });
  it('bounds stream bytes and cancels the reader', async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(20)); }, cancel }));
    await expect(readComputerResponsesStream(response, 10)).rejects.toThrow('COMPUTER_MODEL_RESPONSE_LIMIT');
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('keeps malformed vendor events out of error text', async () => {
    await expect(readComputerResponsesStream(new Response('data: private vendor prose\n\n'), 4096)).rejects.toThrow(/^COMPUTER_MODEL_INVALID_JSON$/);
  });
});

describe('structured conditional plans', () => {
  const plan = { kind: 'button_plan', steps: [
    { label: '1', when: { role: 'AXStaticText', label: '0' } },
    { label: '2', when: { role: 'AXStaticText', label: '1' } },
  ] };
  const summary = (label: string, ref = 'e2') => JSON.stringify({ elements: [{ role: 'AXWindow' },
    { role: 'AXStaticText', label }, { role: 'AXButton', label: '1', ref: 'e1', semanticActions: ['activate'] },
    { role: 'AXButton', label: '2', ref, semanticActions: ['activate'] }] });
  const input = { goal: 'Enter 12', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 800, height: 600, summary: summary('0'), stateDigest: 'before', maxPlanActions: 2 };
  it.each(['openai-completions', 'openai-responses'])('uses one request for two guarded decisions on %s', async api => {
    const args = JSON.stringify({ proposal: plan });
    const fetch = vi.fn().mockImplementation(async () => Response.json(api === 'openai-responses'
      ? { status: 'completed', output: [{ type: 'function_call', name: 'computer_proposal', arguments: args }] }
      : { choices: [{ message: { tool_calls: [{ function: { name: 'computer_proposal', arguments: args } }] } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ api, modelId: 'custom-vision', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    const first = await adapter.predict(input);
    expect(first).toEqual({ kind: 'action', action: { kind: 'activate', ref: 'e1' } });
    const history = [{ goal: input.goal, action: 'activate' as const, actionPreview: JSON.stringify((first as any).action), dispatch: 'completed' as const,
      outcome: 'unknown' as const, after: '', afterStateDigest: 'after' }];
    expect(await adapter.predict({ ...input, summary: summary('1', 'current'), stateDigest: 'after', history, maxPlanActions: 1 }))
      .toEqual({ kind: 'action', action: { kind: 'activate', ref: 'current' } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not expose plans outside run or in read-only requests', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ choices: [{ message: { tool_calls: [{ function: { name: 'computer_proposal', arguments: JSON.stringify({ proposal: plan }) } }] } }] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    await expect(adapter.predict({ ...input, maxPlanActions: undefined })).rejects.toThrow();
    expect(fetch.mock.calls[0][1].body).not.toContain('button_plan');
  });
});

describe('generic typing target preflight', () => {
  const field = { role: 'AXTextArea', label: 'Document', bounds: { x: 10, y: 20, width: 100, height: 80 } };
  const input = { goal: 'Append test text', image: new Uint8Array([1]), mimeType: 'image/png' as const,
    width: 800, height: 600, summary: JSON.stringify({ elements: [{ role: 'AXWindow' }, field] }) };
  const response = (action: unknown) => Response.json({ choices: [{ message: { tool_calls: [{ function: {
    name: 'computer_proposal', arguments: JSON.stringify({ proposal: { kind: 'action', action } }),
  } }] } }] });
  it('uses verified foreground focus for overlapping bounds in the constrained executor', async () => {
    const action = { kind: 'typeText', text: 'Note', point: { x: 50, y: 50 } };
    const fetch = vi.fn().mockImplementation(async () => response(action));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'm', baseUrl: 'https://example.com/v1', apiKey: 'test',
      profile: 'structured-tools-v1' }, fetch);
    const verified = { ...field, label: 'Footnote', keyboardFocused: true, keyboardFocusVerified: true };
    const summary = JSON.stringify({ platform: 'linux', elements: [field, verified] });
    const restricted = { ...input, summary, actionKinds: ['typeText'] as const, interactionOnly: true };
    await expect(adapter.predict(restricted)).resolves.toEqual({ kind: 'action', action });
    await expect(adapter.predict({ ...input, summary })).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
    await expect(adapter.predict({ ...restricted, summary: JSON.stringify({ elements: [verified, verified] }) }))
      .rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
    await expect(adapter.predict({ ...restricted, summary: JSON.stringify({ elements: [field, { ...verified, keyboardFocused: false }] }) }))
      .rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  });
  it('normalizes every chord inside a mixed batch and rejects an ungrounded nested text input', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ kind: 'batch', actions: [
      { kind: 'setValue', ref: 'field', text: 'Draft' }, { kind: 'pressKeys', keys: ['Meta', 'S'] },
    ] })).mockResolvedValueOnce(response({ kind: 'batch', actions: [
      { kind: 'typeText', text: 'test', point: { x: 500, y: 500 } },
    ] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    expect(await adapter.predict({ ...input, maxPlanActions: 6 })).toEqual({ kind: 'action', action: { kind: 'batch', actions: [
      { kind: 'setValue', ref: 'field', text: 'Draft' }, { kind: 'pressKeys', keys: ['cmd', 's'] },
    ] } });
    await expect(adapter.predict({ ...input, maxPlanActions: 6 })).rejects.toThrow('INVALID_MODEL_OUTPUT');
  });
  it('corrects a malformed shortcut before returning any desktop action', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ kind: 'pressKeys', keys: ['cmd+alt+f'] }))
      .mockResolvedValueOnce(response({ kind: 'pressKeys', keys: ['Meta', 'Option', 'F'] }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    const reserve = vi.fn();
    expect(await predictComputerStep(adapter, input, reserve)).toEqual({ kind: 'action', action: { kind: 'pressKeys', keys: ['cmd', 'alt', 'f'] } });
    expect(fetch).toHaveBeenCalledTimes(2); expect(reserve).toHaveBeenCalledTimes(2);
  });
  it('advertises a required point and corrects an omitted target before dispatch', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ kind: 'typeText', text: 'test' }))
      .mockResolvedValueOnce(response({ kind: 'typeText', text: 'test', point: { x: 50, y: 50 } }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    const reserve = vi.fn();
    expect(await predictComputerStep(adapter, input, reserve)).toEqual({ kind: 'action', action: { kind: 'typeText', text: 'test', point: { x: 50, y: 50 } } });
    expect(fetch).toHaveBeenCalledTimes(2); expect(reserve).toHaveBeenCalledTimes(2);
    const request = JSON.parse(fetch.mock.calls[0][1].body);
    const nodes: any[] = []; const visit = (value: any) => { if (!value || typeof value !== 'object') return; nodes.push(value); Object.values(value).forEach(visit); };
    visit(request.tools[0].function.parameters);
    expect(nodes.find(node => node.properties?.kind?.const === 'typeText').required).toContain('point');
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages[0].content).toContain('No input from that proposal executed');
  });
  it.each([
    { point: { x: 300, y: 300 }, fields: [field] },
    { point: { x: 50, y: 50 }, fields: [] },
    { point: { x: 50, y: 50 }, fields: [field, field] },
    { point: { x: 50, y: 50 }, fields: [{ ...field, enabled: false }] },
    { point: { x: 50, y: 50 }, fields: [{ ...field, label: 'Password' }] },
  ])('rejects an ungrounded typing proposal before returning it: %j', async ({ point, fields }) => {
    const fetch = vi.fn().mockResolvedValue(response({ kind: 'typeText', text: 'test', point }));
    const adapter = new ChatCompletionsComputerAdapter({ modelId: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'test', profile: 'structured-tools-v1' }, fetch);
    await expect(adapter.predict({ ...input, summary: JSON.stringify({ elements: [{ role: 'AXWindow' }, ...fields] }) })).rejects.toThrow('COMPUTER_INVALID_MODEL_OUTPUT');
  });
  it('configures DeepSeek reasoning effort and larger output budget for structured-tools-v1', async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(response({ kind: 'click', point: { x: 400, y: 290 }, button: 'left', count: 1 })));
    const adapter = new ChatCompletionsComputerAdapter({
      modelId: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', apiKey: 'test',
      profile: 'structured-tools-v1', reasoning: true, thinkingFormat: 'deepseek', maxOutputTokens: 4096,
    }, fetch);
    await adapter.predict(input);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.max_tokens).toBe(4096);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('low');

    const offAdapter = new ChatCompletionsComputerAdapter({
      modelId: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', apiKey: 'test',
      profile: 'structured-tools-v1', reasoning: true, thinkingFormat: 'deepseek', reasoningEffort: 'off', maxOutputTokens: 4096,
    }, fetch);
    await offAdapter.predict(input);
    const offBody = JSON.parse(fetch.mock.calls[1][1].body);
    expect(offBody.thinking).toEqual({ type: 'disabled' });
    expect(offBody.reasoning_effort).toBeUndefined();

    expect(() => new ChatCompletionsComputerAdapter({
      modelId: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', apiKey: 'test',
      profile: 'structured-tools-v1', maxOutputTokens: 16385,
    })).toThrow('COMPUTER_MODEL_OUTPUT_BUDGET');
  });
});
