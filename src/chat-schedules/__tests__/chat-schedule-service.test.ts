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
import { ChatScheduleService } from '../service.js';
import { draftScheduleFromNaturalLanguageWithMeta } from '../watcher-runner.js';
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
});
