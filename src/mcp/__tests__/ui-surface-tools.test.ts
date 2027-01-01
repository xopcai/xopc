import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProductDeliveryEnvelope } from '@xopcai/gateway-contract';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { buildExternalWarmContextBrief } from '../../agent/external/context-brief.js';
import {
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
} from '../../agent/external/mcp-bridge.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { ChatPreviewService } from '../../chat-previews/index.js';
import { ConfigSchema } from '../../config/schema.js';
import type { McpAppRuntimeBridge } from '../../gateway/hono/routes/mcp-apps.js';
import { productDeliveries } from '../../session/compact-history.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { ensureSessionRecord } from '../../storage/sqlite/session-repository.js';
import { getUiSurface } from '../../storage/sqlite/ui-surface-repository.js';
import { authenticateMcpConnection } from '../connection-grants.js';
import { listMcpResources, readMcpResource } from '../resources-and-prompts.js';
import { mcpUiSurfaceTools, registerUiSurfaceTools } from '../ui-surface-tools.js';

describe('MCP xopc.ui_surface / chat_preview / mcp_apps tools & external agent bridge', () => {
  let tempDir: string;
  let conversationId: string;
  let otherConversationId: string;
  let chatPreviews: ChatPreviewService;
  let dispatcher: CapabilityDispatcher;
  let onUiSurfaceEvent: ReturnType<typeof vi.fn>;
  let mcpAppBridge: McpAppRuntimeBridge;
  const prevStateDir = process.env.XOPC_STATE_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-mcp-ui-surface-'));
    process.env.XOPC_STATE_DIR = tempDir;
    openXopcDatabase(join(tempDir, 'xopc.db'));

    conversationId = randomUUID();
    otherConversationId = randomUUID();
    ensureSessionRecord(conversationId, tempDir, { agentId: 'codex-1' });
    ensureSessionRecord(otherConversationId, tempDir, { agentId: 'codex-1' });

    chatPreviews = new ChatPreviewService();
    onUiSurfaceEvent = vi.fn();
    mcpAppBridge = {
      readResource: vi.fn(async () => ({ contents: [] })),
      listTools: vi.fn(async () => [
        {
          name: 'list_issues',
          description: 'Render interactive issue board',
          readOnlyHint: true,
          meta: { ui: { resourceUri: 'ui://linear/issue-board' } },
        },
        {
          name: 'ping',
          description: 'Plain text ping',
          readOnlyHint: true,
        },
      ]),
      describeTool: vi.fn(async ({ toolName }) => (
        toolName === 'list_issues'
          ? {
              name: 'list_issues',
              readOnlyHint: true,
              meta: { ui: { resourceUri: 'ui://linear/issue-board' } },
            }
          : { name: toolName, readOnlyHint: true }
      )),
      callTool: vi.fn(async ({ toolName }) => (
        toolName === 'list_issues'
          ? {
              content: [{ type: 'text', text: 'Found 2 open issues: ENG-101, ENG-102' }],
              structuredContent: { issues: [{ id: 'ENG-101' }, { id: 'ENG-102' }] },
              _meta: { ui: { resourceUri: 'ui://linear/issue-board' } },
              isError: false,
            }
          : {
              content: [{ type: 'text', text: 'pong' }],
              isError: false,
            }
      )),
    };

    dispatcher = new CapabilityDispatcher();
    registerUiSurfaceTools(dispatcher, {
      getChatPreviews: () => chatPreviews,
      getMcpAppBridge: () => mcpAppBridge,
      onUiSurfaceEvent,
    });
    for (const [id, spec] of Object.entries(mcpUiSurfaceTools)) {
      dispatcher.exposeToMcp(id, spec);
    }
  });

  afterEach(() => {
    revokeAllExternalSessionMcpGrants();
    closeXopcDatabase();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  function mcpCtx(convId?: string) {
    return {
      principalId: 'mcp:test-ui-conn',
      surface: 'mcp' as const,
      scopes: ['sessions.read', 'sessions.write'] as const,
      allowedCapabilities: Object.keys(mcpUiSurfaceTools),
      conversationId: convId,
      authorize: () => true,
    };
  }

  function callCap(id: string, input: unknown, convId: string | undefined, idempotencyKey?: string) {
    const ctx = mcpCtx(convId);
    const descriptor = dispatcher.describe(id, ctx);
    return dispatcher.call(id, input, ctx, {
      majorVersion: descriptor.majorVersion,
      descriptorDigest: descriptor.descriptorDigest,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  it('emits and updates an A2UI surface bound to the active conversation with delivery extraction', async () => {
    const emitted = await callCap(
      'xopc.ui_surface.emit',
      {
        title: 'Choose Gmail Account',
        surfaceId: 'gmail_picker_1',
        components: [
          { id: 'root', component: 'Column', children: ['prompt', 'btn_personal'] },
          { id: 'prompt', component: 'Text', text: 'Which Gmail account should we inspect?' },
          {
            id: 'btn_personal',
            component: 'Button',
            variant: 'primary',
            label: 'Personal Gmail',
            action: { event: { name: 'pickAccount', context: { account: 'personal' } } },
          },
        ],
        actionBindings: {
          pickAccount: {
            kind: 'agent_turn',
            intent: 'select_gmail_account',
            summaryTemplate: 'User selected {{account}}',
          },
        },
        fallbackMarkdown: 'Choose Gmail account: Personal Gmail',
      },
      conversationId,
      'emit-1',
    ) as { ok: true; surfaceId: string; revision: number; delivery: unknown };

    expect(emitted.ok).toBe(true);
    expect(emitted.surfaceId).toBe('gmail_picker_1');
    expect(emitted.revision).toBe(1);

    const envelope = parseProductDeliveryEnvelope(emitted.delivery);
    expect(envelope?.presentation?.kind).toBe('a2ui_surface');
    expect(productDeliveries({ content: [{ type: 'text', text: JSON.stringify(emitted) }] })).toHaveLength(1);
    expect(onUiSurfaceEvent).toHaveBeenCalledTimes(1);

    const persisted = getUiSurface('gmail_picker_1');
    expect(persisted?.conversationId).toBe(conversationId);

    const updated = await callCap(
      'xopc.ui_surface.update',
      {
        surfaceId: 'gmail_picker_1',
        dataPatches: [{ path: '/status', value: 'done' }],
        status: 'closed',
      },
      conversationId,
      'update-1',
    ) as { ok: true; revision: number; status: string };

    expect(updated.ok).toBe(true);
    expect(updated.revision).toBe(2);
    expect(updated.status).toBe('closed');
    expect(onUiSurfaceEvent).toHaveBeenCalledTimes(2);

    // Cross-conversation update is rejected
    await expect(
      callCap('xopc.ui_surface.update', { surfaceId: 'gmail_picker_1', status: 'active' }, otherConversationId, 'update-cross'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // direct_capability is forbidden for LLM-emitted surfaces
    await expect(
      callCap(
        'xopc.ui_surface.emit',
        {
          title: 'Forbidden',
          components: [{ id: 'root', component: 'Text', text: 'Hi' }],
          actionBindings: {
            bad: { kind: 'direct_capability', capabilityId: 'xopc.tasks.create' },
          },
          fallbackMarkdown: 'Hi',
        },
        conversationId,
        'emit-bad',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    // Requires active conversation
    await expect(
      callCap(
        'xopc.ui_surface.emit',
        {
          title: 'No Conv',
          components: [{ id: 'root', component: 'Text', text: 'Hi' }],
          fallbackMarkdown: 'Hi',
        },
        undefined,
        'emit-noconv',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('creates, reads, and revises chat previews scoped to the active conversation', async () => {
    const largeMarkup = `<main><h1>Calc</h1>${'<p>row</p>'.repeat(4_000)}</main>`;
    const created = await callCap(
      'xopc.chat_preview.create',
      {
        title: 'Loan Calculator',
        markup: largeMarkup,
        styles: 'main { padding: 12px; }',
        script: 'console.log("ready");',
        preferredHeight: 360,
      },
      conversationId,
      'prev-create-1',
    ) as {
      ok: true;
      preview: { id: string; latestRevision: string };
      revision: { sourceHash: string; markupBytes: number; stylesBytes: number; scriptBytes: number; markup?: string };
      delivery: unknown;
    };

    expect(created.ok).toBe(true);
    expect(created.revision.markup).toBeUndefined();
    expect(created.revision.markupBytes).toBe(Buffer.byteLength(largeMarkup));
    expect(JSON.stringify(created).length).toBeLessThan(4_000);
    const envelope = parseProductDeliveryEnvelope(created.delivery);
    expect(envelope?.presentation?.kind).toBe('inline_preview');
    expect(productDeliveries({ content: [{ type: 'text', text: JSON.stringify(created) }] })).toHaveLength(1);

    const fetched = await callCap(
      'xopc.chat_preview.get',
      { previewId: created.preview.id },
      conversationId,
    ) as { ok: true; preview: { id: string }; revision: { markup: string } };
    expect(fetched.revision.markup).toBe(largeMarkup);

    // Cross-conversation read & revise are blocked
    await expect(
      callCap('xopc.chat_preview.get', { previewId: created.preview.id }, otherConversationId),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const revised = await callCap(
      'xopc.chat_preview.revise',
      {
        previewId: created.preview.id,
        baseRevision: created.revision.sourceHash,
        markup: '<main><h1>Calc v2</h1></main>',
        styles: 'main { padding: 16px; }',
        script: '',
      },
      conversationId,
      'prev-revise-1',
    ) as { ok: true; revision: { sourceHash: string; markupBytes: number; markup?: string }; delivery: unknown };
    expect(revised.revision.markup).toBeUndefined();
    expect(revised.revision.markupBytes).toBe(Buffer.byteLength('<main><h1>Calc v2</h1></main>'));
    expect(parseProductDeliveryEnvelope(revised.delivery)?.presentation?.kind).toBe('inline_preview');

    const fetchedV2 = await callCap(
      'xopc.chat_preview.get',
      { previewId: created.preview.id },
      conversationId,
    ) as { ok: true; revision: { markup: string } };
    expect(fetchedV2.revision.markup).toContain('Calc v2');

    // Stale baseRevision throws REVISION_CONFLICT
    await expect(
      callCap(
        'xopc.chat_preview.revise',
        {
          previewId: created.preview.id,
          baseRevision: created.revision.sourceHash,
          markup: '<main>stale</main>',
          styles: '',
          script: '',
        },
        conversationId,
        'prev-revise-stale',
      ),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  });

  it('lists third-party MCP App tools and proxies MCP App calls into persisted inline surfaces', async () => {
    const listed = await callCap(
      'xopc.mcp_apps.list_tools',
      { serverName: 'linear' },
      conversationId,
    ) as { ok: true; tools: Array<{ name: string; hasUiApp: boolean; resourceUri?: string }> };

    expect(listed.ok).toBe(true);
    expect(listed.tools).toEqual([
      expect.objectContaining({ name: 'list_issues', hasUiApp: true, resourceUri: 'ui://linear/issue-board' }),
      expect.objectContaining({ name: 'ping', hasUiApp: false }),
    ]);

    const appCall = await callCap(
      'xopc.mcp_apps.call',
      { serverName: 'linear', toolName: 'list_issues', arguments: { team: 'ENG' } },
      conversationId,
      'mcp-app-1',
    ) as { ok: true; isMcpApp: boolean; surfaceId?: string; delivery?: unknown };

    expect(appCall.ok).toBe(true);
    expect(appCall.isMcpApp).toBe(true);
    expect(appCall.surfaceId).toBeTruthy();
    const delivery = parseProductDeliveryEnvelope(appCall.delivery);
    expect(delivery?.presentation?.kind).toBe('mcp_app');
    expect(getUiSurface(appCall.surfaceId!)?.kind).toBe('mcp_app');
    expect(onUiSurfaceEvent).toHaveBeenCalledTimes(1);

    const plainCall = await callCap(
      'xopc.mcp_apps.call',
      { serverName: 'linear', toolName: 'ping' },
      conversationId,
      'mcp-plain-1',
    ) as { ok: true; isMcpApp: boolean; summary: string; delivery?: unknown };

    expect(plainCall.isMcpApp).toBe(false);
    expect(plainCall.summary).toBe('pong');
    expect(plainCall.delivery).toBeUndefined();

    // Recursive xopc server invocation is forbidden
    await expect(
      callCap('xopc.mcp_apps.call', { serverName: 'xopc', toolName: 'xopc_notes_list' }, conversationId, 'mcp-self'),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('auto-mounts rich UI capabilities for external agents, serves xopc://guides/a2ui, and guides in context brief', async () => {
    const cfg = ConfigSchema.parse({});
    const conv = createConversation({ agentId: 'codex-1', sourceChannel: 'webchat' }, tempDir);
    seedTestAgentCatalog({
      defaults: { models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} }, skills: { mode: 'all-enabled', exclude: [] }, tools: {}, runtime: {} },
      agents: [{
        id: 'codex-1',
        enabled: true,
        profile: { name: 'Codex' },
        execution: { kind: 'codex', contextAccess: 'read_only' },
      }],
    });

    const readOnly = resolveExternalTurnMcpContext({
      workspaceDir: tempDir,
      agentId: 'codex-1',
      conversationId: conv.key,
      contextAccess: 'read_only',
      gatewayPort: 19999,
      cfg,
    });
    expect(readOnly.builtInMounted).toBe(true);
    const roToken = readOnly.servers.find(s => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const roGrant = authenticateMcpConnection(roToken);
    expect(roGrant?.capabilityIds).toContain('xopc.ui_surface.emit');
    expect(roGrant?.capabilityIds).toContain('xopc.ui_surface.update');
    expect(roGrant?.capabilityIds).toContain('xopc.chat_preview.create');
    expect(roGrant?.capabilityIds).toContain('xopc.chat_preview.revise');
    expect(roGrant?.capabilityIds).toContain('xopc.chat_preview.get');
    expect(roGrant?.capabilityIds).toContain('xopc.mcp_apps.list_tools');
    expect(roGrant?.capabilityIds).not.toContain('xopc.mcp_apps.call');

    const readWrite = resolveExternalTurnMcpContext({
      workspaceDir: tempDir,
      agentId: 'codex-1',
      conversationId: conv.key,
      contextAccess: 'read_write',
      gatewayPort: 19999,
      cfg,
    });
    const rwToken = readWrite.servers.find(s => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const rwGrant = authenticateMcpConnection(rwToken);
    expect(rwGrant?.capabilityIds).toContain('xopc.mcp_apps.call');

    const resources = listMcpResources(dispatcher, mcpCtx(conversationId));
    expect(resources.some(r => r.uri === 'xopc://guides/a2ui')).toBe(true);
    const guide = await readMcpResource('xopc://guides/a2ui', dispatcher, mcpCtx(conversationId));
    expect(guide.contents[0]).toMatchObject({ uri: 'xopc://guides/a2ui', mimeType: 'text/markdown' });

    const briefRw = buildExternalWarmContextBrief({
      conversationId: conv.key,
      contextAccess: 'read_write',
      builtInMcpMounted: true,
      cfg,
    });
    expect(briefRw).toContain('xopc_ui_surface_emit');
    expect(briefRw).toContain('xopc_chat_preview_create');
    expect(briefRw).toContain('xopc://guides/a2ui');
    expect(briefRw).toContain('rich_ui(update/revise/mcp_apps)');

    const briefRo = buildExternalWarmContextBrief({
      conversationId: conv.key,
      contextAccess: 'read_only',
      builtInMcpMounted: true,
      cfg,
    });
    expect(briefRo).toContain('xopc_ui_surface_emit');
    expect(briefRo).toContain('xopc_chat_preview_create');
  });
});
