import type { Context, Hono } from 'hono';
import {
  ProactiveFeedbackSchema,
  ProactivitySettingsSchema,
  ProactiveStrategyRollbackSchema,
  StopOneShotFollowUpRequestSchema,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import { getAssistant } from '../../../assistant/repository.js';
import { normalizeAndValidateScheduleRule, ScheduleValidationError } from '../../../infra/schedule-rule.js';
import {
  CreateProactiveFocusRuleSchema,
  PatchProactiveFocusRuleSchema,
  createFocusRule,
  deleteFocusRule,
  listFocusRules,
  patchFocusRule,
} from '../../../proactive-hub/focus-rules.js';
import {
  acceptAutonomyPromotion,
  dismissAutonomyPromotion,
  listAutonomyPromotions,
  rollbackAutonomyPromotion,
} from '../../../proactive-hub/graduated-autonomy.js';
import { getProactivityObservabilitySnapshot } from '../../../proactive-hub/metrics.js';
import {
  getOneShotFollowUpDto,
  OneShotFollowUpConflictError,
  stopOneShotFollowUp,
} from '../../../proactive-hub/proactivity/one-shot-follow-up.js';
import {
  applyThreadFeedback,
  getAttention,
  getProactivitySettings,
  listAttention,
  listInterestCandidates,
  patchAttention,
  patchProactivitySettings,
  provenanceDetail,
  recordFeedback,
  rollbackStrategy,
  strategyState,
} from '../../../proactive-hub/proactivity/repository.js';
import {
  countRecurringTasks,
  createTaskTrigger,
  endRecurringTask,
  getRecurringTask,
  listRecurringTasks,
  listTaskTriggers,
  reopenRecurringTask,
  takeoverRecurringTask,
  type TrackedMatterRecord,
  type TaskTriggerRecord,
} from '../../../proactive-hub/recurring-task-repository.js';
import { getProactiveHubMetrics } from '../../../proactive-hub/repository.js';
import { resolveUserContextSessionAccess } from '../../../user-context/access-policy.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const AttentionPatch = z.object({ revision: z.number().int().positive(), status: z.enum(['active', 'paused', 'completed']).optional(),
  nextCheckAt: z.number().int().positive().optional() }).strict();
const SettingsPatch = z.object({ revision: z.number().int().positive(),
  mode: z.enum(['off', 'follow_up', 'balanced']).optional(), timezone: z.string().max(100).optional(),
  quietStart: z.number().int().min(0).max(23).optional(), quietEnd: z.number().int().min(0).max(23).optional(),
  dailyMessages: z.number().int().min(0).max(10).optional(), dailyModelCalls: z.number().int().min(0).max(100).optional(),
}).strict();

