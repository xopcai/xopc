import { useLayoutEffect, useState, type RefObject } from 'react';

import { cn } from '@/lib/cn';
import { measureOffsetBounds, type LayoutAnchorBounds } from '@/lib/layout-anchor';

type IndicatorBounds = LayoutAnchorBounds;

/** Measure in scroll-content coordinates so scrolling never separates the surface from its item. */
export function useSlidingIndicator(
  trackRef: RefObject<HTMLElement | null>,
  itemSelector: string,
  selectedSelector: string,
  inset = 0,
  disabled = false,
) {
  const [bounds, setBounds] = useState<IndicatorBounds | null>(null);

  // Remeasure after every commit, including label, order and selection changes.
  useLayoutEffect(() => {
    if (disabled) {
      setBounds((previous) => (previous === null ? previous : null));
      return;
    }
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      const selected = track.querySelector<HTMLElement>(selectedSelector);
      const next = measureOffsetBounds(selected, track, inset);
      setBounds(previous => {
        if (previous?.x === next?.x && previous?.y === next?.y
          && previous?.width === next?.width && previous?.height === next?.height) return previous;
        return next;
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(track);
    track.querySelectorAll<HTMLElement>(itemSelector).forEach(item => observer?.observe(item));
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure);
    mutations?.observe(track, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'aria-pressed', 'aria-current', 'data-sliding-active'],
    });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', measure);
    };
  });

  return disabled ? null : bounds;
}

/** A single persistent surface shared by page tabs and segmented controls. */
export function SlidingIndicator({ bounds, className }: { bounds: IndicatorBounds | null; className?: string }) {
  if (!bounds) return null;
  return (
    <span
      aria-hidden="true"
      data-sliding-indicator=""
      className={cn(
        'pointer-events-none absolute left-0 top-0 z-0 transition-[transform,width,height] duration-250 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
        className,
      )}
      style={{ width: bounds.width, height: bounds.height, transform: `translate3d(${bounds.x}px, ${bounds.y}px, 0)` }}
    />
  );
}
