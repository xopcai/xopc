import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import { computeNextScheduleRunAtMs } from '../infra/schedule-rule.js';
import { ScheduleTimerLoop } from '../infra/schedule-timer.js';
import { createLogger } from '../utils/logger.js';
import {
  advanceTaskTriggerSchedule,
  expireDueTrackedTasks,
  getNextDueScheduleTaskTriggerAtMs,
  listDueScheduleTaskTriggers,
  markTaskTriggerConsumed,
  onTaskTriggersChanged,
  recordTaskTriggerEventFired,
  recordTaskTriggerFailure,
  type TrackedMatterRecord,
  type TaskTriggerRecord,
} from './recurring-task-repository.js';
import { isProactiveSubjectStopped } from './proactivity/delivery-governor.js';
import { getProactivitySettings, isQuiet } from './proactivity/settings.js';
import { isScheduledTickTooLate, LATE_ARRIVAL_SKIP_MS } from './time-guards.js';

const log = createLogger('TaskTriggerRunner');

export interface TaskTriggerRunnerDeps {
  onTriggerFired: (input: {
    trigger: TaskTriggerRecord;
    matter: TrackedMatterRecord;
    now: number;
  }) => Promise<{ met?: boolean } | void> | { met?: boolean } | void;
  now?: () => number;
}

export interface RecurringEventMatchItem {
  trigger: TaskTriggerRecord;
  taskId: string;
  delegated: boolean;
  ownerId: string;
}

/**
 * Routing rule for delegated vs. undelegated tracked event matches:
 * - Delegated Tracked matches wake the task directly (user explicitly owns it).
 * - Undelegated matches do NOT wake directly here; the same signal enters ProactiveHub
 *   Decision so there is never a double-dispatch.
 */
