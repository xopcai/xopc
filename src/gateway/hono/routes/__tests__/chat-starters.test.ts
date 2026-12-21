import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MobileChatStartersResponseSchema } from '@xopcai/gateway-contract';

import { openXopcDatabase, closeXopcDatabase } from '../../../../storage/sqlite/index.js';
import { ConfigSchema } from '../../../../config/schema.js';
import * as proactiveHub from '../../../../proactive-hub/index.js';
import * as proactiveMatters from '../../../../proactive-hub/matters.js';
import * as userProfile from '../../../../user-model/profile.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { registerChatStarterRoutes } from '../chat-starters.js';

describe('Chat starter routes', () => {
  beforeEach(() => { openXopcDatabase({ path: ':memory:' }); });
  afterEach(() => {
    closeXopcDatabase();
    vi.restoreAllMocks();
  });

  function createApp(overrides: {
    config?: Record<string, unknown>;
    projects?: { total: number; name?: string };
  } = {}) {
    const config = ConfigSchema.parse(overrides.config ?? {});
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerChatStarterRoutes(app, {
      service: {
        currentConfig: config,
        notesServiceInstance: { listNotes: vi.fn(async () => ({ items: [], total: 0 })) },
        localApps: { list: vi.fn(() => []) },
        projects: {
          list: vi.fn(() => ({ items: [], total: overrides.projects?.total ?? 0 })),
          getWithDetails: vi.fn((id: string) => (overrides.projects?.name ? { id, name: overrides.projects.name } : undefined)),
        },
        marketplace: { getSkillsApi: () => ({ catalog: [] }) },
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
    const res = await app.request('/api/chat/starters?locale=zh');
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

  it('temporarily hides snoozed starter cards across requests without permanently dismissing them', async () => {
    const app = createApp();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const list = async () => (await (await app.request('/api/chat/starters')).json()).payload.cards.map((card: { id: string }) => card.id);
    const [cardId] = await list();
    expect(cardId).toBeTruthy();
    const feedback = await app.request('/api/chat/starters/feedback', {
      method: 'POST', body: JSON.stringify({ cardId, action: 'snoozed' }),
    });
    expect(feedback.status).toBe(200);
    expect(await list()).not.toContain(cardId);
    clock.mockReturnValue(now + 4 * 3_600_000);
    expect(await list()).toContain(cardId);
  });

  it('keeps follow-ups active on temporary feedback and requires a current revision for completion', async () => {
    const app = createApp();
    const ownerId = 'local-owner';
    const { matter } = proactiveMatters.createOrReuseMatter({
      ownerId, conversationId: 'fixture', title: 'Release', goal: 'Track releases', notifyWhen: 'A new release appears',
    });
    const feedback = (action: string, expectedRevision?: number) => app.request('/api/chat/starters/feedback', {
      method: 'POST', body: JSON.stringify({ cardId: `matter:${matter.id}`, action, expectedRevision }),
    });
    expect((await feedback('approve')).status).toBe(400);
    expect((await feedback('snoozed')).status).toBe(200);
    expect((await feedback('less_like_this')).status).toBe(200);
    expect((await feedback('already_done')).status).toBe(400);
    expect((await feedback('already_done', matter.revision + 1)).status).toBe(409);
    expect(proactiveMatters.getMatter(ownerId, matter.id)?.status).toBe('active');
    expect((await feedback('already_done', matter.revision)).status).toBe(200);
    expect(proactiveMatters.getMatter(ownerId, matter.id)?.status).toBe('resolved');
  });

  it('returns empty cards in project scope when no project-specific leads exist', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ callName: 'Michael' });
    vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
    vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);
    vi.spyOn(proactiveMatters, 'listMatters').mockReturnValue([]);

    const app = createApp({ projects: { total: 1, name: 'XOPC' } });
    const res = await app.request('/api/chat/starters?locale=zh&projectId=proj-xopc');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.scope).toEqual({ kind: 'project', projectId: 'proj-xopc', projectName: 'XOPC' });
    expect(payload.cards).toEqual([]);
    expect(payload.isColdStart).toBe(false);
  });
});
