import { TaskExternalActionDecisionSchema, TaskExternalActionSchema } from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { TaskOutboxRepository } from '../../../tasks/task-outbox-repository.js';
import { TaskOutboxService } from '../../../tasks/task-outbox-service.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { getAssistantOwnerId, getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerTaskExternalActionRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const tasks = new TaskRepository();
  const repository = new TaskOutboxRepository();
  const outbox = new TaskOutboxService();
  const rateLimit = deps.taskRateLimitMiddleware ?? deps.strictRateLimitMiddleware;

  authenticated.get('/api/tasks/:taskId/external-actions', (c) => {
    if (!getAssistantOwnerId(c) || !hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.read')) {
      return c.json({ ok: false, error: 'Forbidden' }, 403);
    }
    const taskId = c.req.param('taskId');
    if (!tasks.get(taskId)) return c.json({ ok: false, error: 'Task not found' }, 404);
    return c.json({ ok: true, items: repository.listForReview(taskId).map(item => TaskExternalActionSchema.parse(item)) });
  });

  authenticated.post('/api/tasks/:taskId/external-actions/:actionId/decision', rateLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!getAssistantOwnerId(c) || !hasGatewayScope(principal.scopes, 'tasks.write')) {
      return c.json({ ok: false, error: 'Forbidden' }, 403);
    }
    const parsed = TaskExternalActionDecisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid external action decision' }, 400);
    const taskId = c.req.param('taskId');
    const id = c.req.param('actionId');
    const item = repository.get(id);
    if (!item || item.taskId !== taskId || item.toolName === 'github_review_reply' || !tasks.get(taskId)) {
      return c.json({ ok: false, error: 'External action not found' }, 404);
    }

    const actorId = principal.deviceId ?? principal.principalId;
    const result = parsed.data.decision === 'discard'
      ? outbox.discard({ id, actorId })
      : await outbox.approveAndExecute({ id, actorId, executor: async (staged, args) => {
        const conversationId = staged.conversationId
          ?? (await deps.service.ensureTaskConversation(taskId))?.conversationId;
        if (!conversationId) throw new Error('No session available to execute the approved action');
        return deps.service.agentService.executeApprovedToolCall(conversationId, staged.toolName, args, `outbox:${id}`);
      } });

    if (result.ok && result.item) {
      deps.service.emit('task.external-actions.updated', { taskId });
      return c.json({ ok: true, item: TaskExternalActionSchema.parse(result.item) });
    }
    if (result.reason === 'execution_failed') {
      deps.service.emit('task.external-actions.updated', { taskId });
      return c.json({ ok: false, error: 'Approved action failed. See task details.' }, 502);
    }
    if (result.reason === 'not_found') return c.json({ ok: false, error: 'External action not found' }, 404);
    return c.json({ ok: false, error: 'External action has already changed' }, 409);
  });
}
