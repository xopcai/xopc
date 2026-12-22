import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bug,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  GitBranch,
  History,
  Layers,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { RefreshButton } from '@/components/ui/refresh-button';
import { Skeleton } from '@/components/ui/skeleton';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { DispatchedAgentsPanel } from './dispatched-agents-panel';
import { LiveDebugPane } from './live-debug-pane';
import { OverviewTimeline, type OverviewTimeRange } from './overview-timeline';
import { PanelResizeHandle, useResizableWidth } from './panel-resize';
import { RecordInspectorDrawer, type InspectorSelection } from './record-inspector-drawer';
import { RunHealthBar } from './run-health-bar';
import { TrajectoryLedger } from './trajectory-ledger';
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
  extractRunListTitle,
  formatDuration,
  formatTokens,
  projectWorkbenchRun,
  type LedgerRow,
  type ProjectedModelStep,
} from './workbench-projection';

type WorkbenchMode = 'inspect' | 'live';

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
  // Drag-resizable panel widths (persisted in localStorage, double-click handle to reset)
  const sidebarResize = useResizableWidth({
    storageKey: 'xopc-workbench-sidebar-width',
    defaultWidth: 320,
    minWidth: 240,
    maxWidth: 640,
  });
  const livePaneResize = useResizableWidth({
    storageKey: 'xopc-workbench-live-pane-width',
    defaultWidth: 420,
    minWidth: 320,
    maxWidth: 720,
  });
  const leftPanelResize = mode === 'live' ? livePaneResize : sidebarResize;
  const inspectorResize = useResizableWidth({
    storageKey: 'xopc-workbench-inspector-width',
    defaultWidth: 460,
    minWidth: 320,
    maxWidth: 780,
    reverse: true,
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
  const [selection, setSelection] = useState<InspectorSelection | null>(null);
  const [subagentsDrawerOpen, setSubagentsDrawerOpen] = useState(false);
  const [ledgerQuery, setLedgerQuery] = useState('');
  const [collapseAllTools, setCollapseAllTools] = useState(false);
  const [collapseSubagents, setCollapseSubagents] = useState(false);
  const [toggledStepTools, setToggledStepTools] = useState<Record<string, boolean>>({});
  const [timeRange, setTimeRange] = useState<OverviewTimeRange | null>(null);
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
    setTimeRange(null);
    setLedgerQuery('');
    setToggledStepTools({});
    setSubagentsDrawerOpen(false);
    const firstMsgRow = projected?.ledgerRows.find((r) => r.kind === 'message') ?? projected?.ledgerRows[0];
    setSelection(firstMsgRow ? { kind: 'row', row: firstMsgRow } : null);
  }, [activePayload?.trace?.traceId]);

  const effectiveActorFilter = useMemo(() => {
    if (actorFilter === 'all' || !projected?.steps.length) return 'all';
    return projected.steps.some((s) => s.actor.id === actorFilter) ? actorFilter : 'all';
  }, [actorFilter, projected]);

  // Keep selection synced with refreshed projected rows/steps (e.g. during live streaming or blob lazy-loading)
  const resolvedSelection = useMemo<InspectorSelection | null>(() => {
    if (!selection || !projected) return null;
    if (selection.kind === 'request') {
      const updatedStep = projected.steps.find((s) => s.id === selection.step.id);
      return updatedStep ? { kind: 'request', step: updatedStep, requestNumber: selection.requestNumber } : null;
    }
    const updatedRow = projected.ledgerRows.find((r) => r.id === selection.row.id);
    return updatedRow ? { kind: 'row', row: updatedRow } : null;
  }, [selection, projected]);

  const activeStepId = resolvedSelection?.kind === 'request'
    ? resolvedSelection.step.id
    : resolvedSelection?.row.stepId;

  const matchedRowIds = useMemo<ReadonlySet<string> | null>(() => {
    const q = ledgerQuery.trim().toLowerCase();
    if (!q || !projected) return null;
    const ids = new Set<string>();
    for (const row of projected.ledgerRows) {
      const haystack = [
        row.title,
        row.summary,
        row.argsPreview,
        row.resultPreview,
        row.step?.modelRef,
        ...(row.systemChangeReasons ?? []),
      ].filter(Boolean).join(' ').toLowerCase();
      if (haystack.includes(q)) ids.add(row.id);
    }
    return ids;
  }, [ledgerQuery, projected]);

  const handleSelectRow = useCallback((row: LedgerRow) => {
    setSubagentsDrawerOpen(false);
    setSelection({ kind: 'row', row });
  }, []);

  const handleSelectRequest = useCallback((step: ProjectedModelStep, requestNumber: number) => {
    setSubagentsDrawerOpen(false);
    setSelection({ kind: 'request', step, requestNumber });
  }, []);

  const handleSelectRequestByStepId = useCallback((stepId: string) => {
    if (!projected) return;
    const idx = projected.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return;
    setSubagentsDrawerOpen(false);
    setSelection({ kind: 'request', step: projected.steps[idx], requestNumber: idx + 1 });
  }, [projected]);

  const handleSelectRowById = useCallback((rowId: string) => {
    if (!projected) return;
    const row = projected.ledgerRows.find((r) => r.id === rowId);
    if (row) {
      setSubagentsDrawerOpen(false);
      setSelection({ kind: 'row', row });
    }
  }, [projected]);

  const handleToggleStepTools = useCallback((stepId: string) => {
    setToggledStepTools((prev) => {
      const cur = stepId in prev ? prev[stepId] : collapseAllTools;
      return { ...prev, [stepId]: !cur };
    });
  }, [collapseAllTools]);

  const handleToggleAllTools = useCallback(() => {
    setCollapseAllTools((v) => !v);
    setToggledStepTools({});
  }, []);

  const handleSelectActorFilter = useCallback((nextActorId: string) => {
    setActorFilter(nextActorId);
    if (!projected?.ledgerRows.length || nextActorId === 'all') return;
    const firstRow = projected.ledgerRows.find((r) => r.actorId === nextActorId && r.kind === 'message');
    if (firstRow) {
      setSubagentsDrawerOpen(false);
      setSelection({ kind: 'row', row: firstRow });
    }
  }, [projected]);

  const handleSelectSubagentGroup = useCallback((groupId: string) => {
    setActorFilter(groupId);
    setSubagentsDrawerOpen(false);
    const firstRow = projected?.ledgerRows.find((r) => r.actorId === groupId && r.kind === 'message');
    if (firstRow) setSelection({ kind: 'row', row: firstRow });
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
    setSubagentsDrawerOpen(false);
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
      (leftPanelResize.dragging || inspectorResize.dragging) && 'select-none cursor-col-resize',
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
                        placeholder={t('Search title, prompt, model, agent…', '搜索标题、提问、模型、Agent…')}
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
                      const { title, sessionBadge, modelShort, modelFull } = extractRunListTitle(row);
                      const agentId = typeof row.attributes['xopc.agentId'] === 'string' ? row.attributes['xopc.agentId'] : undefined;

                      return (
                        <button
                          key={row.traceId}
                          type="button"
                          onClick={() => handleSelectTrace(row.traceId)}
                          title={[title, sessionBadge, modelFull ?? row.name].filter(Boolean).join(' · ')}
                          className={cn(
                            'w-full space-y-1 rounded-xl px-3 py-2 text-left transition-colors',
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
                              <span className="truncate">{title}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-fg-subtle">{formatDuration(duration)}</span>
                          </div>

                          <div className="flex items-center justify-between gap-2 pl-4 text-[11px] text-fg-muted">
                            <span className="min-w-0 truncate font-mono text-[10px]">
                              {agentId ? `${agentId} · ` : ''}
                              {modelShort}
                              {sessionBadge ? ` · ${sessionBadge}` : ''}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px]">
                              {cacheHitPct > 0 && <span className="text-success-fg">⚡{cacheHitPct}%</span>}
                              {row.stats?.hasIntervention && <AlertTriangle className="size-3 text-warning-fg" aria-hidden />}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 pl-4 font-mono text-[10px] text-fg-subtle">
                            <span className="truncate">
                              {row.stats ? `${row.stats.generations}s · ${row.stats.toolCalls}t · ${formatTokens(row.stats.tokens)} tok` : row.traceId.slice(0, 10)}
                            </span>
                            <span className="shrink-0">
                              {new Date(row.startedAt).toLocaleString(zh ? 'zh-CN' : 'en-US', {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                                hour12: false,
                              })}
                            </span>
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
                        onClick={() => setSubagentsDrawerOpen(true)}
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
                activeStepId={activeStepId}
                onSelectStep={(stepId, preferredTab) => {
                  if (preferredTab === 'diff') {
                    const sysRow = projected.ledgerRows.find((r) => r.id === `sys-update:${stepId}`);
                    if (sysRow) {
                      handleSelectRow(sysRow);
                      return;
                    }
                  }
                  handleSelectRequestByStepId(stepId);
                }}
                onOpenChat={handleOpenChat}
              />

              {/* Compact Trajectory Toolbar (aligned with deepseek-harness TrajectoryToolbar) */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-edge-subtle bg-surface-panel px-3.5 py-1.5 text-[11px]">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleAllTools}
                    aria-pressed={collapseAllTools}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                      collapseAllTools
                        ? 'bg-accent-soft text-accent-fg'
                        : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                    title={collapseAllTools ? t('Expand all tool calls', '展开所有工具调用') : t('Collapse all tool calls', '收起所有工具调用')}
                  >
                    {collapseAllTools ? <ChevronsUpDown className="size-3" aria-hidden /> : <ChevronsDownUp className="size-3" aria-hidden />}
                    <span>{t('Tool calls', '工具调用')}</span>
                  </button>

                  {projected.subagentGroups.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCollapseSubagents((v) => !v);
                        setToggledStepTools({});
                      }}
                      aria-pressed={collapseSubagents}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                        collapseSubagents
                          ? 'bg-accent-soft text-accent-fg'
                          : 'bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                    >
                      {collapseSubagents ? <ChevronsUpDown className="size-3" aria-hidden /> : <ChevronsDownUp className="size-3" aria-hidden />}
                      <span>{t('Subcalls', '子调用')}</span>
                    </button>
                  )}

                  {projected.subagentGroups.length > 0 && (
                    <div className="ml-1 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      <button
                        type="button"
                        onClick={() => handleSelectActorFilter('all')}
                        className={cn(
                          'shrink-0 rounded-md px-1.5 py-0.5 transition-colors',
                          effectiveActorFilter === 'all' ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                        )}
                      >
                        {t('All', '全部')} ({projected.steps.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectActorFilter('main')}
                        className={cn(
                          'shrink-0 rounded-md px-1.5 py-0.5 transition-colors',
                          effectiveActorFilter === 'main' ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                        )}
                      >
                        {t('Main', '主 Agent')}
                      </button>
                      {projected.subagentGroups.map((group) => (
                        <button
                          key={group.id}
                          type="button"
                          onClick={() => handleSelectActorFilter(group.id)}
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors',
                            effectiveActorFilter === group.id ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                          )}
                        >
                          <GitBranch className="size-2.5" aria-hidden />
                          <span>{group.label}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {dispatchedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubagentsDrawerOpen((v) => !v)}
                      aria-pressed={subagentsDrawerOpen}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors',
                        subagentsDrawerOpen
                          ? 'bg-accent text-on-accent'
                          : 'bg-surface-grouped text-accent-fg hover:bg-accent-soft',
                      )}
                    >
                      <GitBranch className="size-3" aria-hidden />
                      <span>{t('Subagents', '子 Agent')} ({dispatchedCount})</span>
                    </button>
                  )}
                </div>

                {/* Live trajectory search */}
                <div className="relative w-44 sm:w-56">
                  <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-fg-subtle" aria-hidden />
                  <input
                    type="text"
                    value={ledgerQuery}
                    onChange={(e) => setLedgerQuery(e.target.value)}
                    placeholder={t('Search trajectory…', '搜索轨迹、工具、参数…')}
                    className="w-full rounded-lg bg-surface-grouped py-1 pl-6 pr-6 text-[11px] text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                  {ledgerQuery && (
                    <button
                      type="button"
                      onClick={() => setLedgerQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:text-fg"
                      aria-label={t('Clear search', '清除搜索')}
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* 3-lane interactive Overview Timeline (zoom, pan, idle compression, brush focus) */}
              <OverviewTimeline
                storyline={projected.storyline}
                steps={projected.steps}
                ledgerRows={projected.ledgerRows}
                runStartMs={projected.health.startedAt}
                runEndMs={projected.health.endedAt}
                selectedRowId={resolvedSelection?.kind === 'row' ? resolvedSelection.row.id : undefined}
                selectedRequestStepId={resolvedSelection?.kind === 'request' ? resolvedSelection.step.id : undefined}
                matchedRowIds={matchedRowIds}
                timeRange={timeRange}
                onTimeRangeChange={setTimeRange}
                onSelectBlock={({ rowId }) => {
                  handleSelectRowById(rowId);
                }}
              />

              {/* Main Trajectory Split: Full-width 2-Column Ledger + On-Demand Resizable Contextual Inspector */}
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <TrajectoryLedger
                    rows={projected.ledgerRows}
                    selection={resolvedSelection}
                    actorFilter={effectiveActorFilter}
                    searchQuery={ledgerQuery}
                    timeRange={timeRange}
                    collapseAllTools={collapseAllTools}
                    collapseSubagents={collapseSubagents}
                    toggledStepTools={toggledStepTools}
                    onToggleStepTools={handleToggleStepTools}
                    onSelectRow={handleSelectRow}
                    onSelectRequest={handleSelectRequest}
                    onClearTimeRange={() => setTimeRange(null)}
                  />
                </div>

                {(subagentsDrawerOpen || resolvedSelection) && (
                  <>
                    <PanelResizeHandle
                      dragging={inspectorResize.dragging}
                      ariaLabel={t('Resize event inspector', '拖拽调整事件详情宽度')}
                      title={t('Drag to resize · Double-click to reset', '左右拖拽调整宽度 · 双击还原默认宽度')}
                      {...inspectorResize.handleProps}
                    />
                    <div
                      style={{ width: `${inspectorResize.width}px` }}
                      className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-l border-edge-subtle"
                    >
                      {subagentsDrawerOpen ? (
                        <aside className="flex h-full min-h-0 flex-col overflow-hidden bg-surface-grouped">
                          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle bg-surface-panel px-3.5 py-2.5">
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-fg">
                              <GitBranch className="size-3.5 text-accent-fg" aria-hidden />
                              {t('Subagents & Delegated Tasks', '子 Agent 与委派任务')}
                            </span>
                            <button
                              type="button"
                              onClick={() => setSubagentsDrawerOpen(false)}
                              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                              aria-label={t('Close panel', '关闭面板')}
                            >
                              <X className="size-3.5" />
                            </button>
                          </div>
                          <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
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
                        </aside>
                      ) : resolvedSelection ? (
                        <RecordInspectorDrawer
                          selection={resolvedSelection}
                          allSteps={projected.steps}
                          blobs={mergedBlobs}
                          audits={activePayload.executionContextAudits}
                          rawUserPrompt={projected.health.userPromptPreview}
                          onClose={() => setSelection(null)}
                          onEnsureBlobs={handleEnsureBlobs}
                          onSelectRequest={handleSelectRequestByStepId}
                          onSelectRowId={handleSelectRowById}
                          onInspectSubagent={handleSelectSubagentGroup}
                        />
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
