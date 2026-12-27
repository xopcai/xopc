import { http } from '@kit.NetworkKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  acceptsBrowserTakeover,
  BrowserLiveDisplayMode,
  BrowserLiveQuality,
  BrowserLiveStatus,
  BrowserLoginFormHints,
  BrowserViewportPreset,
  clampSurfaceTransform,
  extractDisplayDomain,
  isSensitiveFinancialOrigin,
  parseBrowserLiveStatus,
  parseBrowserLiveUpdatedEvent,
  parseRemoteFocusInfo,
  RemoteFocusInfo,
} from '../common/browserLiveCoordinate';
import { XopcEvent } from '../model/realtime';
import { gatewaySession } from './gatewaySession';
import { realtimeClient } from './realtimeClient';
import type { XopcLiveWebBridge } from '../view/BrowserLiveWebSurface';
import { signedHttpRequest } from './requestProof';
import { XopcHttpError } from './transport';

const SNAPSHOT_MAX_BYTES: number = 4 * 1024 * 1024;
const WEBRTC_RENEW_INTERVAL_MS: number = 4000;
const CONTROL_HEARTBEAT_INTERVAL_MS: number = 3500;
const SNAPSHOT_RETRY_DELAY_MS: number = 450;

export interface BrowserPointerEvent {
  kind: 'pointer';
  phase: 'down' | 'move' | 'up' | 'cancel' | 'click';
  x: number;
  y: number;
  button?: 'left' | 'right' | 'middle';
  inputMode?: 'touch' | 'mouse';
}

export interface BrowserWheelEvent {
  kind: 'wheel';
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
}

export interface BrowserTextEvent {
  kind: 'text';
  text: string;
}

export interface BrowserKeyEvent {
  kind: 'key';
  key: string;
}

export interface BrowserNavigateEvent {
  kind: 'navigate';
  action: 'back' | 'forward' | 'reload' | 'goto';
  url?: string;
}

export interface BrowserTabEvent {
  kind: 'tab';
  action: 'activate' | 'close';
  tabId: string;
}

export type BrowserInteractiveEvent =
  | BrowserPointerEvent
  | BrowserWheelEvent
  | BrowserTextEvent
  | BrowserKeyEvent
  | BrowserNavigateEvent
  | BrowserTabEvent;

export interface BrowserSnapshotFrameResult {
  kind: 'frame' | 'empty' | 'privacy_paused' | 'unavailable';
  seq: number;
  width: number;
  height: number;
  bytes?: ArrayBuffer;
}

interface ManagedEpochBody {
  clientId: string;
  epoch: number;
}

interface ManagedPauseGraceBody {
  clientId: string;
  epoch: number;
  graceMs: number;
}

interface ManagedRecoverAssistanceBody {
  clientId: string;
  waitId?: string;
}

interface ManagedOptionalEpochBody {
  clientId: string;
  epoch?: number;
}

interface ManagedBrowserTargetBody {
  clientId: string;
  runId?: string;
  epoch?: number;
  browserSessionId?: string;
  assistanceId?: string;
}

interface ManagedViewportBody {
  clientId: string;
  preset: BrowserViewportPreset;
  epoch?: number;
}

interface ManagedInputBody {
  clientId: string;
  epoch: number;
  seq: number;
  event: BrowserInteractiveEvent;
}

interface ManagedApiErrorDetail {
  code?: string;
  message?: string;
}

interface ManagedApiEnvelope {
  ok?: boolean;
  payload?: Object;
  error?: ManagedApiErrorDetail;
}

interface PreviewViewFrame {
  type: 'view';
  requestId: string;
  conversationId: string;
  mode: 'managed' | 'extension';
  clientId?: string;
}

interface PreviewRenewFrame {
  type: 'renew';
  requestId: string;
}

interface PreviewCloseFrame {
  type: 'close';
  requestId: string;
}

interface PreviewQualityFrame {
  type: 'quality';
  requestId: string;
  quality: BrowserLiveQuality;
}

interface PreviewSignalFrame {
  type: 'signal';
  requestId: string;
  signal: Object;
}

interface WebBridgeStopMessage {
  type: 'stop';
}

interface WebBridgePrivacyMessage {
  type: 'privacy';
  active: boolean;
}

interface WebBridgeAcceptedMessage {
  type: 'accepted';
  ice?: Object;
  dataChannel: boolean;
}

interface WebBridgeSignalMessage {
  type: 'signal';
  signal: Object;
}

interface WebBridgeDcSendMessage {
  type: 'dc_send';
  payload: Object;
}

interface DcInputPayload {
  type: 'input';
  epoch: number;
  seq: number;
  event: BrowserInteractiveEvent;
}

interface DcHeartbeatPayload {
  type: 'heartbeat';
  epoch: number;
}

interface DcViewportPayload {
  type: 'viewport';
  preset: BrowserViewportPreset;
}

interface InboundWebMessage {
  state?: string;
  type?: string;
  signal?: Object;
  quality?: string;
  width?: number;
  height?: number;
  payload?: Object;
}

interface InboundDcMessage {
  type?: string;
  snapshot?: Object;
  focus?: Object;
  active?: boolean;
  looksResolved?: boolean;
  controlOwner?: string;
  code?: string;
  message?: string;
}

interface InboundPreviewMessage {
  type?: string;
  requestId?: string;
  ice?: Object;
  mode?: string;
  dataChannel?: boolean;
  quality?: string;
  snapshotToken?: string;
  signal?: Object;
  reason?: string;
}

function readHeaderCaseInsensitive(header: Object | undefined, name: string): string {
  if (!header || typeof header !== 'object') return '';
  const target = name.toLowerCase();
  const rec = header as Record<string, Object | undefined>;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key.toLowerCase() === target) {
      const value = rec[key];
      if (typeof value === 'string') return value;
      if (typeof value === 'number') return String(value);
    }
  }
  return '';
}

function parseApiError(error: Error): string {
  if (error instanceof XopcHttpError && error.body) {
    try {
      const parsed = JSON.parse(error.body) as ManagedApiEnvelope;
      if (parsed.error?.message) return parsed.error.message;
      if (parsed.error?.code) return parsed.error.code;
    } catch (_) {}
  }
  return error.message || 'BROWSER_LIVE_ERROR';
}

function parseEnvelopeStatus(raw: string): BrowserLiveStatus | undefined {
  if (!raw) return undefined;
  const envelope = JSON.parse(raw) as ManagedApiEnvelope;
  if (envelope.ok === false) {
    throw new Error(envelope.error?.message || envelope.error?.code || 'BROWSER_LIVE_ERROR');
  }
  return parseBrowserLiveStatus(envelope.payload);
}

export interface BrowserVaultLogin {
  id: string;
  origin: string;
  label: string;
  usernameHint: string;
  hasTotp: boolean;
  policy?: string;
  sensitiveOrigin?: boolean;
}

function normalizeVaultLogin(entry: BrowserVaultLogin): BrowserVaultLogin {
  return {
    id: entry.id,
    origin: entry.origin,
    label: entry.label,
    usernameHint: entry.usernameHint,
    hasTotp: entry.hasTotp === true,
    policy: entry.policy,
    sensitiveOrigin: entry.sensitiveOrigin === true || isSensitiveFinancialOrigin(entry.origin),
  };
}

export interface BrowserVaultKeyProtection {
  backend: string;
  detail: string;
}

export interface BrowserVaultListPayload {
  entries: BrowserVaultLogin[];
  canManage?: boolean;
  keyProtection?: BrowserVaultKeyProtection;
}

export interface BrowserVaultAuditEntry {
  id: string;
  timestamp: number;
  action: string;
  origin?: string;
  actorLabel?: string;
  outcome: string;
}

export interface BrowserVaultResult {
  filled?: boolean;
  remainingSeconds?: number;
  filledUsername?: boolean;
  filledPassword?: boolean;
}

interface VaultFillBody extends ManagedEpochBody {
  credentialId: string;
}

interface VaultTakeoverSaveBody extends ManagedEpochBody {
  label?: string;
  username: string;
  password: string;
  totpSecret?: string;
  policy?: string;
}

interface VaultCreateBody {
  origin: string;
  label?: string;
  username: string;
  password: string;
  totpSecret?: string;
  policy?: string;
}

interface VaultUpdateBody {
  policy: string;
}

interface VaultSaveEntryPayload {
  entry: BrowserVaultLogin;
}

interface VaultAuditPayload {
  entries: BrowserVaultAuditEntry[];
}

export interface AssistanceBrowserVaultContext {
  origin: string;
  assistanceId: string;
  mode: string;
  category: string;
  sensitiveOrigin?: boolean;
  formHints?: BrowserLoginFormHints;
  entries: BrowserVaultLogin[];
}

export interface AssistanceVaultLoginResult {
  origin: string;
  credentialId?: string;
  filledUsername: boolean;
  filledPassword: boolean;
  resumed: boolean;
  savedEntry?: BrowserVaultLogin;
  saveWarning?: string;
}

export interface AssistanceVaultOtpResult {
  origin: string;
  credentialId?: string;
  filled: boolean;
  resumed: boolean;
  remainingSeconds?: number;
  period?: number;
}

interface AssistanceVaultSavedLoginBody {
  mode: string;
  assistanceId: string;
  credentialId: string;
  autoResume: boolean;
}

interface AssistanceVaultDirectLoginBody {
  mode: string;
  assistanceId: string;
  username: string;
  password: string;
  saveToVault: boolean;
  policy?: string;
  autoResume: boolean;
}

