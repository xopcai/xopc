import { getGlobalAnimationSpeed, prefersReducedMotion, resolveScaledDuration, type AnimationSpeed } from '@/lib/motion';

const COMPOSER_FRAME_SELECTOR = '[data-chat-composer-frame]';
const COMPOSER_EDITOR_SELECTOR = '[contenteditable="true"], [role="textbox"], textarea';

const DRAFT_FLY_IN_DURATION_MS = 520;
const DRAFT_FLY_IN_COMMIT_RATIO = 0.78;
const DRAFT_LANDING_GLOW_DURATION_MS = 380;
const ARC_STEPS = 20;

interface Point {
  x: number;
  y: number;
}

function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const inv = 1 - t;
  const inv2 = inv * inv;
  const t2 = t * t;
  return {
    x: inv2 * inv * p0.x + 3 * inv2 * t * p1.x + 3 * inv * t2 * p2.x + t2 * t * p3.x,
    y: inv2 * inv * p0.y + 3 * inv2 * t * p1.y + 3 * inv * t2 * p2.y + t2 * t * p3.y,
  };
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Pure parabolic arc keyframe generator for reverse draft fly-in into the composer. */
export function buildDraftFlyInKeyframes(source: DOMRectReadOnly, target: DOMRectReadOnly): Keyframe[] {
  const start: Point = { x: source.left, y: source.top };
  const end: Point = { x: target.left + 8, y: target.top + Math.min(12, Math.max(0, target.height * 0.2)) };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lift = Math.min(56, Math.max(18, Math.abs(dy) * 0.22 + Math.abs(dx) * 0.08));

  const controlA: Point = { x: start.x + dx * 0.28, y: Math.min(start.y, end.y) - lift };
  const controlB: Point = { x: start.x + dx * 0.76, y: end.y - lift * 0.45 };

  const frames: Keyframe[] = [];
  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = i / ARC_STEPS;
    const eased = smoothstep(t);
    const point = cubicBezier(start, controlA, controlB, end, eased);
    const tx = Number((point.x - start.x).toFixed(2));
    const ty = Number((point.y - start.y).toFixed(2));
    const scale = Number((1 - 0.14 * eased).toFixed(3));
    const opacity = t < 0.84 ? 1 : Number(Math.max(0, 1 - (t - 0.84) / 0.16).toFixed(3));
    frames.push({
      offset: Number(t.toFixed(4)),
      transform: `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`,
      opacity,
    });
  }
  return frames;
}

function pulseComposerLandingGlow(frame: HTMLElement | null, speed: AnimationSpeed): void {
  if (!frame || typeof frame.animate !== 'function') return;
  const duration = Math.round(resolveScaledDuration(DRAFT_LANDING_GLOW_DURATION_MS, speed));
  try {
    frame.animate(
      [
        { boxShadow: '0 0 0 0px color-mix(in srgb, var(--color-accent) 0%, transparent)' },
        { boxShadow: '0 0 0 3px color-mix(in srgb, var(--color-accent) 28%, transparent)', offset: 0.35 },
        { boxShadow: '0 0 0 0px color-mix(in srgb, var(--color-accent) 0%, transparent)' },
      ],
      { duration, easing: 'ease-out' },
    );
  } catch {
    // Ignore unsupported animation errors in headless environments.
  }
}

export interface ComposerDraftFlyInOptions {
  text: string;
  sourceElement?: HTMLElement | null;
  composerContainer?: HTMLElement | null;
  onCommit: () => void;
}

/**
 * Flies a lightweight glass text capsule from an external suggestion/card along a
 * cubic-bezier arc into the composer input, committing the draft text near landing
 * with a subtle focus-ring glow. Falls back immediately when reduced motion is on
 * or layout geometry is unavailable.
 */
