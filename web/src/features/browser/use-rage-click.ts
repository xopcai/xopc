import { useCallback, useEffect, useRef, useState } from 'react';

export const BROWSER_RAGE_CLICK_WINDOW_MS = 5_000;
export const BROWSER_RAGE_HINT_DISMISS_MS = 3_500;

/**
 * Detects repeated clicks on a read-only live browser surface within a rolling
 * 5-second window so the UI can gently guide the user toward "Take control"
 * instead of silently seizing control on a stray click.
 */
export function useRageClick(enabled: boolean, onRageClick?: () => void) {
  const lastClickRef = useRef<number | null>(null);
  const callbackRef = useRef(onRageClick);
  callbackRef.current = onRageClick;

  useEffect(() => {
    if (!enabled) lastClickRef.current = null;
  }, [enabled]);

  return useCallback(() => {
    if (!enabled) return;
    const now = performance.now();
    const previous = lastClickRef.current;
    // Keep the rolling window open so subsequent clicks extend/retrigger the hint.
    lastClickRef.current = now;
    if (previous !== null && now - previous <= BROWSER_RAGE_CLICK_WINDOW_MS) {
      callbackRef.current?.();
    }
  }, [enabled]);
}

/**
 * Manages the visible takeover-hint banner + nudge pulse triggered by read-only
 * canvas rage clicks, automatically extending the dismissal timer on repeat clicks.
 */
export function useRageClickHint(enabled: boolean) {
  const [visible, setVisible] = useState(false);
  const [pulseCount, setPulseCount] = useState(0);
  const timerRef = useRef<number | undefined>(undefined);

  const dismiss = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!enabled) dismiss();
    return dismiss;
  }, [dismiss, enabled]);

  const trigger = useCallback(() => {
    setVisible(true);
    setPulseCount((c) => c + 1);
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setVisible(false);
    }, BROWSER_RAGE_HINT_DISMISS_MS);
  }, []);

  const recordCanvasClick = useRageClick(enabled, trigger);

  return {
    hintVisible: visible,
    pulseCount,
    recordCanvasClick,
    dismissHint: dismiss,
  };
}
