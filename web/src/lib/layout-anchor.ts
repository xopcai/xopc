import { animate, useMotionValue, type MotionValue } from 'motion/react';
import { useLayoutEffect, useRef, type RefObject } from 'react';

import {
  prefersReducedMotion,
  resolveScaledSpring,
  UI_SPRING,
  useAnimationSpeed,
  type MotionSpring,
} from '@/lib/motion';

export interface LayoutAnchorBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Measures an element's layout coordinates relative to an ancestor container using
 * pure `offsetLeft / offsetTop / offsetParent` traversal (unaffected by ancestor
 * CSS transforms or in-flight animations).
 */
export function measureOffsetBounds(
  element: HTMLElement | null,
  container: HTMLElement | null,
  inset = 0,
): LayoutAnchorBounds | null {
  if (!element || !container || element.offsetWidth <= 0 || element.offsetHeight <= 0) {
    return null;
  }

  let x = 0;
  let y = 0;
  let cursor: HTMLElement | null = element;
  let reachedContainer = false;

  while (cursor) {
    if (cursor === container) {
      reachedContainer = true;
      break;
    }
    x += cursor.offsetLeft;
    y += cursor.offsetTop;
    cursor = cursor.offsetParent as HTMLElement | null;
  }

  if (!reachedContainer) {
    if (!container.contains(element)) {
      return null;
    }
    if (element.offsetParent !== null) {
      let cx = 0;
      let cy = 0;
      let containerCursor: HTMLElement | null = container;
      while (containerCursor) {
        cx += containerCursor.offsetLeft;
        cy += containerCursor.offsetTop;
        containerCursor = containerCursor.offsetParent as HTMLElement | null;
      }
      x -= cx;
      y -= cy;
    }
  }

  return {
    x: x + inset,
    y: y + inset,
    width: Math.max(0, element.offsetWidth - inset * 2),
    height: Math.max(0, element.offsetHeight - inset * 2),
  };
}

export interface ZeroRenderLayoutAnchor {
  readonly x: MotionValue<number>;
  readonly y: MotionValue<number>;
  readonly width: MotionValue<number>;
  readonly height: MotionValue<number>;
  readonly opacity: MotionValue<number>;
  readonly sync: () => void;
}

/**
 * Zero-re-render layout anchor tracker: drives MotionValues directly from
 * `offsetParent` layout coordinates via ResizeObserver + MutationObserver + scroll + resize,
 * avoiding React state updates during layout glides.
 */
export function useZeroRenderLayoutAnchor({
  containerRef,
  targetSelector,
  inset = 0,
  spring = UI_SPRING,
  syncKey,
}: {
  containerRef: RefObject<HTMLElement | null>;
  targetSelector: string;
  inset?: number;
  spring?: MotionSpring;
  syncKey?: unknown;
}): ZeroRenderLayoutAnchor {
  const speed = useAnimationSpeed();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const width = useMotionValue(0);
  const height = useMotionValue(0);
  const opacity = useMotionValue(0);

  const initializedRef = useRef(false);
  const lastBoundsRef = useRef<LayoutAnchorBounds | null>(null);
  const controlsRef = useRef<Array<{ stop: () => void }>>([]);

  const syncRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const stopAnimations = () => {
      for (const ctrl of controlsRef.current) ctrl.stop();
      controlsRef.current = [];
    };

    let observedTarget: HTMLElement | null = null;
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => sync(true));
    resizeObserver?.observe(container);

    const sync = (immediate = false) => {
      const target = container.querySelector<HTMLElement>(targetSelector);
      if (resizeObserver && target !== observedTarget) {
        if (observedTarget) resizeObserver.unobserve(observedTarget);
        if (target) resizeObserver.observe(target);
        observedTarget = target;
      }
      const next = measureOffsetBounds(target, container, inset);

      if (!next) {
        stopAnimations();
        opacity.jump(0);
        initializedRef.current = false;
        lastBoundsRef.current = null;
        return;
      }

      const prev = lastBoundsRef.current;
      if (
        prev
        && prev.x === next.x
        && prev.y === next.y
        && prev.width === next.width
        && prev.height === next.height
      ) {
        return;
      }
      lastBoundsRef.current = next;

      stopAnimations();
      if (!initializedRef.current || immediate || prefersReducedMotion()) {
        initializedRef.current = true;
        x.jump(next.x);
        y.jump(next.y);
        width.jump(next.width);
        height.jump(next.height);
        opacity.jump(1);
        return;
      }

      const scaled = resolveScaledSpring(spring, speed);
      opacity.jump(1);
      controlsRef.current = [
        animate(x, next.x, scaled),
        animate(y, next.y, scaled),
        animate(width, next.width, scaled),
        animate(height, next.height, scaled),
      ];
    };

    syncRef.current = () => sync(false);
    sync(true);

    const mutationObserver = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => sync(false));
    mutationObserver?.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'aria-pressed', 'aria-current', 'data-active'],
    });

    const onResize = () => sync(true);
    window.addEventListener('resize', onResize, { passive: true });
    container.addEventListener('scroll', onResize, { passive: true });

    return () => {
      stopAnimations();
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', onResize);
      container.removeEventListener('scroll', onResize);
    };
  }, [containerRef, height, inset, opacity, speed, spring, syncKey, targetSelector, width, x, y]);

  return {
    x,
    y,
    width,
    height,
    opacity,
    sync: () => syncRef.current(),
  };
}

/**
 * Deterministic phase bucket (`0 .. buckets - 1`) for multi-item ambient / edit-mode
 * micro-animations so adjacent cards never oscillate in robotic unison.
 */
export function staggerPhaseIndex(id: string, buckets = 10): number {
  const safeBuckets = Math.max(1, Math.floor(buckets));
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % safeBuckets;
}

/** Negative CSS `animation-delay` (ms) derived deterministically from an item's stable ID. */
export function staggerPhaseDelayMs(id: string, periodMs: number, buckets = 10): number {
  const bucket = staggerPhaseIndex(id, buckets);
  return -Math.round((bucket / Math.max(1, buckets)) * periodMs);
}
