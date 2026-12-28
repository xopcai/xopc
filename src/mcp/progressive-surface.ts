import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';

import { rankToolsHybrid, type SearchableToolMetadata } from '../agent/mcp/tool-search-index.js';
import { formatDidYouMean } from '../utils/did-you-mean.js';
import {
  getCapabilityDomain,
  getCapabilityTier,
  getGuideUriForCapability,
  MCP_DOMAIN_INFO,
  MCP_META_TOOL_NAMES,
  MCP_PROGRESSIVE_TOOL_THRESHOLD,
  normalizeCapabilityId,
  resolveDomainFilter,
  type McpCapabilityDomain,
} from './capability-registry.js';
import { describeTool, parseToolArguments, toolFailure, toolName, toolResult } from './tool-contract.js';

const DEFAULT_DISCOVER_LIMIT = 6;
const MAX_DISCOVER_LIMIT = 12;

export const XOPC_DISCOVER_TOOL: Tool = {
  name: MCP_META_TOOL_NAMES.discover,
  description:
    'Discover granted xopc capabilities and their exact input schemas by keyword (English or Chinese) or domain. '
    + 'Call with no arguments to list available domains, or pass query/domain before calling xopc_call.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Concise intent or capability keywords (English or Chinese, e.g. "create calendar event" or "定时任务").',
      },
      domain: {
        type: 'string',
        description: 'Optional domain filter (e.g. projects, tasks, notes, calendar, automations, chat_schedule, sessions, files, knowledge, agent_runs, local_apps, media, rich_ui).',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_DISCOVER_LIMIT,
        description: `Maximum capabilities to return with full inputSchema (default ${DEFAULT_DISCOVER_LIMIT}, max ${MAX_DISCOVER_LIMIT}).`,
      },
    },
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export const XOPC_CALL_TOOL: Tool = {
  name: MCP_META_TOOL_NAMES.call,
  description:
    'Execute any granted xopc capability by canonical ID (e.g. "xopc.notes.create", "xopc.automations.create"). '
    + 'Use xopc_discover first if you do not have the exact inputSchema. Write capabilities require a unique idempotencyKey.',
  inputSchema: {
    type: 'object',
    properties: {
      capability: {
        type: 'string',
        minLength: 1,
        description: 'Canonical capability ID (e.g. "xopc.calendar.create") or underscored name (e.g. "xopc_calendar_create").',
      },
      input: {
        type: 'object',
        description: 'Domain input arguments matching the capability inputSchema.',
      },
      idempotencyKey: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Required for write capabilities; choose one stable key per write intent and reuse on OUTCOME_UNKNOWN.',
      },
    },
    required: ['capability'],
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
};

export function shouldUseProgressiveSurface(items: readonly CapabilityDescriptor[]): boolean {
  return items.length > MCP_PROGRESSIVE_TOOL_THRESHOLD;
}

/**
 * Build the `tools/list` response for a connection.
 * - Small targeted grants (<= 12 capabilities): expose directly without wrapper indirection.
 * - Broad grants (> 12 capabilities, including hosted external runtimes): expose static Eager Core
 *   plus `xopc_discover` and `xopc_call` for KV-cache-stable progressive disclosure.
 */
export function buildProgressiveToolList(items: readonly CapabilityDescriptor[]): Tool[] {
  if (!shouldUseProgressiveSurface(items)) {
    return items.map(describeTool);
  }
  const eagerTools = items
    .filter(item => getCapabilityTier(item.id) === 'eager')
    .map(describeTool);
  return [XOPC_DISCOVER_TOOL, XOPC_CALL_TOOL, ...eagerTools];
}

function toSearchableTool(item: CapabilityDescriptor): SearchableToolMetadata {
  const domain = getCapabilityDomain(item.id);
  const info = domain ? MCP_DOMAIN_INFO[domain] : undefined;
  const keywords = info ? info.keywords.join(' ') : '';
  return {
    name: item.id,
    label: toolName(item.id),
    description: keywords ? `${item.description} (${keywords})` : item.description,
    parameters: item.inputSchema,
    namespace: domain ? { name: domain, description: info?.label } : undefined,
    annotations: {
      readOnlyHint: item.effect === 'read',
    },
  };
}

function formatDiscoveredCapability(item: CapabilityDescriptor): Record<string, unknown> {
  const domain = getCapabilityDomain(item.id);
  const guideUri = getGuideUriForCapability(item.id);
  const write = item.effect !== 'read';
  return {
    capability: item.id,
    ...(domain ? { domain } : {}),
    effect: item.effect,
    requiresIdempotencyKey: write,
    description: item.description,
    inputSchema: { ...item.inputSchema, type: 'object' },
    ...(guideUri ? { guideUri } : {}),
  };
}

