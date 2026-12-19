import {
  A2UI_PROTOCOL_V09,
  A2uiClientActionEnvelopeSchema,
  A2uiServerMessageSchema,
  UI_SURFACE_ACTION_ROUTE_PREFIX,
  UiSurfaceIdSchema,
  resolveUiSurfaceSubmissionPolicy,
  type UiSurfaceActionDescriptor,
} from '@xopcai/gateway-contract';
import type { Hono, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

import { getExternalConversationAgent } from '../../../agent/external/index.js';
import { capabilityHttpContext, capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { CapabilityError, type CapabilityDispatcher } from '../../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../../capabilities/runtime/product.js';
import { findSessionInput } from '../../../storage/sqlite/session-input-repository.js';
import {
  getUiSurface,
  listUiSurfacesForConversation,
  listUiSurfacesForTranscript,
  type PersistedUiSurface,
} from '../../../storage/sqlite/ui-surface-repository.js';
import { projectA2uiDataPatchVersion } from '../../../ui-surface/a2ui-projection.js';
import {
  buildUiSurfaceStateSnapshot,
  executeUiSurfaceAction,
  type UiSurfaceActionErrorCode,
  type UiSurfaceAgentTurnTrigger,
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
  onTriggerAgentTurn?: UiSurfaceAgentTurnTrigger;
}

function defaultProductDispatcher(deps: Pick<AuthenticatedRouteDeps, 'service'>): CapabilityDispatcher {
  const service = deps.service;
  return createProductDispatcher(
    service?.notesServiceInstance ? () => service.notesServiceInstance : undefined,
    {
      getConfig: () => service?.currentConfig,
      getProjects: () => service?.projects,
      getAutomations: () => service?.automationServiceInstance,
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
): UiSurfaceAgentTurnTrigger {
  return async ({ surface, envelope, binding, hiddenContextId, summaryText, commitAcceptedAction }) => {
    const submitSessionInput = deps.service?.submitSessionInput?.bind(deps.service);
    if (!submitSessionInput) return { accepted: false };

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
      return { accepted: false };
    }

    const clientMessageId = `ui-surface:${hiddenContextId}`;
    const content = [
      `[UI Surface Action — ${surface.title}]`,
      `Surface: ${surface.surfaceId} · Action: ${envelope.action.name} · Intent: ${binding.intent}`,
      summaryText,
    ].join('\n');

    try {
      const submitted = await submitSessionInput({
        conversationId: surface.conversationId,
        expectedTranscriptId: surface.transcriptId,
        clientMessageId,
        delivery: 'next',
        origin: { type: 'system', source: 'ui_surface' },
        content,
      }, { commitWithInput: commitAcceptedAction });

      if (!submitted.ok) {
        const { code } = submitted;
        log.warn(
          {
            surfaceId: surface.surfaceId,
            conversationId: surface.conversationId,
            actionName: envelope.action.name,
            code,
            phase: 'trigger_agent_turn',
          },
          `UI surface continuation turn was not accepted (${code})`,
        );
        return { accepted: false };
      }

      const matched = submitted.state.inputs.find(item => item.clientMessageId === clientMessageId);
      const runId = matched?.runId ?? (matched?.status === 'running' ? submitted.state.activeRunId : undefined);
      return { accepted: true, runId };
    } catch (error) {
      // A notification can fail after the input is committed. The stored receipt settles acceptance.
      const persisted = findSessionInput(surface.conversationId, clientMessageId);
      if (persisted) return { accepted: true, runId: persisted.runId };
      throw error;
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
    case 'TURN_NOT_ACCEPTED':
      return 503;
  }
}

function parseListLimit(raw: string | undefined): number {
  if (!raw) return 100;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 100;
  return Math.max(1, Math.min(parsed, 500));
}

function serializeActionDescriptorsForHttp(
  surface: PersistedUiSurface,
): Record<string, UiSurfaceActionDescriptor> {
  const descriptors: Record<string, UiSurfaceActionDescriptor> = {};
  for (const [actionName, binding] of Object.entries(surface.actionBindings)) {
    descriptors[actionName] = {
      kind: binding.kind,
      submissionPolicy: resolveUiSurfaceSubmissionPolicy(binding),
    };
  }
  return descriptors;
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
    closeReason: surface.closeReason,
    spec: surface.spec,
    dataPatches: surface.dataPatches,
    uiMeta: surface.uiMeta,
    fallbackMarkdown: surface.fallbackMarkdown,
    lastSubmission: surface.lastSubmission,
    revision: surface.revision,
    allowedActions: Object.keys(surface.actionBindings),
    actionDescriptors: serializeActionDescriptorsForHttp(surface),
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

    if (c.req.query('version') === A2UI_PROTOCOL_V09 && surface.kind === 'a2ui_surface') {
      const messages = z.array(A2uiServerMessageSchema).safeParse([
        ...(Array.isArray(surface.spec) ? surface.spec : []),
        ...surface.dataPatches,
      ]);
      return c.json({
        ok: true,
        surface: {
          surfaceId: surface.surfaceId,
          conversationId: surface.conversationId,
          title: surface.title,
          preferredDisplayMode: surface.preferredDisplayMode,
          status: surface.status,
          closeReason: surface.closeReason,
          fallbackMarkdown: surface.fallbackMarkdown,
          lastSubmission: surface.lastSubmission,
          revision: surface.revision,
          messagesV09: messages.success ? projectA2uiDataPatchVersion(messages.data, A2UI_PROTOCOL_V09) : [],
        },
      });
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

      if (!result.idempotentReplay && result.effects.length === 0) {
        const latest = getUiSurface(surfaceId.data);
        if (latest) {
          deps.service?.emit?.('ui_surface.updated', buildUiSurfaceStateSnapshot(latest));
        }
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
