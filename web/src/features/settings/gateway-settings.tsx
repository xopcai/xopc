import {
  AlertCircle,
  ArrowUpRight,
  KeyRound,
  Loader2,
  Lock,
  Network,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { NumberInput } from '@/components/ui/number-input';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SecretInput } from '@/components/ui/secret-input';
import { useDesktopGatewayConnection } from '@/features/gateway/use-desktop-gateway-connection';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { DesktopGatewayConnection } from '@/features/settings/desktop-gateway-connection';
import {
  fetchGatewayCorsOriginCandidates,
  fetchGatewayListener,
  GATEWAY_LISTENER_KEY,
  gatewaySettingsRequireRestart,
  normalizeGatewayFromConfig,
  patchGatewaySettings,
  revealGatewayAuthSecret,
  validateGatewaySettings,
  type GatewaySettingsState,
} from '@/features/settings/gateway-config-api';
import { GatewayOutboundProxySettings } from '@/features/settings/gateway-outbound-proxy-settings';
import { GatewaySecurityAuditCard } from '@/features/settings/gateway-security-audit-card';
import { GatewaySettingsDisclosure } from '@/features/settings/gateway-settings-disclosure';
import { MAX_CHANNEL_DEFER_LIST_SIZE } from '@/features/settings/gateway-settings.types';
import { SettingsAdvancedGate } from '@/features/settings/settings-advanced-gate';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { SettingsPageSkeleton } from '@/features/settings/settings-loading-skeleton';
import {
  SettingsPageFrame,
  SettingsPageHeader,
  SettingsTabPanel,
} from '@/features/settings/settings-page-layout';
import { useGatewaySettingsTabGuard } from '@/features/settings/use-settings-tab-guard';
import { restartGatewayAfterConfigChange } from '@/features/tunnel/gateway-restart';
import { messages, type GatewaySettingsMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { interaction } from '@/lib/interaction';
import { secretInputLabelsFromGateway } from '@/lib/secret-input-labels';
import { uiPatchReducer } from '@/lib/settings-form-draft';
import { docsGuidePageUrl } from '@/navigation';
import {
  type GatewaySettingsTabId,
  visibleGatewaySettingsTabs,
} from '@/navigation/settings-field-visibility';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useSettingsModeStore } from '@/stores/settings-mode-store';

function inputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg',
    'placeholder:text-fg-subtle',
    settingsInputFocusClass,
    'dark:border-edge',
  );
}

const GATEWAY_SETTINGS_TABS: readonly GatewaySettingsTabId[] = [
  'network',
  'security',
];

const GATEWAY_SETTINGS_TAB_ICONS: Record<GatewaySettingsTabId, LucideIcon> = {
  network: Network,
  security: Shield,
};

function parseGatewaySettingsTab(raw: string | null): GatewaySettingsTabId {
  if (raw === 'security' || raw === 'access') return 'security';
  if (raw === 'network' || raw === 'proxy' || raw === 'advanced') return 'network';
  return 'network';
}

function gatewaySettingsTabLabel(g: GatewaySettingsMessages, tab: GatewaySettingsTabId): string {
  if (tab === 'network') return g.tabNetwork;
  return g.tabSecurity;
}

