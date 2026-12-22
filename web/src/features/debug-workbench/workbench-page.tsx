import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Brain,
  Bug,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Download,
  FileCode2,
  GitBranch,
  GitCompare,
  History,
  Layers,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sparkles,
  Square,
  Wrench,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { PopoverSelect } from '@/components/ui/popover-select';
import { RefreshButton } from '@/components/ui/refresh-button';
import { Skeleton } from '@/components/ui/skeleton';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { ContextXRayPanel } from './context-xray-panel';
import { DispatchedAgentsPanel } from './dispatched-agents-panel';
import { ExecutionTimeline, type TimelineViewMode } from './execution-timeline';
import { LiveDebugPane } from './live-debug-pane';
import { MemoryAuditPanel } from './memory-audit-panel';
import { OverviewTimeline, type OverviewTimeRange } from './overview-timeline';
import { RunHealthBar } from './run-health-bar';
import { SystemPromptInspector } from './system-prompt-inspector';
import { ToolCallCard } from './tool-call-card';
import { TurnDiffPanel } from './turn-diff-panel';
import { PanelResizeHandle, useResizableWidth } from './panel-resize';
import {
  fetchConversationDispatchedAgents,
  fetchWorkbenchBlobs,
  fetchWorkbenchRun,
  fetchWorkbenchRunByRunId,
  fetchWorkbenchRuns,
  stopWorkbenchSubagent,
  workbenchUrl,
  type WorkbenchDispatchedAgentsResponse,
  type WorkbenchRunPayload,
  type WorkbenchRunsResponse,
} from './workbench-api';
import {
  extractCleanUserPrompt,
  formatDuration,
  formatTokens,
  projectWorkbenchRun,
  type ProjectedModelStep,
} from './workbench-projection';

type WorkbenchMode = 'inspect' | 'live';
type InspectorTab = 'decision' | 'prompt' | 'context' | 'memory' | 'subagents' | 'diff';

interface TraceBreadcrumb {
  traceId: string;
  label: string;
}

