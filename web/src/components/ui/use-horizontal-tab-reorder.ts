import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

import { prefersReducedMotion } from '@/lib/motion';

export interface HorizontalTabRect {
  id: string;
  left: number;
  width: number;
  centerX: number;
}

export interface HorizontalReorderLayout {
  shifts: Record<string, number>;
  landingLeft: number;
  landingOffsetX: number;
  minOffsetX: number;
  maxOffsetX: number;
}

const DESKTOP_ACTIVATION_PX = 5;
const TOUCH_LONG_PRESS_MS = 220;
const TOUCH_CANCEL_MOVE_PX = 6;
const HYSTERESIS_PX = 5;
const RUBBER_BAND_MAX_PX = 14;
const VERTICAL_DAMPING_FACTOR = 0.12;
const VERTICAL_MAX_DRIFT_PX = 5;
const AUTO_SCROLL_EDGE_PX = 32;
const AUTO_SCROLL_MAX_SPEED_PX = 10;
const SETTLE_DURATION_MS = 170;
const CLICK_SUPPRESS_MS = 260;

/**
 * Clamp `value` within `[min, max]` with smooth asymptotic rubber-band resistance
 * when pulling beyond either end of the track.
 */
export function applyHorizontalRubberBand(
  value: number,
  min: number,
  max: number,
  maxOvershoot = RUBBER_BAND_MAX_PX,
): number {
  if (value >= min && value <= max) return value;
  if (maxOvershoot <= 0) return Math.min(max, Math.max(min, value));
  if (value < min) {
    const overshoot = min - value;
    const damped = (overshoot * maxOvershoot) / (overshoot + maxOvershoot * 1.8);
    return min - damped;
  }
  const overshoot = value - max;
  const damped = (overshoot * maxOvershoot) / (overshoot + maxOvershoot * 1.8);
  return max + damped;
}

/** Gently damp vertical pointer drift so a horizontal pill stays anchored to its rail. */
export function applyVerticalRailDamping(
  dy: number,
  factor = VERTICAL_DAMPING_FACTOR,
  maxDrift = VERTICAL_MAX_DRIFT_PX,
): number {
  return Math.sign(dy) * Math.min(maxDrift, Math.abs(dy) * factor);
}

function estimateInterTabGap(rects: readonly HorizontalTabRect[]): number {
  if (rects.length < 2) return 0;
  let totalGap = 0;
  let count = 0;
  for (let i = 0; i < rects.length - 1; i += 1) {
    const gap = rects[i + 1].left - (rects[i].left + rects[i].width);
    if (gap >= -1 && gap <= 32) {
      totalGap += Math.max(0, gap);
      count += 1;
    }
  }
  return count > 0 ? totalGap / count : 0;
}

/**
 * Compute exact candidate slot left & center coordinates for `draggedId` at every index `0..n-1`.
 * Works symmetrically for variable-width tabs (e.g. wide tab dragged onto a narrow first tab).
 */
export function computeHorizontalSlotGeometry(
  rects: readonly HorizontalTabRect[],
  draggedId: string,
): { slotLefts: number[]; slotCenters: number[]; gap: number } | null {
  const dragged = rects.find((rect) => rect.id === draggedId);
  if (!dragged || rects.length < 2) return null;

  const others = rects.filter((rect) => rect.id !== draggedId);
  const gap = estimateInterTabGap(rects);
  const startLeft = rects[0].left;
  const slotLefts: number[] = [];
  const slotCenters: number[] = [];

  let cursor = startLeft;
  for (let i = 0; i <= others.length; i += 1) {
    slotLefts.push(cursor);
    slotCenters.push(cursor + dragged.width / 2);
    if (i < others.length) {
      cursor += others[i].width + gap;
    }
  }

  return { slotLefts, slotCenters, gap };
}

/**
 * Resolve target insertion index from `dragCenterX` using candidate slot Voronoi boundaries
 * plus directional hysteresis deadzones so variable-width neighbors never oscillate.
 */
