import type { Hono } from 'hono';
import { z } from 'zod';

import {
  HandoffBackError,
  handoffConversationBackToAssistant,
} from '../../../assistant/handoff-back-service.js';
import { getTaskLiveActivityWithTelemetry } from '../../../tasks/task-live-activity.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { readTaskWorkerHistory } from '../../../tasks/task-worker-history.js';
import { mergeTaskWorktreeBranch } from '../../../tasks/task-worktree-isolation.js';
import { getAssistantOwnerId, getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const HandoffBackRequestSchema = z.strictObject({
  summary: z.string().trim().min(1).max(8_000).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

export function registerTaskOrchestrationLiveRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  // GET /api/tasks/:taskId/live-activity — durable live progress & dual-clock stall telemetry.
  app.get('/api/tasks/:taskId/live-activity', async (c) => {
    const scopes = getGatewayPrincipal(c).scopes;
    if (!hasGatewayScope(scopes, 'tasks.read') && !hasGatewayScope(scopes, 'workspace.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const taskId = c.req.param('taskId');
    const task = new TaskRepository().get(taskId);
    if (!task) return c.json({ error: 'Task not found' }, 404);
    const latestRun = new TaskRunRepository().getLatestRoot(taskId);
    const activity = getTaskLiveActivityWithTelemetry(taskId, Date.now(), latestRun?.startedAt);
    return c.json({
      ok: true,
      taskId,
      status: task.status,
      runId: latestRun?.id ?? null,
      runStatus: latestRun?.status ?? null,
      worktreeBranchRef: typeof latestRun?.executorRef?.worktreeBranchRef === 'string'
        ? latestRun.executorRef.worktreeBranchRef
        : null,
      activity: activity ?? null,
    });
  });

  // GET /api/tasks/:taskId/worker-history — cursor-paged worker turn summaries for Ada & right drawer.
  app.get('/api/tasks/:taskId/worker-history', async (c) => {
    const scopes = getGatewayPrincipal(c).scopes;
    if (!hasGatewayScope(scopes, 'tasks.read') && !hasGatewayScope(scopes, 'workspace.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const taskId = c.req.param('taskId');
    const task = new TaskRepository().get(taskId);
    if (!task) return c.json({ error: 'Task not found' }, 404);
    const cursor = c.req.query('cursor') ?? undefined;
    const rawLimit = c.req.query('limit');
    const limit = rawLimit && /^\d+$/.test(rawLimit) ? Number(rawLimit) : undefined;
    const page = readTaskWorkerHistory(taskId, { cursor, limit });
    return c.json({ ok: true, ...page });
  });

  // POST /api/tasks/:taskId/worktree/merge — merge isolated task worktree branch back into primary checkout.
  app.post('/api/tasks/:taskId/worktree/merge', deps.taskRateLimitMiddleware ?? deps.strictRateLimitMiddleware, async (c) => {
    const scopes = getGatewayPrincipal(c).scopes;
    if (!hasGatewayScope(scopes, 'workspace.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const taskId = c.req.param('taskId');
    const result = await mergeTaskWorktreeBranch(taskId);
    if (!result.ok) {
      return c.json(result, result.error === 'Task not found' ? 404 : 409);
    }
    return c.json(result, 200);
  });

  // POST /api/sessions/:conversationId/handoff-back-to-assistant — summarize full conversation + changed files back into Ada's main timeline.
  app.post('/api/sessions/:conversationId/handoff-back-to-assistant', deps.strictRateLimitMiddleware, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'workspace.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const sourceConversationId = c.req.param('conversationId');

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = HandoffBackRequestSchema.safeParse(rawBody);
    if (!parsed.success) return c.json({ error: 'Invalid handoff request' }, 400);

    try {
      const result = await handoffConversationBackToAssistant({
        sourceConversationId,
        explicitSummary: parsed.data.summary,
        explicitTitle: parsed.data.title,
        ownerId: getAssistantOwnerId(c) ?? undefined,
      });
      return c.json({
        ok: true,
        targetConversationId: result.targetConversationId,
        entryId: result.entryId,
        summary: result.summary,
        summaryMode: result.summaryMode,
        changedFiles: result.changedFiles,
      });
    } catch (err) {
      if (err instanceof HandoffBackError) {
        return c.json({ error: err.message }, err.status);
      }
      throw err;
    }
  });
}
