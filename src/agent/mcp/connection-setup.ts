import { resolveMcpSetupConfig } from './effective-server.js';
import { hasMcpAuthorizationHeader } from './authentication.js';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { Agent, fetch as undiciFetch, ProxyAgent, type Dispatcher } from 'undici';

import type { Config } from '../../config/schema.js';
import { isManagedConnectorServer } from '../../connectors/materialize.js';
import { resolveGatewayHttpProxySettings, resolveProxyUrlForTarget, type ResolvedHttpProxySettings } from '../../infra/http-proxy-env.js';
import { createLogger } from '../../utils/logger.js';
import { classifyMcpConnectionError, type McpConnectionErrorCode } from './connection-errors.js';
import { prepareNativeMcpConfig } from './native-mcp.js';
import { discoverMcpTools, McpAuthenticationRequiredError, signInNativeMcp, type McpSessionOptions } from './tool-catalog.js';
import type { McpObservation } from './transport.js';
import { isPrivateMcpIp, isPrivateMcpTarget, isPublicMcpIp, isPublicMcpTarget } from './network-policy.js';

const log = createLogger('McpConnectionSetup');
const MAX_METADATA_REDIRECTS = 3;
export type McpMetadataState = 'valid' | 'absent' | 'unreachable' | 'invalid' | 'not_checked';
export type McpRecovery = { kind: 'choose_auth' | 'enter_secret' | 'authorize' | 'verify_documented_endpoint' | 'report_blocker' | 'wait'; retryAt?: number; reason?: string };
export type McpConnectionProbe = {
  state: 'connected' | 'oauth_required' | 'token_required' | 'auth_unknown' | 'error';
  toolCount?: number; error?: string; errorCode?: McpConnectionErrorCode;
  auth?: { method: 'oauth' | 'unknown' | 'credential'; metadata: McpMetadataState; credential: 'missing' | 'present' | 'rejected' | 'unknown' };
  observation?: Omit<McpObservation, 'challenge'>; recovery?: McpRecovery;
};
function httpUrl(value: string): URL {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS MCP address without embedded credentials.');
  return url;
}
function isSafeMetadataTarget(url: URL, endpoint: URL, publicOnly: boolean, privateNetwork: boolean): boolean {
  if (url.hash) return false;
  const local = endpoint.origin === url.origin && !publicOnly;
  const privateOrigin = local && privateNetwork;
  if (privateOrigin) return isPrivateMcpTarget(url);
  if (local) return true;
  return url.protocol === 'https:' && isPublicMcpTarget(url);
}
function createMetadataDispatcher(url: URL, endpoint: URL, publicOnly: boolean, privateNetwork: boolean, proxySettings?: ResolvedHttpProxySettings): Dispatcher {
  const local = endpoint.origin === url.origin && !publicOnly;
  const privateOrigin = local && privateNetwork;
  const proxyUrl = !privateOrigin ? resolveProxyUrlForTarget(url, proxySettings) : undefined;
  if (proxyUrl) return new ProxyAgent(proxyUrl);
  return new Agent({ connect: { lookup(host, options, callback) {
    lookup(host, { all: true }, (error, addresses) => {
      if (error) { callback(error, '', 4); return; }
      const allowed = privateOrigin ? isPrivateMcpIp : isPublicMcpIp;
      if ((!local || privateOrigin) && addresses.some(address => !allowed(address.address))) {
        callback(new Error('Authorization metadata resolved outside its approved network'), '', 4); return;
      }
      if (options.all) callback(null, addresses); else if (addresses[0]) callback(null, addresses[0].address, addresses[0].family); else callback(new Error('No metadata address'), '', 4);
    });
  } } });
}
async function metadata(url: URL, endpoint: URL, signal?: AbortSignal, publicOnly = false, privateNetwork = false, proxySettings?: ResolvedHttpProxySettings): Promise<{ state: McpMetadataState; data?: Record<string, unknown>; retryAt?: number }> {
  const { retryAfter } = await import('./transport.js');
  let current = url;
  for (let redirects = 0; redirects <= MAX_METADATA_REDIRECTS; redirects++) {
    if (!isSafeMetadataTarget(current, endpoint, publicOnly, privateNetwork)) return { state: 'invalid' };
    signal?.throwIfAborted();
    const dispatcher = createMetadataDispatcher(current, endpoint, publicOnly, privateNetwork, proxySettings);
    try {
      const response = await undiciFetch(current, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        dispatcher,
      } as Parameters<typeof undiciFetch>[1]) as unknown as Response;
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location || redirects >= MAX_METADATA_REDIRECTS) {
          log.warn({ host: current.host, path: current.pathname, status: response.status, redirects, phase: 'oauth_metadata_redirect' }, 'MCP OAuth metadata redirect rejected');
          return { state: 'invalid' };
        }
        try {
          current = httpUrl(new URL(location, current).href);
        } catch {
          log.warn({ host: current.host, path: current.pathname, status: response.status, phase: 'oauth_metadata_redirect' }, 'MCP OAuth metadata redirect target invalid');
          return { state: 'invalid' };
        }
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); return { retryAt: response.status === 429 || response.status === 503 ? retryAfter(response.headers.get('Retry-After')) ?? Date.now() + 2000 : undefined, state: response.status === 404 || response.status === 410 ? 'absent' : response.status >= 500 || response.status === 429 ? 'unreachable' : 'invalid' }; }
      const reader = response.body?.getReader(); if (!reader) return { state: 'invalid' };
      const decoder = new TextDecoder(); let text = '', bytes = 0;
      try {
        for (;;) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength;
          if (bytes > 100_000) return { state: 'invalid' }; text += decoder.decode(chunk.value, { stream: true }); }
        text += decoder.decode();
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const data = JSON.parse(text);
      return data && typeof data === 'object' && !Array.isArray(data) ? { state: 'valid', data } : { state: 'invalid' };
    } catch (error) {
      signal?.throwIfAborted();
      const errorMessage = error instanceof Error ? error.message : String(error);
      log.warn({ err: error instanceof Error ? error : undefined, errorMessage, host: current.host, path: current.pathname, phase: 'oauth_metadata_fetch' }, `MCP OAuth metadata request failed: ${errorMessage}`);
      return { state: error instanceof SyntaxError ? 'invalid' : 'unreachable' };
    } finally { await dispatcher.close(); }
  }
  return { state: 'invalid' };
}
async function authentication(config: Config, workspace: string, serverId: string, failure: McpObservation | undefined, options?: McpSessionOptions): Promise<{ method: 'oauth' | 'unknown'; metadata: McpMetadataState; retryAt?: number }> {
  const loaded = await prepareNativeMcpConfig(config, workspace);
  const entry = loaded.servers.find(s => s.name === serverId);
  if (!entry || !('url' in entry.config)) return { method: 'unknown' as const, metadata: 'not_checked' as McpMetadataState };
  const { buildAuthorizationServerDiscoveryUrls, parseWwwAuthenticate, selectResource } = await import('@earendil-works/pi-mcp/oauth');
  options?.signal?.throwIfAborted();
  const url = httpUrl(entry.config.url);
  const publicOnly = config.mcp?.servers?.[serverId]?.xopcPublicOnly === true;
  const privateNetwork = config.mcp?.servers?.[serverId]?.xopcPrivateNetwork === true;
  const proxySettings = resolveGatewayHttpProxySettings(config.gateway?.outboundProxy);
  const allowedIssuer = (value: unknown) => {
    try { if (typeof value !== 'string') return false; const issuer = httpUrl(value);
      return !issuer.hash && (issuer.protocol === 'https:' && isPublicMcpTarget(issuer) ||
        !publicOnly && issuer.origin === url.origin && (privateNetwork
          ? issuer.protocol === 'https:' && isPrivateMcpTarget(issuer)
          : ['localhost', '127.0.0.1', '[::1]'].includes(issuer.hostname)));
    } catch { return false; }
  };
  const challenge = failure?.challenge;
  const { resourceMetadataUrl } = parseWwwAuthenticate(challenge ?? null);
  const suffix = url.pathname.replace(/\/$/, '');
  const candidates = resourceMetadataUrl ? [resourceMetadataUrl] : [
    new URL(`/.well-known/oauth-protected-resource${suffix}`, url),
    new URL('/.well-known/oauth-protected-resource', url),
  ];
  let state: McpMetadataState = 'absent';
  const unknown = (metadata: McpMetadataState, retryAt?: number) => ({ method: 'unknown' as const, metadata, retryAt });
  const read = async (target: URL) => {
    options?.signal?.throwIfAborted();
    options?.diagnostics?.beforeRequest?.({ method: 'GET', stage: 'authorization_metadata' });
    return metadata(target, url, options?.signal, publicOnly, privateNetwork, proxySettings);
  };
  let issuer: string | undefined;
  for (const candidate of new Map(candidates.map(c => [c.href, c])).values()) {
    const privateResource = privateNetwork && candidate.origin === url.origin && !candidate.username && !candidate.password &&
      !candidate.hash && isPrivateMcpTarget(candidate);
    if (!privateResource && !allowedIssuer(candidate.href)) { state = 'invalid'; continue; }
    const result = await read(candidate);
    if (result.retryAt) return unknown(result.state, result.retryAt);
    if (result.state !== 'absent') state = result.state;
    if (!result.data) continue;
    const { resource, authorization_servers: servers } = result.data;
    const advertisedIssuer = Array.isArray(servers) ? servers[0] : undefined;
    if (typeof resource === 'string' && typeof advertisedIssuer === 'string' && allowedIssuer(advertisedIssuer)) {
      try {
        selectResource(url, { resource });
        issuer = advertisedIssuer; break;
      } catch { /* Metadata describes a different resource. */ }
    }
    state = 'invalid';
  }
  // Only use legacy origin discovery when the server has not advertised resource metadata and did not advertise a non-Bearer scheme.
  const challengeAllowsLegacyOAuth = !challenge?.trim() || /^\s*Bearer(?:\s|$)/i.test(challenge);
  if (!issuer && failure?.status === 401 && !resourceMetadataUrl && state === 'absent' && challengeAllowsLegacyOAuth && allowedIssuer(url.origin)) issuer = url.origin;
  if (!issuer) return unknown(resourceMetadataUrl && state === 'absent' ? 'invalid' : state);
  const fromResource = state === 'valid';
  state = 'absent';
  for (const { url: target } of buildAuthorizationServerDiscoveryUrls(issuer)) {
    const result = await read(target);
    if (result.retryAt) return unknown(result.state, result.retryAt);
    if (result.state !== 'absent') state = result.state;
    const data = result.data;
    if (data && typeof data.issuer === 'string' && data.issuer.replace(/\/$/, '') === issuer.replace(/\/$/, '')
      && allowedIssuer(data.authorization_endpoint) && allowedIssuer(data.token_endpoint)
      && (!Array.isArray(data.code_challenge_methods_supported) || data.code_challenge_methods_supported.includes('S256'))) {
      return { method: 'oauth' as const, metadata: 'valid' as McpMetadataState };
    }
    if (data) {
      state = 'invalid';
      // An explicit issuer mismatch or invalid OAuth document stops discovery; non-OAuth 200 JSON falls through to OIDC candidates.
      if (typeof data.issuer === 'string') return unknown('invalid');
    }
  }
  return unknown(fromResource && state === 'absent' ? 'invalid' : state);
}

