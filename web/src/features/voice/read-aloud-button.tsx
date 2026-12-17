import { forwardRef, type ComponentProps } from 'react';
import { Loader2, Pause, Play, RotateCcw, Volume2 } from 'lucide-react';

import { cn } from '@/lib/cn';

import type { ReadAloudInput } from './read-aloud-store';
import { useReadAloudStore } from './read-aloud-store';

export type ReadAloudLabels = {
  read: string;
  preparing: string;
  pause: string;
  resume: string;
  retry: string;
};

export const ReadAloudButton = forwardRef<HTMLButtonElement, {
  input: ReadAloudInput | (() => ReadAloudInput | undefined);
  /** Optional lightweight identity so lazy `input()` resolvers are never invoked during render. */
  sourceKey?: { type: ReadAloudInput['source']['type']; id: string };
  labels: ReadAloudLabels;
  className?: string;
  showLabel?: boolean;
  disabled?: boolean;
  hideNativeTitle?: boolean;
} & Omit<ComponentProps<'button'>, 'children' | 'onClick' | 'title' | 'aria-label'>>(function ReadAloudButton({
  input,
  sourceKey,
  labels,
  className,
  showLabel = false,
  disabled = false,
  hideNativeTitle = false,
  ...buttonProps
}, ref) {
  const lazyWithKey = Boolean(sourceKey && typeof input === 'function');
  const resolvedInput = lazyWithKey ? undefined : (typeof input === 'function' ? input() : input);
  const sourceType = sourceKey?.type ?? resolvedInput?.source.type;
  const sourceId = sourceKey?.id ?? resolvedInput?.source.id;
  const activeStatus = useReadAloudStore((state) => (
    sourceType && sourceId && state.source?.type === sourceType && state.source?.id === sourceId
      ? state.status
      : 'idle'
  ));
  const requestStart = useReadAloudStore((state) => state.requestStart);
  const active = activeStatus !== 'idle';
  const label = activeStatus === 'preparing'
    ? labels.preparing
    : activeStatus === 'playing'
      ? labels.pause
      : activeStatus === 'paused'
        ? labels.resume
        : activeStatus === 'error'
          ? labels.retry
          : labels.read;

  return (
    <button
      {...buttonProps}
      ref={ref}
      type="button"
      onClick={() => {
        const next = typeof input === 'function' ? input() : input;
        if (next && next.text.trim()) requestStart(next);
      }}
      disabled={disabled || (!lazyWithKey && !resolvedInput?.text.trim())}
      title={hideNativeTitle ? undefined : label}
      aria-label={label}
      aria-pressed={active && (activeStatus === 'playing' || activeStatus === 'paused')}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors transition-transform duration-150 ease-out',
        'hover:bg-surface-hover hover:text-fg active:scale-95 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
        showLabel ? 'min-h-11 gap-1.5 px-2.5 text-sm font-medium sm:min-h-8 sm:text-xs' : 'size-11 sm:size-9',
        active && 'bg-surface-active text-accent',
        className,
      )}
    >
      {activeStatus === 'preparing' ? (
        <Loader2 className="size-4 animate-spin" aria-hidden />
      ) : activeStatus === 'playing' ? (
        <Pause className="size-4" aria-hidden />
      ) : activeStatus === 'paused' ? (
        <Play className="size-4" aria-hidden />
      ) : activeStatus === 'error' ? (
        <RotateCcw className="size-4" aria-hidden />
      ) : (
        <Volume2 className="size-4" aria-hidden />
      )}
      {showLabel ? <span>{label}</span> : null}
    </button>
  );
});