interface AssistanceVaultTotpOtpBody {
  mode: string;
  assistanceId: string;
  credentialId: string;
  autoResume: boolean;
}

interface AssistanceVaultCodeOtpBody {
  mode: string;
  assistanceId: string;
  code: string;
  autoResume: boolean;
}

export class BrowserLiveAccess {
  async vaultLogins(conversationId: string, clientId: string, epoch: number, origin: string): Promise<BrowserVaultLogin[]> {
    const query = '?origin=' + encodeURIComponent(origin) + '&conversationId=' + encodeURIComponent(conversationId)
      + '&clientId=' + encodeURIComponent(clientId) + '&epoch=' + epoch;
    const data = JSON.parse(await gatewaySession.request('/api/browser/vault' + query, 'GET')) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error('VAULT_UNAVAILABLE');
    return (data.payload as BrowserVaultListPayload).entries
      .filter((login: BrowserVaultLogin): boolean => login.origin === origin)
      .map((login: BrowserVaultLogin): BrowserVaultLogin => normalizeVaultLogin(login));
  }

  async vaultFill(conversationId: string, clientId: string, epoch: number, credentialId: string,
    otp: boolean): Promise<BrowserVaultResult> {
    const body: VaultFillBody = { clientId, epoch, credentialId };
    const path = '/api/browser/managed/' + encodeURIComponent(conversationId) + (otp ? '/vault-totp' : '/vault-fill');
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error('VAULT_UNAVAILABLE');
    return data.payload as BrowserVaultResult;
  }

  async assistanceVault(conversationId: string, assistanceId: string): Promise<AssistanceBrowserVaultContext> {
    const path = '/api/browser/assistance/' + encodeURIComponent(conversationId)
      + '/vault?assistanceId=' + encodeURIComponent(assistanceId);
    const data = JSON.parse(await gatewaySession.request(path, 'GET')) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    const payload = data.payload as AssistanceBrowserVaultContext;
    return {
      origin: payload.origin,
      assistanceId: payload.assistanceId,
      mode: payload.mode,
      category: payload.category,
      sensitiveOrigin: payload.sensitiveOrigin === true || isSensitiveFinancialOrigin(payload.origin),
      formHints: payload.formHints,
      entries: (payload.entries ?? []).map((login: BrowserVaultLogin): BrowserVaultLogin => normalizeVaultLogin(login)),
    };
  }

  async assistanceVaultLoginSaved(
    conversationId: string,
    assistanceId: string,
    credentialId: string,
  ): Promise<AssistanceVaultLoginResult> {
    const body: AssistanceVaultSavedLoginBody = {
      mode: 'saved',
      assistanceId,
      credentialId,
      autoResume: true,
    };
    const path = '/api/browser/assistance/' + encodeURIComponent(conversationId) + '/vault-login';
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    return data.payload as AssistanceVaultLoginResult;
  }

  async assistanceVaultLoginDirect(
    conversationId: string,
    assistanceId: string,
    username: string,
    password: string,
    saveToVault: boolean,
    policy: string,
  ): Promise<AssistanceVaultLoginResult> {
    const body: AssistanceVaultDirectLoginBody = {
      mode: 'direct',
      assistanceId,
      username: username.trim(),
      password,
      saveToVault,
      autoResume: true,
    };
    if (saveToVault) body.policy = policy;
    const path = '/api/browser/assistance/' + encodeURIComponent(conversationId) + '/vault-login';
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    return data.payload as AssistanceVaultLoginResult;
  }

  async assistanceVaultOtpTotp(
    conversationId: string,
    assistanceId: string,
    credentialId: string,
  ): Promise<AssistanceVaultOtpResult> {
    const body: AssistanceVaultTotpOtpBody = {
      mode: 'totp',
      assistanceId,
      credentialId,
      autoResume: true,
    };
    const path = '/api/browser/assistance/' + encodeURIComponent(conversationId) + '/vault-otp';
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    return data.payload as AssistanceVaultOtpResult;
  }

  async assistanceVaultOtpCode(
    conversationId: string,
    assistanceId: string,
    code: string,
  ): Promise<AssistanceVaultOtpResult> {
    const body: AssistanceVaultCodeOtpBody = {
      mode: 'code',
      assistanceId,
      code: code.trim(),
      autoResume: true,
    };
    const path = '/api/browser/assistance/' + encodeURIComponent(conversationId) + '/vault-otp';
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    return data.payload as AssistanceVaultOtpResult;
  }

  async vaultSaveDuringTakeover(
    conversationId: string,
    clientId: string,
    epoch: number,
    username: string,
    password: string,
    policy: string,
    label?: string,
    totpSecret?: string,
  ): Promise<BrowserVaultLogin> {
    const body: VaultTakeoverSaveBody = { clientId, epoch, username, password, policy };
    if (label && label.trim().length > 0) body.label = label.trim();
    if (totpSecret && totpSecret.trim().length > 0) body.totpSecret = totpSecret.trim();
    const path = '/api/browser/managed/' + encodeURIComponent(conversationId) + '/vault-save';
    const data = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_SAVE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultListAll(): Promise<BrowserVaultListPayload> {
    const data = JSON.parse(await gatewaySession.request('/api/browser/vault', 'GET')) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UNAVAILABLE');
    const payload = data.payload as BrowserVaultListPayload;
    return {
      entries: (payload.entries ?? []).map((login: BrowserVaultLogin): BrowserVaultLogin => normalizeVaultLogin(login)),
      canManage: payload.canManage,
      keyProtection: payload.keyProtection,
    };
  }

  async vaultCreate(
    origin: string,
    username: string,
    password: string,
    policy: string,
    label?: string,
    totpSecret?: string,
  ): Promise<BrowserVaultLogin> {
    const body: VaultCreateBody = { origin, username, password, policy };
    if (label && label.trim().length > 0) body.label = label.trim();
    if (totpSecret && totpSecret.trim().length > 0) body.totpSecret = totpSecret.trim();
    const data = JSON.parse(await gatewaySession.request('/api/browser/vault', 'POST', JSON.stringify(body))) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_CREATE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultUpdate(id: string, policy: string): Promise<BrowserVaultLogin> {
    const body: VaultUpdateBody = { policy };
    const data = JSON.parse(
      await gatewaySession.request('/api/browser/vault/' + encodeURIComponent(id), 'PATCH', JSON.stringify(body))
    ) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_UPDATE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultDelete(id: string): Promise<void> {
    const data = JSON.parse(
      await gatewaySession.request('/api/browser/vault/' + encodeURIComponent(id), 'DELETE')
    ) as ManagedApiEnvelope;
    if (data.ok === false) throw new Error(data.error?.message || 'VAULT_DELETE_FAILED');
  }

  async vaultAudit(limit: number = 50): Promise<BrowserVaultAuditEntry[]> {
    const data = JSON.parse(
      await gatewaySession.request('/api/browser/vault/audit?limit=' + limit, 'GET')
    ) as ManagedApiEnvelope;
    if (!data.ok || !data.payload) throw new Error(data.error?.message || 'VAULT_AUDIT_UNAVAILABLE');
    return (data.payload as VaultAuditPayload).entries;
  }

  async getPreviewStatus(conversationId: string, clientId: string): Promise<BrowserLiveStatus | undefined> {
    if (!conversationId) return undefined;
    const query = clientId ? '?clientId=' + encodeURIComponent(clientId) : '';
    const raw = await gatewaySession.request('/api/browser/preview/' + encodeURIComponent(conversationId) + query, 'GET');
    if (!raw) return undefined;
    return parseBrowserLiveStatus(JSON.parse(raw) as Object);
  }

  async takeover(conversationId: string, clientId: string, target?: BrowserLiveStatus): Promise<BrowserLiveStatus> {
    const body: ManagedBrowserTargetBody = { clientId, browserSessionId: target?.browserSessionId, assistanceId: target?.assistanceId };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/takeover',
      'POST',
      JSON.stringify(body)
    );
    const parsed = parseEnvelopeStatus(raw);
    if (!parsed) throw new Error('INVALID_BROWSER_STATUS');
    return parsed;
  }

  async heartbeat(conversationId: string, clientId: string, epoch: number): Promise<BrowserLiveStatus> {
    const body: ManagedEpochBody = { clientId, epoch };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/heartbeat',
      'POST',
      JSON.stringify(body)
    );
    const parsed = parseEnvelopeStatus(raw);
    if (!parsed) throw new Error('INVALID_BROWSER_STATUS');
    return parsed;
  }

  async release(conversationId: string, clientId: string, epoch?: number): Promise<BrowserLiveStatus | undefined> {
    const body: ManagedOptionalEpochBody = epoch !== undefined ? { clientId, epoch } : { clientId };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/release',
      'POST',
      JSON.stringify(body)
    );
    return parseEnvelopeStatus(raw);
  }

