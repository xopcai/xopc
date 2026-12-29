import { animate } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { cn } from '@/lib/cn';
import {
  prefersReducedMotion,
  resolveScaledDuration,
  resolveScaledSpring,
  UI_SPRING,
  useAnimationSpeed,
} from '@/lib/motion';

const STEP_SWAP_DURATION_MS = 180;

interface TextSnapshot {
  key: string;
  text: string;
}

export interface StepTextCrossfadeProps {
  text: string;
  transitionKey: string;
  active?: boolean;
  shimmerPaused?: boolean;
  className?: string;
}

/**
 * Vertically crossfades active step labels (`±8px` + `blur(2px)`) when the running
 * step changes, paired with a directional masked highlight sweep across the text.
 */
export function StepTextCrossfade({
  text,
  transitionKey,
  active = false,
  shimmerPaused = false,
  className,
}: StepTextCrossfadeProps) {
  const speed = useAnimationSpeed();
  const [current, setCurrent] = useState<TextSnapshot>(() => ({ key: transitionKey, text }));
  const [outgoing, setOutgoing] = useState<TextSnapshot | null>(null);
  const [animatingIn, setAnimatingIn] = useState(false);
  const currentRef = useRef<TextSnapshot>({ key: transitionKey, text });
  const speedRef = useRef(speed);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const previous = currentRef.current;
    if (transitionKey === previous.key && text === previous.text) return;
    const nextSnapshot: TextSnapshot = { key: transitionKey, text };
    currentRef.current = nextSnapshot;
    if (prefersReducedMotion()) {
      setCurrent(nextSnapshot);
      setOutgoing(null);
      setAnimatingIn(false);
      return;
    }

    setOutgoing(previous);
    setCurrent(nextSnapshot);
    setAnimatingIn(true);
  }, [transitionKey, text]);

  useEffect(() => {
    if (!outgoing && !animatingIn) return;
    const swapMs = Math.round(resolveScaledDuration(STEP_SWAP_DURATION_MS, speedRef.current));
    const timer = window.setTimeout(() => {
      setOutgoing(null);
      setAnimatingIn(false);
    }, swapMs + 20);
    return () => window.clearTimeout(timer);
  }, [animatingIn, current.key, outgoing]);

  const swapDurationMs = Math.round(resolveScaledDuration(STEP_SWAP_DURATION_MS, speed));

  return (
    <span
      data-step-text-crossfade={outgoing ? 'swapping' : 'idle'}
      className={cn('relative inline-grid min-w-0 max-w-full align-bottom', className)}
    >
      {outgoing ? (
        <span
          key={`out:${outgoing.key}`}
          aria-hidden="true"
          data-step-text-outgoing=""
          style={{ animationDuration: `${swapDurationMs}ms` }}
          className="xopc-step-text-out pointer-events-none col-start-1 row-start-1 block min-w-0 truncate"
        >
          {outgoing.text}
        </span>
      ) : null}
      <span
        key={`in:${current.key}`}
        data-step-text-current=""
        style={animatingIn ? { animationDuration: `${swapDurationMs}ms` } : undefined}
        className={cn(
          'relative col-start-1 row-start-1 block min-w-0 truncate',
          animatingIn && 'xopc-step-text-in',
        )}
      >
        <span className="block min-w-0 truncate">{current.text}</span>
        {active ? (
          <span
            aria-hidden="true"
            data-step-shimmer=""
            data-ambient-paused={shimmerPaused ? 'true' : undefined}
            className="xopc-step-shimmer-band pointer-events-none absolute inset-0 block min-w-0 truncate"
          >
            {current.text}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * Coordinates horizontal width FLIP (and optional vertical height FLIP) on the
 * exact same physical `UI_SPRING` as `ChatHeightMotion`, locking inner row width
 * mid-flight so wrapped lines never reflow or jump while collapsing.
 */
export function useDualAxisDisclosureFlip({
  containerRef,
  innerRowsRef,
  expanded,
  animateHeight = false,
  onSetExpanded,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  innerRowsRef?: RefObject<HTMLDivElement | null>;
  expanded: boolean;
  /** Also spring-interpolate container height in lockstep with width on `UI_SPRING`. */
  animateHeight?: boolean;
  onSetExpanded: (next: boolean) => void;
}) {
  const speed = useAnimationSpeed();
  const pendingFlipRef = useRef<{
    containerWidth: number;
    containerHeight: number;
    innerWidth: number;
  } | null>(null);

  const toggleWithFlip = useCallback(
    (next: boolean) => {
      if (next === expanded) return;
      const container = containerRef.current;
      const inner = innerRowsRef?.current ?? null;
      if (container && !prefersReducedMotion()) {
        const rect = container.getBoundingClientRect();
        pendingFlipRef.current = {
          containerWidth: rect.width,
          containerHeight: rect.height,
          innerWidth: inner ? inner.getBoundingClientRect().width : 0,
        };
      } else {
        pendingFlipRef.current = null;
      }
      onSetExpanded(next);
    },
    [containerRef, expanded, innerRowsRef, onSetExpanded],
  );

  useLayoutEffect(() => {
    const snapshot = pendingFlipRef.current;
    pendingFlipRef.current = null;
    const container = containerRef.current;
    if (!snapshot || !container || prefersReducedMotion()) return;

    const toRect = container.getBoundingClientRect();
    const fromWidth = snapshot.containerWidth;
    const toWidth = toRect.width;
    const fromHeight = snapshot.containerHeight;
    const toHeight = toRect.height;

    const shouldAnimateWidth = fromWidth > 0 && toWidth > 0 && Math.abs(fromWidth - toWidth) >= 0.5;
    const shouldAnimateHeight = animateHeight
      && fromHeight > 0
      && toHeight > 0
      && Math.abs(fromHeight - toHeight) >= 0.5;
    if (!shouldAnimateWidth && !shouldAnimateHeight) return;

    const inner = innerRowsRef?.current ?? null;
    const lockedInnerWidth = expanded
      ? (inner?.getBoundingClientRect().width ?? 0)
      : snapshot.innerWidth;
    if (shouldAnimateWidth && inner && lockedInnerWidth > 0) {
      inner.style.width = `${lockedInnerWidth}px`;
    }

    const prevOverflow = container.style.overflow;
    const spring = resolveScaledSpring(UI_SPRING, speed);
    const controls: Array<{ stop: () => void }> = [];
    let pendingCount = (shouldAnimateWidth ? 1 : 0) + (shouldAnimateHeight ? 1 : 0);
    let finished = false;
    let fallbackTimer: number | undefined;

    const clearStyles = () => {
      if (shouldAnimateWidth) {
        container.style.width = '';
        container.removeAttribute('data-disclosure-width-animating');
      }
      if (shouldAnimateHeight) {
        container.style.height = '';
        container.style.overflow = prevOverflow;
        container.removeAttribute('data-local-height-motion');
      }
      if (inner) inner.style.width = '';
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      for (const ctrl of controls) ctrl.stop();
      clearStyles();
    };

    const onAxisComplete = () => {
      pendingCount -= 1;
      if (pendingCount <= 0) finish();
    };

    if (shouldAnimateWidth) {
      container.setAttribute('data-disclosure-width-animating', 'true');
      container.style.width = `${fromWidth}px`;
      controls.push(
        animate(fromWidth, toWidth, {
          ...spring,
          onUpdate: (latest) => {
            container.style.width = `${latest}px`;
          },
          onComplete: onAxisComplete,
        }),
      );
    }

    if (shouldAnimateHeight) {
      container.setAttribute('data-local-height-motion', 'true');
      container.style.overflow = 'hidden';
      container.style.height = `${fromHeight}px`;
      controls.push(
        animate(fromHeight, toHeight, {
          ...spring,
          onUpdate: (latest) => {
            container.style.height = `${latest}px`;
          },
          onComplete: onAxisComplete,
        }),
      );
    }

    // Safety net for background tabs where rAF may be throttled.
    fallbackTimer = window.setTimeout(finish, Math.round(resolveScaledDuration(550, speed)));

    return finish;
  }, [animateHeight, containerRef, expanded, innerRowsRef, speed]);

  return { toggleWithFlip };
}