export function registerProactivityRoutes(app: Hono, deps: AuthenticatedRouteDeps,
  owner: (context: Context) => string | null): void {
  const canReadTasks = (c: Context): boolean => {
    const principal = getGatewayPrincipal(c);
    const personal = owner(c) ? getAssistant(owner(c)!) : null;
    const contextAccess = personal
      ? resolveUserContextSessionAccess(deps.service.currentConfig, personal.conversationId).userModel
      : false;
    return contextAccess && hasGatewayScope(principal.scopes, 'tasks.read');
  };

  app.get('/api/proactivity/following', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const personal = getAssistant(ownerId);
    const readable = canReadTasks(c);
    const threads = personal ? listAttention(personal.conversationId) : [];
    const oneShot = threads
      .filter(thread => thread.follow_up_mode === 'one_shot' && thread.status === 'active')
      .map(thread => getOneShotFollowUpDto(thread.id, ownerId, { canReadTask: () => readable }))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const recurring = threads
      .filter(thread => thread.follow_up_mode === 'recurring' && thread.kind !== 'interest' && (thread.status === 'active' || thread.status === 'paused'))
      .map(thread => ({
        id: thread.id,
        subject: readable ? thread.subject : '',
        summary: readable ? thread.summary : '',
        status: thread.status as 'active' | 'paused',
        authority: thread.authority,
        taskId: thread.task_id,
        projectId: thread.project_id,
        nextCheckAt: thread.next_check_at,
        lastCheckedAt: thread.last_checked_at,
        lastMeaningfulAt: thread.last_meaningful_at,
        expiresAt: thread.expires_at,
        revision: thread.revision,
        strategy: strategyState(thread.id),
      }));
    const matters = listRecurringTasks(ownerId, { includeUndelegated: false, status: 'active', limit: 30 })
      .map(matter => ({
        id: matter.taskId,
        title: readable ? matter.title : '',
        summary: readable ? matter.summary : '',
        lifecycleStatus: matter.lifecycleStatus,
        attentionStatus: matter.attentionStatus,
        nextTriggerAtMs: matter.nextTriggerAtMs ?? null,
        expiresAt: matter.expiresAt ?? null,
        version: matter.version,
        updatedAt: matter.updatedAt,
      }));
    const waitingMatterCount = matters.filter(m => m.attentionStatus === 'needs_user').length;
    const endedMatterCount = countRecurringTasks(ownerId, { includeUndelegated: false, status: 'ended' });
    const hubMetrics = getProactiveHubMetrics(ownerId);
    const activeCount = matters.length + oneShot.length + recurring.filter(item => item.status === 'active').length;
    return c.json({
      ok: true,
      payload: {
        matters,
        oneShot,
        recurring,
        waitingMatterCount,
        endedMatterCount,
        inboxPendingCount: hubMetrics.inboxPendingCount,
        digestBufferedCount: hubMetrics.digestBufferedCount,
        activeCount,
      },
    });
  });

  app.get('/api/proactivity/focus-rules', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const projectId = c.req.query('projectId')?.trim() || undefined;
    return c.json({ ok: true, payload: { rules: listFocusRules(ownerId, { projectId }) } });
  });

  app.post('/api/proactivity/focus-rules', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = CreateProactiveFocusRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid focus rule' }, 400);
    try {
      const rule = createFocusRule(ownerId, parsed.data);
      deps.service.emit?.('proactivity.focus_rules.updated', { ruleId: rule.id });
      return c.json({ ok: true, payload: rule }, 201);
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Failed to create focus rule' }, 409);
    }
  });

  app.patch('/api/proactivity/focus-rules/:ruleId', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = PatchProactiveFocusRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid focus rule patch' }, 400);
    try {
      const updated = patchFocusRule(ownerId, c.req.param('ruleId'), parsed.data);
      deps.service.emit?.('proactivity.focus_rules.updated', { ruleId: updated.id });
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to update focus rule';
      const status = /not found/i.test(msg) ? 404 : 409;
      return c.json({ ok: false, error: msg }, status);
    }
  });

  app.delete('/api/proactivity/focus-rules/:ruleId', deps.strictRateLimitMiddleware, c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const ruleId = c.req.param('ruleId');
    if (!deleteFocusRule(ownerId, ruleId)) {
      return c.json({ ok: false, error: 'Focus rule not found' }, 404);
    }
    deps.service.emit?.('proactivity.focus_rules.updated', { ruleId, deleted: true });
    return c.json({ ok: true });
  });

  app.get('/api/proactivity/metrics', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const rawDays = Number(c.req.query('days'));
    const windowDays = Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 90 ? rawDays : 7;
    return c.json({ ok: true, payload: getProactivityObservabilitySnapshot(ownerId, { windowDays }) });
  });

  app.get('/api/proactivity/autonomy-promotions', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const projectId = c.req.query('projectId')?.trim() || undefined;
    const rawStatus = c.req.query('status')?.trim();
    const allowedStatuses = ['pending', 'accepted', 'dismissed', 'rolled_back'] as const;
    const status = rawStatus && (allowedStatuses as readonly string[]).includes(rawStatus)
      ? (rawStatus as (typeof allowedStatuses)[number])
      : undefined;
    if (rawStatus && !status) {
      return c.json({ ok: false, error: 'Invalid promotion status filter' }, 400);
    }
    return c.json({ ok: true, payload: { items: listAutonomyPromotions(ownerId, { status, projectId }) } });
  });

  app.post('/api/proactivity/autonomy-promotions/:id/accept', deps.strictRateLimitMiddleware, c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    try {
      const updated = acceptAutonomyPromotion(ownerId, c.req.param('id'));
      deps.service.emit?.('proactivity.focus_rules.updated', { promotionId: updated.id, status: updated.status });
      deps.service.emit?.('proactive.attention.synced', { itemKey: `promotion:${updated.id}`, action: 'done' });
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Promotion not found' }, 404);
    }
  });

  app.post('/api/proactivity/autonomy-promotions/:id/dismiss', deps.strictRateLimitMiddleware, c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    try {
      const updated = dismissAutonomyPromotion(ownerId, c.req.param('id'));
      deps.service.emit?.('proactive.attention.synced', { itemKey: `promotion:${updated.id}`, action: 'muted' });
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Promotion not found' }, 404);
    }
  });

  app.post('/api/proactivity/autonomy-promotions/:id/rollback', deps.strictRateLimitMiddleware, c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    try {
      const updated = rollbackAutonomyPromotion(ownerId, c.req.param('id'));
      deps.service.emit?.('proactivity.focus_rules.updated', { promotionId: updated.id, status: updated.status });
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Promotion not found' }, 404);
    }
  });

  app.get('/api/proactivity/settings', c => {
    const ownerId = owner(c);
    return ownerId ? c.json({ ok: true, payload: getProactivitySettings(ownerId) })
      : c.json({ ok: false, error: 'Owner access is required' }, 403);
  });
  app.get('/api/proactivity/interests', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const personal = getAssistant(ownerId);
    if (!personal || !resolveUserContextSessionAccess(deps.service.currentConfig, personal.conversationId).userModel) {
      return c.json({ ok: false, error: 'Interest access is unavailable' }, 403);
    }
    return c.json({ ok: true, payload: listInterestCandidates(personal.conversationId) });
  });
  app.get('/api/proactivity/attention/:threadId', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const threadId = c.req.param('threadId');
    const readable = canReadTasks(c);
    const oneShot = getOneShotFollowUpDto(threadId, ownerId, { canReadTask: () => readable });
    if (oneShot) {
      return c.json({ ok: true, payload: oneShot });
    }
    const thread = getAttention(threadId, ownerId);
    if (!thread) return c.json({ ok: false, error: 'Follow-up not found' }, 404);
    return c.json({
      ok: true,
      payload: {
        id: thread.id,
        followUpMode: thread.follow_up_mode,
        subject: readable ? thread.subject : '',
        status: thread.status,
        revision: thread.revision,
        nextCheckAt: thread.next_check_at,
        strategy: strategyState(thread.id),
      },
    });
  });
  app.post('/api/proactivity/attention/:threadId/stop', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = StopOneShotFollowUpRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid stop request' }, 400);
    const threadId = c.req.param('threadId');
    const readable = canReadTasks(c);
    const existingRecurring = getAttention(threadId, ownerId);
    if (existingRecurring && existingRecurring.follow_up_mode === 'recurring') {
      if (input.data.expectedRevision !== undefined && existingRecurring.revision !== input.data.expectedRevision) {
        return c.json({ ok: false, error: 'Follow-up changed; reload before stopping' }, 409);
      }
      const ended = existingRecurring.status === 'active' || existingRecurring.status === 'paused'
        ? applyThreadFeedback(ownerId, existingRecurring.id, existingRecurring.revision, {
            idempotencyKey: input.data.idempotencyKey,
            kind: 'stop',
            scope: 'thread',
          })
        : existingRecurring;
      deps.service.emit?.('proactivity.follow_up.updated', {
        followUpId: ended.id,
        conversationId: ended.conversation_id,
      });
      return c.json({
        ok: true,
        payload: {
          outcome: existingRecurring.status === 'completed' ? 'already_ended' : 'stopped',
          thread: {
            id: ended.id,
            followUpMode: ended.follow_up_mode,
            status: ended.status,
            revision: ended.revision,
            nextCheckAt: ended.next_check_at,
          },
        },
      });
    }
    try {
      const result = stopOneShotFollowUp({
        ownerId,
        followUpId: threadId,
        expectedRevision: input.data.expectedRevision,
        idempotencyKey: input.data.idempotencyKey,
        canReadTask: () => readable,
      });
      deps.service.emit?.('proactivity.follow_up.updated', {
        followUpId: result.followUp.followUpId,
        taskId: result.followUp.taskId,
        conversationId: result.followUp.conversationId,
        terminalReason: result.followUp.terminalReason,
      });
      deps.service.emit?.('task.changed', { taskId: result.followUp.taskId });
      return c.json({ ok: true, payload: result });
    } catch (error) {
      if (error instanceof OneShotFollowUpConflictError) {
        if (!error.followUp && error.message === 'Follow-up is unavailable') {
          return c.json({ ok: false, error: error.message }, 404);
        }
        return c.json({
          ok: false,
          error: error.message,
          ...(error.followUp ? { payload: error.followUp } : {}),
        }, 409);
      }
      throw error;
    }
  });
  app.post('/api/proactivity/attention/:threadId/strategy/rollback', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = ProactiveStrategyRollbackSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid strategy rollback' }, 400);
    try {
      const thread = rollbackStrategy(ownerId, c.req.param('threadId'), input.data);
      return c.json({ ok: true, payload: { thread, strategy: strategyState(thread.id) } });
    } catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : 'Strategy changed' }, 409); }
  });
  app.patch('/api/proactivity/settings', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = SettingsPatch.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid proactivity settings' }, 400);
    const merged = ProactivitySettingsSchema.safeParse({ ...getProactivitySettings(ownerId), ...input.data });
    if (!merged.success) return c.json({ ok: false, error: 'Invalid proactivity settings' }, 400);
    try { return c.json({ ok: true, payload: patchProactivitySettings(ownerId, merged.data) }); }
    catch { return c.json({ ok: false, error: 'Settings changed; reload before saving' }, 409); }
  });
  app.get('/api/proactivity/outreach/:outreachId/provenance', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const personal = getAssistant(ownerId);
    if (!personal || !resolveUserContextSessionAccess(deps.service.currentConfig, personal.conversationId).userModel) {
      return c.json({ ok: false, error: 'Source access is unavailable' }, 403);
    }
    const detail = provenanceDetail(ownerId, c.req.param('outreachId'));
    return detail ? c.json({ ok: true, payload: detail }) : c.json({ ok: false, error: 'Message is unavailable' }, 404);
  });
  app.post('/api/proactivity/outreach/:outreachId/feedback', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = ProactiveFeedbackSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid feedback' }, 400);
    try { recordFeedback(ownerId, c.req.param('outreachId'), input.data); return c.json({ ok: true }); }
    catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : 'Feedback failed' }, 409); }
  });
  app.patch('/api/proactivity/attention/:threadId', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = AttentionPatch.safeParse(await c.req.json().catch(() => null));
    if (!input.success || input.data.nextCheckAt && (input.data.nextCheckAt <= Date.now() || input.data.nextCheckAt > Date.now() + 30 * 86_400_000)) {
      return c.json({ ok: false, error: 'Invalid attention update' }, 400);
    }
    try { return c.json({ ok: true, payload: patchAttention(ownerId, c.req.param('threadId'), input.data.revision, input.data) }); }
    catch (error) { return c.json({ ok: false, error: error instanceof Error ? error.message : 'Attention changed' }, 409); }
  });

  const MatterLifecycleSchema = z.discriminatedUnion('action', [
    z.object({
      action: z.literal('end'),
      reason: z.enum(['goal_achieved', 'user_stopped', 'agreed_expiry']).default('user_stopped'),
      expectedVersion: z.number().int().positive(),
    }).strict(),
    z.object({
      action: z.literal('reopen'),
      expectedVersion: z.number().int().positive(),
    }).strict(),
  ]);

  const MatterTakeoverSchema = z.object({
    expectedVersion: z.number().int().positive(),
  }).strict();

  const MatterScheduleRuleSchema = z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('once'),
      at: z.string().trim().min(1).max(64),
    }).strict(),
    z.object({
      kind: z.literal('interval'),
      everyMs: z.number().int().min(60_000).max(30 * 86_400_000),
      anchorMs: z.number().int().positive().optional(),
    }).strict(),
    z.object({
      kind: z.literal('cron'),
      expr: z.string().trim().min(1).max(120),
      tz: z.string().trim().min(1).max(100).optional(),
    }).strict(),
  ]);

  const MatterTriggerCreateSchema = z.object({
    kind: z.enum(['schedule', 'event']),
    repeat: z.boolean().default(true),
    schedule: MatterScheduleRuleSchema.optional(),
    conditionText: z.string().trim().min(1).max(500).optional(),
    sources: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    watcherPrompt: z.string().trim().max(2000).optional(),
  }).strict();

  const formatMatterDto = (matter: TrackedMatterRecord, readable: boolean) => ({
    id: matter.taskId,
    title: readable ? matter.title : '',
    objective: readable ? matter.objective : '',
    summary: readable ? matter.summary : '',
    lifecycleStatus: matter.lifecycleStatus,
    attentionStatus: matter.attentionStatus,
    endedReason: matter.endedReason ?? null,
    nextTriggerAtMs: matter.nextTriggerAtMs ?? null,
    expiresAt: matter.expiresAt ?? null,
    resumeAfter: matter.resumeAfter ?? null,
    version: matter.version,
    createdAt: matter.createdAt,
    updatedAt: matter.updatedAt,
  });

  const formatTriggerDto = (trigger: TaskTriggerRecord, readable: boolean) => ({
    triggerId: trigger.triggerId,
    taskId: trigger.taskId,
    kind: trigger.kind,
    enabled: trigger.enabled,
    repeat: trigger.repeat,
    consumed: trigger.consumed,
    ...(trigger.schedule ? { schedule: trigger.schedule } : {}),
    ...(trigger.nextRunAtMs != null ? { nextRunAtMs: trigger.nextRunAtMs } : {}),
    ...(readable && trigger.conditionText ? { conditionText: trigger.conditionText } : {}),
    sources: readable ? trigger.sources : [],
    armedAtMs: trigger.armedAtMs,
    ...(readable && trigger.watcherPrompt ? { watcherPrompt: trigger.watcherPrompt } : {}),
    ...(trigger.lastTriggeredAtMs != null ? { lastTriggeredAtMs: trigger.lastTriggeredAtMs } : {}),
    consecutiveFailures: trigger.consecutiveFailures,
    version: trigger.version,
    createdAt: trigger.createdAt,
    updatedAt: trigger.updatedAt,
  });

  app.get('/api/proactivity/matters', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const rawStatus = c.req.query('status');
    const status = rawStatus === 'ended' || rawStatus === 'all' ? rawStatus : 'active';
    const rawLimit = Number(c.req.query('limit') ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 100)) : 30;
    const readable = canReadTasks(c);
    const items = listRecurringTasks(ownerId, { includeUndelegated: false, status, limit })
      .map(matter => formatMatterDto(matter, readable));
    return c.json({
      ok: true,
      payload: {
        items,
        waitingCount: items.filter(item => item.lifecycleStatus === 'active' && item.attentionStatus === 'needs_user').length,
      },
    });
  });

  app.get('/api/proactivity/matters/:taskId', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const matter = getRecurringTask(c.req.param('taskId'));
    if (!matter || matter.ownerId !== ownerId || !matter.delegated) {
      return c.json({ ok: false, error: 'Tracked matter not found' }, 404);
    }
    const readable = canReadTasks(c);
    const triggers = listTaskTriggers(matter.taskId).map(tr => formatTriggerDto(tr, readable));
    return c.json({
      ok: true,
      payload: {
        matter: formatMatterDto(matter, readable),
        triggers,
      },
    });
  });

  app.post('/api/proactivity/matters/:taskId/lifecycle', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = MatterLifecycleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid lifecycle request' }, 400);
    const taskId = c.req.param('taskId');
    const current = getRecurringTask(taskId);
    if (!current || current.ownerId !== ownerId || !current.delegated) {
      return c.json({ ok: false, error: 'Tracked matter not found' }, 404);
    }
    const result = parsed.data.action === 'end'
      ? endRecurringTask({ taskId, ownerId, reason: parsed.data.reason, expectedVersion: parsed.data.expectedVersion })
      : reopenRecurringTask({ taskId, ownerId, expectedVersion: parsed.data.expectedVersion, actorKind: 'user' });
    if (!result.ok) {
      return c.json({ ok: false, error: result.reason }, result.reason === 'not_found' ? 404 : 409);
    }
    const readable = canReadTasks(c);
    deps.service.emit?.('proactivity.follow_up.updated', { taskId, action: parsed.data.action });
    return c.json({ ok: true, payload: formatMatterDto(result.matter, readable) });
  });

  app.post('/api/proactivity/matters/:taskId/takeover', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = MatterTakeoverSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid takeover request' }, 400);
    const taskId = c.req.param('taskId');
    const current = getRecurringTask(taskId);
    if (!current || current.ownerId !== ownerId) {
      return c.json({ ok: false, error: 'Tracked matter not found' }, 404);
    }
    const result = takeoverRecurringTask({
      taskId,
      ownerId,
      expectedVersion: parsed.data.expectedVersion,
      actorKind: 'user',
    });
    if (!result.ok) {
      return c.json({ ok: false, error: result.reason }, result.reason === 'not_found' ? 404 : 409);
    }
    const readable = canReadTasks(c);
    deps.service.emit?.('proactivity.follow_up.updated', { taskId, action: 'takeover' });
    return c.json({ ok: true, payload: formatMatterDto(result.matter, readable) });
  });

  app.post('/api/proactivity/matters/:taskId/triggers', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = MatterTriggerCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid trigger payload' }, 400);
    let validatedSchedule: ReturnType<typeof normalizeAndValidateScheduleRule> | undefined;
    if (parsed.data.kind === 'schedule') {
      if (!parsed.data.schedule) {
        return c.json({ ok: false, error: 'Schedule rule is required for schedule triggers' }, 400);
      }
      try {
        validatedSchedule = normalizeAndValidateScheduleRule(parsed.data.schedule, Date.now());
      } catch (err) {
        const msg = err instanceof ScheduleValidationError ? err.message : 'Invalid schedule rule';
        return c.json({ ok: false, error: msg }, 400);
      }
    }
    if (parsed.data.kind === 'event' && !parsed.data.conditionText) {
      return c.json({ ok: false, error: 'conditionText is required for event triggers' }, 400);
    }
    const taskId = c.req.param('taskId');
    const current = getRecurringTask(taskId);
    if (!current || current.ownerId !== ownerId || !current.delegated || current.lifecycleStatus !== 'active') {
      return c.json({ ok: false, error: 'Active tracked matter not found' }, 404);
    }
    const effectiveRepeat = validatedSchedule?.kind === 'once' ? false : parsed.data.repeat;
    const trigger = createTaskTrigger({
      taskId,
      kind: parsed.data.kind,
      repeat: effectiveRepeat,
      schedule: validatedSchedule,
      conditionText: parsed.data.conditionText,
      sources: parsed.data.sources,
      watcherPrompt: parsed.data.watcherPrompt,
    });
    const readable = canReadTasks(c);
    deps.service.emit?.('proactivity.follow_up.updated', { taskId, triggerId: trigger.triggerId });
    return c.json({ ok: true, payload: formatTriggerDto(trigger, readable) }, 201);
  });
}
