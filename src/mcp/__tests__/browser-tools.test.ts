import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { BrowserSessionManager } from '../../browser/engine/browser-session-manager.js';
import { BrowserNotReadyError } from '../../browser/readiness.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { mcpBrowserTools, registerBrowserTools } from '../browser-tools.js';
import { toolResult } from '../tool-contract.js';

beforeAll(() => openXopcDatabase({ path: ':memory:' }));
afterAll(() => closeXopcDatabase());

function createDispatcher(opts: {
  enabled?: boolean;
  sessionManager?: BrowserSessionManager;
  checkBrowserReadiness?: () => Promise<BrowserNotReadyError | null>;
}) {
  const dispatcher = new CapabilityDispatcher();
  const cfg = ConfigSchema.parse({ browser: { enabled: opts.enabled ?? true } });
  registerBrowserTools(dispatcher, {
    getConfig: () => cfg,
    getBrowserRuntime: () => opts.sessionManager,
    checkBrowserReadiness: opts.checkBrowserReadiness,
  });
  return dispatcher;
}

describe('MCP browser tools (CodeAct)', () => {
  it('exposes xopc.browser.read, act, request_input, and takeover schemas', () => {
    expect(Object.keys(mcpBrowserTools)).toEqual([
      'xopc.browser.read',
      'xopc.browser.act',
      'xopc.browser.request_input',
      'xopc.browser.takeover',
    ]);
    expect(mcpBrowserTools['xopc.browser.read'].scope).toBe('workspace.read');
    expect(mcpBrowserTools['xopc.browser.act'].scope).toBe('workspace.write');
    expect(mcpBrowserTools['xopc.browser.request_input'].scope).toBe('workspace.write');
    expect(mcpBrowserTools['xopc.browser.takeover'].scope).toBe('workspace.write');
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

  it('exposes savedScreenshots in xopc.browser.act output for MCP callers', async () => {
    const executeScript = vi.fn(async () => ({
      ok: true,
      sessionId: 'sess-mcp-shot',
      backendKind: 'playwright' as const,
      factsHeader: '[Browser | playwright | https://example.com/report]',
      text: '[Browser | playwright | https://example.com/report]\nResult: {"saved":true}',
      images: [{ data: 'ZmFrZQ==', mimeType: 'image/jpeg' }],
      savedScreenshots: [{
        id: 'browser-shot-report---1.jpg',
        uri: 'media://outbound/browser-shot-report---1.jpg',
        path: '/tmp/browser-shot-report---1.jpg',
        name: 'Report.jpg',
        label: 'Report',
        mimeType: 'image/jpeg' as const,
        size: 1024,
        sha256: 'b'.repeat(64),
        url: 'https://example.com/report',
        title: 'Report',
        fullPage: false,
        savedAt: 1_700_000_000_000,
      }],
    }));
    const dispatcher = createDispatcher({
      sessionManager: { executeScript } as unknown as BrowserSessionManager,
    });
    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-1',
      conversationId: 'conv-mcp-shot',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'return await page.screenshot({ save: true, label: "Report" });' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-shot' },
    );

    expect(out).toMatchObject({
      ok: true,
      savedScreenshots: [{
        uri: 'media://outbound/browser-shot-report---1.jpg',
        label: 'Report',
        mimeType: 'image/jpeg',
        bytes: 1024,
        url: 'https://example.com/report',
        title: 'Report',
        fullPage: false,
      }],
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

  it('returns structured browser_error instead of OUTCOME_UNKNOWN when executeScript throws', async () => {
    const executeScript = vi.fn(async () => {
      throw new Error('Playwright Chromium executable not found');
    });
    const dispatcher = createDispatcher({
      sessionManager: { executeScript, getSessionId: () => undefined } as unknown as BrowserSessionManager,
    });
    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-err',
      conversationId: 'conv-mcp-err',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'await page.goto("https://example.com");' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-err-1' },
    );

    expect(out).toMatchObject({
      ok: false,
      kind: 'browser_error',
      text: 'Browser error: Playwright Chromium executable not found',
      error: { code: 'DRIVER_UNAVAILABLE', message: 'Playwright Chromium executable not found' },
    });
  });

  it('preserves FORBIDDEN/UNAVAILABLE instead of OUTCOME_UNKNOWN on pre-execution failures for browser.act', async () => {
    const disabledDispatcher = createDispatcher({ enabled: false });
    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-pre',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = disabledDispatcher.describe('xopc.browser.act', ctx);
    await expect(
      disabledDispatcher.call(
        'xopc.browser.act',
        { code: 'await page.title();' },
        ctx,
        { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-disabled' },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const unavailableDispatcher = createDispatcher({ enabled: true, sessionManager: undefined });
    const desc2 = unavailableDispatcher.describe('xopc.browser.act', ctx);
    await expect(
      unavailableDispatcher.call(
        'xopc.browser.act',
        { code: 'await page.title();' },
        ctx,
        { majorVersion: 1, descriptorDigest: desc2.descriptorDigest, idempotencyKey: 'idem-mcp-unavail' },
      ),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('returns browser_not_ready with hint when readiness check fails before launching', async () => {
    const executeScript = vi.fn();
    const dispatcher = createDispatcher({
      sessionManager: { executeScript, getSessionId: () => undefined } as unknown as BrowserSessionManager,
      checkBrowserReadiness: async () => new BrowserNotReadyError({
        driver: 'extension',
        reason: 'extension_not_connected',
        detail: 'Open Chrome and click the xopc extension icon.',
        deepLink: '/settings/agent-browser?driver=extension',
      }),
    });
    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-ready',
      conversationId: 'conv-mcp-ready',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'await page.goto("https://example.com");', browserTarget: 'chrome' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-ready' },
    );

    expect(executeScript).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      ok: false,
      kind: 'browser_not_ready',
      text: expect.stringContaining('Open Chrome and click the xopc extension icon.'),
      hint: {
        driver: 'extension',
        reason: 'extension_not_connected',
        detail: 'Open Chrome and click the xopc extension icon.',
        deepLink: '/settings/agent-browser?driver=extension',
      },
      error: { code: 'DRIVER_UNAVAILABLE', message: expect.stringContaining('extension_not_connected') },
    });
  });

  it('passes screenshot images through as MCP image blocks without bloating text JSON', async () => {
    const executeScript = vi.fn(async () => ({
      ok: true,
      sessionId: 'sess-mcp-img',
      backendKind: 'playwright' as const,
      factsHeader: '[Browser | playwright | https://example.com]',
      text: '[Browser | playwright | https://example.com]\nScreenshot captured',
      images: [{ data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' }],
      requestedClose: true,
    }));
    const dispatcher = createDispatcher({
      sessionManager: { executeScript, getSessionId: () => 'sess-mcp-img' } as unknown as BrowserSessionManager,
    });
    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-img',
      conversationId: 'conv-mcp-img',
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };
    const desc = dispatcher.describe('xopc.browser.act', ctx);
    expect(desc.description).toContain('ariaSnapshot');
    expect(desc.description).toContain('vault');
    expect(desc.description).toContain('user');
    expect(desc.description).toContain('state');

    const out = await dispatcher.call(
      'xopc.browser.act',
      { code: 'await page.screenshot(); await page.close();' },
      ctx,
      { majorVersion: 1, descriptorDigest: desc.descriptorDigest, idempotencyKey: 'idem-mcp-img' },
    ) as Record<string, unknown>;

    expect(out).toMatchObject({
      ok: true,
      closed: true,
      images: [{ data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' }],
    });

    const mcpResponse = toolResult(out, 'xopc.browser.act');
    expect(mcpResponse.content).toEqual([
      expect.objectContaining({ type: 'text' }),
      { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' },
    ]);
    expect((mcpResponse.content[0] as { text: string }).text).not.toContain('iVBORw0KGgoAAAANSUhEUg==');
    expect(mcpResponse.structuredContent).not.toHaveProperty('images');
  });

  it('executes xopc.browser.request_input and xopc.browser.takeover over inbound MCP and emits realtime views', async () => {
    const { createConversation } = await import('../../storage/sqlite/conversation-repository.js');
    const conv = createConversation({ agentId: 'main', title: 'MCP Browser Test', sourceChannel: 'webchat' });
    const emittedForms: unknown[] = [];
    const emittedTakeovers: unknown[] = [];
    const notified: string[] = [];

    const sessionManager = {
      getActiveSessionSnapshot: vi.fn(async () => ({
        sessionId: 'sess-mcp-int',
        url: 'https://github.com/login',
        title: 'Sign in',
        driver: 'playwright' as const,
        backendKind: 'playwright' as const,
        targetGroup: 'builtin' as const,
      })),
      inspectSecureForm: vi.fn(async () => ({
        ok: true as const,
        origin: 'https://github.com',
        url: 'https://github.com/login',
        documentKey: 'https://github.com/login',
        fillToken: 'ft_mcp_1',
        fields: [
          { ref: '@s1:e1', handle: 'h_user', tag: 'input', type: 'text', autocomplete: 'username', maxLength: 64, inputMode: '', visible: true, editable: true, frameOrigin: 'https://github.com', labelText: 'Username' },
          { ref: '@s1:e2', handle: 'h_pass', tag: 'input', type: 'password', autocomplete: 'current-password', maxLength: 64, inputMode: '', visible: true, editable: true, frameOrigin: 'https://github.com', labelText: 'Password' },
        ],
      })),
      hasRecentAutoFill: () => false,
      recordAutoFill: vi.fn(),
      recordTakeover: vi.fn(),
    } as unknown as BrowserSessionManager;

    const dispatcher = new CapabilityDispatcher();
    const cfg = ConfigSchema.parse({ browser: { enabled: true } });
    registerBrowserTools(dispatcher, {
      getConfig: () => cfg,
      getBrowserRuntime: () => sessionManager,
      getActiveRunId: () => 'run-mcp-ext',
      emitBrowserInputForm: (view) => emittedForms.push(view),
      emitBrowserTakeover: (view) => emittedTakeovers.push(view),
      notifyBrowserNeedsUser: (cid) => notified.push(cid),
    });

    const ctx = {
      surface: 'mcp' as const,
      principalId: 'mcp-client-ext',
      conversationId: conv.key,
      scopes: ['workspace.write'] as const,
      authorize: () => true,
    };

    const inputDesc = dispatcher.describe('xopc.browser.request_input', ctx);
    const inputOut = await dispatcher.call(
      'xopc.browser.request_input',
      {
        title: '登录 GitHub',
        fields: [
          { ref: '@s1:e1', purpose: 'account', label: '用户名' },
          { ref: '@s1:e2', purpose: 'password', label: '密码' },
        ],
      },
      ctx,
      { majorVersion: 1, descriptorDigest: inputDesc.descriptorDigest, idempotencyKey: 'idem-mcp-ri-1' },
    ) as Record<string, unknown>;
    expect(inputOut).toMatchObject({
      ok: true,
      status: 'waiting',
      kind: 'browser_input_form',
      mode: 'form',
    });
    expect(emittedForms).toHaveLength(1);

    const tkDesc = dispatcher.describe('xopc.browser.takeover', ctx);
    const tkOut = await dispatcher.call(
      'xopc.browser.takeover',
      {
        kind: 'payment',
        title: '确认支付',
        message: '请在浏览器中完成支付确认',
        amountText: '¥99.00',
      },
      ctx,
      { majorVersion: 1, descriptorDigest: tkDesc.descriptorDigest, idempotencyKey: 'idem-mcp-tk-1' },
    ) as Record<string, unknown>;
    expect(tkOut).toMatchObject({
      ok: true,
      status: 'waiting',
      kind: 'browser_takeover',
      takeoverKind: 'payment',
      amountText: '¥99.00',
    });
    expect(emittedTakeovers).toHaveLength(1);
    expect(notified).toEqual([conv.key]);
  });
});
