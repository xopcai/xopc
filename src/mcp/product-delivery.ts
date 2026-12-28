import {
  parseProductDeliveryEnvelope,
  parseProductDeliveryText,
  PRODUCT_DELIVERY_VERSION,
  productReferenceDeepLink,
  productReferenceRoute,
  type ProductDeliveryEnvelope,
  type ProductReference,
} from '@xopcai/gateway-contract';

import { deliveryForXopcResult, deliveryText } from '../agent/tools/xopc-use-delivery.js';

const MCP_DOMAINS = [
  'chat_schedule',
  'chat_preview',
  'user_context',
  'ui_surface',
  'local_apps',
  'agent_runs',
  'task_runs',
  'automations',
  'workspace',
  'knowledge',
  'projects',
  'sessions',
  'calendar',
  'mcp_apps',
  'artifacts',
  'browser',
  'agents',
  'media',
  'share',
  'notes',
  'tasks',
  'files',
] as const;

const MAX_INLINE_TABLE_LINKS = 10;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function clipSummary(value: unknown): string | undefined {
  const text = deliveryText(value);
  if (!text) return undefined;
  return text.length > 180 ? `${text.slice(0, 177)}…` : text;
}

function sanitizeMarkdownLabel(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, ' ').replace(/[[\]]/g, '').trim();
  return cleaned || 'Open';
}

function encodeWorkspaceFileLink(relativePath: string): string | undefined {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized) return undefined;
  return `xopc://workspace/file?path=${encodeURIComponent(normalized)}`;
}

/**
 * Normalize external/MCP tool names across runtimes (Claude `mcp__xopc__xopc_notes_create`,
 * Codex `xopc__xopc_notes_create`, ACP `xopc_notes_create`, canonical `xopc.notes.create`)
 * into canonical `xopc.<domain>.<action>` capability IDs.
 */
export function normalizeXopcCapabilityId(toolName: string | undefined): string | null {
  const raw = toolName?.trim();
  if (!raw) return null;
  if (raw.startsWith('xopc.')) {
    const parts = raw.split('.');
    return parts.length >= 3 && parts[1] && parts[2] ? raw : null;
  }
  const markerIdx = raw.lastIndexOf('xopc_');
  if (markerIdx === -1) return null;
  const suffix = raw.slice(markerIdx + 'xopc_'.length);
  for (const domain of MCP_DOMAINS) {
    const prefix = `${domain}_`;
    if (suffix.startsWith(prefix) && suffix.length > prefix.length) {
      return `xopc.${domain}.${suffix.slice(prefix.length)}`;
    }
  }
  return null;
}

function calendarEventRef(raw: Record<string, unknown>): ProductReference | undefined {
  const id = deliveryText(raw.eventId) ?? deliveryText(raw.id);
  if (!id) return undefined;
  const title = deliveryText(raw.title) ?? 'Calendar event';
  const startAt = deliveryText(raw.startAt);
  const endAt = deliveryText(raw.endAt);
  const summary = clipSummary(
    startAt && endAt ? `${startAt} – ${endAt}` : startAt ?? raw.notes ?? raw.location,
  );
  const rev = typeof raw.revision === 'number' && Number.isFinite(raw.revision)
    ? String(raw.revision)
    : deliveryText(raw.revision);
  return {
    kind: 'calendar_event',
    id,
    title,
    ...(summary ? { summary } : {}),
    ...(deliveryText(raw.status) ? { status: deliveryText(raw.status) } : {}),
    ...(rev ? { revision: rev } : {}),
    capabilities: ['open', 'edit'],
  };
}

function sessionRef(raw: Record<string, unknown>): ProductReference | undefined {
  const id = deliveryText(raw.conversationId) ?? deliveryText(raw.id);
  if (!id) return undefined;
  return {
    kind: 'session',
    id,
    title: deliveryText(raw.name) ?? deliveryText(raw.title) ?? id,
    ...(clipSummary(raw.snippet) ? { summary: clipSummary(raw.snippet) } : {}),
    ...(deliveryText(raw.projectId) ? { projectId: deliveryText(raw.projectId) } : {}),
    capabilities: ['open'],
  };
}

function agentRef(raw: Record<string, unknown>): ProductReference | undefined {
  const id = deliveryText(raw.id);
  if (!id) return undefined;
  const profile = record(raw.profile);
  return {
    kind: 'agent',
    id,
    title: deliveryText(profile?.name) ?? deliveryText(raw.name) ?? id,
    ...(clipSummary(profile?.description ?? raw.description)
      ? { summary: clipSummary(profile?.description ?? raw.description) }
      : {}),
    capabilities: ['open', 'edit'],
  };
}

