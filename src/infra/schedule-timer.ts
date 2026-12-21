import { timerDelayUntil } from '../automations/domain/schedule.js';

type TimerHandle = ReturnType<typeof setTimeout> & { unref?: () => void };

export interface ScheduleTimerLoopOptions {
  /** Return the earliest upcoming due timestamp in ms, or null/undefined if nothing is scheduled. */
  getNextRunAtMs: () => number | null | undefined;
  /** Execute due work for the current tick. */
  onTick: () => Promise<void>;
  /** Optional clock override (for deterministic tests). */
  now?: () => number;
  /** Optional error handler when onTick rejects. */
  onError?: (err: unknown) => void;
}

/**
 * Shared single-shot re-arming timer loop used by AutomationService and ChatScheduleService.
 * Guarantees non-overlapping ticks, unref'd timers, and clean re-arming after mutations.
 */
export class ScheduleTimerLoop {
  private timer: TimerHandle | null = null;
  private stopped = true;
  private ticking = false;

  constructor(private readonly opts: ScheduleTimerLoopOptions) {}

  start(): void {
    this.stopped = false;
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  isStopped(): boolean {
    return this.stopped;
  }

  arm(): void {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const nextRunAtMs = this.opts.getNextRunAtMs();
    if (nextRunAtMs == null) return;
    const delay = timerDelayUntil(nextRunAtMs, this.opts.now?.() ?? Date.now());
    this.timer = setTimeout(() => {
      void this.tick();
    }, delay) as TimerHandle;
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    if (this.ticking) {
      this.arm();
      return;
    }
    this.ticking = true;
    try {
      await this.opts.onTick();
    } catch (err) {
      this.opts.onError?.(err);
    } finally {
      this.ticking = false;
      this.arm();
    }
  }
}
