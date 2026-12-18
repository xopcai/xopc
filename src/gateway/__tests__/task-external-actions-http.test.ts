import { once } from 'node:events';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { TaskOutboxService } from '../../tasks/task-outbox-service.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { createHonoApp } from '../hono/app.js';
import type { GatewayService } from '../service.js';

it('lists and resolves only actions staged for the requested task through authenticated Gateway HTTP', async () => {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(':memory:');
  const task = new TaskRepository().create({ title: 'Overnight task', objective: 'Prepare the delivery' });
  const anotherTask = new TaskRepository().create({ title: 'Other task', objective: 'No shared approvals' });
  const outbox = new TaskOutboxService();
  const fixture = { taskId: task.id, taskRunId: 'test-run', category: 'message' as const, toolName: 'message',
    targetSummary: 'Project room', draftPreview: 'Morning summary', rationale: 'Requested delivery' };
  const staged = outbox.stage({ ...fixture, args: { text: 'Morning summary' } }).item;
  const discarded = outbox.stage({ ...fixture, args: { text: 'Extra message' } }).item;
  const failed = outbox.stage({ ...fixture, args: { text: 'Unavailable connector' } }).item;
  let releaseExecution!: () => void;
  const executionGate = new Promise<void>(resolve => { releaseExecution = resolve; });
  const executeApprovedToolCall = vi.fn(async (_conversation: string, _tool: string, args: Record<string, unknown>) => {
    if (args.text === 'Unavailable connector') throw new Error('Connector unavailable');
    await executionGate;
    return { ok: true };
  });
  const token = 'external-action-fixture-token';
  const app = createHonoApp({ service: {
    currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
    getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
    isGatewayReady: () => true, emit: vi.fn(),
    ensureTaskConversation: vi.fn(async () => ({ conversationId: 'execution-session' })),
    agentService: { executeApprovedToolCall },
  } as unknown as GatewayService });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const base = `http://127.0.0.1:${address.port}`;
    const list = (id: string) => `${base}/api/tasks/${id}/external-actions`;
    const decision = (taskId: string, actionId: string, value: string) => fetch(`${list(taskId)}/${actionId}/decision`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ decision: value }),
    });
    const headers = { authorization: `Bearer ${token}` };
    expect((await fetch(list(task.id))).status).toBe(401);
    expect((await fetch(list('missing'), { headers })).status).toBe(404);
    expect((await fetch(`${base}/api/outbox`, { headers })).status).toBe(404);
    expect((await decision(anotherTask.id, staged.id, 'approve')).status).toBe(404);
    expect(executeApprovedToolCall).not.toHaveBeenCalled();

    const listing = await (await fetch(list(task.id), { headers })).json();
    const preview = listing.items.find((item: { id: string }) => item.id === staged.id);
    expect(preview).toEqual({ id: staged.id, targetSummary: 'Project room', draftPreview: 'Morning summary', status: 'pending' });
    expect((await decision(task.id, discarded.id, 'discard')).status).toBe(200);
    const approving = decision(task.id, staged.id, 'approve');
    await vi.waitFor(() => expect(executeApprovedToolCall).toHaveBeenCalledTimes(1));
    expect((await decision(task.id, staged.id, 'approve')).status).toBe(409);
    releaseExecution();
    expect(await (await approving).json()).toMatchObject({ item: { status: 'executed' } });
    expect(executeApprovedToolCall).toHaveBeenLastCalledWith('execution-session', 'message', { text: 'Morning summary' }, `outbox:${staged.id}`);
    expect((await decision(task.id, failed.id, 'approve')).status).toBe(502);
    expect((await decision(task.id, failed.id, 'approve')).status).toBe(409);
    expect(outbox.get(failed.id)?.status).toBe('failed');
  } finally {
    releaseExecution();
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  }
}, 15000);