export async function probeMcpConnection(
  config: Config,
  workspace: string,
  serverId: string,
  options?: McpSessionOptions & { onToolsDiscovered?: (tools: Awaited<ReturnType<typeof discoverMcpTools>>) => void },
): Promise<McpConnectionProbe> {
  config = resolveMcpSetupConfig(config, serverId);
  const observations: McpObservation[] = []; let cooldown = 0, requests = 0;
  try {
    const tools = await discoverMcpTools(config, workspace, serverId, { ...options, diagnostics: {
      ...options?.diagnostics, probe: true,
      beforeRequest: request => { options?.signal?.throwIfAborted(); if (Date.now() < cooldown || requests >= 16) throw new Error('MCP probe request budget or cooldown reached'); options?.diagnostics?.beforeRequest?.(request); requests++; },
      observe: value => { observations.push(value); if (value.status === 429 || value.status === 503) cooldown = value.retryAt ?? Date.now() + 2000; options?.diagnostics?.observe?.(value); },
    } });
    options?.onToolsDiscovered?.(tools);
    return { state: 'connected', toolCount: tools.length };
  } catch (error) {
    const server = config.mcp?.servers?.[serverId];
    const failed = observations.filter(o => o.status >= 400 && !(o.method === 'GET' && o.status === 405 && server?.type !== 'sse')).at(-1);
    const last = failed ?? observations.at(-1);
    const observation = last ? (({ challenge: _challenge, ...safe }) => safe)(last) : undefined;
    const category = failed ? classifyMcpConnectionError(`HTTP ${failed.status}`) : classifyMcpConnectionError(error);
    const hasCredentials = Boolean(server?.auth || hasMcpAuthorizationHeader(server?.headers)
      || (!server?.oauth && Object.values(server?.headers ?? {}).some(value => typeof value === 'object')));
    const denied = error instanceof McpAuthenticationRequiredError || category === 'access_denied';
    if (server?.url && denied) {
      if (hasCredentials) {
        const rejected = failed?.status === 401 || /\b401\b|invalid_token|unauthorized/i.test(String(error)) || /invalid_token/i.test(failed?.challenge ?? '');
        return { state: rejected ? 'token_required' : 'error', errorCode: rejected ? undefined : 'access_denied', observation,
          auth: { method: 'credential', metadata: 'not_checked', credential: rejected ? 'rejected' : 'unknown' }, recovery: { kind: 'enter_secret', reason: rejected ? 'credential_rejected' : 'credential_or_permission_refused' } };
      }
      try {
        const auth = await authentication(config, workspace, serverId, failed, options);
        if (auth.method !== 'oauth') {
          log.info({ serverId, metadata: auth.metadata, status: failed?.status, phase: 'oauth_discovery' }, `MCP authentication undetermined: metadata ${auth.metadata}`);
        }
        return { state: auth.method === 'oauth' ? 'oauth_required' : 'auth_unknown', auth: { method: auth.method, metadata: auth.metadata, credential: 'missing' }, observation,
          recovery: { kind: auth.retryAt ? 'wait' : auth.method === 'oauth' ? 'authorize' : 'choose_auth', ...(auth.retryAt ? { retryAt: auth.retryAt } : {}), reason: auth.metadata } };
      } catch (authError) {
        options?.signal?.throwIfAborted();
        const errorMessage = authError instanceof Error ? authError.message : String(authError);
        log.warn({ err: authError instanceof Error ? authError : undefined, errorMessage, serverId, phase: 'oauth_discovery' }, `MCP authentication discovery failed: ${errorMessage}`);
        return { state: 'auth_unknown', auth: { method: 'unknown', metadata: 'unreachable', credential: 'missing' }, observation, recovery: { kind: 'choose_auth', reason: 'metadata_unreachable' } };
      }
    }
    if (category === 'rate_limited' || failed?.status === 503) return { state: 'error', errorCode: category === 'rate_limited' ? category : 'network', observation, recovery: { kind: 'wait', retryAt: cooldown || Date.now() + 2000 } };
    const errorCode = /html/i.test(observation?.contentType ?? '') ? 'invalid_response' : category;
    log.warn({ serverId, errorCode }, `MCP connection check failed: ${errorCode}`);
    return { state: 'error', errorCode, observation, recovery: { kind: ['not_found', 'invalid_response'].includes(errorCode) ? 'verify_documented_endpoint' : 'report_blocker', reason: errorCode } };
  }
}

