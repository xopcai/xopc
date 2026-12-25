// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatFollowUpClarify } from '../session/use-chat-follow-up-clarify';
import { SessionPreparationStatus } from '../session/session-preparation-status';
import { rememberInputControl } from '../session/session-input-control';
import { useGatewayStore } from '@/stores/gateway-store';
import { useChatSessionStore } from '../session/chat-session-store';
import { showComposerNotification } from '../composer/composer-notifications';
import { apiFetch } from '@/lib/fetch';
import { sessionWireToUiMessages } from '../messages/agent-messages';
import { selectDisplayMessages } from '../session/chat-session-view';

vi.mock('../composer/composer-notifications', () => ({ showComposerNotification: vi.fn() }));
vi.mock('@/lib/fetch', () => ({ apiFetch: vi.fn() }));
vi.mock('../session/local-session-drafts', () => ({ readLocalSessionDraft: async () => undefined, readSessionTranscript: async () => 'transcript' }));

const id = 'control-editor-test';
let state: { activeRunId?: string; conversationId: string; revision: number; control: { version: number; paused: boolean; phase: 'idle' | 'running' | 'stopping'; reviewRequired: boolean }; inputs: unknown[] };
let hook: ReturnType<typeof useChatFollowUpClarify>;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let failSave = false;
const options = { conversationId: id, decodedKey: id, conversationIdRef: { current: id }, sendingRef: { current: false },
  streamingRef: { current: false }, modelSupportsThinking: false, thinkingLevel: 'off', shouldApplyStreamUpdate: () => true };
function Harness() { hook = useChatFollowUpClarify(options); return null; }
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useGatewayStore.setState({ conversationId: 'input-control-gateway' });
  state = { activeRunId: 'active', conversationId: id, revision: 0, control: { version: 0, paused: false, phase: 'idle', reviewRequired: false },
    inputs: [{ id: 'followup', clientMessageId: 'f', content: 'Follow-up', status: 'queued', effectiveDelivery: 'next', version: 1 }] };
  options.conversationId = id; options.decodedKey = id; options.conversationIdRef.current = id;
  rememberInputControl(id, state.control); failSave = false;
  vi.mocked(apiFetch).mockImplementation(async (url, init) => {
    if (String(url).endsWith('/clarification')) return Response.json({ payload: null });
    if (String(url).endsWith('/input-control')) {
      const command = JSON.parse(String(init?.body));
      state = { ...state, revision: state.revision + 1, control: { ...state.control, paused: command.action !== 'resume', version: state.control.version + 1 } };
    }
    if (init?.method === 'PATCH') return Response.json({ payload: state, error: failSave ? { message: 'Input changed' } : undefined }, { status: failSave ? 409 : 200 });
    return Response.json({ payload: state });
  });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<Harness />));
  act(() => hook.markComposerHydrated());
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });

it('shares reconnect reads with the preparation status without reusing earlier snapshots', async () => {
  await act(async () => root.render(<><Harness /><SessionPreparationStatus conversationId={id} /></>));
  vi.mocked(apiFetch).mockClear();
  const inputReads = () => vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/input-state'));
  await act(async () => { window.dispatchEvent(new Event('gateway-realtime-connected')); });
  expect(inputReads()).toHaveLength(1);
  await act(async () => { window.dispatchEvent(new Event('gateway-realtime-connected')); });
  expect(inputReads()).toHaveLength(2);
});

