import type { InputHTMLAttributes } from 'react';

import { cn } from '@/lib/cn';

export type SwitchProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> & {
  /** Extra classes applied to the outer switch wrapper. */
  wrapperClassName?: string;
};

/**
 * Calm neutral toggle switch aligned with xopc's restrained design tokens.
 * Built on a native `<input type="checkbox" role="switch">` overlaid across the
 * full track so it works both standalone (direct click) and inside `<label>` rows.
 */
export function Switch({
  className,
  wrapperClassName,
  disabled,
  checked,
  ...props
}: SwitchProps) {
  return (
    <span
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center',
        disabled && 'opacity-50',
        wrapperClassName,
      )}
    >
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        className={cn(
          'peer absolute inset-0 z-10 m-0 size-full cursor-pointer border-0 bg-transparent opacity-0 disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      />
      <span
        aria-hidden
        className={cn(
          'pointer-events-none relative inline-block h-[22px] w-[38px] rounded-full transition-colors duration-150 ease-out motion-reduce:transition-none',
          'bg-edge-strong/85 dark:bg-surface-active',
          'peer-checked:bg-[var(--color-checkbox-accent)]',
          'peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface-panel',
          'after:absolute after:left-[2px] after:top-[2px] after:size-[18px] after:rounded-full after:bg-white after:shadow-xs after:transition-transform after:duration-200 after:ease-out motion-reduce:after:transition-none',
          'peer-checked:after:translate-x-[16px]',
        )}
      />
    </span>
  );
}