function tableDelivery(
  items: ProductReference[],
  truncated: boolean,
  query?: string,
): ProductDeliveryEnvelope | undefined {
  if (items.length === 0) return undefined;
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation: 'opened',
    presentation: {
      kind: 'table',
      items: items.slice(0, 50),
      truncated,
      ...(query ? { query: query.slice(0, 500) } : {}),
    },
  };
}

function suppressEmptyTable(
  delivery: ProductDeliveryEnvelope | undefined,
): ProductDeliveryEnvelope | undefined {
  if (delivery?.presentation?.kind === 'table' && delivery.presentation.items.length === 0) {
    return undefined;
  }
  return delivery;
}

/**
 * Build a ProductDeliveryEnvelope for any xopc MCP capability response so external agents
 * get the same clickable resource cards and `xopc://open` links as the built-in agent.
 */
export function deliveryForMcpCapabilityResult(
  capabilityId: string,
  data: unknown,
): ProductDeliveryEnvelope | undefined {
  const dataRecord = record(data);
  if (!dataRecord || dataRecord.ok === false) return undefined;

  const existing = parseProductDeliveryEnvelope(dataRecord.delivery);
  if (existing) return existing;

  const parts = capabilityId.split('.');
  if (parts.length < 3 || parts[0] !== 'xopc') return undefined;
  const domain = parts[1]!;
  const action = parts.slice(2).join('.');

  if (action === 'delete' || action.startsWith('delete_') || action.startsWith('remove_')) {
    return undefined;
  }

  switch (domain) {
    case 'projects': {
      if (action === 'list') {
        return suppressEmptyTable(deliveryForXopcResult('project', 'list', dataRecord, false));
      }
      const mapped = deliveryForXopcResult('project', action, dataRecord, false);
      if (mapped) return mapped;
      const projectId =
        deliveryText(dataRecord.projectId)
        ?? deliveryText(record(dataRecord.milestone)?.projectId)
        ?? deliveryText(record(dataRecord.update)?.projectId)
        ?? deliveryText(record(dataRecord.item)?.projectId);
      if (projectId && (action === 'create_milestone' || action === 'update_milestone' || action === 'create_update' || action === 'save_context')) {
        return {
          version: PRODUCT_DELIVERY_VERSION,
          operation: 'updated',
          primary: {
            kind: 'project',
            id: projectId,
            title: deliveryText(record(dataRecord.milestone)?.title) ?? deliveryText(record(dataRecord.item)?.title) ?? 'Project',
            capabilities: ['open', 'continue_in_chat'],
          },
        };
      }
      return undefined;
    }

    case 'notes': {
      if (action === 'list') {
        const rawItems = Array.isArray(dataRecord.items) ? dataRecord.items : [];
        const items = rawItems.slice(0, 50).flatMap((row) => {
          const rowRec = record(row);
          const id = deliveryText(rowRec?.id);
          if (!id) return [];
          const summary = clipSummary(rowRec?.snippet ?? rowRec?.markdown);
          return [{
            kind: 'note' as const,
            id,
            title: deliveryText(rowRec?.title) ?? 'Untitled note',
            ...(summary ? { summary } : {}),
            ...(deliveryText(rowRec?.status) ? { status: deliveryText(rowRec?.status) } : {}),
            capabilities: ['open' as const],
          }];
        });
        return tableDelivery(
          items,
          rawItems.length > 50 || dataRecord.hasMore === true || Boolean(dataRecord.nextCursor),
        );
      }
      const command = action === 'capture' ? 'create' : action;
      return deliveryForXopcResult('note', command, dataRecord, false);
    }

    case 'tasks': {
      if (action === 'list') {
        const rawItems = Array.isArray(dataRecord.items) ? dataRecord.items : [];
        const items = rawItems.slice(0, 50).flatMap((row) => {
          const rowRec = record(row);
          const taskObj = record(rowRec?.task) ?? rowRec;
          if (!taskObj) return [];
          const ref = deliveryForXopcResult('task', 'get', {
            task: taskObj,
            ...(rowRec?.operationalState ? { operationalState: rowRec.operationalState } : {}),
          }, false)?.primary;
          return ref ? [{ ...ref, capabilities: ['open' as const] }] : [];
        });
        return tableDelivery(
          items,
          rawItems.length > 50 || Boolean(dataRecord.nextCursor),
        );
      }
      const model = record(dataRecord.model);
      const unwrapped = model?.task
        ? {
            ...dataRecord,
            ...model,
            task: model.task,
          }
        : dataRecord;
      return deliveryForXopcResult('task', action, unwrapped, false);
    }

    case 'task_runs': {
      const mapped = deliveryForXopcResult('task_run', action, dataRecord, false);
      if (mapped) return mapped;
      const taskId = deliveryText(dataRecord.taskId);
      if (taskId) {
        return {
          version: PRODUCT_DELIVERY_VERSION,
          operation: 'opened',
          primary: {
            kind: 'task',
            id: taskId,
            title: 'Task',
            capabilities: ['open', 'continue_in_chat'],
          },
        };
      }
      return undefined;
    }

    case 'automations': {
      const mapped = suppressEmptyTable(deliveryForXopcResult('automation', action, dataRecord, false));
      if (mapped) return mapped;
      const run = record(dataRecord.run);
      const automationId = deliveryText(run?.automationId) ?? deliveryText(dataRecord.automationId);
      if (automationId) {
        return {
          version: PRODUCT_DELIVERY_VERSION,
          operation: action === 'run' || action === 'rerun' ? 'started' : 'opened',
          primary: {
            kind: 'automation',
            id: automationId,
            title: deliveryText(run?.automationName) ?? 'Automation',
            ...(deliveryText(run?.id) ? { runId: deliveryText(run?.id) } : {}),
            ...(deliveryText(run?.status) ? { status: deliveryText(run?.status) } : {}),
            capabilities: ['open'],
          },
        };
      }
      return undefined;
    }

    case 'sessions': {
      if (action === 'list' || action === 'search') {
        const rawItems = Array.isArray(dataRecord.items) ? dataRecord.items : [];
        const items = rawItems.slice(0, 50).flatMap((row) => {
          const rowRec = record(row);
          const ref = rowRec ? sessionRef(rowRec) : undefined;
          return ref ? [ref] : [];
        });
        return tableDelivery(
          items,
          rawItems.length > 50 || dataRecord.hasMore === true,
          deliveryText(dataRecord.query),
        );
      }
      if (action === 'read') {
        const primary = sessionRef(dataRecord);
        return primary ? { version: PRODUCT_DELIVERY_VERSION, operation: 'opened', primary } : undefined;
      }
      if (action === 'create' || action === 'update') {
        const sessionObj = record(dataRecord.session);
        const primary = sessionObj ? sessionRef(sessionObj) : undefined;
        return primary
          ? { version: PRODUCT_DELIVERY_VERSION, operation: action === 'create' ? 'created' : 'updated', primary }
          : undefined;
      }
      return undefined;
    }

    case 'calendar': {
      if (action === 'get' || action === 'create' || action === 'update') {
        const eventObj = record(dataRecord.event);
        const primary = eventObj ? calendarEventRef(eventObj) : undefined;
        return primary
          ? {
              version: PRODUCT_DELIVERY_VERSION,
              operation: action === 'create' ? 'created' : action === 'update' ? 'updated' : 'opened',
              primary,
            }
          : undefined;
      }
      if (action === 'agenda' || action === 'list' || action === 'search') {
        const rawRows =
          (Array.isArray(dataRecord.events) ? dataRecord.events : undefined)
          ?? (Array.isArray(dataRecord.occurrences) ? dataRecord.occurrences : undefined)
          ?? (Array.isArray(dataRecord.items) ? dataRecord.items : undefined)
          ?? [];
        const seen = new Set<string>();
        const items: ProductReference[] = [];
        for (const row of rawRows) {
          const rowRec = record(row);
          if (!rowRec) continue;
          const ref = calendarEventRef(rowRec);
          if (!ref || seen.has(ref.id)) continue;
          seen.add(ref.id);
          items.push({ ...ref, capabilities: ['open'] });
          if (items.length >= 50) break;
        }
        if (items.length === 1) {
          return { version: PRODUCT_DELIVERY_VERSION, operation: 'opened', primary: items[0]! };
        }
        return tableDelivery(items, rawRows.length > 50);
      }
      return undefined;
    }

    case 'agents': {
      if (action === 'list') {
        const rawItems =
          (Array.isArray(dataRecord.agents) ? dataRecord.agents : undefined)
          ?? (Array.isArray(dataRecord.items) ? dataRecord.items : undefined)
          ?? [];
        const items = rawItems.slice(0, 50).flatMap((row) => {
          const rowRec = record(row);
          const agentObj = record(rowRec?.agent) ?? rowRec;
          const ref = agentObj ? agentRef(agentObj) : undefined;
          return ref ? [{ ...ref, capabilities: ['open' as const] }] : [];
        });
        return tableDelivery(items, rawItems.length > 50);
      }
      if (action === 'get' || action === 'create' || action === 'update' || action === 'patch_profile') {
        const agentObj = record(dataRecord.agent) ?? dataRecord;
        const primary = agentRef(agentObj);
        return primary
          ? {
              version: PRODUCT_DELIVERY_VERSION,
              operation: action === 'create' ? 'created' : action === 'get' ? 'opened' : 'updated',
              primary,
            }
          : undefined;
      }
      return undefined;
    }

    case 'local_apps': {
      if (action === 'list') {
        const rawItems =
          (Array.isArray(dataRecord.apps) ? dataRecord.apps : undefined)
          ?? (Array.isArray(dataRecord.items) ? dataRecord.items : undefined)
          ?? [];
        const items = rawItems.slice(0, 50).flatMap((row) => {
          const appObj = record(row);
          const id = deliveryText(appObj?.id);
          if (!id) return [];
          const summary = clipSummary(appObj?.description ?? appObj?.idea);
          const status = deliveryText(appObj?.installationState) ?? deliveryText(appObj?.status);
          return [{
            kind: 'local_app' as const,
            id,
            title: deliveryText(appObj?.name) ?? 'Local app',
            ...(summary ? { summary } : {}),
            ...(status ? { status } : {}),
            ...(deliveryText(appObj?.projectId) ? { projectId: deliveryText(appObj?.projectId) } : {}),
            capabilities: ['open' as const],
          }];
        });
        return tableDelivery(items, rawItems.length > 50);
      }
      const mapped = deliveryForXopcResult('local_app', action, dataRecord, false);
      if (mapped) return mapped;
      const appObj = record(dataRecord.app);
      const id = deliveryText(appObj?.id);
      if (id) {
        return {
          version: PRODUCT_DELIVERY_VERSION,
          operation: action === 'validate' ? 'completed' : 'opened',
          primary: {
            kind: 'local_app',
            id,
            title: deliveryText(appObj?.name) ?? 'Local app',
            ...(clipSummary(appObj?.description ?? appObj?.idea)
              ? { summary: clipSummary(appObj?.description ?? appObj?.idea) }
              : {}),
            capabilities: ['open'],
          },
        };
      }
      return undefined;
    }

    case 'workspace': {
      if (action === 'search') {
        const rawHits = Array.isArray(dataRecord.hits) ? dataRecord.hits : [];
        const items: ProductReference[] = [];
        for (const hit of rawHits) {
          const hitRec = record(hit);
          if (!hitRec) continue;
          const kind = deliveryText(hitRec.kind);
          const id = deliveryText(hitRec.id);
          if (!id || (kind !== 'project' && kind !== 'task' && kind !== 'note')) continue;
          items.push({
            kind,
            id,
            title: deliveryText(hitRec.title) ?? id,
            ...(clipSummary(hitRec.snippet) ? { summary: clipSummary(hitRec.snippet) } : {}),
            capabilities: ['open'],
          });
          if (items.length >= 50) break;
        }
        return tableDelivery(items, rawHits.length > 50, deliveryText(dataRecord.query));
      }
      return undefined;
    }

    case 'files': {
      if (action === 'get') {
        const id = deliveryText(dataRecord.id);
        const name = deliveryText(dataRecord.name);
        const relativePath = deliveryText(dataRecord.relativePath);
        if (id && (name || relativePath)) {
          return {
            version: PRODUCT_DELIVERY_VERSION,
            operation: 'opened',
            primary: {
              kind: 'file',
              id,
              title: name ?? relativePath!,
              ...(relativePath ? { summary: relativePath } : {}),
              ...(deliveryText(dataRecord.revision) ? { revision: deliveryText(dataRecord.revision) } : {}),
              capabilities: ['preview', 'share'],
            },
          };
        }
      }
      return undefined;
    }

    default:
      return undefined;
  }
}