function getLatestOutputLine(output: string): string {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

function WorkbenchSkeleton() {
  return (
    <div aria-busy="true" className="flex min-h-0 flex-1 flex-col gap-3 bg-surface-grouped p-5">
      <Skeleton className="h-16 rounded-2xl" />
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[19rem_1fr]">
        <Skeleton className="h-full min-h-[24rem] rounded-2xl" />
        <Skeleton className="h-full min-h-[24rem] rounded-2xl" />
      </div>
    </div>
  );
}

function formatClockTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

const SIDEBAR_COLLAPSED_KEY = 'xopc-workbench-sidebar-collapsed';

function readSidebarCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function WorkbenchPage() {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const [searchParams, setSearchParams] = useSearchParams();

  const initialMode: WorkbenchMode = searchParams.get('mode') === 'live' ? 'live' : 'inspect';
  const [mode, setMode] = useState<WorkbenchMode>(initialMode);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
  const setSidebarCollapsedPersisted = useCallback((next: boolean) => {
    setSidebarCollapsed(next);
    try {
      globalThis.localStorage?.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
    } catch {
      /* ignore */
    }
  }, []);
  const [timelineMode, setTimelineMode] = useState<TimelineViewMode>('storyline');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('decision');

  // Drag-resizable panel widths (persisted in localStorage, double-click handle to reset)
  const sidebarResize = useResizableWidth({
    storageKey: 'xopc-workbench-sidebar-width',
    defaultWidth: 320,
    minWidth: 240,
    maxWidth: 640,
  });
  const livePaneResize = useResizableWidth({
    storageKey: 'xopc-workbench-live-pane-width',
    defaultWidth: 380,
    minWidth: 240,
    maxWidth: 640,
  });
  const leftPanelResize = mode === 'live' ? livePaneResize : sidebarResize;
  const timelineResize = useResizableWidth({
    storageKey: 'xopc-workbench-timeline-width',
    defaultWidth: 300,
    minWidth: 210,
    maxWidth: 480,
  });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [days, setDays] = useState('7');
  const [listWindowAnchor, setListWindowAnchor] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const [onlyInterventions, setOnlyInterventions] = useState(false);
  const [includeAuxiliary, setIncludeAuxiliary] = useState(false);

  const convParam = searchParams.get('conversationId');
  const [liveConversationId, setLiveConversationId] = useState<string | undefined>(convParam ?? undefined);
  const [selectedTraceId, setSelectedTraceId] = useState<string | undefined>(searchParams.get('traceId') ?? undefined);
  const [pendingRunId, setPendingRunId] = useState<string | undefined>(searchParams.get('runId') ?? undefined);
  const [selectedNodeId, setSelectedNodeId] = useState<string | undefined>();
  const [selectedStepId, setSelectedStepId] = useState<string | undefined>();
  const [selectedToolCallId, setSelectedToolCallId] = useState<string | undefined>();
  const [timeRange, setTimeRange] = useState<OverviewTimeRange | null>(null);
  const [showRawPrompt, setShowRawPrompt] = useState(false);
  const [actorFilter, setActorFilter] = useState<string>('all');
  const [traceBreadcrumbs, setTraceBreadcrumbs] = useState<TraceBreadcrumb[]>([]);
  const [stoppingLiveChildId, setStoppingLiveChildId] = useState<string | null>(null);
  const [extraBlobs, setExtraBlobs] = useState<Record<string, string>>({});

  const listQuery = useMemo(() => {
    const params = new URLSearchParams({
      limit: '40',
      from: String(listWindowAnchor - Number(days) * 86400000),
    });
    if (statusFilter) params.set('status', statusFilter);
    if (onlyInterventions) params.set('onlyInterventions', 'true');
    if (includeAuxiliary) params.set('includeAuxiliary', 'true');
    if (search.trim()) params.set('search', search.trim());
    if (convParam && mode === 'inspect' && !search.trim()) params.set('conversationId', convParam);
    return params;
  }, [days, listWindowAnchor, statusFilter, onlyInterventions, includeAuxiliary, search, convParam, mode]);

  const runs = useSWR<WorkbenchRunsResponse>(
    workbenchUrl(`runs?${listQuery.toString()}`),
    () => fetchWorkbenchRuns(listQuery),
    { refreshInterval: mode === 'live' ? 3000 : 10000, keepPreviousData: true },
  );

  const byRun = useSWR<WorkbenchRunPayload | null>(
    pendingRunId ? workbenchUrl(`by-run/${pendingRunId}`) : null,
    async () => {
      try {
        return await fetchWorkbenchRunByRunId(pendingRunId!);
      } catch {
        return null;
      }
    },
    { refreshInterval: pendingRunId ? 1500 : 0 },
  );

  const detail = useSWR<WorkbenchRunPayload>(
    selectedTraceId ? workbenchUrl(`runs/${selectedTraceId}`) : null,
    () => fetchWorkbenchRun(selectedTraceId!),
    {
      refreshInterval: (data) => (data?.trace?.status === 'running' ? 1500 : 0),
      keepPreviousData: true,
    },
  );

  const activePayload = detail.data ?? byRun.data ?? undefined;
  const highlightedTraceId = selectedTraceId ?? activePayload?.trace?.traceId;
  const isSwitchingTrace = Boolean(
    selectedTraceId
      && activePayload?.trace?.traceId
      && selectedTraceId !== activePayload.trace.traceId
      && detail.isValidating,
  );

  // Determine the active conversation so we can display and switch between every Turn/Run of this conversation.
  const activeConversationId = mode === 'live'
    ? liveConversationId
    : (typeof activePayload?.trace?.attributes['xopc.conversationId'] === 'string'
        ? activePayload.trace.attributes['xopc.conversationId']
        : undefined);

  const conversationRunsQuery = useMemo(() => {
    if (!activeConversationId) return null;
    const params = new URLSearchParams({
      conversationId: activeConversationId,
      limit: '40',
    });
    return params;
  }, [activeConversationId]);

  const conversationRuns = useSWR<WorkbenchRunsResponse>(
    conversationRunsQuery ? workbenchUrl(`runs?${conversationRunsQuery.toString()}`) : null,
    () => fetchWorkbenchRuns(conversationRunsQuery!),
    { refreshInterval: mode === 'live' ? 3000 : 10000, keepPreviousData: true },
  );

  const dispatchedAgents = useSWR<WorkbenchDispatchedAgentsResponse>(
    activeConversationId ? workbenchUrl(`conversations/${activeConversationId}/agents`) : null,
    () => fetchConversationDispatchedAgents(activeConversationId!),
    {
      keepPreviousData: true,
      refreshInterval: (data) => {
        const hasRunningChild = data?.childRuns?.some((c) => c.status === 'running');
        if (hasRunningChild || mode === 'live' || activePayload?.trace?.status === 'running') {
          return 2000;
        }
        return 10000;
      },
    },
  );

  const mergedChildRuns = useMemo(
    () => dispatchedAgents.data?.childRuns ?? activePayload?.childRuns ?? [],
    [dispatchedAgents.data?.childRuns, activePayload?.childRuns],
  );
  const mergedDelegatedTasks = useMemo(
    () => dispatchedAgents.data?.delegatedTasks ?? activePayload?.delegatedTasks ?? [],
    [dispatchedAgents.data?.delegatedTasks, activePayload?.delegatedTasks],
  );
  const runningChildRuns = useMemo(
    () => mergedChildRuns.filter((child) => child.status === 'running'),
    [mergedChildRuns],
  );

  // Chronological oldest -> newest so Turn #1, Turn #2, ... read naturally left-to-right.
  const chronologicalConvRuns = useMemo(
    () => [...(conversationRuns.data?.traces ?? [])].sort((a, b) => a.startedAt - b.startedAt),
    [conversationRuns.data?.traces],
  );

  useEffect(() => {
    if (byRun.data?.trace?.traceId) {
      setSelectedTraceId(byRun.data.trace.traceId);
      if (byRun.data.trace.status !== 'running') {
        setPendingRunId(undefined);
        void detail.mutate(byRun.data, { revalidate: true });
      }
    }
  }, [byRun.data]);

  // In Live mode, when switching to an existing session, auto-select its latest turn if available.
  useEffect(() => {
    if (mode !== 'live' || pendingRunId || !chronologicalConvRuns.length) return;
    const belongsToConv = selectedTraceId && chronologicalConvRuns.some((r) => r.traceId === selectedTraceId);
    if (!belongsToConv) {
      const latest = chronologicalConvRuns[chronologicalConvRuns.length - 1];
      if (latest) setSelectedTraceId(latest.traceId);
    }
  }, [mode, pendingRunId, chronologicalConvRuns, selectedTraceId]);

  // Auto-select latest trace on first load in Inspect mode
  useEffect(() => {
    if (mode === 'inspect' && !selectedTraceId && !pendingRunId && runs.data?.traces?.length) {
      setSelectedTraceId(runs.data.traces[0].traceId);
    }
  }, [mode, selectedTraceId, pendingRunId, runs.data]);

  const mergedBlobs = useMemo(
    () => ({ ...(activePayload?.blobs ?? {}), ...extraBlobs }),
    [activePayload?.blobs, extraBlobs],
  );

  const projected = useMemo(
    () => (activePayload ? projectWorkbenchRun({ ...activePayload, blobs: mergedBlobs }) : undefined),
    [activePayload, mergedBlobs],
  );

  useLayoutEffect(() => {
    setExtraBlobs({});
    setActorFilter('all');
    setSelectedToolCallId(undefined);
    setTimeRange(null);
    setShowRawPrompt(false);
    if (projected?.steps.length) {
      const firstStep = projected.steps[0];
      setSelectedStepId(firstStep.id);
      setSelectedNodeId(firstStep.id);
    } else if (projected?.storyline.length) {
      setSelectedStepId(undefined);
      setSelectedNodeId(projected.storyline[0].id);
    } else {
      setSelectedStepId(undefined);
      setSelectedNodeId(undefined);
    }
  }, [activePayload?.trace?.traceId]);

  const effectiveActorFilter = useMemo(() => {
    if (actorFilter === 'all' || !projected?.steps.length) return 'all';
    return projected.steps.some((s) => s.actor.id === actorFilter) ? actorFilter : 'all';
  }, [actorFilter, projected]);

  const visibleSteps = useMemo(() => {
    if (!projected?.steps.length) return [];
    if (effectiveActorFilter === 'all') return projected.steps;
    return projected.steps.filter((s) => s.actor.id === effectiveActorFilter);
  }, [projected, effectiveActorFilter]);

  const activeStep: ProjectedModelStep | undefined = useMemo(() => {
    if (!projected?.steps.length) return undefined;
    if (effectiveActorFilter !== 'all' && visibleSteps.length > 0) {
      return visibleSteps.find((s) => s.id === selectedStepId) ?? visibleSteps[0];
    }
    return projected.steps.find((s) => s.id === selectedStepId) ?? projected.steps[0];
  }, [projected, selectedStepId, effectiveActorFilter, visibleSteps]);

  const effectiveSelectedNodeId = useMemo(() => {
    if (!projected) return selectedNodeId;
    if (selectedNodeId) {
      const inStoryline = projected.storyline.some((n) => n.id === selectedNodeId);
      const inWaterfall = projected.waterfall.some((w) => w.span.spanId === selectedNodeId);
      if (inStoryline || inWaterfall) return selectedNodeId;
    }
    return activeStep?.id ?? projected.storyline[0]?.id;
  }, [projected, selectedNodeId, activeStep?.id]);

  const activeStepIdx = useMemo(() => {
    if (!visibleSteps.length || !activeStep) return -1;
    return visibleSteps.findIndex((s) => s.id === activeStep.id);
  }, [visibleSteps, activeStep]);

  const selectStepByIndex = useCallback((idx: number) => {
    if (!visibleSteps.length) return;
    const target = visibleSteps[idx];
    if (!target) return;
    setSelectedStepId(target.id);
    setSelectedNodeId(target.id);
    setSelectedToolCallId(undefined);
  }, [visibleSteps]);

  const handleSelectTool = useCallback((stepId: string, toolCallId: string) => {
    setSelectedStepId(stepId);
    setSelectedNodeId(stepId);
    setSelectedToolCallId(toolCallId);
    setInspectorTab('decision');
  }, []);

  const focusedTool = useMemo(
    () => (selectedToolCallId && activeStep
      ? activeStep.pairedTools.find((tl) => tl.toolCallId === selectedToolCallId)
      : undefined),
    [selectedToolCallId, activeStep],
  );

  const cleanUserPrompt = useMemo(
    () => extractCleanUserPrompt(projected?.health.userPromptPreview),
    [projected?.health.userPromptPreview],
  );

  const handleSelectActorFilter = useCallback((nextActorId: string) => {
    setActorFilter(nextActorId);
    if (!projected?.steps.length) return;
    if (nextActorId === 'all') return;
    const firstForActor = projected.steps.find((s) => s.actor.id === nextActorId);
    if (firstForActor) {
      setSelectedStepId(firstForActor.id);
      setSelectedNodeId(firstForActor.id);
    }
  }, [projected]);

  const handleSelectSubagentGroup = useCallback((groupId: string) => {
    setActorFilter(groupId);
    const firstStep = projected?.steps.find((s) => s.actor.id === groupId);
    if (firstStep) {
      setSelectedStepId(firstStep.id);
      setSelectedNodeId(firstStep.id);
    }
    setInspectorTab('decision');
  }, [projected]);

  const handleEnsureBlobs = useCallback(async (hashes: string[]) => {
    const missing = hashes.filter((h) => h && !mergedBlobs[h]);
    if (!missing.length) return;
    const fetched = await fetchWorkbenchBlobs(missing);
    setExtraBlobs((prev) => ({ ...prev, ...fetched }));
  }, [mergedBlobs]);

  const handleSelectTrace = useCallback((traceId: string) => {
    setTraceBreadcrumbs([]);
    setPendingRunId(undefined);
    setSelectedTraceId(traceId);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('traceId', traceId);
      next.delete('runId');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const handleDrillIntoTrace = useCallback((targetTraceId: string, label: string) => {
    if (!targetTraceId || targetTraceId === activePayload?.trace?.traceId) return;
    if (activePayload?.trace?.traceId) {
      const currentAgent = typeof activePayload.trace.attributes['xopc.agentId'] === 'string'
        ? activePayload.trace.attributes['xopc.agentId']
        : undefined;
      const currentLabel = currentAgent
        ? `${currentAgent} · ${projected?.health.modelRef ?? activePayload.trace.name}`
        : (projected?.health.modelRef ?? activePayload.trace.name);
      setTraceBreadcrumbs((prev) => [
        ...prev,
        { traceId: activePayload.trace.traceId, label: currentLabel },
      ]);
    }
    setPendingRunId(undefined);
    setSelectedTraceId(targetTraceId);
    setInspectorTab('decision');
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('traceId', targetTraceId);
      next.delete('runId');
      return next;
    }, { replace: true });
    void label;
  }, [activePayload, projected?.health.modelRef, setSearchParams]);

  const handlePopBreadcrumb = useCallback((crumbIndex: number) => {
    const target = traceBreadcrumbs[crumbIndex];
    if (!target) return;
    setTraceBreadcrumbs((prev) => prev.slice(0, crumbIndex));
    setPendingRunId(undefined);
    setSelectedTraceId(target.traceId);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('traceId', target.traceId);
      next.delete('runId');
      return next;
    }, { replace: true });
  }, [traceBreadcrumbs, setSearchParams]);

  const handleStopLiveChild = useCallback(async (parentConvId: string, childId: string) => {
    setStoppingLiveChildId(childId);
    try {
      await stopWorkbenchSubagent(parentConvId, childId);
      void dispatchedAgents.mutate();
    } catch {
      /* ignore */
    } finally {
      setStoppingLiveChildId(null);
    }
  }, [dispatchedAgents]);

  const handleModeChange = useCallback((nextMode: WorkbenchMode) => {
    setMode(nextMode);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (nextMode === 'live') next.set('mode', 'live');
      else next.delete('mode');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const handleOpenChat = (conversationId: string) => {
    window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId } }));
  };

  const handleExport = useCallback(() => {
    if (!activePayload) return;
    const blob = new Blob([JSON.stringify({ ...activePayload, blobs: mergedBlobs }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xopc-workbench-${activePayload.trace.traceId.slice(0, 12)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [activePayload, mergedBlobs]);

  const handleRefreshAll = useCallback(async () => {
    setListWindowAnchor(Math.floor(Date.now() / 60_000) * 60_000);
    await Promise.all([
      runs.mutate(),
      conversationRuns.mutate(),
      dispatchedAgents.mutate(),
      selectedTraceId ? detail.mutate() : Promise.resolve(),
    ]);
  }, [runs, conversationRuns, dispatchedAgents, detail, selectedTraceId]);

  const handleExportRef = useRef(handleExport);
  handleExportRef.current = handleExport;
  const handleRefreshAllRef = useRef(handleRefreshAll);
  handleRefreshAllRef.current = handleRefreshAll;
  const onHeaderExport = useCallback(() => handleExportRef.current(), []);
  const onHeaderRefreshAll = useCallback(() => handleRefreshAllRef.current(), []);

  const handleLiveConversationChange = useCallback((convId: string) => {
    setTraceBreadcrumbs([]);
    setLiveConversationId(convId);
  }, []);

  const handleLiveRunStarted = useCallback((info: { runId: string; conversationId: string }) => {
    setTraceBreadcrumbs([]);
    setLiveConversationId(info.conversationId);
    setSelectedTraceId(undefined);
    setPendingRunId(info.runId);
    void runs.mutate();
    void conversationRuns.mutate();
    void dispatchedAgents.mutate();
  }, [runs, conversationRuns, dispatchedAgents]);

  const handleLiveRunSettled = useCallback((info: { runId: string; conversationId: string }) => {
    setPendingRunId(info.runId);
    void byRun.mutate();
    void runs.mutate();
    void conversationRuns.mutate();
    void dispatchedAgents.mutate();
    if (selectedTraceId) void detail.mutate();
    window.setTimeout(() => {
      void byRun.mutate();
      void runs.mutate();
      void conversationRuns.mutate();
      void dispatchedAgents.mutate();
      if (selectedTraceId) void detail.mutate();
    }, 600);
  }, [byRun, runs, conversationRuns, dispatchedAgents, detail, selectedTraceId]);

  const dispatchedCount = (projected?.subagentGroups.length ?? 0) + mergedChildRuns.length + mergedDelegatedTasks.length;

  const inspectorTabItems: PageTabItem<InspectorTab>[] = [
    { id: 'decision', label: t('Decision', '决策'), title: t('Decision & Tools', '决策与工具'), icon: Cpu, count: activeStep ? activeStep.pairedTools.length : undefined },
    { id: 'prompt', label: 'Prompt', title: 'System Prompt', icon: FileCode2, count: activeStep?.promptSections.length || undefined },
    { id: 'context', label: t('Context', '上下文'), title: t('Context X-Ray', '上下文透视'), icon: Layers, count: activeStep?.contextBudget ? `${Math.round(activeStep.contextBudget.usagePercent)}%` : undefined },
    { id: 'memory', label: t('Memory', '记忆'), title: t('Memory Audit', '记忆归因'), icon: Brain, count: activePayload?.executionContextAudits.length || undefined },
    { id: 'subagents', label: t('Subagents', '子 Agent'), title: t('Subagents', '子 Agent'), icon: GitBranch, count: dispatchedCount || undefined },
    { id: 'diff', label: t('Diff', '对比'), title: t('Step Diff', '逐轮对比'), icon: GitCompare },
  ];

  const isLeftCollapsed = mode === 'inspect' && sidebarCollapsed;
  const captureEnabled = runs.data?.workbenchCaptureEnabled;
  const isRefreshing = runs.isValidating || detail.isValidating || conversationRuns.isValidating || dispatchedAgents.isValidating;
  const hasActivePayload = Boolean(activePayload);

  // Mount workbench title, mode switcher, and actions directly into the AppShell PrimaryAppHeader.
  useLayoutEffect(() => {
    setPageHeader({
      startExtra: isLeftCollapsed ? (
        <Button
          variant="ghost"
          className="size-8 rounded-lg p-0"
          onClick={() => setSidebarCollapsedPersisted(false)}
          title={t('Expand runs list', '展开运行列表')}
          aria-label={t('Expand runs list', '展开运行列表')}
          aria-expanded={false}
        >
          <PanelLeftOpen className="size-4" aria-hidden />
        </Button>
      ) : null,
      main: (
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <Bug className="size-4 shrink-0 text-accent-fg" aria-hidden />
            <h1 className="whitespace-nowrap text-sm font-semibold tracking-tight text-fg">
              {t('Agent Debug Workbench', '智能体调试工作台')}
            </h1>
          </div>
          <SlidingSegmented<WorkbenchMode>
            aria-label={t('Workbench mode', '工作台模式')}
            value={mode}
            onChange={handleModeChange}
            options={[
              { value: 'inspect', label: t('Inspect Runs', '历史解剖'), icon: Layers },
              { value: 'live', label: t('Live Dual-Pane', '实时双栏'), icon: Activity },
            ]}
          />
        </div>
      ),
      end: (
        <div className="flex items-center gap-1.5 text-xs">
          {captureEnabled !== undefined && (
            <span
              className="hidden items-center gap-1.5 px-2 text-fg-muted lg:inline-flex"
              title={captureEnabled
                ? t('Lossless local blob capture active', '本地无损去重采集已开启')
                : t('Lossless local blob capture paused', '本地无损采集已关闭')}
            >
              <span className={cn('size-2 rounded-full', captureEnabled ? 'bg-success-solid' : 'bg-warning-solid')} aria-hidden />
              <span>{captureEnabled ? t('Lossless capture', '无损采集') : t('Capture off', '采集关闭')}</span>
            </span>
          )}
          <RefreshButton
            label={t('Refresh', '刷新')}
            loading={isRefreshing}
            className="h-8 rounded-lg px-2.5 text-xs"
            onClick={onHeaderRefreshAll}
          />
          <Button
            variant="ghost"
            disabled={!hasActivePayload}
            onClick={onHeaderExport}
            className="h-8 rounded-lg px-2.5 py-0 text-xs"
          >
            <Download className="size-3.5" aria-hidden />
            <span className="hidden sm:inline">{t('Export', '导出')}</span>
          </Button>
          <Button variant="ghost" asChild className="h-8 rounded-lg px-2.5 py-0 text-xs">
            <Link to="/settings/tracing">
              <Settings className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">{t('Settings', '设置')}</span>
            </Link>
          </Button>
        </div>
      ),
      className: 'border-b border-edge-subtle',
    });
  }, [
    captureEnabled,
    handleModeChange,
    hasActivePayload,
    isLeftCollapsed,
    isRefreshing,
    mode,
    onHeaderExport,
    onHeaderRefreshAll,
    setPageHeader,
    setSidebarCollapsedPersisted,
    t,
  ]);

  useLayoutEffect(() => () => clearPageHeader(), [clearPageHeader]);

  return (
    <div className={cn(
      'flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface-grouped text-fg',
      (leftPanelResize.dragging || timelineResize.dragging) && 'select-none cursor-col-resize',
    )}>
      {/* Main Resizable Split Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          data-sidebar-collapsed={isLeftCollapsed ? 'true' : undefined}
          style={{ width: isLeftCollapsed ? '0px' : `${leftPanelResize.width}px` }}
          className={cn(
            'flex h-full min-h-0 shrink-0 flex-col overflow-hidden',
            !leftPanelResize.dragging && 'transition-[width,opacity,visibility] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
            isLeftCollapsed ? 'invisible pointer-events-none opacity-0' : 'visible opacity-100',
          )}
        >
          <div
            style={{ width: `${leftPanelResize.width}px` }}
            className={cn(
              'flex h-full min-h-0 shrink-0 flex-col',
              !leftPanelResize.dragging && 'transition-transform duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              isLeftCollapsed ? '-translate-x-2' : 'translate-x-0',
            )}
          >
            {mode === 'live' ? (
              <LiveDebugPane
                initialConversationId={searchParams.get('conversationId') ?? undefined}
                onConversationChange={handleLiveConversationChange}
                onRunStarted={handleLiveRunStarted}
                onRunSettled={handleLiveRunSettled}
              />
            ) : (
              <aside className="flex h-full min-h-0 flex-col bg-surface-panel">
                <div className="shrink-0 space-y-2 border-b border-edge-subtle px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <h2 className="truncate text-xs font-semibold text-fg">{t('Runs', '运行列表')}</h2>
                      {runs.data?.traces ? (
                        <span className="text-[11px] tabular-nums text-fg-subtle">{runs.data.traces.length}</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSidebarCollapsedPersisted(true)}
                      title={t('Collapse runs list', '收起运行列表')}
                      aria-label={t('Collapse runs list', '收起运行列表')}
                      aria-expanded={!isLeftCollapsed}
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <PanelLeftClose className="size-3.5" aria-hidden />
                    </button>
                  </div>
                  <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={t('Search model, agent, runId…', '搜索模型、Agent、Run ID…')}
                        className="w-full rounded-xl bg-surface-grouped py-1.5 pl-8 pr-3 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-accent"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <PopoverSelect
                        value={statusFilter}
                        onChange={setStatusFilter}
                        allowEmpty={false}
                        placeholder={t('All statuses', '全部状态')}
                        options={[
                          { value: '', label: t('All statuses', '全部状态') },
                          { value: 'success', label: t('Success', '成功') },
                          { value: 'error', label: t('Error', '失败') },
                          { value: 'running', label: t('Running', '运行中') },
                          { value: 'cancelled', label: t('Cancelled', '已取消') },
                        ]}
                      />
                      <PopoverSelect
                        value={days}
                        onChange={setDays}
                        allowEmpty={false}
                        placeholder={t('Range', '范围')}
                        options={[
                          { value: '1', label: t('Last 24h', '近 24 小时') },
                          { value: '7', label: t('Last 7d', '近 7 天') },
                          { value: '30', label: t('Last 30d', '近 30 天') },
                        ]}
                      />
                    </div>
                    <div className="space-y-1.5 pt-0.5">
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                        <input
                          type="checkbox"
                          checked={onlyInterventions}
                          onChange={(e) => setOnlyInterventions(e.target.checked)}
                          className="rounded border-edge accent-[var(--color-accent)]"
                        />
                        {t('Only errors / interventions', '仅看报错或含系统干预')}
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                        <input
                          type="checkbox"
                          checked={includeAuxiliary}
                          onChange={(e) => setIncludeAuxiliary(e.target.checked)}
                          className="rounded border-edge accent-[var(--color-accent)]"
                        />
                        {t('Include background calls', '包含后台辅助调用（标题等）')}
                      </label>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                    {runs.isLoading && !runs.data && (
                      <div className="space-y-2 p-1">
                        {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}
                      </div>
                    )}
                    {runs.data?.traces.length === 0 && (
                      <p className="px-4 py-12 text-center text-xs text-fg-subtle">
                        {t('No agent runs match these filters.', '当前筛选下暂无智能体运行记录。')}
                      </p>
                    )}
                    {runs.data?.traces.map((row) => {
                      const selected = row.traceId === highlightedTraceId;
                      const duration = row.endedAt ? row.endedAt - row.startedAt : undefined;
                      const totalIn = row.stats ? row.stats.inputTokens + row.stats.cacheReadTokens + row.stats.cacheWriteTokens : 0;
                      const cacheHitPct = row.stats && totalIn > 0 ? Math.round((row.stats.cacheReadTokens / totalIn) * 100) : 0;

                      return (
                        <button
                          key={row.traceId}
                          type="button"
                          onClick={() => handleSelectTrace(row.traceId)}
                          className={cn(
                            'w-full space-y-1 rounded-xl px-3 py-2.5 text-left transition-colors',
                            selected ? 'bg-surface-active text-fg' : 'hover:bg-surface-hover',
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-2 text-xs font-medium text-fg">
                              <span
                                className={cn(
                                  'size-2 shrink-0 rounded-full',
                                  row.status === 'error' ? 'bg-danger-solid' : row.status === 'running' ? 'animate-pulse bg-accent' : 'bg-success-solid',
                                )}
                                aria-hidden
                              />
                              <span className="truncate">
                                {row.attributes['xopc.agentId'] ? `${String(row.attributes['xopc.agentId'])} · ` : ''}
                                {row.stats?.model ?? row.name}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-fg-subtle">{formatDuration(duration)}</span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1 pl-4 font-mono text-[11px] text-fg-muted">
                            <span>
                              {row.stats ? `${row.stats.generations}s · ${row.stats.toolCalls}t · ${formatTokens(row.stats.tokens)} tok` : row.traceId.slice(0, 10)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              {cacheHitPct > 0 && <span className="text-success-fg">⚡{cacheHitPct}%</span>}
                              {row.stats?.hasIntervention && <AlertTriangle className="size-3 text-warning-fg" aria-hidden />}
                            </span>
                          </div>

                          <div className="pl-4 text-[10px] text-fg-subtle">
                            {new Date(row.startedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}
                          </div>
                        </button>
                      );
                    })}
                  </div>
              </aside>
            )}
          </div>
        </div>
        {!isLeftCollapsed && (
          <PanelResizeHandle
            dragging={leftPanelResize.dragging}
            ariaLabel={t('Resize left panel', '拖拽调整左侧面板宽度')}
            title={t('Drag to resize · Double-click to reset', '左右拖拽调整宽度 · 双击还原默认宽度')}
            {...leftPanelResize.handleProps}
          />
        )}

        {/* Right Primary Workspace */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Drill-Down Breadcrumb Bar (when inspecting a child/delegated agent trace) */}
          {traceBreadcrumbs.length > 0 && (
            <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-edge-subtle bg-accent-soft/45 px-4 py-1.5 text-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <Button
                variant="ghost"
                onClick={() => handlePopBreadcrumb(traceBreadcrumbs.length - 1)}
                className="h-6 shrink-0 rounded-md px-2 py-0 text-xs font-medium text-accent-fg"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                {t('Back to parent', '返回父 Agent')}
              </Button>
              <span className="text-fg-subtle">/</span>
              {traceBreadcrumbs.map((crumb, idx) => (
                <div key={`${crumb.traceId}-${idx}`} className="inline-flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handlePopBreadcrumb(idx)}
                    className="max-w-[14rem] truncate rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
                  >
                    {crumb.label}
                  </button>
                  <span className="text-fg-subtle">/</span>
                </div>
              ))}
              <span className="truncate font-medium text-fg">
                {activePayload?.trace?.attributes['xopc.agentId']
                  ? `${String(activePayload.trace.attributes['xopc.agentId'])} · `
                  : ''}
                {projected?.health.modelRef ?? activePayload?.trace?.name ?? selectedTraceId?.slice(0, 10)}
              </span>
            </div>
          )}

          {/* Conversation Turn / Run Switcher Bar */}
          {chronologicalConvRuns.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-edge-subtle bg-surface-panel px-4 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-medium text-fg-subtle">
                <History className="size-3.5" aria-hidden />
                {t('Session Turns', '会话轮次')} ({chronologicalConvRuns.length})
              </span>
              <div className="flex items-center gap-1.5">
                {chronologicalConvRuns.map((runRow, idx) => {
                  const isSelected = runRow.traceId === highlightedTraceId;
                  const stepCount = runRow.stats?.generations ?? 0;
                  const toolCount = runRow.stats?.toolCalls ?? 0;
                  return (
                    <button
                      key={runRow.traceId}
                      type="button"
                      onClick={() => handleSelectTrace(runRow.traceId)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs transition-colors',
                        isSelected
                          ? 'bg-accent-soft font-medium text-accent-fg'
                          : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                      title={`${new Date(runRow.startedAt).toLocaleString()} · ${stepCount} steps · ${toolCount} tools`}
                    >
                      <span
                        className={cn(
                          'size-1.5 rounded-full',
                          runRow.status === 'error' ? 'bg-danger-solid' : runRow.status === 'running' ? 'animate-pulse bg-accent' : 'bg-success-solid',
                        )}
                        aria-hidden
                      />
                      <span>{t(`Turn ${idx + 1}`, `第 ${idx + 1} 轮`)}</span>
                      <span className="font-mono text-[10px] opacity-75">
                        {formatClockTime(runRow.startedAt)} · {stepCount}s{toolCount > 0 ? `/${toolCount}t` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live Running Subagent Strip */}
          {runningChildRuns.length > 0 && (
            <div className="shrink-0 space-y-1.5 border-b border-edge-subtle bg-accent-soft/35 px-4 py-2">
              {runningChildRuns.map((child) => {
                const latestLine = getLatestOutputLine(child.output);
                const parentConv = child.parentConversationId || activeConversationId;
                return (
                  <div key={child.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
                      <span className="shrink-0 font-semibold text-accent-fg">
                        {child.agentId ? `Subagent · ${child.agentId}` : t('Subagent running', '子 Agent 运行中')}
                      </span>
                      {child.modelRef && (
                        <span className="hidden shrink-0 rounded bg-surface-panel px-1.5 py-0.5 font-mono text-[10px] text-fg-muted sm:inline">
                          {child.modelRef}
                        </span>
                      )}
                      <span className="min-w-0 truncate text-fg-muted" title={latestLine || child.task}>
                        {latestLine || child.task}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="ghost"
                        onClick={() => setInspectorTab('subagents')}
                        className="h-6 rounded-md px-2 py-0 text-[11px] font-medium text-accent-fg"
                      >
                        {t('Live stream', '实时监控')}
                      </Button>
                      {parentConv && (
                        <Button
                          variant="ghost"
                          disabled={stoppingLiveChildId === child.id}
                          onClick={() => void handleStopLiveChild(parentConv, child.id)}
                          className="h-6 rounded-md px-2 py-0 text-[11px] text-danger-fg hover:bg-danger-soft hover:text-danger-fg dark:text-danger-fg"
                        >
                          <Square className="size-2.5 fill-current" aria-hidden />
                          {t('Stop', '中止')}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!activePayload ? (
            detail.isLoading || byRun.isLoading || Boolean(pendingRunId) ? (
              <WorkbenchSkeleton />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="flex size-12 items-center justify-center rounded-2xl bg-surface-panel text-fg-subtle shadow-surface">
                  <Bug className="size-6" aria-hidden />
                </div>
                <p className="text-sm font-medium text-fg">
                  {t('Select a run or start one in Live Dual-Pane mode', '从左侧选择一次运行，或在实时双栏模式发送测试消息')}
                </p>
                <p className="max-w-md text-xs leading-relaxed text-fg-subtle">
                  {t(
                    'Inspect lossless System Prompts across the cache boundary, Context Window budgets, paired tool calls, memory attribution, and step diffs.',
                    '直观查看跨越缓存边界的完整 System Prompt、上下文窗口分项占比、配对式工具调用、记忆召回归因与逐轮差异。',
                  )}
                </p>
              </div>
            )
          ) : projected ? (
            <div className={cn(
              'flex min-h-0 flex-1 flex-col overflow-hidden transition-opacity duration-150',
              isSwitchingTrace && 'opacity-75',
            )}>
              <RunHealthBar
                health={projected.health}
                steps={projected.steps}
                activeStepId={activeStep?.id}
                onSelectStep={(stepId, preferredTab) => {
                  setSelectedStepId(stepId);
                  setSelectedNodeId(stepId);
                  setSelectedToolCallId(undefined);
                  if (preferredTab) setInspectorTab(preferredTab);
                }}
                onOpenChat={handleOpenChat}
              />

              <OverviewTimeline
                storyline={projected.storyline}
                steps={projected.steps}
                runStartMs={projected.health.startedAt}
                runEndMs={projected.health.endedAt}
                selectedNodeId={effectiveSelectedNodeId}
                selectedToolCallId={selectedToolCallId}
                timeRange={timeRange}
                onTimeRangeChange={setTimeRange}
                onSelectBlock={({ nodeId, stepId, toolCallId }) => {
                  if (stepId && toolCallId) {
                    handleSelectTool(stepId, toolCallId);
                    return;
                  }
                  setSelectedNodeId(nodeId);
                  setSelectedToolCallId(undefined);
                  if (stepId) {
                    setSelectedStepId(stepId);
                  } else if (nodeId === 'prep') {
                    setInspectorTab('memory');
                  }
                }}
              />

              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Resizable Timeline Column */}
                <div style={{ width: `${timelineResize.width}px` }} className="hidden h-full min-h-0 shrink-0 flex-col overflow-hidden md:flex">
                  <ExecutionTimeline
                    mode={timelineMode}
                    onModeChange={setTimelineMode}
                    storyline={projected.storyline}
                    waterfall={projected.waterfall}
                    selectedNodeId={effectiveSelectedNodeId}
                    selectedToolCallId={selectedToolCallId}
                    timeRange={timeRange}
                    onClearTimeRange={() => setTimeRange(null)}
                    onSelectNode={(nodeId, stepId) => {
                      setSelectedNodeId(nodeId);
                      setSelectedToolCallId(undefined);
                      if (stepId) {
                        setSelectedStepId(stepId);
                      } else if (nodeId === 'prep') {
                        setInspectorTab('memory');
                      }
                    }}
                    onSelectTool={handleSelectTool}
                    relatedTraces={activePayload.relatedTraces}
                    onSelectRelatedTrace={handleSelectTrace}
                  />
                </div>
                <div className="hidden md:flex">
                  <PanelResizeHandle
                    dragging={timelineResize.dragging}
                    ariaLabel={t('Resize timeline panel', '拖拽调整执行脉络宽度')}
                    title={t('Drag to resize · Double-click to reset', '左右拖拽调整宽度 · 双击还原默认宽度')}
                    {...timelineResize.handleProps}
                  />
                </div>

                {/* Deep Inspector Column */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-grouped">
                  {/* Compact Inspector Tabs + Inline Step Stepper */}
                  <div className="shrink-0 space-y-1.5 border-b border-edge-subtle bg-surface-panel px-3.5 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <PageTabs<InspectorTab>
                        ariaLabel={t('Inspector tabs', '剖析面板标签')}
                        items={inspectorTabItems}
                        activeTab={inspectorTab}
                        onChange={setInspectorTab}
                        scrollActiveIntoView
                        className="mx-0 min-w-0 flex-1 px-0 pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                        buttonClassName="px-2.5 py-1 text-xs gap-1"
                        countClassName="px-1.5 py-0 text-[10px]"
                      />

                      {visibleSteps.length > 0 && activeStep && (
                        <div className="hidden shrink-0 items-center gap-0.5 border-l border-edge-subtle pl-2 sm:inline-flex">
                          <Button
                            variant="ghost"
                            disabled={activeStepIdx <= 0}
                            onClick={() => selectStepByIndex(activeStepIdx - 1)}
                            className="size-6 rounded-md p-0"
                            title={t('Previous model call', '上一轮模型调用')}
                          >
                            <ChevronLeft className="size-3.5" />
                          </Button>
                          <span className="px-1 font-mono text-[11px] text-fg-muted">
                            #{activeStepIdx + 1} / {visibleSteps.length}
                          </span>
                          <Button
                            variant="ghost"
                            disabled={activeStepIdx < 0 || activeStepIdx >= visibleSteps.length - 1}
                            onClick={() => selectStepByIndex(activeStepIdx + 1)}
                            className="size-6 rounded-md p-0"
                            title={t('Next model call', '下一轮模型调用')}
                          >
                            <ChevronRight className="size-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* Show Actor filter strip only when subagents are present */}
                    {projected.subagentGroups.length > 0 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto border-t border-edge-subtle pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-fg-subtle">
                          <GitBranch className="size-3" aria-hidden />
                          {t('Actor', '执行视角')}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleSelectActorFilter('all')}
                          className={cn(
                            'shrink-0 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px] transition-colors',
                            effectiveActorFilter === 'all'
                              ? 'bg-accent-soft font-medium text-accent-fg'
                              : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                          )}
                        >
                          {t('All', '全部')} ({projected.steps.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelectActorFilter('main')}
                          className={cn(
                            'shrink-0 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px] transition-colors',
                            effectiveActorFilter === 'main'
                              ? 'bg-accent-soft font-medium text-accent-fg'
                              : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                          )}
                        >
                          {t('Main Agent', '主 Agent')} ({projected.steps.filter((s) => s.actor.kind === 'main').length})
                        </button>
                        {projected.subagentGroups.map((group) => (
                          <button
                            key={group.id}
                            type="button"
                            onClick={() => handleSelectActorFilter(group.id)}
                            className={cn(
                              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px] transition-colors',
                              effectiveActorFilter === group.id
                                ? 'bg-accent-soft font-medium text-accent-fg'
                                : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                            )}
                            title={group.goal ?? group.label}
                          >
                            <span
                              className={cn(
                                'size-1.5 rounded-full',
                                group.status === 'error' ? 'bg-danger-solid' : group.status === 'running' ? 'animate-pulse bg-accent' : 'bg-success-solid',
                              )}
                              aria-hidden
                            />
                            <span>{group.label}</span>
                            <span className="font-mono text-[10px] opacity-75">({group.stepCount})</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {inspectorTab === 'decision' && (
                      <div className="mx-auto max-w-4xl space-y-3.5">
                        {/* Focused single-tool banner when a specific tool row was clicked */}
                        {focusedTool && activeStep && (
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between gap-2 rounded-xl border border-accent/25 bg-accent-soft/45 px-3.5 py-2 text-xs">
                              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-accent-fg">
                                <Wrench className="size-3.5 shrink-0" aria-hidden />
                                <span className="truncate font-mono">{focusedTool.toolName}</span>
                                <span className="text-fg-muted">·</span>
                                <span className="text-fg-muted">
                                  {activeStep.actor.kind === 'subagent'
                                    ? `${activeStep.actor.label} #${activeStep.actorStepIndex}`
                                    : t(`Step #${activeStep.actorStepIndex}`, `主 Agent #${activeStep.actorStepIndex}`)}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => setSelectedToolCallId(undefined)}
                                className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-accent-fg hover:bg-accent-soft"
                              >
                                {t('Show full step', '查看完整步骤')}
                              </button>
                            </div>
                            <ToolCallCard
                              key={`focused-${focusedTool.toolCallId}`}
                              tool={focusedTool}
                              defaultExpanded
                              onInspectSubagent={handleSelectSubagentGroup}
                            />
                          </div>
                        )}

                        {/* Clean Triggering Input (hidden while focused on a single tool; raw XML/JSON collapsed by default) */}
                        {!focusedTool && cleanUserPrompt.cleanText && (
                          <section className="rounded-2xl bg-surface-panel px-4 py-3 shadow-surface">
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-fg-subtle">
                                {t('Triggering Input', '触发输入')}
                              </span>
                              {cleanUserPrompt.hasInjectedContext && (
                                <button
                                  type="button"
                                  onClick={() => setShowRawPrompt((v) => !v)}
                                  className="text-[11px] font-medium text-accent-fg hover:underline"
                                >
                                  {showRawPrompt ? t('Show clean prompt', '仅看干净输入') : t('Show raw envelope', '查看原始注入')}
                                </button>
                              )}
                            </div>
                            {showRawPrompt ? (
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-grouped p-2.5 font-mono text-[11px] leading-5 text-fg-muted">
                                {projected.health.userPromptPreview}
                              </pre>
                            ) : (
                              <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
                                {cleanUserPrompt.cleanText}
                              </p>
                            )}
                          </section>
                        )}

                        {activeStep ? (
                          <>
                            {activeStep.actor.kind === 'subagent' && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-accent/25 bg-accent-soft/40 px-4 py-2.5 text-xs">
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-1.5 font-semibold text-accent-fg">
                                    <GitBranch className="size-3.5 shrink-0" aria-hidden />
                                    <span>{activeStep.actor.label}</span>
                                  </div>
                                  {activeStep.actor.goal && (
                                    <p className="text-xs leading-relaxed text-fg-muted">{activeStep.actor.goal}</p>
                                  )}
                                </div>
                                <Button
                                  variant="ghost"
                                  onClick={() => handleSelectActorFilter('main')}
                                  className="h-7 shrink-0 rounded-lg px-2.5 py-0 text-[11px] text-accent-fg"
                                >
                                  {t('Main Agent steps', '切回主 Agent')}
                                </Button>
                              </div>
                            )}

                            {/* Step Summary + Structured KV Cache & Timing Grid */}
                            <section className="space-y-2.5 rounded-2xl bg-surface-panel p-4 text-xs shadow-surface">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-fg">
                                    {activeStep.actor.kind === 'subagent'
                                      ? `${activeStep.actor.label} #${activeStep.actorStepIndex}`
                                      : t(`Model Step #${activeStep.actorStepIndex}`, `主 Agent 决策 #${activeStep.actorStepIndex}`)}
                                  </span>
                                  {activeStep.actorStepIndex !== activeStep.stepIndex && (
                                    <span className="font-mono text-[11px] text-fg-subtle">
                                      ({t(`Global #${activeStep.stepIndex}`, `全局 #${activeStep.stepIndex}`)})
                                    </span>
                                  )}
                                  <span className="rounded-lg bg-surface-grouped px-2 py-0.5 font-mono text-[11px] text-fg-muted">
                                    {activeStep.modelRef}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-fg-muted">
                                  <span className="inline-flex items-center gap-1">
                                    <Clock className="size-3 text-fg-subtle" aria-hidden />
                                    <strong className="font-medium text-fg">{formatDuration(activeStep.durationMs)}</strong>
                                  </span>
                                  {activeStep.ttftMs !== undefined && (
                                    <span>TTFT <strong className="font-medium text-fg">{formatDuration(activeStep.ttftMs)}</strong></span>
                                  )}
                                  {activeStep.decodingMs !== undefined && (
                                    <span>{t('Decode', '解码')} <strong className="font-medium text-fg">{formatDuration(activeStep.decodingMs)}</strong></span>
                                  )}
                                  {activeStep.tokensPerSec !== undefined && (
                                    <span className="text-accent-fg">{activeStep.tokensPerSec} tok/s</span>
                                  )}
                                </div>
                              </div>

                              {/* Usage & KV Cache breakdown: This Request vs Run Cumulative */}
                              <div className="grid gap-2 border-t border-edge-subtle pt-2.5 sm:grid-cols-2">
                                <div className="rounded-xl bg-surface-grouped/75 px-3 py-2">
                                  <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-fg-subtle">
                                    <span>{t('This Request', '本次调用')}</span>
                                    {activeStep.tokens.cacheRead > 0 && (
                                      <span className="inline-flex items-center gap-0.5 font-mono text-success-fg">
                                        <Zap className="size-2.5" aria-hidden />
                                        KV {activeStep.tokens.cacheHitRate}%
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-fg-muted">
                                    <span>{t('In', '总输入')} <strong className="text-fg">{formatTokens(activeStep.tokens.totalInput)}</strong></span>
                                    <span className="text-success-fg">{t('Cached', '缓存读')} <strong>{formatTokens(activeStep.tokens.cacheRead)}</strong></span>
                                    {activeStep.tokens.cacheWrite > 0 && (
                                      <span className="text-accent-fg">{t('Write', '缓存写')} <strong>{formatTokens(activeStep.tokens.cacheWrite)}</strong></span>
                                    )}
                                    <span>{t('Uncached', '未缓存')} <strong className="text-fg">{formatTokens(activeStep.tokens.input)}</strong></span>
                                    <span>{t('Out', '输出')} <strong className="text-fg">{formatTokens(activeStep.tokens.output)}</strong></span>
                                  </div>
                                </div>

                                <div className="rounded-xl bg-surface-grouped/75 px-3 py-2">
                                  <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-fg-subtle">
                                    <span>{t('Run Cumulative', '本次运行累计')}</span>
                                    {activeStep.cumulativeTokens.cacheRead > 0 && (
                                      <span className="inline-flex items-center gap-0.5 font-mono text-success-fg">
                                        <Zap className="size-2.5" aria-hidden />
                                        KV {activeStep.cumulativeTokens.cacheHitRate}%
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-fg-muted">
                                    <span>{t('In', '总输入')} <strong className="text-fg">{formatTokens(activeStep.cumulativeTokens.totalInput)}</strong></span>
                                    <span className="text-success-fg">{t('Cached', '缓存读')} <strong>{formatTokens(activeStep.cumulativeTokens.cacheRead)}</strong></span>
                                    {activeStep.cumulativeTokens.cacheWrite > 0 && (
                                      <span className="text-accent-fg">{t('Write', '缓存写')} <strong>{formatTokens(activeStep.cumulativeTokens.cacheWrite)}</strong></span>
                                    )}
                                    <span>{t('Out', '输出')} <strong className="text-fg">{formatTokens(activeStep.cumulativeTokens.output)}</strong></span>
                                  </div>
                                </div>
                              </div>

                              {/* Inline KV Cache invalidation alert with jump-to-diff */}
                              {activeStep.promptCache && activeStep.promptCache.changes.length > 0 && (
                                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning-soft/80 px-3 py-1.5 text-[11px] text-warning-fg">
                                  <span className="inline-flex items-center gap-1.5">
                                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                                    <span>
                                      {t('KV Cache invalidated:', 'KV Cache 失效原因：')}{' '}
                                      <code className="font-mono font-semibold">{activeStep.promptCache.changes.join(', ')}</code>
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setInspectorTab('diff')}
                                    className="font-medium underline hover:opacity-80"
                                  >
                                    {t('Inspect diff', '查看逐轮对比')}
                                  </button>
                                </div>
                              )}
                            </section>

                            {!focusedTool && activeStep.thinkingText && (
                              <details open className="rounded-2xl bg-surface-panel p-4 shadow-surface">
                                <summary className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-accent-fg">
                                  <Sparkles className="size-3.5" aria-hidden />
                                  {t('Model Reasoning / Thinking', '模型思维链 (Thinking)')}
                                  <span className="font-mono text-[11px] font-normal text-fg-subtle">
                                    ~{formatTokens(Math.ceil(activeStep.thinkingText.length / 4))} tok
                                  </span>
                                </summary>
                                <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface-grouped p-3.5 font-mono text-xs leading-5 text-fg-muted">
                                  {activeStep.thinkingText}
                                </pre>
                              </details>
                            )}

                            {!focusedTool && activeStep.pairedTools.length > 0 && (
                              <section className="space-y-2.5">
                                <h3 className="flex items-center gap-1.5 px-1 text-xs font-medium text-fg-muted">
                                  <Wrench className="size-3.5" aria-hidden />
                                  {t('Tool Calls', '本步工具调用')} ({activeStep.pairedTools.length})
                                </h3>
                                <div className="space-y-2.5">
                                  {activeStep.pairedTools.map((tool, idx) => (
                                    <ToolCallCard
                                      key={tool.toolCallId}
                                      tool={tool}
                                      defaultExpanded={idx === 0}
                                      onInspectSubagent={handleSelectSubagentGroup}
                                    />
                                  ))}
                                </div>
                              </section>
                            )}

                            {!focusedTool && activeStep.assistantText && (
                              <section className="rounded-2xl bg-surface-panel p-4 shadow-surface">
                                <div className="mb-2 text-[11px] font-medium text-fg-subtle">
                                  {t('Assistant Output', '模型输出正文')}
                                </div>
                                <div className="max-h-[32rem] overflow-auto text-sm text-fg">
                                  <MarkdownView content={activeStep.assistantText} compact breaks />
                                </div>
                              </section>
                            )}
                          </>
                        ) : (
                          <div className="rounded-2xl bg-surface-panel p-8 text-center text-xs text-fg-subtle shadow-surface">
                            {t('No LLM generation steps recorded in this trace.', '该追踪中暂无模型生成步骤。')}
                          </div>
                        )}
                      </div>
                    )}

                    {inspectorTab === 'prompt' && activeStep && (
                      <div className="mx-auto max-w-4xl">
                        <SystemPromptInspector
                          step={activeStep}
                          blobs={mergedBlobs}
                          onJumpToDiff={() => setInspectorTab('diff')}
                        />
                      </div>
                    )}

                    {inspectorTab === 'context' && activeStep && (
                      <div className="mx-auto max-w-4xl">
                        <ContextXRayPanel
                          step={activeStep}
                          allSteps={projected.steps}
                          blobs={mergedBlobs}
                          onEnsureBlobs={handleEnsureBlobs}
                        />
                      </div>
                    )}

                    {inspectorTab === 'memory' && (
                      <div className="mx-auto max-w-4xl">
                        <MemoryAuditPanel audits={activePayload.executionContextAudits} />
                      </div>
                    )}

                    {inspectorTab === 'subagents' && (
                      <div className="mx-auto max-w-4xl">
                        <DispatchedAgentsPanel
                          conversationId={activeConversationId}
                          subagentGroups={projected.subagentGroups}
                          childRuns={mergedChildRuns}
                          delegatedTasks={mergedDelegatedTasks}
                          onSelectSubagentGroup={handleSelectSubagentGroup}
                          onDrillIntoTrace={handleDrillIntoTrace}
                          onRefreshAgents={() => {
                            void dispatchedAgents.mutate();
                          }}
                        />
                      </div>
                    )}

                    {inspectorTab === 'diff' && activeStep && (
                      <div className="mx-auto max-w-4xl">
                        <TurnDiffPanel steps={projected.steps} currentStep={activeStep} blobs={mergedBlobs} />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
