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
  UiSurfaceStateSnapshotSchema,
  UiSurfaceStatusSchema,
  isGatewayScope,
  resolveUiSurfaceSubmissionPolicy,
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
  type UiSurfaceStateSnapshot,
  type UiSurfaceStatus,
  type UiSurfaceSubmissionReceipt,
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
  getUiSurfaceActionExecution,
  recordUiSurfaceActionExecution,
  updateUiSurfaceActionExecutionResponse,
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
  status?: UiSurfaceStatus;
  surfaceSnapshot?: UiSurfaceStateSnapshot;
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

class UiSurfaceIdempotentReplay extends Error {
  constructor(public readonly response: UiSurfaceActionResponse) {
    super('Idempotent replay');
  }
}

const UNSAFE_POINTER_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeJsonPointer(pointer: string): boolean {
  if (!pointer.startsWith('/') || pointer.length > 512) return false;
  for (const raw of pointer.slice(1).split('/')) {
    const decoded = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (UNSAFE_POINTER_SEGMENTS.has(decoded)) return false;
  }
  return true;
}

function extractBindingPointer(expr: unknown): string | null {
  if (!isPlainRecord(expr)) return null;
  if (typeof expr['@path'] === 'string' && isSafeJsonPointer(expr['@path'])) {
    return expr['@path'];
  }
  if (typeof expr.path === 'string' && isSafeJsonPointer(expr.path)) {
    return expr.path;
  }
  return null;
}

/**
 * Extracts `updateDataModel` patches for submitted form fields by matching the clicked
 * Button's `{ "@path": "/..." }` context bindings against `envelope.action.context`.
 * Persisting these patches ensures page refreshes restore the exact values the user submitted.
 */
