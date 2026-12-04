import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { newChatAutoSendHref, newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { InstallConnectorDialog } from '@/features/connectors/components/install-connector-dialog';
import type { InstallDraft } from '@/features/connectors/components/install-connector-draft';
import {
  fetchComposioConnectorCatalog,
  fetchConnectorInstances,
  type ConnectorDefinition,
  type ConnectorInstance,
} from '@/features/connectors/connectors-api';
import { useDirectoryPicker } from '@/features/fs/use-directory-picker';
import { WorkingDirectoryPickerModal } from '@/features/fs/working-directory-picker-modal';
import {
  importRequest,
  type DetectedImportSource,
  type ImportInventory,
  type ImportSelection,
  type ImportSource,
  type ProductImportResult,
} from '@/features/imports/import-api';
import { ImportSelectionDialog } from '@/features/imports/import-selection-dialog';
import { toggleItems } from '@/features/imports/selection';
import { markDesktopHabitAnchorPending } from '@/features/onboarding/desktop-habit-toast';
import {
  importSafeAiToolConfigs,
  prefetchExternalRuntimesFast,
  prefetchExternalRuntimesFull,
} from '@/features/onboarding/desktop-onboarding-bootstrap';
import { EXTERNAL_KIND_TO_IMPORT_SOURCE } from '@/features/onboarding/external-runtimes-onboarding-section';
import { fetchProject, resolveWorkspaceProject } from '@/features/projects/api';
import {
  fetchProjectUnderstanding,
  isProjectUnderstandingRunning,
  startProjectUnderstanding,
  type ProjectUnderstanding,
} from '@/features/projects/project-understanding-api';
import {
  fetchGatewayAgents,
  quickSetupExternalAgentRuntimes,
  type ExternalAgentKind,
  type ExternalContextAccess,
  type ExternalPermissionMode,
  type ExternalRuntimeFastDetection,
  type ExternalRuntimeProbeResult,
  type GatewayAgentRow,
} from '@/features/settings/agents-admin-api';
import {
  cancelDeepUnderstandingRun,
  confirmDeepUnderstandingRun,
  discoverWorkDiscoveryCandidates,
  dismissWorkDiscoveryOnboarding,
  fetchDeepUnderstandingRun,
  fetchLocalSourcePreviews,
  startDeepUnderstandingRun,
  type DeepUnderstandingRun,
  type LocalSourcePreview,
  type WorkDiscoveryCandidate,
  type WorkDiscoveryProcessingTarget,
  type WorkUnderstandingThread,
} from '@/features/work-discovery/api';
import { useUnderstandingActivityStore } from '@/features/work-discovery/understanding-activity-store';
import type { UnderstandingSignal } from '@/features/work-discovery/understanding-source-convergence';
import {
  mergeUnderstandingConnectors,
  ONBOARDING_CONNECTOR_FALLBACKS,
  sortUnderstandingConnectors,
} from '@/features/work-discovery/work-discovery-connectors';
import { messages } from '@/i18n/messages';
import { bootstrapUserModel, detectBrowserTimezone } from '@/features/user-model/user-model-api';
import { useLocaleStore } from '@/stores/locale-store';
import type {
  ElectronUnderstandingSourceDefinition,
  ElectronUnderstandingSourceItem,
} from '@/types/electron';

import { OnboardingAboutRevealStep } from './onboarding-about-reveal-step';
import {
  OnboardingAboutAnalyzingStep,
  OnboardingAboutSourcesStep,
} from './onboarding-about-sources-step';
import { OnboardingProjectsStep } from './onboarding-projects-step';
import { OnboardingStepFooter } from './onboarding-step-footer';
import { OnboardingStepHeader } from './onboarding-step-header';
import {
  compactPath,
  isConnectorConnected,
  normalizeHostPlatform,
  SOURCE_META,
  sourceLabel,
  TIER1_ORDER,
  type CreatedOnboardingProject,
  type HostPlatform,
  type ItemDecision,
  type OnboardingStep,
  type ProjectView,
  type UnderstandView,
} from './onboarding-understanding-meta';

export function DeepUnderstandingOnboarding({
  embedded = false,
  onRequestClose,
  onNavigateAway,
}: {
  embedded?: boolean;
  onRequestClose?: () => void;
  onNavigateAway?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const setLanguage = useLocaleStore((s) => s.setLanguage);
  const zh = language === 'zh';
  const allMessages = messages(language);
  const wdMessages = allMessages.chat.workingDirectory;
  const connectorCopy = allMessages.connectorsSettings;
  const navigate = useNavigate();

  const [step, setStep] = useState<OnboardingStep>('understand');
  const [understandView, setUnderstandView] = useState<UnderstandView>('select');
  const [projectView, setProjectView] = useState<ProjectView>('select');

  const [loadingLocalSources, setLoadingLocalSources] = useState(true);
  const [hostPlatform, setHostPlatform] = useState<HostPlatform>(() => normalizeHostPlatform(window.electronAPI?.platform));
  const [previews, setPreviews] = useState<LocalSourcePreview[]>([]);
  const [tier2Sources, setTier2Sources] = useState<ElectronUnderstandingSourceDefinition[]>([]);
  const [selectedTier1, setSelectedTier1] = useState<Set<string>>(() => new Set());
  const [selectedTier2, setSelectedTier2] = useState<Set<string>>(() => new Set());
  const [customNoteDirs, setCustomNoteDirs] = useState<string[]>([]);

  const [connectors, setConnectors] = useState<ConnectorDefinition[]>(() => sortUnderstandingConnectors(ONBOARDING_CONNECTOR_FALLBACKS));
  const [connectorInstances, setConnectorInstances] = useState<ConnectorInstance[]>([]);
  const [sessionConnectedIds, setSessionConnectedIds] = useState<Set<string>>(() => new Set());
  const [installDraft, setInstallDraft] = useState<InstallDraft | null>(null);

  const [deepRun, setDeepRun] = useState<DeepUnderstandingRun | null>(null);
  const [understandLaunching, setUnderstandLaunching] = useState(false);
  const [understandConfirming, setUnderstandConfirming] = useState(false);
  const [understandError, setUnderstandError] = useState<string | null>(null);
  const [deepConfirmed, setDeepConfirmed] = useState(false);
  const [aboutDecisions, setAboutDecisions] = useState<Record<string, { decision: ItemDecision; statement: string }>>({});
  const [writingDecisions, setWritingDecisions] = useState<Record<string, { decision: ItemDecision; statement: string }>>({});
  const [customRules, setCustomRules] = useState<string[]>([]);
  const [calibrationAnswers, setCalibrationAnswers] = useState<Record<string, string>>({});
  const [quickRole, setQuickRole] = useState('');
  const [quickGoals, setQuickGoals] = useState<string[]>([]);

  const [loadingWorkFolders, setLoadingWorkFolders] = useState(true);
  const [processingTarget, setProcessingTarget] = useState<WorkDiscoveryProcessingTarget | null>(null);
  const [workCandidates, setWorkCandidates] = useState<WorkDiscoveryCandidate[]>([]);
  const [customWorkFolders, setCustomWorkFolders] = useState<string[]>([]);
  const [selectedFolderPaths, setSelectedFolderPaths] = useState<Set<string>>(() => new Set());
  const [createdProjects, setCreatedProjects] = useState<CreatedOnboardingProject[]>([]);
  const [projectsCreating, setProjectsCreating] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);

  const [loadingExternalFast, setLoadingExternalFast] = useState(true);
  const [loadingExternalFull, setLoadingExternalFull] = useState(false);
  const [refreshingExternal, setRefreshingExternal] = useState(false);
  const [externalFast, setExternalFast] = useState<ExternalRuntimeFastDetection[]>([]);
  const [externalProbes, setExternalProbes] = useState<ExternalRuntimeProbeResult[]>([]);
  const [existingAgents, setExistingAgents] = useState<GatewayAgentRow[]>([]);
  const [selectedExternalKinds, setSelectedExternalKinds] = useState<Set<ExternalAgentKind>>(() => new Set());
  const [externalPermissionMode, setExternalPermissionMode] = useState<ExternalPermissionMode>('full_access');
  const [externalContextAccess, setExternalContextAccess] = useState<ExternalContextAccess>('read_write');
  const [syncExternalConfigs, setSyncExternalConfigs] = useState(true);
  const [projectDefaultRuntime, setProjectDefaultRuntime] = useState<'embedded' | ExternalAgentKind>('embedded');
  const [connectedExternalKinds, setConnectedExternalKinds] = useState<Array<{ kind: ExternalAgentKind; agentId: string }>>([]);
  const [externalSyncSummary, setExternalSyncSummary] = useState<{ importedCount: number; skills: number; context: number; projects: number } | null>(null);
  const externalSelectionTouchedRef = useRef(false);
  const projectDefaultTouchedRef = useRef(false);

  const [importSources, setImportSources] = useState<DetectedImportSource[]>([]);
  const [importSource, setImportSource] = useState<ImportSource | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importInventory, setImportInventory] = useState<ImportInventory | undefined>(undefined);
  const [importSelected, setImportSelected] = useState<Set<string>>(() => new Set());
  const [importPending, setImportPending] = useState<ImportSelection | undefined>(undefined);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const importScanAbortRef = useRef<AbortController | null>(null);

  const [pickerPurpose, setPickerPurpose] = useState<'notes' | 'project'>('notes');
  const initializedFoldersRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      importScanAbortRef.current?.abort();
    };
  }, []);

  const loadConnectorInstances = useCallback(async () => {
    const next = await fetchConnectorInstances().catch(() => []);
    if (mountedRef.current) setConnectorInstances(next);
  }, []);

  const refreshLocalSources = useCallback(async (dirs: string[]) => {
    const [previewList, catalog] = await Promise.allSettled([
      fetchLocalSourcePreviews(dirs),
      window.electronAPI?.understandingSources?.catalog() ?? Promise.resolve([]),
    ]);
    if (!mountedRef.current) return;
    if (previewList.status === 'fulfilled') {
      setHostPlatform(normalizeHostPlatform(window.electronAPI?.platform ?? previewList.value.platform));
      setPreviews(previewList.value.previews);
      const detectedIds = previewList.value.previews.filter((item) => item.detected).map((item) => item.sourceId);
      setSelectedTier1((prev) => (prev.size > 0 ? new Set([...prev, ...detectedIds]) : new Set(detectedIds)));
    }
    if (catalog.status === 'fulfilled') {
      setTier2Sources(catalog.value.filter((source) => source.tier === 2 && source.availability === 'available'));
    }
    setLoadingLocalSources(false);
  }, []);

  const refreshWorkCandidates = useCallback(async () => {
    try {
      const result = await discoverWorkDiscoveryCandidates();
      if (!mountedRef.current) return;
      setProcessingTarget(result.processingTarget);
      setWorkCandidates(result.candidates);
      const firstCandidatePath = result.candidates[0]?.rootPath;
      if (!initializedFoldersRef.current && firstCandidatePath) {
        initializedFoldersRef.current = true;
        setSelectedFolderPaths((prev) => (prev.size > 0 ? prev : new Set([firstCandidatePath])));
      }
    } catch {
      // Non-fatal: users can still pick any local folder manually.
    } finally {
      if (mountedRef.current) setLoadingWorkFolders(false);
    }
  }, []);

  const loadExternalRuntimes = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshingExternal(true);
    } else {
      setLoadingExternalFast(true);
    }
    try {
      const [fastResult, agentsResult] = await Promise.allSettled([
        prefetchExternalRuntimesFast(forceRefresh),
        fetchGatewayAgents(),
      ]);
      if (!mountedRef.current) return;

      const detections = fastResult.status === 'fulfilled' ? fastResult.value : [];
      const currentAgents = agentsResult.status === 'fulfilled' ? agentsResult.value.agents : [];
      setExternalFast(detections);
      if (agentsResult.status === 'fulfilled') {
        setExistingAgents(currentAgents);
      }
      setLoadingExternalFast(false);

      const hasInstalled = detections.some((entry) => entry.installed);
      if (!hasInstalled) {
        setExternalProbes([]);
        setLoadingExternalFull(false);
        return;
      }

      setLoadingExternalFull(true);
      const probes = await prefetchExternalRuntimesFull(forceRefresh);
      if (!mountedRef.current) return;
      setExternalProbes(probes);

      const configuredKinds = new Set<ExternalAgentKind>(
        currentAgents
          .filter((agent) => agent.override.enabled !== false)
          .map((agent) => agent.override.execution?.kind)
          .filter((kind): kind is ExternalAgentKind => Boolean(kind)),
      );
      const readyUnconfigured = probes
        .filter((entry) => entry.installed && entry.status === 'ready' && !configuredKinds.has(entry.kind))
        .map((entry) => entry.kind);

      if (!externalSelectionTouchedRef.current) {
        setSelectedExternalKinds(new Set(readyUnconfigured));
      }
      if (!projectDefaultTouchedRef.current) {
        const firstReady = probes.find((entry) => entry.installed && entry.status === 'ready')?.kind
          ?? [...configuredKinds][0];
        if (firstReady) setProjectDefaultRuntime(firstReady);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingExternalFast(false);
        setLoadingExternalFull(false);
        setRefreshingExternal(false);
      }
    }
  }, []);

  useEffect(() => {
    const store = useUnderstandingActivityStore.getState();
    if (store.deepRun?.status === 'running') {
      setDeepRun(store.deepRun);
      setUnderstandView('analyzing');
    } else if (store.deepRun?.status === 'completed' && store.deepRun.result) {
      setDeepRun(store.deepRun);
    }

    void refreshLocalSources([]);
    void refreshWorkCandidates();
    void loadConnectorInstances();
    void loadExternalRuntimes(false);
    void importRequest<{ sources: DetectedImportSource[] }>('/sources')
      .then((data) => {
        if (mountedRef.current) setImportSources(data.sources);
      })
      .catch(() => {});
    void fetchComposioConnectorCatalog({ page: 1, pageSize: 20, verification: 'verified' })
      .then((result) => {
        if (mountedRef.current) {
          setConnectors(mergeUnderstandingConnectors(ONBOARDING_CONNECTOR_FALLBACKS, result.connectors));
        }
      })
      .catch(() => {});
  }, [loadConnectorInstances, loadExternalRuntimes, refreshLocalSources, refreshWorkCandidates]);

  const picker = useDirectoryPicker({
    onPicked: (pickedPath) => {
      if (pickerPurpose === 'notes') {
        setCustomNoteDirs((prev) => {
          if (prev.includes(pickedPath)) return prev;
          const next = [...prev, pickedPath];
          setSelectedTier1((sel) => new Set(sel).add('local-markdown-notes'));
          void refreshLocalSources(next);
          return next;
        });
        return;
      }
      setCustomWorkFolders((prev) => (prev.includes(pickedPath) ? prev : [pickedPath, ...prev]));
      setSelectedFolderPaths((prev) => new Set(prev).add(pickedPath));
    },
  });

  const openFolderPicker = (purpose: 'notes' | 'project') => {
    setPickerPurpose(purpose);
    picker.pick();
  };

  const applyDeepRunState = useCallback((next: DeepUnderstandingRun) => {
    useUnderstandingActivityStore.getState().updateDeepRun(next);
    if (!mountedRef.current) return;
    setDeepRun(next);
    if (next.status === 'completed' && next.result) {
      const nextAbout: Record<string, { decision: ItemDecision; statement: string }> = {};
      for (const item of next.result.aboutYou) {
        nextAbout[item.id] = { decision: 'accepted', statement: item.statement };
      }
      const nextWriting: Record<string, { decision: ItemDecision; statement: string }> = {};
      for (const item of next.result.writingPreferences) {
        nextWriting[item.id] = { decision: 'accepted', statement: item.statement };
      }
      setAboutDecisions(nextAbout);
      setWritingDecisions(nextWriting);
      setUnderstandView((current) => (current === 'analyzing' ? 'reveal' : current));
    } else if (next.status === 'failed' || next.status === 'canceled') {
      setUnderstandError(next.errorMessage ?? (zh ? '分析未完成，可重试或跳过。' : 'Analysis did not finish. Retry or skip.'));
      setUnderstandView((current) => (current === 'analyzing' ? 'select' : current));
    }
  }, [zh]);

  useEffect(() => {
    if (!deepRun || deepRun.status !== 'running') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await fetchDeepUnderstandingRun(deepRun.id);
        if (!cancelled) applyDeepRunState(next);
      } catch {
        // Recover on next tick or realtime event.
      }
    };
    const interval = window.setInterval(() => void poll(), 1_200);
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ runId?: string; run?: DeepUnderstandingRun }>).detail;
      if (detail?.runId && detail.runId !== deepRun.id) return;
      if (detail?.run) applyDeepRunState(detail.run);
      else void poll();
    };
    const names = ['understanding-progress', 'understanding-completed', 'understanding-failed', 'understanding-canceled'];
    for (const name of names) window.addEventListener(name, onEvent);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      for (const name of names) window.removeEventListener(name, onEvent);
    };
  }, [applyDeepRunState, deepRun]);

  const runningProjectIdsKey = useMemo(
    () => createdProjects
      .filter((entry) => isProjectUnderstandingRunning(entry.understandingStatus))
      .map((entry) => entry.project.id)
      .join(','),
    [createdProjects],
  );

  const syncProjectUnderstandingStatus = useCallback(async (projectId: string) => {
    try {
      const state = await fetchProjectUnderstanding(projectId);
      if (!mountedRef.current) return;
      setCreatedProjects((prev) => prev.map((entry) => (
        entry.project.id === projectId
          ? { ...entry, understandingStatus: state.status, overview: state.overview }
          : entry
      )));
    } catch {
      // Retry on next event or poll tick.
    }
  }, []);

  useEffect(() => {
    if (!runningProjectIdsKey) return;
    const ids = runningProjectIdsKey.split(',').filter(Boolean);
    const idSet = new Set(ids);
    const pollAll = () => {
      for (const projectId of ids) void syncProjectUnderstandingStatus(projectId);
    };
    const onProjectUpdated = (event: Event) => {
      const projectId = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (projectId && idSet.has(projectId)) void syncProjectUnderstandingStatus(projectId);
    };
    window.addEventListener('project-updated', onProjectUpdated);
    const timer = window.setInterval(pollAll, 2_000);
    return () => {
      window.removeEventListener('project-updated', onProjectUpdated);
      window.clearInterval(timer);
    };
  }, [runningProjectIdsKey, syncProjectUnderstandingStatus]);

  const previewMap = useMemo(() => new Map(previews.map((item) => [item.sourceId, item])), [previews]);
  const detectedTier1 = useMemo(
    () => TIER1_ORDER.filter((id) => previewMap.get(id)?.detected || (id === 'local-markdown-notes' && customNoteDirs.length > 0)),
    [customNoteDirs.length, previewMap],
  );
  const instanceByConnectorId = useMemo(
    () => new Map(connectorInstances.map((instance) => [instance.connectorId, instance])),
    [connectorInstances],
  );

  const selectedLocalCount = selectedTier1.size + selectedTier2.size;
  const connectedRemoteCount = useMemo(
    () => connectors.filter((c) => isConnectorConnected(instanceByConnectorId.get(c.id))).length,
    [connectors, instanceByConnectorId],
  );

  const createdProjectPaths = useMemo(
    () => new Set(createdProjects.map((entry) => entry.project.workspaceRoot).filter((p): p is string => Boolean(p))),
    [createdProjects],
  );

  const allWorkFolders = useMemo(() => {
    const seen = new Set<string>();
    const items: Array<{ path: string; name: string; meta: string; isRepo: boolean; existingProject: boolean }> = [];
    for (const custom of customWorkFolders) {
      if (seen.has(custom)) continue;
      seen.add(custom);
      const parts = custom.replaceAll('\\', '/').split('/').filter(Boolean);
      items.push({
        path: custom,
        name: parts[parts.length - 1] ?? custom,
        meta: compactPath(custom),
        isRepo: false,
        existingProject: createdProjectPaths.has(custom),
      });
    }
    for (const candidate of workCandidates.slice(0, 6)) {
      if (seen.has(candidate.rootPath)) continue;
      seen.add(candidate.rootPath);
      const meta = candidate.branch
        ? `${candidate.branch}${candidate.changedFileCount > 0 ? (zh ? ` · ${candidate.changedFileCount} 处改动` : ` · ${candidate.changedFileCount} changes`) : ''}`
        : compactPath(candidate.rootPath);
      items.push({
        path: candidate.rootPath,
        name: candidate.displayName,
        meta,
        isRepo: candidate.projectKind === 'coding',
        existingProject: Boolean(candidate.projectId) || createdProjectPaths.has(candidate.rootPath),
      });
    }
    return items;
  }, [createdProjectPaths, customWorkFolders, workCandidates, zh]);

  const toggleTier1 = (sourceId: string) => {
    setSelectedTier1((prev) => {
      const next = new Set(prev);
      if (next.has(sourceId)) next.delete(sourceId);
      else next.add(sourceId);
      return next;
    });
  };

  const toggleTier2 = (sourceId: string) => {
    setSelectedTier2((prev) => {
      const next = new Set(prev);
      if (next.has(sourceId)) next.delete(sourceId);
      else next.add(sourceId);
      return next;
    });
  };

  const toggleWorkFolder = (folderPath: string) => {
    setSelectedFolderPaths((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const toggleExternalKind = (kind: ExternalAgentKind) => {
    externalSelectionTouchedRef.current = true;
    setSelectedExternalKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      if (!projectDefaultTouchedRef.current) {
        if (next.size > 0 && (projectDefaultRuntime === 'embedded' || !next.has(projectDefaultRuntime))) {
          const first = [...next][0];
          if (first) setProjectDefaultRuntime(first);
        } else if (next.size === 0) {
          const fallbackConfigured = existingAgents.find(
            (agent) => agent.override.enabled !== false && agent.override.execution?.kind,
          )?.override.execution?.kind;
          setProjectDefaultRuntime(fallbackConfigured ?? 'embedded');
        }
      }
      return next;
    });
  };

  const handleExternalRuntimeSignedIn = useCallback((kind: ExternalAgentKind, probe?: ExternalRuntimeProbeResult) => {
    if (probe) {
      setExternalProbes((prev) => {
        const rest = prev.filter((entry) => entry.kind !== kind);
        return [...rest, probe];
      });
    } else {
      void loadExternalRuntimes(true);
    }
    const alreadyConfigured = existingAgents.some(
      (agent) => agent.override.enabled !== false && agent.override.execution?.kind === kind,
    );
    if (!alreadyConfigured) {
      setSelectedExternalKinds((prev) => new Set(prev).add(kind));
      if (!projectDefaultTouchedRef.current && projectDefaultRuntime === 'embedded') {
        setProjectDefaultRuntime(kind);
      }
    }
  }, [existingAgents, loadExternalRuntimes, projectDefaultRuntime]);

  const leaveToApp = useCallback((destination?: { projectId?: string; prompt?: string }) => {
    markDesktopHabitAnchorPending();
    if (destination?.projectId) {
      onNavigateAway?.();
      if (!onNavigateAway) onRequestClose?.();
      navigate(newChatHrefForProject(destination.projectId));
      return;
    }
    if (destination?.prompt?.trim()) {
      const href = newChatAutoSendHref(destination.prompt.trim());
      if (href) {
        onNavigateAway?.();
        if (!onNavigateAway) onRequestClose?.();
        navigate(href);
        return;
      }
    }
    onRequestClose?.();
    if (!onRequestClose) navigate('/chat');
  }, [navigate, onNavigateAway, onRequestClose]);

  const toggleQuickGoal = (goal: string) => {
    setQuickGoals((prev) => (prev.includes(goal) ? prev.filter((item) => item !== goal) : [...prev, goal]));
  };

  const persistQuickProfileIfSelected = useCallback(async () => {
    if (!quickRole && quickGoals.length === 0) return;
    await bootstrapUserModel({
      profile: {
        ...(quickRole ? { role: quickRole } : {}),
        locale: zh ? 'zh-CN' : 'en-US',
        timezone: detectBrowserTimezone(),
      },
      goals: quickGoals,
    }).catch(() => {});
  }, [quickGoals, quickRole, zh]);

  const launchStep1Understanding = useCallback(async () => {
    if (understandLaunching) return;
    await persistQuickProfileIfSelected();
    if (selectedLocalCount === 0) {
      setStep('projects');
      return;
    }
    setUnderstandLaunching(true);
    setUnderstandError(null);
    setUnderstandView('analyzing');

    try {
      const precollectedItems: ElectronUnderstandingSourceItem[] = [];
      const sourceCheckpoints: Record<string, { fingerprint: string; collectedAt: number }> = {};

      const tier2List = [...selectedTier2];
      if (tier2List.length > 0 && window.electronAPI?.understandingSources?.collect) {
        const results = await window.electronAPI.understandingSources.collect(tier2List);
        for (const result of results) {
          if (result.status === 'completed') {
            precollectedItems.push(...result.items);
            if (result.checkpoint) sourceCheckpoints[result.sourceId] = result.checkpoint;
          }
        }
      }

      const tier1List = [...selectedTier1];
      if (tier1List.length === 0 && precollectedItems.length === 0) {
        if (mountedRef.current) {
          setUnderstandView('select');
          setStep('projects');
        }
        return;
      }

      const policy = processingTarget?.remoteModel === false ? 'local_only' : 'remote_allowed';
      const run = await startDeepUnderstandingRun({
        selectedTier1Sources: tier1List,
        customNoteDirectories: customNoteDirs,
        precollectedItems,
        sourceCheckpoints,
        processingPolicy: policy,
      });
      applyDeepRunState(run);
    } catch (cause) {
      if (mountedRef.current) {
        setUnderstandError(cause instanceof Error ? cause.message : String(cause));
        setUnderstandView('select');
      }
    } finally {
      if (mountedRef.current) setUnderstandLaunching(false);
    }
  }, [applyDeepRunState, customNoteDirs, processingTarget?.remoteModel, selectedLocalCount, selectedTier1, selectedTier2, understandLaunching]);

  const commitStep1Confirmation = useCallback(async (nextAction: 'projects' | 'finish' | WorkUnderstandingThread) => {
    if (!deepRun || !deepRun.result || understandConfirming) return;
    setUnderstandConfirming(true);
    setUnderstandError(null);
    const completingFlow = nextAction !== 'projects';
    try {
      await confirmDeepUnderstandingRun(deepRun.id, {
        aboutYou: deepRun.result.aboutYou.map((item) => {
          const state = aboutDecisions[item.id] ?? { decision: 'accepted', statement: item.statement };
          return {
            id: item.id,
            assertionId: item.assertionId,
            decision: state.decision,
            ...(state.decision === 'edited' ? { statement: state.statement } : {}),
          };
        }),
        writingPreferences: deepRun.result.writingPreferences.map((pref) => {
          const state = writingDecisions[pref.id] ?? { decision: 'accepted', statement: pref.statement };
          return {
            id: pref.id,
            assertionId: pref.assertionId,
            dimension: pref.dimension,
            decision: state.decision,
            statement: state.statement,
            sourceIds: pref.sourceIds,
          };
        }),
        customWritingRules: customRules,
        calibrationAnswers: deepRun.result.calibrationQuestions.flatMap((q) => {
          const answer = calibrationAnswers[q.id]?.trim();
          return answer ? [{ question: q.question, answer }] : [];
        }),
        ...(typeof nextAction === 'object' ? { selectedThreadId: nextAction.id } : {}),
        markOnboardingCompleted: completingFlow,
      });
      setDeepConfirmed(true);
      if (nextAction === 'projects') {
        setStep('projects');
      } else if (nextAction === 'finish') {
        leaveToApp();
      } else {
        const prompt = zh
          ? `围绕「${nextAction.title}」继续推进：${nextAction.recommendedFirstStep ?? nextAction.summary}`
          : `Continue on "${nextAction.title}": ${nextAction.recommendedFirstStep ?? nextAction.summary}`;
        leaveToApp({ prompt });
      }
    } catch (cause) {
      setUnderstandError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUnderstandConfirming(false);
    }
  }, [aboutDecisions, calibrationAnswers, customRules, deepRun, leaveToApp, understandConfirming, writingDecisions, zh]);

  const launchProjectCreation = useCallback(async () => {
    const paths = [...selectedFolderPaths];
    const externalKinds = [...selectedExternalKinds];
    if ((paths.length === 0 && externalKinds.length === 0) || projectsCreating) return;
    setProjectsCreating(true);
    setProjectError(null);
    try {
      const failures: string[] = [];
      const agentIdByKind = new Map<ExternalAgentKind, string>();
      for (const agent of existingAgents) {
        const kind = agent.override.execution?.kind;
        if (kind && agent.override.enabled !== false && !agentIdByKind.has(kind)) {
          agentIdByKind.set(kind, agent.id);
        }
      }

      const newlyConnected: Array<{ kind: ExternalAgentKind; agentId: string }> = [];
      if (externalKinds.length > 0) {
        try {
          const setupPayload = await quickSetupExternalAgentRuntimes(
            externalKinds.map((kind) => ({
              kind,
              permissionMode: externalPermissionMode,
              contextAccess: externalContextAccess,
            })),
          );
          if (!mountedRef.current) return;
          setExistingAgents(setupPayload.agents.agents);
          for (const item of setupPayload.results) {
            if (item.status === 'ok' && item.agentId) {
              agentIdByKind.set(item.kind, item.agentId);
              newlyConnected.push({ kind: item.kind, agentId: item.agentId });
            } else if (item.error) {
              failures.push(item.error);
            }
          }
          if (newlyConnected.length > 0) {
            setConnectedExternalKinds((prev) => {
              const byKind = new Map(prev.map((entry) => [entry.kind, entry]));
              for (const entry of newlyConnected) byKind.set(entry.kind, entry);
              return [...byKind.values()];
            });
            setSelectedExternalKinds((prev) => {
              const next = new Set(prev);
              for (const entry of newlyConnected) next.delete(entry.kind);
              return next;
            });
          }
        } catch (cause) {
          failures.push(cause instanceof Error ? cause.message : String(cause));
        }
      }

      const resolvedProjectDefaultAgentId =
        projectDefaultRuntime !== 'embedded'
          ? agentIdByKind.get(projectDefaultRuntime)
          : undefined;

      const succeeded: CreatedOnboardingProject[] = [];
      if (paths.length > 0) {
        const settled = await Promise.allSettled(
          paths.map(async (workspacePath) => {
            const resolved = await resolveWorkspaceProject({
              workspacePath,
              autoCreate: true,
              ...(resolvedProjectDefaultAgentId ? { defaultAgentId: resolvedProjectDefaultAgentId } : {}),
            });
            if (!resolved.project) {
              throw new Error(zh
                ? `目录不可作为项目根目录：${compactPath(workspacePath)}`
                : `Folder cannot be used as a project root: ${compactPath(workspacePath)}`);
            }
            const project = resolved.project;
            window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
            let understandingStatus: ProjectUnderstanding['status'] = 'queued';
            try {
              const started = await startProjectUnderstanding(project.id);
              understandingStatus = started.status;
            } catch {
              understandingStatus = 'failed';
            }
            return {
              project,
              created: resolved.created !== false,
              understandingStatus,
              overview: null,
            } satisfies CreatedOnboardingProject;
          }),
        );
        if (!mountedRef.current) return;

        for (const result of settled) {
          if (result.status === 'fulfilled') succeeded.push(result.value);
          else failures.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
        }
      }

      if (syncExternalConfigs && newlyConnected.length > 0) {
        const matchingSources = newlyConnected
          .map((entry) => EXTERNAL_KIND_TO_IMPORT_SOURCE[entry.kind])
          .filter((sourceId) => importSources.some((src) => src.id === sourceId && src.detected && !src.lastImport));
        if (matchingSources.length > 0) {
          void importSafeAiToolConfigs(matchingSources).then((summary) => {
            if (mountedRef.current && summary.importedCount > 0) {
              setExternalSyncSummary(summary);
            }
          });
        }
      }

      if (failures.length > 0) {
        setProjectError(failures.join(' · '));
      }

      if (succeeded.length > 0) {
        setCreatedProjects((prev) => {
          const byId = new Map(prev.map((entry) => [entry.project.id, entry]));
          for (const entry of succeeded) byId.set(entry.project.id, entry);
          return [...byId.values()];
        });
      }

      if (succeeded.length > 0 || newlyConnected.length > 0) {
        setProjectView('created');
      }
    } finally {
      if (mountedRef.current) setProjectsCreating(false);
    }
  }, [
    existingAgents,
    externalContextAccess,
    externalPermissionMode,
    importSources,
    projectDefaultRuntime,
    projectsCreating,
    selectedExternalKinds,
    selectedFolderPaths,
    syncExternalConfigs,
    zh,
  ]);

  const retryProjectUnderstanding = useCallback(async (projectId: string) => {
    setCreatedProjects((prev) => prev.map((entry) => (
      entry.project.id === projectId ? { ...entry, understandingStatus: 'queued' } : entry
    )));
    try {
      const started = await startProjectUnderstanding(projectId);
      if (!mountedRef.current) return;
      setCreatedProjects((prev) => prev.map((entry) => (
        entry.project.id === projectId ? { ...entry, understandingStatus: started.status } : entry
      )));
    } catch {
      if (!mountedRef.current) return;
      setCreatedProjects((prev) => prev.map((entry) => (
        entry.project.id === projectId ? { ...entry, understandingStatus: 'failed' } : entry
      )));
    }
  }, []);

  const handleSkipToChat = useCallback(async () => {
    await dismissWorkDiscoveryOnboarding().catch(() => {});
    leaveToApp();
  }, [leaveToApp]);

  const handleOpenProjectChat = useCallback((projectId: string) => {
    void dismissWorkDiscoveryOnboarding().catch(() => {});
    leaveToApp({ projectId });
  }, [leaveToApp]);

  const startToolImportScan = useCallback(async (nextSource: ImportSource) => {
    importScanAbortRef.current?.abort();
    const abort = new AbortController();
    importScanAbortRef.current = abort;
    setImportSource(nextSource);
    setImportOpen(true);
    setImportInventory(undefined);
    setImportSelected(new Set());
    setImportPending(undefined);
    setImportError('');
    try {
      const next = await importRequest<ImportInventory>(`/sources/${nextSource}/scan`, {}, abort.signal);
      if (abort.signal.aborted || !mountedRef.current) return;
      setImportInventory(next);
      const readyProjects = next.candidates.filter((item) => item.kind === 'project' && item.status === 'ready');
      const suggestedTopLevel = next.candidates.filter((item) => !item.parentId && item.suggested);
      let initial = toggleItems(next, new Set<string>(), readyProjects, true);
      if (initial.size === 0 && suggestedTopLevel.length > 0) {
        initial = toggleItems(next, initial, suggestedTopLevel, true);
      }
      setImportSelected(initial);
    } catch (cause) {
      if (!abort.signal.aborted && mountedRef.current) {
        setImportError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  }, []);

  const submitToolImport = useCallback(async () => {
    if (!importInventory || importSelected.size === 0 || importBusy) return;
    setImportBusy(true);
    setImportError('');
    const selection: ImportSelection = importPending ?? {
      inventoryId: importInventory.id,
      candidateIds: [...importSelected],
      requestId: crypto.randomUUID(),
    };
    setImportPending(selection);
    try {
      const result = await importRequest<ProductImportResult>('/runs', selection);
      if (!mountedRef.current) return;
      setImportSources((prev) => prev.map((item) => (
        item.id === result.source ? { ...item, lastImport: result } : item
      )));
      setImportPending(undefined);
      setImportOpen(false);
      void refreshWorkCandidates();

      const projectRunItems = result.items.filter(
        (item): item is ProductImportResult['items'][number] & { targetId: string } =>
          item.kind === 'project'
          && typeof item.targetId === 'string'
          && item.targetId.length > 0
          && (item.status === 'imported' || item.status === 'existing'),
      );
      if (projectRunItems.length > 0) {
        const resolvedEntries = await Promise.all(
          projectRunItems.map(async (item): Promise<CreatedOnboardingProject | null> => {
            const project = await fetchProject(item.targetId).catch(() => null);
            if (!project) return null;
            window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
            let understandingStatus: ProjectUnderstanding['status'] = 'queued';
            try {
              const started = await startProjectUnderstanding(project.id);
              understandingStatus = started.status;
            } catch {
              understandingStatus = 'failed';
            }
            return {
              project,
              created: item.status === 'imported',
              understandingStatus,
              overview: null,
            };
          }),
        );
        const importedEntries = resolvedEntries.filter((entry): entry is CreatedOnboardingProject => entry !== null);
        if (mountedRef.current && importedEntries.length > 0) {
          setCreatedProjects((prev) => {
            const byId = new Map(prev.map((entry) => [entry.project.id, entry]));
            for (const entry of importedEntries) byId.set(entry.project.id, entry);
            return [...byId.values()];
          });
          setProjectView('created');
        }
      }
    } catch (cause) {
      if (!mountedRef.current) return;
      setImportError(cause instanceof Error ? cause.message : String(cause));
      const code = (cause as { body?: { code?: string } }).body?.code;
      if (code && ['invalid_input', 'inventory_stale', 'invalid_selection', 'missing_parent', 'not_found', 'conflict'].includes(code)) {
        setImportPending(undefined);
      }
    } finally {
      if (mountedRef.current) setImportBusy(false);
    }
  }, [importBusy, importInventory, importPending, importSelected, refreshWorkCandidates]);

  const convergenceSignals: UnderstandingSignal[] = useMemo(() => {
    const sourceList = deepRun?.selectedSources ?? [...selectedTier1, ...selectedTier2];
    const progressById = new Map((deepRun?.sourceStatuses ?? []).map((entry) => [entry.sourceId, entry]));
    return sourceList.map((sourceId) => {
      const meta = SOURCE_META[sourceId];
      const progress = progressById.get(sourceId);
      return {
        id: sourceId,
        label: sourceLabel(sourceId, zh),
        kind: meta?.signalKind ?? 'data',
        meta: progress?.itemCount ? `${progress.itemCount}` : undefined,
      };
    });
  }, [deepRun, selectedTier1, selectedTier2, zh]);

  const reveal = deepRun?.result;
  const understandRunning = understandLaunching || deepRun?.status === 'running';
  const understandReady = !deepConfirmed && deepRun?.status === 'completed' && Boolean(deepRun.result);
  const anyProjectUnderstandingRunning = createdProjects.some((entry) => isProjectUnderstandingRunning(entry.understandingStatus));
  const allProjectsUnderstood = createdProjects.length > 0 && !anyProjectUnderstandingRunning
    && createdProjects.every((entry) => entry.understandingStatus === 'completed');
  const activeError = step === 'understand' ? understandError : projectError;
  const clearActiveError = () => {
    if (step === 'understand') setUnderstandError(null);
    else setProjectError(null);
  };

  const stageKey = `${step}:${step === 'understand' ? understandView : projectView}`;
  const installedExternalImportSourceIds = useMemo(() => {
    const ids = new Set<ImportSource>();
    for (const entry of externalFast) {
      if (entry.installed) ids.add(EXTERNAL_KIND_TO_IMPORT_SOURCE[entry.kind]);
    }
    for (const entry of externalProbes) {
      if (entry.installed) ids.add(EXTERNAL_KIND_TO_IMPORT_SOURCE[entry.kind]);
    }
    return ids;
  }, [externalFast, externalProbes]);
  const detectedImportSources = importSources.filter(
    (item) => (item.detected || item.lastImport) && !installedExternalImportSourceIds.has(item.id),
  );
  const agentKindById = useMemo(() => {
    const map = new Map<string, ExternalAgentKind>();
    for (const agent of existingAgents) {
      const kind = agent.override.execution?.kind;
      if (kind) map.set(agent.id, kind);
    }
    for (const connected of connectedExternalKinds) {
      map.set(connected.agentId, connected.kind);
    }
    return map;
  }, [connectedExternalKinds, existingAgents]);

  return (
    <div className="xopc-onboarding-experience flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-base text-fg">
      {!embedded ? (
        <OnboardingStepHeader
          step={step}
          zh={zh}
          language={language}
          understandRunning={understandRunning}
          understandReady={understandReady}
          deepConfirmed={deepConfirmed}
          anyProjectUnderstandingRunning={anyProjectUnderstandingRunning}
          allProjectsUnderstood={allProjectsUnderstood}
          onStepChange={setStep}
          onLanguageChange={setLanguage}
        />
      ) : null}

      <main className="xopc-onboarding-scroll min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
        <div key={stageKey} className="xopc-apple-stage mx-auto flex w-full max-w-[34rem] flex-col">
          {activeError ? (
            <div role="alert" className="mb-5 flex items-center justify-between gap-2 rounded-xl border border-danger/25 bg-danger-soft/70 px-3.5 py-2.5 text-xs text-danger">
              <span>{activeError}</span>
              <button type="button" onClick={clearActiveError} aria-label={zh ? '关闭提示' : 'Dismiss'}>
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          {step === 'understand' && understandView === 'select' ? (
            <OnboardingAboutSourcesStep
              zh={zh}
              loadingLocalSources={loadingLocalSources}
              detectedTier1={detectedTier1}
              previewMap={previewMap}
              selectedTier1={selectedTier1}
              hostPlatform={hostPlatform}
              customNoteDirs={customNoteDirs}
              tier2Sources={tier2Sources}
              selectedTier2={selectedTier2}
              connectors={connectors}
              instanceByConnectorId={instanceByConnectorId}
              connectedRemoteCount={connectedRemoteCount}
              sessionConnectedCount={sessionConnectedIds.size}
              quickRole={quickRole}
              quickGoals={quickGoals}
              onSelectQuickRole={setQuickRole}
              onToggleQuickGoal={toggleQuickGoal}
              onOpenNotesFolderPicker={() => openFolderPicker('notes')}
              onToggleTier1={toggleTier1}
              onToggleTier2={toggleTier2}
              onRemoveCustomNoteDir={(dir) => {
                const next = customNoteDirs.filter((item) => item !== dir);
                setCustomNoteDirs(next);
                void refreshLocalSources(next);
              }}
              onOpenInstallConnector={setInstallDraft}
            />
          ) : null}

          {step === 'understand' && understandView === 'analyzing' ? (
            <OnboardingAboutAnalyzingStep
              zh={zh}
              phase={deepRun?.phase ?? 'collecting'}
              signals={convergenceSignals}
            />
          ) : null}

          {step === 'understand' && understandView === 'reveal' && reveal ? (
            <OnboardingAboutRevealStep
              zh={zh}
              reveal={reveal}
              aboutDecisions={aboutDecisions}
              writingDecisions={writingDecisions}
              customRules={customRules}
              calibrationAnswers={calibrationAnswers}
              understandConfirming={understandConfirming}
              setAboutDecisions={setAboutDecisions}
              setWritingDecisions={setWritingDecisions}
              setCustomRules={setCustomRules}
              setCalibrationAnswers={setCalibrationAnswers}
              onSelectThread={(thread) => void commitStep1Confirmation(thread)}
            />
          ) : null}

          {step === 'projects' ? (
            <OnboardingProjectsStep
              zh={zh}
              projectView={projectView}
              understandRunning={understandRunning}
              understandReady={understandReady}
              loadingExternalFast={loadingExternalFast}
              loadingExternalFull={loadingExternalFull}
              refreshingExternal={refreshingExternal}
              externalFast={externalFast}
              externalProbes={externalProbes}
              existingAgents={existingAgents}
              selectedExternalKinds={selectedExternalKinds}
              externalPermissionMode={externalPermissionMode}
              externalContextAccess={externalContextAccess}
              syncExternalConfigs={syncExternalConfigs}
              importSources={importSources}
              detectedImportSources={detectedImportSources}
              importBusy={importBusy}
              loadingWorkFolders={loadingWorkFolders}
              allWorkFolders={allWorkFolders}
              selectedFolderPaths={selectedFolderPaths}
              projectDefaultRuntime={projectDefaultRuntime}
              projectsCreating={projectsCreating}
              createdProjects={createdProjects}
              connectedExternalKinds={connectedExternalKinds}
              externalSyncSummary={externalSyncSummary}
              anyProjectUnderstandingRunning={anyProjectUnderstandingRunning}
              allProjectsUnderstood={allProjectsUnderstood}
              agentKindById={agentKindById}
              onOpenRevealFromPill={() => {
                setStep('understand');
                setUnderstandView('reveal');
              }}
              onToggleExternalKind={toggleExternalKind}
              onRefreshExternalRuntimes={() => void loadExternalRuntimes(true)}
              onExternalRuntimeSignedIn={handleExternalRuntimeSignedIn}
              onPermissionModeChange={setExternalPermissionMode}
              onContextAccessChange={setExternalContextAccess}
              onSyncConfigsChange={setSyncExternalConfigs}
              onProjectDefaultRuntimeChange={(value) => {
                projectDefaultTouchedRef.current = true;
                setProjectDefaultRuntime(value);
              }}
              onStartToolImportScan={(source) => void startToolImportScan(source)}
              onOpenProjectFolderPicker={() => openFolderPicker('project')}
              onToggleWorkFolder={toggleWorkFolder}
              onRetryProjectUnderstanding={(projectId) => void retryProjectUnderstanding(projectId)}
              onOpenProjectChat={handleOpenProjectChat}
            />
          ) : null}
        </div>
      </main>

      <OnboardingStepFooter
        zh={zh}
        step={step}
        understandView={understandView}
        projectView={projectView}
        processingTarget={processingTarget}
        understandLaunching={understandLaunching}
        understandConfirming={understandConfirming}
        selectedLocalCount={selectedLocalCount > 0 ? selectedLocalCount : (quickRole || quickGoals.length > 0 ? 1 : 0)}
        selectedFolderCount={selectedFolderPaths.size}
        selectedExternalCount={selectedExternalKinds.size}
        projectsCreating={projectsCreating}
        createdProjects={createdProjects}
        connectedExternalCount={connectedExternalKinds.length}
        onSkipToProjects={() => setStep('projects')}
        onStartLearning={() => void launchStep1Understanding()}
        onCancelAnalyzing={() => {
          if (deepRun?.id) void cancelDeepUnderstandingRun(deepRun.id).catch(() => {});
          setUnderstandView('select');
        }}
        onConfirmFinish={() => void commitStep1Confirmation('finish')}
        onConfirmGoProjects={() => void commitStep1Confirmation('projects')}
        onBackToUnderstand={() => setStep('understand')}
        onSkipToChat={() => void handleSkipToChat()}
        onLaunchProjectCreation={() => void launchProjectCreation()}
        onAddMoreProjects={() => setProjectView('select')}
        onOpenProjectChat={handleOpenProjectChat}
      />

      <WorkingDirectoryPickerModal
        open={picker.modalOpen}
        onOpenChange={picker.setModalOpen}
        onConfirm={picker.confirmPick}
        wd={wdMessages}
        nested
      />

      {installDraft ? (
        <InstallConnectorDialog
          draft={installDraft}
          onChange={setInstallDraft}
          onClose={() => setInstallDraft(null)}
          t={connectorCopy}
          onInstalled={async (instance) => {
            setSessionConnectedIds((prev) => new Set(prev).add(instance.connectorId));
            await loadConnectorInstances();
            setInstallDraft(null);
          }}
        />
      ) : null}

      <ImportSelectionDialog
        open={importOpen}
        sourceName={importSources.find((item) => item.id === importSource)?.name ?? ''}
        inventory={importInventory}
        selected={importSelected}
        onSelected={setImportSelected}
        busy={importBusy}
        locked={importBusy}
        error={importError}
        defaultProjectsOpen
        nested
        onClose={() => {
          importScanAbortRef.current?.abort();
          setImportOpen(false);
        }}
        onRefresh={() => {
          if (importSource) void startToolImportScan(importSource);
        }}
        onSubmit={() => void submitToolImport()}
      />
    </div>
  );
}
