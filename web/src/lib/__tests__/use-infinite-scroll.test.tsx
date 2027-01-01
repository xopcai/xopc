// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useInfiniteScroll } from '../use-infinite-scroll';

describe('useInfiniteScroll', () => {
  let scrollContainer: HTMLDivElement;
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let callbacks: IntersectionObserverCallback[];
  let optionsList: Array<IntersectionObserverInit | undefined>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    callbacks = [];
    optionsList = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        callbacks.push(callback);
        optionsList.push(options);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    scrollContainer = document.createElement('div');
    scrollContainer.style.overflowY = 'auto';
    container = document.createElement('div');
    scrollContainer.append(container);
    document.body.append(scrollContainer);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    scrollContainer.remove();
    vi.unstubAllGlobals();
  });

  it('attaches to the nearest scroll container, fires once per cycle, and re-arms on resetKey change', async () => {
    const onLoadMore = vi.fn();
    let bumpResetKey!: () => void;

    function Harness() {
      const [page, setPage] = useState(1);
      bumpResetKey = () => setPage((current) => current + 1);
      const { sentinelRef } = useInfiniteScroll({
        enabled: true,
        onLoadMore,
        resetKey: page,
      });
      return <div ref={sentinelRef} />;
    }

    await act(async () => root.render(<Harness />));
    expect(optionsList.at(-1)?.root).toBe(scrollContainer);
    expect(optionsList.at(-1)?.rootMargin).toBe('0px 0px 240px 0px');

    await act(async () => {
      callbacks.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      callbacks.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    await act(async () => bumpResetKey());
    await act(async () => {
      callbacks.at(-1)?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
