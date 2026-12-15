import { describe, expect, it, vi } from 'vitest';

import { OvernightKeepAliveManager } from '../overnight-keep-alive.js';

describe('OvernightKeepAliveManager', () => {
  it('reference-counts macOS caffeinate across concurrent overnight runs and releases when empty', () => {
    const kill = vi.fn();
    const unref = vi.fn();
    const on = vi.fn();
    const spawnProcess = vi.fn(() => ({ kill, unref, on }));

    const manager = new OvernightKeepAliveManager({
      platform: 'darwin',
      pid: 4242,
      disabled: false,
      spawnProcess,
    });

    manager.acquire('run-1');
    manager.acquire('run-1'); // idempotent
    manager.acquire('run-2');
    expect(manager.activeCount()).toBe(2);
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    expect(spawnProcess).toHaveBeenCalledWith('caffeinate', ['-i', '-w', '4242']);
    expect(unref).toHaveBeenCalledTimes(1);

    manager.release('run-1');
    expect(manager.activeCount()).toBe(1);
    expect(kill).not.toHaveBeenCalled();

    manager.release('run-2');
    expect(manager.activeCount()).toBe(0);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('prefers registered host sleep blocker (e.g. Electron powerSaveBlocker) over caffeinate', () => {
    const spawnProcess = vi.fn();
    const start = vi.fn(() => 99);
    const stop = vi.fn();

    const manager = new OvernightKeepAliveManager({
      platform: 'darwin',
      disabled: false,
      spawnProcess,
      hostBlocker: { start, stop },
    });

    manager.acquire('run-a');
    expect(start).toHaveBeenCalledTimes(1);
    expect(spawnProcess).not.toHaveBeenCalled();

    manager.releaseAll();
    expect(stop).toHaveBeenCalledWith(99);
    expect(manager.activeCount()).toBe(0);
  });
});
