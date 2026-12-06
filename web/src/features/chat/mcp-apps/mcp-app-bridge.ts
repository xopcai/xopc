import {
  HostEffectSpecSchema,
  type HostEffectSpec,
  type UiSurfaceDisplayMode,
} from '@xopcai/gateway-contract';

import { dispatchHostEffect } from '@/features/chat/ui-surface/host-effects';

export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26' as const;
export const MCP_APP_MIN_HEIGHT = 200;
export const MCP_APP_MAX_HEIGHT = 960;

export const MCP_APP_ERROR_APPROVAL_REQUIRED = -32001;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INTERNAL_ERROR = -32603;

export type McpAppHostTheme = 'light' | 'dark';

export interface McpAppHostContext {
  theme: McpAppHostTheme;
  locale: string;
  displayMode: UiSurfaceDisplayMode;
  availableDisplayModes?: readonly UiSurfaceDisplayMode[];
  styles?: {
    variables: Record<string, string>;
  };
}

export interface McpAppToolCallResultPayload {
  content?: unknown[];
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
  isError?: boolean;
}

export type McpAppToolCallOutcome =
  | {
      ok: true;
      result: McpAppToolCallResultPayload;
    }
  | {
      ok: false;
      error: string;
      code?: string;
      status?: number;
      requestId?: string;
      effect?: HostEffectSpec;
    };

export interface McpAppContextSyncOutcome {
  ok?: boolean;
  effect?: HostEffectSpec;
  effects?: readonly HostEffectSpec[];
}

export interface McpAppBridgeOptions {
  iframe: HTMLIFrameElement;
  surfaceId: string;
  title?: string;
  conversationId?: string;
  hostContext: McpAppHostContext;
  initialToolInput?: Record<string, unknown>;
  initialToolResult?: Record<string, unknown>;
  onInitialize?: () => void;
  onReady?: () => void;
  onResize?: (height: number) => void;
  onDisplayModeChange?: (mode: UiSurfaceDisplayMode) => void;
  onCallTool?: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<McpAppToolCallOutcome>;
  onUpdateModelContext?: (
    summaryText: string,
    widgetState?: Record<string, unknown>,
  ) => Promise<McpAppContextSyncOutcome | void>;
  onFollowUpMessage?: (
    text: string,
    widgetState?: Record<string, unknown>,
  ) => Promise<McpAppContextSyncOutcome | void>;
  onHostEffect?: (effect: HostEffectSpec) => void;
  openWindow?: (url: string, target: string, features: string) => unknown;
}

export interface McpAppBridgeHandle {
  sendToolInput: (args: Record<string, unknown>) => void;
  sendToolResult: (result: Record<string, unknown>) => void;
  sendHostContextChanged: (context: Partial<McpAppHostContext>) => void;
  detach: () => void;
}

type JsonRpcId = string | number;

