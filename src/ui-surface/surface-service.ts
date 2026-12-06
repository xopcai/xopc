import { createHash, randomUUID } from 'node:crypto';

import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  A2uiClientActionEnvelopeSchema,
  A2uiSurfacePresentationSchema,
  A2uiV1ServerMessageSchema,
  PRODUCT_DELIVERY_VERSION,
  ProductReadContracts,
  UI_SURFACE_MAX_FALLBACK_CHARS,
  UI_SURFACE_MAX_MESSAGES,
  UiSurfaceActionBindingsMapSchema,
  UiSurfaceActionResponseSchema,
  UiSurfaceDisplayModeSchema,
  UiSurfaceIdSchema,
  UiSurfaceStatusSchema,
  isGatewayScope,
  type A2uiClientActionEnvelope,
  type A2uiSurfacePresentation,
  type A2uiV1ServerMessage,
  type GatewayScope,
  type HostEffectSpec,
  type ProductDeliveryEnvelope,
  type ProjectRecordSchema,
  type UiSurfaceActionBinding,
  type UiSurfaceActionBindingsMap,
  type UiSurfaceActionResponse,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  CapabilityError,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import { insertHiddenContext } from '../storage/sqlite/hidden-context-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import {
  appendUiSurfaceDataPatches,
  createUiSurface,
  getUiSurface,
  transitionUiSurfaceStatus,
  type PersistedUiSurface,
} from '../storage/sqlite/ui-surface-repository.js';
import { createLogger } from '../utils/logger.js';
import { projectA2uiDataPatchVersion, projectA2uiV1MessagesToV09 } from './a2ui-projection.js';

const log = createLogger('UiSurfaceService');

const MAX_INLINE_RESULT_JSON_BYTES = 16_384;
const MAX_SUMMARY_CHARS = 4_000;

type ProjectRecord = z.infer<typeof ProjectRecordSchema>;

export type UiSurfaceActionErrorCode =
  | 'NOT_FOUND'
  | 'SURFACE_LOCKED'
  | 'ACTION_NOT_ALLOWED'
  | 'INVALID_INPUT'
  | 'TURN_NOT_ACCEPTED'
  | 'APPROVAL_REQUIRED';

export interface UiSurfaceActionErrorResult {
  ok: false;
  code: UiSurfaceActionErrorCode;
  error: string;
  effects?: HostEffectSpec[];
}

export type UiSurfaceActionResult = UiSurfaceActionResponse | UiSurfaceActionErrorResult;

export const PersistA2uiSurfaceInputSchema = z.strictObject({
  surfaceId: UiSurfaceIdSchema.optional(),
  conversationId: z.string().trim().min(1).max(128),
  transcriptId: z.string().trim().min(1).max(128),
  messageId: z.string().trim().min(1).max(128).nullable().optional(),
  title: z.string().trim().min(1).max(120),
  catalogId: z.string().url().max(256).optional(),
  preferredDisplayMode: UiSurfaceDisplayModeSchema.default('inline'),
  status: UiSurfaceStatusSchema.default('active'),
  messagesV1: z.array(A2uiV1ServerMessageSchema).min(1).max(UI_SURFACE_MAX_MESSAGES),
  actionBindings: UiSurfaceActionBindingsMapSchema.default({}),
  fallbackMarkdown: z.string().trim().min(1).max(UI_SURFACE_MAX_FALLBACK_CHARS),
  uiMeta: z.record(z.string(), z.unknown()).nullable().optional(),
  now: z.number().int().nonnegative().optional(),
});

export type PersistA2uiSurfaceInput = z.input<typeof PersistA2uiSurfaceInputSchema>;

export interface PersistA2uiSurfaceResult {
  surface: PersistedUiSurface;
  presentation: A2uiSurfacePresentation;
}

export interface UiSurfaceDirectCapabilityContext {
  surface: PersistedUiSurface;
  envelope: A2uiClientActionEnvelope;
  binding: Extract<UiSurfaceActionBinding, { kind: 'direct_capability' }>;
}

