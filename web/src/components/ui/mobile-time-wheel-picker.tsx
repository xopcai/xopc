import * as Dialog from '@radix-ui/react-dialog';
import { Check, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { cn } from '@/lib/cn';
import { prefersReducedMotion, UI_SPRING } from '@/lib/motion';

const ITEM_HEIGHT_PX = 44;
const VISIBLE_ITEMS = 5;
const WHEEL_HEIGHT_PX = ITEM_HEIGHT_PX * VISIBLE_ITEMS;
const SETTLE_DELAY_MS = 110;

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

interface WheelColumnProps {
  ariaLabel: string;
  values: readonly number[];
  selectedValue: number;
  onSelect: (value: number) => void;
}

function WheelColumn({ ariaLabel, values, selectedValue, onSelect }: WheelColumnProps) {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const recenteringRef = useRef(false);
  const mountedRef = useRef(false);
  const count = values.length;
  const selectedIndex = Math.max(0, values.indexOf(selectedValue));
  const repeated = useMemo(
    () => (count > 1 ? [...values, ...values, ...values] : [...values]),
    [count, values],
  );
  const baseOffset = count > 1 ? count : 0;

  useEffect(() => {
    const wheel = wheelRef.current;
    if (!wheel || count === 0) return;

    const currentIndex = modulo(Math.round(wheel.scrollTop / ITEM_HEIGHT_PX), count);
    if (!mountedRef.current || currentIndex !== selectedIndex) {
      mountedRef.current = true;
      recenteringRef.current = true;
      wheel.scrollTop = (baseOffset + selectedIndex) * ITEM_HEIGHT_PX;
      window.requestAnimationFrame(() => {
        recenteringRef.current = false;
      });
    }
  }, [baseOffset, count, selectedIndex]);

  useEffect(() => () => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }
  }, []);

  const settle = useCallback(() => {
    const wheel = wheelRef.current;
    if (!wheel || count === 0) return;

    const rawIndex = Math.round(wheel.scrollTop / ITEM_HEIGHT_PX);
    const wrappedIndex = modulo(rawIndex, count);
    const nextValue = values[wrappedIndex] ?? values[0] ?? 0;
    onSelect(nextValue);

    if (count > 1 && (rawIndex < count || rawIndex >= count * 2)) {
      recenteringRef.current = true;
      wheel.scrollTop = (count + wrappedIndex) * ITEM_HEIGHT_PX;
      window.requestAnimationFrame(() => {
        recenteringRef.current = false;
      });
      return;
    }

    const snappedTop = rawIndex * ITEM_HEIGHT_PX;
    if (Math.abs(wheel.scrollTop - snappedTop) > 0.5) {
      wheel.scrollTo?.({ top: snappedTop, behavior: scrollBehavior() });
    }
  }, [count, onSelect, values]);

  const handleScroll = useCallback(() => {
    if (recenteringRef.current) return;
    const wheel = wheelRef.current;
    if (wheel && count > 0) {
      const wrappedIndex = modulo(Math.round(wheel.scrollTop / ITEM_HEIGHT_PX), count);
      const liveValue = values[wrappedIndex] ?? values[0] ?? 0;
      if (liveValue !== selectedValue) {
        onSelect(liveValue);
      }
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }
    settleTimerRef.current = window.setTimeout(settle, SETTLE_DELAY_MS);
  }, [count, onSelect, selectedValue, settle, values]);

  const handleTapIndex = useCallback((index: number) => {
    const wheel = wheelRef.current;
    const wrappedIndex = modulo(index, count);
    const nextValue = values[wrappedIndex] ?? values[0] ?? 0;
    onSelect(nextValue);
    if (wheel) {
      const targetIndex = count > 1 ? count + wrappedIndex : wrappedIndex;
      wheel.scrollTo?.({ top: targetIndex * ITEM_HEIGHT_PX, behavior: scrollBehavior() });
    }
  }, [count, onSelect, values]);

  return (
    <div
      ref={wheelRef}
      role="listbox"
      aria-label={ariaLabel}
      onScroll={handleScroll}
      style={{
        height: WHEEL_HEIGHT_PX,
        paddingTop: ITEM_HEIGHT_PX * 2,
        paddingBottom: ITEM_HEIGHT_PX * 2,
      }}
      className="no-scrollbar relative w-20 snap-y snap-mandatory overflow-y-auto overscroll-contain"
    >
      {repeated.map((itemValue, index) => {
        const isCanonicalCopy = count <= 1 || (index >= baseOffset && index < baseOffset + count);
        const active = itemValue === selectedValue;
        return (
          <button
            key={`${index}-${itemValue}`}
            type="button"
            role={isCanonicalCopy ? 'option' : undefined}
            aria-selected={isCanonicalCopy ? active : undefined}
            aria-hidden={isCanonicalCopy ? undefined : true}
            tabIndex={isCanonicalCopy ? (active ? 0 : -1) : -1}
            onClick={() => handleTapIndex(index)}
            style={{ height: ITEM_HEIGHT_PX }}
            className={cn(
              'flex w-full snap-center items-center justify-center font-mono text-xl tabular-nums transition-[color,transform] duration-150 select-none',
              active ? 'scale-105 font-semibold text-fg' : 'text-fg-subtle opacity-60',
            )}
          >
            {padTwo(itemValue)}
          </button>
        );
      })}
    </div>
  );
}

