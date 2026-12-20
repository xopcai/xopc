import { describe, expect, it, vi } from 'vitest';

import type { RealtimeExtensionBrowserProvider } from '../../providers/realtime-extension.js';
import { ExtensionDriver } from '../extension-driver.js';

describe('ExtensionDriver', () => {
  it('sends the runtime-owned session id to the extension', async () => {
    const send = vi.fn().mockResolvedValue({
      id: 'command-1',
      result: {
        ok: true,
        receipt: { action: 'navigate', risk: 'read', durationMs: 1, verified: true },
      },
    });
    const provider = {
      start: vi.fn(),
      waitForConnection: vi.fn(),
      send,
    } as unknown as RealtimeExtensionBrowserProvider;
    const driver = new ExtensionDriver(provider, 1_000, true, vi.fn());

    await driver.navigate('runtime-session', {
      action: 'navigate',
      sessionId: '',
      url: 'https://www.google.com/',
    });

    expect(send).toHaveBeenCalledWith({
      action: 'navigate',
      sessionId: 'runtime-session',
      url: 'https://www.google.com/',
    }, 1_000, true, undefined);
  });

  it('exposes a live interactive handle once an extension endpoint is bound', async () => {
    const send = vi.fn().mockImplementation(async (input: { action: string; origin?: string }) => {
      if (input.action === 'navigate') {
        return {
          id: 'cmd-nav',
          connectionId: 'ep-chrome-1',
          result: {
            ok: true,
            receipt: {
              action: 'navigate',
              risk: 'read',
              durationMs: 12,
              verified: true,
              observation: {
                url: 'https://kyfw.12306.cn/otn/resources/login.html',
                title: '12306 登录',
                tabId: '101',
                documentId: 'doc-1',
                revision: 1,
                viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0 },
                nodes: [],
                changes: { added: [], changed: [], removed: [] },
              },
            },
          },
        };
      }
      if (input.action === 'live_frame') {
        return {
          id: 'cmd-frame',
          connectionId: 'ep-chrome-1',
          result: {
            ok: true,
            receipt: {
              action: 'live_frame',
              risk: 'read',
              durationMs: 10,
              verified: true,
              live: {
                frameBase64: Buffer.from('jpeg-bytes').toString('base64'),
                width: 1280,
                height: 800,
                url: 'https://kyfw.12306.cn/otn/resources/login.html',
                title: '12306 登录',
                activeTabId: '101',
                tabs: [{ tabId: '101', url: 'https://kyfw.12306.cn/otn/resources/login.html', title: '12306 登录', active: true }],
              },
            },
          },
        };
      }
      if (input.action === 'live_input') {
        return {
          id: 'cmd-input',
          connectionId: 'ep-chrome-1',
          result: {
            ok: true,
            receipt: { action: 'live_input', risk: 'read', durationMs: 5, verified: true, live: {} },
          },
        };
      }
      if (input.action === 'live_vault_fill') {
        return {
          id: 'cmd-vault',
          connectionId: 'ep-chrome-1',
          result: {
            ok: true,
            receipt: {
              action: 'live_vault_fill',
              risk: 'read',
              durationMs: 5,
              verified: true,
              live: { filledUsername: true, filledPassword: true },
            },
          },
        };
      }
      if (input.action === 'live_viewport') {
        return {
          id: 'cmd-vp',
          connectionId: 'ep-chrome-1',
          result: {
            ok: true,
            receipt: {
              action: 'live_viewport',
              risk: 'read',
              durationMs: 5,
              verified: true,
              live: { width: 390, height: 844, dpr: 2, preset: 'mobile' },
            },
          },
        };
      }
      return {
        id: 'cmd-other',
        connectionId: 'ep-chrome-1',
        result: { ok: true, receipt: { action: input.action, risk: 'read', durationMs: 1, verified: true } },
      };
    });

    const provider = {
      start: vi.fn(),
      waitForConnection: vi.fn(),
      send,
    } as unknown as RealtimeExtensionBrowserProvider;
    const driver = new ExtensionDriver(provider, 2_000, true, vi.fn());

    expect(driver.getLiveHandle('sess-1')).toBeUndefined();

    await driver.navigate('sess-1', {
      action: 'navigate',
      sessionId: 'sess-1',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
    });

    const handle = driver.getLiveHandle('sess-1');
    expect(handle).toBeDefined();
    expect(handle?.getUrl()).toBe('https://kyfw.12306.cn/otn/resources/login.html');
    expect(handle?.getActiveTabId?.()).toBe('101');

    const frames: Array<{ width: number; height: number; bytes: Uint8Array }> = [];
    const stopScreencast = await handle!.startScreencast((frame) => frames.push(frame));
    await vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(1));
    await stopScreencast();
    expect(frames[0]?.width).toBe(1280);
    expect(Buffer.from(frames[0]!.bytes).toString('utf8')).toBe('jpeg-bytes');

    await handle!.dispatchInput({ kind: 'pointer', phase: 'click', x: 0.5, y: 0.5 });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'live_input',
        sessionId: 'sess-1',
        target: { kind: 'endpoint', endpointId: 'ep-chrome-1' },
        event: { kind: 'pointer', phase: 'click', x: 0.5, y: 0.5 },
      }),
      2_000,
      false,
    );

    const filled = await handle!.fillCredentials?.('https://kyfw.12306.cn', {
      username: 'alice',
      password: 'secret-password',
    });
    expect(filled).toEqual({ filledUsername: true, filledPassword: true });

    const vp = await handle!.setViewportPreset?.('mobile');
    expect(vp).toMatchObject({ width: 390, height: 844, dpr: 2, preset: 'mobile' });

    await driver.closeSession('sess-1');
    expect(driver.getLiveHandle('sess-1')).toBeUndefined();
  });

  it('stops screencast and focus polling when an older extension does not support live actions', async () => {
    vi.useFakeTimers();
    try {
      let liveFrameCalls = 0;
      let liveFocusCalls = 0;
      const send = vi.fn().mockImplementation(async (input: { action: string }) => {
        if (input.action === 'navigate') {
          return {
            id: 'cmd-nav',
            connectionId: 'ep-old-ext',
            result: {
              ok: true,
              receipt: { action: 'navigate', risk: 'read', durationMs: 5, verified: true },
            },
          };
        }
        if (input.action === 'live_frame') {
          liveFrameCalls += 1;
          return {
            id: `cmd-frame-${liveFrameCalls}`,
            connectionId: 'ep-old-ext',
            result: {
              ok: false,
              error: {
                code: 'INVALID_INPUT',
                message: 'Action "live_frame" is not supported by the Chrome extension driver.',
              },
            },
          };
        }
        if (input.action === 'live_focus') {
          liveFocusCalls += 1;
          return {
            id: `cmd-focus-${liveFocusCalls}`,
            connectionId: 'ep-old-ext',
            result: {
              ok: false,
              error: {
                code: 'INVALID_INPUT',
                message: 'Action "live_focus" is not supported by the Chrome extension driver.',
              },
            },
          };
        }
        return {
          id: 'cmd-other',
          connectionId: 'ep-old-ext',
          result: { ok: true, receipt: { action: input.action, risk: 'read', durationMs: 1, verified: true } },
        };
      });

      const provider = {
        start: vi.fn(),
        waitForConnection: vi.fn(),
        send,
      } as unknown as RealtimeExtensionBrowserProvider;
      const driver = new ExtensionDriver(provider, 2_000, true, vi.fn());

      await driver.navigate('sess-old', {
        action: 'navigate',
        sessionId: 'sess-old',
        url: 'https://example.com/',
      });

      const handle = driver.getLiveHandle('sess-old')!;
      const stopScreencast = await handle.startScreencast(vi.fn());
      const stopFocus = await handle.startFocusProbe!(vi.fn());

      await vi.advanceTimersByTimeAsync(2_000);
      expect(liveFrameCalls).toBe(1);
      expect(liveFocusCalls).toBe(1);

      await stopScreencast();
      await stopFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits client-side vector overlay telemetry and clears hasInPageOverlay once extension confirms overlaySuppressed', async () => {
    const send = vi.fn().mockImplementation(async (input: { action: string }) => {
      if (input.action === 'navigate') {
        return {
          id: 'cmd-nav',
          connectionId: 'ep-ext-vec',
          result: {
            ok: true,
            receipt: {
              action: 'navigate',
              risk: 'read',
              durationMs: 10,
              verified: true,
              observation: {
                sessionId: 'sess-vec',
                tabId: '101',
                revision: 1,
                documentId: 'doc-1',
                url: 'https://kyfw.12306.cn/',
                title: '12306',
                nodes: [
                  { ref: 'xopc-e1', role: 'button', name: '查询', states: [], bounds: { x: 960, y: 180, width: 88, height: 32 } },
                ],
                changes: { added: [], changed: [], removed: [] },
              },
            },
          },
        };
      }
      if (input.action === 'live_frame') {
        return {
          id: 'cmd-frame',
          connectionId: 'ep-ext-vec',
          result: {
            ok: true,
            receipt: {
              action: 'live_frame',
              risk: 'read',
              durationMs: 8,
              verified: true,
              live: {
                frameBase64: Buffer.from('jpeg-clean').toString('base64'),
                width: 1280,
                height: 720,
                overlaySuppressed: true,
              },
            },
          },
        };
      }
      return {
        id: 'cmd-ok',
        connectionId: 'ep-ext-vec',
        result: { ok: true, receipt: { action: input.action, risk: 'read', durationMs: 2, verified: true } },
      };
    });

    const provider = {
      start: vi.fn(),
      waitForConnection: vi.fn(),
      send,
    } as unknown as RealtimeExtensionBrowserProvider;
    const driver = new ExtensionDriver(provider, 2_000, true, vi.fn());

    await driver.navigate('sess-vec', { action: 'navigate', sessionId: 'sess-vec', url: 'https://kyfw.12306.cn/' });
    const handle = driver.getLiveHandle('sess-vec')!;
    expect(handle.hasInPageOverlay?.()).toBe(true);

    const overlays: unknown[] = [];
    const unsub = handle.subscribeOverlay?.((s) => overlays.push(s));

    const stop = await handle.startScreencast(vi.fn());
    await vi.waitFor(() => expect(handle.hasInPageOverlay?.()).toBe(false));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'live_frame', suppressOverlay: true }),
      expect.any(Number),
      false,
    );

    await driver.perform('sess-vec', { action: 'click', revision: 1, ref: 'xopc-e1' });
    expect(overlays).toContainEqual(expect.objectContaining({
      phase: 'acting',
      label: 'Clicking...',
      x: 1004,
      y: 196,
      targetRect: { x: 960, y: 180, width: 88, height: 32 },
      ripple: true,
    }));

    unsub?.();
    await stop();
    expect(handle.hasInPageOverlay?.()).toBe(true);
  });
});
