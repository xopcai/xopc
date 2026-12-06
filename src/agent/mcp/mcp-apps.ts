import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  MCP_APPS_PROTOCOL_V1,
  McpAppPresentationSchema,
  PRODUCT_DELIVERY_VERSION,
  ProductDeliveryEnvelopeSchema,
  UI_SURFACE_MAX_FALLBACK_CHARS,
  UiSurfaceDisplayModeSchema,
  UiSurfaceIdSchema,
  type McpAppPresentation,
  type ProductDeliveryEnvelope,
  type ProductDeliveryOperation,
  type UiSurfaceDisplayMode,
  type UiSurfaceStatus,
} from '@xopcai/gateway-contract';

import {
  createUiSurface,
  type PersistedUiSurface,
} from '../../storage/sqlite/ui-surface-repository.js';
import { createLogger } from '../../utils/logger.js';
import { isPublicMcpTarget } from './network-policy.js';
import { extractMcpServerName } from './tool-search-index.js';

const log = createLogger('McpApps');

export const MCP_APP_MAX_RESOURCE_URI_LENGTH = 1024;
export const MCP_APP_MAX_RESOURCE_BYTES = 2 * 1024 * 1024;
export const MCP_APP_MAX_CSP_DOMAINS = 10;
export const MCP_APP_DEFAULT_HEIGHT = 440;
export const MCP_APP_MIN_HEIGHT = 200;
export const MCP_APP_MAX_HEIGHT = 960;
const MCP_APP_MAX_TITLE_CHARS = 120;
const MCP_APP_MAX_DOMAIN_LENGTH = 253;

export const McpAppCspConfigSchema = z.object({
  resourceDomains: z.array(z.string()).optional(),
  connectDomains: z.array(z.string()).optional(),
  frameDomains: z.array(z.string()).optional(),
  baseUriDomains: z.array(z.string()).optional(),
});

export type McpAppCspConfig = z.infer<typeof McpAppCspConfigSchema>;

export interface McpAppUiMetaExtraction {
  resourceUri: string;
  csp?: McpAppCspConfig;
  prefersBorder?: boolean;
  displayMode?: UiSurfaceDisplayMode;
}

export interface ExtractMcpToolUiPayloadParams {
  toolName: string;
  serverName?: string;
  toolInput?: unknown;
  toolMeta?: unknown;
  resultMeta?: unknown;
  structuredContent?: unknown;
  fallbackMarkdown: string;
  title?: string;
  preferredHeight?: number;
}

export interface McpAppUiOnlyMeta extends Record<string, unknown> {
  structuredContent?: unknown;
  toolInput?: unknown;
  resultMeta?: Record<string, unknown>;
  toolMeta?: Record<string, unknown>;
  csp?: McpAppCspConfig;
  prefersBorder?: boolean;
  widgetState?: Record<string, unknown>;
}

export interface McpToolUiPayload {
  serverName: string;
  toolName: string;
  resourceUri: string;
  title: string;
  preferredDisplayMode: UiSurfaceDisplayMode;
  preferredHeight: number;
  prefersBorder?: boolean;
  /** Compact LLM-facing text summary (Layer 1 — never carries UI-only state or raw metadata). */
  llmSummaryMarkdown: string;
  /** Graceful degradation markdown for clients without sandboxed MCP App support. */
  fallbackMarkdown: string;
  /** UI-only metadata persisted strictly on the surface row (Layer 3 — hidden from LLM). */
  uiMeta: McpAppUiOnlyMeta;
  csp?: McpAppCspConfig;
}

export interface PersistMcpAppSurfaceInput {
  surfaceId?: string;
  conversationId: string;
  transcriptId: string;
  messageId?: string | null;
  payload: McpToolUiPayload;
  operation?: ProductDeliveryOperation;
  status?: UiSurfaceStatus;
  now?: number;
}

export interface PersistMcpAppSurfaceResult {
  surface: PersistedUiSurface;
  delivery: ProductDeliveryEnvelope;
}

