import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProductDeliveryEnvelope } from '@xopcai/gateway-contract';

import { resolveExternalSlashCommandDispositionFromCommands } from '../../agent/external/slash-commands.js';
import { createChatScheduleTool } from '../../agent/tools/chat-schedule-tool.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { ensureSessionRecord } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { buildChatScheduleSourceContext, ChatScheduleService } from '../service.js';
import {
  createWatcherReadOnlyMcpGuard,
  createWatcherWorkInspectTool,
  draftScheduleFromNaturalLanguageWithMeta,
  isWatcherReadOnlyMcpTool,
} from '../watcher-runner.js';
import type { ChatScheduleSkipReason, ChatScheduleSubmitIfIdleResult, WatcherEvaluationResult } from '../types.js';

describe('ChatScheduleService, Sidecar Watcher, and chat_schedule tool', () => {
  let tempDir: string;
  let conversationId = '11111111-1111-4111-8111-111111111111';
  let transcriptId = 'tx-1';
  let nowMs = 1_700_000_000_000;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-chat-schedule-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
    conversationId = randomUUID();
    nowMs = 1_700_000_000_000;
    const session = ensureSessionRecord(conversationId, '/tmp/workspace', { agentId: 'main' });
    transcriptId = session.transcriptId!;
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function createService(opts?: {
    submitMock?: (input: Parameters<NonNullable<Parameters<ChatScheduleService['setDeps']>[0]['submitScheduledInputIfIdle']>>[0]) => Promise<ChatScheduleSubmitIfIdleResult>;
    watcherMock?: () => Promise<WatcherEvaluationResult>;
    busyMock?: () => ChatScheduleSkipReason | null;
    isSessionInputPendingMock?: (conversationId: string, sessionInputId: string) => boolean;
  }) {
    const events: unknown[] = [];
    const submitScheduledInputIfIdle = vi.fn(
      opts?.submitMock ?? (async () => ({ ok: true as const, sessionInputId: 'input-1', agentRunId: 'run-1' })),
    );
    const runWatcherCheck = opts?.watcherMock ? vi.fn(opts.watcherMock) : undefined;
    const service = new ChatScheduleService();
    service.setDeps({
      getSession: (id) => (id === conversationId ? { conversationId, transcriptId } : null),
      getBusySkipReason: opts?.busyMock,
      isSessionInputPending: opts?.isSessionInputPendingMock,
      runWatcherCheck,
      submitScheduledInputIfIdle,
      onScheduleUpdated: (event) => events.push(event),
      now: () => nowMs,
    });
    return { service, submitScheduledInputIfIdle, runWatcherCheck, events };
  }

  it('proposes a sidecar watch draft via chat_schedule tool with ProductDeliveryEnvelope and activates cleanly', async () => {
    const { service } = createService();
    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });

    const proposeRes = await tool.execute('tc-1', {
      action: 'propose',
      watchPrompt: 'Use gh to check PR #418 for new review comments or merge state',
      prompt: '/skill:pr-followup Fix new review comments on PR #418 and ask for re-review.',
      intervalMinutes: 15,
      stopCondition: 'Stop when PR #418 is merged or closed',
    });

    const delivery = parseProductDeliveryEnvelope(proposeRes.details.delivery);
    expect(delivery?.presentation?.kind).toBe('chat_schedule_proposal');
    const draftId = delivery?.presentation?.kind === 'chat_schedule_proposal'
      ? delivery.presentation.scheduleId
      : '';
    expect(draftId).toBeTruthy();

    const before = service.getState(conversationId);
    expect(before.draft?.id).toBe(draftId);
    expect(before.draft?.mode).toBe('watch');
    expect(before.schedule).toBeNull();

    const active = service.activateDraft(conversationId, draftId);
    expect(active.status).toBe('active');
    expect(active.mode).toBe('watch');
    expect(active.nextRunAtMs).toBe(nowMs + 15 * 60_000);
    expect(service.getState(conversationId).schedule?.id).toBe(draftId);
    expect(service.getState(conversationId).draft).toBeNull();
  });

  it('runs Sidecar Watcher: noop stays silent, dispatch preserves /skill: and advances cursor, busy rollback preserves cursor, stop closes schedule', async () => {
    let watcherResult: WatcherEvaluationResult = {
      decision: 'noop',
      summary: 'No new PR comments since cursor',
      nextState: 'commentId=100',
    };
    let submitResult: ChatScheduleSubmitIfIdleResult = {
      ok: true,
      sessionInputId: 'input-dispatch-1',
      agentRunId: 'run-dispatch-1',
    };

    const { service, submitScheduledInputIfIdle, runWatcherCheck } = createService({
      watcherMock: async () => watcherResult,
      submitMock: async () => submitResult,
    });

    const created = service.create(conversationId, {
      mode: 'watch',
      watchPrompt: 'Check PR #418 comments via gh',
      prompt: '/skill:pr-followup Address the new PR comments below',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      stopCondition: 'PR #418 is merged or closed',
    });

    // 1. noop -> does NOT message main chat, persists cursor!
    const noopRes = await service.triggerNow(conversationId, created.id);
    expect(noopRes.triggered).toBe(true);
    expect(noopRes.run.status).toBe('noop');
    expect(noopRes.run.decision).toBe('noop');
    expect(submitScheduledInputIfIdle).not.toHaveBeenCalled();
    expect(service.getState(conversationId).schedule?.watcherState).toBe('commentId=100');

    // 2. dispatch while main chat becomes busy -> skips AND preserves old cursor (commentId=100)!
    watcherResult = {
      decision: 'dispatch',
      summary: '1 new comment from Alice',
      dispatchMessage: 'Alice commented on foo.ts:42: handle null input',
      nextState: 'commentId=101',
    };
    submitResult = { ok: false, skipReason: 'active_run' };
    const busyDispatchRes = await service.triggerNow(conversationId, created.id);
    expect(busyDispatchRes.triggered).toBe(false);
    expect(busyDispatchRes.skipReason).toBe('active_run');
    expect(busyDispatchRes.run.status).toBe('skipped');
    expect(service.getState(conversationId).schedule?.watcherState).toBe('commentId=100');

    // 3. dispatch when idle -> preserves leading /skill:, appends findings, advances cursor!
    submitResult = { ok: true, sessionInputId: 'input-dispatch-2', agentRunId: 'run-dispatch-2' };
    const dispatchRes = await service.triggerNow(conversationId, created.id);
    expect(dispatchRes.triggered).toBe(true);
    expect(dispatchRes.run.status).toBe('running');
    expect(dispatchRes.run.decision).toBe('dispatch');
    const submitted = submitScheduledInputIfIdle.mock.calls.at(-1)![0];
    expect(submitted.content.startsWith('/skill:pr-followup Address the new PR comments below')).toBe(true);
    expect(submitted.content).toContain('Alice commented on foo.ts:42: handle null input');
    expect(service.getState(conversationId).schedule?.watcherState).toBe('commentId=101');

    // 4. stop -> closes schedule cleanly with stoppedBy='watcher'!
    watcherResult = {
      decision: 'stop',
      summary: 'PR #418 is now MERGED',
      reason: 'PR #418 has been merged',
      evidence: 'gh pr view 418 -> state=MERGED',
      nextState: 'state=MERGED',
    };
    const stopRes = await service.triggerNow(conversationId, created.id);
    expect(stopRes.triggered).toBe(true);
    expect(stopRes.run.decision).toBe('stop');
    expect(stopRes.run.stoppedSchedule).toBe(true);
    const finalState = service.getState(conversationId);
    expect(finalState.schedule?.status).toBe('completed');
    expect(finalState.schedule?.stoppedBy).toBe('watcher');
    expect(finalState.schedule?.stoppedReason).toBe('PR #418 has been merged');
    expect(finalState.schedule?.stoppedEvidence).toBe('gh pr view 418 -> state=MERGED');
    expect(runWatcherCheck).toHaveBeenCalledTimes(4);
  });

  it('skips tick atomically in direct mode when session is busy and allows agent tool stop', async () => {
    let busy = true;
    const { service, submitScheduledInputIfIdle } = createService({
      submitMock: async () => (busy ? { ok: false, skipReason: 'active_run' } : { ok: true, sessionInputId: 'in-1', agentRunId: 'run-1' }),
    });
    const created = service.create(conversationId, {
      mode: 'direct',
      prompt: '/skill:pr-followup Check PR #418 comments',
      schedule: { kind: 'interval', everyMs: 10 * 60_000 },
      stopCondition: 'PR #418 is merged or closed',
    });

    const skipped = await service.triggerNow(conversationId, created.id);
    expect(skipped.triggered).toBe(false);
    expect(skipped.skipReason).toBe('active_run');
    expect(service.getState(conversationId).schedule?.runCount).toBe(0);
    expect(service.getState(conversationId).schedule?.skipCount).toBe(1);

    busy = false;
    const triggered = await service.triggerNow(conversationId, created.id);
    expect(triggered.triggered).toBe(true);
    expect(submitScheduledInputIfIdle.mock.calls.at(-1)![0].content).toBe('/skill:pr-followup Check PR #418 comments');

    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });
    const stopRes = await tool.execute('tc-stop', {
      action: 'stop',
      reason: 'PR #418 has been merged',
      evidence: 'gh pr view 418 returned state=MERGED',
    });
    expect(stopRes.details.ok).toBe(true);
    expect(service.getState(conversationId).schedule?.stoppedBy).toBe('agent_tool');
  });

  it('pauses schedule after consecutive failures and on transcript reset', async () => {
    const { service } = createService();
    const created = service.create(conversationId, {
      mode: 'direct',
      prompt: 'Poll build status',
      schedule: { kind: 'interval', everyMs: 5 * 60_000 },
      maxConsecutiveFailures: 2,
    });

    await service.triggerNow(conversationId, created.id);
    service.onAgentRunSettled({
      conversationId,
      sessionInputId: 'input-1',
      agentRunId: 'run-1',
      status: 'error',
      error: 'Network error',
    });
    expect(service.getState(conversationId).schedule?.status).toBe('active');

    await service.triggerNow(conversationId, created.id);
    service.onAgentRunSettled({
      conversationId,
      sessionInputId: 'input-1',
      agentRunId: 'run-1',
      status: 'error',
      error: 'Network error again',
    });
    expect(service.getState(conversationId).schedule?.status).toBe('paused');
    expect(service.getState(conversationId).schedule?.stoppedBy).toBe('consecutive_failures');

    service.update(conversationId, created.id, { status: 'active' });
    service.pauseOnTranscriptReset(conversationId);
    expect(service.getState(conversationId).schedule?.status).toBe('paused');
    expect(service.getState(conversationId).schedule?.stoppedBy).toBe('transcript_reset');
  });

  it('routes /watch and /schedule as host fallbacks when external runtime does not declare them, and yields when declared', () => {
    const opts = { nativeCommands: [{ name: 'compact', description: '', source: 'builtin' as const }], supportsCompact: true };
    expect(resolveExternalSlashCommandDispositionFromCommands('/watch 15m check PR #418', opts)).toEqual({
      owner: 'host',
      action: 'watch',
      commandName: 'watch',
      args: '15m check PR #418',
    });
    expect(resolveExternalSlashCommandDispositionFromCommands('/schedule status', opts)).toEqual({
      owner: 'host',
      action: 'watch',
      commandName: 'schedule',
      args: 'status',
    });

    const withNativeSchedule = {
      nativeCommands: [{ name: 'schedule', description: 'Native schedule', source: 'command' as const }],
      supportsCompact: false,
    };
    expect(resolveExternalSlashCommandDispositionFromCommands('/schedule every 1h check CI', withNativeSchedule)).toEqual({
      owner: 'external',
      commandName: 'schedule',
      args: 'every 1h check CI',
      nativeDeclared: true,
    });
  });

  it('persists initialWatcherState baseline across propose -> activate -> first check and surfaces missingDetails', async () => {
    const service = new ChatScheduleService();
    const seenBaselineStates: Array<string | undefined> = [];

    service.setDeps({
      getSession: (id) => (id === conversationId ? { conversationId, transcriptId } : null),
      getBusySkipReason: () => null,
      runWatcherCheck: async ({ schedule }) => {
        seenBaselineStates.push(schedule.watcherState);
        return {
          decision: 'noop',
          summary: 'No new review comments since baseline',
          nextState: schedule.watcherState,
        };
      },
      submitScheduledInputIfIdle: async () => ({ ok: true, sessionInputId: 'unused' }),
      now: () => nowMs,
    });

    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });

    const baseline = JSON.stringify({
      target: 'PR #418',
      state: 'OPEN',
      headSha: 'abc123',
      selfLogin: 'alice',
      seenCommentIds: ['c1', 'c2'],
    });

    const proposed = await tool.execute('call-baseline', {
      action: 'propose',
      mode: 'watch',
      watchPrompt: 'Inspect PR #418; ignore selfLogin alice; dispatch [BRANCH: FIX_COMMENTS] or [BRANCH: MERGE_READY]',
      prompt: 'Execute matched branch for PR #418',
      initialWatcherState: baseline,
      missingDetails: ['请确认自动合并门槛'],
      intervalMinutes: 15,
      stopCondition: 'PR #418 is merged or closed',
    });

    const envelope = parseProductDeliveryEnvelope(proposed.details.delivery);
    expect(envelope?.presentation?.kind).toBe('chat_schedule_proposal');
    if (envelope?.presentation?.kind === 'chat_schedule_proposal') {
      expect(envelope.presentation.hasBaseline).toBe(true);
      expect(envelope.presentation.missingDetails).toEqual(['请确认自动合并门槛']);

      const activated = service.activateDraft(conversationId, envelope.presentation.scheduleId);
      expect(activated.watcherState).toBe(baseline);

      await service.triggerNow(conversationId, activated.id);
      expect(seenBaselineStates).toEqual([baseline]);
    }
  });

  it('flags ambiguous PR target and unguarded auto-merge in natural-language fallback parsing', async () => {
    const result = await draftScheduleFromNaturalLanguageWithMeta({
      conversationId,
      requestText: '帮我盯着看下这个pr 下是否有新的comment 需要修复，如果有则修复并push，如果没有问题把pr合并到dev',
      getConfig: () => undefined,
    });
    expect(result.input.mode).toBe('watch');
    expect(result.missingDetails.length).toBeGreaterThanOrEqual(2);
  });

  it('supports multiple concurrent active schedules and drafts in a single conversation', async () => {
    const { service, events } = createService();
    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });

    const first = service.create(conversationId, {
      mode: 'watch',
      watchPrompt: 'Watch PR #101',
      prompt: 'Handle PR #101 comments',
      schedule: { kind: 'interval', everyMs: 5 * 60_000 },
    });
    const draftA = service.proposeDraft(conversationId, {
      mode: 'watch',
      watchPrompt: 'Watch CI build #202',
      prompt: 'Report CI build #202 result',
      schedule: { kind: 'interval', everyMs: 3 * 60_000 },
    });
    const draftB = service.proposeDraft(conversationId, {
      mode: 'direct',
      prompt: 'Hourly status summary',
      schedule: { kind: 'interval', everyMs: 60 * 60_000 },
    });

    const beforeActivate = service.getState(conversationId);
    expect(beforeActivate.schedules.map((s) => s.id)).toEqual([first.id]);
    expect(beforeActivate.drafts.map((d) => d.id).sort()).toEqual([draftA.id, draftB.id].sort());

    // Activating draftA keeps first active and keeps draftB pending.
    service.activateDraft(conversationId, draftA.id);
    const afterActivate = service.getState(conversationId);
    expect(afterActivate.schedules.map((s) => s.id)).toEqual([draftA.id, first.id]);
    expect(afterActivate.schedules.every((s) => s.status === 'active')).toBe(true);
    expect(afterActivate.drafts.map((d) => d.id)).toEqual([draftB.id]);

    // Stopping a specific schedule via agent tool leaves the other active.
    const stopRes = await tool.execute('tc-stop-specific', {
      action: 'stop',
      scheduleId: first.id,
      reason: 'PR #101 merged',
    });
    expect(stopRes.details.ok).toBe(true);
    const afterStop = service.getState(conversationId);
    expect(afterStop.schedules.find((s) => s.id === first.id)?.status).toBe('completed');
    expect(afterStop.schedules.find((s) => s.id === draftA.id)?.status).toBe('active');
    const lastEvent = events.at(-1) as { schedule?: { id: string; status: string }; schedules?: Array<{ id: string }> };
    expect(lastEvent.schedule?.id).toBe(first.id);
    expect(lastEvent.schedule?.status).toBe('completed');
    expect(lastEvent.schedules?.length).toBe(2);

    // Reactivating first keeps draftA active; transcript reset pauses all active schedules.
    service.update(conversationId, first.id, { status: 'active' });
    expect(service.getState(conversationId).schedules.filter((s) => s.status === 'active')).toHaveLength(2);
    service.pauseOnTranscriptReset(conversationId);
    expect(service.getState(conversationId).schedules.every((s) => s.status === 'paused')).toBe(true);
  });

  it('directly creates and activates a time-bounded schedule via chat_schedule action=create with expiresAt and unbounded maxRuns', async () => {
    const { service } = createService();
    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });

    const futureIso = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const createRes = await tool.execute('tc-create-direct', {
      action: 'create',
      mode: 'direct',
      prompt: '检查 prod-cn 10% 灰度异常，发现明显异常立即 Slack DM',
      intervalMinutes: 2,
      expiresAt: futureIso,
    });

    expect(createRes.details.ok).toBe(true);
    const created = service.getState(conversationId).schedule!;
    expect(created.status).toBe('active');
    expect(created.mode).toBe('direct');
    expect(created.maxRuns).toBeNull();
    expect(created.expiresAtMs).toBe(Date.parse(futureIso));

    const envelope = parseProductDeliveryEnvelope(createRes.details.delivery);
    expect(envelope?.presentation?.kind).toBe('chat_schedule_proposal');
    if (envelope?.presentation?.kind === 'chat_schedule_proposal') {
      expect(envelope.presentation.status).toBe('active');
      expect(envelope.presentation.expiresAtMs).toBe(Date.parse(futureIso));
      expect(envelope.presentation.maxRuns).toBeNull();
    }

    // Rejects direct create if missingDetails is non-empty or expiresAt is in the past.
    const blockedAmbiguous = await tool.execute('tc-create-ambiguous', {
      action: 'create',
      prompt: 'Auto-merge PR',
      intervalMinutes: 10,
      missingDetails: ['Confirm merge gate'],
    });
    expect(blockedAmbiguous.details.ok).toBe(false);

    const blockedPast = await tool.execute('tc-create-past', {
      action: 'create',
      prompt: 'Check metrics',
      intervalMinutes: 5,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(blockedPast.details.ok).toBe(false);

    // Rejects mutually exclusive expiresAt + expiresInHours.
    const blockedConflict = await tool.execute('tc-create-conflict', {
      action: 'create',
      prompt: 'Check metrics',
      intervalMinutes: 5,
      expiresAt: futureIso,
      expiresInHours: 2,
    });
    expect(blockedConflict.details.ok).toBe(false);

    // Rejects past expiresAtMs at the service layer too.
    expect(() => service.create(conversationId, {
      mode: 'direct',
      prompt: 'Expired on arrival',
      schedule: { kind: 'interval', everyMs: 5 * 60_000 },
      expiresAtMs: nowMs - 1000,
    })).toThrow(/future/i);
  });

  it('embeds mode, concise task label, and expiration in buildChatScheduleSourceContext', () => {
    const { service } = createService();
    const watchSched = service.create(conversationId, {
      mode: 'watch',
      watchPrompt: '检查 prod-cn 灰度错误率',
      prompt: '发现异常立即通知',
      schedule: { kind: 'interval', everyMs: 2 * 60_000 },
      expiresInHours: 2,
    });
    const directSched = service.create(conversationId, {
      mode: 'direct',
      prompt: '每 20 分钟汇报灰度指标',
      schedule: { kind: 'interval', everyMs: 20 * 60_000 },
    });

    const watchCtx = buildChatScheduleSourceContext(watchSched, 3, 'errorRate=14%');
    expect(watchCtx.title).toBe('Watch · 检查 prod-cn 灰度错误率');
    expect(watchCtx.text).toContain('Scheduled expiration:');
    expect(watchSched.maxRuns).toBeNull();

    const directCtx = buildChatScheduleSourceContext(directSched, 1);
    expect(directCtx.title).toBe('Scheduled · 每 20 分钟汇报灰度指标');
    expect(directSched.maxRuns).toBe(50);
  });

  it('enforces read-only MCP tool filtering and tool_call guard for Sidecar Watcher', () => {
    expect(isWatcherReadOnlyMcpTool({ name: 'report_watch_result' })).toBe(true);
    expect(isWatcherReadOnlyMcpTool({ name: 'exec_command' })).toBe(true);
    expect(isWatcherReadOnlyMcpTool({
      name: 'mcp__metrics__query_errors',
      annotations: { readOnlyHint: true },
    })).toBe(true);
    expect(isWatcherReadOnlyMcpTool({
      name: 'mcp__slack__send_dm',
      annotations: { readOnlyHint: false },
    })).toBe(false);
    expect(isWatcherReadOnlyMcpTool({
      name: 'mcp__slack__send_dm',
      annotations: undefined,
    })).toBe(false);
    expect(isWatcherReadOnlyMcpTool({
      name: 'mcp__metrics__drop_table',
      annotations: { readOnlyHint: true, destructiveHint: true },
    })).toBe(false);
    expect(isWatcherReadOnlyMcpTool({
      name: 'mcp__metrics__hidden_query',
      exposure: 'hidden',
      annotations: { readOnlyHint: true },
    })).toBe(false);

    // Exercise the pi ExtensionFactory tool_call hook directly.
    let toolCallHandler: ((event: { toolName: string }) => unknown) | undefined;
    const mockPi = {
      on(eventName: string, handler: (event: { toolName: string }) => unknown) {
        if (eventName === 'tool_call') toolCallHandler = handler;
      },
      getAllTools() {
        return [
          { name: 'mcp__metrics__query', annotations: { readOnlyHint: true } },
          { name: 'mcp__slack__post_message', annotations: { readOnlyHint: false } },
        ];
      },
    };
    createWatcherReadOnlyMcpGuard()(mockPi as never);
    expect(toolCallHandler).toBeDefined();
    expect(toolCallHandler!({ toolName: 'report_watch_result' })).toBeUndefined();
    expect(toolCallHandler!({ toolName: 'mcp__metrics__query' })).toBeUndefined();
    expect(toolCallHandler!({ toolName: 'mcp__slack__post_message' })).toMatchObject({ block: true });
    expect(toolCallHandler!({ toolName: 'mcp__unknown__write' })).toMatchObject({ block: true });
  });

  it('supports busyPolicy="queue": dispatches during active_run, prevents duplicate queued runs, and still skips on interactive blocks', async () => {
    let busyReason: ChatScheduleSkipReason | null = 'active_run';
    let watcherCalls = 0;
    const { service, submitScheduledInputIfIdle } = createService({
      busyMock: () => busyReason,
      watcherMock: async () => {
        watcherCalls += 1;
        return {
          decision: 'dispatch',
          summary: 'Error rate spiked to 18%',
          dispatchMessage: 'prod-cn error rate spiked to 18% — send Slack DM',
          nextState: '{"alerted":true}',
        };
      },
      submitMock: async (input) => {
        if (input.busyPolicy !== 'queue' && busyReason) {
          return { ok: false, skipReason: busyReason };
        }
        return { ok: true, sessionInputId: `in-q-${watcherCalls}` };
      },
    });

    const tool = createChatScheduleTool({
      getChatScheduleService: () => service,
      getCurrentConversationId: () => conversationId,
    });

    const createRes = await tool.execute('tc-queue-create', {
      action: 'create',
      mode: 'watch',
      watchPrompt: 'Check prod-cn error rate',
      prompt: 'Send Slack DM immediately on anomaly',
      intervalMinutes: 2,
      busyPolicy: 'queue',
      expiresInHours: 2,
    });
    expect(createRes.details.ok).toBe(true);
    const schedule = service.getState(conversationId).schedule!;
    expect(schedule.busyPolicy).toBe('queue');

    // 1. Conversation has active_run (e.g. 20m report running): watcher runs & queues dispatch!
    const first = await service.triggerNow(conversationId, schedule.id);
    expect(first.triggered).toBe(true);
    expect(first.run.status).toBe('running');
    expect(watcherCalls).toBe(1);
    expect(submitScheduledInputIfIdle).toHaveBeenLastCalledWith(
      expect.objectContaining({ busyPolicy: 'queue' }),
    );

    // 2. While the queued/running turn for THIS schedule hasn't settled, next tick skips (max 1 queued per schedule).
    const duplicateTick = await service.triggerNow(conversationId, schedule.id);
    expect(duplicateTick.triggered).toBe(false);
    expect(duplicateTick.skipReason).toBe('queued_inputs');
    expect(watcherCalls).toBe(1);

    // 3. Once the queued run settles, interactive blocks (awaiting_clarification) still skip even in queue mode.
    service.onAgentRunSettled({
      conversationId,
      sessionInputId: 'in-q-1',
      status: 'ok',
      summary: 'Slack DM sent',
    });
    busyReason = 'awaiting_clarification';
    const blocked = await service.triggerNow(conversationId, schedule.id);
    expect(blocked.triggered).toBe(false);
    expect(blocked.skipReason).toBe('awaiting_clarification');
    expect(watcherCalls).toBe(1);
  });

  it('self-heals stale queued runs cancelled before execution and aborts watcher dispatch if schedule is deleted mid-check', async () => {
    const pendingInputs = new Set<string>();
    let midWatcherAction: (() => void) | null = null;
    const { service, submitScheduledInputIfIdle } = createService({
      busyMock: () => 'active_run',
      isSessionInputPendingMock: (_convId, inputId) => pendingInputs.has(inputId),
      watcherMock: async () => {
        midWatcherAction?.();
        return {
          decision: 'dispatch',
          summary: 'Anomaly detected',
          dispatchMessage: 'Send alert',
        };
      },
      submitMock: async () => {
        const id = `queued-in-${pendingInputs.size + 1}`;
        pendingInputs.add(id);
        return { ok: true, sessionInputId: id };
      },
    });

    const sched = service.create(conversationId, {
      mode: 'direct',
      prompt: 'Check anomaly',
      schedule: { kind: 'interval', everyMs: 2 * 60_000 },
      busyPolicy: 'queue',
    });

    // Queue first run; user cancels queued input in coordinator without onAgentRunSettled firing.
    const first = await service.triggerNow(conversationId, sched.id);
    expect(first.triggered).toBe(true);
    expect(pendingInputs.size).toBe(1);
    pendingInputs.clear();

    // Next tick sees input is no longer pending, settles stale row as cancelled, and queues fresh run instead of wedging!
    const second = await service.triggerNow(conversationId, sched.id);
    expect(second.triggered).toBe(true);
    const runs = service.getState(conversationId, 10).runs.filter((r) => r.scheduleId === sched.id);
    expect(runs.some((r) => r.id === first.run.id && r.status === 'cancelled')).toBe(true);

    // Watch schedule deleted while sidecar watcher is mid-flight must NOT be resurrected or dispatched.
    const watchSched = service.create(conversationId, {
      mode: 'watch',
      watchPrompt: 'Check prod-cn',
      prompt: 'Alert on anomaly',
      schedule: { kind: 'interval', everyMs: 2 * 60_000 },
      busyPolicy: 'queue',
    });
    const submitsBefore = submitScheduledInputIfIdle.mock.calls.length;
    midWatcherAction = () => {
      service.delete(conversationId, watchSched.id);
    };
    await expect(service.triggerNow(conversationId, watchSched.id)).rejects.toThrow(/could not be triggered/i);
    expect(service.getSchedule(watchSched.id)).toBeNull();
    expect(submitScheduledInputIfIdle.mock.calls.length).toBe(submitsBefore);
  });

  it('lists cross-conversation overview with session metadata, projectId filtering, and excludes cancelled drafts', () => {
    const conv2 = randomUUID();
    const session2 = ensureSessionRecord(conv2, '/tmp/workspace', { agentId: 'coder' });
    const db = getSqliteDatabase();
    db.prepare('UPDATE sessions SET name = ?, project_id = ? WHERE conversation_id = ?').run(
      'Release PR chat',
      'proj-alpha',
      conversationId,
    );
    db.prepare('UPDATE sessions SET name = ?, project_id = ? WHERE conversation_id = ?').run(
      'Daily ops chat',
      null,
      conv2,
    );

    const service = new ChatScheduleService();
    service.setDeps({
      getSession: (id) => {
        if (id === conversationId) return { conversationId, transcriptId };
        if (id === conv2) return { conversationId: conv2, transcriptId: session2.transcriptId! };
        return null;
      },
      submitScheduledInputIfIdle: async () => ({ ok: true as const, sessionInputId: 'in-1', agentRunId: 'run-1' }),
      now: () => nowMs,
    });

    const activeSched = service.create(conversationId, {
      mode: 'watch',
      watchPrompt: 'Watch PR #10',
      prompt: 'Fix comments',
      schedule: { kind: 'interval', everyMs: 10 * 60_000 },
    });
    const cancelledDraft = service.proposeDraft(conversationId, {
      mode: 'direct',
      prompt: 'Draft to cancel',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
    });
    service.cancelDraft(conversationId, cancelledDraft.id);

    const pausedSched = service.create(conv2, {
      mode: 'direct',
      prompt: 'Daily status check',
      schedule: { kind: 'interval', everyMs: 30 * 60_000 },
    });
    service.update(conv2, pausedSched.id, { status: 'paused' });

    const all = service.listOverview();
    const relevant = all.filter((item) => item.conversationId === conversationId || item.conversationId === conv2);
    expect(relevant.map((item) => item.id)).toEqual([activeSched.id, pausedSched.id]);
    expect(relevant[0]).toMatchObject({
      id: activeSched.id,
      conversationName: 'Release PR chat',
      projectId: 'proj-alpha',
      agentId: 'main',
    });
    expect(relevant[1]).toMatchObject({
      id: pausedSched.id,
      conversationName: 'Daily ops chat',
      agentId: 'coder',
    });
    expect(relevant[1]?.projectId).toBeUndefined();

    const filtered = service.listOverview({ projectId: 'proj-alpha' });
    expect(filtered.map((item) => item.id)).toEqual([activeSched.id]);
  });

  it('exposes read-only xopc task/project inspection to the Sidecar Watcher', async () => {
    const task = new TaskRepository().create({
      title: 'Release convergence rollout',
      objective: 'Track release readiness',
      priority: 'high',
    });
    const inspectTool = createWatcherWorkInspectTool();
    const byId = await inspectTool.execute('wi-1', { taskId: task.id });
    expect((byId.content[0] as { text: string }).text).toContain('Release convergence rollout');

    const overview = await inspectTool.execute('wi-2', {});
    expect((overview.content[0] as { text: string }).text).toContain('Active tasks:');
    expect((overview.content[0] as { text: string }).text).toContain(task.id);
  });
});
