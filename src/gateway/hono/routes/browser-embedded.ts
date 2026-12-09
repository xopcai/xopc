import { verify } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  EMBEDDED_BROWSER_LAUNCH_HEADER,
  embeddedBrowserGrantSigningPayload,
  embeddedBrowserLeaseSigningPayload,
  embeddedBrowserResumeSigningPayload,
  embeddedBrowserRevokeSigningPayload,
  embeddedBrowserTakeoverSigningPayload,
} from '@xopcai/browser-control-contract/embedded';
import { endpointTurnClaimSchema } from '@xopcai/endpoint-tools-protocol';

import {
  browserAssistance,
  BrowserAssistanceError,
  suspendEmbeddedBrowserAssistance,
} from '../../../browser/assistance.js';
import { EmbeddedBrowserGrantError } from '../../../browser/embedded/grant-registry.js';
import { resolveDefaultAgentId } from '../../../agent/agent-scope.js';
import { resolveEffectiveAgentConfigForAgent } from '../../../config/agent-profile.js';
import { parseEndpointPublicKey } from '../../../endpoint-tools/auth.js';
import { endpointClaimBelongsToPrincipal } from '../../../endpoint-tools/turn-context.js';
import { getEndpointPrincipal } from '../../../storage/sqlite/endpoint-principal-repository.js';
import { getOrCreateGatewayIdentity } from '../../../storage/sqlite/gateway-identity-repository.js';
import { getSessionMetadata } from '../../../storage/sqlite/session-repository.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{80,140}$/);
const idSchema = z.string().trim().min(1).max(200);

const createGrantBodySchema = z.strictObject({
  origin: endpointTurnClaimSchema,
  grant: z.strictObject({
    grantId: idSchema,
    gatewayId: idSchema,
    principalId: idSchema,
    endpointId: idSchema,
    connectionInstanceId: idSchema,
    conversationId: idSchema,
    transcriptId: idSchema,
    tabId: idSchema,
    documentGeneration: z.number().int().positive(),
    origin: z.string().url().max(1024),
    mode: z.enum(['read', 'act']),
    epoch: z.number().int().positive(),
    issuedAt: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
    maxExpiresAt: z.number().int().positive(),
  }),
  signature: signatureSchema,
});

const leaseBodySchema = z.strictObject({
  origin: endpointTurnClaimSchema,
  epoch: z.number().int().positive(),
  signedAt: z.number().int().positive(),
  signature: signatureSchema,
});

const revokeBodySchema = z.strictObject({
  origin: endpointTurnClaimSchema,
  epoch: z.number().int().positive(),
  reason: z.string().min(1).max(200),
  signedAt: z.number().int().positive(),
  signature: signatureSchema,
});

const takeoverBodySchema = z.strictObject({
  origin: endpointTurnClaimSchema,
  grantId: idSchema,
  epoch: z.number().int().positive(),
  reason: z.string().min(1).max(400),
  signedAt: z.number().int().positive(),
  signature: signatureSchema,
});

const resumeBodySchema = z.strictObject({
  origin: endpointTurnClaimSchema,
  waitId: idSchema,
  grantId: idSchema,
  signedAt: z.number().int().positive(),
  signature: signatureSchema,
});

function verifySignedDesktopRequest(
  c: Context,
  deps: AuthenticatedRouteDeps,
  origin: { endpointId: string; token: string },
  signingPayload: string,
  signature: string,
): { ok: true; endpoint: NonNullable<ReturnType<AuthenticatedRouteDeps['service']['endpointTools']['registry']['get']>>; gatewayId: string }
  | { ok: false; response: Response } {
  const { service } = deps;
  if (!service.embeddedBrowserGrants.verifyLaunchSecret(c.req.header(EMBEDDED_BROWSER_LAUNCH_HEADER))) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'EMBEDDED_GATEWAY_REQUIRED', message: 'Embedded tab grants require the desktop-launched local Gateway.' } }, 403),
    };
  }
  if (!service.endpointTools.registry.verifyTurnClaim(origin.endpointId, origin.token)) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'INVALID_ENDPOINT', message: 'Desktop endpoint connection is not active.' } }, 401),
    };
  }
  if (!endpointClaimBelongsToPrincipal(service.endpointTools.registry, origin.endpointId, getGatewayPrincipal(c))) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Desktop endpoint does not belong to the authenticated principal.' } }, 403),
    };
  }
  const endpoint = service.endpointTools.registry.get(origin.endpointId);
  if (!endpoint || endpoint.kind !== 'desktop') {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'A live desktop endpoint is required.' } }, 403),
    };
  }
  const principal = getEndpointPrincipal(endpoint.principalId);
  if (!principal || principal.revokedAt !== undefined) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'PRINCIPAL_REVOKED', message: 'Desktop identity is not registered or has been revoked.' } }, 403),
    };
  }
  const key = parseEndpointPublicKey(principal.publicKey);
  const verified = verify('sha256', Buffer.from(signingPayload), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  if (!verified) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'Desktop grant signature verification failed.' } }, 403),
    };
  }
  const gatewayId = getOrCreateGatewayIdentity().id;
  return { ok: true, endpoint, gatewayId };
}

