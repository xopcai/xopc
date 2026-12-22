import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MobileChatStartersResponseSchema } from '@xopcai/gateway-contract';

import { openXopcDatabase, closeXopcDatabase } from '../../../../storage/sqlite/index.js';
import { ConfigSchema } from '../../../../config/schema.js';
import * as proactiveHub from '../../../../proactive-hub/index.js';
import * as proactiveMatters from '../../../../proactive-hub/matters.js';
import { flushPulseDigestBatch, saveProactiveItem } from '../../../../proactive-hub/repository.js';
import { TaskRepository } from '../../../../tasks/task-repository.js';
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

  it('deduplicates a project-bound follow-up matter against its proactive inbox item', async () => {
    const ownerId = 'local-owner';
    const now = Date.now();
    const { matter } = proactiveMatters.createOrReuseMatter({
      ownerId,
      conversationId: 'conv-1',
      title: 'Release sign-off',
      goal: 'Track release readiness',
      notifyWhen: 'Approval arrives',
      projectId: 'proj-xopc',
    }, now);
    proactiveMatters.patchMatter(ownerId, matter.id, { expectedRevision: matter.revision, status: 'waiting_user' }, now + 1);
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: `matter:${matter.id}`,
      sourceEventIds: [matter.id],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: matter.title,
      summary: 'Waiting for release sign-off.',
      provenance: {
        source: 'personal:matter',
        eventType: 'matter.update',
        trust: 'system',
        coalescedCount: 1,
        matchedProjectId: 'proj-xopc',
        reason: 'Waiting for release sign-off.',
        evidenceRefs: [`matter:${matter.id}`],
        score: { actionability: 3, urgency: 2, novelty: 2, preparedness: 1, disruptionPenalty: 0, netScore: 14 },
      },
      state: 'ready',
      idempotencyKey: `matter-dedup-${matter.id}`,
      validUntil: now + 3_600_000,
      now,
    });

    const app = createApp({ projects: { total: 1, name: 'XOPC' } });
    const res = await app.request('/api/chat/starters?locale=en');
    const body = (await res.json()) as { ok: boolean; payload: unknown };
    const payload = MobileChatStartersResponseSchema.parse(body.payload);
    expect(payload.cards.filter((c) => c.title === 'Release sign-off')).toHaveLength(1);
  });

  it('returns task-scoped starter cards when taskId is requested', async () => {
    const tasks = new TaskRepository();
    const created = tasks.create({
      title: 'Ship mobile release',
      objective: 'Verify mobile release checklist and ship',
      phase: 'review',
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
    expect(payload.cards.some((c) => c.source === 'task_context' && c.id === `task-review:${created.id}`)).toBe(true);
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
