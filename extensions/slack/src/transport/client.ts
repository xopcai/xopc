import { setTimeout as delay } from 'node:timers/promises';

import { LogLevel, WebClient, type FetchFunction } from '@slack/web-api';
import { ProxyAgent } from 'undici';

import type { ChannelConnectionIssue } from '@xopcai/xopc/channels/channel-domain.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { isValidSlackId } from '../state/targets.js';
import type { SlackRuntimeCaches } from '../state/caches.js';

const log = createLogger('SlackClient');

export const SLACK_API_BASE = 'https://slack.com/api/';
export const PERMANENT_AUTH_ERROR_CODES = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'token_expired',
  'account_inactive',
]);
export const PERMANENT_SCOPE_ERROR_CODES = new Set([
  'missing_scope',
  'not_allowed_token_type',
  'invalid_token_type',
]);

export class SlackConnectionRejectedError extends Error {
  constructor(
    readonly issue: Exclude<ChannelConnectionIssue, 'retrying'>,
    message: string,
    readonly slackCode?: string,
  ) {
    super(message);
    this.name = 'SlackConnectionRejectedError';
  }
}

export class SlackApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
    message?: string,
    readonly neededScope?: string,
    readonly status?: number,
  ) {
    super(message ?? `Slack ${method} failed (${code})`);
    this.name = 'SlackApiError';
  }
}

export interface SlackAuthIdentity {
  teamId: string;
  teamName?: string;
  userId: string;
  botId?: string;
  enterpriseId?: string;
  isEnterpriseInstall: boolean;
  scopes: string[];
}

export function formatSlackIdentityKey(identity: Pick<SlackAuthIdentity, 'teamId' | 'userId'>): string {
  return `${identity.teamId}:${identity.userId}`;
}

export function resolveSlackProxyUrl(explicitProxy?: string): string | undefined {
  const candidate =
    explicitProxy?.trim() ||
    process.env.HTTPS_PROXY?.trim() ||
    process.env.https_proxy?.trim() ||
    process.env.ALL_PROXY?.trim() ||
    process.env.all_proxy?.trim();
  if (!candidate) return undefined;
  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (noProxy.some((entry) => entry === '*' || entry === 'slack.com' || entry === '.slack.com')) {
    return undefined;
  }
  return candidate;
}

const proxyAgentCache = new Map<string, ProxyAgent>();

function getProxyAgent(proxyUrl: string): ProxyAgent {
  let agent = proxyAgentCache.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    proxyAgentCache.set(proxyUrl, agent);
  }
  return agent;
}

const MAX_RATE_LIMIT_RETRIES = 3;

function parseRetryAfterMs(response: Response): number {
  const raw = response.headers.get('retry-after');
  const sec = raw ? Number(raw.trim()) : NaN;
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(30_000, Math.ceil(sec * 1000));
  }
  return 1000;
}

export function parseScopesHeader(headerValue: string | null | undefined): string[] {
  if (!headerValue) return [];
  return headerValue
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Fetch wrapper with proxy support, HTTP 429 `Retry-After` retry, and optional `x-oauth-scopes` capture.
 */
export function createSlackFetch(options?: {
  proxyUrl?: string;
  timeoutMs?: number;
  onScopes?: (scopes: string[]) => void;
}): FetchFunction {
  const proxyUrl = resolveSlackProxyUrl(options?.proxyUrl);
  const dispatcher = proxyUrl ? getProxyAgent(proxyUrl) : undefined;
  const defaultTimeout = options?.timeoutMs ?? 30_000;

  return async (
    url: string | URL,
    init?: Parameters<FetchFunction>[1],
  ): Promise<Awaited<ReturnType<FetchFunction>>> => {
    for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(defaultTimeout);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
      const reqInit: RequestInit & { dispatcher?: ProxyAgent } = {
        method: init?.method,
        headers: init?.headers,
        body: init?.body as RequestInit['body'],
        redirect: init?.redirect ?? 'error',
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      };
      const response = await fetch(String(url), reqInit);
      const scopeHeader = response.headers.get('x-oauth-scopes');
      if (scopeHeader && options?.onScopes) {
        options.onScopes(parseScopesHeader(scopeHeader));
      }
      if (response.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const waitMs = parseRetryAfterMs(response);
        await response.body?.cancel().catch(() => undefined);
        log.warn({ url: String(url), waitMs, attempt: attempt + 1 }, `Slack HTTP 429 rate-limited; retrying in ${waitMs}ms`);
        await delay(waitMs, undefined, { signal: init?.signal });
        continue;
      }
      return response as unknown as Awaited<ReturnType<FetchFunction>>;
    }
    throw new Error('Slack HTTP request exhausted rate-limit retries');
  };
}