function buildSubmittedFormDataPatches(
  surface: PersistedUiSurface,
  envelope: A2uiClientActionEnvelope,
): A2uiV1ServerMessage[] {
  const byId = new Map<string, Record<string, unknown>>();
  const collect = (messages: unknown) => {
    if (!Array.isArray(messages)) return;
    for (const msg of messages) {
      if (!isPlainRecord(msg)) continue;
      let components: unknown;
      if (isPlainRecord(msg.createSurface) && Array.isArray(msg.createSurface.components)) {
        components = msg.createSurface.components;
      } else if (isPlainRecord(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
        components = msg.updateComponents.components;
      }
      if (!Array.isArray(components)) continue;
      for (const comp of components) {
        if (isPlainRecord(comp) && typeof comp.id === 'string' && comp.id.length > 0) {
          byId.set(comp.id, comp);
        }
      }
    }
  };

  collect(surface.spec);
  collect(surface.dataPatches);

  const buttonNode = byId.get(envelope.action.sourceComponentId);
  if (!buttonNode || !isPlainRecord(buttonNode.action)) return [];

  const actionObj = buttonNode.action;
  const rawContextSpec = isPlainRecord(actionObj.event)
    ? actionObj.event.context
    : actionObj.context;
  if (!isPlainRecord(rawContextSpec)) return [];

  const patches: A2uiV1ServerMessage[] = [];
  for (const [key, bindingExpr] of Object.entries(rawContextSpec)) {
    if (patches.length >= UI_SURFACE_MAX_MESSAGES) break;
    if (!Object.hasOwn(envelope.action.context, key)) continue;
    const pointer = extractBindingPointer(bindingExpr);
    if (!pointer) continue;
    const parsedVal = z.json().safeParse(envelope.action.context[key]);
    if (!parsedVal.success) continue;
    patches.push({
      version: A2UI_PROTOCOL_V1,
      updateDataModel: {
        surfaceId: surface.surfaceId,
        path: pointer,
        value: parsedVal.data,
      },
    });
  }

  return patches;
}

/** Builds a compact, client-safe state snapshot for 409 lock conflicts and realtime broadcasts. */
export function buildUiSurfaceStateSnapshot(surface: PersistedUiSurface): UiSurfaceStateSnapshot {
  return UiSurfaceStateSnapshotSchema.parse({
    surfaceId: surface.surfaceId,
    conversationId: surface.conversationId,
    transcriptId: surface.transcriptId,
    title: surface.title,
    status: surface.status,
    closeReason: surface.closeReason,
    revision: surface.revision,
    dataPatches: surface.dataPatches,
    lastSubmission: surface.lastSubmission,
  });
}

function buildSurfaceLockedError(surface: PersistedUiSurface, reason?: string): UiSurfaceActionErrorResult {
  const latest = getUiSurface(surface.surfaceId) ?? surface;
  return {
    ok: false,
    code: 'SURFACE_LOCKED',
    error: reason ?? `UI surface "${latest.surfaceId}" is ${latest.status} and locked against further actions`,
    status: latest.status,
    surfaceSnapshot: buildUiSurfaceStateSnapshot(latest),
  };
}

function replayStoredActionExecution(
  surfaceId: string,
  clientActionId: string | undefined,
): UiSurfaceActionResponse | undefined {
  if (!clientActionId) return undefined;
  const existing = getUiSurfaceActionExecution(surfaceId, clientActionId);
  if (!existing) return undefined;
  const parsed = UiSurfaceActionResponseSchema.safeParse(existing.response);
  if (!parsed.success) return undefined;
  return UiSurfaceActionResponseSchema.parse({
    ...parsed.data,
    idempotentReplay: true,
  });
}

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

  // True idempotency: if this clientActionId already succeeded, replay its cached 200 response
  // even if the surface is now `submitted` or the component is locked.
  const replayed = replayStoredActionExecution(surface.surfaceId, envelope.clientActionId);
  if (replayed) {
    return replayed;
  }

  const actionName = envelope.action.name;
  const binding: UiSurfaceActionBinding | undefined = Object.hasOwn(surface.actionBindings, actionName)
    ? surface.actionBindings[actionName]
    : undefined;

  if (!binding) {
    if (surface.status !== 'active') {
      return buildSurfaceLockedError(surface);
    }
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

  // Side-effect-free host effects (e.g. open_product, set_display_mode) stay usable on
  // submitted or superseded cards so users can still inspect linked resources; explicitly closed surfaces stay locked.
  if (binding.kind === 'host_effect') {
    if (surface.status === 'closed' && surface.closeReason !== 'superseded') {
      return buildSurfaceLockedError(surface);
    }
    return UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: surface.surfaceId,
      status: surface.status,
      ...(surface.closeReason ? { closeReason: surface.closeReason } : {}),
      revision: surface.revision,
      messages: [],
      effects: [binding.effect],
    });
  }

  if (surface.status !== 'active') {
    return buildSurfaceLockedError(surface);
  }

  const policy = resolveUiSurfaceSubmissionPolicy(binding);
  const now = input.now ?? Date.now();
  const actionId = envelope.clientActionId ?? `act_${randomUUID()}`;

  if (binding.kind === 'agent_turn') {
    const notAccepted = {
      ok: false,
      code: 'TURN_NOT_ACCEPTED',
      error: 'The assistant did not accept this action. Please try again.',
    } as const;
    if (!input.onTriggerAgentTurn) return notAccepted;

    const hiddenContextId = `hc_${randomUUID()}`;
    const summaryText = buildAgentTurnHiddenSummary(surface, envelope, binding);
    const formPatchesV1 = buildSubmittedFormDataPatches(surface, envelope);
    const responseMessages = projectA2uiDataPatchVersion(formPatchesV1, envelope.version);
    const receiptBase: UiSurfaceSubmissionReceipt = {
      actionId,
      actionName,
      sourceComponentId: envelope.action.sourceComponentId,
      summaryText: summaryText.slice(0, 1_000),
      submittedAtMs: now,
    };

    let submittedSurface: PersistedUiSurface | undefined;

    const commitAcceptedAction = () => runSqliteWriteTransaction(() => {
      const concurrentReplay = replayStoredActionExecution(surface.surfaceId, envelope.clientActionId);
      if (concurrentReplay) {
        throw new UiSurfaceIdempotentReplay(concurrentReplay);
      }

      const nextStatus: UiSurfaceStatus = policy === 'once_per_surface' ? 'submitted' : 'active';
      const updated = appendUiSurfaceDataPatches({
        surfaceId: surface.surfaceId,
        patches: formPatchesV1,
        requireStatus: 'active',
        status: nextStatus,
        lastSubmission: receiptBase,
        now,
      });
      if (!updated) {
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

      const provisionalResponse = UiSurfaceActionResponseSchema.parse({
        ok: true,
        surfaceId: surface.surfaceId,
        status: updated.status,
        ...(updated.closeReason ? { closeReason: updated.closeReason } : {}),
        revision: updated.revision,
        messages: responseMessages,
        effects: [],
        hiddenContextId,
        continuation: 'queued',
        lastSubmission: receiptBase,
      });

      const inserted = recordUiSurfaceActionExecution({
        actionId,
        surfaceId: surface.surfaceId,
        conversationId: surface.conversationId,
        actionName,
        sourceComponentId: envelope.action.sourceComponentId,
        submissionPolicy: policy,
        context: envelope.action.context,
        response: provisionalResponse,
        now,
      });
      if (!inserted) {
        const raced = replayStoredActionExecution(surface.surfaceId, actionId);
        if (raced) throw new UiSurfaceIdempotentReplay(raced);
        throw new UiSurfaceSubmissionConflict();
      }

      submittedSurface = updated;
    });

    let submission: UiSurfaceAgentTurnSubmission;
    try {
      submission = await input.onTriggerAgentTurn({ surface, envelope, binding, hiddenContextId, summaryText, commitAcceptedAction });
    } catch (err) {
      if (err instanceof UiSurfaceIdempotentReplay) {
        return err.response;
      }
      if (err instanceof UiSurfaceSubmissionConflict) {
        return buildSurfaceLockedError(surface);
      }
      log.warn({ err, actionName, surfaceId: surface.surfaceId }, 'UI surface continuation submission failed');
      return notAccepted;
    }
    if (!submission.accepted || !submittedSurface) return notAccepted;

    const triggeredRunId = submission.runId?.trim();
    const finalReceipt: UiSurfaceSubmissionReceipt = {
      ...receiptBase,
      ...(triggeredRunId ? { triggeredRunId } : {}),
    };
    const finalResponse = UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: surface.surfaceId,
      status: submittedSurface.status,
      ...(submittedSurface.closeReason ? { closeReason: submittedSurface.closeReason } : {}),
      revision: submittedSurface.revision,
      messages: responseMessages,
      effects: [],
      hiddenContextId,
      continuation: triggeredRunId ? 'started' : 'queued',
      ...(triggeredRunId ? { triggeredRunId } : {}),
      lastSubmission: finalReceipt,
    });

    updateUiSurfaceActionExecutionResponse({
      surfaceId: surface.surfaceId,
      actionId,
      response: finalResponse,
      lastSubmission: finalReceipt,
    });

    return finalResponse;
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
  const responseMessages = projectA2uiDataPatchVersion(patchesV1, envelope.version);

  const directSummary = buildDirectCapabilityHiddenSummary(surface, envelope, binding);
  const directReceipt: UiSurfaceSubmissionReceipt = {
    actionId,
    actionName,
    sourceComponentId: envelope.action.sourceComponentId,
    summaryText: directSummary.slice(0, 1_000),
    submittedAtMs: now,
  };

  let finalDirectResponse: UiSurfaceActionResponse | undefined;
  let directConflict = false;

  runSqliteWriteTransaction(() => {
    const concurrentReplay = replayStoredActionExecution(surface.surfaceId, envelope.clientActionId);
    if (concurrentReplay) {
      finalDirectResponse = concurrentReplay;
      return;
    }

    const nextStatus: UiSurfaceStatus = policy === 'once_per_surface' ? 'submitted' : 'active';
    const updatedSurface = appendUiSurfaceDataPatches({
      surfaceId: surface.surfaceId,
      patches: patchesV1,
      requireStatus: 'active',
      status: nextStatus,
      ...(policy !== 'repeatable' ? { lastSubmission: directReceipt } : {}),
      now,
    });
    if (!updatedSurface) {
      directConflict = true;
      return;
    }

    let hiddenContextId: string | undefined;
    if (binding.syncToModel === 'hidden_context') {
      const hidden = insertHiddenContext({
        conversationId: surface.conversationId,
        transcriptId: surface.transcriptId,
        sourceSurfaceId: surface.surfaceId,
        sourceKind: 'a2ui_action',
        summaryText: directSummary,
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

    const provisional = UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: surface.surfaceId,
      status: updatedSurface.status,
      ...(updatedSurface.closeReason ? { closeReason: updatedSurface.closeReason } : {}),
      revision: updatedSurface.revision,
      messages: responseMessages,
      effects: [],
      ...(hiddenContextId ? { hiddenContextId } : {}),
      ...(policy !== 'repeatable' ? { lastSubmission: directReceipt } : {}),
    });

    const inserted = recordUiSurfaceActionExecution({
      actionId,
      surfaceId: surface.surfaceId,
      conversationId: surface.conversationId,
      actionName,
      sourceComponentId: envelope.action.sourceComponentId,
      submissionPolicy: policy,
      context: envelope.action.context,
      response: provisional,
      now,
    });
    if (!inserted) {
      const raced = replayStoredActionExecution(surface.surfaceId, actionId);
      if (raced) {
        finalDirectResponse = raced;
        return;
      }
      directConflict = true;
      return;
    }

    finalDirectResponse = provisional;
  });

  if (directConflict || !finalDirectResponse) {
    return buildSurfaceLockedError(surface);
  }

  return finalDirectResponse;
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
