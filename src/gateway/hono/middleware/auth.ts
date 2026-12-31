import { getDesktopExecutionGrant } from '../../../storage/sqlite/desktop-execution-repository.js';
import { createMiddleware } from 'hono/factory';
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

import { getOrCreateGatewayIdentity } from '../../../storage/sqlite/gateway-identity-repository.js';
import { acquireProofBodyBudget, parseRequestProof, requestProofMessage, verifyRequestProofSignature, consumeRequestNonce, proofDigest, PROOF_HEADER, REQUEST_PROOF_WINDOW_MS } from '../../security/device-request-proof.js';
import { authenticateBrowserSession } from '../../../storage/sqlite/browser-session-repository.js';
import { browserCookieRequestAllowed, readBrowserSessionCookie, writeBrowserSessionCookie } from '../../security/browser-session.js';

import type { GatewayAuthConfig } from '../../../config/schema.js';
import type { ResolvedGatewayAuth } from '../../auth.js';
import { resolveClientIpFromRequest } from '../../client-ip.js';
import {
  authPolicyConfig,
  buckets,
  isAuthRateLimitGloballyDisabled,
  resolveAuthRateLimit,
  resolveAuthTracking,
  type ResolvedAuthRateLimitConfig,
} from '../../rate-limit/index.js';
import { safeEqualSecret } from '../../security/secret-equal.js';
import { EDGE_ASSERTION_HEADER, verifyCloudEdgeAssertion } from '../../security/cloud-edge-assertion.js';
import { ensureCloudCellCatalogWarm } from '../../cloud-cell/cloud-cell-catalog-warm.js';
import {
  CLOUD_CELL_MODEL_ROUTER_URL_HEADER,
  CLOUD_CELL_MODEL_TOKEN_HEADER,
  CLOUD_CELL_SHARE_TOKEN_HEADER,
  CLOUD_CELL_SHARE_URL_HEADER,
  ingestCloudCellModelToken,
  ingestCloudCellShareToken,
} from '../../cloud-cell/cloud-cell-model-auth.js';
import {
  CLOUD_CELL_COMPANION_HINT_HEADER,
  ingestCloudCellCompanionHint,
} from '../../cloud-cell/cloud-cell-companion-hint.js';
import { authorizeTrustedProxy } from '../../trusted-proxy.js';
import {
  authenticateDeviceAccessToken,
  getDevice,
} from '../../../storage/sqlite/device-access-repository.js';
import { isChromeExtensionOrigin } from '../../security/origin-check.js';
import { authenticateMediaPlaybackTicket } from '../../security/media-playback-ticket.js';
import { setGatewayPrincipal } from '../../security/gateway-principal.js';
import { overrideRequestClientKind } from './client-metadata.js';
import { isP2pIngress, isTunnelIngress, resolveP2pIngressPeerId } from '../../security/tunnel-ingress.js';
import { getTunnelBrowserOrigin, TUNNEL_BROWSER_PREFIX } from '../../security/tunnel-browser.js';
import { createLogger, logAuthEvent } from '../../../utils/logger.js';

const log = createLogger('Gateway:Auth');

export interface AuthConfig {
  /** Current gateway auth from config (for rate-limit settings); optional. */
  getGatewayAuth?: () => GatewayAuthConfig | undefined;
  getResolvedAuth?: () => ResolvedGatewayAuth;
  isPublicTunnelEnabled?: () => boolean;
  getTrustedProxyContext?: () => {
    trustedProxies?: string[];
    allowRealIpFallback?: boolean;
  };
}

function resolveExpectedCredential(auth: ResolvedGatewayAuth): string | undefined {
  return auth.mode === 'token' ? auth.token : auth.mode === 'password' ? auth.password : undefined;
}

function validateCredential(providedCredential: string | undefined, expectedCredential: string): boolean {
  if (!providedCredential) return false;
  return safeEqualSecret(providedCredential, expectedCredential);
}

