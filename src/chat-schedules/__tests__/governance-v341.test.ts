import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAssistantOwnerId } from '../../assistant/repository.js';
import { settleDeliveredProactivePushes } from '../../proactive-hub/feedback-settlement.js';
import { stopProactiveSubject } from '../../proactive-hub/proactivity/delivery-governor.js';
import { getProactivitySettings, patchProactivitySettings } from '../../proactive-hub/proactivity/settings.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { listChatScheduleRuns, listChatSchedulesOverview, saveChatScheduleRun } from '../repository.js';
import { INFERRED_PROACTIVE_MESSAGES_NAMESPACE } from '../../proactive-hub/proactivity/delivery-governor.js';
import { localDay } from '../../proactive-hub/proactivity/settings.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { ChatScheduleService } from '../service.js';

describe('ChatScheduleService v341 proactive governance', () => {
  let stateDir: string;
  let nowMs: number;
  let conversationId: string;
  let transcriptId: string;
  const services: ChatScheduleService[] = [];

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-cs-gov-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase();
    nowMs = Date.parse('2026-12-29T02:00:00+08:00'); // Inside default quiet hours (22:00-08:00)
    conversationId = randomUUID();
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, '', conversationId);
    transcriptId = conv.transcriptId;
  });

  afterEach(() => {
    for (const s of services.splice(0)) s.stop();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  function makeService(submitMock = vi.fn(async () => ({ ok: true as const, sessionInputId: 'in-1' }))) {
    const svc = new ChatScheduleService();
    svc.setDeps({
      getSession: () => ({ conversationId, transcriptId }),
      submitScheduledInputIfIdle: submitMock,
      now: () => nowMs,
    });
    svc.initialize();
    services.push(svc);
    return { svc, submitMock };
  }

  it('skips during quiet hours when respectQuietHours=true and records governanceReason=quiet_hours', async () => {
    const ownerId = resolveAssistantOwnerId();
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
    });
    const { svc, submitMock } = makeService();
    const created = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'Check status',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      respectQuietHours: true,
    });

    nowMs += 15 * 60_000;
    await (svc as unknown as { runDueSchedules: () => Promise<void> }).runDueSchedules();

    expect(submitMock).not.toHaveBeenCalled();
    const runs = listChatScheduleRuns(created.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('skipped');
    expect(runs[0]?.governanceReason).toBe('quiet_hours');
  });

  it('skips undelegated schedules when proactivity mode=off and records governanceReason=mode_off', async () => {
    const ownerId = resolveAssistantOwnerId();
    nowMs = Date.parse('2026-12-29T10:00:00+08:00'); // Outside quiet hours
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'off',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
    });
    const { svc, submitMock } = makeService();
    const created = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'Background watch',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      delegated: false,
    });

    nowMs += 15 * 60_000;
    await (svc as unknown as { runDueSchedules: () => Promise<void> }).runDueSchedules();

    expect(submitMock).not.toHaveBeenCalled();
    const runs = listChatScheduleRuns(created.id);
    expect(runs[0]?.governanceReason).toBe('mode_off');
  });

  it('skips stopped subjects on normal due ticks and skips late arrivals after sleep gaps', async () => {
    const ownerId = resolveAssistantOwnerId();
    nowMs = Date.parse('2026-12-29T10:00:00+08:00');
    const { svc, submitMock } = makeService();
    const s1 = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'Stopped watch',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
    });
    stopProactiveSubject(ownerId, `chat_schedule:${s1.id}`, 'user muted', nowMs);

    // Normal on-time tick: should hit subject_stopped
    nowMs += 15 * 60_000;
    await (svc as unknown as { runDueSchedules: () => Promise<void> }).runDueSchedules();
    expect(submitMock).not.toHaveBeenCalled();
    expect(listChatScheduleRuns(s1.id)[0]?.governanceReason).toBe('subject_stopped');

    const s2 = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'Sleep-wake watch',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
    });

    // Simulate laptop sleep: jump 2 hours past the 10:30 due time
    nowMs += 2 * 3_600_000;
    await (svc as unknown as { runDueSchedules: () => Promise<void> }).runDueSchedules();

    expect(submitMock).not.toHaveBeenCalled();
    expect(listChatScheduleRuns(s2.id)[0]?.governanceReason).toBe('late_arrival_skip');
  });

  it('settles 24h+ dispatched chat_schedule_runs into deep_chat vs ignore', () => {
    const ownerId = resolveAssistantOwnerId();
    const { svc } = makeService();
    const schedule = svc.create(conversationId, {
      mode: 'watch',
      prompt: 'Watch PR',
      watchPrompt: 'Check PR',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
    });
    const triggeredAt = Date.now() - 3_600_000;
    saveChatScheduleRun({
      id: 'csr_settle_1',
      scheduleId: schedule.id,
      conversationId,
      roundNumber: 1,
      status: 'succeeded',
      decision: 'dispatch',
      stoppedSchedule: false,
      triggeredAtMs: triggeredAt,
      finishedAtMs: triggeredAt + 1000,
    });
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: 'Thanks, looking at it now',
      timestamp: Date.now(),
    });

    const settled = settleDeliveredProactivePushes(ownerId, triggeredAt + 30 * 3_600_000);
    const match = settled.find(r => r.itemId === 'chat_schedule_run:csr_settle_1');
    expect(match?.source).toBe('chat_schedule');
    expect(match?.outcome).toBe('deep_chat');
  });

  it('hides undelegated schedules from listChatSchedulesOverview & getState and enforces quota_exhausted', async () => {
    const ownerId = resolveAssistantOwnerId();
    nowMs = Date.parse('2026-12-29T10:00:00+08:00');
    const settings = patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
      dailyMessages: 1,
    });
    const { svc, submitMock } = makeService();
    const delegated = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'User watch',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      delegated: true,
      respectQuietHours: true,
    });
    const undelegated = svc.create(conversationId, {
      mode: 'direct',
      prompt: 'Hidden system watch',
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      delegated: false,
    });

    // Overview and getState exclude delegated=0 and accurately project governance columns
    const overview = listChatSchedulesOverview();
    expect(overview.map(s => s.id)).toEqual([delegated.id]);
    expect(overview[0]?.delegated).toBe(true);
    expect(overview[0]?.respectQuietHours).toBe(true);
    expect(svc.getState(conversationId).schedules.map(s => s.id)).toEqual([delegated.id]);

    // Exhaust inferred daily quota -> undelegated schedule skips with quota_exhausted
    new DurableState<number>(INFERRED_PROACTIVE_MESSAGES_NAMESPACE, ownerId)
      .set(localDay(nowMs, settings.timezone), 1);

    nowMs += 15 * 60_000;
    await (svc as unknown as { runDueSchedules: () => Promise<void> }).runDueSchedules();

    // Delegated ran, undelegated skipped with quota_exhausted
    expect(submitMock).toHaveBeenCalledTimes(1);
    const undelegatedRuns = listChatScheduleRuns(undelegated.id);
    expect(undelegatedRuns[0]?.status).toBe('skipped');
    expect(undelegatedRuns[0]?.governanceReason).toBe('quota_exhausted');
  });
});