function hostLabel(origin: string | undefined): string {
  if (!origin) return '';
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function summarizeBindAccess(
  form: GatewaySettingsState,
  zh: boolean,
): string {
  switch (form.bind) {
    case 'loopback':
      return zh
        ? `当前仅本机可访问（127.0.0.1:${form.port}）`
        : `Local computer only (127.0.0.1:${form.port})`;
    case 'lan':
      return zh
        ? `当前局域网内设备可访问（0.0.0.0:${form.port}）`
        : `Accessible on local network (0.0.0.0:${form.port})`;
    case 'tailnet':
      return zh
        ? `当前通过 Tailscale 内网监听（端口 ${form.port}）`
        : `Listening on Tailscale tailnet (port ${form.port})`;
    case 'custom':
      return zh
        ? `当前监听自定义地址（${form.customBindHost || '—'}:${form.port}）`
        : `Listening on custom address (${form.customBindHost || '—'}:${form.port})`;
    case 'auto':
      return zh
        ? `当前自动选择监听接口（端口 ${form.port}）`
        : `Automatic listen interface (port ${form.port})`;
  }
}

type GatewayFormDraft = {
  form: GatewaySettingsState | null;
  baseline: GatewaySettingsState | null;
  appliedBaseline: GatewaySettingsState | null;
};

type GatewayFormAction =
  | { type: 'reset' }
  | { type: 'init-applied'; value: GatewaySettingsState }
  | { type: 'sync'; value: GatewaySettingsState }
  | { type: 'set-form'; updater: (prev: GatewaySettingsState) => GatewaySettingsState }
  | { type: 'discard' }
  | { type: 'saved'; value: GatewaySettingsState };

function gatewayFormReducer(state: GatewayFormDraft, action: GatewayFormAction): GatewayFormDraft {
  switch (action.type) {
    case 'reset':
      return { form: null, baseline: null, appliedBaseline: null };
    case 'init-applied':
      return { ...state, appliedBaseline: structuredClone(action.value) };
    case 'sync': {
      const snapshot = structuredClone(action.value);
      return { form: snapshot, baseline: structuredClone(snapshot), appliedBaseline: state.appliedBaseline };
    }
    case 'set-form':
      return state.form ? { ...state, form: action.updater(state.form) } : state;
    case 'discard':
      return state.baseline ? { ...state, form: structuredClone(state.baseline) } : state;
    case 'saved': {
      const snapshot = structuredClone(action.value);
      return { form: snapshot, baseline: structuredClone(snapshot), appliedBaseline: state.appliedBaseline };
    }
  }
}

type GatewayUi = {
  saving: boolean;
  error: string | null;
  saveOk: boolean;
  auditRefreshToken: number;
  restarting: boolean;
  restartConfirmOpen: boolean;
};

const initialGatewayUi: GatewayUi = {
  saving: false,
  error: null,
  saveOk: false,
  auditRefreshToken: 0,
  restarting: false,
  restartConfirmOpen: false,
};

export function GatewaySettingsPanel() {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const m = messages(language);
  const [searchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');

  // Preserve bookmarks and deep links for tabs promoted to standalone pages.
  if (rawTab === 'mcp-server') {
    return <Navigate to="/settings/mcp-server" replace />;
  }
  if (rawTab === 'updates') {
    return <Navigate to="/settings/updates" replace />;
  }

  const hasDesktopConnection = Boolean(typeof window !== 'undefined' && window.electronAPI?.gateway?.connection);
  const subtitle = zh
    ? '查看当前连接，管理网关的网络与安全设置。'
    : 'View your current connection and manage the Gateway’s network and security settings.';

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader
        title={m.settingsSections.gateway}
        subtitle={subtitle}
        docsLink={docsGuidePageUrl(language, 'gateway')}
        docsLabel={m.gatewaySettings.docsLink}
      />
      {hasDesktopConnection ? <DesktopGatewayConnection /> : null}
      <GatewayServerSettingsPanel />
    </SettingsPageFrame>
  );
}

function WebGatewayConnectionSummary({
  baseUrl,
  onRetry,
  onOpenTokenDialog,
}: {
  baseUrl: string;
  onRetry: () => void;
  onOpenTokenDialog: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const g = messages(language).gatewaySettings;

  return (
    <SettingsFormSection className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <SettingsFormSectionHeader
          icon={Server}
          title={zh ? '当前连接' : 'Current connection'}
          className="mb-0 min-w-0 flex-1 basis-52 [&_p]:font-mono [&_p]:[overflow-wrap:anywhere]"
          titleAccessory={<span className="text-xs text-fg-muted">{zh ? '浏览器' : 'Browser'}</span>}
          subtitle={baseUrl}
        />
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" onClick={onRetry}>
            <RefreshCw className="size-3.5" aria-hidden />
            {g.retry}
          </Button>
          <Button variant="tonal" onClick={onOpenTokenDialog}>
            <KeyRound className="size-3.5" aria-hidden />
            {g.updateToken}
          </Button>
        </div>
      </div>
      <p className="text-xs text-fg-muted">
        {zh ? '连接凭据仅用于当前浏览器。' : 'Connection credentials apply to this browser only.'}
      </p>
    </SettingsFormSection>
  );
}

function GatewayServerSettingsPanel() {
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const { data: desktopConnection } = useDesktopGatewayConnection();
  const hasDesktopConnection = Boolean(typeof window !== 'undefined' && window.electronAPI?.gateway?.connection);
  const remote = desktopConnection?.mode === 'remote';
  const remoteHost = hostLabel(desktopConnection?.origin || desktopConnection?.remoteOrigin);
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const m = messages(language);
  const g = m.gatewaySettings;
  const [searchParams, setSearchParams] = useSearchParams();
  const settingsMode = useSettingsModeStore((s) => s.mode);
  const setSettingsMode = useSettingsModeStore((s) => s.setMode);
  const showAdvanced = settingsMode === 'advanced';
  const activeTab = parseGatewaySettingsTab(searchParams.get('tab'));
  const editingListener = activeTab === 'network' && searchParams.get('edit') === 'listener';
  const showListenerFields = showAdvanced || editingListener;
  const visibleTabs = useMemo(
    () => visibleGatewaySettingsTabs(GATEWAY_SETTINGS_TABS, settingsMode),
    [settingsMode],
  );

  const setActiveTab = useCallback(
    (tab: GatewaySettingsTabId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tab === 'network') next.delete('tab');
          else next.set('tab', tab);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  useGatewaySettingsTabGuard(activeTab, setActiveTab);

  const token = useGatewayStore((st) => st.conversationId);
  const tokenExpired = useGatewayStore((st) => st.tokenExpired);
  const openTokenDialog = useGatewayStore((st) => st.openTokenDialog);
  const hasToken = Boolean(token);

  const [formDraft, dispatchForm] = useReducer(gatewayFormReducer, {
    form: null,
    baseline: null,
    appliedBaseline: null,
  });
  const form = formDraft.form;
  const baseline = formDraft.baseline;
  const appliedBaseline = formDraft.appliedBaseline;
  const [ui, dispatchUi] = useReducer(uiPatchReducer<GatewayUi>, initialGatewayUi);
  const {
    saving,
    error,
    saveOk,
    auditRefreshToken,
    restarting,
    restartConfirmOpen,
  } = ui;
  const dirtyRef = useRef(false);
  const trackedParsedRef = useRef<GatewaySettingsState | null>(null);
  const appliedBaselineInitializedRef = useRef(false);

  const { data, error: swrError, isLoading, mutate } = useGatewayConfigSwr(hasToken);
  const { data: listener } = useSWR(hasToken && editingListener ? GATEWAY_LISTENER_KEY : null, fetchGatewayListener);
  const corsCandidates = useSWR(
    hasToken && form && showListenerFields ? ['gateway-cors-origin-candidates', form.port] : null,
    ([, port]) => fetchGatewayCorsOriginCandidates(port),
    { revalidateOnFocus: false },
  );

  const parsed = useMemo(
    () =>
      data?.payload?.config !== undefined
        ? structuredClone(normalizeGatewayFromConfig(data.payload.config))
        : null,
    [data],
  );

  if (!hasToken) {
    if (trackedParsedRef.current !== null || appliedBaselineInitializedRef.current) {
      trackedParsedRef.current = null;
      appliedBaselineInitializedRef.current = false;
      dispatchForm({ type: 'reset' });
      dirtyRef.current = false;
    }
  } else if (parsed !== null) {
    if (!appliedBaselineInitializedRef.current) {
      appliedBaselineInitializedRef.current = true;
      dispatchForm({ type: 'init-applied', value: parsed });
    }
    if (!dirtyRef.current && trackedParsedRef.current !== parsed) {
      trackedParsedRef.current = parsed;
      dispatchForm({ type: 'sync', value: parsed });
      dispatchUi({ type: 'patch', patch: { saveOk: false } });
    }
  }

  const loading = Boolean(hasToken && isLoading && data === undefined && !swrError);
  const fetchError =
    swrError instanceof Error ? swrError.message : swrError ? String(swrError) : null;

  const dirty = useMemo(() => {
    if (!form || !baseline) return false;
    return JSON.stringify(form) !== JSON.stringify(baseline);
  }, [form, baseline]);

  const showRestartPrompt = useMemo(() => {
    if (editingListener && baseline?.bind === 'lan' && listener?.localOnly) return true;
    if (!baseline || !appliedBaseline) return false;
    return gatewaySettingsRequireRestart(appliedBaseline, baseline);
  }, [appliedBaseline, baseline, editingListener, listener?.localOnly]);

  const patchForm = useCallback((updater: (prev: GatewaySettingsState) => GatewaySettingsState) => {
    dirtyRef.current = true;
    dispatchForm({ type: 'set-form', updater });
    dispatchUi({ type: 'patch', patch: { saveOk: false } });
  }, []);

  const updateAuth = useCallback((patch: Partial<GatewaySettingsState['auth']>) => {
    patchForm((f) => ({ ...f, auth: { ...f.auth, ...patch } }));
  }, [patchForm]);

  const updateCorsOrigins = useCallback((corsOrigins: string[]) => {
    patchForm((f) => ({ ...f, corsOrigins }));
  }, [patchForm]);

  const updateBind = useCallback((bind: GatewaySettingsState['bind']) => {
    patchForm((f) => ({ ...f, bind }));
  }, [patchForm]);

  const updateCustomBindHost = useCallback((customBindHost: string) => {
    patchForm((f) => ({ ...f, customBindHost, bind: 'custom' }));
  }, [patchForm]);

  const updatePort = useCallback((port: number) => {
    patchForm((f) => ({ ...f, port }));
  }, [patchForm]);

  const updateRateLimit = useCallback((patch: Partial<GatewaySettingsState['auth']['rateLimit']>) => {
    patchForm((f) => ({
      ...f,
      auth: { ...f.auth, rateLimit: { ...f.auth.rateLimit, ...patch } },
    }));
  }, [patchForm]);

  const updateChannelConnectDeferMode = useCallback(
    (channelConnectDeferMode: GatewaySettingsState['channelConnectDeferMode']) => {
      patchForm((f) => ({ ...f, channelConnectDeferMode }));
    },
    [patchForm],
  );

  const updateChannelConnectDeferIds = useCallback((channelConnectDeferIds: string[]) => {
    patchForm((f) => ({ ...f, channelConnectDeferIds }));
  }, [patchForm]);

  const updateChannelConnectDeferSkipIds = useCallback((channelConnectDeferSkipIds: string[]) => {
    patchForm((f) => ({ ...f, channelConnectDeferSkipIds }));
  }, [patchForm]);

  const updateTrustedProxies = useCallback((trustedProxies: string[]) => {
    patchForm((f) => ({ ...f, trustedProxies }));
  }, [patchForm]);

  const updateTrustedProxy = useCallback((patch: Partial<GatewaySettingsState['auth']['trustedProxy']>) => {
    patchForm((f) => ({
      ...f,
      auth: { ...f.auth, trustedProxy: { ...f.auth.trustedProxy, ...patch } },
    }));
  }, [patchForm]);

  const updateSecurityStrict = useCallback((securityStrict: boolean) => {
    patchForm((f) => ({ ...f, securityStrict }));
  }, [patchForm]);

  const updateAllowRealIpFallback = useCallback((allowRealIpFallback: boolean) => {
    patchForm((f) => ({ ...f, allowRealIpFallback }));
  }, [patchForm]);

  const updateDangerouslyAllowHostHeaderOriginFallback = useCallback(
    (dangerouslyAllowHostHeaderOriginFallback: boolean) => {
      patchForm((f) => ({ ...f, dangerouslyAllowHostHeaderOriginFallback }));
    },
    [patchForm],
  );

  const save = useCallback(async () => {
    if (!form || saving) return;
    const validationError = validateGatewaySettings(form, g);
    if (validationError) {
      dispatchUi({ type: 'patch', patch: { error: validationError } });
      return;
    }
    dispatchUi({ type: 'patch', patch: { saving: true, error: null, saveOk: false } });
    try {
      await patchGatewaySettings(form, g);
      dirtyRef.current = false;
      dispatchForm({ type: 'saved', value: form });
      dispatchUi({
        type: 'patch',
        patch: { saveOk: true, auditRefreshToken: auditRefreshToken + 1 },
      });
    } catch (e) {
      dispatchUi({ type: 'patch', patch: { error: e instanceof Error ? e.message : g.saveError } });
    } finally {
      dispatchUi({ type: 'patch', patch: { saving: false } });
    }
  }, [auditRefreshToken, form, g, saving]);

  const discard = useCallback(() => {
    if (!baseline) return;
    dirtyRef.current = false;
    dispatchForm({ type: 'discard' });
    dispatchUi({ type: 'patch', patch: { error: null, saveOk: false } });
  }, [baseline]);

  const authSecretLabels = secretInputLabelsFromGateway(g);

  const executeRestart = useCallback(async () => {
    if (restarting) return;
    dispatchUi({ type: 'patch', patch: { restarting: true, restartConfirmOpen: false } });
    try {
      const res = await restartGatewayAfterConfigChange();
      if (res.ok) {
        window.dispatchEvent(new Event('gateway-restart-initiated'));
      } else {
        dispatchUi({ type: 'patch', patch: { error: res.message || g.restartGatewayFailed } });
      }
    } catch (e) {
      dispatchUi({
        type: 'patch',
        patch: { error: e instanceof Error ? e.message : String(e) },
      });
    } finally {
      dispatchUi({ type: 'patch', patch: { restarting: false } });
    }
  }, [restarting, g.restartGatewayFailed]);

  const connectionSummary = !hasDesktopConnection ? (
    <WebGatewayConnectionSummary
      baseUrl={baseUrl}
      onRetry={() => void mutate()}
      onOpenTokenDialog={openTokenDialog}
    />
  ) : null;

  if (loading || !hasToken || !form) {
    return (
      <div className="space-y-6">
        {connectionSummary}
        <section className="space-y-3" aria-label={zh ? '服务设置' : 'Server settings'}>
          {loading ? <SettingsPageSkeleton sections={3} /> : !hasToken ? (
            <p className="text-sm text-fg-muted">{tokenExpired ? g.tokenExpired : g.needToken}</p>
          ) : (
            <>
              <p className="text-sm text-fg-muted" role="alert">{error ?? fetchError ?? g.loadError}</p>
              <Button variant="tonal" onClick={() => void mutate()}>{g.retry}</Button>
            </>
          )}
        </section>
      </div>
    );
  }

  const serverHeading = remote
    ? (zh
        ? `远端服务设置${remoteHost ? ` · ${remoteHost}` : ''}`
        : `Remote server settings${remoteHost ? ` · ${remoteHost}` : ''}`)
    : hasDesktopConnection
      ? (zh ? '本地服务设置' : 'Local server settings')
      : (zh ? '服务设置' : 'Server settings');

  const serverSubtitle = remote
    ? (zh ? '设置适用于连接到远端网关的所有设备。' : 'Applies to all devices on the remote Gateway.')
    : (zh ? '设置适用于连接到此网关的所有设备。' : 'Applies to all devices on this Gateway.');

  return (
    <div className="@container space-y-5">
      {connectionSummary}
      <section className="space-y-4" aria-label={serverHeading}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <GatewaySettingsTabNav g={g} activeTab={activeTab} visibleTabs={visibleTabs} onChange={setActiveTab} />
          <p className="text-xs leading-relaxed text-fg-muted">{serverSubtitle}</p>
        </div>

        {tokenExpired ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-danger-soft px-4 py-3" role="alert">
            <p className="flex items-start gap-2 text-sm text-danger-fg">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {g.tokenExpired}
            </p>
            <Button variant="tonal" onClick={openTokenDialog}>{g.updateToken}</Button>
          </div>
        ) : null}

        <ConfirmDialog
          open={restartConfirmOpen}
          title={g.restartGatewayButton}
          description={g.restartGatewayConfirm}
          confirmLabel={g.restartGatewayButton}
          cancelLabel={g.discard}
          destructive
          onConfirm={() => void executeRestart()}
          onCancel={() => dispatchUi({ type: 'patch', patch: { restartConfirmOpen: false } })}
        />

        <GatewayTabPanel id="network" activeTab={activeTab}>
          <SettingsFormSection>
            <SettingsFormSectionHeader
              icon={Network}
              title={zh ? '可访问范围与端口' : 'Access scope & port'}
              subtitle={showListenerFields ? g.listenHint : undefined}
              trailing={editingListener ? (
                <Link to="/settings/remote-access?tab=lan" className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline">
                  {m.remoteAccess.lan.backToLan}<ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
              ) : undefined}
            />

            {!showListenerFields ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-fg">{summarizeBindAccess(form, zh)}</p>
                  <Link
                    to="/settings/remote-access"
                    className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline"
                  >
                    {zh ? '前往远程访问' : 'Open Remote access'}
                    <ArrowUpRight className="size-3" aria-hidden />
                  </Link>
                </div>
                <Button type="button" variant="ghost" onClick={() => setSettingsMode('advanced')}>
                  {zh ? '修改监听与端口' : 'Edit listener & port'}
                </Button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid gap-3 @md:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-fg" htmlFor="gateway-bind-mode">
                      {g.bindMode}
                    </label>
                    <Select
                      id="gateway-bind-mode"
                      className="w-full"
                      value={form.bind}
                      onChange={(event) => updateBind(event.target.value as GatewaySettingsState['bind'])}
                    >
                      <SelectOption value="loopback">{g.bindLoopback}</SelectOption>
                      <SelectOption value="lan">{g.bindLan}</SelectOption>
                      <SelectOption value="tailnet">{g.bindTailnet}</SelectOption>
                      <SelectOption value="auto">{g.bindAuto}</SelectOption>
                      <SelectOption value="custom">{g.bindCustom}</SelectOption>
                    </Select>
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-fg" htmlFor="gateway-listen-port">
                      {g.listenPort}
                    </label>
                    <NumberInput
                      id="gateway-listen-port"
                      type="number"
                      min={1}
                      max={65535}
                      className={cn(inputClassName(), 'font-mono text-xs')}
                      value={form.port}
                      onChange={(event) => {
                        const nextPort = Number(event.target.value);
                        updatePort(
                          Number.isFinite(nextPort)
                            ? Math.max(1, Math.min(65535, Math.floor(nextPort)))
                            : form.port,
                        );
                      }}
                    />
                  </div>
                  {form.bind === 'custom' ? (
                    <div className="@md:col-span-2">
                      <label className="mb-1 block text-sm font-medium text-fg" htmlFor="gateway-custom-bind-host">
                        {g.customBindHost}
                      </label>
                      <input
                        id="gateway-custom-bind-host"
                        className={cn(inputClassName(), 'font-mono text-xs')}
                        value={form.customBindHost}
                        onChange={(event) => updateCustomBindHost(event.target.value)}
                        placeholder={g.customBindHostPlaceholder}
                        autoComplete="off"
                      />
                    </div>
                  ) : null}
                </div>

                <GatewaySettingsDisclosure title={g.corsOrigins}>
                  <CorsOriginsField
                    g={g}
                    zh={zh}
                    origins={form.corsOrigins}
                    candidates={corsCandidates.data ?? []}
                    onChange={updateCorsOrigins}
                  />
                </GatewaySettingsDisclosure>
                {form.corsOrigins.includes('*') ? (
                  <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg" role="status">
                    {g.corsOriginsWildcardWarning}
                  </p>
                ) : null}
              </div>
            )}
          </SettingsFormSection>

          <GatewayOutboundProxySettings
            value={form.outboundProxy}
            g={g}
            onChange={(outboundProxy) => patchForm((current) => ({ ...current, outboundProxy }))}
          />

          <SettingsAdvancedGate>
            <SettingsFormSection className="py-2">
              <GatewaySettingsDisclosure icon={SlidersHorizontal} title={g.channelConnectDeferMode} hint={g.advancedSectionHint}>
                <GatewayStartupFields
                  g={g}
                  zh={zh}
                  form={form}
                  onDeferModeChange={updateChannelConnectDeferMode}
                  onDeferIdsChange={updateChannelConnectDeferIds}
                  onSkipIdsChange={updateChannelConnectDeferSkipIds}
                />
              </GatewaySettingsDisclosure>
            </SettingsFormSection>
          </SettingsAdvancedGate>
        </GatewayTabPanel>

        <GatewayTabPanel id="security" activeTab={activeTab}>
          <GatewaySecurityAuditCard enabled={hasToken} refreshToken={auditRefreshToken} />

          <SettingsFormSection>
            <SettingsFormSectionHeader
              icon={Lock}
              title={zh ? '服务访问保护' : 'Server access protection'}
              subtitle={
                zh
                  ? '控制连入此服务的客户端需要如何验证身份。修改服务端密钥后，已连接的设备需同步更新凭据。'
                  : 'Controls how clients authenticate to this Gateway. Changing the server secret requires updating client credentials.'
              }
            />

            <div className="space-y-4">
              {form.auth.mode === 'none' ? (
                <p className="rounded-lg bg-warning-soft px-3.5 py-2.5 text-xs text-warning-fg" role="status">
                  {g.authModeNone}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <label className="text-sm font-medium text-fg" htmlFor="gateway-auth-mode">
                  {g.authMode}
                </label>
                <Select
                  id="gateway-auth-mode"
                  value={form.auth.mode}
                  onChange={(event) => updateAuth({ mode: event.target.value as GatewaySettingsState['auth']['mode'] })}
                  className="w-full max-w-sm"
                >
                  <SelectOption value="token">{g.authModeToken}</SelectOption>
                  <SelectOption value="password">{g.authModePassword}</SelectOption>
                  {showAdvanced || form.auth.mode === 'trusted-proxy' || form.auth.mode === 'none' ? (
                    <>
                      <SelectOption value="trusted-proxy">{g.authModeTrustedProxy}</SelectOption>
                      <SelectOption value="none">{g.authModeNoneLabel}</SelectOption>
                    </>
                  ) : null}
                </Select>
              </div>

              {form.auth.mode === 'token' ? (
                <SecretCredentialField
                  id="gateway-access-token"
                  label={g.accessToken}
                  help={g.tokenHelp}
                  placeholder={g.tokenPlaceholder}
                  value={form.auth.token}
                  labels={authSecretLabels}
                  reveal={() => revealGatewayAuthSecret('token').then((payload) => payload.secret)}
                  loadFailedLabel={g.saveError}
                  onChange={(tokenValue) => updateAuth({ token: tokenValue })}
                />
              ) : null}

              {form.auth.mode === 'password' ? (
                <SecretCredentialField
                  id="gateway-auth-password"
                  label={g.authPassword}
                  help={g.authPasswordHelp}
                  placeholder={g.authPasswordPlaceholder}
                  value={form.auth.password}
                  labels={authSecretLabels}
                  reveal={() => revealGatewayAuthSecret('password').then((payload) => payload.secret)}
                  loadFailedLabel={g.saveError}
                  onChange={(passwordValue) => updateAuth({ password: passwordValue })}
                />
              ) : null}
            </div>
          </SettingsFormSection>

          <SettingsAdvancedGate>
            <SettingsFormSection className="divide-y divide-edge-subtle py-2">
              {form.auth.mode !== 'none' ? (
                <GatewaySettingsDisclosure icon={Shield} title={g.rateLimitTitle} hint={g.rateLimitHint}>
                  <AuthRateLimitFields
                    g={g}
                    rateLimit={form.auth.rateLimit}
                    securityStrict={form.securityStrict}
                    onChange={updateRateLimit}
                    onSecurityStrictChange={updateSecurityStrict}
                  />
                </GatewaySettingsDisclosure>
              ) : null}

              <GatewaySettingsDisclosure
                icon={ShieldCheck}
                title={zh ? '反向代理安全' : 'Reverse-proxy security'}
                hint={zh ? '用于 Nginx、Caddy 等反向代理部署。' : 'For deployments behind a reverse proxy such as Nginx or Caddy.'}
                open={form.auth.mode === 'trusted-proxy' || form.dangerouslyAllowHostHeaderOriginFallback}
              >
                <Link
                  to="/settings/remote-access?tab=reverse-proxy"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline"
                >
                  {zh ? '配置公网反代地址' : 'Configure public URL'}
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
                {form.auth.mode === 'trusted-proxy' ? (
                  <TrustedProxyAuthFields
                    g={g}
                    zh={zh}
                    form={form}
                    onTrustedProxyChange={updateTrustedProxy}
                    onTrustedProxiesChange={updateTrustedProxies}
                    onAllowRealIpFallbackChange={updateAllowRealIpFallback}
                  />
                ) : null}

                <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
                  <input
                    type="checkbox"
                    className="ui-checkbox mt-0.5"
                    checked={form.dangerouslyAllowHostHeaderOriginFallback}
                    onChange={(e) => updateDangerouslyAllowHostHeaderOriginFallback(e.target.checked)}
                  />
                  <span>
                    <span className="font-medium">{g.dangerouslyAllowHostHeaderOriginFallback}</span>
                    <span className="mt-0.5 block text-xs text-fg-subtle">
                      {g.dangerouslyAllowHostHeaderOriginFallbackHint}
                    </span>
                  </span>
                </label>

                {form.dangerouslyAllowHostHeaderOriginFallback ? (
                  <p className="rounded-lg bg-warning-soft px-3.5 py-2.5 text-xs text-warning-fg" role="status">
                    {g.dangerouslyAllowHostHeaderOriginFallbackWarning}
                  </p>
                ) : null}
              </GatewaySettingsDisclosure>
            </SettingsFormSection>
          </SettingsAdvancedGate>
        </GatewayTabPanel>

        {dirty || saveOk || error || showRestartPrompt ? (
          <div className="sticky bottom-0 z-10 space-y-2 border-t border-edge-subtle bg-surface-panel py-3">
            {error ? (
              <p className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg" role="alert">
                {error}
              </p>
            ) : null}

            {showRestartPrompt ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-soft px-3.5 py-2.5 text-warning-fg" role="status">
                <p className="text-xs leading-relaxed">
                  {remote
                    ? (zh ? '配置已写入远端服务。请在远端主机重启 Gateway 后使更改生效。' : 'Changes were saved to the remote Gateway. Restart the remote Gateway process to apply them.')
                    : g.restartHint}
                </p>
                {!remote ? (
                  <Button
                    type="button"
                    variant="tonal"
                    className="shrink-0 gap-1.5 text-xs"
                    disabled={restarting}
                    onClick={() => dispatchUi({ type: 'patch', patch: { restartConfirmOpen: true } })}
                  >
                    {restarting ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : (
                      <RotateCw className="size-3.5" aria-hidden />
                    )}
                    {g.restartGatewayButton}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {dirty || saveOk ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={cn('text-xs font-medium', dirty ? 'text-fg-muted' : 'text-success-fg')} role="status">
                  {dirty ? (zh ? '有未保存的更改' : 'Unsaved changes') : g.saved}
                </p>
                {dirty ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" disabled={saving} onClick={discard}>{g.discard}</Button>
                    <Button variant="primary" disabled={saving} onClick={() => void save()}>
                      {saving ? g.saving : (zh ? '保存服务设置' : 'Save server settings')}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function GatewaySettingsTabNav({
  g,
  activeTab,
  visibleTabs,
  onChange,
}: {
  g: GatewaySettingsMessages;
  activeTab: GatewaySettingsTabId;
  visibleTabs: readonly GatewaySettingsTabId[];
  onChange: (tab: GatewaySettingsTabId) => void;
}) {
  const items: PageTabItem<GatewaySettingsTabId>[] = visibleTabs.map((tab) => ({
    id: tab,
    label: gatewaySettingsTabLabel(g, tab),
    icon: GATEWAY_SETTINGS_TAB_ICONS[tab],
  }));
  return (
    <PageTabs
      items={items}
      activeTab={activeTab}
      onChange={onChange}
      ariaLabel={g.tabsAriaLabel}
      className="min-w-0"
      tabIdPrefix="gateway-settings-tab"
      panelIdPrefix="gateway-settings-panel"
    />
  );
}

function GatewayTabPanel({
  id,
  activeTab,
  children,
}: {
  id: GatewaySettingsTabId;
  activeTab: GatewaySettingsTabId;
  children: ReactNode;
}) {
  return (
    <SettingsTabPanel
      id={id}
      activeTab={activeTab}
      tabIdPrefix="gateway-settings-tab"
      panelIdPrefix="gateway-settings-panel"
      framed={false}
      className="space-y-4"
    >
      {children}
    </SettingsTabPanel>
  );
}

function TrustedProxyAuthFields({
  g,
  zh,
  form,
  onTrustedProxyChange,
  onTrustedProxiesChange,
  onAllowRealIpFallbackChange,
}: {
  g: GatewaySettingsMessages;
  zh: boolean;
  form: GatewaySettingsState;
  onTrustedProxyChange: (patch: Partial<GatewaySettingsState['auth']['trustedProxy']>) => void;
  onTrustedProxiesChange: (values: string[]) => void;
  onAllowRealIpFallbackChange: (value: boolean) => void;
}) {
  const tp = form.auth.trustedProxy;

  return (
    <div className="space-y-4">
      <p className="text-xs text-fg-muted">{g.authModeTrustedProxyHint}</p>

      <div>
        <label className="mb-1 block text-sm font-medium text-fg" htmlFor="gateway-trusted-proxy-user-header">
          {g.trustedProxyUserHeader}
        </label>
        <input
          id="gateway-trusted-proxy-user-header"
          className={cn(inputClassName(), 'font-mono text-xs')}
          value={tp.userHeader}
          onChange={(e) => onTrustedProxyChange({ userHeader: e.target.value })}
          placeholder={g.trustedProxyUserHeaderPlaceholder}
          autoComplete="off"
        />
        <p className="mt-1 text-xs text-fg-subtle">{g.trustedProxyUserHeaderHint}</p>
      </div>

      <GatewayStringListField
        title={g.trustedProxyRequiredHeaders}
        hint={g.trustedProxyRequiredHeadersHint}
        emptyText={zh ? '未配置必需的代理头。' : 'No required proxy headers configured.'}
        placeholder={zh ? '输入请求头名称（如 X-Proxy-Auth）' : 'Header name (e.g. X-Proxy-Auth)'}
        addLabel={zh ? '添加' : 'Add'}
        values={tp.requiredHeaders}
        maxItems={32}
        onChange={(requiredHeaders) => onTrustedProxyChange({ requiredHeaders })}
      />

      <GatewayStringListField
        title={g.trustedProxyAllowUsers}
        hint={g.trustedProxyAllowUsersHint}
        emptyText={zh ? '未限定用户（接受任意非空用户头）。' : 'No user allowlist (any non-empty user header is accepted).'}
        placeholder={zh ? '输入用户名或邮箱（如 alice@example.com）' : 'Username or email (e.g. alice@example.com)'}
        addLabel={zh ? '添加' : 'Add'}
        values={tp.allowUsers}
        maxItems={128}
        onChange={(allowUsers) => onTrustedProxyChange({ allowUsers })}
      />

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
        <input
          type="checkbox"
          className="ui-checkbox mt-0.5"
          checked={tp.allowLoopback}
          onChange={(e) => onTrustedProxyChange({ allowLoopback: e.target.checked })}
        />
        <span>
          <span className="font-medium">{g.trustedProxyAllowLoopback}</span>
          <span className="mt-0.5 block text-xs text-fg-subtle">{g.trustedProxyAllowLoopbackHint}</span>
        </span>
      </label>

      <GatewayStringListField
        title={g.trustedProxies}
        hint={g.trustedProxiesHint}
        emptyText={g.trustedProxiesEmpty}
        placeholder={g.trustedProxiesPlaceholder}
        addLabel={zh ? '添加' : 'Add'}
        values={form.trustedProxies}
        maxItems={64}
        onChange={onTrustedProxiesChange}
      />

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
        <input
          type="checkbox"
          className="ui-checkbox mt-0.5"
          checked={form.allowRealIpFallback}
          onChange={(e) => onAllowRealIpFallbackChange(e.target.checked)}
        />
        <span>
          <span className="font-medium">{g.allowRealIpFallback}</span>
          <span className="mt-0.5 block text-xs text-fg-subtle">{g.allowRealIpFallbackHint}</span>
        </span>
      </label>
    </div>
  );
}

function GatewayStartupFields({
  g,
  zh,
  form,
  onDeferModeChange,
  onDeferIdsChange,
  onSkipIdsChange,
}: {
  g: GatewaySettingsMessages;
  zh: boolean;
  form: GatewaySettingsState;
  onDeferModeChange: (mode: GatewaySettingsState['channelConnectDeferMode']) => void;
  onDeferIdsChange: (ids: string[]) => void;
  onSkipIdsChange: (ids: string[]) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label className="text-sm font-medium text-fg" htmlFor="gateway-channel-defer-mode">
          {g.channelConnectDeferMode}
        </label>
        <Select
          id="gateway-channel-defer-mode"
          value={form.channelConnectDeferMode}
          onChange={(e) =>
            onDeferModeChange(e.target.value as GatewaySettingsState['channelConnectDeferMode'])
          }
          className="w-full max-w-sm"
        >
          <SelectOption value="auto">{g.channelConnectDeferModeAuto}</SelectOption>
          <SelectOption value="off">{g.channelConnectDeferModeOff}</SelectOption>
          <SelectOption value="explicit">{g.channelConnectDeferModeExplicit}</SelectOption>
        </Select>
        <p className="text-xs text-fg-subtle">{g.channelConnectDeferModeHint}</p>
      </div>

      {form.channelConnectDeferMode === 'explicit' ? (
        <GatewayStringListField
          title={g.channelConnectDeferIds}
          hint={g.channelConnectDeferIdsHint}
          emptyText={g.channelIdListEmpty}
          placeholder={g.channelIdListPlaceholder}
          addLabel={zh ? '添加' : 'Add'}
          values={form.channelConnectDeferIds}
          maxItems={MAX_CHANNEL_DEFER_LIST_SIZE}
          onChange={onDeferIdsChange}
        />
      ) : null}

      {form.channelConnectDeferMode !== 'off' ? (
        <GatewayStringListField
          title={g.channelConnectDeferSkipIds}
          hint={g.channelConnectDeferSkipIdsHint}
          emptyText={g.channelIdListEmpty}
          placeholder={g.channelIdListPlaceholder}
          addLabel={zh ? '添加' : 'Add'}
          values={form.channelConnectDeferSkipIds}
          maxItems={MAX_CHANNEL_DEFER_LIST_SIZE}
          onChange={onSkipIdsChange}
        />
      ) : null}
    </div>
  );
}

function GatewayStringListField({
  title,
  hint,
  showTitle = true,
  emptyText,
  placeholder,
  addLabel,
  values,
  maxItems,
  onChange,
  children,
}: {
  title: string;
  hint: string;
  showTitle?: boolean;
  emptyText: string;
  placeholder: string;
  addLabel: string;
  values: string[];
  maxItems: number;
  onChange: (values: string[]) => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState('');

  const commitDraft = useCallback(() => {
    const next = draft.trim();
    if (!next || values.includes(next) || values.length >= maxItems) return;
    onChange([...values, next]);
    setDraft('');
  }, [draft, maxItems, onChange, values]);

  return (
    <div className="space-y-2">
      {showTitle ? <p className="text-sm font-medium text-fg">{title}</p> : null}
      <p className="text-xs text-fg-subtle">{hint}</p>
      {values.length === 0 ? (
        <p className="text-xs text-fg-muted">{emptyText}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {values.map((value) => (
            <span
              key={value}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-surface-hover px-2 py-0.5 font-mono text-xs text-fg"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
              <button
                type="button"
                className={cn('shrink-0 text-fg-muted hover:text-fg', interaction.press)}
                aria-label={`Remove ${value}`}
                onClick={() => onChange(values.filter((x) => x !== value))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input
          aria-label={title}
          className={cn(inputClassName(), 'min-w-0 flex-1 font-mono text-xs')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
          disabled={values.length >= maxItems}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            }
          }}
        />
        <Button
          type="button"
          variant="tonal"
          className="shrink-0 px-3 text-xs"
          disabled={!draft.trim() || values.length >= maxItems}
          onClick={commitDraft}
        >
          <Plus className="size-3.5" aria-hidden />
          {addLabel}
        </Button>
      </div>
      {children}
    </div>
  );
}

function CorsOriginsField({
  g,
  zh,
  origins,
  candidates,
  onChange,
}: {
  g: GatewaySettingsMessages;
  zh: boolean;
  origins: string[];
  candidates: Array<{ url: string; interfaceName: string }>;
  onChange: (origins: string[]) => void;
}) {
  const detected = candidates.filter((candidate) => !origins.includes(candidate.url));

  return (
    <GatewayStringListField
      title={g.corsOrigins}
      hint={g.corsOriginsHint}
      showTitle={false}
      emptyText={g.corsOriginsEmpty}
      placeholder={g.corsOriginsPlaceholder}
      addLabel={zh ? '添加' : 'Add'}
      values={origins}
      maxItems={128}
      onChange={onChange}
    >
      {detected.length > 0 ? (
        <div className="pt-2">
          <p className="text-xs font-medium text-fg">{g.corsDetectedOrigins}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {detected.map((candidate) => (
              <span
                key={candidate.url}
                className="max-w-full rounded-md bg-surface-hover px-2 py-0.5 font-mono text-xs text-fg [overflow-wrap:anywhere]"
              >
                {candidate.url} · {candidate.interfaceName}
              </span>
            ))}
          </div>
          <Button
            type="button"
            variant="tonal"
            className="mt-2 text-xs"
            onClick={() => onChange([...origins, ...detected.map((candidate) => candidate.url)])}
          >
            {g.corsAddDetectedOrigins}
          </Button>
        </div>
      ) : null}
    </GatewayStringListField>
  );
}

function AuthRateLimitFields({
  g,
  rateLimit,
  securityStrict,
  onChange,
  onSecurityStrictChange,
}: {
  g: GatewaySettingsMessages;
  rateLimit: GatewaySettingsState['auth']['rateLimit'];
  securityStrict: boolean;
  onChange: (patch: Partial<GatewaySettingsState['auth']['rateLimit']>) => void;
  onSecurityStrictChange: (value: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-2.5">
        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-fg">
          <input
            type="checkbox"
            className="ui-checkbox"
            checked={rateLimit.enabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
          />
          {g.rateLimitEnabled}
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-fg">
          <input
            type="checkbox"
            className="ui-checkbox"
            checked={rateLimit.exemptLoopback}
            disabled={!rateLimit.enabled}
            onChange={(e) => onChange({ exemptLoopback: e.target.checked })}
          />
          {g.rateLimitExemptLoopback}
        </label>
      </div>

      <div className="grid gap-3 @lg:grid-cols-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-fg-muted" htmlFor="gateway-rate-max">
            {g.rateLimitMaxAttempts}
          </label>
          <NumberInput
            id="gateway-rate-max"
            type="number"
            min={1}
            className={inputClassName()}
            value={rateLimit.maxAttempts}
            disabled={!rateLimit.enabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) onChange({ maxAttempts: Math.max(1, Math.floor(n)) });
            }}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-fg-muted" htmlFor="gateway-rate-window">
            {g.rateLimitWindowMinutes}
          </label>
          <NumberInput
            id="gateway-rate-window"
            type="number"
            min={1}
            className={inputClassName()}
            value={Math.round(rateLimit.windowMs / 60_000)}
            disabled={!rateLimit.enabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n > 0) onChange({ windowMs: Math.floor(n) * 60_000 });
            }}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-fg-muted" htmlFor="gateway-rate-block">
            {g.rateLimitBlockMinutes}
          </label>
          <NumberInput
            id="gateway-rate-block"
            type="number"
            min={1}
            className={inputClassName()}
            value={Math.round(rateLimit.blockDurationMs / 60_000)}
            disabled={!rateLimit.enabled}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n > 0) onChange({ blockDurationMs: Math.floor(n) * 60_000 });
            }}
          />
        </div>
      </div>

      <div className="border-t border-edge-subtle pt-4">
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
          <input
            type="checkbox"
            className="ui-checkbox mt-0.5"
            checked={securityStrict}
            onChange={(e) => onSecurityStrictChange(e.target.checked)}
          />
          <span>
            <span className="font-medium">{g.securityStrict}</span>
            <span className="mt-0.5 block text-xs text-fg-subtle">{g.securityStrictHint}</span>
          </span>
        </label>
      </div>
    </div>
  );
}

function SecretCredentialField({
  id,
  label,
  help,
  placeholder,
  value,
  labels,
  reveal,
  loadFailedLabel,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  placeholder: string;
  value: string;
  labels: ReturnType<typeof secretInputLabelsFromGateway>;
  reveal: () => Promise<string | null>;
  loadFailedLabel: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-sm font-medium text-fg" htmlFor={id}>
        {label}
      </label>
      <SecretInput
        id={id}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        labels={labels}
        reveal={reveal}
        loadFailedLabel={loadFailedLabel}
        inputClassName="text-xs"
      />
      <p className="text-xs text-fg-subtle">{help}</p>
    </div>
  );
}
