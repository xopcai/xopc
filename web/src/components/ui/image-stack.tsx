import { ChevronLeft, ChevronRight, Images } from 'lucide-react';
import { AnimatePresence, motion, useIsPresent, type PanInfo } from 'motion/react';
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { INSTANT_TRANSITION, prefersReducedMotion } from '@/lib/motion';
import { useLocaleStore } from '@/stores/locale-store';

export type ImageStackProps<T> = {
  items: readonly T[];
  getKey: (item: T, index: number) => string;
  renderCard: (item: T, index: number, isActive: boolean) => ReactNode;
  onOpen: (item: T, index: number) => void;
  getLabel?: (item: T, index: number) => string;
  /** Compact deck sizing for user message bubbles. */
  compact?: boolean;
  className?: string;
  'data-testid'?: string;
};

type StackLayer = {
  x: number;
  y: number;
  rotate: number;
  scale: number;
  opacity: number;
  zIndex: number;
};

const MAX_VISIBLE_LAYERS = 3;
const DRAG_FLIP_OFFSET_PX = 52;
const DRAG_FLIP_VELOCITY_PX = 320;

const STACK_LAYERS: readonly StackLayer[] = [
  { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1, zIndex: 30 },
  { x: 13, y: 6, rotate: 3.2, scale: 0.96, opacity: 0.96, zIndex: 20 },
  { x: 22, y: 11, rotate: 5.6, scale: 0.92, opacity: 0.84, zIndex: 10 },
];

const COMPACT_STACK_LAYERS: readonly StackLayer[] = [
  { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1, zIndex: 30 },
  { x: 10, y: 5, rotate: 3, scale: 0.96, opacity: 0.96, zIndex: 20 },
  { x: 18, y: 9, rotate: 5.2, scale: 0.92, opacity: 0.84, zIndex: 10 },
];

const STACK_SPRING = {
  type: 'spring',
  stiffness: 360,
  damping: 30,
  mass: 0.85,
} as const;

const SHUFFLE_EASE = [0.22, 1, 0.36, 1] as const;

type FlipMeta = {
  seq: number;
  direction: 1 | -1;
  fromIndex: number;
  viaDrag: boolean;
};

const CARD_VARIANTS = {
  exit: (exitDir: number) => ({
    x: exitDir > 0 ? -120 : 120,
    y: 8,
    rotate: exitDir > 0 ? -8 : 8,
    scale: 0.94,
    opacity: 0,
    zIndex: 35,
    transition: { duration: 0.24, ease: SHUFFLE_EASE },
  }),
  exitReduced: {
    opacity: 0,
    transition: INSTANT_TRANSITION,
  },
};

function wrapIndex(index: number, count: number): number {
  return ((index % count) + count) % count;
}

