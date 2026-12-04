import type { Hono } from 'hono';
import { z } from 'zod';

import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import {
  CreateProactiveSubscriptionSchema,
  PatchProactiveSubscriptionSchema,
  ProactiveItemResolutionSchema,
  createProactiveSubscription,
  getProactiveHubMetrics,
  listBufferedDigestCandidates,
  listProactiveInboxItems,
  listProactiveSubscriptions,
  listPulseDigests,
  patchProactiveSubscription,
} from '../../../proactive-hub/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const InboxQuerySchema = z.object({
  includeActed: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const DigestFlushBodySchema = z.object({
  windowLabel: z.string().trim().min(1).max(80).optional(),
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
