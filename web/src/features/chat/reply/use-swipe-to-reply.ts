import { useEffect, useRef, type RefObject } from 'react';

const SWIPE_SLOP_PX = 10;
const SWIPE_DIRECTION_RATIO = 1.25;
const SWIPE_EDGE_EXCLUSION_PX = 24;
const SWIPE_THRESHOLD_PX = 56;
const SWIPE_REENTER_PX = 44;
const SWIPE_MAX_OFFSET_PX = 74;
const SWIPE_REBOUND_TRANSITION = 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';
const BADGE_REBOUND_TRANSITION = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dampedLeftOffset(rawDx: number): number {
  const abs = Math.max(0, -rawDx);
  if (abs <= SWIPE_THRESHOLD_PX) {
    return -abs * 0.85;
  }
  const thresholdVisual = SWIPE_THRESHOLD_PX * 0.85;
  const excess = abs - SWIPE_THRESHOLD_PX;
  return -Math.min(SWIPE_MAX_OFFSET_PX, thresholdVisual + excess * 0.22);
}

function isHorizontallyScrollableTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== boundary) {
    const tag = node.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.getAttribute('role') === 'slider') {
      return true;
    }
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if ((overflowX === 'auto' || overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 2) {
      // Allow horizontal scroll inside wide code blocks/tables until the right edge is reached.
      if (node.scrollLeft + node.clientWidth < node.scrollWidth - 2) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function triggerWebHaptic(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(12);
    }
  } catch {
    // Ignore browsers that block Vibration API.
  }
}

export interface UseSwipeToReplyOptions {
  enabled: boolean;
  onReply: () => void;
  containerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  badgeRef: RefObject<HTMLElement | null>;
}

/**
 * Silky 60fps swipe-left-to-reply touch gesture hook.
 * Mutates GPU-composited transforms directly on refs to avoid per-frame React re-renders
 * and Virtuoso height jitter. Fires `onReply` synchronously inside `touchend` so iOS Safari
 * permits opening the virtual keyboard.
 */
export function useSwipeToReply({
  enabled,
  onReply,
  containerRef,
  contentRef,
  badgeRef,
}: UseSwipeToReplyOptions): void {
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;

    let activeTouchId: number | null = null;
    let startX = 0;
    let startY = 0;
    let locked: 'pending' | 'horizontal' | 'rejected' = 'pending';
    let armed = false;
    let currentOffset = 0;

    const reducedMotion = () =>
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const resetVisuals = (animate: boolean) => {
      const content = contentRef.current;
      const badge = badgeRef.current;
      if (content) {
        content.style.transition = animate && !reducedMotion() ? SWIPE_REBOUND_TRANSITION : 'none';
        content.style.transform = 'translate3d(0px, 0px, 0px)';
      }
      if (badge) {
        badge.dataset.armed = 'false';
        badge.style.transition = animate && !reducedMotion() ? BADGE_REBOUND_TRANSITION : 'none';
        badge.style.opacity = '0';
        badge.style.transform = 'translate3d(12px, -50%, 0) scale(0.55)';
      }
      currentOffset = 0;
    };

    const applyProgress = (offset: number, isArmed: boolean) => {
      const content = contentRef.current;
      const badge = badgeRef.current;
      const absOffset = Math.abs(offset);
      const progress = clamp(absOffset / (SWIPE_THRESHOLD_PX * 0.85), 0, 1);

      if (content) {
        content.style.transition = 'none';
        const effectiveOffset = reducedMotion() ? offset * 0.35 : offset;
        content.style.transform = `translate3d(${effectiveOffset.toFixed(2)}px, 0px, 0px)`;
      }
      if (badge) {
        badge.style.transition = 'none';
        const opacity = clamp((progress - 0.12) / 0.72, 0, 1);
        const scale = isArmed ? 1.06 : 0.55 + progress * 0.45;
        const shiftX = (1 - progress) * 12;
        badge.style.opacity = opacity.toFixed(3);
        badge.style.transform = `translate3d(${shiftX.toFixed(2)}px, -50%, 0) scale(${scale.toFixed(3)})`;
        badge.dataset.armed = isArmed ? 'true' : 'false';
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        activeTouchId = null;
        return;
      }
      const selection = window.getSelection?.()?.toString().trim();
      if (selection) return;

      const touch = event.touches[0];
      if (!touch) return;
      if (window.innerWidth - touch.clientX <= SWIPE_EDGE_EXCLUSION_PX) return;
      if (isHorizontallyScrollableTarget(event.target, container)) return;

      activeTouchId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      locked = 'pending';
      armed = false;
      currentOffset = 0;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (activeTouchId === null) return;
      const touch = Array.from(event.touches).find((t) => t.identifier === activeTouchId);
      if (!touch) return;

      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (locked === 'pending') {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < SWIPE_SLOP_PX && absY < SWIPE_SLOP_PX) return;
        if (dx < 0 && absX > absY * SWIPE_DIRECTION_RATIO) {
          locked = 'horizontal';
        } else {
          locked = 'rejected';
          return;
        }
      }

      if (locked !== 'horizontal') return;
      if (event.cancelable) event.preventDefault();

      const offset = dx < 0 ? dampedLeftOffset(dx) : 0;
      currentOffset = offset;
      const absRaw = Math.max(0, -dx);

      if (!armed && absRaw >= SWIPE_THRESHOLD_PX) {
        armed = true;
        triggerWebHaptic();
      } else if (armed && absRaw < SWIPE_REENTER_PX) {
        armed = false;
      }

      applyProgress(offset, armed);
    };

    const finishGesture = (commit: boolean) => {
      if (activeTouchId === null) return;
      const shouldCommit = commit && locked === 'horizontal' && armed;
      const wasMoved = locked === 'horizontal' && currentOffset !== 0;
      activeTouchId = null;
      locked = 'pending';
      armed = false;

      if (wasMoved) {
        resetVisuals(true);
      }
      if (shouldCommit) {
        // Call synchronously inside touchend so iOS Safari allows opening the keyboard.
        onReplyRef.current();
      }
    };

    const onTouchEnd = () => finishGesture(true);
    const onTouchCancel = () => finishGesture(false);

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchCancel);
      resetVisuals(false);
    };
  }, [enabled, containerRef, contentRef, badgeRef]);
}
