import { mergeClientMetadataHeaders, XOPC_CLIENT_KIND } from '../common/appInfo';
import { secureOrigin } from '../common/protocol';
import { XopcProfile } from '../model/gateway';
import { rawHttpRequest } from './transport';

export const DEFAULT_CLOUD_ORIGIN: string = 'https://app.xopc.ai';
export const CLOUD_CLIENT_KIND: string = XOPC_CLIENT_KIND;
export const CLOUD_CONSOLE_BILLING_URL: string = 'https://console.xopc.ai/models/billing';
export const CLOUD_MOBILE_OAUTH_REDIRECT_URI: string = 'xopc://auth/callback';
export const CLOUD_MICRO_PER_CREDIT: number = 10_000;

export interface XopcCloudSocialAuthRequest {
  provider: string;
  authorizeUrl: string;
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  redirectUri: string;
}

export interface XopcCloudAuthProviders {
  emailOtp: boolean;
  passkey: boolean;
  providers: string[];
  accessMode?: string;
}

type CloudOAuthCallbackListener = (uri: string) => void;

class XopcCloudSocialAuthInbox {
  private pendingUri: string = '';
  private listeners: CloudOAuthCallbackListener[] = [];

  deliver(uri: string): void {
    if (!uri) return;
    this.pendingUri = uri;
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](uri);
    }
  }

  consume(): string {
    const uri = this.pendingUri;
    this.pendingUri = '';
    return uri;
  }

  subscribe(listener: CloudOAuthCallbackListener): () => void {
    this.listeners.push(listener);
    if (this.pendingUri) listener(this.pendingUri);
    return (): void => {
      this.listeners = this.listeners.filter((fn: CloudOAuthCallbackListener): boolean => fn !== listener);
    };
  }
}

export const cloudSocialAuthInbox: XopcCloudSocialAuthInbox = new XopcCloudSocialAuthInbox();

export const pairingLinkInbox: XopcCloudSocialAuthInbox = new XopcCloudSocialAuthInbox();

export interface XopcCloudTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  userId?: string;
  email?: string;
  displayName?: string;
  bootstrap?: XopcCloudBootstrap;
}

export interface XopcCloudCompanionProject {
  id: string;
  label: string;
  tier: string;
  gitBranch?: string;
  allowCodingAgent?: boolean;
}

export interface XopcCloudCompanionDevice {
  deviceId: string;
  kind: string;
  displayName: string;
  platform: string;
  paused: boolean;
  screenLocked?: boolean;
  unattendedMode?: string;
  activeToolLabel?: string;
  chromeConnected?: boolean;
  projects: XopcCloudCompanionProject[];
  codingAgents: string[];
}

export interface XopcCloudBootstrap {
  userId?: string;
  email?: string;
  displayName?: string;
  creditsBalance?: number;
  grantedCredits?: number;
  purchasedCredits?: number;
  availableCreditMicro?: number;
  grantedCreditMicro?: number;
  purchasedCreditMicro?: number;
  minWakeCreditMicro?: number;
  cellState?: string;
  cellReady: boolean;
  accessAllowed?: boolean;
  accessStatus?: string;
  waitlistStatus?: string;
  accessReason?: string;
}

export interface XopcCloudHttpResponse {
  status: number;
  body: string;
}

export type XopcCloudHttpTransport = (
  origin: string,
  path: string,
  method: string,
  body: string | undefined,
  headers: Record<string, string>,
) => Promise<XopcCloudHttpResponse>;

export class XopcCloudAuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type XopcCloudRuntimeListener = (status: XopcCloudRuntimeStatus) => void;

export class XopcCloudRuntimeStatus {
  isWaking: boolean = false;
  wakeStartedAtMs: number = 0;
  insufficientCredits: boolean = false;
  inviteRequired: boolean = false;
  accessRevoked: boolean = false;
  waitlistStatus: string = 'none';
  accessReason: string = '';
  creditsBalance: number = -1;
  grantedCredits: number = -1;
  purchasedCredits: number = -1;
  email: string = '';
  displayName: string = '';
  cellState: string = '';
  cellReady: boolean = false;
  private listeners: XopcCloudRuntimeListener[] = [];

