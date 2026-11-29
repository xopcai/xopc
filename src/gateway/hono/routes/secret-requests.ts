import { secretSubmissionPayloadSchema } from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'secret-requests';

function errorStatusForCode(code: string): 400 | 403 | 404 | 409 | 422 | 500 {
  switch (code) {
    case 'forbidden':
      return 403;
    case 'not_found':
      return 404;
    case 'already_answered':
    case 'agent_stopped':
      return 409;
    case 'reference_unreadable':
      return 422;
    case 'fields_mismatch':
    case 'bad_request':
    case 'invalid_ref':
      return 400;
    default:
      return 500;
  }
}

export function registerSecretRequestRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, chatRateLimitMiddleware } = deps;

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/sessions/:conversationId/secret-requests',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      c.header('Cache-Control', 'no-store');
      const conversationId = (c.req.param('conversationId') ?? '').trim();
      if (!conversationId) {
        return c.json({ ok: false, error: { code: 'bad_request', message: 'Missing conversationId' } }, 400);
      }
      const requests = await service.listSecretRequests(conversationId, getGatewayPrincipal(c));
      if (!requests) {
        return c.json({ ok: false, error: { code: 'not_found', message: 'Session not found' } }, 404);
      }
      return c.json({ requests });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/secret-requests/:id/responses',
    bundleId: BUNDLE_ID,
    middleware: chatRateLimitMiddleware,
    bodySchema: secretSubmissionPayloadSchema,
    onInvalidRequest: (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(
        { ok: false, error: { code: 'bad_request', message: 'Invalid secret request response payload' } },
        400,
      );
    },
    handler: async ({ c, body }) => {
      c.header('Cache-Control', 'no-store');
      const requestId = (c.req.param('id') ?? '').trim();
      if (!requestId) {
        return c.json(
          { ok: false, error: { code: 'bad_request', message: 'Invalid secret request response payload' } },
          400,
        );
      }

      const result = await service.resolveSecretRequestResponse({
        requestId,
        submission: body,
        actor: getGatewayPrincipal(c),
      });

      if (result.ok === true) {
        return c.json({ ok: true, request: result.request });
      }
      return c.json(
        { ok: false, error: { code: result.code, message: result.message } },
        errorStatusForCode(result.code),
      );
    },
  });
}
