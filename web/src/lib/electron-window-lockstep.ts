import type { ElectronWindowExpandRequest } from '../../../electron/ipc/electron-api-contract';

/**
 * Waits for `frameCount` animation frames so the renderer has committed and painted
 * its updated layout before asking the native Electron window to expand bounds.
 * Prevents the brief unpainted white strip seen on macOS/Windows during panel expansion.
 */
export function waitForPaintedFrames(
  frameCount = 2,
  onReady?: () => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    onReady?.();
    return () => {};
  }

  let cancelled = false;
  let rafId = 0;
  let remaining = Math.max(1, Math.floor(frameCount));

  const tick = () => {
    if (cancelled) return;
    remaining -= 1;
    if (remaining <= 0) {
      onReady?.();
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);
  return () => {
    cancelled = true;
    window.cancelAnimationFrame(rafId);
  };
}

/**
 * Schedules a two-frame pre-paint lockstep expansion on the Electron window when
 * docked side surfaces (e.g. RightWorkspace / managed browser) open.
 */
export function ensureDesktopWindowBoundsLockstep(
  request: ElectronWindowExpandRequest,
  onDispatched?: () => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const resizeApi = window.electronAPI?.windowResize;
  if (!resizeApi?.ensureBounds) {
    onDispatched?.();
    return () => {};
  }

  return waitForPaintedFrames(2, () => {
    onDispatched?.();
    void resizeApi.ensureBounds(request).catch(() => {});
  });
}
