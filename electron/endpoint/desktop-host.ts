import { hostname, release } from 'node:os';
import { createHash, createHmac, generateKeyPairSync, randomUUID, sign, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, stat, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { app, clipboard, dialog, powerSaveBlocker, safeStorage, shell, type BrowserWindow } from 'electron';
import WebSocket from 'ws';
import { EndpointToolClientError, EndpointToolHostController, EndpointToolRegistry, type EndpointToolApprovalRequest } from '@xopcai/endpoint-tools-client';
import { createDesktopEndpointToolDefinitions } from '@xopcai/endpoint-tools-client/desktop-tools';
import {
  desktopCapabilitySigningPayload,
  desktopCapabilityTitles,
  desktopDeviceCapabilityGrantSchema,
  desktopDeviceChatToolSchema,
  deviceFolderChangeSchema,
  deviceFolderSigningPayload,
  endpointHelloSigningPayload,
  type DesktopCapabilitySnapshot,
  type DeviceFolderSnapshot,
  type EndpointHelloPayload,
  type EndpointTurnClaim,
} from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, RealtimeConnectionError, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  type DesktopManagedBrowserRequest,
} from '@xopcai/browser-control-contract/embedded';
import type { EmbeddedBrowserService } from '../browser/browser-host.js';
import { getElectronShellLanguage, showEndpointNotification } from '../ipc/system-settings-ipc.js';
import { MIME_TYPE_BY_EXTENSION } from '../ipc/file-ipc.js';
import { normalizeExternalHttpUrl } from '../external-url.js';
import { assertGatewayCompatibility, GATEWAY_PROTOCOL_INCOMPATIBLE } from '../gateway-compatibility.js';
import { getElectronClientHeaders, setElectronRuntimeAppVersion } from '../client-metadata.js';
import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { createLogger } from '../../src/utils/logger.js';
import { DesktopFolderStore } from '../files/device-folders.js';
import { localGatewayOrigin } from '../gateway/local-connection.js';
import type { DesktopGatewayTarget } from '../gateway/desktop-transport.js';
import {
  CloudStandbyClient,
  CLOUD_CELL_HIBERNATED_CLOSE_CODE,
  type CloudCompanionUnattendedMode,
  type CloudStandbyProjectSummary,
} from './cloud-standby-client.js';
import { DesktopCapabilityStore } from './device-capability-store.js';
import { uploadDesktopFrame } from './frame-upload.js';
import { getDesktopEndpointMessages } from './messages.js';

type Identity = { principalId: string; publicKey: string; encryptedPrivateKey: string; displayName?: string };
const log = createLogger('DesktopEndpointHost');

export class DesktopEndpointHost {
  private client?: RealtimeClient;
  private standbyClient?: CloudStandbyClient;
  private controller?: EndpointToolHostController;
  private claim?: EndpointTurnClaim;
  private retry?: ReturnType<typeof setTimeout>;
  private resumeSettleTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private connecting = false;
  private paused = false;
  private cellHibernated = false;
  private activeToolLabel?: string;
  private error?: string;
  private reenrollmentRequired = false;
  private reenrolling = false;
  private readonly lifetime = new AbortController();
  private folders?: DesktopFolderStore;
  private publishFolders?: (snapshot: DeviceFolderSnapshot) => Promise<void>;
  private folderGatewayAccess = false;
  private capabilityStore?: DesktopCapabilityStore;
  private changeCapability?: (value: unknown) => Promise<DesktopCapabilitySnapshot | undefined>;
  private screenLocked = false;
  private unattendedMode: CloudCompanionUnattendedMode = 'locked_block';
  private powerSaveBlockerId: number | null = null;
  private verifiedGatewayId?: string;

  constructor(private readonly options: {
    connection(): (DesktopGatewayTarget | { port: number; token: string }) | undefined;
    window(): BrowserWindow | null;
    embeddedBrowser?: EmbeddedBrowserService;
    launchSecret?: () => string | undefined;
    extraTools?: () => import('@xopcai/endpoint-tools-client').EndpointToolDefinition[];
    getStandbyProjects?: () => Promise<CloudStandbyProjectSummary[]>;
    getCodingAgents?: () => Promise<string[]>;
    getChromeBridgeStatus?: () => { connected: boolean; tabsCount: number };
    onCompanionPaused?: () => void;
    onCompanionStateChange?: (state: {
      standbyConnected: boolean;
      cellAttached: boolean;
      paused: boolean;
      screenLocked: boolean;
      unattendedMode: CloudCompanionUnattendedMode;
      activeToolLabel?: string;
      cellLifecycle?: string;
    }) => void;
  }) {
    this.loadCompanionPolicySync();
  }

  private companionPolicyPath(): string {
    return join(app.getPath('userData'), 'cloud-companion-policy.json');
  }

  private loadCompanionPolicySync(): void {
    void readFile(this.companionPolicyPath(), 'utf8')
      .then((raw) => {
        const parsed = JSON.parse(raw) as { unattendedMode?: unknown };
        if (parsed.unattendedMode === 'locked_projects_only') {
          this.unattendedMode = 'locked_projects_only';
          this.syncPowerSaveBlocker();
          void this.standbyClient?.publishUpdate();
          this.emitCompanionState();
        }
      })
      .catch(() => {
        /* defaults to locked_block */
      });
  }

