import { hostname, release } from 'node:os';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, readFile, writeFile, stat, realpath } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, clipboard, dialog, safeStorage, shell, systemPreferences, type BrowserWindow } from 'electron';
import WebSocket from 'ws';
import { EndpointToolClientError, EndpointToolHostController, EndpointToolRegistry, type EndpointToolApprovalRequest } from '@xopcai/endpoint-tools-client';
import { createDesktopEndpointToolDefinitions } from '@xopcai/endpoint-tools-client/desktop-tools';
import { desktopCapabilitySigningPayload, desktopCapabilityTitles, desktopDeviceCapabilityGrantSchema, desktopDeviceChatToolSchema, deviceFolderChangeSchema, deviceFolderSigningPayload, endpointHelloSigningPayload, type DesktopCapabilitySnapshot, type DeviceFolderSnapshot, type EndpointHelloPayload, type EndpointTurnClaim } from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, RealtimeConnectionError, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { COMPUTER_DESCRIPTOR, ComputerCommandSchema } from '@xopcai/computer-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  EMBEDDED_BROWSER_DESCRIPTOR,
  type DesktopManagedBrowserRequest,
  type EmbeddedBrowserCommand,
} from '@xopcai/browser-control-contract/embedded';
import { assessComputerActionRisk } from '../../src/computer/action-safety.js';
import { ComputerBroker, type ComputerApproval } from '../../src/computer/broker.js';
import type { EmbeddedBrowserService } from '../browser/browser-host.js';
import { DesktopEmbeddedBrowserControlBridge, type DesktopEmbeddedBrowserSessionInfo } from '../browser/desktop-control-bridge.js';
import { NativeHcuDriver } from './native-hcu-driver.js';
import { ComputerTakeoverHost } from './takeover-host.js';
import { getElectronShellLanguage, showEndpointNotification } from '../ipc/system-settings-ipc.js';
import { getComputerMessages } from './messages.js';
import { MIME_TYPE_BY_EXTENSION } from '../ipc/file-ipc.js';
import { normalizeExternalHttpUrl } from '../external-url.js';
import { assertGatewayCompatibility, GATEWAY_PROTOCOL_INCOMPATIBLE } from '../gateway-compatibility.js';
import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { createLogger } from '../../src/utils/logger.js';
import { uploadDesktopFrame } from './frame-upload.js';
import { executeComputerCommand } from './execute-command.js';
import { ComputerWorkspaceVisibility } from './workspace-visibility.js';
import { ComputerAccessPolicy } from './access-policy.js';
import { ComputerPreviewManager } from './preview-manager.js';
import { startPreviewCapture } from './preview-capture.js';
import { DesktopFolderStore } from '../files/device-folders.js';
import { DesktopCapabilityStore } from './device-capability-store.js';
import { localGatewayOrigin } from '../gateway/local-connection.js';
import type { DesktopGatewayTarget } from '../gateway/desktop-transport.js';

type Identity = { principalId: string; publicKey: string; encryptedPrivateKey: string; displayName?: string };
const log = createLogger('DesktopEndpointHost');

export function resolveComputerDriverPath(options: { packaged: boolean; resourcesPath: string; mainDir: string; platform?: NodeJS.Platform; arch?: string }): string {
  const platform = options.platform ?? process.platform;
  const name = platform === 'win32' ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver';
  return options.packaged
    ? join(options.resourcesPath, 'bin', name)
    : join(options.mainDir, '..', '..', 'native', 'xopc-desktop-driver', 'target', 'release', name);
}

