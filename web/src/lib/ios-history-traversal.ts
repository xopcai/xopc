import { useEffect, useRef } from 'react';

/**
 * iOS browsers (WebKit: Safari and every iOS Chrome/Edge shell) play a native
 * page-slide animation during edge-swipe back/forward gestures. Without
 * suppressing our own navigation animation on history traversals, the user
 * sees one swipe produce two slide transitions.
 *
 * We bind two signals because WebKit delivery order differs across iOS versions:
 * - Navigation API `navigate` (`navigationType === 'traverse'`) on Safari 18.4+,
 *   firing at gesture commit before React re-renders.
 * - `popstate` fallback for older WebKit without Navigation API.
 */

const SUPPRESS_AFTER_TRAVERSE_MS = 2_500;

let suppressRouteAnimationUntil = Number.NEGATIVE_INFINITY;
let activeTrackerCount = 0;
let detachTrackers: (() => void) | null = null;

export function isIosTouchPlatform(userAgent: string, maxTouchPoints: number): boolean {
  if (/\biP(?:hone|ad|od)\b/.test(userAgent)) return true;
  // iPadOS 13+ masquerades as desktop macOS while retaining a multi-touch screen.
  return /\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1;
}

export function markHistoryTraversal(now: number = Date.now()): void {
  suppressRouteAnimationUntil = now + SUPPRESS_AFTER_TRAVERSE_MS;
}

export function isRecentHistoryTraversal(now: number = Date.now()): boolean {
  return now <= suppressRouteAnimationUntil;
}

export function clearHistoryTraversal(): void {
  suppressRouteAnimationUntil = Number.NEGATIVE_INFINITY;
}

function attachHistoryTraversalListeners(browser: Window): () => void {
  const navigation = (browser as Window & { navigation?: EventTarget }).navigation;

  const handleNavigate = (event: Event) => {
    const navigationType = (event as Event & { navigationType?: string }).navigationType;
    if (navigationType === 'traverse') {
      markHistoryTraversal(Date.now());
    } else if (navigationType === 'push' || navigationType === 'replace') {
      clearHistoryTraversal();
    }
  };

  const handlePopState = () => {
    markHistoryTraversal(Date.now());
  };

  navigation?.addEventListener('navigate', handleNavigate);
  browser.addEventListener('popstate', handlePopState);
  return () => {
    navigation?.removeEventListener('navigate', handleNavigate);
    browser.removeEventListener('popstate', handlePopState);
  };
}

/** Binds iOS-only browser history traversal listeners once at the shell root. */
export function useIosHistoryTraversalTracker(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const iosPlatform = isIosTouchPlatform(
      window.navigator.userAgent,
      window.navigator.maxTouchPoints ?? 0,
    );
    if (!iosPlatform) return;

    activeTrackerCount += 1;
    if (activeTrackerCount === 1) {
      detachTrackers = attachHistoryTraversalListeners(window);
    }

    return () => {
      activeTrackerCount = Math.max(0, activeTrackerCount - 1);
      if (activeTrackerCount === 0 && detachTrackers) {
        detachTrackers();
        detachTrackers = null;
      }
    };
  }, []);
}

/**
 * Returns true when the render that switched to `routeKey` occurred within an
 * iOS browser history-traversal suppression window. Sampled once per route key
 * change so the value stays stable throughout the transition.
 */
export function useHistoryTraversalInstantNav(routeKey: string): boolean {
  const prevRouteKeyRef = useRef(routeKey);
  const instantRef = useRef(false);

  if (prevRouteKeyRef.current !== routeKey) {
    instantRef.current = isRecentHistoryTraversal(Date.now());
    prevRouteKeyRef.current = routeKey;
  }

  return instantRef.current;
}