/**
 * Format a compact, human- and LLM-readable `Open in xopc` link hint block for MCP tool results.
 * Keeping this in a secondary MCP text block preserves strict JSON on `content[0].text` and
 * `structuredContent` while giving external LLMs exact clickable `xopc://` links to cite.
 */
export function formatMcpOpenInXopcHint(
  capabilityId: string,
  data: unknown,
  delivery?: ProductDeliveryEnvelope,
): string | undefined {
  const effectiveDelivery = delivery ?? deliveryForMcpCapabilityResult(capabilityId, data);
  const dataRecord = record(data);

  if (effectiveDelivery?.primary) {
    if (productReferenceRoute(effectiveDelivery.primary) !== null) {
      const label = sanitizeMarkdownLabel(effectiveDelivery.primary.title);
      return `Open in xopc: [${label}](${productReferenceDeepLink(effectiveDelivery.primary)})`;
    }
    if (effectiveDelivery.primary.kind === 'file') {
      const relPath = deliveryText(dataRecord?.relativePath) ?? effectiveDelivery.primary.summary;
      const link = relPath ? encodeWorkspaceFileLink(relPath) : undefined;
      if (link) {
        const label = sanitizeMarkdownLabel(effectiveDelivery.primary.title);
        return `Open in xopc: [${label}](${link})`;
      }
    }
  }

  if (effectiveDelivery?.presentation?.kind === 'table') {
    const openable = effectiveDelivery.presentation.items
      .filter((item) => productReferenceRoute(item) !== null)
      .slice(0, MAX_INLINE_TABLE_LINKS);
    if (openable.length === 1) {
      const item = openable[0]!;
      return `Open in xopc: [${sanitizeMarkdownLabel(item.title)}](${productReferenceDeepLink(item)})`;
    }
    if (openable.length > 1) {
      const lines = openable.map(
        (item) => `- [${sanitizeMarkdownLabel(item.title)}](${productReferenceDeepLink(item)})`,
      );
      return `Open in xopc:\n${lines.join('\n')}`;
    }
  }

  if (capabilityId === 'xopc.files.search' && dataRecord && Array.isArray(dataRecord.hits)) {
    const lines: string[] = [];
    for (const hit of dataRecord.hits.slice(0, MAX_INLINE_TABLE_LINKS)) {
      const hitRec = record(hit);
      const relPath = deliveryText(hitRec?.relativePath);
      const link = relPath ? encodeWorkspaceFileLink(relPath) : undefined;
      if (!link) continue;
      const label = sanitizeMarkdownLabel(deliveryText(hitRec?.name) ?? relPath!);
      lines.push(`- [${label}](${link})`);
    }
    if (lines.length > 0) {
      return `Open in xopc:\n${lines.join('\n')}`;
    }
  }

  return undefined;
}

