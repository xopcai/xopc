import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  PlugZap,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { AutosaveStatus } from '@/lib/use-autosave';

import {
  fetchBrowserStatus,
  installBrowserExtension,
  openBrowserExtension,
  openChromeRemoteDebuggingPage,
  testBrowserConnection,
  type BrowserDriverKind,
  type BrowserExtensionStatus,
  type BrowserStatus,
  type ChromeAttachChannel,
  type ChromeAttachDiscoverStatus,
  type ElectronDriverStatus,
  type ManagedChromeDoctorStatus,
  type PlaywrightDoctorStatus,
} from './browser-control-api';
import { BrowserSettingsDisclosure } from './browser-settings-disclosure';
import { usePlaywrightInstall } from './use-playwright-install';

export type BrowserEffectiveStatusState = 'disabled' | 'ready' | 'needs_attention' | 'syncing';

function getDriverDisplayName(kind: BrowserDriverKind, zh: boolean): string {
  switch (kind) {
    case 'managed_chrome':
      return zh ? '内置托管浏览器（真实 Chrome · 独立隔离）' : 'Managed Real Chrome (isolated)';
    case 'chrome_attach':
      return zh ? '附着本机 Chrome（原生远程调试 · 零重登）' : 'Attach running Chrome (zero re-login)';
    case 'extension':
      return zh ? 'Chrome 扩展桥接（复用已有标签页）' : 'Chrome extension bridge';
    case 'electron':
      return zh ? 'Electron 内嵌浏览器' : 'Electron embedded browser';
    case 'playwright':
      return zh ? 'Playwright Chromium（兼容模式）' : 'Playwright Chromium (legacy)';
    case 'cdp':
      return zh ? '自定义 CDP 浏览器' : 'Custom CDP browser';
  }
}

function getLocalizedStatusDetail(payload: BrowserStatus | undefined, zh: boolean): string | null {
  if (!payload) return null;
  // chrome_attach & extension render dedicated localized setup guidance directly in their panels.
  if (payload.driverKind === 'chrome_attach' && payload.reason === 'cdp_unreachable') {
    return null;
  }
  if (payload.driverKind === 'extension' && (payload.reason === 'extension_not_installed' || payload.reason === 'extension_not_connected')) {
    return null;
  }
  if (payload.driverKind === 'managed_chrome' && payload.reason === 'chromium_missing') {
    return zh
      ? '本机未检测到 Chrome、Edge、Brave 或 Chromium，请先安装浏览器或指定自定义可执行文件路径。'
      : 'No local Chrome, Edge, Brave, or Chromium executable was found. Install a browser or configure a custom executable path.';
  }
  if (payload.driverKind === 'electron' && payload.reason === 'chromium_missing') {
    return zh
      ? '未检测到已连接的 xopc 桌面端内置浏览器，请打开 xopc 桌面客户端后刷新。'
      : 'xopc desktop embedded browser is not connected. Open the xopc desktop app and refresh.';
  }
  if (payload.driverKind === 'playwright' && payload.reason === 'chromium_missing') {
    return zh
      ? '尚未安装 Playwright Chromium，点击下方按钮一键安装。'
      : 'Playwright Chromium is not installed yet. Use the button below to install it.';
  }
  return payload.detail ?? null;
}

