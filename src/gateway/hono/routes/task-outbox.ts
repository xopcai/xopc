import {
  TaskOutboxApproveRequestSchema,
  TaskOutboxBatchDecideRequestSchema,
  TaskOutboxDiscardRequestSchema,
  TaskOutboxStatusSchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import {
  TaskOutboxService,
  type TaskOutboxToolExecutor,
} from '../../../tasks/task-outbox-service.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export interface TaskOutboxRouteOptions {
  executor?: TaskOutboxToolExecutor;
}

export function registerTaskOutboxRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
  options: TaskOutboxRouteOptions = {},
): void {
  const outboxService = new TaskOutboxService();
  const rateLimit = deps.taskRateLimitMiddleware ?? deps.strictRateLimitMiddleware;

  const resolveExecutor = (): TaskOutboxToolExecutor => options.executor ?? (async (item, effectiveArgs) => {
    const conversationId = item.conversationId
      ?? (await deps.service.ensureTaskConversation(item.taskId))?.conversationId;
    if (!conversationId) {
      throw new Error(`No session available to execute approved outbox item ${item.id}`);
    }
    return await deps.service.agentService.executeApprovedToolCall(
      conversationId,
      item.toolName,
      effectiveArgs,
      `outbox:${item.id}`,
    );
  });

  authenticated.get('/api/outbox', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const taskId = c.req.query('taskId')?.trim() || undefined;
    const rawStatus = c.req.query('status')?.trim();
    const parsedStatus = rawStatus ? TaskOutboxStatusSchema.safeParse(rawStatus) : undefined;
    if (parsedStatus && !parsedStatus.success) {
      return c.json({ error: 'Invalid outbox status filter' }, 400);
    }
    const rawLimit = c.req.query('limit');
    const limit = rawLimit ? Number(rawLimit) : undefined;
    const listing = outboxService.list({
      ...(taskId ? { taskId } : {}),
      ...(parsedStatus?.success ? { status: parsedStatus.data } : {}),
      ...(limit && Number.isFinite(limit) ? { limit } : {}),
    });
    return c.json({ ok: true, ...listing });
  });

  authenticated.get('/api/outbox/:id', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const item = outboxService.get(c.req.param('id'));
    if (!item) return c.json({ error: 'Outbox item not found' }, 404);
    return c.json({ ok: true, item });
  });

  authenticated.post('/api/outbox/batch-decide', rateLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'tasks.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const parsed = TaskOutboxBatchDecideRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid outbox batch decision request' }, 400);
    }
    const results = await outboxService.batchDecide({
      ids: parsed.data.ids,
      decision: parsed.data.decision,
      decisionNote: parsed.data.decisionNote,
      actorId: principal.deviceId ?? principal.kind,
      executor: parsed.data.decision === 'approve' ? resolveExecutor() : undefined,
    });
    return c.json({ ok: true, results, pendingCount: outboxService.countPending() });
  });

  authenticated.post('/api/outbox/:id/approve', rateLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'tasks.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const parsed = TaskOutboxApproveRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: 'Invalid outbox approve request' }, 400);
    }
    const result = await outboxService.approveAndExecute({
      id: c.req.param('id'),
      editedArgs: parsed.data.editedArgs,
      decisionNote: parsed.data.decisionNote,
      actorId: principal.deviceId ?? principal.kind,
      executor: resolveExecutor(),
    });
    const status = result.ok
      ? 200
      : result.reason === 'not_found'
        ? 404
        : result.reason === 'invalid_edit'
          ? 400
          : result.reason === 'conflict'
            ? 409
            : 500;
    return c.json(result, status);
  });

  authenticated.post('/api/outbox/:id/discard', rateLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'tasks.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const parsed = TaskOutboxDiscardRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: 'Invalid outbox discard request' }, 400);
    }
    const result = outboxService.discard({
      id: c.req.param('id'),
      decisionNote: parsed.data.decisionNote,
      actorId: principal.deviceId ?? principal.kind,
    });
    const status = result.ok ? 200 : result.reason === 'not_found' ? 404 : 409;
    return c.json(result, status);
  });
}
