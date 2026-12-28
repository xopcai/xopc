import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { closeXopcDatabase } from '../../../storage/sqlite/index.js';

import {
  getOAuthProviderCloudSupport,
  isOAuthProviderAllowedInCloudCell,
  isOAuthProviderSupportedInRuntime,
} from '../../../auth/oauth/registry.js';
import { listLocalConnectors } from '../../../connectors/catalog.js';
import { ConfigSchema } from '../../../config/schema.js';
import type { GatewayService } from '../../service.js';
import { createOAuthAsyncHandler } from '../../hono/oauth-async.js';
import { createOAuthHandler } from '../../hono/oauth.js';
import { registerConfigRoutes } from '../../hono/routes/config.js';
import { registerAgentsRoutes } from '../../hono/routes/agents.js';
import { registerDeviceAuthPublicRoutes, registerDeviceRoutes } from '../../hono/routes/devices.js';
import { registerModelsRoutes } from '../../hono/routes/models.js';
import {
  mountAppLazyRoutePrefixes,
  registerAuthenticatedLazyRouteFallback,
  resetLazyRouteBundlesForTests,
} from '../../hono/routes/lazy-fallback.js';
import { registerStatusRoutes } from '../../hono/routes/status.js';
import { readProviderSetupSnapshot, loadProviderSetupSnapshot } from '../../provider-model-setup.js';
import { CLOUD_CELL_UNAVAILABLE_CODE } from '../cloud-cell-guard.js';