export interface UiSurfaceDirectCapabilityPatchContext extends UiSurfaceDirectCapabilityContext {
  capabilityResult: unknown;
}

export type UiSurfacePatchBuilder = (
  ctx: UiSurfaceDirectCapabilityPatchContext,
) => A2uiV1ServerMessage[] | Promise<A2uiV1ServerMessage[]>;

export type UiSurfaceCapabilityInputMapper = (
  ctx: UiSurfaceDirectCapabilityContext,
) => unknown;

export interface UiSurfaceAgentTurnTriggerContext {
  surface: PersistedUiSurface;
  envelope: A2uiClientActionEnvelope;
  binding: Extract<UiSurfaceActionBinding, { kind: 'agent_turn' }>;
  hiddenContextId: string;
  summaryText: string;
  commitAcceptedAction: () => void;
}

export type UiSurfaceAgentTurnSubmission = { accepted: true; runId?: string } | { accepted: false };
export type UiSurfaceAgentTurnTrigger = (ctx: UiSurfaceAgentTurnTriggerContext) => Promise<UiSurfaceAgentTurnSubmission>;

class UiSurfaceSubmissionConflict extends Error {}

export interface ExecuteUiSurfaceActionInput {
  surfaceId?: string;
  envelope: unknown;
  expectedConversationId?: string;
  capabilities?: CapabilityDispatcher;
  capabilityContext?: CapabilityContext;
  approved?: boolean;
  approvalRequestId?: string;
  idempotencyKey?: string;
  mapCapabilityInput?: UiSurfaceCapabilityInputMapper;
  buildPatches?: UiSurfacePatchBuilder;
  onTriggerAgentTurn?: UiSurfaceAgentTurnTrigger;
  now?: number;
}

const patchBuilderRegistry = new Map<string, UiSurfacePatchBuilder>();
const capabilityInputMapperRegistry = new Map<string, UiSurfaceCapabilityInputMapper>();

/** Registers a named patch builder keyed by action name or capability ID. Returns an unregister handle. */
export function registerUiSurfacePatchBuilder(key: string, builder: UiSurfacePatchBuilder): () => void {
  patchBuilderRegistry.set(key, builder);
  return () => {
    if (patchBuilderRegistry.get(key) === builder) {
      patchBuilderRegistry.delete(key);
    }
  };
}

/** Registers a named capability input mapper keyed by action name or capability ID. Returns an unregister handle. */
export function registerUiSurfaceCapabilityInputMapper(
  key: string,
  mapper: UiSurfaceCapabilityInputMapper,
): () => void {
  capabilityInputMapperRegistry.set(key, mapper);
  return () => {
    if (capabilityInputMapperRegistry.get(key) === mapper) {
      capabilityInputMapperRegistry.delete(key);
    }
  };
}

function getMessageSurfaceId(message: A2uiV1ServerMessage): string {
  if ('createSurface' in message) return message.createSurface.surfaceId;
  if ('updateComponents' in message) return message.updateComponents.surfaceId;
  if ('updateDataModel' in message) return message.updateDataModel.surfaceId;
  return message.deleteSurface.surfaceId;
}

function inferCatalogId(messagesV1: readonly A2uiV1ServerMessage[]): string {
  for (const message of messagesV1) {
    if ('createSurface' in message) {
      return message.createSurface.catalogId;
    }
  }
  return A2UI_V1_BASIC_CATALOG_ID;
}

/**
 * Validates and persists a v1.0 A2UI surface, returning both the persisted
 * database record and an `A2uiSurfacePresentation` with auto-projected v0.9 messages.
 */
