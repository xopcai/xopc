import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../../../storage/sqlite/index.js';
import { TaskOutboxService } from '../../../../tasks/task-outbox-service.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayScope } from '../../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerTaskOutboxRoutes } from '../task-outbox.js';
import { registerTaskOvernightRoutes } from '../task-overnight.js';

function createTestApp(
  scopes: readonly GatewayScope[],
  executor?: (item: unknown, args: Record<string, unknown>) => Promise<unknown>,
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    setGatewayPrincipal(c, {
      kind: 'owner',
      principalId: 'owner-1',
      scopes,
    });
    await next();
  });
  const dispatchTaskRuns = vi.fn();
  const deps = {
    service: {
      dispatchTaskRuns,
    },
    strictRateLimitMiddleware: async (_c, next) => { await next(); },
    chatRateLimitMiddleware: async (_c, next) => { await next(); },
    xopcCloudPollRateLimitMiddleware: async (_c, next) => { await next(); },
  } as unknown as AuthenticatedRouteDeps;

  registerTaskOvernightRoutes(app, deps);
  registerTaskOutboxRoutes(app, deps, { executor });
  return { app, dispatchTaskRuns };
}

describe('Gateway task-overnight and task-outbox routes', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('enforces tasks.read and tasks.write scopes', async () => {
    const { app } = createTestApp([]);
    expect((await app.request('/api/tasks/overnight-templates')).status).toBe(403);
    expect((await app.request('/api/outbox')).status).toBe(403);
    expect((await app.request('/api/tasks/overnight-draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objective: 'Research brief' }),
    })).status).toBe(403);
  });

  it('runs the full HTTP lifecycle: draft -> start -> outbox stage -> delivery-pack -> approve & discard', async () => {
    const executor = vi.fn(async (_item, args) => ({ delivered: true, to: args.to }));
    const { app, dispatchTaskRuns } = createTestApp(['tasks.read', 'tasks.write'], executor);

    // 1. Templates
    const tplRes = await app.request('/api/tasks/overnight-templates');
    expect(tplRes.status).toBe(200);
    const tplBody = await tplRes.json() as { ok: true; templates: Array<{ id: string }> };
    expect(tplBody.templates).toHaveLength(5);

    // 2. Overnight draft
    const draftRes = await app.request('/api/tasks/overnight-draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        objective: '整理 Q1 渠道投放资料并生成调研简报',
        locale: 'zh',
      }),
    });
    expect(draftRes.status).toBe(200);
    const draftBody = await draftRes.json() as {
      ok: true;
      templateId: string;
      dueAt: number;
      contract: Record<string, unknown>;
    };
    expect(draftBody.templateId).toBe('research_brief');

    // 3. Overnight start
    const startRes = await app.request('/api/tasks/overnight-start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'overnight-http-1',
        title: 'Q1 渠道调研简报',
        dueAt: draftBody.dueAt,
        delegateAgentId: 'main',
        contract: {
          objective: draftBody.contract.objective,
          expectedOutputs: draftBody.contract.expectedOutputs,
          acceptanceCriteria: draftBody.contract.acceptanceCriteria,
          constraints: draftBody.contract.constraints,
          approvalRequired: [],
          assumptions: [],
          risks: [],
          acceptancePolicy: 'manual',
          outputDestinations: [],
          delegationPolicy: draftBody.contract.delegationPolicy,
        },
      }),
    });
    expect(startRes.status).toBe(201);
    const startBody = await startRes.json() as { ok: true; model: { task: { id: string } }; runId: string };
    const taskId = startBody.model.task.id;
    expect(dispatchTaskRuns).toHaveBeenCalledTimes(1);

    // 4. Stage two Outbox drafts for this task
    const outbox = new TaskOutboxService();
    const item1 = outbox.stage({
      taskId,
      taskRunId: startBody.runId,
      category: 'email',
      toolName: 'send_email',
      args: { to: 'team@example.com', body: 'Morning brief ready.' },
      targetSummary: 'Email team@example.com',
      draftPreview: 'Morning brief ready.',
      rationale: 'Deliver morning brief',
    }).item;
    const item2 = outbox.stage({
      taskId,
      taskRunId: startBody.runId,
      category: 'message',
      toolName: 'message',
      args: { to: '#general', text: 'Posted report.' },
      targetSummary: 'Message #general',
      draftPreview: 'Posted report.',
      rationale: 'Notify channel',
    }).item;

    // 5. Inspect delivery-pack
    const packRes = await app.request(`/api/tasks/${taskId}/delivery-pack`);
    expect(packRes.status).toBe(200);
    const packBody = await packRes.json() as { ok: true; deliveryPack: { pendingOutboxCount: number; outboxItems: unknown[] } };
    expect(packBody.deliveryPack.pendingOutboxCount).toBe(2);
    expect(packBody.deliveryPack.outboxItems).toHaveLength(2);

    // 6. Approve item1 with edited recipient
    const approveRes = await app.request(`/api/outbox/${item1.id}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        editedArgs: { to: 'vp@example.com', body: 'Morning brief ready (edited).' },
        decisionNote: 'Send to VP instead',
      }),
    });
    expect(approveRes.status).toBe(200);
    const approveBody = await approveRes.json() as { ok: boolean; item: { status: string; executionResult: { to: string } } };
    expect(approveBody.ok).toBe(true);
    expect(approveBody.item.status).toBe('executed');
    expect(approveBody.item.executionResult.to).toBe('vp@example.com');
    expect(executor).toHaveBeenCalledTimes(1);

    // 7. Batch discard item2
    const batchRes = await app.request('/api/outbox/batch-decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ids: [item2.id],
        decision: 'discard',
        decisionNote: 'Skip channel broadcast',
      }),
    });
    expect(batchRes.status).toBe(200);
    const batchBody = await batchRes.json() as { ok: true; pendingCount: number; results: Array<{ ok: boolean }> };
    expect(batchBody.pendingCount).toBe(0);
    expect(batchBody.results[0]?.ok).toBe(true);
  });
});
