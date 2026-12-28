import { createHash } from 'node:crypto';

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { CapabilityCallSchema, type CapabilityDescriptor } from '@xopcai/gateway-contract';

import { CapabilityError } from '../capabilities/runtime/dispatcher.js';
import {
  isConversationScopedCapability,
  isNonDestructiveWrite,
  isOpenWorldCapability,
} from './capability-registry.js';
import { formatMcpOpenInXopcHint } from './product-delivery.js';

export { isConversationScopedCapability } from './capability-registry.js';

const SHARED_PROTOCOL_INSTRUCTIONS = [
  '1. Progressive discovery: Call eager tools directly; for all other domains, call `xopc_discover({ query | domain })` to fetch exact `inputSchema`, then execute via `xopc_call({ capability, input, idempotencyKey? })`.',
  '2. Write contract: Every write capability requires a unique `idempotencyKey`. On `OUTCOME_UNKNOWN`, retry local writes with the same `idempotencyKey`; for external writes (`idempotentHint=false`), verify state with a read capability first. On `REVISION_CONFLICT`, re-read the latest version/revision before retrying with a new key.',
  '3. On-demand guides & links: Read `xopc://guides/{topic}` (`a2ui`, `chat-schedule`, `automations`, `media-delivery`) when needed instead of guessing schemas. Reuse any `Open in xopc:` Markdown link returned by tools.',
];

export const MCP_SERVER_INSTRUCTIONS = [
  'xopc Gateway exposes the user’s host workspace via progressive MCP capabilities.',
  ...SHARED_PROTOCOL_INSTRUCTIONS,
].join('\n');

export const MCP_STANDALONE_INSTRUCTIONS = [
  'xopc Gateway exposes the user’s personal workspace via progressive MCP capabilities.',
  '0. Inspect granted scope and project boundaries via resource `xopc://connection/info` (and on `SCOPE_DENIED`).',
  ...SHARED_PROTOCOL_INSTRUCTIONS,
].join('\n');

export function toolName(id: string): string {
  return id.replaceAll('.', '_');
}

export function describeTool(item: CapabilityDescriptor): Tool {
  const write = item.effect !== 'read';
  const inputSchema: Tool['inputSchema'] = { ...item.inputSchema, type: 'object' };
  if (write) {
    inputSchema.properties = {
      ...inputSchema.properties,
      idempotencyKey: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Choose one stable key for this write intent. Reuse it with the exact same arguments if the outcome is uncertain.',
      },
    };
    inputSchema.required = [...new Set([...(inputSchema.required ?? []), 'idempotencyKey'])];
  }
  const destructiveHint = write && !isNonDestructiveWrite(item.id);
  const openWorldHint = isOpenWorldCapability(item.id);
  const idempotentHint = item.effect !== 'external-write';
  return {
    name: toolName(item.id),
    description: item.description,
    inputSchema,
    annotations: {
      readOnlyHint: !write,
      destructiveHint,
      idempotentHint,
      openWorldHint,
    },
  };
}

function sanitizeHint(hint: string | undefined): string | undefined {
  if (!hint) return undefined;
  const trimmed = hint.trim().replace(/\s+/g, ' ');
  if (!trimmed) return undefined;
  return trimmed.length > 300 ? `${trimmed.slice(0, 297)}...` : trimmed;
}

export function safeCapabilityHint(error: unknown): string | undefined {
  if (!(error instanceof CapabilityError)) return undefined;
  if (error.code === 'INTERNAL' || error.code === 'OUTCOME_UNKNOWN') return undefined;
  // Format Zod JSON array messages into compact readable field hints
  if (error.code === 'INVALID_INPUT' && error.message.startsWith('[')) {
    try {
      const issues = JSON.parse(error.message) as Array<{ path?: Array<string | number>; message?: string }>;
      if (Array.isArray(issues) && issues.length > 0) {
        const formatted = issues.slice(0, 4).map(issue => {
          const path = Array.isArray(issue.path) && issue.path.length ? issue.path.join('.') : 'input';
          return `${path}: ${issue.message ?? 'invalid'}`;
        }).join('; ');
        return sanitizeHint(formatted);
      }
    } catch {
      // fall through
    }
  }
  return sanitizeHint(error.message);
}

export function toolFailure(code: string, operationId?: string, hint?: string) {
  const safeHint = code === 'INTERNAL' || code === 'OUTCOME_UNKNOWN' ? undefined : sanitizeHint(hint);
  return {
    isError: true,
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        code,
        ...(operationId ? { operationId } : {}),
        ...(safeHint ? { hint: safeHint } : {}),
      }),
    }],
  };
}

function extractBrowserImageBlocks(
  data: Record<string, unknown>,
  capabilityId?: string,
): {
  sanitized: Record<string, unknown>;
  images: Array<{ type: 'image'; data: string; mimeType: string }>;
} {
  if ((capabilityId !== 'xopc.browser.act' && capabilityId !== 'xopc.browser.read') || !Array.isArray(data.images)) {
    return { sanitized: data, images: [] };
  }
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  for (const item of data.images) {
    if (
      item && typeof item === 'object'
      && typeof (item as { data?: unknown }).data === 'string'
      && typeof (item as { mimeType?: unknown }).mimeType === 'string'
      && (item as { data: string }).data.length > 0
    ) {
      images.push({
        type: 'image',
        data: (item as { data: string }).data,
        mimeType: (item as { mimeType: string }).mimeType,
      });
    }
  }
  const { images: _omitted, ...sanitized } = data;
  return { sanitized, images };
}

export function toolResult(data: Record<string, unknown>, capabilityId?: string) {
  const { sanitized, images } = extractBrowserImageBlocks(data, capabilityId);
  const openHint = capabilityId ? formatMcpOpenInXopcHint(capabilityId, sanitized) : undefined;
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(sanitized) },
      ...images,
      ...(openHint ? [{ type: 'text' as const, text: openHint }] : []),
    ],
    structuredContent: sanitized,
  };
}

export function parseToolArguments(item: CapabilityDescriptor, args: Record<string, unknown> = {}) {
  const { idempotencyKey, ...input } = args;
  if (item.effect === 'read') return idempotencyKey === undefined ? { input } : undefined;
  const key = CapabilityCallSchema.shape.idempotencyKey.safeParse(idempotencyKey);
  return key.success && key.data?.trim() ? { input, idempotencyKey: key.data } : undefined;
}

export function scopedMcpIdempotencyKey(principalId: string, capabilityId: string, key?: string): string | undefined {
  // Domain-level deduplication must be isolated even when distinct callers choose the same key.
  return key?.trim() ? createHash('sha256').update(JSON.stringify([principalId, capabilityId, key])).digest('hex') : undefined;
}
