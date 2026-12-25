import { useEffect, useState, type RefObject } from 'react';

export interface AmbientAnimationActivityOptions {
  /**
   * Pause purely decorative ambient loops when the window loses focus.
   * Leave false for active loading/streaming indicators that should remain
   * visibly active in side-by-side windows.
   */
  readonly pauseOnBlur?: boolean;
  /** Short-circuit observers when animation is disabled by caller state. */
  readonly enabled?: boolean;
}

/**
 * Returns whether an ambient/infinite animation attached to `targetRef` should
 * run right now. Pauses animations when the document is hidden, when the
 * element is scrolled out of the viewport, and optionally when the window is
 * blurred so offscreen or occluded surfaces do not burn mobile CPU/GPU.
 */
export function useAmbientAnimationActive(
  targetRef: RefObject<Element | null> | Element | null,
  options: AmbientAnimationActivityOptions = {},
): boolean {
  const { pauseOnBlur = false, enabled = true } = options;
  const [documentVisible, setDocumentVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  );
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? document.hasFocus()
      : true,
  );
  const [isIntersecting, setIsIntersecting] = useState(true);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;

    const syncVisibility = () => {
      setDocumentVisible(document.visibilityState !== 'hidden');
    };

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !pauseOnBlur || typeof window === 'undefined') {
      setWindowFocused(true);
      return;
    }

    if (typeof document !== 'undefined' && typeof document.hasFocus === 'function') {
      setWindowFocused(document.hasFocus());
    }

    const handleBlur = () => setWindowFocused(false);
    const handleFocus = () => setWindowFocused(true);

    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [enabled, pauseOnBlur]);

  useEffect(() => {
    if (!enabled) {
      setIsIntersecting(true);
      return;
    }

    const element = targetRef && 'current' in targetRef ? targetRef.current : targetRef;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setIsIntersecting(true);
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (entry) {
        setIsIntersecting(entry.isIntersecting);
      }
    });

    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [enabled, targetRef]);

  if (!enabled) return false;

  return documentVisible && isIntersecting && (!pauseOnBlur || windowFocused);
}
