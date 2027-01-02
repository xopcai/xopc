import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { createFollowUpTool } from '../../agent/tools/follow-up-tool.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import { signedDeviceHeaders } from '../../gateway/security/__tests__/signed-device-headers.js';
import { DEFAULT_BROWSER_EXTENSION_SCOPES, DEFAULT_MOBILE_SCOPES } from '../../gateway/security/gateway-scopes.js';
import type { GatewayService } from '../../gateway/service.js';
import {
  enqueueDue,
  getAttention,
  getProactivitySettings,
  patchProactivitySettings,
  saveAttention,
} from '../proactivity/repository.js';
import { ProactivityService } from '../proactivity/service.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { createDevice, issueDeviceTokenPair } from '../../storage/sqlite/device-access-repository.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { collectAttentionLiveContext, collectSignalReadOnlyContext } from '../context-probe.js';
import { AUTONOMY_STREAKS_NAMESPACE, listAutonomyPromotions, type AutonomyStreakRecord } from '../graduated-autonomy.js';
import {
  saveProactiveItem,
} from '../repository.js';
import { ProactiveHubService } from '../triage-service.js';
import type { CoalescedSignal } from '../types.js';

describe('Proactive upgrades: live context probes, watch delegation, action closure, and following API', () => {
  let dir: string;
  let now: number;
  const ownerId = 'local-owner';
  const conversationId = assistantConversationId(ownerId);
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-proactive-upgrades-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    now = Date.parse('2026-11-25T10:00:00+08:00');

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
    catalog.create({ id: assistantAgentId(ownerId), profile: { name: 'Ada' } }, { ready: true });
    createConversation({ agentId: assistantAgentId(ownerId), sourceChannel: 'webchat', customData: { assistant: true } }, '', conversationId);
    setSessionConfig(conversationId, { fixedModel: true }, dir);
  });

  it('resolves Ada inbox items through authenticated HTTP without treating acknowledgements as autonomy approvals', async () => {
    const token = 'ada-pending-journey-token';
    const executeApprovedAction = vi.fn(() => ({
      kind: 'approve_draft' as const, taskId: 'synthetic-approved-task', summary: 'Draft accepted', executedAt: Date.now(),
    }));
    const hub = new ProactiveHubService({ ownerId, getConfig: () => config, isConversationAvailable: () => true, executeApprovedAction });
    const app = createHonoApp({ service: {
      currentConfig: config,
      getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
      isGatewayReady: () => true, emit: vi.fn(), proactiveHubInstance: hub,
    } as unknown as GatewayService });
    const save = (id: string, draft = false) => saveProactiveItem({
      id, ownerId, agentId: assistantAgentId(ownerId), coalesceKey: id, idempotencyKey: id, sourceEventIds: [],
      tier: 'tier_a_inbox', category: draft ? 'prepared_draft' : 'info', state: 'ready', validUntil: Date.now() + 60_000,
      title: draft ? 'Review the fixture draft' : 'Review the fixture summary', summary: 'Synthetic Ada item',
      provenance: { source: 'fixture', eventType: 'fixture', trust: 'system', coalescedCount: 1, reason: 'Test', evidenceRefs: [],
        score: { actionability: 1, urgency: 0, novelty: 1, preparedness: 0, disruptionPenalty: 0, netScore: 2 } },
      ...(draft ? { preparedPayload: { verifiedFacts: [], evidenceRefs: [], preparedDraft: 'Synthetic draft' } } : {}),
    });
    const handled = [save('notice-one'), save('notice-two'), save('notice-three')];
    const prepared = save('prepared-one', true);
    const digest = save('digest-one');
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const inbox = `${base}/api/proactive/inbox`;
      const work = `${base}/api/assistant/activity?view=work`;
      const act = (id: string, action: string) => fetch(`${inbox}/${id}/act`, {
        method: 'POST', headers, body: JSON.stringify({ action, idempotencyKey: `ada-inbox:${action}:${id}` }),
      });
      expect((await fetch(inbox)).status).toBe(401);
      expect(await (await fetch(work, { headers })).json()).toMatchObject({ payload: { inboxPendingCount: 5 } });
      for (const item of handled) expect((await act(item.id, 'approve')).status).toBe(200);
      expect(executeApprovedAction).not.toHaveBeenCalled();
      expect(listAutonomyPromotions(ownerId)).toEqual([]);
      expect((await act(digest.id, 'move_to_digest')).status).toBe(200);
      const approved = await act(prepared.id, 'approve');
      expect(await approved.json()).toMatchObject({ payload: { state: 'acted', humanResolution: {
        executedAction: { taskId: 'synthetic-approved-task' },
      } } });
      expect((await act(prepared.id, 'approve')).status).toBe(200);
      expect(executeApprovedAction).toHaveBeenCalledTimes(1);
      expect(new DurableState<AutonomyStreakRecord>(AUTONOMY_STREAKS_NAMESPACE, ownerId).entries().map(([, streak]) => streak.consecutiveApprovals)).toEqual([1]);
      expect(await (await fetch(inbox, { headers })).json()).toMatchObject({ payload: { items: [] } });
      expect(await (await fetch(work, { headers })).json()).toMatchObject({ payload: { inboxPendingCount: 0 } });

      // Paired mobile device (without gateway.admin) can read and resolve proactive inbox items; browser extensions cannot.
      const mobileItem = save('mobile-item-one');
      const mobileKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const mobileDevice = createDevice({
        displayName: 'Paired iPhone',
        platform: 'ios',
        publicKeyJwk: mobileKeys.publicKey.export({ format: 'jwk' }),
        scopes: [...DEFAULT_MOBILE_SCOPES],
      });
      const mobileToken = issueDeviceTokenPair(mobileDevice.id).accessToken;

      const extKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const extDevice = createDevice({
        displayName: 'Chrome Extension',
        platform: 'chrome',
        extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        publicKeyJwk: extKeys.publicKey.export({ format: 'jwk' }),
        scopes: [...DEFAULT_BROWSER_EXTENSION_SCOPES],
      });
      const extToken = issueDeviceTokenPair(extDevice.id).accessToken;

      const mobileInboxRes = await fetch(inbox, {
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactive/inbox', 'GET'),
      });
      expect(mobileInboxRes.status).toBe(200);
      expect(await mobileInboxRes.json()).toMatchObject({
        ok: true,
        payload: { items: [expect.objectContaining({ id: mobileItem.id })] },
      });

      const extInboxRes = await fetch(inbox, {
        headers: signedDeviceHeaders(extKeys.privateKey, extToken, '/api/proactive/inbox', 'GET'),
      });
      expect(extInboxRes.status).toBe(403);

      const path = '/api/chat/starters/feedback';
      const cardId = `proactive:${mobileItem.id}`;
      const body = JSON.stringify({ cardId, action: 'discussed' });
      const cards = async () => (await (await fetch(`${base}/api/chat/starters`, { headers })).json()).payload.cards;
      expect(await cards()).toContainEqual(expect.objectContaining({ id: cardId }));
      expect((await fetch(base + path, { method: 'POST', body })).status).toBe(401);
      for (const [key, credential, status] of [[extKeys.privateKey, extToken, 403], [mobileKeys.privateKey, mobileToken, 200]] as const) {
        const response = await fetch(base + path, { method: 'POST', body,
          headers: signedDeviceHeaders(key, credential, path, 'POST', body, { 'Content-Type': 'application/json' }) });
        expect(response.status).toBe(status);
      }
      expect(await cards()).not.toContainEqual(expect.objectContaining({ id: cardId }));
      const alreadyDone = save('already-done', true);
      const done = await fetch(base + path, { method: 'POST', headers,
        body: JSON.stringify({ cardId: `proactive:${alreadyDone.id}`, action: 'already_done' }) });
      expect(done.status).toBe(200);
      expect(executeApprovedAction).toHaveBeenCalledTimes(1);

      const actPath = `/api/proactive/inbox/${mobileItem.id}/act`;
      const actBody = JSON.stringify({ action: 'move_to_digest', idempotencyKey: 'mobile-act-1' });
      const extActRes = await fetch(`${base}${actPath}`, {
        method: 'POST',
        headers: signedDeviceHeaders(extKeys.privateKey, extToken, actPath, 'POST', actBody, {
          'Content-Type': 'application/json',
        }),
        body: actBody,
      });
      expect(extActRes.status).toBe(403);

      const mobileActRes = await fetch(`${base}${actPath}`, {
        method: 'POST',
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, actPath, 'POST', actBody, {
          'Content-Type': 'application/json',
        }),
        body: actBody,
      });
      expect(mobileActRes.status).toBe(200);
      expect(await mobileActRes.json()).toMatchObject({
        ok: true,
        payload: { id: mobileItem.id, state: 'buffered_digest' },
      });

      // Paired mobile device can read/update proactivity settings and following/promotions; browser extensions cannot, and metrics stay admin-only.
      const mobileFollowingRes = await fetch(`${base}/api/proactivity/following`, {
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactivity/following', 'GET'),
      });
      expect(mobileFollowingRes.status).toBe(200);

      const mobilePromotionsRes = await fetch(`${base}/api/proactivity/autonomy-promotions?status=pending`, {
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactivity/autonomy-promotions?status=pending', 'GET'),
      });
      expect(mobilePromotionsRes.status).toBe(200);

      const mobileSettingsRes = await fetch(`${base}/api/proactivity/settings`, {
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactivity/settings', 'GET'),
      });
      expect(mobileSettingsRes.status).toBe(200);
      const mobileSettingsBody = await mobileSettingsRes.json() as { ok: boolean; payload: { revision: number; mode: string } };
      expect(mobileSettingsBody).toMatchObject({ ok: true, payload: { mode: 'balanced' } });

      const patchSettingsBody = JSON.stringify({ revision: mobileSettingsBody.payload.revision, mode: 'follow_up' });
      const mobilePatchSettingsRes = await fetch(`${base}/api/proactivity/settings`, {
        method: 'PATCH',
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactivity/settings', 'PATCH', patchSettingsBody, {
          'Content-Type': 'application/json',
        }),
        body: patchSettingsBody,
      });
      expect(mobilePatchSettingsRes.status).toBe(200);
      expect(await mobilePatchSettingsRes.json()).toMatchObject({ ok: true, payload: { mode: 'follow_up' } });

      const mobileMetricsRes = await fetch(`${base}/api/proactivity/metrics`, {
        headers: signedDeviceHeaders(mobileKeys.privateKey, mobileToken, '/api/proactivity/metrics', 'GET'),
      });
      expect(mobileMetricsRes.status).toBe(200);

      const extMetricsRes = await fetch(`${base}/api/proactivity/metrics`, {
        headers: signedDeviceHeaders(extKeys.privateKey, extToken, '/api/proactivity/metrics', 'GET'),
      });
      expect(extMetricsRes.status).toBe(403);

      const extSettingsRes = await fetch(`${base}/api/proactivity/settings`, {
        headers: signedDeviceHeaders(extKeys.privateKey, extToken, '/api/proactivity/settings', 'GET'),
      });
      expect(extSettingsRes.status).toBe(403);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('collects bounded read-only live context for ProactiveHub Scout and respects local_only policy', () => {
    const db = getSqliteDatabase();
    db.prepare(`
      INSERT INTO projects(project_id, name, slug, status, health, outcome, created_at, updated_at)
      VALUES ('proj-release', 'Pilot Release', 'pilot-release', 'active', 'at_risk', 'Ship Android & iOS pilot cleanly', ?, ?)
    `).run(now, now);

    const task = new TaskRepository().create({
      title: 'Fix Android offline recovery blocker',
      objective: 'Resolve Android offline recovery before pilot launch',
      projectId: 'proj-release',
      phase: 'active',
      priority: 'high',
      source: 'user',
    });

    const sourceId = appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我继续关注 Pilot Release 的 Android 离线恢复阻塞',
      timestamp: now,
    }).entry_id;

    saveAttention({
      conversationId,
      subject: 'Pilot Release Android 离线恢复',
      summary: '跟踪 Android 离线恢复阻塞进展',
      kind: 'outcome',
      entryIds: [sourceId],
      explicit: true,
      nextCheckAt: now + 3_600_000,
    }, now);

    const signal: CoalescedSignal = {
      ownerId,
      coalesceKey: 'github:pilot-release:184',
      source: 'composio:github',
      eventType: 'connector.github.issue_labeled',
      subjectKind: 'project',
      subjectId: 'proj-release',
      trust: 'connector',
      latestEventId: 'evt-184',
      eventIds: ['evt-184'],
      eventCount: 1,
      payload: {
        projectId: 'proj-release',
        taskId: task.id,
        title: 'Pilot Release Android 离线恢复 release-blocker',
        summary: 'QA tagged issue #184 as release-blocker',
      },
      contentFingerprint: 'fp-184',
      routeHint: 'triage',
      windowStartedAt: now,
      flushAfter: now,
      status: 'processing',
      leaseUntil: now + 30_000,
      updatedAt: now,
    };

    const excerpts = collectSignalReadOnlyContext({ ownerId, signal, config, now });
    expect(excerpts.some(item => item.ref === `task:${task.id}`)).toBe(true);
    expect(excerpts.some(item => item.ref === 'project:proj-release')).toBe(true);
    expect(excerpts.some(item => item.kind === 'attention_thread' && item.excerpt.includes('Pilot Release'))).toBe(true);

    const localOnlyConfig = ConfigSchema.parse({
      userContext: { userModel: { processingPolicy: 'local_only' } },
    });
    expect(collectSignalReadOnlyContext({ ownerId, signal, config: localOnlyConfig, now })).toEqual([]);
  });

  it('feeds live proactive signals into ProactivityService evaluation and allows dynamic 15m wakeups', async () => {
    const sourceId = appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我继续关注试点发布阻塞，有进展告诉我',
      timestamp: now,
    }).entry_id;
    const transcriptId = getSqliteDatabase()
      .prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id = ?')
      .get(conversationId)!.active_transcript_id as string;
    new DurableState<number>('personal-attention-inputs', ownerId).set(transcriptId, 1);

    const thread = saveAttention({
      conversationId,
      subject: '试点发布阻塞',
      summary: '跟踪试点发布前的阻塞项变化',
      kind: 'outcome',
      entryIds: [sourceId],
      explicit: true,
      nextCheckAt: now + 60_000,
    }, now);

    // A matching external proactive signal arrives before wakeup
    const signalItem = saveProactiveItem({
      ownerId,
      agentId: assistantAgentId(ownerId),
      coalesceKey: 'github:pilot:184',
      sourceEventIds: ['evt-gh-184'],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: '试点发布阻塞更新：iOS 审核已通过',
      summary: 'iOS 审核通过，仅剩 Android 离线恢复待确认。',
      provenance: {
        source: 'composio:github',
        eventType: 'connector.github.pr_updated',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'Status changed on pilot release',
        evidenceRefs: ['event:evt-gh-184'],
        score: { actionability: 3, urgency: 2, novelty: 2, preparedness: 2, disruptionPenalty: 0, netScore: 14 },
      },
      state: 'ready',
      idempotencyKey: 'sig-pilot-184',
      validUntil: now + 86_400_000,
      now,
    });

    const liveItems = collectAttentionLiveContext({ ownerId, thread, config, now });
    expect(liveItems.some(item => item.ref === `signal:${signalItem.id}`)).toBe(true);

    now += 60_000;
    enqueueDue(now);

    const requestedNextCheck = now + 20 * 60_000;
    const call = vi.fn().mockImplementation(async (_convId: string, _op: string, prompt: string) => {
      expect(prompt).toContain(`signal:${signalItem.id}`);
      return JSON.stringify({
        decision: 'contact',
        reason: '检测到试点发布阻塞有新进展',
        sourceIds: [sourceId, `signal:${signalItem.id}`],
        text: 'iOS 审核已通过，现在只剩 Android 离线恢复。你可以选择先发 iOS，或等 Android 修复后一起发。',
        nextCheckAt: requestedNextCheck,
      });
    });
    const notify = vi.fn();
    const service = new ProactivityService({
      ownerId,
      getConfig: () => config,
      isAvailable: () => true,
      notify,
      call,
      now: () => now,
    });

    await service.drain();
    expect(call).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);

    const updatedThread = getAttention(thread.id, ownerId)!;
    expect(updatedThread.last_checked_at).toBe(now);
    // Explicit follow-up respects dynamic 20-minute next check instead of clamping to 60 minutes.
    expect(updatedThread.next_check_at).toBe(requestedNextCheck);
  });

  it('redirects new FollowUpMatter creation to chat_schedule', async () => {
    const tool = createFollowUpTool({
      getConversationId: () => conversationId,
      getConfig: () => config,
    });
    expect(tool.parameters).toMatchObject({
      properties: {
        command: {
          type: 'string',
          enum: [
            'matter_create',
            'matter_list',
            'matter_end',
            'matter_reopen',
            'matter_takeover',
            'follow',
            'update',
            'check',
            'stop',
            'list',
            'settings',
          ],
        },
      },
    });

    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我跟进 GitHub 上的 release-blocker 阻塞情况，有变动及时告诉我',
      timestamp: now,
    });

    const createRes = await tool.execute('tc-1', {
      command: 'follow',
      title: '试点发布阻塞',
      goal: '跟踪试点发布前 GitHub 上的 release-blocker 状态',
      notifyWhen: '出现新增或解除的 release-blocker',
      doneCriteria: '试点发布完成或所有阻塞清零',
      eventSources: [{ source: 'github', keyword: 'release-blocker' }],
      deliveryPreference: 'chat',
    });
    expect(JSON.parse((createRes.content[0] as { text: string }).text)).toMatchObject({
      saved: false,
      redirected: true,
      useTool: 'chat_schedule',
    });
  });

  it('executes approved ProactiveHub draft/task actions and records executedAction receipt idempotently', async () => {
    const executeApprovedAction = vi.fn().mockResolvedValue({
      kind: 'approve_draft',
      taskId: 'task-exec-1',
      summary: 'Send approved reply to Sarah',
      executedAt: now + 500,
    });
    const onPublishEvent = vi.fn();
    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      executeApprovedAction,
      onPublishEvent,
      now: () => now,
    });

    const item = saveProactiveItem({
      ownerId,
      agentId: assistantAgentId(ownerId),
      coalesceKey: 'gmail:thread-sarah',
      sourceEventIds: ['evt-mail-1'],
      tier: 'tier_a_inbox',
      category: 'prepared_draft',
      title: 'Sarah 询问 Q4 预算确认',
      summary: 'Sarah 等待今天下午前确认预算范围。',
      provenance: {
        source: 'composio:gmail',
        eventType: 'connector.mail.received',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'Direct question with deadline',
        evidenceRefs: ['event:evt-mail-1'],
        score: { actionability: 3, urgency: 2, novelty: 2, preparedness: 2, disruptionPenalty: 0, netScore: 14 },
      },
      preparedPayload: {
        verifiedFacts: ['Sarah requested Q4 budget confirmation'],
        evidenceRefs: ['event:evt-mail-1'],
        preparedDraft: 'Hi Sarah, confirmed Q4 budget is approved.',
      },
      proposedAction: {
        kind: 'approve_draft',
        safetyMode: 'ask_before_apply',
        label: '批准并发送草稿',
      },
      state: 'ready',
      idempotencyKey: 'mail-sarah-1',
      validUntil: now + 86_400_000,
      now,
    });

    const resolved = await hub.resolveItem(item.id, {
      action: 'edit_and_approve',
      idempotencyKey: 'act-1',
      editedDraft: 'Hi Sarah, confirmed Q4 budget is approved with 10% buffer.',
    }, ownerId);

    expect(executeApprovedAction).toHaveBeenCalledTimes(1);
    expect(resolved.humanResolution?.executedAction).toMatchObject({
      kind: 'approve_draft',
      taskId: 'task-exec-1',
      summary: 'Send approved reply to Sarah',
    });

    // Replaying with the same idempotencyKey does NOT re-execute the side effect
    const replayed = await hub.resolveItem(item.id, {
      action: 'edit_and_approve',
      idempotencyKey: 'act-1',
      editedDraft: 'Hi Sarah, confirmed Q4 budget is approved with 10% buffer.',
    }, ownerId);
    expect(executeApprovedAction).toHaveBeenCalledTimes(1);
    expect(replayed.humanResolution?.executedAction?.taskId).toBe('task-exec-1');
  });

  it('serves unified GET /api/proactivity/following overview for Personal UI', async () => {
    const sourceId = appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '帮我继续关注发布会物料准备，下周再看',
      timestamp: now,
    }).entry_id;
    saveAttention({
      conversationId,
      subject: '发布会物料准备',
      summary: '跟进发布会演示稿和视频素材',
      kind: 'outcome',
      entryIds: [sourceId],
      explicit: true,
      nextCheckAt: now + 3_600_000,
    }, now);

    const token = 'following-test-token';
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

    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const unauth = await fetch(`${base}/api/proactivity/following`);
      expect(unauth.status).toBe(401);

      const response = await fetch(`${base}/api/proactivity/following`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      const body = await response.json() as {
        ok: boolean;
        payload: {
          matters: Array<{ title: string; bindings: Array<{ kind: string }> }>;
          recurring: Array<{ subject: string }>;
          activeCount: number;
        };
      };
      expect(body.ok).toBe(true);
      expect(body.payload.matters).toEqual([]);
      expect(body.payload.recurring).toHaveLength(1);
      expect(body.payload.recurring[0]?.subject).toBe('发布会物料准备');
      expect(body.payload.activeCount).toBe(1);

      const inboxRes = await fetch(`${base}/api/proactive/inbox`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(inboxRes.status).toBe(200);

      const retiredRsiRes = await fetch(`${base}/api/rsi/candidates`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(retiredRsiRes.status).toBe(404);
    } finally {
      server.close();
    }
  });
});