  async handback(conversationId: string, clientId: string, epoch?: number, target?: BrowserLiveStatus): Promise<BrowserLiveStatus> {
    const body: ManagedBrowserTargetBody = {
      clientId, epoch, browserSessionId: target?.browserSessionId, assistanceId: target?.assistanceId
    };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/handback',
      'POST',
      JSON.stringify(body)
    );
    const parsed = parseEnvelopeStatus(raw);
    if (!parsed) throw new Error('INVALID_BROWSER_STATUS');
    return parsed;
  }

  async pauseGrace(conversationId: string, clientId: string, epoch: number, graceMs: number = 60000): Promise<BrowserLiveStatus | undefined> {
    const body: ManagedPauseGraceBody = { clientId, epoch, graceMs };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/pause-grace',
      'POST',
      JSON.stringify(body)
    );
    return parseEnvelopeStatus(raw);
  }

  async recoverAssistance(conversationId: string, clientId: string, waitId?: string): Promise<BrowserLiveStatus> {
    const body: ManagedRecoverAssistanceBody = waitId ? { clientId, waitId } : { clientId };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/recover-assistance',
      'POST',
      JSON.stringify(body)
    );
    const parsed = parseEnvelopeStatus(raw);
    if (!parsed) throw new Error('INVALID_BROWSER_STATUS');
    return parsed;
  }

  async handbackExtension(conversationId: string): Promise<void> {
    const raw = await gatewaySession.request(
      '/api/browser/extension/' + encodeURIComponent(conversationId) + '/resume',
      'POST'
    );
    if (raw) {
      const envelope = JSON.parse(raw) as ManagedApiEnvelope;
      if (envelope.ok === false) {
        throw new Error(envelope.error?.message || envelope.error?.code || 'EXTENSION_HANDBACK_FAILED');
      }
    }
  }

  async setViewportPreset(
    conversationId: string,
    clientId: string,
    preset: BrowserViewportPreset,
    epoch?: number
  ): Promise<BrowserLiveStatus> {
    const body: ManagedViewportBody = epoch !== undefined
      ? { clientId, preset, epoch }
      : { clientId, preset };
    const raw = await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/viewport',
      'POST',
      JSON.stringify(body)
    );
    const parsed = parseEnvelopeStatus(raw);
    if (!parsed) throw new Error('INVALID_BROWSER_STATUS');
    return parsed;
  }

  async stopTask(conversationId: string, clientId: string, target?: BrowserLiveStatus): Promise<void> {
    const body: ManagedBrowserTargetBody = {
      clientId, browserSessionId: target?.browserSessionId, assistanceId: target?.assistanceId, runId: target?.runId
    };
    await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/stop',
      'POST',
      JSON.stringify(body)
    );
  }

  async sendInput(
    conversationId: string,
    clientId: string,
    epoch: number,
    seq: number,
    event: BrowserInteractiveEvent
  ): Promise<void> {
    const body: ManagedInputBody = { clientId, epoch, seq, event };
    await gatewaySession.request(
      '/api/browser/managed/' + encodeURIComponent(conversationId) + '/input',
      'POST',
      JSON.stringify(body)
    );
  }

  async fetchSnapshotFrame(
    conversationId: string,
    clientId: string,
    afterSeq: number,
    extensionRequestId?: string,
    extensionToken?: string,
    thumbnail: boolean = false
  ): Promise<BrowserSnapshotFrameResult> {
    const revision = gatewaySession.connectionRevision();
    const auth = await gatewaySession.transferAuth();
    gatewaySession.assertConnection(revision);
    const connection = http.createHttp();
    const headers: Record<string, string> = {
      'Authorization': 'Bearer ' + auth.token,
      'X-Xopc-Client-Id': clientId
    };
    const safeAfter = Number.isFinite(afterSeq) && afterSeq >= 0 ? Math.floor(afterSeq) : 0;
    let path = '/api/browser/managed/' + encodeURIComponent(conversationId) + '/frame?after=' + safeAfter
      + '&clientId=' + encodeURIComponent(clientId) + (thumbnail ? '&thumbnail=1' : '');
    if (extensionRequestId && extensionToken) {
      path = '/api/browser/preview/' + encodeURIComponent(extensionRequestId) + '/snapshot?after=' + safeAfter;
      headers['X-Xopc-Preview'] = extensionToken;
    }
    const url = auth.origin + path;
    try {
      const response = await signedHttpRequest(connection, url, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        maxRedirects: 0,
        maxLimit: SNAPSHOT_MAX_BYTES,
        connectTimeout: 5000,
        readTimeout: 6000,
        usingCache: false
      });
      gatewaySession.assertConnection(revision);
      if (response.responseCode === 204) {
        return { kind: 'empty', seq: safeAfter, width: 0, height: 0 };
      }
      if (response.responseCode === 423) {
        return { kind: 'privacy_paused', seq: safeAfter, width: 0, height: 0 };
      }
      if (response.responseCode === 404 || response.responseCode === 403) {
        return { kind: 'unavailable', seq: safeAfter, width: 0, height: 0 };
      }
      if (response.responseCode === 200 && response.result instanceof ArrayBuffer && response.result.byteLength > 0) {
        const seqHeader = Number.parseInt(readHeaderCaseInsensitive(response.header, 'X-Xopc-Preview-Frame'), 10);
        const widthHeader = Number.parseInt(readHeaderCaseInsensitive(response.header, 'X-Xopc-Viewport-Width'), 10);
        const heightHeader = Number.parseInt(readHeaderCaseInsensitive(response.header, 'X-Xopc-Viewport-Height'), 10);
        return {
          kind: 'frame',
          seq: Number.isFinite(seqHeader) && seqHeader > 0 ? seqHeader : safeAfter + 1,
          width: Number.isFinite(widthHeader) && widthHeader > 0 ? widthHeader : 0,
          height: Number.isFinite(heightHeader) && heightHeader > 0 ? heightHeader : 0,
          bytes: response.result
        };
      }
      return { kind: 'empty', seq: safeAfter, width: 0, height: 0 };
    } finally {
      connection.destroy();
    }
  }
}

export const browserLiveAccess: BrowserLiveAccess = new BrowserLiveAccess();

@ObservedV2
export class XopcBrowserLiveController implements XopcLiveWebBridge {
  @Trace conversationId: string = '';
  @Trace displayMode: BrowserLiveDisplayMode = 'closed';
  @Trace status?: BrowserLiveStatus = undefined;
  @Trace focus?: RemoteFocusInfo = undefined;
  @Trace statusRevision: number = 0;
  @Trace privacyPaused: boolean = false;
  @Trace privacyOwner: string = '';
  @Trace quality: BrowserLiveQuality = 'normal';
  @Trace webrtcPlaying: boolean = false;
  @Trace webrtcAccepted: boolean = false;
  @Trace previewUnavailable: boolean = false;
  @Trace dcOpen: boolean = false;
  @Trace videoWidth: number = 0;
  @Trace videoHeight: number = 0;
  @Trace snapshotPixelMap?: image.PixelMap = undefined;
  @Trace inlineThumbnailPixelMap?: image.PixelMap = undefined;
  @Trace inlineThumbnailConversationId: string = '';
  @Trace errorMessage: string = '';
  @Trace busyAction: string = '';
  @Trace dragSliderMode: boolean = false;
  @Trace keyboardOpen: boolean = false;
  @Trace zoomScale: number = 1;
  @Trace panOffsetX: number = 0;
  @Trace panOffsetY: number = 0;
  @Trace focusPulseRevision: number = 0;
  @Trace backgroundPrivacyShield: boolean = false;
  @Trace looksResolved: boolean = false;
  @Trace assistanceVaultOpen: boolean = false;
  @Trace assistanceVaultConversationId: string = '';
  @Trace assistanceVaultId: string = '';
  @Trace assistanceVaultCategory: 'login' | 'mfa' = 'login';
  @Trace assistanceVaultSite: string = '';
  @Trace assistanceVaultMode: 'managed' | 'extension' = 'managed';
  @Trace assistanceVaultStatus?: BrowserLiveStatus = undefined;

  openAssistanceVault(conversationId: string, status: BrowserLiveStatus): void {
    const assistanceId = status.assistanceId ?? '';
    if (!conversationId || !assistanceId) return;
    if (status.assistanceCategory !== 'login' && status.assistanceCategory !== 'mfa') return;
    this.assistanceVaultConversationId = conversationId;
    this.assistanceVaultId = assistanceId;
    this.assistanceVaultCategory = status.assistanceCategory;
    this.assistanceVaultSite = extractDisplayDomain(status.url);
    this.assistanceVaultMode = status.mode;
    this.assistanceVaultStatus = status;
    this.assistanceVaultOpen = true;
  }

  closeAssistanceVault(): void {
    this.assistanceVaultOpen = false;
  }

  async completeAssistanceVaultResume(conversationId: string): Promise<void> {
    this.assistanceVaultOpen = false;
    await this.refreshStatus(conversationId);
  }

  private pendingTakeover?: BrowserLiveStatus;
  private backgroundResumeConversationId: string = '';
  private readonly access: BrowserLiveAccess;
  private conversationStatuses: Map<string, BrowserLiveStatus> = new Map<string, BrowserLiveStatus>();
  private webBridgeSender?: (rawJson: string) => void;
  private webBridgeReady: boolean = false;
  private pendingWebMessages: string[] = [];
  private activeRequestId: string = '';
  private webrtcRequestedConversation: string = '';
  private webrtcRequestedTargetId: string = '';
  private renewTimer: number = -1;
  private heartbeatTimer: number = -1;
  private runPollTimer: number = -1;
  private observedConversationId: string = '';
  private observedChatVisible: boolean = false;
  private observedRunActive: boolean = false;
  private dismissedSessionKeys: Set<string> = new Set<string>();
  private snapshotLoopToken: number = 0;
  private inlineThumbnailLoopToken: number = 0;
  private inlineThumbnailPolling: boolean = false;
  private dismissedFocusKey: string = '';
  private snapshotPolling: boolean = false;
  private snapshotSeq: number = 0;
  private extensionSnapshotToken: string = '';
  private inputSeq: number = 0;
  private privacyModeHandler?: (enabled: boolean) => void;
  private privacyModeActive: boolean = false;
  private listenersAttached: boolean = false;
  private removePreviewListener?: () => void;
  private removeLiveListener?: () => void;

