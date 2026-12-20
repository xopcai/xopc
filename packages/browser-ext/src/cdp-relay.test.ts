import { beforeEach, describe, expect, it, vi } from 'vitest';

const cdpMocks = vi.hoisted(() => ({
  ensureAttached: vi.fn(async () => {}),
  detach: vi.fn(async () => {}),
  assertTabControl: vi.fn(async () => {}),
  sendCommand: vi.fn(async () => ({ frameTree: { frame: { id: 'F1' } } })),
  onTabCdpEvent: vi.fn(() => () => {}),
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
});
