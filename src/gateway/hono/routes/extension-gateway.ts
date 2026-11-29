import type { Hono } from 'hono';

import type { AuthenticatedRouteDeps } from './deps.js';

export function registerExtensionGatewayRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  // ========== Extension Gateway Methods ==========

  // POST /api/gateway/:method - Invoke a gateway method
  authenticated.post('/api/gateway/:method', async (c) => {
    const method = c.req.param('method');
    const params = await c.req.json().catch(() => ({}));
    try {
      const result = await service.invokeGatewayMethod(method, params);
      return c.json({ ok: true, result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      const code = (err as { code?: string })?.code;
      const status = code === 'METHOD_NOT_FOUND' || message.startsWith('Unknown gateway method:')
        ? 404
        : code === 'ETIMEDOUT'
          ? 504
          : 502;
      return c.json({ ok: false, error: message }, status);
    }
  });
}
