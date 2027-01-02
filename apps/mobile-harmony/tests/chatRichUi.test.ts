import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  a2uiShouldRenderDrawerLauncher,
  a2uiStatusBadgeKind,
  chatA2uiSurfaces,
  chatA2uiUpdate,
  formatA2uiReceiptSummary,
  formatA2uiSubmissionTime,
  mergeChatA2uiUpdates,
  parseA2uiLockedError,
  parseA2uiSubmissionReceipt,
} from '../entry/src/main/ets/common/chatA2ui.ets';
import {
  buildChatPreviewDocumentHtml,
  buildMcpAppDispatchJs,
  buildMcpAppDocumentHtml,
  chatMcpAppSurfaces,
  chatPreviewSurfaces,
  clampChatPreviewHeight,
  clampMcpAppHeight,
  extractMcpFollowUpMessageParams,
  extractMcpModelContextParams,
  hasRichUiContent,
  isInitialDataHtmlUrl,
  isSafeHttpsUrl,
  isSandboxedWebUrlAllowed,
  normalizeMcpAppDisplayMode,
  parseMcpAppErrorBody,
  parseMcpAppRpcMessage,
  richUiDeliveries,
} from '../entry/src/main/ets/common/chatRichUi.ets';
import { chatDeliveries } from '../entry/src/main/ets/common/chatRichContent.ets';
import type { XopcChatRow } from '../entry/src/main/ets/model/chat.ets';

