// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  measureOffsetBounds,
  staggerPhaseDelayMs,
  staggerPhaseIndex,
  useZeroRenderLayoutAnchor,
} from '@/lib/layout-anchor';

describe('layout-anchor & deterministic phase staggering', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('measures offsetParent chain coordinates accurately without transform distortion', () => {
    const host = document.createElement('div');
    const group = document.createElement('div');
    const item = document.createElement('button');
    group.append(item);
    host.append(group);

    Object.defineProperties(group, {
      offsetLeft: { value: 12 },
      offsetTop: { value: 8 },
      offsetParent: { value: host },
    });
    Object.defineProperties(item, {
      offsetLeft: { value: 24 },
      offsetTop: { value: 4 },
      offsetWidth: { value: 96 },
      offsetHeight: { value: 36 },
      offsetParent: { value: group },
    });

    const bounds = measureOffsetBounds(item, host, 2);
    expect(bounds).toEqual({ x: 38, y: 14, width: 92, height: 32 });
  });

  it('updates MotionValues on selection mutations with zero React re-renders', async () => {
    let renders = 0;
    let anchorApi: ReturnType<typeof useZeroRenderLayoutAnchor> | null = null;

    function Harness() {
      renders += 1;
      const trackRef = useRef<HTMLDivElement>(null);
      anchorApi = useZeroRenderLayoutAnchor({
        containerRef: trackRef,
        targetSelector: '[aria-selected="true"]',
      });
      return (
        <div ref={trackRef} data-track>
          <button type="button" data-item="a" aria-selected="true">A</button>
          <button type="button" data-item="b" aria-selected="false">B</button>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const track = container.querySelector<HTMLElement>('[data-track]')!;
    const btnA = container.querySelector<HTMLElement>('[data-item="a"]')!;
    const btnB = container.querySelector<HTMLElement>('[data-item="b"]')!;

    Object.defineProperties(btnA, {
      offsetLeft: { value: 4 },
      offsetTop: { value: 4 },
      offsetWidth: { value: 80 },
      offsetHeight: { value: 32 },
      offsetParent: { value: track },
    });
    Object.defineProperties(btnB, {
      offsetLeft: { value: 92 },
      offsetTop: { value: 4 },
      offsetWidth: { value: 104 },
      offsetHeight: { value: 32 },
      offsetParent: { value: track },
    });

    anchorApi!.sync();
    expect(anchorApi!.x.get()).toBe(4);
    expect(anchorApi!.width.get()).toBe(80);
    expect(renders).toBe(1);

    // Mutate aria-selected directly in DOM -> MotionValues glide to B with zero extra renders.
    btnA.setAttribute('aria-selected', 'false');
    btnB.setAttribute('aria-selected', 'true');
    anchorApi!.sync();
    expect(anchorApi!.x.get()).toBe(92);
    expect(anchorApi!.width.get()).toBe(104);
    expect(renders).toBe(1);
  });

  it('produces deterministic phase indices and negative delays across 10 buckets', () => {
    const idx1 = staggerPhaseIndex('card-alpha', 10);
    const idx2 = staggerPhaseIndex('card-alpha', 10);
    expect(idx1).toBe(idx2);
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx1).toBeLessThan(10);

    const delay = staggerPhaseDelayMs('card-alpha', 300, 10);
    expect(delay).toBeLessThanOrEqual(0);
    expect(delay).toBeGreaterThan(-300);

    const distinct = new Set(
      Array.from({ length: 30 }, (_, i) => staggerPhaseIndex(`item-${i}`, 10)),
    );
    expect(distinct.size).toBeGreaterThanOrEqual(6);
  });
});
