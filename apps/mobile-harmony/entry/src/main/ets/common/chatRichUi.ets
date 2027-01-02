import {
  XopcChatPreviewSurface,
  XopcChatRow,
  XopcMcpAppSurface,
  XopcProductDelivery,
} from '../model/chat';
import { chatA2uiSurfaces, isChatA2uiDelivery, normalizeA2uiDisplayMode } from './chatA2ui';

export const CHAT_PREVIEW_MIN_HEIGHT: number = 240;
export const CHAT_PREVIEW_MAX_HEIGHT: number = 720;
export const CHAT_PREVIEW_DEFAULT_HEIGHT: number = 480;

export const MCP_APP_MIN_HEIGHT: number = 200;
export const MCP_APP_MAX_HEIGHT: number = 960;
export const MCP_APP_DEFAULT_HEIGHT: number = 440;
export const MCP_APPS_PROTOCOL_VERSION: string = '2026-01-26';

export const MCP_APP_ERROR_APPROVAL_REQUIRED: number = -32001;
export const MCP_APP_JSON_RPC_INVALID_PARAMS: number = -32602;
export const MCP_APP_JSON_RPC_METHOD_NOT_FOUND: number = -32601;
export const MCP_APP_JSON_RPC_INTERNAL_ERROR: number = -32603;

export const MCP_APP_MAX_CONTEXT_TEXT_CHARS: number = 4000;

const CHAT_PREVIEW_SOURCE_HASH_PATTERN: RegExp = /^[a-f0-9]{64}$/;

export interface XopcMcpAppRpcMessage {
  id?: string | number;
  method: string;
  params?: Object;
}

export interface XopcMcpAppModelContextParams {
  summaryText: string;
  widgetState?: Object;
}

export interface XopcMcpAppFollowUpParams {
  text: string;
  widgetState?: Object;
}

export interface XopcMcpAppErrorPayload {
  code?: string;
  error?: string;
  serverName?: string;
  toolName?: string;
  destructiveHint?: boolean;
}

interface RawRpcEnvelope {
  jsonrpc?: Object;
  id?: Object;
  method?: Object;
  params?: Object;
}

interface RawContextParams {
  summaryText?: Object;
  text?: Object;
  content?: Object;
  widgetState?: Object;
  structuredContent?: Object;
}

interface RawContentItem {
  type?: Object;
  text?: Object;
}

interface RawErrorPayload {
  code?: Object;
  error?: Object;
  serverName?: Object;
  toolName?: Object;
  destructiveHint?: Object;
}

export function isRichUiPresentationKind(kind?: string): boolean {
  return kind === 'a2ui_surface'
    || kind === 'mcp_app'
    || kind === 'inline_preview'
    || kind === 'inline_chat_preview';
}

export function clampChatPreviewHeight(height?: number): number {
  if (height === undefined || !Number.isFinite(height)) return CHAT_PREVIEW_DEFAULT_HEIGHT;
  return Math.min(CHAT_PREVIEW_MAX_HEIGHT, Math.max(CHAT_PREVIEW_MIN_HEIGHT, Math.round(height)));
}

export function clampMcpAppHeight(height?: number): number {
  if (height === undefined || !Number.isFinite(height)) return MCP_APP_DEFAULT_HEIGHT;
  return Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, Math.round(height)));
}

export function isChatPreviewDelivery(delivery: XopcProductDelivery): boolean {
  const presentation = delivery.presentation;
  if (!presentation) return false;
  if (presentation.kind !== 'inline_preview' && presentation.kind !== 'inline_chat_preview') return false;
  const id = (presentation.reference?.id ?? delivery.primary?.id ?? '').trim();
  const sourceHash = (presentation.sourceHash ?? '').trim();
  return id.length > 0 && CHAT_PREVIEW_SOURCE_HASH_PATTERN.test(sourceHash);
}

export function chatPreviewDeliveries(deliveries: XopcProductDelivery[] | undefined): XopcProductDelivery[] {
  return (deliveries ?? []).filter((delivery: XopcProductDelivery): boolean => isChatPreviewDelivery(delivery));
}

export function chatPreviewSurfaces(row: XopcChatRow): XopcChatPreviewSurface[] {
  const previews = new Map<string, XopcChatPreviewSurface>();
  for (const delivery of chatPreviewDeliveries(row.deliveries)) {
    const presentation = delivery.presentation;
    if (!presentation) continue;
    const id = (presentation.reference?.id ?? delivery.primary?.id ?? '').trim();
    const sourceHash = (presentation.sourceHash ?? '').trim();
    if (!id || !sourceHash) continue;
    const title = (presentation.reference?.title ?? presentation.title ?? delivery.primary?.title ?? '').trim();
    const key = id + ':' + sourceHash;
    previews.set(key, {
      id,
      title,
      sourceHash,
      preferredHeight: clampChatPreviewHeight(presentation.preferredHeight),
    });
  }
  return Array.from(previews.values());
}