export interface MobileTimeWheelPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hourLabel: string;
  minuteLabel: string;
  cancelLabel: string;
  confirmLabel: string;
  hours: readonly number[];
  minutes: readonly number[];
  initialHour: number;
  initialMinute: number;
  onConfirm: (hour: number, minute: number) => void;
  portalContainer?: HTMLElement | null;
}

function nearestOption(values: readonly number[], target: number): number {
  if (values.length === 0) return target;
  if (values.includes(target)) return target;
  let best = values[0];
  let bestDist = Math.abs(best - target);
  for (let i = 1; i < values.length; i++) {
    const dist = Math.abs(values[i] - target);
    if (dist < bestDist) {
      best = values[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Floating iOS-style rounded bottom wheel sheet for touch / mobile time selection.
 */
export function MobileTimeWheelPickerSheet(props: MobileTimeWheelPickerSheetProps) {
  if (!props.open) return null;
  return <MobileTimeWheelPickerSheetOpen {...props} />;
}

function MobileTimeWheelPickerSheetOpen({
  onOpenChange,
  title,
  hourLabel,
  minuteLabel,
  cancelLabel,
  confirmLabel,
  hours,
  minutes,
  initialHour,
  initialMinute,
  onConfirm,
  portalContainer,
}: MobileTimeWheelPickerSheetProps) {
  const [draftHour, setDraftHour] = useState(() => nearestOption(hours, initialHour));
  const [draftMinute, setDraftMinute] = useState(() => nearestOption(minutes, initialMinute));

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal container={portalContainer ?? undefined}>
        <Dialog.Overlay asChild>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="fixed inset-0 z-[300] bg-scrim/50 backdrop-blur-xs"
          />
        </Dialog.Overlay>
        <Dialog.Content
          aria-describedby={undefined}
          data-mobile-time-wheel-sheet=""
          className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[301] mx-auto max-w-md outline-none"
        >
          <motion.div
            initial={{ y: 40, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            transition={UI_SPRING}
            className="overflow-hidden rounded-[32px] border border-edge bg-surface-overlay text-fg shadow-elevated backdrop-blur-2xl"
          >
            <div className="grid grid-cols-[44px_1fr_44px] items-center gap-3 px-4 pt-4 pb-2">
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={cancelLabel}
                  className="inline-flex size-11 items-center justify-center rounded-full border border-edge-subtle bg-surface-panel text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg active:scale-95"
                >
                  <X className="size-5" aria-hidden />
                </button>
              </Dialog.Close>
              <Dialog.Title className="truncate text-center text-base font-semibold tracking-tight text-fg">
                {title}
              </Dialog.Title>
              <button
                type="button"
                data-mobile-time-wheel-confirm=""
                aria-label={confirmLabel}
                onClick={() => {
                  onConfirm(draftHour, draftMinute);
                  onOpenChange(false);
                }}
                className="inline-flex size-11 items-center justify-center rounded-full bg-accent text-white transition-transform hover:opacity-95 active:scale-95"
              >
                <Check className="size-5" strokeWidth={2.25} aria-hidden />
              </button>
            </div>

            <div className="relative mx-4 mb-4 flex items-center justify-center overflow-hidden" style={{ height: WHEEL_HEIGHT_PX }}>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-1/2 h-12 -translate-y-1/2 rounded-2xl border border-edge-subtle bg-surface-active/70"
              />
              <div className="relative z-10 flex items-center justify-center gap-4">
                <WheelColumn
                  ariaLabel={hourLabel}
                  values={hours}
                  selectedValue={draftHour}
                  onSelect={setDraftHour}
                />
                <span aria-hidden="true" className="font-mono text-xl font-semibold text-fg-muted">
                  :
                </span>
                <WheelColumn
                  ariaLabel={minuteLabel}
                  values={minutes}
                  selectedValue={draftMinute}
                  onSelect={setDraftMinute}
                />
              </div>
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