function handleGrantError(c: Context, error: unknown): Response {
  if (error instanceof EmbeddedBrowserGrantError) {
    return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status);
  }
  if (error instanceof BrowserAssistanceError) {
    return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status as 409 | 503);
  }
  return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) } }, 500);
}

export function registerEmbeddedBrowserRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  authenticated.post('/api/browser/embedded/grants', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = createGrantBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid embedded browser grant payload.' } }, 400);
    }
    const { origin, grant, signature } = parsed.data;
    const auth = verifySignedDesktopRequest(c, deps, origin, embeddedBrowserGrantSigningPayload(grant), signature);
    if (!auth.ok) return auth.response;

    if (grant.gatewayId !== auth.gatewayId) {
      return c.json({ ok: false, error: { code: 'GATEWAY_MISMATCH', message: 'Grant gateway identity does not match this Gateway.' } }, 403);
    }
    if (grant.principalId !== auth.endpoint.principalId || grant.endpointId !== auth.endpoint.endpointId) {
      return c.json({ ok: false, error: { code: 'ENDPOINT_MISMATCH', message: 'Grant endpoint identity mismatch.' } }, 403);
    }
    if (auth.endpoint.connectionInstanceId && grant.connectionInstanceId !== auth.endpoint.connectionInstanceId) {
      return c.json({ ok: false, error: { code: 'CONNECTION_CHANGED', message: 'Desktop Realtime connection instance changed. Re-authorize the tab.' } }, 409);
    }

    if (service.currentConfig.browser.enabled === false) {
      return c.json({ ok: false, error: { code: 'BROWSER_DISABLED', message: 'Browser Control is disabled in settings.' } }, 403);
    }
    const session = getSessionMetadata(grant.conversationId);
    if (!session) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Conversation was not found.' } }, 404);
    }
    if (session.transcriptId !== grant.transcriptId) {
      return c.json({ ok: false, error: { code: 'SESSION_CHANGED', message: 'Conversation transcript changed. Refresh and re-authorize.' } }, 409);
    }

    const agentId = session.agentId || resolveDefaultAgentId();
    const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
    if (effective.tools.browser_use?.mode === 'deny') {
      return c.json({ ok: false, error: { code: 'TOOL_DENIED', message: `Agent "${agentId}" does not allow browser_use.` } }, 403);
    }

    let normalizedOrigin: string;
    try {
      const u = new URL(grant.origin);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol');
      normalizedOrigin = u.origin;
    } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Grant origin must be an HTTP or HTTPS origin.' } }, 400);
    }

    try {
      const created = service.embeddedBrowserGrants.createGrant({ ...grant, origin: normalizedOrigin });
      return c.json({ ok: true, payload: created }, 201);
    } catch (error) {
      return handleGrantError(c, error);
    }
  });

  authenticated.post('/api/browser/embedded/grants/:grantId/lease', bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const grantId = c.req.param('grantId').trim();
    const parsed = leaseBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!grantId || !parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid grant lease payload.' } }, 400);
    }
    const existing = service.embeddedBrowserGrants.get(grantId);
    if (!existing) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Grant not found.' } }, 404);
    }
    const auth = verifySignedDesktopRequest(
      c,
      deps,
      parsed.data.origin,
      embeddedBrowserLeaseSigningPayload({
        grantId,
        gatewayId: existing.gatewayId,
        principalId: existing.principalId,
        endpointId: existing.endpointId,
        connectionInstanceId: existing.connectionInstanceId,
        epoch: parsed.data.epoch,
        signedAt: parsed.data.signedAt,
      }),
      parsed.data.signature,
    );
    if (!auth.ok) return auth.response;
    if (auth.endpoint.endpointId !== existing.endpointId || auth.endpoint.principalId !== existing.principalId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Grant belongs to another desktop endpoint.' } }, 403);
    }
    try {
      const updated = service.embeddedBrowserGrants.renewLease(grantId, parsed.data.epoch);
      return c.json({ ok: true, payload: { grantId: updated.grantId, lastLeaseAt: updated.lastLeaseAt, status: updated.status } });
    } catch (error) {
      return handleGrantError(c, error);
    }
  });

  authenticated.delete('/api/browser/embedded/grants/:grantId', bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const grantId = c.req.param('grantId').trim();
    const parsed = revokeBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!grantId || !parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid grant revoke payload.' } }, 400);
    }
    const existing = service.embeddedBrowserGrants.get(grantId);
    if (!existing) {
      return c.json({ ok: true, payload: { removed: false } });
    }
    const auth = verifySignedDesktopRequest(
      c,
      deps,
      parsed.data.origin,
      embeddedBrowserRevokeSigningPayload({
        grantId,
        gatewayId: existing.gatewayId,
        principalId: existing.principalId,
        endpointId: existing.endpointId,
        connectionInstanceId: existing.connectionInstanceId,
        epoch: parsed.data.epoch,
        reason: parsed.data.reason,
        signedAt: parsed.data.signedAt,
      }),
      parsed.data.signature,
    );
    if (!auth.ok) return auth.response;
    if (auth.endpoint.endpointId !== existing.endpointId || auth.endpoint.principalId !== existing.principalId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Grant belongs to another desktop endpoint.' } }, 403);
    }
    const revoked = service.embeddedBrowserGrants.revokeGrant(grantId, parsed.data.reason, parsed.data.epoch);
    return c.json({ ok: true, payload: { removed: Boolean(revoked) } });
  });

  authenticated.post('/api/browser/embedded/assistance/:conversationId/takeover', bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const conversationId = c.req.param('conversationId').trim();
    const parsed = takeoverBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!conversationId || !parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid embedded takeover payload.' } }, 400);
    }
    const existing = service.embeddedBrowserGrants.get(parsed.data.grantId);
    if (!existing || existing.conversationId !== conversationId) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Grant not found for this conversation.' } }, 404);
    }
    const auth = verifySignedDesktopRequest(
      c,
      deps,
      parsed.data.origin,
      embeddedBrowserTakeoverSigningPayload({
        conversationId,
        grantId: existing.grantId,
        gatewayId: existing.gatewayId,
        principalId: existing.principalId,
        endpointId: existing.endpointId,
        connectionInstanceId: existing.connectionInstanceId,
        epoch: parsed.data.epoch,
        reason: parsed.data.reason,
        signedAt: parsed.data.signedAt,
      }),
      parsed.data.signature,
    );
    if (!auth.ok) return auth.response;
    if (auth.endpoint.endpointId !== existing.endpointId || auth.endpoint.principalId !== existing.principalId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Grant belongs to another desktop endpoint.' } }, 403);
    }

    service.embeddedBrowserGrants.pauseGrant(existing.grantId, parsed.data.epoch, parsed.data.reason);
    const waiting = browserAssistance(conversationId);
    if (waiting?.status === 'open' && waiting.checkpoint.embeddedTab?.grantId === existing.grantId) {
      return c.json({ ok: true, payload: { paused: true, waitId: waiting.id } });
    }
    const activeRunId = existing.runId ?? service.agentRunner.getActiveRunId(conversationId);
    if (!activeRunId) {
      return c.json({ ok: true, payload: { paused: true } });
    }
    try {
      const wait = suspendEmbeddedBrowserAssistance(conversationId, activeRunId, {
        browserSessionId: existing.grantId,
        reason: parsed.data.reason,
        url: existing.origin,
        title: existing.origin,
        embeddedTab: { tabId: existing.tabId, origin: existing.origin, grantId: existing.grantId },
      });
      void service.agentRunner.abortAgentRun(activeRunId).catch(() => {});
      return c.json({ ok: true, payload: { paused: true, waitId: wait.id } });
    } catch (error) {
      return handleGrantError(c, error);
    }
  });

  authenticated.post('/api/browser/embedded/assistance/:conversationId/resume', bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const conversationId = c.req.param('conversationId').trim();
    const parsed = resumeBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!conversationId || !parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid embedded resume payload.' } }, 400);
    }
    const grant = service.embeddedBrowserGrants.get(parsed.data.grantId);
    if (!grant || grant.conversationId !== conversationId) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fresh embedded browser grant not found for this conversation.' } }, 404);
    }
    const auth = verifySignedDesktopRequest(
      c,
      deps,
      parsed.data.origin,
      embeddedBrowserResumeSigningPayload({
        conversationId,
        waitId: parsed.data.waitId,
        grantId: parsed.data.grantId,
        gatewayId: grant.gatewayId,
        principalId: grant.principalId,
        endpointId: grant.endpointId,
        connectionInstanceId: grant.connectionInstanceId,
        signedAt: parsed.data.signedAt,
      }),
      parsed.data.signature,
    );
    if (!auth.ok) return auth.response;
    if (auth.endpoint.endpointId !== grant.endpointId || auth.endpoint.principalId !== grant.principalId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Grant belongs to another desktop endpoint.' } }, 403);
    }
    try {
      const wait = browserAssistance(conversationId);
      if (wait?.id !== parsed.data.waitId || wait.checkpoint.embeddedTab?.tabId !== grant.tabId) {
        throw new BrowserAssistanceError('BROWSER_ASSISTANCE_CHANGED', 'This request belongs to a different browser tab.');
      }
      service.embeddedBrowserGrants.reserveForClientMessage({
        grantId: grant.grantId,
        conversationId,
        transcriptId: grant.transcriptId,
        endpointId: grant.endpointId,
        clientMessageId: `browser-assistance:${parsed.data.waitId}`,
      });
      service.resumeEmbeddedBrowserAssistance(conversationId, parsed.data.waitId, grant.grantId);
      return c.json({ ok: true, payload: { resumed: true, grantId: grant.grantId, waitId: parsed.data.waitId } });
    } catch (error) {
      return handleGrantError(c, error);
    }
  });
}
