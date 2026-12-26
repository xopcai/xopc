import { randomBytes } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { parseAccept } from 'hono/utils/accept';

import { DEFAULT_SERVER_LOCALE, normalizeServerLocale, type ServerLocale } from '../../../i18n/locale.js';
import {
  approveBuiltinOAuthAuthorization,
  buildBuiltinOAuthAsMetadata,
  exchangeBuiltinOAuthCode,
  getBuiltinOAuthClient,
  getBuiltinOAuthJwks,
  refreshBuiltinOAuthToken,
  registerBuiltinOAuthClient,
  revokeBuiltinOAuthToken,
} from '../../../mcp/oauth-server.js';
import {
  MCP_OAUTH_AS_METADATA_PATH,
  MCP_OAUTH_BASE_PATH,
  MCP_READ_SCOPE,
  MCP_WRITE_SCOPE,
  resolveRemoteMcpMode,
  type RemoteMcpConfig,
} from '../../../mcp/remote-config.js';
import { authenticateBrowserSession } from '../../../storage/sqlite/browser-session-repository.js';
import { resolveClientIpFromRequest } from '../../client-ip.js';
import { readBrowserSessionCookie } from '../../security/browser-session.js';
import { safeEqualSecret } from '../../security/secret-equal.js';
import { isP2pIngress } from '../../security/tunnel-ingress.js';
import type { GatewayService } from '../../service.js';
import { renderMcpOAuthConsentPage, renderMcpOAuthErrorPage, type McpOAuthPageError } from '../lib/mcp-oauth-page.js';

const OAUTH_CSRF_COOKIE = 'xopc_mcp_oauth_csrf';

function createOAuthRateLimiter() {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } => {
    const now = Date.now();
    if (buckets.size > 4096) {
      for (const [k, v] of buckets) {
        if (now >= v.resetAt) buckets.delete(k);
      }
    }
    const bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (bucket.count >= maxRequests) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  };
}

function oauthHostAllowed(c: Context, config: RemoteMcpConfig): boolean {
  if (isP2pIngress(c)) return false;
  const host = c.req.header('Host')?.toLowerCase();
  if (!host) return true;
  try {
    return host === new URL(config.resource).host.toLowerCase();
  } catch {
    return false;
  }
}

function authorizeOriginAllowed(c: Context, config: RemoteMcpConfig): boolean {
  const fetchSite = c.req.header('Sec-Fetch-Site')?.toLowerCase();
  if (fetchSite === 'cross-site') return false;
  const origin = c.req.header('Origin');
  if (!origin) return true;
  try {
    const resourceOrigin = new URL(config.resource).origin;
    const requestOrigin = new URL(c.req.url).origin;
    return origin === resourceOrigin || origin === requestOrigin;
  } catch {
    return false;
  }
}

function issueCsrfCookie(c: Context, resource: string): string {
  const token = randomBytes(24).toString('base64url');
  const secure = resource.startsWith('https://');
  setCookie(c, OAUTH_CSRF_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Strict',
    secure,
    path: MCP_OAUTH_BASE_PATH,
    maxAge: 600,
  });
  return token;
}

function hasValidCsrfToken(c: Context, submittedToken: string | undefined): boolean {
  const cookieToken = getCookie(c, OAUTH_CSRF_COOKIE);
  return Boolean(cookieToken && submittedToken && safeEqualSecret(cookieToken, submittedToken));
}

