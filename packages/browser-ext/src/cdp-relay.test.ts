import { beforeEach, describe, expect, it, vi } from 'vitest';

const cdpMocks = vi.hoisted(() => ({
  ensureAttached: vi.fn(async () => {}),
  ensureFocusEmulation: vi.fn(async () => {}),
  clearFocusEmulation: vi.fn(async () => {}),
  detach: vi.fn(async () => {}),
  assertTabControl: vi.fn(async () => {}),
  sendCommand: vi.fn(async (): Promise<unknown> => ({ frameTree: { frame: { id: 'F1' } } })),
  sendCommandIfAttached: vi.fn(async () => undefined),
  onTabCdpEvent: vi.fn((_tabId: number, _handler: (m: string, p: unknown) => void) => () => {}),
  clearPreEnabledRuntime: vi.fn(),
  refreshPreEnabledRuntime: vi.fn(async () => false),
  isDebuggableUrl: vi.fn((url?: string) => !url || url.startsWith('http')),
}));

vi.mock('./cdp', () => cdpMocks);

import { detachAllRelayTabs, executeExtensionRelayInput, wrapRelayResult } from './cdp-relay';

describe('Chrome Extension CDP Relay', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await detachAllRelayTabs();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      tabs: {
        query: vi.fn(async () => [
          { id: 10, url: 'https://example.com', title: 'Example', active: true, windowId: 1 },
          { id: 11, url: 'chrome://settings', title: 'Settings', active: false, windowId: 1 },
        ]),
        create: vi.fn(async ({ url }: { url: string }) => ({ id: 12, url, title: '', active: false, windowId: 1 })),
        update: vi.fn(async (tabId: number) => ({ id: tabId, windowId: 1 })),
        remove: vi.fn(async () => {}),
      },
      windows: {
        update: vi.fn(async () => {}),
      },
    };
  });

  it('lists debuggable tabs, creates tabs, forwards CDP commands, and piggybacks CDP events', async () => {
    let emitCdpEvent: ((method: string, params: unknown) => void) | undefined;
    cdpMocks.onTabCdpEvent.mockImplementation((_tabId: number, handler: (m: string, p: unknown) => void) => {
      emitCdpEvent = handler;
      return () => {};
    });

    const listed = await executeExtensionRelayInput({ action: 'cdp_relay', op: 'list_tabs' });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.tabs).toEqual([
        { tabId: '10', url: 'https://example.com', title: 'Example', active: true },
      ]);
    }

    const cmd = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'Page.getFrameTree',
      params: {},
    });
    expect(cmd.ok).toBe(true);
    expect(cdpMocks.sendCommand).toHaveBeenCalledWith(10, 'Page.getFrameTree', {});

    emitCdpEvent?.('Page.loadEventFired', { timestamp: 123 });
    const polled = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 50,
    });
    expect(polled.ok).toBe(true);
    if (polled.ok) {
      expect(polled.data.events).toEqual([
        { tabId: '10', method: 'Page.loadEventFired', params: { timestamp: 123 } },
      ]);
    }
  });

  it('coalesces Page.screencastFrame per tab, acks superseded frames, and propagates tab close', async () => {
    let emitCdpEvent: ((method: string, params: unknown) => void) | undefined;
    let onTabRemoved: ((tabId: number) => void) | undefined;
    cdpMocks.onTabCdpEvent.mockImplementation((_tabId: number, handler: (m: string, p: unknown) => void) => {
      emitCdpEvent = handler;
      return () => {};
    });
    (globalThis as unknown as { chrome: { tabs: { onRemoved: { addListener: (fn: (id: number) => void) => void } } } }).chrome.tabs.onRemoved = {
      addListener: (fn: (id: number) => void) => { onTabRemoved = fn; },
    };

    await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'Page.enable',
      params: {},
    });

    emitCdpEvent?.('Page.screencastFrame', { sessionId: 1, data: 'frame-1' });
    emitCdpEvent?.('Page.frameNavigated', { frame: { url: 'https://example.com/a' } });
    emitCdpEvent?.('Page.screencastFrame', { sessionId: 2, data: 'frame-2' });

    expect(cdpMocks.sendCommandIfAttached).toHaveBeenCalledWith(10, 'Page.screencastFrameAck', { sessionId: 1 });

    const polled = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 50,
    });
    expect(polled.ok).toBe(true);
    if (polled.ok) {
      expect(polled.data.events).toEqual([
        { tabId: '10', method: 'Page.frameNavigated', params: { frame: { url: 'https://example.com/a' } } },
        { tabId: '10', method: 'Page.screencastFrame', params: { sessionId: 2, data: 'frame-2' } },
      ]);
    }

    onTabRemoved?.(10);
    const closedPoll = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 50,
    });
    expect(closedPoll.ok).toBe(true);
    if (closedPoll.ok) {
      expect(closedPoll.data.events).toEqual([
        { tabId: '10', method: 'xopc.tabClosed', params: { reason: 'tab_removed' } },
      ]);
    }
  });

  it('targets explicit tabId for live_vault_fill and exposes receipt.live in wrapped result', async () => {
    (globalThis as unknown as { chrome: { tabs: Record<string, unknown> } }).chrome.tabs.get = vi.fn(
      async (id: number) => ({ id, url: 'https://kyfw.12306.cn/otn/resources/login.html', windowId: 1 }),
    );
    cdpMocks.sendCommand
      .mockResolvedValueOnce({ frameTree: { frame: { id: 'F42' } } })
      .mockResolvedValueOnce({ executionContextId: 77 })
      .mockResolvedValueOnce({ result: { value: { filledUsername: true, filledPassword: true } } });

    const outcome = await executeExtensionRelayInput({
      action: 'live_vault_fill',
      tabId: 42,
      origin: 'https://kyfw.12306.cn',
      kind: 'credentials',
      script: '(() => ({ filledUsername: true, filledPassword: true }))()',
    });
    expect(outcome.ok).toBe(true);
    expect(cdpMocks.ensureAttached).toHaveBeenCalledWith(42);
    expect(cdpMocks.sendCommand).toHaveBeenCalledWith(42, 'Page.getFrameTree', {});
    expect(cdpMocks.sendCommand).toHaveBeenCalledWith(
      42,
      'Runtime.evaluate',
      expect.objectContaining({ contextId: 77 }),
    );

    const wrapped = wrapRelayResult('live_vault_fill', outcome) as unknown as {
      ok: boolean;
      receipt?: {
        live?: { filledUsername?: boolean; filledPassword?: boolean };
        data?: { vault?: { filledUsername?: boolean; filledPassword?: boolean } };
      };
    };
    expect(wrapped.ok).toBe(true);
    expect(wrapped.receipt?.live).toEqual({ filledUsername: true, filledPassword: true });
    expect(wrapped.receipt?.data?.vault).toEqual({ filledUsername: true, filledPassword: true });
  });

  it('rejects live_vault_fill with BLOCKED_URL on origin drift and SESSION_NOT_FOUND when tab closed', async () => {
    (globalThis as unknown as { chrome: { tabs: Record<string, unknown> } }).chrome.tabs.get = vi.fn(
      async (id: number) => {
        if (id === 99) throw new Error('No tab with id: 99');
        return { id, url: 'https://phishing.example/login', windowId: 1 };
      },
    );

    const mismatch = await executeExtensionRelayInput({
      action: 'live_vault_fill',
      tabId: 42,
      origin: 'https://kyfw.12306.cn',
      kind: 'credentials',
      script: '(() => ({ filledUsername: true, filledPassword: true }))()',
    });
    expect(mismatch).toMatchObject({ ok: false, code: 'BLOCKED_URL' });
    expect(cdpMocks.ensureAttached).not.toHaveBeenCalled();

    const closed = await executeExtensionRelayInput({
      action: 'live_vault_fill',
      tabId: 99,
      origin: 'https://kyfw.12306.cn',
      kind: 'credentials',
      script: '(() => ({ filledUsername: true, filledPassword: true }))()',
    });
    expect(closed).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
  });

  it('bounds drained events under the WS frame budget without losing overflow or screencast frames', async () => {
    let emitCdpEvent: ((method: string, params: unknown) => void) | undefined;
    cdpMocks.onTabCdpEvent.mockImplementation((_tabId: number, handler: (m: string, p: unknown) => void) => {
      emitCdpEvent = handler;
      return () => {};
    });

    await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'Page.enable',
      params: {},
    });

    // High-volume noisy events are dropped early.
    emitCdpEvent?.('Network.dataReceived', { dataLength: 9999 });
    // Large events exceeding one frame budget are split cleanly across polls.
    const bigChunk = 'x'.repeat(90_000);
    emitCdpEvent?.('Runtime.consoleAPICalled', { text: bigChunk, seq: 1 });
    emitCdpEvent?.('Runtime.consoleAPICalled', { text: bigChunk, seq: 2 });
    emitCdpEvent?.('Page.screencastFrame', { sessionId: 5, data: 'a'.repeat(50_000) });

    const firstPoll = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 10,
    });
    expect(firstPoll.ok).toBe(true);
    const secondPoll = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 10,
    });
    expect(secondPoll.ok).toBe(true);
    const thirdPoll = await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'poll_events',
      waitMs: 10,
    });
    expect(thirdPoll.ok).toBe(true);

    const allMethods = [
      ...(firstPoll.ok ? (firstPoll.data.events as Array<{ method: string }>) : []),
      ...(secondPoll.ok ? (secondPoll.data.events as Array<{ method: string }>) : []),
      ...(thirdPoll.ok ? (thirdPoll.data.events as Array<{ method: string }>) : []),
    ].map((e) => e.method);
    expect(allMethods).not.toContain('Network.dataReceived');
    expect(allMethods.filter((m) => m === 'Runtime.consoleAPICalled')).toHaveLength(2);
    expect(allMethods).toContain('Page.screencastFrame');
  });

  it('enables focus emulation for Input.* and DOM.focus, clears it on live_focus_tab, and skips discarded tabs', async () => {
    (globalThis as unknown as { chrome: { tabs: { query: ReturnType<typeof vi.fn> } } }).chrome.tabs.query = vi.fn(async () => [
      { id: 10, url: 'https://kyfw.12306.cn', title: '12306', active: true, discarded: false, windowId: 1 },
      { id: 12, url: 'https://discarded.example', title: 'Sleeping', active: false, discarded: true, windowId: 1 },
    ]);

    const listed = await executeExtensionRelayInput({ action: 'cdp_relay', op: 'list_tabs' });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.tabs).toEqual([
        { tabId: '10', url: 'https://kyfw.12306.cn', title: '12306', active: true },
      ]);
    }

    await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'Page.getFrameTree',
      params: {},
    });
    expect(cdpMocks.ensureFocusEmulation).not.toHaveBeenCalled();

    await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'DOM.focus',
      params: { backendNodeId: 7 },
    });
    await executeExtensionRelayInput({
      action: 'cdp_relay',
      op: 'send_command',
      tabId: '10',
      method: 'Input.insertText',
      params: { text: 'hello' },
    });
    expect(cdpMocks.ensureFocusEmulation).toHaveBeenCalledTimes(2);
    expect(cdpMocks.ensureFocusEmulation).toHaveBeenCalledWith(10);

    await executeExtensionRelayInput({
      action: 'live_focus_tab',
      sessionId: 'bs_1',
      tabId: 10,
    });
    expect(cdpMocks.clearFocusEmulation).toHaveBeenCalledWith(10);
  });
});
