import { http } from '@kit.NetworkKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  acceptsBrowserTakeover,
  BrowserLiveDisplayMode,
  BrowserLiveQuality,
  BrowserLiveStatus,
  BrowserViewportPreset,
  clampSurfaceTransform,
  isSensitiveFinancialOrigin,
  parseBrowserLiveStatus,
  parseBrowserLiveUpdatedEvent,
  parseRemoteFocusInfo,
  RemoteFocusInfo,
} from '../common/browserLiveCoordinate';
import { XopcEvent } from '../model/realtime';
import { XopcBrowserTakeoverView } from '../model/browserInteraction';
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

interface VaultErrorEnvelope {
  ok?: boolean;
  code?: string;
  error?: string | ManagedApiErrorDetail;
}

export class BrowserVaultApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status: number = 0) {
    super(message);
    this.name = 'BrowserVaultApiError';
    this.code = code;
    this.status = status;
  }
}

export function parseBrowserVaultApiError(error: Error, fallbackCode: string = 'VAULT_ERROR'): BrowserVaultApiError {
  if (error instanceof BrowserVaultApiError) return error;
  if (error instanceof XopcHttpError) {
    if (error.body) {
      try {
        const parsed = JSON.parse(error.body) as VaultErrorEnvelope;
        let code = typeof parsed.code === 'string' && parsed.code.trim().length > 0 ? parsed.code.trim() : '';
        let message = '';
        if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
          message = parsed.error.trim();
        } else if (parsed.error && typeof parsed.error === 'object') {
          if (!code && typeof parsed.error.code === 'string' && parsed.error.code.trim().length > 0) {
            code = parsed.error.code.trim();
          }
          if (typeof parsed.error.message === 'string' && parsed.error.message.trim().length > 0) {
            message = parsed.error.message.trim();
          }
        }
        if (code || message) {
          return new BrowserVaultApiError(
            code || fallbackCode,
            message || code || ('HTTP_' + error.status.toString()),
            error.status,
          );
        }
      } catch (_) {}
    }
    const httpCode = 'HTTP_' + error.status.toString();
    return new BrowserVaultApiError(httpCode, error.message || httpCode, error.status);
  }
  return new BrowserVaultApiError(fallbackCode, error.message || fallbackCode, 0);
}

export function isVaultConflictOrMissingError(error: Error): boolean {
  const apiErr = parseBrowserVaultApiError(error);
  return apiErr.code === 'VAULT_ITEM_CHANGED'
    || apiErr.code === 'VAULT_ENTRY_NOT_FOUND'
    || apiErr.code === 'VAULT_ITEM_NOT_FOUND'
    || apiErr.status === 409;
}

