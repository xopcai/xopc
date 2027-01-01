import { useEffect, useRef, useState, type RefObject } from 'react';

export function findScrollParent(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

export interface UseInfiniteScrollOptions {
  enabled: boolean;
  onLoadMore: () => void;
  /** Optional explicit scroll container; defaults to the nearest scrollable ancestor or viewport. */
  rootRef?: RefObject<HTMLElement | null>;
  /** Re-arms the observer when pagination advances without toggling `enabled`. */
  resetKey?: string | number;
  rootMargin?: string;
}

export function useInfiniteScroll({
  enabled,
  onLoadMore,
  rootRef,
  resetKey,
  rootMargin = '0px 0px 240px 0px',
}: UseInfiniteScrollOptions) {
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const supported = typeof IntersectionObserver !== 'undefined';

  useEffect(() => {
    if (!enabled || !sentinel || !supported) return;
    let triggered = false;
    const root = rootRef?.current ?? findScrollParent(sentinel);
    const observer = new IntersectionObserver(
      (entries) => {
        if (triggered || !entries.some((entry) => entry.isIntersecting)) return;
        triggered = true;
        onLoadMoreRef.current();
      },
      { root, rootMargin },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, resetKey, rootMargin, rootRef, sentinel, supported]);

  return { sentinelRef: setSentinel, supported };
}
