import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileChatStartersResponseSchema } from '@xopcai/gateway-contract';

import { ConfigSchema } from '../../../../config/schema.js';
import * as proactiveHub from '../../../../proactive-hub/index.js';
import * as proactiveMatters from '../../../../proactive-hub/matters.js';
import * as userProfile from '../../../../user-model/profile.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { registerHomeRoutes } from '../home.js';

describe('GET /api/home/starters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createApp(overrides: {
    advisor?: unknown;
    config?: Record<string, unknown>;
    projects?: { total: number; name?: string };
  } = {}) {
    const config = ConfigSchema.parse(overrides.config ?? {});
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerHomeRoutes(app, {
      service: {
        currentConfig: config,
        notesServiceInstance: { listNotes: vi.fn(async () => ({ items: [], total: 0 })) },
        localApps: { list: vi.fn(() => []) },
        projects: {
          list: vi.fn(() => ({ items: [], total: overrides.projects?.total ?? 0 })),
          getWithDetails: vi.fn((id: string) => (overrides.projects?.name ? { id, name: overrides.projects.name } : undefined)),
        },
        marketplace: { getSkillsApi: () => ({ catalog: [] }) },
        homeIntelligence: {
          getAdvisor: vi.fn(() => overrides.advisor ?? { state: 'quiet', reason: 'no_change' }),
          getObservation: vi.fn(),
          followUps: { list: vi.fn(() => []), create: vi.fn(), command: vi.fn() },
        },
      } as never,
      strictRateLimitMiddleware: (async (_c, next) => {
        await next();
      }) as never,
    } as never);
    return app;
  }

  it('returns cold-start readiness cards and greeting callName for an unconfigured new user', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ callName: 'Michael', timezone: 'Asia/Shanghai' });
    vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
    vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);
    vi.spyOn(proactiveMatters, 'listMatters').mockReturnValue([]);

    const app = createApp();
    const res = await app.request('/api/home/starters?locale=zh');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    expect(body.ok).toBe(true);
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.greeting.callName).toBe('Michael');
    expect(payload.isColdStart).toBe(true);
    expect(payload.cards.length).toBeGreaterThanOrEqual(1);
    expect(payload.cards.length).toBeLessThanOrEqual(2);
    expect(payload.cards.every((c) => c.source === 'welcome_readiness')).toBe(true);
  });

  it('returns empty cards in project scope when no project-specific leads exist', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ callName: 'Michael' });
    vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
    vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);
    vi.spyOn(proactiveMatters, 'listMatters').mockReturnValue([]);

    const app = createApp({ projects: { total: 1, name: 'XOPC' } });
    const res = await app.request('/api/home/starters?locale=zh&projectId=proj-xopc');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.scope).toEqual({ kind: 'project', projectId: 'proj-xopc', projectName: 'XOPC' });
    expect(payload.cards).toEqual([]);
    expect(payload.isColdStart).toBe(false);
  });
});
