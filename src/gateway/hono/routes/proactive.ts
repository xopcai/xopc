import type { Hono } from 'hono';
import { z } from 'zod';

import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import {
  CreateProactiveSubscriptionSchema,
  DailyBriefingWindowSchema,
  EndpointContextSignalProducer,
  EndpointSignalReportSchema,
  PatchProactiveSubscriptionSchema,
  ProactiveItemResolutionSchema,
  createProactiveSubscription,
  generateDailyBriefing,
  getProactiveHubMetrics,
  listBufferedDigestCandidates,
  listDailyBriefings,
  listProactiveInboxItems,
  listProactiveSubscriptions,
  listPulseDigests,
  patchProactiveSubscription,
  recordAttentionConsumption,
  recordProactiveApprovalForAutonomy,
  recordProactiveRejectionForAutonomy,
} from '../../../proactive-hub/index.js';
import { getProactivitySettings } from '../../../proactive-hub/proactivity/settings.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const InboxQuerySchema = z.object({
  includeActed: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const DigestFlushBodySchema = z.object({
  windowLabel: z.string().trim().min(1).max(80).optional(),
}).strict();

const GenerateBriefingBodySchema = z.object({
  window: DailyBriefingWindowSchema.optional(),
  locale: z.enum(['zh', 'en']).optional(),
}).strict();

export function registerProactiveRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.get('/api/proactive/inbox', c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = InboxQuerySchema.safeParse({
      includeActed: c.req.query('includeActed'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid inbox query parameters' }, 400);
    return c.json({
      ok: true,
      payload: {
        items: listProactiveInboxItems(ownerId, parsed.data),
        metrics: getProactiveHubMetrics(ownerId),
      },
    });
  });

  authenticated.post('/api/proactive/inbox/:itemId/act', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = ProactiveItemResolutionSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid proactive item resolution' }, 400);
    try {
      const item = await deps.service.proactiveHubInstance.resolveItem(c.req.param('itemId'), input.data, ownerId);
      const syncAction = input.data.action === 'snooze'
        ? 'snoozed'
        : input.data.action === 'mute_rule'
          ? 'muted'
          : 'done';
      const receipt = recordAttentionConsumption(ownerId, {
        itemKey: `proactive:${item.id}`,
        surface: 'workbench',
        action: syncAction,
        ...(input.data.action === 'snooze' ? { untilMs: input.data.untilMs } : {}),
      });
      deps.service.emit?.('proactive.attention.synced', receipt);
      if (input.data.action === 'approve' || input.data.action === 'edit_and_approve') {
        const actionParams = item.proposedAction?.parameters;
        const inferredRisk: 'analysis' | 'external_read' | 'file_write' | 'external_write' =
          actionParams?.externalWrite === true
            ? 'external_write'
            : actionParams?.fileWrite === true
              ? 'file_write'
              : 'analysis';
        recordProactiveApprovalForAutonomy({
          ownerId,
          kind: item.category,
          projectId: item.provenance.matchedProjectId,
          title: item.title,
          risk: inferredRisk,
        });
      } else if (input.data.action === 'mute_rule') {
        recordProactiveRejectionForAutonomy({
          ownerId,
          kind: item.category,
          projectId: item.provenance.matchedProjectId,
          title: item.title,
        });
      }
      return c.json({ ok: true, payload: item });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Failed to resolve item' }, 409);
    }
  });

  authenticated.get('/api/proactive/digests', c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    return c.json({
      ok: true,
      payload: {
        digests: listPulseDigests(ownerId),
        bufferedCount: listBufferedDigestCandidates(ownerId).length,
      },
    });
  });

  authenticated.post('/api/proactive/digests/flush', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const body = DigestFlushBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ ok: false, error: 'Invalid digest flush request' }, 400);
    const digest = deps.service.proactiveHubInstance.flushDigest(body.data.windowLabel);
    return c.json({ ok: true, payload: { digest } });
  });

  authenticated.get('/api/proactive/briefings', c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const rawLimit = Number(c.req.query('limit'));
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 30 ? rawLimit : 10;
    return c.json({ ok: true, payload: { briefings: listDailyBriefings(ownerId, limit) } });
  });

  authenticated.post('/api/proactive/briefings/generate', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const body = GenerateBriefingBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ ok: false, error: 'Invalid briefing generate request' }, 400);
    const settings = getProactivitySettings(ownerId);
    const locale = body.data.locale ?? (c.req.query('locale')?.toLowerCase().startsWith('zh') ? 'zh' : 'en');
    let localHour = new Date().getUTCHours();
    try {
      localHour = Number(new Intl.DateTimeFormat('en-GB', {
        timeZone: settings.timezone,
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(Date.now()));
    } catch {
      // Fall back to UTC hour if settings.timezone is an invalid IANA string.
    }
    const window = body.data.window ?? (localHour < 14 ? 'morning' : 'evening');
    const advisor = (() => {
      try { return deps.service.homeIntelligence?.getAdvisor?.(locale); } catch { return undefined; }
    })();
    const briefing = generateDailyBriefing({
      ownerId,
      window,
      locale,
      timezone: settings.timezone,
      advisor,
    });
    return c.json({ ok: true, payload: { briefing } });
  });

  const endpointSignals = new EndpointContextSignalProducer({
    ingestEvent: (event) => {
      deps.service.automationServiceInstance.ingestEvent(event);
    },
  });

  authenticated.post('/api/proactive/signals/endpoint', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = EndpointSignalReportSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid endpoint signal report' }, 400);
    const result = endpointSignals.report(parsed.data, ownerId);
    return c.json({ ok: true, payload: result }, result.emitted ? 202 : 200);
  });

  authenticated.get('/api/proactive/subscriptions', c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    return c.json({ ok: true, payload: listProactiveSubscriptions(ownerId) });
  });

  authenticated.post('/api/proactive/subscriptions', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = CreateProactiveSubscriptionSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid subscription definition' }, 400);
    const created = createProactiveSubscription(ownerId, input.data, 'user_explicit');
    return c.json({ ok: true, payload: created }, 201);
  });

  authenticated.patch('/api/proactive/subscriptions/:subscriptionId', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const input = PatchProactiveSubscriptionSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: 'Invalid subscription patch' }, 400);
    try {
      const updated = patchProactiveSubscription(ownerId, c.req.param('subscriptionId'), input.data);
      return c.json({ ok: true, payload: updated });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Subscription update conflict' }, 409);
    }
  });
}
