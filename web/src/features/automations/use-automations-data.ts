import { useCallback, useEffect, useMemo } from 'react';
import useSWR, { mutate as revalidate } from 'swr';

import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import {
  fetchAllChatSchedules,
  formatScheduleCadence,
} from '@/features/chat/schedules/chat-schedule-api';
import { fetchProjects } from '@/features/projects/api';
import type { MessageBundle } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';

import { automationApi } from './automation-api';
import {
  automationTriggerLabel,
  isCompletedOneTimeTask,
} from './automation-display';
import { isSystemManagedAutomation } from './automation-management';
import { automationHasExecutionIssue } from './automation-result-state';
import {
  automationTaskSummary,
  isActiveRun,
  sortRunsForOperations,
  visibleAutomationDescription,
} from './automation-workspace-helpers';
import type {
  AutomationFilter,
  AutomationOwnership,
  AutomationSourceFilter,
  AutomationsMessages,
} from './automation-workspace.types';
import { chatScheduleTitle } from './chat-schedule-detail-panel';

export interface UseAutomationsDataParams {
  projectIdParam: string;
  selectedAutomationId: string | null;
  editingAutomationId: string | null;
  selectedRunId: string | null;
  chatScheduleParam: string;
  ownership: AutomationOwnership;
  filter: AutomationFilter;
  sourceFilter: AutomationSourceFilter;
  searchQuery: string;
  labels: AutomationsMessages;
  cronLabels: MessageBundle['cron'];
  language: StoredLanguage;
  onClearMissingChatSchedule: () => void;
}

