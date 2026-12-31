import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** Accessible toggle switch matching xopc Calm Intelligence switch patterns. */
export function CompactSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled,
  size = 'md',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  size?: 'md' | 'sm';
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group flex shrink-0 cursor-pointer items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel disabled:cursor-not-allowed disabled:opacity-55"
    >
      <span
        aria-hidden
        className={cn(
          'flex items-center rounded-full bg-fg-muted/30 p-0.5 transition-colors group-aria-checked:bg-accent motion-reduce:transition-none',
          size === 'sm' ? 'h-5 w-9' : 'h-6 w-11',
        )}
      >
        <span
          className={cn(
            'rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none',
            size === 'sm'
              ? 'size-4 group-aria-checked:translate-x-4'
              : 'size-5 group-aria-checked:translate-x-5',
          )}
        />
      </span>
    </button>
  );
}

/** Subtle circular "?" disclosure trigger for secondary explanations. */
export function InfoHintButton({
  open,
  onToggle,
  ariaLabel,
  controlsId,
}: {
  open: boolean;
  onToggle: () => void;
  ariaLabel: string;
  controlsId: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-expanded={open}
      aria-controls={controlsId}
      onClick={onToggle}
      className={cn(
        'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border text-[11px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        open
          ? 'border-accent bg-accent-soft text-accent-fg'
          : 'border-edge bg-surface-panel text-fg-subtle hover:border-edge-strong hover:text-fg',
      )}
    >
      ?
    </button>
  );
}

/** Collapsible inline help note paired with InfoHintButton. */
export function InlineInfoTip({
  id,
  open,
  children,
  className,
}: {
  id: string;
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  if (!open) return null;
  return (
    <div
      id={id}
      className={cn(
        'rounded-lg bg-surface-base/75 px-3 py-2 text-xs leading-5 text-fg-muted',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Compact right-aligned input frame with trailing unit label. */
export function UnitInputFrame({
  unit,
  invalid,
  className,
  children,
}: {
  unit: string;
  invalid?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-center rounded-lg border bg-surface-panel transition-colors focus-within:ring-2',
        invalid
          ? 'border-danger-solid focus-within:border-danger-solid focus-within:ring-danger-solid/15'
          : 'border-edge focus-within:border-accent focus-within:ring-accent/15',
        className,
      )}
    >
      {children}
      <span className="shrink-0 select-none pr-2.5 pl-1 text-xs text-fg-subtle">{unit}</span>
    </div>
  );
}