export function BrowserStatusPanel(props: {
  enabled: boolean;
  driverKind: BrowserDriverKind;
  attachChannel?: ChromeAttachChannel;
  autosaveStatus: AutosaveStatus;
  zh: boolean;
  onStateChange?: (state: BrowserEffectiveStatusState) => void;
}) {
  const { enabled, driverKind, attachChannel, autosaveStatus, zh, onStateChange } = props;
  const navigate = useNavigate();
  const status = useSWR(
    enabled ? ['browser-control-status', driverKind] : null,
    fetchBrowserStatus,
    {
      revalidateOnFocus: true,
      refreshInterval: (latestData) => {
        if (!enabled) return 0;
        if (driverKind !== 'extension' && driverKind !== 'chrome_attach') return 0;
        return latestData?.payload?.state === 'ready' ? 0 : 3_000;
      },
    },
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const configPending = autosaveStatus === 'dirty' || autosaveStatus === 'saving';

  useEffect(() => {
    if (autosaveStatus === 'saved') void status.mutate();
  }, [autosaveStatus, status.mutate]);

  const run = useCallback(async <T,>(
    name: string,
    action: () => Promise<T>,
    done: string | ((result: T) => string | Promise<string>),
  ) => {
    setBusy(name);
    setOperationError(null);
    setSuccess(null);
    try {
      const result = await action();
      setSuccess(typeof done === 'function' ? await done(result) : done);
      await status.mutate();
    } catch (cause) {
      setOperationError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }, [status.mutate]);

  const playwrightInstall = usePlaywrightInstall(useCallback(() => {
    setSuccess(zh ? 'Chromium 已安装，可以开始连接测试。' : 'Chromium is installed and ready to test.');
    void status.mutate();
  }, [status.mutate, zh]));

  const payload = status.data?.payload;
  const isCurrent = payload?.driverKind === driverKind;
  const effectiveState: BrowserEffectiveStatusState = !enabled
    ? 'disabled'
    : status.error
      ? 'needs_attention'
      : configPending || !isCurrent
        ? 'syncing'
        : payload?.state === 'ready'
          ? 'ready'
          : 'needs_attention';

  useEffect(() => {
    onStateChange?.(effectiveState);
  }, [effectiveState, onStateChange]);

  const isPolling = enabled
    && (driverKind === 'extension' || driverKind === 'chrome_attach')
    && effectiveState === 'needs_attention';

  const stateCopy = effectiveState === 'ready'
    ? (zh ? '已就绪' : 'Ready')
    : effectiveState === 'disabled'
      ? (zh ? '未启用' : 'Disabled')
      : effectiveState === 'syncing'
        ? (zh ? '正在应用配置' : 'Applying configuration')
        : (zh ? '需要处理' : 'Needs attention');
  const StateIcon = effectiveState === 'ready' ? CheckCircle2 : effectiveState === 'syncing' ? Loader2 : AlertTriangle;
  const localizedDetail = isCurrent ? getLocalizedStatusDetail(payload, zh) : null;

  return (
    <section className="overflow-hidden rounded-2xl bg-surface-base">
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StateIcon aria-hidden className={`size-4 shrink-0 ${effectiveState === 'ready' ? 'text-success' : effectiveState === 'syncing' ? 'animate-spin text-fg-muted' : effectiveState === 'disabled' ? 'text-fg-subtle' : 'text-warning'}`} />
              <h2 className="text-sm font-semibold text-fg">{zh ? '连接状态' : 'Connection status'}</h2>
              <span className={`rounded-full px-2 py-0.5 text-xs ${effectiveState === 'ready' ? 'bg-success-soft text-success' : effectiveState === 'disabled' ? 'bg-surface-hover text-fg-muted' : 'bg-warning-soft text-warning'}`}>{stateCopy}</span>
              {isPolling ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-fg-subtle">
                  <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
                  {zh ? '自动检测中' : 'Auto-detecting'}
                </span>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-fg-muted">
              {getDriverDisplayName(driverKind, zh)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" className="h-9" onClick={() => void status.mutate()} disabled={status.isValidating}>
              <RefreshCw aria-hidden className={`size-3.5 ${status.isValidating ? 'animate-spin' : ''}`} />
              {zh ? '刷新' : 'Refresh'}
            </Button>
            <Button
              variant="secondary"
              className="h-9"
              disabled={!enabled || configPending || busy !== null || playwrightInstall.running}
              onClick={() => void run('test', testBrowserConnection, zh ? '连接测试成功。' : 'Connection test passed.')}
            >
              {busy === 'test' ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}
              {zh ? '测试连接' : 'Test connection'}
            </Button>
          </div>
        </div>

        {enabled && status.isLoading ? <div className="mt-4 grid gap-2 sm:grid-cols-3"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : null}
        {enabled && status.error ? <Message tone="error">{status.error instanceof Error ? status.error.message : String(status.error)}</Message> : null}
        {operationError || playwrightInstall.error ? <Message tone="error">{operationError ?? playwrightInstall.error}</Message> : null}
        {success ? <Message tone="success">{success}</Message> : null}
      </div>

      {enabled && (
        <BrowserSettingsDisclosure
          name="status"
          title={zh ? '安装与连接详情' : 'Installation & connection details'}
          summary={effectiveState === 'ready'
            ? (zh ? '连接正常' : 'Connected')
            : effectiveState === 'needs_attention'
              ? (zh ? '已自动展开引导' : 'Setup guide')
              : undefined}
          defaultOpen={effectiveState === 'needs_attention'}
          inset
        >
          {localizedDetail ? <p className="text-xs leading-5 text-fg-muted">{localizedDetail}</p> : null}
          {enabled && driverKind === 'extension' && isCurrent ? (
            <ExtensionSetup
              status={payload?.driverStatus as BrowserExtensionStatus | undefined}
              localManagementAvailable={payload?.localManagementAvailable !== false}
              zh={zh}
              busy={busy}
              run={run}
              onConnectRemote={() => navigate('/settings/devices?startDevicePairing=browser')}
            />
          ) : null}
          {enabled && driverKind === 'managed_chrome' && isCurrent ? (
            <ManagedChromeSetup status={payload?.driverStatus as ManagedChromeDoctorStatus | undefined} zh={zh} />
          ) : null}
          {enabled && driverKind === 'chrome_attach' && isCurrent ? (
            <ChromeAttachSetup
              status={payload?.driverStatus as ChromeAttachDiscoverStatus | undefined}
              attachChannel={attachChannel}
              localManagementAvailable={payload?.localManagementAvailable !== false}
              zh={zh}
              busy={busy}
              run={run}
            />
          ) : null}
          {enabled && driverKind === 'electron' && isCurrent ? (
            <ElectronSetup status={payload?.driverStatus as ElectronDriverStatus | undefined} zh={zh} />
          ) : null}
          {enabled && driverKind === 'playwright' && isCurrent ? (
            <PlaywrightSetup
              status={payload?.driverStatus as PlaywrightDoctorStatus | undefined}
              zh={zh}
              installer={playwrightInstall}
            />
          ) : null}
          {enabled && driverKind === 'cdp' ? (
            <p className="rounded-lg bg-surface-inset px-3 py-2 text-xs leading-5 text-fg-muted">
              {zh ? '连接测试会验证已保存的 CDP 地址，并复用浏览器中现有的标签页和登录状态。' : 'The connection test verifies the saved CDP endpoint and reuses that browser’s existing tabs and signed-in state.'}
            </p>
          ) : null}
        </BrowserSettingsDisclosure>
      )}
    </section>
  );
}

function getChromeBrandLabel(brand: string | undefined, zh: boolean): string {
  switch (brand) {
    case 'chrome': return 'Google Chrome';
    case 'edge': return 'Microsoft Edge';
    case 'brave': return 'Brave Browser';
    case 'chromium': return 'Chromium';
    case 'chrome-for-testing': return 'Chrome for Testing';
    case 'custom': return zh ? '自定义浏览器' : 'Custom browser';
    default: return brand || 'Chrome';
  }
}

function ManagedChromeSetup({ status, zh }: { status?: ManagedChromeDoctorStatus; zh: boolean }) {
  const ready = status?.installed === true;
  const fallback = !ready && status?.electronFallbackAvailable === true;
  const brandLabel = getChromeBrandLabel(status?.brand, zh);
  const sourceLabel = status?.source === 'explicit'
    ? (zh ? '自定义路径' : 'Custom path')
    : status?.source === 'playwright'
      ? 'Playwright'
      : (zh ? '系统安装' : 'System');
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <StatusItem
          label={zh ? '本机浏览器' : 'Local browser'}
          ok={ready}
          value={ready
            ? `${brandLabel}（${sourceLabel}）`
            : fallback
              ? (zh ? '未检测到（自动回退桌面内嵌）' : 'Not found (Electron fallback active)')
              : (zh ? '未安装' : 'Not found')}
        />
        <StatusItem
          label={zh ? '网络安全隔离' : 'Network security guard'}
          ok={true}
          value={zh ? '本地防越权代理已启用' : 'Local SSRF guard active'}
        />
      </div>
      {status?.executablePath ? (
        <p className="break-all text-xs text-fg-subtle">{status.executablePath}</p>
      ) : fallback ? (
        <p className="rounded-lg bg-surface-inset px-3 py-2 text-xs leading-5 text-fg-muted">
          {zh
            ? '未在本机检测到 Chrome / Edge / Brave，已自动静默回退到桌面内置浏览器。安装 Chrome 可获得更好的兼容性与性能体验。'
            : 'No local Chrome, Edge, or Brave binary was detected; xopc automatically falls back to the desktop embedded browser. Install Chrome for best compatibility.'}
        </p>
      ) : null}
    </div>
  );
}

function ChromeAttachSetup(props: {
  status?: ChromeAttachDiscoverStatus;
  attachChannel?: ChromeAttachChannel;
  localManagementAvailable: boolean;
  zh: boolean;
  busy: string | null;
  run: <T>(
    name: string,
    action: () => Promise<T>,
    done: string | ((result: T) => string | Promise<string>),
  ) => Promise<void>;
}) {
  const { status, attachChannel, localManagementAvailable, zh, busy, run } = props;
  const endpoints = status?.endpoints ?? [];
  const available = status?.available === true && endpoints.length > 0;
  const debugUrl = attachChannel === 'edge'
    ? 'edge://inspect/#remote-debugging'
    : 'chrome://inspect/#remote-debugging';
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const copyDebugUrl = useCallback(async (url: string = debugUrl): Promise<boolean> => {
    try {
      if (!navigator.clipboard?.writeText) return false;
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2_000);
      return true;
    } catch {
      return false;
    }
  }, [debugUrl]);

  const handleOpenDebugPage = useCallback(() => {
    void run(
      'chrome-attach-open',
      () => openChromeRemoteDebuggingPage(attachChannel),
      async (res) => {
        const brandLabel = getChromeBrandLabel(res.payload.brand, zh);
        if (res.payload.openedDirectly) {
          return zh
            ? `已在 ${brandLabel} 中打开远程调试页，请开启「允许对此浏览器进行远程调试」，切回此页将自动连接。`
            : `Opened remote debugging in ${brandLabel}. Enable "Allow remote debugging for this browser", then return here to connect automatically.`;
        }
        const didCopy = await copyDebugUrl(res.payload.url);
        if (didCopy) {
          return zh
            ? `已唤起 ${brandLabel} 并复制 ${res.payload.url}，请在地址栏粘贴打开并开启「允许对此浏览器进行远程调试」。`
            : `Brought ${brandLabel} to front and copied ${res.payload.url}. Paste it into the address bar and enable "Allow remote debugging for this browser".`;
        }
        return zh
          ? `已唤起 ${brandLabel}，请复制 ${res.payload.url} 到地址栏打开并开启「允许对此浏览器进行远程调试」。`
          : `Brought ${brandLabel} to front. Paste ${res.payload.url} into the address bar and enable "Allow remote debugging for this browser".`;
      },
    );
  }, [attachChannel, copyDebugUrl, run, zh]);

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <StatusItem
          label={zh ? '本机 Chrome 远程调试' : 'Local Chrome remote debugging'}
          ok={available}
          value={available
            ? (zh ? `已发现 ${endpoints.length} 个实例` : `${endpoints.length} instance(s) discovered`)
            : (zh ? '未检测到已开启的 Chrome' : 'No debuggable Chrome found')}
        />
        {endpoints[0] ? (
          <StatusItem
            label={zh ? '目标浏览器' : 'Target browser'}
            ok={true}
            value={`${getChromeBrandLabel(endpoints[0].brand, zh)} (127.0.0.1:${endpoints[0].port})`}
          />
        ) : null}
      </div>

      {!available ? (
        <div className="space-y-3 rounded-xl border border-edge-subtle bg-surface-panel p-3.5 text-xs leading-5 text-fg-muted">
          <ol className="space-y-2">
            <li className="flex flex-wrap items-center gap-2">
              <span className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-surface-inset text-[11px] font-semibold text-fg">1</span>
              <span>{zh ? '点击打开' : 'Open'}</span>
              <button
                type="button"
                disabled={localManagementAvailable && busy !== null}
                onClick={() => {
                  if (localManagementAvailable) handleOpenDebugPage();
                  else void copyDebugUrl();
                }}
                className="inline rounded-md bg-accent-soft px-1.5 py-0.5 font-mono text-accent-fg underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {debugUrl}
              </button>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-surface-inset text-[11px] font-semibold text-fg">2</span>
              <span>
                {zh
                  ? '勾选「允许对此浏览器进行远程调试」，切回此页后将自动变为「已就绪」（免装扩展、零重登）。'
                  : 'Enable "Allow remote debugging for this browser". Returning here will detect it automatically with zero extension install.'}
              </span>
            </li>
          </ol>
          <div className="flex flex-wrap gap-2 pt-0.5">
            {localManagementAvailable ? (
              <Button
                className="h-9"
                variant="primary"
                disabled={busy !== null}
                onClick={handleOpenDebugPage}
              >
                {busy === 'chrome-attach-open' ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />}
                {zh ? '打开远程调试页' : 'Open remote debugging'}
              </Button>
            ) : null}
            <Button
              className="h-9"
              variant="ghost"
              onClick={() => void copyDebugUrl()}
            >
              {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
              {copied ? (zh ? '已复制地址' : 'Copied') : (zh ? '复制地址' : 'Copy URL')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {localManagementAvailable ? (
            <Button
              className="h-9"
              variant="secondary"
              disabled={busy !== null}
              onClick={handleOpenDebugPage}
            >
              {busy === 'chrome-attach-open' ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />}
              {zh ? '打开远程调试页' : 'Open remote debugging'}
            </Button>
          ) : null}
          <Button
            className="h-9"
            variant="ghost"
            onClick={() => void copyDebugUrl()}
          >
            {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
            {copied ? (zh ? '已复制地址' : 'Copied') : (zh ? '复制地址' : 'Copy URL')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ElectronSetup({ status, zh }: { status?: ElectronDriverStatus; zh: boolean }) {
  const connected = status?.connected === true;
  return (
    <div className="space-y-3">
      <StatusItem
        label={zh ? 'Electron 内嵌浏览器' : 'Electron embedded browser'}
        ok={connected}
        value={connected ? (zh ? '桌面端已连接' : 'Desktop connected') : (zh ? '未连接桌面端' : 'Desktop not connected')}
      />
    </div>
  );
}

function ExtensionSetup(props: {
  status?: BrowserExtensionStatus;
  localManagementAvailable: boolean;
  zh: boolean;
  busy: string | null;
  run: <T>(
    name: string,
    action: () => Promise<T>,
    done: string | ((result: T) => string | Promise<string>),
  ) => Promise<void>;
  onConnectRemote: () => void;
}) {
  const { status, localManagementAvailable, zh, busy, run, onConnectRemote } = props;
  const artifacts = status?.artifacts;
  const handleOpenExtensions = useCallback(() => {
    void run(
      'extension-open',
      () => openBrowserExtension('chrome'),
      async (res) => {
        const extUrl = res.payload.url ?? 'chrome://extensions/';
        if (res.payload.openedDirectly !== false) {
          return zh ? '已直接打开 Chrome 扩展页。' : 'Opened Chrome extensions page.';
        }
        let copied = false;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(extUrl);
            copied = true;
          }
        } catch {
          copied = false;
        }
        return copied
          ? (zh ? `已唤起浏览器并复制 ${extUrl}，请在地址栏粘贴打开。` : `Brought browser to front and copied ${extUrl}. Paste it into the address bar.`)
          : (zh ? `已唤起浏览器，请在地址栏打开 ${extUrl}。` : `Brought browser to front. Open ${extUrl} in the address bar.`);
      },
    );
  }, [run, zh]);

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <StatusItem label={zh ? '扩展文件' : 'Extension files'} ok={artifacts?.installed === true} value={artifacts?.installed ? (zh ? '已安装' : 'Installed') : (zh ? '未安装或需更新' : 'Install or update required')} />
        <StatusItem label={zh ? '本机自动发现' : 'Local auto-discovery'} ok={artifacts?.nativeHost?.installed === true} value={artifacts?.nativeHost?.installed ? (zh ? '已就绪' : 'Ready') : (artifacts?.nativeHost?.reason ?? (zh ? '需要修复' : 'Repair required'))} />
        <StatusItem label={zh ? '安全通道' : 'Secure channel'} ok={status?.transport === 'gateway-realtime'} value={status?.transport === 'gateway-realtime' ? (zh ? '实时加密通道' : 'Gateway Realtime') : (zh ? '不可用' : 'Unavailable')} />
        <StatusItem label={zh ? 'Chrome 连接' : 'Chrome connection'} ok={status?.connected === true} value={status?.connected ? (zh ? '已连接' : 'Connected') : status?.socketConnected ? (zh ? '需要重新加载扩展' : 'Reload extension') : (zh ? '等待扩展连接' : 'Waiting for extension')} />
      </div>
      {artifacts?.extensionDir ? <p className="break-all text-xs text-fg-subtle">{artifacts.extensionDir}</p> : null}
      <div className="flex flex-wrap gap-2">
        {localManagementAvailable ? (
          <>
            <Button className="h-9" variant={artifacts?.installed ? 'secondary' : 'primary'} disabled={busy !== null} onClick={() => void run('extension-install', () => installBrowserExtension(Boolean(artifacts?.installed)), zh ? '扩展文件已准备好。' : 'Extension files are ready.')}>
              {busy === 'extension-install' ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
              {artifacts?.installed ? (zh ? '刷新扩展文件' : 'Refresh files') : (zh ? '安装扩展文件' : 'Install extension')}
            </Button>
            <Button className="h-9" variant={artifacts?.installed && !status?.connected ? 'primary' : 'secondary'} disabled={!artifacts?.installed || busy !== null} onClick={handleOpenExtensions}>
              {busy === 'extension-open' ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />}
              {zh ? '打开扩展页' : 'Open extensions'}
            </Button>
            <Button className="h-9" variant="ghost" disabled={!artifacts?.installed || busy !== null} onClick={() => void run('extension-folder', () => openBrowserExtension('folder'), zh ? '已打开扩展目录。' : 'Extension folder opened.')}>
              <FolderOpen className="size-3.5" />{zh ? '打开扩展目录' : 'Open folder'}
            </Button>
          </>
        ) : null}
        <Button className="h-9" variant={localManagementAvailable ? 'secondary' : 'primary'} disabled={busy !== null} onClick={onConnectRemote}>
          <PlugZap className="size-3.5" />{zh ? '连接远程 Chrome' : 'Connect remote Chrome'}
        </Button>
      </div>
      {!status?.connected ? <p className="text-xs leading-5 text-fg-muted">{status?.socketConnected ? (zh ? '扩展仍在运行旧协议。请打开 Chrome 扩展页，找到 xopc 并点击“重新加载”，然后等待自动重连。' : 'The extension is still running an older protocol. Open Chrome Extensions, find xopc, click Reload, and wait for auto-reconnect.') : (zh ? '打开 xopc Chrome 扩展后，它会自动发现并安全连接本机 Gateway；只有连接另一台电脑时才需要一次性邀请和手动确认。' : 'Open the xopc Chrome extension to discover and securely connect to a local Gateway automatically. A one-time invitation and explicit approval are only required for Chrome on another computer.')}</p> : null}
    </div>
  );
}

function PlaywrightSetup(props: {
  status?: PlaywrightDoctorStatus;
  zh: boolean;
  installer: ReturnType<typeof usePlaywrightInstall>;
}) {
  const { status, zh, installer } = props;
  return (
    <div className="space-y-3">
      <StatusItem label="Chromium" ok={status?.installed === true} value={status?.installed ? (zh ? '已安装' : 'Installed') : (status?.reason ?? (zh ? '未安装' : 'Not installed'))} />
      {status?.executablePath ? <p className="mt-2 break-all text-xs text-fg-subtle">{status.executablePath}</p> : null}
      {installer.progress ? (
        <div className="mt-3">
          <div className="flex justify-between text-xs text-fg-muted"><span>{installer.progress.message ?? installer.progress.phase}</span><span>{installer.progress.percent == null ? '' : `${Math.round(installer.progress.percent)}%`}</span></div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-hover"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${installer.progress.percent ?? 8}%` }} /></div>
        </div>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button variant={status?.installed ? 'secondary' : 'primary'} className="h-9" disabled={installer.running} onClick={() => void installer.install()}>
          {installer.running ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
          {status?.installed ? (zh ? '重新安装 Chromium' : 'Reinstall Chromium') : (zh ? '安装 Chromium' : 'Install Chromium')}
        </Button>
        {installer.running ? <Button variant="ghost" className="h-9" disabled={installer.cancelling} onClick={() => void installer.cancel()}>{installer.cancelling ? (zh ? '正在取消…' : 'Cancelling…') : (zh ? '取消' : 'Cancel')}</Button> : null}
      </div>
    </div>
  );
}

function StatusItem({ label, ok, value }: { label: string; ok: boolean; value: string }) {
  return (
    <div className="rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2">
      <p className="text-xs text-fg-subtle">{label}</p>
      <p className={`mt-1 flex items-center gap-1.5 text-sm font-medium ${ok ? 'text-success' : 'text-fg-muted'}`}>
        <span className={`size-1.5 shrink-0 rounded-full ${ok ? 'bg-success' : 'bg-warning-solid'}`} />
        {value}
      </p>
    </div>
  );
}

function Message({ tone, children }: { tone: 'success' | 'error'; children: React.ReactNode }) {
  return <p className={`mt-3 rounded-lg px-3 py-2 text-xs ${tone === 'success' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger'}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</p>;
}
