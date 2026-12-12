import type { Context, Hono } from 'hono';
import {
  ProactiveFeedbackSchema,
  ProactivitySettingsSchema,
  ProactiveStrategyRollbackSchema,
  StopOneShotFollowUpRequestSchema,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import type { AuthenticatedRouteDeps } from '../../gateway/hono/routes/deps.js';
import { getGatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import { hasGatewayScope } from '../../gateway/security/gateway-scopes.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { getAssistant } from '../../assistant/repository.js';
import {
  getOneShotFollowUpDto,
  OneShotFollowUpConflictError,
  stopOneShotFollowUp,
} from './one-shot-follow-up.js';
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
} from './repository.js';
import { getProactiveHubMetrics } from '../repository.js';
import {
  deleteMatter,
  getMatter,
  listMatters,
  patchMatter,
} from '../matters.js';
import {
  CreateProactiveFocusRuleSchema,
  PatchProactiveFocusRuleSchema,
  createFocusRule,
  deleteFocusRule,
  listFocusRules,
  patchFocusRule,
} from '../focus-rules.js';
import {
  acceptAutonomyPromotion,
  dismissAutonomyPromotion,
  listAutonomyPromotions,
  rollbackAutonomyPromotion,
} from '../graduated-autonomy.js';
import {
  ConsumeAttentionInputSchema,
  recordAttentionConsumption,
} from '../attention-sync.js';
import { getProactivityObservabilitySnapshot } from '../metrics.js';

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
    const matters = listMatters(ownerId, { includeClosed: false });
    const hubMetrics = getProactiveHubMetrics(ownerId);
    const waitingMatterCount = matters.filter(m => m.status === 'waiting_user').length;
    const activeCount = matters.filter(m => m.status === 'active' || m.status === 'waiting_user').length
      + oneShot.length
      + recurring.filter(item => item.status === 'active').length;
    return c.json({
      ok: true,
      payload: {
        matters,
        oneShot,
        recurring,
        waitingMatterCount,
        inboxPendingCount: hubMetrics.inboxPendingCount,
        digestBufferedCount: hubMetrics.digestBufferedCount,
        activeCount,
      },
    });
  });

  app.get('/api/proactivity/matters/:matterId', c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const matter = getMatter(ownerId, c.req.param('matterId'));
    return matter ? c.json({ ok: true, payload: matter }) : c.json({ ok: false, error: 'Follow-up matter not found' }, 404);
  });

  app.patch('/api/proactivity/matters/:matterId', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const body = z.object({
      expectedRevision: z.number().int().positive().optional(),
      title: z.string().trim().min(1).max(140).optional(),
      goal: z.string().trim().min(1).max(800).optional(),
      notifyWhen: z.string().trim().min(1).max(400).optional(),
      doneCriteria: z.string().trim().max(400).optional(),
      status: z.enum(['active', 'paused', 'resolved']).optional(),
      deliveryPreference: z.enum(['auto', 'chat', 'inbox']).optional(),
      deadlineAt: z.number().int().positive().nullable().optional(),
      checkIntervalMs: z.number().int().min(15 * 60_000).max(7 * 86_400_000).optional(),
      userNote: z.string().trim().min(1).max(600).optional(),
      addUrls: z.array(z.string().max(2000)).max(4).optional(),
      addSearchQueries: z.array(z.string().max(200)).max(3).optional(),
    }).strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ ok: false, error: 'Invalid follow-up matter update' }, 400);
    try {
      const { matter } = patchMatter(ownerId, c.req.param('matterId'), {
        ...body.data,
        blocklist: deps.service.currentConfig.tools?.web?.blocklist,
      });
      deps.service.emit?.('proactivity.follow_up.updated', { matterId: matter.id, status: matter.status });
      return c.json({ ok: true, payload: matter });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Follow-up matter update failed' }, 409);
    }
  });

  app.post('/api/proactivity/matters/:matterId/check', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const matterId = c.req.param('matterId');
    const investigator = deps.service.matterInvestigatorInstance;
    if (!investigator) return c.json({ ok: false, error: 'Matter investigator is unavailable' }, 503);
    try {
      const updated = await investigator.checkNow(matterId, ownerId);
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Matter check failed' }, 409);
    }
  });

  app.delete('/api/proactivity/matters/:matterId', deps.strictRateLimitMiddleware, c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const matterId = c.req.param('matterId');
    const deleted = deleteMatter(ownerId, matterId);
    if (!deleted) return c.json({ ok: false, error: 'Follow-up matter not found' }, 404);
    deps.service.emit?.('proactivity.follow_up.updated', { matterId, deleted: true });
    return c.json({ ok: true });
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

  app.post('/api/proactivity/attention-sync/consume', deps.strictRateLimitMiddleware, async c => {
    const ownerId = owner(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = ConsumeAttentionInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid attention sync payload' }, 400);
    const receipt = recordAttentionConsumption(ownerId, parsed.data);
    deps.service.emit?.('proactive.attention.synced', receipt);
    return c.json({ ok: true, payload: receipt });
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
}
