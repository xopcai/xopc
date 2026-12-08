import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import * as providers from '../../../../providers/index.js';
import { getModelCatalogStore, resetModelCatalogStore } from '../../../../providers/model-catalog-store.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { registerHomeRoutes } from '../home.js';

describe('GET /api/home/welcome-readiness', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetModelCatalogStore();
  });

  it('reports real cloud web search, connected tools, skills, and workspace usage', async () => {
    const config = ConfigSchema.parse({
      browser: { enabled: true },
      mcp: { servers: { github: { url: 'https://mcp.example.test' } } },
    });

    vi.spyOn(providers, 'getProviderAuthState').mockResolvedValue({
      provider: 'xopc-cloud',
      configured: true,
      authStatus: 'connected',
      authMode: 'oauth',
    } as Awaited<ReturnType<typeof providers.getProviderAuthState>>);

    getModelCatalogStore().saveSource('xopc-cloud', {
      providerId: 'xopc-cloud',
      baseUrl: 'https://cloud.example.test/v1',
      api: 'openai-completions',
      etag: 'etag-1',
      recommendedModel: 'auto',
      lastSuccessAt: Date.now(),
      models: [],
      search: { endpoint: '/search', maxResults: 10 },
    });

    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerHomeRoutes(app, {
      service: {
        currentConfig: config,
        notesServiceInstance: { listNotes: vi.fn(async () => ({ items: [], total: 3 })) },
        localApps: { list: vi.fn(() => [{ id: 'app-1' }]) },
        projects: { list: vi.fn(() => ({ items: [], total: 2 })) },
        marketplace: {
          getSkillsApi: () => ({
            catalog: [
              { directoryId: 'builtin-skill', source: 'builtin', enabled: true },
              { directoryId: 'my-skill', source: 'global', enabled: true },
            ],
          }),
        },
        homeIntelligence: {
          getAdvisor: vi.fn(),
          getObservation: vi.fn(),
          followUps: { list: vi.fn(() => []), create: vi.fn(), command: vi.fn() },
        },
      } as never,
      strictRateLimitMiddleware: (async (_c, next) => {
        await next();
      }) as never,
    } as never);

    const response = await app.request('/api/home/welcome-readiness');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; payload: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(body.payload).toMatchObject({
      hasWebSearch: true,
      hasConnectedTools: true,
      hasBrowser: true,
      hasCustomSkills: true,
      hasNotes: true,
      hasLocalApps: true,
      hasProjects: true,
    });
  });
});