export function useAutomationsData({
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
  onClearMissingChatSchedule,
}: UseAutomationsDataParams) {
  const automationsSwr = useSWR(
    ['automations', projectIdParam],
    () => automationApi.list(projectIdParam ? { projectId: projectIdParam } : undefined),
    { keepPreviousData: true, refreshInterval: 15_000 },
  );
  const runsSwr = useSWR(
    ['automation-runs', projectIdParam],
    () => automationApi.runs(50, undefined, projectIdParam ? { projectId: projectIdParam } : undefined),
    { keepPreviousData: true, refreshInterval: 10_000 },
  );
  const globalAutomationsSwr = useSWR(
    projectIdParam ? 'automations-global-system-source' : null,
    () => automationApi.list(),
    { keepPreviousData: true, refreshInterval: 15_000 },
  );
  const globalRunsSwr = useSWR(
    projectIdParam ? 'automation-runs-global-system-source' : null,
    () => automationApi.runs(50),
    { keepPreviousData: true, refreshInterval: 10_000 },
  );
  const selectedRunsSwr = useSWR(
    selectedAutomationId ? ['automation-history', selectedAutomationId, projectIdParam] : null,
    () => automationApi.runs(50, selectedAutomationId!, projectIdParam ? { projectId: projectIdParam } : undefined),
    { refreshInterval: 10_000 },
  );
  const runEventsSwr = useSWR(
    selectedRunId ? `automation-run-events:${selectedRunId}` : null,
    () => automationApi.runEvents(selectedRunId!),
    { refreshInterval: 5_000 },
  );
  const exactRunSwr = useSWR(
    selectedRunId ? ['automation-exact-run', selectedRunId] : null,
    () => automationApi.getRun(selectedRunId!),
    { refreshInterval: 3000 },
  );
  const chatAgentsSwr = useSWR('automation-chat-agents', fetchChatAgents);
  const chatSchedulesSwr = useSWR(
    ['chat-schedules-overview', projectIdParam],
    () => fetchAllChatSchedules(projectIdParam || undefined),
    { keepPreviousData: true, refreshInterval: 15_000 },
  );
  const tasksSwr = useSWR('automation-tasks', automationApi.tasks);
  const projectsSwr = useSWR('automation-projects', () => fetchProjects({ sortBy: 'name', sortOrder: 'asc', limit: 200 }));

  const initialLoading =
    (automationsSwr.isLoading && !automationsSwr.data) ||
    (runsSwr.isLoading && !runsSwr.data) ||
    (Boolean(projectIdParam) && globalAutomationsSwr.isLoading && !globalAutomationsSwr.data) ||
    (Boolean(projectIdParam) && globalRunsSwr.isLoading && !globalRunsSwr.data);
  const scopeLoading = !initialLoading && (
    automationsSwr.isLoading ||
    runsSwr.isLoading ||
    globalAutomationsSwr.isLoading ||
    globalRunsSwr.isLoading
  );

  const scopedAutomations = automationsSwr.data?.automations ?? [];
  const globalAutomations = projectIdParam
    ? globalAutomationsSwr.data?.automations ?? []
    : scopedAutomations;
  const runs = useMemo(() => sortRunsForOperations(runsSwr.data?.runs ?? []), [runsSwr.data?.runs]);
  const globalRuns = useMemo(
    () => projectIdParam
      ? sortRunsForOperations(globalRunsSwr.data?.runs ?? [])
      : runs,
    [globalRunsSwr.data?.runs, projectIdParam, runs],
  );
  const userAutomations = useMemo(
    () => scopedAutomations.filter((automation) => !isSystemManagedAutomation(automation)),
    [scopedAutomations],
  );
  const systemAutomations = useMemo(
    () => globalAutomations.filter(isSystemManagedAutomation),
    [globalAutomations],
  );
  const availableAutomations = useMemo(
    () => [...userAutomations, ...systemAutomations],
    [systemAutomations, userAutomations],
  );
  const systemAutomationIds = useMemo(
    () => new Set(systemAutomations.map((automation) => automation.id)),
    [systemAutomations],
  );
  const userRuns = useMemo(
    () => runs.filter((run) => !systemAutomationIds.has(run.automationId)),
    [runs, systemAutomationIds],
  );
  const systemRuns = useMemo(
    () => globalRuns.filter((run) => systemAutomationIds.has(run.automationId)),
    [globalRuns, systemAutomationIds],
  );
  const availableRuns = useMemo(
    () => projectIdParam ? [...runs, ...systemRuns] : runs,
    [projectIdParam, runs, systemRuns],
  );
  const selectedRun = useMemo(
    () => exactRunSwr.data?.run?.id === selectedRunId
      ? exactRunSwr.data.run
      : availableRuns.find((run) => run.id === selectedRunId) ?? selectedRunsSwr.data?.runs.find((run) => run.id === selectedRunId) ?? null,
    [availableRuns, selectedRunId, selectedRunsSwr.data, exactRunSwr.data],
  );
  const selectedAutomation = useMemo(
    () => availableAutomations.find((automation) => automation.id === selectedAutomationId) ?? null,
    [availableAutomations, selectedAutomationId],
  );
  const editingAutomation = useMemo(
    () => availableAutomations.find((automation) => automation.id === editingAutomationId) ?? null,
    [availableAutomations, editingAutomationId],
  );
  const selectedAutomationRuns = useMemo(
    () => [...(selectedRunsSwr.data?.runs ?? availableRuns)]
      .filter((run) => run.automationId === selectedAutomationId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs),
    [availableRuns, selectedAutomationId, selectedRunsSwr.data],
  );
  const runEvents = runEventsSwr.data?.events ?? [];
  const unreadRuns = useMemo(
    () => userRuns.filter((run) => !isActiveRun(run) && run.readAtMs == null),
    [userRuns],
  );
  const unreadRunCount = userAutomations.reduce(
    (count, automation) => count + (automationsSwr.data?.executionSummaries?.[automation.id]?.unreadCount ?? 0),
    0,
  );
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const ownershipAutomations = ownership === 'system' ? systemAutomations : userAutomations;
  const ownershipRuns = ownership === 'system' ? systemRuns : userRuns;
  const runningAutomationIds = useMemo(
    () => new Set(ownershipRuns.filter(isActiveRun).map((run) => run.automationId)),
    [ownershipRuns],
  );
  const filteredAutomations = useMemo(() => ownershipAutomations.filter((automation) => {
    if (filter === 'attention' && !automationHasExecutionIssue(automation, ownershipRuns)) return false;
    if (filter === 'running' && !runningAutomationIds.has(automation.id)) return false;
    if (filter === 'active' && !automation.enabled) return false;
    if (filter === 'paused' && (automation.enabled || isCompletedOneTimeTask(automation))) return false;
    if (filter === 'completed' && !isCompletedOneTimeTask(automation)) return false;
    if (sourceFilter !== 'all' && automation.action.kind !== sourceFilter) return false;
    if (!normalizedSearch) return true;
    return [
      automation.name,
      visibleAutomationDescription(automation),
      automationTaskSummary(automation, labels),
      automationTriggerLabel(automation.trigger, labels, cronLabels, language),
    ].some((value) => value.toLocaleLowerCase().includes(normalizedSearch));
  }), [cronLabels, filter, labels, language, normalizedSearch, ownershipAutomations, ownershipRuns, runningAutomationIds, sourceFilter]);

  const agentOptions = chatAgentsSwr.data?.items ?? [];
  const taskOptions = useMemo(
    () => (tasksSwr.data?.items ?? []).map((item) => item.task),
    [tasksSwr.data],
  );
  const projects = projectsSwr.data?.items ?? [];
  const chatSchedules = chatSchedulesSwr.data ?? [];
  const filteredChatSchedules = useMemo(() => chatSchedules.filter((item) => {
    if (filter === 'active' || filter === 'running') {
      if (item.status !== 'active') return false;
    } else if (filter === 'paused') {
      if (item.status !== 'paused') return false;
    } else if (filter === 'completed') {
      if (item.status !== 'completed' && item.status !== 'expired') return false;
    } else if (filter === 'attention') {
      if (item.status !== 'draft' && item.status !== 'failed') return false;
    }
    if (!normalizedSearch) return true;
    return [
      chatScheduleTitle(item),
      item.prompt,
      item.watchPrompt ?? '',
      item.conversationName ?? '',
      item.conversationId,
      formatScheduleCadence(item.schedule, language),
    ].some((value) => value.toLocaleLowerCase().includes(normalizedSearch));
  }), [chatSchedules, filter, language, normalizedSearch]);

  const selectedChatSchedule = useMemo(() => {
    if (chatScheduleParam) {
      return filteredChatSchedules.find((item) => item.id === chatScheduleParam) ?? filteredChatSchedules[0] ?? null;
    }
    return filteredChatSchedules[0] ?? null;
  }, [chatScheduleParam, filteredChatSchedules]);

  useEffect(() => {
    if (!chatScheduleParam || !chatSchedulesSwr.data) return;
    if (chatSchedulesSwr.data.some((item) => item.id === chatScheduleParam)) return;
    onClearMissingChatSchedule();
  }, [chatScheduleParam, chatSchedulesSwr.data, onClearMissingChatSchedule]);

  const executionIssues = useMemo(
    () => userAutomations.filter((automation) => automationHasExecutionIssue(automation, userRuns)),
    [userAutomations, userRuns],
  );

  const { mutate: mutateAutomations } = automationsSwr;
  const { mutate: mutateRuns } = runsSwr;
  const { mutate: mutateGlobalAutomations } = globalAutomationsSwr;
  const { mutate: mutateGlobalRuns } = globalRunsSwr;
  const { mutate: mutateSelectedRuns } = selectedRunsSwr;
  const { mutate: mutateRunEvents } = runEventsSwr;
  const { mutate: mutateChatSchedules } = chatSchedulesSwr;

  const reload = useCallback(async () => {
    await Promise.all([
      mutateAutomations(),
      mutateRuns(),
      mutateGlobalAutomations(),
      mutateGlobalRuns(),
      mutateSelectedRuns(),
      mutateRunEvents(),
      mutateChatSchedules(),
      revalidate((key) => Array.isArray(key) && key[0] === 'automation-navigation-runs'),
    ]);
  }, [
    mutateAutomations,
    mutateChatSchedules,
    mutateGlobalAutomations,
    mutateGlobalRuns,
    mutateRunEvents,
    mutateRuns,
    mutateSelectedRuns,
  ]);

  useEffect(() => {
    const onScheduleUpdated = () => {
      void mutateChatSchedules();
    };
    window.addEventListener('session-schedule-updated', onScheduleUpdated);
    return () => window.removeEventListener('session-schedule-updated', onScheduleUpdated);
  }, [mutateChatSchedules]);

  return {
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
    systemAutomations,
    availableAutomations,
    userRuns,
    systemRuns,
    availableRuns,
    selectedRun,
    selectedAutomation,
    editingAutomation,
    selectedAutomationRuns,
    runEvents,
    unreadRuns,
    unreadRunCount,
    ownershipAutomations,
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
  };
}
