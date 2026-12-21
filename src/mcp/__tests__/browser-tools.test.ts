import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { BrowserSessionManager } from '../../browser/engine/browser-session-manager.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { mcpBrowserTools, registerBrowserTools } from '../browser-tools.js';

beforeAll(() => openXopcDatabase({ path: ':memory:' }));
afterAll(() => closeXopcDatabase());

function createDispatcher(opts: {
  enabled?: boolean;
  sessionManager?: BrowserSessionManager;
}) {
  const dispatcher = new CapabilityDispatcher();
  const cfg = ConfigSchema.parse({ browser: { enabled: opts.enabled ?? true } });
  registerBrowserTools(dispatcher, {
    getConfig: () => cfg,
    getBrowserRuntime: () => opts.sessionManager,
  });
  return dispatcher;
}

describe('MCP browser tools (CodeAct)', () => {
  it('exposes xopc.browser.read and xopc.browser.act schemas', () => {
    expect(Object.keys(mcpBrowserTools)).toEqual(['xopc.browser.read', 'xopc.browser.act']);
    expect(mcpBrowserTools['xopc.browser.read'].scope).toBe('workspace.read');
    expect(mcpBrowserTools['xopc.browser.act'].scope).toBe('workspace.write');
  });

  it('rejects calls when browser is disabled in config', async () => {
    const dispatcher = createDispatcher({ enabled: false });
    await expect(
      dispatcher.call(
        'xopc.browser.read',
        {},
        {
          surface: 'mcp',
          principalId: 'mcp-client-1',
          scopes: ['workspace.read'],
        authorize: () => true,
        },
      ),
    ).rejects.toThrow(/disabled/i);
  });

  it('limits workspace.read to a host-owned snapshot of an existing session', async () => {
    const executeScript = vi.fn(async () => ({ ok: true, text: 'snapshot', sessionId: 'active' }));
    const getSessionId = vi.fn().mockReturnValueOnce(undefined).mockReturnValue('active');
    const dispatcher = createDispatcher({ sessionManager: { executeScript, getSessionId } as unknown as BrowserSessionManager });
    const ctx = { surface: 'mcp' as const, principalId: 'viewer', scopes: ['workspace.read'] as const, authorize: () => true };
    await expect(dispatcher.call('xopc.browser.read', { code: 'await page.close();' }, ctx)).rejects.toThrow();
    await expect(dispatcher.call('xopc.browser.read', {}, ctx)).rejects.toThrow(/No active browser/);
    expect(executeScript).not.toHaveBeenCalled();
    await dispatcher.call('xopc.browser.read', {}, ctx);
    expect(executeScript).toHaveBeenCalledWith('mcp:viewer', expect.objectContaining({ code: 'return await page.ariaSnapshot();' }));
  });

  it('executes script via BrowserSessionManager and returns formatted text', async () => {
    const executeScript = vi.fn(async () => ({
      ok: true,
      sessionId: 'sess-mcp-1',
      backendKind: 'playwright' as const,
      factsHeader: '[Browser | playwright | https://example.com]',
      text: '[Browser | playwright | https://example.com]\nResult: {"title":"Example"}',
      images: [],
    }));
    const dispatcher = createDispatcher({
      sessionManager: { executeScript } as unknown as BrowserSessionManager,
    });

    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-1',
      conversationId: 'conv-mcp-1',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'return { title: await page.title() };', browserTarget: 'builtin' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-1' },
    );

    expect(executeScript).toHaveBeenCalledWith('conv-mcp-1', expect.objectContaining({
      code: 'return { title: await page.title() };',
      browserTarget: 'builtin',
    }));
    expect(out).toMatchObject({
      ok: true,
      browserSessionId: 'sess-mcp-1',
      text: expect.stringContaining('"title":"Example"'),
    });
  });

  it('surfaces browser_assistance_required when user.takeover() is triggered', async () => {
    const executeScript = vi.fn(async () => ({
      ok: false,
      sessionId: 'sess-mcp-2',
      backendKind: 'electron_managed' as const,
      factsHeader: '[Browser | electron_managed | https://portal.example/login]',
      text: '',
      images: [],
      takeover: {
        category: 'login' as const,
        reason: 'Please scan QR code to log in.',
        url: 'https://portal.example/login',
        title: 'Sign in',
      },
    }));
    const dispatcher = createDispatcher({
      sessionManager: { executeScript } as unknown as BrowserSessionManager,
    });

    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-1',
      conversationId: 'conv-mcp-2',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'await user.takeover({ category: "login", reason: "Please scan QR code to log in." });' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-2' },
    );

    expect(out).toMatchObject({
      ok: false,
      kind: 'browser_assistance_required',
      browserSessionId: 'sess-mcp-2',
      category: 'login',
      reason: 'Please scan QR code to log in.',
    });
  });
});
