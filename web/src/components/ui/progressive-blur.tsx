import type { CSSProperties } from 'react';

import { cn } from '@/lib/cn';

const GRADIENT_ANGLES = {
  top: 0,
  right: 90,
  bottom: 180,
  left: 270,
} as const;

export type ProgressiveBlurDirection = keyof typeof GRADIENT_ANGLES;

export interface ProgressiveBlurProps {
  /** Edge the blur intensifies toward. */
  direction?: ProgressiveBlurDirection;
  /** Number of overlapping masked blur slices (4 balances quality and mobile GPU cost). */
  blurLayers?: number;
  /** Blur increment in pixels per slice. */
  blurIntensity?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * Multi-slice progressive backdrop blur strip that feathers scrolling content
 * softly into top/bottom chrome instead of hard clipping.
 */
export function ProgressiveBlur({
  direction = 'bottom',
  blurLayers = 4,
  blurIntensity = 1.5,
  className,
  style,
}: ProgressiveBlurProps) {
  const layers = Math.max(2, Math.min(8, blurLayers));
  const segmentSize = 1 / (layers + 1);
  const angle = GRADIENT_ANGLES[direction];

  return (
    <div
      aria-hidden="true"
      data-progressive-blur={direction}
      className={cn('pointer-events-none relative select-none', className)}
      style={style}
    >
      {Array.from({ length: layers }).map((_, index) => {
        const rawStops = [
          { pos: index * segmentSize, alpha: 0 },
          { pos: (index + 1) * segmentSize, alpha: 1 },
          { pos: (index + 2) * segmentSize, alpha: 1 },
        ];
        if ((index + 3) * segmentSize <= 1 + 1e-6) {
          rawStops.push({ pos: (index + 3) * segmentSize, alpha: 0 });
        }
        const stops = rawStops.map(
          ({ pos, alpha }) =>
            `rgba(255, 255, 255, ${alpha}) ${Math.min(100, pos * 100).toFixed(2)}%`,
        );

        const mask = `linear-gradient(${angle}deg, ${stops.join(', ')})`;
        const blurPx = (index + 1) * blurIntensity;

        return (
          <div
            key={index}
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{
              maskImage: mask,
              WebkitMaskImage: mask,
              backdropFilter: `blur(${blurPx}px)`,
              WebkitBackdropFilter: `blur(${blurPx}px)`,
            }}
          />
        );
      })}
    </div>
  );
}
