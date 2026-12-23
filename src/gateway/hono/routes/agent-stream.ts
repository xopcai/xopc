import { clarificationResponseCommandSchema } from '@xopcai/gateway-contract';
import type { Hono } from 'hono';
import { messageReplyToInputSchema, parseUserTurnDocument, userTurnDocumentRefIds } from '@xopcai/gateway-contract';

import type { AuthenticatedRouteDeps } from './deps.js';
import { validateWebchatAttachments, validateWebchatContent } from '../../chat-limits.js';
import { parseTurnContextRefs } from '../../../agent/source-context/types.js';
import type { UserTurnAttachment } from '../../user-turn-input.js';
import { replaceLatestSessionTurn } from './session-input-handler.js';
import { handleSessionCommand, handleSessionInputReceipt, handleSessionPreparationRetry } from './session-command-handler.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { deviceExecutionPrincipalId, isDeviceExecutionInputOwner } from '../../../endpoint-tools/execution-actor.js';
import { getExternalAgentDriver, getExternalConversationAgent } from '../../../agent/external/index.js';
import { getSessionInputById } from '../../../storage/sqlite/session-input-repository.js';
import { externalAgentAccessError } from '../../security/external-agent-access.js';

export function registerAgentStreamRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, chatRateLimitMiddleware } = deps;

  authenticated.post('/api/agent/abort', chatRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => null);
    const runId =
      body && typeof body === 'object' && typeof (body as { runId?: unknown }).runId === 'string'
        ? (body as { runId: string }).runId.trim()
        : '';
    if (!runId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing runId' } },
        400,
      );
    }
    const abortPromise = service.abortAgentRun(runId);
    const STOP_HTTP_WAIT_MS = 400;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      abortPromise.then((result) => ({ done: true as const, result })),
      new Promise<{ done: false }>((resolve) => {
        timer = setTimeout(() => resolve({ done: false }), STOP_HTTP_WAIT_MS);
        timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!outcome.done) {
      void abortPromise.catch(() => {});
      return c.json({ ok: true, payload: { aborted: true, idle: false } }, 202);
    }
    return c.json({ ok: true, payload: outcome.result });
  });

  authenticated.get('/api/sessions/:conversationId/input-state', (c) => {
    const conversationId = (c.req.param('conversationId') ?? '').trim();
    if (!conversationId) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing conversationId' } }, 400);
    return c.json({ ok: true, payload: service.getSessionInputState(conversationId) });
  });

  authenticated.post('/api/sessions/:conversationId/inputs', chatRateLimitMiddleware, async (c) => {
    return handleSessionCommand(c, deps);
  });
  authenticated.post('/api/sessions/:conversationId/materialize', chatRateLimitMiddleware, c => handleSessionCommand(c, deps, true));
  authenticated.get('/api/sessions/:conversationId/input-receipts/:clientMessageId', c => handleSessionInputReceipt(c, deps));
  authenticated.post('/api/sessions/:conversationId/preparation/retry', chatRateLimitMiddleware, c => handleSessionPreparationRetry(c, deps));

  authenticated.post('/api/sessions/:conversationId/turns/:turnId/replace', chatRateLimitMiddleware, async (c) => {
    const conversationId = (c.req.param('conversationId') ?? '').trim();
    const turnId = (c.req.param('turnId') ?? '').trim();
    return replaceLatestSessionTurn(c, deps, conversationId, turnId);
  });

  authenticated.patch('/api/sessions/:conversationId/inputs/:inputId', chatRateLimitMiddleware, async (c) => {
    const conversationId = (c.req.param('conversationId') ?? '').trim();
    const inputId = c.req.param('inputId')?.trim() ?? '';
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.version !== 'number') return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing version' } }, 400);
    const principal = getGatewayPrincipal(c);
    const externalAgent = getExternalConversationAgent(conversationId);
    const forbidden = externalAgentAccessError(externalAgent, principal);
    if (forbidden) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: forbidden } }, 403);
    const attachments = Array.isArray(body.attachments) ? body.attachments : undefined;
    const replyToParsed = body.replyTo === undefined || body.replyTo === null
      ? { success: true as const, data: body.replyTo }
      : messageReplyToInputSchema.safeParse(body.replyTo);
    if (!replyToParsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid replyTo reference' } }, 400);
    }
    const contextRefs = body.contextRefs === undefined
      ? undefined
      : parseTurnContextRefs(body.contextRefs);
    if (contextRefs === null) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid source context references' } }, 400);
    if (externalAgent) {
      const input = getSessionInputById(conversationId, inputId);
      if (!input || !isDeviceExecutionInputOwner(conversationId, input.clientMessageId, principal)) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only the sender can edit this external Agent input' } }, 403);
      }
      const driver = getExternalAgentDriver(externalAgent.execution.kind);
      if (!driver.capabilities.supportsAttachments && (attachments?.length || contextRefs?.length)) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: `${driver.label} Project sessions currently accept text messages only.` } }, 400);
      }
    }
    if (typeof body.content === 'string') {
      const document = parseUserTurnDocument(body.content);
      const refIds = new Set((contextRefs ?? []).flatMap(ref => ref.refId ? [ref.refId] : []));
      if (document && !userTurnDocumentRefIds(document).every(refId => refIds.has(refId))) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Input contains an unknown context reference' } }, 400);
      }
    }
    if (body.content !== undefined) {
      const contentError = validateWebchatContent(body.content);
      if (contentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: contentError } }, 400);
    }
    const attachmentError = validateWebchatAttachments(attachments);
    if (attachmentError) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: attachmentError } }, 400);
    const result = await service.updateSessionInput(conversationId, inputId, {
      version: body.version,
      content: typeof body.content === 'string' ? body.content : undefined,
      attachments: attachments as UserTurnAttachment[] | undefined,
      contextRefs,
      replyTo: replyToParsed.data,
      thinking: typeof body.thinking === 'string' ? body.thinking : undefined,
      position: typeof body.position === 'number' ? body.position : undefined,
    });
    return result.ok
      ? c.json({ ok: true, payload: result.state })
      : c.json({
          ok: false,
          error: {
            code: result.contextUnavailable ? 'CONTEXT_UNAVAILABLE' : 'CONFLICT',
            message: result.contextUnavailable
              ? 'A referenced source changed or is no longer available. Select it again.'
              : 'Input changed',
          },
          payload: result.state,
        }, 409);
  });

  authenticated.delete('/api/sessions/:conversationId/inputs/:inputId', chatRateLimitMiddleware, (c) => {
    const conversationId = (c.req.param('conversationId') ?? '').trim();
    const inputId = c.req.param('inputId')?.trim() ?? '';
    const version = Number(c.req.query('version'));
    if (!Number.isFinite(version)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing version' } }, 400);
    const result = service.removeSessionInput(conversationId, inputId, version);
    return result.ok ? c.json({ ok: true, payload: result.state }) : c.json({ ok: false, error: { code: 'CONFLICT', message: 'Input changed' }, payload: result.state }, 409);
  });

  authenticated.get('/api/sessions/:conversationId/clarification', (c) => {
    const conversationId = (c.req.param('conversationId') ?? '').trim();
    if (!conversationId) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing conversationId' } }, 400);
    const snapshot = service.getClarificationState(conversationId, getGatewayPrincipal(c));
    if (!snapshot) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Session not found' } }, 404);
    const checkpoint = snapshot.clarification?.deviceInteraction;
    const grantRequest = snapshot.clarification?.deviceGrantRequest;
    const principal = getGatewayPrincipal(c);
    if ((checkpoint && deviceExecutionPrincipalId(principal) !== checkpoint.actorPrincipalId)
      || (grantRequest && (principal.kind !== 'owner' || !principal.scopes.includes('gateway.admin')
        || deviceExecutionPrincipalId(principal) !== grantRequest.actorPrincipalId))) {
      return c.json({ ok: true, payload: { ...snapshot, clarification: null } });
    }
    return c.json({ ok: true, payload: snapshot });
  });

  authenticated.post('/api/clarifications/:id/responses', chatRateLimitMiddleware, async (c) => {
    const id = c.req.param('id')?.trim() ?? '';
    const body = await c.req.json().catch(() => null);
    const command = clarificationResponseCommandSchema.safeParse(body);
    if (!id || !command.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid clarification response' } }, 400);
    }
    const result = service.resolveClarificationResponse({ id, ...command.data, responseActor: getGatewayPrincipal(c) });
    if (result.ok === true) return c.json({ ok: true, payload: result }, result.queued ? 202 : 200);
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'EXPIRED' ? 410 : result.code === 'INVALID' ? 400 : 409;
    const message = result.code === 'NOT_FOUND'
      ? 'This clarification is no longer active'
      : result.code === 'EXPIRED'
        ? 'This approval has expired'
        : result.code === 'INVALID'
          ? 'The clarification response is invalid'
          : 'The clarification changed; reload and try again';
    return c.json({ ok: false, error: { code: result.code, message }, payload: result.clarification }, status);
  });

  authenticated.post('/api/send', chatRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    const channel = typeof body?.channel === 'string' ? body.channel : '';
    const chatId = typeof body?.chatId === 'string' ? body.chatId : '';
    const content = typeof body?.content === 'string' ? body.content : '';
    if (!channel || !chatId || !content) {
      return c.json({
        ok: false,
        error: { code: 'BAD_REQUEST', message: 'Missing required fields: channel, chatId, content' },
      }, 400);
    }
    try {
      return c.json({ ok: true, payload: await service.sendMessage(channel, chatId, content) });
    } catch (error) {
      return c.json({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Unknown error' },
      }, 500);
    }
  });
}
