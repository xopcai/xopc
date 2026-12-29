// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ensureDesktopWindowBoundsLockstep,
  waitForPaintedFrames,
} from '@/lib/electron-window-lockstep';

describe('electron-window-lockstep', () => {
  const originalElectronApi = window.electronAPI;

  afterEach(() => {
    window.electronAPI = originalElectronApi;
    vi.restoreAllMocks();
  });

  it('waits two painted animation frames before invoking windowResize.ensureBounds', () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const ensureBounds = vi.fn().mockResolvedValue({ ok: true, resized: true });
    window.electronAPI = {
      platform: 'darwin',
      file: {} as NonNullable<typeof window.electronAPI>['file'],
      windowResize: { ensureBounds },
    };

    ensureDesktopWindowBoundsLockstep({ minWidth: 1420 });
    expect(ensureBounds).not.toHaveBeenCalled();
    expect(callbacks).toHaveLength(1);

    // First frame commits layout -> still waiting for second painted frame.
    callbacks[0](16);
    expect(ensureBounds).not.toHaveBeenCalled();
    expect(callbacks).toHaveLength(2);

    // Second frame painted -> now safe to expand Electron bounds.
    callbacks[1](32);
    expect(ensureBounds).toHaveBeenCalledTimes(1);
    expect(ensureBounds).toHaveBeenCalledWith({ minWidth: 1420 });
  });

  it('cancels cleanly when disposed before the second frame fires', () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const onReady = vi.fn();

    const cancel = waitForPaintedFrames(2, onReady);
    callbacks[0](16);
    cancel();
    expect(cancelSpy).toHaveBeenCalledWith(2);

    callbacks[1]?.(32);
    expect(onReady).not.toHaveBeenCalled();
  });
});
