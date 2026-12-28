import type { Context, Hono } from 'hono';

import { withGatewayConfigWriteLock } from '../lib/config-write-lock.js';

import type { Config } from '../../../config/schema.js';
import { loadModelsJson } from '../../../config/models-json.js';
import { getTunnelService } from '../../../tunnel/tunnel-service.js';
import { resolveGatewayEffectiveHost } from '../../../config/gateway-bind.js';
import { enumerateLanGatewayCandidates, isAllInterfacesHost, isLoopbackHost, resolveGatewayServiceListenPort } from '../../host.js';
import { buildSafeWebConfigPayload } from '../lib/config-payload.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { cloudCellUnavailableResponse } from '../../security/cloud-cell-guard.js';
import { voiceSettingsRevisions, VOICE_SETTING_SCOPES, type VoiceSettingScope } from '../lib/voice-settings-revisions.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import {
  applyChannelsPatch,
  applyGatewayPatch,
  applyMiscPatch,
  validateGatewayAfterPatch,
} from './config-patch/index.js';

function localeFromRequest(c: { req: { query(name: string): string | undefined; header(name: string): string | undefined } }): string | undefined {
  return c.req.query('locale') ?? c.req.header('X-XOPC-Locale') ?? c.req.header('Accept-Language')?.split(',')[0];
}

const CLOUD_CELL_FORBIDDEN_GATEWAY_KEYS = new Set([
  'bind',
  'customBindHost',
  'port',
  'auth',
  'trustedProxies',
  'allowRealIpFallback',
  'dangerouslyAllowHostHeaderOriginFallback',
  'outboundProxy',
  'security',
  'tailscale',
  'publicUrl',
  'corsOrigins',
  'channelConnectDeferMode',
  'channelConnectDeferIds',
  'channelConnectDeferSkipIds',
]);

function findCloudCellForbiddenConfigPatch(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.tunnel !== undefined) return 'Tunnel configuration';
  if (record.update !== undefined) return 'Software update configuration';
  if (record.browser !== undefined) return 'Host browser driver configuration';
  if (record.gateway && typeof record.gateway === 'object' && !Array.isArray(record.gateway)) {
    const gatewayKeys = Object.keys(record.gateway as Record<string, unknown>);
    const blocked = gatewayKeys.find((key) => CLOUD_CELL_FORBIDDEN_GATEWAY_KEYS.has(key));
    if (blocked) return `Gateway ${blocked} configuration`;
  }
  if (record.mcp && typeof record.mcp === 'object' && !Array.isArray(record.mcp)) {
    const servers = (record.mcp as { servers?: unknown }).servers;
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
      for (const server of Object.values(servers as Record<string, unknown>)) {
        if (
          server
          && typeof server === 'object'
          && (
            typeof (server as { command?: unknown }).command === 'string'
            || (server as { transport?: unknown }).transport === 'stdio'
          )
        ) {
          return 'Local stdio MCP servers';
        }
      }
    }
  }
  return null;
}