describe('A2UI metadata, receipt, and display mode helpers', () => {
  it('extracts title, preferredDisplayMode, closeReason, and lastSubmission from delivery and stream updates', () => {
    const submittedAtMs = new Date(2026, 11, 19, 9, 5).getTime();
    const row: XopcChatRow = {
      id: 'row-1',
      role: 'assistant',
      text: '',
      deliveries: [{
        version: 2,
        operation: 'opened',
        presentation: {
          kind: 'a2ui_surface',
          surfaceId: 'surf-plan',
          title: 'Hotel comparison',
          preferredDisplayMode: 'sidepane',
          status: 'active',
          fallbackMarkdown: 'Compare 3 hotels',
          messagesV09: [{ version: 'v0.9', createSurface: { surfaceId: 'surf-plan', catalogId: 'https://a2ui.org/basic' } }],
        },
      }],
      a2uiUpdates: mergeChatA2uiUpdates(
        [chatA2uiUpdate({
          kind: 'a2ui_surface',
          surfaceId: 'surf-plan',
          operation: 'open',
          revision: 1,
          title: 'Hotel comparison',
          status: 'active',
        })!],
        [chatA2uiUpdate({
          kind: 'a2ui_surface',
          surfaceId: 'surf-plan',
          operation: 'status',
          revision: 2,
          status: 'submitted',
          lastSubmission: {
            actionId: 'act-1',
            actionName: 'confirm_choice',
            sourceComponentId: 'btn-ok',
            summaryText: 'Selected Park Hyatt · 2 nights',
            submittedAtMs,
          },
        })!],
      ),
    };

    const surfaces = chatA2uiSurfaces(row);
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0]).toMatchObject({
      surfaceId: 'surf-plan',
      title: 'Hotel comparison',
      preferredDisplayMode: 'sidepane',
      status: 'submitted',
      lastSubmission: {
        actionId: 'act-1',
        actionName: 'confirm_choice',
        sourceComponentId: 'btn-ok',
        summaryText: 'Selected Park Hyatt · 2 nights',
        submittedAtMs,
      },
    });
    expect(formatA2uiReceiptSummary(surfaces[0].lastSubmission, 'Submitted')).toBe('Selected Park Hyatt · 2 nights');
    expect(formatA2uiReceiptSummary({ ...surfaces[0].lastSubmission!, summaryText: '   ' }, '已提交')).toBe('已提交');
    expect(formatA2uiSubmissionTime(submittedAtMs)).toBe('09:05');
    expect(formatA2uiSubmissionTime(undefined)).toBe('');
  });

  it('maps status badges and drawer launcher predicates accurately', () => {
    expect(a2uiStatusBadgeKind('active')).toBe('active');
    expect(a2uiStatusBadgeKind('submitted')).toBe('submitted');
    expect(a2uiStatusBadgeKind('closed', 'superseded')).toBe('superseded');
    expect(a2uiStatusBadgeKind('closed', 'agent_closed')).toBe('closed');
    expect(a2uiStatusBadgeKind('closed', null)).toBe('closed');

    expect(a2uiShouldRenderDrawerLauncher('sidepane', 'active')).toBe(true);
    expect(a2uiShouldRenderDrawerLauncher('modal', 'active')).toBe(true);
    expect(a2uiShouldRenderDrawerLauncher('inline', 'active')).toBe(false);
    expect(a2uiShouldRenderDrawerLauncher('sidepane', 'submitted')).toBe(false);
    expect(a2uiShouldRenderDrawerLauncher('modal', 'closed')).toBe(false);
  });

  it('propagates superseded closeReason through stream updates', () => {
    const update = chatA2uiUpdate({
      kind: 'a2ui_surface',
      surfaceId: 'surf-2',
      operation: 'close',
      revision: 3,
      status: 'closed',
      closeReason: 'superseded',
    });
    const row: XopcChatRow = {
      id: 'row-2',
      role: 'assistant',
      text: '',
      deliveries: [{
        version: 2,
        operation: 'opened',
        presentation: {
          kind: 'a2ui_surface',
          surfaceId: 'surf-2',
          title: 'Quick confirmation',
          status: 'active',
        },
      }],
      a2uiUpdates: update ? [update] : [],
    };
    const [surface] = chatA2uiSurfaces(row);
    expect(surface.status).toBe('closed');
    expect(surface.closeReason).toBe('superseded');
    expect(a2uiStatusBadgeKind(surface.status, surface.closeReason)).toBe('superseded');
  });

  it('parses HTTP 409 SURFACE_LOCKED snapshots and preserves status across monotonic merges', () => {
    const submittedAtMs = 1766150000000;
    const lockedBody = JSON.stringify({
      ok: false,
      code: 'SURFACE_LOCKED',
      error: 'Surface is already submitted',
      status: 'submitted',
      surfaceSnapshot: {
        surfaceId: 'surf-locked',
        status: 'submitted',
        closeReason: null,
        revision: 3,
        lastSubmission: {
          actionId: 'act-9',
          actionName: 'confirm',
          sourceComponentId: 'btn-submit',
          summaryText: 'Booked flight',
          submittedAtMs,
        },
      },
    });
    expect(parseA2uiLockedError(lockedBody, 'surf-locked')).toEqual({
      status: 'submitted',
      closeReason: null,
      revision: 3,
      lastSubmission: {
        actionId: 'act-9',
        actionName: 'confirm',
        sourceComponentId: 'btn-submit',
        summaryText: 'Booked flight',
        submittedAtMs,
      },
    });
    expect(parseA2uiLockedError(lockedBody, 'other-surface')).toBeUndefined();
    expect(parseA2uiLockedError(JSON.stringify({ ok: false, code: 'ACTION_NOT_ALLOWED' }), 'surf-locked')).toBeUndefined();
    expect(parseA2uiSubmissionReceipt({ actionId: '', actionName: 'x', sourceComponentId: 'b', submittedAtMs })).toBeNull();

    const merged = mergeChatA2uiUpdates(
      [{ surfaceId: 'surf-m', operation: 'open', revision: 2, status: 'active' }],
      [
        { surfaceId: 'surf-m', operation: 'patch_data', revision: 3 },
        { surfaceId: 'surf-m', operation: 'close', revision: 1, status: 'closed' },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].revision).toBe(3);
    expect(merged[0].status).toBe('active');
  });
});

