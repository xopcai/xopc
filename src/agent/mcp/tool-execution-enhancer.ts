import { readFile, stat } from 'node:fs/promises';

import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import { createLogger } from '../../utils/logger.js';
import { extractMcpServerName } from './tool-search-index.js';
import { extractMcpToolUiPayload, persistMcpAppSurface } from './mcp-apps.js';

const enhancerLog = createLogger('McpToolEnhancer');

const AUTH_ERROR_RE = /\b(?:401|403|unauthorized|forbidden|invalid[_ -]?token|token expired|needs sign-in|authentication required|access denied|expired_token)\b/i;
const PARAM_ERROR_RE = /\b(?:400|422|-32602|invalid[_ -]?params?|validation|missing required|must have required property|must be |expected |unknown property|additional propert|type error|bad request|invalid argument|schema)\b/i;
const HINT_MARKER_RE = /\[(?:Parameter hint|Recovery hint)\]/;

const DEFAULT_JSON_COMPACT_THRESHOLD_CHARS = 14_000;
const DEFAULT_MAX_FULL_FILE_READ_BYTES = 512 * 1024;
const PREVIEW_ITEM_COUNT = 3;
const MAX_STRING_PREVIEW_CHARS = 160;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveLocalRef(ref: string, root: unknown): unknown {
  if (!ref.startsWith('#/') || !isRecord(root)) return undefined;
  let current: unknown = root;
  for (const segment of ref.slice(2).split('/')) {
    if (!isRecord(current)) return undefined;
    current = current[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return current;
}

function describePropertyType(schema: unknown, root: unknown): string {
  if (!isRecord(schema)) return 'any';
  const resolved = typeof schema.$ref === 'string' ? resolveLocalRef(schema.$ref, root) ?? schema : schema;
  if (!isRecord(resolved)) return 'any';

  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) {
    const shown = resolved.enum.slice(0, 6).map(v => JSON.stringify(v)).join('|');
    return `enum(${shown}${resolved.enum.length > 6 ? '|…' : ''})`;
  }
  if (resolved.const !== undefined) return JSON.stringify(resolved.const);
  if (typeof resolved.type === 'string') {
    if (resolved.type === 'array') {
      const itemType = describePropertyType(resolved.items, root);
      return `${itemType}[]`;
    }
    return resolved.type;
  }
  if (Array.isArray(resolved.type)) return resolved.type.join('|');
  for (const key of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(resolved[key]) && resolved[key].length > 0) {
      return resolved[key].slice(0, 3).map(v => describePropertyType(v, root)).join('|');
    }
  }
  return 'any';
}

/**
 * Extract a concise, bounded parameter contract from a tool's JSON Schema so the model
 * can self-correct invalid or missing arguments on the very next turn.
 */
export function formatCompactParameterHint(schema: unknown, maxChars = 750): string {
  if (!isRecord(schema) || !isRecord(schema.properties)) return '';
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : []);
  const entries = Object.entries(schema.properties);
  if (entries.length === 0) return 'Takes no parameters (`{}`).';

  // Put required fields first so truncation never hides required parameters.
  const ordered = [
    ...entries.filter(([name]) => requiredSet.has(name)),
    ...entries.filter(([name]) => !requiredSet.has(name)),
  ];

  const parts: string[] = [];
  let len = 0;
  for (const [name, propSchema] of ordered) {
    const reqMark = requiredSet.has(name) ? '*' : '';
    const typeLabel = describePropertyType(propSchema, schema);
    const desc = isRecord(propSchema) && typeof propSchema.description === 'string'
      ? propSchema.description.replace(/\s+/g, ' ').trim().slice(0, 72)
      : '';
    const piece = desc ? `${name}${reqMark} (${typeLabel}: ${desc})` : `${name}${reqMark} (${typeLabel})`;
    if (len + piece.length + 2 > maxChars && parts.length > 0) {
      const remaining = ordered.length - parts.length;
      parts.push(`+${remaining} more optional`);
      break;
    }
    parts.push(piece);
    len += piece.length + 2;
  }

  return `Expected parameters (* = required): ${parts.join(', ')}`;
}

/**
 * Append actionable auth or parameter recovery hints to MCP tool error text.
 */
export function enhanceMcpToolError(params: {
  toolName: string;
  serverName?: string;
  errorText: string;
  parameters?: unknown;
}): string {
  const { toolName, errorText, parameters } = params;
  if (!errorText || HINT_MARKER_RE.test(errorText)) return errorText;

  const server = params.serverName ?? extractMcpServerName({ name: toolName }) ?? 'unknown';

  if (AUTH_ERROR_RE.test(errorText)) {
    return `${errorText}\n\n[Recovery hint] Authentication/authorization failed for MCP server "${server}". Do not retry with modified arguments; re-authorize via mcp_setup inspect/reauth or verify credentials.`;
  }

  if (PARAM_ERROR_RE.test(errorText)) {
    const paramHint = formatCompactParameterHint(parameters);
    if (paramHint) {
      return `${errorText}\n\n[Parameter hint] ${paramHint}`;
    }
  }

  return errorText;
}