export interface McpAppResourceContentItem {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpAppResourcePayloadInput {
  contents: McpAppResourceContentItem[];
}

export interface ValidatedMcpAppResource {
  uri: string;
  mimeType: string;
  html: string;
  byteLength: number;
}

export type McpAppResourceValidationErrorCode =
  | 'EMPTY_RESOURCE'
  | 'INVALID_URI'
  | 'UNSUPPORTED_MIME_TYPE'
  | 'BINARY_NOT_ALLOWED'
  | 'PAYLOAD_TOO_LARGE';

export class McpAppResourceValidationError extends Error {
  readonly code: McpAppResourceValidationErrorCode;
  readonly statusCode: 400 | 413 | 415 | 502;

  constructor(
    code: McpAppResourceValidationErrorCode,
    message: string,
    statusCode: 400 | 413 | 415 | 502,
  ) {
    super(message);
    this.name = 'McpAppResourceValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/;
const CSP_FORBIDDEN_CHAR_RE = /[\u0000-\u001f\u007f\s;,'"*]/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === 'string');
  return items.length > 0 ? items : undefined;
}

function hasDotDotPathSegment(rawPath: string): boolean {
  for (const segment of rawPath.split('/')) {
    if (segment.replace(/%2e/gi, '.') === '..') {
      return true;
    }
  }
  return false;
}

/**
 * Strictly validate an MCP App resource URI.
 * Only `ui://` URIs with a non-empty host, no credentials, no backslashes,
 * no `..` / percent-encoded `%2e%2e` path segments, no whitespace/control chars,
 * and length <= 1024 are accepted.
 */
export function isValidMcpUiResourceUri(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed !== value || trimmed.length === 0 || trimmed.length > MCP_APP_MAX_RESOURCE_URI_LENGTH) {
    return false;
  }
  if (!trimmed.startsWith('ui://') || CONTROL_OR_SPACE_RE.test(trimmed) || trimmed.includes('\\')) {
    return false;
  }
  const authorityAndRest = trimmed.slice('ui://'.length);
  const pathStart = authorityAndRest.indexOf('/');
  if (pathStart !== -1) {
    const rawPath = authorityAndRest.slice(pathStart).split(/[?#]/, 1)[0] ?? '';
    if (hasDotDotPathSegment(rawPath)) {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ui:') return false;
    if (!parsed.hostname || parsed.username || parsed.password) return false;
    if (hasDotDotPathSegment(parsed.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse a declared CSP object from MCP App `_meta.ui.csp` or OpenAI compatibility `_meta['openai/widgetCSP']`.
 */
export function parseMcpAppCspConfig(raw: unknown): McpAppCspConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const resourceDomains = toStringArray(raw.resourceDomains ?? raw.resource_domains);
  const connectDomains = toStringArray(raw.connectDomains ?? raw.connect_domains);
  const frameDomains = toStringArray(raw.frameDomains ?? raw.frame_domains);
  const baseUriDomains = toStringArray(raw.baseUriDomains ?? raw.base_uri_domains);

  const csp: McpAppCspConfig = {
    ...(resourceDomains ? { resourceDomains } : {}),
    ...(connectDomains ? { connectDomains } : {}),
    ...(frameDomains ? { frameDomains } : {}),
    ...(baseUriDomains ? { baseUriDomains } : {}),
  };

  return Object.keys(csp).length > 0 ? csp : undefined;
}

function hasExplicitResourceUriCandidate(meta: unknown): boolean {
  if (!isRecord(meta)) return false;
  const ui = isRecord(meta.ui) ? meta.ui : undefined;
  if (ui && ui.resourceUri !== undefined) return true;
  if (meta['openai/outputTemplate'] !== undefined) return true;
  return false;
}

/**
 * Extract MCP App UI metadata from a tool definition `_meta` or tool call result `_meta`.
 * Recognizes standard `_meta.ui.resourceUri` and OpenAI Apps SDK compatibility alias
 * `_meta['openai/outputTemplate']` when it uses the `ui://` scheme.
 */
export function extractMcpUiResourceUri(meta: unknown): McpAppUiMetaExtraction | null {
  if (!isRecord(meta)) return null;

  const ui = isRecord(meta.ui) ? meta.ui : undefined;
  const rawUri = ui && ui.resourceUri !== undefined
    ? ui.resourceUri
    : meta['openai/outputTemplate'];

  if (!isValidMcpUiResourceUri(rawUri)) {
    return null;
  }

  const csp = parseMcpAppCspConfig(ui?.csp ?? meta['openai/widgetCSP']);

  const rawPrefersBorder = ui?.prefersBorder !== undefined
    ? ui.prefersBorder
    : meta['openai/widgetPrefersBorder'];
  const prefersBorder = typeof rawPrefersBorder === 'boolean' ? rawPrefersBorder : undefined;

  const rawDisplayMode = ui?.displayMode ?? ui?.preferredDisplayMode;
  const parsedDisplayMode = UiSurfaceDisplayModeSchema.safeParse(rawDisplayMode);
  const displayMode = parsedDisplayMode.success ? parsedDisplayMode.data : undefined;

  return {
    resourceUri: rawUri,
    ...(csp ? { csp } : {}),
    ...(prefersBorder !== undefined ? { prefersBorder } : {}),
    ...(displayMode ? { displayMode } : {}),
  };
}

function deriveToolTitle(toolName: string, serverName: string): string {
  let base = toolName.trim();
  const prefix = `mcp__${serverName}__`;
  if (base.startsWith(prefix)) {
    base = base.slice(prefix.length);
  } else if (base.startsWith('mcp__')) {
    const rest = base.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    base = sep > 0 ? rest.slice(sep + 2) : rest;
  }

  const formatted = base
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!formatted) return serverName.slice(0, MCP_APP_MAX_TITLE_CHARS) || 'MCP App';

  const titleCased = formatted.replace(/\b[a-z]/g, ch => ch.toUpperCase());
  return titleCased.slice(0, MCP_APP_MAX_TITLE_CHARS);
}

function clampHeight(height: number | undefined): number {
  if (typeof height !== 'number' || !Number.isFinite(height)) {
    return MCP_APP_DEFAULT_HEIGHT;
  }
  return Math.max(MCP_APP_MIN_HEIGHT, Math.min(MCP_APP_MAX_HEIGHT, Math.round(height)));
}

/**
 * Resolve MCP App UI metadata from a tool execution and split state into:
 * - Layer 1: compact LLM-facing summary (`llmSummaryMarkdown`)
 * - Layer 2: presentation descriptor (`resourceUri`, `title`, `fallbackMarkdown`)
 * - Layer 3: UI-only metadata (`uiMeta`: `structuredContent`, `toolInput`, `resultMeta`, `csp`)
 */
export function extractMcpToolUiPayload(params: ExtractMcpToolUiPayloadParams): McpToolUiPayload | null {
  const resultHasCandidate = hasExplicitResourceUriCandidate(params.resultMeta);
  const resultUi = extractMcpUiResourceUri(params.resultMeta);

  // Fail closed when resultMeta explicitly declares a malformed/non-ui:// resourceUri.
  if (resultHasCandidate && !resultUi) {
    log.warn({ toolName: params.toolName }, 'Rejected MCP tool result with invalid _meta UI resourceUri');
    return null;
  }

  const toolUi = extractMcpUiResourceUri(params.toolMeta);
  const resolvedUi = resultUi ?? toolUi;
  if (!resolvedUi) {
    return null;
  }

  const serverName = (
    params.serverName?.trim()
    || extractMcpServerName({ name: params.toolName })
    || 'mcp'
  ).slice(0, 128);

  const rawTitle = params.title?.trim();
  const title = (rawTitle && rawTitle.length > 0 ? rawTitle : deriveToolTitle(params.toolName, serverName))
    .slice(0, MCP_APP_MAX_TITLE_CHARS);

  const trimmedFallback = params.fallbackMarkdown.trim();
  const fallbackMarkdown = (
    trimmedFallback.length > 0
      ? trimmedFallback
      : `Interactive MCP App "${title}" from ${serverName}.`
  ).slice(0, UI_SURFACE_MAX_FALLBACK_CHARS);

  const mergedCsp = resultUi?.csp ?? toolUi?.csp;
  const prefersBorder = resultUi?.prefersBorder ?? toolUi?.prefersBorder;
  const preferredDisplayMode: UiSurfaceDisplayMode = resultUi?.displayMode ?? toolUi?.displayMode ?? 'inline';

  const uiMeta: McpAppUiOnlyMeta = {};
  if (params.structuredContent !== undefined) {
    uiMeta.structuredContent = params.structuredContent;
  }
  if (params.toolInput !== undefined) {
    uiMeta.toolInput = params.toolInput;
  }
  if (isRecord(params.resultMeta)) {
    uiMeta.resultMeta = params.resultMeta;
  }
  if (isRecord(params.toolMeta)) {
    uiMeta.toolMeta = params.toolMeta;
  }
  if (mergedCsp) {
    uiMeta.csp = mergedCsp;
  }
  if (prefersBorder !== undefined) {
    uiMeta.prefersBorder = prefersBorder;
  }

  return {
    serverName,
    toolName: params.toolName.trim().slice(0, 256),
    resourceUri: resolvedUi.resourceUri,
    title,
    preferredDisplayMode,
    preferredHeight: clampHeight(params.preferredHeight),
    ...(prefersBorder !== undefined ? { prefersBorder } : {}),
    llmSummaryMarkdown: fallbackMarkdown,
    fallbackMarkdown,
    uiMeta,
    ...(mergedCsp ? { csp: mergedCsp } : {}),
  };
}

/**
 * Persist an `mcp_app` UI surface row into SQLite and construct its validated
 * `ProductDeliveryEnvelope` with `presentation.kind === 'mcp_app'`.
 */
export function persistMcpAppSurface(input: PersistMcpAppSurfaceInput): PersistMcpAppSurfaceResult {
  const surfaceId = UiSurfaceIdSchema.parse(
    input.surfaceId?.trim() || `mcpapp_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
  );
  const status: UiSurfaceStatus = input.status ?? 'active';

  const presentation: McpAppPresentation = McpAppPresentationSchema.parse({
    kind: 'mcp_app',
    surfaceId,
    protocolVersion: MCP_APPS_PROTOCOL_V1,
    serverName: input.payload.serverName,
    toolName: input.payload.toolName,
    resourceUri: input.payload.resourceUri,
    title: input.payload.title,
    preferredDisplayMode: input.payload.preferredDisplayMode,
    preferredHeight: input.payload.preferredHeight,
    status,
    fallbackMarkdown: input.payload.fallbackMarkdown,
  });

  const surface = createUiSurface({
    surfaceId,
    conversationId: input.conversationId,
    transcriptId: input.transcriptId,
    messageId: input.messageId ?? null,
    kind: 'mcp_app',
    protocolVersion: MCP_APPS_PROTOCOL_V1,
    catalogOrServer: presentation.serverName,
    title: presentation.title,
    preferredDisplayMode: presentation.preferredDisplayMode,
    status,
    spec: {
      resourceUri: presentation.resourceUri,
      toolName: presentation.toolName,
      preferredHeight: presentation.preferredHeight,
      ...(input.payload.prefersBorder !== undefined ? { prefersBorder: input.payload.prefersBorder } : {}),
    },
    uiMeta: input.payload.uiMeta,
    fallbackMarkdown: presentation.fallbackMarkdown,
    now: input.now,
  });

  const delivery = ProductDeliveryEnvelopeSchema.parse({
    version: PRODUCT_DELIVERY_VERSION,
    operation: input.operation ?? 'opened',
    presentation,
  });

  return { surface, delivery };
}

/**
 * Validate a single CSP origin candidate.
 * Strictly requires `https://`, public hostname/IP (rejecting localhost, loopback,
 * link-local, RFC1918/ULA private networks, and cloud metadata endpoints),
 * no wildcards, no embedded credentials, and no CSP control characters.
 */
function sanitizeCspHttpsOrigin(raw: string): string | null {
  const candidate = raw.trim();
  if (
    candidate.length === 0
    || candidate.length > MCP_APP_MAX_DOMAIN_LENGTH
    || CSP_FORBIDDEN_CHAR_RE.test(candidate)
    || !candidate.toLowerCase().startsWith('https://')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return null;
  }

  // Reject path/query/fragment injection attempts; CSP allowlist is strictly origin-based.
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    return null;
  }

  if (!isPublicMcpTarget(parsed)) {
    return null;
  }

  return parsed.origin;
}

function sanitizeCspDomainList(rawDomains: readonly string[] | undefined): string[] {
  if (!rawDomains || rawDomains.length === 0) return [];
  const accepted: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawDomains) {
    if (accepted.length >= MCP_APP_MAX_CSP_DOMAINS) break;
    if (typeof raw !== 'string') continue;
    const origin = sanitizeCspHttpsOrigin(raw);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    accepted.push(origin);
  }

  return accepted;
}

export interface BuildMcpAppCspOptions {
  mode?: 'http' | 'meta';
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Build a fail-closed Content-Security-Policy header or meta policy for sandboxed MCP App iframes.
 *
 * - Defaults to `default-src 'none'`, denying all remote network/script/frame/worker/object access.
 * - Only validated public `https://` origins (max 10 per list, zero wildcards, zero
 *   loopback/private/internal/metadata hosts) are admitted from `declaredCsp`.
 * - In `'http'` mode (default), adds `frame-ancestors 'self'` and `sandbox allow-scripts`.
 * - In `'meta'` mode, omits `frame-ancestors` and `sandbox` (ignored in `<meta>` tags).
 */
export function buildMcpAppCspHeader(
  declaredCsp?: McpAppCspConfig,
  options?: BuildMcpAppCspOptions,
): string {
  const mode = options?.mode ?? 'http';
  const resourceOrigins = sanitizeCspDomainList(declaredCsp?.resourceDomains);
  const connectOrigins = sanitizeCspDomainList(declaredCsp?.connectDomains);

  const withResources = (baseTokens: readonly string[]): string =>
    [...baseTokens, ...resourceOrigins].join(' ');

  const connectDirective = connectOrigins.length > 0
    ? `connect-src ${connectOrigins.join(' ')}`
    : "connect-src 'none'";

  return [
    "default-src 'none'",
    `script-src ${withResources(["'unsafe-inline'"])}`,
    `style-src ${withResources(["'unsafe-inline'"])}`,
    `img-src ${withResources(['data:', 'blob:'])}`,
    `font-src ${withResources(['data:'])}`,
    `media-src ${withResources(['data:', 'blob:'])}`,
    connectDirective,
    "worker-src 'none'",
    "frame-src 'none'",
    ...(mode === 'http' ? ["frame-ancestors 'self'", 'sandbox allow-scripts'] : []),
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * Inject a fail-closed `<meta http-equiv="Content-Security-Policy">` tag into an MCP App HTML
 * document so `<iframe srcDoc>` strictly enforces the MCP App CSP.
 */
export function injectMcpAppCspMeta(html: string, declaredCsp?: McpAppCspConfig): string {
  const csp = buildMcpAppCspHeader(declaredCsp, { mode: 'meta' });
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">`;

  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${metaTag}${html.slice(insertAt)}`;
  }

  const doctypeMatch = /^\s*<!doctype\b[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${metaTag}</head>${html.slice(insertAt)}`;
  }

  return `<head>${metaTag}</head>${html}`;
}

function normalizeAllowedHtmlMimeType(rawMimeType: string | undefined): string | null {
  if (typeof rawMimeType !== 'string') return null;
  const segments = rawMimeType
    .split(';')
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
  if (segments.length === 0 || segments[0] !== 'text/html') {
    return null;
  }

  let profileMcpApp = false;
  for (const param of segments.slice(1)) {
    const eq = param.indexOf('=');
    if (eq <= 0) return null;
    const key = param.slice(0, eq).trim();
    const val = param.slice(eq + 1).trim().replace(/^"|"$/g, '');
    if (key === 'profile' && val === 'mcp-app') {
      profileMcpApp = true;
      continue;
    }
    if (key === 'charset' && val === 'utf-8') {
      continue;
    }
    // Reject unrecognized parameters on text/html MIME declarations.
    return null;
  }

  return profileMcpApp ? 'text/html;profile=mcp-app' : 'text/html';
}

export interface ValidateMcpAppResourceOptions {
  expectedUri?: string;
}

/**
 * Validate an MCP `resources/read` payload for an MCP App HTML bundle.
 * Enforces `text/html` or `text/html;profile=mcp-app`, UTF-8 text without binary NUL bytes,
 * optional exact URI match against `options.expectedUri`, and total size <= 2 MiB.
 */
export function validateMcpAppResourcePayload(
  result: McpAppResourcePayloadInput,
  options?: ValidateMcpAppResourceOptions,
): ValidatedMcpAppResource {
  if (!result || !Array.isArray(result.contents) || result.contents.length === 0) {
    throw new McpAppResourceValidationError(
      'EMPTY_RESOURCE',
      'MCP App resource response did not include any content items',
      502,
    );
  }

  const item = result.contents[0];
  if (!item || !isValidMcpUiResourceUri(item.uri)) {
    throw new McpAppResourceValidationError(
      'INVALID_URI',
      'MCP App resource item must carry a valid ui:// URI',
      502,
    );
  }

  if (options?.expectedUri !== undefined && item.uri !== options.expectedUri) {
    throw new McpAppResourceValidationError(
      'INVALID_URI',
      `MCP App resource item URI "${item.uri}" does not match expected URI "${options.expectedUri}"`,
      502,
    );
  }

  const normalizedMime = normalizeAllowedHtmlMimeType(item.mimeType);
  if (!normalizedMime) {
    throw new McpAppResourceValidationError(
      'UNSUPPORTED_MIME_TYPE',
      `MCP App resource MIME type "${item.mimeType ?? 'missing'}" is not allowed; expected text/html or text/html;profile=mcp-app`,
      415,
    );
  }

  if (typeof item.text === 'string') {
    const byteLength = Buffer.byteLength(item.text, 'utf8');
    if (byteLength > MCP_APP_MAX_RESOURCE_BYTES) {
      throw new McpAppResourceValidationError(
        'PAYLOAD_TOO_LARGE',
        `MCP App HTML payload exceeds maximum size of ${MCP_APP_MAX_RESOURCE_BYTES} bytes`,
        413,
      );
    }
    if (item.text.includes('\0')) {
      throw new McpAppResourceValidationError(
        'BINARY_NOT_ALLOWED',
        'MCP App HTML payload contains binary NUL bytes',
        415,
      );
    }
    return {
      uri: item.uri,
      mimeType: normalizedMime,
      html: item.text,
      byteLength,
    };
  }

  if (typeof item.blob === 'string') {
    const compactBase64 = item.blob.replace(/\s+/g, '');
    const maxEncodedChars = Math.ceil(MCP_APP_MAX_RESOURCE_BYTES / 3) * 4 + 4;
    if (compactBase64.length > maxEncodedChars) {
      throw new McpAppResourceValidationError(
        'PAYLOAD_TOO_LARGE',
        `MCP App HTML payload exceeds maximum size of ${MCP_APP_MAX_RESOURCE_BYTES} bytes`,
        413,
      );
    }
    if (compactBase64.length % 4 !== 0 || !BASE64_RE.test(compactBase64)) {
      throw new McpAppResourceValidationError(
        'BINARY_NOT_ALLOWED',
        'MCP App resource blob is not valid base64',
        415,
      );
    }
    const decodedBytes = Buffer.from(compactBase64, 'base64');
    if (decodedBytes.byteLength > MCP_APP_MAX_RESOURCE_BYTES) {
      throw new McpAppResourceValidationError(
        'PAYLOAD_TOO_LARGE',
        `MCP App HTML payload exceeds maximum size of ${MCP_APP_MAX_RESOURCE_BYTES} bytes`,
        413,
      );
    }
    let html: string;
    try {
      html = new TextDecoder('utf-8', { fatal: true }).decode(decodedBytes);
    } catch {
      throw new McpAppResourceValidationError(
        'BINARY_NOT_ALLOWED',
        'MCP App resource blob is not valid UTF-8 text',
        415,
      );
    }
    if (html.includes('\0')) {
      throw new McpAppResourceValidationError(
        'BINARY_NOT_ALLOWED',
        'MCP App resource blob contains binary NUL bytes',
        415,
      );
    }
    return {
      uri: item.uri,
      mimeType: normalizedMime,
      html,
      byteLength: decodedBytes.byteLength,
    };
  }

  throw new McpAppResourceValidationError(
    'EMPTY_RESOURCE',
    'MCP App resource content item must provide UTF-8 text',
    502,
  );
}