interface IncomingJsonRpcMessage {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

const DEFAULT_LIGHT_THEME_TOKENS: Record<string, string> = {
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

const DEFAULT_DARK_THEME_TOKENS: Record<string, string> = {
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

const XOPC_TO_MCP_TOKEN_MAP: ReadonlyArray<readonly [xopcVar: string, mcpVar: string]> = [
  ['--color-surface-panel', '--color-background-primary'],
  ['--color-surface-base', '--color-background-secondary'],
  ['--color-fg', '--color-text-primary'],
  ['--color-fg-muted', '--color-text-secondary'],
  ['--color-edge', '--color-border-primary'],
  ['--color-accent', '--color-accent-primary'],
  ['--font-sans', '--font-sans'],
  ['--font-mono', '--font-mono'],
  ['--radius-md', '--border-radius-md'],
];

const AVAILABLE_DISPLAY_MODES: readonly UiSurfaceDisplayMode[] = ['inline', 'sidepane', 'modal'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function parseIncomingMessage(raw: unknown): IncomingJsonRpcMessage | null {
  if (!isRecord(raw)) return null;
  if (raw.jsonrpc !== '2.0') return null;
  if (typeof raw.method !== 'string' || raw.method.length === 0) return null;
  const hasId = 'id' in raw && raw.id !== undefined;
  if (hasId && !isJsonRpcId(raw.id)) return null;
  return {
    jsonrpc: '2.0',
    ...(hasId ? { id: raw.id as JsonRpcId } : {}),
    method: raw.method,
    params: raw.params,
  };
}

export function clampMcpAppHeight(height: number): number {
  return Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, Math.round(height)));
}

export function normalizeMcpAppDisplayMode(raw: unknown): UiSurfaceDisplayMode | null {
  if (raw === 'inline' || raw === 'sidepane' || raw === 'modal') {
    return raw;
  }
  if (raw === 'fullscreen') {
    return 'modal';
  }
  if (raw === 'pip') {
    return 'sidepane';
  }
  return null;
}

export function isSafeMcpAppExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function readHostThemeTokens(theme: McpAppHostTheme): Record<string, string> {
  const defaults = theme === 'dark' ? DEFAULT_DARK_THEME_TOKENS : DEFAULT_LIGHT_THEME_TOKENS;
  const tokens: Record<string, string> = { ...defaults };

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return tokens;
  }

  try {
    const computed = window.getComputedStyle(document.documentElement);
    for (const [xopcVar, mcpVar] of XOPC_TO_MCP_TOKEN_MAP) {
      const value = computed.getPropertyValue(xopcVar).trim();
      if (value) {
        tokens[mcpVar] = value;
      }
    }
  } catch {
    // Fallback defaults remain active when computed styles are unavailable.
  }

  return tokens;
}

function extractTextFromContentField(content: unknown): string | null {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    return trimmed || null;
  }
  if (isRecord(content) && content.type === 'text' && typeof content.text === 'string') {
    const trimmed = content.text.trim();
    return trimmed || null;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
        const trimmed = item.text.trim();
        if (trimmed) parts.push(trimmed);
      }
    }
    if (parts.length > 0) {
      return parts.join('\n');
    }
  }
  return null;
}

function extractModelContextParams(
  params: unknown,
): { summaryText: string; widgetState?: Record<string, unknown> } | null {
  if (!isRecord(params)) return null;

  const widgetState = isRecord(params.widgetState)
    ? params.widgetState
    : isRecord(params.structuredContent)
      ? params.structuredContent
      : undefined;

  const directText =
    typeof params.summaryText === 'string' && params.summaryText.trim()
      ? params.summaryText.trim()
      : typeof params.text === 'string' && params.text.trim()
        ? params.text.trim()
        : extractTextFromContentField(params.content);

  if (directText) {
    return { summaryText: directText, ...(widgetState ? { widgetState } : {}) };
  }

  if (widgetState) {
    return {
      summaryText: JSON.stringify(widgetState).slice(0, 4_000),
      widgetState,
    };
  }

  return null;
}

function extractFollowUpMessageParams(
  params: unknown,
): { text: string; widgetState?: Record<string, unknown> } | null {
  if (!isRecord(params)) return null;

  const text =
    typeof params.text === 'string' && params.text.trim()
      ? params.text.trim()
      : extractTextFromContentField(params.content);

  if (!text) return null;

  const widgetState = isRecord(params.widgetState) ? params.widgetState : undefined;
  return { text, ...(widgetState ? { widgetState } : {}) };
}

function extractApprovalErrorFromThrown(err: unknown): {
  isApprovalRequired: boolean;
  message: string;
  requestId?: string;
  effect?: HostEffectSpec;
} {
  if (isRecord(err)) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    const body = isRecord(err.body) ? err.body : undefined;
    const code = typeof body?.code === 'string' ? body.code : typeof err.code === 'string' ? err.code : undefined;
    const isApprovalRequired = status === 403 && code === 'APPROVAL_REQUIRED';
    const requestId = typeof body?.requestId === 'string' ? body.requestId : undefined;
    const parsedEffect = body?.effect !== undefined ? HostEffectSpecSchema.safeParse(body.effect) : null;
    const effect = parsedEffect?.success ? parsedEffect.data : undefined;
    const message =
      err instanceof Error
        ? err.message
        : typeof body?.error === 'string'
          ? body.error
          : 'Tool execution failed';
    return { isApprovalRequired, message, requestId, effect };
  }
  return {
    isApprovalRequired: false,
    message: err instanceof Error ? err.message : String(err),
  };
}

