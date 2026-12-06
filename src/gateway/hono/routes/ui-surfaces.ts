import {
  A2uiClientActionEnvelopeSchema,
  UI_SURFACE_ACTION_ROUTE_PREFIX,
  UiSurfaceIdSchema,
} from '@xopcai/gateway-contract';
import type { Hono, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

import { getExternalConversationAgent } from '../../../agent/external/index.js';
import { capabilityHttpContext, capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { CapabilityError, type CapabilityDispatcher } from '../../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../../capabilities/runtime/product.js';
import {
  getUiSurface,
  listUiSurfacesForConversation,
  listUiSurfacesForTranscript,
  type PersistedUiSurface,
} from '../../../storage/sqlite/ui-surface-repository.js';
import {
  executeUiSurfaceAction,
  type UiSurfaceActionErrorCode,
  type UiSurfaceAgentTurnTriggerContext,
} from '../../../ui-surface/surface-service.js';
import { createLogger } from '../../../utils/logger.js';
import { externalAgentAccessError } from '../../security/external-agent-access.js';
import { getGatewayPrincipal, type GatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createLogger('Hono:UiSurfaces');

const ConversationIdParamSchema = z.string().trim().min(1).max(128);
const TranscriptIdQuerySchema = z.string().trim().min(1).max(128);

export interface RegisterUiSurfaceRoutesOptions {
  createDispatcher?: (deps: Pick<AuthenticatedRouteDeps, 'service'>) => CapabilityDispatcher;
  onTriggerAgentTurn?: (
    ctx: UiSurfaceAgentTurnTriggerContext,
  ) => string | undefined | Promise<string | undefined>;
}

function defaultProductDispatcher(deps: Pick<AuthenticatedRouteDeps, 'service'>): CapabilityDispatcher {
  const service = deps.service;
  return createProductDispatcher(
    service?.notesServiceInstance ? () => service.notesServiceInstance : undefined,
    {
      getConfig: () => service?.currentConfig,
      getProjects: () => service?.projects,
      getAutomations: () => service?.automationServiceInstance,
      getWorkDiscovery: () => service?.workDiscovery,
      getLocalApps: () => service?.localApps,
      wake: runId => (runId ? service?.dispatchTaskRuns?.() : service?.dispatchTaskEvents?.()),
      abortConversation: async conversationId => {
        const liveRunId = service?.getActiveWebchatRunId?.(conversationId);
        if (liveRunId) await service?.abortAgentRun?.(liveRunId);
      },
    },
  );
}

function createDefaultAgentTurnTrigger(
  deps: Pick<AuthenticatedRouteDeps, 'service'>,
  principal: GatewayPrincipal,
): (ctx: UiSurfaceAgentTurnTriggerContext) => Promise<string | undefined> {
  return async ({ surface, envelope, binding, hiddenContext }) => {
    const submitSessionInput = deps.service?.submitSessionInput?.bind(deps.service);
    if (!submitSessionInput) return undefined;

    const externalForbidden = externalAgentAccessError(
      getExternalConversationAgent(surface.conversationId),
      principal,
    );
    if (externalForbidden) {
      log.warn(
        {
          surfaceId: surface.surfaceId,
          conversationId: surface.conversationId,
          actionName: envelope.action.name,
          phase: 'trigger_agent_turn',
        },
        `Skipped UI surface continuation turn: ${externalForbidden}`,
      );
      return undefined;
    }

    const clientMessageId = `ui-surface:${surface.surfaceId}:${hiddenContext.id}`.slice(0, 128);
    const content = [
      `[UI Surface Action — ${surface.title}]`,
      `Surface: ${surface.surfaceId} · Action: ${envelope.action.name} · Intent: ${binding.intent}`,
      hiddenContext.summaryText,
    ].join('\n');

    try {
      const submitted = await submitSessionInput({
        conversationId: surface.conversationId,
        expectedTranscriptId: surface.transcriptId,
        clientMessageId,
        delivery: 'next',
        origin: { type: 'system', source: 'internal' },
        content,
      });

      if (!submitted || typeof submitted !== 'object' || submitted.ok === false) {
        const code = submitted && typeof submitted === 'object' && 'code' in submitted
          ? String(submitted.code)
          : 'UNKNOWN';
        log.warn(
          {
            surfaceId: surface.surfaceId,
            conversationId: surface.conversationId,
            actionName: envelope.action.name,
            code,
            phase: 'trigger_agent_turn',
          },
          `UI surface continuation turn was not accepted (${code}); hidden context remains persisted`,
        );
        return undefined;
      }

      const latestState = deps.service?.getSessionInputState?.(surface.conversationId) ?? submitted.state;
      const matched = latestState?.inputs?.find((item) => item.clientMessageId === clientMessageId);
      const matchedRunId = matched?.runId?.trim();
      if (matchedRunId) return matchedRunId;
      if (matched?.status === 'running' && latestState?.activeRunId?.trim()) {
        return latestState.activeRunId.trim();
      }
      return undefined;
    } catch (error) {
      log.warn(
        {
          err: error,
          surfaceId: surface.surfaceId,
          conversationId: surface.conversationId,
          actionName: envelope.action.name,
          phase: 'trigger_agent_turn',
        },
        'Failed to trigger automatic UI surface continuation turn; hidden context remains persisted',
      );
      return undefined;
    }
  };
}

function uiSurfaceErrorStatus(code: UiSurfaceActionErrorCode): ContentfulStatusCode {
  switch (code) {
    case 'INVALID_INPUT':
      return 400;
    case 'ACTION_NOT_ALLOWED':
    case 'APPROVAL_REQUIRED':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'SURFACE_LOCKED':
      return 409;
  }
}

function parseListLimit(raw: string | undefined): number {
  if (!raw) return 100;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 100;
  return Math.max(1, Math.min(parsed, 500));
}

/**
 * Serializes a persisted UI surface for HTTP consumers without exposing
 * internal capability IDs or server-side scope policy details from `actionBindings`.
 */
function serializeUiSurfaceForHttp(surface: PersistedUiSurface) {
  return {
    surfaceId: surface.surfaceId,
    conversationId: surface.conversationId,
    transcriptId: surface.transcriptId,
    messageId: surface.messageId,
    kind: surface.kind,
    protocolVersion: surface.protocolVersion,
    catalogOrServer: surface.catalogOrServer,
    title: surface.title,
    preferredDisplayMode: surface.preferredDisplayMode,
    status: surface.status,
    spec: surface.spec,
    dataPatches: surface.dataPatches,
    uiMeta: surface.uiMeta,
    fallbackMarkdown: surface.fallbackMarkdown,
    revision: surface.revision,
    allowedActions: Object.keys(surface.actionBindings),
    createdAtMs: surface.createdAtMs,
    updatedAtMs: surface.updatedAtMs,
  };
}

export function registerUiSurfaceRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
  options?: RegisterUiSurfaceRoutesOptions,
): void {
  const buildDispatcher = options?.createDispatcher ?? defaultProductDispatcher;

  authenticated.get(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/:surfaceId`, (c) => {
    const surfaceId = UiSurfaceIdSchema.safeParse(c.req.param('surfaceId'));
    if (!surfaceId.success) {
      return c.json({ ok: false, code: 'INVALID_INPUT', error: 'Invalid surfaceId' }, 400);
    }

    const surface = getUiSurface(surfaceId.data);
    if (!surface) {
      return c.json({ ok: false, code: 'NOT_FOUND', error: `UI surface "${surfaceId.data}" not found` }, 404);
    }

    return c.json({
      ok: true,
      surface: serializeUiSurfaceForHttp(surface),
    });
  });

  authenticated.get('/api/conversations/:conversationId/ui-surfaces', (c) => {
    const conversationId = ConversationIdParamSchema.safeParse(c.req.param('conversationId'));
    if (!conversationId.success) {
      return c.json({ ok: false, code: 'INVALID_INPUT', error: 'Invalid conversationId' }, 400);
    }

    const rawTranscriptId = c.req.query('transcriptId');
    if (rawTranscriptId !== undefined && rawTranscriptId.length > 0) {
      const transcriptId = TranscriptIdQuerySchema.safeParse(rawTranscriptId);
      if (!transcriptId.success) {
        return c.json({ ok: false, code: 'INVALID_INPUT', error: 'Invalid transcriptId' }, 400);
      }
      const surfaces = listUiSurfacesForTranscript(conversationId.data, transcriptId.data);
      return c.json({
        ok: true,
        surfaces: surfaces.map(serializeUiSurfaceForHttp),
      });
    }

    const limit = parseListLimit(c.req.query('limit'));
    const surfaces = listUiSurfacesForConversation(conversationId.data, limit);
    return c.json({
      ok: true,
      surfaces: surfaces.map(serializeUiSurfaceForHttp),
    });
  });

  const postActionRateLimit: MiddlewareHandler =
    deps.chatRateLimitMiddleware ?? (async (_c, next) => { await next(); });

  authenticated.post(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/:surfaceId/actions`, postActionRateLimit, async (c) => {
    const surfaceId = UiSurfaceIdSchema.safeParse(c.req.param('surfaceId'));
    if (!surfaceId.success) {
      return c.json({ ok: false, code: 'INVALID_INPUT', error: 'Invalid surfaceId' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsedEnvelope = A2uiClientActionEnvelopeSchema.safeParse(body);
    if (!parsedEnvelope.success) {
      return c.json(
        {
          ok: false,
          code: 'INVALID_INPUT',
          error: `Invalid A2UI action envelope: ${parsedEnvelope.error.issues[0]?.message ?? 'malformed payload'}`,
        },
        400,
      );
    }

    if (parsedEnvelope.data.action.surfaceId !== surfaceId.data) {
      return c.json(
        {
          ok: false,
          code: 'INVALID_INPUT',
          error: 'Action surfaceId does not match route surfaceId',
        },
        400,
      );
    }

    try {
      const triggerAgentTurn =
        options?.onTriggerAgentTurn ?? createDefaultAgentTurnTrigger(deps, getGatewayPrincipal(c));
      const result = await executeUiSurfaceAction({
        surfaceId: surfaceId.data,
        envelope: parsedEnvelope.data,
        capabilities: buildDispatcher(deps),
        capabilityContext: capabilityHttpContext(c),
        onTriggerAgentTurn: triggerAgentTurn,
      });

      if (!result.ok) {
        return c.json(result, uiSurfaceErrorStatus(result.code));
      }

      return c.json(result, 200);
    } catch (error) {
      if (error instanceof CapabilityError) {
        return capabilityHttpError(c, error);
      }
      log.error(
        { err: error, surfaceId: surfaceId.data, actionName: parsedEnvelope.data.action.name, phase: 'post_action' },
        'UI surface action execution failed',
      );
      return c.json(
        {
          ok: false,
          code: 'INTERNAL',
          error: 'UI surface action execution failed',
        },
        500,
      );
    }
  });
}
