import {
  projectBrowserActivityDetails,
  readRichUiDelivery,
  TurnOutcomeDeliverableSchema,
  type ProductDeliveryEnvelope,
  type ResolvedMessageReplyTo,
  type TurnOutcomeDeliverable,
  type UserTurnDocument,
} from '@xopcai/gateway-contract';

import type { UserTurnAttachment } from '../../gateway/user-turn-input.js';
import { getSidecarCaptureKind } from '../../mcp/capability-registry.js';
import type { AgentSourceContext } from '../source-context/types.js';
import type { ExternalRuntimeToolCall } from './types.js';

export type SteerExternalTurnOptions = {
  attachments?: UserTurnAttachment[];
  sourceContexts?: AgentSourceContext[];
  replyTo?: ResolvedMessageReplyTo;
  clientMessageId?: string;
  userTurnDocument?: UserTurnDocument;
  onHandled?: () => void;
};

type PendingMcpSurface = {
  capabilityId: string;
  idempotencyKey?: string;
  surfaceId: string;
  delivery: ProductDeliveryEnvelope;
};

function surfaceIdOf(delivery: ProductDeliveryEnvelope | null) {
  const presentation = delivery?.presentation;
  if (presentation?.kind === 'a2ui_surface' || presentation?.kind === 'mcp_app') {
    return presentation.surfaceId;
  }
  if (presentation?.kind === 'inline_preview' || presentation?.kind === 'inline_app') {
    return presentation.reference.id;
  }
  return undefined;
}

/** Keeps the Gateway's copy when an external runtime replaces large MCP results with a file path. */
export class PendingMcpSurfaces {
  private readonly pending: PendingMcpSurface[] = [];

  record(capabilityId: string, idempotencyKey: string | undefined, result: unknown): void {
    if (getSidecarCaptureKind(capabilityId) !== 'surface') return;
    const delivery = readRichUiDelivery(result);
    const surfaceId = surfaceIdOf(delivery);
    if (delivery && surfaceId) this.pending.push({ capabilityId, idempotencyKey, surfaceId, delivery });
  }

  take(capabilityId: string | null, args: ExternalRuntimeToolCall['args'], details: Record<string, unknown>) {
    if (!capabilityId || !this.pending.length) return;
    const nestedInput = asObj(args.input);
    const surfaceId = args.surfaceId
      ?? nestedInput?.surfaceId
      ?? args.previewId
      ?? nestedInput?.previewId
      ?? surfaceIdOf(readRichUiDelivery(details));
    const index = this.pending.findIndex(item => item.capabilityId === capabilityId
      && (!args.idempotencyKey || item.idempotencyKey === args.idempotencyKey)
      && (!surfaceId || item.surfaceId === surfaceId));
    if (index >= 0) return this.pending.splice(index, 1)[0]!.delivery;
  }
}

type PendingMcpBrowserActivity = {
  capabilityId: string;
  idempotencyKey?: string;
  details: NonNullable<ReturnType<typeof projectBrowserActivityDetails>>;
};

/** Keeps Gateway-side browser activity/takeover metadata when external runtimes stringify or truncate MCP results. */
export class PendingMcpBrowserActivities {
  private readonly pending: PendingMcpBrowserActivity[] = [];

  record(capabilityId: string, idempotencyKey: string | undefined, result: unknown): void {
    if (getSidecarCaptureKind(capabilityId) !== 'browser') return;
    const details = projectBrowserActivityDetails(result);
    if (details) this.pending.push({ capabilityId, idempotencyKey, details });
  }