export function isMcpAppDelivery(delivery: XopcProductDelivery): boolean {
  const presentation = delivery.presentation;
  if (!presentation || presentation.kind !== 'mcp_app') return false;
  const surfaceId = (presentation.surfaceId ?? '').trim();
  const resourceUri = (presentation.resourceUri ?? '').trim();
  return surfaceId.length > 0 && resourceUri.startsWith('ui://');
}

export function mcpAppDeliveries(deliveries: XopcProductDelivery[] | undefined): XopcProductDelivery[] {
  return (deliveries ?? []).filter((delivery: XopcProductDelivery): boolean => isMcpAppDelivery(delivery));
}

export function chatMcpAppSurfaces(row: XopcChatRow): XopcMcpAppSurface[] {
  const apps = new Map<string, XopcMcpAppSurface>();
  for (const delivery of mcpAppDeliveries(row.deliveries)) {
    const presentation = delivery.presentation;
    if (!presentation) continue;
    const surfaceId = (presentation.surfaceId ?? '').trim();
    const resourceUri = (presentation.resourceUri ?? '').trim();
    if (!surfaceId || !resourceUri.startsWith('ui://')) continue;
    const title = (presentation.title ?? '').trim();
    apps.set(surfaceId, {
      surfaceId,
      serverName: (presentation.serverName ?? 'mcp').trim() || 'mcp',
      toolName: (presentation.toolName ?? 'view').trim() || 'view',
      resourceUri,
      title,
      preferredDisplayMode: normalizeA2uiDisplayMode(presentation.preferredDisplayMode),
      preferredHeight: clampMcpAppHeight(presentation.preferredHeight),
      status: presentation.status || 'active',
      fallbackMarkdown: (presentation.fallbackMarkdown ?? '').trim() || title,
    });
  }
  return Array.from(apps.values());
}

export function hasRichUiContent(row: XopcChatRow): boolean {
  return chatA2uiSurfaces(row).length > 0
    || chatPreviewSurfaces(row).length > 0
    || chatMcpAppSurfaces(row).length > 0;
}

export function richUiDeliveries(deliveries: XopcProductDelivery[] | undefined): XopcProductDelivery[] {
  return (deliveries ?? []).filter((delivery: XopcProductDelivery): boolean =>
    isChatA2uiDelivery(delivery) || isChatPreviewDelivery(delivery) || isMcpAppDelivery(delivery));
}

function escapeClosingTag(value: string, tag: string): string {
  return value.replace(new RegExp('</' + tag, 'gi'), '<\\/' + tag);
}

export function buildHostThemeVariables(dark: boolean): Record<string, string> {
  if (dark) {
    return {
      '--color-surface-panel': '#1B1F27',
      '--color-surface-base': '#14171C',
      '--color-fg': '#F3F4F6',
      '--color-fg-muted': '#94A3B8',
      '--color-edge': '#2B3240',
      '--color-accent': '#4F7BFF',
      '--color-background-primary': '#1B1F27',
      '--color-background-secondary': '#14171C',
      '--color-text-primary': '#F3F4F6',
      '--color-text-secondary': '#94A3B8',
      '--color-border-primary': '#2B3240',
      '--color-accent-primary': '#4F7BFF',
      '--font-sans': 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      '--font-mono': 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      '--border-radius-md': '0.5rem',
    };
  }
  return {
    '--color-surface-panel': '#FFFFFF',
    '--color-surface-base': '#F2F4F7',
    '--color-fg': '#111827',
    '--color-fg-muted': '#475569',
    '--color-edge': '#DCE2EC',
    '--color-accent': '#2F5EF6',
    '--color-background-primary': '#FFFFFF',
    '--color-background-secondary': '#F2F4F7',
    '--color-text-primary': '#111827',
    '--color-text-secondary': '#475569',
    '--color-border-primary': '#DCE2EC',
    '--color-accent-primary': '#2F5EF6',
    '--font-sans': 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    '--border-radius-md': '0.5rem',
  };
}

function buildHostThemeStyleCss(dark: boolean): string {
  const mode = dark ? 'dark' : 'light';
  const vars = buildHostThemeVariables(dark);
  const entries: string[] = [];
  const keys = Object.keys(vars);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    entries.push(key + ':' + vars[key]);
  }
  const bg = dark ? '#1B1F27' : '#FFFFFF';
  const fg = dark ? '#F3F4F6' : '#111827';
  return ':root{color-scheme:' + mode + ';' + entries.join(';') + '}'
    + 'html{max-width:100%;overflow-x:auto}'
    + 'html,body{margin:0;min-height:100%;background:var(--color-surface-panel,' + bg
    + ');color:var(--color-fg,' + fg
    + ');font-family:var(--font-sans,ui-sans-serif,system-ui,-apple-system,sans-serif)}*{box-sizing:border-box}';
}

