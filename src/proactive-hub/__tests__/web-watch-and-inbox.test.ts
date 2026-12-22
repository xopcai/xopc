import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { createFollowUpTool } from '../../agent/tools/follow-up-tool.js';
import { createInboxTool } from '../../agent/tools/inbox-tool.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { getProactivitySettings, patchProactivitySettings } from '../proactivity/repository.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { createOrReuseMatter, listMatters } from '../matters.js';
import { saveProactiveItem } from '../repository.js';
import { ProactiveHubService } from '../triage-service.js';

describe('Retired FollowUpMatter Convergence and personal_inbox Tool', () => {
  let dir: string;
  let now: number;
  const ownerId = 'local-owner';
  const conversationId = assistantConversationId(ownerId);
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-matter-inbox-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    now = Date.parse('2026-11-25T15:00:00+08:00');

    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
      dailyMessages: 5,
      dailyModelCalls: 50,
    });

    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({ id: assistantAgentId(ownerId), enabled: true, profile: { name: 'Ada' } }, { ready: true });
    createConversation({ agentId: assistantAgentId(ownerId), sourceChannel: 'webchat', customData: { assistant: true } }, '', conversationId);
    setSessionConfig(conversationId, { fixedModel: true }, dir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('redirects follow_up(command="follow") to chat_schedule while keeping legacy matter deletion and returning 410 on legacy check endpoint', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我持续盯着这个 PR 和发布状态，有变化就叫我',
      timestamp: now,
    });

    const tool = createFollowUpTool({
      getConversationId: () => conversationId,
      getConfig: () => config,
    });
    const followRes = await tool.execute('fu-redirect-1', {
      command: 'follow',
      title: 'PR #418',
      goal: '盯 PR 评论',
    });
    expect(JSON.parse((followRes.content[0] as { text: string }).text)).toMatchObject({
      saved: false,
      redirected: true,
      useTool: 'chat_schedule',
    });
    expect(listMatters(ownerId, { includeClosed: true })).toHaveLength(0);

    // Pre-existing legacy matter rows can still be inspected, patched, or deleted, while /check returns 410 Gone.
    const { matter } = createOrReuseMatter({
      ownerId,
      conversationId,
      title: '遗留跟进项',
      goal: '历史记录',
      notifyWhen: '状态变化',
    }, now);

    const token = 'test-token-matter-retired';
    const app = createHonoApp({
      service: {
        currentConfig: config,
        getResolvedAuth: () => ({ mode: 'token', token }),
        getAuthToken: () => token,
        isGatewayReady: () => true,
        getExtensionLoader: () => null,
        emit: vi.fn(),
      } as unknown as GatewayService,
    });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    try {
      const checkRes = await fetch(`${base}/api/proactivity/matters/${encodeURIComponent(matter.id)}/check`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(checkRes.status).toBe(410);

      const delRes = await fetch(`${base}/api/proactivity/matters/${encodeURIComponent(matter.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(delRes.status).toBe(200);
      expect(listMatters(ownerId, { includeClosed: true })).toHaveLength(0);
    } finally {
      server.close();
    }
  });

  it('enables conversational list, disambiguation, explicit approval guardrails, edit_and_approve execution, and mute via personal_inbox', async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const executeApprovedAction = vi.fn().mockResolvedValue({
      kind: 'approve_draft',
      taskId: 'task-chat-approved-1',
      summary: '发送调整后的合同回复',
      executedAt: now + 500,
    });
    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      executeApprovedAction,
      now: () => now,
    });

    const item1 = saveProactiveItem({
      ownerId,
      agentId: assistantAgentId(ownerId),
      coalesceKey: 'gmail:contract-q4',
      sourceEventIds: ['evt-c1'],
      tier: 'tier_a_inbox',
      category: 'prepared_draft',
      title: 'Q4 合同账期确认草稿',
      summary: '法务询问是否同意 45 天账期。',
      provenance: {
        source: 'composio:gmail',
        eventType: 'connector.mail.received',
        trust: 'connector',
        coalescedCount: 1,
        reason: '等待账期确认',
        evidenceRefs: ['event:evt-c1'],
        score: { actionability: 3, urgency: 2, novelty: 2, preparedness: 2, disruptionPenalty: 0, netScore: 14 },
      },
      preparedPayload: {
        verifiedFacts: ['对方提议 45 天账期'],
        evidenceRefs: ['event:evt-c1'],
        preparedDraft: '同意 45 天账期。',
      },
      proposedAction: {
        kind: 'approve_draft',
        safetyMode: 'ask_before_apply',
        label: '发送草稿',
      },
      state: 'ready',
      idempotencyKey: 'inbox-c1',
      validUntil: now + 86_400_000,
      now,
    });

    const item2 = saveProactiveItem({
      ownerId,
      agentId: assistantAgentId(ownerId),
      coalesceKey: 'github:ci-flaky',
      sourceEventIds: ['evt-ci-2'],
      tier: 'tier_a_inbox',
      category: 'info',
      title: 'CI 夜间测试波动告警',
      summary: 'Nightly build 偶发超时。',
      provenance: {
        source: 'composio:github',
        eventType: 'connector.github.workflow_failed',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'CI workflow failed',
        evidenceRefs: ['event:evt-ci-2'],
        score: { actionability: 2, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 8 },
      },
      state: 'ready',
      idempotencyKey: 'inbox-c2',
      validUntil: now + 86_400_000,
      now,
    });

    const inboxTool = createInboxTool({
      getConversationId: () => conversationId,
      getConfig: () => config,
      getProactiveHubService: () => hub,
    });

    const listRes = await inboxTool.execute('in-1', { command: 'list' });
    expect(JSON.parse((listRes.content[0] as { text: string }).text).total).toBe(2);

    // Negated utterance must NEVER approve
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '先别批准那个合同草稿，我再想想',
      timestamp: now + 1000,
    });
    const negatedRes = await inboxTool.execute('in-2', { command: 'approve', itemId: item1.id });
    expect(JSON.parse((negatedRes.content[0] as { text: string }).text)).toMatchObject({
      applied: false,
      status: 'confirmation_required',
    });
    expect(executeApprovedAction).not.toHaveBeenCalled();

    // Ambiguous approval returns clarification_needed
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '批准吧',
      timestamp: now + 2000,
    });
    const ambigRes = await inboxTool.execute('in-3', { command: 'approve' });
    expect(JSON.parse((ambigRes.content[0] as { text: string }).text)).toMatchObject({
      applied: false,
      status: 'clarification_needed',
      reason: 'ambiguous_inbox_item',
    });

    // Explicit edit_and_approve matches via CJK bigrams and executes
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '把合同账期草稿改成“同意 45 天账期并保留滞纳金条款”然后发了吧',
      timestamp: now + 3000,
    });
    const approvedRes = await inboxTool.execute('in-4', {
      command: 'edit_and_approve',
      editedDraft: '同意 45 天账期并保留滞纳金条款。',
    });
    expect(JSON.parse((approvedRes.content[0] as { text: string }).text)).toMatchObject({
      applied: true,
      itemId: item1.id,
      state: 'acted',
      executedAction: { kind: 'approve_draft', taskId: 'task-chat-approved-1' },
    });

    // Explicit mute silences remaining CI alert
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '以后别再推这类 CI 告警了，直接静音掉',
      timestamp: now + 4000,
    });
    const muteRes = await inboxTool.execute('in-5', {
      command: 'mute',
      itemId: item2.id,
      muteMode: 'drop',
      senderOrSubjectFilter: 'CI 夜间测试',
    });
    expect(JSON.parse((muteRes.content[0] as { text: string }).text)).toMatchObject({
      applied: true,
      itemId: item2.id,
      state: 'muted',
    });
  });
});