export type McpAuthorization = {
  id: string;
  serverId: string;
  state: 'starting' | 'authorizing' | 'connected' | 'error' | 'cancelled';
  authorizationUrl?: string;
  acceptsRedirect?: boolean;
  toolCount?: number;
  error?: string;
  errorCode?: 'client_registration_failed';
};
type Attempt = {
  scope: string;
  owner: string;
  fingerprint: string;
  controller: AbortController;
  result: McpAuthorization;
  redirect?: (url: string | undefined) => void;
  dispose?: () => void;
};
const attempts = new Map<string, Attempt>();
function fingerprint(config: Config, serverId: string): string {
  config = resolveMcpSetupConfig(config, serverId);
  const server = config.mcp?.servers?.[serverId];
  return createHash('sha256').update(JSON.stringify(server ? { ...server, xopcConnector: undefined } : null)).digest('hex');
}
function finish(attempt: Attempt): void {
  attempt.dispose?.();
  attempt.dispose = undefined;
  attempt.redirect?.(undefined);
  attempt.redirect = undefined;
  attempt.result.acceptsRedirect = false;
}
function cancel(attempt: Attempt): void {
  if (attempt.result.state === 'starting' || attempt.result.state === 'authorizing') {
    attempt.result.state = 'cancelled';
    attempt.controller.abort();
    finish(attempt);
  }
}