export function buildChatPreviewDocumentHtml(
  markup: string,
  styles: string,
  script: string,
  dark: boolean,
): string {
  const mode = dark ? 'dark' : 'light';
  const runtime = '(() => {'
    + 'const send = (payload) => {'
    + '  try {'
    + '    if (window.XopcChatPreviewBridge && typeof window.XopcChatPreviewBridge.postMessage === "function") {'
    + '      window.XopcChatPreviewBridge.postMessage(JSON.stringify(payload));'
    + '    }'
    + '  } catch (_) {}'
    + '};'
    + 'const resize = () => {'
    + '  const h = Math.max(120, Math.min(2000, Math.ceil(document.documentElement.getBoundingClientRect().height)));'
    + '  send({ type: "resize", height: h });'
    + '};'
    + 'addEventListener("DOMContentLoaded", () => {'
    + '  resize();'
    + '  if (typeof ResizeObserver === "function") { new ResizeObserver(resize).observe(document.documentElement); }'
    + '  setTimeout(() => { resize(); send({ type: "ready" }); }, 100);'
    + '});'
    + '})();';
  return '<!doctype html>'
    + '<html data-theme="' + mode + '"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">'
    + '<style>' + buildHostThemeStyleCss(dark) + escapeClosingTag(styles, 'style') + '</style>'
    + '</head><body>' + markup
    + '<script>' + escapeClosingTag(runtime, 'script') + '</script>'
    + '<script>' + escapeClosingTag(script, 'script') + '</script>'
    + '</body></html>';
}

export function isInitialDataHtmlUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith('data:text/html');
}

export function isSandboxedWebUrlAllowed(url: string, allowInitialDataLoad: boolean): boolean {
  const trimmed = url.trim();
  if (trimmed === 'about:blank') return true;
  if (allowInitialDataLoad && isInitialDataHtmlUrl(trimmed)) return true;
  return false;
}

export function isSafeHttpsUrl(raw?: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\r\n\u0000-\u001f]/.test(trimmed)) return false;
  return /^https:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed);
}

export function buildMcpAppBootstrapScript(): string {
  return '(() => {'
    + 'if (window.__xopcMcpBridgeInstalled) return;'
    + 'window.__xopcMcpBridgeInstalled = true;'
    + 'const origPostMessage = window.postMessage.bind(window);'
    + 'const relay = (msg) => {'
    + '  if (msg && typeof msg === "object" && msg.jsonrpc === "2.0" && typeof msg.method === "string") {'
    + '    try {'
    + '      if (window.XopcMcpAppBridge && typeof window.XopcMcpAppBridge.postMessage === "function") {'
    + '        window.XopcMcpAppBridge.postMessage(JSON.stringify(msg));'
    + '        return true;'
    + '      }'
    + '    } catch (_) {}'
    + '  }'
    + '  return false;'
    + '};'
    + 'window.postMessage = function(msg, targetOrigin, transfer) {'
    + '  if (relay(msg)) return;'
    + '  return transfer !== undefined ? origPostMessage(msg, targetOrigin || "*", transfer) : origPostMessage(msg, targetOrigin || "*");'
    + '};'
    + 'window.__xopcMcpAppDispatch = function(rawJson) {'
    + '  try {'
    + '    const payload = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;'
    + '    window.dispatchEvent(new MessageEvent("message", { data: payload, origin: window.origin || "null", source: window }));'
    + '  } catch (_) {}'
    + '};'
    + '})();';
}

export function buildMcpAppDispatchJs(payload: Object): string {
  const encoded = JSON.stringify(JSON.stringify(payload))
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return 'window.__xopcMcpAppDispatch && window.__xopcMcpAppDispatch(' + encoded + ')';
}

export function normalizeMcpAppDisplayMode(raw?: string): string {
  if (raw === 'inline' || raw === 'sidepane' || raw === 'modal') return raw;
  if (raw === 'fullscreen') return 'modal';
  if (raw === 'pip') return 'sidepane';
  return '';
}

export function buildMcpAppDocumentHtml(rawHtml: string, dark: boolean): string {
  const styleTag = '<style>' + buildHostThemeStyleCss(dark) + '</style>';
  const scriptTag = '<script>' + escapeClosingTag(buildMcpAppBootstrapScript(), 'script') + '</script>';
  const injection = styleTag + scriptTag;
  const cspMetaMatch = /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/i.exec(rawHtml);
  if (cspMetaMatch) {
    const insertAt = cspMetaMatch.index + cspMetaMatch[0].length;
    return rawHtml.slice(0, insertAt) + injection + rawHtml.slice(insertAt);
  }
  const headOpenMatch = /<head(?:\s[^>]*)?>/i.exec(rawHtml);
  if (headOpenMatch) {
    const insertAt = headOpenMatch.index + headOpenMatch[0].length;
    return rawHtml.slice(0, insertAt) + injection + rawHtml.slice(insertAt);
  }
  const headCloseIdx = rawHtml.search(/<\/head>/i);
  if (headCloseIdx >= 0) {
    return rawHtml.slice(0, headCloseIdx) + injection + rawHtml.slice(headCloseIdx);
  }
  return injection + rawHtml;
}