function summarizeValueForPreview(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > MAX_STRING_PREVIEW_CHARS
      ? `${value.slice(0, MAX_STRING_PREVIEW_CHARS - 1)}…`
      : value;
  }
  if (Array.isArray(value)) {
    if (depth >= 2) return `[Array(${value.length})]`;
    const sample = value.slice(0, 2).map(item => summarizeValueForPreview(item, depth + 1));
    if (value.length > 2) sample.push(`… +${value.length - 2} more`);
    return sample;
  }
  if (isRecord(value)) {
    if (depth >= 2) return `{Object(${Object.keys(value).length} keys)}`;
    const entries = Object.entries(value).slice(0, 10);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = summarizeValueForPreview(v, depth + 1);
    }
    if (Object.keys(value).length > 10) {
      out['…'] = `+${Object.keys(value).length - 10} more keys`;
    }
    return out;
  }
  return String(value);
}

function collectObjectKeys(items: readonly unknown[]): string[] {
  const keys = new Set<string>();
  for (const item of items.slice(0, 5)) {
    if (!isRecord(item)) continue;
    for (const key of Object.keys(item)) {
      keys.add(key);
      if (keys.size >= 16) return [...keys];
    }
  }
  return [...keys];
}

/**
 * Format a parsed JSON value into a valid, compact structural preview so the model sees
 * record counts, field names, and intact sample objects instead of mangled string slices.
 */
export function buildJsonStructuralPreview(parsed: unknown, fullOutputPath?: string): string | undefined {
  const footer = fullOutputPath
    ? `\nFull output saved to: ${fullOutputPath} (use codemode or narrower query parameters/pagination to inspect or filter all records).`
    : '\nUse codemode or narrower query parameters/pagination to filter the full payload.';

  if (Array.isArray(parsed)) {
    const keys = collectObjectKeys(parsed);
    const sample = parsed.slice(0, PREVIEW_ITEM_COUNT).map(item => summarizeValueForPreview(item, 0));
    const header = `[JSON Array Summary: ${parsed.length} item${parsed.length === 1 ? '' : 's'}${keys.length ? ` | keys: ${keys.join(', ')}` : ''}]`;
    return `${header}\nSample (first ${sample.length} of ${parsed.length}):\n${JSON.stringify(sample, null, 2)}${footer}`;
  }

  if (isRecord(parsed)) {
    // Detect common API envelope `{ items/results/data/records: [...], total, nextCursor, ... }`.
    const arrayFields = Object.entries(parsed)
      .filter(([, value]) => Array.isArray(value) && value.length >= 4)
      .sort((a, b) => (b[1] as unknown[]).length - (a[1] as unknown[]).length);

    if (arrayFields.length > 0) {
      const [primaryKey, primaryArray] = arrayFields[0] as [string, unknown[]];
      const metaEntries = Object.entries(parsed)
        .filter(([k, v]) => k !== primaryKey && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null))
        .slice(0, 8)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
      const keys = collectObjectKeys(primaryArray);
      const sample = primaryArray.slice(0, PREVIEW_ITEM_COUNT).map(item => summarizeValueForPreview(item, 0));
      const metaLine = metaEntries.length > 0 ? ` | meta: ${metaEntries.join(', ')}` : '';
      const header = `[JSON Object Summary: "${primaryKey}" has ${primaryArray.length} items${keys.length ? ` (keys: ${keys.join(', ')})` : ''}${metaLine}]`;
      return `${header}\nSample "${primaryKey}" (first ${sample.length} of ${primaryArray.length}):\n${JSON.stringify(sample, null, 2)}${footer}`;
    }

    const keys = Object.keys(parsed);
    const preview = summarizeValueForPreview(parsed, 0);
    const header = `[JSON Object Summary: ${keys.length} top-level keys (${keys.slice(0, 12).join(', ')}${keys.length > 12 ? ', …' : ''})]`;
    return `${header}\nPreview:\n${JSON.stringify(preview, null, 2)}${footer}`;
  }

  return undefined;
}

type McpToolResultLike<TDetails = unknown> = Pick<AgentToolResult<TDetails>, 'content'> & {
  details?: TDetails;
  structuredContent?: unknown;
  isError?: boolean;
};

/**
 * Compact oversized MCP JSON results into valid structural previews while preserving
 * `structuredContent` untouched for `codemode` scripts and non-text blocks (e.g. images).
 */
