import { hasBlockingAlertDialog } from '@/lib/close-active-shortcut';

export type HistoryNavigationDelta = -1 | 1;

export type SwipeNavigationFeedback = {
  direction: HistoryNavigationDelta;
  /** Normalized gesture progress in [0, 1]. */
  progress: number;
  /** True briefly right after navigation commits so the indicator can animate out cleanly. */
  committed: boolean;
};

export interface ElectronPointerNavigationOptions {
  platform: string;
  canNavigate: (delta: HistoryNavigationDelta) => boolean;
  onNavigate: (delta: HistoryNavigationDelta) => void;
  onSwipeFeedback?: (feedback: SwipeNavigationFeedback | null) => void;
  isBlocked?: () => boolean;
  now?: () => number;
}

/** Accumulated horizontal travel (CSS px) required to commit a 2-finger trackpad swipe. */
export const SWIPE_TRIGGER_THRESHOLD_PX = 96;
/** Minimum horizontal travel before showing the edge arrow feedback pill. */
export const SWIPE_INDICATOR_START_PX = 14;
/** Cap per-event contribution so a single mouse tilt-wheel tick cannot jump pages. */
export const SWIPE_MAX_EVENT_DELTA_PX = 48;
/** Horizontal movement must dominate vertical movement by this factor. */
export const SWIPE_AXIS_LOCK_RATIO = 1.5;
/** Idle gap indicating trackpad gesture + momentum has ended. */
export const SWIPE_IDLE_RESET_MS = 140;
/** Cooldown after a committed swipe in the same direction to reject lingering inertial tails. */
export const SWIPE_POST_TRIGGER_COOLDOWN_MS = 420;
/** Duration to display the committed accent state before fading out. */
export const SWIPE_COMMIT_FEEDBACK_MS = 220;
/** Deduplication window between main-process `app-command` and renderer `mouseup` button 3/4. */
export const MOUSE_BUTTON_DEDUP_MS = 80;
/** Fallback delay on Windows/Linux when waiting to see if `app-command` already handled `mouseup`. */
export const MOUSE_BUTTON_FALLBACK_DELAY_MS = 40;

type SwipePhase = 'idle' | 'tracking' | 'suppressed' | 'triggered';

const SCROLLABLE_OVERFLOW_X = new Set(['auto', 'scroll', 'overlay']);

/**
 * Returns true if the wheel target sits inside an element opted out of swipe navigation
 * or inside a horizontally scrollable container that can still scroll in `deltaX`'s direction.
 */
export function canAncestorScrollHorizontally(
  target: EventTarget | null,
  deltaX: number,
): boolean {
  let node: Element | null =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  while (node && node !== document.documentElement) {
    if (node.hasAttribute('data-swipe-nav-ignore')) return true;

    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = window.getComputedStyle(node).overflowX;
      const scrollable = SCROLLABLE_OVERFLOW_X.has(overflowX) || node instanceof HTMLInputElement;
      if (scrollable) {
        if (deltaX < 0 && node.scrollLeft > 1) return true;
        if (deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1) return true;
      }
    }

    node = node.parentElement;
  }

  return false;
}

export function resolveMouseButtonHistoryDelta(button: number): HistoryNavigationDelta | null {
  if (button === 3) return -1;
  if (button === 4) return 1;
  return null;
}

export interface ElectronPointerNavigationController {
  handleExternalNavigation(delta: HistoryNavigationDelta): void;
  handleMouseDown(event: MouseEvent): void;
  handleMouseUp(event: MouseEvent): void;
  handleWheel(event: WheelEvent): void;
  dispose(): void;
}