function StackCard({
  layer,
  isActive,
  canDrag,
  reducedMotion,
  isJustDemoted,
  direction,
  cardLabel,
  onDragStart,
  onDragEnd,
  onOpen,
  onAdvance,
  children,
}: {
  layer: StackLayer;
  isActive: boolean;
  canDrag: boolean;
  reducedMotion: boolean;
  isJustDemoted: boolean;
  direction: 1 | -1;
  cardLabel: string;
  onDragStart: () => void;
  onDragEnd: (event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => void;
  onOpen: () => void;
  onAdvance: () => void;
  children: ReactNode;
}) {
  const isPresent = useIsPresent();
  const activeInteractive = isPresent && isActive;

  const animateTarget = isJustDemoted
    ? {
        x: [0, direction > 0 ? -42 : 42, layer.x],
        y: [0, 3, layer.y],
        rotate: [0, direction > 0 ? -4.5 : 4.5, layer.rotate],
        scale: [1, 0.98, layer.scale],
        opacity: layer.opacity,
        zIndex: layer.zIndex,
      }
    : {
        x: layer.x,
        y: layer.y,
        rotate: layer.rotate,
        scale: layer.scale,
        opacity: layer.opacity,
        zIndex: layer.zIndex,
      };

  const transition = reducedMotion
    ? INSTANT_TRANSITION
    : isJustDemoted
      ? { duration: 0.34, ease: SHUFFLE_EASE }
      : STACK_SPRING;

  return (
    <motion.div
      custom={direction}
      variants={CARD_VARIANTS}
      initial={
        reducedMotion
          ? false
          : {
              x: layer.x + 10,
              y: layer.y + 4,
              rotate: layer.rotate + 2,
              scale: layer.scale * 0.96,
              opacity: 0,
              zIndex: layer.zIndex,
            }
      }
      animate={animateTarget}
      exit={reducedMotion ? 'exitReduced' : 'exit'}
      transition={transition}
      style={{ transformOrigin: '50% 80%' }}
      drag={activeInteractive && canDrag && !reducedMotion ? 'x' : false}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.42}
      onDragStart={activeInteractive ? onDragStart : undefined}
      onDragEnd={activeInteractive ? onDragEnd : undefined}
      aria-hidden={!activeInteractive ? true : undefined}
      data-image-stack-card=""
      data-image-stack-active-card={activeInteractive ? 'true' : undefined}
      className={cn(
        'absolute inset-0 overflow-hidden rounded-2xl bg-surface-panel',
        'border border-edge/90 ring-2 ring-white/95',
        'shadow-[0_8px_22px_-6px_rgba(15,23,42,0.16),0_2px_6px_-1px_rgba(15,23,42,0.08)]',
        'dark:border-edge-strong/80 dark:ring-surface-elevated/95',
        'dark:shadow-[0_10px_26px_-8px_rgba(0,0,0,0.65)]',
        !isPresent && 'pointer-events-none',
        activeInteractive ? 'cursor-zoom-in' : 'cursor-pointer',
      )}
      onClick={!activeInteractive && isPresent ? onAdvance : undefined}
    >
      <div className="relative size-full overflow-hidden rounded-[inherit] bg-surface-panel">
        {children}
      </div>
      {activeInteractive ? (
        <button
          type="button"
          className={cn(
            'absolute inset-0 z-10 cursor-zoom-in rounded-[inherit] bg-transparent',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
          )}
          aria-label={cardLabel}
          title={cardLabel}
          onClick={onOpen}
        />
      ) : null}
    </motion.div>
  );
}