export interface CreateSlackClientOptions {
  token: string;
  teamId?: string;
  proxyUrl?: string;
  timeoutMs?: number;
  onScopes?: (scopes: string[]) => void;
}

export function createSlackWebClient(options: CreateSlackClientOptions): WebClient {
  return new WebClient(options.token, {
    teamId: options.teamId,
    logLevel: LogLevel.ERROR,
    retryConfig: { retries: 0 }, // We handle explicit 429 retries in createSlackFetch without replaying ambiguous timeouts
    rejectRateLimitedCalls: true,
    timeout: options.timeoutMs ?? 30_000,
    fetch: createSlackFetch({
      proxyUrl: options.proxyUrl,
      timeoutMs: options.timeoutMs ?? 30_000,
      onScopes: options.onScopes,
    }),
  });
}

function classifySlackFailure(method: string, code: string, neededScope?: string): never {
  const safeCode = /^[a-z0-9_]+$/i.test(code) ? code : 'invalid_response';
  const msg = `Slack ${method} failed (${safeCode}${neededScope ? `: needs ${neededScope}` : ''})`;
  if (PERMANENT_AUTH_ERROR_CODES.has(safeCode)) {
    throw new SlackConnectionRejectedError('credentials_rejected', msg, safeCode);
  }
  if (PERMANENT_SCOPE_ERROR_CODES.has(safeCode)) {
    throw new SlackConnectionRejectedError('connection_rejected', msg, safeCode);
  }
  throw new SlackApiError(method, safeCode, msg, neededScope);
}

/**
 * Direct JSON Web API call with HTTP 429 `Retry-After` retry, strict error classification,
 * and automatic `x-oauth-scopes` capture.
 */
export async function slackJsonCall(
  method: string,
  token: string,
  body: Record<string, unknown>,
  options?: {
    signal?: AbortSignal;
    proxyUrl?: string;
    timeoutMs?: number;
    onScopes?: (scopes: string[]) => void;
  },
): Promise<Record<string, unknown>> {
  const fetcher = createSlackFetch({
    proxyUrl: options?.proxyUrl,
    timeoutMs: options?.timeoutMs ?? 20_000,
    onScopes: options?.onScopes,
  });
  const response = await fetcher(`${SLACK_API_BASE}${method}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: options?.signal,
  });
  if (!response.ok) {
    if (response.status === 401) {
      throw new SlackConnectionRejectedError('credentials_rejected', `Slack ${method} returned HTTP 401`);
    }
    if (response.status === 403) {
      throw new SlackConnectionRejectedError('connection_rejected', `Slack ${method} returned HTTP 403`);
    }
    throw new SlackApiError(method, `http_${response.status}`, `Slack ${method} failed (HTTP ${response.status})`, undefined, response.status);
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (data?.ok !== true) {
    const code = typeof data?.error === 'string' ? data.error : 'invalid_response';
    const needed = typeof data?.needed === 'string' ? data.needed : undefined;
    classifySlackFailure(method, code, needed);
  }
  return data;
}

/**
 * Form-urlencoded Web API call (required by Slack methods like `files.getUploadURLExternal`).
 */
export async function slackFormCall(
  method: string,
  token: string,
  params: Record<string, string>,
  options?: {
    signal?: AbortSignal;
    proxyUrl?: string;
    timeoutMs?: number;
  },
): Promise<Record<string, unknown>> {
  const fetcher = createSlackFetch({
    proxyUrl: options?.proxyUrl,
    timeoutMs: options?.timeoutMs ?? 20_000,
  });
  const response = await fetcher(`${SLACK_API_BASE}${method}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
    redirect: 'error',
    signal: options?.signal,
  });
  if (!response.ok) {
    if (response.status === 401) {
      throw new SlackConnectionRejectedError('credentials_rejected', `Slack ${method} returned HTTP 401`);
    }
    throw new SlackApiError(method, `http_${response.status}`, `Slack ${method} failed (HTTP ${response.status})`, undefined, response.status);
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (data?.ok !== true) {
    const code = typeof data?.error === 'string' ? data.error : 'invalid_response';
    const needed = typeof data?.needed === 'string' ? data.needed : undefined;
    classifySlackFailure(method, code, needed);
  }
  return data;
}

export function isValidBotTokenFormat(token: string): boolean {
  return /^(?:xoxe\.)?xoxb-\S+$/.test(token.trim());
}

export function isValidUserTokenFormat(token: string): boolean {
  return /^(?:xoxe\.)?xoxp-\S+$/.test(token.trim());
}

