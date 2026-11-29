import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Activity,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  GitBranch,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import type { Project } from '@/features/projects/api';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { RoutineAutomationDetails } from '@/features/tasks/routine-panel';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import { automationApi, type Automation, type AutomationRun } from './automation-api';
import { AutomationDeliveryStatus } from './automation-delivery-status';
import {
  automationLastRunLabel,
  automationNextRunLabel,
  automationTriggerLabel,
  formatAutomationDateTime,
  isCompletedOneTimeTask,
} from './automation-display';
import { isSystemManagedAutomation } from './automation-management';
import { AutomationContinueButton } from './automation-task-card';
import {
  actionLabel,
  automationTaskSummary,
  formatDate,
  isActiveRun,
  safetyDescription,
  safetyMode,
  statusClass,
  visibleAutomationDescription,
} from './automation-workspace-helpers';
import type { AutomationsMessages, CronMessages } from './automation-workspace.types';

function OverviewItem({
  icon,
  label,
  value,
  description,
  descriptionTitle,
  valueTone = 'default',
}: {
  icon: ReactNode;
  label: string;
  value: string;
  description?: string;
  descriptionTitle?: string;
  valueTone?: 'default' | 'danger';
}) {
  return (
    <div className="grid grid-cols-[1.25rem_1fr] gap-2.5">
      <span className="mt-0.5 text-fg-subtle">{icon}</span>
      <div className="min-w-0">
        <div className="text-xs font-medium text-fg-muted">{label}</div>
        <div className={cn(
          'mt-1 text-sm font-medium leading-5',
          valueTone === 'danger' ? 'text-red-700 dark:text-red-300' : 'text-fg',
        )}>
          {value}
        </div>
        {description ? (
          <div className="mt-1 text-xs leading-5 text-fg-subtle" title={descriptionTitle}>{description}</div>
        ) : null}
      </div>
    </div>
  );
}

