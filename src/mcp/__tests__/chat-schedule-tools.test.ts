import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProductDeliveryEnvelope } from '@xopcai/gateway-contract';

import {
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
} from '../../agent/external/mcp-bridge.js';
import { buildExternalWarmContextBrief } from '../../agent/external/context-brief.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { ChatScheduleService } from '../../chat-schedules/index.js';
import { ConfigSchema } from '../../config/schema.js';
import { productDeliveries } from '../../session/compact-history.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { ensureSessionRecord } from '../../storage/sqlite/session-repository.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { authenticateMcpConnection } from '../connection-grants.js';
import { mcpChatScheduleTools, registerChatScheduleTools } from '../chat-schedule-tools.js';

describe('MCP xopc.chat_schedule tools & external agent bridge', () => {
  let tempDir: string;
  let conversationId: string;
  let transcriptId: string;
  let service: ChatScheduleService;
  let dispatcher: CapabilityDispatcher;
  const prevStateDir = process.env.XOPC_STATE_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-mcp-chat-schedule-'));
    process.env.XOPC_STATE_DIR = tempDir;
    openXopcDatabase(join(tempDir, 'xopc.db'));
    conversationId = randomUUID();
    const session = ensureSessionRecord(conversationId, tempDir, { agentId: 'codex-1' });
    transcriptId = session.transcriptId!;

    service = new ChatScheduleService();
    service.setDeps({
      getSession: (id) => (id === conversationId ? { conversationId, transcriptId } : null),
      getBusySkipReason: () => null,
      runWatcherCheck: async () => ({ decision: 'noop', summary: 'No changes' }),
      submitScheduledInputIfIdle: async () => ({ ok: true, sessionInputId: 'in-1' }),
    });

    dispatcher = new CapabilityDispatcher();
    registerChatScheduleTools(dispatcher, () => service);
    for (const [id, spec] of Object.entries(mcpChatScheduleTools)) {
      dispatcher.exposeToMcp(id, spec);
    }
  });

  afterEach(() => {
    revokeAllExternalSessionMcpGrants();
    service.stop();
    closeXopcDatabase();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  function mcpCtx(convId?: string) {
    return {
      principalId: 'mcp:test-conn',
      surface: 'mcp' as const,
      scopes: ['sessions.read', 'sessions.write'] as const,
      allowedCapabilities: Object.keys(mcpChatScheduleTools),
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

  it('proposes, inspects, pauses, resumes, and stops a schedule bound to the active conversation', async () => {
    const baseline = JSON.stringify({ target: 'PR #418', headSha: 'abc123', selfLogin: 'alice' });
    const proposed = await callCap(
      'xopc.chat_schedule.propose',
      {
        mode: 'watch',
        watchPrompt: '检查 PR #418 是否有新的未解决评论，或已获批且 CI 全绿可合并到 dev',
        prompt: '如有新评论请修复并回复；如满足合并条件请合并到 dev',
        initialWatcherState: baseline,
        intervalMinutes: 15,
        stopCondition: 'PR #418 已合并或关闭',
      },
      conversationId,
      'propose-1',
    ) as { ok: true; schedule: { id: string; watcherState?: string }; delivery: unknown };

    expect(proposed.ok).toBe(true);
    expect(proposed.schedule.watcherState).toBe(baseline);
    const envelope = parseProductDeliveryEnvelope(proposed.delivery);
    expect(envelope?.presentation?.kind).toBe('chat_schedule_proposal');
    if (envelope?.presentation?.kind === 'chat_schedule_proposal') {
      expect(envelope.presentation.hasBaseline).toBe(true);
      expect(envelope.presentation.conversationId).toBe(conversationId);
    }

    // Compact history projection extracts the delivery directly from MCP JSON text output
    const extracted = productDeliveries({
      content: [{ type: 'text', text: JSON.stringify(proposed) }],
      details: {},
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.presentation?.kind).toBe('chat_schedule_proposal');

    // User activates the draft, then external agent can inspect, pause, resume, and stop it
    service.activateDraft(conversationId, proposed.schedule.id);

    const stateRes = await callCap('xopc.chat_schedule.get', {}, conversationId) as {
      ok: true;
      state: { schedule: { id: string; status: string } | null };
    };
    expect(stateRes.state.schedule?.status).toBe('active');

    const paused = await callCap(
      'xopc.chat_schedule.pause',
      {},
      conversationId,
      'pause-1',
    ) as { schedule: { status: string } };
    expect(paused.schedule.status).toBe('paused');

    const resumed = await callCap(
      'xopc.chat_schedule.resume',
      {},
      conversationId,
      'resume-1',
    ) as { schedule: { status: string } };
    expect(resumed.schedule.status).toBe('active');

    const stopped = await callCap(
      'xopc.chat_schedule.stop',
      { reason: 'PR #418 merged into dev', evidence: 'gh pr view 418 -> MERGED' },
      conversationId,
      'stop-1',
    ) as { schedule: { status: string; stoppedReason?: string } };
    expect(stopped.schedule.status).toBe('completed');
    expect(stopped.schedule.stoppedReason).toBe('PR #418 merged into dev');
  });

  it('rejects calls without a bound conversationId', async () => {
    await expect(
      dispatcher.call('xopc.chat_schedule.get', {}, mcpCtx(undefined)),
    ).rejects.toThrow(/active conversation/i);
  });

  it('mounts full workspace-wide and chat_schedule capabilities for ordinary non-project external agent sessions', () => {
    const cfg = ConfigSchema.parse({});
    const conv = createConversation({ agentId: 'codex-1', sourceChannel: 'webchat' }, tempDir);

    seedTestAgentCatalog({
      defaults: { models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} }, skills: { mode: 'all-enabled', exclude: [] }, tools: {}, runtime: {} },
      agents: [{ id: 'codex-1', enabled: true, execution: { kind: 'codex', contextAccess: 'read_only' }, profile: { name: 'Codex' } }],
    });

    const resolved = resolveExternalTurnMcpContext({
      workspaceDir: tempDir,
      agentId: 'codex-1',
      conversationId: conv.key,
      contextAccess: 'read_only',
      gatewayPort: 18790,
      cfg,
    });
    expect(resolved.builtInMounted).toBe(true);
    const xopcSpec = resolved.servers.find((s) => s.name === 'xopc');
    expect(xopcSpec?.transport).toBe('stdio');
    const token = xopcSpec?.transport === 'stdio' ? xopcSpec.env?.XOPC_MCP_TOKEN : undefined;
    const auth = authenticateMcpConnection(token!);

    expect(auth?.projectIds).toBeUndefined();
    expect(auth?.capabilityIds).toContain('xopc.chat_schedule.create');
    expect(auth?.capabilityIds).toContain('xopc.chat_schedule.propose');
    expect(auth?.capabilityIds).toContain('xopc.chat_schedule.stop');
    // Ordinary non-project sessions also receive full read-only workspace capabilities
    expect(auth?.capabilityIds).toContain('xopc.projects.list');
    expect(auth?.capabilityIds).toContain('xopc.notes.list');
    expect(auth?.capabilityIds).toContain('xopc.agent_runs.agents');
    expect(auth?.capabilityIds).toContain('xopc.automations.list');
    expect(auth?.capabilityIds).not.toContain('xopc.projects.create');
    expect(auth?.capabilityIds).not.toContain('xopc.agent_runs.start');

    const brief = buildExternalWarmContextBrief({
      conversationId: conv.key,
      contextAccess: 'read_only',
      builtInMcpMounted: true,
      cfg,
    });
    expect(brief).toContain('xopc_chat_schedule_create');
    expect(brief).toContain('xopc_chat_schedule_propose');
    expect(brief).toContain('xopc_chat_schedule_stop');
    expect(brief).toContain('xopc_workspace_search');
  });

  it('directly creates and activates a schedule via xopc.chat_schedule.create with expiresAt', async () => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const created = await callCap(
      'xopc.chat_schedule.create',
      {
        mode: 'direct',
        prompt: '检查 prod-cn 灰度异常并在异常时发 Slack DM',
        intervalMinutes: 2,
        busyPolicy: 'queue',
        expiresAt,
      },
      conversationId,
      'create-direct-1',
    ) as { ok: true; schedule: { id: string; status: string; busyPolicy: string; maxRuns: number | null; expiresAtMs: number | null }; delivery: unknown };

    expect(created.ok).toBe(true);
    expect(created.schedule.status).toBe('active');
    expect(created.schedule.busyPolicy).toBe('queue');
    expect(created.schedule.maxRuns).toBeNull();
    expect(created.schedule.expiresAtMs).toBe(Date.parse(expiresAt));

    const envelope = parseProductDeliveryEnvelope(created.delivery);
    expect(envelope?.presentation?.kind).toBe('chat_schedule_proposal');
    if (envelope?.presentation?.kind === 'chat_schedule_proposal') {
      expect(envelope.presentation.status).toBe('active');
      expect(envelope.presentation.busyPolicy).toBe('queue');
      expect(envelope.presentation.expiresAtMs).toBe(Date.parse(expiresAt));
    }

    await expect(
      callCap(
        'xopc.chat_schedule.create',
        {
          mode: 'direct',
          prompt: 'Conflicting expiry',
          intervalMinutes: 5,
          expiresAt,
          expiresInHours: 2,
        },
        conversationId,
        'create-conflict-1',
      ),
    ).rejects.toThrow(/not both/i);
  });
});
