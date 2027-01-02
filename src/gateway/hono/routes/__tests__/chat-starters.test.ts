import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MobileChatStartersResponseSchema } from '@xopcai/gateway-contract';

import { saveAutomation } from '../../../../automations/storage/index.js';
import { openXopcDatabase, closeXopcDatabase } from '../../../../storage/sqlite/index.js';
import { ConfigSchema } from '../../../../config/schema.js';
import * as proactiveHub from '../../../../proactive-hub/index.js';
import { flushPulseDigestBatch, saveProactiveItem } from '../../../../proactive-hub/repository.js';
import { TaskRepository } from '../../../../tasks/task-repository.js';
import * as userProfile from '../../../../user-model/profile.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { resetChatStartersStoreCatalogCacheForTest } from '../../../chat-starters/store-catalog.js';
import { registerChatStarterRoutes } from '../chat-starters.js';

describe('Chat starter routes', () => {
  beforeEach(() => {
    openXopcDatabase({ path: ':memory:' });
    resetChatStartersStoreCatalogCacheForTest();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));
  });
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
    const connectCard = payload.cards.find((c) => c.id === 'readiness:connect-tools');
    expect(connectCard?.navigateHref).toBe('/capabilities/connections');
    expect(connectCard?.summary).toContain(connectCard?.citations[0]?.anchorText ?? '');
  });

  it('pushes projectId filtering into SQL so project leads are not truncated by >12 global items', async () => {
    const ownerId = 'local-owner';
    const now = Date.now();
    for (let i = 0; i < 15; i += 1) {
      saveProactiveItem({
        ownerId,
        agentId: 'main',
        coalesceKey: `global-${i}`,
        sourceEventIds: [`evt-g-${i}`],
        tier: 'tier_a_inbox',
        category: 'info',
        title: `Global update ${i}`,
        summary: `Global summary ${i}`,
        provenance: {
          source: 'composio:gmail',
          eventType: 'connector.mail',
          trust: 'connector',
          coalescedCount: 1,
          reason: 'Global mail',
          evidenceRefs: [`event:evt-g-${i}`],
          score: { actionability: 2, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 8 },
        },
        state: 'ready',
        idempotencyKey: `global-item-${i}`,
        validUntil: now + 3_600_000,
        now: now + i * 1_000,
      });
    }
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'proj-target-1',
      sourceEventIds: ['evt-p-1'],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: 'Project CI blocked',
      summary: 'PR #99 broke Android build on main.',
      provenance: {
        source: 'composio:github',
        eventType: 'connector.github.pr',
        trust: 'connector',
        coalescedCount: 1,
        matchedProjectId: 'proj-xopc',
        reason: 'CI failure',
        evidenceRefs: ['event:evt-p-1'],
        score: { actionability: 3, urgency: 2, novelty: 1, preparedness: 2, disruptionPenalty: 0, netScore: 13 },
      },
      preparedPayload: {
        verifiedFacts: ['Android CI failed'],
        evidenceRefs: ['event:evt-p-1'],
        citationAnchors: [{ anchorText: 'PR #99', excerpt: 'Android CI failed on commit abc' }],
      },
      state: 'ready',
      idempotencyKey: 'proj-target-1',
      validUntil: now + 3_600_000,
      now: now - 10_000,
    });

    const app = createApp({ projects: { total: 1, name: 'XOPC' } });
    const res = await app.request('/api/chat/starters?locale=en&projectId=proj-xopc');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.cards.map((c) => c.title)).toContain('Project CI blocked');
    const ciCard = payload.cards.find((c) => c.title === 'Project CI blocked');
    expect(ciCard?.citations[0]?.anchorText).toBe('PR #99');
  });

  it('returns task-scoped starter cards when taskId is requested', async () => {
    const tasks = new TaskRepository();
    const created = tasks.create({
      title: 'Ship mobile release',
      objective: 'Verify mobile release checklist and ship',
      status: 'completed',
      agentId: 'main',
    });

    const app = createApp();
    const res = await app.request(`/api/chat/starters?locale=zh&taskId=${encodeURIComponent(created.id)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.scope).toEqual({
      kind: 'task',
      taskId: created.id,
      taskTitle: 'Ship mobile release',
    });
    expect(payload.isColdStart).toBe(false);
    expect(payload.cards.some((c) => c.source === 'task_context' && c.id === `task-closed:${created.id}`)).toBe(true);
    expect(payload.cards[0]?.citations[0]?.href).toBe(`/tasks/${created.id}`);
  });

  it('formats pulse digest titles in English when locale is en', () => {
    const ownerId = 'local-owner';
    const now = Date.now();
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'digest-en-1',
      sourceEventIds: ['evt-d-1'],
      tier: 'tier_b_digest',
      category: 'info',
      title: 'Docs updated',
      summary: 'New release notes published',
      provenance: {
        source: 'web_watch',
        eventType: 'web.changed',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'Digest update',
        evidenceRefs: ['event:evt-d-1'],
        score: { actionability: 1, urgency: 0, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 3 },
      },
      state: 'buffered_digest',
      idempotencyKey: 'digest-en-1',
      validUntil: now + 3_600_000,
      now,
    });
    const digest = flushPulseDigestBatch({ ownerId, agentId: 'main', locale: 'en', now: now + 100 });
    expect(digest?.title).toBe('Pulse digest (1 update)');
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

  it('returns empty cards in project scope when no project-specific leads exist', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ callName: 'Michael' });
    vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
    vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);

    const app = createApp({ projects: { total: 1, name: 'XOPC' } });
    const res = await app.request('/api/chat/starters?locale=zh&projectId=proj-xopc');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.scope).toEqual({ kind: 'project', projectId: 'proj-xopc', projectName: 'XOPC' });
    expect(payload.cards).toEqual([]);
    expect(payload.isColdStart).toBe(false);
  });

  it('returns zero-config Cloud superpower starter cards when running in Cloud Cell mode', async () => {
    const prevCloudCell = process.env.XOPC_CLOUD_CELL;
    process.env.XOPC_CLOUD_CELL = 'true';
    try {
      vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ callName: 'Ada', timezone: 'Asia/Shanghai' });
      vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
      vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);

      // Seed internal system-managed automations (proactivity tick & pulse flush)
      // exactly like a freshly booted Cloud Cell — these must NOT hide cloud:day1-concierge.
      saveAutomation({
        id: 'system-proactivity',
        name: 'AI agent attention checks',
        enabled: true,
        trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 60_000, anchorMs: 1_700_000_000_000 } },
        action: { kind: 'system', capability: 'proactivity.tick' },
        conversationMode: 'continuous',
        delivery: { notificationPolicy: 'none', destinations: [] },
        management: { owner: 'proactivity', editable: ['enabled', 'trigger'], runnable: true, deletable: false },
        state: { nextRunAtMs: Date.now() + 60_000 },
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      });

      const app = createApp();
      const readinessRes = await app.request('/api/chat/welcome-readiness');
      expect(readinessRes.status).toBe(200);
      expect(((await readinessRes.json()) as { payload: { hasAutomations: boolean } }).payload.hasAutomations).toBe(false);

      const res = await app.request('/api/chat/starters?locale=zh');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; payload: unknown };
      const payload = MobileChatStartersResponseSchema.parse(body.payload);
      expect(payload.isColdStart).toBe(true);
      expect(payload.cards.map((c) => c.id)).toEqual([
        'cloud:day1-concierge',
        'cloud:research-note',
        'cloud:scheduled-brief',
        'cloud:one-click-connectors',
      ]);
      // Must never ask Cloud users to configure a web search API key
      expect(payload.cards.some((c) => c.id === 'readiness:web-search')).toBe(false);

      // Once a Cloud user creates a project, Day-1 concierge & other unexplored cards remain, while project starter graduates out
      const warmApp = createApp({ projects: { total: 1, name: 'My Cloud Project' } });
      const warmRes = await warmApp.request('/api/chat/starters?locale=zh');
      expect(warmRes.status).toBe(200);
      const warmPayload = MobileChatStartersResponseSchema.parse(
        ((await warmRes.json()) as { ok: boolean; payload: unknown }).payload,
      );
      expect(warmPayload.cards.map((c) => c.id)).toEqual([
        'cloud:day1-concierge',
        'cloud:research-note',
        'cloud:scheduled-brief',
        'cloud:one-click-connectors',
      ]);
    } finally {
      if (prevCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
      else process.env.XOPC_CLOUD_CELL = prevCloudCell;
    }
  });

  it('serves P0 Store explore cards + P2 personalized starters for established users and supports POST /api/chat/starters/refresh', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({
      callName: 'micjoyce',
      role: 'Senior Engineer',
      timezone: 'Asia/Shanghai',
    });
    vi.spyOn(proactiveHub, 'listProactiveInboxItems').mockReturnValue([]);
    vi.spyOn(proactiveHub, 'listPulseDigests').mockReturnValue([]);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({
        version: '2027.01.02',
        items: [
          {
            id: 'store:ai-architecture-sprint',
            intentKey: 'ai_architecture_sprint',
            tier: 'explore',
            deploymentMode: 'all',
            iconKind: 'code_change',
            title: '商店精选：梳理系统架构瓶颈',
            teaser: '针对当前项目识别性能与可靠性风险',
            summary: '结合 {{projectName}} 梳理系统架构中的关键瓶颈与最小优化路线。',
            ctaLabel: '评估架构',
            prefillPrompt: '围绕 {{projectName}} 帮我评估架构瓶颈和演进优先级。',
            requiredCapabilities: [],
            graduateWhen: [],
            audienceTags: ['engineering'],
            priority: 95,
          },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const config = ConfigSchema.parse({
      gateway: { skillsStoreBaseUrl: 'https://store.example.test' },
      mcp: { servers: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } } },
      tools: { web: { search: { providers: [{ type: 'tavily', apiKey: 'tvly-test-key' }] } } },
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerChatStarterRoutes(app, {
      service: {
        currentConfig: config,
        notesServiceInstance: { listNotes: vi.fn(async () => ({ items: [{ title: 'Design Memo' }], total: 1 })) },
        localApps: { list: vi.fn(() => []) },
        projects: {
          list: vi.fn(() => ({ items: [{ id: 'proj-xopc', name: 'xopc', status: 'active', updatedAt: Date.now() }], total: 1 })),
          getWithDetails: vi.fn((id: string) => (id === 'proj-xopc' ? { id, name: 'xopc' } : undefined)),
        },
        marketplace: { getSkillsApi: () => ({ catalog: [] }) },
      } as never,
      strictRateLimitMiddleware: (async (_c, next) => {
        await next();
      }) as never,
    } as never);

    const res = await app.request('/api/chat/starters?locale=zh&limit=5');
    expect(res.status).toBe(200);
    const payload = MobileChatStartersResponseSchema.parse(
      ((await res.json()) as { payload: unknown }).payload,
    );
    expect(payload.isColdStart).toBe(false);
    expect(payload.catalogSource).toBe('store');
    expect(payload.personalizedCount).toBeGreaterThanOrEqual(1);
    expect(payload.cards.some((c) => c.id === 'personalized:project-next:proj-xopc')).toBe(true);
    expect(payload.cards.some((c) => c.id === 'store:ai-architecture-sprint' && c.prefillPrompt.includes('xopc'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Dismissing all 3 initially surfaced explore cards must backfill with remaining un-dismissed explore cards
    for (const card of payload.cards) {
      const fb = await app.request('/api/chat/starters/feedback', {
        method: 'POST',
        body: JSON.stringify({ cardId: card.id, action: 'less_like_this' }),
      });
      expect(fb.status).toBe(200);
    }
    const afterDismissRes = await app.request('/api/chat/starters?locale=zh&limit=5');
    const afterDismissPayload = MobileChatStartersResponseSchema.parse(
      ((await afterDismissRes.json()) as { payload: unknown }).payload,
    );
    expect(afterDismissPayload.cards.length).toBeGreaterThan(0);
    expect(afterDismissPayload.cards.every((c) => !payload.cards.some((old) => old.id === c.id))).toBe(true);

    // Refresh forces a fresh pull from Store and rotates the explore batch
    const refreshRes = await app.request('/api/chat/starters/refresh?locale=zh&limit=5', { method: 'POST' });
    expect(refreshRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const refreshedPayload = MobileChatStartersResponseSchema.parse(
      ((await refreshRes.json()) as { payload: unknown }).payload,
    );
    expect(refreshedPayload.cards.length).toBeGreaterThan(0);
  });
});