export class DesktopEndpointHost {
  readonly broker: ComputerBroker;
  readonly preview: ComputerPreviewManager;
  private readonly takeovers: ComputerTakeoverHost;
  private client?: RealtimeClient;
  private controller?: EndpointToolHostController;
  private claim?: EndpointTurnClaim;
  private retry?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private connecting = false;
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
  private verifiedGatewayId?: string;
  private embeddedBrowserSession?: DesktopEmbeddedBrowserSessionInfo;
  private readonly embeddedBridge?: DesktopEmbeddedBrowserControlBridge;
  private readonly accessPolicy = new ComputerAccessPolicy();
  private readonly workspaceVisibility = new ComputerWorkspaceVisibility();
  private lastComputerActive = false;
  private syncComputerActive(): void {
    const status = this.broker.snapshot().status;
    const active = status !== 'idle' && status !== 'stopped';
    if (active === this.lastComputerActive) return;
    this.lastComputerActive = active;
    this.options.onComputerActiveChange?.(active);
  }
  private stopBrokerInBackground(errorCode?: 'COMPUTER_LOCAL_UI_REQUIRED'): void {
    this.takeovers.close();
    void this.broker.stop(errorCode).catch(() => {
      if (!this.reenrollmentRequired) this.error = 'COMPUTER_DRIVER_CLEANUP_UNCONFIRMED';
      log.warn({ phase: 'cleanup' }, 'Computer driver stop could not be confirmed');
    });
  }
  constructor(private readonly options: {
    connection(): (DesktopGatewayTarget | { port: number; token: string }) | undefined;
    window(): BrowserWindow | null;
    embeddedBrowser?: EmbeddedBrowserService;
    launchSecret?: () => string | undefined;
    developmentComputerDriverPath?: string;
    onComputerActiveChange?: (active: boolean) => void;
  }) {
    if (options.embeddedBrowser) {
      this.embeddedBridge = new DesktopEmbeddedBrowserControlBridge({
        embeddedBrowser: options.embeddedBrowser,
        window: options.window,
        connection: options.connection,
        launchSecret: () => options.launchSecret?.(),
        session: () => this.embeddedBrowserSession,
        signal: this.lifetime.signal,
      });
      options.embeddedBrowser.setControlBridge(this.embeddedBridge);
    }
    const developmentBinary = app.isPackaged ? undefined : options.developmentComputerDriverPath;
    const binary = developmentBinary ?? resolveComputerDriverPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, mainDir: import.meta.dirname });
    const driver = new NativeHcuDriver(binary, app.isPackaged ? 'ai.xopc.xopc' : 'com.github.Electron', process.platform);
    this.broker = new ComputerBroker(driver, {
      isVisible: () => this.visible(),
      requestApproval: (request, signal) => this.approve(request, signal),
      onStateChange: () => {
        this.preview?.sync();
        this.syncComputerActive();
      },
    }, { enabled: true });
    this.takeovers = new ComputerTakeoverHost({ broker: this.broker, driver, window: options.window,
      available: () => !this.stopped && !this.screenLocked && !this.reenrollmentRequired && this.visible() && Boolean(this.claim),
      language: getElectronShellLanguage });
    this.preview = new ComputerPreviewManager({
      authority: () => this.broker.previewAuthority(),
      validate: authority => this.broker.validatePreview(authority),
      capture: (authority, preset, frame, failed) => startPreviewCapture(authority, preset, frame, failed, () => this.broker.validatePreview(authority)),
      changed: state => {
        const window = this.options.window();
        if (window && !window.isDestroyed()) window.webContents?.send('computer-preview:state', state);
      },
    });
  }
  private visible(): boolean {
    const w = this.options.window();
    // Electron can briefly hide the host while changing its macOS workspace
    // policy. Only session preparation is allowed through that transition;
    // approval checks actual visibility again before any desktop work begins.
    const preparing = this.workspaceVisibility.transitioning && this.broker.snapshot().status === 'pending_authorization';
    return !!w && !w.isDestroyed() && !w.isMinimized() && (w.isVisible() || preparing);
  }
  snapshot() { return { connected: !!this.claim, claim: this.claim, error: this.error, reenrollmentRequired: this.reenrollmentRequired,
    session: this.broker.snapshot(),
    platform: process.platform,
    capabilities: { supported: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux', delivery: 'hybrid',
      textInput: process.platform === 'darwin' || process.platform === 'win32' },
    permissions: { accessibility: process.platform === 'darwin' && systemPreferences.isTrustedAccessibilityClient(false),
      screenRecording: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'unknown' } }; }
  async focusComputer(conversationId: string, previewId: string): Promise<void> {
    if (this.preview.current(conversationId)?.previewId !== previewId) throw new Error('COMPUTER_PREVIEW_REVOKED');
    await this.broker.focusConversation(conversationId);
  }
  async stopControl(): Promise<void> {
    this.takeovers.close();
    await this.broker.stop();
  }
  async stopPreviewControl(subscriptionId: string): Promise<void> {
    const sessionId = this.preview.controlSession(subscriptionId);
    if (this.broker.previewAuthority()?.computerSessionId !== sessionId) throw new Error('COMPUTER_PREVIEW_REVOKED');
    this.takeovers.close();
    await this.broker.stop();
    this.preview.sync();
  }
  private async approve(request: ComputerApproval, signal: AbortSignal): Promise<boolean> {
    if (!this.visible() || signal.aborted) return false;
    const appId = request.kind === 'session' ? request.appId : request.target.appId;
    if (!await this.accessPolicy.allows(appId)) throw new Error('COMPUTER_APP_NOT_AUTHORIZED');
    const window = this.options.window();
    if (request.kind === 'session' && !signal.aborted) {
      if (window && !window.isDestroyed()) await this.workspaceVisibility.begin(window, signal);
    }
    if (request.kind === 'action' && !signal.aborted) {
      const risk = assessComputerActionRisk(request.action, request.observationSummary);
      if (risk.highRisk) {
        if (!window || window.isDestroyed()) return false;
        const zh = getElectronShellLanguage().startsWith('zh');
        const label = risk.controlLabel ?? appId;
        try {
          const confirmation = await dialog.showMessageBox(window, {
            type: 'warning',
            title: zh ? '高风险桌面操作确认' : 'Confirm high-risk desktop action',
            message: zh
              ? `允许智能体在「${appId}」中触发「${label}」？`
              : `Allow the agent to trigger "${label}" in ${appId}?`,
            detail: risk.reason,
            buttons: zh ? ['取消', '允许本次'] : ['Cancel', 'Allow once'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            signal,
          });
          if (confirmation.response !== 1) return false;
        } catch {
          return false;
        }
      }
    }
    return !signal.aborted && this.visible();
  }
  async computerAccess() {
    const authorizedAppIds = await this.accessPolicy.list();
    const allowAllApps = await this.accessPolicy.allAllowed();
    let appsBusy = false;
    let appsUnavailable = false;
    const discovered = await this.broker.listAppsForSettings().catch(error => {
      if (error instanceof Error && error.message === 'COMPUTER_BUSY') { appsBusy = true; return []; }
      appsUnavailable = true;
      return [];
    });
    const apps = [...discovered];
    for (const appId of authorizedAppIds) if (!apps.some(item => item.appId === appId)) apps.push({ appId, name: appId, running: false });
    return { authorizedAppIds, allowAllApps, appsBusy, appsUnavailable, apps };
  }
  async setComputerAllAppAccess(allowed: boolean) {
    await this.accessPolicy.setAll(allowed);
    if (!allowed) {
      const hadPreview = Boolean(this.broker.previewAuthority());
      await this.broker.revokeUnauthorizedApps(appId => this.accessPolicy.allows(appId));
      if (hadPreview && !this.broker.previewAuthority()) this.takeovers.close();
    }
    return this.computerAccess();
  }
  async setComputerAppAccess(appId: string, allowed: boolean) {
    const apps = allowed ? await this.broker.listAppsForSettings() : [];
    if (allowed && !apps.some(item => item.appId === appId)) throw new Error('COMPUTER_APP_NOT_FOUND');
    const authorizedAppIds = await this.accessPolicy.set(appId, allowed);
    if (!allowed) {
      const hadPreview = Boolean(this.broker.previewAuthority());
      await this.broker.revokeUnauthorizedApps(boundAppId => this.accessPolicy.allows(boundAppId));
      if (hadPreview && !this.broker.previewAuthority()) this.takeovers.close();
    }
    return { authorizedAppIds, apps };
  }
  async deviceFolders() {
    if (!this.folders) return;
    return { endpointId: this.claim?.endpointId, ready: !!this.publishFolders && !!this.claim,
      gatewayAccess: this.folderGatewayAccess, ...await this.folders.snapshot() };
  }

  async deviceCapabilities() {
    if (!this.capabilityStore) return;
    return { endpointId: this.claim?.endpointId, ready: Boolean(this.changeCapability), ...await this.capabilityStore.snapshot() };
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
    this.controller?.publishAvailability();
    this.options.embeddedBrowser?.setScreenLocked(locked);
    if (locked) this.stopBrokerInBackground();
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
        type: 'question', title: zh ? '文件夹授权' : 'Folder access',
        message: zh ? `允许当前 Gateway 只读访问「${previous.label}」？` : `Give the current Gateway read-only access to “${previous.label}”?`,
        buttons: zh ? ['取消', '允许'] : ['Cancel', 'Allow'], defaultId: 0, cancelId: 0, noLink: true, signal: this.lifetime.signal,
      });
      if (confirmation.response !== 1 || this.claim !== origin || this.stopped) return;
      return folders.change(input, publish);
    }
    const defaultPath = input.kind === 'custom' ? undefined : app.getPath(input.kind);
    const selection = await dialog.showOpenDialog(window, {
      title: zh ? '选择要向当前 Gateway 开放的只读文件夹' : 'Choose a folder for read-only Gateway access',
      buttonLabel: zh ? '允许访问' : 'Allow access',
      properties: ['openDirectory'], defaultPath,
    });
    if (selection.canceled || !selection.filePaths[0] || this.claim !== origin || this.stopped) return;
    const path = await realpath(selection.filePaths[0]);
    const preset = defaultPath ? await realpath(defaultPath).catch(() => undefined) : undefined;
    if (this.claim !== origin || this.stopped) return;
    return folders.change({ kind: path === preset ? input.kind : 'custom', path }, publish);
  }

  async start(): Promise<void> {
    if (this.stopped || this.connecting || this.client || this.reenrollmentRequired) return;
    clearTimeout(this.retry);
    this.connecting = true;
    try { await this.connect(); this.error = undefined; }
    catch (error) {
      if (!this.reenrollmentRequired) this.error = error instanceof Error && error.message === GATEWAY_PROTOCOL_INCOMPATIBLE
        ? getComputerMessages(getElectronShellLanguage()).protocolIncompatible
        : 'Desktop endpoint is not ready. Check the selected Gateway and keychain.';
      if (!this.stopped && !this.reenrollmentRequired && !(error instanceof RealtimeConnectionError && !error.retryable)) {
        this.retry = setTimeout(() => { void this.start(); }, 2000);
      }
    }
    finally { this.connecting = false; }
  }
  private createIdentity(): { data: Identity; privateKey: string } {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Desktop identity requires the OS keychain');
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const data: Identity = { principalId: randomUUID(), displayName: hostname().replace(/\.local$/i, '').slice(0, 120) || 'xopc Desktop', publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), encryptedPrivateKey: safeStorage.encryptString(privateKey).toString('base64') };
    return { data, privateKey };
  }
  /** Identity rotation never grants permission to observe or operate applications. */
  async reenroll(): Promise<void> {
    if (!this.reenrollmentRequired || this.reenrolling || this.connecting || this.stopped || !this.visible()) return;
    this.reenrolling = true;
    try {
      const t = getComputerMessages(getElectronShellLanguage());
      const answer = await dialog.showMessageBox(this.options.window()!, {
        type: 'warning', title: t.title, message: t.reenroll.message, detail: t.reenroll.detail,
        buttons: [t.cancel, t.reenroll.confirm], defaultId: 0, cancelId: 0, noLink: true, signal: this.lifetime.signal,
      });
      if (answer.response !== 1 || this.stopped || !this.visible()) return;
      const identity = this.createIdentity();
      await writeTextAtomic(this.identityPath(), JSON.stringify(identity.data), { mode: 0o600 });
      if (this.stopped) return;
      this.reenrollmentRequired = false;
      await this.start();
    } finally { this.reenrolling = false; }
  }
  private principalRevoked(): void {
    this.reenrollmentRequired = true;
    clearTimeout(this.retry);
    this.claim = undefined;
    this.embeddedBrowserSession = undefined;
    this.embeddedBridge?.stopAllLeases();
    this.options.embeddedBrowser?.revokeAllGrants('principal_revoked');
    this.changeCapability = undefined;
    this.client?.disconnect(); this.client = undefined;
    this.controller?.disconnect(); this.controller = undefined;
    this.stopBrokerInBackground();
    this.error = 'Desktop identity was revoked. Re-register this device in Computer Use settings.';
  }
  private identityPath(): string {
    const connection = this.options.connection();
    if (!connection || !('scope' in connection) || connection.scope === 'local') return join(app.getPath('userData'), 'desktop-endpoint-identity.json');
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
    const connection = this.options.connection(); if (!connection) throw new Error('Gateway unavailable');
    const base = 'origin' in connection ? connection.origin : localGatewayOrigin(connection);
    const headers = { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' };
    const request = async (path: string, body: unknown, signal?: AbortSignal) => {
      const result = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error',
        signal: AbortSignal.any([this.lifetime.signal, signal ?? AbortSignal.timeout(10_000)]) });
      if (!result.ok) {
        const error = await result.json().catch(() => null);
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
      await assertGatewayCompatibility(connection, this.lifetime.signal);
      return request('/api/endpoint-tools/principals', { principalId: identity.data.principalId, publicKey: identity.data.publicKey, kind: 'desktop', platform: process.platform, displayName });
    };
    await registerIdentity();
    if (this.stopped) return;
    const compatibilityResponse = await fetch(base + '/api/endpoint-tools/compatibility', { headers, redirect: 'error', signal: this.lifetime.signal });
    if (!compatibilityResponse.ok) throw new Error('Gateway compatibility is unavailable');
    const compatibility = await compatibilityResponse.json() as { payload?: {
      gatewayId?: string; deviceStateToolsV1?: boolean; deviceFolderConnectionsV1?: boolean; deviceFolderGatewayAccessV1?: boolean;
      desktopCapabilityAccessV1?: boolean; embeddedBrowserControlV1?: boolean;
    } };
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
    const folders = new DesktopFolderStore(() => folderPath,
      extension => MIME_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream',
      folderPath !== previousFolderPath ? previousFolderPath : undefined);
    this.folders = foldersSupported ? folders : undefined;
    const registry = new EndpointToolRegistry([
      ...(foldersSupported ? folders.definitions() : []),
      ...createDesktopEndpointToolDefinitions(() => ({
        device: { readState: async () => ({ platform: process.platform, systemVersion: release(), locale: app.getLocale(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) },
        file: {
          pickEndpointFile: async () => {
            const result = await dialog.showOpenDialog({ properties: ['openFile'] });
            if (result.canceled || !result.filePaths[0]) return null;
            const path = result.filePaths[0]; const metadata = await stat(path);
            if (!metadata.isFile() || metadata.size > 25 * 1024 * 1024) throw new Error('Invalid file or file too large');
            const bytes = await readFile(path); if (bytes.length > 25 * 1024 * 1024) throw new Error('File too large');
            return { name: basename(path), mimeType: MIME_TYPE_BY_EXTENSION[extname(path).toLowerCase()] ?? 'application/octet-stream', size: bytes.length, dataBase64: bytes.toString('base64') };
          },
          saveEndpointText: async ({ suggestedName, content }) => {
            if (basename(suggestedName) !== suggestedName || ['.', '..'].includes(suggestedName) || Buffer.byteLength(content) > 200 * 1024) throw new Error('Invalid save request');
            const result = await dialog.showSaveDialog({ defaultPath: suggestedName });
            if (result.canceled || !result.filePath) return { saved: false };
            await writeFile(result.filePath, content, 'utf8'); return { saved: true, name: basename(result.filePath) };
          },
        },
        clipboard: { readText: async () => clipboard.readText(), writeText: async (text) => { await clipboard.writeText(text); return true; } },
        shell: { openExternalUrl: async (url) => { const normalized = normalizeExternalHttpUrl(url); if (!normalized) return { ok: false, error: 'Invalid URL' }; await shell.openExternal(normalized); return { ok: true }; } },
        system: { showEndpointNotification: async (input) => showEndpointNotification(input) },
      })).filter(definition => compatibility.payload?.deviceStateToolsV1 === true || !definition.descriptor.name.includes('.device.get_')),
      ...(process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux' ? [{
        descriptor: structuredClone(COMPUTER_DESCRIPTOR) as any, execute: async (args, context) => {
          const command = ComputerCommandSchema.parse(args);
          return executeComputerCommand(this.broker, command, context);
        },
      }] satisfies import('@xopcai/endpoint-tools-client').EndpointToolDefinition[] : []),
      ...(embeddedBrowserSupported && this.options.embeddedBrowser && this.options.launchSecret?.() ? [{
        descriptor: structuredClone(EMBEDDED_BROWSER_DESCRIPTOR) as any,
        execute: async (args, context) => {
          const host = this.options.embeddedBrowser?.getActiveHost();
          if (!host) {
            return {
              content: [{
                type: 'json' as const,
                value: {
                  version: 1,
                  dispatch: 'notStarted',
                  epoch: 0,
                  documentGeneration: 0,
                  result: { ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser host is unavailable.' } },
                },
              }],
            };
          }
          const reply = await host.executeEmbeddedCommand(args as unknown as EmbeddedBrowserCommand, context.signal);
          return { content: [{ type: 'json' as const, value: reply }] };
        },
      }] satisfies import('@xopcai/endpoint-tools-client').EndpointToolDefinition[] : []),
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
          const reply = await host.executeManagedCommand(args as unknown as DesktopManagedBrowserRequest, context.signal);
          return { content: [{ type: 'json' as const, value: reply }] };
        },
      }] satisfies import('@xopcai/endpoint-tools-client').EndpointToolDefinition[] : []),
    ]);
    const capabilityGrantPath = ({ descriptor: { name, effect, requiredPermissions } }: EndpointToolApprovalRequest) => {
      if (!gatewayScope) return;
      const permission = createHash('sha256').update(JSON.stringify([name, effect, [...requiredPermissions].sort()])).digest('hex');
      return join(identityDirectory, 'device-capability-grants', identity.data.principalId, gatewayScope, permission);
    };
    const controller = new EndpointToolHostController({ registry,
      getAvailability, createMessageId: randomUUID,
      authorize: async request => {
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
        const { cancel, capabilityAccess } = getComputerMessages(language);
        const tool = desktopDeviceChatToolSchema.safeParse(request.descriptor.name);
        const artifactTitle = request.descriptor.name === 'desktop.artifact.export'
          ? (language === 'zh' ? '从已授权文件夹导出文件到跨端中转站' : 'Export a file from an authorized folder')
          : request.descriptor.name === 'desktop.artifact.import'
            ? (language === 'zh' ? '将跨端产物保存到已授权文件夹' : 'Import an artifact file into an authorized folder')
            : undefined;
        const message = tool.success
          ? desktopCapabilityTitles[tool.data][language === 'zh' ? 0 : 1]
          : artifactTitle ?? request.descriptor.title;
        const answer = await dialog.showMessageBox(this.options.window()!, { type: 'question', title: capabilityAccess.title, message,
          detail: grantPath ? capabilityAccess.savedDetail : capabilityAccess.detail,
          buttons: [cancel, capabilityAccess.allow], defaultId: 0, cancelId: 0, signal: request.signal });
        if (request.signal.aborted || answer.response !== 1) return false;
        if (grantPath) await writeTextAtomic(grantPath, 'allowed', { mode: 0o600, ensureDirMode: 0o700 });
        return !request.signal.aborted;
      },
      uploadFile: (grant, file, context) => uploadDesktopFrame({ base, token: connection.token, endpointId, grant, file,
        invocationId: context.invocationId, signal: AbortSignal.any([context.signal, this.lifetime.signal]) }),
    });
    const clientId = randomUUID();
    const realtime = new RealtimeClient({ clientId, clientKind: 'desktop', createMessageId: randomUUID,
      onComputerTakeover: message => {
        if ((process.platform === 'darwin' || process.platform === 'win32') && this.client === realtime && this.claim) {
          this.takeovers.receive(message, payload => realtime.sendComputerTakeover(payload));
        }
      },
      onStateChange: (state, error) => {
        if (!this.reenrollmentRequired) this.error = state === 'connected' ? undefined
          : error === GATEWAY_PROTOCOL_INCOMPATIBLE ? getComputerMessages(getElectronShellLanguage()).protocolIncompatible : error;
      },
      issueTicket: async (signal) => (await request('/api/realtime/tickets', {
        clientId,
        clientKind: 'desktop',
        protocolVersion: REALTIME_PROTOCOL_VERSION,
      }, signal)).payload,
      getWebSocketUrl: () => base.replace(/^http/, 'ws') + '/api/realtime/v1/ws',
      createWebSocket: (url) => new WebSocket(url) as unknown as RealtimeWebSocket,
    });
    let latestConnectionInstanceId = '';
    realtime.setEndpoint({ createHello: async () => {
      // Recheck on reconnect too: an established principal can be revoked while running.
      await registerIdentity();
      if (this.stopped || this.reenrollmentRequired) throw new Error('Desktop endpoint is unavailable');
      const connectionInstanceId = randomUUID();
      latestConnectionInstanceId = connectionInstanceId;
      const hello: EndpointHelloPayload = { principalId: identity.data.principalId, endpointId, connectionInstanceId,
        kind: 'desktop', platform: process.platform, displayName, appVersion: app.getVersion(),
        availability: getAvailability(), nonce: randomUUID(), signedAt: Date.now(), signature: 'pending', tools: registry.descriptors() };
      hello.signature = sign('sha256', Buffer.from(endpointHelloSigningPayload(hello)), { key: identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return hello;
    }, onReady: ({ endpointId, turnToken }) => {
      if (this.stopped || this.reenrollmentRequired || this.client !== realtime) return;
      const claim: EndpointTurnClaim = { type: 'endpoint', endpointId, token: turnToken };
      this.claim = claim;
      if (gatewayId && latestConnectionInstanceId) {
        this.embeddedBrowserSession = {
          gatewayId,
          principalId: identity.data.principalId,
          privateKey: identity.privateKey,
          claim,
          connectionInstanceId: latestConnectionInstanceId,
          supported: embeddedBrowserSupported,
        };
      }
      controller.connect(message => realtime.sendEndpointMessage(message));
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
            const { cancel, capabilityAccess } = getComputerMessages(language);
            const answer = await dialog.showMessageBox(window, { type: 'question', title: capabilityAccess.title,
              message: desktopCapabilityTitles[toolName][language === 'zh' ? 0 : 1], detail: capabilityAccess.detail,
              buttons: [cancel, capabilityAccess.allow], defaultId: 0, cancelId: 0, noLink: true, signal: this.lifetime.signal });
            if (answer.response !== 1) return;
          }
          if (this.claim !== claim || this.stopped || this.screenLocked) throw new Error('DESKTOP_CAPABILITY_CONNECTION_CHANGED');
          if (!allowed && toolName === COMPUTER_DESCRIPTOR.name) this.stopBrokerInBackground();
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
      onMessage: message => { void controller.handleMessage(message); },
      onDisconnected: () => {
        this.claim = undefined;
        this.embeddedBrowserSession = undefined;
        this.embeddedBridge?.stopAllLeases();
        this.options.embeddedBrowser?.revokeAllGrants('endpoint_disconnected');
        this.publishFolders = undefined;
        this.changeCapability = undefined;
        controller.disconnect();
        this.stopBrokerInBackground();
      },
    });
    this.client = realtime; this.controller = controller; realtime.connect();
  }
  visibilityChanged(): void { this.controller?.publishAvailability(); if (!this.visible()) this.stopBrokerInBackground('COMPUTER_LOCAL_UI_REQUIRED'); }
  async close(): Promise<void> {
    this.stopped = true;
    this.takeovers.close(false);
    this.lifetime.abort();
    clearTimeout(this.retry);
    this.embeddedBrowserSession = undefined;
    this.embeddedBridge?.stopAllLeases();
    this.options.embeddedBrowser?.revokeAllGrants('host_closed');
    if (this.embeddedBridge && this.options.embeddedBrowser?.getControlBridge() === this.embeddedBridge) {
      this.options.embeddedBrowser.setControlBridge(undefined);
    }
    this.client?.disconnect();
    this.controller?.disconnect();
    this.preview.dispose();
    try { await this.broker.dispose(); } finally {
      this.workspaceVisibility.close();
      if (this.lastComputerActive) {
        this.lastComputerActive = false;
        this.options.onComputerActiveChange?.(false);
      }
    }
  }
}
