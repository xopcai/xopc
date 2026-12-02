import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function GatewaySettingsDisclosure({ title, hint, icon: Icon, open, children }: {
  title: string;
  hint?: string;
  icon?: LucideIcon;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="group" open={open}>
      <summary className="touch-target flex min-h-10 cursor-pointer list-none items-start gap-2.5 rounded-lg py-2 text-sm [&::-webkit-details-marker]:hidden">
        {Icon ? <Icon className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden /> : null}
        <span className="min-w-0 flex-1">
          <span className="font-medium text-fg">{title}</span>
          {hint ? <span className="mt-0.5 block text-xs leading-relaxed text-fg-muted">{hint}</span> : null}
        </span>
        <ChevronDown className="mt-0.5 size-4 shrink-0 text-fg-muted group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-4 pb-1 pt-2">{children}</div>
    </details>
  );
}
