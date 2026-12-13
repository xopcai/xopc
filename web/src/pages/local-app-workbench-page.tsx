import * as Dialog from '@radix-ui/react-dialog';
import { LocalAppResourceScopesSchema, type LocalAppPreviewMode, type LocalAppResourceScopes } from '@xopcai/gateway-contract';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  CircleCheck,
  ExternalLink,
  FolderKanban,
  History,
  Loader2,
  MessageSquareCode,
  Monitor,
  MousePointerClick,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Wand2,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { ResourceUnavailable } from '@/components/ui/resource-unavailable';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatPage } from '@/features/chat/chat-page';
import { PageContextCaptureButton } from '@/features/chat/context/page-context-capture-button';
import { LocalAppResourceFields } from '@/features/extensions/local-app-resource-fields';
import {
  AcceptanceScenarioList,
  type LocalAppAcceptanceScenarioSummary,
} from '@/features/local-apps/acceptance-scenario-list';
import {
  deleteLocalAppDraft,
  getLocalApp,
  getLocalAppFixGuidance,
  installLocalApp,
  recordLocalAppAcceptance,
  resolveLocalAppDevelopmentConversation,
  rollbackLocalApp,
  setLocalAppEnabled,
  uninstallLocalApp,
  updateLocalApp,
  validateLocalApp,
  type LocalAppAcceptanceRun,
  type LocalAppDetail,
  type LocalAppDiagnostic,
  type LocalAppValidationResult,
} from '@/features/local-apps/api';
import { formatPermissionLabel } from '@/features/local-apps/app-templates';
import { localAppConversationUrl } from '@/features/local-apps/conversation';
import { LocalAppAccessPanel } from '@/features/local-apps/local-app-access-panel';
import {
  LocalAppPreviewFrame,
  type LocalAppPickedElement,
} from '@/features/local-apps/local-app-preview-frame';
import { localAppOpenRoute } from '@/features/local-apps/open-route';
import {
  formatLocalAppRuntimeIssue,
  getLocalAppAcceptanceFailures,
  parseLocalAppRuntimeMessage,
  type LocalAppAcceptanceResult,
  type LocalAppCriteriaScenarioResult,
  type LocalAppRuntimeIssue,
} from '@/features/local-apps/runtime-health';
import { SpaceRecordsInspector } from '@/features/local-apps/space-records-inspector';
import { SpaceSchedulePinPanel } from '@/features/local-apps/space-schedule-pin-panel';
import { SpaceWiringPanel } from '@/features/local-apps/space-wiring-panel';
import { formatShortMonthDateTime } from '@/lib/date-formatters';
import type { LocalAppStudioNavigationState } from '@/pages/local-apps-page';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

function formatReleaseDate(timestamp: number, language: string): string {
  return formatShortMonthDateTime(timestamp, language);
}

function acceptanceRunMatches(
  run: LocalAppAcceptanceRun,
  sourceHash: string | null,
  result: LocalAppAcceptanceResult | null,
): boolean {
  return Boolean(
    sourceHash
      && result
      && run.sourceHash === sourceHash
      && run.status === result.status
      && run.interactiveCount === result.interactiveCount
      && JSON.stringify(run.checks) === JSON.stringify(result.checks),
  );
}