export function computeHorizontalTargetIndex(
  rects: readonly HorizontalTabRect[],
  draggedId: string,
  dragCenterX: number,
  currentTargetIndex: number,
  hysteresisPx = HYSTERESIS_PX,
): number {
  const geometry = computeHorizontalSlotGeometry(rects, draggedId);
  if (!geometry) return Math.max(0, currentTargetIndex);

  const { slotCenters } = geometry;
  const maxIndex = slotCenters.length - 1;
  const safeCurrent = Math.max(0, Math.min(maxIndex, currentTargetIndex));

  let nextIndex = 0;
  for (let i = 0; i < maxIndex; i += 1) {
    const span = slotCenters[i + 1] - slotCenters[i];
    const deadzone = Math.min(hysteresisPx, Math.max(0, span / 4));
    const boundary = (slotCenters[i] + slotCenters[i + 1]) / 2;
    const threshold = i >= safeCurrent ? boundary + deadzone : boundary - deadzone;
    if (dragCenterX > threshold) {
      nextIndex = i + 1;
    } else {
      break;
    }
  }
  return nextIndex;
}

/**
 * Compute exact horizontal CSS `translateX` shifts for every sibling tab when `draggedId`
 * previews landing at `targetIndex`, preserving exact cumulative variable widths.
 */
export function computeHorizontalLayoutShifts(
  rects: readonly HorizontalTabRect[],
  draggedId: string,
  targetIndex: number,
): HorizontalReorderLayout | null {
  const fromIndex = rects.findIndex((rect) => rect.id === draggedId);
  if (fromIndex < 0 || rects.length < 2) return null;

  const geometry = computeHorizontalSlotGeometry(rects, draggedId);
  if (!geometry) return null;

  const dragged = rects[fromIndex];
  const clampedTarget = Math.max(0, Math.min(rects.length - 1, targetIndex));
  const previewOrder = [...rects];
  const [moved] = previewOrder.splice(fromIndex, 1);
  previewOrder.splice(clampedTarget, 0, moved);

  const shifts: Record<string, number> = {};
  let cursor = rects[0].left;
  let landingLeft = dragged.left;

  for (const item of previewOrder) {
    if (item.id === draggedId) {
      landingLeft = cursor;
      shifts[item.id] = 0;
    } else {
      shifts[item.id] = cursor - item.left;
    }
    cursor += item.width + geometry.gap;
  }

  return {
    shifts,
    landingLeft,
    landingOffsetX: landingLeft - dragged.left,
    minOffsetX: geometry.slotLefts[0] - dragged.left,
    maxOffsetX: geometry.slotLefts[geometry.slotLefts.length - 1] - dragged.left,
  };
}

type DragSession = {
  pointerId: number;
  pointerType: string;
  draggedId: string;
  element: HTMLElement;
  container: HTMLElement;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  startScrollLeft: number;
  activated: boolean;
  isOverflowing: boolean;
  rects: HorizontalTabRect[];
  draggedRect: HorizontalTabRect;
  fromIndex: number;
  targetIndex: number;
  landingLeft: number;
  landingOffsetX: number;
  minOffsetX: number;
  maxOffsetX: number;
  currentOffsetX: number;
  currentOffsetY: number;
  prevCursor: string;
  prevUserSelect: string;
  prevContainerOverflow: string;
  prevContainerTouchAction: string;
  touchTimer: ReturnType<typeof setTimeout> | null;
  rafId: number;
};

type PendingFlip = {
  id: string;
  dx: number;
  dy: number;
};

export type HorizontalTabSettleMode = 'commit' | 'cancel' | null;

export interface HorizontalTabReorderView {
  draggingId: string | null;
  settlingId: string | null;
  settlingMode: HorizontalTabSettleMode;
  isReordering: boolean;
  shifts: Record<string, number>;
  pocket: { left: number; width: number } | null;
  handleTabPointerDown: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  handleClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

export function useHorizontalTabReorder(options: {
  containerRef: RefObject<HTMLElement | null>;
  itemCount: number;
  disabled?: boolean;
  onReorder: (id: string, toIndex: number) => void;
}): HorizontalTabReorderView {
  const { containerRef, itemCount, disabled = false, onReorder } = options;

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settlingMode, setSettlingMode] = useState<HorizontalTabSettleMode>(null);
  const [shifts, setShifts] = useState<Record<string, number>>({});
  const [pocket, setPocket] = useState<{ left: number; width: number } | null>(null);

  const onReorderRef = useRef(onReorder);
  useLayoutEffect(() => {
    onReorderRef.current = onReorder;
  }, [onReorder]);

