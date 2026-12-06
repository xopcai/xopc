// @vitest-environment jsdom
import type { HostEffectSpec } from '@xopcai/gateway-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  attachMcpAppBridge,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_METHOD_NOT_FOUND,
  MCP_APP_ERROR_APPROVAL_REQUIRED,
  MCP_APPS_PROTOCOL_VERSION,
} from '../mcp-app-bridge';

function createFakeIframe() {
  const posted: unknown[] = [];
  const fakeWindow = {
    postMessage: vi.fn((payload: unknown) => {
      posted.push(payload);
    }),
  } as unknown as Window;

  const iframe = document.createElement('iframe');
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    value: fakeWindow,
  });

  return { iframe, fakeWindow, posted };
}

function dispatchFromSource(source: MessageEventSource | null, data: unknown) {
  const event = new MessageEvent('message', {
    data,
    source,
  });
  window.dispatchEvent(event);
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('attachMcpAppBridge', () => {
  let activeDetachers: Array<() => void> = [];

  beforeEach(() => {
    activeDetachers = [];
  });

  afterEach(() => {
    for (const detach of activeDetachers) detach();
    vi.restoreAllMocks();
  });

  it('completes ui/initialize handshake and automatically pushes initial tool-input & tool-result', () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const onInitialize = vi.fn();
    const onReady = vi.fn();

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_linear_1',
      title: 'Linear Issue Board',
      hostContext: {
        theme: 'dark',
        locale: 'en',
        displayMode: 'inline',
      },
      initialToolInput: { team: 'ENG', limit: 10 },
      initialToolResult: { structuredContent: { issues: [{ id: 'ENG-1' }] } },
      onInitialize,
      onReady,
    });
    activeDetachers.push(bridge.detach);

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 1,
      method: 'ui/initialize',
      params: { appInfo: { name: 'linear-board', version: '1.0.0' } },
    });

    expect(onInitialize).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(3);

    expect(posted[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_APPS_PROTOCOL_VERSION,
        hostInfo: { name: 'xopc', version: '1.0.0' },
        hostCapabilities: {
          serverTools: {},
          openLinks: {},
          updateModelContext: { text: {} },
          message: { text: {} },
        },
        hostContext: {
          theme: 'dark',
          locale: 'en',
          displayMode: 'inline',
          availableDisplayModes: ['inline', 'sidepane', 'modal'],
          styles: {
            variables: expect.objectContaining({
              '--color-background-primary': expect.any(String),
              '--color-text-primary': expect.any(String),
            }),
          },
        },
      },
    });

    expect(posted[1]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: { team: 'ENG', limit: 10 } },
    });

    expect(posted[2]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { structuredContent: { issues: [{ id: 'ENG-1' }] } },
    });

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      method: 'ui/notifications/initialized',
    });
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('clamps ui/size-changed height between 200 and 960px for both requests and notifications', () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const onResize = vi.fn();

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_resize',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onResize,
    });
    activeDetachers.push(bridge.detach);

    // Notification below minimum
    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      method: 'ui/size-changed',
      params: { height: 42 },
    });
    expect(onResize).toHaveBeenLastCalledWith(200);
    expect(posted).toHaveLength(0);

    // Request above maximum
    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'sz-1',
      method: 'ui/size-changed',
      params: { height: 2500 },
    });
    expect(onResize).toHaveBeenLastCalledWith(960);
    expect(posted[0]).toEqual({
      jsonrpc: '2.0',
      id: 'sz-1',
      result: { height: 960 },
    });

    // Valid mid-range height
    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'sz-2',
      method: 'ui/size-changed',
      params: { height: 512.4 },
    });
    expect(onResize).toHaveBeenLastCalledWith(512);
    expect(posted[1]).toEqual({
      jsonrpc: '2.0',
      id: 'sz-2',
      result: { height: 512 },
    });
  });

  it('handles tools/call success and 403 APPROVAL_REQUIRED host effect', async () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const effects: HostEffectSpec[] = [];
    const onCallTool = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        result: {
          content: [{ type: 'text', text: 'Loaded 3 issues' }],
          structuredContent: { count: 3 },
          isError: false,
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'APPROVAL_REQUIRED',
        error: 'Tool "delete_issue" requires approval',
        effect: { kind: 'open_permission_review', requestId: 'perm_123' },
      });

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_tools',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onCallTool,
      onHostEffect: (effect) => effects.push(effect),
    });
    activeDetachers.push(bridge.detach);

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'list_issues', arguments: { status: 'open' } },
    });
    await flushMicrotasks();

    expect(onCallTool).toHaveBeenCalledWith('list_issues', { status: 'open' });
    expect(posted[0]).toEqual({
      jsonrpc: '2.0',
      id: 10,
      result: {
        content: [{ type: 'text', text: 'Loaded 3 issues' }],
        structuredContent: { count: 3 },
        isError: false,
      },
    });

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'delete_issue', arguments: { id: 'ENG-9' } },
    });
    await flushMicrotasks();

    expect(effects).toEqual([{ kind: 'open_permission_review', requestId: 'perm_123' }]);
    expect(posted[1]).toEqual({
      jsonrpc: '2.0',
      id: 11,
      error: {
        code: MCP_APP_ERROR_APPROVAL_REQUIRED,
        message: 'Approval required',
        data: {
          code: 'APPROVAL_REQUIRED',
          reason: 'Tool "delete_issue" requires approval',
        },
      },
    });
  });

  it('handles ui/update-model-context and ui/message with returned host effects', async () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const effects: HostEffectSpec[] = [];
    const onUpdateModelContext = vi.fn().mockResolvedValue({ ok: true });
    const onFollowUpMessage = vi.fn().mockResolvedValue({
      ok: true,
      effect: { kind: 'fill_composer', text: 'Draft release notes for ENG-42', replace: false },
    });

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_ctx',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onUpdateModelContext,
      onFollowUpMessage,
      onHostEffect: (effect) => effects.push(effect),
    });
    activeDetachers.push(bridge.detach);

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'ctx-1',
      method: 'ui/update-model-context',
      params: {
        content: [{ type: 'text', text: 'Selected filter: Priority High' }],
        widgetState: { priority: 'high' },
      },
    });
    await flushMicrotasks();

    expect(onUpdateModelContext).toHaveBeenCalledWith('Selected filter: Priority High', {
      priority: 'high',
    });
    expect(posted[0]).toEqual({ jsonrpc: '2.0', id: 'ctx-1', result: {} });

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'msg-1',
      method: 'ui/message',
      params: {
        content: { type: 'text', text: 'Draft release notes for ENG-42' },
        widgetState: { selectedId: 'ENG-42' },
      },
    });
    await flushMicrotasks();

    expect(onFollowUpMessage).toHaveBeenCalledWith('Draft release notes for ENG-42', {
      selectedId: 'ENG-42',
    });
    expect(effects).toEqual([
      { kind: 'fill_composer', text: 'Draft release notes for ENG-42', replace: false },
    ]);
    expect(posted[1]).toEqual({ jsonrpc: '2.0', id: 'msg-1', result: {} });
  });

  it('handles ui/request-display-mode including fullscreen->modal and pip->sidepane mapping', () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const effects: HostEffectSpec[] = [];
    const onDisplayModeChange = vi.fn();

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_mode',
      title: 'Analytics',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onDisplayModeChange,
      onHostEffect: (effect) => effects.push(effect),
    });
    activeDetachers.push(bridge.detach);

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'dm-1',
      method: 'ui/request-display-mode',
      params: { mode: 'fullscreen' },
    });
    expect(effects[0]).toEqual({
      kind: 'set_display_mode',
      surfaceId: 'surf_mode',
      mode: 'modal',
      title: 'Analytics',
      surfaceKind: 'mcp_app',
    });
    expect(posted[0]).toEqual({ jsonrpc: '2.0', id: 'dm-1', result: { mode: 'modal' } });

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'dm-2',
      method: 'ui/request-display-mode',
      params: { mode: 'pip' },
    });
    expect(effects[1]).toEqual({
      kind: 'set_display_mode',
      surfaceId: 'surf_mode',
      mode: 'sidepane',
      title: 'Analytics',
      surfaceKind: 'mcp_app',
    });
    expect(posted[1]).toEqual({ jsonrpc: '2.0', id: 'dm-2', result: { mode: 'sidepane' } });

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'dm-bad',
      method: 'ui/request-display-mode',
      params: { mode: 'popup' },
    });
    expect(posted[2]).toEqual({
      jsonrpc: '2.0',
      id: 'dm-bad',
      error: {
        code: JSON_RPC_INVALID_PARAMS,
        message: 'Unsupported display mode',
      },
    });
    expect(onDisplayModeChange).toHaveBeenCalledTimes(2);
  });

  it('strictly allows only https: in ui/open-link and rejects javascript:, data:, file:, http:', () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const openWindow = vi.fn();

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_links',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      openWindow,
    });
    activeDetachers.push(bridge.detach);

    const dangerousUrls = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://example.com/insecure',
    ];

    for (const [idx, url] of dangerousUrls.entries()) {
      dispatchFromSource(fakeWindow, {
        jsonrpc: '2.0',
        id: `bad-${idx}`,
        method: 'ui/open-link',
        params: { url },
      });
    }

    expect(openWindow).not.toHaveBeenCalled();
    expect(posted).toHaveLength(dangerousUrls.length);
    for (const reply of posted) {
      expect(reply).toMatchObject({
        jsonrpc: '2.0',
        error: { code: JSON_RPC_INVALID_PARAMS },
      });
    }

    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'good-1',
      method: 'ui/open-link',
      params: { url: 'https://linear.app/xopc/issue/ENG-42' },
    });

    expect(openWindow).toHaveBeenCalledWith(
      'https://linear.app/xopc/issue/ENG-42',
      '_blank',
      'noopener,noreferrer',
    );
    expect(posted.at(-1)).toEqual({ jsonrpc: '2.0', id: 'good-1', result: {} });
  });

  it('ignores messages from any event.source other than iframe.contentWindow and stops after detach', () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const onResize = vi.fn();

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_sec',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onResize,
    });

    // Wrong source: host window
    dispatchFromSource(window, {
      jsonrpc: '2.0',
      id: 'spoof-1',
      method: 'ui/initialize',
    });

    // Wrong source: null
    dispatchFromSource(null, {
      jsonrpc: '2.0',
      method: 'ui/size-changed',
      params: { height: 500 },
    });

    expect(posted).toHaveLength(0);
    expect(onResize).not.toHaveBeenCalled();

    // Unknown method from genuine source returns -32601
    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      id: 'unk-1',
      method: 'ui/nonexistent',
    });
    expect(posted[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 'unk-1',
      error: { code: JSON_RPC_METHOD_NOT_FOUND },
    });

    // Push theme change via handle
    bridge.sendHostContextChanged({ theme: 'dark' });
    expect(posted[1]).toMatchObject({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { theme: 'dark' },
    });

    // Detach stops handling subsequent messages
    bridge.detach();
    dispatchFromSource(fakeWindow, {
      jsonrpc: '2.0',
      method: 'ui/size-changed',
      params: { height: 600 },
    });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('rejects non-opaque event.origin and validates thrown approval error effects with HostEffectSpecSchema', async () => {
    const { iframe, fakeWindow, posted } = createFakeIframe();
    const onResize = vi.fn();
    const effects: HostEffectSpec[] = [];
    const onCallTool = vi.fn().mockRejectedValueOnce(
      Object.assign(new Error('Approval needed'), {
        status: 403,
        body: {
          code: 'APPROVAL_REQUIRED',
          requestId: 'req_thrown_1',
          effect: { kind: 'not_a_real_effect' },
        },
      }),
    );

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId: 'surf_origin',
      hostContext: { theme: 'light', locale: 'en', displayMode: 'inline' },
      onResize,
      onCallTool,
      onHostEffect: (effect) => effects.push(effect),
    });
    activeDetachers.push(bridge.detach);

    // Non-opaque origin is rejected even when source matches iframe.contentWindow
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { jsonrpc: '2.0', method: 'ui/size-changed', params: { height: 420 } },
        source: fakeWindow,
        origin: 'https://evil.example',
      }),
    );
    expect(onResize).not.toHaveBeenCalled();

    // Opaque 'null' origin from sandboxed srcDoc iframe is accepted
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { jsonrpc: '2.0', method: 'ui/size-changed', params: { height: 420 } },
        source: fakeWindow,
        origin: 'null',
      }),
    );
    expect(onResize).toHaveBeenCalledWith(420);

    // Invalid thrown body.effect is ignored and falls back to open_permission_review
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { jsonrpc: '2.0', id: 'call-1', method: 'tools/call', params: { name: 'delete_all', arguments: {} } },
        source: fakeWindow,
        origin: 'null',
      }),
    );
    await flushMicrotasks();

    expect(effects).toEqual([{ kind: 'open_permission_review', requestId: 'req_thrown_1' }]);
    expect(posted.at(-1)).toMatchObject({
      jsonrpc: '2.0',
      id: 'call-1',
      error: { code: MCP_APP_ERROR_APPROVAL_REQUIRED },
    });
  });
});