export async function dispatchDelegatedTrackedEventMatches(input: {
  event: AutomationEventEnvelope;
  matches: readonly RecurringEventMatchItem[];
  onWakeDelegatedTask: (
    match: RecurringEventMatchItem,
    event: AutomationEventEnvelope,
  ) => Promise<{ started?: boolean } | void> | { started?: boolean } | void;
  now?: number;
}): Promise<{ wokenTaskIds: string[]; deferredUndelegatedTaskIds: string[] }> {
  const wokenTaskIds: string[] = [];
  const deferredUndelegatedTaskIds: string[] = [];
  const seenTaskIds = new Set<string>();
  const now = input.now ?? Date.now();

  for (const match of input.matches) {
    if (seenTaskIds.has(match.taskId)) continue;
    seenTaskIds.add(match.taskId);
    if (!match.delegated) {
      deferredUndelegatedTaskIds.push(match.taskId);
      continue;
    }
    try {
      const outcome = await input.onWakeDelegatedTask(match, input.event);
      if (outcome && outcome.started === false) continue;
      recordTaskTriggerEventFired(match.trigger.triggerId, match.trigger.repeat, now);
      wokenTaskIds.push(match.taskId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn({ err, taskId: match.taskId, triggerId: match.trigger.triggerId }, `Failed to wake delegated Recurring task: ${errorMessage}`);
    }
  }

  return { wokenTaskIds, deferredUndelegatedTaskIds };
}

/**
 * Drives scheduled `task_triggers` for Recurring Tasks with:
 * - 5-minute sleep-wake late-arrival skip (`isScheduledTickTooLate`)
 * - `resume_after` reopen cutoff (skips overdue ticks from before user reopen)
 * - Quiet-hours / mode_off / subject_stopped governance for undelegated tasks
 * - 0-LLM due Tracked expiry sweep before firing triggers.
 */
export class TaskTriggerRunner {
  private readonly inflight = new Set<string>();
  private lastTickAtMs?: number;
  private readonly timer: ScheduleTimerLoop;
  private unsubscribeTriggerChanges: (() => void) | null = null;

  constructor(private readonly deps: TaskTriggerRunnerDeps) {
    this.timer = new ScheduleTimerLoop({
      now: () => this.now(),
      getNextRunAtMs: () => getNextDueScheduleTaskTriggerAtMs(),
      onTick: async () => {
        await this.runDueTriggers();
      },
      onError: (err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.error({ err, phase: 'task_trigger_tick' }, `Task trigger timer tick failed: ${em}`);
      },
    });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  start(): void {
    this.lastTickAtMs = this.now();
    this.unsubscribeTriggerChanges?.();
    this.unsubscribeTriggerChanges = onTaskTriggersChanged(() => {
      this.timer.arm();
    });
    this.timer.start();
  }

  stop(): void {
    this.unsubscribeTriggerChanges?.();
    this.unsubscribeTriggerChanges = null;
    this.timer.stop();
  }

  arm(): void {
    this.timer.arm();
  }

  async runDueTriggers(): Promise<{ fired: number; skipped: number }> {
    const now = this.now();
    const wokeFromSleep = this.lastTickAtMs !== undefined && now - this.lastTickAtMs > LATE_ARRIVAL_SKIP_MS;
    this.lastTickAtMs = now;

    // Zero-LLM expiry sweep before running any scheduled triggers.
    expireDueTrackedTasks(now);

    const due = listDueScheduleTaskTriggers(now, 25);
    let fired = 0;
    let skipped = 0;

    for (const { trigger, matter } of due) {
      if (this.inflight.has(trigger.triggerId)) continue;
      this.inflight.add(trigger.triggerId);
      try {
        const nextRunAtMs = trigger.repeat && trigger.schedule
          ? (computeNextScheduleRunAtMs(trigger.schedule, now) ?? null)
          : null;

        // Skip triggers scheduled before a user reopen cutoff.
        if (matter.resumeAfter != null && trigger.nextRunAtMs != null && trigger.nextRunAtMs <= matter.resumeAfter) {
          advanceTaskTriggerSchedule(trigger.triggerId, nextRunAtMs, null, now);
          skipped += 1;
          continue;
        }

        // Sleep-wake late-arrival skip (>5m overdue after process sleep gap).
        if (wokeFromSleep && trigger.nextRunAtMs != null && isScheduledTickTooLate(trigger.nextRunAtMs, now)) {
          advanceTaskTriggerSchedule(trigger.triggerId, nextRunAtMs, null, now);
          skipped += 1;
          continue;
        }

        // Subject-stop and undelegated quiet-hours / mode_off governance.
        if (isProactiveSubjectStopped(matter.ownerId, `task:${matter.taskId}`)) {
          advanceTaskTriggerSchedule(trigger.triggerId, nextRunAtMs, null, now);
          skipped += 1;
          continue;
        }
        if (!matter.delegated) {
          const settings = getProactivitySettings(matter.ownerId);
          if (settings.mode === 'off' || isQuiet(now, settings)) {
            advanceTaskTriggerSchedule(trigger.triggerId, nextRunAtMs, null, now);
            skipped += 1;
            continue;
          }
        }

        const result = await this.deps.onTriggerFired({ trigger, matter, now });
        if (result?.met === false) {
          const retryNext = trigger.repeat ? nextRunAtMs : now + 60_000;
          advanceTaskTriggerSchedule(trigger.triggerId, retryNext, null, now);
          skipped += 1;
        } else if (!trigger.repeat) {
          markTaskTriggerConsumed(trigger.triggerId, now);
          fired += 1;
        } else {
          advanceTaskTriggerSchedule(trigger.triggerId, nextRunAtMs, now, now);
          fired += 1;
        }
      } catch (err) {
        const fallbackNext = trigger.schedule
          ? (computeNextScheduleRunAtMs(trigger.schedule, now) ?? null)
          : null;
        recordTaskTriggerFailure(trigger.triggerId, fallbackNext, 5, now);
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, triggerId: trigger.triggerId, taskId: matter.taskId }, `Task trigger run failed: ${em}`);
      } finally {
        this.inflight.delete(trigger.triggerId);
      }
    }

    this.timer.arm();
    return { fired, skipped };
  }
}
