import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema, type Config } from '../../../../config/schema.js';
import {
  closeXopcDatabase,
  createContextEvidence,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import { upsertUnderstandingSourceGrant } from '../../../../user-context/sources/repository.js';
import { linkAssertionEvidence, reconcileAssertion } from '../../../../user-model/index.js';
import { writeKnowledgeItem } from '../../../../knowledge-memory/index.js';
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

  it('creates typed assertions, goals, and bounded priorities', async () => {
    const assertionResponse = await app.request('/api/user-model/assertions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        predicate: 'preference.response_style',
        value: 'concise',
        statement: 'Prefer concise answers.',
        kind: 'preference',
        scope: { type: 'global' },
        declaredImportance: 0.9,
      }),
    });
    expect(assertionResponse.status).toBe(201);
    const assertionResult = await assertionResponse.json() as { assertion: { id: string } };
    expect(assertionResult).toMatchObject({
      action: 'created', assertion: { authority: 'user_explicit', status: 'active' },
    });

    const currentView = await (await app.request(`/api/user-model/assertions/${assertionResult.assertion.id}`)).json();
    const scopeResponse = await app.request(`/api/user-model/assertions/${assertionResult.assertion.id}/scope`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: { type: 'agent', id: 'main' }, version: currentView.assertion.version }),
    });
    expect(scopeResponse.status).toBe(200);
    await expect(scopeResponse.json()).resolves.toMatchObject({
      assertion: { id: assertionResult.assertion.id, scope: { type: 'agent', id: 'main' } },
    });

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

    writeKnowledgeItem({
      kind: 'workspace_fact', scope: { type: 'workspace', id: '/workspace' },
      canonicalKey: 'source-item:gmail:message-1', content: '{"subject":"Build failed"}',
      recordClass: 'source_index', confidence: 0.8, importance: 0.5,
      originClass: 'untrusted', status: 'active',
    });

    const summary = await app.request('/api/user-model');
    await expect(summary.json()).resolves.toMatchObject({
      assertions: [{
        predicate: 'preference.response_style',
        scope: { type: 'agent', id: 'main' },
        statement: 'Prefer concise answers.',
      }],
      counts: { activeAssertions: 1, activeGoals: 1, activePriorities: 1 },
      goals: [{ title: 'Ship a better user model' }],
      knowledge: [],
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

  it('returns global understanding with the channel that formed it', async () => {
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
    const evidence = createContextEvidence({
      sourceType: 'runtime',
      sourceRef: `understanding-source-grant:${grant.id}:candidate-1`,
      trustLevel: 'trusted',
      observedAt: 1_500,
    });
    const assertion = reconcileAssertion({
      subject: { type: 'user', id: 'self' },
      predicate: 'routine.work_discovery.weekly-planning',
      cardinality: 'single',
      scope: { type: 'global' },
      kind: 'routine',
      value: 'Plans the week on Mondays.',
      normalizedValue: 'plans the week on mondays',
      statement: 'Plans the week on Mondays.',
      authority: 'user_explicit',
      confidence: 1,
      inferredImportance: 0.6,
      consequence: 'low',
      actionability: 0.6,
      volatility: 'slow',
      sensitivity: 'normal',
      disclosurePolicy: 'referenceable',
      observedAt: 1_500,
      reviewAt: Date.now() + 86_400_000,
      createdBy: 'runtime',
    }, 1_500).assertion;
    linkAssertionEvidence(assertion.id, evidence.id, 'supports', 0.8, 1_500);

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
      assertions: [{
        id: assertion.id,
        scope: { type: 'global' },
        sources: [{
          id: 'source:apple-notes',
          kind: 'local_source',
          label: 'apple-notes',
          category: 'notes',
          observedAt: 1_500,
        }],
      }],
    });
    const listResponse = await app.request('/api/user-model/assertions');
    await expect(listResponse.json()).resolves.toMatchObject({
      assertions: [expect.objectContaining({ id: assertion.id, sources: [expect.objectContaining({ label: 'apple-notes' })] })],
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

  it('updates explicit profile fields through the typed user model', async () => {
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

    const scoped = await app.request('/api/user-model/assertions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        predicate: 'identity.role',
        value: 'Project lead',
        statement: 'The user is the project lead in this project.',
        kind: 'identity',
        scope: { type: 'project', id: 'project-1' },
      }),
    });
    expect(scoped.status).toBe(201);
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

  it('reviews candidate knowledge with optimistic concurrency', async () => {
    const candidate = writeKnowledgeItem({
      kind: 'decision',
      scope: { type: 'workspace', id: '/workspace' },
      canonicalKey: 'decision:candidate',
      content: 'Release on Friday.',
      status: 'candidate',
      confidence: 0.8,
      importance: 0.9,
      originClass: 'agent',
    }).item;
    const review = await app.request(`/api/knowledge-memory/${candidate.id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'edit_and_approve',
        expectedStatus: 'candidate',
        content: 'Release on Monday.',
      }),
    });
    expect(review.status).toBe(200);
    await expect(review.json()).resolves.toMatchObject({
      item: { id: candidate.id, status: 'active', content: 'Release on Monday.' },
    });

    const staleReview = await app.request(`/api/knowledge-memory/${candidate.id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'archive', expectedStatus: 'candidate' }),
    });
    expect(staleReview.status).toBe(409);
  });
});
