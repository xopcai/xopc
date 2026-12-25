import { afterEach, describe, expect, it, vi } from 'vitest';

import { LeaseHeartbeatRegistry } from '../lease-heartbeat.js';

describe('LeaseHeartbeatRegistry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('invokes heartbeat periodically and stops automatically when callback returns false', () => {
    vi.useFakeTimers();
    const registry = new LeaseHeartbeatRegistry();
    let count = 0;

    registry.start('run-1', 1_000, () => {
      count += 1;
      return count < 2;
    });
    expect(registry.size).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(count).toBe(1);
    expect(registry.size).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(count).toBe(2);
    expect(registry.size).toBe(0);

    vi.advanceTimersByTime(5_000);
    expect(count).toBe(2);
  });

  it('replaces existing timer for same key and clears all on stopAll', () => {
    vi.useFakeTimers();
    const registry = new LeaseHeartbeatRegistry();
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();

    registry.start('a', 500, first);
    registry.start('a', 500, second);
    registry.start('b', 500, third);
    expect(registry.size).toBe(2);

    vi.advanceTimersByTime(500);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).toHaveBeenCalledTimes(1);

    registry.stopAll();
    expect(registry.size).toBe(0);

    vi.advanceTimersByTime(2_000);
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).toHaveBeenCalledTimes(1);
  });
});