export function registerConfigRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  authenticated.post('/api/config/reload', strictRateLimitMiddleware, async (c) => {
    const result = await service.reloadConfig();
    return c.json({ ok: true, payload: result });
  });

  authenticated.get('/api/config', async (c) => {
    const safeConfig = await buildSafeWebConfigPayload(service, { locale: localeFromRequest(c) });
    return c.json({ ok: true, payload: { config: safeConfig } });
  });

  authenticated.get('/api/gateway/cors-origin-candidates', (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'LAN CORS origin discovery');
    }
    const listenPort = deps.gatewayListener?.port ?? resolveGatewayServiceListenPort(service);
    const listenHost = deps.gatewayListener?.host ?? resolveGatewayEffectiveHost(service.currentConfig);
    const requestedPort = Number(c.req.query('port'));
    const port = Number.isInteger(requestedPort) && requestedPort >= 1 && requestedPort <= 65535
      ? requestedPort
      : service.currentConfig.gateway?.port ?? 18790;
    const candidates = enumerateLanGatewayCandidates(port);
    const listenerCandidates = port === listenPort ? candidates : enumerateLanGatewayCandidates(listenPort);
    const localOnly = isLoopbackHost(listenHost) || listenHost.startsWith('127.');
    return c.json({
      ok: true,
      payload: {
        candidates,
        listener: {
          port: listenPort,
          localOnly,
          configuredForLan: service.currentConfig.gateway?.bind === 'lan',
          lanCandidates: listenerCandidates.filter((candidate) => (
            isAllInterfacesHost(listenHost) || candidate.address === listenHost
          )),
        },
      },
    });
  });

  // Validate section patches on an isolated copy, then persist once. The shared
  // HTTP write lock also covers MCP draft commits so read/merge/write stays ordered.
  authenticated.patch('/api/config', strictRateLimitMiddleware, async (c) => withGatewayConfigWriteLock(service, async () => {
    const body = await c.req.json();
    if (isCloudCellMode()) {
      const blockedFeature = findCloudCellForbiddenConfigPatch(body);
      if (blockedFeature) {
        return cloudCellUnavailableResponse(c, blockedFeature);
      }
    }
    const expectedConfig = structuredClone(service.currentConfig);
    const config: Config = structuredClone(expectedConfig) as Config;
    if (body.expectedVoiceRevision !== undefined) {
      const guard = body.expectedVoiceRevision;
      if (!guard || typeof guard !== 'object' || !VOICE_SETTING_SCOPES.includes(guard.capability) || typeof guard.revision !== 'string' || !/^[a-f0-9]{64}$/.test(guard.revision)) {
        return c.json({ ok: false, error: 'Invalid voice settings revision' }, 400);
      }
      if (voiceSettingsRevisions(expectedConfig)[guard.capability as VoiceSettingScope] !== guard.revision) {
        return c.json({ ok: false, error: 'Voice settings changed. Reload before saving to preserve the current model.' }, 409);
      }
    }
    applyChannelsPatch(config, body);

    const gatewayResult = applyGatewayPatch(config, body);
    if (gatewayResult.ok === false) {
      return c.json({ ok: false, error: gatewayResult.error }, gatewayResult.status as 400 | 500);
    }

    const miscResult = await applyMiscPatch(config, body);
    if (miscResult.ok === false) {
      return c.json({ ok: false, error: miscResult.error }, miscResult.status as 400 | 403 | 500);
    }

    const finalGwCheck = validateGatewayAfterPatch(config, body);
    if (finalGwCheck.ok === false) {
      return c.json({ ok: false, error: finalGwCheck.error }, finalGwCheck.status as 400 | 500);
    }

    const clearsTunnelRegistrationSecret =
      body?.tunnel &&
      typeof body.tunnel === 'object' &&
      !Array.isArray(body.tunnel) &&
      body.tunnel.registrationSecret === null;
    if (clearsTunnelRegistrationSecret) {
      try {
        await getTunnelService().stop();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: `Failed to stop tunnel before clearing key: ${message}` }, 500);
      }
    }

    const result = await service.saveConfig(config, expectedConfig);
    if (!result.saved) {
      return c.json({ ok: false, error: result.error }, result.conflict ? 409 : 500);
    }
    if (body.providers) {
      service.emit('provider.auth.changed', {});
      const { config: models } = loadModelsJson();
      if (Object.keys(body.providers).some(id => models.providers?.[id]?.modelDiscovery?.enabled)) {
        void service.getModelCatalogSync().refreshProviders().catch(() => {});
      }
    }
    const safeConfig = await buildSafeWebConfigPayload(service, { locale: localeFromRequest(c) });
    return c.json({ ok: true, payload: { config: safeConfig } });
  }));

  const revealGatewayAuthSecretHandler = async (c: Context) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Gateway auth secret reveal');
    }
    const value = c.req.param('field');
    const field = value === 'token' || value === 'password' ? value : null;
    if (!field) {
      return c.json({ ok: false, error: { message: 'field must be token or password' } }, 400);
    }
    const config = service.currentConfig as Config;
    const secret =
      field === 'token'
        ? config.gateway?.auth?.token?.trim() || null
        : config.gateway?.auth?.password?.trim() || null;
    return c.json({
      ok: true,
      payload: { field, secret, source: secret ? ('config' as const) : ('none' as const) },
    });
  };

  authenticated.post(
    '/api/gateway/reveal-auth-secret/:field',
    strictRateLimitMiddleware,
    revealGatewayAuthSecretHandler,
  );

  /** POST /api/tools/web/reveal-search-api-key — plaintext search provider apiKey by index. */
  authenticated.post('/api/tools/web/reveal-search-api-key', strictRateLimitMiddleware, async (c) => {
    let index = -1;
    try {
      const body = await c.req.json();
      if (body && typeof body === 'object' && typeof (body as { index?: unknown }).index === 'number') {
        index = Math.floor((body as { index: number }).index);
      }
    } catch {
      index = -1;
    }
    const providers = service.currentConfig.tools?.web?.search?.providers ?? [];
    if (index < 0 || index >= providers.length) {
      return c.json({ ok: false, error: { message: 'Invalid provider index' } }, 400);
    }
    const apiKey = providers[index]?.apiKey?.trim() || null;
    return c.json({
      ok: true,
      payload: { index, apiKey, source: apiKey ? ('config' as const) : ('none' as const) },
    });
  });
}
