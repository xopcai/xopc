import { beforeEach, describe, expect, it, vi } from 'vitest';

const cdpMocks = vi.hoisted(() => ({
  ensureAttached: vi.fn(async () => {}),
  detach: vi.fn(async () => {}),
  assertTabControl: vi.fn(async () => {}),
  sendCommand: vi.fn(async () => ({ frameTree: { frame: { id: 'F1' } } })),
  sendCommandIfAttached: vi.fn(async () => undefined),
  onTabCdpEvent: vi.fn((_tabId: number, _handler: (m: string, p: unknown) => void) => () => {}),
  isDebuggableUrl: vi.fn((url?: string) => !url || url.startsWith('http')),
}));

vi.mock('./cdp', () => cdpMocks);

import { detachAllRelayTabs, executeExtensionRelayInput } from './cdp-relay';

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
});