function extractTokenFromHeader(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const parts = authHeader.split(' ');
  if (parts.length === 2 && parts[0].toLowerCase() === 'bearer') return parts[1];
  return authHeader;
}

function resolveRemoteAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

function resolveMiddlewareClientIp(
  c: Context,
  trustedProxies?: string[],
  allowRealIpFallback?: boolean,
): string {
  return resolveClientIpFromRequest({
    remoteAddress: resolveRemoteAddress(c),
    getHeader: (name) => c.req.header(name),
    trustedProxies,
    allowRealIpFallback,
  });
}

type RateLimitContext = {
  active: boolean;
  cfg: ResolvedAuthRateLimitConfig;
  /** `undefined` when the client is exempted (loopback, disabled, etc.). */
  trackingKey: string | undefined;
};

function buildRateLimitContext(
  getGatewayAuth: AuthConfig['getGatewayAuth'],
  clientIp: string,
  origin: string | undefined,
  enforce = false,
): RateLimitContext {
  const cfg = resolveAuthRateLimit(getGatewayAuth?.()?.rateLimit);
  const active = cfg.enabled && (enforce || !isAuthRateLimitGloballyDisabled());
  if (!active) return { active: false, cfg, trackingKey: undefined };
  const tracking = resolveAuthTracking({ clientIp, origin, cfg: authPolicyConfig(cfg) });
  return {
    active: true,
    cfg,
    trackingKey: tracking.exempt ? undefined : tracking.key,
  };
}

function checkBlocked(rl: RateLimitContext): { blocked: false } | { blocked: true; retryAfterSec: number } {
  if (!rl.active || rl.trackingKey === undefined) return { blocked: false };
  return buckets.authFailure(rl.cfg).check(rl.trackingKey);
}

function recordFailure(rl: RateLimitContext): void {
  if (!rl.active || rl.trackingKey === undefined) return;
  buckets.authFailure(rl.cfg).fail(rl.trackingKey);
}

function recordSuccess(rl: RateLimitContext): void {
  if (!rl.active || rl.trackingKey === undefined) return;
  buckets.authFailure(rl.cfg).succeed(rl.trackingKey);
}

function blockedResponse(c: Context, retryAfterSec: number) {
  c.header('Retry-After', String(retryAfterSec));
  return c.json(
    {
      error: 'Too Many Requests',
      code: 'auth_blocked',
      message: 'Too many authentication attempts',
      retryAfter: retryAfterSec,
    },
    429,
  );
}