function buildDomainDirectory(items: readonly CapabilityDescriptor[]) {
  const byDomain = new Map<McpCapabilityDomain, CapabilityDescriptor[]>();
  for (const item of items) {
    const domain = getCapabilityDomain(item.id);
    if (!domain) continue;
    const list = byDomain.get(domain);
    if (list) list.push(item);
    else byDomain.set(domain, [item]);
  }
  const domains = [...byDomain.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, caps]) => {
      const guideTopic = MCP_DOMAIN_INFO[domain].guideTopic;
      return {
        domain,
        count: caps.length,
        capabilities: caps.slice(0, 6).map(c => c.id),
        ...(caps.length > 6 ? { truncated: true } : {}),
        ...(guideTopic ? { guideUri: `xopc://guides/${guideTopic}` } : {}),
      };
    });
  return {
    totalGranted: items.length,
    domains,
    hint: 'Call xopc_discover with { domain } or { query } to inspect exact inputSchema before calling xopc_call.',
  };
}

export function executeProgressiveDiscover(
  items: readonly CapabilityDescriptor[],
  rawArgs: Record<string, unknown> = {},
  discoveredDigests?: Map<string, string>,
) {
  const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
  const domainRaw = typeof rawArgs.domain === 'string' ? rawArgs.domain.trim() : '';
  const rawLimit = typeof rawArgs.limit === 'number' && Number.isFinite(rawArgs.limit)
    ? Math.trunc(rawArgs.limit)
    : DEFAULT_DISCOVER_LIMIT;
  const limit = Math.max(1, Math.min(MAX_DISCOVER_LIMIT, rawLimit));

  if (!query && !domainRaw) {
    const directory = buildDomainDirectory(items);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(directory) }],
      structuredContent: directory,
    };
  }

  let pool = [...items];
  if (domainRaw) {
    const matchedDomains = resolveDomainFilter(domainRaw);
    if (!matchedDomains) {
      const available = [...new Set(items.map(i => getCapabilityDomain(i.id)).filter(Boolean))].sort();
      return toolFailure(
        'INVALID_INPUT',
        undefined,
        `Unknown domain "${domainRaw}". Available domains: ${available.join(', ')}.`,
      );
    }
    const domainSet = new Set<McpCapabilityDomain>(matchedDomains);
    pool = pool.filter(item => {
      const d = getCapabilityDomain(item.id);
      return d !== undefined && domainSet.has(d);
    });
  }

  let selected: CapabilityDescriptor[];
  if (query) {
    const byId = new Map(pool.map(item => [item.id, item]));
    const ranked = rankToolsHybrid(query, pool.map(toSearchableTool), { limit });
    selected = ranked
      .map(match => byId.get(match.name))
      .filter((item): item is CapabilityDescriptor => item !== undefined);
  } else {
    selected = pool.slice(0, limit);
  }

  if (discoveredDigests) {
    for (const item of selected) {
      discoveredDigests.set(item.id, item.descriptorDigest);
    }
  }

  const guideUris = [...new Set(selected.map(item => getGuideUriForCapability(item.id)).filter((u): u is string => Boolean(u)))];
  const availableDomains = selected.length === 0
    ? [...new Set(items.map(item => getCapabilityDomain(item.id)).filter((d): d is McpCapabilityDomain => Boolean(d)))].sort()
    : undefined;
  const payload = {
    totalMatched: query ? selected.length : pool.length,
    capabilities: selected.map(formatDiscoveredCapability),
    ...(guideUris.length > 0 ? { guides: guideUris } : {}),
    ...(availableDomains ? { availableDomains, hint: 'No direct match; retry xopc_discover with one of availableDomains.' } : {}),
  };

  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export interface ProgressiveDispatchRequest {
  item: CapabilityDescriptor;
  input: Record<string, unknown>;
  idempotencyKey?: string;
}

export type ProgressiveToolCallOutcome = {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  structuredContent?: Record<string, unknown>;
};

export interface ExecuteProgressiveToolCallParams {
  name: string;
  rawArgs: Record<string, unknown> | undefined;
  items: readonly CapabilityDescriptor[];
  discoveredDigests?: Map<string, string>;
  dispatch: (req: ProgressiveDispatchRequest) => Promise<Record<string, unknown>>;
  classifyError: (error: unknown, writeDispatched: boolean) => {
    code: string;
    operationId?: string;
    hint?: string;
  };
  onCapabilityResolved?: (capabilityId: string) => void;
}

function suggestCapabilities(
  rawName: string,
  items: readonly CapabilityDescriptor[],
  preferCanonical: boolean,
): string | undefined {
  if (items.length === 0) return undefined;
  const didYouMean = formatDidYouMean(
    rawName,
    items.map(item => (preferCanonical ? item.id : toolName(item.id))),
  );
  if (didYouMean) return didYouMean;
  const byRank = rankToolsHybrid(rawName.replaceAll('_', ' ').replaceAll('.', ' '), items.map(toSearchableTool), { limit: 3 });
  if (byRank.length > 0) {
    return `Closest granted capabilities: ${byRank.map(m => (preferCanonical ? m.name : toolName(m.name))).join(', ')}.`;
  }
  return undefined;
}