function hasExplicitOwnerSecret(c: Context, service: GatewayService, providedSecret?: string): boolean {
  const auth = service.getResolvedAuth();
  if (auth.mode === 'none') return false;
  const expected = auth.mode === 'token' ? auth.token : auth.mode === 'password' ? auth.password : undefined;
  if (!expected) return false;
  const candidate = providedSecret?.trim()
    || c.req.header('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  return Boolean(candidate && safeEqualSecret(candidate, expected));
}

function resolveConsentLocale(c: Context, submittedLocale?: string): ServerLocale {
  const requestedLocales = [
    submittedLocale,
    ...(c.req.query('ui_locales')?.trim().split(/\s+/) ?? []),
    c.req.query('locale'),
    ...parseAccept(c.req.header('Accept-Language') ?? '').filter(({ q }) => q > 0).map(({ type }) => type),
  ];
  return requestedLocales.map(normalizeServerLocale).find(locale => locale !== undefined) ?? DEFAULT_SERVER_LOCALE;
}

function sendConsentHtml(c: Context, locale: ServerLocale, html: string, status: 200 | 400 | 401, registeredRedirectUri?: string): Response {
  // Chromium checks the cross-origin OAuth redirect against form-action as well as the POST.
  const formAction = registeredRedirectUri ? `'self' ${new URL(registeredRedirectUri).origin}` : "'none'";
  return c.html(html, status, {
    'Cache-Control': 'no-store',
    'Content-Language': locale === 'zh' ? 'zh-CN' : 'en',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}`,
    'Referrer-Policy': 'no-referrer',
  });
}

function prefersHtml(c: Context): boolean {
  const preferred = parseAccept(c.req.header('Accept') ?? '')
    .find(({ type, q }) => q > 0 && (type === 'text/html' || type === 'application/json'));
  return preferred?.type === 'text/html';
}

function sendAuthorizationError(
  c: Context,
  error: { error: string; error_description?: string },
  page: { locale: ServerLocale; reason: McpOAuthPageError; preferHtml: boolean },
): Response {
  if (!page.preferHtml) return c.json(error, 400);
  return sendConsentHtml(c, page.locale, renderMcpOAuthErrorPage(page.locale, page.reason), 400);
}

function parseRequestedScopes(rawScopes: string): string[] {
  const scopes = rawScopes.split(/\s+/).filter(scope => scope === MCP_READ_SCOPE || scope === MCP_WRITE_SCOPE);
  if (!scopes.includes(MCP_READ_SCOPE)) scopes.unshift(MCP_READ_SCOPE);
  return scopes;
}

function isOwnerAuthenticated(c: Context, service: GatewayService, providedSecret?: string): boolean {
  const auth = service.getResolvedAuth();
  const cookie = readBrowserSessionCookie(c);
  if (cookie && authenticateBrowserSession(cookie, auth)) return true;
  if (auth.mode === 'none') return true;
  const expected = auth.mode === 'token' ? auth.token : auth.mode === 'password' ? auth.password : undefined;
  if (!expected) return false;
  const candidate = providedSecret?.trim()
    || c.req.header('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  return Boolean(candidate && safeEqualSecret(candidate, expected));
}

function parseBasicClientAuth(header: string | undefined): { clientId?: string; clientSecret?: string } {
  if (!header?.toLowerCase().startsWith('basic ')) return {};
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx < 0) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return {};
  }
}

export function registerBuiltinMcpOAuthRoutes(app: Hono, service: GatewayService): void {
  const checkRateLimit = createOAuthRateLimiter();
  const getBuiltinConfig = () => {
    const config = service.currentConfig.gateway?.mcp;
    if (!config || resolveRemoteMcpMode(config) !== 'builtin') return undefined;
    return config;
  };
  const enforceOAuthRateLimit = (c: Context, bucket: string, maxRequests: number, windowMs: number): Response | null => {
    let remoteAddress: string | undefined;
    try {
      remoteAddress = getConnInfo(c).remote.address;
    } catch {
      remoteAddress = undefined;
    }
    const ip = resolveClientIpFromRequest({
      remoteAddress,
      getHeader: (name) => c.req.header(name),
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
    });
    const res = checkRateLimit(`${bucket}:${ip}`, maxRequests, windowMs);
    if (!res.allowed) {
      c.header('Retry-After', String(res.retryAfterSec));
      return c.json({ error: 'too_many_requests', error_description: 'Rate limit exceeded' }, 429);
    }
    return null;
  };

  const applyOAuthCors = (c: Context) => {
    const config = getBuiltinConfig();
    if (!config) return;
    const origin = c.req.header('Origin');
    if (!origin) return;
    const resourceOrigin = new URL(config.resource).origin;
    if (origin === resourceOrigin || config.allowedOrigins?.includes(origin)) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
      c.header('Vary', 'Origin');
    }
  };

  for (const path of [
    MCP_OAUTH_AS_METADATA_PATH,
    `${MCP_OAUTH_BASE_PATH}/jwks`,
    `${MCP_OAUTH_BASE_PATH}/register`,
    `${MCP_OAUTH_BASE_PATH}/token`,
    `${MCP_OAUTH_BASE_PATH}/revoke`,
  ]) {
    app.options(path, c => {
      applyOAuthCors(c);
      return c.body(null, 204);
    });
  }

  app.get(MCP_OAUTH_AS_METADATA_PATH, c => {
    const config = getBuiltinConfig();
    if (!config) return c.json({ error: 'not_found' }, 404);
    applyOAuthCors(c);
    return c.json(buildBuiltinOAuthAsMetadata(config.resource));
  });

  app.get(`${MCP_OAUTH_BASE_PATH}/jwks`, async c => {
    const config = getBuiltinConfig();
    if (!config) return c.json({ error: 'not_found' }, 404);
    applyOAuthCors(c);
    return c.json(await getBuiltinOAuthJwks());
  });

  app.post(`${MCP_OAUTH_BASE_PATH}/register`, async c => {
    const config = getBuiltinConfig();
    if (!config || !oauthHostAllowed(c, config)) return c.json({ error: 'not_found' }, 404);
    applyOAuthCors(c);
    const limited = enforceOAuthRateLimit(c, 'register', 20, 60_000);
    if (limited) return limited;
    const body = await c.req.json().catch(() => null);
    try {
      const { client, clientSecret } = registerBuiltinOAuthClient(body);
      return c.json({
        client_id: client.clientId,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: client.tokenEndpointAuthMethod,
        grant_types: client.grantTypes,
        response_types: client.responseTypes,
        client_id_issued_at: Math.floor(client.createdAt / 1000),
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      }, 201);
    } catch (error) {
      return c.json({
        error: 'invalid_client_metadata',
        error_description: error instanceof Error ? error.message : 'Invalid client registration',
      }, 400);
    }
  });

  app.get(`${MCP_OAUTH_BASE_PATH}/authorize`, c => {
    const config = getBuiltinConfig();
    if (!config || !oauthHostAllowed(c, config)) return c.json({ error: 'not_found' }, 404);
    const locale = resolveConsentLocale(c);
    const preferHtml = prefersHtml(c);
    const clientId = c.req.query('client_id') ?? '';
    const redirectUri = c.req.query('redirect_uri') ?? '';
    const responseType = c.req.query('response_type') ?? '';
    const codeChallenge = c.req.query('code_challenge') ?? '';
    const codeChallengeMethod = c.req.query('code_challenge_method') ?? '';
    const state = c.req.query('state') ?? '';
    const resource = c.req.query('resource') || config.resource;
    const scopes = parseRequestedScopes(c.req.query('scope') ?? '');

    const client = getBuiltinOAuthClient(clientId);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      return sendAuthorizationError(c, { error: 'invalid_request', error_description: 'Unknown client_id or unregistered redirect_uri' }, {
        locale, preferHtml, reason: 'invalidClient',
      });
    }
    if (responseType !== 'code' || codeChallengeMethod !== 'S256' || !codeChallenge) {
      return sendAuthorizationError(c, { error: 'invalid_request', error_description: 'response_type=code and PKCE S256 are required' }, {
        locale, preferHtml, reason: 'invalidProof',
      });
    }
    if (resource !== config.resource) {
      return sendAuthorizationError(c, { error: 'invalid_target', error_description: 'Requested resource does not match Gateway MCP resource' }, {
        locale, preferHtml, reason: 'invalidTarget',
      });
    }
    const csrfToken = issueCsrfCookie(c, resource);
    const projects = service.projects?.list({ limit: 50 }).items.map(p => ({ id: p.id, name: p.name })) ?? [];
    const html = renderMcpOAuthConsentPage({
      locale,
      clientName: client.clientName,
      clientId: client.clientId,
      redirectUri,
      state,
      codeChallenge,
      resource,
      scopes,
      needsOwnerSecret: !isOwnerAuthenticated(c, service),
      projects,
      csrfToken,
    });
    return sendConsentHtml(c, locale, html, 200, redirectUri);
  });

  app.post(`${MCP_OAUTH_BASE_PATH}/authorize`, async c => {
    const config = getBuiltinConfig();
    if (!config || !oauthHostAllowed(c, config)) return c.json({ error: 'not_found' }, 404);
    const limited = enforceOAuthRateLimit(c, 'authorize', 30, 60_000);
    if (limited) return limited;
    if (!authorizeOriginAllowed(c, config)) {
      return c.json({ error: 'invalid_request', error_description: 'Cross-origin authorization submission denied' }, 403);
    }
    const contentType = c.req.header('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    let form: Record<string, string>;
    if (isJson) {
      const json = await c.req.json().catch(() => ({})) as Record<string, unknown>;
      form = Object.fromEntries(Object.entries(json).map(([k, v]) => [k, typeof v === 'string' ? v : '']));
    } else {
      const parsed = await c.req.parseBody();
      form = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : '']));
    }
    const clientId = form.client_id ?? '';
    const redirectUri = form.redirect_uri ?? '';
    const state = form.state ?? '';
    const codeChallenge = form.code_challenge ?? '';
    const resource = form.resource || config.resource;
    const scopes = parseRequestedScopes(form.scope ?? '');
    const decision = form.decision ?? 'approve';
    const locale = resolveConsentLocale(c, form.locale);
    const preferHtml = !isJson && prefersHtml(c);

    const client = getBuiltinOAuthClient(clientId);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      return sendAuthorizationError(c, { error: 'invalid_request', error_description: 'Unknown client_id or redirect_uri' }, {
        locale, preferHtml, reason: 'invalidClient',
      });
    }
    if (resource !== config.resource) {
      return sendAuthorizationError(c, { error: 'invalid_target' }, { locale, preferHtml, reason: 'invalidTarget' });
    }

    const redirect = new URL(redirectUri);
    if (decision === 'deny') {
      redirect.searchParams.set('error', 'access_denied');
      if (state) redirect.searchParams.set('state', state);
      return c.redirect(redirect.href, 302);
    }

    const explicitSecretValid = hasExplicitOwnerSecret(c, service, form.owner_secret);
    if (!explicitSecretValid) {
      const cookieOrNoneAuth = isOwnerAuthenticated(c, service, form.owner_secret);
      if (!cookieOrNoneAuth) {
        const authLimited = enforceOAuthRateLimit(c, 'authorize_fail', 10, 60_000);
        if (authLimited) return authLimited;
        if (isJson) {
          return c.json({ error: 'unauthorized', error_description: 'Owner authentication is required' }, 401);
        }
        const csrfToken = issueCsrfCookie(c, resource);
        const projects = service.projects?.list({ limit: 50 }).items.map(p => ({ id: p.id, name: p.name })) ?? [];
        return sendConsentHtml(c, locale, renderMcpOAuthConsentPage({
          locale,
          clientName: client.clientName,
          clientId: client.clientId,
          redirectUri,
          state,
          codeChallenge,
          resource,
          scopes,
          needsOwnerSecret: true,
          projects,
          csrfToken,
          selectedToolset: form.toolset,
          selectedProjectId: form.project_id,
          invalidOwnerSecret: true,
        }), 401, redirectUri);
      }
      // When relying on browser cookie or auth.mode=none (no explicit owner secret),
      // require the single-origin CSRF token issued by GET /authorize.
      if (!hasValidCsrfToken(c, form.csrf_token)) {
        return sendAuthorizationError(c, {
          error: 'invalid_request',
          error_description: 'Missing or invalid CSRF token',
        }, { locale, preferHtml, reason: 'authorizationFailed' });
      }
    }

    try {
      const { code } = approveBuiltinOAuthAuthorization({
        clientId,
        redirectUri,
        codeChallenge,
        resource,
        scopes,
        toolset: form.toolset || undefined,
        projectIds: form.project_id ? [form.project_id] : undefined,
      });
      redirect.searchParams.set('code', code);
      if (state) redirect.searchParams.set('state', state);
      return c.redirect(redirect.href, 302);
    } catch (error) {
      return sendAuthorizationError(c, {
        error: 'invalid_request',
        error_description: error instanceof Error ? error.message : 'Authorization failed',
      }, { locale, preferHtml, reason: 'authorizationFailed' });
    }
  });

  app.post(`${MCP_OAUTH_BASE_PATH}/token`, async c => {
    const config = getBuiltinConfig();
    if (!config || !oauthHostAllowed(c, config)) return c.json({ error: 'not_found' }, 404);
    applyOAuthCors(c);
    const limited = enforceOAuthRateLimit(c, 'token', 60, 60_000);
    if (limited) return limited;
    const contentType = c.req.header('content-type') ?? '';
    let params: Record<string, string>;
    if (contentType.includes('application/json')) {
      const json = await c.req.json().catch(() => ({})) as Record<string, unknown>;
      params = Object.fromEntries(Object.entries(json).map(([k, v]) => [k, typeof v === 'string' ? v : '']));
    } else {
      const parsed = await c.req.parseBody();
      params = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === 'string' ? v : '']));
    }
    const basic = parseBasicClientAuth(c.req.header('Authorization'));
    const clientId = basic.clientId ?? params.client_id ?? '';
    const clientSecret = basic.clientSecret ?? params.client_secret;
    const grantType = params.grant_type;

    try {
      if (grantType === 'authorization_code') {
        const result = await exchangeBuiltinOAuthCode({
          code: params.code ?? '',
          clientId,
          clientSecret,
          redirectUri: params.redirect_uri ?? '',
          codeVerifier: params.code_verifier ?? '',
          resource: params.resource || undefined,
        });
        return c.json(result);
      }
      if (grantType === 'refresh_token') {
        const result = await refreshBuiltinOAuthToken({
          refreshToken: params.refresh_token ?? '',
          clientId,
          clientSecret,
          resource: params.resource || undefined,
        });
        return c.json(result);
      }
      return c.json({ error: 'unsupported_grant_type' }, 400);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'invalid_grant';
      const status = code === 'invalid_client' ? 401 : 400;
      return c.json({ error: code }, status);
    }
  });

  app.post(`${MCP_OAUTH_BASE_PATH}/revoke`, async c => {
    const config = getBuiltinConfig();
    if (!config || !oauthHostAllowed(c, config)) return c.json({ error: 'not_found' }, 404);
    applyOAuthCors(c);
    const limited = enforceOAuthRateLimit(c, 'revoke', 60, 60_000);
    if (limited) return limited;
    const parsed = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const token = typeof parsed.token === 'string' ? parsed.token : '';
    const basic = parseBasicClientAuth(c.req.header('Authorization'));
    const clientId = basic.clientId ?? (typeof parsed.client_id === 'string' ? parsed.client_id : undefined);
    const clientSecret = basic.clientSecret ?? (typeof parsed.client_secret === 'string' ? parsed.client_secret : undefined);
    try {
      if (token) revokeBuiltinOAuthToken(token, { clientId, clientSecret });
      return c.body(null, 200);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'invalid_client';
      return c.json({ error: code }, 401);
    }
  });
}