export function auth(config?: AuthConfig) {
  const { getGatewayAuth: readGatewayAuth, getResolvedAuth, getTrustedProxyContext, isPublicTunnelEnabled } = config || {};
  return createMiddleware(async (c, next) => {
    const tunnelIngress = isTunnelIngress(c);
    const p2pIngress = isP2pIngress(c);
    const remoteIngress = tunnelIngress || p2pIngress;
    const publicTunnel = remoteIngress || isPublicTunnelEnabled?.() === true;
    const getGatewayAuth = () => {
      const current = readGatewayAuth?.();
      return publicTunnel
        ? { ...current, rateLimit: { ...current?.rateLimit, enabled: true, exemptLoopback: false } } as GatewayAuthConfig
        : current;
    };
    const resolvedAuth = getResolvedAuth?.();
    if (!resolvedAuth) {
      log.error({ path: c.req.path, method: c.req.method }, 'HTTP auth rejected: gateway auth is unavailable');
      return c.json({ error: 'Unauthorized', code: 'auth_unavailable' }, 401);
    }
    const authMode = resolvedAuth.mode;
    if (isPublicTunnelEnabled?.() && authMode !== 'token') {
      return c.json({ error: 'Unauthorized', code: 'unsafe_tunnel_auth' }, 401);
    }

    if (!remoteIngress && authMode === 'trusted-proxy') {
      if (resolvedAuth.cloudEdge) {
        const result = verifyCloudEdgeAssertion({
          token: c.req.header(EDGE_ASSERTION_HEADER),
          remoteAddress: resolveRemoteAddress(c),
          config: resolvedAuth.cloudEdge,
        });
        if (result.ok === false) {
          log.warn(
            { path: c.req.path, method: c.req.method, reason: result.reason },
            `HTTP auth rejected: cloud-edge assertion failed (${result.reason})`,
          );
          return c.json(
            { error: 'Unauthorized', code: 'invalid_edge_assertion' },
            401,
          );
        }
        const injectedShareToken = c.req.header(CLOUD_CELL_SHARE_TOKEN_HEADER);
        if (injectedShareToken) {
          ingestCloudCellShareToken(
            injectedShareToken,
            c.req.header(CLOUD_CELL_SHARE_URL_HEADER),
          );
        }
        const companionHintHeader = c.req.header(CLOUD_CELL_COMPANION_HINT_HEADER);
        if (companionHintHeader) {
          ingestCloudCellCompanionHint(companionHintHeader);
        }
        const injectedModelToken = c.req.header(CLOUD_CELL_MODEL_TOKEN_HEADER);
        if (injectedModelToken) {
          ingestCloudCellModelToken(
            injectedModelToken,
            c.req.header(CLOUD_CELL_MODEL_ROUTER_URL_HEADER),
          );
          const reqPath = c.req.path;
          const needsCatalogNow =
            reqPath === '/api/models'
            || reqPath.startsWith('/api/models/')
            || reqPath === '/api/capabilities/readiness'
            || reqPath === '/api/providers/meta'
            || reqPath === '/api/config'
            || reqPath === '/api/global-defaults'
            || reqPath === '/api/image-generation'
            || reqPath.startsWith('/api/image-generation/')
            || reqPath.startsWith('/api/voice/')
            || reqPath === '/api/music-generation'
            || reqPath.startsWith('/api/music-generation/')
            || reqPath === '/api/video-generation'
            || reqPath.startsWith('/api/video-generation/')
            || (c.req.method === 'POST' && /^\/api\/sessions\/[^/]+\/inputs$/.test(reqPath));
          if (needsCatalogNow) {
            await ensureCloudCellCatalogWarm();
          } else {
            void ensureCloudCellCatalogWarm();
          }
        }
        overrideRequestClientKind(c, result.claims.kind);
        setGatewayPrincipal(c, {
          kind: 'owner',
          principalId: result.claims.sub,
          accessSessionId: result.claims.sid,
          clientKind: result.claims.kind,
          scopes: ['gateway.admin'],
        });
        await next();
        return;
      }

      const proxyContext = getTrustedProxyContext?.();
      const trustedProxies = proxyContext?.trustedProxies;
      const trustedProxyConfig = resolvedAuth?.trustedProxy;

      const clientIp = resolveMiddlewareClientIp(c, trustedProxies, proxyContext?.allowRealIpFallback);
      const origin = c.req.header('origin');
      const rl = buildRateLimitContext(getGatewayAuth, clientIp, origin, isPublicTunnelEnabled?.());

      // Server misconfiguration — not an attack signal. Don't count.
      if (!trustedProxyConfig) {
        log.warn(
          { path: c.req.path, method: c.req.method, clientIp, reason: 'trusted_proxy_config_missing' },
          'HTTP auth rejected: trusted-proxy config missing',
        );
        return c.json(
          { error: 'Unauthorized', code: 'auth_unconfigured', message: 'Trusted-proxy auth is not configured' },
          401,
        );
      }

      const blocked = checkBlocked(rl);
      if (blocked.blocked) {
        log.warn(
          { clientIp, origin: origin ?? undefined, path: c.req.path, method: c.req.method, retryAfterSec: blocked.retryAfterSec, reason: 'auth_blocked' },
          'Auth rate limit blocked',
        );
        return blockedResponse(c, blocked.retryAfterSec);
      }

      const result = authorizeTrustedProxy({
        remoteAddress: resolveRemoteAddress(c),
        getHeader: (name) => c.req.header(name),
        trustedProxies,
        trustedProxyConfig,
      });

      if (result.ok === false) {
        recordFailure(rl);
        log.warn(
          { path: c.req.path, method: c.req.method, clientIp, reason: result.reason },
          `HTTP auth rejected: trusted-proxy validation failed (${result.reason})`,
        );
        return c.json(
          { error: 'Unauthorized', code: 'invalid_proxy_credentials', message: 'Trusted-proxy authentication failed' },
          401,
        );
      }

      recordSuccess(rl);
      setGatewayPrincipal(c, {
        kind: 'trusted-proxy',
        principalId: result.user,
        scopes: ['gateway.admin'],
      });
      await next();
      return;
    }

    if (!remoteIngress && authMode === 'none') {
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: 'gateway-owner',
        scopes: ['gateway.admin'],
      });
      return next();
    }

    const expectedCredential = resolveExpectedCredential(resolvedAuth);
    if (!remoteIngress && !expectedCredential) {
      log.error({ path: c.req.path, method: c.req.method, authMode }, 'HTTP auth rejected: credential is unavailable');
      return c.json({ error: 'Unauthorized', code: 'auth_unconfigured' }, 401);
    }

    const proxyContext = getTrustedProxyContext?.();
    const p2pPeerId = resolveP2pIngressPeerId(c);
    const clientIp = p2pPeerId
      ? `p2p:${p2pPeerId}`
      : remoteIngress
        ? resolveMiddlewareClientIp(c)
        : resolveMiddlewareClientIp(c, proxyContext?.trustedProxies, proxyContext?.allowRealIpFallback);
    const origin = c.req.header('origin');
    const rl = buildRateLimitContext(getGatewayAuth, clientIp, origin, publicTunnel);
    const requestPath = new URL(c.req.url).pathname;

    const blocked = checkBlocked(rl);
    if (blocked.blocked) {
      log.warn(
        { clientIp, origin: origin ?? undefined, path: requestPath, method: c.req.method, retryAfterSec: blocked.retryAfterSec, reason: 'auth_blocked' },
        'Auth rate limit blocked',
      );
      return blockedResponse(c, blocked.retryAfterSec);
    }

    const authHeader = extractTokenFromHeader(c.req.header('authorization'));
    if (!authHeader && c.req.query('playbackTicket')) {
      const principal = authenticateMediaPlaybackTicket(new URL(c.req.url), c.req.method);
      if (!principal) return c.json({ error: 'Unauthorized', code: 'invalid_playback_ticket' }, 401);
      setGatewayPrincipal(c, principal);
      return next();
    }
    const browserCookie = p2pIngress ? undefined : readBrowserSessionCookie(c);
    if (!authHeader && browserCookie) {
      if (!browserCookieRequestAllowed(c)) return c.json({ error: 'Forbidden', code: 'csrf_rejected' }, 403);
      const tunnelOrigin = tunnelIngress ? getTunnelBrowserOrigin() : undefined;
      if (tunnelIngress && !tunnelOrigin) return c.json({ error: 'Unauthorized', code: 'browser_pairing_required' }, 401);
      const session = authenticateBrowserSession(browserCookie, resolvedAuth, tunnelOrigin);
      if (!session) {
        recordFailure(rl);
        return c.json({ error: 'Unauthorized', code: tunnelIngress ? 'browser_pairing_required' : 'browser_session_expired' }, 401);
      }
      if (session.renewed) writeBrowserSessionCookie(c, browserCookie, session.expiresAt);
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: `${tunnelIngress ? TUNNEL_BROWSER_PREFIX : 'browser:'}${session.sessionId}`,
        browserSessionId: session.sessionId,
        scopes: ['gateway.admin'],
      });
      recordSuccess(rl);
      return next();
    }

    const providedCredential = authHeader;

    const browserExtensionOrigin = isChromeExtensionOrigin(origin) ? origin!.toLowerCase() : undefined;

    if (!remoteIngress && expectedCredential && providedCredential && validateCredential(providedCredential, expectedCredential)) {
      if (browserExtensionOrigin) {
        return c.json({ error: 'Forbidden', code: 'device_credential_required' }, 403);
      }
      recordSuccess(rl);
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: 'gateway-owner',
        scopes: ['gateway.admin'],
      });
      await next();
      return;
    }

    const deviceIdentity = providedCredential?.startsWith('xopc_at_')
      ? authenticateDeviceAccessToken(providedCredential)
      : undefined;
    if (deviceIdentity) {
      const device = getDevice(deviceIdentity.deviceId);
      if (remoteIngress && (!device || deviceIdentity.scopes.includes('gateway.admin'))) {
        return c.json({ error: 'Forbidden', code: 'device_credential_required' }, 403);
      }
      if (browserExtensionOrigin && (
        device?.platform !== 'chrome'
        || `chrome-extension://${device.extensionId}` !== browserExtensionOrigin
      )) {
        return c.json({ error: 'Forbidden', code: 'extension_origin_mismatch' }, 403);
      }
      let releaseBodyBudget = () => {};
      try {
        const proofHeader = c.req.header(PROOF_HEADER);
        if (device || proofHeader) {
          const proof = parseRequestProof(proofHeader);
          const url = new URL(c.req.url);
          if (!device || device.requestProofVersion !== 1 || !proof || Math.abs(Date.now() - proof.timestamp) > REQUEST_PROOF_WINDOW_MS
            || !verifyRequestProofSignature(device, proof, requestProofMessage({
              gatewayId: getOrCreateGatewayIdentity().id, credential: providedCredential!, method: c.req.method,
              target: url.pathname + url.search, headers: name => c.req.header(name), proof,
            }))) {
            const proofFailure = !device
              ? 'missing_device'
              : device.requestProofVersion !== 1
                ? 'unsupported_proof_version'
                : !proof
                  ? (proofHeader ? 'malformed_proof' : 'missing_proof')
                  : Math.abs(Date.now() - proof.timestamp) > REQUEST_PROOF_WINDOW_MS
                    ? 'timestamp_skew'
                    : 'signature_mismatch';
            log.warn(
              {
                path: c.req.path,
                method: c.req.method,
                clientIp,
                deviceId: deviceIdentity.deviceId,
                platform: device?.platform,
                reason: 'request_proof_invalid',
                proofFailure,
                contentType: c.req.header('content-type') ?? undefined,
                phase: 'gateway.http.auth',
              },
              `HTTP auth rejected: device request proof invalid (${proofFailure})`,
            );
            return c.json({ error: 'Unauthorized', code: 'REQUEST_PROOF_INVALID' }, 401);
          }
          const isUpload = /^\/api\/endpoint-tools\/invocations\/[^/]+\/files$/.test(requestPath)
            || /^(multipart\/form-data|application\/octet-stream)/i.test(c.req.header('content-type') ?? '')
            || Number(c.req.header('content-length') ?? 0) > 65_536;
          const release = isUpload ? acquireProofBodyBudget(device.id) : () => {};
          if (!release) {
            c.header('Retry-After', '1');
            return c.json({ error: 'Too Many Requests', code: 'REQUEST_CONCURRENCY_LIMIT' }, 429);
          }
          releaseBodyBudget = release;
          // Preserve the original stream and MIME headers for Hono formData parsing.
          if (proofDigest(Buffer.from(await c.req.raw.clone().arrayBuffer())) !== proof.digest) {
            log.warn(
              {
                path: c.req.path,
                method: c.req.method,
                clientIp,
                deviceId: deviceIdentity.deviceId,
                platform: device.platform,
                reason: 'request_body_mismatch',
                phase: 'gateway.http.auth',
              },
              'HTTP auth rejected: device request body digest mismatch',
            );
            return c.json({ error: 'Unauthorized', code: 'REQUEST_BODY_MISMATCH' }, 401);
          }
          if (!consumeRequestNonce(device.id, proof)) {
            log.warn(
              {
                path: c.req.path,
                method: c.req.method,
                clientIp,
                deviceId: deviceIdentity.deviceId,
                platform: device.platform,
                reason: 'request_replayed',
                phase: 'gateway.http.auth',
              },
              'HTTP auth rejected: device request nonce replayed',
            );
            return c.json({ error: 'Unauthorized', code: 'REQUEST_REPLAYED' }, 401);
          }
        }
        const desktopExecution = device?.platform === 'desktop' && device.scopes.includes('desktop.execute') ? getDesktopExecutionGrant(device.id) : undefined;
        if (device?.platform === 'desktop' && !(
          c.req.method === 'GET' && (requestPath === '/api/desktop-host/operations' || /^\/api\/desktop-host\/operations\/[0-9a-f-]{36}$/.test(requestPath))
          || c.req.method === 'POST' && /^\/api\/desktop-host\/operations\/[0-9a-f-]{36}\/review$/.test(requestPath)
          || ['GET', 'POST', 'DELETE'].includes(c.req.method) && requestPath === '/api/desktop-host/execution'
          || c.req.method === 'GET' && ['/api/desktop-host/compatibility', '/api/devices/me'].includes(requestPath)
          || c.req.method === 'DELETE' && requestPath === '/api/devices/me'
          || c.req.method === 'DELETE' && ['/api/desktop-host/observation', '/api/desktop-host/screen'].includes(requestPath)
          || (device.scopes.includes('desktop.observe.screen') || device.scopes.includes('desktop.execute')
            && desktopExecution?.active && desktopExecution.grant?.toolRevisions['desktop.browser.control'])
            && c.req.method === 'POST' && /^\/api\/endpoint-tools\/invocations\/[0-9a-f-]{36}\/files$/.test(requestPath)
          || (device.scopes.includes('desktop.observe.state') || device.scopes.includes('desktop.observe.screen') || desktopExecution?.active) && (
            c.req.method === 'POST' && ['/api/endpoint-tools/principals', '/api/realtime/tickets'].includes(requestPath)
            || c.req.method === 'GET' && ['/api/endpoint-tools/compatibility', '/api/desktop-host/status'].includes(requestPath)
          )
        )) return c.json({ error: 'Forbidden', code: 'DESKTOP_CREDENTIAL_SCOPE_DENIED' }, 403);
        recordSuccess(rl);
        setGatewayPrincipal(c, {
          kind: 'device',
          principalId: deviceIdentity.deviceId,
          deviceId: deviceIdentity.deviceId,
          accessSessionId: deviceIdentity.accessSessionId,
          scopes: deviceIdentity.scopes,
        });
        await next();
        return;
      } finally { releaseBodyBudget(); }
    }

    // Missing credentials are unauthenticated requests, not brute-force signals —
    // page reloads / SDK cold starts often hit endpoints before credentials are
    // attached. Counting this would lock users out of the token-entry path.
    if (!providedCredential) {
      if (tunnelIngress && requestPath === '/api/browser-session') {
        c.header('Cache-Control', 'no-store');
        return c.json({ error: 'Unauthorized', code: 'browser_pairing_required' }, 401);
      }
      log.warn(
        { path: c.req.path, method: c.req.method, clientIp, reason: 'missing_credential', phase: 'gateway.http.auth' },
        'HTTP auth rejected: no Authorization credential',
      );
      void logAuthEvent('auth.failed', {
        ip: clientIp,
        result: 'denied',
        reason: 'missing_credential',
      });
      return c.json(
        { error: 'Unauthorized', code: 'missing_credential', message: 'Missing authentication credential' },
        401,
      );
    }

    recordFailure(rl);
    log.warn(
      { path: c.req.path, method: c.req.method, clientIp, reason: 'invalid_credential', phase: 'gateway.http.auth' },
      'HTTP auth rejected: credential mismatch',
    );
    void logAuthEvent('auth.failed', {
      ip: clientIp,
      result: 'failure',
      reason: 'invalid_credential',
    });
    return c.json(
      { error: 'Unauthorized', code: 'invalid_credential', message: 'Invalid authentication credential' },
      401,
    );
  });
}