describe('Chat Preview extraction, HTML sandbox, and non-duplication', () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);

  it('extracts both inline_chat_preview and inline_preview deliveries and deduplicates by id:sourceHash', () => {
    const row: XopcChatRow = {
      id: 'row-preview',
      role: 'assistant',
      text: '',
      deliveries: [
        {
          version: 2,
          operation: 'created',
          primary: { kind: 'chat_preview', id: 'preview-1', title: 'Mortgage calculator' },
          presentation: {
            kind: 'inline_chat_preview',
            reference: { kind: 'chat_preview', id: 'preview-1', title: 'Mortgage calculator' },
            sourceHash: hashA,
            preferredHeight: 900,
          },
        },
        {
          version: 2,
          operation: 'updated',
          primary: { kind: 'chat_preview', id: 'preview-1', title: 'Mortgage calculator v2' },
          presentation: {
            kind: 'inline_chat_preview',
            reference: { kind: 'chat_preview', id: 'preview-1', title: 'Mortgage calculator v2' },
            sourceHash: hashA,
            preferredHeight: 360,
          },
        },
        {
          version: 2,
          operation: 'created',
          primary: { kind: 'chat_preview', id: 'preview-2', title: 'Trip budget' },
          presentation: {
            kind: 'inline_preview',
            reference: { kind: 'chat_preview', id: 'preview-2', title: 'Trip budget' },
            sourceHash: hashB,
            preferredHeight: 120,
          },
        },
      ],
    };

    const previews = chatPreviewSurfaces(row);
    expect(previews).toEqual([
      { id: 'preview-1', title: 'Mortgage calculator v2', sourceHash: hashA, preferredHeight: 360 },
      { id: 'preview-2', title: 'Trip budget', sourceHash: hashB, preferredHeight: 240 },
    ]);
    expect(hasRichUiContent(row)).toBe(true);
    // Rich UI deliveries must not also render as generic product capsules.
    expect(chatDeliveries(row)).toEqual([]);
  });

  it('builds sandboxed HTML with CSP, light/dark tokens, and closing-tag escaping', () => {
    const darkDoc = buildChatPreviewDocumentHtml(
      '<main>Hello</main>',
      'body { color: red; }</style><script>alert(1)</script>',
      'console.log("</script>");',
      true,
    );
    expect(darkDoc).toContain('data-theme="dark"');
    expect(darkDoc).toContain("Content-Security-Policy");
    expect(darkDoc).toContain("connect-src 'none'");
    expect(darkDoc).toContain('--color-surface-panel:#1B1F27');
    expect(darkDoc).toContain('<\\/style');
    expect(darkDoc).toContain('<\\/script');
    expect(darkDoc).toContain('XopcChatPreviewBridge');

    const lightDoc = buildChatPreviewDocumentHtml('<div>Hi</div>', '', '', false);
    expect(lightDoc).toContain('data-theme="light"');
    expect(lightDoc).toContain('--color-surface-panel:#FFFFFF');
  });

  it('blocks external navigation in sandboxed WebView URL filter and rejects malformed preview hashes', () => {
    expect(isSandboxedWebUrlAllowed('about:blank', false)).toBe(true);
    expect(isSandboxedWebUrlAllowed('', true)).toBe(false);
    expect(isSandboxedWebUrlAllowed('   ', true)).toBe(false);
    expect(isSandboxedWebUrlAllowed('data:text/html;base64,PGgxPkhpPC9oMT4=', true)).toBe(true);
    expect(isSandboxedWebUrlAllowed('DATA:TEXT/HTML;base64,PGgxPkhpPC9oMT4=', true)).toBe(true);
    expect(isInitialDataHtmlUrl('DATA:TEXT/HTML;base64,PGgxPkhpPC9oMT4=')).toBe(true);
    expect(isSandboxedWebUrlAllowed('data:text/html;base64,PGgxPkhpPC9oMT4=', false)).toBe(false);
    expect(isSandboxedWebUrlAllowed('https://example.com', true)).toBe(false);
    expect(isSandboxedWebUrlAllowed('http://127.0.0.1:8080/api/health', true)).toBe(false);
    expect(isSandboxedWebUrlAllowed('file:///etc/passwd', true)).toBe(false);
    expect(clampChatPreviewHeight(undefined)).toBe(480);
    expect(clampChatPreviewHeight(100)).toBe(240);
    expect(clampChatPreviewHeight(1200)).toBe(720);

    const malformedRow: XopcChatRow = {
      id: 'row-bad-preview',
      role: 'assistant',
      text: '',
      deliveries: [
        {
          version: 2,
          operation: 'created',
          primary: { kind: 'chat_preview', id: 'prev-traversal', title: 'Traversal' },
          presentation: {
            kind: 'inline_preview',
            reference: { kind: 'chat_preview', id: 'prev-traversal', title: 'Traversal' },
            sourceHash: '..',
          },
        },
        {
          version: 2,
          operation: 'created',
          primary: { kind: 'chat_preview', id: 'prev-short', title: 'Short hash' },
          presentation: {
            kind: 'inline_preview',
            reference: { kind: 'chat_preview', id: 'prev-short', title: 'Short hash' },
            sourceHash: 'abc123',
          },
        },
        {
          version: 2,
          operation: 'created',
          primary: { kind: 'chat_preview', id: 'prev-orphan', title: 'Orphan preview' },
        },
      ],
    };
    expect(chatPreviewSurfaces(malformedRow)).toEqual([]);
    expect(richUiDeliveries(malformedRow.deliveries)).toEqual([]);
    expect(chatDeliveries(malformedRow)).toEqual([]);
  });
});

