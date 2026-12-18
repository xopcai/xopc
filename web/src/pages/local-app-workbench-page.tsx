import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CircleCheck,
  ExternalLink,
  History,
  Loader2,
  MessageSquareCode,
  Pencil,
  Pin,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { ResourceUnavailable } from '@/components/ui/resource-unavailable';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatPage } from '@/features/chat/chat-page';
import { PageContextCaptureButton } from '@/features/chat/context/page-context-capture-button';
import {
  deleteLocalAppDraft,
  getLocalApp,
  getLocalAppFixGuidance,
  getSpacesLayout,
  installLocalApp,
  patchSpacesLayout,
  resolveLocalAppDevelopmentConversation,
  rollbackLocalApp,
  setLocalAppEnabled,
  uninstallLocalApp,
  updateLocalApp,
  validateLocalApp,
  type LocalAppDetail,
  type LocalAppDiagnostic,
  type LocalAppValidationResult,
} from '@/features/local-apps/api';
import { formatPermissionLabel } from '@/features/local-apps/app-templates';
import { localAppConversationUrl } from '@/features/local-apps/conversation';
import { LocalAppAccessPanel } from '@/features/local-apps/local-app-access-panel';
import { LocalAppPreviewFrame } from '@/features/local-apps/local-app-preview-frame';
import { localAppOpenRoute } from '@/features/local-apps/open-route';
import {
  formatLocalAppRuntimeIssue,
  parseLocalAppRuntimeMessage,
  type LocalAppRuntimeIssue,
} from '@/features/local-apps/runtime-health';
import { SpaceShareRemixPanel } from '@/features/local-apps/space-share-remix-panel';
import { formatShortMonthDateTime } from '@/lib/date-formatters';
import type { LocalAppStudioNavigationState } from '@/pages/local-apps-page';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

function InlineAppTitle({
  app,
  zh,
  onRenamed,
  onError,
}: {
  app: LocalAppDetail;
  zh: boolean;
  onRenamed: (updated: LocalAppDetail) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(app.name);
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDraftName(app.name);
  }, [app.id, app.name]);

  const commit = useCallback(async () => {
    if (renaming) return;
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === app.name) {
      setEditing(false);
      return;
    }
    setRenaming(true);
    onError(null);
    try {
      const updated = await updateLocalApp(app.id, { name: trimmed });
      await onRenamed(updated);
      setEditing(false);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRenaming(false);
    }
  }, [app.id, app.name, draftName, onError, onRenamed, renaming]);

  if (editing) {
    return (
      <input
        value={draftName}
        onChange={(event) => setDraftName(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void commit();
          } else if (event.key === 'Escape') {
            setEditing(false);
          }
        }}
        autoFocus
        disabled={renaming}
        aria-label={zh ? '编辑应用名称' : 'Edit app name'}
        className="h-8 w-48 max-w-full rounded-lg border border-accent bg-surface-panel px-2 text-sm font-semibold text-fg focus:outline-none sm:w-64"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraftName(app.name);
        setEditing(true);
      }}
      className="group flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left hover:bg-surface-hover"
      title={zh ? '点击重命名应用' : 'Click to rename app'}
    >
      <h1 className="truncate text-base font-semibold tracking-tight text-fg">{app.name}</h1>
      <Pencil className="size-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

