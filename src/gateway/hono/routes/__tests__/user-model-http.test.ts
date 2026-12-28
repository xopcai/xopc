import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/index.js';
import { auth } from '../../middleware/auth.js';
import { registerAuthenticatedLazyRouteFallback, resetLazyRouteBundlesForTests, getLoadedLazyRouteBundleIdsForTests } from '../lazy-fallback.js';

describe('user-model routes through authenticated Gateway HTTP', () => {
  let server: ReturnType<typeof serve>;
  let origin: string;
  beforeEach(async () => {
    resetXopcDatabaseSingletonForTest();
    resetLazyRouteBundlesForTests();
    openXopcDatabase({ path: ':memory:' });
    const app = new Hono();
    app.use(auth({ getResolvedAuth: () => ({ mode: 'token', token: 'memory-test-token', allowTailscale: false }) }));
    registerAuthenticatedLazyRouteFallback(app, {
      service: { currentConfig: ConfigSchema.parse({}) },
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);
    await new Promise<void>((resolve) => { server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve()); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetLazyRouteBundlesForTests();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });
  const request = (path: string, method = 'GET', body?: unknown) => fetch(`${origin}${path}`, {
    method, headers: { authorization: 'Bearer memory-test-token', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it('serves profile, about view, and rejects retired assertion and knowledge-memory endpoints', async () => {
    expect((await fetch(`${origin}/api/user-model/profile`, { method: 'PATCH' })).status).toBe(401);
    const patched = await request('/api/user-model/profile', 'PATCH', { callName: 'Mic', timezone: 'Asia/Shanghai' });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({ profile: { callName: 'Mic', timezone: 'Asia/Shanghai' } });

    const about = await (await request('/api/user-model?view=about')).json();
    expect(about).not.toHaveProperty('observations');
    expect(about).not.toHaveProperty('assertions');
    expect(about).not.toHaveProperty('knowledge');

    expect(getLoadedLazyRouteBundleIdsForTests().authenticated).toContain('user-model');
    expect((await request('/api/user-model/assertions')).status).toBe(404);
    expect((await request('/api/knowledge-memory')).status).toBe(404);
    expect((await request('/api/user-model-other')).status).toBe(404);
    expect((await request('/api/knowledge-memory-other')).status).toBe(404);
  });

  it('creates and edits a recent goal through the mobile user-model routes', async () => {
    const created = await request('/api/user-model/goals', 'POST', {
      title: 'Ship goal editing', desiredOutcome: 'Mobile users can keep their near-term goals accurate.',
      scope: { type: 'global' }, targetAt: 2_000,
    });
    expect(created.status).toBe(201);
    const goal = (await created.json()).goal;

    const changed = await request(`/api/user-model/goals/${goal.id}`, 'PATCH', {
      title: 'Ship polished goal editing',
      desiredOutcome: 'The goal is clear and paused while waiting for verification.',
      targetAt: null,
      status: 'paused',
    });
    expect(changed.status).toBe(200);
    await expect(changed.json()).resolves.toMatchObject({
      goal: { id: goal.id, title: 'Ship polished goal editing', status: 'paused' },
    });
  });
});
