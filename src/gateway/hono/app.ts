import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { bodyLimit } from 'hono/body-limit';
import { getConnInfo } from '@hono/node-server/conninfo';
import {
  CLIENT_METADATA_HEADERS,
  MIN_CLIENT_VERSION_HEADER,
  RECOMMENDED_CLIENT_VERSION_HEADER,
  VIDEO_IMAGE_MAX_BYTES,
} from '@xopcai/gateway-contract';
import { ENDPOINT_MAX_FILE_BYTES } from '@xopcai/endpoint-tools-protocol';

import { authenticateMcpConnection, getMcpBearerToken, MCP_BRIDGE_PATH } from '../../mcp/connection-grants.js';
import {
  MCP_OAUTH_AS_METADATA_PATH,
  MCP_OAUTH_BASE_PATH,
  MCP_RESOURCE_METADATA_PATH,
  MCP_ROOT_RESOURCE_METADATA_PATH,
  REMOTE_MCP_PATH,
} from '../../mcp/remote-config.js';
import { resolveGatewayEffectiveHost } from '../../config/gateway-bind.js';
import { createLogger } from '../../utils/logger.js';
import { cloudCellActivityMiddleware, createCloudCellControlApp } from '../cloud-cell/cloud-cell-control.js';
import { EDGE_ASSERTION_HEADER, isCloudCellMode, verifyCloudEdgeAssertion } from '../security/cloud-edge-assertion.js';
import { CLOUD_CELL_COMPANION_HINT_HEADER, ingestCloudCellCompanionHint } from '../cloud-cell/cloud-cell-companion-hint.js';
import { ensureCloudCellCatalogWarm } from '../cloud-cell/cloud-cell-catalog-warm.js';
import {
  CLOUD_CELL_MODEL_ROUTER_URL_HEADER,
  CLOUD_CELL_MODEL_TOKEN_HEADER,
  ingestCloudCellModelToken,
} from '../cloud-cell/cloud-cell-model-auth.js';
import type { GatewayService } from '../service.js';
import { resolveAllowedBrowserOrigins, resolveGatewayServiceListenPort } from '../host.js';
import { loadTunnelState } from '../../tunnel/tunnel-state.js';
import {
  MAX_FILE_SPACE_UPLOAD_BYTES,
  MAX_NOTE_MEDIA_FILE_BYTES,
  MAX_NOTE_RECORDING_AUDIO_BYTES,
  maxSessionInputRequestBodyBytes,
} from '../chat-limits.js';
import { HTML_PREVIEW_PATH } from '../html-preview-shell.js';
import { buildGatewayConsoleCspHeader, hasOpaqueSandboxCsp } from '../security/csp.js';
import { checkBrowserOrigin } from '../security/origin-check.js';
import { getStaticUiBuildId } from './lib/static-ui.js';
import { isChromeExtensionOrigin } from '../security/origin-check.js';
import { BROWSER_EXTENSION_ID } from '../../browser/extension-identity.js';
import { listDevices } from '../../storage/sqlite/device-access-repository.js';
import { isLoopbackIpAddress, isTrustedProxyAddress } from '../client-ip.js';
import { resolveReverseProxyPublicUrl } from '../public-url.js';
import { auth } from './middleware/auth.js';
import { clientMetadataMiddleware } from './middleware/client-metadata.js';
import { gatewayScopes } from './middleware/scopes.js';
import {
  createChatRateLimitMiddleware,
  createChannelRateLimitMiddleware,
  createMediaRateLimitMiddleware,
  createStrictRateLimitMiddleware,
  createTaskRateLimitMiddleware,
  createXopcCloudPollRateLimitMiddleware,
} from './middleware/strict-rate-limit.js';
import { logContextMiddleware } from './middleware/log-context.js';
import { logger } from './middleware/logger.js';
import { routeErrorMiddleware } from './middleware/route-errors.js';
import { registerPublicExtensionAssetRoutes } from './routes/extension-ui-assets.js';
import { registerAuthenticatedRoutes } from './routes/index.js';
import { registerPublicGatewayRoutes } from './routes/public-gateway.js';
import { registerPublicLocalAppPreviewRoutes } from './routes/local-apps.js';
import { registerPublicHtmlPreviewRoute } from './routes/html-preview.js';
import { registerDeviceAuthPublicRoutes } from './routes/devices.js';
import { registerPublicTunnelBrowserExchange } from './routes/browser-session.js';
import { registerPublicEndpointArtifactRoutes } from './routes/endpoint-artifacts.js';
import { SANDBOX_ARTIFACT_MAX_BYTES } from '../../endpoint-tools/artifact-broker.js';
import { resetLazyRouteBundlesForTests } from './routes/lazy-fallback.js';
import { prewarmStaticUiCache } from './lib/static-ui.js';
import { createSiteShareMiddleware } from '../../share/site-share-router.js';
import {
  isLegacyTunnelHost,
  isP2pIngress,
  isP2pPublicRoute,
  isRemoteIngress,
  isTunnelIngress,
  isTunnelPublicRoute,
} from '../security/tunnel-ingress.js';
import { getTunnelBrowserOrigin } from '../security/tunnel-browser.js';
const log = createLogger('Gateway:App');

