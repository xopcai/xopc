import { GitBranch } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import type {
  Automation,
  AutomationAction,
  AutomationRun,
  AutomationRunEvent,
  AutomationSafetyMode,
} from './automation-api';
import { formatAutomationDateTime } from './automation-display';
import type { ActionMode } from './automation-form';
import type { AutomationsMessages, RunEventLabels } from './automation-workspace.types';

export const DISMISSED_EXECUTION_ISSUES_STORAGE_KEY = 'xopc.automations.dismissedExecutionIssues';

export const inputClass = 'min-h-11 w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-base sm:min-h-0 sm:text-sm text-fg outline-none focus:border-accent';

export function readDismissedExecutionIssues(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_EXECUTION_ISSUES_STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

export function formatDate(ms: number | undefined, labels: AutomationsMessages, language: StoredLanguage): string {
  if (!ms) return labels.never;
  return formatAutomationDateTime(ms, language);
}

export function actionLabel(action: AutomationAction, labels: AutomationsMessages): string {
  if (action.kind === 'routine') return `Routine · v${action.version}`;
  if (action.kind === 'system') {
    if (action.capability === 'home.advisor.refresh') return 'Home AI suggestions refresh';
    if (action.capability === 'memory.temporal_sweep') return 'Memory temporal sweep';
    if (action.capability === 'memory.daily_reconciliation') return 'Memory daily reconciliation';
    return 'Memory weekly knowledge maintenance';
  }

  if (action.kind === 'task_command') return labels.action.taskWithId.replace('{id}', action.taskId);
  return action.agentId ? labels.action.agentWithId.replace('{id}', action.agentId) : labels.action.agent;
}

export function actionModeLabel(mode: ActionMode, labels: AutomationsMessages): string {
  if (mode === 'task_command') return labels.action.runTask;
  return labels.action.runAgent;
}

export function safetyMode(automation: Automation): AutomationSafetyMode {
  return automation.safety?.mode ?? 'auto_apply';
}

export function safetyDescription(mode: AutomationSafetyMode, labels: AutomationsMessages): string {
  if (mode === 'suggest_only') return labels.safety.suggestOnlyDescription;
  if (mode === 'ask_before_apply') return labels.safety.askBeforeApplyDescription;
  return labels.safety.autoApplyDescription;
}

export function statusClass(status?: AutomationRun['status']): string {
  if (status === 'succeeded') return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  if (status === 'failed' || status === 'timeout') return 'bg-red-500/10 text-red-700 dark:text-red-300';
  if (status === 'running' || status === 'queued' || status === 'cancelling') return 'bg-blue-500/10 text-blue-700 dark:text-blue-300';
  return 'bg-surface-hover text-fg-muted';
}

export function formatDuration(ms: number | undefined, labels: AutomationsMessages): string {
  if (ms == null) return labels.never;
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

export function isActiveRun(run: AutomationRun): boolean {
  return run.status === 'running' || run.status === 'queued' || run.status === 'cancelling';
}

export function needsAttention(run: AutomationRun): boolean {
  return run.status === 'failed' || run.status === 'timeout';
}

export function automationTaskSummary(automation: Automation, labels: AutomationsMessages): string {
  if (automation.action.kind === 'system') return actionLabel(automation.action, labels);
  if (automation.action.kind === 'agent') return automation.action.instruction;
  return actionLabel(automation.action, labels);
}

export function visibleAutomationDescription(automation: Automation): string {
  return automation.description?.trim() ?? '';
}

function runSortWeight(run: AutomationRun): number {
  if (isActiveRun(run)) return 0;
  if (needsAttention(run)) return 1;
  if (run.status === 'succeeded') return 2;
  return 3;
}

export function sortRunsForOperations(runs: AutomationRun[]): AutomationRun[] {
  return [...runs].sort((a, b) => {
    const weight = runSortWeight(a) - runSortWeight(b);
    if (weight !== 0) return weight;
    return b.createdAtMs - a.createdAtMs;
  });
}

export function runEventLabel(event: AutomationRunEvent, labels: AutomationsMessages): string {
  const eventLabels: RunEventLabels = labels.events;
  const data = event.data && typeof event.data === 'object' ? event.data as Record<string, unknown> : {};
  const actionKind = typeof data.actionKind === 'string' ? data.actionKind : null;
  const status = typeof data.status === 'string' && data.status in labels.status
    ? labels.status[data.status as keyof typeof labels.status]
    : null;

  switch (event.type) {
    case 'run.queued':
      if (event.message.toLowerCase().includes('manual')) return eventLabels.manualQueued;
      if (event.message.toLowerCase().includes('scheduled')) return eventLabels.scheduledQueued;
      return eventLabels.eventQueued;
    case 'run.started':
      return eventLabels.runStarted;
    case 'action.started':
      return actionKind ? eventLabels.actionStarted.replace('{kind}', actionKind) : eventLabels.actionStartedFallback;
    case 'action.completed':
      return actionKind ? eventLabels.actionCompleted.replace('{kind}', actionKind) : eventLabels.actionCompletedFallback;
    case 'action.failed':
      return actionKind ? eventLabels.actionFailed.replace('{kind}', actionKind) : eventLabels.actionFailedFallback;
    case 'run.completed':
      return status ? eventLabels.runCompleted.replace('{status}', status) : eventLabels.runCompletedFallback;
    default:
      return event.message;
  }
}

export function eventTone(type: AutomationRunEvent['type']): string {
  if (type.endsWith('.failed')) return 'bg-red-500';
  if (type.endsWith('.completed')) return 'bg-emerald-500';
  if (type.endsWith('.started')) return 'bg-blue-500';
  return 'bg-fg-muted';
}

export function ReviewList({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div className="mt-3">
      <div className="text-xs font-medium text-fg-muted">{title}</div>
      <ul className="mt-1 space-y-1 text-sm text-fg">
        {items.length > 0 ? items.map((item) => <li key={item}>- {item}</li>) : <li className="text-fg-muted">{empty}</li>}
      </ul>
    </div>
  );
}

export function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-medium uppercase text-fg-muted">{label}</div>
      <div className="mt-1 truncate text-sm text-fg">{value}</div>
    </div>
  );
}

export function DetailLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[5rem_1fr] gap-2">
      <span>{label}</span>
      <span className="min-w-0 truncate text-fg">{value}</span>
    </div>
  );
}

export function EmptyState({
  className,
  icon,
  title,
}: {
  className?: string;
  icon: ReactNode;
  title: string;
}) {
  return (
    <div className={cn('flex min-h-48 flex-col items-center justify-center text-fg-muted', className)}>
      {icon}
      <div className="mt-2 text-sm">{title}</div>
    </div>
  );
}

export function Section({ title, step, description }: { title: string; step?: string; description?: string }) {
  return (
    <div className="flex items-start gap-2 pt-2">
      {step ? (
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent/10 text-xs font-semibold text-accent-fg">{step}</span>
      ) : (
        <GitBranch className="mt-0.5 size-4 text-fg-muted" />
      )}
      <div>
        <div className="text-sm font-semibold text-fg">{title}</div>
        {description ? <p className="mt-0.5 text-xs leading-5 text-fg-muted">{description}</p> : null}
      </div>
    </div>
  );
}
