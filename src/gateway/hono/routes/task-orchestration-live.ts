import type { Hono } from 'hono';
import { z } from 'zod';

import { getAssistant, resolveAssistantOwnerId } from '../../../assistant/repository.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../../storage/sqlite/transcript-repository.js';
import { emitSessionTranscriptUpdate } from '../../../session/transcript-events.js';
import { getSessionMetadata } from '../../../storage/sqlite/session-read-repository.js';
import { getTaskLiveActivityWithTelemetry } from '../../../tasks/task-live-activity.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { readTaskWorkerHistory } from '../../../tasks/task-worker-history.js';
import { mergeTaskWorktreeBranch } from '../../../tasks/task-worktree-isolation.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const HandoffBackRequestSchema = z.strictObject({
  summary: z.string().trim().min(1).max(8_000).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

function extractPlainText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        && typeof (part as { text?: unknown }).text === 'string'))
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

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
      phase: task.phase,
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

  // POST /api/sessions/:conversationId/handoff-back-to-assistant — carry summary back into Ada's main timeline.
  app.post('/api/sessions/:conversationId/handoff-back-to-assistant', deps.strictRateLimitMiddleware, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'workspace.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const sourceConversationId = c.req.param('conversationId');
    const sourceMeta = getSessionMetadata(sourceConversationId);
    if (!sourceMeta) return c.json({ error: 'Source session not found' }, 404);

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = HandoffBackRequestSchema.safeParse(rawBody);
    if (!parsed.success) return c.json({ error: 'Invalid handoff request' }, 400);

    const assistant = getAssistant(resolveAssistantOwnerId());
    if (!assistant?.conversationId) {
      return c.json({ error: 'Primary assistant conversation is not initialized' }, 404);
    }
    if (sourceConversationId === assistant.conversationId) {
      return c.json({ error: 'Source session is already the primary assistant conversation' }, 400);
    }

    let summary = parsed.data.summary;
    if (!summary) {
      const rows = loadTranscriptRowsForSession(sourceConversationId);
      const lastAssistant = [...rows].reverse().find((row) => 'role' in row && row.role === 'assistant');
      summary = lastAssistant ? extractPlainText((lastAssistant as { content?: unknown }).content).slice(0, 2_000) : '';
    }
    if (!summary) {
      return c.json({ error: 'No summary or assistant conclusion found in source session' }, 400);
    }

    const title = parsed.data.title ?? sourceMeta.name ?? sourceMeta.agentId;
    const content = `已从「${title}」带回结论摘要：\n\n${summary}`;
    const entry = appendTranscriptEntry(assistant.conversationId, {
      role: 'custom',
      customType: 'session_handoff_back',
      content,
      display: true,
      details: {
        sourceConversationId,
        sourceAgentId: sourceMeta.agentId,
        title,
        summary,
        createdAt: Date.now(),
      },
      timestamp: Date.now(),
    });
    emitSessionTranscriptUpdate({ conversationId: assistant.conversationId });
    return c.json({
      ok: true,
      targetConversationId: assistant.conversationId,
      entryId: entry?.entry_id ?? null,
    });
  });
}
