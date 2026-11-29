import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  GitBranch,
  ListTree,
  MessageCircle,
  Sparkles,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import type {
  AutomationRepairDraft,
  AutomationRun,
  AutomationRunEvent,
} from './automation-api';
import { automationTriggerLabel } from './automation-display';
import { automationRunFailureSummary } from './automation-result-state';
import { AutomationContinueButton } from './automation-task-card';
import {
  DetailLine,
  eventTone,
  formatDate,
  formatDuration,
  isActiveRun,
  needsAttention,
  ReviewList,
  runEventLabel,
  statusClass,
} from './automation-workspace-helpers';
import type { AutomationsMessages, CronMessages } from './automation-workspace.types';

function JsonDetails({
  value,
  labels,
  title,
  defaultExpanded = false,
}: {
  value: unknown;
  labels: AutomationsMessages;
  title: string;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const json = useMemo(() => JSON.stringify(value, null, 2), [value]);
  const lineCount = useMemo(() => json.split('\n').length, [json]);
  const isLong = json.length > 720 || lineCount > 18;
  const preview = isLong ? `${json.split('\n').slice(0, 10).join('\n').trimEnd()}...` : json;

  return (
    <div className="mt-2 rounded-md bg-surface-inset">
      {isLong ? (
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 px-2.5 py-2 text-left text-xs font-medium text-fg-muted hover:bg-surface-hover hover:text-fg"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
        >
          <span>{title}</span>
          <span className="inline-flex items-center gap-1 text-accent-fg">
            {expanded ? labels.details.hideDetails : labels.details.showDetails}
            <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} aria-hidden />
          </span>
        </button>
      ) : (
        <div className="px-2.5 py-2 text-xs font-medium text-fg-muted">{title}</div>
      )}
      <pre className="whitespace-pre-wrap break-all px-2.5 pb-2 text-xs leading-relaxed text-fg-muted">
        {expanded || !isLong ? json : preview}
      </pre>
    </div>
  );
}