function selfHealingFailure(
  item: CapabilityDescriptor,
  code: string,
  operationId: string | undefined,
  hint: string | undefined,
  viaMetaCall: boolean,
): ProgressiveToolCallOutcome {
  if (code !== 'INVALID_INPUT') {
    return toolFailure(code, operationId, hint);
  }
  const guideUri = getGuideUriForCapability(item.id);
  const payload: Record<string, unknown> = {
    code,
    ...(operationId ? { operationId } : {}),
    ...(hint ? { hint } : {}),
    ...(viaMetaCall
      ? {
          capability: item.id,
          requiresIdempotencyKey: item.effect !== 'read',
          inputSchema: { ...item.inputSchema, type: 'object' },
          ...(guideUri ? { guideUri } : {}),
        }
      : {}),
  };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

/**
 * Unified `tools/call` handler shared by stdio (`capability-server.ts`) and remote HTTP (`mcp-remote.ts`).
 * Supports `xopc_discover`, `xopc_call`, eager tools, and direct calls to any granted capability.
 */
export async function executeProgressiveToolCall(
  params: ExecuteProgressiveToolCallParams,
): Promise<ProgressiveToolCallOutcome> {
  const args = params.rawArgs ?? {};

  if (params.name === MCP_META_TOOL_NAMES.discover) {
    return executeProgressiveDiscover(params.items, args, params.discoveredDigests);
  }

  let viaMetaCall = false;
  let targetItem: CapabilityDescriptor | undefined;
  let parsedArgs: { input: Record<string, unknown>; idempotencyKey?: string } | undefined;

  if (params.name === MCP_META_TOOL_NAMES.call) {
    viaMetaCall = true;
    const rawCap = typeof args.capability === 'string' ? args.capability.trim() : '';
    const canonical = normalizeCapabilityId(rawCap);
    if (!canonical) {
      return toolFailure(
        'INVALID_INPUT',
        undefined,
        'xopc_call requires a valid `capability` ID (e.g. "xopc.notes.create"). Call xopc_discover to find granted capabilities.',
      );
    }
    targetItem = params.items.find(item => item.id === canonical);
    if (!targetItem) {
      const suggestion = suggestCapabilities(rawCap, params.items, true);
      return toolFailure(
        'FORBIDDEN',
        undefined,
        suggestion
          ? `${suggestion} Call xopc_discover to inspect granted capabilities.`
          : 'Capability is not granted to this connection. Call xopc_discover to inspect granted capabilities.',
      );
    }
    const rawInput = args.input;
    if (rawInput !== undefined && (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput))) {
      return selfHealingFailure(targetItem, 'INVALID_INPUT', undefined, '`input` must be a JSON object matching inputSchema.', true);
    }
    const inputObj = (rawInput as Record<string, unknown> | undefined) ?? {};
    const { idempotencyKey: nestedKey, ...cleanInputObj } = inputObj;
    const effectiveKey = args.idempotencyKey ?? nestedKey;
    const flatArgs: Record<string, unknown> = targetItem.effect === 'read'
      ? cleanInputObj
      : {
          ...cleanInputObj,
          ...(effectiveKey !== undefined ? { idempotencyKey: effectiveKey } : {}),
        };
    parsedArgs = parseToolArguments(targetItem, flatArgs);
    if (!parsedArgs) {
      return selfHealingFailure(
        targetItem,
        'INVALID_INPUT',
        undefined,
        targetItem.effect === 'read'
          ? 'Read capabilities do not accept idempotencyKey.'
          : 'Write capabilities require a non-empty string idempotencyKey.',
        true,
      );
    }
  } else {
    targetItem = params.items.find(item => toolName(item.id) === params.name);
    if (!targetItem) {
      const suggestion = suggestCapabilities(params.name, params.items, false);
      const discoveryHint = shouldUseProgressiveSurface(params.items)
        ? 'Call xopc_discover to inspect granted capabilities.'
        : 'Call tools/list to inspect granted tools.';
      return toolFailure('FORBIDDEN', undefined, suggestion ? `${suggestion} ${discoveryHint}` : undefined);
    }
    parsedArgs = parseToolArguments(targetItem, args);
    if (!parsedArgs) {
      return toolFailure(
        'INVALID_INPUT',
        undefined,
        targetItem.effect === 'read'
          ? 'Read tools do not accept idempotencyKey.'
          : 'Write tools require a non-empty string idempotencyKey.',
      );
    }
  }

  params.onCapabilityResolved?.(targetItem.id);

  const previousDigest = params.discoveredDigests?.get(targetItem.id);
  if (previousDigest && previousDigest !== targetItem.descriptorDigest) {
    const refreshHint = viaMetaCall
      ? 'Capability schema changed; call xopc_discover to refresh.'
      : 'Tool schema changed; call tools/list to refresh.';
    return toolFailure('CONTRACT_CHANGED', undefined, refreshHint);
  }

  const writeDispatched = targetItem.effect !== 'read';
  try {
    const data = await params.dispatch({
      item: targetItem,
      input: parsedArgs.input,
      ...(parsedArgs.idempotencyKey ? { idempotencyKey: parsedArgs.idempotencyKey } : {}),
    });
    return toolResult(data, targetItem.id);
  } catch (error) {
    const classified = params.classifyError(error, writeDispatched);
    return selfHealingFailure(targetItem, classified.code, classified.operationId, classified.hint, viaMetaCall);
  }
}
