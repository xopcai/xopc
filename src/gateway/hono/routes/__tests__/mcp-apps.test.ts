import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
} from '@xopcai/gateway-contract';

import {
  MCP_APP_MAX_RESOURCE_BYTES,
  extractMcpToolUiPayload,
  persistMcpAppSurface,
} from '../../../../agent/mcp/mcp-apps.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/connection.js';
import { listHiddenContextsForTranscript } from '../../../../storage/sqlite/hidden-context-repository.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';
import {
  createUiSurface,
  getUiSurface,
  updateUiSurfaceState,
} from '../../../../storage/sqlite/ui-surface-repository.js';
import {
  registerMcpAppRoutes,
  resolveScopedMcpAppToolName,
  type McpAppRuntimeBridge,
} from '../mcp-apps.js';

function setupSessionDb(): void {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: ':memory:' });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace');
  `);
}

function seedMcpAppSurface(surfaceId = 'mcp_board_1'): void {
  const payload = extractMcpToolUiPayload({
    toolName: 'mcp__linear__sprint_board',
    toolInput: { sprint: 'W49' },
    resultMeta: {
      ui: {
        resourceUri: 'ui://linear/board.html',
        csp: {
          resourceDomains: ['https://cdn.linear.app', 'https://localhost:9999', 'https://*.evil.com'],
          connectDomains: ['https://api.linear.app', 'https://127.0.0.1'],
        },
      },
    },
    structuredContent: { issues: [{ id: 'ISS-1' }] },
    fallbackMarkdown: 'Sprint board with 1 issue.',
    title: 'Linear Sprint Board',
  });
  persistMcpAppSurface({
    surfaceId,
    conversationId: 'conv-1',
    transcriptId: 'tr-1',
    payload: payload!,
    now: 2000,
  });
}

describe('MCP App Gateway routes', () => {
  let app: Hono;
  let bridge: McpAppRuntimeBridge;
  let readResourceMock: ReturnType<typeof vi.fn<McpAppRuntimeBridge['readResource']>>;
  let callToolMock: ReturnType<typeof vi.fn<McpAppRuntimeBridge['callTool']>>;
  let describeToolMock: ReturnType<typeof vi.fn<NonNullable<McpAppRuntimeBridge['describeTool']>>>;

  beforeEach(() => {
    setupSessionDb();
    seedMcpAppSurface();

    readResourceMock = vi.fn<McpAppRuntimeBridge['readResource']>(async () => ({
      contents: [
        {
          uri: 'ui://linear/board.html',
          mimeType: 'text/html;profile=mcp-app',
          text: '<!doctype html><html><body><h1>Sprint Board</h1></body></html>',
        },
      ],
    }));

    callToolMock = vi.fn<McpAppRuntimeBridge['callTool']>(async ({ toolName, args }) => ({
      content: [{ type: 'text', text: `Executed ${toolName}` }],
      structuredContent: { toolName, args, ok: true },
      isError: false,
    }));

    describeToolMock = vi.fn<NonNullable<McpAppRuntimeBridge['describeTool']>>(async ({ toolName }) => {
      if (toolName === 'list_issues') return { readOnlyHint: true, destructiveHint: false };
      if (toolName === 'delete_issue') return { readOnlyHint: false, destructiveHint: true };
      return null;
    });

    bridge = {
      readResource: readResourceMock,
      callTool: callToolMock,
      describeTool: describeToolMock,
    };

    app = new Hono();
    registerMcpAppRoutes(app, {} as never, bridge);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  describe('GET /api/mcp-apps/:surfaceId/resource', () => {
    it('serves validated HTML with strict fail-closed HTTP sandbox CSP, injected meta CSP, and security headers', async () => {
      const res = await app.request('/api/mcp-apps/mcp_board_1/resource');
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<h1>Sprint Board</h1>');
      expect(html).toMatch(/<meta http-equiv="Content-Security-Policy" content="[^"]+">/);
      expect(html).toContain('default-src &#39;none&#39;');
      expect(html).toContain('worker-src &#39;none&#39;');
      expect(html).toContain('connect-src https://api.linear.app');
      const metaMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
      expect(metaMatch?.[1]).not.toContain('frame-ancestors');
      expect(metaMatch?.[1]).not.toContain('sandbox');

      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');

      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'unsafe-inline' https://cdn.linear.app");
      expect(csp).toContain('connect-src https://api.linear.app');
      expect(csp).toContain("worker-src 'none'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain('sandbox allow-scripts');
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).not.toContain('localhost');
      expect(csp).not.toContain('127.0.0.1');
      expect(csp).not.toContain('*');

      expect(readResourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          serverName: 'linear',
          uri: 'ui://linear/board.html',
          conversationId: 'conv-1',
        }),
      );
    });

    it('rejects mismatched resource URI returned by MCP server', async () => {
      readResourceMock.mockResolvedValueOnce({
        contents: [
          {
            uri: 'ui://linear/wrong-board.html',
            mimeType: 'text/html;profile=mcp-app',
            text: '<h1>Spoofed</h1>',
          },
        ],
      });

      const res = await app.request('/api/mcp-apps/mcp_board_1/resource');
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ ok: false, code: 'INVALID_URI' });
    });

    it('rejects missing surfaces, non-mcp_app surfaces, invalid MIME types, and oversized HTML', async () => {
      expect((await app.request('/api/mcp-apps/does_not_exist/resource')).status).toBe(404);

      createUiSurface({
        surfaceId: 'a2ui_card_1',
        conversationId: 'conv-1',
        transcriptId: 'tr-1',
        kind: 'a2ui_surface',
        protocolVersion: A2UI_PROTOCOL_V1,
        catalogOrServer: A2UI_V1_BASIC_CATALOG_ID,
        title: 'A2UI Card',
        spec: [],
        fallbackMarkdown: 'Card',
      });
      expect((await app.request('/api/mcp-apps/a2ui_card_1/resource')).status).toBe(400);

      readResourceMock.mockResolvedValueOnce({
        contents: [{ uri: 'ui://linear/board.html', mimeType: 'application/javascript', text: 'alert(1)' }],
      });
      const badMime = await app.request('/api/mcp-apps/mcp_board_1/resource');
      expect(badMime.status).toBe(415);
      expect(await badMime.json()).toMatchObject({ ok: false, code: 'UNSUPPORTED_MIME_TYPE' });

      readResourceMock.mockResolvedValueOnce({
        contents: [
          {
            uri: 'ui://linear/board.html',
            mimeType: 'text/html',
            text: 'x'.repeat(MCP_APP_MAX_RESOURCE_BYTES + 10),
          },
        ],
      });
      const tooLarge = await app.request('/api/mcp-apps/mcp_board_1/resource');
      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' });
    });
  });

  describe('POST /api/mcp-apps/:surfaceId/tools/call', () => {
    it('executes read-only tools without approval and updates surface uiMeta + revision', async () => {
      const res = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'mcp__linear__list_issues',
          arguments: { state: 'in_progress' },
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: true,
        surfaceId: 'mcp_board_1',
        serverName: 'linear',
        toolName: 'list_issues',
        revision: 2,
        result: {
          structuredContent: { toolName: 'list_issues', args: { state: 'in_progress' }, ok: true },
          isError: false,
        },
      });

      expect(callToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          serverName: 'linear',
          toolName: 'list_issues',
          args: { state: 'in_progress' },
          conversationId: 'conv-1',
        }),
      );

      const persisted = getUiSurface('mcp_board_1');
      expect(persisted?.revision).toBe(2);
      expect(persisted?.uiMeta?.structuredContent).toEqual({
        toolName: 'list_issues',
        args: { state: 'in_progress' },
        ok: true,
      });
    });

    it('fails closed with 403 APPROVAL_REQUIRED for mutating or undescribed tools when unapproved', async () => {
      const mutatingRes = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'delete_issue',
          arguments: { issueId: 'ISS-1' },
        }),
      });

      expect(mutatingRes.status).toBe(403);
      expect(await mutatingRes.json()).toMatchObject({
        ok: false,
        code: 'APPROVAL_REQUIRED',
        effect: { kind: 'open_permission_review' },
        destructiveHint: true,
      });
      expect(callToolMock).not.toHaveBeenCalled();

      // Unknown tool (describeTool returns null) also fails closed!
      const unknownRes = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'update_issue',
          arguments: { issueId: 'ISS-1' },
        }),
      });
      expect(unknownRes.status).toBe(403);
      expect(await unknownRes.json()).toMatchObject({
        ok: false,
        code: 'APPROVAL_REQUIRED',
        effect: { kind: 'open_permission_review' },
      });
      expect(callToolMock).not.toHaveBeenCalled();
    });

    it('fails closed when client spoofs approved: true without server-side authorizeMutatingTool, and enforces authorizeMutatingTool policy hook', async () => {
      // Spoofed client-supplied approved: true must be rejected when no server-side verifier exists.
      const spoofedRes = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'delete_issue',
          arguments: { issueId: 'ISS-1' },
          approved: true,
        }),
      });
      expect(spoofedRes.status).toBe(400);
      expect(callToolMock).not.toHaveBeenCalled();

      // Server-side authorizeMutatingTool returning true authorizes execution.
      const approvingApp = new Hono();
      const authorizeSpy = vi.fn(() => true);
      registerMcpAppRoutes(approvingApp, {} as never, {
        ...bridge,
        authorizeMutatingTool: authorizeSpy,
      });
      const approvedRes = await approvingApp.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'delete_issue',
          arguments: { issueId: 'ISS-1' },
        }),
      });
      expect(approvedRes.status).toBe(200);
      expect(authorizeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          serverName: 'linear',
          toolName: 'delete_issue',
          surfaceId: 'mcp_board_1',
          destructiveHint: true,
        }),
      );
      expect(callToolMock).toHaveBeenCalledTimes(1);

      // Server-side authorizeMutatingTool returning false fails closed with 403 APPROVAL_REQUIRED.
      const strictApp = new Hono();
      registerMcpAppRoutes(strictApp, {} as never, {
        ...bridge,
        authorizeMutatingTool: () => false,
      });
      const deniedByPolicy = await strictApp.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'delete_issue',
          arguments: { issueId: 'ISS-1' },
        }),
      });
      expect(deniedByPolicy.status).toBe(403);
      expect(await deniedByPolicy.json()).toMatchObject({
        ok: false,
        code: 'APPROVAL_REQUIRED',
        effect: { kind: 'open_permission_review' },
      });
      expect(callToolMock).toHaveBeenCalledTimes(1);
    });

    it('blocks cross-server tool calls and calls on closed surfaces', async () => {
      expect(resolveScopedMcpAppToolName('mcp__github__delete_repo', 'linear').ok).toBe(false);
      expect(resolveScopedMcpAppToolName('github/delete_repo', 'linear').ok).toBe(false);

      const crossServerRes = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'mcp__github__delete_repo',
          arguments: { repo: 'xopc' },
        }),
      });
      expect(crossServerRes.status).toBe(403);
      expect(await crossServerRes.json()).toMatchObject({
        ok: false,
        code: 'CROSS_SERVER_TOOL_DENIED',
      });
      expect(callToolMock).not.toHaveBeenCalled();

      updateUiSurfaceState({ surfaceId: 'mcp_board_1', status: 'closed' });
      const closedRes = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'list_issues' }),
      });
      expect(closedRes.status).toBe(409);
      expect(await closedRes.json()).toMatchObject({ ok: false, code: 'SURFACE_CLOSED' });
    });

    it('rejects unknown extra JSON properties via strict Zod validation', async () => {
      const res = await app.request('/api/mcp-apps/mcp_board_1/tools/call', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'list_issues',
          serverName: 'github',
        }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/mcp-apps/:surfaceId/context', () => {
    it('persists hidden context and widgetState patch on update_model_context', async () => {
      const res = await app.request('/api/mcp-apps/mcp_board_1/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'update_model_context',
          summaryText: 'User filtered board to Priority: High and selected ISS-1.',
          widgetState: { filter: 'high', selectedId: 'ISS-1' },
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: true,
        surfaceId: 'mcp_board_1',
        revision: 2,
      });
      expect(typeof body.hiddenContextId).toBe('string');

      const hiddenItems = listHiddenContextsForTranscript('conv-1', 'tr-1');
      expect(hiddenItems).toHaveLength(1);
      expect(hiddenItems[0]).toMatchObject({
        id: body.hiddenContextId,
        sourceKind: 'mcp_app_context',
        sourceSurfaceId: 'mcp_board_1',
        summaryText: 'User filtered board to Priority: High and selected ISS-1.',
        payload: {
          kind: 'update_model_context',
          widgetState: { filter: 'high', selectedId: 'ISS-1' },
        },
      });

      const surface = getUiSurface('mcp_board_1');
      expect(surface?.revision).toBe(2);
      expect(surface?.dataPatches).toHaveLength(1);
      expect(surface?.uiMeta?.widgetState).toEqual({ filter: 'high', selectedId: 'ISS-1' });
    });

    it('returns composer handoff payload or invokes dispatchFollowUp on follow_up_message', async () => {
      const handoffRes = await app.request('/api/mcp-apps/mcp_board_1/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'follow_up_message',
          text: 'Draft a release note for ISS-1.',
          widgetState: { selectedId: 'ISS-1' },
        }),
      });

      expect(handoffRes.status).toBe(200);
      expect(await handoffRes.json()).toMatchObject({
        ok: true,
        dispatched: false,
        revision: 2,
        handoff: {
          conversationId: 'conv-1',
          transcriptId: 'tr-1',
          text: 'Draft a release note for ISS-1.',
        },
        effect: {
          kind: 'fill_composer',
          text: 'Draft a release note for ISS-1.',
          replace: false,
        },
      });

      const dispatchFollowUp = vi.fn(async () => ({ runId: 'run-42', queued: true }));
      const dispatchApp = new Hono();
      registerMcpAppRoutes(dispatchApp, {} as never, { ...bridge, dispatchFollowUp });

      const dispatchRes = await dispatchApp.request('/api/mcp-apps/mcp_board_1/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'follow_up_message',
          text: 'Reassign ISS-1 to Alice.',
        }),
      });

      expect(dispatchRes.status).toBe(200);
      expect(await dispatchRes.json()).toMatchObject({
        ok: true,
        dispatched: true,
        triggeredRunId: 'run-42',
      });
      expect(dispatchFollowUp).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv-1',
          transcriptId: 'tr-1',
          surfaceId: 'mcp_board_1',
          text: 'Reassign ISS-1 to Alice.',
        }),
      );
    });

    it('rejects oversized widgetState with 413 and malformed payloads with 400', async () => {
      const oversizedRes = await app.request('/api/mcp-apps/mcp_board_1/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'update_model_context',
          summaryText: 'Oversized widget state',
          widgetState: { blob: 'x'.repeat(70 * 1024) },
        }),
      });
      expect(oversizedRes.status).toBe(413);
      expect(await oversizedRes.json()).toMatchObject({ ok: false, code: 'WIDGET_STATE_TOO_LARGE' });

      const invalidRes = await app.request('/api/mcp-apps/mcp_board_1/context', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'unknown_kind',
          summaryText: 'hello',
        }),
      });
      expect(invalidRes.status).toBe(400);
    });
  });
});