export function RunDiagnosticsPanel({
  className,
  run,
  events,
  labels,
  cronLabels,
  language,
  loading,
  repairDraft,
  repairLoading,
  repairApproved,
  busyAction,
  onRepairApprovedChange,
  onSuggestRepair,
  onApplyRepair,
}: {
  className?: string;
  run: AutomationRun | null;
  events: AutomationRunEvent[];
  labels: AutomationsMessages;
  cronLabels: CronMessages;
  language: StoredLanguage;
  loading: boolean;
  repairDraft: AutomationRepairDraft | null;
  repairLoading: boolean;
  repairApproved: boolean;
  busyAction: string | null;
  onRepairApprovedChange: (value: boolean) => void;
  onSuggestRepair: (run: AutomationRun) => void;
  onApplyRepair: (run: AutomationRun) => void;
}) {
  if (!run) {
    return (
      <aside className={cn('flex min-h-64 flex-col justify-center rounded-lg bg-surface-base px-4 text-center text-sm text-fg-muted', className)}>
        <Activity className="mx-auto size-5" />
        <div className="mt-2">{labels.selectRun}</div>
      </aside>
    );
  }

  const result = run.error ? automationRunFailureSummary(run, language) : run.summary;
  const processLink = run.conversationId
    ? `/chat/${encodeURIComponent(run.conversationId)}`
    : null;
  const processLabel = labels.runDetail.openConversation;
  const ProcessIcon = run.conversationId ? MessageCircle : GitBranch;
  const ResultIcon = isActiveRun(run) ? Activity : run.status === 'succeeded' ? CheckCircle2 : CircleAlert;

  return (
    <aside className={cn('rounded-lg bg-surface-base', className)}>
      <div className="border-b border-edge px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-fg">{run.automationName}</div>
            <div className="mt-1 text-xs text-fg-muted">{run.id.slice(0, 8)}</div>
          </div>
          <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs', statusClass(run.status))}>
            {labels.status[run.status]}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          <span>{formatDate(run.createdAtMs, labels, language)}</span>
          <span aria-hidden>·</span>
          <span>{labels.details.duration} {formatDuration(run.durationMs, labels)}</span>
        </div>
        {run.status === 'failed' || run.status === 'timeout' || run.status === 'cancelled' ? (
          <div className="mt-3 flex justify-end">
            {run.actionSnapshot.kind !== 'system' ? (
              <AutomationContinueButton automationId={run.automationId} runId={run.id} language={language} />
            ) : (
              <Button variant="secondary" onClick={() => onSuggestRepair(run)} disabled={repairLoading}>
                <Sparkles className="size-4" />
                {repairLoading ? labels.repair.generating : labels.repair.suggest}
              </Button>
            )}
          </div>
        ) : null}
      </div>

      <section className="border-b border-edge p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-fg">
            <ResultIcon className={cn(
              'size-4',
              isActiveRun(run) ? 'text-blue-500' : needsAttention(run) ? 'text-red-500' : run.status === 'succeeded' ? 'text-emerald-500' : 'text-fg-muted',
            )} />
            {labels.runDetail.resultTitle}
          </div>
          {processLink ? (
            <Button asChild variant="secondary" className="h-8 rounded-md px-2.5 text-xs">
              <Link to={processLink}>
                <ProcessIcon className="size-3.5" />
                {processLabel}
                <ChevronRight className="size-3.5" />
              </Link>
            </Button>
          ) : null}
        </div>
        <div className={cn(
          'mt-3 max-h-80 overflow-y-auto rounded-lg bg-surface-inset p-3',
          run.error && 'bg-danger-soft',
        )}>
          {result ? (
            run.error ? (
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-red-700 dark:text-red-300">{result}</p>
            ) : (
              <MarkdownView content={result} compact className="text-sm" />
            )
          ) : (
            <p className="text-sm leading-relaxed text-fg-muted">
              {isActiveRun(run) ? labels.runDetail.resultPending : labels.runDetail.noResult}
            </p>
          )}
        </div>
      </section>

      <section className="border-b border-edge p-4">
        <div className="text-xs font-semibold uppercase text-fg-muted">{labels.runDetail.runInfo}</div>
        <div className="mt-3 grid gap-2 text-xs text-fg-muted">
          <DetailLine
            label={labels.explain.whyRan}
            value={run.manual ? labels.trigger.manual : automationTriggerLabel(run.triggerSnapshot, labels, cronLabels, language)}
          />
          <DetailLine label={labels.details.started} value={formatDate(run.startedAtMs, labels, language)} />
          {run.model ? <DetailLine label={labels.details.model} value={run.model} /> : null}
        </div>
      </section>

      {repairDraft ? (
        <div className="border-b border-edge px-4 py-3">
          <div className="text-xs font-semibold uppercase text-fg-muted">{labels.repair.title}</div>
          <div className="mt-2 text-sm text-fg">{repairDraft.explanation}</div>
          {repairDraft.expectedEffect ? (
            <div className="mt-2 text-sm text-fg-muted">{repairDraft.expectedEffect}</div>
          ) : null}
          <ReviewList title={labels.repair.risks} items={repairDraft.risks} empty={labels.none} />
          <JsonDetails value={repairDraft.patch} labels={labels} title={labels.details.repairPatch} />
          {repairDraft.requiresApproval ? (
            <label className="mt-3 flex items-start gap-2 text-sm text-fg">
              <input
                className="mt-1"
                type="checkbox"
                checked={repairApproved}
                onChange={(event) => onRepairApprovedChange(event.target.checked)}
              />
              <span>{labels.repair.approval}</span>
            </label>
          ) : null}
          <div className="mt-3 flex justify-end">
            <Button
              variant="primary"
              onClick={() => onApplyRepair(run)}
              disabled={busyAction === `run:${run.id}:repair` || (repairDraft.requiresApproval && !repairApproved)}
            >
              {busyAction === `run:${run.id}:repair` ? labels.feedback.working : labels.repair.apply}
            </Button>
          </div>
        </div>
      ) : null}

      <details className="group px-4 py-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg-muted">
            <ListTree className="size-4 shrink-0" />
            {labels.runDetail.technicalEvents}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-xs text-fg-muted">
            {labels.runDetail.eventCount.replace('{count}', String(events.length))}
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </span>
        </summary>
        <p className="mt-2 text-xs leading-relaxed text-fg-muted">{labels.runDetail.technicalEventsDescription}</p>
        <div className="mt-4">
          {loading ? (
            <div className="space-y-3" aria-label={labels.loading}>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-4/5" />
              <Skeleton className="h-10 w-11/12" />
            </div>
          ) : events.length === 0 ? (
            <div className="text-sm text-fg-muted">{labels.empty.events}</div>
          ) : (
            <ol className="space-y-3">
              {events.map((event) => (
                <li key={event.id} className="grid grid-cols-[0.75rem_1fr] gap-3">
                  <span className={cn('mt-1 size-2 rounded-full', eventTone(event.type))} />
                  <div className="min-w-0">
                    <div className="text-sm text-fg">{runEventLabel(event, labels)}</div>
                    <div className="mt-1 text-xs text-fg-muted">
                      {formatDate(event.createdAtMs, labels, language)} · {event.type}
                    </div>
                    {event.data && typeof event.data === 'object' ? (
                      <details className="group/event mt-2 rounded-md bg-surface-inset">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-2 text-xs font-medium text-fg-muted outline-none hover:text-fg">
                          {labels.details.eventData}
                          <ChevronDown className="size-3.5 transition-transform group-open/event:rotate-180" />
                        </summary>
                        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all border-t border-edge/70 px-2.5 py-2 text-xs leading-relaxed text-fg-muted">
                          {JSON.stringify(event.data, null, 2)}
                        </pre>
                      </details>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </details>
    </aside>
  );
}