  const sessionRef = useRef<DragSession | null>(null);
  const pendingFlipRef = useRef<PendingFlip | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRafRef = useRef<number>(0);
  const settlingElementRef = useRef<HTMLElement | null>(null);
  const suppressClickUntilRef = useRef(0);
  const clearClickSwallowRef = useRef<(() => void) | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);

  const clearSettleAnimation = useCallback(() => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (settleRafRef.current) {
      cancelAnimationFrame(settleRafRef.current);
      settleRafRef.current = 0;
    }
    const el = settlingElementRef.current;
    if (el) {
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
      settlingElementRef.current = null;
    }
    pendingFlipRef.current = null;
  }, []);

  const cleanupSession = useCallback((restoreElement = true) => {
    detachListenersRef.current?.();
    detachListenersRef.current = null;
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;

    if (session.touchTimer) {
      clearTimeout(session.touchTimer);
      session.touchTimer = null;
    }
    if (session.rafId) {
      cancelAnimationFrame(session.rafId);
      session.rafId = 0;
    }
    if (session.activated) {
      document.body.style.cursor = session.prevCursor;
      document.body.style.userSelect = session.prevUserSelect;
      if (!session.isOverflowing) {
        session.container.style.overflow = session.prevContainerOverflow;
      }
      if (session.pointerType === 'touch') {
        session.container.style.touchAction = session.prevContainerTouchAction;
      }
      if (session.element.hasPointerCapture?.(session.pointerId)) {
        try {
          session.element.releasePointerCapture(session.pointerId);
        } catch {
          // Ignore release errors when pointer was already lost.
        }
      }
      if (restoreElement) {
        session.element.style.transition = '';
        session.element.style.transform = '';
        session.element.style.willChange = '';
      }
    }
  }, []);

  useEffect(() => {
    if (!disabled) return;
    cleanupSession(true);
    clearSettleAnimation();
    setDraggingId(null);
    setSettlingId(null);
    setSettlingMode(null);
    setShifts({});
    setPocket(null);
  }, [cleanupSession, clearSettleAnimation, disabled]);

  useEffect(() => {
    return () => {
      cleanupSession(true);
      clearSettleAnimation();
      clearClickSwallowRef.current?.();
      clearClickSwallowRef.current = null;
    };
  }, [cleanupSession, clearSettleAnimation]);

  // Run the FLIP settle transition immediately after the reordered DOM commits.
  useLayoutEffect(() => {
    const flip = pendingFlipRef.current;
    if (!flip || !settlingId) return;
    pendingFlipRef.current = null;

    const container = containerRef.current;
    const targetEl = container
      ? Array.from(container.querySelectorAll<HTMLElement>('[data-sortable-tab-id]'))
          .find((el) => el.dataset.sortableTabId === flip.id) ?? null
      : null;
    if (!targetEl || prefersReducedMotion()) {
      setSettlingId(null);
      setSettlingMode(null);
      return;
    }

    settlingElementRef.current = targetEl;
    targetEl.style.willChange = 'transform';
    targetEl.style.transition = 'none';
    targetEl.style.transform = `translate3d(${flip.dx}px, ${flip.dy}px, 0) scale(1.03)`;

    // Flush the initial FLIP transform before animating cleanly to rest.
    void targetEl.getBoundingClientRect();

    settleRafRef.current = requestAnimationFrame(() => {
      settleRafRef.current = 0;
      if (settlingElementRef.current !== targetEl) return;
      targetEl.style.transition = `transform ${SETTLE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      targetEl.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
    });

    const timerId = setTimeout(() => {
      settleTimerRef.current = null;
      clearSettleAnimation();
      setSettlingId(null);
      setSettlingMode(null);
    }, SETTLE_DURATION_MS + 15);
    settleTimerRef.current = timerId;

    return () => {
      clearTimeout(timerId);
      if (settleTimerRef.current === timerId) {
        settleTimerRef.current = null;
      }
      clearSettleAnimation();
    };
  }, [clearSettleAnimation, containerRef, settlingId]);

  const handleClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (performance.now() < suppressClickUntilRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const handleTabPointerDown = useCallback(
    (id: string, event: ReactPointerEvent<HTMLElement>) => {
      if (disabled || itemCount < 2 || event.button !== 0 || sessionRef.current) return;
      const container = containerRef.current;
      if (!container) return;

      clearSettleAnimation();
      setSettlingId(null);
      setSettlingMode(null);

      const element = event.currentTarget;
      const pointerId = event.pointerId;
      const pointerType = event.pointerType || 'mouse';

      const measureRects = (): HorizontalTabRect[] => {
        const containerRect = container.getBoundingClientRect();
        const originLeft = containerRect.left + container.clientLeft;
        const nodes = container.querySelectorAll<HTMLElement>('[data-sortable-tab-id]');
        const list: HorizontalTabRect[] = [];
        for (const node of nodes) {
          const itemId = node.dataset.sortableTabId;
          if (!itemId) continue;
          const rect = node.getBoundingClientRect();
          const left = rect.left - originLeft + container.scrollLeft;
          list.push({
            id: itemId,
            left,
            width: rect.width,
            centerX: left + rect.width / 2,
          });
        }
        return list;
      };

      const session: DragSession = {
        pointerId,
        pointerType,
        draggedId: id,
        element,
        container,
        startX: event.clientX,
        startY: event.clientY,
        clientX: event.clientX,
        clientY: event.clientY,
        startScrollLeft: container.scrollLeft,
        activated: false,
        isOverflowing: false,
        rects: [],
        draggedRect: { id, left: 0, width: 0, centerX: 0 },
        fromIndex: -1,
        targetIndex: -1,
        landingLeft: 0,
        landingOffsetX: 0,
        minOffsetX: 0,
        maxOffsetX: 0,
        currentOffsetX: 0,
        currentOffsetY: 0,
        prevCursor: '',
        prevUserSelect: '',
        prevContainerOverflow: '',
        prevContainerTouchAction: '',
        touchTimer: null,
        rafId: 0,
      };

      const applyDraggedTransform = () => {
        const scrollDelta = session.container.scrollLeft - session.startScrollLeft;
        const rawOffsetX = session.clientX - session.startX + scrollDelta;
        const offsetX = applyHorizontalRubberBand(rawOffsetX, session.minOffsetX, session.maxOffsetX);
        const offsetY = applyVerticalRailDamping(session.clientY - session.startY);
        session.currentOffsetX = offsetX;
        session.currentOffsetY = offsetY;
        session.element.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0) scale(1.03)`;

        const dragCenterX = session.draggedRect.centerX + offsetX;
        const nextIndex = computeHorizontalTargetIndex(
          session.rects,
          session.draggedId,
          dragCenterX,
          session.targetIndex,
        );
        if (nextIndex !== session.targetIndex) {
          const layout = computeHorizontalLayoutShifts(session.rects, session.draggedId, nextIndex);
          if (layout) {
            session.targetIndex = nextIndex;
            session.landingLeft = layout.landingLeft;
            session.landingOffsetX = layout.landingOffsetX;
            setShifts(layout.shifts);
            setPocket({ left: layout.landingLeft, width: session.draggedRect.width });
          }
        }
      };

      const tickAutoScroll = () => {
        if (sessionRef.current !== session || !session.activated) return;
        const { container: scroller } = session;
        if (scroller.scrollWidth > scroller.clientWidth + 1) {
          const rect = scroller.getBoundingClientRect();
          let delta = 0;
          if (session.clientX < rect.left + AUTO_SCROLL_EDGE_PX) {
            const ratio = Math.min(1, (rect.left + AUTO_SCROLL_EDGE_PX - session.clientX) / AUTO_SCROLL_EDGE_PX);
            delta = -Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_SPEED_PX));
          } else if (session.clientX > rect.right - AUTO_SCROLL_EDGE_PX) {
            const ratio = Math.min(1, (session.clientX - (rect.right - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
            delta = Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_SPEED_PX));
          }
          if (delta !== 0) {
            const maxScroll = scroller.scrollWidth - scroller.clientWidth;
            const nextScroll = Math.max(0, Math.min(maxScroll, scroller.scrollLeft + delta));
            if (nextScroll !== scroller.scrollLeft) {
              scroller.scrollLeft = nextScroll;
              applyDraggedTransform();
            }
          }
        }
        session.rafId = requestAnimationFrame(tickAutoScroll);
      };

      const activate = () => {
        if (session.activated || sessionRef.current !== session) return;
        const rects = measureRects();
        const fromIndex = rects.findIndex((rect) => rect.id === id);
        if (fromIndex < 0 || rects.length < 2) {
          cleanupSession(true);
          return;
        }
        const initialLayout = computeHorizontalLayoutShifts(rects, id, fromIndex);
        if (!initialLayout) {
          cleanupSession(true);
          return;
        }

        session.activated = true;
        session.rects = rects;
        session.draggedRect = rects[fromIndex];
        session.fromIndex = fromIndex;
        session.targetIndex = fromIndex;
        session.landingLeft = initialLayout.landingLeft;
        session.landingOffsetX = initialLayout.landingOffsetX;
        session.minOffsetX = initialLayout.minOffsetX;
        session.maxOffsetX = initialLayout.maxOffsetX;
        session.isOverflowing = container.scrollWidth > container.clientWidth + 1;
        session.prevCursor = document.body.style.cursor;
        session.prevUserSelect = document.body.style.userSelect;
        session.prevContainerOverflow = container.style.overflow;
        session.prevContainerTouchAction = container.style.touchAction;

        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
        if (!session.isOverflowing) {
          container.style.overflow = 'visible';
        }
        if (pointerType === 'touch') {
          container.style.touchAction = 'none';
        }
        window.getSelection?.()?.removeAllRanges?.();

        try {
          element.setPointerCapture?.(pointerId);
        } catch {
          // Ignore environments without pointer capture support (e.g. jsdom).
        }

        element.style.willChange = 'transform';
        element.style.transition = 'none';

        if (pointerType === 'touch' && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(10);
        }

        setDraggingId(id);
        setShifts(initialLayout.shifts);
        setPocket({ left: initialLayout.landingLeft, width: session.draggedRect.width });
        applyDraggedTransform();
        session.rafId = requestAnimationFrame(tickAutoScroll);
      };

      const suppressNextWindowClick = () => {
        clearClickSwallowRef.current?.();
        suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESS_MS;
        const swallow = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
          clearClickSwallowRef.current?.();
        };
        const timer = window.setTimeout(() => {
          clearClickSwallowRef.current?.();
        }, 0);
        clearClickSwallowRef.current = () => {
          window.clearTimeout(timer);
          window.removeEventListener('click', swallow, { capture: true });
          clearClickSwallowRef.current = null;
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
      };

      const finish = (commit: boolean) => {
        if (sessionRef.current !== session) return;

        if (!session.activated) {
          cleanupSession(true);
          return;
        }

        if (commit) {
          suppressNextWindowClick();
        }

        const moved = commit && session.targetIndex !== session.fromIndex;
        const flipDx = moved
          ? session.currentOffsetX - session.landingOffsetX
          : session.currentOffsetX;
        const flipDy = session.currentOffsetY;
        const draggedId = session.draggedId;
        const targetIndex = session.targetIndex;
        const shouldSettle = !prefersReducedMotion();

        cleanupSession(true);
        setDraggingId(null);
        setShifts({});
        setPocket(null);

        if (moved) {
          onReorderRef.current(draggedId, targetIndex);
        }

        if (shouldSettle) {
          pendingFlipRef.current = { id: draggedId, dx: flipDx, dy: flipDy };
          setSettlingMode(moved ? 'commit' : 'cancel');
          setSettlingId(draggedId);
        }
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId || sessionRef.current !== session) return;
        session.clientX = moveEvent.clientX;
        session.clientY = moveEvent.clientY;

        if (!session.activated) {
          const dx = moveEvent.clientX - session.startX;
          const dy = moveEvent.clientY - session.startY;
          if (pointerType === 'touch') {
            if (Math.hypot(dx, dy) > TOUCH_CANCEL_MOVE_PX) {
              cleanupSession(true);
            }
            return;
          }
          if (Math.abs(dx) < DESKTOP_ACTIVATION_PX || Math.abs(dx) < Math.abs(dy) * 0.6) {
            return;
          }
          moveEvent.preventDefault();
          activate();
          return;
        }

        moveEvent.preventDefault();
        applyDraggedTransform();
      };

      const onPointerUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        finish(true);
      };

      const onPointerCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        finish(false);
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.preventDefault();
        finish(false);
      };

      const onBlur = () => {
        finish(false);
      };

      const onContextMenu = (contextEvent: MouseEvent) => {
        if (sessionRef.current === session && session.activated) {
          contextEvent.preventDefault();
        }
      };

      sessionRef.current = session;
      if (pointerType === 'touch') {
        session.touchTimer = setTimeout(() => {
          session.touchTimer = null;
          activate();
        }, TOUCH_LONG_PRESS_MS);
      }

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('blur', onBlur);
      window.addEventListener('contextmenu', onContextMenu, true);

      detachListenersRef.current = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('contextmenu', onContextMenu, true);
      };
    },
    [cleanupSession, clearSettleAnimation, containerRef, disabled, itemCount],
  );

  return {
    draggingId,
    settlingId,
    settlingMode,
    isReordering: draggingId !== null || settlingId !== null,
    shifts,
    pocket,
    handleTabPointerDown,
    handleClickCapture,
  };
}