it('shows accepted steers immediately, merges each by input ID, and returns undelivered steers to the retry queue', async () => {
  const store = useChatSessionStore.getState();
  const original = { role: 'user', content: 'Same text', turnId: 'active', timestamp: 1 };
  store.mergeCommittedFromServer(id, sessionWireToUiMessages([original]));
  store.setSessionFlags(id, { streaming: true });
  store.mutateSessionStreaming(id, message => {
    message.turnId = 'active';
    message.content = [{ type: 'text', text: 'Working on the original request' }];
  });
  const accepted = (clientMessageId: string) => ({
    id: clientMessageId, clientMessageId, content: 'Same text', status: 'injecting',
    effectiveDelivery: 'steer', origin: { type: 'endpoint', endpointId: 'browser' }, targetRunId: 'active',
    createdAtMs: 2, version: 2,
  });
  const first = accepted('first');
  const second = accepted('second');
  const messages = () => useChatSessionStore.getState().sessions[id].messages;
  const displayed = () => {
    const { messages, streamingMsg } = useChatSessionStore.getState().sessions[id];
    return selectDisplayMessages({ viewConversationId: id, conversationId: id, messages, streamingMsg });
  };
  const publish = async (inputs: unknown[], revision: number) => {
    state = { ...state, inputs, revision };
    await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })); });
  };
  await publish([first, second], 1);
  const keys = messages().map(row => row.renderKey);
  expect(messages().map(row => row.pendingSteer)).toEqual([undefined, true, true]);
  expect(hook.pendingFollowUps).toEqual([]);
  expect(displayed().map(row => row.role)).toEqual(['user', 'assistant', 'user', 'user']);

  const persisted = { ...original, timestamp: 3, metadata: { clientMessageId: 'first', steered: true } };
  const previousReply = { role: 'assistant', content: 'Working on the original request', turnId: 'active', timestamp: 2 };
  store.mergeCommittedFromServer(id, sessionWireToUiMessages([original, previousReply, persisted]));
  expect(messages().map(row => row.renderKey)).toEqual(keys);
  const [delivered] = sessionWireToUiMessages([persisted]);
  store.appendUserMessageIfMissing(id, delivered);
  store.appendUserMessageIfMissing(id, delivered);
  expect(messages().map(row => row.pendingSteer)).toEqual([undefined, undefined, undefined, true]);
  expect(messages()[2].renderKey).toBe(keys[1]);
  await publish([{ ...second, status: 'interrupted', version: 3 }], 2);
  expect(messages().map(row => row.clientMessageId)).toEqual([undefined, undefined, 'first']);
  expect(hook.pendingFollowUps).toMatchObject([{ id: 'second', status: 'interrupted' }]);

  const third = { ...original, timestamp: 4, metadata: { clientMessageId: 'third', steered: true } };
  store.appendUserMessageIfMissing(id, sessionWireToUiMessages([third])[0]);
  await publish([accepted('third')], 3);
  const reply = { role: 'assistant', content: 'Continuing with both updates', turnId: 'active', timestamp: 5 };
  store.finalizeStreamingTurn(id, sessionWireToUiMessages([reply])[0]);
  expect(messages().map(row => [row.clientMessageId, row.pendingSteer])).toEqual([
    [undefined, undefined], [undefined, undefined], ['first', undefined], ['third', undefined], [undefined, undefined],
  ]);
  const visibleText = () => displayed().map(row => [row.role, row.content.map(part => part.type === 'text' ? part.text : part.type)]);
  const expected = visibleText();
  store.mergeCommittedFromServer(id, sessionWireToUiMessages([original, previousReply, persisted, third, reply]));
  expect(visibleText()).toEqual(expected);
  useChatSessionStore.setState({ sessions: {} });
});