export function persistA2uiSurface(input: PersistA2uiSurfaceInput): PersistA2uiSurfaceResult {
  const parsed = PersistA2uiSurfaceInputSchema.parse(input);
  const firstMessageSurfaceId = getMessageSurfaceId(parsed.messagesV1[0]!);
  const surfaceId = parsed.surfaceId ?? firstMessageSurfaceId;

  for (const message of parsed.messagesV1) {
    const msgSurfaceId = getMessageSurfaceId(message);
    if (msgSurfaceId !== surfaceId) {
      throw new Error(
        `A2UI message surfaceId "${msgSurfaceId}" does not match target surfaceId "${surfaceId}"`,
      );
    }
  }

  const catalogId = parsed.catalogId ?? inferCatalogId(parsed.messagesV1);
  const messagesV09 = projectA2uiV1MessagesToV09(parsed.messagesV1);

  const presentation = A2uiSurfacePresentationSchema.parse({
    kind: 'a2ui_surface',
    surfaceId,
    protocolVersion: A2UI_PROTOCOL_V1,
    catalogId,
    title: parsed.title,
    preferredDisplayMode: parsed.preferredDisplayMode,
    status: parsed.status,
    messagesV1: parsed.messagesV1,
    messagesV09,
    fallbackMarkdown: parsed.fallbackMarkdown,
  });

  const surface = createUiSurface({
    surfaceId,
    conversationId: parsed.conversationId,
    transcriptId: parsed.transcriptId,
    messageId: parsed.messageId ?? null,
    kind: 'a2ui_surface',
    protocolVersion: A2UI_PROTOCOL_V1,
    catalogOrServer: catalogId,
    title: parsed.title,
    preferredDisplayMode: parsed.preferredDisplayMode,
    status: parsed.status,
    spec: parsed.messagesV1,
    actionBindings: parsed.actionBindings,
    fallbackMarkdown: parsed.fallbackMarkdown,
    uiMeta: parsed.uiMeta ?? null,
    now: parsed.now,
  });

  log.debug(
    {
      surfaceId,
      conversationId: parsed.conversationId,
      transcriptId: parsed.transcriptId,
      actionCount: Object.keys(parsed.actionBindings).length,
      phase: 'persistA2uiSurface',
    },
    `Persisted A2UI surface "${parsed.title}"`,
  );

  return { surface, presentation };
}

function summarizeContext(context: Record<string, unknown>): string {
  const entries = Object.entries(context);
  if (entries.length === 0) return '';
  const parts = entries.slice(0, 12).map(([key, value]) => {
    const rendered = typeof value === 'string' ? value : JSON.stringify(value);
    const clipped = rendered.length > 120 ? `${rendered.slice(0, 117)}...` : rendered;
    return `${key}=${clipped}`;
  });
  return parts.join(', ');
}