  subscribe(listener: XopcCloudRuntimeListener): () => void {
    this.listeners.push(listener);
    listener(this);
    return (): void => {
      this.listeners = this.listeners.filter((fn: XopcCloudRuntimeListener): boolean => fn !== listener);
    };
  }

  private notify(): void {
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](this);
    }
  }

  markWaking(nowMs: number = Date.now()): void {
    this.isWaking = true;
    if (this.wakeStartedAtMs === 0) this.wakeStartedAtMs = nowMs;
    this.notify();
  }

  clearWaking(): void {
    this.isWaking = false;
    this.wakeStartedAtMs = 0;
    this.notify();
  }

  markInsufficientCredits(): void {
    this.isWaking = false;
    this.wakeStartedAtMs = 0;
    this.insufficientCredits = true;
    this.notify();
  }

  clearInsufficientCredits(): void {
    this.insufficientCredits = false;
    this.notify();
  }

  /**
   * Clear transient waking / credit-banner flags when leaving a Cloud workspace for a local
   * computer, while preserving stored Cloud account metadata for the Account screen.
   */
  clearTransientSessionState(): void {
    this.isWaking = false;
    this.wakeStartedAtMs = 0;
    this.insufficientCredits = false;
    this.notify();
  }

  markInviteRequired(revoked: boolean = false, reason: string = ''): void {
    this.isWaking = false;
    this.wakeStartedAtMs = 0;
    this.inviteRequired = true;
    this.accessRevoked = revoked;
    if (reason) this.accessReason = reason;
    this.notify();
  }

  clearInviteRequired(): void {
    this.inviteRequired = false;
    this.accessRevoked = false;
    this.accessReason = '';
    this.notify();
  }

  setIdentity(email: string, displayName: string): void {
    this.email = email.trim();
    this.displayName = displayName.trim();
    this.notify();
  }

  updateBootstrap(bootstrap: XopcCloudBootstrap): void {
    if (bootstrap.email) this.email = bootstrap.email;
    if (bootstrap.displayName) this.displayName = bootstrap.displayName.trim();
    if (bootstrap.cellState) this.cellState = bootstrap.cellState;
    this.cellReady = bootstrap.cellReady === true || bootstrap.cellState === 'running' || bootstrap.cellState === 'online';
    this.inviteRequired = bootstrap.accessAllowed === false;
    this.accessRevoked = bootstrap.accessStatus === 'revoked';
    if (bootstrap.waitlistStatus) this.waitlistStatus = bootstrap.waitlistStatus;
    this.accessReason = bootstrap.accessReason ?? '';
    if (typeof bootstrap.creditsBalance === 'number' && Number.isFinite(bootstrap.creditsBalance)) {
      this.creditsBalance = bootstrap.creditsBalance;
      const hasEnoughCredits = typeof bootstrap.availableCreditMicro === 'number'
        ? bootstrap.availableCreditMicro >= Math.max(1, bootstrap.minWakeCreditMicro ?? 0)
        : bootstrap.creditsBalance > 0;
      if (hasEnoughCredits) this.insufficientCredits = false;
    }
    if (typeof bootstrap.grantedCredits === 'number' && Number.isFinite(bootstrap.grantedCredits)) {
      this.grantedCredits = bootstrap.grantedCredits;
    }
    if (typeof bootstrap.purchasedCredits === 'number' && Number.isFinite(bootstrap.purchasedCredits)) {
      this.purchasedCredits = bootstrap.purchasedCredits;
    }
    this.notify();
  }

  reset(): void {
    this.isWaking = false;
    this.wakeStartedAtMs = 0;
    this.insufficientCredits = false;
    this.inviteRequired = false;
    this.accessRevoked = false;
    this.waitlistStatus = 'none';
    this.accessReason = '';
    this.creditsBalance = -1;
    this.grantedCredits = -1;
    this.purchasedCredits = -1;
    this.email = '';
    this.displayName = '';
    this.cellState = '';
    this.cellReady = false;
    this.notify();
  }
}