  private syncPowerSaveBlocker(): void {
    const shouldHold = !this.stopped && !this.paused && this.unattendedMode === 'locked_projects_only';
    if (shouldHold && this.powerSaveBlockerId === null) {
      try {
        this.powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      } catch {
        this.powerSaveBlockerId = null;
      }
    } else if (!shouldHold && this.powerSaveBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId);
        }
      } catch {
        /* ignore */
      }
      this.powerSaveBlockerId = null;
    }
  }

  private visible(): boolean {
    const w = this.options.window();
    return !!w && !w.isDestroyed() && !w.isMinimized() && w.isVisible();
  }

  snapshot() {
    const conn = this.options.connection();
    const isCloud = Boolean(conn && 'isCloud' in conn && conn.isCloud);
    const chrome = this.options.getChromeBridgeStatus?.() ?? { connected: false, tabsCount: 0 };
    return {
      connected: !!this.claim,
      claim: this.claim,
      error: this.error,
      reenrollmentRequired: this.reenrollmentRequired,
      platform: process.platform,
      isCloud,
      standbyConnected: this.standbyClient?.isConnected() ?? false,
      cellLifecycle: this.standbyClient?.getCellLifecycle(),
      paused: this.paused,
      screenLocked: this.screenLocked,
      unattendedMode: this.unattendedMode,
      activeToolLabel: this.activeToolLabel,
      chromeConnected: chrome.connected,
      chromeTabsCount: chrome.tabsCount,
    };
  }

  isPaused(): boolean {
    return this.paused;
  }

  isScreenLocked(): boolean {
    return this.screenLocked;
  }

  getUnattendedMode(): CloudCompanionUnattendedMode {
    return this.unattendedMode;
  }

  /**
   * Verifies a Gateway-signed single-use remote command approval HMAC against this active
   * endpoint's secret `turnToken`. Prevents prompt-injected LLMs from forging remote approvals.
   */
  verifyRemoteApprovalSignature(input: {
    approvalId: string;
    argsHash: string;
    approvedAt: number;
    signature: string;
  }): boolean {
    const token = this.claim?.token;
    if (!token || !input.signature) return false;
    const expected = createHmac('sha256', token)
      .update(`remote-approval:v1:${input.approvalId}:${input.argsHash}:${input.approvedAt}`)
      .digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(input.signature, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async setUnattendedMode(mode: CloudCompanionUnattendedMode): Promise<CloudCompanionUnattendedMode> {
    const normalized: CloudCompanionUnattendedMode =
      mode === 'locked_projects_only' ? 'locked_projects_only' : 'locked_block';
    this.unattendedMode = normalized;
    this.syncPowerSaveBlocker();
    await writeTextAtomic(
      this.companionPolicyPath(),
      JSON.stringify({ unattendedMode: normalized }, null, 2),
      { mode: 0o600 },
    ).catch((err) => {
      log.warn({ err }, 'Failed to persist companion unattended policy');
    });
    void this.standbyClient?.publishUpdate();
    this.emitCompanionState();
    return normalized;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.syncPowerSaveBlocker();
    if (paused) {
      this.options.onCompanionPaused?.();
      this.disconnectCellSession('companion_paused');
    } else if (!this.stopped) {
      const conn = this.options.connection();
      const isCloud = Boolean(conn && 'isCloud' in conn && conn.isCloud);
      if (!isCloud || this.standbyClient?.getCellLifecycle() === 'online') {
        void this.attachCell();
      }
    }
    void this.standbyClient?.publishUpdate();
    this.emitCompanionState();
  }

  notifyStandbyMetadataChanged(): void {
    void this.standbyClient?.publishUpdate();
  }

  /**
   * Re-registers endpoint tools with an already-attached Gateway/Cell when dynamic local bridges
   * (such as the local Chrome extension) connect or disconnect. Never wakes a hibernated Cloud Cell.
   */
  refreshAttachedCapabilities(): void {
    void this.standbyClient?.publishUpdate();
    if (this.stopped || this.paused || !this.claim) return;
    this.disconnectCellSession('capabilities_changed');
    void this.attachCell();
  }

  private emitCompanionState(): void {
    this.options.onCompanionStateChange?.({
      standbyConnected: this.standbyClient?.isConnected() ?? false,
      cellAttached: Boolean(this.claim),
      paused: this.paused,
      screenLocked: this.screenLocked,
      unattendedMode: this.unattendedMode,
      activeToolLabel: this.activeToolLabel,
      cellLifecycle: this.standbyClient?.getCellLifecycle(),
    });
  }

  private disconnectCellSession(reason: string): void {
    clearTimeout(this.retry);
    this.claim = undefined;
    this.activeToolLabel = undefined;
    this.publishFolders = undefined;
    this.changeCapability = undefined;
    this.options.embeddedBrowser?.revokeAllGrants(reason);
    const current = this.client;
    this.client = undefined;
    current?.disconnect();
    this.controller?.disconnect();
    this.controller = undefined;
    this.emitCompanionState();
  }

  async deviceFolders() {
    if (!this.folders) return;
    return {
      endpointId: this.claim?.endpointId,
      ready: !!this.publishFolders && !!this.claim,
      gatewayAccess: this.folderGatewayAccess,
      ...await this.folders.snapshot(),
    };
  }

  async deviceCapabilities() {
    if (!this.capabilityStore) return;
    return {
      endpointId: this.claim?.endpointId,
      ready: Boolean(this.changeCapability),
      ...await this.capabilityStore.snapshot(),
    };
  }

  async changeDeviceCapability(value: unknown) {
    if (!this.changeCapability) throw new Error('DESKTOP_CAPABILITY_CONNECTION_REQUIRED');
    return this.changeCapability(value);
  }

  getVerifiedGatewayId(): string | undefined {
    return this.verifiedGatewayId;
  }

  setScreenLocked(locked: boolean): void {
    this.screenLocked = locked;
    this.client?.sendPing();
    this.options.embeddedBrowser?.setScreenLocked(locked);
    void this.standbyClient?.publishUpdate();
    this.emitCompanionState();
  }

  onSystemSuspend(): void {
    clearTimeout(this.resumeSettleTimer);
    this.resumeSettleTimer = undefined;
    this.standbyClient?.setSuspended(true);
  }

  onSystemResume(): void {
    if (this.stopped) return;
    this.standbyClient?.forceReconnect('system_resume');
    clearTimeout(this.resumeSettleTimer);
    this.resumeSettleTimer = setTimeout(() => {
      this.resumeSettleTimer = undefined;
      if (!this.stopped && this.standbyClient && !this.standbyClient.isConnected()) {
        this.standbyClient.forceReconnect('system_resume_settle');
      }
    }, 3_000);
    this.resumeSettleTimer.unref?.();
  }

  async changeDeviceFolder(value: unknown): Promise<DeviceFolderSnapshot | undefined> {
    const input = deviceFolderChangeSchema.parse(value);
    const publish = this.publishFolders;
    const origin = this.claim;
    const folders = this.folders;
    const window = this.options.window();
    const connection = this.options.connection();
    if (!publish || !origin || !folders || !window || !this.visible() || !connection) throw new Error('DESKTOP_FOLDER_CONNECTION_REQUIRED');
    if (!('revoke' in input) && !this.folderGatewayAccess) throw new Error('DESKTOP_FOLDER_GATEWAY_ACCESS_REQUIRED');
    if ('revoke' in input) return folders.change(input, publish);
    const zh = getElectronShellLanguage().startsWith('zh');
    if ('id' in input) {
      const previous = (await folders.snapshot()).folders.find(folder => folder.id === input.id);
      if (!previous) throw new Error('FOLDER_AUTHORIZATION_CHANGED');
      if (previous.access === 'gateway') return folders.snapshot();
      const confirmation = await dialog.showMessageBox(window, {
        type: 'question',
        title: zh ? '文件夹授权' : 'Folder access',
        message: zh ? `允许当前 Gateway 只读访问「${previous.label}」？` : `Give the current Gateway read-only access to “${previous.label}”?`,
        buttons: zh ? ['取消', '允许'] : ['Cancel', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: this.lifetime.signal,
      });
      if (confirmation.response !== 1 || this.claim !== origin || this.stopped) return;
      return folders.change(input, publish);
    }
    const defaultPath = input.kind === 'custom' ? undefined : app.getPath(input.kind);
    const selection = await dialog.showOpenDialog(window, {
      title: zh ? '选择要向当前 Gateway 开放的只读文件夹' : 'Choose a folder for read-only Gateway access',
      buttonLabel: zh ? '允许访问' : 'Allow access',
      properties: ['openDirectory'],
      defaultPath,
    });
    if (selection.canceled || !selection.filePaths[0] || this.claim !== origin || this.stopped) return;
    const path = await realpath(selection.filePaths[0]);
    const preset = defaultPath ? await realpath(defaultPath).catch(() => undefined) : undefined;
    if (this.claim !== origin || this.stopped) return;
    return folders.change({ kind: path === preset ? input.kind : 'custom', path }, publish);
  }

  async start(): Promise<void> {
    if (this.stopped || this.reenrollmentRequired) return;
    const connection = this.options.connection();
    const isCloud = Boolean(connection && 'isCloud' in connection && connection.isCloud);

    if (isCloud) {
      // In Cloud mode, connect to the zero-wake Edge Standby Hub first.
      // Only attach the passive Cell Endpoint WS when Edge reports the Cell is online/awake!
      if (!this.standbyClient) {
        this.standbyClient = new CloudStandbyClient({
          getTarget: () => {
            const current = this.options.connection();
            return current && 'isCloud' in current && current.isCloud ? current : undefined;
          },
          getAuthToken: () => this.resolveCompanionDeviceToken(),
          onAuthRejected: () => this.clearCachedCompanionDeviceToken(),
          getPayload: async () => {
            const identity = await this.identity();
            const projects = (await this.options.getStandbyProjects?.().catch(() => [])) ?? [];
            const codingAgents = (await this.options.getCodingAgents?.().catch(() => [])) ?? [];
            const chrome = this.options.getChromeBridgeStatus?.() ?? { connected: false, tabsCount: 0 };
            const capabilities = ['desktop.folders', 'desktop.workspace'];
            if (chrome.connected) capabilities.push('browser.control');
            if (codingAgents.length > 0) capabilities.push('desktop.coding');
            return {
              deviceId: identity.data.principalId,
              principalId: identity.data.principalId,
              displayName: identity.data.displayName ?? 'xopc Desktop',
              platform: process.platform,
              paused: this.paused,
              screenLocked: this.screenLocked,
              unattendedMode: this.unattendedMode,
              activeToolLabel: this.activeToolLabel ?? null,
              chromeConnected: chrome.connected,
              chromeTabsCount: chrome.tabsCount,
              projects,
              capabilities,
              codingAgents,
            };
          },
          onCellAwake: () => {
            this.cellHibernated = false;
            if (!this.paused && !this.stopped) {
              void this.attachCell();
            }
          },
          onCellHibernated: () => {
            this.cellHibernated = true;
            this.disconnectCellSession('cell_hibernated');
          },
          onRemotePausedChanged: (paused) => {
            log.info({ paused }, 'Received remote Kill Switch state from Cloud Edge');
            this.setPaused(paused);
          },
          onStateChange: () => {
            this.emitCompanionState();
          },
        });
        this.standbyClient.start();
      }
      return;
    }

    await this.attachCell();
  }

  async attachCell(): Promise<void> {
    if (this.stopped || this.paused || this.connecting || this.client || this.reenrollmentRequired) return;
    clearTimeout(this.retry);
    this.connecting = true;
    try {
      await this.connect();
      this.error = undefined;
    } catch (error) {
      if (error instanceof Error && (error.message === 'CELL_HIBERNATED' || error.message.includes('HTTP 409'))) {
        const conn = this.options.connection();
        if (conn && 'isCloud' in conn && conn.isCloud) {
          this.cellHibernated = true;
          this.error = undefined;
          return;
        }
      }
      if (!this.reenrollmentRequired) {
        this.error = error instanceof Error && error.message === GATEWAY_PROTOCOL_INCOMPATIBLE
          ? getDesktopEndpointMessages(getElectronShellLanguage()).protocolIncompatible
          : 'Desktop endpoint is not ready. Check the selected Gateway and keychain.';
      }
      const conn = this.options.connection();
      const isCloud = Boolean(conn && 'isCloud' in conn && conn.isCloud);
      // In Cloud mode, never retry blindly if the Cell is hibernated (wait for standby `cell.awake`)
      const shouldRetry = !this.stopped
        && !this.paused
        && !this.reenrollmentRequired
        && !(isCloud && this.cellHibernated)
        && !(error instanceof RealtimeConnectionError && !error.retryable);
      if (shouldRetry) {
        this.retry = setTimeout(() => { void this.attachCell(); }, isCloud ? 5_000 : 2_000);
      }
    } finally {
      this.connecting = false;
    }
  }

  private createIdentity(): { data: Identity; privateKey: string } {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Desktop identity requires the OS keychain');
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const data: Identity = {
      principalId: randomUUID(),
      displayName: hostname().replace(/\.local$/i, '').slice(0, 120) || 'xopc Desktop',
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      encryptedPrivateKey: safeStorage.encryptString(privateKey).toString('base64'),
    };
    return { data, privateKey };
  }

  async reenroll(): Promise<void> {
    if (!this.reenrollmentRequired || this.reenrolling || this.connecting || this.stopped || !this.visible()) return;
    this.reenrolling = true;
    try {
      const t = getDesktopEndpointMessages(getElectronShellLanguage());
      const answer = await dialog.showMessageBox(this.options.window()!, {
        type: 'warning',
        title: t.title,
        message: t.reenroll.message,
        detail: t.reenroll.detail,
        buttons: [t.cancel, t.reenroll.confirm],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: this.lifetime.signal,
      });
      if (answer.response !== 1 || this.stopped || !this.visible()) return;
      const identity = this.createIdentity();
      await writeTextAtomic(this.identityPath(), JSON.stringify(identity.data), { mode: 0o600 });
      if (this.stopped) return;
      this.reenrollmentRequired = false;
      await this.start();
    } finally {
      this.reenrolling = false;
    }
  }

  private principalRevoked(): void {
    this.reenrollmentRequired = true;
    clearTimeout(this.retry);
    this.claim = undefined;
    this.options.embeddedBrowser?.revokeAllGrants('principal_revoked');
    this.changeCapability = undefined;
    this.client?.disconnect();
    this.client = undefined;
    this.controller?.disconnect();
    this.controller = undefined;
    this.error = 'Desktop identity was revoked. Re-register this device in Device settings.';
  }

  private identityPath(): string {
    const connection = this.options.connection();
    if (!connection || !('scope' in connection) || connection.scope === 'local') {
      return join(app.getPath('userData'), 'desktop-endpoint-identity.json');
    }
    return join(app.getPath('userData'), 'desktop-endpoint-identities', createHash('sha256').update(connection.origin).digest('hex') + '.json');
  }

  private async identity(): Promise<{ data: Identity; privateKey: string }> {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Desktop identity requires the OS keychain');
    const path = this.identityPath();
    await mkdir(dirname(path), { recursive: true });
    try {
      const data = JSON.parse(await readFile(path, 'utf8')) as Identity;
      return { data, privateKey: safeStorage.decryptString(Buffer.from(data.encryptedPrivateKey, 'base64')) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const identity = this.createIdentity();
      await writeFile(path, JSON.stringify(identity.data), { mode: 0o600, flag: 'wx' });
      return identity;
    }
  }

  private async connect(): Promise<void> {
    const initialConnection = this.options.connection();
    if (!initialConnection) throw new Error('Gateway unavailable');
    const getLiveConnection = () => this.options.connection() ?? initialConnection;
    const isCloudConnection = (conn: DesktopGatewayTarget | { port: number; token: string }): conn is DesktopGatewayTarget =>
      'isCloud' in conn && Boolean(conn.isCloud);
    let activeCloudToken: string | undefined = isCloudConnection(initialConnection)
      ? await this.resolveCompanionDeviceToken()
      : undefined;
    const resolveEffectiveToken = (): string => {
      const live = getLiveConnection();
      return isCloudConnection(live) ? (activeCloudToken || live.token) : live.token;
    };
    const base = 'origin' in initialConnection ? initialConnection.origin : localGatewayOrigin(initialConnection);
    const buildHeaders = (includeJson = true): Record<string, string> => {
      const live = getLiveConnection();
      return {
        ...getElectronClientHeaders(),
        Authorization: `Bearer ${resolveEffectiveToken()}`,
        ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
        ...(isCloudConnection(live)
          ? { 'x-xopc-ws-role': 'companion-endpoint' }
          : {}),
      };
    };
    const fetchWithCloudRefresh = async (path: string, init: RequestInit): Promise<Response> => {
      let response = await fetch(base + path, { ...init, headers: { ...buildHeaders(init.method === 'POST'), ...(init.headers as Record<string, string> | undefined) } });
      const live = getLiveConnection();
      if (response.status === 401 && isCloudConnection(live)) {
        if (activeCloudToken) {
          activeCloudToken = undefined;
          await this.clearCachedCompanionDeviceToken();
        }
        const refreshed = live.onCloudUnauthorized ? await live.onCloudUnauthorized() : false;
        activeCloudToken = await this.resolveCompanionDeviceToken();
        if (refreshed || activeCloudToken) {
          response = await fetch(base + path, { ...init, headers: { ...buildHeaders(init.method === 'POST'), ...(init.headers as Record<string, string> | undefined) } });
        }
      }
      return response;
    };
    const request = async (path: string, body: unknown, signal?: AbortSignal) => {
      const result = await fetchWithCloudRefresh(path, {
        method: 'POST',
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any([this.lifetime.signal, signal ?? AbortSignal.timeout(10_000)]),
      });
      if (!result.ok) {
        const error = await result.json().catch(() => null);
        if (result.status === 409 && error?.error?.code === 'cell_hibernated' && isCloudConnection(getLiveConnection())) {
          this.cellHibernated = true;
          throw new Error('CELL_HIBERNATED');
        }
        if (!this.stopped && path === '/api/endpoint-tools/principals' && result.status === 403 && error?.error?.code === 'PRINCIPAL_REVOKED') {
          this.principalRevoked();
        }
        throw new Error(`Desktop connection HTTP ${result.status}`);
      }
      return result.json();
    };
    const identity = await this.identity();
    const identityDirectory = dirname(this.identityPath());
    const displayName = identity.data.displayName ?? 'xopc Desktop';
    const registerIdentity = async () => {
      const live = getLiveConnection();
      await assertGatewayCompatibility(
        {
          ...live,
          token: resolveEffectiveToken(),
          ...(isCloudConnection(live)
            ? { extraHeaders: { 'x-xopc-ws-role': 'companion-endpoint' } }
            : {}),
        },
        this.lifetime.signal,
      );
      return request('/api/endpoint-tools/principals', {
        principalId: identity.data.principalId,
        publicKey: identity.data.publicKey,
        kind: 'desktop',
        platform: process.platform,
        displayName,
      });
    };
    await registerIdentity();
    if (this.stopped || this.paused) return;
    const compatibilityResponse = await fetchWithCloudRefresh('/api/endpoint-tools/compatibility', {
      method: 'GET',
      redirect: 'error',
      signal: this.lifetime.signal,
    });
    if (!compatibilityResponse.ok) throw new Error('Gateway compatibility is unavailable');
    const compatibility = await compatibilityResponse.json() as {
      payload?: {
        gatewayId?: string;
        deviceStateToolsV1?: boolean;
        deviceFolderConnectionsV1?: boolean;
        deviceFolderGatewayAccessV1?: boolean;
        desktopCapabilityAccessV1?: boolean;
        embeddedBrowserControlV1?: boolean;
      };
    };
    const endpointId = `${identity.data.principalId}:${randomUUID()}`;
    const foldersSupported = compatibility.payload?.deviceFolderConnectionsV1 === true;
    const embeddedBrowserSupported = compatibility.payload?.embeddedBrowserControlV1 === true;
    const gatewayId = compatibility.payload?.gatewayId;
    if (gatewayId) this.verifiedGatewayId = gatewayId;
    const gatewayScope = gatewayId && createHash('sha256').update(gatewayId).digest('hex');
    const capabilityStore = gatewayScope && compatibility.payload?.desktopCapabilityAccessV1 === true
      ? new DesktopCapabilityStore(join(identityDirectory, 'desktop-capability-grants', identity.data.principalId, gatewayScope + '.json'))
      : undefined;
    this.capabilityStore = capabilityStore;
    const getAvailability = () => !this.screenLocked && (capabilityStore ? this.visible() : this.options.window()?.isFocused())
      ? 'foreground' as const : 'background' as const;
    this.folderGatewayAccess = Boolean(gatewayScope) && compatibility.payload?.deviceFolderGatewayAccessV1 === true;
    const folderDirectory = join(identityDirectory, 'desktop-folder-grants');
    const previousFolderPath = join(folderDirectory, identity.data.principalId + '.json');
    const folderPath = this.folderGatewayAccess && gatewayScope
      ? join(folderDirectory, identity.data.principalId + '.' + gatewayScope + '.json') : previousFolderPath;
    const folders = new DesktopFolderStore(
      () => folderPath,
      extension => MIME_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream',
      folderPath !== previousFolderPath ? previousFolderPath : undefined,
    );
    this.folders = foldersSupported ? folders : undefined;
    const registry = new EndpointToolRegistry([
      ...(foldersSupported ? folders.definitions() : []),
      ...createDesktopEndpointToolDefinitions(() => ({
        device: {
          readState: async () => ({
            platform: process.platform,
            systemVersion: release(),
            locale: app.getLocale(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        },
        file: {
          pickEndpointFile: async () => {
            const result = await dialog.showOpenDialog({ properties: ['openFile'] });
            if (result.canceled || !result.filePaths[0]) return null;
            const path = result.filePaths[0];
            const metadata = await stat(path);
            if (!metadata.isFile() || metadata.size > 25 * 1024 * 1024) throw new Error('Invalid file or file too large');
            const bytes = await readFile(path);
            if (bytes.length > 25 * 1024 * 1024) throw new Error('File too large');
            return {
              name: basename(path),
              mimeType: MIME_TYPE_BY_EXTENSION[extname(path).toLowerCase()] ?? 'application/octet-stream',
              size: bytes.length,
              dataBase64: bytes.toString('base64'),
            };
          },
          saveEndpointText: async ({ suggestedName, content }) => {
            if (basename(suggestedName) !== suggestedName || ['.', '..'].includes(suggestedName) || Buffer.byteLength(content) > 200 * 1024) {
              throw new Error('Invalid save request');
            }
            const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
            if (result.canceled || !result.filePath) return { saved: false };
            await writeFile(result.filePath, content, 'utf8');
            return { saved: true, name: basename(result.filePath) };
          },
        },
        clipboard: {
          readText: async () => clipboard.readText(),
          writeText: async (text) => { await clipboard.writeText(text); return true; },
        },
        shell: {
          openExternalUrl: async (url) => {
            const normalized = normalizeExternalHttpUrl(url);
            if (!normalized) return { ok: false, error: 'Invalid URL' };
            await shell.openExternal(normalized);
            return { ok: true };
          },
        },
        system: { showEndpointNotification: async (input) => showEndpointNotification(input) },
      })).filter(definition => compatibility.payload?.deviceStateToolsV1 === true || !definition.descriptor.name.includes('.device.get_')),
      ...(this.options.embeddedBrowser && this.options.launchSecret?.() ? [{
        descriptor: structuredClone(DESKTOP_MANAGED_BROWSER_DESCRIPTOR) as any,
        execute: async (args, context) => {
          const host = this.options.embeddedBrowser?.getActiveHost();
          if (!host) {
            return {
              content: [{
                type: 'json' as const,
                value: {
                  version: 1,
                  ok: false,
                  error: { code: 'DRIVER_UNAVAILABLE', message: 'Desktop built-in browser window is unavailable.' },
                },
              }],
            };
          }
          const reply = await host.executeManagedCommand(
            args as unknown as DesktopManagedBrowserRequest, context.signal, this.options.launchSecret?.(),
          );
          return { content: [{ type: 'json' as const, value: reply }] };
        },
      }] satisfies import('@xopcai/endpoint-tools-client').EndpointToolDefinition[] : []),
      ...(this.options.extraTools?.() ?? []),
    ]);
    const capabilityGrantPath = ({ descriptor: { name, effect, requiredPermissions } }: EndpointToolApprovalRequest) => {
      if (!gatewayScope) return;
      const permission = createHash('sha256').update(JSON.stringify([name, effect, [...requiredPermissions].sort()])).digest('hex');
      return join(identityDirectory, 'device-capability-grants', identity.data.principalId, gatewayScope, permission);
    };
    const controller = new EndpointToolHostController({
      registry,
      getAvailability,
      createMessageId: randomUUID,
      authorize: async request => {
        if (this.paused) {
          throw new EndpointToolClientError('PERMISSION_DENIED', 'Desktop Companion bridge is currently paused by the user');
        }
        if (this.screenLocked) {
          const allowUnattendedTool =
            this.unattendedMode === 'locked_projects_only'
            && (request.descriptor.name.startsWith('desktop.project.')
              || request.descriptor.name.startsWith('desktop.coding.'));
          if (!allowUnattendedTool) {
            throw new EndpointToolClientError(
              'PERMISSION_DENIED',
              'Desktop Companion bridge is locked while screen is locked (enable Unattended Mode in Desktop Settings for remote project access)',
            );
          }
        }
        if (request.gatewayCapabilityAuthorized && !await capabilityStore?.allows(request.descriptor.name)) {
          throw new EndpointToolClientError('PERMISSION_DENIED', 'This computer did not grant the capability to Gateway');
        }
      },
      hasCapabilityGrant: async (request) => {
        if (request.gatewayCapabilityAuthorized) return true;
        const path = capabilityGrantPath(request);
        if (!path) return false;
        try { return await readFile(path, 'utf8') === 'allowed'; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          return false;
        }
      },
      confirm: async (request) => {
        if (!this.visible() || request.signal.aborted) return false;
        const grantPath = capabilityGrantPath(request);
        const language = getElectronShellLanguage();
        const { cancel, capabilityAccess } = getDesktopEndpointMessages(language);
        const tool = desktopDeviceChatToolSchema.safeParse(request.descriptor.name);
        const artifactTitle = request.descriptor.name === 'desktop.artifact.export'
          ? (language === 'zh' ? '从已授权文件夹导出文件到跨端中转站' : 'Export a file from an authorized folder')
          : request.descriptor.name === 'desktop.artifact.import'
            ? (language === 'zh' ? '将跨端产物保存到已授权文件夹' : 'Import an artifact file into an authorized folder')
            : undefined;
        const message = tool.success
          ? desktopCapabilityTitles[tool.data][language === 'zh' ? 0 : 1]
          : artifactTitle ?? request.descriptor.title;
        const answer = await dialog.showMessageBox(this.options.window()!, {
          type: 'question',
          title: capabilityAccess.title,
          message,
          detail: grantPath ? capabilityAccess.savedDetail : capabilityAccess.detail,
          buttons: [cancel, capabilityAccess.allow],
          defaultId: 0,
          cancelId: 0,
          signal: request.signal,
        });
        if (request.signal.aborted || answer.response !== 1) return false;
        if (grantPath) await writeTextAtomic(grantPath, 'allowed', { mode: 0o600, ensureDirMode: 0o700 });
        return !request.signal.aborted;
      },
      uploadFile: (grant, file, context) => uploadDesktopFrame({
        base,
        token: resolveEffectiveToken(),
        endpointId,
        grant,
        file,
        invocationId: context.invocationId,
        signal: AbortSignal.any([context.signal, this.lifetime.signal]),
      }),
    });
    setElectronRuntimeAppVersion(app.getVersion());
    const clientId = randomUUID();
    const realtime = new RealtimeClient({
      clientId,
      clientKind: 'electron',
      createMessageId: randomUUID,
      onStateChange: (state, error) => {
        if (!this.reenrollmentRequired) {
          this.error = state === 'connected' ? undefined
            : error === GATEWAY_PROTOCOL_INCOMPATIBLE ? getDesktopEndpointMessages(getElectronShellLanguage()).protocolIncompatible : error;
        }
      },
      issueTicket: async (signal) => (await request('/api/realtime/tickets', {
        clientId,
        protocolVersion: REALTIME_PROTOCOL_VERSION,
      }, signal)).payload,
      getWebSocketUrl: () => {
        const live = getLiveConnection();
        const wsBase = base.replace(/^http/, 'ws') + '/api/realtime/v1/ws';
        return isCloudConnection(live) ? `${wsBase}?wsRole=companion-endpoint` : wsBase;
      },
      createWebSocket: (url) => {
        const live = getLiveConnection();
        const socket = new WebSocket(url, {
          headers: {
            ...getElectronClientHeaders(),
            ...(isCloudConnection(live)
              ? {
                  Authorization: `Bearer ${resolveEffectiveToken()}`,
                  'x-xopc-ws-role': 'companion-endpoint',
                }
              : {}),
          },
        });
        socket.once('close', (code) => {
          if (code === CLOUD_CELL_HIBERNATED_CLOSE_CODE && isCloudConnection(live)) {
            // Cell hibernated cleanly; drop back to zero-cost Edge Standby without re-waking Cell.
            this.cellHibernated = true;
            this.disconnectCellSession('cell_hibernated');
          }
        });
        return socket as unknown as RealtimeWebSocket;
      },
    });
    let latestConnectionInstanceId = '';
    realtime.setEndpoint({
      getEnvironment: () => ({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: app.getLocale() }),
      getHeartbeat: () => ({
        availability: getAvailability(),
        contextAvailability: !this.screenLocked && this.visible() && this.options.window()?.isFocused() ? 'foreground' : 'background',
      }),
      createHello: async () => {
        // Recheck on reconnect too: an established principal can be revoked while running.
        await registerIdentity();
        if (this.stopped || this.reenrollmentRequired) throw new Error('Desktop endpoint is unavailable');
        const connectionInstanceId = randomUUID();
        latestConnectionInstanceId = connectionInstanceId;
        const hello: EndpointHelloPayload = {
          principalId: identity.data.principalId,
          endpointId,
          connectionInstanceId,
          kind: 'desktop',
          platform: process.platform,
          displayName,
          appVersion: app.getVersion(),
          availability: getAvailability(),
          nonce: randomUUID(),
          signedAt: Date.now(),
          signature: 'pending',
          tools: registry.descriptors(),
        };
        hello.signature = sign('sha256', Buffer.from(endpointHelloSigningPayload(hello)), { key: identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
        return hello;
      },
      onReady: ({ endpointId, turnToken }) => {
        if (this.stopped || this.reenrollmentRequired || this.client !== realtime) return;
        const claim: EndpointTurnClaim = { type: 'endpoint', endpointId, token: turnToken };
        this.claim = claim;
        controller.connect(message => realtime.sendEndpointMessage(message));
        this.emitCompanionState();
        if (capabilityStore) {
          const publish = async (snapshot: DesktopCapabilitySnapshot) => {
            if (this.claim !== claim) throw new Error('DESKTOP_CAPABILITY_CONNECTION_CHANGED');
            const signature = sign('sha256', Buffer.from(desktopCapabilitySigningPayload(claim, snapshot)),
              { key: identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
            await request('/api/endpoint-tools/device-connections/capabilities', { origin: claim, snapshot, signature });
          };
          this.changeCapability = async value => {
            const { endpointId: expectedEndpointId, toolName, allowed } = desktopDeviceCapabilityGrantSchema.parse(value);
            if (expectedEndpointId !== endpointId) throw new Error('DESKTOP_CAPABILITY_CONNECTION_CHANGED');
            const tool = registry.get(toolName);
            const window = this.options.window();
            if (!window || !this.visible() || this.screenLocked || (allowed && !tool)) throw new Error('DESKTOP_CAPABILITY_UNAVAILABLE');
            if (allowed && tool && !await capabilityStore.allows(toolName)) {
              const language = getElectronShellLanguage();
              const { cancel, capabilityAccess } = getDesktopEndpointMessages(language);
              const answer = await dialog.showMessageBox(window, {
                type: 'question',
                title: capabilityAccess.title,
                message: desktopCapabilityTitles[toolName][language === 'zh' ? 0 : 1],
                detail: capabilityAccess.detail,
                buttons: [cancel, capabilityAccess.allow],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
                signal: this.lifetime.signal,
              });
              if (answer.response !== 1) return;
            }
            if (this.claim !== claim || this.stopped || this.screenLocked) throw new Error('DESKTOP_CAPABILITY_CONNECTION_CHANGED');
            return capabilityStore.update(names => allowed ? [...names, toolName] : names.filter(name => name !== toolName), publish);
          };
          void capabilityStore.update(names => names.filter(name => registry.get(name)), publish).catch(() => {
            if (this.claim === claim) log.warn('Desktop capability authorization sync failed');
          });
        }
        if (foldersSupported) {
          const publish = async (snapshot: DeviceFolderSnapshot) => {
            if (this.claim !== claim) throw new Error('DESKTOP_FOLDER_CONNECTION_CHANGED');
            const signature = sign('sha256', Buffer.from(deviceFolderSigningPayload(claim, snapshot)),
              { key: identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
            await request('/api/endpoint-tools/device-connections/folders', { origin: claim, snapshot, signature });
          };
          this.publishFolders = publish;
          void folders.snapshot().then(publish).catch(() => {
            if (this.claim === claim) log.warn('Desktop folder authorization sync failed');
          });
        }
      },
      onMessage: message => {
        if (message && typeof message === 'object' && message.type === 'tool.invoke') {
          this.activeToolLabel = message.payload.toolName;
          this.emitCompanionState();
          void this.standbyClient?.publishUpdate();
        }
        void controller.handleMessage(message).finally(() => {
          if (this.activeToolLabel) {
            this.activeToolLabel = undefined;
            this.emitCompanionState();
            void this.standbyClient?.publishUpdate();
          }
        });
      },
      onDisconnected: () => {
        this.claim = undefined;
        this.activeToolLabel = undefined;
        this.options.embeddedBrowser?.revokeAllGrants('endpoint_disconnected');
        this.publishFolders = undefined;
        this.changeCapability = undefined;
        controller.disconnect();
        this.emitCompanionState();
      },
    });
    this.client = realtime;
    this.controller = controller;
    realtime.connect();
  }

  private companionTokenPath(origin: string): string {
    return join(
      app.getPath('userData'),
      'desktop-companion-tokens',
      `${createHash('sha256').update(origin).digest('hex')}.json`,
    );
  }

  private async clearCachedCompanionDeviceToken(): Promise<void> {
    const conn = this.options.connection();
    if (!conn || !('isCloud' in conn) || !conn.isCloud) return;
    await unlink(this.companionTokenPath(conn.origin)).catch(() => {});
  }

  /**
   * Resolves (or enrolls on first connect) a durable scoped `xopc_cmp_*` desktop device token
   * encrypted in the OS keychain so background Standby & unattended access survive UI session rotation.
   */
  private async resolveCompanionDeviceToken(): Promise<string | undefined> {
    const conn = this.options.connection();
    if (!conn || !('isCloud' in conn) || !conn.isCloud) return undefined;
    if (!safeStorage.isEncryptionAvailable()) return conn.token;
    const tokenFile = this.companionTokenPath(conn.origin);
    try {
      const raw = JSON.parse(await readFile(tokenFile, 'utf8')) as { encryptedToken?: string };
      if (typeof raw.encryptedToken === 'string' && raw.encryptedToken) {
        return safeStorage.decryptString(Buffer.from(raw.encryptedToken, 'base64'));
      }
    } catch {
      /* not enrolled yet */
    }
    try {
      const id = await this.identity();
      const res = await fetch(`${conn.origin}/api/cloud/companion/desktop/enroll`, {
        method: 'POST',
        headers: {
          ...getElectronClientHeaders(),
          Authorization: `Bearer ${conn.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          publicKeySpki: id.data.publicKey,
          displayName: id.data.displayName ?? 'xopc Desktop',
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return conn.token;
      const body = (await res.json()) as { ok?: boolean; deviceId?: string; companionToken?: string };
      if (body.ok && typeof body.companionToken === 'string' && body.companionToken) {
        const encryptedToken = safeStorage.encryptString(body.companionToken).toString('base64');
        await writeTextAtomic(
          tokenFile,
          JSON.stringify({ deviceId: body.deviceId, encryptedToken, enrolledAt: Date.now() }),
          { mode: 0o600 },
        );
        return body.companionToken;
      }
    } catch (err) {
      log.debug({ err }, 'Desktop companion token enrollment skipped; falling back to session token');
    }
    return conn.token;
  }

  visibilityChanged(): void {
    this.client?.sendPing();
  }

  async close(): Promise<void> {
    this.stopped = true;
    this.syncPowerSaveBlocker();
    this.lifetime.abort();
    clearTimeout(this.retry);
    clearTimeout(this.resumeSettleTimer);
    this.resumeSettleTimer = undefined;
    this.standbyClient?.close();
    this.standbyClient = undefined;
    this.options.embeddedBrowser?.revokeAllGrants('host_closed');
    this.client?.disconnect();
    this.controller?.disconnect();
  }
}
