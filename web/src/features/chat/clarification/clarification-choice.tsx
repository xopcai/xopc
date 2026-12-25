import { Check } from 'lucide-react';

import { cn } from '@/lib/cn';

type Props = {
  label: string;
  description?: string;
  index: number;
  recommended?: boolean;
  recommendedLabel: string;
  selected?: boolean;
  multi?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export function ClarificationChoice({
  label,
  description,
  index,
  recommended,
  recommendedLabel,
  selected,
  multi = false,
  disabled,
  onClick,
}: Props) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={Boolean(selected)}
      className={cn(
        'group flex min-h-11 w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm',
        'transition-[border-color,background-color,color,transform] duration-150 ease-out active:scale-[0.995]',
        'motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-overlay',
        'disabled:pointer-events-none disabled:opacity-50',
        selected
          ? 'border-accent/80 bg-accent-soft/85 ring-1 ring-inset ring-accent/20'
          : 'border-edge bg-surface-panel/85 hover:border-edge-strong hover:bg-surface-hover/55 active:bg-surface-active/50',
      )}
    >
      {index < 9 ? (
        <span
          aria-hidden="true"
          className={cn(
            'hidden size-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-medium tabular-nums transition-colors duration-150 sm:inline-flex',
            selected
              ? 'border-accent/30 bg-accent/15 text-accent-fg'
              : 'border-edge-subtle bg-surface-grouped text-fg-subtle group-hover:border-edge group-hover:text-fg-muted',
          )}
        >
          {index + 1}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 whitespace-normal break-words">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={cn('font-medium leading-snug text-fg', selected && 'text-accent-fg')}>
            {label}
          </span>
          {recommended ? (
            <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium leading-none text-accent-fg">
              {recommendedLabel}
            </span>
          ) : null}
        </span>
        {description ? (
          <span className="mt-0.5 block text-xs leading-snug text-fg-muted">{description}</span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className="flex size-5 shrink-0 items-center justify-center"
      >
        {multi ? (
          <span
            className={cn(
              'flex size-4 items-center justify-center rounded-[5px] border transition-colors duration-150 motion-reduce:transition-none',
              selected
                ? 'border-accent bg-accent text-on-accent'
                : 'border-edge-strong/70 bg-surface-base group-hover:border-accent/60',
            )}
          >
            {selected ? <Check className="size-3" strokeWidth={2.75} /> : null}
          </span>
        ) : selected ? (
          <Check className="size-4 text-accent-fg" strokeWidth={2.25} />
        ) : (
          <span className="size-4 rounded-full border border-edge-strong/50 opacity-0 transition-opacity duration-150 group-hover:opacity-100 motion-reduce:transition-none" />
        )}
      </span>
    </button>
  );
}
