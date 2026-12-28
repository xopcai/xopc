import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema, type Config } from '../../../../config/schema.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import { upsertUnderstandingSourceGrant } from '../../../../user-context/sources/repository.js';
import { registerUserModelRoutes } from '../user-model.js';

describe('user model routes', () => {
  let root: string;
  let app: Hono;
  let config: Config;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-user-model-routes-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(root, 'xopc.db') });
    app = new Hono();
    config = ConfigSchema.parse({});
    const service = {
      currentConfig: config,
      async saveConfig(nextConfig: Config) {
        config = nextConfig;
        service.currentConfig = nextConfig;
        return { saved: true };
      },
    };
    registerUserModelRoutes(app, {
      service,
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as never);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(root, { recursive: true, force: true });
  });

  it('offers the local account name as a non-persisted call-name suggestion', async () => {
    const response = await app.request('/api/user-model');
    const body = await response.json() as {
      profile: { callName?: string };
      suggestedCallName: string;
      settings: {
        memoryEnabled: boolean;
        showMemoryReferences: boolean;
        sensitiveWritePolicy: string;
      };
    };
    const username = userInfo().username.trim();
    const expected = ['root', 'admin', 'administrator', 'user'].includes(username.toLocaleLowerCase())
      ? ''
      : username.slice(0, 100);

    expect(response.status).toBe(200);
    expect(body.profile.callName).toBeUndefined();
    expect(body.suggestedCallName).toBe(expected);
    expect(body).toMatchObject({
      settings: {
        memoryEnabled: true,
        showMemoryReferences: true,
        sensitiveWritePolicy: 'confirm',
      },
    });

    const updated = await app.request('/api/user-model/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ memoryEnabled: false, showMemoryReferences: false, sensitiveWritePolicy: 'deny' }),
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toEqual({
      settings: { memoryEnabled: false, showMemoryReferences: false, sensitiveWritePolicy: 'deny' },
    });
    expect(config.userContext.userModel.enabled).toBe(false);
    expect(config.userContext.knowledgeMemory.enabled).toBe(false);
  });

  it('creates typed goals and bounded priorities', async () => {
    const goalResponse = await app.request('/api/user-model/goals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Ship user model',
        desiredOutcome: 'Agents receive precise context.',
        scope: { type: 'global' },
        declaredImportance: 1,
      }),
    });
    const goal = (await goalResponse.json()) as { goal: { id: string } };
    expect(goalResponse.status).toBe(201);

    const now = Date.now();
    const priorityResponse = await app.request('/api/user-model/priorities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetType: 'goal', targetId: goal.goal.id, rank: 'primary', urgency: 0.9,
        scope: { type: 'global' }, validFrom: now, validTo: now + 86_400_000,
      }),
    });
    expect(priorityResponse.status).toBe(201);
    const priority = await priorityResponse.json() as { priority: { id: string } };

    const revisedValidTo = now + 2 * 86_400_000;
    const priorityUpdate = await app.request(`/api/user-model/priorities/${priority.priority.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Ship a better user model',
        desiredOutcome: 'Agents receive accurate, editable context.',
        validTo: revisedValidTo,
      }),
    });
    expect(priorityUpdate.status).toBe(200);
    await expect(priorityUpdate.json()).resolves.toMatchObject({
      goal: {
        id: goal.goal.id,
        title: 'Ship a better user model',
        desiredOutcome: 'Agents receive accurate, editable context.',
      },
      priority: { id: priority.priority.id, validTo: revisedValidTo, status: 'active' },
    });

    const summary = await app.request('/api/user-model');
    await expect(summary.json()).resolves.toMatchObject({
      counts: { activeGoals: 1, activePriorities: 1 },
      goals: [{ title: 'Ship a better user model' }],
    });
  });

  it('lets the user end a current priority without deleting its goal', async () => {
    const goalResponse = await app.request('/api/user-model/goals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Finish the release', desiredOutcome: 'The release is live.', scope: { type: 'global' },
      }),
    });
    const goal = await goalResponse.json() as { goal: { id: string } };
    const now = Date.now();
    const priorityResponse = await app.request('/api/user-model/priorities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetType: 'goal', targetId: goal.goal.id, rank: 'primary', urgency: 0.9,
        scope: { type: 'global' }, validFrom: now, validTo: now + 86_400_000,
      }),
    });
    const priority = await priorityResponse.json() as { priority: { id: string } };

    const ended = await app.request(`/api/user-model/priorities/${priority.priority.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });
    expect(ended.status).toBe(200);
    await expect(ended.json()).resolves.toMatchObject({ priority: { status: 'completed' } });

    const summary = await app.request('/api/user-model');
    await expect(summary.json()).resolves.toMatchObject({
      goals: [{ id: goal.goal.id, status: 'active' }],
      counts: { activeGoals: 1, activePriorities: 0 },
    });
  });

  it('returns active understanding source grants in the snapshot', async () => {
    const grant = upsertUnderstandingSourceGrant({
      sourceKey: 'local:apple-notes',
      adapterId: 'apple-notes',
      category: 'notes',
      platform: 'darwin',
      displayName: 'apple-notes',
      accessMode: 'once',
      retentionPolicy: 'derived_only',
      processingPolicy: 'local_only',
      config: { readOnly: true },
      lastCollectedAt: 2_000,
      nowMs: 2_000,
    });

    const response = await app.request('/api/user-model');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      sources: [{
        id: grant.id,
        kind: 'local_source',
        adapterId: 'apple-notes',
        category: 'notes',
        displayName: 'apple-notes',
        lastCollectedAt: 2_000,
      }],
    });
  });

  it('rejects unbounded or invalid typed writes', async () => {
    const response = await app.request('/api/user-model/priorities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetType: 'topic', targetId: 'release', rank: 'primary', urgency: 2,
        scope: { type: 'global' }, validFrom: 20, validTo: 10,
      }),
    });
    expect(response.status).toBe(400);
  });

  it('updates and clears explicit profile fields through user_profile_fields', async () => {
    const update = await app.request('/api/user-model/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        callName: 'Mic',
        role: 'Founder',
        timezone: 'Asia/Shanghai',
        locale: 'zh-CN',
      }),
    });
    expect(update.status).toBe(200);
    await expect(update.json()).resolves.toMatchObject({
      profile: { callName: 'Mic', role: 'Founder', timezone: 'Asia/Shanghai', locale: 'zh-CN' },
    });

    const summary = await app.request('/api/user-model');
    await expect(summary.json()).resolves.toMatchObject({ profile: { role: 'Founder' } });

    const clear = await app.request('/api/user-model/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: '' }),
    });
    const result = await clear.json() as { profile: Record<string, unknown> };
    expect(clear.status).toBe(200);
    expect(result.profile).not.toHaveProperty('role');
  });

  it('returns 404 for retired assertion and knowledge-memory routes', async () => {
    expect((await app.request('/api/user-model/assertions')).status).toBe(404);
    expect((await app.request('/api/knowledge-memory')).status).toBe(404);
  });
});
