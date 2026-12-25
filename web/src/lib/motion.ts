import type { Transition } from 'motion/react';

/** Snappy critically-damped spring for UI pills, sheets, and indicators. */
export const UI_SPRING = {
  type: 'spring',
  stiffness: 400,
  damping: 48,
} as const satisfies Transition;

/** iOS-style navigation stack push/pop spring. */
export const NAV_SPRING = {
  type: 'spring',
  stiffness: 400,
  damping: 40,
  mass: 1,
} as const satisfies Transition;

/**
 * Physical spring parameters for outgoing message send-flight:
 * natural frequency ω = 22 rad/s, damping ratio ζ = 0.8 (subtle landing settle).
 */
export const SEND_FLIGHT_SPRING = {
  stiffness: 484,
  damping: 35.2,
  mass: 1,
} as const;

export const SEND_FLIGHT_SPRING_MS = 450;
export const SEND_FLIGHT_VERTICAL_LAG_MS = 95;
export const SEND_FLIGHT_TOTAL_MS = SEND_FLIGHT_SPRING_MS + SEND_FLIGHT_VERTICAL_LAG_MS;

export const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;
export const EASE_STANDARD = [0.25, 0.1, 0.25, 1] as const;

export const INSTANT_TRANSITION = { duration: 0 } as const satisfies Transition;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
