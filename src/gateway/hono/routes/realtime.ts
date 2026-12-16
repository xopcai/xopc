import { REALTIME_CAPABILITIES, REALTIME_PROTOCOL_VERSION, realtimeClientKindSchema } from '@xopcai/realtime-protocol';
import type { Hono } from 'hono';
import { z } from 'zod';

import { deviceExecutionPrincipalId } from '../../../endpoint-tools/execution-actor.js';
import { getP2pLinkService } from '../../../p2p-link/p2p-link-service.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { resolveP2pIngressPeerId } from '../../security/tunnel-ingress.js';

const ticketRequestSchema = z.strictObject({
  clientId: z.string().min(1).max(160),
  clientKind: realtimeClientKindSchema,
  protocolVersion: z.number().int().positive(),
});

export function registerRealtimeRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.post('/api/realtime/tickets', async (c) => {
    const parsed = ticketRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid realtime ticket request' } }, 400);
    }
    if (parsed.data.protocolVersion !== REALTIME_PROTOCOL_VERSION) {
      const clientIsOlder = parsed.data.protocolVersion < REALTIME_PROTOCOL_VERSION;
      return c.json({
        ok: false,
        error: {
          code: clientIsOlder ? 'CLIENT_UPDATE_REQUIRED' : 'GATEWAY_UPDATE_REQUIRED',
          message: clientIsOlder
            ? 'Update the client to connect to this Gateway.'
            : 'Update the Gateway to connect this client.',
          retryable: false,
          clientProtocolVersion: parsed.data.protocolVersion,
          gatewayProtocolVersion: REALTIME_PROTOCOL_VERSION,
        },
      }, 426);
    }
    try {
      const principal = getGatewayPrincipal(c);
      const peerId = resolveP2pIngressPeerId(c);
      const boundPeer = parsed.data.clientKind === 'mobile' && principal.deviceId && peerId
        && getP2pLinkService().isDevicePeer(principal.deviceId, peerId) ? peerId : undefined;
      const ticket = deps.service.realtime.tickets.issue(
        parsed.data.clientId,
        parsed.data.clientKind,
        {
          principalId: principal.principalId,
          principalKind: principal.kind,
          executionPrincipalId: deviceExecutionPrincipalId(principal),
          ...(principal.deviceId ? { deviceId: principal.deviceId } : {}),
          ...(principal.accessSessionId ? { accessSessionId: principal.accessSessionId } : {}),
          ...(boundPeer ? { p2pPeerId: boundPeer } : {}),
          scopes: principal.scopes,
        },
      );
      return c.json({ ok: true, payload: {
        ...ticket,
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
          capabilities: REALTIME_CAPABILITIES,
        },
      } });
    } catch (error) {
      return c.json({
        ok: false,
        error: { code: 'TICKET_LIMIT', message: error instanceof Error ? error.message : 'Ticket issue failed' },
      }, 503);
    }
  });
}
