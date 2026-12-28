/**
 * `PATCH /api/config` — `body.gateway.*` section.
 *
 * Covers bind/customBindHost/port, tailscale, auth (mode + token +
 * password + rateLimit + trustedProxy), trustedProxies, allowRealIpFallback,
 * dangerouslyAllowHostHeaderOriginFallback, security, share, siteShare, publicUrl, webchat,
 * corsOrigins and channelConnectDefer{Mode,Ids,SkipIds}.
 *
 * Validation policy: each subsection that can reject rejects with a 400 and a
 * specific `message`. The dispatcher converts these into `c.json(...)`.
 *
 * Initial-state branches use the same literal defaults the inline code did
 * (loopback + port 18790 + empty CORS) so
 * a brand-new install gets a working gateway after the first PATCH.
 */
import type { Config, GatewayBindMode } from '../../../../config/schema.js';
import { OutboundProxySchema } from '../../../../config/outbound-proxy.js';
import { isValidIPv4 } from '../../../../config/gateway-bind.js';
import { validatePublicUrl } from '../../../../config/public-url.js';
import { mergeShareConfigPatch } from '../../../../share/share-config.js';
import { mergeSiteShareConfigPatch } from '../../../../share/site-share-config.js';
import { isMaskedSecretPatchValue } from '../../lib/mask-secret-length.js';
import { type PatchResult, PATCH_OK, patchError } from './result.js';

/**
 * Shared default for "user PATCH'd a gateway subsection but `config.gateway`
 * was never initialised". Identical to the inline literal repeated in the
 * pre-extraction handler so this is behavior-preserving.
 */
function ensureGateway(config: Config): NonNullable<Config['gateway']> {
  if (!config.gateway) {
    config.gateway = {
      bind: 'loopback',
      port: 18790,
      corsOrigins: [],
    };
  }
  return config.gateway;
}

function parseDeferIdList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = raw
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim());
  if (ids.length > 24) return null;
  return ids;
}

