import { join, dirname } from 'node:path';

import {
  app,
  dialog,
  safeStorage,
  session,
  type BrowserWindow,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron';

import { createLogger } from '../../src/utils/logger.js';
import { getProviderAuthService } from '../../src/providers/provider-auth-service.js';
import type { EmbeddedOutboundProxyConfig } from '../browser/profile-store.js';
import type { EmbeddedBrowserService } from '../browser/browser-host.js';
import { appendFile } from 'node:fs/promises';
import { ChromeBridgeRelay } from '../browser/chrome-bridge-relay.js';
import { LocalCodingRunner } from '../coding/local-coding-runner.js';
import { DesktopEndpointHost } from '../endpoint/desktop-host.js';
import { ProjectMountStore, type ProjectAuditEntry } from '../files/project-mount-store.js';
import { updateTrayCompanionStatus } from '../tray.js';
import {
  ensureGatewayConfigForElectron,
  getElectronUserPaths,
} from '../ensure-gateway-config.js';
import { assertGatewayCompatibility } from '../gateway-compatibility.js';
import {
  getEmbeddedGatewayLaunchSecret,
  getGatewayConnection,
  getGatewayCredential,
  isCliBundlePresent,
  isEmbeddedGatewayRegistered,
  registerEmbeddedGatewayRuntime,
  registerGatewayConnection,
   resolveCliEntry,
  resolveGatewayStartupMode,
  restartEmbeddedGatewayFromSavedConfig,
  spawnGatewayProcess,
  stopGatewayProcess,
  stopGatewayProcessAndWait,
  waitForGatewayReady,
  type GatewayProcessOptions,
} from '../gateway-process.js';
import {
  CloudAuthHttpError,
  DEFAULT_CLOUD_APP_URL,
  fetchCloudBootstrap,
  logoutCloudSession,
  prewarmCloudCell,
  redeemCloudInviteCode,
  refreshCloudSession,
  sendCloudEmailOtp,
  submitCloudWaitlist,
  verifyCloudEmailOtp,
} from '../gateway/cloud-auth.js';
import { discoverCloudCompanionTarget } from '../gateway/cloud-companion-discovery.js';
import {
  DesktopGatewaySettings,
  type DesktopGatewaySettingsData,
} from '../gateway/desktop-settings.js';
import {
  DesktopGatewayTransport,
  type DesktopGatewayTarget,
} from '../gateway/desktop-transport.js';
import { localGatewayOrigin } from '../gateway/local-connection.js';
import { RemoteGatewayUpstream } from '../gateway/remote-upstream.js';
import { hasMainFrameLoadFailed } from './window-lifecycle.js';
import { setSelectedDesktopGateway } from '../gateway/selected-gateway.js';
import type { StartupProgressReporter } from '../startup-progress.js';
import {
  maybeAutoStartTunnel,
  setEmbeddedGatewayCredentials,
  startTunnelStatusPolling,
  stopTunnelStatusPolling,
} from '../tunnel-main.js';
import {
  DesktopPowerBridge,
} from '../power/desktop-power-bridge.js';
import {
  applyAgentDesktopPowerPatch,
  getDesktopPowerReport,
  onDesktopPowerStateChanged,
} from './system-settings-ipc.js';
import { resetAllTerminals } from './terminal-ipc.js';
import {
  assertGatewayCredentialRenderer,
  assertTrustedRenderer,
  setTrustedDesktopOrigin,
} from './trusted-renderer.js';

const log = createLogger('GatewayIPC');

export function shouldEmbedGateway(): boolean {
  if (process.env['ELECTRON_EMBED_GATEWAY'] === '1') return true;
  if (process.env['ELECTRON_RENDERER_URL']) return false;
  return app.isPackaged;
}

export function proxyUrlFromElectronSpec(spec: string): string | undefined {
  for (const entry of spec.split(';')) {
    const match = entry.trim().match(/^(?:PROXY|HTTPS?)\s+(.+)$/i);
    if (!match?.[1]) continue;
    try {
      const url = new URL(`http://${match[1].trim()}`);
      if (!url.hostname || !url.port) continue;
      return url.toString();
    } catch {
      // Try the next proxy returned by Chromium.
    }
  }
  return undefined;
}

async function resolveVoiceModelProxyUrl(): Promise<string | undefined> {
  if (
    process.env.HTTPS_PROXY
    || process.env.https_proxy
    || process.env.HTTP_PROXY
    || process.env.http_proxy
  ) {
    return undefined;
  }
  try {
    const spec = await session.defaultSession.resolveProxy('https://huggingface.co');
    return proxyUrlFromElectronSpec(spec);
  } catch {
    return undefined;
  }
}

export interface DesktopGatewayCoordinatorDeps {
  getMainWindow: () => BrowserWindow | null;
  assertMainRenderer: (event: IpcMainInvokeEvent) => void;
  loadMainWindowUrl: (win: BrowserWindow, href: string) => Promise<void>;
  embeddedBrowser?: EmbeddedBrowserService;
}

export function createDesktopGatewayCoordinator(deps: DesktopGatewayCoordinatorDeps) {
  let desktopTransport: DesktopGatewayTransport | undefined;
  let desktopSettings!: DesktopGatewaySettings;
  let desktopGatewayData: DesktopGatewaySettingsData | undefined;
  let activeGateway: DesktopGatewayTarget | undefined;
  let desktopEndpointHost: DesktopEndpointHost | undefined;
  let chromeBridgeRelay: ChromeBridgeRelay | undefined;
  const companionAuditEntries: ProjectAuditEntry[] = [];
  const recordCompanionAudit = (entry: ProjectAuditEntry) => {
    companionAuditEntries.unshift(entry);
    if (companionAuditEntries.length > 100) companionAuditEntries.length = 100;
    const auditFile = join(app.getPath('userData'), 'companion-audit.jsonl');
    void appendFile(auditFile, `${JSON.stringify(entry)}\n`, 'utf8').catch(() => {});
  };

  const projectMountStore = new ProjectMountStore({
    settingsPath: () => join(app.getPath('userData'), 'cloud-project-mounts.json'),
    isDesktopInteractive: () => {
      const win = deps.getMainWindow();
      return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !desktopEndpointHost?.isScreenLocked());
    },
    verifyRemoteApprovalSignature: (input) => Boolean(desktopEndpointHost?.verifyRemoteApprovalSignature(input)),
    onAudit: recordCompanionAudit,
    confirmCommand: async (req, signal) => {
      const win = deps.getMainWindow();
      if (!win || win.isDestroyed() || signal.aborted) return false;
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Confirm Local Command Execution',
        message: `Allow Cloud Agent to run a command in "${req.projectLabel}"?`,
        detail: `Command: ${req.argv.join(' ')}\nDirectory: ${req.cwd}\n\n${req.reason}`,
        buttons: ['Deny', 'Allow Once'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      });
      return !signal.aborted && answer.response === 1;
    },
    onChanged: () => {
      desktopEndpointHost?.notifyStandbyMetadataChanged();
    },
  });
  const localCodingRunner = new LocalCodingRunner({
    verifyRemoteApprovalSignature: (input) => Boolean(desktopEndpointHost?.verifyRemoteApprovalSignature(input)),
    projectMountStore,
    jobsDir: () => join(app.getPath('userData'), 'coding-jobs'),
    onAudit: recordCompanionAudit,
  });
  let cachedVerifiedGatewayId: string | undefined;
  let cachedOutboundProxy: EmbeddedOutboundProxyConfig | undefined;
  let gatewayConnectionError: string | undefined;
  let gatewaySwitching = false;
  let gatewayRevision = 0;
  let gatewayExitedUnexpectedly = false;
  let cloudRefreshTimer: NodeJS.Timeout | null = null;
  let cloudRefreshInFlight: Promise<string | null> | null = null;
  const desktopFileRoots: string[] = [];
  const desktopPowerBridge = new DesktopPowerBridge({
    getReport: () => getDesktopPowerReport(),
    applyPatch: (patch) => applyAgentDesktopPowerPatch(patch),
  });
  let unsubscribeDesktopPower: (() => void) | null = onDesktopPowerStateChanged(() => {
    void desktopPowerBridge.publishNow();
  });

  function createEndpointHostInstance(): DesktopEndpointHost {
    return new DesktopEndpointHost({
      connection: () => activeGateway,
      window: deps.getMainWindow,
      embeddedBrowser: deps.embeddedBrowser,
      launchSecret: () => (activeGateway?.scope === 'local' ? getEmbeddedGatewayLaunchSecret() : undefined),
      extraTools: () => (activeGateway?.isCloud
        ? [
            ...projectMountStore.definitions(),
            ...localCodingRunner.definitions(),
            ...(chromeBridgeRelay?.getStatus().connected ? [chromeBridgeRelay.toolDefinition()] : []),
          ]
        : []),
      getStandbyProjects: () => projectMountStore.collectSummaries(),
      onCompanionPaused: () => {
        void localCodingRunner.cancelAll().catch(err => log.warn({ err }, 'Failed to stop companion coding jobs'));
      },
      getCodingAgents: () => localCodingRunner.listAvailableAgentNames(),
      getChromeBridgeStatus: () => {
        const status = chromeBridgeRelay?.getStatus();
        return status ? { connected: status.connected, tabsCount: status.tabsCount } : { connected: false, tabsCount: 0 };
      },
      onCompanionStateChange: (state) => {
        if (activeGateway?.isCloud) {
          updateTrayCompanionStatus({
            connected: state.cellAttached,
            standbyConnected: state.standbyConnected,
            paused: state.paused,
            activeToolLabel: state.activeToolLabel,
          });
        } else {
          updateTrayCompanionStatus(undefined);
        }
        const win = deps.getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('desktop-endpoint:companion-state', state);
        }
      },
    });
  }

  async function syncChromeBridgeRelay(isCloudMode: boolean): Promise<void> {
    if (!isCloudMode) {
      if (chromeBridgeRelay) {
        await chromeBridgeRelay.close().catch(() => {});
        chromeBridgeRelay = undefined;
      }
      return;
    }
    if (!chromeBridgeRelay) {
      const paths = getElectronUserPaths();
      chromeBridgeRelay = new ChromeBridgeRelay({
        hintFilePath: join(dirname(paths.configPath), 'cloud-chrome-bridge.json'),
        isBlocked: () => (desktopEndpointHost?.isPaused() ? 'Desktop Companion bridge is paused by user.' : null),
        onStatusChange: () => {
          desktopEndpointHost?.refreshAttachedCapabilities();
          const win = deps.getMainWindow();
          if (win && !win.isDestroyed()) {
            win.webContents.send('desktop-endpoint:companion-state', desktopEndpointHost?.snapshot());
          }
        },
      });
      await chromeBridgeRelay.start().catch(() => {});
    }
  }

  function getVerifiedGatewayId(): string | undefined {
    const live = desktopEndpointHost?.getVerifiedGatewayId();
    if (live) cachedVerifiedGatewayId = live;
    return cachedVerifiedGatewayId;
  }

  function updateOutboundProxy(proxy: EmbeddedOutboundProxyConfig | undefined): void {
    cachedOutboundProxy = proxy;
    deps.embeddedBrowser?.syncOutboundProxy(proxy);
  }

  function getOutboundProxy(): EmbeddedOutboundProxyConfig | undefined {
    return cachedOutboundProxy;
  }

  async function initializeDesktopGateway(): Promise<void> {
    if (desktopTransport) return;
    desktopSettings = new DesktopGatewaySettings(
      join(app.getPath('userData'), 'desktop-gateway.json'),
      {
        encrypt: async (value) => {
          if (!(await safeStorage.isAsyncEncryptionAvailable())) {
            throw new Error('Gateway credentials require the OS keychain');
          }
          return safeStorage.encryptStringAsync(value);
        },
        decrypt: async (value) => (await safeStorage.decryptStringAsync(value)).result,
      },
    );
    desktopGatewayData = await desktopSettings.read();
    desktopFileRoots.push(app.getPath('userData'), getElectronUserPaths().workspacePath);
    const assets = app.isPackaged
      ? join(process.resourcesPath, 'app.asar.unpacked/dist/gateway/static/root')
      : join(import.meta.dirname, '../../dist/gateway/static/root');
    desktopTransport = new DesktopGatewayTransport(assets);
    await desktopTransport.start(desktopGatewayData.uiPort);
    desktopGatewayData = {
      ...desktopGatewayData,
      uiPort: Number(new URL(desktopTransport.origin).port),
    };
    await desktopSettings.write(desktopGatewayData);
    setTrustedDesktopOrigin(desktopTransport.origin);
  }

  function ensureEndpointHost(): DesktopEndpointHost {
    if (!desktopEndpointHost) {
      desktopEndpointHost = createEndpointHostInstance();
    }
    return desktopEndpointHost;
  }

  async function resolveLocalWindowLoad(
    reportProgress: StartupProgressReporter = () => {},
  ): Promise<{ kind: 'url'; href: string; openDevTools: boolean } | { kind: 'file'; path: string }> {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl && !shouldEmbedGateway()) {
      return { kind: 'url', href: devUrl, openDevTools: true };
    }

    if (shouldEmbedGateway()) {
      reportProgress({ phase: 'preparing-workspace' });
      const paths = getElectronUserPaths();
      const { port, token, bind, bindHost, outboundProxy } = await ensureGatewayConfigForElectron(paths);
      updateOutboundProxy(outboundProxy);
      if (
        !getGatewayConnection()
        || getGatewayConnection()!.port !== port
        || getGatewayConnection()!.token !== token
      ) {
        registerGatewayConnection({ port, token });
      }
      // Browser-extension artifacts and the Native Messaging enrollment host are
      // installed/repaired inside the gateway subprocess (see
      // gateway/service.ts -> ensureBrowserExtensionOnStartup). Main does not import src/.
      try {
        const proxyUrl = await resolveVoiceModelProxyUrl();
        const spawnOpts: GatewayProcessOptions = {
          configPath: paths.configPath,
          workspacePath: paths.workspacePath,
          port,
          bind,
          ...(proxyUrl ? { proxyUrl } : {}),
          onUnexpectedExit: (code, signal) => {
            gatewayExitedUnexpectedly = true;
            console.error(`[main] Gateway recovery failed: code=${code}, signal=${signal}`);

            const mainWindow = deps.getMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('gateway:exited', { code, signal });
            } else {
              void dialog.showErrorBox(
                'xopc stopped',
                `The local service stopped (exit code: ${code ?? 'unknown'}, signal: ${signal ?? 'none'}).\n\n` +
                  'Restart the application.',
              );
            }
          },
          onRecovered: () => {
            gatewayExitedUnexpectedly = false;
            deps.embeddedBrowser?.revokeAllGrants('gateway_recovered');
            const previous = desktopEndpointHost;
            desktopEndpointHost = createEndpointHostInstance();
            void previous?.close().catch(() => {});
            void desktopEndpointHost.start();
            void maybeAutoStartTunnel();

            const mainWindow = deps.getMainWindow();
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const currentUrl = mainWindow.webContents.getURL();
            const stuckBlankOrFailed = hasMainFrameLoadFailed(mainWindow)
              || !currentUrl
              || currentUrl === 'about:blank'
              || currentUrl.startsWith('chrome-error://');
            if (stuckBlankOrFailed) {
              const targetOrigin = localGatewayOrigin({ port });
              console.info('[main] Reloading main window after gateway recovery from failed/blank load');
              void deps.loadMainWindowUrl(mainWindow, targetOrigin).catch((err) => {
                console.error('[main] Failed to reload main window after gateway recovery:', err);
              });
            } else {
              mainWindow.webContents.send('gateway:recovered');
            }
          },
        };
        reportProgress({ phase: 'checking-core' });
        const startupMode = await resolveGatewayStartupMode({ port, token, bindHost });
        if (startupMode === 'spawn') {
          reportProgress({ phase: 'starting-core' });
          if (!isCliBundlePresent()) {
            throw new Error(`Embedded gateway bundle is missing: ${resolveCliEntry()}`);
          }
          const child = spawnGatewayProcess(spawnOpts);
          reportProgress({ phase: 'connecting-assistant' });
          const readyPort = await waitForGatewayReady(port, token, child);
          registerEmbeddedGatewayRuntime(
            { ...spawnOpts, port: readyPort, authToken: token },
            child,
          );
        } else {
          registerGatewayConnection({ port, token });
        }
        setEmbeddedGatewayCredentials(port, token);
        void maybeAutoStartTunnel();
        startTunnelStatusPolling();
        reportProgress({ phase: 'opening-workspace' });
        const u = new URL(`${localGatewayOrigin({ port })}/`);
        u.hash = '#/chat';
        return { kind: 'url', href: u.toString(), openDevTools: false };
      } catch (e) {
        stopGatewayProcess();
        throw e;
      }
    }

    return { kind: 'file', path: join(import.meta.dirname, '../renderer/index.html') };
  }

  function clearCloudRefreshTimer(): void {
    if (cloudRefreshTimer) {
      clearTimeout(cloudRefreshTimer);
      cloudRefreshTimer = null;
    }
  }

  async function refreshActiveCloudToken(
    failedAccessToken?: string,
    seedData?: DesktopGatewaySettingsData,
  ): Promise<string | null> {
    if (cloudRefreshInFlight) return cloudRefreshInFlight;
    cloudRefreshInFlight = (async () => {
      try {
        const persisted = desktopGatewayData ?? (await desktopSettings.read());
        const currentData = seedData?.cloud ? seedData : persisted;
        if (!currentData.cloud) return null;
        const creds = await desktopSettings.cloud(currentData);
        if (
          failedAccessToken
          && creds.accessToken
          && creds.accessToken !== failedAccessToken
          && (creds.accessTokenExpiresAt === undefined || creds.accessTokenExpiresAt > Date.now() + 30_000)
        ) {
          return creds.accessToken;
        }
        const rotated = await refreshCloudSession({
          refreshToken: creds.refreshToken,
          baseUrl: creds.origin,
        });
        const expiresAt = Date.now() + rotated.expiresIn * 1000;
        const nextData = await desktopSettings.configureCloud({
          origin: rotated.baseUrl || creds.origin,
          accessToken: rotated.accessToken,
          refreshToken: rotated.refreshToken,
          accessTokenExpiresAt: expiresAt,
          ...(creds.email ? { email: creds.email } : {}),
          ...(creds.displayName ? { displayName: creds.displayName } : {}),
        });
        const preservedModeData: DesktopGatewaySettingsData = {
          ...nextData,
          mode: persisted.mode,
        };
        await desktopSettings.write(preservedModeData);
        desktopGatewayData = preservedModeData;
        if (activeGateway?.isCloud) {
          activeGateway = { ...activeGateway, token: rotated.accessToken };
          desktopTransport?.updateTargetToken(rotated.accessToken);
          setSelectedDesktopGateway(activeGateway);
          scheduleCloudTokenRefresh(expiresAt);
        }
        return rotated.accessToken;
      } catch {
        return null;
      } finally {
        cloudRefreshInFlight = null;
      }
    })();
    return cloudRefreshInFlight;
  }

  function scheduleCloudTokenRefresh(expiresAt?: number): void {
    clearCloudRefreshTimer();
    const delayMs = expiresAt
      ? Math.max(30_000, expiresAt - Date.now() - 5 * 60_000)
      : 45 * 60_000;
    cloudRefreshTimer = setTimeout(() => {
      void refreshActiveCloudToken();
    }, delayMs);
    cloudRefreshTimer.unref?.();
  }

  async function selectDesktopGateway(
    data: DesktopGatewaySettingsData,
    reportProgress: StartupProgressReporter = () => {},
  ): Promise<void> {
    let target: DesktopGatewayTarget;
    let localRoots: string[] | undefined;
    clearCloudRefreshTimer();
    if (data.mode === 'cloud') {
      let creds = await desktopSettings.cloud(data);
      const needsRefresh =
        !creds.accessToken
        || (creds.accessTokenExpiresAt !== undefined && creds.accessTokenExpiresAt <= Date.now() + 5 * 60_000);
      if (needsRefresh) {
        const refreshed = await refreshActiveCloudToken(undefined, data);
        if (!refreshed) {
          throw new Error('XOPC Cloud session expired. Please sign in again.');
        }
        const latest = desktopGatewayData ?? (await desktopSettings.read());
        data = { ...latest, mode: 'cloud' };
        creds = await desktopSettings.cloud(data);
      }
      // Zero-Cell bootstrap verifies session without blocking on cold Fly Machine wake.
      let bootstrap: Awaited<ReturnType<typeof fetchCloudBootstrap>>;
      try {
        bootstrap = await fetchCloudBootstrap({
          accessToken: creds.accessToken,
          baseUrl: creds.origin,
        });
      } catch (error) {
        if (!(error instanceof CloudAuthHttpError) || error.status !== 401) throw error;
        const refreshed = await refreshActiveCloudToken(creds.accessToken, data);
        if (!refreshed) {
          throw new Error('XOPC Cloud session expired. Please sign in again.');
        }
        const latest = desktopGatewayData ?? (await desktopSettings.read());
        data = { ...latest, mode: 'cloud' };
        creds = await desktopSettings.cloud(data);
        bootstrap = await fetchCloudBootstrap({
          accessToken: creds.accessToken,
          baseUrl: creds.origin,
        });
      }
      if (bootstrap.user.email && bootstrap.user.email !== creds.email) {
        data = {
          ...data,
          cloud: {
            ...data.cloud!,
            email: bootstrap.user.email,
            ...(bootstrap.user.name ? { displayName: bootstrap.user.name } : {}),
          },
        };
      }
      void prewarmCloudCell({ accessToken: creds.accessToken, baseUrl: creds.origin });
      target = {
        origin: creds.origin,
        token: creds.accessToken,
        scope: `cloud:${creds.origin}`,
        isCloud: true,
        onCloudUnauthorized: () => refreshActiveCloudToken(),
      };
      scheduleCloudTokenRefresh(creds.accessTokenExpiresAt);
    } else if (data.mode === 'remote') {
      const remote = await desktopSettings.remote(data);
      const upstream = new RemoteGatewayUpstream({
        ...remote,
        transport: remote.origin.startsWith('https:') ? 'direct' : 'ssh',
        identity: data.remote?.identity,
      });
      try {
        const identity = await upstream.authenticate();
        await assertGatewayCompatibility(remote);
        data = { ...data, remote: { ...data.remote!, identity } };
      } finally {
        upstream.close();
      }
      target = { ...remote, scope: remote.origin };
    } else {
      await resolveLocalWindowLoad(reportProgress);
      const ensuredConfig = await ensureGatewayConfigForElectron(getElectronUserPaths());
      updateOutboundProxy(ensuredConfig.outboundProxy);
      if (!getGatewayConnection()) {
        registerGatewayConnection({ port: ensuredConfig.port, token: ensuredConfig.token });
      }
      const local = getGatewayConnection();
      if (!local) throw new Error('Local Gateway is unavailable');
      localRoots = ensuredConfig.fileIpcRoots;
      target = { origin: localGatewayOrigin(local), token: local.token, scope: 'local' };
    }
    // Stop every native invocation and old realtime connection before changing authority.
    deps.embeddedBrowser?.revokeAllGrants('gateway_switched');
    await desktopEndpointHost?.close();
    if (data.mode === 'remote' || data.mode === 'cloud') {
      stopTunnelStatusPolling();
      await stopGatewayProcessAndWait();
    }
    if (localRoots) desktopFileRoots.splice(0, desktopFileRoots.length, ...localRoots);
    resetAllTerminals();
    desktopTransport!.select(target);
    activeGateway = target;
    setSelectedDesktopGateway(target);
    desktopPowerBridge.attach(target);
    desktopGatewayData = data;
    gatewayRevision += 1;
    await desktopSettings.write(data);
    await syncChromeBridgeRelay(data.mode === 'cloud');
    desktopEndpointHost = createEndpointHostInstance();
    void desktopEndpointHost.start();
    gatewayConnectionError = undefined;
  }

  async function resolveWindowLoad(
    reportProgress: StartupProgressReporter = () => {},
  ): Promise<{ kind: 'url'; href: string; openDevTools: boolean }> {
    await initializeDesktopGateway();
    if (!activeGateway) {
      try {
        await selectDesktopGateway(desktopGatewayData!, reportProgress);
      } catch (error) {
        if (desktopGatewayData?.mode !== 'remote' && desktopGatewayData?.mode !== 'cloud') throw error;
        gatewayConnectionError = error instanceof Error ? error.message : String(error);
      }
    }
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (
      devUrl
      && !app.isPackaged
      && !shouldEmbedGateway()
      && desktopGatewayData?.mode !== 'remote'
      && desktopGatewayData?.mode !== 'cloud'
    ) {
      try {
        setTrustedDesktopOrigin(new URL(devUrl).origin);
      } catch {
        setTrustedDesktopOrigin(desktopTransport!.origin);
      }
      return {
        kind: 'url',
        href: devUrl,
        openDevTools: true,
      };
    }
    setTrustedDesktopOrigin(desktopTransport!.origin);
    return {
      kind: 'url',
      href: desktopTransport!.origin + '/?gateway=' + gatewayRevision + '#/chat',
      openDevTools: false,
    };
  }

  function scheduleMainWindowReload(): void {
    setTimeout(() => {
      const mainWindow = deps.getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed() && desktopTransport) {
        const devUrl = process.env['ELECTRON_RENDERER_URL'];
        if (
          devUrl
          && !app.isPackaged
          && !shouldEmbedGateway()
          && desktopGatewayData?.mode !== 'remote'
          && desktopGatewayData?.mode !== 'cloud'
        ) {
          try {
            setTrustedDesktopOrigin(new URL(devUrl).origin);
          } catch {
            setTrustedDesktopOrigin(desktopTransport.origin);
          }
          void deps.loadMainWindowUrl(mainWindow, devUrl);
          return;
        }
        setTrustedDesktopOrigin(desktopTransport.origin);
        void deps.loadMainWindowUrl(
          mainWindow,
          desktopTransport.origin + '/?gateway=' + gatewayRevision + '#/chat',
        );
      }
    }, 100);
  }

  function registerGatewayIpc(ipcMain: IpcMain): void {
    ipcMain.handle('gateway:restart', async (event) => {
      assertTrustedRenderer(event);
      if (!shouldEmbedGateway() || desktopGatewayData?.mode === 'remote' || desktopGatewayData?.mode === 'cloud') {
        return { ok: false, message: 'The selected Gateway is managed on its server.' };
      }
      try {
        const paths = getElectronUserPaths();
        const { port, token } = await restartEmbeddedGatewayFromSavedConfig({
          configPath: paths.configPath,
          workspacePath: paths.workspacePath,
          resolveCredentials: async () => {
            const ensured = await ensureGatewayConfigForElectron(paths);
            updateOutboundProxy(ensured.outboundProxy);
            return ensured;
          },
        });
        setEmbeddedGatewayCredentials(port, token);
        deps.embeddedBrowser?.revokeAllGrants('gateway_restarted');
        await desktopEndpointHost?.close();
        activeGateway = { origin: localGatewayOrigin({ port }), token, scope: 'local' };
        setSelectedDesktopGateway(activeGateway);
        desktopPowerBridge.attach(activeGateway);
        desktopTransport?.select(activeGateway);
        desktopEndpointHost = createEndpointHostInstance();
        void desktopEndpointHost.start();
        return { ok: true, token: desktopTransport?.credential ?? token, port };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, message };
      }
    });

    ipcMain.handle('gateway:connection', (event) => {
      deps.assertMainRenderer(event);
      return {
        mode: desktopGatewayData?.mode ?? 'local',
        origin: activeGateway?.origin,
        remoteOrigin: desktopGatewayData?.remote?.origin ?? '',
        hasCredential: !!desktopGatewayData?.remote,
        cloudOrigin: desktopGatewayData?.cloud?.origin ?? DEFAULT_CLOUD_APP_URL,
        cloudEmail: desktopGatewayData?.cloud?.email,
        hasCloudSession: !!desktopGatewayData?.cloud,
        endpointConnected: desktopEndpointHost?.snapshot().connected ?? false,
        error: gatewayConnectionError,
      };
    });

    ipcMain.handle('gateway:switch', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      if (gatewaySwitching) return { ok: false, error: 'Gateway switch already in progress' };
      gatewaySwitching = true;
      try {
        const value = input as { mode?: unknown; origin?: unknown; credential?: unknown };
        if (
          !value
          || !['local', 'remote', 'cloud'].includes(String(value.mode))
          || Object.keys(value).some((key) => !['mode', 'origin', 'credential'].includes(key))
        ) {
          throw new Error('Invalid Gateway configuration');
        }
        if (
          value.mode === 'remote'
          && (typeof value.origin !== 'string'
            || (value.credential !== undefined && typeof value.credential !== 'string'))
        ) {
          throw new Error('Invalid Gateway configuration');
        }
        let next: DesktopGatewaySettingsData;
        if (value.mode === 'local') {
          next = { ...(await desktopSettings.read()), mode: 'local' as const };
        } else if (value.mode === 'cloud') {
          const current = await desktopSettings.read();
          if (!current.cloud) {
            throw new Error('Sign in to XOPC Cloud first');
          }
          next = { ...current, mode: 'cloud' as const };
        } else {
          next = await desktopSettings.configure(
            value.origin as string,
            value.credential as string | undefined,
          );
        }
        await selectDesktopGateway(next);
        // Reload this same window to discard old Gateway caches and transient UI state.
        scheduleMainWindowReload();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        gatewaySwitching = false;
      }
    });

    ipcMain.handle('gateway:cloud-send-otp', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      try {
        const value = (input && typeof input === 'object' ? input : {}) as {
          email?: unknown;
          baseUrl?: unknown;
        };
        if (typeof value.email !== 'string') {
          throw new Error('Enter a valid email address');
        }
        if (value.baseUrl !== undefined && typeof value.baseUrl !== 'string') {
          throw new Error('Invalid Cloud URL');
        }
        await sendCloudEmailOtp({
          email: value.email,
          ...(typeof value.baseUrl === 'string' && value.baseUrl.trim() ? { baseUrl: value.baseUrl } : {}),
        });
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    });

    ipcMain.handle('gateway:cloud-verify-otp', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      if (gatewaySwitching) {
        return { ok: false as const, error: 'Gateway switch already in progress' };
      }
      gatewaySwitching = true;
      try {
        const value = (input && typeof input === 'object' ? input : {}) as {
          email?: unknown;
          otp?: unknown;
          baseUrl?: unknown;
        };
        if (typeof value.email !== 'string' || typeof value.otp !== 'string') {
          throw new Error('Email and verification code are required');
        }
        const tokens = await verifyCloudEmailOtp({
          email: value.email,
          otp: value.otp,
          ...(typeof value.baseUrl === 'string' && value.baseUrl.trim() ? { baseUrl: value.baseUrl } : {}),
        });
        const next = await desktopSettings.configureCloud({
          origin: tokens.baseUrl || DEFAULT_CLOUD_APP_URL,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: Date.now() + tokens.expiresIn * 1000,
          email: tokens.user?.email ?? value.email.trim().toLowerCase(),
          ...(tokens.user?.name ? { displayName: tokens.user.name } : {}),
        });
        const bootstrap = await fetchCloudBootstrap({
          accessToken: tokens.accessToken,
          baseUrl: tokens.baseUrl || DEFAULT_CLOUD_APP_URL,
        }).catch(() => null);
        if (bootstrap?.access && !bootstrap.access.allowed) {
          return {
            ok: true as const,
            email: tokens.user?.email ?? value.email.trim().toLowerCase(),
            origin: tokens.baseUrl || DEFAULT_CLOUD_APP_URL,
            inviteRequired: true as const,
            access: bootstrap.access,
          };
        }
        await selectDesktopGateway(next);
        scheduleMainWindowReload();
        return {
          ok: true as const,
          email: tokens.user?.email ?? value.email.trim().toLowerCase(),
          origin: tokens.baseUrl || DEFAULT_CLOUD_APP_URL,
        };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      } finally {
        gatewaySwitching = false;
      }
    });

    ipcMain.handle('gateway:cloud-sign-out', async (event) => {
      deps.assertMainRenderer(event);
      if (gatewaySwitching) {
        return { ok: false as const, error: 'Gateway switch already in progress' };
      }
      gatewaySwitching = true;
      try {
        const current = await desktopSettings.read();
        if (current.cloud) {
          try {
            const creds = await desktopSettings.cloud(current);
            await logoutCloudSession({
              accessToken: creds.accessToken,
              refreshToken: creds.refreshToken,
              baseUrl: creds.origin,
            });
          } catch {
            // Best-effort remote revoke.
          }
        }
        const next = await desktopSettings.clearCloud('local');
        await selectDesktopGateway(next);
        scheduleMainWindowReload();
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      } finally {
        gatewaySwitching = false;
      }
    });

    ipcMain.handle('gateway:cloud-redeem-invite', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      if (gatewaySwitching) {
        return { ok: false as const, error: 'Gateway switch already in progress' };
      }
      gatewaySwitching = true;
      try {
        const value = (input && typeof input === 'object' ? input : {}) as { code?: unknown };
        if (typeof value.code !== 'string' || !value.code.trim()) {
          return { ok: false as const, code: 'invalid_invite_code', error: 'Invite code is required' };
        }
        const current = desktopGatewayData ?? (await desktopSettings.read());
        if (!current.cloud) {
          return { ok: false as const, error: 'Not signed in to XOPC Cloud' };
        }
        let creds = await desktopSettings.cloud(current);
        let result = await redeemCloudInviteCode({
          accessToken: creds.accessToken,
          code: value.code,
          baseUrl: creds.origin,
        });
        if (!result.ok && result.code === 'unauthorized') {
          const refreshed = await refreshActiveCloudToken();
          if (refreshed) {
            creds = await desktopSettings.cloud(desktopGatewayData ?? (await desktopSettings.read()));
            result = await redeemCloudInviteCode({
              accessToken: refreshed,
              code: value.code,
              baseUrl: creds.origin,
            });
          }
        }
        if (!result.ok) {
          return result;
        }
        const latest = await desktopSettings.read();
        await selectDesktopGateway(latest);
        scheduleMainWindowReload();
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      } finally {
        gatewaySwitching = false;
      }
    });

    ipcMain.handle('gateway:cloud-join-waitlist', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      try {
        const value = (input && typeof input === 'object' ? input : {}) as { note?: unknown };
        const note = typeof value.note === 'string' ? value.note : undefined;
        const current = desktopGatewayData ?? (await desktopSettings.read());
        if (!current.cloud) {
          return { ok: false as const, error: 'Not signed in to XOPC Cloud' };
        }
        const creds = await desktopSettings.cloud(current);
        return await submitCloudWaitlist({
          accessToken: creds.accessToken,
          note,
          baseUrl: creds.origin,
        });
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    });

    ipcMain.handle('gateway:cloud-bootstrap', async (event) => {
      deps.assertMainRenderer(event);
      try {
        const current = desktopGatewayData ?? (await desktopSettings.read());
        if (!current.cloud) {
          return { ok: false as const, error: 'Not signed in to XOPC Cloud' };
        }
        let creds = await desktopSettings.cloud(current);
        try {
          const bootstrap = await fetchCloudBootstrap({
            accessToken: creds.accessToken,
            baseUrl: creds.origin,
          });
          return { ok: true as const, bootstrap };
        } catch (error) {
          if (!(error instanceof CloudAuthHttpError) || error.status !== 401) throw error;
          const refreshed = await refreshActiveCloudToken(creds.accessToken);
          if (!refreshed) throw new Error('Cloud session expired');
          creds = await desktopSettings.cloud(desktopGatewayData ?? (await desktopSettings.read()));
          const bootstrap = await fetchCloudBootstrap({
            accessToken: refreshed,
            baseUrl: creds.origin,
          });
          return { ok: true as const, bootstrap };
        }
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    });

    ipcMain.handle('gateway:get-credential', (event) => {
      let devRendererOrigin: string | undefined;
      const devUrl = process.env['ELECTRON_RENDERER_URL'];
      if (devUrl) {
        try {
          devRendererOrigin = new URL(devUrl).origin;
        } catch {
          devRendererOrigin = undefined;
        }
      }
      assertGatewayCredentialRenderer(event, {
        mainWindow: deps.getMainWindow(),
        expectedOrigins: [desktopTransport?.origin, devRendererOrigin],
      });
      if (devRendererOrigin) {
        try {
          const senderUrl = event.senderFrame?.url || event.sender.getURL();
          if (senderUrl && new URL(senderUrl).origin === devRendererOrigin) {
            return getGatewayCredential();
          }
        } catch {
          /* fall through to desktopTransport credential */
        }
      }
      return desktopTransport?.credential ?? getGatewayCredential();
    });

    ipcMain.handle('gateway:discover-cloud', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      try {
        const value = (input && typeof input === 'object' ? input : {}) as {
          platformUrl?: unknown;
        };
        if (value.platformUrl !== undefined && typeof value.platformUrl !== 'string') {
          throw new Error('Invalid platform URL');
        }
        const platformUrl =
          typeof value.platformUrl === 'string' ? value.platformUrl : undefined;
        const discovery = await discoverCloudCompanionTarget({
          ...(platformUrl !== undefined ? { platformUrl } : {}),
          resolveSavedCloudToken: async () =>
            (await getProviderAuthService().resolveApiKey('xopc-cloud')) ?? undefined,
        });
        return { ok: true as const, discovery };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    ipcMain.handle('gateway:connect-cloud', async (event, input: unknown) => {
      deps.assertMainRenderer(event);
      if (gatewaySwitching) {
        return { ok: false as const, error: 'Gateway switch already in progress' };
      }
      gatewaySwitching = true;
      try {
        const value = (input && typeof input === 'object' ? input : {}) as {
          platformUrl?: unknown;
          credential?: unknown;
        };
        if (value.platformUrl !== undefined && typeof value.platformUrl !== 'string') {
          throw new Error('Invalid platform URL');
        }
        if (value.credential !== undefined && typeof value.credential !== 'string') {
          throw new Error('Invalid Gateway credential');
        }
        const platformUrl =
          typeof value.platformUrl === 'string' ? value.platformUrl : undefined;
        const explicitToken =
          typeof value.credential === 'string' ? value.credential.trim() : undefined;
        const discovery = await discoverCloudCompanionTarget({
          ...(platformUrl !== undefined ? { platformUrl } : {}),
          resolveSavedCloudToken: async () =>
            (await getProviderAuthService().resolveApiKey('xopc-cloud')) ?? undefined,
        });
        if (!discovery.managedRuntime || !discovery.brainOrigin) {
          return {
            ok: false as const,
            code: 'MANAGED_RUNTIME_UNAVAILABLE' as const,
            error: 'This XOPC Platform does not advertise a managed Cloud Brain runtime',
          };
        }
        const savedToken =
          explicitToken
          || (await getProviderAuthService().resolveApiKey('xopc-cloud'))?.trim();
        if (!savedToken) {
          return {
            ok: false as const,
            code: 'AUTH_REQUIRED' as const,
            consoleLoginUrl: discovery.consoleLoginUrl,
            error: 'Sign in to XOPC Cloud or enter an access token first',
          };
        }
        const next = await desktopSettings.configure(discovery.brainOrigin, savedToken);
        await selectDesktopGateway(next);
        scheduleMainWindowReload();
        return {
          ok: true as const,
          brainOrigin: discovery.brainOrigin,
          displayName: discovery.displayName,
        };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        gatewaySwitching = false;
      }
    });
  }

  return {
    initializeDesktopGateway,
    ensureEndpointHost,
    resolveWindowLoad,
    getActiveGateway: () => activeGateway,
    getDesktopEndpointHost: () => desktopEndpointHost,
    getProjectMountStore: () => projectMountStore,
    getCompanionAuditLog: (limit = 20) => companionAuditEntries.slice(0, Math.max(1, Math.min(100, limit))),
    getVerifiedGatewayId,
    getOutboundProxy,
    getDesktopFileRoots: () => desktopFileRoots,
    hasGatewayExitedUnexpectedly: () => gatewayExitedUnexpectedly,
    registerGatewayIpc,
    closeEndpointHost: async () => {
      clearCloudRefreshTimer();
      unsubscribeDesktopPower?.();
      unsubscribeDesktopPower = null;
      await Promise.allSettled([
        // Only notify an external local Gateway; when quitting an owned embedded Gateway we are
        // stopping that exact process in parallel so a DELETE request would only race/timeout.
        desktopPowerBridge.detach({ notifyDisconnect: !isEmbeddedGatewayRegistered() }),
        desktopEndpointHost?.close(),
        chromeBridgeRelay?.close(),
        Promise.resolve(localCodingRunner.dispose()),
      ]);
      chromeBridgeRelay = undefined;
    },
    closeTransport: () => desktopTransport?.close(),
  };
}