export function LocalAppWorkbenchPage() {
  const { appId } = useParams<{ appId: string }>();
  const isNew = appId === 'new';
  const { pathname, state: routeState } = useLocation();
  const navigate = useNavigate();
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const language = useLocaleStore((state) => state.language);
  const gatewayUrl = useGatewayStore((state) => state.baseUrl);
  const namespace = useGatewayStore((state) => state.conversationId);
  const previewIdentity = JSON.stringify([appId, gatewayUrl, namespace]);
  const { mutate } = useSWRConfig();
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);

  const { data: app, isLoading, error, mutate: mutateApp } = useSWR(
    !isNew && appId ? ['local-app', appId] : null,
    () => getLocalApp(appId!),
  );
  const {
    data: validation,
    isLoading: validationLoading,
    mutate: mutateValidation,
  } = useSWR(!isNew && appId ? ['local-app-validation', appId] : null, () => validateLocalApp(appId!));

  const [devConversationId, setDevConversationId] = useState<string | null>(null);
  const [devConversationError, setDevConversationError] = useState<string | null>(null);
  const [agentRunning, setAgentRunning] = useState(false);
  const [draftSeed, setDraftSeed] = useState<{ id: number; text: string } | null>(null);
  const [autoSendSeed, setAutoSendSeed] = useState<{ id: number; text: string } | null>(null);
  const [attachmentHandoffId, setAttachmentHandoffId] = useState<string | undefined>(undefined);
  const seedCounterRef = useRef(0);
  const consumedNavStateRef = useRef(false);
  const initialBuildSessionRef = useRef(false);
  const autoHealHashRef = useRef<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [justPublished, setJustPublished] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [deleteDraftOpen, setDeleteDraftOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1280 : true));
  const [inspectorTab, setInspectorTab] = useState<'status' | 'records' | 'wiring' | 'layout'>('status');

  const [previewKey, setPreviewKey] = useState(0);
  const [previewMode, setPreviewMode] = useState<LocalAppPreviewMode>('sample');
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [pickedElement, setPickedElement] = useState<LocalAppPickedElement | null>(null);
  const [annotationNote, setAnnotationNote] = useState('');

  const [readonlyReview, setReadonlyReview] = useState(false);
  const [readonlyReviewHash, setReadonlyReviewHash] = useState('');
  const [readonlySourceHash, setReadonlySourceHash] = useState('');
  const [readonlyIdentity, setReadonlyIdentity] = useState('');
  const [readonlyReviewIdentity, setReadonlyReviewIdentity] = useState('');
  const [readonlyRunKey, setReadonlyRunKey] = useState(0);
  const [readonlyScopes, setReadonlyScopes] = useState<LocalAppResourceScopes>(() => LocalAppResourceScopesSchema.parse({}));
  const [previewScopes, setPreviewScopes] = useState<LocalAppResourceScopes | undefined>();

  const effectivePreviewMode = previewMode === 'readonly' && (readonlySourceHash !== validation?.sourceHash || readonlyIdentity !== previewIdentity) ? 'sample' : previewMode;
  const effectivePreviewScopes = effectivePreviewMode === 'readonly' ? previewScopes : undefined;
  const visiblePreviewKey = effectivePreviewMode === 'readonly' ? readonlyRunKey : previewKey;

  useEffect(() => {
    setReadonlyScopes(LocalAppResourceScopesSchema.parse({}));
    setReadonlyReview(false);
    setReadonlyReviewHash('');
  }, [previewIdentity]);

  useEffect(() => {
    if (previewMode === 'readonly' && effectivePreviewMode !== 'readonly') {
      setPreviewMode('sample');
      setPreviewScopes(undefined);
      setReadonlySourceHash('');
      setReadonlyIdentity('');
    }
  }, [previewMode, effectivePreviewMode]);

  const [checkingDraft, setCheckingDraft] = useState(false);
  const [runtimeHealth, setRuntimeHealth] = useState<'booting' | 'healthy' | 'failed' | 'timeout'>('booting');
  const [runtimeIssue, setRuntimeIssue] = useState<LocalAppRuntimeIssue | null>(null);
  const [baseAcceptanceResult, setBaseAcceptanceResult] = useState<LocalAppAcceptanceResult | null>(null);
  const [criteriaResults, setCriteriaResults] = useState<Record<string, LocalAppCriteriaScenarioResult>>({});
  const [criteriaRunTarget, setCriteriaRunTarget] = useState<'all' | string>('all');
  const [criteriaScenarioIndex, setCriteriaScenarioIndex] = useState(0);
  const [criteriaRunKey, setCriteriaRunKey] = useState(0);
  const [criteriaRunningTarget, setCriteriaRunningTarget] = useState<'all' | string | null>(null);
  const [acceptanceSourceHash, setAcceptanceSourceHash] = useState<string | null>(null);
  const [acceptanceHistory, setAcceptanceHistory] = useState<LocalAppAcceptanceRun[]>([]);
  const [savingAcceptance, setSavingAcceptance] = useState(false);

  const coderConversationIdsRef = useRef(new Set<string>());
  const validationTimerRef = useRef<number | null>(null);
  const previewMessageRef = useRef<((value: unknown) => void) | null>(null);
  const criteriaMessageRef = useRef<((value: unknown) => void) | null>(null);
  const previewSourceHashRef = useRef<string | null>(null);
  const acceptancePersistKeyRef = useRef('');

  const pushChatInstruction = useCallback((text: string, autoSend = true) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    seedCounterRef.current += 1;
    if (autoSend) {
      setAutoSendSeed({ id: seedCounterRef.current, text: trimmed });
    } else {
      setDraftSeed({ id: seedCounterRef.current, text: trimmed });
    }
  }, []);

  // Resolve embedded development conversation immediately on app load
  useEffect(() => {
    if (!app) {
      setDevConversationId(null);
      return;
    }
    let active = true;
    setDevConversationError(null);
    if (app.developmentConversationId) {
      setDevConversationId(app.developmentConversationId);
      coderConversationIdsRef.current.add(app.developmentConversationId);
      return;
    }
    void resolveLocalAppDevelopmentConversation(app.id)
      .then((cid) => {
        if (!active) return;
        setDevConversationId(cid);
        coderConversationIdsRef.current.add(cid);
      })
      .catch((cause) => {
        if (active) setDevConversationError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { active = false; };
  }, [app]);

  // Consume initial prompt / reference screenshot passed from /local-apps hub
  useEffect(() => {
    if (!devConversationId || consumedNavStateRef.current) return;
    const navState = routeState as LocalAppStudioNavigationState | null;
    if (!navState?.initialBuildPrompt) return;
    consumedNavStateRef.current = true;
    initialBuildSessionRef.current = true;
    if (navState.attachmentHandoffId) {
      setAttachmentHandoffId(navState.attachmentHandoffId);
      pushChatInstruction(navState.initialBuildPrompt, false);
    } else {
      pushChatInstruction(navState.initialBuildPrompt, true);
    }
    navigate(pathname, { replace: true, state: null });
  }, [devConversationId, pathname, routeState, navigate, pushChatInstruction]);

  useEffect(() => {
    consumedNavStateRef.current = false;
    initialBuildSessionRef.current = false;
    autoHealHashRef.current = null;
    setPickedElement(null);
    setAnnotationNote('');
    setAnnotateMode(false);
    setJustPublished(false);
  }, [appId]);

  const acceptanceScenarios = useMemo(() => validation?.acceptanceScenarios ?? [], [validation?.sourceHash]);
  const criteriaResult = useMemo(() => {
    if (!acceptanceScenarios.length) return null;
    const scenarios = acceptanceScenarios
      .map((scenario) => criteriaResults[scenario.id])
      .filter((result): result is LocalAppCriteriaScenarioResult => Boolean(result));
    if (scenarios.length !== acceptanceScenarios.length) return null;
    return {
      status: scenarios.some((scenario) => scenario.status === 'failed') ? ('failed' as const) : ('passed' as const),
      scenarioCount: acceptanceScenarios.length,
      scenarios,
    };
  }, [acceptanceScenarios, criteriaResults]);

  const acceptanceResult = useMemo<LocalAppAcceptanceResult | null>(() => {
    if (!baseAcceptanceResult) return null;
    if (!validation?.acceptanceScenarioCount) return baseAcceptanceResult;
    if (!criteriaResult) return null;
    const failedScenario = criteriaResult.scenarios.find((scenario) => scenario.status === 'failed');
    const criteriaCheck = {
      id: 'criteria' as const,
      status: criteriaResult.status,
      message: failedScenario
        ? `${failedScenario.name}: ${failedScenario.message}`
        : `${criteriaResult.scenarioCount} product scenario(s) passed`,
    };
    const checks = [...baseAcceptanceResult.checks, criteriaCheck];
    return {
      status: checks.some((check) => check.status === 'failed') ? 'failed' : 'passed',
      checks,
      interactiveCount: baseAcceptanceResult.interactiveCount,
    };
  }, [baseAcceptanceResult, criteriaResult, validation?.acceptanceScenarioCount]);

  const runDraftChecks = useCallback(async (refreshPreview = true): Promise<LocalAppValidationResult | null> => {
    if (!app) return null;
    setCheckingDraft(true);
    setActionError(null);
    try {
      const next = await validateLocalApp(app.id);
      if (refreshPreview) {
        const sameSource = previewSourceHashRef.current === next.sourceHash;
        previewSourceHashRef.current = next.sourceHash ?? null;
        setCriteriaRunTarget('all');
        setCriteriaScenarioIndex(0);
        if (sameSource) setPreviewKey((value) => value + 1);
      }
      await mutateValidation(next, { revalidate: false });
      return next;
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
      return null;
    } finally {
      setCheckingDraft(false);
    }
  }, [app, mutateValidation]);

  useEffect(() => {
    if (!app) return;
    coderConversationIdsRef.current = new Set(
      [app.developmentConversationId, devConversationId].filter((value): value is string => Boolean(value)),
    );
    const onTranscriptUpdate = (event: Event) => {
      const key = (event as CustomEvent<{ key?: string }>).detail?.key;
      if (!key || !coderConversationIdsRef.current.has(key)) return;
      if (validationTimerRef.current !== null) window.clearTimeout(validationTimerRef.current);
      validationTimerRef.current = window.setTimeout(() => {
        validationTimerRef.current = null;
        void runDraftChecks(true);
      }, 750);
    };
    window.addEventListener('session-transcript-updated', onTranscriptUpdate);
    return () => {
      window.removeEventListener('session-transcript-updated', onTranscriptUpdate);
      if (validationTimerRef.current !== null) window.clearTimeout(validationTimerRef.current);
    };
  }, [app, devConversationId, runDraftChecks]);

  useEffect(() => {
    setAcceptanceHistory(app?.acceptanceRuns ?? []);
  }, [app?.acceptanceRuns]);

  useEffect(() => {
    previewSourceHashRef.current = null;
  }, [app?.id]);

  useEffect(() => {
    if (!validation?.sourceHash || previewSourceHashRef.current === validation.sourceHash) return;
    previewSourceHashRef.current = validation.sourceHash;
    setCriteriaRunTarget('all');
    setCriteriaScenarioIndex(0);
  }, [app?.id, validation?.sourceHash]);

  useLayoutEffect(() => {
    if (!app) return;
    setRuntimeHealth('booting');
    setRuntimeIssue(null);
    setBaseAcceptanceResult(null);
    setAcceptanceSourceHash(null);
    setSavingAcceptance(false);
    acceptancePersistKeyRef.current = '';
    const timeout = window.setTimeout(() => setRuntimeHealth((current) => (
      current === 'failed' ? current : 'timeout'
    )), 7_000);
    const onPreviewMessage = (value: unknown) => {
      if (value && typeof value === 'object' && 'sourceHash' in value && value.sourceHash !== validation?.sourceHash) return;
      const message = parseLocalAppRuntimeMessage(value);
      if (!message) return;
      if (message.type === 'ready') {
        setRuntimeHealth((current) => (current === 'failed' ? current : 'healthy'));
        return;
      }
      if (message.type === 'acceptance') {
        window.clearTimeout(timeout);
        setBaseAcceptanceResult(message.detail);
        setAcceptanceSourceHash(value && typeof value === 'object' && 'sourceHash' in value
          ? String(value.sourceHash) : validation?.sourceHash ?? null);
        return;
      }
      if (message.type === 'criteria') return;
      window.clearTimeout(timeout);
      setRuntimeIssue(message.detail);
      setRuntimeHealth('failed');
    };
    previewMessageRef.current = onPreviewMessage;
    return () => {
      window.clearTimeout(timeout);
      previewMessageRef.current = null;
    };
  }, [app?.id, validation?.sourceHash, visiblePreviewKey, effectivePreviewMode, effectivePreviewScopes, previewIdentity]);

  useLayoutEffect(() => {
    if (!app || validation?.status !== 'healthy' || !acceptanceScenarios.length) {
      setCriteriaRunningTarget(null);
      return;
    }
    const activeScenario = criteriaRunTarget === 'all'
      ? acceptanceScenarios[criteriaScenarioIndex]
      : acceptanceScenarios.find((scenario) => scenario.id === criteriaRunTarget);
    const targetScenarios = activeScenario ? [activeScenario] : [];
    if (!targetScenarios.length) return;
    setCriteriaRunningTarget(criteriaRunTarget);
    setCriteriaResults((current) => {
      if (criteriaRunTarget === 'all' && criteriaScenarioIndex === 0) return {};
      const next = { ...current };
      delete next[criteriaRunTarget];
      return next;
    });
    let runnerReady = false;
    const failTargetScenarios = (message: string) => {
      setCriteriaResults((current) => {
        const next = { ...current };
        for (const scenario of targetScenarios) {
          next[scenario.id] = {
            id: scenario.id,
            name: scenario.name,
            status: 'failed',
            message,
            failureKind: 'runner',
          };
        }
        return next;
      });
      setCriteriaRunningTarget(null);
    };
    const timeout = window.setTimeout(() => failTargetScenarios(
      runnerReady
        ? (zh ? '场景在 20 秒内未完成。' : 'Scenario did not finish within 20 seconds.')
        : (zh ? '验收执行器未能连接，请重新验收。' : 'The acceptance runner did not connect. Run acceptance again.'),
    ), 20_000);
    const onCriteriaMessage = (value: unknown) => {
      if (value && typeof value === 'object' && 'sourceHash' in value && value.sourceHash !== validation?.sourceHash) return;
      const message = parseLocalAppRuntimeMessage(value);
      if (!message) return;
      if (message.type === 'ready') {
        runnerReady = true;
      } else if (message.type === 'criteria') {
        window.clearTimeout(timeout);
        setCriteriaResults((current) => {
          const next = { ...current };
          for (const result of message.detail.scenarios) {
            if (next[result.id]?.status !== 'failed' || result.status === 'failed') next[result.id] = result;
          }
          return next;
        });
        if (criteriaRunTarget === 'all' && criteriaScenarioIndex + 1 < acceptanceScenarios.length) {
          setCriteriaScenarioIndex((value) => value + 1);
          setCriteriaRunKey((value) => value + 1);
        } else {
          setCriteriaRunningTarget(null);
        }
      } else if (message.type === 'error') {
        window.clearTimeout(timeout);
        failTargetScenarios(formatLocalAppRuntimeIssue(message.detail));
      }
    };
    criteriaMessageRef.current = onCriteriaMessage;
    return () => {
      window.clearTimeout(timeout);
      criteriaMessageRef.current = null;
    };
  }, [acceptanceScenarios, app?.id, criteriaRunKey, criteriaRunTarget, criteriaScenarioIndex, previewKey, validation?.status, zh, previewIdentity]);

  useEffect(() => {
    if (!app || !acceptanceResult || !acceptanceSourceHash) return;
    if (acceptanceSourceHash !== validation?.sourceHash) return;
    const key = `${app.id}:${acceptanceSourceHash}:${JSON.stringify(acceptanceResult)}`;
    if (acceptancePersistKeyRef.current === key) return;
    acceptancePersistKeyRef.current = key;
    setSavingAcceptance(true);
    void recordLocalAppAcceptance(app.id, acceptanceSourceHash, acceptanceResult).then((run) => {
      if (acceptancePersistKeyRef.current !== key) return;
      setAcceptanceHistory((current) => [run, ...current.filter((item) => item.id !== run.id)]
        .toSorted((a, b) => b.createdAt - a.createdAt)
        .slice(0, 20));
    }).catch((cause) => {
      if (acceptancePersistKeyRef.current !== key) return;
      if (previewSourceHashRef.current !== acceptanceSourceHash) return;
      acceptancePersistKeyRef.current = '';
      setSavingAcceptance(false);
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      if (acceptancePersistKeyRef.current === key) setSavingAcceptance(false);
    });
  }, [acceptanceResult, acceptanceSourceHash, app, validation?.sourceHash]);

  const onRunAllScenarios = useCallback(() => {
    setCriteriaRunTarget('all');
    setCriteriaScenarioIndex(0);
    setCriteriaRunKey((value) => value + 1);
  }, []);

  const onRunScenario = useCallback((scenarioId: string) => {
    setCriteriaRunTarget(scenarioId);
    setCriteriaScenarioIndex(0);
    setCriteriaRunKey((value) => value + 1);
  }, []);

  const continueWithFixGuidance = useCallback(async (diagnostics: LocalAppDiagnostic[]) => {
    if (!app || !diagnostics.length) return;
    setActionError(null);
    try {
      const guidance = await getLocalAppFixGuidance(app.id, {
        sourceHash: validation?.sourceHash,
        locale: zh ? 'zh' : 'en',
        diagnostics,
      });
      if (guidance.action === 'retry') {
        setPreviewKey((value) => value + 1);
        onRunAllScenarios();
        return;
      }
      pushChatInstruction(guidance.prompt, true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [app, onRunAllScenarios, pushChatInstruction, validation?.sourceHash, zh]);

  const collectFixableDiagnostics = useCallback((): LocalAppDiagnostic[] => {
    const diagnostics: LocalAppDiagnostic[] = [
      ...(validation?.issues.map((issue) => ({ phase: 'build' as const, code: issue.code, message: issue.message })) ?? []),
      ...(runtimeIssue ? [{ phase: runtimeIssue.kind === 'runner_error' ? ('runner' as const) : ('runtime' as const), code: runtimeIssue.kind, message: formatLocalAppRuntimeIssue(runtimeIssue) }] : []),
      ...(acceptanceResult?.checks
        .filter((check) => check.status === 'failed' && check.id !== 'criteria' && runtimeIssue?.kind !== 'runner_error')
        .map((check) => ({ phase: 'acceptance' as const, code: check.id, message: check.message })) ?? []),
      ...Object.values(criteriaResults)
        .filter((result) => result.status === 'failed')
        .map((result) => ({
          phase: result.failureKind === 'runner' ? ('runner' as const) : ('acceptance' as const),
          code: result.id,
          message: `${result.name}: ${result.message}`,
        })),
      ...(runtimeHealth === 'timeout'
        ? [{ phase: 'boot' as const, code: 'boot_timeout', message: 'Preview did not report ready within 7 seconds.' }]
        : []),
    ];
    return diagnostics.filter((diagnostic) => diagnostic.phase !== 'runner');
  }, [acceptanceResult?.checks, criteriaResults, runtimeHealth, runtimeIssue, validation?.issues]);

  const onAskAdaToFix = useCallback(() => {
    void continueWithFixGuidance(collectFixableDiagnostics());
  }, [collectFixableDiagnostics, continueWithFixGuidance]);

  const onAskAdaToFixScenario = useCallback((
    scenario: LocalAppAcceptanceScenarioSummary,
    result: LocalAppCriteriaScenarioResult,
  ) => {
    if (result.failureKind === 'runner') {
      onRunScenario(scenario.id);
      return;
    }
    void continueWithFixGuidance([{
      phase: 'acceptance',
      code: scenario.id,
      message: `${scenario.name}: ${result.message}`,
    }]);
  }, [continueWithFixGuidance, onRunScenario]);

  const currentAcceptanceIndex = acceptanceHistory.findIndex((run) => (
    acceptanceRunMatches(run, acceptanceSourceHash, acceptanceResult)
  ));
  const currentAcceptanceRun = currentAcceptanceIndex >= 0 ? acceptanceHistory[currentAcceptanceIndex] : null;
  const previousAcceptanceRun = currentAcceptanceIndex >= 0
    ? acceptanceHistory[currentAcceptanceIndex + 1] ?? null
    : acceptanceHistory[0] ?? null;
  const currentAcceptanceFailures = getLocalAppAcceptanceFailures(acceptanceResult);
  const previousAcceptanceFailures = previousAcceptanceRun
    ? previousAcceptanceRun.checks.filter((check) => check.status === 'failed').map((check) => check.message)
    : [];
  const hasFixableIssue = validation?.status === 'failed'
    || (runtimeHealth === 'failed' && runtimeIssue?.kind !== 'runner_error')
    || acceptanceResult?.checks.some((check) => check.status === 'failed' && check.id !== 'criteria' && runtimeIssue?.kind !== 'runner_error')
    || Object.values(criteriaResults).some((result) => result.status === 'failed' && result.failureKind !== 'runner');
  const fixedAcceptanceCount = previousAcceptanceFailures.filter((message) => !currentAcceptanceFailures.includes(message)).length;

  // Automatic 1-round silent self-heal during initial creation when build/runtime fails
  useEffect(() => {
    if (!initialBuildSessionRef.current || agentRunning || !hasFixableIssue || !validation?.sourceHash) return;
    if (autoHealHashRef.current === validation.sourceHash) return;
    const diagnostics = collectFixableDiagnostics();
    if (!diagnostics.length) return;
    autoHealHashRef.current = validation.sourceHash;
    void continueWithFixGuidance(diagnostics);
  }, [agentRunning, collectFixableDiagnostics, continueWithFixGuidance, hasFixableIssue, validation?.sourceHash]);

  const onReviewInstall = useCallback(async () => {
    const result = await runDraftChecks(false);
    if (result?.status === 'healthy') {
      setJustPublished(false);
      setReviewOpen(true);
    }
  }, [runDraftChecks]);

  async function onInstall() {
    if (!app) return;
    setBusy(true);
    setActionError(null);
    try {
      const installed = await installLocalApp(app.id);
      await mutateApp(installed, { revalidate: false });
      await mutateValidation();
      await Promise.all([mutate('local-apps-list'), mutate('gateway-extensions-list')]);
      setJustPublished(true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function applyLifecycleAction(action: () => Promise<LocalAppDetail>) {
    setBusy(true);
    setActionError(null);
    try {
      const next = await action();
      await mutateApp(next, { revalidate: false });
      await mutateValidation();
      await Promise.all([mutate('local-apps-list'), mutate('gateway-extensions-list')]);
      return true;
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onSetEnabled(enabled: boolean) {
    if (!app) return;
    await applyLifecycleAction(() => setLocalAppEnabled(app.id, enabled));
  }

  async function onRollback(releaseId: string) {
    if (!app) return;
    await applyLifecycleAction(() => rollbackLocalApp(app.id, releaseId));
  }

  async function onUninstall() {
    if (!app) return;
    const ok = await applyLifecycleAction(() => uninstallLocalApp(app.id));
    if (ok) setUninstallOpen(false);
  }

  async function onDeleteDraft() {
    if (!app) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteLocalAppDraft(app.id);
      await Promise.all([mutate('local-apps-list'), mutate('spaces-layout')]);
      setDeleteDraftOpen(false);
      navigate('/apps', { replace: true });
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const commitInlineRename = useCallback(async () => {
    if (!app || renaming) return;
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === app.name) {
      setEditingName(false);
      return;
    }
    setRenaming(true);
    setActionError(null);
    try {
      const updated = await updateLocalApp(app.id, { name: trimmed });
      await mutateApp(updated, { revalidate: false });
      await mutate('local-apps-list');
      setEditingName(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRenaming(false);
    }
  }, [app, draftName, mutate, mutateApp, renaming]);

  useEffect(() => {
    if (!app) return;
    const onAppChanged = () => { void mutateApp(); };
    const onLayoutChanged = () => { void mutate('spaces-layout'); };
    window.addEventListener('local_app-updated', onAppChanged);
    window.addEventListener('local_app-installed', onAppChanged);
    window.addEventListener('spaces-layout-updated', onLayoutChanged);
    return () => {
      window.removeEventListener('local_app-updated', onAppChanged);
      window.removeEventListener('local_app-installed', onAppChanged);
      window.removeEventListener('spaces-layout-updated', onLayoutChanged);
    };
  }, [app, mutate, mutateApp]);

  function submitAnnotation() {
    if (!pickedElement || !annotationNote.trim()) return;
    const viewportDesc = previewViewport === 'mobile' ? (zh ? '手机 390px 视口' : '390px mobile viewport') : (zh ? '桌面视口' : 'desktop viewport');
    const prompt = zh
      ? `请针对当前界面中选中的元素做精准修改（${viewportDesc}）：\n- 目标元素：\`${pickedElement.selector}\`${pickedElement.textPreview ? `（文本：「${pickedElement.textPreview}」）` : ''}\n- 修改要求：${annotationNote.trim()}\n改完后请运行校验。`
      : `Update this specific UI element (${viewportDesc}):\n- Target element: \`${pickedElement.selector}\`${pickedElement.textPreview ? ` (text: "${pickedElement.textPreview}")` : ''}\n- Requested change: ${annotationNote.trim()}\nValidate after editing.`;
    pushChatInstruction(prompt, true);
    setPickedElement(null);
    setAnnotationNote('');
    setAnnotateMode(false);
  }

  const canPublish = Boolean(
    app
      && !busy
      && !validationLoading
      && !checkingDraft
      && validation?.status === 'healthy'
      && !(app.installationState === 'installed' && validation?.hasDraftChanges === false),
  );
  const isInstalledAndEnabled = Boolean(app && app.installationState === 'installed' && app.enabled && app.status === 'installed');

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: (
        <Link
          to="/apps"
          className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
          aria-label={zh ? '返回应用列表' : 'Back to Apps'}
        >
          <ArrowLeft className="size-4" />
        </Link>
      ),
      main: (
        <div className="flex min-w-0 items-center gap-2">
          {app && editingName ? (
            <input
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={() => void commitInlineRename()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void commitInlineRename();
                } else if (event.key === 'Escape') {
                  setEditingName(false);
                }
              }}
              autoFocus
              disabled={renaming}
              aria-label={zh ? '编辑应用名称' : 'Edit app name'}
              className="h-8 w-48 max-w-full rounded-lg border border-accent bg-surface-panel px-2 text-sm font-semibold text-fg focus:outline-none sm:w-64"
            />
          ) : app ? (
            <button
              type="button"
              onClick={() => { setDraftName(app.name); setEditingName(true); }}
              className="group flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left hover:bg-surface-hover"
              title={zh ? '点击重命名应用' : 'Click to rename app'}
            >
              <h1 className="truncate text-base font-semibold tracking-tight text-fg">{app.name}</h1>
              <Pencil className="size-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          ) : (
            <h1 className="truncate text-base font-semibold tracking-tight text-fg">{zh ? '应用工坊' : 'App Studio'}</h1>
          )}
          {app ? (
            <span className="hidden rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted sm:inline-flex">
              {app.installationState === 'installed'
                ? (zh ? `已发布 v${app.activeVersion}` : `Live v${app.activeVersion}`)
                : (zh ? '草稿' : 'Draft')}
            </span>
          ) : null}
        </div>
      ),
      end: app ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <PageContextCaptureButton
            resource={{ kind: 'local_app', id: app.id, revision: validation?.sourceHash ?? '' }}
            disabled={busy || checkingDraft || !validation?.sourceHash}
          />
          {isInstalledAndEnabled ? (
            <Button asChild variant="ghost" className="h-9 px-2.5 text-xs">
              <Link to={localAppOpenRoute(app)}>
                <ExternalLink className="size-3.5" />
                <span className="hidden sm:inline">{zh ? '打开使用' : 'Open'}</span>
              </Link>
            </Button>
          ) : null}
          {devConversationId ? (
            <Button asChild variant="ghost" className="h-9 px-2.5 text-xs" title={zh ? '在独立全屏对话中打开' : 'Open in full chat'}>
              <Link to={localAppConversationUrl(devConversationId)}>
                <MessageSquareCode className="size-3.5" />
                <span className="hidden md:inline">{zh ? '全屏对话' : 'Full chat'}</span>
              </Link>
            </Button>
          ) : null}
          <Button asChild variant="ghost" className="h-9 px-2 text-xs" title={zh ? '查看项目源码与文件' : 'Open project workspace'}>
            <Link to={`/projects/${encodeURIComponent(app.projectId)}`}>
              <FolderKanban className="size-3.5" />
            </Link>
          </Button>
          <Button variant="primary" className="h-9 px-3 text-xs" onClick={() => void onReviewInstall()} disabled={!canPublish}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
            {app.installationState === 'installed' ? (zh ? '发布更新' : 'Publish update') : (zh ? '发布应用' : 'Publish app')}
          </Button>
          <Button
            variant="ghost"
            className="h-9 px-2"
            onClick={() => setInspectorOpen((value) => !value)}
            aria-label={inspectorOpen ? (zh ? '收起右侧面板' : 'Hide inspector') : (zh ? '展开右侧面板' : 'Show inspector')}
          >
            {inspectorOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
          </Button>
        </div>
      ) : null,
    });
    return () => clearPageHeader();
  }, [
    app,
    busy,
    canPublish,
    checkingDraft,
    clearPageHeader,
    commitInlineRename,
    devConversationId,
    draftName,
    editingName,
    inspectorOpen,
    isInstalledAndEnabled,
    onReviewInstall,
    renaming,
    setPageHeader,
    validation?.sourceHash,
    zh,
  ]);

  if (isNew) {
    return <Navigate to="/apps?focusCreate=1" replace />;
  }

  if (isLoading) {
    return (
      <div className="grid min-h-0 flex-1 gap-3 bg-surface-base p-3 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)_300px]">
        <Skeleton className="rounded-xl" />
        <Skeleton className="rounded-xl" />
        <Skeleton className="hidden rounded-xl xl:block" />
      </div>
    );
  }

  if (error || !app) {
    return (
      <ResourceUnavailable
        kind="app"
        missing={!error || /not found|404/i.test(String(error))}
        backTo="/apps"
        retry={() => void mutateApp()}
      />
    );
  }

  const permissionsList = validation?.permissions ?? app.permissions;

  return (
    <div
      className={`grid min-h-0 flex-1 gap-3 overflow-hidden bg-surface-base p-3 ${
        inspectorOpen
          ? 'lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)] xl:grid-cols-[minmax(320px,380px)_minmax(0,1fr)_300px]'
          : 'lg:grid-cols-[minmax(340px,420px)_minmax(0,1fr)]'
      }`}
    >
      {/* Left: Embedded Live Conversation with Ada */}
      <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3">
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-fg">
            <Sparkles className="size-3.5 text-accent" />
            <span className="truncate">{zh ? '与 Ada 同屏共创' : 'Co-build with Ada'}</span>
          </div>
          {agentRunning ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
              <Loader2 className="size-3 animate-spin" />{zh ? '构建中' : 'Building'}
            </span>
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {devConversationError ? (
            <div className="p-4 text-xs text-danger">{devConversationError}</div>
          ) : devConversationId ? (
            <ChatPage
              embedded
              conversationId={devConversationId}
              embeddedAttachmentHandoffId={attachmentHandoffId}
              draftSeed={draftSeed}
              autoSendSeed={autoSendSeed}
              onRunningChange={setAgentRunning}
              onRunSettled={() => {
                void runDraftChecks(true);
              }}
              composerPlaceholder={zh ? '描述想调整的界面、数据字段或交互…' : 'Describe UI, data, or behavior changes…'}
            />
          ) : (
            <div className="flex flex-1 flex-col gap-3 p-4">
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-24 rounded-xl" />
            </div>
          )}
        </div>
      </aside>

      {/* Center: Live Preview Canvas + Annotation Mode + Auto-Heal */}
      <section className="relative flex min-h-0 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-fg-muted">
            <span
              className={`size-2 shrink-0 rounded-full ${
                agentRunning
                  ? 'animate-pulse bg-accent'
                  : validation?.status === 'failed' || runtimeHealth === 'failed' || runtimeHealth === 'timeout' || acceptanceResult?.status === 'failed'
                    ? 'bg-danger'
                    : validation?.status === 'healthy' && runtimeHealth === 'healthy' && acceptanceResult?.status === 'passed' && currentAcceptanceRun?.sourceHash === validation.sourceHash && !savingAcceptance
                      ? 'bg-success'
                      : 'bg-fg-subtle'
              }`}
            />
            <span className="truncate">
              {agentRunning
                ? (zh ? 'Ada 正在更新应用，完成后将自动刷新预览…' : 'Ada is updating the app and will refresh preview…')
                : runtimeHealth === 'failed' || runtimeHealth === 'timeout'
                  ? (zh ? '预览运行异常' : 'Preview runtime issue')
                  : validation?.status === 'failed' || acceptanceResult?.status === 'failed'
                    ? (zh ? '自动验收待修复' : 'Acceptance needs attention')
                    : runtimeHealth === 'booting' || !acceptanceResult
                      ? (zh ? '正在启动与验收预览' : 'Booting & verifying preview')
                      : savingAcceptance || currentAcceptanceRun?.sourceHash !== validation?.sourceHash
                        ? (zh ? '正在保存验收状态' : 'Saving verification')
                        : (zh ? '预览运行正常 · 已通过验收' : 'Live preview verified')}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setAnnotateMode((value) => {
                  const next = !value;
                  if (!next) setPickedElement(null);
                  return next;
                });
              }}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                annotateMode
                  ? 'border-accent bg-accent-soft text-accent-fg'
                  : 'border-edge-subtle bg-surface-base text-fg-muted hover:text-fg'
              }`}
              title={zh ? '在预览画面上点击任意元素直接提修改意见' : 'Click any element in the preview to comment'}
            >
              <MousePointerClick className="size-3.5" />
              {zh ? '点选修改' : 'Annotate'}
            </button>
            <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => void runDraftChecks(true)} disabled={checkingDraft}>
              {checkingDraft ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              <span className="hidden sm:inline">{zh ? '刷新' : 'Refresh'}</span>
            </Button>
          </div>
        </div>

        {/* Preview toolbar: data mode, viewport, offline simulation */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-edge-subtle px-3 py-2">
          <div className="w-40 shrink-0">
            <Select
              aria-label={zh ? '预览数据' : 'Preview data'}
              value={effectivePreviewMode}
              onChange={(event) => {
                if (event.target.value === 'readonly') {
                  setReadonlyReviewHash(validation?.sourceHash ?? '');
                  setReadonlyReviewIdentity(previewIdentity);
                  setReadonlyReview(true);
                } else {
                  setPreviewMode(event.target.value as LocalAppPreviewMode);
                  setPreviewScopes(undefined);
                }
              }}
            >
              <SelectOption value="sample">{zh ? '示例数据' : 'Sample data'}</SelectOption>
              <SelectOption value="readonly">{zh ? '真实数据 · 只读' : 'Real data · read only'}</SelectOption>
              <SelectOption value="isolated">{zh ? '隔离写入体验' : 'Isolated writes'}</SelectOption>
            </Select>
          </div>
          {effectivePreviewMode === 'readonly' ? (
            <Button
              variant="ghost"
              className="h-8 px-2 text-xs"
              onClick={() => { setPreviewMode('sample'); setPreviewScopes(undefined); }}
            >
              {zh ? '退出真实数据' : 'Stop live data'}
            </Button>
          ) : null}

          <div className="ml-auto flex items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-edge-subtle bg-surface-base p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setPreviewViewport('desktop')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                  previewViewport === 'desktop' ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Monitor className="size-3.5" />{zh ? '桌面' : 'Desktop'}
              </button>
              <button
                type="button"
                onClick={() => setPreviewViewport('mobile')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                  previewViewport === 'mobile' ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Smartphone className="size-3.5" />{zh ? '手机 390px' : 'Mobile 390px'}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSimulateOffline((value) => !value)}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                simulateOffline ? 'border-danger/40 bg-danger-soft text-danger' : 'border-edge-subtle bg-surface-base text-fg-muted hover:text-fg'
              }`}
              title={zh ? '模拟电脑离线状态' : 'Simulate offline host'}
            >
              <WifiOff className="size-3.5" />
              <span className="hidden sm:inline">{simulateOffline ? (zh ? '离线中' : 'Offline') : (zh ? '模拟离线' : 'Offline')}</span>
            </button>
          </div>
        </div>

        {/* Live build progress banner while Ada is actively generating */}
        {agentRunning ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle bg-accent-soft/60 px-3 py-2 text-xs text-accent-fg">
            <div className="flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" />
              <span className="font-medium">
                {zh ? '1. 规划结构与数据集合 → 2. 生成界面代码 → 3. 自动验收并刷新预览' : '1. Plan UI & records → 2. Generate code → 3. Verify & refresh preview'}
              </span>
            </div>
          </div>
        ) : null}

        {/* Inline Auto-Heal bar when build / runtime / acceptance issue detected */}
        {!agentRunning && (hasFixableIssue || runtimeIssue?.kind === 'runner_error' || runtimeHealth === 'timeout') ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" />
              <span className="truncate">
                {runtimeIssue
                  ? formatLocalAppRuntimeIssue(runtimeIssue)
                  : validation?.issues[0]?.message || currentAcceptanceFailures[0] || (zh ? '预览未在预期时间内就绪' : 'Preview did not finish booting')}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {runtimeIssue?.kind === 'runner_error' || runtimeHealth === 'timeout' ? (
                <Button className="h-7 px-2.5 text-xs" onClick={() => { setPreviewKey((value) => value + 1); onRunAllScenarios(); }}>
                  {zh ? '重试预览' : 'Retry'}
                </Button>
              ) : null}
              {hasFixableIssue ? (
                <Button variant="primary" className="h-7 px-2.5 text-xs" onClick={onAskAdaToFix}>
                  <Wand2 className="size-3.5" />{zh ? '一键自动修复' : 'Auto-fix'}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Annotation Mode guidance bar */}
        {annotateMode && !pickedElement ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-accent/30 bg-accent-soft px-3 py-1.5 text-xs text-accent-fg">
            <span>{zh ? '点选模式已开启：移动鼠标高亮组件，点击预览中任意区域即可贴批注修改。' : 'Annotation mode active: hover to highlight and click any element to request a targeted change.'}</span>
            <button type="button" onClick={() => setAnnotateMode(false)} className="underline">
              {zh ? '退出' : 'Exit'}
            </button>
          </div>
        ) : null}

        {/* Preview iframe */}
        {validation?.sourceHash ? (
          <LocalAppPreviewFrame
            appId={app.id}
            sourceHash={validation.sourceHash}
            mode={effectivePreviewMode}
            resourceScopes={effectivePreviewScopes}
            viewport={previewViewport}
            simulateOffline={simulateOffline}
            annotateMode={annotateMode}
            onElementPicked={(element) => {
              setPickedElement(element);
              setAnnotationNote('');
            }}
            runKey={visiblePreviewKey}
            title={`${app.name} preview`}
            onMessage={(value) => previewMessageRef.current?.(value)}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <Loader2 className="size-6 animate-spin text-accent" />
            <p className="text-sm font-medium text-fg">{zh ? '正在准备实时预览环境…' : 'Preparing live preview…'}</p>
          </div>
        )}

        {/* Hidden acceptance criteria runner */}
        {validation?.status === 'healthy' && validation.sourceHash && acceptanceScenarios.length > 0 && criteriaRunningTarget !== null ? (
          <LocalAppPreviewFrame
            appId={app.id}
            sourceHash={validation.sourceHash}
            mode="isolated"
            hidden
            scenarioId={criteriaRunTarget === 'all' ? acceptanceScenarios[criteriaScenarioIndex]?.id : criteriaRunTarget}
            runKey={previewKey * 1000000 + criteriaRunKey}
            title={`${app.name} acceptance runner`}
            onMessage={(value) => criteriaMessageRef.current?.(value)}
          />
        ) : null}

        {/* Floating Annotation Popover */}
        {pickedElement ? (
          <div className="absolute bottom-4 left-1/2 z-20 w-[min(440px,calc(100%-24px))] -translate-x-1/2 rounded-2xl border border-accent/40 bg-surface-overlay p-3.5 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-accent-fg">
                  <MousePointerClick className="size-3.5" />
                  {zh ? '已选中元素' : 'Selected element'}
                  <code className="truncate rounded bg-surface-inset px-1.5 py-0.5 font-mono text-[11px] text-fg">
                    {pickedElement.selector}
                  </code>
                </p>
                {pickedElement.textPreview ? (
                  <p className="mt-1 truncate text-[11px] text-fg-muted">
                    “{pickedElement.textPreview}”
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setPickedElement(null)}
                aria-label={zh ? '取消选中' : 'Cancel selection'}
                className="rounded-md p-1 text-fg-muted hover:bg-surface-hover"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="mt-2.5 flex gap-2">
              <input
                value={annotationNote}
                onChange={(event) => setAnnotationNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submitAnnotation();
                  }
                }}
                autoFocus
                placeholder={zh ? '告诉 Ada 想怎么改这里，例如：放大字号、改成蓝色主按钮…' : 'Describe how to update this element…'}
                className="min-w-0 flex-1 rounded-xl border border-edge bg-surface-panel px-3 py-2 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
              <Button variant="primary" className="h-9 shrink-0 px-3 text-xs" disabled={!annotationNote.trim()} onClick={submitAnnotation}>
                {zh ? '发送修改' : 'Apply'}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Read-only real data authorization dialog */}
        <Dialog.Root open={readonlyReview} onOpenChange={setReadonlyReview}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(680px,calc(100vh-32px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay p-5">
              <Dialog.Title className="text-base font-semibold text-fg">
                {zh ? '选择本次只读预览的数据' : 'Choose data for this read-only preview'}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-sm text-fg-muted">
                {zh
                  ? '仅授权当前草稿，15 分钟后过期。源码变化或停止预览后授权失效；自动验收不会使用这些真实数据。'
                  : 'Applies to this draft for 15 minutes. Editing the source or stopping preview revokes access. Acceptance never uses this live data.'}
              </Dialog.Description>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <LocalAppResourceFields
                  extensionId={app.extensionId}
                  permissions={permissionsList.filter((permission) => /^capability:xopc\.(notes|tasks|projects)\.(get|list|list_milestones|list_updates)$/.test(permission))}
                  value={readonlyScopes}
                  onChange={setReadonlyScopes}
                  zh={zh}
                />
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <Dialog.Close asChild><Button>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                <Button
                  variant="primary"
                  disabled={readonlyReviewHash !== validation?.sourceHash || readonlyReviewIdentity !== previewIdentity}
                  onClick={() => {
                    setPreviewScopes(readonlyScopes);
                    setReadonlySourceHash(readonlyReviewHash);
                    setReadonlyIdentity(readonlyReviewIdentity);
                    setReadonlyRunKey((value) => value + 1);
                    setPreviewMode('readonly');
                    setReadonlyReview(false);
                  }}
                >
                  {zh ? '启动只读预览' : 'Start read-only preview'}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </section>

      {/* Right: Collapsible Product Inspector (inline column on xl+, slide-over drawer on < xl) */}
      {inspectorOpen ? (
        <>
          <div
            className="fixed inset-0 z-40 bg-scrim xl:hidden"
            aria-hidden
            onClick={() => setInspectorOpen(false)}
          />
          <aside className="fixed inset-y-0 right-0 z-50 flex w-[min(340px,90vw)] min-h-0 flex-col overflow-y-auto border-l border-edge bg-surface-panel p-4 shadow-2xl xl:static xl:z-auto xl:w-auto xl:rounded-xl xl:border xl:border-edge-subtle xl:shadow-none">
            <div className="mb-3 flex items-center justify-between xl:hidden">
              <span className="text-xs font-semibold text-fg">{zh ? '应用详情与编排' : 'App inspector'}</span>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label={zh ? '收起面板' : 'Close inspector'}
                className="rounded-lg p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="mb-4 grid grid-cols-4 gap-1 rounded-lg border border-edge-subtle bg-surface-base p-1 text-[11px]">
            {([
              ['status', zh ? '发布' : 'Release'],
              ['records', zh ? '数据表' : 'Records'],
              ['wiring', zh ? '连线' : 'Wiring'],
              ['layout', zh ? '固定' : 'Pin'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setInspectorTab(key)}
                className={`rounded-md px-2 py-1 font-medium transition-colors ${
                  inspectorTab === key ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {inspectorTab === 'records' ? (
            <SpaceRecordsInspector appId={app.id} zh={zh} />
          ) : inspectorTab === 'wiring' ? (
            <SpaceWiringPanel appId={app.id} zh={zh} />
          ) : inspectorTab === 'layout' ? (
            <SpaceSchedulePinPanel extensionId={app.extensionId} zh={zh} />
          ) : (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-fg">{zh ? '应用状态' : 'App status'}</h2>
                  <p className="mt-1 text-xs text-fg-muted">
                    {app.installationState === 'not_installed'
                      ? (zh ? '草稿尚未发布' : 'Draft not yet published')
                      : app.enabled
                        ? (zh ? `已发布 v${app.activeVersion}，可跨端使用` : `Live v${app.activeVersion} across devices`)
                        : (zh ? '已停用，历史版本与数据均已保留' : 'Disabled, releases and records retained')}
                  </p>
                </div>
                <span className={`mt-1 size-2.5 rounded-full ${app.enabled ? 'bg-success' : 'bg-fg-subtle'}`} aria-hidden />
              </div>

              <div className="mt-4 flex flex-col gap-2">
                <Button variant="primary" className="w-full" onClick={() => void onReviewInstall()} disabled={!canPublish}>
                  {app.installationState === 'installed' ? (zh ? '发布当前更新' : 'Publish update') : (zh ? '发布应用并启用' : 'Publish & enable')}
                </Button>
                {app.installationState === 'installed' ? (
                  <div className="flex gap-2">
                    <Button className="min-w-0 flex-1" onClick={() => void onSetEnabled(!app.enabled)} disabled={busy}>
                      {app.enabled ? <PowerOff className="size-4" /> : <Power className="size-4" />}
                      {app.enabled ? (zh ? '停用' : 'Disable') : (zh ? '启用' : 'Enable')}
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-danger hover:text-danger"
                      onClick={() => setUninstallOpen(true)}
                      disabled={busy}
                      aria-label={zh ? '卸载应用' : 'Uninstall app'}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    className="w-full text-xs text-danger hover:bg-danger-soft hover:text-danger"
                    onClick={() => setDeleteDraftOpen(true)}
                    disabled={busy}
                  >
                    <Trash2 className="size-3.5" />{zh ? '删除未发布草稿' : 'Delete draft'}
                  </Button>
                )}
              </div>

              {/* Human-readable permissions */}
              <div className="mt-5 border-t border-edge-subtle pt-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                  <ShieldCheck className="size-4 text-accent" />{zh ? '已申请能力' : 'Capabilities'}
                </div>
                <ul className="mt-2 space-y-1.5">
                  {permissionsList.map((permission) => {
                    const formatted = formatPermissionLabel(permission, zh);
                    return (
                      <li key={permission} className="flex items-center gap-2 rounded-lg bg-surface-inset px-2.5 py-1.5 text-xs text-fg" title={formatted.raw}>
                        <Check className="size-3.5 shrink-0 text-success" />
                        <span className="truncate">{formatted.label}</span>
                      </li>
                    );
                  })}
                </ul>
                {app.installationState === 'installed' ? <LocalAppAccessPanel extensionId={app.extensionId} name={app.name} zh={zh} /> : null}
              </div>

              {/* Release history */}
              <div className="mt-5 border-t border-edge-subtle pt-4">
                <h3 className="flex items-center gap-2 text-xs font-semibold text-fg">
                  <History className="size-4 text-accent" />{zh ? '版本历史' : 'Release history'}
                </h3>
                {app.releases.length ? (
                  <ul className="mt-2 divide-y divide-edge-subtle">
                    {app.releases.map((release) => (
                      <li key={release.id} className="flex items-center justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                            v{release.version}
                            {release.isActive ? <span className="rounded-full bg-success-soft px-1.5 py-0.5 text-[10px] text-success">{zh ? '当前' : 'Live'}</span> : null}
                          </div>
                          <p className="mt-0.5 truncate text-[10px] text-fg-subtle">{formatReleaseDate(release.createdAt, language)}</p>
                        </div>
                        {!release.isActive ? (
                          <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => void onRollback(release.id)} disabled={busy}>
                            <RotateCcw className="size-3.5" />{zh ? '恢复' : 'Restore'}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs leading-5 text-fg-muted">
                    {zh ? '发布首个版本后，可随时在这里一键回滚。' : 'Publish your first version to enable one-click rollback.'}
                  </p>
                )}
              </div>

              {/* Collapsible developer diagnostics (plumbing tucked away) */}
              <details className="mt-5 rounded-xl border border-edge-subtle bg-surface-base p-3" open={hasFixableIssue}>
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-medium text-fg-muted">
                  <span className="flex items-center gap-1.5">
                    {validationLoading || checkingDraft ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : validation?.status === 'healthy' && !hasFixableIssue ? (
                      <CircleCheck className="size-3.5 text-success" />
                    ) : (
                      <AlertTriangle className="size-3.5 text-danger" />
                    )}
                    {zh ? '构建与验收详情' : 'Build & verification details'}
                  </span>
                  <ChevronDown className="size-3.5" />
                </summary>
                {validation ? (
                  <div className="mt-3 space-y-3 border-t border-edge-subtle pt-3">
                    <dl className="grid grid-cols-2 gap-2 text-[11px]">
                      <div><dt className="text-fg-subtle">{zh ? '草稿版本' : 'Draft'}</dt><dd className="font-medium text-fg">v{app.draftVersion}</dd></div>
                      <div><dt className="text-fg-subtle">{zh ? '改动文件' : 'Changed'}</dt><dd className="font-medium text-fg">{validation.changedFileCount}</dd></div>
                    </dl>
                    {validation.changedFiles.length ? (
                      <ul className="space-y-1">
                        {validation.changedFiles.slice(0, 4).map((file) => (
                          <li key={file.path} className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg-muted">
                            <span className="w-3 shrink-0 text-fg-subtle">{file.status === 'added' ? '+' : file.status === 'deleted' ? '−' : '•'}</span>
                            <span className="truncate font-mono">{file.path}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {acceptanceResult ? (
                      <ul className="space-y-1">
                        {acceptanceResult.checks.map((check) => (
                          <li key={check.id} className={`flex items-start gap-1.5 text-[11px] leading-4 ${check.status === 'failed' ? 'text-danger' : 'text-fg-muted'}`}>
                            <span className={`mt-1 size-1.5 shrink-0 rounded-full ${check.status === 'failed' ? 'bg-danger' : check.status === 'passed' ? 'bg-success' : 'bg-fg-subtle'}`} />
                            <span>{check.message}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {currentAcceptanceRun && previousAcceptanceRun ? (
                      <p className="text-[11px] text-fg-muted">
                        {zh
                          ? `相比上次：已修复 ${fixedAcceptanceCount} 项，剩余 ${currentAcceptanceFailures.length} 项。`
                          : `Since last run: ${fixedAcceptanceCount} fixed, ${currentAcceptanceFailures.length} remaining.`}
                      </p>
                    ) : null}
                    <AcceptanceScenarioList
                      scenarios={acceptanceScenarios}
                      results={criteriaResults}
                      runningTarget={criteriaRunningTarget}
                      zh={zh}
                      onRunAll={onRunAllScenarios}
                      onRunScenario={onRunScenario}
                      onAskCoder={onAskAdaToFixScenario}
                    />
                  </div>
                ) : (
                  <Skeleton className="mt-3 h-12 rounded-lg" />
                )}
              </details>

              {actionError ? <p className="mt-3 text-xs leading-5 text-danger" role="alert">{actionError}</p> : null}
            </>
          )}
        </aside>
        </>
      ) : null}

      {/* Publish & Post-Publish Multi-Device Pin Dialog */}
      <Dialog.Root
        open={reviewOpen}
        onOpenChange={(open) => {
          setReviewOpen(open);
          if (!open) setJustPublished(false);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(600px,calc(100vh-32px))] w-[min(540px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            {justPublished ? (
              <>
                <div className="flex items-start justify-between border-b border-edge-subtle p-5">
                  <div>
                    <Dialog.Title className="flex items-center gap-2 text-base font-semibold text-fg">
                      <CircleCheck className="size-5 text-success" />
                      {zh ? '应用已发布成功' : 'App published'}
                    </Dialog.Title>
                    <Dialog.Description className="mt-1 text-sm text-fg-muted">
                      {zh ? '现在可以顺手把它固定到桌面侧栏或手机底部导航栏，随时一键打开。' : 'Pin it to your desktop sidebar or mobile bottom bar for one-tap access.'}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <SpaceSchedulePinPanel extensionId={app.extensionId} zh={zh} />
                </div>
                <div className="flex justify-end gap-2 border-t border-edge-subtle p-4">
                  <Dialog.Close asChild><Button>{zh ? '留在工坊' : 'Stay in Studio'}</Button></Dialog.Close>
                  <Button asChild variant="primary">
                    <Link to={localAppOpenRoute(app)} onClick={() => setReviewOpen(false)}>
                      <ExternalLink className="size-4" />{zh ? '立即打开使用' : 'Open app now'}
                    </Link>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between border-b border-edge-subtle p-5">
                  <div>
                    <Dialog.Title className="text-base font-semibold text-fg">{zh ? '确认发布应用' : 'Confirm publish'}</Dialog.Title>
                    <Dialog.Description className="mt-1 text-sm text-fg-muted">
                      {zh ? '发布后将在桌面与手机端同步生效，并自动保留可随时回滚的历史版本。' : 'Publishing makes this version live across desktop and mobile with one-click rollback.'}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <div className="rounded-xl border border-edge-subtle bg-surface-panel p-4">
                    <h3 className="text-sm font-semibold text-fg">{app.name}</h3>
                    <p className="mt-1 text-xs text-fg-muted">{app.description || app.idea}</p>
                  </div>
                  <dl className="mt-4 grid grid-cols-2 gap-3 text-xs">
                    <div><dt className="text-fg-subtle">{zh ? '改动文件' : 'Changed files'}</dt><dd className="mt-1 font-medium text-fg">{validation?.changedFileCount ?? 0}</dd></div>
                    <div>
                      <dt className="text-fg-subtle">{zh ? '自动验收' : 'Verification'}</dt>
                      <dd className={`mt-1 font-medium ${acceptanceResult?.status === 'passed' && acceptanceSourceHash === validation?.sourceHash ? 'text-success' : 'text-warning'}`}>
                        {acceptanceResult?.status === 'passed' && acceptanceSourceHash === validation?.sourceHash ? (zh ? '已通过' : 'Passed') : (zh ? '未通过或尚未完成' : 'Incomplete or failed')}
                      </dd>
                    </div>
                  </dl>
                  {acceptanceResult?.status !== 'passed' || acceptanceSourceHash !== validation?.sourceHash ? (
                    <div role="status" className="mt-4 rounded-xl bg-warning-soft p-3 text-xs leading-5 text-warning">
                      <p>{zh ? '自动验收未通过或尚未完成。你仍可发布，部分功能可能无法正常使用。' : 'Automatic verification failed or is incomplete. You can still publish, though some features may not work.'}</p>
                      {currentAcceptanceFailures.length ? (
                        <ul className="mt-2 list-inside list-disc">
                          {currentAcceptanceFailures.map((message) => <li key={message}>{message}</li>)}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                  <h4 className="mt-5 text-xs font-semibold text-fg">{zh ? '应用将使用以下能力' : 'Capabilities requested'}</h4>
                  <ul className="mt-2 space-y-2">
                    {permissionsList.map((permission) => {
                      const formatted = formatPermissionLabel(permission, zh);
                      return (
                        <li key={permission} className="flex items-center gap-2 text-sm text-fg">
                          <Check className="size-4 text-success" />
                          <span>{formatted.label}</span>
                          {app.installationState === 'installed' && validation?.permissionDelta.added.includes(permission) ? (
                            <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[10px] text-warning">{zh ? '新增' : 'New'}</span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-5 rounded-xl bg-accent-soft p-3 text-xs leading-5 text-accent-fg">
                    {zh
                      ? '应用运行在沙盒中，仅能访问你授权的数据集合、主题与本地存储，不能随意访问外部网络或运行系统命令。'
                      : 'Apps run in a sandbox with access only to approved collections, theme, and local storage—never arbitrary network or system commands.'}
                  </p>
                </div>
                <div className="flex justify-end gap-2 border-t border-edge-subtle p-4">
                  <Dialog.Close asChild><Button>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                  <Button variant="primary" onClick={() => void onInstall()} disabled={busy}>
                    {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                    {zh ? '确认发布' : 'Publish'}
                  </Button>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Uninstall confirmation dialog */}
      <Dialog.Root open={uninstallOpen} onOpenChange={setUninstallOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(420px,calc(100vh-32px))] w-[min(500px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between border-b border-edge-subtle p-5">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">{zh ? '卸载当前应用？' : 'Uninstall this app?'}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {zh ? '应用会从侧栏和手机底栏移除，但源码、版本历史和本地数据都会保留。' : 'The app leaves your sidebar and mobile bar while its source, release history, and records remain.'}
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="rounded-xl bg-surface-panel p-4">
                <p className="text-sm font-medium text-fg">{app.name}</p>
                <p className="mt-1 text-xs text-fg-muted">{zh ? '之后可从任意保留版本重新发布。' : 'You can republish any retained release later.'}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-edge-subtle p-4">
              <Dialog.Close asChild><Button>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
              <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => void onUninstall()} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                {zh ? '卸载但保留数据' : 'Uninstall and keep data'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Delete unpublished draft confirmation dialog */}
      <Dialog.Root open={deleteDraftOpen} onOpenChange={setDeleteDraftOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(360px,calc(100vh-32px))] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between border-b border-edge-subtle p-5">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">{zh ? '彻底删除此草稿？' : 'Delete this draft permanently?'}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {zh ? '将移除该草稿源码、记录与底栏占位配置，此操作不可恢复。' : 'Removes draft files, local records, and layout pins. This cannot be undone.'}
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="rounded-xl bg-surface-panel p-4">
                <p className="text-sm font-medium text-fg">{app.name}</p>
                <p className="mt-1 text-xs text-fg-muted">{app.description || app.idea}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-edge-subtle p-4">
              <Dialog.Close asChild><Button>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
              <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => void onDeleteDraft()} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                {zh ? '确认删除草稿' : 'Delete draft'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
