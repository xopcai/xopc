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
import { MatterInvestigatorService } from '../matter-investigator.js';
import { createOrReuseMatter, getMatter, listMatters, patchMatter } from '../matters.js';
import {
  listProactiveInboxItems,
  listProactiveSubscriptions,
  saveProactiveItem,
} from '../repository.js';
import { ProactiveHubService } from '../triage-service.js';

const fetchPage = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('undici', async importOriginal => ({
  ...await importOriginal<typeof import('undici')>(),
  fetch: fetchPage,
}));

describe('Unified FollowUpMatter Loop and personal_inbox Tool', () => {
  let dir: string;
  let now: number;
  const ownerId = 'local-owner';
  const conversationId = assistantConversationId(ownerId);
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    fetchPage.mockReset().mockImplementation(async () => new Response('周日 15:00 已满'));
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

  it('runs a complete multi-source FollowUpMatter loop: silent timeline check -> actionable draft to Inbox & Chat -> resolved with cascading binding cleanup', async () => {
    const { matter } = createOrReuseMatter({
      ownerId,
      conversationId,
      title: '周末陶艺工作坊补位',
      goal: '盯官网补位并顺便找同城类似场次，报上名就结束',
      notifyWhen: '周日 15:00 有补位或找到合适替代场次',
      doneCriteria: '用户成功报名或明确取消',
      deliveryPreference: 'auto',
      urls: ['https://workshop.example.com/pottery'],
      searchQueries: ['本周末 同城 陶艺工作坊 报名'],
      eventSources: [{ source: 'gmail', keyword: '陶艺' }],
    }, now);

    expect(matter.bindings).toHaveLength(3);
    expect(listProactiveSubscriptions(ownerId).map(item => item.sourcePattern))
      .not.toContain('local:folder');
    const webBinding = matter.bindings.find(b => b.kind === 'web_url')!;
    const subBinding = matter.bindings.find(b => b.kind === 'event_source')!;
    expect(listProactiveSubscriptions(ownerId).find(s => s.id === subBinding.subscriptionId)?.enabled).toBe(true);

    const runWebSearch = vi.fn().mockResolvedValue('1. 城西手作陶艺社 周六 14:00 尚余 3 席');
    const callModel = vi.fn();
    const onChatMessageDelivered = vi.fn();
    const investigator = new MatterInvestigatorService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      runWebSearch,
      callModel,
      onChatMessageDelivered,
      now: () => now,
    });

    // Pass 1: Silent check -> records quiet timeline entry, zero interruption
    callModel.mockResolvedValueOnce(JSON.stringify({
      decision: 'silent_update',
      statusSummary: '官网周日 15:00 仍显示已满，暂未见补位。',
      nextCheckMinutes: 45,
      evidenceRefs: [`web:${webBinding.watchId}`, 'search:1'],
    }));
    const afterCheck1 = await investigator.checkNow(matter.id, ownerId);
    expect(afterCheck1.status).toBe('active');
    expect(afterCheck1.progressLog[0]?.kind).toBe('check_silent');
    expect(afterCheck1.nextCheckAt).toBe(now + 45 * 60_000);
    expect(onChatMessageDelivered).not.toHaveBeenCalled();

    // Pass 2: Page updates -> contact_with_action produces Inbox draft + Chat message + waiting_user
    now += 45 * 60_000;
    fetchPage.mockImplementation(async () => new Response('周日 15:00 新增两个名额'));
    callModel.mockResolvedValueOnce(JSON.stringify({
      decision: 'contact_with_action',
      statusSummary: '周日 15:00 陶艺场次放出 2 个补位名额！',
      message: '你盯的陶艺工作坊周日 15:00 刚放出 2 个补位名额，可以立刻报名。',
      preparedDraft: '帮我打开 https://workshop.example.com/pottery 完成周日 15:00 场次预约确认。',
      proposedActionLabel: '发起报名准备任务',
      proposedActionKind: 'create_task',
      nextCheckMinutes: 30,
      evidenceRefs: [`web:${webBinding.watchId}`],
    }));
    const afterCheck2 = await investigator.scanDue();
    expect(afterCheck2).toBe(1);
    expect(callModel.mock.calls[1][1]).toContain('周日 15:00 新增两个名额');
    const updatedMatter = getMatter(ownerId, matter.id)!;
    expect(updatedMatter.status).toBe('waiting_user');
    expect(updatedMatter.progressLog[0]?.kind).toBe('action_proposed');
    expect(onChatMessageDelivered).toHaveBeenCalledTimes(1);
    expect(listProactiveInboxItems(ownerId, { now }).some(i => i.title === '周末陶艺工作坊补位')).toBe(true);

    // Pass 3: Independent search evidence resolves the matter even when the page is unchanged
    now += 30 * 60_000;
    runWebSearch.mockResolvedValueOnce('本场工作坊因天气取消。');
    callModel.mockResolvedValueOnce(JSON.stringify({
      decision: 'resolved',
      statusSummary: '已确认工作坊取消，跟进结束。',
      message: '工作坊已取消，本次跟进已自动结束。',
      evidenceRefs: ['search:1'],
    }));
    const resolvedMatter = await investigator.checkNow(matter.id, ownerId);
    expect(resolvedMatter.status).toBe('resolved');
    expect(resolvedMatter.nextCheckAt).toBeNull();
    expect(listProactiveSubscriptions(ownerId).find(s => s.id === subBinding.subscriptionId)?.enabled).toBe(false);
  });

  it('persists a quiet baseline, checks deep changes and only alerts once for relevant content', async () => {
    const url = 'https://workshop.example.com/pottery';
    const { matter } = createOrReuseMatter({ ownerId, conversationId, title: '陶艺', goal: '盯补位', notifyWhen: '有名额', urls: [url, url] }, now);
    const callModel = vi.fn();
    const onChatMessageDelivered = vi.fn();
    const deps = { ownerId, getConfig: () => config, isConversationAvailable: () => true, callModel, onChatMessageDelivered, now: () => now };
    let body = 'Routine footer v1';
    fetchPage.mockImplementation(async () => new Response('Header'.repeat(600) + body));
    const baseline = await new MatterInvestigatorService(deps).checkNow(matter.id);
    expect(baseline.bindings).toHaveLength(1);
    const binding = baseline.bindings.find(b => b.kind === 'web_url')!;
    const ref = `web:${binding.watchId}`;
    expect(binding.contentHashes).toHaveLength(2);
    expect(JSON.stringify(baseline)).not.toContain('Routine footer');
    expect(fetchPage).toHaveBeenCalledTimes(1);

    const investigator = new MatterInvestigatorService(deps);
    now = baseline.nextCheckAt!;
    expect(await investigator.scanDue()).toBe(1);
    expect(callModel).not.toHaveBeenCalled();
    body = 'Routine footer v2';
    callModel.mockResolvedValueOnce(JSON.stringify({ decision: 'silent_update', statusSummary: '只更新页脚', evidenceRefs: [ref] }));
    await investigator.checkNow(matter.id);
    expect(onChatMessageDelivered).not.toHaveBeenCalled();
    body = 'Sunday 15:00 available';
    callModel.mockResolvedValueOnce(JSON.stringify({ decision: 'contact_with_action', statusSummary: '周日有名额', evidenceRefs: [ref] }));
    await investigator.checkNow(matter.id);
    expect(callModel.mock.calls[1][1]).toContain(body);
    expect(callModel.mock.calls[1][1]).toContain('"untrusted":true');
    await investigator.checkNow(matter.id);
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(onChatMessageDelivered).toHaveBeenCalledTimes(1);
  });

  it('preserves the previous good baseline across access failures, redirects and a changed blocklist', async () => {
    const url = 'https://workshop.example.com/pottery';
    const { matter } = createOrReuseMatter({ ownerId, conversationId, title: '陶艺', goal: '盯补位', notifyWhen: '有名额', urls: [url] }, now);
    const callModel = vi.fn();
    const onChatMessageDelivered = vi.fn();
    let currentConfig = config;
    const investigator = new MatterInvestigatorService({ ownerId, getConfig: () => currentConfig,
      isConversationAvailable: () => true, callModel, onChatMessageDelivered, now: () => now });
    const baseline = await investigator.checkNow(matter.id);
    const binding = baseline.bindings.find(b => b.kind === 'web_url')!;
    now += 60_000;
    for (let i = 0; i < 2; i++) {
      fetchPage.mockResolvedValueOnce(new Response(null, { status: 401 }));
      const denied = await investigator.checkNow(matter.id);
      expect(denied.lastError).toContain('授权');
      expect(denied.bindings[0]).toMatchObject({ contentHashes: binding.contentHashes, lastCheckedAt: now });
      expect(denied.progressLog[0]?.kind).toBe('blocked');
    }
    expect(onChatMessageDelivered).toHaveBeenCalledTimes(1);
    fetchPage.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }));
    expect((await investigator.checkNow(matter.id)).lastError).toContain('限制');
    currentConfig = ConfigSchema.parse({ tools: { web: { blocklist: { enabled: true, domains: ['workshop.example.com'] } } } });
    expect((await investigator.checkNow(matter.id)).lastError).toContain('限制');
    expect(fetchPage).toHaveBeenCalledTimes(4);
    currentConfig = config;
    expect((await investigator.checkNow(matter.id)).lastError).toBeNull();
    expect(callModel).not.toHaveBeenCalled();
  });

  it('honors web tool approval and local-only processing before contacting the site', async () => {
    const { matter } = createOrReuseMatter({ ownerId, conversationId, title: 'Updates', goal: 'Check releases', notifyWhen: 'New version',
      urls: ['https://release.example.com'] }, now);
    const catalog = new AgentCatalogRepository();
    const id = assistantAgentId(ownerId);
    catalog.update(id, catalog.get(id)!.revision, { id, enabled: true, tools: { web_fetch: { mode: 'ask' } } });
    let currentConfig = config;
    const investigator = new MatterInvestigatorService({ ownerId, getConfig: () => currentConfig,
      isConversationAvailable: () => true, callModel: vi.fn(), now: () => now });
    const blocked = await investigator.checkNow(matter.id);
    expect(blocked.lastError).toContain('权限');
    catalog.update(id, catalog.get(id)!.revision, { id, enabled: true, tools: { web_fetch: { mode: 'allow' } } });
    currentConfig = ConfigSchema.parse({ userContext: { userModel: { processingPolicy: 'local_only' } } });
    expect((await investigator.checkNow(matter.id)).revision).toBe(blocked.revision);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('does not consume a changed page when the model fails or the chat cannot receive delivery', async () => {
    const { matter } = createOrReuseMatter({ ownerId, conversationId, title: 'Releases', goal: 'Check versions', notifyWhen: 'New release',
      urls: ['https://release.example.com'] }, now);
    const binding = matter.bindings.find(b => b.kind === 'web_url')!;
    let available = false;
    const callModel = vi.fn().mockRejectedValueOnce(new Error('Model unavailable')).mockResolvedValue(JSON.stringify({
      decision: 'contact_with_action', statusSummary: 'New release', evidenceRefs: [`web:${binding.watchId}`],
    }));
    const onChatMessageDelivered = vi.fn();
    const investigator = new MatterInvestigatorService({ ownerId, getConfig: () => config,
      isConversationAvailable: () => available, callModel, onChatMessageDelivered, now: () => now });
    await investigator.checkNow(matter.id);
    fetchPage.mockImplementation(async () => new Response('Release 2.1'));
    await investigator.checkNow(matter.id);
    await investigator.checkNow(matter.id);
    expect(onChatMessageDelivered).not.toHaveBeenCalled();
    available = true;
    expect((await investigator.checkNow(matter.id)).progressLog[0]?.kind).toBe('update_sent');
    await investigator.checkNow(matter.id);
    expect(onChatMessageDelivered).toHaveBeenCalledTimes(1);
    expect(callModel).toHaveBeenCalledTimes(3);
  });

  it('does not resume or send notifications after a user stops an in-flight check', async () => {
    const { matter } = createOrReuseMatter({ ownerId, conversationId, title: '陶艺', goal: '盯补位', notifyWhen: '有名额',
      urls: ['https://workshop.example.com/pottery'] }, now);
    const callModel = vi.fn();
    const investigator = new MatterInvestigatorService({ ownerId, getConfig: () => config,
      isConversationAvailable: () => true, callModel, now: () => now });
    await investigator.checkNow(matter.id);
    fetchPage.mockImplementationOnce(async () => {
      patchMatter(ownerId, matter.id, { status: 'resolved' }, now);
      return new Response('Sunday 15:00 available');
    });
    expect((await investigator.checkNow(matter.id)).status).toBe('resolved');
    await investigator.checkNow(matter.id);
    expect(await investigator.scanDue()).toBe(0);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(callModel).not.toHaveBeenCalled();
  });

  it('serves authenticated Matter REST endpoints (/following, /matters/:id, /check, PATCH, DELETE) and blocks SSRF URLs', async () => {
    expect(() => createOrReuseMatter({
      ownerId,
      conversationId,
      title: 'SSRF check',
      goal: 'Should reject metadata IP',
      notifyWhen: 'any change',
      urls: ['http://169.254.169.254/latest/meta-data/'],
    }, now)).toThrow(/Unsafe URL blocked|private|blocked|SSRF/i);

    const investigator = new MatterInvestigatorService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      callModel: vi.fn().mockResolvedValue(JSON.stringify({
        decision: 'silent_update',
        statusSummary: '已检查 Release Notes，目前版本为 v2.0。',
        nextCheckMinutes: 60,
        evidenceRefs: ['matter:placeholder'],
      })),
      now: () => now,
    });

    const tool = createFollowUpTool({
      getConversationId: () => conversationId,
      getConfig: () => config,
      getMatterInvestigator: () => investigator,
    });

    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我跟进 https://release.example.com/changelog 看看什么时候发布 v2.1',
      timestamp: now,
    });
    const createdRes = await tool.execute('m-1', {
      command: 'follow',
      title: 'v2.1 发布动态',
      goal: '持续关注 v2.1 是否发布',
      notifyWhen: '出现 v2.1 发布说明',
      urls: ['https://release.example.com/changelog'],
    });
    const created = JSON.parse((createdRes.content[0] as { text: string }).text);
    expect(created.saved).toBe(true);

    fetchPage.mockResolvedValueOnce(new Response('Version 2.0 release notes'));

    const token = 'matter-http-token';
    const app = createHonoApp({
      service: {
        currentConfig: config,
        matterInvestigatorInstance: investigator,
        getResolvedAuth: () => ({ mode: 'token', token }),
        getAuthToken: () => token,
        isGatewayReady: () => true,
        getExtensionLoader: () => null,
        emit: vi.fn(),
      } as unknown as GatewayService,
    });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      const checkRes = await fetch(`${base}/api/proactivity/matters/${encodeURIComponent(created.matterId)}/check`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(checkRes.status).toBe(200);
      expect(await checkRes.json()).toMatchObject({ payload: { lastSummary: expect.stringContaining('基线') } });
      expect(fetchPage).toHaveBeenCalledWith('https://release.example.com/changelog', expect.objectContaining({ redirect: 'manual' }));

      const patchRes = await fetch(`${base}/api/proactivity/matters/${encodeURIComponent(created.matterId)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'paused', userNote: '下周再看' }),
      });
      expect(patchRes.status).toBe(200);
      expect(await patchRes.json()).toMatchObject({ payload: { status: 'paused' } });

      const delRes = await fetch(`${base}/api/proactivity/matters/${encodeURIComponent(created.matterId)}`, {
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
