import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskResultDeliveryRepository } from '../../tasks/task-result-delivery-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { isBackgroundWriteToolAllowed } from '../delegation-boundary.js';
import { recordStructuredProactiveFeedback } from '../feedback-settlement.js';
import {
  buildTaskSubjectKey,
  isProactiveSubjectStopped,
} from '../proactivity/delivery-governor.js';
import { getProactivitySettings, patchProactivitySettings } from '../proactivity/settings.js';
import {
  createRecurringTask,
  createTaskTrigger,
  endRecurringTask,
  enqueueTaskProactiveReport,
  expireDueTrackedTasks,
  findMatchingEventTriggers,
  getRecurringTask,
  listRecurringTasks,
  listPendingTaskProactiveReports,
  listTaskTriggers,
  markTaskTriggerConsumed,
  reopenRecurringTask,
  setRecurringAttentionStatus,
  takeoverRecurringTask,
} from '../recurring-task-repository.js';
import { buildProactiveStatusView } from '../status-view.js';
import { ProactiveHubService } from '../triage-service.js';

describe('Recurring Tasks v342: delegation, triggers, StatusView, and Report Mode', () => {
  let stateDir: string;
  const ownerId = 'local-owner';
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-matter-v342-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('enforces audience isolation (delegated=0 hidden from user UI/TaskRepository) and user-only monotonic takeover', () => {
    const now = 1_770_000_000_000;
    const discovered = createRecurringTask({
      ownerId,
      title: 'Monitor PR #88 CI',
      objective: 'Check if flaky test stabilizes on PR #88',
      delegated: false,
      creationIdempotencyKey: 'proactive:pr88',
      now,
    });

    // Idempotent creation returns same taskId
    const dup = createRecurringTask({
      ownerId,
      title: 'Monitor PR #88 CI duplicate',
      delegated: false,
      creationIdempotencyKey: 'proactive:pr88',
      now: now + 1000,
    });
    expect(dup.taskId).toBe(discovered.taskId);
    expect(discovered.delegated).toBe(false);
    expect(discovered.expiresAt).toBeGreaterThan(now);

    // Hidden from user TaskRepository list and client-audience listRecurringTasks
    expect(new TaskRepository().list({}).some(t => t.id === discovered.taskId)).toBe(false);
    expect(listRecurringTasks(ownerId, { includeUndelegated: false })).toHaveLength(0);
    // Visible to Proactive Decision audience
    expect(listRecurringTasks(ownerId, { includeUndelegated: true })).toHaveLength(1);

    // System/agent actor cannot flip delegated=0 -> 1
    const denied = takeoverRecurringTask({
      taskId: discovered.taskId,
      expectedVersion: discovered.version,
      actorKind: 'agent',
      now: now + 2000,
    });
    expect(denied).toEqual({ ok: false, reason: 'forbidden' });

    // Verified user actor flips delegated=0 -> 1 and clears default expiry
    const taken = takeoverRecurringTask({
      taskId: discovered.taskId,
      expectedVersion: discovered.version,
      actorKind: 'user',
      now: now + 3000,
    });
    expect(taken.ok).toBe(true);
    if (taken.ok) {
      expect(taken.matter.delegated).toBe(true);
      expect(taken.matter.expiresAt).toBeUndefined();
      expect(taken.matter.version).toBe(discovered.version + 1);
    }
    expect(listRecurringTasks(ownerId, { includeUndelegated: false })).toHaveLength(1);
    expect(new TaskRepository().list({}).some(t => t.id === discovered.taskId)).toBe(true);
  });

  it('atomically disables triggers on end, sets resume_after cutoff on user reopen, and sweeps expired items with 0 LLM', () => {
    const now = 1_770_000_000_000;
    const matter = createRecurringTask({
      ownerId,
      title: 'Track release deploy',
      delegated: true,
      now,
    });
    setRecurringAttentionStatus(matter.taskId, 'needs_user', now);
    const sched = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'schedule',
      schedule: { kind: 'interval', everyMs: 30 * 60_000 },
      now,
    });
    const evTrig = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'event',
      repeat: false,
      conditionText: 'Notify when staging deploy succeeds',
      sources: ['composio:github*'],
      now,
    });

    // Event before armed_at_ms is filtered out; event after armed_at_ms matches
    expect(findMatchingEventTriggers({ source: 'composio:github', occurredAtMs: now - 1000 }, ownerId)).toHaveLength(0);
    const hits = findMatchingEventTriggers({ source: 'composio:github', occurredAtMs: now + 5000 }, ownerId);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.trigger.triggerId).toBe(evTrig.triggerId);

    // End matter -> triggers disabled atomically and attention cleared
    const ended = endRecurringTask({
      taskId: matter.taskId,
      reason: 'user_stopped',
      expectedVersion: matter.version,
      now: now + 10_000,
    });
    expect(ended.ok).toBe(true);
    if (ended.ok) {
      expect(ended.matter.lifecycleStatus).toBe('ended');
      expect(ended.matter.attentionStatus).toBe('none');
      expect(ended.matter.endedReason).toBe('user_stopped');
    }
    expect(listTaskTriggers(matter.taskId).every(t => !t.enabled)).toBe(true);
    expect(findMatchingEventTriggers({ source: 'composio:github', occurredAtMs: now + 20_000 }, ownerId)).toHaveLength(0);

    // Agent cannot reopen; user reopen sets resume_after and pushes nextRunAtMs forward
    const reopenedAt = now + 3 * 3_600_000;
    const latestVersion = getRecurringTask(matter.taskId)!.version;
    expect(reopenRecurringTask({ taskId: matter.taskId, expectedVersion: latestVersion, actorKind: 'agent', now: reopenedAt }))
      .toEqual({ ok: false, reason: 'forbidden' });

    const reopened = reopenRecurringTask({
      taskId: matter.taskId,
      expectedVersion: latestVersion,
      actorKind: 'user',
      now: reopenedAt,
    });
    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      expect(reopened.matter.lifecycleStatus).toBe('active');
      expect(reopened.matter.resumeAfter).toBe(reopenedAt);
    }
    const afterTriggers = listTaskTriggers(matter.taskId);
    const afterSched = afterTriggers.find(t => t.triggerId === sched.triggerId);
    expect(afterSched?.enabled).toBe(true);
    expect(afterSched?.nextRunAtMs).toBeGreaterThan(reopenedAt);

    // Consume one-shot trigger
    markTaskTriggerConsumed(evTrig.triggerId, reopenedAt + 1000);
    expect(listTaskTriggers(matter.taskId).find(t => t.triggerId === evTrig.triggerId)?.consumed).toBe(true);

    // 0-LLM expiry sweep ends due undelegated item silently
    const expiring = createRecurringTask({
      ownerId,
      title: 'Short-lived discovery',
      delegated: false,
      expiresAt: reopenedAt + 5_000,
      now: reopenedAt,
    });
    expect(expireDueTrackedTasks(reopenedAt + 10_000)).toBe(1);
    expect(getRecurringTask(expiring.taskId)?.endedReason).toBe('agreed_expiry');
  });

  it('builds audience-scoped live StatusView with Tracked items, upcoming calendar, and memory plans', () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    createRecurringTask({ ownerId, title: 'Delegated matter', delegated: true, now });
    createRecurringTask({ ownerId, title: 'Secret proactive check', delegated: false, now });

    const db = getSqliteDatabase();
    db.prepare(`
      INSERT INTO calendar_events (
        event_id, title, start_at_ms, end_at_ms, all_day, timezone, status, category,
        source, recurrence_interval, recurrence_exceptions_json, created_by, revision, created_at_ms, updated_at_ms
      ) VALUES ('cal-1', 'Design sync', ?, ?, 0, 'Asia/Shanghai', 'confirmed', 'meeting', 'local', 1, '[]', 'user', 1, ?, ?)
    `).run(now + 2 * 3_600_000, now + 3 * 3_600_000, now, now);

    const chatView = buildProactiveStatusView({ ownerId, includeUndelegated: false, timezone: 'Asia/Shanghai', now });
    expect(chatView.trackedMatters.map(i => i.title)).toEqual(['Delegated matter']);
    expect(chatView.upcomingCalendar.map(c => c.title)).toEqual(['Design sync']);
    expect(chatView.localTime).toBe('2026-12-29 10:00:00 (Asia/Shanghai)');

    const decisionView = buildProactiveStatusView({ ownerId, includeUndelegated: true, timezone: 'Asia/Shanghai', now });
    expect(decisionView.trackedMatters).toHaveLength(2);
  });

  it('routes Report Mode outbox back into ProactiveHub with failure re-framing and drops user-stopped items', async () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const activeMatter = createRecurringTask({
      ownerId,
      title: 'Check vendor invoice',
      objective: 'Verify whether vendor sent corrected PDF invoice',
      delegated: false,
      now,
    });
    const stoppedMatter = createRecurringTask({
      ownerId,
      title: 'Old stopped item',
      delegated: false,
      now,
    });
    endRecurringTask({ taskId: stoppedMatter.taskId, reason: 'user_stopped', expectedVersion: stoppedMatter.version, now });

    const failReport = enqueueTaskProactiveReport({
      taskId: activeMatter.taskId,
      taskRunId: 'run-fail-1',
      ownerId,
      kind: 'failure',
      summary: 'Internal stack trace: ETIMEDOUT connecting to IMAP',
      payload: { taskTitle: activeMatter.title, objective: activeMatter.objective },
      now,
    });
    // Duplicate report is idempotently ignored
    enqueueTaskProactiveReport({
      taskId: activeMatter.taskId,
      taskRunId: 'run-fail-1',
      ownerId,
      kind: 'failure',
      summary: 'Duplicate',
      now,
    });
    enqueueTaskProactiveReport({
      taskId: stoppedMatter.taskId,
      taskRunId: 'run-stopped-1',
      ownerId,
      kind: 'result',
      summary: 'Result for stopped task',
      now,
    });
    expect(listPendingTaskProactiveReports(ownerId)).toHaveLength(2);

    const seenPrompts: string[] = [];
    const callModel = vi.fn(async (_op: string, prompt: string) => {
      seenPrompts.push(prompt);
      return JSON.stringify({
        title: 'Vendor invoice still pending',
        summary: 'Verified objective without leaking background error.',
        category: 'info',
        actionability: 1,
        urgency: 1,
        novelty: 1,
        preparedness: 1,
        reason: 'Report mode evaluation',
        verifiedFacts: ['Invoice check queued'],
        evidenceRefs: [`event:report:${failReport.reportId}`],
      });
    });

    const onTrackedEventMatched = vi.fn();
    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      callModel,
      onTrackedEventMatched,
      now: () => now + 1000,
    });
    hub.start();

    // Test 0-token event trigger match notification in ingestEvent
    createTaskTrigger({
      taskId: activeMatter.taskId,
      kind: 'event',
      conditionText: 'Vendor replies with invoice',
      sources: ['composio:gmail*'],
      now,
    });
    hub.ingestEvent({
      id: 'ev-gmail-1',
      type: 'connector.gmail.message_received',
      source: 'composio:gmail',
      schemaVersion: 1,
      occurredAtMs: now + 500,
      ingestedAtMs: now + 500,
      correlationId: 'c-1',
      rootEventId: 'ev-gmail-1',
      chainDepth: 0,
      trust: 'connector',
      payload: { subject: 'Updated invoice' },
    });
    expect(onTrackedEventMatched).toHaveBeenCalledTimes(1);

    await hub.drain();

    // Pending reports settled: stopped task dropped, active task ingested & reframed (no raw stack trace in prompt!)
    expect(listPendingTaskProactiveReports(ownerId)).toHaveLength(0);
    const db = getSqliteDatabase();
    const statuses = db.prepare('SELECT task_run_id, status FROM task_proactive_reports').all() as Array<{ task_run_id: string; status: string }>;
    expect(statuses.find(s => s.task_run_id === 'run-stopped-1')?.status).toBe('dropped_user_stopped');
    expect(statuses.find(s => s.task_run_id === 'run-fail-1')?.status).toBe('ingested');
    expect(seenPrompts.some(p => p.includes('Verify whether vendor sent corrected PDF invoice'))).toBe(true);
    expect(seenPrompts.some(p => p.includes('ETIMEDOUT'))).toBe(false);
  });

  it('initializes task_conversation_state, keeps Recurring tasks active across runs, wires waits->attentionStatus, and intercepts undelegated completeRun into Report Mode', () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const delegatedMatter = createRecurringTask({ ownerId, title: 'Track staging deploy', delegated: true, now });
    const undelegatedMatter = createRecurringTask({ ownerId, title: 'Silent flaky monitor', objective: 'Watch flaky build', delegated: false, now });

    // Conversation state exists immediately (prevents /api/tasks/:id crash)
    expect(new TaskConversationRepository().requireState(delegatedMatter.taskId).status).toBe('idle');

    const app = new TaskApplicationService();
    // Add user_input wait -> sets attention_status='needs_user', resolve -> clears to 'none'
    const addWait = app.execute({
      taskId: delegatedMatter.taskId,
      expectedVersion: delegatedMatter.version,
      idempotencyKey: 'wait-add-1',
      command: { type: 'add_wait', wait: { kind: 'user_input', reason: 'Confirm rollback target', condition: { type: 'question' } } },
      actor: { kind: 'system' },
    });
    expect(addWait.ok).toBe(true);
    expect(getRecurringTask(delegatedMatter.taskId)?.attentionStatus).toBe('needs_user');
    const waitId = new TaskRunRepository().listActiveWaits(delegatedMatter.taskId)[0]?.id;
    expect(waitId).toBeTruthy();

    const latestVersion = getRecurringTask(delegatedMatter.taskId)!.version;
    const resolveWait = app.execute({
      taskId: delegatedMatter.taskId,
      expectedVersion: latestVersion,
      idempotencyKey: 'wait-res-1',
      command: { type: 'resolve_wait', waitId: waitId!, resolution: { kind: 'user_answer', answer: 'Use v1.4' } },
      actor: { kind: 'user' },
    });
    expect(resolveWait.ok).toBe(true);
    expect(getRecurringTask(delegatedMatter.taskId)?.attentionStatus).toBe('none');

    // Start & complete a run on delegated Recurring task -> stays phase='active' (not 'review'/'closed')
    const vStart = getRecurringTask(delegatedMatter.taskId)!.version;
    const started = app.execute({
      taskId: delegatedMatter.taskId,
      expectedVersion: vStart,
      idempotencyKey: 'recurring-run-1',
      command: { type: 'start', executor: { kind: 'agent', agentId: 'main' } },
      actor: { kind: 'system' },
    });
    expect(started.ok).toBe(true);
    const runId = started.ok ? started.runId! : '';
    const completed = app.completeRun({
      runId,
      expectedRunVersion: 1,
      receipt: {
        status: 'succeeded',
        summary: 'Deploy check passed',
        changes: [],
        evidence: [],
        verification: { status: 'passed', checks: [] },
        remainingWork: [],
        needsUser: false,
        completionVerdict: 'achieved',
      },
      resultText: 'Staging healthy',
    });
    expect(completed.ok).toBe(true);
    expect(getRecurringTask(delegatedMatter.taskId)?.lifecycleStatus).toBe('active');
    expect(new TaskRepository().get(delegatedMatter.taskId)?.status).toBe('queued');

    // Undelegated Tracked run failure -> intercepted directly into task_proactive_reports, never task_result_deliveries
    const uStart = app.execute({
      taskId: undelegatedMatter.taskId,
      expectedVersion: undelegatedMatter.version,
      idempotencyKey: 'undelegated-run-1',
      command: { type: 'start', executor: { kind: 'agent', agentId: 'main' } },
      actor: { kind: 'system' },
    });
    expect(uStart.ok).toBe(true);
    const uRunId = uStart.ok ? uStart.runId! : '';
    const uComplete = app.completeRun({
      runId: uRunId,
      expectedRunVersion: 1,
      receipt: {
        status: 'failed',
        summary: 'ECONNREFUSED hitting upstream CI',
        changes: [],
        evidence: [],
        verification: { status: 'failed', checks: [] },
        remainingWork: [],
        needsUser: false,
        completionVerdict: 'partial',
      },
    });
    expect(uComplete.ok).toBe(true);
    const reports = listPendingTaskProactiveReports(ownerId);
    expect(reports.some(r => r.taskId === undelegatedMatter.taskId && r.kind === 'failure')).toBe(true);
    expect(new TaskResultDeliveryRepository().hasForRun(uRunId)).toBe(false);
  });

  it('prevents wildcard trigger loops on sessions/task_result/own-task, checks conditionText, honors delegated matches when mode=off, and syncs subject stop/reopen', () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const delegated = createRecurringTask({ ownerId, title: 'PR #42 watch', delegated: true, now });
    const discovered = createRecurringTask({ ownerId, title: 'Background PR watch', delegated: false, now });

    createTaskTrigger({
      taskId: delegated.taskId,
      kind: 'event',
      conditionText: 'PR #42 CI fails',
      sources: ['*'],
      now,
    });
    createTaskTrigger({
      taskId: discovered.taskId,
      kind: 'event',
      conditionText: 'PR #42 CI fails',
      sources: ['*'],
      now,
    });

    // Internal session transcript chatter & task_result & own-task events must NEVER match wildcard triggers
    expect(findMatchingEventTriggers({
      source: 'sessions',
      type: 'session.transcript.updated',
      occurredAtMs: now + 1000,
      payload: { text: 'PR #42 CI fails' },
    }, ownerId)).toHaveLength(0);
    expect(findMatchingEventTriggers({
      source: 'task_result',
      type: 'proactive.task_result',
      occurredAtMs: now + 1000,
      payload: { text: 'PR #42 CI fails' },
    }, ownerId)).toHaveLength(0);
    expect(findMatchingEventTriggers({
      source: 'github',
      type: 'github.pr.updated',
      subject: { kind: 'task', id: delegated.taskId },
      occurredAtMs: now + 1000,
      payload: { text: 'PR #42 CI fails' },
    }, ownerId).some(m => m.taskId === delegated.taskId)).toBe(false);

    // Unrelated payload fails conditionText filter
    expect(findMatchingEventTriggers({
      source: 'composio:gmail',
      type: 'connector.gmail.message_received',
      occurredAtMs: now + 1000,
      payload: { subject: 'Lunch menu today' },
    }, ownerId)).toHaveLength(0);

    // Matching payload succeeds; when mode='off', ONLY delegated matches fire via ingestEvent
    patchProactivitySettings(ownerId, { ...getProactivitySettings(ownerId), mode: 'off' });
    const matchedCallback = vi.fn();
    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      onTrackedEventMatched: matchedCallback,
      now: () => now + 2000,
    });
    hub.start();
    const admitted = hub.ingestEvent({
      id: 'ev-gh-42',
      type: 'connector.github.check_run',
      source: 'composio:github',
      schemaVersion: 1,
      occurredAtMs: now + 1500,
      ingestedAtMs: now + 1500,
      correlationId: 'c-42',
      rootEventId: 'ev-gh-42',
      chainDepth: 0,
      trust: 'connector',
      payload: { prNumber: 42, conclusion: 'failure', title: 'CI check on #42' },
    });
    expect(admitted.outcome).toBe('dropped_rule');
    expect(matchedCallback).toHaveBeenCalledTimes(1);
    const passedMatches = matchedCallback.mock.calls[0]?.[0]?.matches as Array<{ taskId: string; delegated: boolean }>;
    expect(passedMatches.map(m => m.taskId)).toEqual([delegated.taskId]);

    // Ending active task rejects reopen while active; user_stopped stops proactive subject & drops pending reports; reopen resumes subject
    expect(reopenRecurringTask({ taskId: delegated.taskId, ownerId, expectedVersion: delegated.version, actorKind: 'user', now }))
      .toEqual({ ok: false, reason: 'not_ended' });
    enqueueTaskProactiveReport({
      taskId: delegated.taskId,
      taskRunId: 'run-drop-me',
      ownerId,
      kind: 'result',
      summary: 'Pending report',
      now,
    });
    endRecurringTask({ taskId: delegated.taskId, ownerId, reason: 'user_stopped', expectedVersion: delegated.version, now: now + 3000 });
    expect(isProactiveSubjectStopped(ownerId, buildTaskSubjectKey(delegated.taskId))).toBe(true);
    expect(listPendingTaskProactiveReports(ownerId).some(r => r.taskId === delegated.taskId)).toBe(false);

    const endedVer = getRecurringTask(delegated.taskId)!.version;
    const reopened = reopenRecurringTask({ taskId: delegated.taskId, ownerId, expectedVersion: endedVer, actorKind: 'user', now: now + 4000 });
    expect(reopened.ok).toBe(true);
    expect(isProactiveSubjectStopped(ownerId, buildTaskSubjectKey(delegated.taskId))).toBe(false);
  });

  it('blocks vendor-prefixed write tools on background turns and deduplicates repeated structured feedback by itemId', () => {
    expect(isBackgroundWriteToolAllowed('gmail_send_message', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('github_create_issue', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('slack_post_message', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('linear_update_issue', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('gmail_list_messages', true)).toBe(true);
    expect(isBackgroundWriteToolAllowed('github_get_pull_request', true)).toBe(true);
    expect(isBackgroundWriteToolAllowed('gmail_send_message', false)).toBe(true);

    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const first = recordStructuredProactiveFeedback(ownerId, {
      itemId: 'item-same-1',
      source: 'composio:slack',
      helpfulness: 'no',
      timing: 'bad',
    }, now);
    const dup1 = recordStructuredProactiveFeedback(ownerId, {
      itemId: 'item-same-1',
      source: 'composio:slack',
      helpfulness: 'no',
      timing: 'bad',
    }, now + 1000);
    const dup2 = recordStructuredProactiveFeedback(ownerId, {
      itemId: 'item-same-1',
      source: 'composio:slack',
      helpfulness: 'no',
      timing: 'bad',
    }, now + 2000);
    expect(first.preference.helpfulNo).toBe(1);
    expect(dup1.preference.helpfulNo).toBe(1);
    expect(dup2.preference.helpfulNo).toBe(1);
    expect(dup2.preference.status).toBe('observing');
  });
});