export function parseMcpAppRpcMessage(rawJson: string): XopcMcpAppRpcMessage | undefined {
  try {
    const parsed = JSON.parse(rawJson) as RawRpcEnvelope;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if (parsed.jsonrpc !== '2.0') return undefined;
    if (typeof parsed.method !== 'string' || parsed.method.length === 0) return undefined;
    const msg: XopcMcpAppRpcMessage = { method: parsed.method };
    if (parsed.id !== undefined) {
      if (typeof parsed.id === 'string' || (typeof parsed.id === 'number' && Number.isFinite(parsed.id))) {
        msg.id = parsed.id;
      } else {
        return undefined;
      }
    }
    if (parsed.params !== undefined) msg.params = parsed.params;
    return msg;
  } catch (_) {
    return undefined;
  }
}

function extractTextFromMcpContent(content?: Object): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (let i = 0; i < content.length; i++) {
      const item = content[i] as RawContentItem;
      if (item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') {
        const trimmed = item.text.trim();
        if (trimmed) parts.push(trimmed);
      }
    }
    return parts.join('\n');
  }
  if (content && typeof content === 'object') {
    const item = content as RawContentItem;
    if (item.type === 'text' && typeof item.text === 'string') return item.text.trim();
  }
  return '';
}

export function extractMcpModelContextParams(params?: Object): XopcMcpAppModelContextParams | undefined {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const raw = params as RawContextParams;
  const widgetState = raw.widgetState && typeof raw.widgetState === 'object' && !Array.isArray(raw.widgetState)
    ? raw.widgetState
    : raw.structuredContent && typeof raw.structuredContent === 'object' && !Array.isArray(raw.structuredContent)
      ? raw.structuredContent
      : undefined;
  let directText = '';
  if (typeof raw.summaryText === 'string' && raw.summaryText.trim().length > 0) {
    directText = raw.summaryText.trim();
  } else if (typeof raw.text === 'string' && raw.text.trim().length > 0) {
    directText = raw.text.trim();
  } else {
    directText = extractTextFromMcpContent(raw.content);
  }
  if (directText.length > 0) {
    const clipped = directText.slice(0, MCP_APP_MAX_CONTEXT_TEXT_CHARS).trim();
    if (!clipped) return undefined;
    const result: XopcMcpAppModelContextParams = { summaryText: clipped };
    if (widgetState) result.widgetState = widgetState;
    return result;
  }
  if (widgetState) {
    const fallbackText = JSON.stringify(widgetState).slice(0, MCP_APP_MAX_CONTEXT_TEXT_CHARS).trim();
    if (!fallbackText) return undefined;
    return {
      summaryText: fallbackText,
      widgetState,
    };
  }
  return undefined;
}

export function extractMcpFollowUpMessageParams(params?: Object): XopcMcpAppFollowUpParams | undefined {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const raw = params as RawContextParams;
  let text = '';
  if (typeof raw.text === 'string' && raw.text.trim().length > 0) {
    text = raw.text.trim();
  } else {
    text = extractTextFromMcpContent(raw.content);
  }
  const clipped = text.slice(0, MCP_APP_MAX_CONTEXT_TEXT_CHARS).trim();
  if (!clipped) return undefined;
  const result: XopcMcpAppFollowUpParams = { text: clipped };
  if (raw.widgetState && typeof raw.widgetState === 'object' && !Array.isArray(raw.widgetState)) {
    result.widgetState = raw.widgetState;
  }
  return result;
}

export function parseMcpAppErrorBody(rawBody?: string): XopcMcpAppErrorPayload {
  if (!rawBody || !rawBody.trim()) return {};
  try {
    const parsed = JSON.parse(rawBody) as RawErrorPayload;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: XopcMcpAppErrorPayload = {};
    if (typeof parsed.code === 'string') out.code = parsed.code;
    if (typeof parsed.error === 'string') out.error = parsed.error;
    if (typeof parsed.serverName === 'string') out.serverName = parsed.serverName;
    if (typeof parsed.toolName === 'string') out.toolName = parsed.toolName;
    if (typeof parsed.destructiveHint === 'boolean') out.destructiveHint = parsed.destructiveHint;
    return out;
  } catch (_) {
    return {};
  }
}