function DesktopPinToggle({ extensionId, zh }: { extensionId: string; zh: boolean }) {
  const { data: layout, isLoading, mutate } = useSWR('spaces-layout', getSpacesLayout);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isLoading || !layout) {
    return <Skeleton className="h-9 rounded-lg" />;
  }

  const isPinned = layout.desktopPins.includes(extensionId);

  async function onToggle() {
    setSaving(true);
    setError(null);
    try {
      const next = isPinned
        ? layout!.desktopPins.filter((id) => id !== extensionId)
        : [...layout!.desktopPins, extensionId];
      const updated = await patchSpacesLayout({ desktopPins: next });
      await mutate(updated, { revalidate: false });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        variant={isPinned ? 'primary' : undefined}
        className="h-9 w-full text-xs"
        disabled={saving}
        onClick={() => void onToggle()}
      >
        <Pin className="size-3.5" />
        {isPinned
          ? (zh ? '已固定到侧栏（点击取消）' : 'Pinned to sidebar')
          : (zh ? '固定到侧栏' : 'Pin to sidebar')}
      </Button>
      {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
    </div>
  );
}

export function LocalAppWorkbenchPage() {
  const { appId } = useParams<{ appId: string }>();
  const isNew = appId === 'new';
  const { pathname, state: routeState } = useLocation();
  const navigate = useNavigate();
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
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
  const [manageOpen, setManageOpen] = useState(false);

  const [previewKey, setPreviewKey] = useState(0);
  const [checkingDraft, setCheckingDraft] = useState(false);
  const [runtimeHealth, setRuntimeHealth] = useState<'booting' | 'healthy' | 'failed' | 'timeout'>('booting');
  const [runtimeIssue, setRuntimeIssue] = useState<LocalAppRuntimeIssue | null>(null);

  const coderConversationIdsRef = useRef(new Set<string>());
  const validationTimerRef = useRef<number | null>(null);
  const previewMessageRef = useRef<((value: unknown) => void) | null>(null);
  const previewSourceHashRef = useRef<string | null>(null);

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

  // Consume initial prompt / reference screenshot passed from /apps hub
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

  // Reset all per-app transient state when navigating between apps so seeds and dialogs never leak
  useEffect(() => {
    consumedNavStateRef.current = false;
    initialBuildSessionRef.current = false;
    autoHealHashRef.current = null;
    setDraftSeed(null);
    setAutoSendSeed(null);
    setAttachmentHandoffId(undefined);
    setActionError(null);
    setJustPublished(false);
    setReviewOpen(false);
    setUninstallOpen(false);
    setDeleteDraftOpen(false);
    setManageOpen(false);
    setPreviewKey(0);
    setRuntimeHealth('booting');
    setRuntimeIssue(null);
  }, [appId]);

  const runDraftChecks = useCallback(async (refreshPreview = true): Promise<LocalAppValidationResult | null> => {
    if (!app) return null;
    setCheckingDraft(true);
    setActionError(null);
    try {
      const next = await validateLocalApp(app.id);
      if (refreshPreview) {
        const sameSource = previewSourceHashRef.current === next.sourceHash;
        previewSourceHashRef.current = next.sourceHash ?? null;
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
    previewSourceHashRef.current = null;
  }, [app?.id]);

  useEffect(() => {
    if (!validation?.sourceHash || previewSourceHashRef.current === validation.sourceHash) return;
    previewSourceHashRef.current = validation.sourceHash;
  }, [app?.id, validation?.sourceHash]);

  // Only start the 7s boot timeout once validation.sourceHash has resolved and the iframe is mounted
  useLayoutEffect(() => {
    if (!app || !validation?.sourceHash) {
      setRuntimeHealth('booting');
      setRuntimeIssue(null);
      return;
    }
    setRuntimeHealth('booting');
    setRuntimeIssue(null);
    const timeout = window.setTimeout(() => setRuntimeHealth((current) => (
      current === 'failed' ? current : 'timeout'
    )), 7_000);
    const onPreviewMessage = (value: unknown) => {
      if (value && typeof value === 'object' && 'sourceHash' in value && value.sourceHash !== validation.sourceHash) return;
      const message = parseLocalAppRuntimeMessage(value);
      if (!message) return;
      if (message.type === 'ready') {
        window.clearTimeout(timeout);
        setRuntimeHealth((current) => (current === 'failed' ? current : 'healthy'));
        return;
      }
      if (message.type === 'acceptance' || message.type === 'criteria') return;
      window.clearTimeout(timeout);
      setRuntimeIssue(message.detail);
      setRuntimeHealth('failed');
    };
    previewMessageRef.current = onPreviewMessage;
    return () => {
      window.clearTimeout(timeout);
      previewMessageRef.current = null;
    };
  }, [app, validation?.sourceHash, previewKey, previewIdentity]);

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
        return;
      }
      pushChatInstruction(guidance.prompt, true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [app, pushChatInstruction, validation?.sourceHash, zh]);

  const collectFixableDiagnostics = useCallback((): LocalAppDiagnostic[] => {
    const diagnostics: LocalAppDiagnostic[] = [
      ...(validation?.issues.map((issue) => ({ phase: 'build' as const, code: issue.code, message: issue.message })) ?? []),
      ...(runtimeIssue ? [{ phase: runtimeIssue.kind === 'runner_error' ? ('runner' as const) : ('runtime' as const), code: runtimeIssue.kind, message: formatLocalAppRuntimeIssue(runtimeIssue) }] : []),
      ...(runtimeHealth === 'timeout'
        ? [{ phase: 'boot' as const, code: 'boot_timeout', message: 'Preview did not report ready within 7 seconds.' }]
        : []),
    ];
    return diagnostics.filter((diagnostic) => diagnostic.phase !== 'runner');
  }, [runtimeHealth, runtimeIssue, validation?.issues]);

  const onAskAdaToFix = useCallback(() => {
    void continueWithFixGuidance(collectFixableDiagnostics());
  }, [collectFixableDiagnostics, continueWithFixGuidance]);

  const hasFixableIssue = validation?.status === 'failed'
    || (runtimeHealth === 'failed' && runtimeIssue?.kind !== 'runner_error');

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
      setManageOpen(false);
      setActionError(null);
      setJustPublished(false);
      setReviewOpen(true);
    } else if (result) {
      setActionError(
        result.issues[0]?.message
          ?? (zh ? '应用校验未通过，请先修复后再发布。' : 'App validation failed. Fix the issue before publishing.'),
      );
    }
  }, [runDraftChecks, zh]);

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
    if (ok) {
      setUninstallOpen(false);
      setManageOpen(false);
    }
  }

  async function onDeleteDraft() {
    if (!app) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteLocalAppDraft(app.id);
      await Promise.all([mutate('local-apps-list'), mutate('spaces-layout')]);
      setDeleteDraftOpen(false);
      setManageOpen(false);
      navigate('/apps', { replace: true });
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const handleRenamed = useCallback(async (updated: LocalAppDetail) => {
    await mutateApp(updated, { revalidate: false });
    await mutate('local-apps-list');
  }, [mutate, mutateApp]);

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

  const canPublish = Boolean(
    app
      && !busy
      && !validationLoading
      && !checkingDraft
      && validation?.status === 'healthy'
      && !(app.installationState === 'installed' && validation?.hasDraftChanges === false),
  );
  const isInstalledAndEnabled = Boolean(app && app.installationState === 'installed' && app.enabled && app.status === 'installed');

  useEffect(() => () => clearPageHeader(), [clearPageHeader]);

  useLayoutEffect(() => {
    if (isNew) return;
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
          {app ? (
            <InlineAppTitle app={app} zh={zh} onRenamed={handleRenamed} onError={setActionError} />
          ) : (
            <h1 className="truncate text-base font-semibold tracking-tight text-fg">{zh ? '应用' : 'Apps'}</h1>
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
          <Button variant="primary" className="h-9 px-3 text-xs" onClick={() => void onReviewInstall()} disabled={!canPublish}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
            {app.installationState === 'installed' ? (zh ? '发布更新' : 'Publish update') : (zh ? '发布应用' : 'Publish app')}
          </Button>
          <Button
            variant="ghost"
            className="h-9 px-2.5 text-xs"
            onClick={() => setManageOpen(true)}
            aria-label={zh ? '管理与导出' : 'Manage and export'}
          >
            <Settings2 className="size-4" />
            <span className="hidden sm:inline">{zh ? '管理' : 'Manage'}</span>
          </Button>
        </div>
      ) : null,
    });
  }, [
    app,
    busy,
    canPublish,
    checkingDraft,
    devConversationId,
    handleRenamed,
    isInstalledAndEnabled,
    isNew,
    onReviewInstall,
    setPageHeader,
    validation?.sourceHash,
    zh,
  ]);

  if (isNew) {
    return <Navigate to="/apps?focusCreate=1" replace />;
  }

  if (isLoading) {
    return (
      <div className="grid min-h-0 flex-1 gap-3 bg-surface-base p-3 lg:grid-cols-[minmax(340px,420px)_minmax(0,1fr)]">
        <Skeleton className="rounded-xl" />
        <Skeleton className="rounded-xl" />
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
    <div className="grid min-h-0 flex-1 gap-3 overflow-hidden bg-surface-base p-3 lg:grid-cols-[minmax(340px,420px)_minmax(0,1fr)]">
      {/* Left: Embedded Live Conversation with Ada */}
      <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3">
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-fg">
            <Sparkles className="size-3.5 text-accent" />
            <span className="truncate">{zh ? '与 Ada 共创' : 'Build with Ada'}</span>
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

      {/* Right: Live Preview Canvas + Auto-Heal */}
      <section className="relative flex min-h-0 flex-col overflow-hidden rounded-xl border border-edge-subtle bg-surface-panel">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-fg-muted">
            <span
              className={`size-2 shrink-0 rounded-full ${
                agentRunning
                  ? 'animate-pulse bg-accent'
                  : validation?.status === 'failed' || runtimeHealth === 'failed' || runtimeHealth === 'timeout'
                    ? 'bg-danger'
                    : validation?.status === 'healthy' && runtimeHealth === 'healthy'
                      ? 'bg-success'
                      : 'bg-fg-subtle'
              }`}
            />
            <span className="truncate">
              {agentRunning
                ? (zh ? 'Ada 正在更新应用，完成后将自动刷新预览…' : 'Ada is updating the app and will refresh preview…')
                : validation?.status === 'failed' || runtimeHealth === 'failed' || runtimeHealth === 'timeout'
                  ? (zh ? '预览运行异常' : 'Preview needs attention')
                  : runtimeHealth === 'booting'
                    ? (zh ? '正在启动实时预览' : 'Starting live preview')
                    : (zh ? '实时预览正常' : 'Live preview ready')}
            </span>
          </div>
          <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => void runDraftChecks(true)} disabled={checkingDraft}>
            {checkingDraft ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            <span className="hidden sm:inline">{zh ? '刷新' : 'Refresh'}</span>
          </Button>
        </div>

        {/* Always-visible action error banner (rename / refresh / auto-fix / publish check failures) */}
        {actionError && !manageOpen && !reviewOpen && !uninstallOpen && !deleteDraftOpen ? (
          <div role="alert" className="flex shrink-0 items-center justify-between gap-2 border-b border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" />
              <span className="truncate">{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label={zh ? '关闭提示' : 'Dismiss error'}
              className="rounded p-0.5 text-danger hover:bg-danger/10"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}

        {/* Live build progress banner while Ada is actively generating */}
        {agentRunning ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-edge-subtle bg-accent-soft/60 px-3 py-2 text-xs font-medium text-accent-fg">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{zh ? '正在生成应用并刷新实时预览…' : 'Generating app and refreshing live preview…'}</span>
          </div>
        ) : null}

        {/* Inline Auto-Heal bar when build / runtime issue detected */}
        {!agentRunning && (hasFixableIssue || runtimeIssue?.kind === 'runner_error' || runtimeHealth === 'timeout') ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" />
              <span className="truncate">
                {runtimeIssue
                  ? formatLocalAppRuntimeIssue(runtimeIssue)
                  : validation?.issues[0]?.message || (zh ? '预览未在预期时间内就绪' : 'Preview did not finish booting')}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {runtimeIssue?.kind === 'runner_error' || runtimeHealth === 'timeout' ? (
                <Button className="h-7 px-2.5 text-xs" onClick={() => setPreviewKey((value) => value + 1)}>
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

        {/* Live Preview iframe */}
        {validation?.sourceHash ? (
          <LocalAppPreviewFrame
            appId={app.id}
            sourceHash={validation.sourceHash}
            mode="sample"
            runKey={previewKey}
            title={`${app.name} preview`}
            onMessage={(value) => previewMessageRef.current?.(value)}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <Loader2 className="size-6 animate-spin text-accent" />
            <p className="text-sm font-medium text-fg">{zh ? '正在准备实时预览环境…' : 'Preparing live preview…'}</p>
          </div>
        )}
      </section>

      {/* Slide-Over Manage & Export Sheet (Radix Dialog for Escape/focus trap/a11y) */}
      <Dialog.Root
        open={manageOpen}
        onOpenChange={(open) => {
          setManageOpen(open);
          if (!open) setActionError(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-40 bg-scrim" />
          <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-[min(360px,92vw)] flex-col overflow-hidden border-l border-edge bg-surface-panel shadow-2xl focus:outline-none">
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-edge-subtle px-4">
              <Dialog.Title className="text-sm font-semibold text-fg">
                {zh ? '应用管理与蓝图导出' : 'Manage & export'}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {zh ? '管理应用发布状态、侧栏固定、脱敏蓝图导出、权限与历史版本。' : 'Manage app status, sidebar pin, blueprint export, permissions, and releases.'}
              </Dialog.Description>
              <Dialog.Close
                aria-label={zh ? '关闭管理面板' : 'Close panel'}
                className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-4" />
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
              {/* Status & lifecycle actions */}
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">{zh ? '应用状态' : 'App status'}</h2>
                    <p className="mt-1 text-xs text-fg-muted">
                      {app.installationState === 'not_installed'
                        ? (zh ? '草稿尚未发布' : 'Draft not yet published')
                        : app.enabled
                          ? (zh ? `已发布 v${app.activeVersion}` : `Live v${app.activeVersion}`)
                          : (zh ? '已停用，历史版本与数据均已保留' : 'Disabled, releases and records retained')}
                    </p>
                  </div>
                  <span className={`mt-1 size-2.5 rounded-full ${app.enabled ? 'bg-success' : 'bg-fg-subtle'}`} aria-hidden />
                </div>

                <div className="mt-3 flex flex-col gap-2">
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
                        onClick={() => { setActionError(null); setUninstallOpen(true); }}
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
                      onClick={() => { setActionError(null); setDeleteDraftOpen(true); }}
                      disabled={busy}
                    >
                      <Trash2 className="size-3.5" />{zh ? '删除未发布草稿' : 'Delete draft'}
                    </Button>
                  )}
                </div>
              </div>

              {/* Desktop Sidebar Pin */}
              {app.installationState === 'installed' ? (
                <div className="border-t border-edge-subtle pt-4">
                  <DesktopPinToggle extensionId={app.extensionId} zh={zh} />
                </div>
              ) : null}

              {/* Blueprint Export (includes its own top border) */}
              <SpaceShareRemixPanel appId={app.id} zh={zh} />

              {/* Human-readable permissions & installed data access */}
              <div className="border-t border-edge-subtle pt-4">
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
                {app.installationState === 'installed' ? (
                  <LocalAppAccessPanel extensionId={app.extensionId} name={app.name} zh={zh} />
                ) : null}
              </div>

              {/* Release history */}
              <div className="border-t border-edge-subtle pt-4">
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
                            {release.isActive ? (
                              <span className="rounded-full bg-success-soft px-1.5 py-0.5 text-[10px] text-success">
                                {zh ? '当前' : 'Live'}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 truncate text-[10px] text-fg-subtle">
                            {formatShortMonthDateTime(release.createdAt, language)}
                          </p>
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

              {actionError ? <p className="text-xs leading-5 text-danger" role="alert">{actionError}</p> : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Publish & Post-Publish Pin Dialog */}
      <Dialog.Root
        open={reviewOpen}
        onOpenChange={(open) => {
          setReviewOpen(open);
          if (!open) {
            setJustPublished(false);
            setActionError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(520px,calc(100vh-32px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            {justPublished ? (
              <>
                <div className="flex items-start justify-between border-b border-edge-subtle p-5">
                  <div>
                    <Dialog.Title className="flex items-center gap-2 text-base font-semibold text-fg">
                      <CircleCheck className="size-5 text-success" />
                      {zh ? '应用已发布成功' : 'App published'}
                    </Dialog.Title>
                    <Dialog.Description className="mt-1 text-sm text-fg-muted">
                      {zh ? '你可以将它固定到侧栏，或直接打开使用。' : 'Pin it to your sidebar or open it right away.'}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <DesktopPinToggle extensionId={app.extensionId} zh={zh} />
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
                      {zh ? '发布后立即生效，并自动保留可随时回滚的历史版本。' : 'Publishing makes this version live immediately with one-click rollback.'}
                    </Dialog.Description>
                  </div>
                  <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <div className="rounded-xl border border-edge-subtle bg-surface-panel p-4">
                    <h3 className="text-sm font-semibold text-fg">{app.name}</h3>
                    <p className="mt-1 text-xs text-fg-muted">{app.description || app.idea}</p>
                  </div>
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
                  {actionError ? <p className="mt-3 text-xs leading-5 text-danger" role="alert">{actionError}</p> : null}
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
      <Dialog.Root
        open={uninstallOpen}
        onOpenChange={(open) => {
          setUninstallOpen(open);
          if (!open) setActionError(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(400px,calc(100vh-32px))] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between border-b border-edge-subtle p-5">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">{zh ? '卸载当前应用？' : 'Uninstall this app?'}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {zh ? '应用会从侧栏移除，但源码、版本历史和本地数据都会保留。' : 'The app leaves your sidebar while its source, release history, and records remain.'}
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="rounded-xl bg-surface-panel p-4">
                <p className="text-sm font-medium text-fg">{app.name}</p>
                <p className="mt-1 text-xs text-fg-muted">{zh ? '之后可从任意保留版本重新发布。' : 'You can republish any retained release later.'}</p>
              </div>
              {actionError ? <p className="mt-3 text-xs leading-5 text-danger" role="alert">{actionError}</p> : null}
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
      <Dialog.Root
        open={deleteDraftOpen}
        onOpenChange={(open) => {
          setDeleteDraftOpen(open);
          if (!open) setActionError(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(360px,calc(100vh-32px))] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between border-b border-edge-subtle p-5">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">{zh ? '彻底删除此草稿？' : 'Delete this draft permanently?'}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {zh ? '将移除该草稿源码、记录与侧栏固定配置，此操作不可恢复。' : 'Removes draft files, local records, and layout pins. This cannot be undone.'}
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover"><X className="size-4" /></Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="rounded-xl bg-surface-panel p-4">
                <p className="text-sm font-medium text-fg">{app.name}</p>
                <p className="mt-1 text-xs text-fg-muted">{app.description || app.idea}</p>
              </div>
              {actionError ? <p className="mt-3 text-xs leading-5 text-danger" role="alert">{actionError}</p> : null}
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