  take(capabilityId: string | null, args: ExternalRuntimeToolCall['args']) {
    if (!capabilityId || !this.pending.length) return undefined;
    const index = this.pending.findIndex(item => item.capabilityId === capabilityId
      && (!args.idempotencyKey || item.idempotencyKey === args.idempotencyKey));
    if (index >= 0) return this.pending.splice(index, 1)[0]!.details;
    return undefined;
  }
}

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function extractMcpMediaDeliverableDetails(
  capabilityId: string | null | undefined,
  raw: unknown,
): Record<string, unknown> | undefined {
  if (getSidecarCaptureKind(capabilityId) !== 'deliverable') return undefined;
  const obj = asObj(raw);
  if (!obj || obj.ok === false) return undefined;

  const out: Record<string, unknown> = {};
  if (Array.isArray(obj.media) && obj.media.length > 0) {
    out.media = obj.media;
  }
  if (Array.isArray(obj.artifacts) && obj.artifacts.length > 0) {
    const valid: TurnOutcomeDeliverable[] = [];
    for (const item of obj.artifacts) {
      const parsed = TurnOutcomeDeliverableSchema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }
    if (valid.length > 0) out.artifacts = valid;
  }
  for (const key of ['id', 'workId', 'state', 'shareUrl', 'thumbnailUrl', 'provider', 'model', 'format', 'caption', 'workspaceRelativePaths'] as const) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function tryUnwrapJsonPayload(text: string): Record<string, unknown> | undefined {
  const candidate = text.split('\nOpen in xopc:')[0]!.split('\nxopc-product-delivery:')[0]!.trim();
  if (!candidate.startsWith('{')) return undefined;
  try {
    const parsed = asObj(JSON.parse(candidate));
    if (!parsed) return undefined;
    const structured = asObj(parsed.structuredContent);
    if (structured) return structured;
    if (Array.isArray(parsed.content)) {
      for (const block of parsed.content) {
        const blockRec = asObj(block);
        if (blockRec?.type === 'text' && typeof blockRec.text === 'string') {
          const inner = tryUnwrapJsonPayload(blockRec.text);
          if (inner) return inner;
        }
      }
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function extractMcpMediaDeliverableDetailsFromToolResult(
  capabilityId: string | null | undefined,
  content: ReadonlyArray<{ type: string; text?: string }>,
  details?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (getSidecarCaptureKind(capabilityId) !== 'deliverable') return undefined;
  const fromDetails = extractMcpMediaDeliverableDetails(capabilityId, details);
  if (fromDetails) return fromDetails;
  for (const block of content) {
    if (block.type !== 'text' || typeof block.text !== 'string' || !block.text.trim()) continue;
    const payload = tryUnwrapJsonPayload(block.text);
    const extracted = extractMcpMediaDeliverableDetails(capabilityId, payload);
    if (extracted) return extracted;
  }
  return undefined;
}

type PendingMcpDeliverable = {
  capabilityId: string;
  idempotencyKey?: string;
  details: Record<string, unknown>;
};

/** Keeps Gateway-side media/artifact/generation metadata when external runtimes stringify or truncate MCP results. */
export class PendingMcpDeliverables {
  private readonly pending: PendingMcpDeliverable[] = [];

  record(capabilityId: string, idempotencyKey: string | undefined, result: unknown): void {
    const details = extractMcpMediaDeliverableDetails(capabilityId, result);
    if (details) this.pending.push({ capabilityId, idempotencyKey, details });
  }

  take(capabilityId: string | null, args: ExternalRuntimeToolCall['args']) {
    if (!capabilityId || !this.pending.length) return undefined;
    const index = this.pending.findIndex(item => item.capabilityId === capabilityId
      && (!args.idempotencyKey || item.idempotencyKey === args.idempotencyKey));
    if (index >= 0) return this.pending.splice(index, 1)[0]!.details;
    return undefined;
  }
}

type ActiveExternalRun = {
  runId: string;
  readonly pendingMcpSurfaces: PendingMcpSurfaces;
  readonly pendingMcpBrowser: PendingMcpBrowserActivities;
  readonly pendingMcpDeliverables: PendingMcpDeliverables;
  stop: AbortController;
  finished: Promise<void>;
  steer: (content: string, options?: SteerExternalTurnOptions) => Promise<boolean>;
};

export const activeRuns = new Map<string, ActiveExternalRun>();

export function hasActiveExternalTurn(conversationId: string): boolean {
  return activeRuns.has(conversationId);
}
