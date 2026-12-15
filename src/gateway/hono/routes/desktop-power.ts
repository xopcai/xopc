import type { Hono } from 'hono';

import {
  DesktopPowerCommandResultSchema,
  DesktopPowerReportSchema,
} from '../../desktop-power-state.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export function registerDesktopPowerRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.get('/api/desktop/power-state', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.status')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    return c.json({ ok: true, power: deps.service.desktopPower.getSnapshot() });
  });

  authenticated.post('/api/desktop/power-state', async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = DesktopPowerReportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid desktop power state payload' }, 400);
    }
    const power = deps.service.desktopPower.reportSnapshot(parsed.data);
    deps.service.emit('desktop.power.updated', power);
    return c.json({ ok: true, power });
  });

  authenticated.delete('/api/desktop/power-state', (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    deps.service.desktopPower.markDisconnected();
    deps.service.emit('desktop.power.updated', deps.service.desktopPower.getSnapshot());
    return c.json({ ok: true });
  });

  authenticated.get('/api/desktop/power-commands/next', async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const rawTimeout = Number(c.req.query('timeoutMs'));
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 100 && rawTimeout <= 30_000
      ? rawTimeout
      : 25_000;
    const command = await deps.service.desktopPower.waitForCommand(c.req.raw.signal, timeoutMs);
    return c.json({ ok: true, command });
  });

  authenticated.post('/api/desktop/power-commands/:requestId/result', async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const requestId = c.req.param('requestId')?.trim();
    if (!requestId) {
      return c.json({ error: 'Missing requestId' }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = DesktopPowerCommandResultSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid command result payload' }, 400);
    }
    const matched = deps.service.desktopPower.completeCommand(requestId, parsed.data);
    if (parsed.data.snapshot) {
      deps.service.emit('desktop.power.updated', deps.service.desktopPower.getSnapshot());
    }
    return c.json({ ok: true, matched });
  });
}