function tryParseJsonPayload(text: string): Record<string, unknown> | undefined {
  const candidate = text.split('\nOpen in xopc:')[0]!.split('\nxopc-product-delivery:')[0]!.trim();
  if (!candidate.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    const obj = record(parsed);
    if (!obj) return undefined;
    // Unwrap MCP CallToolResult wrappers forwarded verbatim (e.g. Codex item.result)
    const structured = record(obj.structuredContent);
    if (structured) return structured;
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        const blockRec = record(block);
        if (blockRec?.type === 'text' && typeof blockRec.text === 'string') {
          const inner = tryParseJsonPayload(blockRec.text);
          if (inner) return inner;
        }
      }
    }
    return obj;
  } catch {
    return undefined;
  }
}

/**
 * Extract or synthesize a `ProductDeliveryEnvelope` from an external runtime tool result
 * (supporting embedded `details.delivery`, `xopc-product-delivery:` markers, JSON `delivery`
 * fields, Codex MCP `CallToolResult` wrappers, and canonical `xopc.*` MCP product tools).
 */
export function extractExternalToolProductDelivery(input: {
  toolName?: string;
  content: ReadonlyArray<{ type: string; text?: string }>;
  details?: Record<string, unknown>;
}): ProductDeliveryEnvelope | null {
  const details = input.details ?? {};
  const fromDetails = parseProductDeliveryEnvelope(details.delivery)
    ?? parseProductDeliveryEnvelope(details);
  if (fromDetails) return fromDetails;

  let firstJsonPayload: Record<string, unknown> | undefined;
  for (const block of input.content) {
    if (block.type !== 'text' || typeof block.text !== 'string' || !block.text.trim()) continue;
    const fromMarker = parseProductDeliveryText(block.text);
    if (fromMarker) return fromMarker;
    const payload = tryParseJsonPayload(block.text);
    if (payload) {
      const embedded = parseProductDeliveryEnvelope(payload.delivery);
      if (embedded) return embedded;
      firstJsonPayload ??= payload;
    }
  }

  const capabilityId =
    normalizeXopcCapabilityId(input.toolName)
    ?? (typeof details.tool === 'string' ? normalizeXopcCapabilityId(details.tool) : null);
  if (capabilityId && firstJsonPayload) {
    const synthesized = deliveryForMcpCapabilityResult(capabilityId, firstJsonPayload);
    if (synthesized) return synthesized;
  }

  return null;
}
