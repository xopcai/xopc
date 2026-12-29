import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

/** Supported global animation playback multipliers (0.1x for frame-by-frame motion QA). */
export const ANIMATION_SPEEDS = [0.1, 0.25, 0.5, 1, 1.5, 2] as const;
export type AnimationSpeed = (typeof ANIMATION_SPEEDS)[number];

const STORAGE_KEY = 'xopc:animation-speed';

export interface PhysicalSpring {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

type SpeedListener = (speed: AnimationSpeed) => void;

const listeners = new Set<SpeedListener>();
let currentGlobalSpeed: AnimationSpeed | null = null;
let mountedProviderCount = 0;

function normalizeSpeed(value: unknown): AnimationSpeed {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (Number.isFinite(numeric)) {
    for (const candidate of ANIMATION_SPEEDS) {
      if (Math.abs(candidate - numeric) < 1e-6) return candidate;
    }
  }
  return 1;
}

function readPersistedSpeed(): AnimationSpeed {
  if (typeof window === 'undefined') return 1;
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return 1;
    return normalizeSpeed(raw);
  } catch {
    return 1;
  }
}

/** Current global animation speed multiplier for imperative (non-React) motion runtimes. */
export function getGlobalAnimationSpeed(): AnimationSpeed {
  if (currentGlobalSpeed === null) {
    currentGlobalSpeed = readPersistedSpeed();
  }
  return currentGlobalSpeed;
}

/** Update the global animation speed multiplier across React and imperative motion drivers. */
export function setGlobalAnimationSpeed(next: number): AnimationSpeed {
  const normalized = normalizeSpeed(next);
  currentGlobalSpeed = normalized;
  if (typeof window !== 'undefined') {
    try {
      if (normalized === 1) {
        window.localStorage?.removeItem(STORAGE_KEY);
      } else {
        window.localStorage?.setItem(STORAGE_KEY, String(normalized));
      }
    } catch {
      // Ignore storage failures in restricted browsing contexts.
    }
  }
  for (const listener of listeners) {
    listener(normalized);
  }
  return normalized;
}

/**
 * Scales a physical spring to play at `speed` times its natural pace while keeping
 * the exact damping ratio ζ invariant.
 *
 * Running `x(t)` at `speed` gives `x(speed · t)`, whose differential equation has
 * stiffness scaled by `speed²` and damping scaled by `speed`.
 */
export function scaleSpringToSpeed<TSpring extends PhysicalSpring>(
  spring: TSpring,
  speed: number,
): TSpring {
  if (!Number.isFinite(speed) || speed <= 0 || speed === 1) {
    return spring;
  }
  const baseRestSpeed = (spring as { restSpeed?: number }).restSpeed;
  return {
    ...spring,
    stiffness: spring.stiffness * speed * speed,
    damping: spring.damping * speed,
    ...(baseRestSpeed !== undefined ? { restSpeed: baseRestSpeed * speed } : { restSpeed: 2 * speed }),
  };
}

/** Scales a wall-clock duration (seconds or ms) inversely by the active playback speed. */
export function scaleDurationToSpeed(duration: number, speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0 || speed === 1) {
    return duration;
  }
  return duration / speed;
}

interface AnimationSpeedContextValue {
  speed: AnimationSpeed;
  setSpeed: (next: AnimationSpeed) => void;
}

const AnimationSpeedContext = createContext<AnimationSpeedContextValue>({
  speed: 1,
  setSpeed: () => {},
});

declare global {
  interface Window {
    __xopcMotion?: {
      readonly speeds: readonly AnimationSpeed[];
      getSpeed: () => AnimationSpeed;
      setSpeed: (next: number) => AnimationSpeed;
    };
  }
}

export function AnimationSpeedProvider({
  children,
  initialSpeed,
}: {
  children: ReactNode;
  initialSpeed?: AnimationSpeed;
}) {
  const [speed, setSpeedState] = useState<AnimationSpeed>(() => initialSpeed ?? getGlobalAnimationSpeed());

  useEffect(() => {
    if (initialSpeed !== undefined) {
      currentGlobalSpeed = initialSpeed;
    } else if (currentGlobalSpeed === null) {
      currentGlobalSpeed = speed;
    }
    mountedProviderCount += 1;
    const onSpeedChange: SpeedListener = (next) => setSpeedState(next);
    listeners.add(onSpeedChange);
    if (typeof window !== 'undefined') {
      window.__xopcMotion = {
        speeds: ANIMATION_SPEEDS,
        getSpeed: getGlobalAnimationSpeed,
        setSpeed: setGlobalAnimationSpeed,
      };
    }
    return () => {
      listeners.delete(onSpeedChange);
      mountedProviderCount = Math.max(0, mountedProviderCount - 1);
      if (mountedProviderCount === 0 && typeof window !== 'undefined') {
        delete window.__xopcMotion;
      }
    };
  }, [initialSpeed, speed]);

  const setSpeed = useCallback((next: AnimationSpeed) => {
    setGlobalAnimationSpeed(next);
  }, []);

  const value = useMemo(() => ({ speed, setSpeed }), [speed, setSpeed]);

  return (
    <AnimationSpeedContext.Provider value={value}>
      {children}
    </AnimationSpeedContext.Provider>
  );
}

/** Reads the active global animation playback speed multiplier (defaults to 1). */
export function useAnimationSpeed(): AnimationSpeed {
  return useContext(AnimationSpeedContext).speed;
}

/** Reads and updates the global animation playback speed multiplier. */
export function useAnimationSpeedControl(): AnimationSpeedContextValue {
  return useContext(AnimationSpeedContext);
}
