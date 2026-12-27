import {
  clarificationSubmissionSchema,
  sideChatAbortBodySchema,
  sideChatConfigPatchBodySchema,
  sideChatCreateBodySchema,
  sideChatDisposeClientQuerySchema,
  sideChatFollowUpActionBodySchema,
  sideChatFollowUpDeleteQuerySchema,
  sideChatFollowUpPatchBodySchema,
  sideChatInputsBodySchema,
  sideChatListQuerySchema,
  sideChatQueueControlBodySchema,
} from '@xopcai/gateway-contract';
import type { Context, Hono } from 'hono';

import { validateWebchatAttachments, validateWebchatContent } from '../../chat-limits.js';
import {
  SideChatError,
  parseThinkingLevel,
  validateSideChatSelections,
} from '../../side-chat/index.js';
import type { UserTurnAttachment } from '../../user-turn-input.js';
import { createGatewayRouteLogger, logRouteError } from '../lib/route-logger.js';
import { defineGatewayRoute, type GatewayRouteValidationFailure } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const CLIENT_HEADER = 'x-xopc-client-instance-id';
const log = createGatewayRouteLogger('SideChats');

function invalidSideChatRequest(c: Context, failure: GatewayRouteValidationFailure): Response {
  const message = failure.kind === 'invalid_json'
    ? failure.message
    : failure.error.issues[0]?.message ?? failure.message;
  return respondSideChatError(c, new SideChatError(message, 'INVALID_REQUEST'));
}

