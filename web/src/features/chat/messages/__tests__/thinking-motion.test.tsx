// @vitest-environment jsdom

import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  StepTextCrossfade,
  useDualAxisDisclosureFlip,
} from '@/features/chat/messages/thinking-motion';

describe('thinking-motion', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('crossfades outgoing and incoming step labels and cleans up outgoing layer after settle', () => {
    act(() => {
      root.render(
        <StepTextCrossfade
          text="Searching docs"
          transitionKey="step-1"
          active
        />,
      );
    });

    expect(container.querySelector('[data-step-text-current]')?.textContent).toContain('Searching docs');
    expect(container.querySelector('[data-step-text-outgoing]')).toBeNull();
    expect(container.querySelector('[data-step-shimmer]')).not.toBeNull();

    act(() => {
      root.render(
        <StepTextCrossfade
          text="Reading config"
          transitionKey="step-2"
          active
        />,
      );
    });

    expect(container.querySelector('[data-step-text-outgoing]')?.textContent).toBe('Searching docs');
    expect(container.querySelector('[data-step-text-current]')?.textContent).toContain('Reading config');

    act(() => {
      vi.advanceTimersByTime(220);
    });

    expect(container.querySelector('[data-step-text-outgoing]')).toBeNull();
  });

  it('locks inner row width during dual-axis disclosure collapse and restores inline styles after transition', () => {
    function Harness() {
      const containerRef = useRef<HTMLDivElement>(null);
      const innerRef = useRef<HTMLDivElement>(null);
      const [expanded, setExpanded] = useState(true);
      const { toggleWithFlip } = useDualAxisDisclosureFlip({
        containerRef,
        innerRowsRef: innerRef,
        expanded,
        animateHeight: true,
        onSetExpanded: setExpanded,
      });
      return (
        <div ref={containerRef} data-container data-expanded={String(expanded)}>
          <button type="button" onClick={() => toggleWithFlip(!expanded)}>Toggle</button>
          <div ref={innerRef} data-inner>Lines</div>
        </div>
      );
    }

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isExpanded = this.closest('[data-container]')?.getAttribute('data-expanded') === 'true';
      if (this.hasAttribute('data-container')) {
        const width = isExpanded ? 420 : 180;
        const height = isExpanded ? 160 : 44;
        return { width, height, left: 0, top: 0, right: width, bottom: height } as DOMRect;
      }
      const width = isExpanded ? 404 : 160;
      return { width, height: 90, left: 0, top: 0, right: width, bottom: 90 } as DOMRect;
    });

    act(() => {
      root.render(<Harness />);
    });

    const box = container.querySelector<HTMLElement>('[data-container]')!;
    const inner = container.querySelector<HTMLElement>('[data-inner]')!;
    const button = container.querySelector<HTMLButtonElement>('button')!;

    // Collapse switches container width from 420px -> 180px after commit.
    act(() => {
      button.click();
    });

    expect(box.getAttribute('data-disclosure-width-animating')).toBe('true');
    expect(box.getAttribute('data-local-height-motion')).toBe('true');
    // Inner row width stays locked at pre-collapse expanded width so lines don't re-wrap mid-collapse.
    expect(inner.style.width).toBe('404px');

    act(() => {
      vi.advanceTimersByTime(600);
    });

    expect(box.getAttribute('data-disclosure-width-animating')).toBeNull();
    expect(box.getAttribute('data-local-height-motion')).toBeNull();
    expect(box.style.width).toBe('');
    expect(box.style.height).toBe('');
    expect(inner.style.width).toBe('');
  });
});