describe('MCP App extraction, JSON-RPC bridge parsing, and approval handling', () => {
  it('extracts valid mcp_app deliveries and rejects non-ui:// resourceUri', () => {
    const row: XopcChatRow = {
      id: 'row-mcp',
      role: 'assistant',
      text: '',
      deliveries: [
        {
          version: 2,
          operation: 'opened',
          presentation: {
            kind: 'mcp_app',
            surfaceId: 'mcp-surf-1',
            serverName: 'linear',
            toolName: 'view_issue',
            resourceUri: 'ui://linear/issue/ENG-42',
            title: 'ENG-42 · Ship HarmonyOS Rich UI',
            preferredDisplayMode: 'inline',
            preferredHeight: 520,
            status: 'active',
            fallbackMarkdown: '### ENG-42\nStatus: In Progress',
          },
        },
        {
          version: 2,
          operation: 'opened',
          presentation: {
            kind: 'mcp_app',
            surfaceId: 'mcp-bad',
            serverName: 'evil',
            toolName: 'open',
            resourceUri: 'https://evil.example/app.html',
            title: 'Blocked',
            fallbackMarkdown: 'Blocked',
          },
        },
      ],
    };

    const apps = chatMcpAppSurfaces(row);
    expect(apps).toEqual([{
      surfaceId: 'mcp-surf-1',
      serverName: 'linear',
      toolName: 'view_issue',
      resourceUri: 'ui://linear/issue/ENG-42',
      title: 'ENG-42 · Ship HarmonyOS Rich UI',
      preferredDisplayMode: 'inline',
      preferredHeight: 520,
      status: 'active',
      fallbackMarkdown: '### ENG-42\nStatus: In Progress',
    }]);
    expect(hasRichUiContent(row)).toBe(true);
    expect(chatDeliveries(row)).toEqual([]);
    expect(clampMcpAppHeight(undefined)).toBe(440);
    expect(clampMcpAppHeight(80)).toBe(200);
    expect(clampMcpAppHeight(2000)).toBe(960);
  });

  it('parses JSON-RPC 2.0 requests, context payloads, approval errors, and injects bootstrap shim', () => {
    expect(parseMcpAppRpcMessage('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_issue"}}')).toEqual({
      id: 1,
      method: 'tools/call',
      params: { name: 'get_issue' },
    });
    expect(parseMcpAppRpcMessage('{"jsonrpc":"2.0","id":"req-abc","method":"ui/initialize"}')).toEqual({
      id: 'req-abc',
      method: 'ui/initialize',
    });
    expect(parseMcpAppRpcMessage('{"jsonrpc":"2.0","method":"ui/notifications/initialized"}')).toEqual({
      method: 'ui/notifications/initialized',
    });
    expect(parseMcpAppRpcMessage('{"jsonrpc":"2.0","id":null,"method":"tools/call"}')).toBeUndefined();
    expect(parseMcpAppRpcMessage('{"jsonrpc":"2.0","id":{},"method":"tools/call"}')).toBeUndefined();
    expect(parseMcpAppRpcMessage('[]')).toBeUndefined();
    expect(parseMcpAppRpcMessage('{"jsonrpc":"1.0","method":"tools/call"}')).toBeUndefined();
    expect(parseMcpAppRpcMessage('not json')).toBeUndefined();

    expect(extractMcpModelContextParams({
      content: [{ type: 'text', text: 'Selected Q4 filter' }],
      widgetState: { quarter: 'Q4' },
    })).toEqual({
      summaryText: 'Selected Q4 filter',
      widgetState: { quarter: 'Q4' },
    });

    // Strict-object compliance: omit widgetState when null and cap summaryText/text to 4000 chars.
    const ctxWithoutNull = extractMcpModelContextParams({
      summaryText: 'x'.repeat(4500),
      widgetState: null as unknown as Object,
    });
    expect(ctxWithoutNull).toEqual({ summaryText: 'x'.repeat(4000) });
    expect('widgetState' in ctxWithoutNull!).toBe(false);

    const followUpWithoutNull = extractMcpFollowUpMessageParams({
      text: 'y'.repeat(4500),
      widgetState: null as unknown as Object,
    });
    expect(followUpWithoutNull).toEqual({ text: 'y'.repeat(4000) });
    expect('widgetState' in followUpWithoutNull!).toBe(false);

    expect(extractMcpFollowUpMessageParams({
      text: 'Summarize Q4 revenue',
      widgetState: { quarter: 'Q4' },
    })).toEqual({
      text: 'Summarize Q4 revenue',
      widgetState: { quarter: 'Q4' },
    });

    expect(normalizeMcpAppDisplayMode('inline')).toBe('inline');
    expect(normalizeMcpAppDisplayMode('fullscreen')).toBe('modal');
    expect(normalizeMcpAppDisplayMode('pip')).toBe('sidepane');
    expect(normalizeMcpAppDisplayMode('unknown')).toBe('');

    expect(parseMcpAppErrorBody(JSON.stringify({
      ok: false,
      code: 'APPROVAL_REQUIRED',
      error: 'Tool "delete_issue" requires approval',
      serverName: 'linear',
      toolName: 'delete_issue',
      destructiveHint: true,
    }))).toEqual({
      code: 'APPROVAL_REQUIRED',
      error: 'Tool "delete_issue" requires approval',
      serverName: 'linear',
      toolName: 'delete_issue',
      destructiveHint: true,
    });

    expect(isSafeHttpsUrl('https://docs.xopc.ai/guide')).toBe(true);
    expect(isSafeHttpsUrl('http://example.com')).toBe(false);
    expect(isSafeHttpsUrl('javascript:alert(1)')).toBe(false);

    const rawWithHeadScript = '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><script>window.parent.postMessage({jsonrpc:"2.0",id:1,method:"ui/initialize"},"*")</script></head><body>OK</body></html>';
    const html = buildMcpAppDocumentHtml(rawWithHeadScript, true);
    expect(html).toContain('XopcMcpAppBridge');
    expect(html).toContain('__xopcMcpAppDispatch');
    expect(html).toContain('source: window');
    expect(html).toContain('--color-background-primary:#1B1F27');
    // CSP meta stays first, and bootstrap shim runs before the app's own <head> script.
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('__xopcMcpBridgeInstalled'));
    expect(html.indexOf('__xopcMcpBridgeInstalled')).toBeLessThan(html.indexOf('ui/initialize'));

    const dispatchJs = buildMcpAppDispatchJs({ jsonrpc: '2.0', id: 'id-1', result: { note: 'line\u2028sep\u2029end' } });
    expect(dispatchJs).not.toContain('\u2028');
    expect(dispatchJs).not.toContain('\u2029');
    expect(dispatchJs).toContain('\\u2028');
    expect(dispatchJs).toContain('\\u2029');
  });
});