export function registerSideChatRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/sessions/:parentConversationId/side-chats',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatCreateBodySchema,
    bodyParseMode: 'lenient-json',
    onInvalidRequest: invalidSideChatRequest,
    handler: async ({ c, body }) => {
      try {
        const clientInstanceId = readClientInstanceId(c, body.clientInstanceId);
        let selections;
        try {
          selections = validateSideChatSelections(body.selections);
        } catch (error) {
          throw new SideChatError(error instanceof Error ? error.message : 'Invalid selections', 'INVALID_REQUEST');
        }
        const sideChat = await service.sideChats.create({
          parentConversationId: c.req.param('parentConversationId'),
          clientInstanceId,
          selections,
          config: {
            agentId: body.agentId,
            modelRef: body.modelRef,
            thinkingLevel: parseThinkingLevel(body.thinkingLevel),
            ...(body.serviceTier !== undefined ? { serviceTier: body.serviceTier ?? undefined } : {}),
          },
        });
        return c.json({ ok: true, sideChat }, 201);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/side-chats',
    bundleId: null,
    querySchema: sideChatListQuerySchema,
    onInvalidRequest: invalidSideChatRequest,
    handler: async ({ c, query }) => {
      try {
        const result = await service.sideChats.listByClient(
          readClientInstanceId(c, query.clientInstanceId),
          query.parentConversationId,
        );
        return c.json({ ok: true, ...result });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/side-chats/:sideChatId',
    bundleId: null,
    handler: ({ c }) => {
      try {
        const sideChat = service.sideChats.get(c.req.param('sideChatId'), readClientInstanceId(c));
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/side-chats/:sideChatId/messages',
    bundleId: null,
    handler: ({ c }) => {
      try {
        const messages = service.sideChats.getMessages(c.req.param('sideChatId'), readClientInstanceId(c));
        return c.json({ ok: true, messages });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/side-chats/:sideChatId/config',
    bundleId: null,
    bodySchema: sideChatConfigPatchBodySchema,
    bodyParseMode: 'lenient-json',
    onInvalidRequest: invalidSideChatRequest,
    handler: async ({ c, body }) => {
      try {
        const clientId = readClientInstanceId(c, body.clientInstanceId);
        const sideChat = await service.sideChats.patchConfig(
          c.req.param('sideChatId'),
          clientId,
          {
            agentId: body.agentId,
            modelRef: body.modelRef,
            thinkingLevel: parseThinkingLevel(body.thinkingLevel),
            ...(body.serviceTier !== undefined ? { serviceTier: body.serviceTier } : {}),
          },
        );
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/heartbeat',
    bundleId: null,
    handler: ({ c }) => {
      try {
        const sideChat = service.sideChats.heartbeat(c.req.param('sideChatId'), readClientInstanceId(c));
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/extend',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    handler: ({ c }) => {
      try {
        return c.json({ ok: true, sideChat: service.sideChats.extend(c.req.param('sideChatId'), readClientInstanceId(c)) });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/inputs',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatInputsBodySchema,
    bodyParseMode: 'lenient-json',
    onInvalidRequest: invalidSideChatRequest,
    handler: async ({ c, body }) => {
      try {
        const contentError = validateWebchatContent(body.content);
        if (contentError) throw new SideChatError(contentError, 'INVALID_REQUEST');
        const attachmentError = validateWebchatAttachments(body.attachments);
        if (attachmentError) throw new SideChatError(attachmentError, 'INVALID_REQUEST');
        if (!body.content.trim() && !body.attachments?.length) {
          throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
        }
        const sideChatId = c.req.param('sideChatId');
        const clientInstanceId = readClientInstanceId(c, body.clientInstanceId);
        const input = {
          content: body.content,
          attachments: body.attachments as UserTurnAttachment[] | undefined,
          ...(body.clientMessageId ? { clientMessageId: body.clientMessageId } : {}),
        };
        const result = body.delivery === 'steer'
          ? await service.sideChatRuns.steer(sideChatId, clientInstanceId, input)
          : body.delivery === 'next' && typeof service.sideChatRuns.enqueue === 'function'
            ? service.sideChatRuns.enqueue(sideChatId, clientInstanceId, input)
            : {
                ...service.sideChatRuns.submit(sideChatId, clientInstanceId, input),
                delivery: 'next' as const,
              };
        return c.json({ ok: true, payload: result }, 202);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/side-chats/:sideChatId/inputs/:inputId',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatFollowUpPatchBodySchema,
    bodyParseMode: 'lenient-json',
    onInvalidRequest: invalidSideChatRequest,
    handler: ({ c, body }) => {
      try {
        if (body.content !== undefined) {
          const contentError = validateWebchatContent(body.content);
          if (contentError) throw new SideChatError(contentError, 'INVALID_REQUEST');
        }
        if (body.attachments !== undefined) {
          const attachmentError = validateWebchatAttachments(body.attachments);
          if (attachmentError) throw new SideChatError(attachmentError, 'INVALID_REQUEST');
        }
        const sideChat = service.sideChatRuns.updateFollowUp(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
          c.req.param('inputId'),
          {
            version: body.version,
            content: body.content,
            attachments: body.attachments as UserTurnAttachment[] | undefined,
            position: body.position,
          },
        );
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/side-chats/:sideChatId/inputs/:inputId',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    querySchema: sideChatFollowUpDeleteQuerySchema,
    onInvalidRequest: invalidSideChatRequest,
    handler: ({ c, query }) => {
      try {
        const sideChat = service.sideChatRuns.removeFollowUp(
          c.req.param('sideChatId'),
          readClientInstanceId(c, query.clientInstanceId),
          c.req.param('inputId'),
          query.version,
        );
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/inputs/:inputId/steer',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatFollowUpActionBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      try {
        const result = await service.sideChatRuns.steerFollowUp(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
          c.req.param('inputId'),
          body.version,
        );
        return c.json({ ok: true, payload: result, sideChat: result.sideChat }, 202);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/inputs/:inputId/send',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatFollowUpActionBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      try {
        const result = service.sideChatRuns.sendFollowUp(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
          c.req.param('inputId'),
          body.version,
        );
        return c.json({ ok: true, payload: result, sideChat: result.sideChat }, 202);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/queue/pause',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatQueueControlBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      try {
        const sideChat = service.sideChatRuns.pauseQueue(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
        );
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/queue/resume',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatQueueControlBodySchema,
    bodyParseMode: 'lenient-json',
    handler: ({ c, body }) => {
      try {
        const sideChat = service.sideChatRuns.resumeQueue(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
        );
        return c.json({ ok: true, sideChat });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/abort',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: sideChatAbortBodySchema,
    bodyParseMode: 'lenient-json',
    handler: async ({ c, body }) => {
      try {
        const aborted = await service.sideChatRuns.abort(
          c.req.param('sideChatId'),
          readClientInstanceId(c, body.clientInstanceId),
          body.runId,
        );
        return c.json({ ok: true, payload: { aborted } });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/clarify/:requestId',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    bodySchema: clarificationSubmissionSchema,
    bodyParseMode: 'lenient-json',
    onInvalidRequest: (c) =>
      respondSideChatError(c, new SideChatError('Invalid clarification response', 'INVALID_REQUEST')),
    handler: ({ c, body }) => {
      try {
        const handled = service.sideChatRuns.submitClarification(
          c.req.param('sideChatId'),
          readClientInstanceId(c),
          c.req.param('requestId'),
          body,
        );
        if (!handled) throw new SideChatError('Clarification request not found', 'NOT_FOUND');
        return c.json({ ok: true });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/side-chats/:sideChatId/promote',
    bundleId: null,
    middleware: deps.chatRateLimitMiddleware,
    handler: async ({ c }) => {
      try {
        const result = await service.sideChatPromotions.promote(
          c.req.param('sideChatId'),
          readClientInstanceId(c),
        );
        if (result.created) {
          service.emit?.('session.created', {
            key: result.conversationId,
            conversationId: result.conversationId,
            projectId: result.session?.projectId ?? null,
          });
        }
        return c.json({ ok: true, ...result }, result.created ? 201 : 200);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/side-chats/:sideChatId',
    bundleId: null,
    handler: async ({ c }) => {
      try {
        const removed = await service.sideChatRuns.dispose(c.req.param('sideChatId'), readClientInstanceId(c));
        return removed ? c.json({ ok: true }) : c.json({ ok: false, error: 'Side chat not found', code: 'NOT_FOUND' }, 404);
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/side-chats',
    bundleId: null,
    querySchema: sideChatDisposeClientQuerySchema,
    onInvalidRequest: invalidSideChatRequest,
    handler: async ({ c, query }) => {
      try {
        const removed = await service.sideChats.disposeClient(readClientInstanceId(c, query.clientInstanceId));
        return c.json({ ok: true, removed });
      } catch (error) {
        return respondSideChatError(c, error);
      }
    },
  });
}

function readClientInstanceId(c: Context, fallback?: unknown): string {
  const value = c.req.header(CLIENT_HEADER) || (typeof fallback === 'string' ? fallback : '');
  if (!value.trim()) throw new SideChatError('clientInstanceId is required', 'INVALID_REQUEST');
  return value.trim();
}

function respondSideChatError(c: Context, error: unknown): Response {
  if (!(error instanceof SideChatError)) {
    logRouteError(log, c, error, 'Side chat request failed');
    return c.json({ ok: false, error: 'Side chat request failed', code: 'INTERNAL_ERROR' }, 500);
  }
  const status = error.code === 'EXPIRED' ? 410
    : error.code === 'NOT_FOUND' || error.code === 'PARENT_NOT_FOUND' ? 404
    : error.code === 'CONFLICT' ? 409
    : error.code === 'CAPACITY_REACHED' ? 503
    : error.code === 'LIMIT_REACHED' ? 429 : 400;
  return c.json({ ok: false, error: error.message, code: error.code, reason: error.reason }, status);
}
