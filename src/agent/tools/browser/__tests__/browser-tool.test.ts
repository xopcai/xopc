import { describe, expect, it, vi } from 'vitest';

import type { BrowserSessionManager } from '../../../../browser/engine/browser-session-manager.js';
import { createBrowserTool } from '../tool/browser-tool.js';

describe('createBrowserTool', () => {
  it('registers as single "browser" tool and delegates script execution', async () => {
    const executeScript = vi.fn(async () => ({
      ok: true,
      sessionId: 'sess-1',
      backendKind: 'playwright' as const,
      factsHeader: '[Browser | playwright | https://example.com]',
      text: '[Browser | playwright | https://example.com]\nResult: "Example Domain"',
      images: [],
    }));
    const sessionManager = {
      getSessionId: () => undefined,
      executeScript,
    } as unknown as BrowserSessionManager;

    const tool = createBrowserTool({
      sessionManager,
      getTaskId: () => 'conv-1',
      getReadiness: async () => null,
    });

    expect(tool.name).toBe('browser');
    const res = await tool.execute('tc-1', { code: 'return await page.title();' });
    expect(executeScript).toHaveBeenCalledWith('conv-1', expect.objectContaining({
      code: 'return await page.title();',
    }));
    expect(res.details).toMatchObject({ ok: true, browserSessionId: 'sess-1', backend: 'playwright' });
    expect(res.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Example Domain') });
  });

  it('returns browser_not_ready when readiness fails before session launch', async () => {
    const executeScript = vi.fn();
    const sessionManager = {
      getSessionId: () => undefined,
      executeScript,
    } as unknown as BrowserSessionManager;

    const tool = createBrowserTool({
      sessionManager,
      getTaskId: () => 'conv-2',
      getReadiness: async () => ({
        code: 'DRIVER_UNAVAILABLE',
        message: 'Chromium not installed',
        hint: 'Run npx playwright install chromium',
      }),
    });

    const res = await tool.execute('tc-2', { code: 'return 1;' });
    expect(executeScript).not.toHaveBeenCalled();
    expect(res.details).toMatchObject({ ok: false, kind: 'browser_not_ready' });
  });

  it('surfaces browser_assistance_required on user.takeover()', async () => {
    const sessionManager = {
      getSessionId: () => 'sess-3',
      executeScript: vi.fn(async () => ({
        ok: false,
        sessionId: 'sess-3',
        backendKind: 'electron_managed' as const,
        factsHeader: '[Browser | electron_managed | https://bank.example/login]',
        text: '',
        images: [],
        takeover: {
          category: 'mfa' as const,
          reason: 'Enter SMS verification code',
          url: 'https://bank.example/login',
          title: 'Verify',
        },
      })),
    } as unknown as BrowserSessionManager;

    const tool = createBrowserTool({
      sessionManager,
      getTaskId: () => 'conv-3',
    });

    const res = await tool.execute('tc-3', { code: 'await user.takeover({ category: "mfa", reason: "Enter SMS verification code" });' });
    expect(res.details).toMatchObject({
      ok: false,
      kind: 'browser_assistance_required',
      category: 'mfa',
      reason: 'Enter SMS verification code',
      browserSessionId: 'sess-3',
    });
  });
});