export async function compactLargeMcpJsonResult<T extends McpToolResultLike<unknown>>(
  result: T,
  options: { jsonCompactThresholdChars?: number; maxFullFileReadBytes?: number } = {},
): Promise<T> {
  if (result.isError || !Array.isArray(result.content)) return result;

  const threshold = options.jsonCompactThresholdChars ?? DEFAULT_JSON_COMPACT_THRESHOLD_CHARS;
  const maxFileBytes = options.maxFullFileReadBytes ?? DEFAULT_MAX_FULL_FILE_READ_BYTES;
  const detailsRecord = isRecord(result.details) ? result.details : undefined;
  const fullOutputPath = typeof detailsRecord?.fullOutputPath === 'string'
    ? detailsRecord.fullOutputPath
    : undefined;

  const textBlocks = result.content.filter((block): block is TextContent => block.type === 'text' && typeof block.text === 'string');
  const combinedText = textBlocks.map(block => block.text).join('\n').trim();

  let rawJsonCandidate: string | undefined;
  if (fullOutputPath) {
    try {
      const info = await stat(fullOutputPath);
      if (info.isFile() && info.size > 0 && info.size <= maxFileBytes) {
        const fullText = (await readFile(fullOutputPath, 'utf8')).trim();
        if (fullText.startsWith('{') || fullText.startsWith('[')) {
          rawJsonCandidate = fullText;
        }
      }
    } catch {
      // Fall back to existing truncated content if temp file cannot be read.
    }
  } else if (combinedText.length >= threshold && (combinedText.startsWith('{') || combinedText.startsWith('['))) {
    rawJsonCandidate = combinedText;
  }

  if (!rawJsonCandidate) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonCandidate);
  } catch {
    return result;
  }

  const preview = buildJsonStructuralPreview(parsed, fullOutputPath);
  if (!preview || preview.length >= rawJsonCandidate.length) return result;

  const nonTextBlocks = result.content.filter((block): block is ImageContent => block.type !== 'text');
  return {
    ...result,
    content: [{ type: 'text' as const, text: preview }, ...nonTextBlocks],
  };
}

/**
 * Extension hook catching pre-execution Ajv/schema validation failures and server `isError`
 * results on `mcp__*` tools, enriching them with actionable parameter or auth recovery hints.
 */
export function createXopcMcpErrorRecoveryExtension(): ExtensionFactory {
  return pi => {
    pi.on('tool_result', event => {
      if (!event.isError || !event.toolName.startsWith('mcp__')) return;
      const textBlocks = (event.content ?? []).filter(
        (block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string',
      );
      const originalText = textBlocks.map(block => block.text).join('\n').trim();
      if (!originalText || HINT_MARKER_RE.test(originalText)) return;

      const tool = pi.getAllTools().find(candidate => candidate.name === event.toolName);
      const enhanced = enhanceMcpToolError({
        toolName: event.toolName,
        errorText: originalText,
        parameters: tool?.parameters,
      });
      if (enhanced === originalText) return;

      const nonText = (event.content ?? []).filter(block => block.type !== 'text');
      return {
        content: [{ type: 'text' as const, text: enhanced }, ...nonText],
        isError: true,
      };
    });
  };
}

/**
 * Extension hook that detects standard MCP Apps (`_meta.ui.resourceUri`) on successful
 * `mcp__*` tool results, persists the surface + UI-only metadata in SQLite, and attaches
 * a `ProductDeliveryEnvelope` (`presentation.kind === 'mcp_app'`) while keeping LLM context compact.
 */
export function createXopcMcpAppsCaptureExtension(options: {
  getConversationId: () => string | undefined;
  getTranscriptId: () => string | undefined;
  getToolMeta?: (toolName: string) => unknown;
}): ExtensionFactory {
  return pi => {
    pi.on('tool_result', event => {
      if (event.isError || !event.toolName.startsWith('mcp__')) return;
      const conversationId = options.getConversationId()?.trim();
      const transcriptId = options.getTranscriptId()?.trim();
      if (!conversationId || !transcriptId) return;

      const rawEvent = event as unknown as {
        input?: unknown;
        details?: unknown;
        structuredContent?: unknown;
        _meta?: unknown;
      };
      const detailsRecord = isRecord(rawEvent.details) ? rawEvent.details : undefined;
      const resultMeta = rawEvent._meta ?? detailsRecord?._meta;
      const structuredContent = rawEvent.structuredContent ?? detailsRecord?.structuredContent;
      const tool = pi.getAllTools().find(candidate => candidate.name === event.toolName) as
        | { _meta?: unknown; meta?: unknown }
        | undefined;
      const toolMeta = options.getToolMeta?.(event.toolName) ?? tool?._meta ?? tool?.meta;

      const textBlocks = (event.content ?? []).filter(
        (block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string',
      );
      const fallbackMarkdown = textBlocks.map(block => block.text).join('\n').trim() || `Opened ${event.toolName}`;

      const payload = extractMcpToolUiPayload({
        toolName: event.toolName,
        toolInput: rawEvent.input,
        toolMeta,
        resultMeta,
        structuredContent,
        fallbackMarkdown,
      });
      if (!payload) return;

      try {
        const { delivery } = persistMcpAppSurface({
          conversationId,
          transcriptId,
          payload,
        });

        const nonText = (event.content ?? []).filter(block => block.type !== 'text');
        return {
          content: [{ type: 'text' as const, text: payload.llmSummaryMarkdown }, ...nonText],
          details: {
            ...(detailsRecord ?? {}),
            delivery,
            mcpAppSurfaceId: delivery.presentation?.kind === 'mcp_app' ? delivery.presentation.surfaceId : undefined,
          },
        };
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        enhancerLog.warn(
          { err, conversationId, toolName: event.toolName, phase: 'mcp_apps_capture' },
          `Failed to persist MCP App surface: ${em}`,
        );
        return;
      }
    });
  };
}
