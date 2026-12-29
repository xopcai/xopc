import {
  animate,
  motion,
  useMotionTemplate,
  useMotionValue,
  useSpring,
  useTransform,
} from 'motion/react';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { cn } from '@/lib/cn';
import {
  resolveScaledDuration,
  resolveScaledSpring,
  useAnimationSpeed,
  usePrefersReducedMotion,
} from '@/lib/motion';
import { useAmbientAnimationActive } from '@/lib/use-ambient-animation-active';

import {
  blendControlGlowLight,
  CONTROL_GLOW_BURST_DURATION,
  CONTROL_GLOW_BURST_EASE,
  CONTROL_GLOW_DURATION,
  CONTROL_GLOW_HANDOFF_DURATION,
  controlGlowColor,
  controlGlowLight,
  pointerGlow,
} from './browser-control-glow-math';

export type BrowserAmbientTone = 'none' | 'blue' | 'amber' | 'human';

const PALETTES: Record<Exclude<BrowserAmbientTone, 'none'>, readonly [string, string, string]> = {
  human: ['#38bdf8', '#818cf8', '#c084fc'],
  blue: ['#3b82f6', '#38bdf8', '#6366f1'],
  amber: ['#f59e0b', '#fbbf24', '#fb923c'],
};

const FOLLOW_SPRING = { stiffness: 100, damping: 24, mass: 1 } as const;

export interface BrowserControlGlowProps {
  tone: BrowserAmbientTone;
  requesting?: boolean;
  /** Stage element whose pointer events drive the edge-follow spotlight with zero React re-renders. */
  pointerTargetRef?: RefObject<HTMLElement | null>;
  className?: string;
}

/**
 * Conic-gradient border control glow for the live browser stage:
 * - Pending/requesting: calm resting ambient ring.
 * - Active control: 250ms blend -> 2.47s clockwise burst sweep -> 12s continuous cruise
 *   + spring-tracked pointer edge-follow spotlight.
 */
