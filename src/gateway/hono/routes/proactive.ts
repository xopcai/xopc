import type { Hono } from 'hono';
import { z } from 'zod';

import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import {
  ProactiveItemResolutionSchema,
  StructuredProactiveFeedbackSchema,
  getProactiveHubMetrics,
  listProactiveInboxItems,
  recordProactiveRejectionForAutonomy,
  recordStructuredProactiveFeedback,
} from '../../../proactive-hub/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const InboxQuerySchema = z.object({
  includeActed: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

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
      deps.service.emit?.('proactive.attention.synced', {
        itemKey: `proactive:${item.id}`,
        action: input.data.action,
      });
      if (input.data.action === 'mute_rule') {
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

  authenticated.post('/api/proactive/feedback', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = StructuredProactiveFeedbackSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid proactive feedback payload' }, 400);
    const result = recordStructuredProactiveFeedback(ownerId, parsed.data);
    return c.json({ ok: true, payload: result });
  });
}