export function launchComposerDraftFlyIn({
  text,
  sourceElement,
  composerContainer,
  onCommit,
}: ComposerDraftFlyInOptions): () => void {
  const preview = text.trim().replace(/\s+/g, ' ');
  if (!preview || !sourceElement || typeof document === 'undefined' || prefersReducedMotion()) {
    onCommit();
    return () => {};
  }

  const composerFrame = composerContainer?.querySelector<HTMLElement>(COMPOSER_FRAME_SELECTOR)
    ?? composerContainer
    ?? document.querySelector<HTMLElement>(COMPOSER_FRAME_SELECTOR);
  const targetInput = composerFrame?.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR) ?? composerFrame;
  if (!targetInput) {
    onCommit();
    return () => {};
  }

  const sourceRect = sourceElement.getBoundingClientRect();
  const targetRect = targetInput.getBoundingClientRect();
  const usableSource = sourceRect.width > 0 && sourceRect.height > 0;
  const usableTarget = targetRect.width > 0 && targetRect.height > 0;
  if (!usableSource || !usableTarget) {
    onCommit();
    return () => {};
  }

  const capsule = document.createElement('div');
  capsule.dataset.composerDraftFlyIn = 'true';
  capsule.setAttribute('aria-hidden', 'true');
  capsule.textContent = preview.length > 96 ? `${preview.slice(0, 95)}…` : preview;
  const maxCapsuleWidth = Math.max(120, Math.min(targetRect.width, 360));
  Object.assign(capsule.style, {
    position: 'fixed',
    left: `${sourceRect.left}px`,
    top: `${sourceRect.top}px`,
    maxWidth: `${maxCapsuleWidth}px`,
    padding: '6px 12px',
    borderRadius: '14px',
    border: '1px solid var(--color-edge, rgba(148, 163, 184, 0.35))',
    backgroundColor: 'var(--color-surface-overlay, rgba(255, 255, 255, 0.92))',
    color: 'var(--color-fg, #0f172a)',
    fontSize: '0.875rem',
    lineHeight: '1.35',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    pointerEvents: 'none',
    zIndex: '80',
    boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)',
    backdropFilter: 'blur(12px)',
    transformOrigin: 'left top',
    willChange: 'transform, opacity',
  } satisfies Partial<CSSStyleDeclaration>);

  if (typeof capsule.animate !== 'function') {
    onCommit();
    return () => {};
  }

  document.body.append(capsule);

  const speed = getGlobalAnimationSpeed();
  const durationMs = Math.round(resolveScaledDuration(DRAFT_FLY_IN_DURATION_MS, speed));
  const commitDelayMs = Math.round(durationMs * DRAFT_FLY_IN_COMMIT_RATIO);
  const keyframes = buildDraftFlyInKeyframes(sourceRect, targetRect);

  let committed = false;
  let cleaned = false;
  const commitOnce = () => {
    if (committed) return;
    committed = true;
    onCommit();
    pulseComposerLandingGlow(composerFrame, speed);
  };

  let animation: Animation;
  try {
    animation = capsule.animate(keyframes, {
      duration: durationMs,
      easing: 'linear',
      fill: 'forwards',
    });
  } catch {
    capsule.remove();
    commitOnce();
    return () => {};
  }

  const commitTimer = window.setTimeout(commitOnce, commitDelayMs);
  const cleanup = (shouldCommit: boolean) => {
    if (cleaned) return;
    cleaned = true;
    window.clearTimeout(commitTimer);
    animation.cancel();
    capsule.remove();
    if (shouldCommit) {
      commitOnce();
    }
  };
  const fallbackTimer = window.setTimeout(() => cleanup(true), durationMs + 120);

  void animation.finished.then(
    () => {
      window.clearTimeout(fallbackTimer);
      cleanup(true);
    },
    () => {
      window.clearTimeout(fallbackTimer);
      cleanup(true);
    },
  );

  return () => {
    window.clearTimeout(fallbackTimer);
    cleanup(false);
  };
}
