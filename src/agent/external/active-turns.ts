import {
  projectBrowserActivityDetails,
  readRichUiDelivery,
  type ProductDeliveryEnvelope,
  type ResolvedMessageReplyTo,
  type UserTurnDocument,
} from '@xopcai/gateway-contract';

import type { UserTurnAttachment } from '../../gateway/user-turn-input.js';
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
  return presentation?.kind === 'a2ui_surface' || presentation?.kind === 'mcp_app'
    ? presentation.surfaceId
    : undefined;
}

/** Keeps the Gateway's copy when an external runtime replaces large MCP results with a file path. */
export class PendingMcpSurfaces {
  private readonly pending: PendingMcpSurface[] = [];

  record(capabilityId: string, idempotencyKey: string | undefined, result: unknown): void {
    if (capabilityId !== 'xopc.ui_surface.emit' && capabilityId !== 'xopc.mcp_apps.call') return;
    const delivery = readRichUiDelivery(result);
    const surfaceId = surfaceIdOf(delivery);
    if (delivery && surfaceId) this.pending.push({ capabilityId, idempotencyKey, surfaceId, delivery });
  }

  take(capabilityId: string | null, args: ExternalRuntimeToolCall['args'], details: Record<string, unknown>) {
    if (!capabilityId || !this.pending.length) return;
    const surfaceId = args.surfaceId ?? surfaceIdOf(readRichUiDelivery(details));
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
    if (
      capabilityId !== 'xopc.browser.read'
      && capabilityId !== 'xopc.browser.act'
    ) return;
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

type ActiveExternalRun = {
  runId: string;
  readonly pendingMcpSurfaces: PendingMcpSurfaces;
  readonly pendingMcpBrowser: PendingMcpBrowserActivities;
  stop: AbortController;
  finished: Promise<void>;
  steer: (content: string, options?: SteerExternalTurnOptions) => Promise<boolean>;
};

export const activeRuns = new Map<string, ActiveExternalRun>();

export function hasActiveExternalTurn(conversationId: string): boolean {
  return activeRuns.has(conversationId);
}