function AutomationOverview({
  automation,
  labels,
  cronLabels,
  language,
  projects,
  assigneeLabel,
}: {
  automation: Automation;
  labels: AutomationsMessages;
  cronLabels: CronMessages;
  language: StoredLanguage;
  projects: Project[];
  assigneeLabel: string;
}) {
  const mode = safetyMode(automation);
  const nextRun = automationNextRunLabel(automation, labels, language);
  const nextRunExact = automation.state.nextRunAtMs
    ? formatAutomationDateTime(automation.state.nextRunAtMs, language)
    : undefined;
  const technicalRows: Array<{ label: string; value: string }> = [];

  if (automation.trigger.kind === 'schedule') {
    const schedule = automation.trigger.schedule;
    technicalRows.push({
      label: labels.info.scheduleType,
      value: schedule.kind === 'interval'
        ? labels.info.fixedInterval
        : schedule.kind === 'cron'
          ? labels.info.calendarSchedule
          : labels.info.oneTimeSchedule,
    });
    if (schedule.kind === 'interval') {
      technicalRows.push({ label: labels.info.rawInterval, value: `${schedule.everyMs} ms` });
      if (schedule.anchorMs) {
        technicalRows.push({ label: labels.info.anchor, value: formatAutomationDateTime(schedule.anchorMs, language) });
      }
    } else if (schedule.kind === 'cron') {
      technicalRows.push({ label: labels.info.expression, value: schedule.expr });
      if (schedule.tz) technicalRows.push({ label: labels.info.timezone, value: schedule.tz });
    } else {
      technicalRows.push({ label: labels.info.oneTimeSchedule, value: schedule.at });
    }
  } else if (automation.trigger.kind === 'event') {
    technicalRows.push({ label: labels.info.eventType, value: automation.trigger.eventType });
    if (automation.trigger.source) {
      technicalRows.push({ label: labels.info.eventSource, value: automation.trigger.source });
    }
  } else if (automation.trigger.kind === 'webhook' && automation.trigger.secretId) {
    technicalRows.push({ label: labels.info.webhookSecret, value: automation.trigger.secretId });
  }

  return (
    <aside className="h-fit overflow-hidden rounded-xl bg-surface-panel">
      <div className="border-b border-edge-subtle px-4 py-3">
        <h3 className="text-sm font-semibold text-fg">{labels.info.overview}</h3>
      </div>
      <div className="grid gap-4 p-4">
        <OverviewItem
          icon={<CalendarClock className="size-4" aria-hidden />}
          label={labels.info.schedule}
          value={automationTriggerLabel(automation.trigger, labels, cronLabels, language)}
          description={automation.enabled ? `${labels.info.nextRun}：${nextRun}` : nextRun}
          descriptionTitle={nextRunExact}
        />
        <OverviewItem
          icon={automation.action.kind === 'task_command'
            ? <CheckCircle2 className="size-4" aria-hidden />
            : <Zap className="size-4" aria-hidden />}
          label={automation.action.kind === 'agent' ? labels.form.agent : labels.info.action}
          value={automation.action.kind === 'agent' ? assigneeLabel : actionLabel(automation.action, labels)}
        />
        <OverviewItem
          icon={<ShieldCheck className="size-4" aria-hidden />}
          label={labels.info.permission}
          value={labels.safety[mode]}
          description={safetyDescription(mode, labels)}
        />
        <OverviewItem
          icon={<GitBranch className="size-4" aria-hidden />}
          label={labels.info.project}
          value={projects.find((project) => project.id === automation.projectId)?.name ?? labels.info.noProject}
        />
        <OverviewItem
          icon={<MessageCircle className="size-4" aria-hidden />}
          label={labels.info.conversation}
          value={automation.conversationMode === 'continuous' ? labels.info.continuousConversation : labels.info.newConversation}
        />
        <OverviewItem
          icon={<CircleAlert className="size-4" aria-hidden />}
          label={labels.info.notifications}
          value={automation.delivery.notificationPolicy === 'all'
            ? labels.info.notifyAll
            : automation.delivery.notificationPolicy === 'none'
              ? labels.info.notifyNone
              : labels.info.notifyAttention}
        />
        <OverviewItem
          icon={<Activity className="size-4" aria-hidden />}
          label={labels.info.lastRun}
          value={automationLastRunLabel(automation, labels, language)}
          valueTone={automation.state.lastRunStatus === 'failed' || automation.state.lastRunStatus === 'timeout'
            ? 'danger'
            : 'default'}
        />

        {automation.state.consecutiveFailures ? (
          <div className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {labels.dashboard.failures}：{automation.state.consecutiveFailures}
            {automation.state.lastError ? <p className="mt-1 break-words text-xs">{automation.state.lastError}</p> : null}
          </div>
        ) : automation.state.lastError ? (
          <p className="break-words text-sm text-red-700 dark:text-red-300">{automation.state.lastError}</p>
        ) : null}

        {technicalRows.length > 0 ? (
          <details className="group border-t border-edge-subtle pt-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">
              <span>{labels.info.technicalDetails}</span>
              <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="mt-3 grid gap-2">
              {technicalRows.map((row) => (
                <div key={`${row.label}:${row.value}`} className="grid gap-0.5">
                  <span className="text-xs text-fg-subtle">{row.label}</span>
                  <span className="break-all font-mono text-xs text-fg-muted">{row.value}</span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </aside>
  );
}

export function AutomationDetails({
  automation,
  runs,
  runsLoading,
  runsError,
  labels,
  cronLabels,
  language,
  projects,
  agentOptions,
  defaultAgentId,
  busyAction,
  onEdit,
  onSelectRun,
  onAction,
}: {
  automation: Automation;
  runs: AutomationRun[];
  runsLoading: boolean;
  runsError?: string;
  labels: AutomationsMessages;
  cronLabels: CronMessages;
  language: StoredLanguage;
  projects: Project[];
  agentOptions: ChatAgentOption[];
  defaultAgentId?: string;
  busyAction: string | null;
  onEdit: (automation: Automation) => void;
  onSelectRun: (runId: string) => void;
  onAction: (actionKey: string, action: () => Promise<unknown>, successTitle?: string) => Promise<boolean>;
}) {
  const runBusy = busyAction === `automation:${automation.id}:run`;
  const toggleBusy = busyAction === `automation:${automation.id}:toggle`;
  const deleteBusy = busyAction === `automation:${automation.id}:delete`;
  const canToggle = !isCompletedOneTimeTask(automation) && (!automation.management || automation.management.editable.includes('enabled'));
  const canRun = !automation.management || automation.management.runnable;
  const canEdit = !automation.management || automation.management.editable.includes('trigger');
  const canDelete = !automation.management || automation.management.deletable;
  const actionAgentId = automation.action.kind === 'agent' ? automation.action.agentId : undefined;
  const assignee = agentOptions.find((agent) => agent.id === (actionAgentId ?? defaultAgentId));
  const assigneeName = assignee ? agentListDisplayName(assignee, messages(language).agentsSettings) : undefined;
  const assigneeLabel = actionAgentId
    ? assigneeName ?? actionAgentId
    : assigneeName ? labels.form.defaultAgentWithName.replace('{{name}}', assigneeName) : labels.form.defaultAgent;

  return (
    <article className="min-w-0 overflow-hidden">
      <header className="flex flex-col items-start gap-3 border-b border-edge px-5 py-4">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-lg font-semibold text-fg">{automation.name}</h2>
            <span className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-xs',
              automation.enabled ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-surface-hover text-fg-muted',
            )}>
              {isCompletedOneTimeTask(automation) ? (language === 'zh' ? '已完成' : 'Completed') : automation.enabled ? labels.enabled : labels.paused}
            </span>
          </div>
          {visibleAutomationDescription(automation) ? (
            <p className="mt-1 text-sm text-fg-muted">{visibleAutomationDescription(automation)}</p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-edge-subtle bg-surface-grouped px-2 py-1">
              <CalendarClock className="size-3.5" aria-hidden />
              {automationTriggerLabel(automation.trigger, labels, cronLabels, language)}
            </span>
          </div>
        </div>
        {canToggle || canRun || canEdit || canDelete ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            {canEdit && !isSystemManagedAutomation(automation) ? (
              <AutomationContinueButton
                automationId={automation.id}
                language={language}
                runId={runs[0] && ['failed', 'timeout'].includes(runs[0].status) ? runs[0].id : undefined}
              />
            ) : null}
            {canToggle ? (
              <Button
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() => void onAction(
                  `automation:${automation.id}:toggle`,
                  () => automation.enabled ? automationApi.pause(automation.id) : automationApi.resume(automation.id),
                  automation.enabled ? labels.feedback.paused : labels.dashboard.resumed,
                )}
              >
                {toggleBusy ? <RefreshCw className="size-4 animate-spin" /> : automation.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}
                {automation.enabled ? labels.dashboard.pause : labels.dashboard.resume}
              </Button>
            ) : null}
            {canRun ? (
              <Button
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() => void onAction(
                  `automation:${automation.id}:run`,
                  () => automationApi.runNow(automation.id),
                  labels.feedback.rerunQueued,
                )}
              >
                {runBusy ? <RefreshCw className="size-4 animate-spin" /> : <Play className="size-4" />}
                {labels.dashboard.runNow}
              </Button>
            ) : null}
            {canEdit || canDelete ? (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <Button variant="ghost" className="size-9 p-0" aria-label={labels.details.moreActions}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content align="end" className="z-70 min-w-40 rounded-lg border border-edge bg-surface-overlay p-1 shadow-popover">
                    {canEdit ? (
                      <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-fg outline-none hover:bg-surface-hover" onSelect={() => onEdit(automation)}>
                        <Pencil className="size-4" />{labels.edit}
                      </DropdownMenu.Item>
                    ) : null}
                    {canDelete ? (
                      <DropdownMenu.Item
                        className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-red-700 outline-none hover:bg-red-500/10 dark:text-red-300"
                        disabled={busyAction !== null}
                        onSelect={() => {
                          if (window.confirm(labels.experience.deleteConfirm)) {
                            void onAction(`automation:${automation.id}:delete`, () => automationApi.remove(automation.id), labels.dashboard.deleted);
                          }
                        }}
                      >
                        {deleteBusy ? <RefreshCw className="size-4 animate-spin" /> : <Trash2 className="size-4" />}{labels.dashboard.delete}
                      </DropdownMenu.Item>
                    ) : null}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="grid gap-5 p-5">
        {automation.action.kind === 'routine' ? <RoutineAutomationDetails routineId={automation.action.routineId} language={language} /> : null}
        {automation.action.kind === 'agent' ? (
          <section aria-label={language === 'zh' ? '要做的事' : 'What this task does'}>
            <h3 className="mb-2 text-sm font-semibold text-fg">{language === 'zh' ? '要做的事' : 'What this task does'}</h3>
            <div className="max-h-48 overflow-y-auto text-sm leading-6 text-fg-muted"><MarkdownView content={automation.action.instruction} compact /></div>
          </section>
        ) : null}
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-fg">{labels.dashboard.latestResult}</h3>
            {runs[0] ? <Button variant="secondary" onClick={() => onSelectRun(runs[0].id)}>{labels.experience.viewResult}</Button> : null}
          </div>
          {runsError ? (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">{runsError}</p>
          ) : runsLoading ? (
            <Skeleton className="h-28 w-full" />
          ) : runs[0] ? (
            <div className="space-y-3 rounded-lg border border-edge-subtle bg-surface-panel p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <span className={cn('rounded-full px-2 py-0.5', statusClass(runs[0].status))}>{labels.status[runs[0].status]}</span>
                {formatDate(runs[0].createdAtMs, labels, language)}
              </div>
              <MarkdownView content={runs[0].error || runs[0].summary || (isActiveRun(runs[0]) ? labels.runDetail.resultPending : labels.runDetail.noResult)} compact />
            </div>
          ) : (
            <p className="text-sm text-fg-muted">{labels.experience.noRuns}</p>
          )}
          {runs[0] && !isActiveRun(runs[0]) ? <AutomationDeliveryStatus runId={runs[0].id} language={language} /> : null}
          <p className="mt-3 text-xs text-fg-muted">
            {automation.enabled
              ? `${labels.next}: ${automationNextRunLabel(automation, labels, language)}`
              : isCompletedOneTimeTask(automation)
                ? (language === 'zh' ? '已按计划完成' : 'Completed as scheduled')
                : labels.paused}
          </p>
        </section>
        <div className="grid gap-5">
          <section className="min-w-0">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">{labels.dashboard.runHistory}</h3>
                <p className="mt-1 text-sm text-fg-muted">{labels.dashboard.runHistoryDescription}</p>
              </div>
              <span className="rounded-full bg-surface-grouped px-2.5 py-1 text-xs text-fg-muted">{runs.length}</span>
            </div>
            {runsLoading ? <Skeleton className="h-24 w-full" /> : runs.length === 0 ? null : (
              <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
                {runs.slice(0, 8).map((run) => (
                  <button key={run.id} type="button" className="block w-full p-3 text-left hover:bg-surface-hover" onClick={() => onSelectRun(run.id)}>
                    <div className="flex min-w-0 items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        {run.status === 'succeeded' ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-300" /> : <Activity className="size-4 shrink-0 text-fg-muted" />}
                        <span className="truncate text-sm font-medium text-fg">{formatDate(run.createdAtMs, labels, language)}</span>
                      </div>
                      <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs', statusClass(run.status))}>{labels.status[run.status]}</span>
                    </div>
                    <p className={cn('mt-1 line-clamp-2 pl-6 text-sm text-fg-muted', run.error && 'text-red-700 dark:text-red-300')}>
                      {run.error || run.summary || actionLabel(run.actionSnapshot, labels)}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </section>
          <details className="rounded-lg border border-edge-subtle p-4">
            <summary className="cursor-pointer text-sm font-medium text-fg">{labels.experience.settings}</summary>
            <div className="mt-4 space-y-4">
              <MarkdownView content={automationTaskSummary(automation, labels)} compact />
              <AutomationOverview automation={automation} labels={labels} cronLabels={cronLabels} language={language} projects={projects} assigneeLabel={assigneeLabel} />
            </div>
          </details>
        </div>
      </div>
    </article>
  );
}
