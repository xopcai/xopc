import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import {
  createRecurringTask,
  createTaskTrigger,
  endRecurringTask,
  getRecurringTask,
  listTaskTriggers,
  reopenRecurringTask,
} from '../recurring-task-repository.js';
import { getProactivitySettings, patchProactivitySettings } from '../proactivity/settings.js';
import { buildProactiveStatusView, formatStatusViewForPrompt } from '../status-view.js';
import {
  dispatchDelegatedTrackedEventMatches,
  TaskTriggerRunner,
} from '../task-trigger-runner.js';

describe('Phase 2.5 TaskTriggerRunner, event split, and StatusView prompt formatting', () => {
  let stateDir: string;
  const ownerId = 'local-owner';

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-trigger-runner-'));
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

  it('fires due triggers, consumes repeat=false triggers, and respects sleep-wake and reopen cutoffs', async () => {
    let now = Date.parse('2026-12-29T10:00:00+08:00');
    const matter = createRecurringTask({ ownerId, title: 'Monitor deploy', delegated: true, now });
    const onceTrig = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'schedule',
      repeat: false,
      schedule: { kind: 'interval', everyMs: 10 * 60_000 },
      now,
    });
    const recurringTrig = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'schedule',
      repeat: true,
      schedule: { kind: 'interval', everyMs: 15 * 60_000 },
      now,
    });

    const firedIds: string[] = [];
    const runner = new TaskTriggerRunner({
      now: () => now,
      onTriggerFired: ({ trigger }) => {
        firedIds.push(trigger.triggerId);
        return { met: true };
      },
    });

    // Establish initial tick at 10:00
    await runner.runDueTriggers();
    expect(firedIds).toEqual([]);

    // Advance 10m -> onceTrig fires and is marked consumed
    now += 10 * 60_000;
    const r1 = await runner.runDueTriggers();
    expect(r1.fired).toBe(1);
    expect(firedIds).toEqual([onceTrig.triggerId]);
    expect(listTaskTriggers(matter.taskId).find(t => t.triggerId === onceTrig.triggerId)?.consumed).toBe(true);

    // Simulate laptop sleep: jump 2 hours past recurringTrig's 10:15 due time -> skipped as late arrival
    now += 2 * 3_600_000;
    const r2 = await runner.runDueTriggers();
    expect(r2.fired).toBe(0);
    expect(r2.skipped).toBe(1);
    expect(listTaskTriggers(matter.taskId).find(t => t.triggerId === recurringTrig.triggerId)?.nextRunAtMs).toBeGreaterThan(now);

    // End + reopen sets resume_after; force an overdue trigger timestamp <= resume_after -> skipped
    const cur = getRecurringTask(matter.taskId)!;
    endRecurringTask({ taskId: matter.taskId, reason: 'user_stopped', expectedVersion: cur.version, now });
    const ended = getRecurringTask(matter.taskId)!;
    reopenRecurringTask({ taskId: matter.taskId, expectedVersion: ended.version, actorKind: 'user', now: now + 1000 });
    getSqliteDatabase()
      .prepare('UPDATE task_triggers SET next_run_at_ms = ? WHERE trigger_id = ?')
      .run(now + 500, recurringTrig.triggerId);
    now += 2000;
    const r3 = await runner.runDueTriggers();
    expect(r3.fired).toBe(0);
    expect(r3.skipped).toBe(1);
  });

  it('skips undelegated schedule triggers during quiet hours while allowing delegated triggers', async () => {
    const now = Date.parse('2026-12-29T02:00:00+08:00'); // Inside default quiet hours
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
    });
    const delegatedMatter = createRecurringTask({ ownerId, title: 'User explicit', delegated: true, now: now - 15 * 60_000 });
    const discoveredMatter = createRecurringTask({ ownerId, title: 'System discovered', delegated: false, now: now - 15 * 60_000 });
    createTaskTrigger({ taskId: delegatedMatter.taskId, kind: 'schedule', schedule: { kind: 'interval', everyMs: 15 * 60_000 }, now: now - 15 * 60_000 });
    createTaskTrigger({ taskId: discoveredMatter.taskId, kind: 'schedule', schedule: { kind: 'interval', everyMs: 15 * 60_000 }, now: now - 15 * 60_000 });

    const firedTasks: string[] = [];
    const runner = new TaskTriggerRunner({
      now: () => now,
      onTriggerFired: ({ matter }) => {
        firedTasks.push(matter.taskId);
      },
    });
    const res = await runner.runDueTriggers();
    expect(res).toEqual({ fired: 1, skipped: 1 });
    expect(firedTasks).toEqual([delegatedMatter.taskId]);
  });

  it('splits delegated vs undelegated event matches and formats compact StatusView markdown', async () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const emptyPrompt = formatStatusViewForPrompt(buildProactiveStatusView({ ownerId, includeUndelegated: false, timezone: 'Asia/Shanghai', now }));
    expect(emptyPrompt).toBe('');

    const m1 = createRecurringTask({ ownerId, title: 'PR #101 review', delegated: true, now });
    const m2 = createRecurringTask({ ownerId, title: 'Background probe', delegated: false, now });
    const t1 = createTaskTrigger({ taskId: m1.taskId, kind: 'event', conditionText: 'CI green', sources: ['composio:github'], now });
    const t2 = createTaskTrigger({ taskId: m2.taskId, kind: 'event', conditionText: 'CI green', sources: ['composio:github'], now });

    const onWake = vi.fn();
    const res = await dispatchDelegatedTrackedEventMatches({
      event: {
        id: 'ev-1',
        type: 'connector.github.ci_passed',
        source: 'composio:github',
        schemaVersion: 1,
        occurredAtMs: now + 1000,
        ingestedAtMs: now + 1000,
        correlationId: 'c1',
        rootEventId: 'ev-1',
        chainDepth: 0,
        trust: 'connector',
        payload: {},
      },
      matches: [
        { trigger: t1, taskId: m1.taskId, delegated: true, ownerId },
        { trigger: t2, taskId: m2.taskId, delegated: false, ownerId },
      ],
      onWakeDelegatedTask: onWake,
    });
    expect(res.wokenTaskIds).toEqual([m1.taskId]);
    expect(res.deferredUndelegatedTaskIds).toEqual([m2.taskId]);
    expect(onWake).toHaveBeenCalledTimes(1);

    const prompt = formatStatusViewForPrompt(buildProactiveStatusView({ ownerId, includeUndelegated: false, timezone: 'Asia/Shanghai', now }));
    expect(prompt).toContain('## Live Status View');
    expect(prompt).toContain('PR #101 review');
    expect(prompt).not.toContain('Background probe');
  });

  it('starts/arms/stops ScheduleTimerLoop safely, re-arms on trigger creation, and handles met=false / event consumption', async () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const matter = createRecurringTask({ ownerId, title: 'Live timer test', delegated: true, now });

    const runner = new TaskTriggerRunner({
      now: () => now,
      onTriggerFired: () => ({ met: false }),
    });
    // Must not throw TypeError (previously crashed due to getNextWakeAtMs vs getNextRunAtMs mismatch)
    expect(() => runner.start()).not.toThrow();
    expect(() => runner.arm()).not.toThrow();

    // Creating a new schedule trigger triggers auto re-arm via onTaskTriggersChanged
    const onceTrig = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'schedule',
      repeat: false,
      schedule: { kind: 'interval', everyMs: 60_000 },
      now: now - 60_000,
    });
    const res = await runner.runDueTriggers();
    // met: false must NOT consume repeat=false trigger and must schedule a retry instead of nulling nextRunAtMs
    expect(res).toEqual({ fired: 0, skipped: 1 });
    const afterRetry = listTaskTriggers(matter.taskId).find(t => t.triggerId === onceTrig.triggerId);
    expect(afterRetry?.consumed).toBe(false);
    expect(afterRetry?.enabled).toBe(true);
    expect(afterRetry?.nextRunAtMs).toBe(now + 60_000);
    runner.stop();

    // Event trigger consumption: repeat=false is NOT consumed if wake returns started=false, IS consumed on started=true
    const evOnce = createTaskTrigger({
      taskId: matter.taskId,
      kind: 'event',
      repeat: false,
      conditionText: 'CI passed',
      sources: ['composio:github'],
      now,
    });
    const evObj = {
      id: 'ev-ci-1',
      type: 'connector.github.ci_passed',
      source: 'composio:github',
      schemaVersion: 1 as const,
      occurredAtMs: now + 1000,
      ingestedAtMs: now + 1000,
      correlationId: 'c-ci-1',
      rootEventId: 'ev-ci-1',
      chainDepth: 0,
      trust: 'connector' as const,
      payload: { status: 'ci passed' },
    };

    const blocked = await dispatchDelegatedTrackedEventMatches({
      event: evObj,
      matches: [{ trigger: evOnce, taskId: matter.taskId, delegated: true, ownerId }],
      onWakeDelegatedTask: () => ({ started: false }),
      now: now + 1000,
    });
    expect(blocked.wokenTaskIds).toEqual([]);
    expect(listTaskTriggers(matter.taskId).find(t => t.triggerId === evOnce.triggerId)?.consumed).toBe(false);

    const woken = await dispatchDelegatedTrackedEventMatches({
      event: evObj,
      matches: [{ trigger: evOnce, taskId: matter.taskId, delegated: true, ownerId }],
      onWakeDelegatedTask: () => ({ started: true }),
      now: now + 2000,
    });
    expect(woken.wokenTaskIds).toEqual([matter.taskId]);
    const consumedRow = listTaskTriggers(matter.taskId).find(t => t.triggerId === evOnce.triggerId);
    expect(consumedRow?.consumed).toBe(true);
    expect(consumedRow?.enabled).toBe(false);
    expect(consumedRow?.lastTriggeredAtMs).toBe(now + 2000);
  });
});