export interface HonoAppConfig {
  service: GatewayService;
  /** Actual host selected for this process; bind config changes take effect after restart. */
  listenHost?: string;
}

/**
 * Extension sandbox HTML under `/api/extensions/:id/assets/*` ships its own CSP
 * (`frame-ancestors 'self'`). The global gateway middleware must not overwrite it
 * with `frame-ancestors 'none'` / `X-Frame-Options: DENY`, or the console cannot embed iframes.
 */
export function isExtensionGatewayUiAssetPath(path: string): boolean {
  return /^\/api\/extensions\/[^/]+\/assets\//.test(path)
    || /^\/api\/local-apps\/preview\/[^/]+\//.test(path);
}

function isPublicOnTunnel(c: Context): boolean {
  const { method, path } = c.req;
  return isTunnelPublicRoute(method, path) || (['GET', 'HEAD'].includes(method)
    && (path === HTML_PREVIEW_PATH || isExtensionGatewayUiAssetPath(path)));
}

function isPublicOnP2p(c: Context): boolean {
  const { method, path } = c.req;
  return isP2pPublicRoute(method, path) || (['GET', 'HEAD'].includes(method)
    && (path === HTML_PREVIEW_PATH || isExtensionGatewayUiAssetPath(path)));
}

/**
 * Returns true only for Cloud Cell HTTP routes whose handler immediately depends
 * on the `xopc-cloud` model catalog (model picker, provider metadata, LLM turn
 * dispatch, voice/media generation). First-screen metadata routes (`/api/sessions`,
 * `/api/realtime/tickets`, `/api/agents`, `/api/config`, etc.) must not stall
 * waiting on an outbound model-gateway network fetch.
 */
export function requestRequiresWarmCloudCatalog(method: string, path: string): boolean {
  if (
    path === '/api/models'
    || path.startsWith('/api/models/')
    || path === '/api/providers'
    || path.startsWith('/api/providers/')
    || path.startsWith('/api/voice/')
    || path.startsWith('/api/image-generation/')
    || path.startsWith('/api/video-generation/')
    || path.startsWith('/api/music-generation/')
  ) {
    return true;
  }
  if (method === 'POST') {
    if (
      /^\/api\/sessions\/[^/]+\/inputs$/.test(path)
      || /^\/api\/side-chats\/[^/]+\/inputs$/.test(path)
      || path === '/api/tasks'
      || /^\/api\/tasks\/[^/]+\/inputs$/.test(path)
    ) {
      return true;
    }
  }
  return false;
}

