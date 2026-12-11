import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

export const modelPickerTriggerClassName =
  'min-h-11 bg-surface-panel shadow-surface hover:border-edge-strong dark:bg-surface-inset dark:shadow-none';

export function ModelUseGroup({ section, title, children }: { section: string; title: string; children: ReactNode }) {
  return <section data-model-section={section} className="min-w-0">
    <h3 className="mb-2 px-1 text-xs font-medium text-fg-muted">{title}</h3>
    <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl border border-edge bg-surface-panel dark:bg-surface-grouped/60">
      {children}
    </div>
  </section>;
}

export function ModelUseService({ name, manageLabel, onManage, disabled }: {
  name?: string;
  manageLabel: string;
  onManage?: () => void;
  disabled?: boolean;
}) {
  if (!onManage) return name ? <p className="px-0.5 text-xs text-fg-subtle">{name}</p> : null;
  return <Button variant="ghost" disabled={disabled}
    aria-label={name ? `${manageLabel} · ${name}` : manageLabel}
    className="-ml-1.5 min-h-7 max-w-full justify-start gap-1 rounded-md px-1.5 py-0.5 text-xs font-normal text-fg-subtle hover:bg-surface-hover hover:text-fg"
    onClick={onManage}>
    <span className="truncate">{name || manageLabel}</span>
    <ChevronRight className="size-3 shrink-0" aria-hidden />
  </Button>;
}

export function ModelUseRow({ description, picker, actions, inline, actionColumn }: {
  description?: ReactNode;
  picker: ReactNode;
  actions?: ReactNode;
  inline?: boolean;
  actionColumn?: boolean;
}) {
  if (inline) return <div className="min-w-0 space-y-1 py-2">{picker}</div>;

  return <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-4 py-3.5 transition-colors duration-150 hover:bg-surface-grouped/60 dark:hover:bg-surface-hover/30 sm:px-5 @min-[40rem]:gap-x-4 ${actionColumn
    ? '@min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_4.5rem]'
    : '@min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]'}`}>
    <div className="col-start-1 row-start-1 min-w-0 pt-0.5">{description}</div>
    <div className="col-span-2 row-start-2 w-full min-w-0 @min-[40rem]:col-span-1 @min-[40rem]:col-start-2 @min-[40rem]:row-start-1">{picker}</div>
    {actions && <div className="col-start-2 row-start-1 flex justify-end @min-[40rem]:col-start-3">{actions}</div>}
  </div>;
}
