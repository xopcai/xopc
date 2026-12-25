import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  mcpAppContextPath,
  mcpAppResourcePath,
  mcpAppToolCallPath,
  uiSurfaceActionPath,
} from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { extractMcpToolUiPayload, persistMcpAppSurface } from '../../../../agent/mcp/mcp-apps.js';
import { createEmitA2uiSurfaceTool } from '../../../../agent/tools/ui-surface-tool.js';
import { ConfigSchema } from '../../../../config/schema.js';
import {
  closeXopcDatabase,
  ensureSessionRecord,
  getSessionMetadata,
  getUiSurface,
  listPendingHiddenContexts,
  openXopcDatabase,
} from '../../../../storage/sqlite/index.js';
import { buckets } from '../../../rate-limit/index.js';
import type { GatewayService } from '../../../service.js';
import { SessionInputCoordinator } from '../../../service/session-input-coordinator.js';
import { createHonoApp } from '../../app.js';

describe('Rich UI authenticated listening Gateway E2E (lazy-bundles + SQLite)', () => {
  it('routes A2UI surfaces and MCP Apps through real auth middleware, lazy-bundles, and persistent SQLite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-rich-ui-e2e-'));
    const dbPath = join(dir, 'xopc.db');
    openXopcDatabase({ path: dbPath });
    buckets.resetAllForTests();

    const auth = { mode: 'token' as const, token: 'rich-ui-e2e-token' };
    const inputs = new SessionInputCoordinator({
      sessionExists: async () => true,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [],
      execute: async () => ({ status: 'ok', summary: 'Continued' }),
      steer: async () => false,
      emit: () => {},
    });
    const service = {
      currentConfig: ConfigSchema.parse({ gateway: { auth } }),
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18791,
      isGatewayReady: () => true,
      getHealth: () => ({ status: 'healthy' }),
      submitSessionInput: inputs.submit.bind(inputs),
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    const conversationId = '7b2a9d11-1c9d-4d62-97bc-0d7b6401e111';

    try {
      if (!gateway.listening) await once(gateway, 'listening');
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('Missing listener address');
      const base = `http://127.0.0.1:${address.port}`;

      ensureSessionRecord(conversationId, dir, { agentId: 'main' });
      const transcriptId = getSessionMetadata(conversationId)!.transcriptId!;

      async function authedJson(path: string, method = 'GET', body?: unknown) {
        const res = await fetch(base + path, {
          method,
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, data: await res.json() };
      }

      // 1. Create an A2UI surface via the real Agent tool.
      const emitTool = createEmitA2uiSurfaceTool({
        getConversationId: () => conversationId,
        getTranscriptId: () => transcriptId,
      });
      const emitted = await emitTool.execute('tc-1', {
        surfaceId: 'surface_trip_e2e',
        title: 'Trip preferences',
        catalogId: A2UI_V1_BASIC_CATALOG_ID,
        components: [
          { id: 'root', component: 'Column', children: ['title', 'submit_btn'] },
          { id: 'title', component: 'Text', text: 'Select your budget' },
          { id: 'submit_lbl', component: 'Text', text: 'Confirm' },
          {
            id: 'submit_btn',
            component: 'Button',
            child: 'submit_lbl',
            action: { event: { name: 'submitTrip', context: { budget: { '@path': '/budget' } } } },
          },
        ],
        dataModel: { budget: 5000 },
        actionBindings: {
          submitTrip: { kind: 'agent_turn', intent: 'confirm_trip_budget', lockOnSubmit: true },
          expandPanel: {
            kind: 'host_effect',
            effect: { kind: 'set_display_mode', surfaceId: 'surface_trip_e2e', mode: 'sidepane' },
          },
        },
        fallbackMarkdown: 'Select trip budget (default 5000).',
      });
      expect(emitted.details.surfaceId).toBe('surface_trip_e2e');

      // Unauthenticated requests are rejected with 401 before lazy bundle dispatch.
      expect((await fetch(`${base}/api/ui-surfaces/surface_trip_e2e`)).status).toBe(401);
      expect(
        (await fetch(`${base}${uiSurfaceActionPath('surface_trip_e2e')}`, { method: 'POST' })).status,
      ).toBe(401);

      // Authenticated GET loads through the `ui-surfaces` lazy bundle.
      const fetched = await authedJson('/api/ui-surfaces/surface_trip_e2e');
      expect(fetched.status).toBe(200);
      expect(fetched.data.surface).toMatchObject({
        surfaceId: 'surface_trip_e2e',
        status: 'active',
        revision: 1,
      });

      const listed = await authedJson(
        `/api/conversations/${conversationId}/ui-surfaces?transcriptId=${encodeURIComponent(transcriptId)}`,
      );
      expect(listed.status).toBe(200);
      expect(listed.data.surfaces).toHaveLength(1);

      // Unbound action fails closed with 403.
      const deniedAction = await authedJson(uiSurfaceActionPath('surface_trip_e2e'), 'POST', {
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'evilAction',
          surfaceId: 'surface_trip_e2e',
          sourceComponentId: 'submit_btn',
          timestamp: '2026-12-06T23:15:00+08:00',
          context: {},
        },
      });
      expect(deniedAction.status).toBe(403);
      expect(deniedAction.data.code).toBe('ACTION_NOT_ALLOWED');

      // Allowlisted host_effect action returns set_display_mode effect.
      const effectRes = await authedJson(uiSurfaceActionPath('surface_trip_e2e'), 'POST', {
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'expandPanel',
          surfaceId: 'surface_trip_e2e',
          sourceComponentId: 'submit_btn',
          timestamp: '2026-12-06T23:15:01+08:00',
          context: {},
        },
      });
      expect(effectRes.status).toBe(200);
      expect(effectRes.data.effects).toEqual([
        { kind: 'set_display_mode', surfaceId: 'surface_trip_e2e', mode: 'sidepane' },
      ]);

      // Allowlisted agent_turn action locks the surface and writes HiddenContextItem.
      const submitRes = await authedJson(uiSurfaceActionPath('surface_trip_e2e'), 'POST', {
        version: A2UI_PROTOCOL_V1,
        action: {
          name: 'submitTrip',
          surfaceId: 'surface_trip_e2e',
          sourceComponentId: 'submit_btn',
          timestamp: '2026-12-06T23:15:02+08:00',
          context: { budget: 6500 },
        },
      });
      expect(submitRes.status).toBe(200);
      expect(submitRes.data.status).toBe('submitted');
      expect(typeof submitRes.data.hiddenContextId).toBe('string');
      await inputs.waitForCompletion(conversationId, `ui-surface:${submitRes.data.hiddenContextId}`);

      // Reopen SQLite to confirm state & hidden context survive Gateway restart.
      closeXopcDatabase();
      openXopcDatabase({ path: dbPath });
      const reloaded = await authedJson('/api/ui-surfaces/surface_trip_e2e');
      expect(reloaded.status).toBe(200);
      expect(reloaded.data.surface.status).toBe('submitted');
      expect(listPendingHiddenContexts(conversationId, transcriptId)).toHaveLength(1);

      // 2. Persist an MCP App surface and verify `mcp-apps` lazy bundle auth, scoping, and context persistence.
      const mcpPayload = extractMcpToolUiPayload({
        toolName: 'mcp__linear__list_issues',
        resultMeta: { ui: { resourceUri: 'ui://linear/board.html' } },
        structuredContent: { issues: [{ id: 'ISS-1', title: 'Ship Rich UI' }] },
        fallbackMarkdown: '1 sprint issue: ISS-1.',
      });
      expect(mcpPayload).not.toBeNull();
      const { surface: mcpSurface } = persistMcpAppSurface({
        surfaceId: 'mcp_linear_e2e',
        conversationId,
        transcriptId,
        payload: mcpPayload!,
      });

      expect((await fetch(`${base}${mcpAppResourcePath(mcpSurface.surfaceId)}`)).status).toBe(401);
      expect((await fetch(`${base}${mcpAppContextPath(mcpSurface.surfaceId)}`, { method: 'POST' })).status).toBe(401);

      // Missing surface returns 404 via the `mcp-apps` lazy bundle.
      const missingRes = await authedJson(mcpAppResourcePath('mcp_missing_id'));
      expect(missingRes.status).toBe(404);

      // Cross-server tool call is rejected with 403 before invoking any MCP runtime.
      const crossServer = await authedJson(mcpAppToolCallPath(mcpSurface.surfaceId), 'POST', {
        name: 'mcp__github__delete_repo',
        arguments: {},
      });
      expect(crossServer.status).toBe(403);
      expect(crossServer.data.code).toBe('CROSS_SERVER_TOOL_DENIED');

      // Context update persists HiddenContextItem and widgetState patch.
      const ctxRes = await authedJson(mcpAppContextPath(mcpSurface.surfaceId), 'POST', {
        kind: 'update_model_context',
        summaryText: 'User filtered sprint board to high priority issues.',
        widgetState: { priorityFilter: 'high' },
      });
      expect(ctxRes.status).toBe(200);
      expect(ctxRes.data.ok).toBe(true);
      expect(getUiSurface(mcpSurface.surfaceId)?.dataPatches.length).toBeGreaterThan(0);
      expect(listPendingHiddenContexts(conversationId, transcriptId)).toHaveLength(2);
    } finally {
      gateway.close();
      closeXopcDatabase();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