export function isValidAppTokenFormat(token: string): boolean {
  return /^(?:xoxe\.)?xapp-\S+$/.test(token.trim());
}

export async function authenticateSlackToken(
  token: string,
  options?: {
    postAs?: 'bot' | 'user';
    signal?: AbortSignal;
    proxyUrl?: string;
  },
): Promise<SlackAuthIdentity> {
  const postAs = options?.postAs ?? 'bot';
  if (postAs === 'bot' && !isValidBotTokenFormat(token)) {
    throw new SlackConnectionRejectedError('credentials_rejected', 'A Slack Bot Token (xoxb-) is required');
  }
  if (postAs === 'user' && !isValidUserTokenFormat(token)) {
    throw new SlackConnectionRejectedError('credentials_rejected', 'A Slack User Token (xoxp-) is required');
  }

  let scopes: string[] = [];
  const response = await slackJsonCall('auth.test', token, {}, {
    signal: options?.signal,
    proxyUrl: options?.proxyUrl,
    onScopes: (s) => {
      scopes = s;
    },
  });

  const teamId = typeof response.team_id === 'string' ? response.team_id.trim() : '';
  const userId = typeof response.user_id === 'string' ? response.user_id.trim() : '';
  const botId = typeof response.bot_id === 'string' ? response.bot_id.trim() : undefined;
  const enterpriseId = typeof response.enterprise_id === 'string' ? response.enterprise_id.trim() : undefined;
  const isEnterpriseInstall = response.is_enterprise_install === true;
  const teamName = typeof response.team === 'string' ? response.team.trim() : undefined;

  if (!isValidSlackId(teamId) || !isValidSlackId(userId)) {
    throw new Error('Slack did not identify a valid workspace identity');
  }
  if (postAs === 'bot' && (!botId || !isValidSlackId(botId))) {
    throw new Error('Slack did not identify a workspace bot');
  }

  return {
    teamId,
    teamName,
    userId,
    botId,
    enterpriseId,
    isEnterpriseInstall,
    scopes,
  };
}

export async function openSlackSocketUrl(
  appToken: string,
  options?: { signal?: AbortSignal; proxyUrl?: string },
): Promise<string> {
  if (!isValidAppTokenFormat(appToken)) {
    throw new SlackConnectionRejectedError('credentials_rejected', 'A Slack App Token (xapp-) is required');
  }
  const result = await slackJsonCall('apps.connections.open', appToken, {}, options);
  const rawUrl = typeof result.url === 'string' ? result.url.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Slack returned an invalid Socket Mode URL');
  }
  if (
    parsed.protocol !== 'wss:' ||
    !parsed.hostname.endsWith('.slack.com') ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error('Slack returned an invalid Socket Mode URL');
  }
  return parsed.href;
}

/**
 * Extract the Slack App ID embedded in an `xapp-<ver>-<APP_ID>-...` token when present.
 */
export function extractAppIdFromAppToken(appToken: string | undefined): string | undefined {
  if (!appToken) return undefined;
  const match = /^(?:xoxe\.)?xapp-\d+-([A-Z][A-Z0-9]+)-/i.exec(appToken.trim());
  return match?.[1]?.toUpperCase();
}

/**
 * Resolve a Slack user ID (`U...`/`W...`) to a DM channel ID (`D...`) using `conversations.open`, with caching.
 */
export async function resolveSlackDmChannelId(params: {
  token: string;
  userId: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches?: SlackRuntimeCaches;
}): Promise<string> {
  if (params.userId.startsWith('D')) return params.userId;
  const cacheKey = `${params.accountId}:${params.teamId ?? '_'}:${params.userId}`;
  const cached = params.caches?.dmChannelByUser.get(cacheKey);
  if (cached) return cached;

  const res = await slackJsonCall(
    'conversations.open',
    params.token,
    { users: params.userId },
    { proxyUrl: params.proxyUrl },
  );
  const channel = res.channel as Record<string, unknown> | undefined;
  const channelId = typeof channel?.id === 'string' ? channel.id.trim() : '';
  if (!isValidSlackId(channelId)) {
    throw new Error(`Slack conversations.open did not return a DM channel for ${params.userId}`);
  }
  params.caches?.dmChannelByUser.set(cacheKey, channelId);
  return channelId;
}

export function formatSlackError(err: unknown): string {
  if (err instanceof SlackApiError) return err.message;
  if (err instanceof SlackConnectionRejectedError) return err.message;
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const data = rec.data as Record<string, unknown> | undefined;
    if (typeof data?.error === 'string') {
      const needed = typeof data.needed === 'string' ? ` (needs ${data.needed})` : '';
      return `Slack API error: ${data.error}${needed}`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}
