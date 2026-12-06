import {
  A2uiClientActionEnvelopeSchema,
  UI_SURFACE_ACTION_ROUTE_PREFIX,
  UiSurfaceIdSchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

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

  authenticated.post(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/:surfaceId/actions`, async (c) => {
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
      const result = await executeUiSurfaceAction({
        surfaceId: surfaceId.data,
        envelope: parsedEnvelope.data,
        capabilities: buildDispatcher(deps),
        capabilityContext: capabilityHttpContext(c),
        onTriggerAgentTurn: options?.onTriggerAgentTurn,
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
