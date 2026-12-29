import { mix } from 'motion/react';

export const CONTROL_GLOW_DURATION = 12;
export const CONTROL_GLOW_BURST_DURATION = 2.47;
export const CONTROL_GLOW_HANDOFF_DURATION = 0.25;

// Driven by Motion in JS so the expressive anticipatory curve works smoothly.
export const CONTROL_GLOW_BURST_EASE: [number, number, number, number] = [0.4, 0, -0.2, 1];

export interface ControlGlowLight {
  readonly proximity: number;
  readonly ambientMask: number;
}

/**
 * Computes sweep brightness and ambient fill along the 0..1 burst revolution.
 * At progress >= 1, settles seamlessly into the continuous cruise loop's start.
 */
export function controlGlowLight(progress: number, ambientBrightness: number): ControlGlowLight {
  if (progress >= 1) {
    return { proximity: 30 + 70 * ambientBrightness, ambientMask: 1 };
  }

  const entrance = Math.min(1, Math.max(0, progress / 0.06));
  const settle = Math.min(1, Math.max(0, (progress - 0.65) / 0.35));
  const blend = 1 - (1 - settle) ** 2;
  const brightness = entrance * (1 - (1 - ambientBrightness) * blend);

  return {
    proximity: 30 + 70 * brightness,
    ambientMask: (blend * ambientBrightness) / Math.max(brightness, 0.001),
  };
}

/** Blends the pending/requesting halo smoothly underneath the acquired burst sweep. */
export function blendControlGlowLight(light: ControlGlowLight, carry: number): ControlGlowLight {
  const sweep = (light.proximity - 30) / 70;
  const brightness = sweep + carry * (1 - sweep);
  const ambient = sweep * light.ambientMask;
  const combinedAmbient = ambient + carry * (1 - ambient);

  return {
    proximity: 30 + 70 * brightness,
    ambientMask: combinedAmbient / Math.max(brightness, 0.001),
  };
}

/** Cycles smoothly across a 3-color palette along periodic progress [0, ∞). */
export function controlGlowColor(
  progress: number,
  colors: readonly [string, string, string],
): string {
  const position = (((progress % 1) + 1) % 1) * 3;
  const index = Math.floor(position);
  return mix(colors[index], colors[(index + 1) % 3])(position % 1);
}

/**
 * Tracks pointer angle (shortest angular delta to prevent 360° wrap jumps)
 * and normalized edge proximity (0 inside center 40%, 1 on the border).
 */
export function pointerGlow(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  currentAngle: number,
): { angle: number; proximity: number } {
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  if (cx <= 0 || cy <= 0) {
    return { angle: currentAngle, proximity: 0 };
  }
  const dx = x - rect.left - cx;
  const dy = y - rect.top - cy;
  const kx = dx === 0 ? Infinity : cx / Math.abs(dx);
  const ky = dy === 0 ? Infinity : cy / Math.abs(dy);
  const edge = Math.min(1, Math.max(0, 1 / Math.min(kx, ky)));
  const rawAngle = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
  const delta = ((((rawAngle - currentAngle) % 360) + 540) % 360) - 180;

  return {
    angle: currentAngle + delta,
    proximity: Math.max(0, (edge - 0.4) / 0.6),
  };
}