export function formatBrowserVaultError(error: Error, fallback: string = '操作失败'): string {
  const apiErr = parseBrowserVaultApiError(error);
  switch (apiErr.code) {
    case 'VAULT_ITEM_CHANGED':
      return '该条目已在其他位置被修改，已为你刷新最新内容，请重试。';
    case 'VAULT_ENTRY_NOT_FOUND':
    case 'VAULT_ITEM_NOT_FOUND':
      return '该条目不存在或已被删除，已为你刷新列表。';
    case 'VAULT_POLICY_RESTRICTED':
      return '金融或敏感网站不支持自动填充策略。';
    case 'INVALID_TOTP':
    case 'VAULT_INVALID_TOTP':
      return '2FA 动态码密钥格式无效，请检查后重试。';
    case 'INVALID_ORIGIN':
    case 'VAULT_INVALID_ORIGIN':
      return '请输入有效的 https:// 网址。';
    case 'VAULT_DUPLICATE_ENTRY':
    case 'VAULT_ALREADY_EXISTS':
      return '已存在相同条目，请检查后重试。';
    case 'VAULT_MANAGE_DISABLED':
    case 'FORBIDDEN':
      return '当前设备暂未开启全局密码本管理权限。';
    default:
      break;
  }
  if (apiErr.status === 409) {
    return '该条目已在其他位置被修改，已为你刷新最新内容，请重试。';
  }
  if (apiErr.status === 404) {
    return '该条目不存在或已被删除，已为你刷新列表。';
  }
  if (apiErr.message && !apiErr.message.startsWith('HTTP_')) {
    return apiErr.message;
  }
  return fallback;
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

export type BrowserVaultPersonalDetailKind =
  | 'name'
  | 'phone'
  | 'email'
  | 'address'
  | 'id_number'
  | 'birth_date'
  | 'custom';

export type BrowserVaultItemKind = 'login' | 'credential' | 'personal_info';

export interface BrowserVaultGenericCredential {
  id: string;
  revision: number;
  title: string;
  owner: string;
  accountHint?: string;
  website?: string;
  boundOrigin?: string;
  hasPassword: boolean;
  hasTotp: boolean;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface BrowserVaultPersonalInfo {
  id: string;
  revision: number;
  detailKind: BrowserVaultPersonalDetailKind;
  fieldLabel?: string;
  owner?: string;
  valueHint: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface BrowserVaultItemsPayload {
  logins: BrowserVaultLogin[];
  credentials: BrowserVaultGenericCredential[];
  personalInfo: BrowserVaultPersonalInfo[];
  canManage?: boolean;
  keyProtection?: BrowserVaultKeyProtection;
}

export interface CreateGenericCredentialInput {
  title: string;
  owner?: string;
  account?: string;
  password?: string;
  totpSecret?: string;
  website?: string;
  notes?: string;
}

export interface UpdateGenericCredentialInput {
  revision?: number;
  title?: string;
  owner?: string;
  account?: string | null;
  password?: string | null;
  totpSecret?: string | null;
  website?: string | null;
  notes?: string | null;
}

export interface CreatePersonalInfoInput {
  detailKind: BrowserVaultPersonalDetailKind;
  value: string;
  owner?: string;
  fieldLabel?: string;
}

export interface UpdatePersonalInfoInput {
  revision?: number;
  value?: string;
  owner?: string | null;
  fieldLabel?: string | null;
}

interface CreateGenericCredentialBody {
  kind: 'credential';
  title: string;
  owner?: string;
  account?: string;
  password?: string;
  totpSecret?: string;
  website?: string;
  notes?: string;
}

interface CreatePersonalInfoBody {
  kind: 'personal_info';
  detailKind: BrowserVaultPersonalDetailKind;
  value: string;
  owner?: string;
  fieldLabel?: string;
}

interface VaultGenericCredentialItemPayload {
  kind: string;
  item: BrowserVaultGenericCredential;
}

interface VaultPersonalInfoItemPayload {
  kind: string;
  item: BrowserVaultPersonalInfo;
}

interface TakeoverLifecycleActionBody {
  conversationId: string;
  clientId?: string;
}

interface TakeoverLifecycleActionPayload {
  takeover?: XopcBrowserTakeoverView | null;
}

export type BrowserTakeoverLifecycleEvent = 'paused' | 'completed';
export type BrowserTakeoverLifecycleListener = (
  event: BrowserTakeoverLifecycleEvent,
  conversationId: string,
  assistanceId?: string,
  synced?: boolean,
  takeover?: XopcBrowserTakeoverView,
) => void;

export class BrowserLiveAccess {
  private async requestVaultEnvelope(
    path: string,
    method: string,
    fallbackCode: string,
    body?: string,
  ): Promise<ManagedApiEnvelope> {
    let raw: string;
    try {
      raw = body !== undefined
        ? await gatewaySession.request(path, method, body)
        : await gatewaySession.request(path, method);
    } catch (error) {
      throw parseBrowserVaultApiError(error as Error, fallbackCode);
    }
    const data = JSON.parse(raw) as ManagedApiEnvelope;
    if (data.ok === false) {
      const code = data.error?.code || fallbackCode;
      const message = data.error?.message || code;
      throw new BrowserVaultApiError(code, message, 0);
    }
    return data;
  }

  async vaultLogins(conversationId: string, clientId: string, epoch: number, origin: string): Promise<BrowserVaultLogin[]> {
    const query = '?origin=' + encodeURIComponent(origin) + '&conversationId=' + encodeURIComponent(conversationId)
      + '&clientId=' + encodeURIComponent(clientId) + '&epoch=' + epoch;
    const data = await this.requestVaultEnvelope('/api/browser/vault' + query, 'GET', 'VAULT_UNAVAILABLE');
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UNAVAILABLE', 'VAULT_UNAVAILABLE');
    return (data.payload as BrowserVaultListPayload).entries
      .filter((login: BrowserVaultLogin): boolean => login.origin === origin)
      .map((login: BrowserVaultLogin): BrowserVaultLogin => normalizeVaultLogin(login));
  }

  async vaultFill(conversationId: string, clientId: string, epoch: number, credentialId: string,
    otp: boolean): Promise<BrowserVaultResult> {
    const body: VaultFillBody = { clientId, epoch, credentialId };
    const path = '/api/browser/managed/' + encodeURIComponent(conversationId) + (otp ? '/vault-totp' : '/vault-fill');
    const data = await this.requestVaultEnvelope(path, 'POST', 'VAULT_UNAVAILABLE', JSON.stringify(body));
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UNAVAILABLE', 'VAULT_UNAVAILABLE');
    return data.payload as BrowserVaultResult;
  }

  async vaultListItems(): Promise<BrowserVaultItemsPayload> {
    const data = await this.requestVaultEnvelope('/api/browser/vault/items', 'GET', 'VAULT_UNAVAILABLE');
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UNAVAILABLE', 'VAULT_UNAVAILABLE');
    const payload = data.payload as BrowserVaultItemsPayload;
    return {
      logins: (payload.logins ?? []).map((login: BrowserVaultLogin): BrowserVaultLogin => normalizeVaultLogin(login)),
      credentials: payload.credentials ?? [],
      personalInfo: payload.personalInfo ?? [],
      canManage: payload.canManage,
      keyProtection: payload.keyProtection,
    };
  }

  async vaultCreateGenericCredential(input: CreateGenericCredentialInput): Promise<BrowserVaultGenericCredential> {
    const body: CreateGenericCredentialBody = {
      kind: 'credential',
      title: input.title.trim(),
    };
    if (input.owner && input.owner.trim().length > 0) body.owner = input.owner.trim();
    if (input.account !== undefined && input.account.length > 0) body.account = input.account;
    if (input.password !== undefined && input.password.length > 0) body.password = input.password;
    if (input.totpSecret && input.totpSecret.trim().length > 0) body.totpSecret = input.totpSecret.trim();
    if (input.website && input.website.trim().length > 0) body.website = input.website.trim();
    if (input.notes && input.notes.trim().length > 0) body.notes = input.notes.trim();
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/items',
      'POST',
      'VAULT_CREATE_FAILED',
      JSON.stringify(body),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_CREATE_FAILED', 'VAULT_CREATE_FAILED');
    return (data.payload as VaultGenericCredentialItemPayload).item;
  }

  async vaultUpdateGenericCredential(id: string, input: UpdateGenericCredentialInput): Promise<BrowserVaultGenericCredential> {
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/items/credential/' + encodeURIComponent(id),
      'PUT',
      'VAULT_UPDATE_FAILED',
      JSON.stringify(input),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UPDATE_FAILED', 'VAULT_UPDATE_FAILED');
    return (data.payload as VaultGenericCredentialItemPayload).item;
  }

  async vaultCreatePersonalInfo(input: CreatePersonalInfoInput): Promise<BrowserVaultPersonalInfo> {
    const body: CreatePersonalInfoBody = {
      kind: 'personal_info',
      detailKind: input.detailKind,
      value: input.value.trim(),
    };
    if (input.owner && input.owner.trim().length > 0) body.owner = input.owner.trim();
    if (input.fieldLabel && input.fieldLabel.trim().length > 0) body.fieldLabel = input.fieldLabel.trim();
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/items',
      'POST',
      'VAULT_CREATE_FAILED',
      JSON.stringify(body),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_CREATE_FAILED', 'VAULT_CREATE_FAILED');
    return (data.payload as VaultPersonalInfoItemPayload).item;
  }

  async vaultUpdatePersonalInfo(id: string, input: UpdatePersonalInfoInput): Promise<BrowserVaultPersonalInfo> {
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/items/personal_info/' + encodeURIComponent(id),
      'PUT',
      'VAULT_UPDATE_FAILED',
      JSON.stringify(input),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UPDATE_FAILED', 'VAULT_UPDATE_FAILED');
    return (data.payload as VaultPersonalInfoItemPayload).item;
  }

  async vaultDeleteItem(kind: BrowserVaultItemKind, id: string, revision?: number): Promise<void> {
    const query = revision !== undefined ? '?revision=' + encodeURIComponent(String(revision)) : '';
    await this.requestVaultEnvelope(
      '/api/browser/vault/items/' + kind + '/' + encodeURIComponent(id) + query,
      'DELETE',
      'VAULT_DELETE_FAILED',
    );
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
    const data = await this.requestVaultEnvelope(path, 'POST', 'VAULT_SAVE_FAILED', JSON.stringify(body));
    if (!data.payload) throw new BrowserVaultApiError('VAULT_SAVE_FAILED', 'VAULT_SAVE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultListAll(): Promise<BrowserVaultListPayload> {
    const data = await this.requestVaultEnvelope('/api/browser/vault', 'GET', 'VAULT_UNAVAILABLE');
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UNAVAILABLE', 'VAULT_UNAVAILABLE');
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
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault',
      'POST',
      'VAULT_CREATE_FAILED',
      JSON.stringify(body),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_CREATE_FAILED', 'VAULT_CREATE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultUpdate(id: string, policy: string): Promise<BrowserVaultLogin> {
    const body: VaultUpdateBody = { policy };
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/' + encodeURIComponent(id),
      'PATCH',
      'VAULT_UPDATE_FAILED',
      JSON.stringify(body),
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_UPDATE_FAILED', 'VAULT_UPDATE_FAILED');
    return normalizeVaultLogin((data.payload as VaultSaveEntryPayload).entry);
  }

  async vaultDelete(id: string): Promise<void> {
    await this.requestVaultEnvelope(
      '/api/browser/vault/' + encodeURIComponent(id),
      'DELETE',
      'VAULT_DELETE_FAILED',
    );
  }

  async vaultAudit(limit: number = 50): Promise<BrowserVaultAuditEntry[]> {
    const data = await this.requestVaultEnvelope(
      '/api/browser/vault/audit?limit=' + limit,
      'GET',
      'VAULT_AUDIT_UNAVAILABLE',
    );
    if (!data.payload) throw new BrowserVaultApiError('VAULT_AUDIT_UNAVAILABLE', 'VAULT_AUDIT_UNAVAILABLE');
    return (data.payload as VaultAuditPayload).entries;
  }

  async dismissTakeover(
    assistanceId: string,
    conversationId: string,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverView | null> {
    const body: TakeoverLifecycleActionBody = clientId ? { conversationId, clientId } : { conversationId };
    const raw = await gatewaySession.request(
      '/api/browser/takeover/' + encodeURIComponent(assistanceId) + '/dismiss',
      'POST',
      JSON.stringify(body),
    );
    const data = JSON.parse(raw) as ManagedApiEnvelope;
    if (data.ok === false || !data.payload) {
      throw new Error(data.error?.message || data.error?.code || 'TAKEOVER_DISMISS_FAILED');
    }
    return (data.payload as TakeoverLifecycleActionPayload).takeover ?? null;
  }

  async completeTakeover(
    assistanceId: string,
    conversationId: string,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverView | undefined> {
    const body: TakeoverLifecycleActionBody = clientId ? { conversationId, clientId } : { conversationId };
    const raw = await gatewaySession.request(
      '/api/browser/takeover/' + encodeURIComponent(assistanceId) + '/complete',
      'POST',
      JSON.stringify(body),
    );
    const data = JSON.parse(raw) as ManagedApiEnvelope;
    if (data.ok === false || !data.payload) {
      throw new Error(data.error?.message || data.error?.code || 'TAKEOVER_COMPLETE_FAILED');
    }
    return (data.payload as TakeoverLifecycleActionPayload).takeover ?? undefined;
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
  private dismissedFocusKey: string = '';
  private snapshotPolling: boolean = false;
  private snapshotSeq: number = 0;
  private extensionSnapshotToken: string = '';
  private inputSeq: number = 0;
  private privacyModeHandler?: (enabled: boolean) => void;
  private privacyModeActive: boolean = false;
  private takeoverPrivacyActive: boolean = false;
  private secureSheetPrivacyOwners: Set<string> = new Set<string>();
  private activeTakeoverSession: boolean = false;
  private activeTakeoverAssistanceId: string = '';
  private takeoverLifecycleListeners: Set<BrowserTakeoverLifecycleListener> = new Set<BrowserTakeoverLifecycleListener>();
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

  setSecureSheetPrivacyMode(enabled: boolean, ownerKey: string = 'default'): void {
    const key = ownerKey || 'default';
    if (enabled) {
      this.secureSheetPrivacyOwners.add(key);
    } else {
      this.secureSheetPrivacyOwners.delete(key);
    }
    this.syncPrivacyMode();
  }

  private applyPrivacyMode(enabled: boolean): void {
    this.takeoverPrivacyActive = enabled;
    this.syncPrivacyMode();
  }

  private syncPrivacyMode(): void {
    const desired = this.takeoverPrivacyActive || this.secureSheetPrivacyOwners.size > 0;
    if (this.privacyModeActive === desired) return;
    this.privacyModeActive = desired;
    if (this.privacyModeHandler) {
      try { this.privacyModeHandler(desired); } catch (_) {}
    }
  }

  addTakeoverLifecycleListener(listener: BrowserTakeoverLifecycleListener): () => void {
    this.takeoverLifecycleListeners.add(listener);
    return (): void => {
      this.takeoverLifecycleListeners.delete(listener);
    };
  }

  private notifyTakeoverLifecycleListeners(
    event: BrowserTakeoverLifecycleEvent,
    conversationId: string,
    assistanceId?: string,
    synced: boolean = false,
    takeover?: XopcBrowserTakeoverView,
  ): void {
    if (!conversationId) return;
    this.takeoverLifecycleListeners.forEach((listener: BrowserTakeoverLifecycleListener): void => {
      try {
        listener(event, conversationId, assistanceId, synced, takeover);
      } catch (_) {}
    });
  }

  private emitTakeoverLifecycle(
    event: BrowserTakeoverLifecycleEvent,
    conversationId: string,
    assistanceId?: string,
  ): void {
    if (!conversationId) return;
    if (assistanceId) {
      const clientId = this.clientId();
      const syncPromise: Promise<XopcBrowserTakeoverView | null | undefined> = event === 'paused'
        ? this.access.dismissTakeover(assistanceId, conversationId, clientId)
        : this.access.completeTakeover(assistanceId, conversationId, clientId);
      void syncPromise.then((syncedTakeover: XopcBrowserTakeoverView | null | undefined): void => {
        this.notifyTakeoverLifecycleListeners(event, conversationId, assistanceId, true, syncedTakeover ?? undefined);
      }).catch((): void => {
        this.notifyTakeoverLifecycleListeners(event, conversationId, assistanceId, true, undefined);
      });
      return;
    }
    this.notifyTakeoverLifecycleListeners(event, conversationId, undefined, false, undefined);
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
        if (next.assistanceId) {
          this.activeTakeoverAssistanceId = next.assistanceId;
        }
        if (next.assistanceStatus === 'open' || next.takeoverPending === true || next.status === 'needs_user' || next.status === 'human') {
          this.activeTakeoverSession = true;
        }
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
      }
      return next;
    } catch (_) {
      return this.statusFor(conversationId);
    }
  }

  async openMini(conversationId: string): Promise<void> {
    await this.openWithMode(conversationId, 'mini');
  }

  async openWatch(conversationId: string, assistanceId?: string): Promise<void> {
    this.clearDismissedForConversation(conversationId);
    await this.openWithMode(conversationId, 'watch', assistanceId);
  }

  private async openWithMode(
    conversationId: string,
    mode: BrowserLiveDisplayMode,
    assistanceId?: string,
  ): Promise<void> {
    if (!conversationId) return;
    this.ensureListeners();
    const switching = this.conversationId !== '' && this.conversationId !== conversationId;
    if (switching) {
      await this.releaseControlIfOwned();
      this.teardownMediaTransport();
      this.activeTakeoverSession = false;
      this.activeTakeoverAssistanceId = '';
    }
    this.conversationId = conversationId;
    this.displayMode = mode;
    if (assistanceId) {
      this.activeTakeoverSession = true;
      this.activeTakeoverAssistanceId = assistanceId;
    }
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.looksResolved = false;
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

  async openTakeoverSession(
    conversationId: string,
    assistanceId: string,
    driver?: string,
    fallbackTarget?: BrowserLiveStatus,
  ): Promise<boolean> {
    if (!conversationId) return false;
    if (driver === 'extension') {
      await this.openWatch(conversationId, assistanceId);
      return this.conversationId === conversationId && this.displayMode !== 'closed';
    }
    let latest = await this.refreshStatus(conversationId);
    if (!latest || !latest.available || latest.status === 'ended') {
      try {
        const recovered = await this.access.recoverAssistance(conversationId, this.clientId(), assistanceId);
        this.updateStatusCache(conversationId, recovered);
        latest = recovered;
      } catch (_) {
        // Non-recoverable or already settled; caller will dismiss and display error.
      }
    }
    if (!latest || !latest.available || latest.status === 'ended') {
      return false;
    }
    if (latest.mode === 'extension') {
      await this.openWatch(conversationId, assistanceId);
      return this.conversationId === conversationId && this.displayMode !== 'closed';
    }
    if (latest.mode === 'managed' && (latest.browserSessionId || fallbackTarget?.browserSessionId)) {
      const target: BrowserLiveStatus = latest.assistanceId
        ? latest
        : {
          available: latest.available,
          mode: latest.mode,
          interactive: latest.interactive,
          webrtcAvailable: latest.webrtcAvailable,
          status: latest.status,
          runId: latest.runId,
          browserSessionId: latest.browserSessionId || fallbackTarget?.browserSessionId || 'default',
          assistanceId: assistanceId || fallbackTarget?.assistanceId,
          assistanceStatus: latest.assistanceStatus,
          assistanceCategory: latest.assistanceCategory,
          approvalPending: latest.approvalPending,
          takeoverPending: latest.takeoverPending,
          stopped: latest.stopped,
          reason: latest.reason,
          url: latest.url,
          title: latest.title,
          vaultOrigin: latest.vaultOrigin,
          viewport: latest.viewport,
          ownControl: latest.ownControl,
          controlOwner: latest.controlOwner,
          controlEpoch: latest.controlEpoch,
          privacyPaused: latest.privacyPaused,
          focus: latest.focus,
        };
      await this.startTakeover(conversationId, target);
      return this.conversationId === conversationId && this.displayMode !== 'closed';
    }
    return false;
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
      await this.openWatch(conversationId, requested.assistanceId);
      if (this.conversationId === conversationId && this.displayMode === 'watch' && !this.privacyPaused) {
        this.activeTakeoverSession = true;
        if (requested.assistanceId) {
          this.activeTakeoverAssistanceId = requested.assistanceId;
        }
        this.pendingTakeover = requested;
        this.resumePendingTakeover();
      }
      return;
    }
    if (this.status?.browserSessionId !== requested.browserSessionId) return;
    this.activeTakeoverSession = true;
    if (requested.assistanceId) {
      this.activeTakeoverAssistanceId = requested.assistanceId;
    }
    this.displayMode = 'takeover';
    this.backgroundPrivacyShield = false;
    this.backgroundResumeConversationId = '';
    this.looksResolved = false;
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
      if (this.conversationId === conversationId && this.displayMode === 'takeover') {
        this.displayMode = 'watch';
      }
      if (this.displayMode !== 'takeover' && !this.backgroundPrivacyShield) {
        this.applyPrivacyMode(false);
      }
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
    const convId = this.conversationId;
    const assistanceId = this.status?.assistanceId || this.pendingTakeover?.assistanceId || this.activeTakeoverAssistanceId || undefined;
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
      this.emitTakeoverLifecycle('paused', convId, assistanceId);
    }
  }

  async completeHandback(): Promise<void> {
    if (!this.conversationId || this.busyAction) return;
    const convId = this.conversationId;
    const assistanceId = this.status?.assistanceId || this.activeTakeoverAssistanceId || undefined;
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
      this.activeTakeoverSession = false;
      this.activeTakeoverAssistanceId = '';
      this.emitTakeoverLifecycle('completed', convId, assistanceId);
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
    const assistanceId = current?.assistanceId
      || (convId === this.conversationId ? this.activeTakeoverAssistanceId : '')
      || undefined;
    this.busyAction = 'handback';
    this.errorMessage = '';
    try {
      if (current?.mode === 'extension') {
        await this.access.handbackExtension(convId);
        await this.refreshStatus(convId);
        this.emitTakeoverLifecycle('completed', convId, assistanceId);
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
        this.activeTakeoverSession = false;
        this.activeTakeoverAssistanceId = '';
      }
      this.emitTakeoverLifecycle('completed', convId, assistanceId);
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
    const wasTakeover = this.displayMode === 'takeover'
      || !!this.pendingTakeover
      || this.activeTakeoverSession
      || Boolean(this.status?.assistanceId)
      || (this.status?.mode === 'extension' && (this.status.status === 'needs_user' || this.status.takeoverPending === true));
    const convId = this.conversationId;
    const assistanceId = this.status?.assistanceId || this.pendingTakeover?.assistanceId || this.activeTakeoverAssistanceId || undefined;
    if (convId) {
      const st = this.status ?? this.conversationStatuses.get(convId);
      this.dismissedSessionKeys.add(this.sessionAutoKey(convId, st));
    }
    this.closeInternal(true);
    if (wasTakeover && convId) {
      this.emitTakeoverLifecycle('paused', convId, assistanceId);
    }
  }

  onAppBackground(): void {
    this.pendingTakeover = undefined;
    this.stopRunPollLoop();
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
    this.secureSheetPrivacyOwners.clear();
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
    this.activeTakeoverSession = false;
    this.activeTakeoverAssistanceId = '';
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
