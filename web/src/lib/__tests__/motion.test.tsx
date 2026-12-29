// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AnimationSpeedProvider,
  getGlobalAnimationSpeed,
  middleInsertDurationSeconds,
  scaleDurationToSpeed,
  scaleSpringToSpeed,
  setGlobalAnimationSpeed,
  springFromDuration,
  useAnimationSpeed,
} from '@/lib/motion';

function SpeedProbe() {
  const speed = useAnimationSpeed();
  return <output data-speed>{String(speed)}</output>;
}

describe('motion runtime & animation speed scaling', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    setGlobalAnimationSpeed(1);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setGlobalAnimationSpeed(1);
  });

  it('converts duration + damping ratio to exact natural frequency spring parameters', () => {
    const spring = springFromDuration(0.35, 0.9);
    const omega = 4.6 / (0.9 * 0.35);
    expect(spring.stiffness).toBeCloseTo(omega * omega, 4);
    expect(spring.damping).toBeCloseTo(2 * 0.9 * omega, 4);
    expect(spring.mass).toBe(1);
  });

  it('scales middle-insert spring duration linearly between 240px and 720px', () => {
    expect(middleInsertDurationSeconds(100)).toBeCloseTo(0.35, 5);
    expect(middleInsertDurationSeconds(240)).toBeCloseTo(0.35, 5);
    expect(middleInsertDurationSeconds(480)).toBeCloseTo(0.45, 5);
    expect(middleInsertDurationSeconds(720)).toBeCloseTo(0.55, 5);
    expect(middleInsertDurationSeconds(1200)).toBeCloseTo(0.55, 5);
  });

  it('preserves damping ratio exactly when scaling springs to 0.1x or 2x playback speed', () => {
    const base = { stiffness: 484, damping: 35.2, mass: 1 };
    const baseZeta = base.damping / (2 * Math.sqrt(base.stiffness * base.mass));

    for (const speed of [0.1, 0.25, 0.5, 1.5, 2] as const) {
      const scaled = scaleSpringToSpeed(base, speed);
      const scaledZeta = scaled.damping / (2 * Math.sqrt(scaled.stiffness * scaled.mass));
      expect(scaledZeta).toBeCloseTo(baseZeta, 6);
      expect(scaled.stiffness).toBeCloseTo(base.stiffness * speed * speed, 6);
      expect(scaled.damping).toBeCloseTo(base.damping * speed, 6);
    }

    expect(scaleDurationToSpeed(0.5, 0.1)).toBeCloseTo(5, 6);
    expect(scaleDurationToSpeed(0.5, 2)).toBeCloseTo(0.25, 6);
  });

  it('propagates global animation speed updates into React context and window QA hook', () => {
    act(() => {
      root.render(
        <AnimationSpeedProvider>
          <SpeedProbe />
        </AnimationSpeedProvider>,
      );
    });

    expect(container.querySelector('[data-speed]')?.textContent).toBe('1');
    expect(window.__xopcMotion?.getSpeed()).toBe(1);

    act(() => {
      window.__xopcMotion?.setSpeed(0.1);
    });

    expect(getGlobalAnimationSpeed()).toBe(0.1);
    expect(container.querySelector('[data-speed]')?.textContent).toBe('0.1');
  });
});
