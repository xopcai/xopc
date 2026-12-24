import { CircleAlert, Clock, MessageSquare, Plus, Search, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { RefreshButton } from '@/components/ui/refresh-button';
import { formatScheduleTimeShort } from '@/features/chat/schedules/chat-schedule-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import { AutomationActivityView } from './automation-activity-view';
import {
  automationApi,
  type Automation,
  type AutomationRepairDraft,
  type AutomationRun,
} from './automation-api';
import { AutomationConversation } from './automation-conversation';
import { openAutomationConfigurationChat } from './automation-create-navigation';
import { AutomationDetails } from './automation-details-panel';
import { AutomationDiscovery } from './automation-discovery';
import { automationIntervalMs } from './automation-display';
import { AutomationExecutionPanel } from './automation-execution-panel';
import {
  buildAutomationEditInput,
  formFromAutomation,
  initialForm,
  payloadMatchIsValid,
  type FormState,
} from './automation-form';
import { AutomationListToolbar } from './automation-list-toolbar';
import { isSystemManagedAutomation } from './automation-management';
import { AutomationNavigation } from './automation-navigation';
import {
  automationExecutionIssueMarker,
} from './automation-result-state';
import { AutomationSplitLayout } from './automation-split-layout';
import { AutomationWorkspaceDialogs } from './automation-workspace-dialogs';
import {
  DISMISSED_EXECUTION_ISSUES_STORAGE_KEY,
  isActiveRun,
  readDismissedExecutionIssues,
} from './automation-workspace-helpers';
import type {
  AutomationFilter,
  AutomationOwnership,
  AutomationSourceFilter,
  AutomationsWorkspaceProps,
} from './automation-workspace.types';
import { AutomationsPageSkeleton } from './automations-page-skeleton';
import {
  ChatScheduleDetailPanel,
  chatScheduleStatusMeta,
  chatScheduleTitle,
} from './chat-schedule-detail-panel';
import { scheduledRunPreview } from './schedule-preview';
import { useAutomationsData } from './use-automations-data';

export type { AutomationsWorkspaceProps } from './automation-workspace.types';

export function AutomationsWorkspace({
  projectId,
  embedded = false,
  headerMain,
  title,
  subtitle,
}: AutomationsWorkspaceProps) {
  const language = useLocaleStore((s) => s.language);
  const messageBundle = messages(language);
  const labels = messageBundle.automations;
  const pageTitle = labels.title;
  const cronLabels = messageBundle.cron;
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const [searchParams, setSearchParams] = useSearchParams();
  const activityView = !embedded && searchParams.get('view') === 'activity';
  const runParam = searchParams.get('run')?.trim() ?? '';
  const executionView = searchParams.get('view') === 'execution' && Boolean(runParam);
  const automationParam = searchParams.get('automation')?.trim() ?? '';
  const scheduleKind = searchParams.get('kind') === 'chat_watches' ? 'chat_watches' : 'automations';
  const chatScheduleParam = searchParams.get('chatSchedule')?.trim() ?? '';
  const newTaskView = searchParams.get('new') === '1';
  const setupChat = searchParams.get('setupChat') ?? undefined;
  const draftParam = searchParams.get('draft')?.trim() ?? '';
  const actionParam = searchParams.get('action')?.trim() ?? '';
  const taskIdParam = searchParams.get('taskId')?.trim() ?? '';
  const routeProjectId = searchParams.get('projectId')?.trim() ?? '';
  const projectIdParam = projectId?.trim() || routeProjectId;
  const projectLocked = Boolean(projectId?.trim());
  const draftSeedRef = useRef('');
  const filterParam = searchParams.get('status');
  const filter: AutomationFilter = filterParam === 'active' || filterParam === 'paused' || filterParam === 'completed' || filterParam === 'running' || filterParam === 'attention' ? filterParam : 'all';
  const ownership: AutomationOwnership = searchParams.get('ownership') === 'system' ? 'system' : 'user';
  const sourceParam = searchParams.get('source');
  const sourceFilter: AutomationSourceFilter = sourceParam === 'agent' || sourceParam === 'task_command' ? sourceParam : 'all';
  const searchQuery = searchParams.get('q') ?? '';
  const setFilter = (value: AutomationFilter) => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value === 'all') next.delete('status'); else next.set('status', value);
    next.delete('automation');
    next.delete('chatSchedule');
    return next;
  });
  const setOwnership = (value: AutomationOwnership) => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value === 'user') next.delete('ownership'); else next.set('ownership', value);
    next.delete('automation');
    return next;
  });
  const setSearchQuery = (value: string) => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set('q', value); else next.delete('q');
    next.delete('automation');
    next.delete('chatSchedule');
    return next;
  }, { replace: true });
  const setSourceFilter = (value: AutomationSourceFilter) => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value === 'all') next.delete('source'); else next.set('source', value);
    next.delete('automation');
    return next;
  });
  const clearListFilters = () => setSearchParams((previous) => {
    const next = new URLSearchParams(previous);
    next.delete('status');
    next.delete('source');
    next.delete('q');
    next.delete('automation');
    next.delete('chatSchedule');
    return next;
  });
  const setScheduleKind = useCallback((nextKind: 'automations' | 'chat_watches') => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextKind === 'chat_watches') {
        next.set('kind', 'chat_watches');
        next.delete('ownership');
        if (next.get('status') === 'running') next.set('status', 'active');
        for (const key of ['automation', 'run', 'view', 'new', 'setupChat', 'chatDraft']) next.delete(key);
      } else {
        next.delete('kind');
        next.delete('chatSchedule');
      }
      return next;
    });
  }, [setSearchParams]);
  const openChatSchedule = useCallback((scheduleId: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('kind', 'chat_watches');
      next.set('chatSchedule', scheduleId);
      next.delete('ownership');
      for (const key of ['automation', 'run', 'view', 'new', 'setupChat', 'chatDraft']) next.delete(key);
      return next;
    });
  }, [setSearchParams]);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [simpleEditing, setSimpleEditing] = useState<Automation | null>(null);
  const [editingAutomationId, setEditingAutomationId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(initialForm);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetailOpen, setRunDetailOpen] = useState(false);
  const [selectedAutomationId, setSelectedAutomationId] = useState<string | null>(null);
  const [repairDraft, setRepairDraft] = useState<AutomationRepairDraft | null>(null);
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairApproved, setRepairApproved] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [dismissedExecutionIssues, setDismissedExecutionIssues] = useState(readDismissedExecutionIssues);

  const clearMissingChatSchedule = useCallback(() => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('chatSchedule');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const {
    automationsSwr,
    runsSwr,
    globalAutomationsSwr,
    globalRunsSwr,
    selectedRunsSwr,
    runEventsSwr,
    chatAgentsSwr,
    chatSchedulesSwr,
    tasksSwr,
    initialLoading,
    scopeLoading,
    runs,
    userAutomations,
    availableAutomations,
    userRuns,
    selectedRun,
    selectedAutomation,
    editingAutomation,
    selectedAutomationRuns,
    runEvents,
    unreadRuns,
    unreadRunCount,
    ownershipRuns,
    filteredAutomations,
    agentOptions,
    taskOptions,
    projects,
    chatSchedules,
    filteredChatSchedules,
    selectedChatSchedule,
    executionIssues,
    reload,
  } = useAutomationsData({
    projectIdParam,
    selectedAutomationId,
    editingAutomationId,
    selectedRunId,
    chatScheduleParam,
    ownership,
    filter,
    sourceFilter,
    searchQuery,
    labels,
    cronLabels,
    language,
    onClearMissingChatSchedule: clearMissingChatSchedule,
  });

  const managedTriggerEdit = Boolean(editingAutomation?.management?.editable.includes('trigger'));
  const managedTriggerValid = ['daily', 'weekly', 'interval', 'cron'].includes(form.triggerMode)
    && (!['daily', 'weekly'].includes(form.triggerMode) || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.time))
    && (form.triggerMode !== 'interval' || automationIntervalMs(form.intervalValue, form.intervalUnit) >= 60_000)
    && (form.triggerMode !== 'cron' || Boolean(form.cronExpr.trim()));
  const baseFormCanSubmit = managedTriggerEdit
    ? managedTriggerValid
    : Boolean(form.name.trim()) &&
      (form.triggerMode !== 'once' || (Number.isFinite(new Date(form.onceAt).getTime()) && (Boolean(editingAutomation) || new Date(form.onceAt).getTime() > Date.now()))) &&
      (!['daily', 'weekly'].includes(form.triggerMode) || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.time)) &&
      (form.triggerMode !== 'event' || (Boolean(form.eventType.trim()) && payloadMatchIsValid(form.eventPayloadMatch))) &&
      (form.actionMode === 'task_command'
        ? Boolean(form.taskId.trim() && form.agentId.trim())
        : Boolean(form.instruction.trim()));
  let scheduleValid = true;
  try {
    if (['daily', 'weekly', 'cron'].includes(form.triggerMode)) scheduledRunPreview(form);
  } catch {
    scheduleValid = false;
  }
  const formCanSubmit = baseFormCanSubmit && scheduleValid;
  const hasUndismissedExecutionIssues = executionIssues.some((automation) => {
    const marker = automationExecutionIssueMarker(automation, userRuns);
    return marker !== null && dismissedExecutionIssues[automation.id] !== marker;
  });
  const dismissExecutionIssues = useCallback(() => {
    setDismissedExecutionIssues((current) => {
      const next = { ...current };
      for (const automation of executionIssues) {
        const marker = automationExecutionIssueMarker(automation, userRuns);
        if (marker) next[automation.id] = marker;
      }
      try {
        window.localStorage.setItem(DISMISSED_EXECUTION_ISSUES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Keep the dismissal for this page even when persistent storage is unavailable.
      }
      return next;
    });
  }, [executionIssues, userRuns]);

  useEffect(() => {
    if (scopeLoading) return;
    if (newTaskView) { setSelectedAutomationId(null); return; }
    if (automationParam) { setSelectedAutomationId(automationParam); return; }
    if (filteredAutomations.length === 0) {
      setSelectedAutomationId(null);
      return;
    }
    if (selectedAutomationId && filteredAutomations.some((automation) => automation.id === selectedAutomationId)) return;
    setSelectedAutomationId(null);
  }, [automationParam, filteredAutomations, newTaskView, scopeLoading, selectedAutomationId]);

  const selectProject = useCallback((nextProjectId: string) => {
    if (projectLocked) {
      setSelectedAutomationId(null);
      setSelectedRunId(null);
      return;
    }
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextProjectId) next.set('projectId', nextProjectId);
      else next.delete('projectId');
      next.delete('automation');
      next.delete('chatSchedule');
      next.delete('run');
      return next;
    });
    setSelectedAutomationId(null);
    setSelectedRunId(null);
  }, [projectLocked, setSearchParams]);

  useEffect(() => {
    if (!projectLocked) return;
    setForm((previous) => previous.projectId === projectIdParam
      ? previous
      : { ...previous, projectId: projectIdParam });
  }, [projectIdParam, projectLocked]);

  const openConversationalCreate = useCallback(async (prompt?: string) => {
    setError(null);
    setBusyAction('automation:setup-chat');
    try {
      const href = await openAutomationConfigurationChat({
        projectId: projectIdParam || undefined,
        prompt: prompt?.trim() || undefined,
      });
      const target = new URL(href, window.location.origin);
      const id = target.searchParams.get('setupChat');
      setSelectedAutomationId(null);
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        next.set('new', '1');
        next.delete('automation');
        next.delete('kind');
        next.delete('chatSchedule');
        next.delete('run');
        next.delete('view');
        next.delete('action');
        next.delete('taskId');
        next.delete('draft');
        next.delete('autogenerate');
        if (id) next.set('setupChat', id);
        else next.delete('setupChat');
        const chatDraft = target.searchParams.get('chatDraft');
        if (chatDraft) next.set('chatDraft', chatDraft);
        else next.delete('chatDraft');
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  }, [projectIdParam, setSearchParams]);

  const openAutomationEditor = useCallback((automation: Automation) => {
    if (automation.action.kind === 'agent' && !automation.management) { setSimpleEditing(automation); return; }
    setForm(formFromAutomation(automation));
    setEditingAutomationId(automation.id);
    setSelectedAutomationId(null);
    setEditDialogOpen(true);
  }, []);

  const refreshNow = useCallback(async () => {
    setRefreshBusy(true);
    setError(null);
    try {
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshBusy(false);
    }
  }, [reload]);

  useEffect(() => {
    const automation = availableAutomations.find((item) => item.id === automationParam);
    if (!automation || !isSystemManagedAutomation(automation) || ownership === 'system') return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('ownership', 'system');
      return next;
    }, { replace: true });
  }, [automationParam, availableAutomations, ownership, setSearchParams]);

  useEffect(() => {
    if (actionParam !== 'create' && !draftParam) return;
    const marker = `${language}:${actionParam}:${taskIdParam}:${draftParam}`;
    if (draftSeedRef.current === marker) return;
    draftSeedRef.current = marker;
    const taskPrompt = taskIdParam
      ? (language === 'zh'
        ? `帮我为任务 ${taskIdParam} 安排一个定时执行计划。先和我确认运行时间和频率。`
        : `Help me set up a recurring schedule for task ${taskIdParam}. Confirm the timing and cadence with me first.`)
      : undefined;
    void openConversationalCreate(draftParam || taskPrompt);
  }, [actionParam, draftParam, language, openConversationalCreate, taskIdParam]);

  const markRunRead = useCallback((runId: string) => {
    const run = runs.find((item) => item.id === runId) ?? selectedRunsSwr.data?.runs.find((item) => item.id === runId);
    if (!run || isActiveRun(run) || run.readAtMs != null) return;
    const readAtMs = Date.now();
    void runsSwr.mutate((current) => current ? {
      ...current,
      runs: current.runs.map((item) => item.id === runId ? { ...item, readAtMs } : item),
    } : current, false);
    void selectedRunsSwr.mutate((current) => current ? {
      ...current,
      runs: current.runs.map((item) => item.id === runId ? { ...item, readAtMs } : item),
    } : current, false);
    void automationApi.markRunRead(runId).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
      void runsSwr.mutate();
      void selectedRunsSwr.mutate();
    });
  }, [runs, runsSwr.mutate, selectedRunsSwr.data, selectedRunsSwr.mutate]);

  const selectRun = useCallback((runId: string) => {
    markRunRead(runId);
    setSelectedRunId(runId);
    setRunDetailOpen(true);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('run', runId);
      return next;
    }, { replace: true });
  }, [markRunRead, setSearchParams]);

  const openAutomationDetails = useCallback((automationId: string) => {
    setSelectedAutomationId(automationId);
    setSelectedRunId(null);
    setRunDetailOpen(false);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('automation', automationId);
      for (const key of ['kind', 'chatSchedule', 'new', 'setupChat', 'chatDraft', 'run', 'view']) next.delete(key);
      return next;
    });
  }, [setSearchParams]);

  const openExecution = useCallback((run: AutomationRun) => {
    setRunDetailOpen(false);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('automation', run.automationId);
      next.set('run', run.id);
      next.set('view', 'execution');
      for (const key of ['kind', 'chatSchedule', 'new', 'setupChat', 'chatDraft']) next.delete(key);
      return next;
    });
  }, [setSearchParams]);

  useEffect(() => {
    setSelectedRunId(runParam || null);
    setRunDetailOpen(Boolean(runParam) && !executionView);
  }, [executionView, runParam]);

  useEffect(() => {
    if (runParam && !executionView) markRunRead(runParam);
  }, [executionView, runParam, markRunRead]);

  useEffect(() => {
    setRepairDraft(null);
    setRepairApproved(false);
  }, [selectedRunId]);

  async function mutateAutomation(actionKey: string, action: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    setBusyAction(actionKey);
    try {
      await action();
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  async function submitEditForm() {
    setError(null);
    if (!editingAutomation || !formCanSubmit || busyAction) return;
    const automationId = editingAutomation.id;
    const updated = await mutateAutomation(`automation:${automationId}:edit`, () => (
      automationApi.update(automationId, {
        ...(managedTriggerEdit
          ? { trigger: buildAutomationEditInput(editingAutomation, { ...form, instruction: 'managed' }).trigger }
          : buildAutomationEditInput(editingAutomation, form)),
        expectedRevision: editingAutomation.updatedAtMs,
      })
    ));
    if (updated) {
      setEditDialogOpen(false);
      setEditingAutomationId(null);
      setSelectedAutomationId(automationId);
    }
  }

  async function markAllRead() {
    await mutateAutomation('runs:read-all', () => automationApi.markAllRunsRead(projectIdParam || undefined));
  }

  async function generateRepairDraft(run: AutomationRun) {
    setError(null);
    setRepairLoading(true);
    setRepairDraft(null);
    setRepairApproved(false);
    try {
      const result = await automationApi.repairDraft(run.id, { language });
      setRepairDraft(result.repair);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRepairLoading(false);
    }
  }

  async function applyRepairDraft(run: AutomationRun) {
    if (!repairDraft) return;
    await mutateAutomation(`run:${run.id}:repair`, async () => {
      await automationApi.update(run.automationId, repairDraft.patch);
      setRepairDraft(null);
      setRepairApproved(false);
    });
  }

  const headerEnd = useMemo(
    () => <RefreshButton className="size-9 shrink-0 p-0" loading={refreshBusy} label={labels.refresh} onClick={refreshNow} />,
    [labels.refresh, refreshBusy, refreshNow],
  );

  useLayoutEffect(() => {
    if (embedded) return;
    setPageHeader({
      startExtra: null,
      main: headerMain ?? <h1 className="truncate text-base font-semibold tracking-tight text-fg">{pageTitle}</h1>,
      end: headerEnd,
    });
    return () => clearPageHeader();
  }, [clearPageHeader, embedded, headerEnd, headerMain, pageTitle, setPageHeader]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={cn('flex min-h-0 w-full flex-1 flex-col gap-4', embedded ? 'py-1' : 'workbench-content-width pt-3 lg:pt-4', !embedded && (activityView ? 'overflow-y-auto' : 'overflow-hidden'))}>
        {embedded ? (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-surface-base px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Zap className="size-4 text-accent-fg" aria-hidden />
                <h2 className="text-sm font-semibold text-fg">{title || labels.title}</h2>
              </div>
              <p className="mt-1 text-sm leading-6 text-fg-muted">{subtitle || labels.subtitle}</p>
            </div>
            {headerEnd}
          </div>
        ) : null}
        {error || automationsSwr.error || runsSwr.error || globalAutomationsSwr.error || globalRunsSwr.error || (scheduleKind === 'chat_watches' && chatSchedulesSwr.error) ? (
          <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {error || labels.feedback.actionFailed}
          </div>
        ) : null}

        {activityView ? (
          initialLoading ? <AutomationsPageSkeleton /> : (
            <AutomationActivityView
              runs={ownershipRuns}
              ownership={ownership}
              labels={labels}
              language={language}
              unreadCount={ownership === 'user' ? unreadRuns.length : 0}
              loading={scopeLoading || refreshBusy}
              onOwnershipChange={setOwnership}
              onRefresh={refreshNow}
              onSelectRun={selectRun}
            />
          )
        ) : (
          <>
            {!initialLoading && scheduleKind === 'automations' && hasUndismissedExecutionIssues && ownership === 'user' ? (
              <div className="flex items-center rounded-lg border border-red-500/20 bg-red-500/5">
                <button type="button" onClick={() => setFilter('attention')} className="flex min-w-0 flex-1 items-center gap-3 rounded-l-lg px-4 py-3 text-left focus-visible:ring-2 focus-visible:ring-accent">
                  <CircleAlert className="size-4 shrink-0 text-red-700 dark:text-red-300" aria-hidden />
                  <span className="min-w-0 text-sm text-fg">
                    <span className="font-medium">{labels.experience.executionIssues} · {executionIssues.length}</span>
                    <span className="ml-2 text-fg-muted">{labels.experience.issuesDescription}</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={dismissExecutionIssues}
                  className="mr-2 rounded-md p-2 text-fg-muted hover:bg-red-500/10 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
                  aria-label={labels.close}
                  title={labels.close}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : null}
            {initialLoading ? (
              <AutomationsPageSkeleton />
            ) : (
              <AutomationSplitLayout language={language} busy={scopeLoading}>
                <aside className={cn('max-h-[28vh] min-h-0 min-w-0 flex-col overflow-hidden rounded-xl bg-surface-panel @[42rem]/automation-split:flex @[42rem]/automation-split:h-full @[42rem]/automation-split:max-h-none', executionView ? 'hidden' : 'flex')}>
                  <div className="shrink-0 p-3">
                    <div
                      role="group"
                      aria-label={language === 'zh' ? '调度视图' : 'Schedule views'}
                      className="mb-2.5 grid grid-cols-2 gap-1 rounded-lg bg-surface-subtle p-1"
                    >
                      <button
                        type="button"
                        aria-pressed={scheduleKind === 'automations'}
                        onClick={() => setScheduleKind('automations')}
                        className={cn(
                          'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors',
                          scheduleKind === 'automations'
                            ? 'bg-surface-panel text-fg shadow-xs'
                            : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        <Zap className="size-3.5 shrink-0" aria-hidden />
                        <span className="truncate">{language === 'zh' ? '定时自动化' : 'Automations'}</span>
                        <span className="text-[11px] tabular-nums text-fg-subtle">{userAutomations.length}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={scheduleKind === 'chat_watches'}
                        onClick={() => setScheduleKind('chat_watches')}
                        className={cn(
                          'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors',
                          scheduleKind === 'chat_watches'
                            ? 'bg-surface-panel text-fg shadow-xs'
                            : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        <Clock className="size-3.5 shrink-0" aria-hidden />
                        <span className="truncate">{language === 'zh' ? '持续跟进' : 'Watches'}</span>
                        <span className="text-[11px] tabular-nums text-fg-subtle">{chatSchedules.length}</span>
                      </button>
                    </div>
                    {scheduleKind === 'automations' ? (
                      <>
                        <AutomationListToolbar
                          language={language}
                          labels={labels}
                          filter={filter}
                          ownership={ownership}
                          source={sourceFilter}
                          projectId={projectIdParam}
                          projects={projects}
                          projectLocked={projectLocked}
                          query={searchQuery}
                          unreadCount={ownership === 'user' ? unreadRunCount : 0}
                          markReadBusy={busyAction === 'runs:read-all'}
                          onFilter={setFilter}
                          onOwnership={setOwnership}
                          onSource={setSourceFilter}
                          onProject={selectProject}
                          onQuery={setSearchQuery}
                          onClear={() => { clearListFilters(); setOwnership('user'); if (!projectLocked) selectProject(''); }}
                          onMarkAllRead={() => void markAllRead()}
                        />
                        <button
                          type="button"
                          disabled={busyAction === 'automation:setup-chat'}
                          onClick={() => void openConversationalCreate()}
                          className="mt-2 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm text-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
                        >
                          <Plus className="size-4" aria-hidden />{language === 'zh' ? '对话新建定时' : 'New via chat'}
                        </button>
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
                          <input
                            type="search"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            aria-label={language === 'zh' ? '搜索对话跟进' : 'Search chat watches'}
                            placeholder={language === 'zh' ? '搜索对话跟进…' : 'Search chat watches…'}
                            className="h-8 w-full rounded-lg border border-edge bg-surface-base pl-8 pr-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {([
                            ['all', language === 'zh' ? '全部' : 'All'],
                            ['active', language === 'zh' ? '运行中' : 'Active'],
                            ['attention', language === 'zh' ? '待处理' : 'Attention'],
                            ['paused', language === 'zh' ? '已暂停' : 'Paused'],
                            ['completed', language === 'zh' ? '已结束' : 'Ended'],
                          ] as const).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setFilter(key)}
                              className={cn(
                                'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                                (filter === key || (key === 'active' && filter === 'running'))
                                  ? 'bg-accent/15 text-accent-fg'
                                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                              )}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {projectIdParam && !projectLocked ? (
                          <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-base px-2.5 py-1.5 text-[11px] text-fg-muted">
                            <span className="truncate">
                              {language === 'zh' ? '项目：' : 'Project: '}
                              {projects.find((item) => item.id === projectIdParam)?.name || projectIdParam}
                            </span>
                            <button
                              type="button"
                              onClick={() => selectProject('')}
                              className="shrink-0 text-accent-fg hover:underline"
                            >
                              {language === 'zh' ? '清除' : 'Clear'}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                  {scheduleKind === 'automations' ? (
                    <>
                      {automationParam && !filteredAutomations.some((item) => item.id === automationParam) ? (
                        <p role="status" className="px-3 pb-2 text-xs text-fg-muted">
                          {language === 'zh' ? '当前自动化不在筛选结果中。' : 'The selected automation is outside these filters.'}
                          <button type="button" className="ml-1 text-accent-fg underline" onClick={clearListFilters}>
                            {language === 'zh' ? '清除筛选' : 'Clear filters'}
                          </button>
                        </p>
                      ) : null}
                      <AutomationNavigation
                        automations={filteredAutomations}
                        runs={ownershipRuns}
                        labels={labels}
                        cronLabels={cronLabels}
                        language={language}
                        selectedAutomationId={newTaskView ? null : selectedAutomationId}
                        selectedRunId={executionView ? runParam : undefined}
                        selectedRun={executionView ? selectedRun : null}
                        projectId={projectIdParam || undefined}
                        executionSummaries={(ownership === 'system' && projectIdParam ? globalAutomationsSwr.data : automationsSwr.data)?.executionSummaries}
                        onSelectRun={openExecution}
                        onOpenDetails={openAutomationDetails}
                        busy={busyAction !== null}
                        onEdit={openAutomationEditor}
                        onAction={mutateAutomation}
                      />
                    </>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                      {filteredChatSchedules.length === 0 ? (
                        <div className="px-2 py-6 text-center text-xs text-fg-muted">
                          {chatSchedules.length === 0
                            ? (language === 'zh' ? '暂无持续跟进' : 'No watches yet')
                            : (language === 'zh' ? '没有匹配的持续跟进' : 'No matching watches')}
                        </div>
                      ) : (
                        <ul className="space-y-1">
                          {filteredChatSchedules.map((item) => {
                            const statusMeta = chatScheduleStatusMeta(item.status, language);
                            const active = selectedChatSchedule?.id === item.id;
                            return (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => openChatSchedule(item.id)}
                                  className={cn(
                                    'flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors',
                                    active ? 'bg-surface-selected text-fg' : 'text-fg hover:bg-surface-hover',
                                  )}
                                >
                                  <div className="flex items-center gap-2">
                                    <span className={cn('size-1.5 shrink-0 rounded-full', statusMeta.dotClass)} aria-hidden />
                                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">
                                      {chatScheduleTitle(item)}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-2 pl-3.5 text-[11px] text-fg-muted">
                                    <span className="truncate">{item.conversationName || item.conversationId}</span>
                                    <span className="shrink-0 tabular-nums text-fg-subtle">
                                      {item.status === 'active'
                                        ? formatScheduleTimeShort(item.nextRunAtMs, language)
                                        : statusMeta.label}
                                    </span>
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </aside>
                {scheduleKind === 'chat_watches' ? (
                  selectedChatSchedule ? (
                    <ChatScheduleDetailPanel
                      key={selectedChatSchedule.id}
                      schedule={selectedChatSchedule}
                      projects={projects}
                      language={language}
                      onMutated={async () => {
                        await chatSchedulesSwr.mutate();
                      }}
                      onDeleted={() => {
                        setSearchParams((previous) => {
                          const next = new URLSearchParams(previous);
                          next.delete('chatSchedule');
                          return next;
                        }, { replace: true });
                      }}
                    />
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col items-center justify-center rounded-xl bg-surface-panel px-6 py-10 text-center">
                      <Clock className="size-8 text-fg-subtle" aria-hidden />
                      <h2 className="mt-3 text-sm font-semibold text-fg">
                        {language === 'zh' ? '持续跟进统一视图' : 'Watches overview'}
                      </h2>
                      <p className="mt-1.5 max-w-md text-xs leading-5 text-fg-muted">
                        {language === 'zh'
                          ? '在这里统一查看、暂停或立即检查所有对话与个人助手中的持续跟进任务。直接向助手交代需要盯着的进展，或在聊天输入框点击时钟图标即可创建。'
                          : 'View, pause, or trigger ongoing watches across all chats and Personal Assistant in one place. Ask in chat to watch anything, or click the clock button in the composer.'}
                      </p>
                      <Link
                        to="/chat"
                        className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover"
                      >
                        <MessageSquare className="size-3.5" aria-hidden />
                        {language === 'zh' ? '前往对话' : 'Open chat'}
                      </Link>
                    </div>
                  )
                ) : executionView && automationParam ? (
                  <AutomationExecutionPanel
                    key={`${automationParam}:${runParam}`}
                    automationId={automationParam}
                    runId={runParam}
                    projectId={projectIdParam || undefined}
                    language={language}
                    onBack={() => openAutomationDetails(automationParam)}
                    onDetails={() => setRunDetailOpen(true)}
                    onConfigure={(run) => {
                      void automationApi.openConfiguration({ automationId: run.automationId, runId: run.id }).then(({ conversationId }) => {
                        setRunDetailOpen(false);
                        setSearchParams((previous) => {
                          const next = new URLSearchParams(previous);
                          next.set('automation', run.automationId);
                          next.set('setupChat', conversationId);
                          next.delete('run');
                          next.delete('view');
                          return next;
                        });
                      }).catch((err) => setError(err instanceof Error ? err.message : String(err)));
                    }}
                  />
                ) : !newTaskView && selectedAutomation && !selectedAutomation.management && selectedAutomation.action.kind !== 'system' ? (
                  <AutomationConversation key={selectedAutomation.id} automation={selectedAutomation} conversationId={setupChat} runs={selectedAutomationRuns} language={language} onSelectRun={selectRun} />
                ) : setupChat ? (
                  <AutomationConversation key={setupChat} conversationId={setupChat} runs={[]} language={language} onSelectRun={selectRun} onConfigured={openAutomationDetails} />
                ) : !newTaskView && selectedAutomation ? (
                  <AutomationDetails
                    key={selectedAutomation.id}
                    automation={selectedAutomation}
                    runs={selectedAutomationRuns}
                    runsLoading={selectedRunsSwr.isLoading}
                    runsError={selectedRunsSwr.error ? labels.feedback.actionFailed : undefined}
                    labels={labels}
                    cronLabels={cronLabels}
                    language={language}
                    projects={projects}
                    agentOptions={agentOptions}
                    defaultAgentId={chatAgentsSwr.data?.defaultId}
                    busyAction={busyAction}
                    onEdit={openAutomationEditor}
                    onSelectRun={selectRun}
                    onAction={mutateAutomation}
                  />
                ) : (
                  <div className="min-h-0 overflow-y-auto">
                    <AutomationDiscovery
                      key={projectIdParam}
                      language={language}
                      projectId={projectIdParam}
                      onOpenConversation={(href) => {
                        const target = new URL(href, window.location.origin);
                        const id = target.searchParams.get('setupChat')!;
                        setSearchParams((previous) => {
                          const next = new URLSearchParams(previous);
                          next.set('new', '1');
                          next.delete('automation');
                          next.set('setupChat', id);
                          const prompt = target.searchParams.get('chatDraft');
                          if (prompt) next.set('chatDraft', prompt);
                          else next.delete('chatDraft');
                          return next;
                        });
                      }}
                    />
                  </div>
                )}
              </AutomationSplitLayout>
            )}
          </>
        )}
      </div>

      <AutomationWorkspaceDialogs
        language={language}
        labels={labels}
        cronLabels={cronLabels}
        projectLocked={projectLocked}
        projects={projects}
        agentOptions={agentOptions}
        agentsLoading={chatAgentsSwr.isLoading}
        defaultAgentId={chatAgentsSwr.data?.defaultId ?? ''}
        taskOptions={taskOptions}
        tasksLoading={tasksSwr.isLoading}
        simpleEditing={simpleEditing}
        onCloseSimpleEditing={() => setSimpleEditing(null)}
        editDialogOpen={editDialogOpen}
        onEditDialogOpenChange={(open) => {
          setEditDialogOpen(open);
          if (!open) setEditingAutomationId(null);
        }}
        editingAutomation={editingAutomation}
        managedTriggerEdit={managedTriggerEdit}
        form={form}
        setForm={setForm}
        formCanSubmit={formCanSubmit}
        error={error}
        busyAction={busyAction}
        onSubmitEditForm={submitEditForm}
        runDetailOpen={runDetailOpen}
        onRunDetailOpenChange={(open) => {
          setRunDetailOpen(open);
          if (open || executionView) return;
          setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.delete('run');
            return next;
          }, { replace: true });
        }}
        selectedRun={selectedRun}
        runEvents={runEvents}
        runEventsLoading={runEventsSwr.isLoading}
        repairDraft={repairDraft}
        repairLoading={repairLoading}
        repairApproved={repairApproved}
        setRepairApproved={setRepairApproved}
        onGenerateRepairDraft={generateRepairDraft}
        onApplyRepairDraft={applyRepairDraft}
      />
    </div>
  );
}
