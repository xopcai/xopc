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
});
