import { Activity, CheckCircle2, CircleAlert, Play } from 'lucide-react';
import type { ReactNode } from 'react';

import { RefreshButton } from '@/components/ui/refresh-button';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import type { AutomationRun } from './automation-api';
import {
  EmptyState,
  formatDate,
  isActiveRun,
  needsAttention,
  statusClass,
} from './automation-workspace-helpers';
import type { AutomationOwnership, AutomationsMessages } from './automation-workspace.types';

function OverviewMetric({
  icon,
  label,
  value,
  tone = 'default',
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  tone?: 'default' | 'danger';
  active?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className={cn('shrink-0', tone === 'danger' ? 'text-red-600 dark:text-red-300' : 'text-fg-subtle')}>{icon}</span>
      <span className="truncate text-xs font-medium text-fg-muted">{label}</span>
      <span className={cn('ml-auto truncate text-sm font-semibold tabular-nums', tone === 'danger' ? 'text-red-700 dark:text-red-300' : 'text-fg')}>{value}</span>
    </>
  );
  const className = cn(
    'flex min-h-12 min-w-0 items-center gap-2.5 bg-surface-panel px-3 py-2.5 text-left transition-colors',
    active && 'bg-accent/8',
    onClick && 'cursor-pointer hover:bg-surface-hover focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
  );
  const accessibleLabel = `${label}: ${value}`;
  return onClick
    ? <button type="button" className={className} onClick={onClick} aria-label={accessibleLabel} aria-pressed={active}>{content}</button>
    : <div className={className} aria-label={accessibleLabel}>{content}</div>;
}

export function AutomationActivityView({
  runs,
  ownership,
  labels,
  language,
  unreadCount,
  loading,
  onOwnershipChange,
  onRefresh,
  onSelectRun,
}: {
  runs: AutomationRun[];
  ownership: AutomationOwnership;
  labels: AutomationsMessages;
  language: StoredLanguage;
  unreadCount: number;
  loading: boolean;
  onOwnershipChange: (ownership: AutomationOwnership) => void;
  onRefresh: () => void;
  onSelectRun: (runId: string) => void;
}) {
  const runningCount = runs.filter(isActiveRun).length;
  const attentionCount = runs.filter(needsAttention).length;
  return (
    <section className="overflow-hidden rounded-xl bg-surface-panel" aria-labelledby="automation-activity-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-edge-subtle px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id="automation-activity-title" className="text-sm font-semibold text-fg">{labels.dashboard.activity}</h2>
          <p className="mt-1 text-sm leading-6 text-fg-muted">{labels.dashboard.activityDescription}</p>
        </div>
        <div className="flex items-center gap-2">
          <SlidingTabList className="flex rounded-lg bg-surface-inset p-0.5" role="group" aria-label={labels.filters.ownership} indicatorClassName="rounded-md bg-surface-panel shadow-sm">
            <button
              type="button"
              className={cn('rounded-md px-2.5 py-1.5 text-xs font-medium text-fg-muted hover:text-fg', ownership === 'user' && 'bg-surface-panel text-fg shadow-sm')}
              onClick={() => onOwnershipChange('user')}
              aria-pressed={ownership === 'user'}
            >
              {labels.filters.userManaged}
            </button>
            <button
              type="button"
              className={cn('rounded-md px-2.5 py-1.5 text-xs font-medium text-fg-muted hover:text-fg', ownership === 'system' && 'bg-surface-panel text-fg shadow-sm')}
              onClick={() => onOwnershipChange('system')}
              aria-pressed={ownership === 'system'}
            >
              {labels.system.title}
            </button>
          </SlidingTabList>
          <RefreshButton className="size-9 shrink-0 p-0" loading={loading} label={labels.refresh} onClick={onRefresh} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-px border-b border-edge-subtle bg-edge-subtle lg:grid-cols-4">
        <OverviewMetric icon={<Activity className="size-4" aria-hidden />} label={labels.metrics.total} value={String(runs.length)} />
        <OverviewMetric icon={<Play className="size-4" aria-hidden />} label={labels.metrics.running} value={String(runningCount)} />
        <OverviewMetric icon={<CircleAlert className="size-4" aria-hidden />} label={labels.dashboard.needsAttention} value={String(attentionCount)} tone={attentionCount > 0 ? 'danger' : 'default'} />
        <OverviewMetric icon={<CheckCircle2 className="size-4" aria-hidden />} label={labels.filters.unread} value={String(unreadCount)} />
      </div>
      {runs.length === 0 ? (
        <EmptyState className="min-h-64 rounded-none border-0 shadow-none" icon={<Activity className="size-5" />} title={labels.empty.runs} />
      ) : (
        <div className="divide-y divide-edge-subtle">
          {runs.map((run) => (
            <button
              key={run.id}
              type="button"
              className="flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5"
              onClick={() => onSelectRun(run.id)}
            >
              <span className={cn(
                'mt-1.5 size-2 shrink-0 rounded-full',
                isActiveRun(run) ? 'bg-blue-500' : needsAttention(run) ? 'bg-red-500' : 'bg-emerald-500',
              )} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium text-fg">{run.automationName}</span>
                  {run.readAtMs == null && !isActiveRun(run) ? <span className="size-2 shrink-0 rounded-full bg-blue-500"><span className="sr-only">{labels.filters.unread}</span></span> : null}
                </span>
                <span className={cn('mt-1 line-clamp-2 block text-sm text-fg-muted', run.error && 'text-red-700 dark:text-red-300')}>
                  {run.error || run.summary || labels.status[run.status]}
                </span>
                <span className="mt-1 block text-xs text-fg-subtle">{formatDate(run.createdAtMs, labels, language)}</span>
              </span>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs', statusClass(run.status))}>
                {labels.status[run.status]}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