export function ImageStack<T>({
  items,
  getKey,
  renderCard,
  onOpen,
  getLabel,
  compact = false,
  className,
  'data-testid': testId,
}: ImageStackProps<T>) {
  const language = useLocaleStore((s) => s.language);
  const chatLabels = messages(language).chat;
  const count = items.length;

  const [rawActiveIndex, setRawActiveIndex] = useState(0);
  const [lastFlip, setLastFlip] = useState<FlipMeta | null>(null);
  const suppressClickRef = useRef(false);
  const flipSeqRef = useRef(0);

  const activeIndex = count > 0 ? wrapIndex(rawActiveIndex, count) : 0;
  const reducedMotion = prefersReducedMotion();
  const layers = compact ? COMPACT_STACK_LAYERS : STACK_LAYERS;

  const step = useCallback(
    (direction: 1 | -1, viaDrag = false) => {
      if (count < 2) return;
      flipSeqRef.current += 1;
      const seq = flipSeqRef.current;
      setRawActiveIndex((prev) => {
        const current = wrapIndex(prev, count);
        setLastFlip({ seq, direction, fromIndex: current, viaDrag });
        return wrapIndex(current + direction, count);
      });
    },
    [count],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (count < 2) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        step(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step(-1);
      }
    },
    [count, step],
  );

  const handleDragStart = useCallback(() => {
    suppressClickRef.current = true;
  }, []);

  const handleDragEnd = useCallback(
    (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
      const movedNext = info.offset.x <= -DRAG_FLIP_OFFSET_PX || info.velocity.x <= -DRAG_FLIP_VELOCITY_PX;
      const movedPrev = info.offset.x >= DRAG_FLIP_OFFSET_PX || info.velocity.x >= DRAG_FLIP_VELOCITY_PX;
      if (movedNext) {
        step(1, true);
      } else if (movedPrev) {
        step(-1, true);
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    },
    [step],
  );

  const visibleEntries = useMemo(() => {
    if (count === 0) return [];
    const layerCount = Math.min(count, MAX_VISIBLE_LAYERS);
    const entries: Array<{ item: T; itemIndex: number; offset: number; key: string }> = [];
    for (let offset = 0; offset < layerCount; offset += 1) {
      const itemIndex = wrapIndex(activeIndex + offset, count);
      const item = items[itemIndex];
      entries.push({
        item,
        itemIndex,
        offset,
        key: getKey(item, itemIndex),
      });
    }
    return entries;
  }, [activeIndex, count, getKey, items]);

  if (count === 0) return null;

  const countLabel = chatLabels.imageStackCount.replace('{count}', String(count));
  const cardSizeClass = compact
    ? 'w-[12.5rem] max-w-full aspect-[4/5]'
    : 'w-[15.5rem] sm:w-[16.5rem] max-w-full aspect-[4/5]';

  const navButtonClass = cn(
    'absolute top-1/2 z-40 flex size-8 -translate-y-1/2 items-center justify-center rounded-full',
    'border border-edge bg-surface-panel/95 text-fg-muted shadow-[0_4px_14px_-2px_rgba(15,23,42,0.22)]',
    'backdrop-blur-xs hover:bg-surface-hover hover:text-fg active:scale-95',
    'dark:border-edge-strong dark:bg-surface-elevated/95 dark:shadow-[0_6px_18px_-4px_rgba(0,0,0,0.65)]',
    interaction.transition,
    interaction.focusRingPanel,
  );

  return (
    <div
      className={cn('group/stack inline-flex max-w-full flex-col items-start select-none', className)}
      data-image-stack=""
      data-image-stack-count={count}
      data-image-stack-active={activeIndex}
      data-testid={testId}
      onKeyDown={handleKeyDown}
    >
      <div className={cn('relative max-w-full pt-1 pb-3.5', compact ? 'pl-3 pr-10' : 'pl-3.5 pr-12')}>
        <div className={cn('relative', cardSizeClass)}>
          <AnimatePresence initial={false} custom={lastFlip?.direction ?? 1}>
            {visibleEntries.map(({ item, itemIndex, offset, key }) => {
              const layer = layers[offset] ?? layers[layers.length - 1];
              const isActive = offset === 0;
              const isJustDemoted =
                !isActive &&
                !reducedMotion &&
                Boolean(lastFlip && !lastFlip.viaDrag && lastFlip.fromIndex === itemIndex);
              const direction = lastFlip?.direction ?? 1;
              const cardLabel = getLabel?.(item, itemIndex) ?? chatLabels.attachmentPreviewImage;

              return (
                <StackCard
                  key={key}
                  layer={layer}
                  isActive={isActive}
                  canDrag={count > 1}
                  reducedMotion={reducedMotion}
                  isJustDemoted={isJustDemoted}
                  direction={direction}
                  cardLabel={cardLabel}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onOpen={() => {
                    if (suppressClickRef.current) return;
                    onOpen(item, itemIndex);
                  }}
                  onAdvance={() => step(1)}
                >
                  {renderCard(item, itemIndex, isActive)}
                </StackCard>
              );
            })}
          </AnimatePresence>
        </div>

        {count > 1 ? (
          <>
            <button
              type="button"
              aria-label={chatLabels.attachmentPreviewPreviousImage}
              title={chatLabels.attachmentPreviewPreviousImage}
              onClick={() => step(-1)}
              className={cn(
                navButtonClass,
                'left-0',
                activeIndex === 0
                  ? 'opacity-0 group-hover/stack:opacity-100 group-focus-within/stack:opacity-100 [@media(hover:none)]:opacity-100'
                  : 'opacity-100',
              )}
            >
              <ChevronLeft className="size-4" strokeWidth={2.2} aria-hidden />
            </button>
            <button
              type="button"
              aria-label={chatLabels.attachmentPreviewNextImage}
              title={chatLabels.attachmentPreviewNextImage}
              onClick={() => step(1)}
              className={cn(navButtonClass, compact ? 'right-0.5' : 'right-1')}
            >
              <ChevronRight className="size-4" strokeWidth={2.2} aria-hidden />
            </button>
          </>
        ) : null}
      </div>

      <div
        className={cn(
          'flex items-center gap-1.5 text-xs text-fg-subtle',
          compact ? 'pl-3' : 'pl-3.5',
        )}
      >
        <Images className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
        <span>{countLabel}</span>
        {count > 1 ? (
          <span className="tabular-nums opacity-75" aria-live="polite">
            · {activeIndex + 1}/{count}
          </span>
        ) : null}
      </div>
    </div>
  );
}