export function createElectronPointerNavigationController(
  options: ElectronPointerNavigationOptions,
): ElectronPointerNavigationController {
  const now = options.now ?? (() => Date.now());
  const isBlocked =
    options.isBlocked ??
    (() => hasBlockingAlertDialog() || Boolean(document.fullscreenElement));

  let swipePhase: SwipePhase = 'idle';
  let swipeDirection: HistoryNavigationDelta = -1;
  let accumulatedX = 0;
  let accumulatedY = 0;
  let lastTriggeredAt = -Infinity;
  let lastTriggeredDirection: HistoryNavigationDelta | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let commitFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  let feedbackVisible = false;

  let lastExternalNavAt = -Infinity;
  let lastExternalNavDelta: HistoryNavigationDelta | null = null;
  let pendingMouseNavTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingMouseNavDelta: HistoryNavigationDelta | null = null;

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null): null => {
    if (timer !== null) clearTimeout(timer);
    return null;
  };

  const emitFeedback = (feedback: SwipeNavigationFeedback | null): void => {
    if (feedback === null && !feedbackVisible) return;
    feedbackVisible = feedback !== null;
    options.onSwipeFeedback?.(feedback);
  };

  const cancelPendingMouseNav = (): void => {
    pendingMouseNavTimer = clearTimer(pendingMouseNavTimer);
    pendingMouseNavDelta = null;
  };

  const resetSwipeGesture = (clearFeedback: boolean): void => {
    idleTimer = clearTimer(idleTimer);
    swipePhase = 'idle';
    accumulatedX = 0;
    accumulatedY = 0;
    if (clearFeedback && commitFeedbackTimer === null) {
      emitFeedback(null);
    }
  };

  const scheduleIdleReset = (): void => {
    idleTimer = clearTimer(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      resetSwipeGesture(true);
    }, SWIPE_IDLE_RESET_MS);
  };

  const triggerNavigation = (delta: HistoryNavigationDelta): boolean => {
    if (isBlocked()) return false;
    if (!options.canNavigate(delta)) return false;
    options.onNavigate(delta);
    return true;
  };

  const handleExternalNavigation = (delta: HistoryNavigationDelta): void => {
    const timestamp = now();
    lastExternalNavAt = timestamp;
    lastExternalNavDelta = delta;
    if (pendingMouseNavDelta === delta) {
      cancelPendingMouseNav();
    }
    triggerNavigation(delta);
  };

  const handleMouseDown = (event: MouseEvent): void => {
    if (resolveMouseButtonHistoryDelta(event.button) !== null) {
      event.preventDefault();
    }
  };

  const handleMouseUp = (event: MouseEvent): void => {
    if (event.defaultPrevented) return;
    const delta = resolveMouseButtonHistoryDelta(event.button);
    if (delta === null) return;

    event.preventDefault();
    if (isBlocked()) return;

    if (options.platform === 'darwin') {
      triggerNavigation(delta);
      return;
    }

    const timestamp = now();
    if (
      lastExternalNavDelta === delta &&
      timestamp - lastExternalNavAt < MOUSE_BUTTON_DEDUP_MS
    ) {
      return;
    }

    cancelPendingMouseNav();
    pendingMouseNavDelta = delta;
    pendingMouseNavTimer = setTimeout(() => {
      pendingMouseNavTimer = null;
      const targetDelta = pendingMouseNavDelta;
      pendingMouseNavDelta = null;
      if (targetDelta !== null) {
        triggerNavigation(targetDelta);
      }
    }, MOUSE_BUTTON_FALLBACK_DELAY_MS);
  };

  const handleWheel = (event: WheelEvent): void => {
    scheduleIdleReset();

    if (
      event.defaultPrevented ||
      event.deltaMode !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      isBlocked()
    ) {
      if (swipePhase === 'tracking') {
        swipePhase = 'suppressed';
        if (commitFeedbackTimer === null) emitFeedback(null);
      }
      return;
    }

    const dx = event.deltaX;
    const dy = event.deltaY;
    if (dx === 0 && dy === 0) return;

    if (swipePhase === 'suppressed' || swipePhase === 'triggered') {
      return;
    }

    const timestamp = now();

    if (swipePhase === 'idle') {
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (absX === 0 || absY >= absX || absX < absY * SWIPE_AXIS_LOCK_RATIO) {
        swipePhase = 'suppressed';
        return;
      }

      const direction: HistoryNavigationDelta = dx < 0 ? -1 : 1;
      if (
        lastTriggeredDirection === direction &&
        timestamp - lastTriggeredAt < SWIPE_POST_TRIGGER_COOLDOWN_MS
      ) {
        swipePhase = 'suppressed';
        return;
      }

      if (!options.canNavigate(direction)) {
        swipePhase = 'suppressed';
        return;
      }

      if (canAncestorScrollHorizontally(event.target, dx)) {
        swipePhase = 'suppressed';
        return;
      }

      swipePhase = 'tracking';
      swipeDirection = direction;
      accumulatedX = 0;
      accumulatedY = 0;
    }

    accumulatedY += Math.abs(dy);
    const clampedStep = Math.max(-SWIPE_MAX_EVENT_DELTA_PX, Math.min(SWIPE_MAX_EVENT_DELTA_PX, dx));
    accumulatedX += clampedStep;

    if (accumulatedY > 24 && Math.abs(accumulatedX) < accumulatedY * SWIPE_AXIS_LOCK_RATIO) {
      swipePhase = 'suppressed';
      if (commitFeedbackTimer === null) emitFeedback(null);
      return;
    }

    if (
      (swipeDirection === -1 && accumulatedX >= 0) ||
      (swipeDirection === 1 && accumulatedX <= 0)
    ) {
      swipePhase = 'suppressed';
      accumulatedX = 0;
      if (commitFeedbackTimer === null) emitFeedback(null);
      return;
    }

    const travel = Math.abs(accumulatedX);
    if (travel >= SWIPE_TRIGGER_THRESHOLD_PX) {
      swipePhase = 'triggered';
      lastTriggeredAt = timestamp;
      lastTriggeredDirection = swipeDirection;
      const committed = triggerNavigation(swipeDirection);
      if (committed) {
        commitFeedbackTimer = clearTimer(commitFeedbackTimer);
        emitFeedback({ direction: swipeDirection, progress: 1, committed: true });
        commitFeedbackTimer = setTimeout(() => {
          commitFeedbackTimer = null;
          emitFeedback(null);
        }, SWIPE_COMMIT_FEEDBACK_MS);
      } else {
        emitFeedback(null);
      }
      return;
    }

    if (travel >= SWIPE_INDICATOR_START_PX) {
      commitFeedbackTimer = clearTimer(commitFeedbackTimer);
      emitFeedback({
        direction: swipeDirection,
        progress: Math.min(1, travel / SWIPE_TRIGGER_THRESHOLD_PX),
        committed: false,
      });
    }
  };

  const dispose = (): void => {
    idleTimer = clearTimer(idleTimer);
    commitFeedbackTimer = clearTimer(commitFeedbackTimer);
    cancelPendingMouseNav();
    emitFeedback(null);
  };

  return {
    handleExternalNavigation,
    handleMouseDown,
    handleMouseUp,
    handleWheel,
    dispose,
  };
}
