import type { Hono } from 'hono';

import { productReferenceRoute } from '@xopcai/gateway-contract';

import { createProductSearch, PRODUCT_SEARCH_KINDS } from '../../../capabilities/runtime/product-search.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerSearchRoutes(authenticated: Hono, { service }: AuthenticatedRouteDeps): void {
  const searchProducts = createProductSearch(
    () => service.notesServiceInstance,
    service.projects,
    () => service.calendarServiceInstance,
  );
  authenticated.get('/api/search', async (c) => {
    const query = c.req.query('q')?.trim() ?? '';
    if (query.length > 500) return c.json({ ok: false, error: 'q must be at most 500 characters' }, 400);
    if (!query) return c.json({ ok: true, query, hits: [], total: 0, truncated: false });

    const principal = getGatewayPrincipal(c);
    const requested = c.req.query('types')?.trim();
    const types = requested?.split(',').map(value => value.trim());
    const kinds = PRODUCT_SEARCH_KINDS.filter(kind => !types || types.includes(kind));
    const parsedLimit = Number.parseInt(c.req.query('limit') ?? '20', 10);
    const limit = Math.min(50, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 20));
    const liteParam = c.req.query('lite');
    const lite = liteParam === '1' || liteParam === 'true';
    const { hits, truncated } = await searchProducts({
      principalId: principal.principalId,
      surface: 'http',
      scopes: (['workspace.read', 'tasks.read'] as const).filter(scope => hasGatewayScope(principal.scopes, scope)),
      authorize: () => true,
      signal: c.req.raw.signal,
    }, { query, kinds, limit, lite }, hasGatewayScope(principal.scopes, 'sessions.read') ? { canRead: () => true } : undefined);

    return c.json({
      ok: true, query, total: hits.length, truncated,
      hits: hits.map(({ reference, payload, score, updatedAt }) => ({
        kind: reference.kind, id: `${reference.kind}:${reference.id}`, title: reference.title,
        subtitle: reference.summary, href: productReferenceRoute(reference), score, reference,
        ...(updatedAt ? { updatedAt } : {}),
        ...(payload ? { payload } : {}),
      })),
    });
  });
}
