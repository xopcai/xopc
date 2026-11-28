import { sessionHandoffRequestSchema } from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { SessionHandoffError } from '../../service/sessions-api.js';
import { createGatewayRouteLogger, logRouteError } from '../lib/route-logger.js';
import { respondStartupUnavailable } from '../lib/startup-unavailable.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createGatewayRouteLogger('SessionHandoff');

export function registerSessionHandoffRoutes(authenticated: Hono, { service }: AuthenticatedRouteDeps): void {
  authenticated.post('/api/sessions/:key/handoff', async (c) => {
    if (!service.isGatewayReady()) {
      return respondStartupUnavailable(c, 'sessions.handoff');
    }

    const key = c.req.param('key');
    if (service.voiceRealtime?.hasConversation(key)) {
      return c.json({
        ok: false,
        code: 'SESSION_BUSY',
        error: 'End the active voice call before handing off this session',
      }, 409);
    }

    const parsed = sessionHandoffRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({
        ok: false,
        code: 'BAD_REQUEST',
        error: parsed.error.issues[0]?.message ?? 'Invalid handoff request body',
      }, 400);
    }

    try {
      const result = await service.sessions.handoffToAgent(key, {
        targetAgentId: parsed.data.targetAgentId,
        confirmRestrictedContext: parsed.data.confirmRestrictedContext,
        throughTurnId: parsed.data.throughTurnId,
        principal: getGatewayPrincipal(c),
      });
      return c.json({ ok: true, ...result }, 201);
    } catch (err) {
      if (err instanceof SessionHandoffError) {
        return c.json({
          ok: false,
          code: err.code,
          error: err.message,
        }, err.status);
      }
      logRouteError(log, c, err, 'Failed to hand off session to target agent', {
        conversationId: key,
        targetAgentId: parsed.data.targetAgentId,
      });
      return c.json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : 'Failed to hand off session',
      }, 500);
    }
  });
}
