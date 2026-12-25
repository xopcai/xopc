import type { Hono } from 'hono';

import { endpointClaimBelongsToPrincipal } from '../../../endpoint-tools/turn-context.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const root = '/api/user-context/environment';

export function registerEndpointEnvironmentRoutes(app: Hono, deps: AuthenticatedRouteDeps) {
  const runtime = deps.service.endpointTools;
  app.get(root, c => {
    const actor = getGatewayPrincipal(c);
    c.header('Cache-Control', 'no-store');
    const snapshots = runtime.registry.list()
      .filter(endpoint => endpointClaimBelongsToPrincipal(runtime.registry, endpoint.endpointId, actor))
      .map(endpoint => runtime.contexts.view(endpoint.endpointId)).filter(Boolean);
    return c.json({ ok: true, payload: snapshots });
  });
  app.get(`${root}/endpoints/:endpointId`, c => {
    c.header('Cache-Control', 'no-store');
    const id = c.req.param('endpointId');
    if (!endpointClaimBelongsToPrincipal(runtime.registry, id, getGatewayPrincipal(c))) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Context source is not accessible' } }, 403);
    }
    try { return c.json({ ok: true, payload: { ...runtime.contexts.connection(id), context: runtime.contexts.view(id) } }); }
    catch { return c.json({ ok: false, error: { code: 'SOURCE_UNAVAILABLE', message: 'Context source is unavailable' } }, 409); }
  });
}