export const cloudRuntimeStatus: XopcCloudRuntimeStatus = new XopcCloudRuntimeStatus();

export function isCloudProfile(profile: XopcProfile | undefined): boolean {
  return profile?.kind === 'cloud';
}

export function cloudProfileGatewayId(origin: string = DEFAULT_CLOUD_ORIGIN): string {
  const normalized = secureOrigin(origin).replace(/\/+$/, '').toLowerCase();
  const host = normalized.replace(/^https:\/\//, '').replace(/[^a-z0-9.-]/g, '-');
  return 'cloud-' + host;
}

export function isCloudWakingError(status: number, body: string): boolean {
  if (status !== 503) return false;
  const lower = body.toLowerCase();
  return lower.includes('instance_waking') || lower.includes('cell_quiescing') || lower.includes('cell_waking') || lower.includes('waking');
}

export function isInsufficientCreditsError(status: number, body: string): boolean {
  if (status !== 402) return false;
  const lower = body.toLowerCase();
  return lower.length === 0 || lower.includes('insufficient_credits') || lower.includes('credits');
}

export function isCloudInviteRequiredError(status: number, body: string): boolean {
  if (status !== 403) return false;
  const lower = body.toLowerCase();
  return lower.includes('invite_required') || lower.includes('access_revoked');
}

interface CloudErrorDetails { code?: string; message?: string; }
interface CloudUserPayload { id?: string; email?: string; name?: string; }
interface CloudAccessPayload { allowed?: boolean; status?: string; waitlistStatus?: string; reason?: string; }
interface CloudCreditsPayload {
  balance?: number;
  available?: number;
  granted?: number;
  purchased?: number;
  availableCreditMicro?: string | number;
  grantedCreditMicro?: string | number;
  purchasedCreditMicro?: string | number;
  minWakeCreditMicro?: string | number;
}
interface CloudCellPayload { state?: string; status?: string; lifecycle?: string; ready?: boolean; }

interface CloudErrorBody {
  error?: string | CloudErrorDetails;
  code?: string;
  message?: string;
}

interface CloudTokenPayload {
  accessToken?: string;
  refreshToken?: string;
  accessTokenExpiresAt?: number;
  refreshTokenExpiresAt?: number;
  refreshExpiresAt?: number;
  expiresIn?: number;
  refreshExpiresIn?: number;
  user?: CloudUserPayload;
  bootstrap?: CloudBootstrapPayload;
}

interface CloudBootstrapPayload {
  user?: CloudUserPayload;
  access?: CloudAccessPayload;
  credits?: CloudCreditsPayload;
  creditsBalance?: number;
  cell?: CloudCellPayload;
}

function parseCreditMicroValue(raw: string | number | undefined): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizeEpochMs(raw: number): number {
  return raw > 0 && raw < 100000000000 ? raw * 1000 : raw;
}

function parseCloudError(response: XopcCloudHttpResponse): XopcCloudAuthError {
  let code = '';
  let message = '';
  try {
    const parsed = JSON.parse(response.body) as CloudErrorBody;
    if (parsed.error && typeof parsed.error === 'object') {
      code = parsed.error.code ?? '';
      message = parsed.error.message ?? '';
    } else if (typeof parsed.error === 'string') {
      code = parsed.error;
    }
    if (!code && typeof parsed.code === 'string') code = parsed.code;
    if (!message && typeof parsed.message === 'string') message = parsed.message;
  } catch (_) {
    // Non-JSON error body
  }
  return new XopcCloudAuthError(
    response.status,
    code || 'HTTP_' + response.status,
    message || code || 'Cloud request failed (' + response.status + ')',
  );
}

async function defaultCloudHttp(
  origin: string,
  path: string,
  method: string,
  body: string | undefined,
  headers: Record<string, string>,
): Promise<XopcCloudHttpResponse> {
  return rawHttpRequest(origin, path, method, body, mergeClientMetadataHeaders(headers));
}

export class XopcCloudAuthClient {
  private transport: XopcCloudHttpTransport;
  private clockMs: () => number;

  constructor(
    transport: XopcCloudHttpTransport = defaultCloudHttp,
    clockMs: () => number = (): number => Date.now(),
  ) {
    this.transport = transport;
    this.clockMs = clockMs;
  }

  private request(
    origin: string,
    path: string,
    method: string,
    body: string | undefined,
    headers: Record<string, string> = {},
  ): Promise<XopcCloudHttpResponse> {
    return this.transport(origin, path, method, body, mergeClientMetadataHeaders(headers));
  }

  async fetchAuthProviders(origin: string = DEFAULT_CLOUD_ORIGIN): Promise<XopcCloudAuthProviders | undefined> {
    try {
      const res = await this.request(
        secureOrigin(origin),
        '/api/cloud/auth/providers',
        'GET',
        undefined,
      );
      if (res.status < 200 || res.status >= 300) return undefined;
      const data = JSON.parse(res.body) as Record<string, Object>;
      const rawProviders = Array.isArray(data['providers']) ? (data['providers'] as Object[]) : [];
      const providers: string[] = [];
      for (let i = 0; i < rawProviders.length; i++) {
        const item = String(rawProviders[i] ?? '').trim().toLowerCase();
        if (item) providers.push(item);
      }
      return {
        emailOtp: data['emailOtp'] !== false,
        passkey: data['passkey'] === true,
        providers,
        accessMode: typeof data['accessMode'] === 'string' ? (data['accessMode'] as string) : undefined,
      };
    } catch (_) {
      return undefined;
    }
  }

  /**
   * Builds a browser-initiated OAuth start URL on `xopc-cloud-edge` with PKCE (S256) and CSRF state.
   * The external browser must open this URL directly so Better Auth's `__Secure-xopc.state`
   * cookie is stored in the browser cookie jar rather than discarded by a native HTTP client.
   */
  createSocialSignInRequest(
    provider: string,
    state: string,
    codeVerifier: string,
    redirectUri: string = CLOUD_MOBILE_OAUTH_REDIRECT_URI,
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): XopcCloudSocialAuthRequest {
    const cleanOrigin = secureOrigin(origin).replace(/\/+$/, '');
    const cleanProvider = provider.trim().toLowerCase();
    const challenge = pkceChallengeS256(codeVerifier);
    const authorizeUrl = cleanOrigin +
      '/api/cloud/mobile/auth/social/start?provider=' + encodeURIComponent(cleanProvider) +
      '&clientKind=' + encodeURIComponent(CLOUD_CLIENT_KIND) +
      '&redirectUri=' + encodeURIComponent(redirectUri) +
      '&state=' + encodeURIComponent(state) +
      '&codeChallenge=' + encodeURIComponent(challenge) +
      '&codeChallengeMethod=S256';
    return {
      provider: cleanProvider,
      authorizeUrl,
      state,
      codeVerifier,
      codeChallenge: challenge,
      redirectUri,
    };
  }

  async completeSocialSignIn(
    provider: string,
    callbackUri: string,
    deviceName: string = 'HarmonyOS',
    origin: string = DEFAULT_CLOUD_ORIGIN,
    expectedState?: string,
    codeVerifier?: string,
    redirectUri?: string,
  ): Promise<XopcCloudTokens> {
    const cleanOrigin = secureOrigin(origin);
    const query = parseQueryParams(callbackUri);
    const err = query['error_description'] || query['error'];
    if (err) throw new XopcCloudAuthError(400, 'OAUTH_ERROR', err);

    if (!expectedState || query['state'] !== expectedState) {
      throw new XopcCloudAuthError(400, 'STATE_MISMATCH', 'OAuth state mismatch');
    }

    const code = query['code'];
    if (code) {
      const payload: Record<string, string> = {
        'provider': provider.toLowerCase(),
        'code': code,
        'clientKind': CLOUD_CLIENT_KIND,
        'deviceName': deviceName.trim().slice(0, 80) || 'HarmonyOS',
      };
      if (codeVerifier) payload['codeVerifier'] = codeVerifier;
      if (redirectUri) payload['redirectUri'] = redirectUri;
      const res = await this.request(
        cleanOrigin,
        '/api/cloud/mobile/auth/oauth-exchange',
        'POST',
        JSON.stringify(payload),
      );
      if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
      return this.parseTokens(res.body);
    }

    throw new XopcCloudAuthError(400, 'INVALID_CALLBACK', 'Invalid OAuth callback');
  }

  async sendEmailOtp(email: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail.includes('@') || cleanEmail.length > 254) throw new Error('INVALID_EMAIL');
    const res = await this.request(
      secureOrigin(origin),
      '/api/auth/email-otp/send-verification-otp',
      'POST',
      JSON.stringify({ email: cleanEmail, type: 'sign-in' }),
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
  }

  async signInWithEmailOtp(
    email: string,
    otp: string,
    deviceName: string = 'HarmonyOS',
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<XopcCloudTokens> {
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    if (!cleanEmail.includes('@') || cleanOtp.length < 4 || cleanOtp.length > 12) throw new Error('INVALID_OTP');
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/mobile/auth/email-otp',
      'POST',
      JSON.stringify({
        email: cleanEmail,
        otp: cleanOtp,
        clientKind: CLOUD_CLIENT_KIND,
        deviceName: deviceName.trim().slice(0, 80) || 'HarmonyOS',
      }),
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    return this.parseTokens(res.body, cleanEmail);
  }

  async refresh(refreshToken: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<XopcCloudTokens> {
    if (!refreshToken.trim()) throw new Error('MISSING_REFRESH_TOKEN');
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/mobile/auth/refresh',
      'POST',
      JSON.stringify({ refreshToken }),
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    return this.parseTokens(res.body, undefined, refreshToken);
  }

  async logout(accessToken: string | undefined, refreshToken: string | undefined, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const headers: Record<string, string> = {};
    if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;
    const payload = refreshToken ? JSON.stringify({ refreshToken }) : '{}';
    try {
      await this.request(secureOrigin(origin), '/api/cloud/mobile/auth/logout', 'POST', payload, headers);
    } catch (_) {
      // Best-effort remote revocation
    }
  }

  async bootstrap(accessToken: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<XopcCloudBootstrap> {
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/bootstrap',
      'GET',
      undefined,
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    return this.parseBootstrapPayload(JSON.parse(res.body) as CloudBootstrapPayload);
  }

  private parseBootstrapPayload(data: CloudBootstrapPayload): XopcCloudBootstrap {
    const availableCreditMicro = parseCreditMicroValue(data.credits?.availableCreditMicro);
    const grantedCreditMicro = parseCreditMicroValue(data.credits?.grantedCreditMicro);
    const purchasedCreditMicro = parseCreditMicroValue(data.credits?.purchasedCreditMicro);
    const minWakeCreditMicro = parseCreditMicroValue(data.credits?.minWakeCreditMicro);
    const balance = availableCreditMicro !== undefined
      ? Number((Math.max(0, availableCreditMicro) / CLOUD_MICRO_PER_CREDIT).toFixed(2))
      : typeof data.credits?.balance === 'number'
        ? data.credits.balance
        : typeof data.credits?.available === 'number'
          ? data.credits.available
          : typeof data.creditsBalance === 'number'
            ? data.creditsBalance
            : undefined;
    const grantedCredits = grantedCreditMicro !== undefined
      ? Number((Math.max(0, grantedCreditMicro) / CLOUD_MICRO_PER_CREDIT).toFixed(2))
      : typeof data.credits?.granted === 'number'
        ? data.credits.granted
        : undefined;
    const purchasedCredits = purchasedCreditMicro !== undefined
      ? Number((Math.max(0, purchasedCreditMicro) / CLOUD_MICRO_PER_CREDIT).toFixed(2))
      : typeof data.credits?.purchased === 'number'
        ? data.credits.purchased
        : undefined;
    const cellState = data.cell?.state ?? data.cell?.status ?? data.cell?.lifecycle;
    return {
      userId: data.user?.id,
      email: data.user?.email,
      displayName: data.user?.name,
      creditsBalance: balance,
      grantedCredits,
      purchasedCredits,
      availableCreditMicro,
      grantedCreditMicro,
      purchasedCreditMicro,
      minWakeCreditMicro,
      cellState,
      cellReady: data.cell?.ready === true || cellState === 'running' || cellState === 'online',
      accessAllowed: data.access?.allowed !== false,
      accessStatus: data.access?.status,
      waitlistStatus: data.access?.waitlistStatus,
      accessReason: data.access?.reason,
    };
  }

  async redeemInviteCode(accessToken: string, code: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const cleaned = code.trim();
    if (!cleaned) throw new Error('INVALID_INVITE_CODE');
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/access/redeem',
      'POST',
      JSON.stringify({ code: cleaned }),
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
  }

  async joinWaitlist(accessToken: string, note: string = '', origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const cleanNote = note.trim().slice(0, 500);
    const body = cleanNote ? JSON.stringify({ note: cleanNote }) : '{}';
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/access/waitlist',
      'POST',
      body,
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
  }

  async prewarm(accessToken: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    try {
      await this.request(
        secureOrigin(origin),
        '/api/cloud/prewarm?wait=false',
        'POST',
        '{}',
        {
          'Authorization': 'Bearer ' + accessToken,
        },
      );
    } catch (_) {
      // Best-effort prewarm
    }
  }

  async deleteAccount(accessToken: string, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/account/delete',
      'POST',
      JSON.stringify({ confirm: 'DELETE' }),
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
  }

  async fetchCompanionDevices(
    accessToken: string,
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<XopcCloudCompanionDevice[]> {
    const res = await this.request(
      secureOrigin(origin),
      '/api/cloud/companion/devices',
      'GET',
      undefined,
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    const parsed = JSON.parse(res.body) as Record<string, Object>;
    const rawList = parsed['online'];
    if (!Array.isArray(rawList)) return [];
    const devices: XopcCloudCompanionDevice[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i] as Record<string, Object>;
      if (!item || typeof item['deviceId'] !== 'string') continue;
      const rawProjects = item['projects'];
      const projects: XopcCloudCompanionProject[] = [];
      if (Array.isArray(rawProjects)) {
        for (let j = 0; j < rawProjects.length; j++) {
          const p = rawProjects[j] as Record<string, Object>;
          if (p && typeof p['id'] === 'string' && typeof p['label'] === 'string') {
            projects.push({
              id: p['id'] as string,
              label: p['label'] as string,
              tier: typeof p['tier'] === 'string' ? (p['tier'] as string) : 'read_only',
              gitBranch: typeof p['gitBranch'] === 'string' ? (p['gitBranch'] as string) : undefined,
              allowCodingAgent: p['allowCodingAgent'] === true,
            });
          }
        }
      }
      const rawAgents = item['codingAgents'];
      const codingAgents: string[] = [];
      if (Array.isArray(rawAgents)) {
        for (let k = 0; k < rawAgents.length; k++) {
          if (typeof rawAgents[k] === 'string') codingAgents.push(rawAgents[k] as string);
        }
      }
      devices.push({
        deviceId: item['deviceId'] as string,
        kind: typeof item['kind'] === 'string' ? (item['kind'] as string) : 'desktop',
        displayName: typeof item['displayName'] === 'string' ? (item['displayName'] as string) : 'xopc Desktop',
        platform: typeof item['platform'] === 'string' ? (item['platform'] as string) : 'desktop',
        paused: item['paused'] === true,
        screenLocked: item['screenLocked'] === true,
        unattendedMode: typeof item['unattendedMode'] === 'string' ? (item['unattendedMode'] as string) : undefined,
        activeToolLabel: typeof item['activeToolLabel'] === 'string' ? (item['activeToolLabel'] as string) : undefined,
        chromeConnected: item['chromeConnected'] === true,
        projects,
        codingAgents,
      });
    }
    return devices;
  }

  async setCompanionPaused(
    accessToken: string,
    deviceId: string,
    paused: boolean,
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<void> {
    const res = await this.request(
      secureOrigin(origin),
      `/api/cloud/companion/devices/${encodeURIComponent(deviceId)}/pause`,
      'POST',
      JSON.stringify({ paused }),
      {
        'Authorization': 'Bearer ' + accessToken,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
  }

  private parseTokens(raw: string, fallbackEmail?: string, fallbackRefresh?: string): XopcCloudTokens {
    const now = this.clockMs();
    const data = JSON.parse(raw) as CloudTokenPayload;
    if (!data.accessToken) throw new XopcCloudAuthError(502, 'INVALID_RESPONSE', 'Missing accessToken');
    const refreshToken = data.refreshToken ?? fallbackRefresh ?? '';
    if (!refreshToken) throw new XopcCloudAuthError(502, 'INVALID_RESPONSE', 'Missing refreshToken');
    const accessTokenExpiresAt = typeof data.accessTokenExpiresAt === 'number'
      ? normalizeEpochMs(data.accessTokenExpiresAt)
      : now + (typeof data.expiresIn === 'number' ? data.expiresIn : 3600) * 1000;
    const refreshTokenExpiresAt = typeof data.refreshTokenExpiresAt === 'number'
      ? normalizeEpochMs(data.refreshTokenExpiresAt)
      : typeof data.refreshExpiresAt === 'number'
        ? normalizeEpochMs(data.refreshExpiresAt)
        : now + (typeof data.refreshExpiresIn === 'number' ? data.refreshExpiresIn : 2592000) * 1000;
    return {
      accessToken: data.accessToken,
      refreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
      userId: data.user?.id,
      email: data.user?.email ?? fallbackEmail,
      displayName: data.user?.name,
      bootstrap: data.bootstrap ? this.parseBootstrapPayload(data.bootstrap) : undefined,
    };
  }
}

function parseQueryParams(uri: string): Record<string, string> {
  const out: Record<string, string> = {};
  const qIdx = uri.indexOf('?');
  if (qIdx < 0) return out;
  const hashIdx = uri.indexOf('#', qIdx + 1);
  const queryPart = hashIdx >= 0 ? uri.slice(qIdx + 1, hashIdx) : uri.slice(qIdx + 1);
  const pairs = queryPart.split('&');
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
    const rawVal = eq >= 0 ? pair.slice(eq + 1) : '';
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      if (key) out[key] = val;
    } catch (_) {
      if (rawKey) out[rawKey] = rawVal;
    }
  }
  return out;
}

const SHA256_K: number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const B64URL_CHARS: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encodeBase64UrlBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64URL_CHARS[(triple >>> 18) & 63];
    out += B64URL_CHARS[(triple >>> 12) & 63];
    if (i + 1 < bytes.length) out += B64URL_CHARS[(triple >>> 6) & 63];
    if (i + 2 < bytes.length) out += B64URL_CHARS[triple & 63];
  }
  return out;
}

export function pkceChallengeS256(codeVerifier: string): string {
  const msgLen = codeVerifier.length;
  const totalLen = ((msgLen + 9 + 63) >>> 6) << 6;
  const data = new Uint8Array(totalLen);
  for (let i = 0; i < msgLen; i++) data[i] = codeVerifier.charCodeAt(i) & 0xff;
  data[msgLen] = 0x80;
  const bitLen = msgLen * 8;
  data[totalLen - 4] = (bitLen >>> 24) & 0xff;
  data[totalLen - 3] = (bitLen >>> 16) & 0xff;
  data[totalLen - 2] = (bitLen >>> 8) & 0xff;
  data[totalLen - 1] = bitLen & 0xff;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Int32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = (data[idx] << 24) | (data[idx + 1] << 16) | (data[idx + 2] << 8) | data[idx + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }

  const digest = new Uint8Array(32);
  const hs: number[] = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    digest[i * 4] = (hs[i] >>> 24) & 0xff;
    digest[i * 4 + 1] = (hs[i] >>> 16) & 0xff;
    digest[i * 4 + 2] = (hs[i] >>> 8) & 0xff;
    digest[i * 4 + 3] = hs[i] & 0xff;
  }
  return encodeBase64UrlBytes(digest);
}
