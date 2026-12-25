import type { Hono } from 'hono';

import type { SelfConfigDomain } from '../../../self-config/index.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const DOMAIN_VALUES = new Set<SelfConfigDomain>([
  'all',
  'models',
  'voice',
  'web_search',
  'channels',
  'browser',
  'profile',
  'appearance',
  'compaction',
]);

export function registerSelfConfigRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  authenticated.get('/api/self-config/inspect', async (c) => {
    const domainParam = (c.req.query('domain') ?? 'all').trim() as SelfConfigDomain;
    if (!DOMAIN_VALUES.has(domainParam)) {
      return c.json({ ok: false, error: `Unsupported domain: ${domainParam}` }, 400);
    }
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    try {
      const result = await service.selfConfig.inspect(domainParam, ownerId);
      return c.json({ ok: true, payload: result });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  authenticated.get('/api/self-config/changes', async (c) => {
    const limitRaw = Number(c.req.query('limit') ?? 20);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 20;
    return c.json({ ok: true, payload: { items: service.selfConfig.listChanges(limit) } });
  });

  authenticated.post('/api/self-config/changes/:changeId/rollback', strictRateLimitMiddleware, async (c) => {
    const changeId = c.req.param('changeId');
    const result = await service.selfConfig.rollback(changeId);
    if (!result.ok) {
      return c.json({ ok: false, error: result.error }, result.error?.includes('not found') ? 404 : 409);
    }
    return c.json({ ok: true, payload: { receipt: result.receipt } });
  });
}
