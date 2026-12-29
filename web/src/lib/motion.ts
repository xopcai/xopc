import type { Transition } from 'motion/react';
import { useEffect, useState } from 'react';

import {
  getGlobalAnimationSpeed,
  scaleDurationToSpeed,
  scaleSpringToSpeed,
  type PhysicalSpring,
} from './animation-speed';

export {
  ANIMATION_SPEEDS,
  AnimationSpeedProvider,
  getGlobalAnimationSpeed,
  scaleDurationToSpeed,
  scaleSpringToSpeed,
  setGlobalAnimationSpeed,
  useAnimationSpeed,
  useAnimationSpeedControl,
  type AnimationSpeed,
  type PhysicalSpring,
} from './animation-speed';

export interface MotionSpring extends PhysicalSpring {
  readonly type: 'spring';
  readonly restDelta?: number;
  readonly restSpeed?: number;
}

/** Build a physical spring from natural angular frequency ω (rad/s) and damping ratio ζ. */
export function springFromFrequency(frequency: number, dampingRatio = 1): MotionSpring {
  return {
    type: 'spring',
    stiffness: frequency * frequency,
    damping: 2 * dampingRatio * frequency,
    mass: 1,
    restDelta: 0.1,
    restSpeed: 1,
  };
}

/**
 * Convert a perceived settling duration T (seconds) and damping ratio ζ into
 * natural angular frequency ω = 4.6 / (ζ · T) (step response within 1% at T).
 */
export function springFrequencyFromDuration(durationSeconds: number, dampingRatio: number): number {
  return 4.6 / (Math.max(dampingRatio, 0.01) * Math.max(durationSeconds, 0.01));
}

/** Build a physical spring from perceived settling duration T (seconds) and damping ratio ζ. */
export function springFromDuration(durationSeconds: number, dampingRatio: number): MotionSpring {
  return springFromFrequency(springFrequencyFromDuration(durationSeconds, dampingRatio), dampingRatio);
}

/** Normalized 0..1 progress spring with fine rest thresholds so overshoot is never clipped early. */
export function progressSpringFromDuration(durationSeconds: number, dampingRatio: number): MotionSpring {
  return {
    ...springFromDuration(durationSeconds, dampingRatio),
    restDelta: 0.0005,
    restSpeed: 0.005,
  };
}

/** Snappy critically-damped spring for UI pills, sheets, and indicators. */
export const UI_SPRING = {
  type: 'spring',
  stiffness: 400,
  damping: 48,
  mass: 1,
} as const satisfies MotionSpring;

/** Stack push/pop navigation spring (smooth critically-damped settle). */
export const NAV_SPRING = {
  type: 'spring',
  stiffness: 400,
  damping: 40,
  mass: 1,
} as const satisfies MotionSpring;

/** General chat row layout & scroll catch-up springs. */
export const CHAT_LAYOUT_SPRING = springFromFrequency(28, 1);
export const CHAT_SCROLL_SPRING = springFromFrequency(25, 1);

/** Incoming assistant message layout spring (0.45s, ζ = 0.82) & fade. */
export const CHAT_INCOMING_LAYOUT_SPRING = springFromDuration(0.45, 0.82);
export const CHAT_INCOMING_FADE = { duration: 0.3, ease: 'easeOut' as const };

/** Typing indicator → first reply hand-off list push (0.35s, ζ = 0.9) & crossfade. */
export const CHAT_REPLY_LIST_PUSH_SPRING = springFromDuration(0.35, 0.9);
export const CHAT_REPLY_FADE = { duration: 0.2, ease: 'easeOut' as const };

/** Single-line reply reveal from typing bubble dimensions. */
export const CHAT_SINGLE_LINE_EXPAND = {
  outline: progressSpringFromDuration(0.3, 0.85),
  textFade: { delay: 0.04, duration: 0.12, ease: 'easeOut' as const },
  typingFade: { duration: 0.12, ease: 'easeOut' as const },
  popMinimumGrowthPx: 24,
  popScale: 0.95,
  pop: progressSpringFromDuration(0.4, 0.6),
} as const;

/** Middle-list message insertion spring whose duration scales linearly with travel distance. */
export const CHAT_MIDDLE_INSERT = {
  fade: { delay: 0.05, duration: 0.2, ease: 'easeOut' as const },
  dampingRatio: 0.9,
  shortDistancePx: 240,
  longDistancePx: 720,
  shortDurationSeconds: 0.35,
  longDurationSeconds: 0.55,
} as const;

export function middleInsertDurationSeconds(distancePx: number): number {
  const { shortDistancePx, longDistancePx, shortDurationSeconds, longDurationSeconds } = CHAT_MIDDLE_INSERT;
  const fraction = Math.min(Math.max((distancePx - shortDistancePx) / (longDistancePx - shortDistancePx), 0), 1);
  return shortDurationSeconds + fraction * (longDurationSeconds - shortDurationSeconds);
}

export function middleInsertSpring(distancePx: number): MotionSpring {
  return springFromDuration(middleInsertDurationSeconds(distancePx), CHAT_MIDDLE_INSERT.dampingRatio);
}

/** Long-list scroll-to-bottom momentum relay thresholds. */
export const CHAT_SCROLL_CATCH_UP_TRIGGER_PX = 5_000;
export const CHAT_SCROLL_CATCH_UP_DISTANCE_PX = 3_000;
export const CHAT_SCROLL_CATCH_UP_VELOCITY_VIEWPORTS_PER_SECOND = 2;

/**
 * Physical spring parameters for outgoing message send-flight:
 * natural frequency ω = 22 rad/s, damping ratio ζ = 0.8 (subtle landing settle).
 */
export const SEND_FLIGHT_SPRING = {
  stiffness: 484,
  damping: 35.2,
  mass: 1,
} as const satisfies PhysicalSpring;

export const SEND_FLIGHT_SPRING_MS = 450;
export const SEND_FLIGHT_VERTICAL_LAG_MS = 100;
export const SEND_FLIGHT_TOTAL_MS = SEND_FLIGHT_SPRING_MS + SEND_FLIGHT_VERTICAL_LAG_MS;
export const SEND_FLIGHT_TAIL_FADE_START = 0.72;

export const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;
export const EASE_STANDARD = [0.25, 0.1, 0.25, 1] as const;

export const INSTANT_TRANSITION = { duration: 0 } as const satisfies Transition;

/** Scale a Motion spring using the active (or explicit) animation speed multiplier. */
export function resolveScaledSpring<TSpring extends PhysicalSpring>(
  spring: TSpring,
  speed = getGlobalAnimationSpeed(),
): TSpring {
  return scaleSpringToSpeed(spring, speed);
}

/** Scale a duration (seconds or ms) using the active (or explicit) animation speed multiplier. */
export function resolveScaledDuration(
  duration: number,
  speed = getGlobalAnimationSpeed(),
): number {
  return scaleDurationToSpeed(duration, speed);
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Reactive reduced-motion hook safe in jsdom environments where `matchMedia` may omit `addEventListener`. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(Boolean(mq.matches));
    if (typeof mq.addEventListener !== 'function') return;
    const onChange = (event: MediaQueryListEvent) => setReduced(Boolean(event.matches));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
