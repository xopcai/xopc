import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutomationIdeasResponseSchema } from '@xopcai/gateway-contract';

import { resetAutomationIdeasStoreCatalogCacheForTest } from '../../../../automations/ideas/store-catalog.js';
import { saveAutomation } from '../../../../automations/storage/index.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/index.js';
import * as userProfile from '../../../../user-model/profile.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { registerAutomationRoutes } from '../automations.js';

describe('Automation ideas routes (P0-P2)', () => {
  beforeEach(() => {
    openXopcDatabase({ path: ':memory:' });
    resetAutomationIdeasStoreCatalogCacheForTest();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));
  });

  afterEach(() => {
    closeXopcDatabase();
    vi.restoreAllMocks();
  });

  function createApp() {
    const config = ConfigSchema.parse({});
    const createdAutomations: unknown[] = [];
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'owner', principalId: 'local-owner', scopes: ['gateway.admin'] });
      await next();
    });
    const createImpl = vi.fn((input: Record<string, unknown>) => {
      const now = Date.now();
      const created = {
        id: 'auto-created-1',
        name: input.name,
        description: input.description,
        projectId: input.projectId,
        enabled: input.enabled ?? true,
        trigger: input.trigger,
        action: input.action,
        delivery: input.delivery ?? { notificationPolicy: 'attention', destinations: [{ key: 'gateway', kind: 'gateway_event' }] },
        state: {},
        createdAtMs: now,
        updatedAtMs: now,
      };
      createdAutomations.push(created);
      return created;
    });
    const automationServiceInstance = {
      bindConversationDelivery: vi.fn((delivery: unknown) => delivery),
      refreshSchedule: vi.fn(),
      createAtomically: createImpl,
      create: vi.fn(async (input: Record<string, unknown>) => createImpl(input)),
      list: vi.fn(async () => []),
      get: vi.fn(async () => null),
    };
    registerAutomationRoutes(app, {
      service: {
        currentConfig: config,
        automationServiceInstance,
        notesServiceInstance: { listNotes: vi.fn(async () => ({ items: [{ title: 'Architecture Notes' }, { title: 'Weekly Reading' }], total: 2 })) },
        projects: {
          list: vi.fn(() => ({ items: [{ id: 'proj-xopc', name: 'xopc', updatedAt: Date.now() }], total: 1 })),
          get: vi.fn((id: string) => (id === 'proj-xopc' ? { id: 'proj-xopc', name: 'xopc' } : undefined)),
          getWithDetails: vi.fn((id: string) => (id === 'proj-xopc' ? { id: 'proj-xopc', name: 'xopc' } : undefined)),
        },
      } as never,
      strictRateLimitMiddleware: (async (_c, next) => {
        await next();
      }) as never,
    } as never);
    return { app, automationServiceInstance, createdAutomations };
  }

  it('returns ranked personalized and built-in ideas and deduplicates existing morning automation', async () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({
      callName: 'micjoyce',
      role: 'Engineer',
      timezone: 'Asia/Shanghai',
    });

    const now = Date.now();
    saveAutomation({
      id: 'existing-morning',
      name: '今日到期与逾期任务 · 3 件重点',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '30 8 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent', instruction: '每天早上 8:30 梳理今天到期和逾期的任务' },
      delivery: { notificationPolicy: 'attention', destinations: [{ key: 'gateway', kind: 'gateway_event' }] },
      state: {},
      createdAtMs: now,
      updatedAtMs: now,
    });

    const { app } = createApp();
    const res = await app.request('/api/automations/ideas?locale=zh&limit=3');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; payload: unknown };
    expect(json.ok).toBe(true);
    const payload = AutomationIdeasResponseSchema.parse(json.payload);

    expect(payload.featured.length).toBe(3);
    expect(payload.featured.map((i) => i.intentKey)).not.toContain('morning_briefing');
    expect(payload.personalizedCount).toBeGreaterThanOrEqual(1);
    expect(payload.featured[0]?.source).toBe('personalized');
  });

  it('supports feedback dismissal and one-click activate creation', async () => {
    const { app, automationServiceInstance } = createApp();

    const firstRes = await app.request('/api/automations/ideas?locale=zh&limit=3');
    const firstPayload = AutomationIdeasResponseSchema.parse(((await firstRes.json()) as { payload: unknown }).payload);
    const dismissTarget = firstPayload.featured[0]!;

    const fbRes = await app.request('/api/automations/ideas/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ideaId: dismissTarget.id, intentKey: dismissTarget.intentKey, action: 'dismiss' }),
    });
    expect(fbRes.status).toBe(200);

    const secondRes = await app.request('/api/automations/ideas?locale=zh&limit=3');
    const secondPayload = AutomationIdeasResponseSchema.parse(((await secondRes.json()) as { payload: unknown }).payload);
    expect(secondPayload.featured.some((item) => item.id === dismissTarget.id)).toBe(false);

    const activateTarget = secondPayload.catalog.find((item) => item.draft) ?? secondPayload.featured[0]!;
    const activateRes = await app.request('/api/automations/ideas/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ideaId: activateTarget.id,
        intentKey: activateTarget.intentKey,
        draft: {
          name: activateTarget.draft?.name ?? activateTarget.title,
          cron: activateTarget.draft?.cron ?? '0 10 * * 1',
          tz: 'Asia/Shanghai',
          instruction: activateTarget.draft?.instruction ?? activateTarget.prompt,
        },
      }),
    });
    expect(activateRes.status).toBe(201);
    expect(automationServiceInstance.createAtomically).toHaveBeenCalledTimes(1);

    // Accepted idea should now be graduated from subsequent lists
    const thirdRes = await app.request('/api/automations/ideas?locale=zh&limit=3');
    const thirdPayload = AutomationIdeasResponseSchema.parse(((await thirdRes.json()) as { payload: unknown }).payload);
    expect(thirdPayload.catalog.some((item) => item.id === activateTarget.id)).toBe(false);
  });
});
