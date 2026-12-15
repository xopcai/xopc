import {
  TaskOvernightDraftRequestSchema,
  TaskOvernightStartRequestSchema,
  type TaskDeliveryPack,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { summarizeAiUsageForTask } from '../../../storage/sqlite/ai-usage-repository.js';
import {
  listOvernightTemplates,
  OvernightContractDrafter,
  resolveOvernightDeadlineMs,
} from '../../../tasks/overnight-templates.js';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { getTaskLiveActivity } from '../../../tasks/task-live-activity.js';
import { TaskOutboxService } from '../../../tasks/task-outbox-service.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { buildHostPowerGuidance } from '../../desktop-power-state.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerTaskOvernightRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const rateLimit = deps.taskRateLimitMiddleware ?? deps.strictRateLimitMiddleware;
  const drafter = new OvernightContractDrafter();
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();
  const outbox = new TaskOutboxService();
  const appService = new TaskApplicationService();

  authenticated.get('/api/tasks/overnight-templates', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    return c.json({ ok: true, templates: listOvernightTemplates() });
  });

  authenticated.post('/api/tasks/overnight-draft', rateLimit, async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const parsed = TaskOvernightDraftRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid overnight draft request' }, 400);
    }
    const drafted = await drafter.draft(parsed.data);
    return c.json({ ok: true, ...drafted });
  });

  authenticated.post('/api/tasks/overnight-start', rateLimit, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (!hasGatewayScope(principal.scopes, 'tasks.write')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const parsed = TaskOvernightStartRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid overnight start request' }, 400);
    }
    const input = parsed.data;
    const delegationPolicy = {
      ...input.contract.delegationPolicy,
      executionMode: 'overnight' as const,
      scope: {
        outboxPolicy: 'stage_all_external' as const,
        ...input.contract.delegationPolicy?.scope,
      },
    };
    const effectiveDueAt = resolveOvernightDeadlineMs(Date.now(), input.dueAt);
    const result = appService.create({
      idempotencyKey: input.idempotencyKey,
      title: input.title,
      body: input.body,
      projectId: input.projectId,
      priority: 'normal',
      dueAt: effectiveDueAt,
      delegateAgentId: input.delegateAgentId,
      originConversationId: input.originConversationId,
      locale: input.locale,
      contract: {
        ...input.contract,
        delegationPolicy,
      },
      dependencies: [],
      context: [],
      authorityGrants: [],
      activation: { mode: 'start' },
    }, { kind: 'user', id: principal.deviceId ?? principal.kind });

    if (result.ok === false) {
      return c.json({ error: result.reason }, result.reason === 'conflict' ? 409 : 400);
    }
    deps.service.dispatchTaskRuns();
    const hostPower = buildHostPowerGuidance(deps.service.desktopPower?.getSnapshot());
    return c.json({ ok: true, model: result.model, runId: result.runId, ...(hostPower ? { hostPower } : {}) }, 201);
  });

  authenticated.get('/api/tasks/:taskId/delivery-pack', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'tasks.read')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const taskId = c.req.param('taskId');
    const task = tasks.get(taskId);
    if (!task) return c.json({ error: 'Task not found' }, 404);

    const latestRun = runs.getLatestRoot(taskId);
    const latestReceipt = latestRun ? runs.getReceipt(latestRun.id) : undefined;
    const usage = summarizeAiUsageForTask(taskId);
    const outboxListing = outbox.list({ taskId, limit: 50 });
    const live = getTaskLiveActivity(taskId, latestRun?.id);

    const deliveryPack: TaskDeliveryPack = {
      task,
      ...(latestReceipt ? { latestReceipt } : {}),
      usage: {
        calls: usage.calls,
        totalTokens: usage.totalTokens,
        estimatedCostMicrousd: usage.estimatedCostMicrousd,
        knownCostUsd: usage.knownCostUsd,
        unknownCostCalls: usage.unknownCostCalls,
        durationMs: usage.durationMs,
        costCompleteness: usage.costCompleteness,
      },
      outboxItems: outboxListing.items,
      pendingOutboxCount: outboxListing.pendingCount,
      ...(live?.budget ? { liveBudget: live.budget } : {}),
    };
    return c.json({ ok: true, deliveryPack });
  });
}
