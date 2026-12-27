import { secureOrigin } from '../common/protocol';
import { XopcProfile } from '../model/gateway';
import { rawHttpRequest } from './transport';

export const DEFAULT_CLOUD_ORIGIN: string = 'https://app.xopc.ai';
export const CLOUD_CLIENT_KIND: string = 'harmony';
export const CLOUD_CONSOLE_BILLING_URL: string = 'https://console.xopc.ai/billing';
export const CLOUD_MOBILE_OAUTH_REDIRECT_URI: string = 'xopc://auth/callback';
export const CLOUD_MICRO_PER_CREDIT: number = 10_000;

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

export interface XopcCloudTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  userId?: string;
  email?: string;
  displayName?: string;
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
  availableCreditMicro?: number;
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
  email: string = '';
  cellState: string = '';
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

  updateBootstrap(bootstrap: XopcCloudBootstrap): void {
    if (bootstrap.email) this.email = bootstrap.email;
    if (bootstrap.cellState) this.cellState = bootstrap.cellState;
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
    this.email = '';
    this.cellState = '';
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
  availableCreditMicro?: string | number;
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
  expiresIn?: number;
  refreshExpiresIn?: number;
  user?: CloudUserPayload;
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
  const requestHeaders: Record<string, string> = {
    'x-xopc-client-kind': CLOUD_CLIENT_KIND,
  };
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (headers[k] !== undefined && headers[k] !== '') requestHeaders[k] = headers[k];
  }
  return rawHttpRequest(origin, path, method, body, requestHeaders);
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
    headers: Record<string, string>,
  ): Promise<XopcCloudHttpResponse> {
    return this.transport(origin, path, method, body, headers);
  }

  async fetchAuthProviders(origin: string = DEFAULT_CLOUD_ORIGIN): Promise<XopcCloudAuthProviders | undefined> {
    try {
      const res = await this.request(
        secureOrigin(origin),
        '/api/cloud/auth/providers',
        'GET',
        undefined,
        { 'x-xopc-client-kind': CLOUD_CLIENT_KIND },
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

  async startSocialSignInUrl(
    provider: string,
    redirectUri: string = CLOUD_MOBILE_OAUTH_REDIRECT_URI,
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<string> {
    const cleanOrigin = secureOrigin(origin);
    const callbackUrl = cleanOrigin.replace(/\/+$/, '') +
      '/api/cloud/mobile/auth/social-callback?clientKind=' + CLOUD_CLIENT_KIND +
      '&redirectUri=' + encodeURIComponent(redirectUri);
    const res = await this.request(
      cleanOrigin,
      '/api/auth/sign-in/social',
      'POST',
      JSON.stringify({ provider: provider.toLowerCase(), callbackURL: callbackUrl }),
      {
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
        'Origin': cleanOrigin,
      },
    );
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 400 || res.status === 404) {
        throw new XopcCloudAuthError(res.status, 'SOCIAL_UNAVAILABLE', 'SOCIAL_UNAVAILABLE');
      }
      throw parseCloudError(res);
    }
    const parsed = JSON.parse(res.body) as Record<string, Object>;
    const url = typeof parsed['url'] === 'string' ? (parsed['url'] as string).trim() : '';
    if (!url) throw new XopcCloudAuthError(502, 'SOCIAL_UNAVAILABLE', 'SOCIAL_UNAVAILABLE');
    return url;
  }

  async completeSocialSignIn(
    provider: string,
    callbackUri: string,
    deviceName: string = 'HarmonyOS',
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<XopcCloudTokens> {
    const cleanOrigin = secureOrigin(origin);
    const query = parseQueryParams(callbackUri);
    const err = query['error_description'] || query['error'];
    if (err) throw new XopcCloudAuthError(400, 'OAUTH_ERROR', err);

    const access = query['accessToken'] || query['access_token'];
    const refresh = query['refreshToken'] || query['refresh_token'];
    if (access && refresh) {
      const now = this.clockMs();
      const expiresIn = Number(query['expiresIn'] || query['expires_in'] || '3600') || 3600;
      const rawRefreshExp = Number(query['refreshExpiresAt'] || query['refresh_expires_at'] || '0');
      const refreshExp = rawRefreshExp > 0
        ? (rawRefreshExp < 100_000_000_000 ? rawRefreshExp * 1000 : rawRefreshExp)
        : now + 30 * 24 * 3600 * 1000;
      return {
        accessToken: access,
        refreshToken: refresh,
        accessTokenExpiresAt: now + expiresIn * 1000,
        refreshTokenExpiresAt: refreshExp,
        email: query['email'] || undefined,
      };
    }

    const sessionToken = query['sessionToken'] || query['session_token'] || query['cookie'];
    if (sessionToken) {
      const cookieHeader = sessionToken.includes('=') ? sessionToken : '__Secure-xopc.session_token=' + sessionToken;
      const res = await this.request(
        cleanOrigin,
        '/api/cloud/mobile/auth/session-token',
        'POST',
        JSON.stringify({
          clientKind: CLOUD_CLIENT_KIND,
          deviceName: deviceName.trim().slice(0, 80) || 'HarmonyOS',
        }),
        {
          'x-xopc-client-kind': CLOUD_CLIENT_KIND,
          'Cookie': cookieHeader,
        },
      );
      if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
      return this.parseTokens(res.body);
    }

    const code = query['code'];
    if (code) {
      const res = await this.request(
        cleanOrigin,
        '/api/cloud/mobile/auth/oauth-exchange',
        'POST',
        JSON.stringify({
          provider: provider.toLowerCase(),
          code,
          clientKind: CLOUD_CLIENT_KIND,
          deviceName: deviceName.trim().slice(0, 80) || 'HarmonyOS',
        }),
        { 'x-xopc-client-kind': CLOUD_CLIENT_KIND },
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
      { 'x-xopc-client-kind': CLOUD_CLIENT_KIND },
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
      { 'x-xopc-client-kind': CLOUD_CLIENT_KIND },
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
      { 'x-xopc-client-kind': CLOUD_CLIENT_KIND },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    return this.parseTokens(res.body, undefined, refreshToken);
  }

  async logout(accessToken: string | undefined, refreshToken: string | undefined, origin: string = DEFAULT_CLOUD_ORIGIN): Promise<void> {
    const headers: Record<string, string> = { 'x-xopc-client-kind': CLOUD_CLIENT_KIND };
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
      },
    );
    if (res.status < 200 || res.status >= 300) throw parseCloudError(res);
    const data = JSON.parse(res.body) as CloudBootstrapPayload;
    const availableCreditMicro = parseCreditMicroValue(data.credits?.availableCreditMicro);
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
    const cellState = data.cell?.state ?? data.cell?.status ?? data.cell?.lifecycle;
    return {
      userId: data.user?.id,
      email: data.user?.email,
      displayName: data.user?.name,
      creditsBalance: balance,
      availableCreditMicro,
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
          'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
        'x-xopc-client-kind': CLOUD_CLIENT_KIND,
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
      : now + (typeof data.refreshExpiresIn === 'number' ? data.refreshExpiresIn : 2592000) * 1000;
    return {
      accessToken: data.accessToken,
      refreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
      userId: data.user?.id,
      email: data.user?.email ?? fallbackEmail,
      displayName: data.user?.name,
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
