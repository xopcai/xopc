import {
  SEND_FLIGHT_SPRING,
  SEND_FLIGHT_TOTAL_MS,
  SEND_FLIGHT_VERTICAL_LAG_MS,
} from '@/lib/motion';

export type SendFlightRadii = readonly [number, number, number, number];

export interface SendFlightBox {
  readonly centerX: number;
  readonly centerY: number;
  readonly width: number;
  readonly height: number;
  readonly radii: SendFlightRadii;
}

export interface SendFlightFrame {
  readonly transform: string;
  readonly contentTransform: string;
  readonly borderRadius: string;
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface SendFlightMorphKeyframes {
  readonly bubbleFrames: Keyframe[];
  readonly contentFrames: Keyframe[];
}

const KEYFRAME_STEPS = 24;
const MIN_SAFE_SCALE = 0.05;
const DEFAULT_COMPOSER_RADIUS_PX = 18;

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function roundTo(value: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function parseRadiusPx(raw: string, width: number, height: number): number {
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  if (raw.includes('%')) {
    return (Math.min(width, height) * parsed) / 100;
  }
  return parsed;
}

/** Read computed corner radii (top-left, top-right, bottom-right, bottom-left) in CSS pixels. */
export function readSendFlightRadii(
  style: CSSStyleDeclaration | null,
  width: number,
  height: number,
  fallback = DEFAULT_COMPOSER_RADIUS_PX,
): SendFlightRadii {
  if (!style) return [fallback, fallback, fallback, fallback];
  const tl = parseRadiusPx(style.borderTopLeftRadius, width, height);
  const tr = parseRadiusPx(style.borderTopRightRadius, width, height);
  const br = parseRadiusPx(style.borderBottomRightRadius, width, height);
  const bl = parseRadiusPx(style.borderBottomLeftRadius, width, height);
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    return [fallback, fallback, fallback, fallback];
  }
  return [tl, tr, br, bl];
}

export function toSendFlightBox(
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>,
  radii: SendFlightRadii = [
    DEFAULT_COMPOSER_RADIUS_PX,
    DEFAULT_COMPOSER_RADIUS_PX,
    DEFAULT_COMPOSER_RADIUS_PX,
    DEFAULT_COMPOSER_RADIUS_PX,
  ],
): SendFlightBox {
  const width = Math.max(0, rect.right - rect.left);
  const height = Math.max(0, rect.bottom - rect.top);
  return {
    centerX: rect.left + width / 2,
    centerY: rect.top + height / 2,
    width,
    height,
    radii,
  };
}

/**
 * Closed-form unit step response for an underdamped spring (ζ < 1) starting
 * from rest at 0 and settling to 1 with subtle natural overshoot.
 */
export function sampleSendFlightSpring(timeSec: number): number {
  if (timeSec <= 0) return 0;
  const { stiffness: k, damping: c, mass: m } = SEND_FLIGHT_SPRING;
  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const sqrtOneMinusZetaSq = Math.sqrt(Math.max(1e-6, 1 - zeta * zeta));
  const omegaD = omega0 * sqrtOneMinusZetaSq;
  const decay = Math.exp(-zeta * omega0 * timeSec);
  return 1 - decay * (Math.cos(omegaD * timeSec) + (zeta / sqrtOneMinusZetaSq) * Math.sin(omegaD * timeSec));
}

/**
 * Non-linear text alignment decay `(1 - q) * (1 - q^4)`:
 * holds the composer text inset through early flight and settles smoothly
 * with zero value and zero slope upon arrival (including through overshoot).
 */
export function computeSendFlightTextOffsetDecay(horizontalProgress: number): number {
  const q = clamp01(horizontalProgress);
  return (1 - q) * (1 - q ** 4);
}

/**
 * Computes a single frame of the box-morphing send flight:
 * - Translates center along dual-channel L-trajectory (horizontal leads, vertical lags).
 * - Scales the bubble box from composer dimensions to final bubble dimensions.
 * - Pre-divides corner radii by `(scaleX, scaleY)` via elliptical `border-radius` so corners
 *   render circular throughout non-uniform scaling.
 * - Applies inverse `scale(1 / scaleX, 1 / scaleY)` to inner content so text never squashes or re-wraps.
 */
export function buildSendFlightFrame(
  from: SendFlightBox,
  to: SendFlightBox,
  horizontal: number,
  vertical: number,
  initialTextOffsetPx = 0,
): SendFlightFrame {
  const safeToW = Math.max(1, to.width);
  const safeToH = Math.max(1, to.height);
  const width = Math.max(1, lerp(from.width, safeToW, horizontal));
  const height = Math.max(1, lerp(from.height, safeToH, vertical));

  const scaleX = Math.max(MIN_SAFE_SCALE, width / safeToW);
  const scaleY = Math.max(MIN_SAFE_SCALE, height / safeToH);

  const tx = lerp(from.centerX, to.centerX, horizontal) - to.centerX;
  const ty = lerp(from.centerY, to.centerY, vertical) - to.centerY;

  const radii: SendFlightRadii = [
    Math.max(0, lerp(from.radii[0], to.radii[0], horizontal)),
    Math.max(0, lerp(from.radii[1], to.radii[1], horizontal)),
    Math.max(0, lerp(from.radii[2], to.radii[2], horizontal)),
    Math.max(0, lerp(from.radii[3], to.radii[3], horizontal)),
  ];

  const hRadii = radii.map((r) => `${roundTo(r / scaleX, 2)}px`).join(' ');
  const vRadii = radii.map((r) => `${roundTo(r / scaleY, 2)}px`).join(' ');

  const textDecay = computeSendFlightTextOffsetDecay(horizontal);
  const textShiftX = roundTo((initialTextOffsetPx * textDecay) / scaleX, 2);
  const invX = roundTo(1 / scaleX, 4);
  const invY = roundTo(1 / scaleY, 4);

  return {
    transform: `translate3d(${roundTo(tx, 2)}px, ${roundTo(ty, 2)}px, 0) scale(${roundTo(scaleX, 4)}, ${roundTo(scaleY, 4)})`,
    contentTransform:
      Math.abs(textShiftX) > 0.01
        ? `translate3d(${textShiftX}px, 0, 0) scale(${invX}, ${invY})`
        : `scale(${invX}, ${invY})`,
    borderRadius: `${hRadii} / ${vRadii}`,
    scaleX,
    scaleY,
  };
}

/**
 * Pre-samples a two-channel L-shaped translation trajectory onto compositor keyframes.
 * Retained as a pure helper for translation-only fallbacks and geometric tests.
 */
export function buildSendFlightKeyframes(dx: number, dy: number): Keyframe[] {
  const frames: Keyframe[] = [];
  for (let i = 0; i <= KEYFRAME_STEPS; i++) {
    const progress = i / KEYFRAME_STEPS;
    const elapsedMs = progress * SEND_FLIGHT_TOTAL_MS;
    const isFinal = i === KEYFRAME_STEPS;
    const hx = isFinal ? 1 : sampleSendFlightSpring(elapsedMs / 1000);
    const hy = isFinal ? 1 : sampleSendFlightSpring(Math.max(0, elapsedMs - SEND_FLIGHT_VERTICAL_LAG_MS) / 1000);
    const x = isFinal ? 0 : roundTo(dx * (1 - hx), 2);
    const y = isFinal ? 0 : roundTo(dy * (1 - hy), 2);
    frames.push({
      offset: roundTo(progress, 4),
      transform: `translate3d(${x}px, ${y}px, 0)`,
    });
  }
  return frames;
}

/**
 * Pre-samples synchronized compositor keyframes for both the morphing bubble shell
 * and its inverse-scaled inner content layer.
 */
export function buildSendFlightMorphKeyframes(
  from: SendFlightBox,
  to: SendFlightBox,
  initialTextOffsetPx = 0,
): SendFlightMorphKeyframes {
  const bubbleFrames: Keyframe[] = [];
  const contentFrames: Keyframe[] = [];
  const finalRadii = to.radii.map((r) => `${roundTo(r, 2)}px`).join(' ');

  for (let i = 0; i <= KEYFRAME_STEPS; i++) {
    const progress = i / KEYFRAME_STEPS;
    const elapsedMs = progress * SEND_FLIGHT_TOTAL_MS;
    const isFinal = i === KEYFRAME_STEPS;
    const offset = roundTo(progress, 4);

    if (isFinal) {
      bubbleFrames.push({
        offset,
        transform: 'translate3d(0px, 0px, 0) scale(1, 1)',
        borderRadius: `${finalRadii} / ${finalRadii}`,
      });
      contentFrames.push({
        offset,
        transform: 'scale(1, 1)',
      });
      continue;
    }

    const horizontal = sampleSendFlightSpring(elapsedMs / 1000);
    const vertical = sampleSendFlightSpring(Math.max(0, elapsedMs - SEND_FLIGHT_VERTICAL_LAG_MS) / 1000);
    const frame = buildSendFlightFrame(from, to, horizontal, vertical, initialTextOffsetPx);

    bubbleFrames.push({
      offset,
      transform: frame.transform,
      borderRadius: frame.borderRadius,
    });
    contentFrames.push({
      offset,
      transform: frame.contentTransform,
    });
  }

  return { bubbleFrames, contentFrames };
}