/** A UI bridge to native pi's login command; no host-owned OAuth client or token store. */
export function startMcpAuthorization(config: Config, workspace: string, serverId: string, owner: string, options?: McpSessionOptions & { authorizationScope?: string }): McpAuthorization {
  config = resolveMcpSetupConfig(config, serverId);
  const server = config.mcp?.servers?.[serverId];
  if (!server?.url || server.enabled === false || (isManagedConnectorServer(server) && server.xopcConnector.enabled === false)) throw new Error('An enabled HTTP MCP server is required.');
  if (typeof server.url === 'string') httpUrl(server.url);
  if (server.auth || hasMcpAuthorizationHeader(server.headers)) {
    throw new Error('This server uses configured credentials. Remove Authorization before using OAuth.');
  }
  const scope = options?.authorizationScope ?? serverId;
  for (const attempt of attempts.values()) if (attempt.owner === owner && attempt.scope === scope) cancel(attempt);
  if (attempts.size >= 100) throw new Error('Too many pending sign-ins. Try again later.');
  const attempt: Attempt = { owner, scope, fingerprint: fingerprint(config, serverId), controller: new AbortController(),
    result: { id: randomUUID(), serverId, state: 'starting' } };
  attempts.set(attempt.result.id, attempt);
  const expiry = setTimeout(() => cancel(attempt), 180_000);
  expiry.unref();
  const retention = setTimeout(() => { cancel(attempt); attempts.delete(attempt.result.id); }, 10 * 60_000);
  retention.unref();
  void signInNativeMcp(structuredClone(config), workspace, serverId, {
    signal: attempt.controller.signal,
    onAuthorizationUrl(url) {
      const parsed = httpUrl(url);
      if (attempt.controller.signal.aborted) return;
      attempt.result.authorizationUrl = parsed.href;
      attempt.result.state = 'authorizing';
    },
    requestRedirectUrl(signal) {
      if (signal?.aborted || attempt.controller.signal.aborted) return Promise.resolve(undefined);
      attempt.result.acceptsRedirect = true;
      return new Promise(resolve => {
        const stop = () => resolve(undefined);
        signal?.addEventListener('abort', stop, { once: true });
        attempt.redirect = resolve;
        attempt.dispose = () => signal?.removeEventListener('abort', stop);
      });
    },
  }, options).then(tools => {
    if (!attempt.controller.signal.aborted) {
      attempt.result.state = 'connected';
      attempt.result.toolCount = tools.length;
      delete attempt.result.authorizationUrl;
    }
  }).catch(error => {
    if (!attempt.controller.signal.aborted) {
      attempt.result.state = 'error';
      attempt.result.error = error instanceof Error ? error.message : String(error);
      if (attempt.result.error.includes('OAuth dynamic client registration failed')) attempt.result.errorCode = 'client_registration_failed';
      delete attempt.result.authorizationUrl;
    }
  }).finally(() => { clearTimeout(expiry); finish(attempt); });
  return { ...attempt.result };
}