export function applyGatewayPatch(config: Config, body: any): PatchResult {
  if (body.gateway?.outboundProxy !== undefined) {
    const parsed = OutboundProxySchema.safeParse(body.gateway.outboundProxy);
    if (!parsed.success) return patchError('Invalid outbound proxy: use an HTTP(S) origin without credentials, with environment/custom/direct mode');
    ensureGateway(config).outboundProxy = parsed.data;
  }
  if (body.gateway?.composerPredictions !== undefined) {
    const enabled = body.gateway.composerPredictions;
    if (typeof enabled !== 'boolean') return patchError('gateway.composerPredictions must be boolean');
    ensureGateway(config).composerPredictions = enabled;
  }
  if (body.gateway?.webchat?.activityDetailDefault !== undefined) {
    const level = body.gateway.webchat.activityDetailDefault;
    if (level !== 'off' && level !== 'on' && level !== 'stream') {
      return patchError('gateway.webchat.activityDetailDefault must be off, on, or stream');
    }
    const gw = ensureGateway(config);
    gw.webchat = {
      ...(gw.webchat ?? { activityDetailDefault: 'on' }),
      activityDetailDefault: level,
    };
  }

  if (body.gateway?.bind !== undefined) {
    const bindModes = new Set(['auto', 'loopback', 'lan', 'tailnet', 'custom']);
    const bind = body.gateway.bind;
    if (typeof bind !== 'string' || !bindModes.has(bind)) {
      return patchError('gateway.bind must be one of: auto, loopback, lan, tailnet, custom');
    }
    if (!config.gateway) {
      config.gateway = {
        bind: bind as GatewayBindMode,
        port: 18790,
        corsOrigins: [],
      };
    } else {
      config.gateway.bind = bind as GatewayBindMode;
    }
    if (bind !== 'custom') {
      delete config.gateway.customBindHost;
    }
  }

  if (body.gateway?.customBindHost !== undefined) {
    if (body.gateway.customBindHost === null || body.gateway.customBindHost === '') {
      if (config.gateway) {
        delete config.gateway.customBindHost;
      }
    } else if (typeof body.gateway.customBindHost !== 'string' || !isValidIPv4(body.gateway.customBindHost.trim())) {
      return patchError('gateway.customBindHost must be a valid IPv4 address');
    } else if (config.gateway) {
      config.gateway.customBindHost = body.gateway.customBindHost.trim();
      config.gateway.bind = 'custom';
    }
  }

  if (body.gateway?.port !== undefined) {
    if (
      typeof body.gateway.port !== 'number' ||
      !Number.isFinite(body.gateway.port) ||
      body.gateway.port < 1 ||
      body.gateway.port > 65535
    ) {
      return patchError('gateway.port must be an integer from 1 to 65535');
    }
    if (!config.gateway) {
      config.gateway = {
        bind: 'loopback',
        port: Math.floor(body.gateway.port),
        corsOrigins: [],
      };
    } else {
      config.gateway.port = Math.floor(body.gateway.port);
    }
  }

  if (body.gateway?.tailscale !== undefined && typeof body.gateway.tailscale === 'object') {
    const ts = body.gateway.tailscale as Record<string, unknown>;
    if (!config.gateway) {
      config.gateway = {
        bind: 'loopback',
        port: 18790,
        auth: { mode: 'token' },
        corsOrigins: [],
      };
    }
    config.gateway.tailscale = {
      ...(config.gateway.tailscale ?? { mode: 'off', resetOnExit: true }),
    };
    if (ts.mode !== undefined) {
      if (ts.mode !== 'off' && ts.mode !== 'serve' && ts.mode !== 'funnel') {
        return patchError('gateway.tailscale.mode must be off, serve, or funnel');
      }
      config.gateway.tailscale.mode = ts.mode as 'off' | 'serve' | 'funnel';
    }
    if (ts.resetOnExit !== undefined) {
      config.gateway.tailscale.resetOnExit = ts.resetOnExit === true;
    }
  }

  if (body.gateway?.auth !== undefined) {
    const gw = ensureGateway(config);
    if (!gw.auth) gw.auth = { mode: 'token' };
    const a = body.gateway.auth;
    if (a.mode !== undefined) {
      if (
        a.mode !== 'none' &&
        a.mode !== 'token' &&
        a.mode !== 'password' &&
        a.mode !== 'trusted-proxy'
      ) {
        return patchError('gateway.auth.mode must be none, token, password, or trusted-proxy');
      }
      gw.auth.mode = a.mode;
    }
    if (a.token !== undefined) {
      if (a.token === null || (typeof a.token === 'string' && !a.token.trim())) {
        delete gw.auth.token;
      } else if (typeof a.token === 'string' && !isMaskedSecretPatchValue(a.token)) {
        gw.auth.token = a.token;
      }
    }
    if (a.password !== undefined) {
      if (a.password === null || (typeof a.password === 'string' && !a.password.trim())) {
        delete gw.auth.password;
      } else if (typeof a.password === 'string' && !isMaskedSecretPatchValue(a.password)) {
        gw.auth.password = a.password;
      }
    }
    if (a.rateLimit !== undefined && typeof a.rateLimit === 'object' && a.rateLimit !== null) {
      const rlIn = a.rateLimit as Record<string, unknown>;
      if (!gw.auth.rateLimit) {
        gw.auth.rateLimit = {
          enabled: true,
          maxAttempts: 5,
          windowMs: 900_000,
          blockDurationMs: 300_000,
          burstCoalesceMs: 1000,
          exemptLoopback: true,
        };
      }
      const rl = gw.auth.rateLimit!;
      if (rlIn.enabled !== undefined) rl.enabled = Boolean(rlIn.enabled);
      if (typeof rlIn.maxAttempts === 'number' && Number.isFinite(rlIn.maxAttempts)) {
        rl.maxAttempts = Math.max(1, Math.floor(rlIn.maxAttempts));
      }
      if (typeof rlIn.windowMs === 'number' && Number.isFinite(rlIn.windowMs) && rlIn.windowMs > 0) {
        rl.windowMs = Math.floor(rlIn.windowMs);
      }
      if (
        typeof rlIn.blockDurationMs === 'number' &&
        Number.isFinite(rlIn.blockDurationMs) &&
        rlIn.blockDurationMs > 0
      ) {
        rl.blockDurationMs = Math.floor(rlIn.blockDurationMs);
      }
      if (
        typeof rlIn.lockoutMs === 'number' &&
        Number.isFinite(rlIn.lockoutMs) &&
        rlIn.lockoutMs > 0
      ) {
        rl.blockDurationMs = Math.floor(rlIn.lockoutMs);
      }
      if (rlIn.exemptLoopback !== undefined) {
        rl.exemptLoopback = Boolean(rlIn.exemptLoopback);
      }
    }
    if (a.trustedProxy !== undefined) {
      if (a.trustedProxy === null) {
        delete gw.auth.trustedProxy;
      } else if (typeof a.trustedProxy === 'object' && a.trustedProxy !== null) {
        const tpIn = a.trustedProxy as Record<string, unknown>;
        const userHeader =
          typeof tpIn.userHeader === 'string' ? tpIn.userHeader.trim() : '';
        if (!userHeader) {
          return patchError('gateway.auth.trustedProxy.userHeader is required');
        }
        const trustedProxy: NonNullable<(typeof gw.auth)['trustedProxy']> = {
          userHeader,
        };
        if (tpIn.requiredHeaders !== undefined) {
          if (!Array.isArray(tpIn.requiredHeaders)) {
            return patchError('gateway.auth.trustedProxy.requiredHeaders must be an array');
          }
          trustedProxy.requiredHeaders = tpIn.requiredHeaders
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim());
        }
        if (tpIn.allowUsers !== undefined) {
          if (!Array.isArray(tpIn.allowUsers)) {
            return patchError('gateway.auth.trustedProxy.allowUsers must be an array');
          }
          trustedProxy.allowUsers = tpIn.allowUsers
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim());
        }
        if (tpIn.allowLoopback !== undefined) {
          trustedProxy.allowLoopback = Boolean(tpIn.allowLoopback);
        }
        gw.auth.trustedProxy = trustedProxy;
      }
    }
  }

  if (body.gateway?.trustedProxies !== undefined) {
    if (!Array.isArray(body.gateway.trustedProxies)) {
      return patchError('gateway.trustedProxies must be an array');
    }
    const gw = ensureGateway(config);
    gw.trustedProxies = body.gateway.trustedProxies
      .filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      .map((x: string) => x.trim());
  }

  if (body.gateway?.allowRealIpFallback !== undefined) {
    const gw = ensureGateway(config);
    gw.allowRealIpFallback = Boolean(body.gateway.allowRealIpFallback);
  }

  if (body.gateway?.dangerouslyAllowHostHeaderOriginFallback !== undefined) {
    const gw = ensureGateway(config);
    gw.dangerouslyAllowHostHeaderOriginFallback = Boolean(
      body.gateway.dangerouslyAllowHostHeaderOriginFallback,
    );
  }

  if (body.gateway?.security !== undefined) {
    if (typeof body.gateway.security !== 'object' || body.gateway.security === null) {
      return patchError('gateway.security must be an object');
    }
    const gw = ensureGateway(config);
    const secIn = body.gateway.security as Record<string, unknown>;
    if (!gw.security) {
      gw.security = {};
    }
    if (secIn.strict !== undefined) {
      gw.security.strict = Boolean(secIn.strict);
    }
  }

  if (body.gateway?.share !== undefined) {
    if (typeof body.gateway.share !== 'object' || body.gateway.share === null || Array.isArray(body.gateway.share)) {
      return patchError('gateway.share must be an object');
    }
    const shareResult = mergeShareConfigPatch(config, body.gateway.share as Record<string, unknown>);
    if (shareResult.ok === false) {
      return patchError(shareResult.message);
    }
  }

  if (body.gateway?.siteShare !== undefined) {
    if (
      typeof body.gateway.siteShare !== 'object' ||
      body.gateway.siteShare === null ||
      Array.isArray(body.gateway.siteShare)
    ) {
      return patchError('gateway.siteShare must be an object');
    }
    const siteShareResult = mergeSiteShareConfigPatch(config, body.gateway.siteShare as Record<string, unknown>);
    if (siteShareResult.ok === false) {
      return patchError(siteShareResult.message);
    }
  }

  if (body.gateway?.publicUrl !== undefined) {
    const gw = ensureGateway(config);
    if (body.gateway.publicUrl === null || body.gateway.publicUrl === '') {
      delete gw.publicUrl;
    } else if (typeof body.gateway.publicUrl !== 'string') {
      return patchError('gateway.publicUrl must be a string or null');
    } else {
      const validation = validatePublicUrl(body.gateway.publicUrl);
      if (validation.ok === false) {
        return patchError(`gateway.publicUrl: ${validation.message}`);
      }
      gw.publicUrl = validation.url;
    }
  }

  if (body.gateway?.corsOrigins !== undefined) {
    if (!Array.isArray(body.gateway.corsOrigins)) {
      return patchError('gateway.corsOrigins must be an array');
    }
    const gw = ensureGateway(config);
    gw.corsOrigins = body.gateway.corsOrigins
      .filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      .map((x: string) => x.trim());
  }

  if (body.gateway?.channelConnectDeferMode !== undefined) {
    const mode = body.gateway.channelConnectDeferMode;
    if (mode !== 'auto' && mode !== 'off' && mode !== 'explicit') {
      return patchError('gateway.channelConnectDeferMode must be auto, off, or explicit');
    }
    const gw = ensureGateway(config);
    gw.channelConnectDeferMode = mode;
  }

  if (body.gateway?.channelConnectDeferIds !== undefined) {
    const ids = parseDeferIdList(body.gateway.channelConnectDeferIds);
    if (ids === null) {
      return patchError('gateway.channelConnectDeferIds must be an array of up to 24 strings');
    }
    const gw = ensureGateway(config);
    gw.channelConnectDeferIds = ids;
  }

  if (body.gateway?.channelConnectDeferSkipIds !== undefined) {
    const ids = parseDeferIdList(body.gateway.channelConnectDeferSkipIds);
    if (ids === null) {
      return patchError('gateway.channelConnectDeferSkipIds must be an array of up to 24 strings');
    }
    const gw = ensureGateway(config);
    gw.channelConnectDeferSkipIds = ids;
  }

  return PATCH_OK;
}