  constructor(access: BrowserLiveAccess = browserLiveAccess) {
    this.access = access;
    this.ensureListeners();
  }

  private ensureListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    this.removePreviewListener = realtimeClient.addBrowserPreviewListener((payload: Object): void => {
      this.handleInboundPreviewFrame(payload);
    });
    this.removeLiveListener = realtimeClient.addBrowserLiveListener((event: XopcEvent): void => {
      this.handleBrowserLiveUpdatedEvent(event);
    });
  }

  setPrivacyModeHandler(handler?: (enabled: boolean) => void): void {
    this.privacyModeHandler = handler;
    if (handler && this.privacyModeActive) {
      handler(true);
    }
  }

  private applyPrivacyMode(enabled: boolean): void {
    if (this.privacyModeActive === enabled) return;
    this.privacyModeActive = enabled;
    if (this.privacyModeHandler) {
      try { this.privacyModeHandler(enabled); } catch (_) {}
    }
  }

  clientId(): string {
    const id = realtimeClient.activeClientId();
    if (id) return id;
    const profile = gatewaySession.currentProfile();
    return profile?.deviceId ? 'harmonyos:' + profile.deviceId : 'harmonyos:viewer';
  }

  statusFor(conversationId: string): BrowserLiveStatus | undefined {
    const _rev = this.statusRevision;
    if (!conversationId || _rev < 0) return undefined;
    if (conversationId === this.conversationId && this.status) {
      return this.status;
    }
    return this.conversationStatuses.get(conversationId);
  }

  isAvailableFor(conversationId: string): boolean {
    const st = this.statusFor(conversationId);
    return !!st && st.available && st.status !== 'ended';
  }

  get showSnapshotFallback(): boolean {
    if (this.privacyPaused) return false;
    return !this.webrtcPlaying || this.quality === 'snapshot';
  }

  get hasControlFrame(): boolean {
    if (this.privacyPaused || this.previewUnavailable || !this.status?.available || this.displayMode === 'closed') return false;
    if (this.quality === 'snapshot') return !!this.snapshotPixelMap;
    return this.webrtcPlaying && this.videoWidth > 0 && this.videoHeight > 0;
  }

  private resumePendingTakeover(): void {
    const requested = this.pendingTakeover;
    if (!requested || !this.hasControlFrame) return;
    this.pendingTakeover = undefined;
    if (this.displayMode === 'watch' && requested.browserSessionId === this.status?.browserSessionId) {
      void this.startTakeover(this.conversationId, requested);
    }
  }

  private interruptMedia(): void {
    this.pendingTakeover = undefined;
    this.webrtcPlaying = false;
    this.releaseSnapshotPixelMap();
    if (this.displayMode === 'takeover' && this.busyAction !== 'release') void this.pauseTakeover();
  }

  get contentWidth(): number {
    if (this.videoWidth > 0) return this.videoWidth;
    return this.status?.viewport.width ?? 390;
  }

  get contentHeight(): number {
    if (this.videoHeight > 0) return this.videoHeight;
    return this.status?.viewport.height ?? 844;
  }

  private sessionAutoKey(conversationId: string, st?: BrowserLiveStatus): string {
    return conversationId + ':' + (st?.browserSessionId || st?.mode || 'default');
  }

  private clearDismissedForConversation(conversationId: string): void {
    const prefix = conversationId + ':';
    const toRemove: string[] = [];
    this.dismissedSessionKeys.forEach((key: string): void => {
      if (key.startsWith(prefix)) toRemove.push(key);
    });
    for (let i = 0; i < toRemove.length; i++) {
      this.dismissedSessionKeys.delete(toRemove[i]);
    }
  }

  private maybeAutoOpenMini(conversationId: string, st: BrowserLiveStatus | undefined): void {
    // Muse-aligned UX: show inline mini-browser preview in chat instead of auto-popping floating PiP over messages.
    this.syncInlineThumbnail(conversationId, st);
  }

  private stopInlineThumbnailLoop(clearImage: boolean = false): void {
    this.inlineThumbnailLoopToken++;
    this.inlineThumbnailPolling = false;
    if (clearImage) {
      const old = this.inlineThumbnailPixelMap;
      this.inlineThumbnailPixelMap = undefined;
      this.inlineThumbnailConversationId = '';
      if (old) {
        try { void old.release(); } catch (_) {}
      }
    }
  }

  private syncInlineThumbnail(conversationId: string, st: BrowserLiveStatus | undefined): void {
    const eligible = this.observedChatVisible
      && conversationId !== ''
      && conversationId === this.observedConversationId
      && this.displayMode === 'closed'
      && !!st
      && st.available
      && st.mode === 'managed'
      && (st.status === 'running' || st.status === 'needs_user')
      && !st.privacyPaused;
    if (!eligible) {
      this.stopInlineThumbnailLoop(!st || !st.available || st.status === 'ended' || st.privacyPaused);
      return;
    }
    if (this.inlineThumbnailPolling && this.inlineThumbnailConversationId === conversationId) return;
    this.stopInlineThumbnailLoop(this.inlineThumbnailConversationId !== conversationId);
    this.inlineThumbnailConversationId = conversationId;
    this.inlineThumbnailPolling = true;
    const token = ++this.inlineThumbnailLoopToken;
    void this.runInlineThumbnailLoop(token, conversationId);
  }

  private async runInlineThumbnailLoop(token: number, conversationId: string): Promise<void> {
    let afterSeq = 0;
    while (this.inlineThumbnailLoopToken === token && this.displayMode === 'closed' && this.observedChatVisible) {
      try {
        const res = await this.access.fetchSnapshotFrame(conversationId, this.clientId(), afterSeq, undefined, undefined, true);
        if (this.inlineThumbnailLoopToken !== token || this.displayMode !== 'closed') return;
        if (res.kind === 'frame' && res.bytes) {
          afterSeq = Math.max(afterSeq, res.seq);
          const source = image.createImageSource(res.bytes);
          try {
            const nextMap = await source.createPixelMap();
            if (this.inlineThumbnailLoopToken !== token) {
              try { void nextMap.release(); } catch (_) {}
              return;
            }
            const prev = this.inlineThumbnailPixelMap;
            this.inlineThumbnailPixelMap = nextMap;
            if (prev) {
              try { void prev.release(); } catch (_) {}
            }
          } finally {
            try { void source.release(); } catch (_) {}
          }
          await new Promise<void>((resolve) => { setTimeout(resolve, 180); });
          continue;
        }
        if (res.kind === 'privacy_paused') {
          this.stopInlineThumbnailLoop(true);
          return;
        }
        if (res.kind === 'unavailable') {
          this.stopInlineThumbnailLoop(true);
          return;
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, 150); });
      } catch (_) {
        if (this.inlineThumbnailLoopToken !== token) return;
        await new Promise<void>((resolve) => { setTimeout(resolve, 600); });
      }
    }
    if (this.inlineThumbnailLoopToken === token) {
      this.inlineThumbnailPolling = false;
    }
  }

  private startRunPollLoop(): void {
    if (this.runPollTimer !== -1) return;
    this.runPollTimer = setInterval((): void => {
      if (!this.observedChatVisible || !this.observedRunActive || !this.observedConversationId) {
        this.stopRunPollLoop();
        return;
      }
      if (this.isAvailableFor(this.observedConversationId)) {
        this.stopRunPollLoop();
        return;
      }
      void this.refreshStatus(this.observedConversationId);
    }, 2500);
  }

  private stopRunPollLoop(): void {
    if (this.runPollTimer !== -1) {
      clearInterval(this.runPollTimer);
      this.runPollTimer = -1;
    }
  }

  setObservedConversation(conversationId: string, visible: boolean, runActive: boolean): void {
    this.ensureListeners();
    const changedTarget = conversationId !== this.observedConversationId || visible !== this.observedChatVisible;
    this.observedConversationId = conversationId;
    this.observedChatVisible = visible;
    this.observedRunActive = runActive;
    if (!visible || !conversationId) {
      this.stopRunPollLoop();
      return;
    }
    const cached = this.statusFor(conversationId);
    if (cached && cached.available && cached.status !== 'ended') {
      this.maybeAutoOpenMini(conversationId, cached);
      this.stopRunPollLoop();
    } else {
      if (changedTarget || runActive) {
        void this.refreshStatus(conversationId);
      }
      if (runActive) {
        this.startRunPollLoop();
      } else {
        this.stopRunPollLoop();
      }
    }
  }

  private updateStatusCache(conversationId: string, next: BrowserLiveStatus | undefined): void {
    if (!conversationId) return;
    if (!next || ((!next.available || next.status === 'ended') && !next.outcome)) {
      this.conversationStatuses.delete(conversationId);
      this.clearDismissedForConversation(conversationId);
    } else {
      this.conversationStatuses.set(conversationId, next);
      if (conversationId === this.observedConversationId) {
        this.stopRunPollLoop();
      }
    }
    if (conversationId === this.conversationId) {
      if (this.displayMode === 'takeover' && !this.busyAction && this.status?.ownControl && next?.available &&
        !next.ownControl && next.browserSessionId === this.status.browserSessionId &&
        next.controlEpoch >= this.status.controlEpoch) {
        this.stopHeartbeatLoop();
        this.keyboardOpen = false;
        this.dragSliderMode = false;
        this.focus = undefined;
        this.resetZoom();
        if (!this.backgroundPrivacyShield) {
          this.applyPrivacyMode(false);
        }
        this.displayMode = 'watch';
      }
      this.status = next;
      if (next) {
        this.privacyPaused = next.privacyPaused && !next.ownControl;
        this.privacyOwner = next.controlOwner ?? '';
        if (next.focus) {
          this.applyFocusUpdate(next.focus);
        }
        if (this.displayMode !== 'closed' && next.available && next.status === 'running' && next.mode === 'extension'
          && next.previewTargetId && next.previewTargetId !== this.webrtcRequestedTargetId) {
          this.ensureStreamStarted(next);
        }
      }
    }
    this.statusRevision++;
  }

  private focusKey(focus?: RemoteFocusInfo): string {
    if (!focus || !focus.editable) return '';
    const r = focus.rect;
    const rectPart = r ? `${r.x.toFixed(2)},${r.y.toFixed(2)}` : 'none';
    return `${focus.inputType ?? 'text'}:${rectPart}`;
  }

  dismissKeyboard(): void {
    this.dismissedFocusKey = this.focusKey(this.focus);
    this.keyboardOpen = false;
  }

  openKeyboardManually(): void {
    this.dismissedFocusKey = '';
    this.keyboardOpen = true;
    this.focusPulseRevision++;
  }

  private applyFocusUpdate(nextFocus: RemoteFocusInfo): void {
    const prevKey = this.focusKey(this.focus);
    const nextKey = this.focusKey(nextFocus);
    const becameEditable = nextFocus.editable && (!this.focus || !this.focus.editable);
    const changedElement = nextFocus.editable && nextKey !== prevKey;
    this.focus = nextFocus;
    if (!nextFocus.editable) {
      this.dismissedFocusKey = '';
      return;
    }
    if (this.displayMode === 'takeover' && (becameEditable || changedElement) && nextKey !== this.dismissedFocusKey) {
      this.keyboardOpen = true;
      this.focusPulseRevision++;
    }
  }

  async refreshStatus(conversationId: string): Promise<BrowserLiveStatus | undefined> {
    if (!conversationId) return undefined;
    try {
      const next = await this.access.getPreviewStatus(conversationId, this.clientId());
      const wasPaused = this.privacyPaused;
      this.updateStatusCache(conversationId, next);
      if (conversationId === this.conversationId && wasPaused && !this.privacyPaused && next?.available &&
        this.displayMode === 'watch') {
        const resume: WebBridgePrivacyMessage = { type: 'privacy', active: false };
        this.postToWebBridge(resume);
        this.ensureStreamStarted(next);
      }
      if (conversationId === this.conversationId && (!next || !next.available || next.status === 'ended')) {
        if (this.displayMode !== 'closed') {
          this.closeInternal(false);
        }
      } else if (next && next.available && next.status !== 'ended') {
        this.maybeAutoOpenMini(conversationId, next);
      }
      return next;
    } catch (_) {
      return this.statusFor(conversationId);
    }
  }

  async openMini(conversationId: string): Promise<void> {
    await this.openWithMode(conversationId, 'mini');
  }

  async openWatch(conversationId: string): Promise<void> {
    this.clearDismissedForConversation(conversationId);
    await this.openWithMode(conversationId, 'watch');
  }

  private async openWithMode(conversationId: string, mode: BrowserLiveDisplayMode): Promise<void> {
    if (!conversationId) return;
    this.ensureListeners();
    const switching = this.conversationId !== '' && this.conversationId !== conversationId;
    if (switching) {
      await this.releaseControlIfOwned();
      this.teardownMediaTransport();
    }
    this.conversationId = conversationId;
    this.displayMode = mode;
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.looksResolved = false;
    this.stopInlineThumbnailLoop(false);
    this.errorMessage = '';
    this.resetZoom();
    this.applyPrivacyMode(mode === 'takeover');
    const latest = await this.refreshStatus(conversationId);
    if (!latest || !latest.available || latest.status === 'ended') {
      if (this.conversationId === conversationId) {
        this.closeInternal(false);
      }
      return;
    }
    this.ensureStreamStarted(latest);
  }

  async openTakeoverFromNotification(conversationId: string, browserWaitId?: string): Promise<void> {
    if (!conversationId) return;
    let latest = await this.refreshStatus(conversationId);
    if (!latest || !latest.available || latest.status === 'ended') {
      try {
        const recovered = await this.access.recoverAssistance(conversationId, this.clientId(), browserWaitId);
        this.updateStatusCache(conversationId, recovered);
        latest = recovered;
      } catch (_) {
        // Wait may already be settled or non-recoverable; stay on the conversation view.
        return;
      }
    }
    if (latest && latest.available && latest.mode === 'managed' && latest.browserSessionId) {
      await this.startTakeover(conversationId, latest);
    }
  }

  async startTakeover(conversationId: string, target?: BrowserLiveStatus): Promise<void> {
    const requested = target ?? this.statusFor(conversationId);
    if (!conversationId || !requested?.browserSessionId || requested.mode !== 'managed' || this.busyAction) return;
    this.ensureListeners();
    this.clearDismissedForConversation(conversationId);
    if (this.conversationId !== conversationId || !this.hasControlFrame) {
      await this.openWatch(conversationId);
      if (this.conversationId === conversationId && this.displayMode === 'watch' && !this.privacyPaused) {
        this.pendingTakeover = requested;
        this.resumePendingTakeover();
      }
      return;
    }
    if (this.status?.browserSessionId !== requested.browserSessionId) return;
    this.displayMode = 'takeover';
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.looksResolved = false;
    this.stopInlineThumbnailLoop(true);
    this.busyAction = 'takeover';
    this.errorMessage = '';
    this.dragSliderMode = false;
    this.resetZoom();
    this.applyPrivacyMode(true);
    try {
      const next = await this.access.takeover(conversationId, this.clientId(), requested);
      const active = this.conversationId === conversationId && this.displayMode === 'takeover' &&
        this.busyAction === 'takeover';
      if (!active || !acceptsBrowserTakeover(this.status, next, requested.browserSessionId)) {
        if (active) {
          this.displayMode = 'watch';
          this.applyPrivacyMode(false);
        }
        if (next.ownControl) await this.access.release(conversationId, this.clientId(), next.controlEpoch);
        return;
      }
      this.updateStatusCache(conversationId, next);
      if (!this.hasControlFrame) {
        await this.pauseTakeover();
        return;
      }
      const privacyMsg: WebBridgePrivacyMessage = { type: 'privacy', active: false };
      this.postToWebBridge(privacyMsg);
      this.inputSeq = 0;
      this.ensureStreamStarted(next);
      this.startHeartbeatLoop();
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
      const fallbackStatus = await this.refreshStatus(conversationId);
      if (fallbackStatus && fallbackStatus.available && fallbackStatus.status !== 'ended') {
        this.ensureStreamStarted(fallbackStatus);
      }
    } finally {
      if (this.busyAction === 'takeover') this.busyAction = '';
    }
  }

  minimizeToPip(): void {
    this.pendingTakeover = undefined;
    if (this.displayMode === 'closed') return;
    if (this.displayMode === 'takeover') {
      void this.pauseTakeover('mini');
      return;
    }
    this.displayMode = 'mini';
    this.resetZoom();
  }

  expandToWatch(): void {
    if (this.displayMode === 'closed') return;
    this.displayMode = 'watch';
    this.resetZoom();
  }

  async pauseTakeover(targetMode: BrowserLiveDisplayMode = 'watch'): Promise<void> {
    if (!this.conversationId) {
      this.displayMode = 'closed';
      this.applyPrivacyMode(false);
      return;
    }
    this.busyAction = 'release';
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.looksResolved = false;
    this.keyboardOpen = false;
    this.dragSliderMode = false;
    this.focus = undefined;
    this.resetZoom();
    this.applyPrivacyMode(false);
    this.stopHeartbeatLoop();
    try {
      await this.releaseControlIfOwned();
      if (this.displayMode !== 'closed') {
        this.displayMode = targetMode;
      }
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
      if (this.displayMode !== 'closed') {
        this.displayMode = targetMode;
      }
    } finally {
      if (this.busyAction === 'release') this.busyAction = '';
    }
  }

  async completeHandback(): Promise<void> {
    if (!this.conversationId || this.busyAction) return;
    const convId = this.conversationId;
    const epoch = this.status?.ownControl ? this.status.controlEpoch : undefined;
    this.busyAction = 'handback';
    this.errorMessage = '';
    this.keyboardOpen = false;
    this.dragSliderMode = false;
    this.focus = undefined;
    this.resetZoom();
    try {
      const next = await this.access.handback(convId, this.clientId(), epoch, this.status);
      if (this.conversationId !== convId || this.displayMode === 'closed' || this.busyAction !== 'handback') return;
      this.stopHeartbeatLoop();
      this.backgroundPrivacyShield = false;
      this.backgroundResumeConversationId = '';
      this.applyPrivacyMode(false);
      this.updateStatusCache(convId, next);
      this.teardownMediaTransport();
      this.displayMode = 'closed';
      this.conversationId = '';
      this.status = undefined;
      this.focus = undefined;
      this.privacyPaused = false;
      this.privacyOwner = '';
      this.syncInlineThumbnail(convId, next);
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
    } finally {
      if (this.busyAction === 'handback') this.busyAction = '';
    }
  }

  async resumeFromCard(targetConversationId: string, target?: BrowserLiveStatus): Promise<void> {
    const convId = targetConversationId || this.conversationId;
    if (!convId || this.busyAction) return;
    const current = target ?? this.statusFor(convId);
    this.busyAction = 'handback';
    this.errorMessage = '';
    try {
      if (current?.mode === 'extension') {
        await this.access.handbackExtension(convId);
        await this.refreshStatus(convId);
        return;
      }
      const epoch = current?.ownControl ? current.controlEpoch : undefined;
      const next = await this.access.handback(convId, this.clientId(), epoch, current);
      this.updateStatusCache(convId, next);
      if (convId === this.conversationId && this.displayMode !== 'closed') {
        this.stopHeartbeatLoop();
        this.backgroundPrivacyShield = false;
        this.backgroundResumeConversationId = '';
        this.applyPrivacyMode(false);
        this.teardownMediaTransport();
        this.displayMode = 'closed';
        this.conversationId = '';
        this.status = undefined;
        this.focus = undefined;
        this.privacyPaused = false;
        this.privacyOwner = '';
      }
      this.syncInlineThumbnail(convId, next);
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
    } finally {
      if (this.busyAction === 'handback') this.busyAction = '';
    }
  }

  async stopTask(targetConversationId: string = '', target?: BrowserLiveStatus): Promise<void> {
    const convId = targetConversationId || this.conversationId;
    if (!convId || !target?.browserSessionId || this.busyAction) return;
    this.busyAction = 'stop';
    this.errorMessage = '';
    try {
      await this.access.stopTask(convId, this.clientId(), target);
      this.conversationStatuses.delete(convId);
      this.statusRevision++;
      if (convId === this.conversationId) {
        this.closeInternal(false);
      }
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
    } finally {
      if (this.busyAction === 'stop') this.busyAction = '';
    }
  }

  async toggleViewportPreset(): Promise<void> {
    if (!this.conversationId || !this.status) return;
    const nextPreset: BrowserViewportPreset = this.status.viewport.preset === 'mobile' ? 'desktop' : 'mobile';
    this.busyAction = 'viewport';
    this.errorMessage = '';
    this.resetZoom();
    try {
      if (this.dcOpen) {
        const dcPayload: DcViewportPayload = { type: 'viewport', preset: nextPreset };
        this.sendDcControl(dcPayload);
      }
      const epoch = this.status.ownControl ? this.status.controlEpoch : undefined;
      const next = await this.access.setViewportPreset(this.conversationId, this.clientId(), nextPreset, epoch);
      this.updateStatusCache(this.conversationId, next);
    } catch (error) {
      this.errorMessage = parseApiError(error as Error);
    } finally {
      if (this.busyAction === 'viewport') this.busyAction = '';
    }
  }

  sendInteractiveInput(event: BrowserInteractiveEvent): void {
    const convId = this.conversationId;
    const st = this.status;
    if (!convId || !st || !st.ownControl || st.controlEpoch <= 0 || this.busyAction
      || this.displayMode !== 'takeover' || !this.hasControlFrame) return;
    const seq = ++this.inputSeq;
    const epoch = st.controlEpoch;
    if (this.dcOpen && this.webrtcPlaying) {
      const payload: DcInputPayload = { type: 'input', epoch, seq, event };
      if (this.sendDcControl(payload)) {
        return;
      }
    }
    void this.access.sendInput(convId, this.clientId(), epoch, seq, event).catch((error: Error): void => {
      const msg = parseApiError(error);
      if (msg.includes('CONTROL_LOST') || msg.includes('CONTROL_BUSY')) {
        this.errorMessage = msg;
        void this.refreshStatus(convId);
      }
    });
  }

  updateTransform(scale: number, offsetX: number, offsetY: number, containerWidth: number, containerHeight: number): void {
    const clamped = clampSurfaceTransform(scale, offsetX, offsetY, containerWidth, containerHeight);
    this.zoomScale = clamped.scale;
    this.panOffsetX = clamped.offsetX;
    this.panOffsetY = clamped.offsetY;
  }

  resetZoom(): void {
    this.zoomScale = 1;
    this.panOffsetX = 0;
    this.panOffsetY = 0;
  }

  close(): void {
    if (this.conversationId) {
      const st = this.status ?? this.conversationStatuses.get(this.conversationId);
      this.dismissedSessionKeys.add(this.sessionAutoKey(this.conversationId, st));
    }
    this.closeInternal(true);
  }

  onAppBackground(): void {
    this.pendingTakeover = undefined;
    this.stopRunPollLoop();
    this.stopInlineThumbnailLoop(false);
    this.stopSnapshotLoop();
    const inTakeover = this.displayMode === 'takeover' || this.status?.ownControl === true;
    const viewingProtected = inTakeover
      || (this.displayMode !== 'closed' && (this.privacyModeActive
        || this.status?.status === 'needs_user'
        || this.status?.status === 'human'));
    if (viewingProtected) {
      // Keep window privacy protection active while backgrounded so OS task-switcher snapshots stay protected.
      this.applyPrivacyMode(true);
    }
    if (inTakeover) {
      const cat = this.status?.assistanceCategory;
      const allowGrace = (cat === 'login' || cat === 'mfa' || cat === 'captcha' || cat === 'payment')
        && (this.status?.controlEpoch ?? 0) > 0
        && this.conversationId !== '';
      this.keyboardOpen = false;
      this.dragSliderMode = false;
      this.stopHeartbeatLoop();
      this.releaseSnapshotPixelMap();
      const privacyMsg: WebBridgePrivacyMessage = { type: 'privacy', active: true };
      this.postToWebBridge(privacyMsg);
      if (allowGrace && this.status) {
        const cid = this.conversationId;
        const epoch = this.status.controlEpoch;
        void this.access.pauseGrace(cid, this.clientId(), epoch, 60000).then((graced: BrowserLiveStatus | undefined): void => {
          if (graced) this.updateStatusCache(cid, graced);
        }).catch((): void => {
          this.backgroundPrivacyShield = true;
          this.backgroundResumeConversationId = cid;
          void this.releaseControlIfOwned();
          if (this.displayMode === 'takeover') {
            this.displayMode = 'watch';
          }
        });
      } else {
        this.backgroundPrivacyShield = true;
        this.backgroundResumeConversationId = this.conversationId;
        void this.releaseControlIfOwned();
        if (this.displayMode === 'takeover') {
          this.displayMode = 'watch';
        }
      }
    }
  }

  onAppForeground(): void {
    const activeConv = this.conversationId;
    if (activeConv && this.displayMode !== 'closed') {
      void this.refreshStatus(activeConv).then((latest: BrowserLiveStatus | undefined): void => {
        if (!latest || !latest.available || latest.status === 'ended') {
          this.backgroundPrivacyShield = false;
          this.backgroundResumeConversationId = '';
          this.applyPrivacyMode(false);
          return;
        }
        if (this.backgroundPrivacyShield) {
          // Keep privacy mode enabled until user resumes takeover or leaves protected mode.
          this.applyPrivacyMode(true);
          return;
        }
        if (this.displayMode === 'takeover' && latest.ownControl) {
          const resumePrivacyMsg: WebBridgePrivacyMessage = { type: 'privacy', active: false };
          this.postToWebBridge(resumePrivacyMsg);
          this.startHeartbeatLoop();
        } else if (this.displayMode !== 'takeover' && !latest.ownControl) {
          this.applyPrivacyMode(false);
        }
        this.ensureStreamStarted(latest);
      });
      return;
    }
    if (!this.backgroundPrivacyShield) {
      this.applyPrivacyMode(false);
    }
    if (this.observedConversationId && this.observedChatVisible) {
      void this.refreshStatus(this.observedConversationId);
    }
  }

  async resumeFromBackgroundShield(): Promise<void> {
    const convId = this.conversationId || this.backgroundResumeConversationId;
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    if (!convId) {
      this.applyPrivacyMode(false);
      return;
    }
    const latest = await this.refreshStatus(convId);
    if (!latest || !latest.available || latest.status === 'ended') {
      this.applyPrivacyMode(false);
      if (this.displayMode !== 'closed') {
        this.closeInternal(false);
      }
      return;
    }
    const resumeMsg: WebBridgePrivacyMessage = { type: 'privacy', active: false };
    this.postToWebBridge(resumeMsg);
    this.ensureStreamStarted(latest);
    if (latest.mode === 'managed') {
      await this.startTakeover(convId, latest);
    } else {
      this.applyPrivacyMode(false);
    }
  }

  dismissBackgroundShield(): void {
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.close();
  }

  resetForGatewaySwitch(): void {
    this.stopRunPollLoop();
    this.dismissedSessionKeys.clear();
    this.closeInternal(false);
    this.conversationStatuses.clear();
    this.statusRevision++;
  }

  attachWebBridge(sender: (rawJson: string) => void): void {
    this.webBridgeSender = sender;
    this.webBridgeReady = false;
  }

  detachWebBridge(): void {
    this.webBridgeSender = undefined;
    this.webBridgeReady = false;
    this.pendingWebMessages = [];
    this.dcOpen = false;
    this.webrtcPlaying = false;
  }

  handleWebMessage(rawJson: string): void {
    let message: InboundWebMessage;
    try {
      message = JSON.parse(rawJson) as InboundWebMessage;
    } catch (_) {
      return;
    }
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready') {
      this.webBridgeReady = true;
      this.flushPendingWebMessages();
      if (this.displayMode !== 'closed' && this.status) {
        this.ensureStreamStarted(this.status);
      }
      return;
    }
    if (message.type === 'signal' && message.signal && this.activeRequestId) {
      const frame: PreviewSignalFrame = {
        type: 'signal',
        requestId: this.activeRequestId,
        signal: message.signal
      };
      realtimeClient.sendBrowserPreview(frame);
      return;
    }
    if (message.type === 'media_state') {
      if (message.state === 'privacy' || message.state === 'disconnected' || message.state === 'stalled') {
        this.interruptMedia();
      } else if (message.state === 'waiting' || message.state === 'snapshot') {
        this.webrtcPlaying = false;
      }
      return;
    }
    if (message.type === 'playing') {
      if (!this.webrtcAccepted || this.privacyPaused || this.videoWidth <= 0 || this.videoHeight <= 0) return;
      this.webrtcPlaying = true;
      this.previewUnavailable = false;
      if (this.quality === 'snapshot') this.quality = 'normal';
      this.stopSnapshotLoop();
      this.releaseSnapshotPixelMap();
      this.snapshotSeq = 0;
      this.resumePendingTakeover();
      return;
    }
    if (message.type === 'video_size') {
      const width = typeof message.width === 'number' && Number.isFinite(message.width) ? message.width : 0;
      const height = typeof message.height === 'number' && Number.isFinite(message.height) ? message.height : 0;
      if (width > 0 && height > 0) {
        this.videoWidth = width;
        this.videoHeight = height;
      }
      return;
    }
    if (message.type === 'quality') {
      const nextQuality: BrowserLiveQuality =
        message.quality === 'low' ? 'low' : message.quality === 'snapshot' ? 'snapshot' : 'normal';
      this.quality = nextQuality;
      if (this.activeRequestId) {
        const frame: PreviewQualityFrame = {
          type: 'quality',
          requestId: this.activeRequestId,
          quality: nextQuality
        };
        realtimeClient.sendBrowserPreview(frame);
      }
      if (nextQuality === 'snapshot') {
        this.webrtcPlaying = false;
        this.startSnapshotLoop();
      } else if (this.webrtcPlaying || this.status?.mode === 'extension') {
        this.stopSnapshotLoop();
      }
      return;
    }
    if (message.type === 'dc_open') {
      this.dcOpen = true;
      return;
    }
    if (message.type === 'dc_close') {
      this.dcOpen = false;
      this.pendingTakeover = undefined;
      if (this.displayMode === 'takeover' && this.busyAction !== 'release') void this.pauseTakeover();
      return;
    }
    if (message.type === 'dc_message' && message.payload) {
      this.handleDataChannelMessage(message.payload as InboundDcMessage);
    }
  }

  private handleDataChannelMessage(msg: InboundDcMessage): void {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'status' && msg.snapshot) {
      const parsed = parseBrowserLiveStatus(msg.snapshot);
      if (parsed && this.conversationId) {
        if (parsed.looksResolved === true) this.looksResolved = true;
        this.updateStatusCache(this.conversationId, parsed);
        if (!parsed.available || parsed.status === 'ended') {
          this.closeInternal(false);
        }
      }
      return;
    }
    if (msg.type === 'takeover_hint') {
      if (msg.looksResolved === true) {
        this.looksResolved = true;
      }
      return;
    }
    if (msg.type === 'focus' && msg.focus) {
      const parsedFocus = parseRemoteFocusInfo(msg.focus);
      if (parsedFocus) {
        this.applyFocusUpdate(parsedFocus);
      }
      return;
    }
    if (msg.type === 'privacy_pause') {
      const active = msg.active === true;
      this.privacyPaused = active && !(this.status?.ownControl === true);
      this.privacyOwner = typeof msg.controlOwner === 'string' ? msg.controlOwner : '';
      return;
    }
    if (msg.type === 'error') {
      const errText = typeof msg.message === 'string' && msg.message ? msg.message : (msg.code ?? 'BROWSER_LIVE_ERROR');
      this.errorMessage = errText;
      if (msg.code === 'BROWSER_CONTROL_LOST' || msg.code === 'BROWSER_CONTROL_BUSY') {
        if (this.conversationId) {
          void this.refreshStatus(this.conversationId);
        }
      }
    }
  }

  private handleInboundPreviewFrame(payload: Object): void {
    const msg = payload as InboundPreviewMessage;
    if (!msg || typeof msg.type !== 'string') return;
    if (!this.activeRequestId || msg.requestId !== this.activeRequestId) return;
    if (msg.type === 'accepted') {
      this.webrtcAccepted = true;
      this.previewUnavailable = false;
      const bridgeMsg: WebBridgeAcceptedMessage = {
        type: 'accepted',
        ice: msg.ice,
        dataChannel: msg.dataChannel === true
      };
      this.postToWebBridge(bridgeMsg);
      this.startRenewTimer();
      return;
    }
    if (msg.type === 'signal' && msg.signal) {
      const bridgeMsg: WebBridgeSignalMessage = {
        type: 'signal',
        signal: msg.signal
      };
      this.postToWebBridge(bridgeMsg);
      return;
    }
    if (msg.type === 'quality') {
      const q: BrowserLiveQuality =
        msg.quality === 'low' ? 'low' : msg.quality === 'snapshot' ? 'snapshot' : 'normal';
      this.quality = q;
      if (q === 'snapshot') {
        if (this.status?.mode === 'extension') this.extensionSnapshotToken = msg.snapshotToken ?? '';
        this.webrtcPlaying = false;
        this.startSnapshotLoop();
      }
      return;
    }
    if (msg.type === 'closed') {
      if (this.webrtcPlaying || this.dcOpen) this.interruptMedia();
      this.stopRenewTimer();
      this.activeRequestId = '';
      this.webrtcRequestedConversation = '';
      this.webrtcAccepted = false;
      this.webrtcPlaying = false;
      this.dcOpen = false;
      this.extensionSnapshotToken = '';
      const stopMsg: WebBridgeStopMessage = { type: 'stop' };
      this.postToWebBridge(stopMsg);
      if (this.displayMode !== 'closed' && this.status?.mode === 'managed' && this.status.available && this.status.status !== 'ended') {
        this.quality = 'snapshot';
        this.startSnapshotLoop();
      } else if (this.status?.mode === 'extension') {
        this.stopSnapshotLoop();
        this.releaseSnapshotPixelMap();
        this.previewUnavailable = true;
      }
    }
  }

  private handleBrowserLiveUpdatedEvent(event: XopcEvent): void {
    const update = parseBrowserLiveUpdatedEvent(event.data);
    if (!update) return;
    const convId = update.conversationId;
    const incoming = update.status;
    if (!incoming.available || incoming.status === 'ended') {
      this.updateStatusCache(convId, incoming);
      if (convId === this.conversationId && this.displayMode !== 'closed') {
        this.closeInternal(false);
      }
      return;
    }
    if (convId === this.conversationId && this.status?.ownControl
      && incoming.browserSessionId === this.status.browserSessionId
      && incoming.status === 'human' && incoming.controlEpoch === this.status.controlEpoch) {
      const merged: BrowserLiveStatus = {
        available: incoming.available,
        mode: incoming.mode,
        interactive: incoming.interactive,
        webrtcAvailable: incoming.webrtcAvailable,
        status: incoming.status,
        runId: incoming.runId ?? this.status.runId,
        browserSessionId: incoming.browserSessionId,
        assistanceId: incoming.assistanceId,
        assistanceStatus: incoming.assistanceStatus,
        assistanceCategory: incoming.assistanceCategory,
        approvalPending: incoming.approvalPending,
        takeoverPending: incoming.takeoverPending,
        stopped: incoming.stopped,
        reason: incoming.reason,
        url: this.status.url,
        title: this.status.title,
        vaultOrigin: this.status.vaultOrigin,
        viewport: incoming.viewport,
        ownControl: true,
        controlOwner: incoming.controlOwner ?? this.status.controlOwner,
        controlEpoch: incoming.controlEpoch,
        privacyPaused: false,
        focus: this.focus
      };
      this.updateStatusCache(convId, merged);
      return;
    }
    this.updateStatusCache(convId, incoming);
    if (incoming.mode === 'managed' && incoming.status === 'needs_user' && incoming.privacyPaused &&
      (convId === this.conversationId || convId === this.observedConversationId)) {
      // Broadcasts hide filled forms. Resolve access for this paired device before showing it again.
      void this.refreshStatus(convId);
    }
    this.maybeAutoOpenMini(convId, incoming);
    if (convId === this.conversationId && this.displayMode !== 'closed') {
      const privacyMsg: WebBridgePrivacyMessage = {
        type: 'privacy',
        active: this.privacyPaused
      };
      this.postToWebBridge(privacyMsg);
    }
  }

  private ensureStreamStarted(st: BrowserLiveStatus): void {
    if (!this.conversationId) return;
    if (st.mode === 'managed' && !this.webrtcPlaying) this.startSnapshotLoop();
    if (st.mode === 'extension' || st.webrtcAvailable) {
      const targetId = st.previewTargetId ?? '';
      if (this.webrtcRequestedConversation !== this.conversationId || !this.activeRequestId
        || this.webrtcRequestedTargetId !== targetId) {
        this.startWebRtcView(this.conversationId, st.mode, targetId);
      }
    } else {
      this.quality = 'snapshot';
      this.startSnapshotLoop();
    }
  }

  private startWebRtcView(conversationId: string, mode: 'managed' | 'extension', targetId: string): void {
    this.stopRenewTimer();
    if (this.activeRequestId) {
      const closeFrame: PreviewCloseFrame = { type: 'close', requestId: this.activeRequestId };
      realtimeClient.sendBrowserPreview(closeFrame);
    }
    if (mode === 'extension') {
      this.stopSnapshotLoop();
      this.extensionSnapshotToken = '';
      this.snapshotSeq = 0;
      this.releaseSnapshotPixelMap();
      const stopMsg: WebBridgeStopMessage = { type: 'stop' };
      this.postToWebBridge(stopMsg);
    }
    const requestId = util.generateRandomUUID(true);
    this.activeRequestId = requestId;
    this.webrtcRequestedConversation = conversationId;
    this.webrtcRequestedTargetId = targetId;
    this.webrtcAccepted = false;
    this.webrtcPlaying = false;
    this.previewUnavailable = false;
    this.dcOpen = false;
    this.quality = 'normal';
    const viewFrame: PreviewViewFrame = {
      type: 'view',
      requestId,
      conversationId,
      mode,
      clientId: this.clientId()
    };
    const sent = realtimeClient.sendBrowserPreview(viewFrame);
    if (!sent) {
      this.activeRequestId = '';
      this.webrtcRequestedConversation = '';
      this.quality = 'snapshot';
      if (mode === 'managed') this.startSnapshotLoop();
      else this.previewUnavailable = true;
    }
  }

  private startRenewTimer(): void {
    this.stopRenewTimer();
    this.renewTimer = setInterval((): void => {
      if (!this.activeRequestId || this.displayMode === 'closed') {
        this.stopRenewTimer();
        return;
      }
      const frame: PreviewRenewFrame = { type: 'renew', requestId: this.activeRequestId };
      realtimeClient.sendBrowserPreview(frame);
    }, WEBRTC_RENEW_INTERVAL_MS);
  }

  private stopRenewTimer(): void {
    if (this.renewTimer !== -1) {
      clearInterval(this.renewTimer);
      this.renewTimer = -1;
    }
  }

  private startHeartbeatLoop(): void {
    this.stopHeartbeatLoop();
    this.heartbeatTimer = setInterval((): void => {
      const convId = this.conversationId;
      const st = this.status;
      if (!convId || !st || !st.ownControl || st.controlEpoch <= 0 || this.displayMode !== 'takeover') {
        this.stopHeartbeatLoop();
        return;
      }
      if (this.dcOpen) {
        const dcHeartbeat: DcHeartbeatPayload = { type: 'heartbeat', epoch: st.controlEpoch };
        if (this.sendDcControl(dcHeartbeat)) {
          return;
        }
      }
      void this.access.heartbeat(convId, this.clientId(), st.controlEpoch).then((updated: BrowserLiveStatus): void => {
        if (this.displayMode === 'takeover' && this.conversationId === convId && this.status?.ownControl
          && this.status.controlEpoch === st.controlEpoch) this.updateStatusCache(convId, updated);
      }).catch((error: Error): void => {
        hilog.warn(0x0000, 'XopcBrowserLive', 'Takeover heartbeat failed: %{public}s', parseApiError(error));
        void this.refreshStatus(convId);
      });
    }, CONTROL_HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeatLoop(): void {
    if (this.heartbeatTimer !== -1) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = -1;
    }
  }

  private startSnapshotLoop(): void {
    if (this.snapshotPolling || this.displayMode === 'closed' || !this.conversationId) return;
    if (this.status?.mode === 'extension' && !this.extensionSnapshotToken) return;
    this.snapshotPolling = true;
    const token = ++this.snapshotLoopToken;
    void this.runSnapshotLoop(token);
  }

  private stopSnapshotLoop(): void {
    this.snapshotPolling = false;
    this.snapshotLoopToken++;
  }

  private async runSnapshotLoop(token: number): Promise<void> {
    while (token === this.snapshotLoopToken && this.snapshotPolling && this.displayMode !== 'closed') {
      const convId = this.conversationId;
      if (!convId) break;
      try {
        const extensionRequest = this.status?.mode === 'extension' ? this.activeRequestId : undefined;
        if (extensionRequest === '' || (extensionRequest && !this.extensionSnapshotToken)) break;
        const result = await this.access.fetchSnapshotFrame(convId, this.clientId(), this.snapshotSeq,
          extensionRequest, this.extensionSnapshotToken);
        if (token !== this.snapshotLoopToken) break;
        if (result.kind === 'unavailable') {
          this.previewUnavailable = !this.webrtcPlaying;
          this.stopSnapshotLoop();
          void this.refreshStatus(convId);
          break;
        }
        if (result.kind === 'privacy_paused') {
          this.privacyPaused = !(this.status?.ownControl === true);
          this.releaseSnapshotPixelMap();
          await this.sleep(SNAPSHOT_RETRY_DELAY_MS);
          continue;
        }
        if (result.kind === 'frame' && result.bytes && !this.status?.privacyPaused) {
          this.privacyPaused = false;
          this.previewUnavailable = false;
          this.snapshotSeq = result.seq;
          if (result.width > 0 && result.height > 0) {
            this.videoWidth = result.width;
            this.videoHeight = result.height;
          }
          await this.decodeSnapshotBytes(result.bytes, token);
          continue;
        }
        await this.sleep(150);
      } catch (_) {
        if (token !== this.snapshotLoopToken) break;
        await this.sleep(SNAPSHOT_RETRY_DELAY_MS);
      }
    }
    if (token === this.snapshotLoopToken) {
      this.snapshotPolling = false;
    }
  }

  private async decodeSnapshotBytes(bytes: ArrayBuffer, token: number): Promise<void> {
    let source: image.ImageSource | undefined = undefined;
    try {
      source = image.createImageSource(bytes);
      const nextMap = await source.createPixelMap();
      if (token !== this.snapshotLoopToken || this.displayMode === 'closed' || this.privacyPaused) {
        await nextMap.release();
        return;
      }
      const oldMap = this.snapshotPixelMap;
      this.snapshotPixelMap = nextMap;
      this.resumePendingTakeover();
      if (oldMap) {
        void oldMap.release().catch((): void => {});
      }
    } catch (_) {
      // Ignore transient JPEG decode errors.
    } finally {
      if (source) {
        void source.release().catch((): void => {});
      }
    }
  }

  private releaseSnapshotPixelMap(): void {
    const oldMap = this.snapshotPixelMap;
    this.snapshotPixelMap = undefined;
    if (oldMap) {
      void oldMap.release().catch((): void => {});
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, ms);
    });
  }

  private sendDcControl(payload: Object): boolean {
    if (!this.dcOpen || !this.webBridgeReady || !this.webBridgeSender) return false;
    const msg: WebBridgeDcSendMessage = { type: 'dc_send', payload };
    this.postToWebBridge(msg);
    return true;
  }

  private postToWebBridge(payload: Object): void {
    const raw = JSON.stringify(payload);
    if (this.webBridgeReady && this.webBridgeSender) {
      try {
        this.webBridgeSender(raw);
      } catch (_) {}
      return;
    }
    if (this.pendingWebMessages.length < 32) {
      this.pendingWebMessages.push(raw);
    }
  }

  private flushPendingWebMessages(): void {
    if (!this.webBridgeReady || !this.webBridgeSender || this.pendingWebMessages.length === 0) return;
    const queued = this.pendingWebMessages.slice();
    this.pendingWebMessages = [];
    for (let i = 0; i < queued.length; i++) {
      try {
        this.webBridgeSender(queued[i]);
      } catch (_) {}
    }
  }

  private async releaseControlIfOwned(): Promise<void> {
    const convId = this.conversationId;
    const st = this.status;
    if (!convId || !st || !st.ownControl) return;
    try {
      const updated = await this.access.release(convId, this.clientId(), st.controlEpoch);
      if (updated) {
        this.updateStatusCache(convId, updated);
      }
    } catch (_) {}
  }

  private teardownMediaTransport(): void {
    this.pendingTakeover = undefined;
    this.stopRenewTimer();
    this.stopHeartbeatLoop();
    this.stopSnapshotLoop();
    if (this.activeRequestId) {
      const closeFrame: PreviewCloseFrame = { type: 'close', requestId: this.activeRequestId };
      realtimeClient.sendBrowserPreview(closeFrame);
      this.activeRequestId = '';
    }
    this.webrtcRequestedConversation = '';
    this.webrtcRequestedTargetId = '';
    this.webrtcAccepted = false;
    this.webrtcPlaying = false;
    this.previewUnavailable = false;
    this.dcOpen = false;
    this.snapshotSeq = 0;
    this.extensionSnapshotToken = '';
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.pendingWebMessages = [];
    const stopMsg: WebBridgeStopMessage = { type: 'stop' };
    this.postToWebBridge(stopMsg);
    this.releaseSnapshotPixelMap();
  }

  private closeInternal(releaseControl: boolean): void {
    if (releaseControl) {
      void this.releaseControlIfOwned();
    }
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.applyPrivacyMode(false);
    this.teardownMediaTransport();
    this.displayMode = 'closed';
    this.conversationId = '';
    this.status = undefined;
    this.focus = undefined;
    this.privacyPaused = false;
    this.privacyOwner = '';
    this.errorMessage = '';
    this.busyAction = '';
    this.dragSliderMode = false;
    this.keyboardOpen = false;
    this.resetZoom();
  }
}

export const browserLiveController: XopcBrowserLiveController = new XopcBrowserLiveController();
