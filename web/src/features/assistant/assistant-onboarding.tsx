import { ArrowUp, Check, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import { markFirstConnectionCelebrated } from '@/features/chat/connections/first-connect-event';
import { FirstConnectFollowupCard } from '@/features/chat/connections/first-connect-followup-card';
import { ConnectorLogo } from '@/features/connectors/components/connector-logo';
import { InstallConnectorDialog } from '@/features/connectors/components/install-connector-dialog';
import { buildInitialDraft, type InstallDraft } from '@/features/connectors/components/install-connector-draft';
import {
  fetchConnectorInstances,
  fetchStoreConnectorCatalog,
  fetchStoreConnectorInstallPlan,
  getComposioSetupStatus,
  installStoreConnector,
  startConnectorAuthorization,
  waitForActiveComposioConnection,
  type ConnectorDefinition,
  type ConnectorInstance,
  type StoreConnectorCatalogItem,
} from '@/features/connectors/connectors-api';
import {
  closeOAuthAuthorizationWindow,
  openOAuthAuthorizationUrl,
  reserveOAuthAuthorizationWindow,
} from '@/features/settings/oauth-authorization-window';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { interaction } from '@/lib/interaction';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { AssistantAvatar, type AssistantAppearance } from './assistant-avatar';
import type { AssistantRecord } from './assistant-page';

type Step = 'intro' | 'identity' | 'voice' | 'connections';
type Preset = Exclude<AssistantAppearance, 'custom'>;
type Draft = { displayName: string; appearance: Preset; voice: string | null };

const NAME_SUGGESTIONS = [
  { key: 'A', value: 'Ada' },
  { key: 'B', value: 'Loopi' },
  { key: 'C', value: 'Nova' },
] as const;

const PREFERRED_IDS = ['gmail', 'google-calendar', 'google-drive', 'github', 'linear'] as const;

function onboardingConnectorFromStoreItem(item: StoreConnectorCatalogItem, language: string): ConnectorDefinition | null {
  const manifest = item.connectorManifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const record = manifest as Record<string, unknown>;
  const runtime = record.runtime;
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return null;
  const rt = runtime as Record<string, unknown>;
  if (rt.type !== 'composio' || typeof rt.toolkit !== 'string' || rt.role !== 'toolkit') return null;
  const localized = item.localizations?.[language.startsWith('zh') ? 'zh-CN' : 'en'];
  return {
    id: item.name,
    version: item.latestVersion ?? 'store',
    displayName: localized?.displayName ?? (typeof record.displayName === 'string' ? record.displayName : item.name),
    description: localized?.description ?? (typeof record.description === 'string' ? record.description : item.description),
    category: 'automation',
    kind: 'composio',
    source: 'store',
    ...(item.branding?.iconUrl ? { branding: { logoUrl: item.branding.iconUrl, source: 'registry' as const } } : {}),
    capabilities: Array.isArray(record.capabilities)
      ? record.capabilities.filter((value): value is ConnectorDefinition['capabilities'][number] => typeof value === 'string')
      : ['tools', 'auth.oauth'],
    auth: { mode: 'oauth', provider: 'composio' },
    setup: {},
    runtime: { type: 'composio', toolkit: rt.toolkit, role: 'toolkit' },
    sourceMeta: { provider: 'composio', label: 'Composio' },
  };
}

function isConnected(instance: ConnectorInstance | undefined): boolean {
  return Boolean(
    instance?.enabled
    && (instance.status === 'connected'
      || instance.connectionStatus === 'connected'
      || instance.authStatus === 'connected'),
  );
}

type InlineAuthState = {
  connectorId: string;
  connectUrl: string | null;
  status: 'authorizing' | 'error';
  errorMessage?: string;
};

export function AssistantOnboarding({
  modelsAvailable,
  onCreated,
}: {
  modelsAvailable: boolean;
  onCreated: (record: AssistantRecord, avatarUploadFailed: boolean, initialPrompt?: string) => void;
}) {
  const language = useLocaleStore(state => state.language);
  const zh = language === 'zh';

  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<Draft>({ displayName: 'Ada', appearance: 'loopi', voice: null });
  const [nameConfirmed, setNameConfirmed] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [customName, setCustomName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [connectors, setConnectors] = useState<ConnectorDefinition[]>([]);
  const [connectorsLoading, setConnectorsLoading] = useState(true);
  const [instances, setInstances] = useState<ConnectorInstance[]>([]);
  const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);
  const [installDraft, setInstallDraft] = useState<InstallDraft | null>(null);
  const [inlineAuth, setInlineAuth] = useState<InlineAuthState | null>(null);
  const [justConnected, setJustConnected] = useState<{ connectorId: string; label: string } | null>(null);
  const [composerText, setComposerText] = useState('');

  const authAbortRef = useRef<AbortController | null>(null);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchJson<{ payload: { step: Step; draft: Draft } }>(apiUrl('/api/assistant/onboarding'))
      .then(result => {
        if (cancelled) return;
        const savedDraft = result.payload.draft;
        setDraft(savedDraft);
        if (result.payload.step === 'connections' || result.payload.step === 'voice') {
          setNameConfirmed(true);
        }
      })
      .catch(cause => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!nameConfirmed) return;
    let cancelled = false;
    setConnectorsLoading(true);
    void Promise.allSettled([
      fetchStoreConnectorCatalog({ page: 1, pageSize: 24, benefit: 'understand' }),
      fetchConnectorInstances(),
    ]).then(([catalog, current]) => {
      if (cancelled) return;
      if (catalog.status === 'fulfilled') {
        const preferred = [...PREFERRED_IDS];
        const mapped = catalog.value.items
          .flatMap(item => onboardingConnectorFromStoreItem(item, language) ?? [])
          .sort((a, b) => {
            const ai = preferred.indexOf(a.id as (typeof PREFERRED_IDS)[number]);
            const bi = preferred.indexOf(b.id as (typeof PREFERRED_IDS)[number]);
            return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
          })
          .slice(0, 5);
        setConnectors(mapped);
        setSelectedConnectorId(prev => prev ?? mapped[0]?.id ?? null);
      }
      if (current.status === 'fulfilled') setInstances(current.value);
      setConnectorsLoading(false);
    });
    return () => { cancelled = true; };
  }, [language, nameConfirmed]);

  useEffect(() => () => {
    authAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [nameConfirmed, justConnected, inlineAuth?.status]);

  const activeConnector = useMemo(
    () => connectors.find(item => item.id === selectedConnectorId) ?? connectors[0] ?? null,
    [connectors, selectedConnectorId],
  );
  const activeInstance = useMemo(
    () => (activeConnector ? instances.find(item => item.connectorId === activeConnector.id) : undefined),
    [activeConnector, instances],
  );
  const activeConnected = isConnected(activeInstance);
  const displayName = draft.displayName.trim() || 'Ada';

  const confirmName = useCallback(async (rawName: string) => {
    const cleaned = rawName.trim().slice(0, 60) || 'Ada';
    const nextDraft: Draft = { ...draft, displayName: cleaned, appearance: draft.appearance || 'loopi', voice: null };
    setDraft(nextDraft);
    setCustomName('');
    setEditingName(false);
    setNameConfirmed(true);
    setError(null);
    try {
      await fetchJson(apiUrl('/api/assistant/onboarding'), {
        method: 'PUT',
        body: JSON.stringify({ step: 'connections', draft: nextDraft }),
      });
    } catch {
      // Non-fatal: local state already reflects the chosen name.
    }
  }, [draft]);

  const finishAndCreate = useCallback(async (initialPrompt?: string) => {
    if (!modelsAvailable || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchJson<{ payload: AssistantRecord }>(apiUrl('/api/assistant'), {
        method: 'POST',
        body: JSON.stringify({
          displayName,
          appearance: draft.appearance || 'loopi',
        }),
      });
      void fetchJson(apiUrl('/api/assistant/onboarding/welcome'), { method: 'POST' }).catch(() => {});
      onCreated(response.payload, false, initialPrompt?.trim() || undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [busy, displayName, draft.appearance, modelsAvailable, onCreated]);

  const markConnected = useCallback(async (connector: ConnectorDefinition) => {
    markFirstConnectionCelebrated(connector.id);
    setInlineAuth(null);
    setJustConnected({ connectorId: connector.id, label: connector.displayName });
    try {
      setInstances(await fetchConnectorInstances());
    } catch {
      // Keep current list if refresh fails transiently.
    }
  }, []);

  const openStoreInstallDraft = useCallback(async (connector: ConnectorDefinition) => {
    try {
      const plan = await fetchStoreConnectorInstallPlan(connector.id);
      setInstallDraft(buildInitialDraft(plan.definition, {
        packageName: plan.packageName,
        version: plan.version,
        reviewHash: plan.reviewHash,
        permissions: plan.permissions,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  const handleConnectInline = useCallback(async (connector: ConnectorDefinition) => {
    setError(null);
    if (connector.runtime.type !== 'composio') {
      await openStoreInstallDraft(connector);
      return;
    }

    const existingInstance = instances.find(item => item.connectorId === connector.id);
    if (isConnected(existingInstance)) {
      await markConnected(connector);
      return;
    }

    let setupConfigured = false;
    try {
      const setup = await getComposioSetupStatus();
      setupConfigured = setup.configured;
    } catch {
      setupConfigured = false;
    }

    if (!setupConfigured) {
      await openStoreInstallDraft(connector);
      return;
    }

    authAbortRef.current?.abort();
    const controller = new AbortController();
    authAbortRef.current = controller;
    const popup = reserveOAuthAuthorizationWindow();
    setInlineAuth({ connectorId: connector.id, connectUrl: null, status: 'authorizing' });

    try {
      if (!existingInstance) {
        const plan = await fetchStoreConnectorInstallPlan(connector.id);
        await installStoreConnector(plan.packageName, {}, plan.version, plan.reviewHash);
      }
      const auth = await startConnectorAuthorization(connector.id);
      if (controller.signal.aborted) {
        closeOAuthAuthorizationWindow(popup);
        return;
      }
      if (!auth.authorizationUrl) {
        closeOAuthAuthorizationWindow(popup);
        setInlineAuth(null);
        await openStoreInstallDraft(connector);
        return;
      }
      setInlineAuth({ connectorId: connector.id, connectUrl: auth.authorizationUrl, status: 'authorizing' });
      const opened = await openOAuthAuthorizationUrl(auth.authorizationUrl, popup);
      if (!opened) {
        setInlineAuth({
          connectorId: connector.id,
          connectUrl: auth.authorizationUrl,
          status: 'authorizing',
          errorMessage: zh
            ? '浏览器拦截了授权弹窗，请点击「重新打开授权页」。'
            : 'Pop-up was blocked. Click Reopen to continue authorization.',
        });
      }
      await waitForActiveComposioConnection(
        connector.runtime.toolkit,
        auth.connectionId,
        120_000,
        auth.attemptId,
      );
      if (controller.signal.aborted) return;
      await markConnected(connector);
    } catch (cause) {
      closeOAuthAuthorizationWindow(popup);
      if (controller.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      setInlineAuth(prev => ({
        connectorId: connector.id,
        connectUrl: prev?.connectUrl ?? null,
        status: 'error',
        errorMessage: message,
      }));
    }
  }, [instances, markConnected, zh]);

  const handleReopenAuth = useCallback(async () => {
    if (!inlineAuth?.connectUrl) {
      if (activeConnector) void handleConnectInline(activeConnector);
      return;
    }
    const popup = reserveOAuthAuthorizationWindow();
    const opened = await openOAuthAuthorizationUrl(inlineAuth.connectUrl, popup);
    if (!opened) {
      closeOAuthAuthorizationWindow(popup);
      setInlineAuth(prev => prev ? {
        ...prev,
        errorMessage: zh
          ? '无法打开新窗口，请允许弹窗后重试。'
          : 'Unable to open authorization window. Allow pop-ups and try again.',
      } : prev);
    } else {
      setInlineAuth(prev => prev ? { ...prev, errorMessage: undefined } : prev);
    }
  }, [activeConnector, handleConnectInline, inlineAuth, zh]);

  if (!loaded) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-4 px-5 py-12">
        <Skeleton className="h-12 w-3/4 rounded-2xl" />
        <Skeleton className="h-36 w-full rounded-2xl" />
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    );
  }

  const authorizingThisConnector = Boolean(
    activeConnector && inlineAuth?.connectorId === activeConnector.id && inlineAuth.status === 'authorizing',
  );
  const authErrorForConnector = activeConnector && inlineAuth?.connectorId === activeConnector.id
    ? inlineAuth.errorMessage
    : undefined;
  const connectedTarget = justConnected ?? (activeConnected && activeConnector
    ? { connectorId: activeConnector.id, label: activeConnector.displayName }
    : null);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-base">
      <header className="shrink-0 border-b border-edge-subtle px-5 py-3.5 sm:px-8">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-full border border-edge-subtle bg-surface-panel">
              <AssistantAvatar appearance={draft.appearance} className="size-8" />
            </span>
            <div>
              <p className="text-sm font-semibold text-fg">{displayName}</p>
              <p className="text-xs text-fg-muted">
                {zh ? '头像与声音可随时在设置中修改' : 'Avatar & voice can be changed anytime in settings'}
              </p>
            </div>
          </div>
          <Link
            to="/chat"
            className="inline-flex min-h-9 items-center rounded-lg px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {zh ? '稍后继续' : 'Finish later'}
          </Link>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3.5 pb-6">
          {/* Greeting bubble */}
          <div className="max-w-xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3 text-sm leading-relaxed text-fg">
            {zh
              ? '你好！我是你的个人助手，可以帮你处理日常与工作事务，替你分担杂事。'
              : "Hi! I'm your personal assistant. I can help with your work and everyday life, and take things off your plate."}
          </div>

          {/* Inline naming card */}
          <section
            aria-label={zh ? '给助手起名' : 'Name your assistant'}
            className="max-w-xl rounded-2xl border border-edge bg-surface-base p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium text-fg">
                {zh
                  ? '你想怎么称呼我？以后随时都可以改。'
                  : 'What would you like to call me? You can always change this later.'}
              </p>
              {nameConfirmed && !editingName ? (
                <button
                  type="button"
                  onClick={() => { setCustomName(displayName); setEditingName(true); }}
                  className="shrink-0 text-xs text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {zh ? '修改' : 'Edit'}
                </button>
              ) : null}
            </div>

            {nameConfirmed && !editingName ? (
              <div className="mt-3 flex items-center gap-2.5">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-xs font-semibold text-on-accent">
                  A
                </span>
                <span className="text-sm font-medium text-fg">{displayName}</span>
              </div>
            ) : (
              <div className="mt-3 space-y-2.5">
                <div className="grid gap-2 sm:grid-cols-3">
                  {NAME_SUGGESTIONS.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => void confirmName(item.value)}
                      className={cn(
                        'flex items-center gap-2.5 rounded-xl border border-edge bg-surface-panel px-3 py-2 text-left text-sm font-medium text-fg',
                        'hover:border-accent/40 hover:bg-surface-hover',
                        interaction.transition,
                        interaction.focusRingPanel,
                      )}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center rounded bg-accent-soft text-[11px] font-semibold text-accent">
                        {item.key}
                      </span>
                      <span>{item.value}</span>
                    </button>
                  ))}
                </div>
                <form
                  className="flex items-center gap-2"
                  onSubmit={event => {
                    event.preventDefault();
                    if (customName.trim()) void confirmName(customName);
                  }}
                >
                  <input
                    type="text"
                    value={customName}
                    maxLength={60}
                    onChange={event => setCustomName(event.target.value)}
                    placeholder={zh ? '或输入自定义名字，例如 Jules…' : 'Or type a custom name, e.g. Jules…'}
                    aria-label={zh ? '自定义智能体名字' : 'Custom agent name'}
                    className="min-w-0 flex-1 rounded-xl border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                  <button
                    type="submit"
                    disabled={!customName.trim()}
                    className="rounded-xl bg-accent px-3.5 py-2 text-sm font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-40"
                  >
                    {zh ? '确定' : 'Confirm'}
                  </button>
                </form>
              </div>
            )}
          </section>

          {/* Post-naming progressive flow */}
          {nameConfirmed ? (
            <>
              <div className="max-w-xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3 text-sm text-fg">
                {zh ? `太好了，以后就叫我 ${displayName}！很高兴认识你。` : `${displayName} it is! Nice to meet you.`}
              </div>

              <p className="self-end text-xs text-fg-subtle">
                {zh ? `已重命名为 ${displayName}` : `Renamed to ${displayName}`}
              </p>

              <div className="max-w-xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3.5 text-sm leading-relaxed text-fg">
                <p className="font-medium">{zh ? '简单介绍一下我自己：' : 'A little about me:'}</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-fg-muted">
                  <li>
                    {zh
                      ? '你离开时，我会在你的设备上继续推进待办与后台任务。'
                      : 'I keep working while you’re away, right on your device.'}
                  </li>
                  <li>
                    {zh
                      ? '我可以连接你的常用应用（邮箱、日历、协作工具等），像你一样使用它们。'
                      : 'I connect to your apps, like email and calendar, and use them just like you do.'}
                  </li>
                </ul>
              </div>

              <div className="max-w-xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3 text-sm leading-relaxed text-fg">
                {activeConnector
                  ? (zh
                    ? `连接 ${activeConnector.displayName}，我可以立刻帮你找一件能上手处理的事。未经你批准，任何内容都不会被发送。或者直接在下方告诉我你需要什么帮助。`
                    : `Connect ${activeConnector.displayName} and I'll find something I can take care of for you right away. Nothing gets sent without your approval. Or tell me what you need help with below.`)
                  : (zh
                    ? '你可以直接在下方告诉我需要处理什么，也可以随时在设置里连接你的常用应用。'
                    : 'Tell me what you need help with below, or connect your favorite apps anytime in settings.')}
              </div>

              {/* Inline stateful connector card */}
              {connectorsLoading ? (
                <Skeleton className="h-20 max-w-xl rounded-2xl" />
              ) : activeConnector ? (
                <div className="max-w-xl space-y-2">
                  {connectors.length > 1 ? (
                    <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={zh ? '推荐连接的应用' : 'Recommended apps'}>
                      {connectors.map(item => {
                        const itemConnected = isConnected(instances.find(inst => inst.connectorId === item.id));
                        const selected = item.id === activeConnector.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={selected}
                            onClick={() => setSelectedConnectorId(item.id)}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                              selected
                                ? 'border-accent/50 bg-accent-soft text-accent'
                                : 'border-edge bg-surface-panel text-fg-muted hover:text-fg',
                            )}
                          >
                            <span>{item.displayName}</span>
                            {itemConnected ? <Check className="size-3 text-success" aria-hidden /> : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="rounded-2xl border border-edge bg-surface-panel p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <ConnectorLogo connector={activeConnector} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                          <span>{activeConnector.displayName}</span>
                          {activeConnected ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : null}
                        </p>
                        <p className="text-xs text-fg-muted">
                          {activeConnected
                            ? (zh ? '已连接 · 1 个账号' : 'Connected · 1 account')
                            : (zh ? `让 ${displayName} 使用 ${activeConnector.displayName}` : `Let ${displayName} use ${activeConnector.displayName}`)}
                        </p>
                      </div>

                      {activeConnected ? (
                        <button
                          type="button"
                          onClick={() => setInstallDraft(buildInitialDraft(activeConnector))}
                          className="rounded-full border border-edge bg-surface-base px-3.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover"
                        >
                          {zh ? '管理' : 'Manage'}
                        </button>
                      ) : !authorizingThisConnector ? (
                        <button
                          type="button"
                          onClick={() => void handleConnectInline(activeConnector)}
                          className="rounded-full bg-fg px-4 py-1.5 text-xs font-medium text-surface-base transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {zh ? '连接' : 'Connect'}
                        </button>
                      ) : null}
                    </div>

                    {authorizingThisConnector ? (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle pt-3">
                        <span className="inline-flex items-center gap-2 text-xs text-fg-muted">
                          <Loader2 className="size-3.5 animate-spin text-accent" aria-hidden />
                          {zh
                            ? `正在等待 ${activeConnector.displayName} 完成授权…`
                            : `Waiting for ${activeConnector.displayName} authorization…`}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleReopenAuth()}
                          className="rounded-full border border-edge bg-surface-base px-3 py-1 text-xs font-medium text-fg hover:bg-surface-hover"
                        >
                          {zh ? '重新打开授权页' : 'Reopen'}
                        </button>
                      </div>
                    ) : null}

                    {authErrorForConnector ? (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-danger">
                        <span>{authErrorForConnector}</span>
                        <button
                          type="button"
                          onClick={() => setInstallDraft(buildInitialDraft(activeConnector))}
                          className="text-accent hover:underline"
                        >
                          {zh ? '在弹窗中继续' : 'Open setup dialog'}
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <p className="flex items-center gap-1.5 px-1 text-xs text-fg-subtle">
                    <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
                    <span>
                      {zh
                        ? `${displayName} 涉及发送、修改或删除前都会先向你确认，随时可断开连接。`
                        : `${displayName} always asks before making changes. Disconnect at any time.`}
                    </span>
                  </p>
                </div>
              ) : null}

              {/* Auto-continuation + Read-only Suggest a first task A/B card */}
              {connectedTarget ? (
                <FirstConnectFollowupCard
                  connectorId={connectedTarget.connectorId}
                  label={connectedTarget.label}
                  language={language}
                  disabled={!modelsAvailable || busy}
                  onSuggestFirstTask={(prompt) => void finishAndCreate(prompt)}
                  onSomethingElse={() => {
                    if (modelsAvailable) {
                      composerInputRef.current?.focus();
                    }
                  }}
                />
              ) : null}
            </>
          ) : null}

          {!modelsAvailable ? (
            <div className="max-w-xl rounded-xl border border-warning/30 bg-warning/5 p-3.5 text-sm text-fg-muted">
              {zh ? '开始对话前需要一个可用模型。' : 'A compatible model is required before starting chat.'}{' '}
              <Link to="/settings/capabilities/models" className="font-medium text-accent underline">
                {zh ? '配置模型' : 'Set up a model'}
              </Link>
            </div>
          ) : null}

          {error ? <p role="alert" className="max-w-xl text-sm text-danger">{error}</p> : null}
          <div ref={scrollAnchorRef} />
        </div>
      </main>

      {/* Bottom chat composer so user can start chatting at any moment */}
      <footer className="shrink-0 border-t border-edge-subtle bg-surface-base px-4 py-3 sm:px-6">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
          <form
            className="flex items-center gap-2 rounded-2xl border border-edge bg-surface-panel px-3 py-1.5 focus-within:border-accent/50"
            onSubmit={event => {
              event.preventDefault();
              if (!modelsAvailable || busy) return;
              if (composerText.trim()) {
                void finishAndCreate(composerText);
              } else {
                void finishAndCreate();
              }
            }}
          >
            <input
              ref={composerInputRef}
              type="text"
              value={composerText}
              disabled={!modelsAvailable || busy}
              onChange={event => setComposerText(event.target.value)}
              placeholder={zh ? `发消息给 ${displayName}…` : `Message ${displayName}…`}
              aria-label={zh ? `发消息给 ${displayName}` : `Message ${displayName}`}
              className="min-w-0 flex-1 bg-transparent py-2 text-sm text-fg placeholder:text-fg-subtle focus:outline-none disabled:opacity-50"
            />
            {!composerText.trim() ? (
              <button
                type="submit"
                disabled={!modelsAvailable || busy}
                className="shrink-0 rounded-xl bg-accent px-3.5 py-2 text-xs font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-40"
              >
                {busy ? (zh ? '正在创建…' : 'Starting…') : (zh ? '直接进入对话' : 'Start chatting')}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!modelsAvailable || busy}
                aria-label={zh ? '发送并开始对话' : 'Send and start chatting'}
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-40"
              >
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />}
              </button>
            )}
          </form>
        </div>
      </footer>

      {installDraft ? (
        <InstallConnectorDialog
          draft={installDraft}
          onChange={setInstallDraft}
          onClose={() => setInstallDraft(null)}
          t={messages(language).connectorsSettings}
          onInstalled={async () => {
            const installedConnector = installDraft.connector;
            setInstallDraft(null);
            await markConnected(installedConnector);
          }}
        />
      ) : null}
    </div>
  );
}