export function getMcpAuthorization(id: string, owner: string, config: Config): McpAuthorization | undefined {
  const attempt = attempts.get(id);
  if (!attempt || attempt.owner !== owner) return;
  if (attempt.fingerprint !== fingerprint(config, attempt.result.serverId)) {
    cancel(attempt);
    attempt.result = { id, serverId: attempt.result.serverId, state: 'cancelled' };
  }
  return { ...attempt.result };
}
export function cancelMcpAuthorization(id: string, owner: string): boolean {
  const attempt = attempts.get(id);
  if (!attempt || attempt.owner !== owner) return false;
  cancel(attempt);
  return true;
}
export function submitMcpRedirect(id: string, owner: string, redirectUrl: string, config: Config): boolean {
  const result = getMcpAuthorization(id, owner, config);
  const attempt = attempts.get(id);
  if (!result || !attempt?.redirect || result.state !== 'authorizing' || !result.authorizationUrl) return false;
  const authorization = new URL(result.authorizationUrl);
  const expected = authorization.searchParams.get('redirect_uri');
  if (!expected) return false;
  const target = new URL(expected);
  const actual = httpUrl(redirectUrl);
  if (actual.origin !== target.origin || actual.pathname !== target.pathname
    || actual.searchParams.get('state') !== authorization.searchParams.get('state')) return false;
  if (actual.searchParams.has('error')) {
    cancel(attempt);
    attempt.result.state = 'error';
    attempt.result.error = 'Sign-in was declined or could not be completed. Try again.';
    delete attempt.result.authorizationUrl;
    return true;
  }
  if (!actual.searchParams.get('code')) return false;
  attempt.redirect(actual.href);
  attempt.redirect = undefined;
  return true;
}
