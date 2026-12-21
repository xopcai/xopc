type IntervalHandle = ReturnType<typeof setInterval> & { unref?: () => void };

/**
 * Tracks active per-run lease heartbeat intervals so TaskRunDispatcher and
 * AutomationService share identical unref, self-cancel, and shutdown cleanup.
 */
export class LeaseHeartbeatRegistry {
  readonly #timers = new Map<string, IntervalHandle>();

  get size(): number {
    return this.#timers.size;
  }

  /**
   * Starts (or replaces) a periodic lease heartbeat for `key`.
   * Returning `false` from `onBeat` automatically stops and removes the timer.
   */
  start(key: string, intervalMs: number, onBeat: () => boolean | void): void {
    this.stop(key);
    const timer = setInterval(() => {
      if (onBeat() === false && this.#timers.get(key) === timer) {
        this.stop(key);
      }
    }, intervalMs) as IntervalHandle;
    timer.unref?.();
    this.#timers.set(key, timer);
  }

  stop(key: string): void {
    const timer = this.#timers.get(key);
    if (!timer) return;
    clearInterval(timer);
    this.#timers.delete(key);
  }

  stopAll(): void {
    for (const timer of this.#timers.values()) {
      clearInterval(timer);
    }
    this.#timers.clear();
  }
}