export function createHonoApp(config: HonoAppConfig): Hono {
  if (process.env.VITEST) {
    resetLazyRouteBundlesForTests();
  }
  const { service } = config;
  const app = new Hono();

  const gatewayPort = resolveGatewayServiceListenPort(service);
  const gatewayBindHost = config.listenHost ?? resolveGatewayEffectiveHost(service.currentConfig);

  const resolveBrowserOrigins = (c: Context): string[] =>
    resolveAllowedBrowserOrigins({
      configuredOrigins: service.currentConfig.gateway.corsOrigins,
      port: gatewayPort,
      bindHost: gatewayBindHost,
      tunnelPublicUrl: isTunnelIngress(c) ? loadTunnelState()?.publicUrl : undefined,
      reverseProxyPublicUrl: resolveReverseProxyPublicUrl(service.currentConfig),
    });

  let loggedUnavailableDeviceStore = false;
  const resolvePairedBrowserExtensionOrigins = (): string[] => {
    try {
      return listDevices()
        .filter((device) => device.platform === 'chrome' && !device.revokedAt && device.extensionId)
        .map((device) => `chrome-extension://${device.extensionId}`);
    } catch (cause) {
      if (!loggedUnavailableDeviceStore) {
        loggedUnavailableDeviceStore = true;
        log.warn({ err: cause }, 'Browser extension origins unavailable until the device store opens');
      }
      return [];
    }
  };

  const resolveVerifiedCloudEdgeForwardedHost = (c: Context): string | undefined => {
    const cloudEdge = service.getResolvedAuth().cloudEdge;
    if (!cloudEdge) return undefined;
    const assertion = c.req.header(EDGE_ASSERTION_HEADER);
    if (!assertion) return undefined;
    const verified = verifyCloudEdgeAssertion({
      token: assertion,
      remoteAddress: resolveRequestRemoteAddress(c),
      config: cloudEdge,
    });
    if (!verified.ok) return undefined;
    return c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || undefined;
  };

  const resolveAllBrowserOrigins = (c: Context): string[] => {
    const origins = [
      ...resolveBrowserOrigins(c),
      `chrome-extension://${BROWSER_EXTENSION_ID}`,
      ...resolvePairedBrowserExtensionOrigins(),
    ];
    const cloudHost = resolveVerifiedCloudEdgeForwardedHost(c);
    if (cloudHost) {
      origins.push(`https://${cloudHost}`, `http://${cloudHost}`);
    }
    return origins;
  };

  /**
   * TCP source for the in-flight request, normalized for trusted-proxy checks.
   * Returns undefined when the runtime doesn't expose conninfo (tests, mocks).
   */
  const resolveRequestRemoteAddress = (c: Context): string | undefined => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      return undefined;
    }
  };

  /**
   * A request's TCP source qualifies as a "trusted proxy hop" when it's
   * loopback (the user's own machine, where any reverse proxy lives) or
   * listed in `gateway.trustedProxies`. We use this signal to safely
   * auto-allow same-host Origins through CSRF without requiring a manual
   * `corsOrigins` entry for every reverse-proxy hostname.
   */
  const isRequestFromTrustedProxy = (c: Context): boolean => {
    if (isRemoteIngress(c)) return false;
    const remote = resolveRequestRemoteAddress(c);
    if (!remote) return false;
    if (isLoopbackIpAddress(remote)) return true;
    return isTrustedProxyAddress(remote, service.currentConfig.gateway?.trustedProxies);
  };

  app.use(logContextMiddleware());
  app.use(clientMetadataMiddleware());
  app.use(logger({
    trustedProxies: service.currentConfig.gateway?.trustedProxies,
    allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
  }));
  // In Hosted Cloud Cell mode, fail closed on every HTTP route except `/health` unless
  // the request carries a verified Ed25519 Edge Assertion. Running this before
  // `cloudCellActivityMiddleware` also prevents unauthenticated probes from keeping an
  // idle Cell awake.
  app.use(async (c, next) => {
    const cloudEdge = service.getResolvedAuth().cloudEdge;
    if (!cloudEdge) return next();
    if (c.req.method === 'GET' && c.req.path === '/health') {
      return next();
    }
    if (c.req.path.startsWith('/internal/')) {
      return next();
    }
    const verified = verifyCloudEdgeAssertion({
      token: c.req.header(EDGE_ASSERTION_HEADER),
      remoteAddress: resolveRequestRemoteAddress(c),
      config: cloudEdge,
    });
    if (verified.ok === false) {
      log.warn(
        { path: c.req.path, method: c.req.method, reason: verified.reason },
        `HTTP ingress rejected: cloud-edge assertion failed (${verified.reason})`,
      );
      return c.json(
        { error: 'Unauthorized', code: 'invalid_edge_assertion' },
        401,
      );
    }
    const companionHintHeader = c.req.header(CLOUD_CELL_COMPANION_HINT_HEADER);
    if (companionHintHeader) {
      ingestCloudCellCompanionHint(companionHintHeader);
    }
    const edgeModelToken = c.req.header(CLOUD_CELL_MODEL_TOKEN_HEADER)?.trim();
    if (edgeModelToken) {
      ingestCloudCellModelToken(edgeModelToken, c.req.header(CLOUD_CELL_MODEL_ROUTER_URL_HEADER));
      const warmPromise = ensureCloudCellCatalogWarm().catch(() => {});
      if (requestRequiresWarmCloudCatalog(c.req.method, c.req.path)) {
        await warmPromise;
      }
    }
    return next();
  });
  app.use(cloudCellActivityMiddleware());
  if (service.getResolvedAuth().cloudEdge) {
    app.route('/', createCloudCellControlApp({
      hooks: {
        getPinnedBrowserSessionsCount: () => service.getPinnedBrowserSessionsCount(),
        onBeforeQuiesce: () => service.shutdownManagedBrowsersForQuiesce(),
        ...(service.getCloudCellStateSyncHooks?.() ?? {}),
      },
    }));
  }

  app.use(async (c, next) => {
    // Older frpc processes rewrite Host to the registered public hostname.
    if (!isTunnelIngress(c) && isLegacyTunnelHost(c.req.header('host'), loadTunnelState()?.publicUrl)) {
      return c.notFound();
    }
    // Public anonymous sharing is exclusively served by xopc-share; remote tunnel/P2P
    // ingress must never expose local `/s/*` or `/site/*` routes.
    if (isRemoteIngress(c) && (c.req.path === '/s' || c.req.path.startsWith('/s/') || c.req.path === '/site' || c.req.path.startsWith('/site/'))) {
      return c.notFound();
    }
    return next();
  });

  // Site-share middleware runs BEFORE CORS/CSP — it owns the request when the
  // Host header matches `*.<publicHostSuffix>` (if explicitly configured) or
  // the path starts with `/site/:token/`. Never runs on tunnel/P2P ingress.
  const siteShares = createSiteShareMiddleware(service);
  app.use((c, next) => (isRemoteIngress(c) ? next() : siteShares(c, next)));
  const isRemoteMcpSurfacePath = (path: string): boolean =>
    path === REMOTE_MCP_PATH
    || path === MCP_RESOURCE_METADATA_PATH
    || path === MCP_ROOT_RESOURCE_METADATA_PATH
    || path === MCP_OAUTH_AS_METADATA_PATH
    || path === MCP_OAUTH_BASE_PATH
    || path.startsWith(`${MCP_OAUTH_BASE_PATH}/`);

  const globalCors = cors({
    origin: (origin, c) => {
      const allowed = resolveAllBrowserOrigins(c);
      if (!origin) {
        return allowed[0] ?? `http://127.0.0.1:${gatewayPort}`;
      }
      const normalized = origin.toLowerCase();
      if (isChromeExtensionOrigin(normalized)) return origin;
      const hit = allowed.find((entry) => entry.toLowerCase() === normalized);
      if (hit) return origin;
      return allowed.includes('*') ? '*' : '';
    },
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type', 'Authorization', 'Accept', 'X-Session-Id', 'Last-Event-ID', 'Idempotency-Key',
      'MCP-Protocol-Version', 'Mcp-Session-Id', 'Mcp-Method', 'Mcp-Name',
      ...CLIENT_METADATA_HEADERS,
    ],
    exposeHeaders: [
      'Mcp-Session-Id', 'WWW-Authenticate', 'MCP-Protocol-Version',
      MIN_CLIENT_VERSION_HEADER, RECOMMENDED_CLIENT_VERSION_HEADER,
      'X-Xopc-Web-Build',
    ],
    credentials: true,
    maxAge: 86400,
  });

  app.use(async (c, next) => {
    if (isRemoteMcpSurfacePath(c.req.path)) return next();
    return globalCors(c, next);
  });

  // Build CSP header once at startup (no inline script hashes needed for SPA)
  const gatewayConsoleCsp = buildGatewayConsoleCspHeader();

  // Security headers middleware
  app.use(createMiddleware(async (c, next) => {
    await next();
    if (isExtensionGatewayUiAssetPath(c.req.path)) {
      if (isRemoteIngress(c)) {
        // Keep plugin and preview documents isolated even when opened outside their iframe.
        c.header('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-popups', { append: true });
      }
      return;
    }
    if (c.req.path === HTML_PREVIEW_PATH && ['GET', 'HEAD'].includes(c.req.method)) {
      return;
    }
    c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    if (!c.res.headers.has('Referrer-Policy')) {
      c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    c.header('X-XSS-Protection', '1; mode=block');
    // microphone=(self): allow same-origin chat voice (composer). microphone=() breaks packaged Electron loading the gateway SPA.
    c.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    if (c.req.path.startsWith('/api/')) {
      const webBuild = getStaticUiBuildId();
      if (webBuild) c.header('X-Xopc-Web-Build', webBuild);
    }
    // Share documents and attachments own their script and sandbox policies.
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.header('Content-Security-Policy', gatewayConsoleCsp);
    }
    if (isRemoteIngress(c)) {
      if (['/api/', '/webhooks/', '/slack/'].some((prefix) => c.req.path.startsWith(prefix))) {
        c.header(
          'Content-Security-Policy',
          'sandbox allow-downloads allow-forms allow-scripts allow-top-navigation-by-user-activation',
          { append: true },
        );
      }
    }
  }));

  // Browser Origin check middleware for API routes (CSRF protection).
  // Non-browser requests (no Origin header) pass through — they are
  // authenticated by the token middleware instead.
  const allowHostHeaderOriginFallback =
    service.currentConfig.gateway?.dangerouslyAllowHostHeaderOriginFallback === true;
  app.use('/api/*', createMiddleware(async (c, next) => {
    // Sandboxed extension iframes (no allow-same-origin) send `Origin: null`.
    // `checkBrowserOrigin` rejects that; these routes rely on CSP instead
    // (`registerPublicExtensionAssetRoutes`).
    if (isExtensionGatewayUiAssetPath(c.req.path)) {
      return next();
    }

    const origin = c.req.header('origin');
    if (!origin || origin.trim().toLowerCase() === 'null') {
      // Native apps / opaque origins — authenticated via Bearer token
      return next();
    }

    const isPublicBrowserPairing = isChromeExtensionOrigin(origin)
      && (c.req.path.startsWith('/api/device-pairing/') || c.req.path === '/api/device-auth/refresh');
    if (isPublicBrowserPairing) return next();

    const cloudForwardedHost = resolveVerifiedCloudEdgeForwardedHost(c);
    const result = checkBrowserOrigin({
      requestHost: cloudForwardedHost ?? c.req.header('host'),
      origin,
      allowedOrigins: resolveAllBrowserOrigins(c),
      allowHostHeaderOriginFallback,
      autoAllowSameHostFromTrustedProxy: Boolean(cloudForwardedHost) || isRequestFromTrustedProxy(c),
      isLocalClient: false,
    });

    if (!result.ok) {
      log.warn(
        {
          origin,
          requestHost: c.req.header('host'),
          reason: 'reason' in result ? result.reason : 'unknown',
          path: c.req.path,
          method: c.req.method,
        },
        `Browser origin check failed: ${origin} not in allowed list`,
      );
      return c.json({ error: 'Forbidden', message: 'Origin not allowed' }, 403);
    }

    return next();
  }));

  const DEFAULT_API_BODY_MAX = 1 * 1024 * 1024;
  const SKILL_UPLOAD_BODY_MAX = 10 * 1024 * 1024;
  const NOTE_MEDIA_BODY_MAX = MAX_NOTE_MEDIA_FILE_BYTES + 1024 * 1024;
  const NOTE_RECORDING_BODY_MAX = MAX_NOTE_RECORDING_AUDIO_BYTES + 2 * 1024 * 1024;
  const FILE_UPLOAD_BODY_MAX = MAX_FILE_SPACE_UPLOAD_BYTES + 1024 * 1024;
  const MEDIA_UPLOAD_BODY_MAX = 33 * 1024 * 1024;
  const VOICE_TRANSCRIBE_BODY_MAX = 26 * 1024 * 1024;
  const SESSION_INPUT_BODY_MAX = maxSessionInputRequestBodyBytes();

  const isNoteMediaUploadRequest = (path: string, method: string, contentType: string | undefined): boolean => {
    if (method !== 'POST') return false;
    if (/^\/api\/notes\/[^/]+\/media$/.test(path)) return true;
    return path === '/api/notes' && contentType?.includes('multipart/form-data') === true;
  };

  const isFileUploadRequest = (path: string, method: string, contentType: string | undefined): boolean => (
    method === 'POST'
    && /^\/api\/files\/spaces\/[^/]+\/upload$/.test(path)
    && contentType?.includes('multipart/form-data') === true
  );

  const isNoteRecordingFinishUploadRequest = (
    path: string,
    method: string,
    contentType: string | undefined,
  ): boolean => (
    method === 'POST'
    && /^\/api\/notes\/[^/]+\/recordings\/[^/]+\/finish$/.test(path)
    && contentType?.includes('multipart/form-data') === true
  );

  app.use('/api/skills/upload', bodyLimit({
    maxSize: SKILL_UPLOAD_BODY_MAX,
    onError: (c) => {
      log.warn({ path: c.req.path, maxSizeMb: 10 }, 'Request body too large: skills upload exceeds 10MB limit');
      return c.json({ error: 'Skill package too large', maxSize: '10MB' }, 413);
    },
  }));

  // Authenticate before reading potentially large note bodies. The bridge rechecks the grant at dispatch.
  app.use(MCP_BRIDGE_PATH, async (c, next) => {
    if (isRemoteIngress(c) || isCloudCellMode()) return c.notFound();
    const host = c.req.header('host') ?? '';
    const token = getMcpBearerToken(c.req.header('Authorization'));
    if (!isLoopbackIpAddress(resolveRequestRemoteAddress(c))
      || !/^(127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(host)
      || ['origin', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'].some(header => c.req.header(header) !== undefined)
      || !authenticateMcpConnection(token)) {
      return c.json({ code: 'FORBIDDEN' }, 403);
    }
    await next();
  });

  app.use('/api/*', async (c, next) => {
    const contentType = c.req.header('content-type');
    const isAttachmentInputRequest = (c.req.method === 'POST' && c.req.path === '/api/tasks')
      || (c.req.method === 'POST' && /^\/api\/sessions\/[^/]+\/inputs$/.test(c.req.path))
      || (c.req.method === 'POST' && /^\/api\/side-chats\/[^/]+\/inputs$/.test(c.req.path))
      || (c.req.method === 'PATCH' && /^\/api\/side-chats\/[^/]+\/inputs\/[^/]+$/.test(c.req.path))
      || (c.req.method === 'POST' && /^\/api\/tasks\/[^/]+\/inputs$/.test(c.req.path))
      || (c.req.method === 'PATCH' && /^\/api\/sessions\/[^/]+\/inputs\/[^/]+$/.test(c.req.path));
    const isEndpointUpload = c.req.method === 'POST'
      && /^\/api\/endpoint-tools\/invocations\/[^/]+\/files$/.test(c.req.path);
    const isPresignedArtifactUpload = c.req.method === 'PUT'
      && /^\/api\/endpoint-artifacts\/presigned\/[^/]+$/.test(c.req.path);
    const isVideoUpload = c.req.method === 'POST' && /^\/api\/video-generation\/sessions\/[^/]+\/jobs$/.test(c.req.path);
    const maxSize = c.req.path === MCP_BRIDGE_PATH
      // A 2M-character note can occupy 12MB after JSON escaping.
      ? 16 * 1024 * 1024
      : isPresignedArtifactUpload
      ? SANDBOX_ARTIFACT_MAX_BYTES
      : isVideoUpload
      ? VIDEO_IMAGE_MAX_BYTES + 64 * 1024
      : isEndpointUpload
      ? ENDPOINT_MAX_FILE_BYTES
      : isAttachmentInputRequest
      ? SESSION_INPUT_BODY_MAX
      : c.req.path === '/api/skills/upload'
        ? SKILL_UPLOAD_BODY_MAX
        : c.req.path === '/api/voice/transcriptions'
          ? VOICE_TRANSCRIBE_BODY_MAX
          : c.req.path === '/api/media' && c.req.method === 'POST'
            ? MEDIA_UPLOAD_BODY_MAX
          : isNoteRecordingFinishUploadRequest(c.req.path, c.req.method, contentType)
            ? NOTE_RECORDING_BODY_MAX
            : isNoteMediaUploadRequest(c.req.path, c.req.method, contentType)
              ? NOTE_MEDIA_BODY_MAX
            : isFileUploadRequest(c.req.path, c.req.method, contentType)
              ? FILE_UPLOAD_BODY_MAX
              : DEFAULT_API_BODY_MAX;
    const maxSizeMb = Math.ceil(maxSize / (1024 * 1024));
    return bodyLimit({
      maxSize,
      onError: (ctx) => {
        log.warn({ path: ctx.req.path, maxSizeMb }, `Request body too large: exceeds ${maxSizeMb}MB limit`);
        return ctx.json({ error: 'Request body too large', maxSize: `${maxSizeMb}MB` }, 413);
      },
    })(c, next);
  });

  const gatewayAuth = auth({
    getGatewayAuth: () => service.currentConfig.gateway?.auth,
    getResolvedAuth: () => service.getResolvedAuth(),
    isPublicTunnelEnabled: () => service.currentConfig.tunnel?.enabled === true,
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const enforceGatewayScopes = gatewayScopes();
  app.use(async (c, next) => {
    if (isTunnelIngress(c)) {
      if (isPublicOnTunnel(c)) return next();
      if (!c.req.path.startsWith('/api/')) return c.notFound();
      return gatewayAuth(c, async () => {
        const response = await enforceGatewayScopes(c, next);
        if (response instanceof Response) c.res = response;
      });
    }
    if (isP2pIngress(c)) {
      if (isPublicOnP2p(c)) return next();
      if (!c.req.path.startsWith('/api/')) return c.notFound();
      return gatewayAuth(c, async () => {
        const response = await enforceGatewayScopes(c, next);
        if (response instanceof Response) c.res = response;
      });
    }
    return next();
  });

  registerPublicGatewayRoutes(app, service);
  registerPublicTunnelBrowserExchange(app, service);
  registerPublicHtmlPreviewRoute(app);
  registerPublicEndpointArtifactRoutes(app, service);
  registerDeviceAuthPublicRoutes(app, {
    onDesktopExecutionStopped: deviceId => service.realtime.disconnectPrincipal(deviceId),
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });

  // Extension UI assets are served without auth: sandboxed iframes (no allow-same-origin)
  // have an opaque origin of `null` and cannot forward the ?token= from the parent HTML URL.
  // Security is enforced by the strict CSP (frame-ancestors 'self') on every response.
  registerPublicExtensionAssetRoutes(app, service);
  registerPublicLocalAppPreviewRoutes(app, service);

  const authenticated = new Hono();
  authenticated.use(routeErrorMiddleware());
  authenticated.use(async (c, next) => {
    if (isTunnelIngress(c)) return isPublicOnTunnel(c) ? c.notFound() : next();
    if (isP2pIngress(c)) return isPublicOnP2p(c) ? c.notFound() : next();
    if (c.req.path === MCP_BRIDGE_PATH) return next();
    return gatewayAuth(c, next);
  });
  authenticated.use((c, next) => c.req.path === MCP_BRIDGE_PATH || isRemoteIngress(c) ? next() : enforceGatewayScopes(c, next));

  const strictRateLimitMiddleware = createStrictRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const chatRateLimitMiddleware = createChatRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const mediaRateLimitMiddleware = createMediaRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const taskRateLimitMiddleware = createTaskRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const channelRateLimitMiddleware = createChannelRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });
  const xopcCloudPollRateLimitMiddleware = createXopcCloudPollRateLimitMiddleware({
    getTrustedProxyContext: () => ({
      trustedProxies: service.currentConfig.gateway?.trustedProxies,
      allowRealIpFallback: service.currentConfig.gateway?.allowRealIpFallback === true,
    }),
  });

  app.use(REMOTE_MCP_PATH, strictRateLimitMiddleware);
  registerAuthenticatedRoutes(app, authenticated, {
    service,
    gatewayListener: { host: gatewayBindHost, port: gatewayPort },
    strictRateLimitMiddleware,
    chatRateLimitMiddleware,
    mediaRateLimitMiddleware,
    taskRateLimitMiddleware,
    xopcCloudPollRateLimitMiddleware,
    channelRateLimitMiddleware,
  });

  if (!isCloudCellMode()) {
    const prewarm = prewarmStaticUiCache();
    if (prewarm.loaded > 0) {
      log.debug({ loaded: prewarm.loaded, missing: prewarm.missing }, 'Static UI cache prewarmed');
    }
  }

  app.route('/', authenticated);

  app.notFound((c) => {
    const isApiRoute = c.req.path.startsWith('/api/');
    const fields = { path: c.req.path, method: c.req.method };
    if (isApiRoute) {
      log.warn(fields, 'Route not found');
    } else {
      log.debug(fields, 'Route not found');
    }
    return c.json({ error: 'Not found' }, 404);
  });

  app.onError((err, c) => {
    log.error(
      {
        err,
        phase: 'gateway.http.unhandled',
        path: c.req.path,
        method: c.req.method,
        userAgent: c.req.header('user-agent'),
      },
      `Hono error on ${c.req.method} ${c.req.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return c.json({ error: 'Internal server error' }, 500);
  });

  return app;
}
