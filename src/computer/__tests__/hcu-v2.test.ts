import { describe, expect, it, vi } from 'vitest';
import { assessComputerActionRisk } from '../action-safety.js';
import { bindComputerAgentTurn, computerImagesForRequest, endComputerAgentTurn, retainComputerFrame } from '../agent-context.js';
import { ComputerBroker, type ComputerApproval, type ComputerDriver } from '../broker.js';
import { isComputerLeaseTool } from '../control-guard.js';
import { locateVisualElement } from '../grounder.js';
import { normalizeComputerKeys } from '../keyboard.js';
import { AnthropicComputerAdapter, createComputerModelAdapter } from '../model-adapter.js';
import { computerModelProfile, isComputerGroundingModel } from '../model-policy.js';
import { ComputerTaskState } from '../task-state.js';

describe('xopc-HCU v2 Architecture', () => {
  it('allows Programmatic cooperative tools inside Task Capability Envelope while blocking arbitrary shell', () => {
    for (const allowed of ['computer_use', 'clarify', 'tool_manual', 'read_file', 'write_file', 'edit_file', 'browser_use']) {
      expect(isComputerLeaseTool(allowed)).toBe(true);
    }
    for (const blocked of ['exec', 'bash', 'desktop.computer.control', 'server__shell']) {
      expect(isComputerLeaseTool(blocked)).toBe(false);
    }
  });

  it('supports cross-platform punctuation shortcuts in keyboard normalizer', () => {
    expect(normalizeComputerKeys(['cmd', ','], 'darwin')).toEqual(['cmd', 'comma']);
    expect(normalizeComputerKeys(['ctrl', ';'], 'win32')).toEqual(['ctrl', 'semicolon']);
    expect(normalizeComputerKeys(['cmd', '/'], 'darwin')).toEqual(['cmd', 'slash']);
    expect(normalizeComputerKeys(['ctrl', 'backspace'], 'win32')).toEqual(['ctrl', 'backspace']);
  });

  it('detects contextual modal confirmation risk and high-risk shortcuts', () => {
    const destructiveDialog = JSON.stringify({
      elements: [
        { ref: 'w1', role: 'AXSheet', label: 'Permanently delete account?' },
        { ref: 'r1', role: 'AXButton', label: 'OK', bounds: { x: 100, y: 100, width: 80, height: 30 } },
      ],
    });
    const modalRisk = assessComputerActionRisk({ kind: 'activate', ref: 'r1' }, destructiveDialog);
    expect(modalRisk.highRisk).toBe(true);
    expect(modalRisk.category).toBe('destructive');

    const sendShortcutRisk = assessComputerActionRisk({ kind: 'pressKeys', keys: ['cmd', 'return'] });
    expect(sendShortcutRisk.highRisk).toBe(true);
    expect(sendShortcutRisk.category).toBe('external_send');

    const deleteShortcutRisk = assessComputerActionRisk({ kind: 'pressKeys', keys: ['cmd', 'backspace'] });
    expect(deleteShortcutRisk.highRisk).toBe(true);
    expect(deleteShortcutRisk.category).toBe('destructive');
  });

  it('detects N-step oscillation cycles and retains bounded cross-window observation memory', () => {
    const state = new ComputerTaskState();
    const obsA = {
      id: 'o1', sessionId: 's1', brokerEpoch: 'e1', generation: 1, capturedAt: Date.now(),
      target: { appId: 'app', pid: 1, processIdentity: 'p1', windowId: 'w1', width: 800, height: 600, geometryRevision: 'g1' },
      imageWidth: 800, imageHeight: 600, summary: '{}', stateDigest: 'state-A', layoutDigest: 'state-A',
    };
    const obsB = { ...obsA, id: 'o2', stateDigest: 'state-B', layoutDigest: 'state-B' };
    const clickA = { kind: 'click' as const, point: { x: 10, y: 10 }, button: 'left' as const, count: 1 as const };
    const clickB = { kind: 'click' as const, point: { x: 20, y: 20 }, button: 'left' as const, count: 1 as const };
    const receipt = { actionId: 'a', dispatch: 'completed' as const, outcome: 'applied' as const, verification: 'visual' as const };

    // Simulate A -> B -> A -> B oscillation
    state.record('g', clickA, obsA, receipt, obsB);
    state.record('g', clickB, obsB, receipt, obsA);
    state.record('g', clickA, obsA, receipt, obsB);
    state.record('g', clickB, obsB, receipt, obsA);
    expect(() => state.assertProgress(clickA, obsA)).toThrow('COMPUTER_NO_PROGRESS');

    state.addNote('requirement', 'Export report.pdf to Desktop');
    state.addNote('progress', 'Generated PDF page 1..20');
    expect(state.notes).toHaveLength(2);
  });

  it('retains a bounded 3-frame sliding ephemeral visual window per owner', async () => {
    const owner = 'sliding-owner';
    bindComputerAgentTurn(owner, 'run-1', {
      id: 'm', provider: 'test', api: 'openai-completions', baseUrl: 'https://model.test/v1', input: ['text', 'image'],
    } as never);
    retainComputerFrame(owner, 'call-1', new Uint8Array([1]), 'image/png');
    retainComputerFrame(owner, 'call-2', new Uint8Array([2]), 'image/png');
    retainComputerFrame(owner, 'call-3', new Uint8Array([3]), 'image/png');
    retainComputerFrame(owner, 'call-4', new Uint8Array([4]), 'image/png');
    expect(computerImagesForRequest(owner, 'run-1', 'call-1')).toHaveLength(0);
    expect(computerImagesForRequest(owner, 'run-1', 'call-2')).toHaveLength(1);
    expect(computerImagesForRequest(owner, 'run-1', 'call-4')).toHaveLength(1);
    await endComputerAgentTurn(owner, 'run-1');
    expect(computerImagesForRequest(owner, 'run-1', 'call-4')).toHaveLength(0);
  });

  it('recognizes Anthropic/Gemini/Grounder profiles and falls back cleanly when models.computerGrounding is unset', async () => {
    expect(computerModelProfile({ api: 'anthropic-messages', input: ['text', 'image'] })).toBe('anthropic-computer-v1');
    expect(computerModelProfile({ api: 'google-generative-ai', input: ['text', 'image'] })).toBe('gemini-computer-v1');
    expect(isComputerGroundingModel({ api: 'openai-completions', input: ['text', 'image'], computerUse: { profile: 'grounder-v1' } })).toBe(true);

    const fallback = await locateVisualElement({
      description: 'Green export icon',
      image: new Uint8Array([1, 2, 3]),
      mimeType: 'image/png',
      width: 800,
      height: 600,
    });
    expect(fallback.status).toBe('fallback_main_model');
    if (fallback.status === 'fallback_main_model') {
      expect(fallback.reason).toBe('grounding_model_unconfigured');
    }
  });

  it('supports AnthropicComputerAdapter with prompt caching and 1x transient 503 retry', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(Response.json({
        content: [{ type: 'tool_use', name: 'computer', input: { action: 'left_click', coordinate: [120, 240] } }],
      }));
    const adapter = createComputerModelAdapter({
      modelId: 'claude-sonnet-4-5',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-test',
      profile: 'anthropic-computer-v1',
    }, fetchMock);
    expect(adapter).toBeInstanceOf(AnthropicComputerAdapter);

    const proposal = await adapter.predict({
      goal: 'Click Save',
      image: new Uint8Array([1, 2, 3]),
      mimeType: 'image/png',
      width: 800,
      height: 600,
      summary: '{}',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(proposal).toEqual({
      kind: 'action',
      action: { kind: 'click', point: { x: 120, y: 240 }, button: 'left', count: 1 },
    });
  });

  it('supports HCU broker multi-window workspace, ax_batch with AX Diff, gui_zoom, and live-layout guard', async () => {
    const target1 = { appId: 'com.app.one', pid: 100, processIdentity: 'p100', windowId: 'w1', width: 800, height: 600, geometryRevision: 'g1' };
    const target2 = { appId: 'com.app.two', pid: 200, processIdentity: 'p200', windowId: 'w2', width: 800, height: 600, geometryRevision: 'g2' };
    let observeCalls = 0;
    let layoutChanged = false;
    const driver: ComputerDriver = {
      discover: vi.fn().mockResolvedValue([
        { appId: 'com.app.one', name: 'App One', running: true },
        { appId: 'com.app.two', name: 'App Two', running: true },
      ]),
      resolveTarget: vi.fn().mockImplementation(async (appId: string) => appId === 'com.app.one' ? target1 : target2),
      observe: vi.fn().mockImplementation(async (target) => {
        observeCalls++;
        return {
          target,
          summary: JSON.stringify({ elements: [{ ref: 'r1', role: 'AXTextField', label: 'Title' }], truncated: false }),
          stateDigest: `pixel-changes-every-frame-${observeCalls}`,
          layoutDigest: `${layoutChanged ? 'changed' : 'stable'}-layout-${target.windowId}`,
          image: new Uint8Array([1, 2, 3]),
          mimeType: 'image/png',
          imageWidth: 800,
          imageHeight: 600,
        };
      }),
      perform: vi.fn().mockResolvedValue(undefined),
      axQuery: vi.fn().mockResolvedValue({ elementsComplete: true, elements: [{ ref: 'r1', role: 'AXButton', label: 'Save' }] }),
      inspectAxActionContext: vi.fn().mockResolvedValue({
        layoutDigest: 'fresh-ax-layout',
        summary: JSON.stringify({ elements: [{ ref: 'r1', role: 'AXButton', label: 'Save' }] }),
      }),
      axBatch: vi.fn().mockResolvedValue({
        ok: true,
        steps: [{ index: 0, dispatch: 'completed' }],
        diff: { added: [], removed: [], changed: [{ ref: 'r1', afterValue: 'Done' }], focusChanged: false, windowBoundsChanged: false },
      }),
      guiZoom: vi.fn().mockResolvedValue({
        bytes: new Uint8Array([9, 8, 7]), mimeType: 'image/png', width: 256, height: 256, scaleFactor: 2,
        imageToWindow: [0.5, 0, 0, 0.5, 100, 100], region: { x: 100, y: 100, width: 128, height: 128 },
      }),
      stop: vi.fn().mockResolvedValue(undefined),
    };
    const requestApproval = vi.fn(async (_request: ComputerApproval) => true);
    const broker = new ComputerBroker(driver, {
      requestApproval,
      isVisible: () => true,
    }, { enabled: true });

    const disc = await broker.command({ op: 'discover', sessionId: 'd1', owner: 'o1', query: '' });
    const ref1 = disc.apps![0].appRef;
    const ref2 = disc.apps![1].appRef;
    const opened = await broker.command({
      op: 'open', sessionId: 's1', owner: 'o1', appRef: ref1, mode: 'control', prepare: false,
      model: { modelRef: 'test/m', profile: 'structured-tools-v1', origin: 'https://m.test', runtimeLocation: 'local' },
    });
    expect(opened.status).toBe('ready');

    // HCU layoutDigest skips the 6-frame editable pixel stability polling (only 1 observe call!)
    const obs = await broker.command({ op: 'observe', sessionId: 's1', owner: 'o1' });
    expect(observeCalls).toBe(1);
    expect(obs.observation?.layoutDigest).toBe('stable-layout-w1');
    layoutChanged = true;
    const stale = await broker.command({ op: 'act', owner: 'o1', sessionId: 's1', envelope: {
      actionId: 'stale', sessionId: 's1', observationId: obs.observation!.id,
      brokerEpoch: obs.brokerEpoch, generation: obs.generation, grantId: obs.grantId!,
      deadlineAt: Date.now() + 5000, action: { kind: 'click', point: { x: 10, y: 10 }, button: 'left', count: 1 },
    } });
    expect(stale.errorCode).toBe('COMPUTER_OBSERVATION_CHANGED');
    expect(driver.perform).not.toHaveBeenCalled();

    // Multi-window attach + switch without closing session
    const added = await broker.command({ op: 'add_window', sessionId: 's1', owner: 'o1', appRef: ref2, prepare: false });
    expect(added.boundTargets).toHaveLength(2);
    expect(added.activeTargetKey).toBe('com.app.two:w2');
    const switched = await broker.command({ op: 'switch_window', sessionId: 's1', owner: 'o1', targetKey: 'com.app.one:w1' });
    expect(switched.activeTargetKey).toBe('com.app.one:w1');

    // Native ax_batch returns AX diff
    const batch = await broker.command({
      op: 'ax_batch', sessionId: 's1', owner: 'o1', actionId: 'act-1', generation: opened.generation, grantId: opened.grantId!,
      steps: [{ kind: 'activate', ref: 'r1' }],
    });
    expect(batch.receipt?.dispatch).toBe('completed');
    expect(batch.axDiff).toBeDefined();
    expect(requestApproval).toHaveBeenLastCalledWith(expect.objectContaining({
      target: target1, observationSummary: expect.stringContaining('Save'),
    }), expect.any(AbortSignal));
    expect(driver.axBatch).toHaveBeenLastCalledWith(target1, [{ kind: 'activate', ref: 'r1' }], expect.any(AbortSignal), 'fresh-ax-layout');
    await expect(broker.command({
      op: 'ax_batch', sessionId: 's1', owner: 'o1', actionId: 'stale-ref', generation: opened.generation, grantId: opened.grantId!,
      steps: [{ kind: 'activate', ref: 'unknown' }],
    })).rejects.toThrow('COMPUTER_STALE_ELEMENT_REF');
    expect(driver.axBatch).toHaveBeenCalledTimes(1);

    // Native Retina gui_zoom returns 1:1 frame
    const zoomed = await broker.command({
      op: 'gui_zoom', sessionId: 's1', owner: 'o1', region: { x: 100, y: 100, width: 128, height: 128 },
    });
    expect(zoomed.zoom?.scaleFactor).toBe(2);
    expect(zoomed.frame?.bytes.byteLength).toBe(3);

    await broker.dispose();
  });
});