describe('HarmonyOS Rich UI views & i18n wiring', () => {
  it('wires A2UI sheet/receipt, ChatPreview promote, and MCP App fallback cleanly into ChatResultTail', () => {
    const tail = readFileSync(new URL('../entry/src/main/ets/view/ChatResultTail.ets', import.meta.url), 'utf8');
    const a2ui = readFileSync(new URL('../entry/src/main/ets/view/A2uiSurfacePanel.ets', import.meta.url), 'utf8');
    const preview = readFileSync(new URL('../entry/src/main/ets/view/ChatPreviewPanel.ets', import.meta.url), 'utf8');
    const mcpApp = readFileSync(new URL('../entry/src/main/ets/view/ChatMcpAppPanel.ets', import.meta.url), 'utf8');

    expect(tail).toContain('A2uiSurfacePanel(');
    expect(tail).toContain('ChatPreviewPanel(');
    expect(tail).toContain('ChatMcpAppPanel(');

    expect(a2ui).toContain('.bindSheet($$this.sheetOpen, this.surfaceSheet');
    expect(a2ui).toContain('a2uiShouldRenderDrawerLauncher(');
    expect(a2ui).toContain('chat-a2ui-receipt-');
    expect(a2ui).toContain(".opacity(this.status !== 'active' ? 0.72 : 1)");
    expect(a2ui).toContain('parseA2uiLockedError(');
    expect(a2ui).toContain('HitTestMode.None');

    expect(preview).toContain('/api/chat-previews/');
    expect(preview).toContain('/promote');
    expect(preview).toContain('.onLoadIntercept(');
    expect(preview).toContain('.geolocationAccess(false)');
    expect(preview).toContain('.databaseAccess(false)');
    expect(preview).toContain('.multiWindowAccess(false)');
    expect(preview).toContain('.bindContentCover($$this.sheetOpen, this.previewSheet');
    expect(preview).not.toContain('.padding(14)');

    const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const sideChat = readFileSync(new URL('../entry/src/main/ets/view/SideChatSheet.ets', import.meta.url), 'utf8');
    expect(chatView).toContain('excludeChatPreviews: true');
    expect(chatView).toContain('ChatPreviewPanel({ preview: previewItem.item })');
    expect(sideChat).toContain('excludeChatPreviews: true');
    expect(sideChat).toContain('ChatPreviewPanel({ preview: previewItem.item })');
    expect(tail).toContain('constraintSize({ maxWidth: 672 })');
    expect(buildChatPreviewDocumentHtml('<div>Hi</div>', '', '', false)).toContain('html{max-width:100%;overflow-x:auto}');

    expect(mcpApp).toContain('/api/mcp-apps/');
    expect(mcpApp).toContain('/resource');
    expect(mcpApp).toContain('/tools/call');
    expect(mcpApp).toContain('/context');
    expect(mcpApp).toContain('xopcConfirmDialog(');
    expect(mcpApp).toContain('XopcMarkdownView(');
    expect(mcpApp).toContain('.geolocationAccess(false)');
    expect(mcpApp).toContain('.databaseAccess(false)');
    expect(mcpApp).toContain('.multiWindowAccess(false)');
    expect(mcpApp).not.toContain('approved: true');
    expect(mcpApp).not.toContain("'MCP · '");
  });

  it('contains all Rich UI i18n keys with zero technical jargon and placeholder parity in base and zh_CN string.json', () => {
    const base = JSON.parse(readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8')) as {
      string: Array<{ name: string; value: string }>;
    };
    const zh = JSON.parse(readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8')) as {
      string: Array<{ name: string; value: string }>;
    };
    const baseMap = new Map(base.string.map((entry) => [entry.name, entry.value]));
    const zhMap = new Map(zh.string.map((entry) => [entry.name, entry.value]));
    const jargon = /\b(A2UI|MCP|JSON-RPC|ArkWeb|WebView|fallbackMarkdown)\b/i;
    const expectedKeys = [
      'chat_a2ui_default_title',
      'chat_a2ui_status_submitted',
      'chat_a2ui_status_superseded',
      'chat_a2ui_status_closed',
      'chat_a2ui_expand',
      'chat_a2ui_open_drawer',
      'chat_a2ui_drawer_hint',
      'chat_a2ui_opened_in_sheet',
      'chat_preview_default_title',
      'chat_preview_save_as_app',
      'chat_preview_saving_app',
      'chat_preview_saved_as_app',
      'chat_preview_save_failed',
      'chat_preview_load_failed',
      'chat_preview_opened_in_sheet',
      'chat_mcp_app_default_title',
      'chat_mcp_app_load_failed',
      'chat_mcp_app_opened_in_sheet',
      'chat_mcp_app_approval_title',
      'chat_mcp_app_approval_message',
      'chat_mcp_app_open_settings',
    ];
    for (const key of expectedKeys) {
      const baseVal = baseMap.get(key);
      const zhVal = zhMap.get(key);
      expect(baseVal, `missing ${key} in base/element/string.json`).toBeDefined();
      expect(zhVal, `missing ${key} in zh_CN/element/string.json`).toBeDefined();
      expect(jargon.test(baseVal!), `jargon in base ${key}: ${baseVal}`).toBe(false);
      expect(jargon.test(zhVal!), `jargon in zh_CN ${key}: ${zhVal}`).toBe(false);
      const basePlaceholders = (baseVal!.match(/%(\d+\$)?[sd]/g) ?? []).join(',');
      const zhPlaceholders = (zhVal!.match(/%(\d+\$)?[sd]/g) ?? []).join(',');
      expect(basePlaceholders, `placeholder mismatch on ${key}`).toBe(zhPlaceholders);
    }
  });
});