/**
 * Attaches a JSON-RPC 2.0 MCP Apps (SEP-1865) host bridge to a sandboxed iframe.
 * Strictly pins inbound messages to `event.source === iframe.contentWindow`.
 */
export function attachMcpAppBridge(options: McpAppBridgeOptions): McpAppBridgeHandle {
  const { iframe, surfaceId, title, conversationId } = options;
  let detached = false;

  const currentContext: McpAppHostContext = {
    theme: options.hostContext.theme,
    locale: options.hostContext.locale,
    displayMode: options.hostContext.displayMode,
    availableDisplayModes: options.hostContext.availableDisplayModes ?? AVAILABLE_DISPLAY_MODES,
    styles: {
      variables:
        options.hostContext.styles?.variables ?? readHostThemeTokens(options.hostContext.theme),
    },
  };

  const emitHostEffect = (effect: HostEffectSpec): void => {
    if (options.onHostEffect) {
      options.onHostEffect(effect);
      return;
    }
    dispatchHostEffect(effect, {
      conversationId,
      defaultSurfaceKind: 'mcp_app',
      defaultTitle: title,
    });
  };

  const emitOutcomeEffects = (outcome: McpAppContextSyncOutcome | void): void => {
    if (!outcome) return;
    if (Array.isArray(outcome.effects)) {
      for (const effect of outcome.effects) {
        emitHostEffect(effect);
      }
    }
    if (outcome.effect) {
      emitHostEffect(outcome.effect);
    }
  };

  const postToFrame = (payload: Record<string, unknown>): void => {
    if (detached) return;
    const targetWindow = iframe.contentWindow;
    if (!targetWindow) return;
    // Sandboxed srcDoc iframes without `allow-same-origin` have an opaque 'null' origin;
    // '*' is required for outbound delivery while inbound traffic is strictly pinned by event.source.
    targetWindow.postMessage(payload, '*');
  };

  const sendResult = (id: JsonRpcId, result: Record<string, unknown>): void => {
    postToFrame({ jsonrpc: '2.0', id, result });
  };

  const sendError = (
    id: JsonRpcId,
    code: number,
    message: string,
    data?: Record<string, unknown>,
  ): void => {
    postToFrame({
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message,
        ...(data ? { data } : {}),
      },
    });
  };

  const sendNotification = (method: string, params: Record<string, unknown>): void => {
    postToFrame({ jsonrpc: '2.0', method, params });
  };

  const sendToolInput = (args: Record<string, unknown>): void => {
    sendNotification('ui/notifications/tool-input', { arguments: args });
  };

  const sendToolResult = (result: Record<string, unknown>): void => {
    sendNotification('ui/notifications/tool-result', result);
  };

  const sendHostContextChanged = (partial: Partial<McpAppHostContext>): void => {
    const nextTheme = partial.theme ?? currentContext.theme;
    if (partial.theme !== undefined) currentContext.theme = partial.theme;
    if (partial.locale !== undefined) currentContext.locale = partial.locale;
    if (partial.displayMode !== undefined) currentContext.displayMode = partial.displayMode;
    if (partial.availableDisplayModes !== undefined) {
      currentContext.availableDisplayModes = partial.availableDisplayModes;
    }
    if (partial.styles !== undefined) {
      currentContext.styles = partial.styles;
    } else if (partial.theme !== undefined) {
      currentContext.styles = { variables: readHostThemeTokens(nextTheme) };
    }

    const delta: Record<string, unknown> = {};
    if (partial.theme !== undefined) {
      delta.theme = currentContext.theme;
      delta.styles = currentContext.styles;
    }
    if (partial.locale !== undefined) delta.locale = currentContext.locale;
    if (partial.displayMode !== undefined) delta.displayMode = currentContext.displayMode;
    if (partial.availableDisplayModes !== undefined) {
      delta.availableDisplayModes = currentContext.availableDisplayModes;
    }
    if (partial.styles !== undefined) delta.styles = currentContext.styles;

    if (Object.keys(delta).length > 0) {
      sendNotification('ui/notifications/host-context-changed', delta);
    }
  };

  const handleMessage = (event: MessageEvent): void => {
    if (detached) return;
    if (!iframe.contentWindow || event.source !== iframe.contentWindow) return;
    // Sandboxed srcDoc iframes without allow-same-origin always emit opaque origin `'null'`.
    // Synthetic MessageEvent instances in jsdom default `origin` to `''`.
    if (event.origin !== 'null' && event.origin !== '') return;

    const msg = parseIncomingMessage(event.data);
    if (!msg) return;

    const { id, method, params } = msg;

    switch (method) {
      case 'ui/initialize': {
        if (id !== undefined) {
          sendResult(id, {
            protocolVersion: MCP_APPS_PROTOCOL_VERSION,
            hostInfo: { name: 'xopc', version: '1.0.0' },
            hostCapabilities: {
              serverTools: {},
              openLinks: {},
              updateModelContext: { text: {} },
              message: { text: {} },
            },
            hostContext: {
              theme: currentContext.theme,
              locale: currentContext.locale,
              displayMode: currentContext.displayMode,
              availableDisplayModes: currentContext.availableDisplayModes ?? AVAILABLE_DISPLAY_MODES,
              styles: {
                variables:
                  currentContext.styles?.variables ?? readHostThemeTokens(currentContext.theme),
              },
            },
          });
        }
        options.onInitialize?.();
        if (options.initialToolInput !== undefined) {
          sendToolInput(options.initialToolInput);
        }
        if (options.initialToolResult !== undefined) {
          sendToolResult(options.initialToolResult);
        }
        return;
      }

      case 'ui/notifications/initialized': {
        options.onReady?.();
        return;
      }

      case 'ui/size-changed':
      case 'ui/notifications/size-changed': {
        const rawHeight = isRecord(params) ? params.height : undefined;
        if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Invalid height');
          }
          return;
        }
        const height = clampMcpAppHeight(rawHeight);
        options.onResize?.(height);
        if (id !== undefined) {
          sendResult(id, { height });
        }
        return;
      }

      case 'ui/request-display-mode': {
        const rawMode = isRecord(params) ? params.mode : undefined;
        const normalized = normalizeMcpAppDisplayMode(rawMode);
        if (!normalized) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Unsupported display mode');
          }
          return;
        }
        currentContext.displayMode = normalized;
        emitHostEffect({
          kind: 'set_display_mode',
          surfaceId,
          mode: normalized,
          ...(title ? { title } : {}),
          surfaceKind: 'mcp_app',
        });
        options.onDisplayModeChange?.(normalized);
        if (id !== undefined) {
          sendResult(id, { mode: normalized });
        }
        return;
      }

      case 'tools/call': {
        const toolName = isRecord(params) && typeof params.name === 'string' ? params.name.trim() : '';
        const toolArgs = isRecord(params) && isRecord(params.arguments) ? params.arguments : {};
        if (!toolName) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Missing tool name');
          }
          return;
        }
        if (!options.onCallTool) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_METHOD_NOT_FOUND, 'tools/call is not enabled');
          }
          return;
        }

        void (async () => {
          try {
            const outcome = await options.onCallTool!(toolName, toolArgs);
            if (detached) return;
            if (outcome.ok) {
              if (id !== undefined) {
                sendResult(id, outcome.result as Record<string, unknown>);
              }
              return;
            }
            if (
              outcome.code === 'APPROVAL_REQUIRED' ||
              (outcome.status === 403 && outcome.code === 'APPROVAL_REQUIRED')
            ) {
              emitHostEffect(
                outcome.effect ?? {
                  kind: 'open_permission_review',
                  ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
                },
              );
              if (id !== undefined) {
                sendError(id, MCP_APP_ERROR_APPROVAL_REQUIRED, 'Approval required', {
                  code: 'APPROVAL_REQUIRED',
                  reason: outcome.error,
                });
              }
              return;
            }
            if (id !== undefined) {
              sendError(id, JSON_RPC_INTERNAL_ERROR, outcome.error || 'Tool call failed', {
                ...(outcome.code ? { code: outcome.code } : {}),
              });
            }
          } catch (err) {
            if (detached) return;
            const parsed = extractApprovalErrorFromThrown(err);
            if (parsed.isApprovalRequired) {
              emitHostEffect(
                parsed.effect ?? {
                  kind: 'open_permission_review',
                  ...(parsed.requestId ? { requestId: parsed.requestId } : {}),
                },
              );
              if (id !== undefined) {
                sendError(id, MCP_APP_ERROR_APPROVAL_REQUIRED, 'Approval required', {
                  code: 'APPROVAL_REQUIRED',
                  reason: parsed.message,
                });
              }
              return;
            }
            if (id !== undefined) {
              sendError(id, JSON_RPC_INTERNAL_ERROR, parsed.message);
            }
          }
        })();
        return;
      }

      case 'ui/update-model-context': {
        const extracted = extractModelContextParams(params);
        if (!extracted) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Invalid model context payload');
          }
          return;
        }

        void (async () => {
          try {
            const outcome = await options.onUpdateModelContext?.(
              extracted.summaryText,
              extracted.widgetState,
            );
            if (detached) return;
            emitOutcomeEffects(outcome);
            if (id !== undefined) {
              sendResult(id, {});
            }
          } catch (err) {
            if (detached) return;
            if (id !== undefined) {
              sendError(
                id,
                JSON_RPC_INTERNAL_ERROR,
                err instanceof Error ? err.message : String(err),
              );
            }
          }
        })();
        return;
      }

      case 'ui/message': {
        const extracted = extractFollowUpMessageParams(params);
        if (!extracted) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Invalid message payload');
          }
          return;
        }

        void (async () => {
          try {
            const outcome = await options.onFollowUpMessage?.(
              extracted.text,
              extracted.widgetState,
            );
            if (detached) return;
            emitOutcomeEffects(outcome);
            if (id !== undefined) {
              sendResult(id, {});
            }
          } catch (err) {
            if (detached) return;
            if (id !== undefined) {
              sendError(
                id,
                JSON_RPC_INTERNAL_ERROR,
                err instanceof Error ? err.message : String(err),
              );
            }
          }
        })();
        return;
      }

      case 'ui/open-link': {
        const rawUrl = isRecord(params) ? params.url : undefined;
        if (!isSafeMcpAppExternalUrl(rawUrl)) {
          if (id !== undefined) {
            sendError(id, JSON_RPC_INVALID_PARAMS, 'Only https: URLs are permitted');
          }
          return;
        }
        const safeUrl = new URL(rawUrl.trim()).toString();
        const opener = options.openWindow ?? ((u, t, f) => window.open(u, t, f));
        opener(safeUrl, '_blank', 'noopener,noreferrer');
        if (id !== undefined) {
          sendResult(id, {});
        }
        return;
      }

      default: {
        if (id !== undefined) {
          sendError(id, JSON_RPC_METHOD_NOT_FOUND, `Unsupported method: ${method}`);
        }
      }
    }
  };

  window.addEventListener('message', handleMessage);

  return {
    sendToolInput,
    sendToolResult,
    sendHostContextChanged,
    detach: () => {
      if (detached) return;
      detached = true;
      window.removeEventListener('message', handleMessage);
    },
  };
}