export function BrowserControlGlow({
  tone,
  requesting = false,
  pointerTargetRef,
  className,
}: BrowserControlGlowProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const active = tone !== 'none';
  const ambientActive = useAmbientAnimationActive(rootRef, { enabled: active || requesting });
  const speed = useAnimationSpeed();
  const reducedMotion = usePrefersReducedMotion();

  const colors = tone === 'none' ? PALETTES.human : PALETTES[tone];
  const ambientBrightness = tone === 'human' ? 0.32 : tone === 'amber' ? 0.42 : 0.28;
  const pointerBrightness = 0.72;

  const progress = useMotionValue(0);
  const handoffBrightness = useMotionValue(0);
  const wasRequestingRef = useRef(false);
  const followSpringConfig = resolveScaledSpring(FOLLOW_SPRING, speed);
  const followAngle = useSpring(0, followSpringConfig);
  const followBrightness = useSpring(0, followSpringConfig);

  const turn = useTransform(progress, (v) => v * 360);
  const highlightColor = useTransform(() => controlGlowColor(progress.get(), colors));
  const light = useTransform(() =>
    blendControlGlowLight(
      controlGlowLight(progress.get(), ambientBrightness),
      handoffBrightness.get(),
    ),
  );
  const glowOpacity = useTransform(light, (v) => Math.min(1, Math.max(0.18, (v.proximity - 30) / 70)));
  const pointerOpacity = useTransform(() => (progress.get() < 1 ? 0 : followBrightness.get()));

  const conicBorderBackground = useMotionTemplate`conic-gradient(from ${turn}deg at 50% 50%, ${colors[0]}, ${colors[1]}, ${colors[2]}, ${colors[0]})`;
  const pointerSpotBackground = useMotionTemplate`conic-gradient(from ${followAngle}deg at 50% 50%, transparent 0deg, ${highlightColor} 22deg, transparent 48deg)`;

  const [phase, setPhase] = useState<'off' | 'pending' | 'burst' | 'rotating' | 'ambient'>('off');
  const burstPlayedToneRef = useRef<BrowserControlGlowProps['tone'] | null>(null);

  useEffect(() => {
    if (!active && !requesting) {
      setPhase('off');
      wasRequestingRef.current = false;
      burstPlayedToneRef.current = null;
      return;
    }

    const carry = active && wasRequestingRef.current ? ambientBrightness : 0;
    wasRequestingRef.current = requesting && !active;
    handoffBrightness.jump(carry);

    if (requesting && !active) {
      burstPlayedToneRef.current = null;
      progress.jump(1);
      setPhase('pending');
      return;
    }

    if (reducedMotion || !ambientActive) {
      handoffBrightness.jump(0);
      progress.jump(1);
      setPhase('ambient');
      return;
    }

    // Resuming after tab/viewport visibility pause: jump straight into steady rotation
    // instead of replaying the 2.47s acquisition burst.
    if (burstPlayedToneRef.current === tone) {
      handoffBrightness.jump(0);
      progress.jump(1);
      setPhase('rotating');
      const loop = animate(progress, 2, {
        duration: resolveScaledDuration(CONTROL_GLOW_DURATION, speed),
        ease: 'linear',
        repeat: Infinity,
      });
      return () => loop.stop();
    }

    progress.jump(0);
    setPhase('burst');

    let cancelled = false;
    let loop: { stop: () => void } | undefined;
    const handoff = carry > 0
      ? animate(handoffBrightness, 0, {
          duration: resolveScaledDuration(CONTROL_GLOW_HANDOFF_DURATION, speed),
          ease: 'easeOut',
        })
      : undefined;

    const burst = animate(progress, 1, {
      duration: resolveScaledDuration(CONTROL_GLOW_BURST_DURATION, speed),
      ease: CONTROL_GLOW_BURST_EASE,
      onComplete: () => {
        if (cancelled) return;
        burstPlayedToneRef.current = tone;
        progress.jump(1);
        setPhase('rotating');
        loop = animate(progress, 2, {
          duration: resolveScaledDuration(CONTROL_GLOW_DURATION, speed),
          ease: 'linear',
          repeat: Infinity,
        });
      },
    });

    return () => {
      cancelled = true;
      burst.stop();
      handoff?.stop();
      loop?.stop();
    };
  }, [
    active,
    ambientActive,
    ambientBrightness,
    handoffBrightness,
    progress,
    reducedMotion,
    requesting,
    speed,
    tone,
  ]);

  useEffect(() => {
    const resetFollow = () => {
      if (reducedMotion) {
        followBrightness.jump(0);
      } else {
        followBrightness.set(0);
      }
    };

    if (tone !== 'human') {
      resetFollow();
      return;
    }

    const target = pointerTargetRef?.current
      ?? rootRef.current?.closest<HTMLElement>('[data-managed-browser-stage]')
      ?? null;
    if (!target) {
      resetFollow();
      return;
    }

    const onPointerMove = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const rect = root.getBoundingClientRect();
      const tracked = pointerGlow(rect, event.clientX, event.clientY, followAngle.get());
      const nextBrightness = Math.max(0, pointerBrightness - ambientBrightness) * tracked.proximity;
      if (reducedMotion) {
        followAngle.jump(tracked.angle);
        followBrightness.jump(nextBrightness);
      } else {
        followAngle.set(tracked.angle);
        followBrightness.set(nextBrightness);
      }
    };

    target.addEventListener('pointermove', onPointerMove, { passive: true });
    target.addEventListener('pointerleave', resetFollow, { passive: true });
    target.addEventListener('pointercancel', resetFollow, { passive: true });
    return () => {
      target.removeEventListener('pointermove', onPointerMove);
      target.removeEventListener('pointerleave', resetFollow);
      target.removeEventListener('pointercancel', resetFollow);
      resetFollow();
    };
  }, [ambientBrightness, followAngle, followBrightness, pointerTargetRef, reducedMotion, tone]);

  if (!active && !requesting) return null;

  const maskCompositeStyle = {
    padding: '2px',
    WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
    WebkitMaskComposite: 'xor' as const,
    mask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
    maskComposite: 'exclude' as const,
  };

  return (
    <div
      ref={rootRef}
      data-overlay-ambient={tone !== 'none' ? tone : 'pending'}
      data-control-glow-phase={phase}
      className={cn(
        'pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-200',
        className,
      )}
    >
      {/* Conic border sweep layer */}
      <motion.div
        aria-hidden
        style={{
          ...maskCompositeStyle,
          background: conicBorderBackground,
          opacity: glowOpacity,
        }}
        className="pointer-events-none absolute inset-0"
      />

      {/* Pointer edge-follow spotlight layer (human control) */}
      {tone === 'human' ? (
        <motion.div
          aria-hidden
          data-control-glow-pointer=""
          style={{
            ...maskCompositeStyle,
            background: pointerSpotBackground,
            opacity: pointerOpacity,
          }}
          className="pointer-events-none absolute inset-0"
        />
      ) : null}

      {/* Soft inner edge halo */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-0 transition-shadow duration-200',
          tone === 'blue' && 'shadow-[inset_0_0_24px_rgba(59,130,246,0.16)]',
          tone === 'amber' && 'shadow-[inset_0_0_26px_rgba(245,158,11,0.22)]',
          tone === 'human' && 'shadow-[inset_0_0_24px_rgba(99,102,241,0.18)]',
        )}
      />
    </div>
  );
}