describe('unified input editing', () => {
  it('uses the new input scope on the first render without replaying the old queue or editor', () => {
    const next = 'new-scope';
    rememberInputControl(next, { ...state.control, version: 42, paused: true });
    const render = vi.fn();
    function Probe() {
      hook = useChatFollowUpClarify(options);
      render(hook.composerMode.kind, hook.pendingFollowUps.length, hook.control.version);
      return null;
    }
    // Keep one component mounted and hold the network refresh until after the assertion.
    options.decodedKey = '';
    act(() => root.render(<Probe />));
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    act(() => hook.restoreEditor({ kind: 'editTurn', turnId: 'original' }));
    expect(hook.pendingFollowUps).toHaveLength(1);
    render.mockClear();
    options.conversationId = next;
    options.conversationIdRef.current = next;
    act(() => root.render(<Probe />));
    expect(render.mock.calls).toEqual([['compose', 0, 42]]);
    options.conversationId = id;
    options.conversationIdRef.current = id;
    act(() => root.render(<Probe />));
    expect(render.mock.calls.at(-1)).toEqual(['compose', 0, 0]);
  });

  it('waits for persisted editor restoration before clearing an empty pause', async () => {
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<Harness />));
    state = { ...state, revision: 1, activeRunId: undefined, inputs: [],
      control: { ...state.control, paused: true, version: 1 } };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(true);
    act(() => { hook.restoreEditor({ kind: 'editTurn', turnId: 'saved' }); hook.markComposerHydrated(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(true);
    act(() => hook.cancelEditor());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(false);
  });

  it('clears an idle empty pause on the server, including historical pauses', async () => {
    state = { ...state, revision: 1, activeRunId: undefined, inputs: [],
      control: { ...state.control, paused: true, version: 1 } };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(false);
    const commands = vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/input-control'));
    expect(commands).toHaveLength(1);
    expect(JSON.parse(String(commands[0][1]?.body))).toMatchObject({ action: 'resume', onlyIfEmpty: true, expectedVersion: 1 });
  });

  it('keeps an empty queue paused while editing and releases it after cancelling', async () => {
    await act(async () => { await hook.beginEditTurn('turn'); });
    state = { ...state, revision: state.revision + 1, activeRunId: undefined, inputs: [] };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(true);
    act(() => hook.cancelEditor());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(false);
  });

  it('does not repeatedly retry or show agent errors when background cleanup conflicts', async () => {
    const original = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => String(url).endsWith('/input-control')
      ? Response.json({ error: { message: 'Queue changed' } }, { status: 409 }) : original(url, init));
    state = { ...state, revision: 1, activeRunId: undefined, inputs: [],
      control: { ...state.control, paused: true, version: 1 } };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(hook.control.paused).toBe(true);
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/input-control'))).toHaveLength(1);
    expect(showComposerNotification).not.toHaveBeenCalled();
  });

  it.each(['running', 'stopping', 'queued'] as const)('does not automatically resume a %s queue', async phase => {
    state = { ...state, revision: 1, activeRunId: phase === 'queued' ? undefined : 'run',
      inputs: phase === 'queued' ? state.inputs : [],
      control: { ...state.control, paused: true, version: 1, phase: phase === 'queued' ? 'idle' : phase } };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(hook.control.paused).toBe(true);
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/input-control'))).toHaveLength(0);
  });

  it('keeps turn and follow-up editing mutually exclusive', async () => {
    await act(async () => { expect(await hook.beginEditTurn('turn')).toBe(true); });
    expect(hook.composerMode.kind).toBe('editTurn');
    await act(async () => { expect(await hook.beginEditFollowUp('followup')).toBe(true); });
    expect(hook.composerMode).toEqual({ kind: 'editFollowUp', inputId: 'followup', version: 1 });
    await act(async () => { expect(await hook.beginEditTurn('turn')).toBe(true); });
    expect(hook.editingFollowUpId).toBeNull();
    expect(hook.control.paused).toBe(true);
  });
  it('preserves the editing target on version conflict or external consumption', async () => {
    await act(async () => { await hook.beginEditFollowUp('followup'); });
    failSave = true;
    await act(async () => { await expect(hook.commitEditFollowUp('followup', 'My draft')).rejects.toThrow('Input changed'); });
    expect(hook.editingFollowUpId).toBe('followup');
    state = { ...state, revision: state.revision + 1, inputs: [] };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    expect(hook.editingFollowUpId).toBe('followup');
    expect(hook.pendingFollowUps).toEqual([]);
  });
  it('does not exit a newer editor when an older save completes', async () => {
    await act(async () => { await hook.beginEditFollowUp('followup'); });
    let reply!: (value: Response) => void;
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const saving = hook.commitEditFollowUp('followup', 'Edited');
    act(() => hook.restoreEditor({ kind: 'editTurn', turnId: 'other' }));
    await act(async () => { reply(Response.json({ payload: state })); await saving; });
    expect(hook.composerMode).toEqual({ kind: 'editTurn', turnId: 'other' });
  });
  it('does not adopt a newer remote row version when its own save reply arrives late', async () => {
    await act(async () => { await hook.beginEditFollowUp('followup'); });
    let reply!: (value: Response) => void;
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const saving = hook.commitEditFollowUp('followup', 'My saved text');
    const saved = { ...state, revision: state.revision + 1,
      inputs: [{ id: 'followup', clientMessageId: 'f', content: 'My saved text', status: 'queued', effectiveDelivery: 'next', version: 2 }] };
    const remote = { ...saved, revision: saved.revision + 1, inputs: [{ ...saved.inputs[0], content: 'Other device text', version: 3 }] };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: remote })));
    await act(async () => { reply(Response.json({ payload: saved })); await saving; });
    expect(hook.composerMode).toMatchObject({ kind: 'editFollowUp', version: 2 });
    expect(hook.pendingFollowUps[0]).toMatchObject({ text: 'Other device text', version: 3 });
  });

  it.each([false, true])('ignores a control reply after leaving its editor scope (return to original=%s)', returnToOriginal => {
    return (async () => {
      let reply!: (value: Response) => void;
      vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
      const editing = hook.beginEditTurn('old-turn');
      await act(async () => {});
      options.conversationId = 'other'; options.decodedKey = 'other'; options.conversationIdRef.current = 'other';
      await act(async () => root.render(<Harness />));
      if (returnToOriginal) {
        options.conversationId = id; options.decodedKey = id; options.conversationIdRef.current = id;
        await act(async () => root.render(<Harness />));
      }
      await act(async () => {
        reply(Response.json({ payload: { ...state, revision: 10, control: { ...state.control, paused: true, version: 1 } } }));
        expect(await editing).toBe(false);
      });
      expect(hook.composerMode.kind).toBe('compose');
      expect(hook.controlPending).toBe(false);
    })();
  });

  it('refuses to enter editing when another device resumes before the pause reply arrives', async () => {
    useChatSessionStore.getState().setShellError(null);
    const original = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-control')) {
        state = { ...state, revision: 3, control: { ...state.control, paused: false, version: 2 } };
        return Response.json({ payload: state });
      }
      return original(url, init);
    });
    await act(async () => { expect(await hook.beginEditFollowUp('followup')).toBe(false); });
    expect(hook.composerMode.kind).toBe('compose');
    expect(hook.control.paused).toBe(false);
    expect(useChatSessionStore.getState().shellError).toBeNull();
    expect(showComposerNotification).toHaveBeenCalledWith('error', 'Queue control changed on another device');
  });

  it('ignores a save reply after switching conversations', async () => {
    await act(async () => { await hook.beginEditFollowUp('followup'); });
    let reply!: (value: Response) => void;
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const saving = hook.commitEditFollowUp('followup', 'Edited');
    options.conversationId = 'other'; options.decodedKey = 'other'; options.conversationIdRef.current = 'other';
    await act(async () => root.render(<Harness />));
    await act(async () => { reply(Response.json({ payload: state })); expect(await saving).toBe(false); });
    expect(hook.composerMode.kind).toBe('compose');
  });

  it('wakes stopSession immediately from realtime session-input-state without fallback polling', async () => {
    state = { ...state, activeRunId: 'active', revision: 1,
      control: { version: 0, paused: false, phase: 'running', reviewRequired: false } };
    rememberInputControl(id, state.control, 1);
    const original = vi.mocked(apiFetch).getMockImplementation()!;
    let inputStateGets = 0;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-state')) inputStateGets += 1;
      if (String(url).endsWith('/input-control')) {
        state = { ...state, revision: 2, control: { version: 1, paused: true, phase: 'stopping', reviewRequired: false } };
        return Response.json({ payload: state }, { status: 202 });
      }
      return original(url, init);
    });
    let settled = false;
    const stopping = hook.stopSession().then(() => { settled = true; });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(settled).toBe(false);
    expect(inputStateGets).toBe(0);
    state = { ...state, activeRunId: undefined, revision: 3, control: { version: 1, paused: true, phase: 'idle', reviewRequired: false } };
    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-input-state', { detail: state }));
      await stopping;
    });
    expect(settled).toBe(true);
    expect(inputStateGets).toBe(0);
  });

  it('marks stopping immediately and ignores duplicate stopSession clicks without showing an error', async () => {
    state = { ...state, activeRunId: 'active', revision: 1,
      control: { version: 0, paused: false, phase: 'running', reviewRequired: false } };
    rememberInputControl(id, state.control, 1);
    let resolveStop!: (res: Response) => void;
    const original = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-control')) {
        return new Promise<Response>((resolve) => { resolveStop = resolve; });
      }
      return original(url, init);
    });
    let firstStop!: Promise<void>;
    await act(async () => {
      firstStop = hook.stopSession();
      await Promise.resolve();
    });
    expect(hook.stopping).toBe(true);
    await act(async () => { await hook.stopSession(); });
    expect(showComposerNotification).not.toHaveBeenCalled();
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => String(url).endsWith('/input-control'))).toHaveLength(1);
    state = { ...state, activeRunId: undefined, revision: 2, control: { version: 1, paused: true, phase: 'idle', reviewRequired: false } };
    await act(async () => {
      resolveStop(Response.json({ payload: state }));
      await firstStop;
    });
    expect(hook.stopping).toBe(false);
  });

  it('auto-resumes the queue when exiting follow-up edit only if editing paused it', async () => {
    // Queue starts unpaused -> beginEditFollowUp pauses it -> cancelEditFollowUp resumes it.
    expect(hook.control.paused).toBe(false);
    await act(async () => { expect(await hook.beginEditFollowUp('followup')).toBe(true); });
    expect(hook.control.paused).toBe(true);
    await act(async () => {
      hook.cancelEditFollowUp();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.control.paused).toBe(false);

    // If user explicitly paused/stopped first, editing and canceling keeps it paused.
    await act(async () => { await hook.stopSession(); });
    expect(hook.control.paused).toBe(true);
    await act(async () => { expect(await hook.beginEditFollowUp('followup')).toBe(true); });
    await act(async () => {
      hook.cancelEditFollowUp();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.control.paused).toBe(true);

    // If another device advances control.version while we edit (e.g. stops the run), exiting edit must not auto-resume.
    await act(async () => { await hook.resumeQueue(); });
    expect(hook.control.paused).toBe(false);
    await act(async () => { expect(await hook.beginEditFollowUp('followup')).toBe(true); });
    state = { ...state, revision: state.revision + 1, control: { ...state.control, paused: true, version: state.control.version + 1 } };
    act(() => window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })));
    await act(async () => {
      hook.cancelEditFollowUp();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.control.paused).toBe(true);
  });

  it('tracks stoppingForEditTurnId while beginEditTurn awaits stop confirmation', async () => {
    let resolveStop!: (res: Response) => void;
    const original = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/input-control')) {
        return new Promise<Response>((resolve) => { resolveStop = resolve; });
      }
      return original(url, init);
    });
    let editing!: Promise<boolean>;
    await act(async () => {
      editing = hook.beginEditTurn('turn-42');
      await Promise.resolve();
    });
    expect(hook.stoppingForEditTurnId).toBe('turn-42');
    state = { ...state, revision: state.revision + 1, control: { ...state.control, paused: true, version: state.control.version + 1 } };
    await act(async () => {
      resolveStop(Response.json({ payload: state }));
      expect(await editing).toBe(true);
    });
    expect(hook.stoppingForEditTurnId).toBeNull();
    expect(hook.composerMode).toEqual({ kind: 'editTurn', turnId: 'turn-42', draft: undefined });
  });

  it('clears stale pendingSteer placeholders when session-input-state reports no active run', async () => {
    const store = useChatSessionStore.getState();
    store.mergeCommittedFromServer(id, sessionWireToUiMessages([{ role: 'user', content: 'Hello', turnId: 'active', timestamp: 1 }]));
    store.setSessionFlags(id, { streaming: true });
    state = {
      ...state,
      activeRunId: 'active',
      revision: 1,
      inputs: [{
        id: 'steer-1', clientMessageId: 'steer-1', content: 'Fix and push', status: 'injecting',
        effectiveDelivery: 'steer', origin: { type: 'endpoint', endpointId: 'browser' }, targetRunId: 'active',
        createdAtMs: 2, version: 1,
      }],
    };
    await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })); });
    expect(useChatSessionStore.getState().sessions[id].messages.some(row => row.pendingSteer)).toBe(true);

    state = { ...state, activeRunId: undefined, revision: 2, inputs: [] };
    await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })); });
    expect(useChatSessionStore.getState().sessions[id].messages.some(row => row.pendingSteer)).toBe(false);
  });

  it('settles stale pendingSteer placeholders after grace window when completed steer leaves session-input-state', async () => {
    vi.useFakeTimers();
    try {
      const store = useChatSessionStore.getState();
      store.mergeCommittedFromServer(id, sessionWireToUiMessages([{ role: 'user', content: 'Hello', turnId: 'active', timestamp: 1 }]));
      store.setSessionFlags(id, { streaming: true });
      state = {
        ...state,
        activeRunId: 'active',
        revision: 1,
        inputs: [{
          id: 'steer-1', clientMessageId: 'steer-1', content: 'Fix comment', status: 'injecting',
          effectiveDelivery: 'steer', origin: { type: 'endpoint', endpointId: 'browser' }, targetRunId: 'active',
          createdAtMs: 2, version: 1,
        }],
      };
      await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })); });
      expect(useChatSessionStore.getState().sessions[id].messages.find(row => row.clientMessageId === 'steer-1')?.pendingSteer).toBe(true);

      // Server marks steer completed and publishes updated input-state while run is still active.
      state = { ...state, activeRunId: 'active', revision: 2, inputs: [] };
      await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: state })); });
      // Remains pending briefly so an arriving user_message event can transition without flicker.
      expect(useChatSessionStore.getState().sessions[id].messages.find(row => row.clientMessageId === 'steer-1')?.pendingSteer).toBe(true);

      await act(async () => { vi.advanceTimersByTime(350); });
      const settled = useChatSessionStore.getState().sessions[id].messages.find(row => row.clientMessageId === 'steer-1');
      expect(settled).toBeDefined();
      expect(settled?.pendingSteer).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

});
