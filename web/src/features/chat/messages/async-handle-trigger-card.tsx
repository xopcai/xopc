import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Square,
  Terminal,
} from 'lucide-react';

import type { Message } from '@/features/chat/messages/messages.types';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { cn } from '@/lib/cn';

type AsyncHandleTrigger = NonNullable<Message['asyncHandleTrigger']>;

function formatDuration(durationSec: number): string {
  const totalSec = Math.max(0, Math.round(durationSec));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${String(sec).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${remMin}m`;
}

function statusMeta(status: AsyncHandleTrigger['status']) {
  switch (status) {
    case 'completed':
      return { Icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400' };
    case 'failed':
      return { Icon: AlertCircle, tone: 'text-red-500' };
    case 'timed_out':
      return { Icon: Clock, tone: 'text-amber-500' };
    case 'interrupted':
      return { Icon: AlertTriangle, tone: 'text-amber-500' };
    case 'cancelled':
      return { Icon: Square, tone: 'text-fg-muted' };
  }
}

export function AsyncHandleTriggerCard({ trigger }: { trigger: AsyncHandleTrigger }) {
  const language = useLocaleStore((state) => state.language);
  const copy = messages(language).chat.asyncHandleTrigger;
  const [expanded, setExpanded] = useState(false);

  const KindIcon = trigger.kind === 'command' ? Terminal : Bot;
  const { Icon: StatusIcon, tone } = statusMeta(trigger.status);
  const kindLabel = trigger.kind === 'command' ? copy.command : copy.subagent;
  const statusLabel = copy.status[trigger.status];
  const hasDetails = Boolean(trigger.output || trigger.label.length > 80);

  return (
    <div
      className="mb-4 max-w-full border-t border-edge-subtle pt-4 text-xs text-fg-muted"
      data-async-handle-trigger={trigger.handleId}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <KindIcon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
          <StatusIcon className={cn('h-3.5 w-3.5 shrink-0', tone)} aria-hidden />
          <span className="shrink-0 font-medium text-fg">
            {kindLabel}{statusLabel}
          </span>
          <span className="shrink-0 text-fg-disabled" aria-hidden>·</span>
          <span
            className={cn(
              'min-w-0 truncate text-fg-subtle',
              trigger.kind === 'command' && 'font-mono text-[11px]',
            )}
            title={trigger.label}
          >
            {trigger.label}
          </span>
          {trigger.durationSec !== undefined ? (
            <>
              <span className="shrink-0 text-fg-disabled" aria-hidden>·</span>
              <span className="shrink-0 tabular-nums text-fg-disabled">
                {formatDuration(trigger.durationSec)}
              </span>
            </>
          ) : null}
        </div>

        {hasDetails ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <span>{expanded ? copy.hideOutput : copy.showOutput}</span>
            {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        ) : null}
      </div>

      {expanded && hasDetails ? (
        <div className="mt-2 space-y-1.5 rounded-lg border border-edge bg-surface-grouped px-3 py-2">
          <div
            className={cn(
              'break-all text-[11px] text-fg',
              trigger.kind === 'command' && 'font-mono',
            )}
          >
            {trigger.label}
          </div>
          {trigger.output ? (
            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-t border-edge-subtle pt-1.5 font-mono text-[11px] leading-relaxed text-fg-muted">
              {trigger.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