function formatSummaryTemplate(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    if (!Object.hasOwn(context, key)) return '';
    const value = context[key];
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

function clipSummaryText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_SUMMARY_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_SUMMARY_CHARS - 3)}...`;
}

function buildDirectCapabilityHiddenSummary(
  surface: PersistedUiSurface,
  envelope: A2uiClientActionEnvelope,
  binding: Extract<UiSurfaceActionBinding, { kind: 'direct_capability' }>,
): string {
  const ctxSummary = summarizeContext(envelope.action.context);
  const base = `User ran action "${envelope.action.name}" (${binding.capabilityId}) on "${surface.title}"`;
  return clipSummaryText(ctxSummary ? `${base}: ${ctxSummary}` : `${base}.`);
}

function buildAgentTurnHiddenSummary(
  surface: PersistedUiSurface,
  envelope: A2uiClientActionEnvelope,
  binding: Extract<UiSurfaceActionBinding, { kind: 'agent_turn' }>,
): string {
  if (binding.summaryTemplate?.trim()) {
    const formatted = formatSummaryTemplate(binding.summaryTemplate, envelope.action.context).trim();
    if (formatted) return clipSummaryText(formatted);
  }
  const ctxSummary = summarizeContext(envelope.action.context);
  const base = `User submitted "${envelope.action.name}" (intent: ${binding.intent}) on "${surface.title}"`;
  return clipSummaryText(ctxSummary ? `${base}: ${ctxSummary}` : `${base}.`);
}

function buildDefaultLastActionPatches(
  ctx: UiSurfaceDirectCapabilityPatchContext,
): A2uiV1ServerMessage[] {
  const value: Record<string, z.infer<ReturnType<typeof z.json>>> = {
    name: ctx.envelope.action.name,
    sourceComponentId: ctx.envelope.action.sourceComponentId,
    timestamp: ctx.envelope.action.timestamp,
    ok: true,
  };

  const jsonResult = z.json().safeParse(ctx.capabilityResult);
  if (jsonResult.success) {
    const encoded = JSON.stringify(jsonResult.data);
    if (encoded.length <= MAX_INLINE_RESULT_JSON_BYTES) {
      value.result = jsonResult.data;
    }
  }

  return [
    {
      version: A2UI_PROTOCOL_V1,
      updateDataModel: {
        surfaceId: ctx.surface.surfaceId,
        path: '/lastAction',
        value,
      },
    },
  ];
}

function buildActionIdempotencyKey(surfaceId: string, action: A2uiClientActionEnvelope['action']): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({
      surfaceId,
      name: action.name,
      sourceComponentId: action.sourceComponentId,
      timestamp: action.timestamp,
      context: action.context,
    }))
    .digest('hex')
    .slice(0, 32);
  return `a2ui:${surfaceId}:${action.name}:${digest}`.slice(0, 200);
}

function hasRequiredBindingScopes(
  callerScopes: readonly GatewayScope[],
  requiredScopes: readonly string[],
): boolean {
  if (requiredScopes.length === 0) return false;
  if (!requiredScopes.every(isGatewayScope)) return false;
  if (callerScopes.includes('gateway.admin')) return true;
  return requiredScopes.every(scope => (callerScopes as readonly string[]).includes(scope));
}

function resolveScopedCapabilityContext(
  base: CapabilityContext,
  surface: PersistedUiSurface,
  binding: Extract<UiSurfaceActionBinding, { kind: 'direct_capability' }>,
): CapabilityContext | null {
  if (binding.scopes.length === 0) {
    return null;
  }
  const validBindingScopes = binding.scopes.filter(isGatewayScope);
  if (validBindingScopes.length !== binding.scopes.length) {
    return null;
  }
  const narrowedScopes: readonly GatewayScope[] = base.scopes.includes('gateway.admin')
    ? validBindingScopes
    : validBindingScopes.filter(scope => base.scopes.includes(scope));
  if (narrowedScopes.length !== validBindingScopes.length) {
    return null;
  }

  return {
    ...base,
    scopes: narrowedScopes,
    allowedCapabilities: [binding.capabilityId],
    conversationId: surface.conversationId,
  };
}

/**
 * Server-side allowlisted A2UI action executor.
 *
 * Fail-closed guarantees:
 * - Rejects unknown surfaces or cross-conversation access (`NOT_FOUND`).
 * - Rejects actions against submitted/closed surfaces (`SURFACE_LOCKED`).
 * - Rejects any action name not explicitly bound in `surface.actionBindings` (`ACTION_NOT_ALLOWED`).
 * - Enforces approval gates (`APPROVAL_REQUIRED`) and scope narrowing on `direct_capability` bindings.
 */
export async function executeUiSurfaceAction(
  input: ExecuteUiSurfaceActionInput,
): Promise<UiSurfaceActionResult> {
  const parsedEnvelope = A2uiClientActionEnvelopeSchema.safeParse(input.envelope);
  if (!parsedEnvelope.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: `Invalid A2UI client action envelope: ${parsedEnvelope.error.issues[0]?.message ?? 'malformed payload'}`,
    };
  }

  const envelope = parsedEnvelope.data;
  const targetSurfaceId = input.surfaceId ?? envelope.action.surfaceId;
  if (targetSurfaceId !== envelope.action.surfaceId) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: 'Action surfaceId does not match target surfaceId',
    };
  }

  const surface = getUiSurface(targetSurfaceId);
  if (!surface) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      error: `UI surface "${targetSurfaceId}" not found`,
    };
  }

  if (input.expectedConversationId && surface.conversationId !== input.expectedConversationId) {
    log.warn(
      {
        surfaceId: targetSurfaceId,
        expectedConversationId: input.expectedConversationId,
        actualConversationId: surface.conversationId,
        phase: 'executeUiSurfaceAction',
      },
      'Rejected cross-conversation UI surface action',
    );
    return {
      ok: false,
      code: 'NOT_FOUND',
      error: `UI surface "${targetSurfaceId}" not found`,
    };
  }

  if (surface.kind !== 'a2ui_surface') {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      error: `UI surface "${targetSurfaceId}" does not accept A2UI actions`,
    };
  }

  if (surface.status !== 'active') {
    return {
      ok: false,
      code: 'SURFACE_LOCKED',
      error: `UI surface "${targetSurfaceId}" is ${surface.status} and locked against further actions`,
    };
  }

  const actionName = envelope.action.name;
  const binding: UiSurfaceActionBinding | undefined = Object.hasOwn(surface.actionBindings, actionName)
    ? surface.actionBindings[actionName]
    : undefined;

  if (!binding) {
    log.warn(
      {
        surfaceId: surface.surfaceId,
        actionName,
        conversationId: surface.conversationId,
        phase: 'executeUiSurfaceAction',
      },
      `Rejected unbound A2UI action "${actionName}"`,
    );
    return {
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
      error: `Action "${actionName}" is not allowed on surface "${surface.surfaceId}"`,
    };
  }

  if (binding.kind === 'host_effect') {
    return UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: surface.surfaceId,
      status: surface.status,
      revision: surface.revision,
      messages: [],
      effects: [binding.effect],
    });
  }

  const now = input.now ?? Date.now();

  if (binding.kind === 'agent_turn') {
    const notAccepted = {
      ok: false,
      code: 'TURN_NOT_ACCEPTED',
      error: 'The assistant did not accept this action. Please try again.',
    } as const;
    if (!input.onTriggerAgentTurn) return notAccepted;

    const hiddenContextId = `hc_${randomUUID()}`;
    const summaryText = buildAgentTurnHiddenSummary(surface, envelope, binding);
    let submittedSurface: PersistedUiSurface | undefined;
    const commitAcceptedAction = () => runSqliteWriteTransaction(() => {
      const active = binding.lockOnSubmit
        ? transitionUiSurfaceStatus({ surfaceId: surface.surfaceId, fromStatus: 'active', toStatus: 'submitted', now })
        : getUiSurface(surface.surfaceId);
      if (!active || active.status !== (binding.lockOnSubmit ? 'submitted' : 'active')) {
        throw new UiSurfaceSubmissionConflict();
      }
      insertHiddenContext({
        id: hiddenContextId,
        conversationId: surface.conversationId,
        transcriptId: surface.transcriptId,
        sourceSurfaceId: surface.surfaceId,
        sourceKind: 'a2ui_action',
        summaryText,
        payload: {
          intent: binding.intent,
          actionName,
          sourceComponentId: envelope.action.sourceComponentId,
          context: envelope.action.context,
        },
        now,
      });
      submittedSurface = active;
    });

    let submission: UiSurfaceAgentTurnSubmission;
    try {
      submission = await input.onTriggerAgentTurn({ surface, envelope, binding, hiddenContextId, summaryText, commitAcceptedAction });
    } catch (err) {
      if (err instanceof UiSurfaceSubmissionConflict) {
        return { ok: false, code: 'SURFACE_LOCKED', error: `UI surface "${surface.surfaceId}" is locked against further actions` };
      }
      log.warn({ err, actionName, surfaceId: surface.surfaceId }, 'UI surface continuation submission failed');
      return notAccepted;
    }
    if (!submission.accepted || !submittedSurface) return notAccepted;

    const triggeredRunId = submission.runId?.trim();
    return UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: surface.surfaceId,
      status: submittedSurface.status,
      revision: submittedSurface.revision,
      messages: [],
      effects: [],
      hiddenContextId,
      continuation: triggeredRunId ? 'started' : 'queued',
      ...(triggeredRunId ? { triggeredRunId } : {}),
    });
  }

  // binding.kind === 'direct_capability'
  if (!input.capabilities || !input.capabilityContext) {
    return {
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
      error: `Capability runtime is unavailable for action "${actionName}"`,
    };
  }

  if (!hasRequiredBindingScopes(input.capabilityContext.scopes, binding.scopes)) {
    log.warn(
      {
        surfaceId: surface.surfaceId,
        actionName,
        capabilityId: binding.capabilityId,
        requiredScopes: binding.scopes,
        phase: 'executeUiSurfaceAction',
      },
      `Denied A2UI action "${actionName}" due to missing or invalid scope`,
    );
    return {
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
      error: `Missing or invalid required scope for action "${actionName}"`,
    };
  }

  const scopedContext = resolveScopedCapabilityContext(input.capabilityContext, surface, binding);
  if (!scopedContext) {
    log.warn(
      {
        surfaceId: surface.surfaceId,
        actionName,
        capabilityId: binding.capabilityId,
        requiredScopes: binding.scopes,
        phase: 'executeUiSurfaceAction',
      },
      `Denied A2UI action "${actionName}" because binding scopes could not be narrowed`,
    );
    return {
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
      error: `Action "${actionName}" does not declare valid narrowed scopes`,
    };
  }

  let descriptor: ReturnType<CapabilityDispatcher['describe']>;
  try {
    descriptor = input.capabilities.describe(binding.capabilityId, scopedContext);
  } catch (error) {
    if (error instanceof CapabilityError) {
      if (error.code === 'FORBIDDEN') {
        return { ok: false, code: 'ACTION_NOT_ALLOWED', error: error.message };
      }
      if (error.code === 'NOT_FOUND') {
        return { ok: false, code: 'NOT_FOUND', error: error.message };
      }
    }
    throw error;
  }

  const isWriteCapability = descriptor.effect === 'local-write' || descriptor.effect === 'external-write';
  if ((binding.requiresApproval || isWriteCapability) && input.approved !== true) {
    return {
      ok: false,
      code: 'APPROVAL_REQUIRED',
      error: `Action "${actionName}" requires user approval before executing "${binding.capabilityId}"`,
      effects: [
        {
          kind: 'open_permission_review',
          ...(input.approvalRequestId ? { requestId: input.approvalRequestId } : {}),
        },
      ],
    };
  }

  const directCtx: UiSurfaceDirectCapabilityContext = { surface, envelope, binding };
  const inputMapper = input.mapCapabilityInput
    ?? capabilityInputMapperRegistry.get(actionName)
    ?? capabilityInputMapperRegistry.get(binding.capabilityId);
  const capabilityInput = inputMapper ? inputMapper(directCtx) : envelope.action.context;

  let capabilityResult: unknown;
  try {
    if (isWriteCapability) {
      capabilityResult = await input.capabilities.call(binding.capabilityId, capabilityInput, scopedContext, {
        majorVersion: descriptor.majorVersion,
        descriptorDigest: descriptor.descriptorDigest,
        idempotencyKey: input.idempotencyKey ?? buildActionIdempotencyKey(surface.surfaceId, envelope.action),
      });
    } else {
      capabilityResult = await input.capabilities.call(binding.capabilityId, capabilityInput, scopedContext);
    }
  } catch (error) {
    if (error instanceof CapabilityError) {
      if (error.code === 'INVALID_INPUT') {
        return { ok: false, code: 'INVALID_INPUT', error: error.message };
      }
      if (error.code === 'FORBIDDEN') {
        return { ok: false, code: 'ACTION_NOT_ALLOWED', error: error.message };
      }
      if (error.code === 'NOT_FOUND') {
        return { ok: false, code: 'NOT_FOUND', error: error.message };
      }
    }
    throw error;
  }

  const patchCtx: UiSurfaceDirectCapabilityPatchContext = {
    ...directCtx,
    capabilityResult,
  };
  const patchBuilder = input.buildPatches
    ?? patchBuilderRegistry.get(actionName)
    ?? patchBuilderRegistry.get(binding.capabilityId)
    ?? buildDefaultLastActionPatches;

  const rawPatches = await patchBuilder(patchCtx);
  const patchesV1 = z.array(A2uiV1ServerMessageSchema).max(UI_SURFACE_MAX_MESSAGES).parse(rawPatches);

  const updatedSurface = appendUiSurfaceDataPatches({
    surfaceId: surface.surfaceId,
    patches: patchesV1,
    now,
  }) ?? surface;

  let hiddenContextId: string | undefined;
  if (binding.syncToModel === 'hidden_context') {
    const hidden = insertHiddenContext({
      conversationId: surface.conversationId,
      transcriptId: surface.transcriptId,
      sourceSurfaceId: surface.surfaceId,
      sourceKind: 'a2ui_action',
      summaryText: buildDirectCapabilityHiddenSummary(surface, envelope, binding),
      payload: {
        actionName,
        sourceComponentId: envelope.action.sourceComponentId,
        capabilityId: binding.capabilityId,
        context: envelope.action.context,
      },
      now,
    });
    hiddenContextId = hidden.id;
  }

  const responseMessages = projectA2uiDataPatchVersion(patchesV1, envelope.version);

  return UiSurfaceActionResponseSchema.parse({
    ok: true,
    surfaceId: surface.surfaceId,
    status: updatedSurface.status,
    revision: updatedSurface.revision,
    messages: responseMessages,
    effects: [],
    ...(hiddenContextId ? { hiddenContextId } : {}),
  });
}

// ---------------------------------------------------------------------------
// Built-in PR #51 Project Comparison adapter & surface builder
// ---------------------------------------------------------------------------

function formatProjectStatusText(project: Pick<ProjectRecord, 'status' | 'health'>): string {
  return project.health === 'unknown'
    ? project.status
    : `${project.status} · ${project.health.replaceAll('_', ' ')}`;
}

// Register built-in input mapping and patch builder for the `inspectProject` comparison action.
registerUiSurfaceCapabilityInputMapper('inspectProject', ({ envelope }) => {
  const ctx = envelope.action.context;
  if (typeof ctx.id === 'string' && ctx.id.trim()) {
    return { id: ctx.id };
  }
  if (typeof ctx.projectId === 'string' && ctx.projectId.trim()) {
    return { id: ctx.projectId };
  }
  return ctx;
});

registerUiSurfacePatchBuilder('inspectProject', ({ surface, envelope, capabilityResult }) => {
  const parsed = ProductReadContracts['xopc.projects.get'].output.safeParse(capabilityResult);
  if (!parsed.success) {
    return buildDefaultLastActionPatches({
      surface,
      envelope,
      binding: {
        kind: 'direct_capability',
        capabilityId: 'xopc.projects.get',
        scopes: ['workspace.read'],
        syncToModel: 'none',
        requiresApproval: false,
      },
      capabilityResult,
    });
  }

  const { project } = parsed.data;
  const status = formatProjectStatusText(project);
  const summary = typeof project.description === 'string' ? project.description.trim().slice(0, 180) : undefined;
  const patches: A2uiV1ServerMessage[] = [];

  if (envelope.action.sourceComponentId.startsWith('inspect_')) {
    const index = envelope.action.sourceComponentId.slice('inspect_'.length);
    if (/^\d+$/.test(index)) {
      patches.push({
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: surface.surfaceId,
          path: `/project_${index}/status`,
          value: status,
        },
      });
    }
  }

  patches.push({
    version: A2UI_PROTOCOL_V1,
    updateDataModel: {
      surfaceId: surface.surfaceId,
      path: '/selection',
      value: [`Selected ${project.name.slice(0, 200)}`, status, summary].filter(Boolean).join(' · '),
    },
  });

  return patches;
});

export interface BuildProjectComparisonSurfaceOptions {
  surfaceId?: string;
  messageId?: string | null;
  now?: number;
}

export interface BuildProjectComparisonSurfaceResult extends PersistA2uiSurfaceResult {
  delivery: ProductDeliveryEnvelope;
}

/**
 * Builds and persists a generic A2UI v1.0 project comparison surface demonstrating
 * how PR #51's project comparison maps cleanly onto the generic A2UI surface service.
 */
export function buildProjectComparisonSurface(
  projects: readonly ProjectRecord[],
  conversationId: string,
  transcriptId: string,
  options?: BuildProjectComparisonSurfaceOptions,
): BuildProjectComparisonSurfaceResult {
  const surfaceId = options?.surfaceId ?? `comparison_${randomUUID()}`;
  const dataModel: Record<string, string | { id: string; status: string }> = {
    selection: 'Select a project to inspect',
  };
  for (const [index, project] of projects.entries()) {
    dataModel[`project_${index}`] = {
      id: project.id,
      status: formatProjectStatusText(project),
    };
  }

  const rows = projects.flatMap((_, index) => [`separator_${index}`, `row_${index}`]);
  const components: Array<Record<string, z.infer<ReturnType<typeof z.json>>>> = [
    {
      id: 'root',
      component: 'Column',
      align: 'start',
      children: ['title', ...rows, 'separator_selection', 'selection'],
    },
    {
      id: 'title',
      component: 'Text',
      variant: 'body',
      text: '#### Project comparison',
    },
    { id: 'separator_selection', component: 'Divider', axis: 'horizontal' },
    { id: 'selection', component: 'Text', variant: 'caption', text: { '@path': '/selection' } },
  ];

  for (const [index, project] of projects.entries()) {
    const key = `project_${index}`;
    const name = project.name.slice(0, 200);
    components.push(
      { id: `separator_${index}`, component: 'Divider', axis: 'horizontal' },
      { id: `row_${index}`, component: 'Row', align: 'center', children: [key, `inspect_${index}`] },
      { id: key, component: 'Column', weight: 1, align: 'start', children: [`name_${index}`, `status_${index}`] },
      { id: `name_${index}`, component: 'Text', variant: 'body', text: `##### ${name}` },
      { id: `status_${index}`, component: 'Text', variant: 'caption', text: { '@path': `/${key}/status` } },
      { id: `label_${index}`, component: 'Text', text: `Inspect ${project.name.slice(0, 120)}` },
      {
        id: `inspect_${index}`,
        component: 'Button',
        variant: 'borderless',
        child: `label_${index}`,
        action: {
          event: {
            name: 'inspectProject',
            context: {
              projectId: { '@path': `/${key}/id` },
              status: { '@path': `/${key}/status` },
            },
          },
        },
      },
    );
  }

  const messagesV1: A2uiV1ServerMessage[] = [
    {
      version: A2UI_PROTOCOL_V1,
      createSurface: {
        surfaceId,
        catalogId: A2UI_V1_BASIC_CATALOG_ID,
        components,
        dataModel,
      },
    },
  ];

  const actionBindings: UiSurfaceActionBindingsMap = {
    inspectProject: {
      kind: 'direct_capability',
      capabilityId: 'xopc.projects.get',
      scopes: ['workspace.read'],
      syncToModel: 'none',
      requiresApproval: false,
    },
  };

  const fallbackLines = [
    '### Project comparison',
    ...projects.map(project => `- **${project.name.slice(0, 200)}**: ${formatProjectStatusText(project)}`),
  ];

  const { surface, presentation } = persistA2uiSurface({
    surfaceId,
    conversationId,
    transcriptId,
    messageId: options?.messageId ?? null,
    title: 'Project comparison',
    preferredDisplayMode: 'inline',
    messagesV1,
    actionBindings,
    fallbackMarkdown: fallbackLines.join('\n'),
    now: options?.now,
  });

  const delivery: ProductDeliveryEnvelope = {
    version: PRODUCT_DELIVERY_VERSION,
    operation: 'opened',
    related: projects.map(project => ({
      kind: 'project',
      id: project.id,
      title: project.name,
      status: project.status,
      capabilities: ['open'],
    })),
    presentation,
  };

  return { surface, presentation, delivery };
}
