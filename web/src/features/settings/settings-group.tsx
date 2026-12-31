import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';

export function SettingsGroup({
  title,
  headerTrailing,
  footer,
  children,
  className,
  danger = false,
}: {
  title?: ReactNode;
  headerTrailing?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  danger?: boolean;
}) {
  return (
    <section className={cn('min-w-0', className)}>
      {title || headerTrailing ? (
        <div className="mb-2 flex items-center justify-between gap-3 px-1">
          {title ? (
            <h2 className={cn('text-xs font-medium', danger ? 'text-danger-fg' : 'text-fg-muted')}>
              {title}
            </h2>
          ) : <span />}
          {headerTrailing ? <div className="shrink-0 text-xs text-fg-subtle">{headerTrailing}</div> : null}
        </div>
      ) : null}
      <div
        className={cn(
          'flex flex-col gap-1 overflow-hidden rounded-xl bg-surface-hover/20 p-1 [&>*]:rounded-lg [&>*]:bg-surface-base/45',
          danger && 'ring-1 ring-inset ring-danger-fg/20',
        )}
      >
        {children}
      </div>
      {footer ? (
        <p className="mt-2 px-1 text-xs leading-5 text-fg-subtle">{footer}</p>
      ) : null}
    </section>
  );
}

export function SettingsRow({
  label,
  detail,
  trailing,
  children,
  className,
  stacked = false,
}: {
  label?: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
  className?: string;
  stacked?: boolean;
}) {
  return (
    <div
      className={cn(
        'px-4 py-3.5 sm:px-5',
        stacked ? 'space-y-3' : 'flex min-h-12 items-center justify-between gap-5',
        className,
      )}
    >
      {label || detail ? (
        <div className="min-w-0 flex-1">
          {label ? <div className="text-sm font-medium text-fg">{label}</div> : null}
          {detail ? <p className="mt-0.5 text-xs leading-5 text-fg-muted">{detail}</p> : null}
        </div>
      ) : null}
      {children}
      {trailing ? <div className="min-w-0 shrink-0">{trailing}</div> : null}
    </div>
  );
}
