import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

import { cn } from '@/lib/cn';
import { useAmbientAnimationActive } from '@/lib/use-ambient-animation-active';
import type { AssistantWorkStatusItem } from './use-assistant-work';

const DEFAULT_CAROUSEL_INTERVAL_MS = 4_800;
const MAX_CAROUSEL_INTERVAL_MS = 9_500;
const MARQUEE_GAP_PX = 40;
const MARQUEE_SPEED_PX_PER_SEC = 34;
const MIN_MARQUEE_DURATION_SEC = 6.5;
const MAX_MARQUEE_DURATION_SEC = 22;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export type AssistantWorkStatusTickerProps = {
  items: AssistantWorkStatusItem[];
  id?: string;
  className?: string;
  paused?: boolean;
  intervalMs?: number;
};

export function AssistantWorkStatusTicker({
  items,
  id,
  className,
  paused = false,
  intervalMs = DEFAULT_CAROUSEL_INTERVAL_MS,
}: AssistantWorkStatusTickerProps) {
  const [activeId, setActiveId] = useState<string>(() => items[0]?.id ?? '');
  const [hovered, setHovered] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [marquee, setMarquee] = useState<{ overflowing: boolean; durationSec: number }>({
    overflowing: false,
    durationSec: MIN_MARQUEE_DURATION_SEC,
  });
  const [rootElement, setRootElement] = useState<HTMLSpanElement | null>(null);
  const viewportRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const ambientActive = useAmbientAnimationActive(rootElement, { enabled: !paused && !reducedMotion });

  const activeIndex = items.length > 0
    ? Math.max(0, items.findIndex(item => item.id === activeId))
    : -1;
  const current = activeIndex >= 0 ? items[activeIndex] : undefined;

  useEffect(() => {
    if (items.length === 0) {
      setActiveId('');
      return;
    }
    if (!items.some(item => item.id === activeId)) {
      setActiveId(items[0].id);
    }
  }, [activeId, items]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    if (!viewport || !text || !current) {
      setMarquee(prev => (prev.overflowing ? { overflowing: false, durationSec: MIN_MARQUEE_DURATION_SEC } : prev));
      return;
    }

    const measure = () => {
      const availableWidth = viewport.clientWidth;
      const contentWidth = Math.ceil(Math.max(text.scrollWidth, text.getBoundingClientRect().width));
      const overflowing = availableWidth > 0 && contentWidth > availableWidth + 1;
      const cycleDistance = contentWidth + MARQUEE_GAP_PX;
      const durationSec = overflowing
        ? Math.min(
            MAX_MARQUEE_DURATION_SEC,
            Math.max(MIN_MARQUEE_DURATION_SEC, Number(((cycleDistance / MARQUEE_SPEED_PX_PER_SEC) / 0.86).toFixed(2))),
          )
        : MIN_MARQUEE_DURATION_SEC;
      setMarquee(prev => (
        prev.overflowing === overflowing && prev.durationSec === durationSec
          ? prev
          : { overflowing, durationSec }
      ));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(text);
    return () => observer.disconnect();
  }, [current?.id, current?.text]);

  const shouldCycle = items.length > 1 && !paused && !hovered && !reducedMotion && ambientActive;
  const stepDelayMs = marquee.overflowing
    ? Math.min(MAX_CAROUSEL_INTERVAL_MS, Math.max(intervalMs, Math.round(marquee.durationSec * 1000)))
    : intervalMs;

  useEffect(() => {
    if (!shouldCycle || !current) return;
    const schedule = () => window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextIndex = (activeIndex + 1) % items.length;
      setActiveId(items[nextIndex].id);
    }, stepDelayMs);

    let timer = schedule();
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'visible') {
        timer = schedule();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeIndex, current, items, shouldCycle, stepDelayMs]);

  if (!current) return null;

  const showMarquee = marquee.overflowing && !reducedMotion;
  const dotColor = current.tone === 'waiting' ? 'bg-warning' : 'bg-accent';

  return (
    <span
      ref={setRootElement}
      id={id}
      role="status"
      data-ambient-paused={ambientActive ? undefined : 'true'}
      data-personal-status-ticker
      data-personal-status-carousel={items.length > 1 ? 'true' : undefined}
      data-personal-status-count={items.length}
      data-personal-status-index={activeIndex}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        'personal-status-ticker flex min-w-0 max-w-full items-center justify-center gap-1.5',
        className,
      )}
    >
      {current.tone !== 'idle' ? (
        <span className={cn('size-1.5 shrink-0 rounded-full', dotColor)} aria-hidden="true" />
      ) : null}
      <span
        ref={viewportRef}
        data-overflow={showMarquee ? 'true' : undefined}
        className="personal-status-marquee-viewport min-w-0 flex-1 overflow-hidden text-left"
      >
        <span
          key={current.id}
          className={cn(
            'block min-w-0',
            items.length > 1 && 'personal-status-slide-enter',
          )}
        >
          {showMarquee ? (
            <span
              data-personal-status-marquee="active"
              className="personal-status-marquee-track"
              style={{ '--personal-status-marquee-duration': `${marquee.durationSec}s` } as CSSProperties}
            >
              <span className="personal-status-marquee-copy">
                <span ref={textRef} className="inline-block whitespace-nowrap">{current.text}</span>
              </span>
              <span className="personal-status-marquee-copy" aria-hidden="true">
                <span className="inline-block whitespace-nowrap">{current.text}</span>
              </span>
            </span>
          ) : (
            <span ref={textRef} className="block truncate text-center">{current.text}</span>
          )}
        </span>
      </span>
      {items.length > 1 ? (
        <span
          data-personal-status-counter
          aria-hidden="true"
          className="shrink-0 text-[10px] leading-4 text-fg-subtle tabular-nums"
        >
          {activeIndex + 1}/{items.length}
        </span>
      ) : null}
    </span>
  );
}