describe('Cloud Cell surface guards (XOPC_CLOUD_CELL=true)', () => {
  const originalCloudCell = process.env.XOPC_CLOUD_CELL;

  beforeAll(() => initializeTestAgentCatalog());
  afterAll(() => closeXopcDatabase());

  afterEach(() => {
    if (originalCloudCell === undefined) {
      delete process.env.XOPC_CLOUD_CELL;
    } else {
      process.env.XOPC_CLOUD_CELL = originalCloudCell;
    }
    resetLazyRouteBundlesForTests();
    vi.restoreAllMocks();
  });

  it('rejects local-host and self-hosted lazy route bundles with 403 in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const authenticated = new Hono();
    const app = new Hono();
    const deps = {
      service: {} as GatewayService,
      strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
    } as never;

    registerAuthenticatedLazyRouteFallback(authenticated, deps);
    mountAppLazyRoutePrefixes(app, { service: {} as GatewayService, deps });

    const blockedAuthenticatedPaths = [
      '/api/update/status',
      '/api/host/fs/list',
      '/api/runtime-tools/status',
      '/api/imports/sources',
      '/api/tunnel/status',
      '/api/p2p-link/status',
      '/api/exposure/status',
      '/api/logs',
      '/api/observability/traces',
      '/api/mcp-server/overview',
      '/api/browser/setup',
      '/api/browser/playwright/install/stream',
      '/api/desktop/power-state',
      '/api/desktop-host/status',
    ];

    for (const path of blockedAuthenticatedPaths) {
      const res = await authenticated.request(path);
      expect(res.status, `expected 403 for ${path}`).toBe(403);
      await expect(res.json()).resolves.toMatchObject({
        ok: false,
        code: CLOUD_CELL_UNAVAILABLE_CODE,
      });
    }

    const mcpRes = await app.request('/mcp');
    expect(mcpRes.status).toBe(403);
    await expect(mcpRes.json()).resolves.toMatchObject({
      ok: false,
      code: CLOUD_CELL_UNAVAILABLE_CODE,
    });
  });

  it('blocks gateway restart and runtime shutdown in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const app = new Hono();
    registerStatusRoutes(app, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      service: {
        triggerGatewayProcessRestart: vi.fn(),
        triggerGracefulShutdown: vi.fn(),
        getHealth: () => ({}),
      },
    } as never);

    const restartRes = await app.request('/api/gateway/restart', { method: 'POST' });
    expect(restartRes.status).toBe(403);
    await expect(restartRes.json()).resolves.toMatchObject({
      ok: false,
      code: CLOUD_CELL_UNAVAILABLE_CODE,
    });

    const shutdownRes = await app.request('/api/runtime/shutdown', { method: 'POST' });
    expect(shutdownRes.status).toBe(403);
  });

  it('blocks self-hosted config patches, cors discovery, and auth secret reveal in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const app = new Hono();
    const saveConfig = vi.fn(async () => ({ saved: true }));
    const service = {
      currentConfig: ConfigSchema.parse({}),
      saveConfig,
      emit: vi.fn(),
    } as unknown as GatewayService;

    registerConfigRoutes(app, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      service,
    } as never);

    expect((await app.request('/api/gateway/cors-origin-candidates')).status).toBe(403);
    expect((await app.request('/api/gateway/reveal-auth-secret/token', { method: 'POST' })).status).toBe(403);

    const forbiddenBodies = [
      { update: { auto: { enabled: true } } },
      { tunnel: { enabled: true } },
      { browser: { enabled: true, driver: { kind: 'cdp', endpoint: 'http://127.0.0.1:9222' } } },
      { gateway: { outboundProxy: { mode: 'direct' } } },
      { gateway: { security: { strict: false } } },
      { gateway: { port: 19999 } },
      { mcp: { servers: { local: { command: 'npx', args: ['-y', 'demo'] } } } },
      { mcp: { servers: { localStdio: { transport: 'stdio' } } } },
    ];

    for (const body of forbiddenBodies) {
      const res = await app.request('/api/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status, `expected 403 for ${JSON.stringify(body)}`).toBe(403);
      await expect(res.json()).resolves.toMatchObject({
        ok: false,
        code: CLOUD_CELL_UNAVAILABLE_CODE,
      });
    }
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('enforces Cloud OAuth policy (blocks loopback & edge-managed OAuth, allows device-code providers)', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';

    expect(getOAuthProviderCloudSupport('openai')).toBe('unsupported');
    expect(getOAuthProviderCloudSupport('anthropic')).toBe('unsupported');
    expect(getOAuthProviderCloudSupport('google-ai-ultra')).toBe('unsupported');
    expect(getOAuthProviderCloudSupport('google-gemini-cli')).toBe('unsupported');
    expect(getOAuthProviderCloudSupport('xopc-cloud')).toBe('edge_managed');
    expect(getOAuthProviderCloudSupport('xopc-share')).toBe('edge_managed');
    expect(getOAuthProviderCloudSupport('xopc-tunnel')).toBe('unsupported');
    expect(getOAuthProviderCloudSupport('github-copilot')).toBe('device_code');
    expect(getOAuthProviderCloudSupport('kimi-coding')).toBe('device_code');

    expect(isOAuthProviderAllowedInCloudCell('openai')).toBe(false);
    expect(isOAuthProviderAllowedInCloudCell('github-copilot')).toBe(true);
    expect(isOAuthProviderAllowedInCloudCell('kimi-coding')).toBe(true);
    expect(isOAuthProviderSupportedInRuntime('openai')).toBe(false);
    expect(isOAuthProviderSupportedInRuntime('github-copilot')).toBe(true);

    const service = { currentConfig: ConfigSchema.parse({}) } as GatewayService;
    const asyncHandler = createOAuthAsyncHandler(service);
    const syncHandler = createOAuthHandler(service);

    for (const provider of ['openai', 'anthropic', 'google-ai-ultra', 'google-gemini-cli', 'xopc-cloud', 'xopc-share', 'xopc-tunnel']) {
      const asyncRes = await asyncHandler.request('/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      expect(asyncRes.status, `async OAuth start should reject ${provider}`).toBe(403);
      await expect(asyncRes.json()).resolves.toMatchObject({
        ok: false,
        code: 'oauth_unavailable_in_cloud',
      });

      const syncRes = await syncHandler.request('/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      expect(syncRes.status, `sync OAuth start should reject ${provider}`).toBe(403);
    }

    const revokeCloudRes = await syncHandler.request('/xopc-cloud', { method: 'DELETE' });
    expect(revokeCloudRes.status).toBe(403);

    const listRes = await syncHandler.request('/');
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { payload: { providers: Array<{ id: string }> } };
    expect(listed.payload.providers.map((p) => p.id).sort()).toEqual(['github-copilot', 'kimi-coding']);
  });

  it('hides local-files and filesystem builtin connectors in Cloud Cell mode', () => {
    delete process.env.XOPC_CLOUD_CELL;
    expect(listLocalConnectors().map((c) => c.id)).toContain('local-files');
    expect(listLocalConnectors().map((c) => c.id)).toContain('filesystem');

    process.env.XOPC_CLOUD_CELL = 'true';
    expect(listLocalConnectors().map((c) => c.id)).not.toContain('local-files');
    expect(listLocalConnectors().map((c) => c.id)).not.toContain('filesystem');
  });

  it('disables loopback OAuth in provider setup snapshots and blocks private model discovery SSRF in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';

    const openaiSnapshot = readProviderSetupSnapshot('openai', false, ConfigSchema.parse({}));
    expect(openaiSnapshot.profile.credential).toBe('api-key');
    await expect(loadProviderSetupSnapshot('google-ai-ultra', ConfigSchema.parse({}))).rejects.toThrow(
      /not available in XOPC Cloud/i,
    );

    const app = new Hono();
    registerModelsRoutes(app, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      service: {
        currentConfig: ConfigSchema.parse({}),
        isGatewayReady: () => true,
        getModelCatalogSync: () => ({
          refreshProviders: vi.fn(),
          refreshNow: vi.fn(),
          getStatus: vi.fn(),
        }),
      },
    } as never);

    for (const baseUrl of ['http://127.0.0.1:18799/internal/diagnostics', 'http://169.254.169.254/latest/meta-data']) {
      const res = await app.request('/api/models-json/discover-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: 'custom', baseUrl, api: 'openai-completions' }),
      });
      expect(res.status, `expected 403 SSRF block for ${baseUrl}`).toBe(403);
    }
  });

  it('blocks external coding agent execution creation/patching and runtime-models in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const app = new Hono();
    registerAgentsRoutes(app, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      service: {
        currentConfig: ConfigSchema.parse({}),
        refreshAgentCatalog: vi.fn(),
      },
    } as never);

    const createRes = await app.request('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: { name: 'External' },
        execution: { kind: 'claude' },
      }),
    });
    expect(createRes.status).toBe(403);

    const patchRes = await app.request('/api/agents/main', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ execution: { kind: 'codex' } }),
    });
    expect(patchRes.status).toBe(403);

    const runtimeModelsRes = await app.request('/api/agents/main/runtime-models');
    expect(runtimeModelsRes.status).toBe(403);
  });

  it('blocks self-hosted device-pairing and local gateway auth routes in Cloud Cell mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const publicApp = new Hono();
    registerDeviceAuthPublicRoutes(publicApp);

    const authApp = new Hono();
    registerDeviceRoutes(authApp, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      service: {
        currentConfig: ConfigSchema.parse({}),
      },
    } as never);

    const publicCases: Array<[string, string]> = [
      ['POST', '/api/gateway-identity/challenge'],
      ['POST', '/api/device-auth/refresh'],
      ['POST', '/api/device-auth/execution-stops'],
      ['POST', '/api/device-pairing/probe'],
      ['POST', '/api/device-pairing/requests'],
      ['POST', '/api/device-pairing/requests/req-1/status'],
      ['POST', '/api/device-pairing/requests/req-1/complete'],
      ['POST', '/api/device-pairing/requests/req-1/cancel'],
    ];

    for (const [method, path] of publicCases) {
      const res = await publicApp.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(res.status, `expected 403 for ${method} ${path}`).toBe(403);
      expect(await res.json()).toMatchObject({
        ok: false,
        code: CLOUD_CELL_UNAVAILABLE_CODE,
        error: CLOUD_CELL_UNAVAILABLE_CODE,
      });
    }

    const authCases: Array<[string, string]> = [
      ['GET', '/api/device-pairing/readiness'],
      ['POST', '/api/device-pairing/setups'],
      ['GET', '/api/device-pairing/setups/setup-1'],
      ['DELETE', '/api/device-pairing/setups/setup-1'],
      ['POST', '/api/device-pairing/requests/req-1/decision'],
    ];

    for (const [method, path] of authCases) {
      const res = await authApp.request(path, {
        method,
        ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
      });
      expect(res.status, `expected 403 for ${method} ${path}`).toBe(403);
      expect(await res.json()).toMatchObject({
        ok: false,
        code: CLOUD_CELL_UNAVAILABLE_CODE,
        error: CLOUD_CELL_UNAVAILABLE_CODE,
      });
    }
  });
});
