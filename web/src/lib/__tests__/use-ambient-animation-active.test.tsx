// @vitest-environment jsdom

import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAmbientAnimationActive } from '@/lib/use-ambient-animation-active';

function Probe({ enabled = true, pauseOnBlur = false }: { enabled?: boolean; pauseOnBlur?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const active = useAmbientAnimationActive(ref, { enabled, pauseOnBlur });
  return <div ref={ref} data-testid="probe" data-active={String(active)} />;
}

describe('useAmbientAnimationActive', () => {
  let container: HTMLDivElement;
  let root: Root;
  let observerCallback: ((entries: IntersectionObserverEntry[]) => void) | null = null;
  let visibilityState: DocumentVisibilityState = 'visible';

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    observerCallback = null;
    visibilityState = 'visible';

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });

    class MockIntersectionObserver {
      constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('pauses when scrolled out of viewport or when document becomes hidden', () => {
    act(() => {
      root.render(<Probe />);
    });

    const probe = () => container.querySelector('[data-testid="probe"]')?.getAttribute('data-active');
    expect(probe()).toBe('true');

    act(() => {
      observerCallback?.([{ isIntersecting: false } as IntersectionObserverEntry]);
    });
    expect(probe()).toBe('false');

    act(() => {
      observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    });
    expect(probe()).toBe('true');

    act(() => {
      visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(probe()).toBe('false');

    act(() => {
      visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(probe()).toBe('true');
  });

  it('respects enabled=false and optional pauseOnBlur', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => {
      root.render(<Probe pauseOnBlur />);
    });
    const probe = () => container.querySelector('[data-testid="probe"]')?.getAttribute('data-active');
    expect(probe()).toBe('true');

    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(probe()).toBe('false');

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(probe()).toBe('true');

    act(() => {
      root.render(<Probe enabled={false} />);
    });
    expect(probe()).toBe('false');
  });

  it('attaches IntersectionObserver when a callback-ref element mounts after initial render', () => {
    function DeferredProbe({ visible }: { visible: boolean }) {
      const [el, setEl] = useState<HTMLDivElement | null>(null);
      const active = useAmbientAnimationActive(el);
      return visible ? <div ref={setEl} data-testid="deferred-probe" data-active={String(active)} /> : null;
    }

    act(() => {
      root.render(<DeferredProbe visible={false} />);
    });
    expect(observerCallback).toBeNull();

    act(() => {
      root.render(<DeferredProbe visible />);
    });
    expect(observerCallback).not.toBeNull();

    act(() => {
      observerCallback?.([{ isIntersecting: false } as IntersectionObserverEntry]);
    });
    expect(container.querySelector('[data-testid="deferred-probe"]')?.getAttribute('data-active')).toBe('false');
  });
});
