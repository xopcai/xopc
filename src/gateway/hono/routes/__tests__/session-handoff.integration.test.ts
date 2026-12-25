import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { CapabilityDispatcher } from '../../../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { mcpSessionTools, registerSessionTools } from '../../../../mcp/session-tools.js';
import { ProjectStore } from '../../../../projects/project-store.js';
import { SessionIndex } from '../../../../session/index.js';
import { buildSessionContextForLlm } from '../../../../session/session-context-for-llm.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { loadTranscriptRowsForSession } from '../../../../storage/sqlite/transcript-repository.js';
import { buckets } from '../../../rate-limit/index.js';
import type { GatewayService } from '../../../service.js';
import { GatewaySessionsApi } from '../../../service/sessions-api.js';
import { createHonoApp } from '../../app.js';

let tempDir: string | undefined;

afterEach(() => {
  closeXopcDatabase();
  buckets.resetAllForTests();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe('POST /api/sessions/:key/handoff integration (authenticated Gateway + lazy bundle)', () => {
  it('enforces auth, busy check, privacy confirmation gate, creates linked handoff session, and supports MCP entryId pagination', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-handoff-http-'));
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });

    const catalog = seedTestAgentCatalog({
      agents: [
        {
          id: 'main',
          enabled: true,
          profile: { name: 'Main Assistant', description: 'General assistant' },
        },
        {
          id: 'reviewer',
          enabled: true,
          profile: { name: 'Code Reviewer', description: 'Reviews diffs' },
        },
        {
          id: 'codex-isolated',
          enabled: true,
          profile: { name: 'Codex Isolated', description: 'External Codex with contextAccess off' },
          execution: {
            kind: 'codex',
            contextAccess: 'off',
          },
        },
      ],
    });
    expect(catalog.get('codex-isolated')?.execution?.kind).toBe('codex');

    const project = new ProjectStore().create({
      name: 'Handoff Repo',
      workspaceRoot: tempDir,
    });

    const auth = { mode: 'token' as const, token: 'handoff-integration-secret' };
    const cfg = ConfigSchema.parse({ gateway: { auth } });

    const sessionIndex = new SessionIndex({ config: cfg });
    const sourceKey = '11111111-1111-4111-8111-111111111111';
    const longDetail = `IMPORTANT_PAYLOAD_START_${'A'.repeat(600)}_IMPORTANT_PAYLOAD_END`;

    await sessionIndex.createSessionFromRows({
      targetKey: sourceKey,
      cwd: tempDir,
      metadata: {
        agentId: 'main',
        name: 'Architecture Discussion',
        sourceChannel: 'webchat',
        sourceChatId: 'default:direct:chat_src',
        sessionType: 'chat',
        projectId: project.id,
        hiddenFromSessionList: false,
        routing: {
          agentId: 'main',
          source: 'webchat',
          accountId: 'default',
          peerKind: 'direct',
          peerId: 'chat_src',
        },
      },
      rows: [
        {
          role: 'user',
          content: [{ type: 'text', text: `Please analyze this specification: ${longDetail}` }],
          timestamp: Date.now() - 2000,
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Specification analyzed. Ready for implementation.' }],
          timestamp: Date.now() - 1000,
        } as never,
      ],
    });

    let activeRunId: string | undefined;

    const sessionsApi = new GatewaySessionsApi({
      sessionIndex,
      getAgentService: () => ({}) as never,
      getActiveWebchatRunId: (id) => (id === sourceKey ? activeRunId : undefined),
      listActiveWebchatRuns: () => [],
      listActiveExecutions: () => [],
    });

    const service = {
      currentConfig: cfg,
      isGatewayReady: () => true,
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18799,
      sessions: sessionsApi,
      sessionIndexInstance: sessionIndex,
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP server address');
    const handoffUrl = `http://127.0.0.1:${address.port}/api/sessions/${sourceKey}/handoff`;
    const headers = {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // 1. Unauthenticated request is rejected with 401
      const unauthRes = await fetch(handoffUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetAgentId: 'reviewer' }),
      });
      expect(unauthRes.status).toBe(401);

      // 2. Active run blocks handoff with 409 SESSION_BUSY
      activeRunId = 'run-in-flight';
      const busyRes = await fetch(handoffUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ targetAgentId: 'reviewer' }),
      });
      expect(busyRes.status).toBe(409);
      expect(await busyRes.json()).toMatchObject({ ok: false, code: 'SESSION_BUSY' });
      activeRunId = undefined;

      // 3. External agent with contextAccess === 'off' requires explicit confirmation
      const unconfirmedExternalRes = await fetch(handoffUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ targetAgentId: 'codex-isolated' }),
      });
      expect(unconfirmedExternalRes.status).toBe(409);
      expect(await unconfirmedExternalRes.json()).toMatchObject({
        ok: false,
        code: 'PRIVACY_CONFIRMATION_REQUIRED',
      });

      // 4. Confirmed handoff to external agent succeeds via lazy bundle
      const confirmedExternalRes = await fetch(handoffUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          targetAgentId: 'codex-isolated',
          confirmRestrictedContext: true,
        }),
      });
      expect(confirmedExternalRes.status).toBe(201);
      const externalPayload = await confirmedExternalRes.json() as {
        ok: boolean;
        conversationId: string;
        sourceConversationId: string;
        sourceAgentId: string;
        targetAgentId: string;
        selectedCount: number;
      };
      expect(externalPayload).toMatchObject({
        ok: true,
        sourceConversationId: sourceKey,
        sourceAgentId: 'main',
        targetAgentId: 'codex-isolated',
        selectedCount: 2,
      });

      // 5. Embedded -> Embedded handoff succeeds and populates bidirectional metadata + LLM context
      const embeddedRes = await fetch(handoffUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ targetAgentId: 'reviewer' }),
      });
      expect(embeddedRes.status).toBe(201);
      const embeddedPayload = await embeddedRes.json() as { conversationId: string };

      const targetMeta = await sessionIndex.getSessionMetadata(embeddedPayload.conversationId);
      expect(targetMeta?.agentId).toBe('reviewer');
      expect(targetMeta?.projectId).toBe(project.id);
      expect(targetMeta?.parentConversationId).toBe(sourceKey);
      expect(targetMeta?.customData?.handoffFrom).toMatchObject({
        conversationId: sourceKey,
        agentId: 'main',
        name: 'Architecture Discussion',
      });

      const updatedSourceMeta = await sessionIndex.getSessionMetadata(sourceKey);
      const sourceHandoffs = updatedSourceMeta?.customData?.handoffs as Array<{ conversationId: string; targetAgentId: string }>;
      expect(sourceHandoffs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ conversationId: externalPayload.conversationId, targetAgentId: 'codex-isolated' }),
          expect.objectContaining({ conversationId: embeddedPayload.conversationId, targetAgentId: 'reviewer' }),
        ]),
      );

      const targetRows = loadTranscriptRowsForSession(embeddedPayload.conversationId);
      const llmMessages = buildSessionContextForLlm(targetRows);
      expect(llmMessages).toHaveLength(2);
      expect(JSON.stringify(llmMessages[0])).toContain('Specification analyzed. Ready for implementation.');

      // 6. MCP xopc.sessions.read supports entryId + textOffset + maxChars pagination from child session
      const dispatcher = new CapabilityDispatcher();
      registerSessionTools(dispatcher, () => cfg);
      dispatcher.exposeToMcp('xopc.sessions.read', mcpSessionTools['xopc.sessions.read']);
      const mcpContext = {
        principalId: 'local-owner',
        surface: 'mcp' as const,
        scopes: ['workspace.read'] as const,
        conversationId: externalPayload.conversationId,
        mcpProjectIds: [project.id],
        authorize: async () => true,
      };
      const fullRead = await dispatcher.call(
        'xopc.sessions.read',
        { conversationId: sourceKey, limit: 10, offset: 0, includeToolCalls: false },
        mcpContext,
      ) as { messages: Array<{ text: string }> };
      expect(fullRead.messages).toHaveLength(2);

      // Extract entryId from the handoff prompt recorded on target session
      const originRow = targetRows[0] as { handoffPrompt?: string };
      const entryIdMatch = originRow.handoffPrompt?.match(/entryId=([0-9a-f-]+)/i);
      expect(entryIdMatch?.[1]).toBeTruthy();
      const firstEntryId = entryIdMatch![1]!;

      const page1 = await dispatcher.call(
        'xopc.sessions.read',
        { conversationId: sourceKey, entryId: firstEntryId, textOffset: 0, maxChars: 250 },
        mcpContext,
      ) as { entry?: { text: string; nextTextOffset: number | null; totalChars: number }; hasMore: boolean };
      expect(page1.hasMore).toBe(true);
      expect(page1.entry?.text).toHaveLength(250);
      expect(page1.entry?.nextTextOffset).toBe(250);

      const page2 = await dispatcher.call(
        'xopc.sessions.read',
        { conversationId: sourceKey, entryId: firstEntryId, textOffset: page1.entry!.nextTextOffset!, maxChars: 600 },
        mcpContext,
      ) as { entry?: { text: string; nextTextOffset: number | null }; hasMore: boolean };
      expect(page2.entry?.text).toContain('IMPORTANT_PAYLOAD_END');
      expect(page2.entry?.nextTextOffset).toBeNull();
      expect(page2.hasMore).toBe(false);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
