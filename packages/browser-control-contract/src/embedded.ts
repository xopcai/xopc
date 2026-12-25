import type { BrowserActionInput, BrowserControlResult } from './index.js';
import type { ManagedBrowserTabSummary, ManagedViewportPreset, RemoteFocusInfo } from './managed-live.js';

export const EMBEDDED_BROWSER_CONTROL_TOOL = 'desktop.embedded_browser.control';
export const DESKTOP_MANAGED_BROWSER_TOOL = 'desktop.managed_browser.control';
export const EMBEDDED_BROWSER_PROTOCOL_VERSION = 1;
export const EMBEDDED_BROWSER_LAUNCH_HEADER = 'x-xopc-desktop-launch-secret';
export const EMBEDDED_BROWSER_LAUNCH_ENV = 'XOPC_DESKTOP_LAUNCH_SECRET';

export const EMBEDDED_BROWSER_PENDING_TTL_MS = 2 * 60_000;
export const EMBEDDED_BROWSER_MAX_RUN_TTL_MS = 15 * 60_000;
export const EMBEDDED_BROWSER_LEASE_HEARTBEAT_MS = 3_000;
export const EMBEDDED_BROWSER_LEASE_TIMEOUT_MS = 10_000;

export type EmbeddedBrowserGrantMode = 'read' | 'act';
export type EmbeddedBrowserGrantStatus = 'pending' | 'active' | 'paused' | 'revoked' | 'expired';

type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * Embedded tab actions exclude server-path uploads, multi-tab management, and
 * unexpanded sequences (expanded step-by-step by EmbeddedTabBrowserRuntime).
 */
export type EmbeddedBrowserInput = DistributedOmit<
  Exclude<
    BrowserActionInput,
    {
      action:
        | 'upload'
        | 'tabs'
        | 'query_dom'
        | 'network'
        | 'set_status'
        | 'live_frame'
        | 'live_input'
        | 'live_focus'
        | 'live_vault_fill'
        | 'live_viewport'
        | 'live_focus_tab';
    }
  >,
  'target' | 'sessionId'
>;

export interface EmbeddedBrowserCommand {
  version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
  grantId: string;
  runId: string;
  conversationId: string;
  epoch: number;
  actionId: string;
  input: EmbeddedBrowserInput;
}

export interface EmbeddedBrowserReply {
  version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
  dispatch: 'notStarted' | 'completed' | 'unknown';
  epoch: number;
  documentGeneration: number;
  result: BrowserControlResult;
}

export interface EmbeddedBrowserGrantPayload {
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  conversationId: string;
  transcriptId: string;
  tabId: string;
  documentGeneration: number;
  origin: string;
  mode: EmbeddedBrowserGrantMode;
  epoch: number;
  issuedAt: number;
  expiresAt: number;
  maxExpiresAt: number;
}

export interface EmbeddedBrowserGrantSignInput {
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  conversationId: string;
  transcriptId: string;
  tabId: string;
  documentGeneration: number;
  origin: string;
  mode: EmbeddedBrowserGrantMode;
  epoch: number;
  issuedAt: number;
  expiresAt: number;
  maxExpiresAt: number;
}

export interface EmbeddedBrowserRevokeSignInput {
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  epoch: number;
  reason: string;
  signedAt: number;
}

export interface EmbeddedBrowserLeaseSignInput {
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  epoch: number;
  signedAt: number;
}

export interface EmbeddedBrowserResumeSignInput {
  conversationId: string;
  waitId: string;
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  signedAt: number;
}

export interface EmbeddedBrowserTakeoverSignInput {
  conversationId: string;
  grantId: string;
  gatewayId: string;
  principalId: string;
  endpointId: string;
  connectionInstanceId: string;
  epoch: number;
  reason: string;
  signedAt: number;
}

export function embeddedBrowserGrantSigningPayload(input: EmbeddedBrowserGrantSignInput): string {
  return [
    'xopc-embedded-browser-grant-v1',
    input.grantId,
    input.gatewayId,
    input.principalId,
    input.endpointId,
    input.connectionInstanceId,
    input.conversationId,
    input.transcriptId,
    input.tabId,
    String(input.documentGeneration),
    input.origin,
    input.mode,
    String(input.epoch),
    String(input.issuedAt),
    String(input.expiresAt),
    String(input.maxExpiresAt),
  ].join('\n');
}

export function embeddedBrowserRevokeSigningPayload(input: EmbeddedBrowserRevokeSignInput): string {
  return [
    'xopc-embedded-browser-revoke-v1',
    input.grantId,
    input.gatewayId,
    input.principalId,
    input.endpointId,
    input.connectionInstanceId,
    String(input.epoch),
    input.reason,
    String(input.signedAt),
  ].join('\n');
}

export function embeddedBrowserLeaseSigningPayload(input: EmbeddedBrowserLeaseSignInput): string {
  return [
    'xopc-embedded-browser-lease-v1',
    input.grantId,
    input.gatewayId,
    input.principalId,
    input.endpointId,
    input.connectionInstanceId,
    String(input.epoch),
    String(input.signedAt),
  ].join('\n');
}

export function embeddedBrowserResumeSigningPayload(input: EmbeddedBrowserResumeSignInput): string {
  return [
    'xopc-embedded-browser-resume-v1',
    input.conversationId,
    input.waitId,
    input.grantId,
    input.gatewayId,
    input.principalId,
    input.endpointId,
    input.connectionInstanceId,
    String(input.signedAt),
  ].join('\n');
}

export function embeddedBrowserTakeoverSigningPayload(input: EmbeddedBrowserTakeoverSignInput): string {
  return [
    'xopc-embedded-browser-takeover-v1',
    input.conversationId,
    input.grantId,
    input.gatewayId,
    input.principalId,
    input.endpointId,
    input.connectionInstanceId,
    String(input.epoch),
    input.reason,
    String(input.signedAt),
  ].join('\n');
}

const text = (maxLength: number) => ({ type: 'string', maxLength });
const id = { type: 'string', minLength: 1, maxLength: 200, pattern: '^[A-Za-z0-9:_-]+$' };
const uuid = { type: 'string', pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' };
const revision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const url = { type: 'string', minLength: 1, maxLength: 4096, pattern: '^https?://[^\\s]+$' };
const expectation = {
  type: 'object',
  additionalProperties: false,
  properties: {
    urlIncludes: text(1024),
    titleIncludes: text(1024),
    textIncludes: text(1024),
    ref: id,
    state: { enum: ['visible', 'hidden'] },
  },
};
const semanticTarget = {
  type: 'object',
  additionalProperties: false,
  required: ['role'],
  properties: {
    role: { type: 'string', minLength: 1, maxLength: 100 },
    name: text(240),
    nameIncludes: text(240),
    testId: text(240),
    scope: {
      type: 'object',
      additionalProperties: false,
      required: ['role', 'name'],
      properties: { role: text(100), name: text(240) },
    },
  },
};
const action = (name: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'object',
  additionalProperties: false,
  required: ['action', ...required],
  properties: { action: { const: name }, ...properties },
});

export const EMBEDDED_BROWSER_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'grantId', 'runId', 'conversationId', 'epoch', 'actionId', 'input'],
  properties: {
    version: { const: EMBEDDED_BROWSER_PROTOCOL_VERSION },
    grantId: id,
    runId: id,
    conversationId: id,
    epoch: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    actionId: uuid,
    input: {
      oneOf: [
        action('observe', { visual: { enum: ['never', 'auto', 'always'] } }),
        action('navigate', { url, expect: expectation }, ['url']),
        action('resolve', { semanticTarget }, ['semanticTarget']),
        action('click', { revision, ref: id, expect: expectation }, ['revision', 'ref']),
        action('fill', { revision, ref: id, value: text(4096), submit: { type: 'boolean' }, expect: expectation }, ['revision', 'ref', 'value']),
        action('select', { revision, ref: id, value: text(4096), expect: expectation }, ['revision', 'ref', 'value']),
        action('check', { revision, ref: id, checked: { type: 'boolean' } }, ['revision', 'ref', 'checked']),
        action('press', { revision, ref: id, key: { type: 'string', minLength: 1, maxLength: 100 }, expect: expectation }, ['revision', 'key']),
        action('scroll', { revision, ref: id, deltaY: { type: 'number', minimum: -10000, maximum: 10000 }, expect: expectation }, ['revision', 'deltaY']),
        action('wait', {
          revision,
          ref: id,
          condition: { enum: ['page_idle', 'text', 'visible', 'hidden'] },
          value: text(1024),
          timeoutMs: { type: 'integer', minimum: 0, maximum: 15_000 },
        }, ['revision', 'condition']),
        action('close'),
      ],
    },
  },
} as const;

export const EMBEDDED_BROWSER_OUTPUT_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'value'],
    properties: {
      type: { const: 'json' },
      value: { type: 'object' },
    },
  },
} as const;

export const EMBEDDED_BROWSER_DESCRIPTOR = {
  name: EMBEDDED_BROWSER_CONTROL_TOOL,
  title: 'Embedded Browser tab control transport',
  description: 'Private native-approved local embedded tab transport. Use browser_use instead.',
  inputSchema: EMBEDDED_BROWSER_INPUT_SCHEMA,
  outputSchema: EMBEDDED_BROWSER_OUTPUT_SCHEMA,
  policyId: 'browser.embedded-tab-scoped',
  sensitivity: 'private',
  effect: 'write',
  confirmation: 'never',
  requiresForeground: false,
  requiredPermissions: ['browser-control'],
  timeoutMs: 30_000,
  maxConcurrency: 1,
  supportsCancellation: true,
  idempotent: false,
  resultKinds: ['json'],
} as const;

/** Allowed actions in read-only grant mode (includes scroll so Agent can read below the fold). */
export const EMBEDDED_BROWSER_READ_ONLY_ACTIONS = new Set<EmbeddedBrowserInput['action']>([
  'observe',
  'resolve',
  'scroll',
  'wait',
  'close',
]);

/** Phase 2 · Site-assisted session handoff contract types. */
export type SiteSessionHandoffStatus =
  | 'idle'
  | 'pending_external_confirm'
  | 'verifying'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'conflict'
  | 'failed';

export interface SiteSessionHandoffProvider {
  id: string;
  label: string;
  origins: string[];
  /** Builds the external-browser confirmation URL bound to the short-lived handoff transaction. */
  startUrlTemplate: string;
  /** Same-origin landing URL on the site that consumes the handoff token and sets first-party session cookies. */
  redeemUrlTemplate: string;
  /** Optional selector/marker in observation used to verify logged-in account on the landing page. */
  accountVerificationMode?: 'callback_claim' | 'page_state';
}

export interface SiteSessionHandoffState {
  transactionId: string;
  providerId: string;
  tabId: string;
  origin: string;
  status: SiteSessionHandoffStatus;
  startedAt: number;
  expiresAt: number;
  accountHint?: string;
  verifiedAccount?: string;
  error?: string;
}

export interface DesktopManagedBrowserPolicy {
  allowedPrivateHosts?: string[];
  navigationOrigin?: string;
  domainPolicy?: {
    mode: 'open' | 'allowlist';
    allowlist: string[];
    denylist: string[];
    protectedPaymentPatterns: boolean;
  };
  maxNodes?: number;
  maxCharacters?: number;
  visualFallback?: boolean;
  actionTimeoutMs?: number;
  environment?: {
    locale?: string;
    timezoneId?: string;
    acceptLanguage?: string;
  };
}

export type DesktopManagedBrowserRequest =
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'createSession';
      sessionId: string;
      conversationId?: string;
      policy?: DesktopManagedBrowserPolicy;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'closeSession';
      sessionId: string;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'action';
      sessionId: string;
      conversationId?: string;
      input: BrowserActionInput;
      policy?: DesktopManagedBrowserPolicy;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'captureFrame';
      sessionId: string;
      /** Also report non-sensitive focused-field metadata for remote takeover IME. */
      includeFocus?: boolean;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'vaultFill';
      sessionId: string;
      sealed: string;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'dispatchInput';
      sessionId: string;
      event: Record<string, unknown>;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'setStatus';
      sessionId: string;
      status: 'running' | 'thinking' | 'needs_user' | 'idle';
      label?: string;
      reason?: string;
      x?: number;
      y?: number;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'setViewportPreset';
      sessionId: string;
      preset: ManagedViewportPreset;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'openPublisherPage';
      sessionId: string;
      publisherId: string;
      url: string;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'closePublisherPage';
      sessionId: string;
      publisherId: string;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'startScreencast';
      sessionId: string;
      streamId: string;
      url: string;
      maxWidth?: number;
      maxHeight?: number;
      quality?: number;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'getCdpEndpoint';
      sessionId: string;
    }
  | {
      version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
      op: 'stopScreencast';
      sessionId: string;
      streamId: string;
    };

export interface DesktopManagedBrowserReply {
  version: typeof EMBEDDED_BROWSER_PROTOCOL_VERSION;
  ok: boolean;
  result?: BrowserControlResult;
  vault?: { filledUsername: boolean; filledPassword: boolean } | { filled: boolean };
  tabs?: ManagedBrowserTabSummary[];
  screencastStarted?: boolean;
  cdpEndpoint?: string;
  frame?: {
    data: string;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
    url: string;
    title: string;
    focus?: RemoteFocusInfo;
  };
  viewport?: {
    width: number;
    height: number;
    dpr?: number;
    preset?: ManagedViewportPreset;
  };
  error?: { code: string; message: string };
}

export const DESKTOP_MANAGED_BROWSER_DESCRIPTOR = {
  name: DESKTOP_MANAGED_BROWSER_TOOL,
  title: 'Desktop built-in managed browser transport',
  description: 'Internal local Electron WebContentsView built-in browser driver transport. Use browser_use instead.',
  inputSchema: {
    type: 'object',
    properties: {
      version: { type: 'integer', const: EMBEDDED_BROWSER_PROTOCOL_VERSION },
      op: {
        type: 'string',
        enum: [
          'createSession',
          'closeSession',
          'action',
          'captureFrame',
          'dispatchInput',
          'vaultFill',
          'setStatus',
          'setViewportPreset',
          'openPublisherPage',
          'closePublisherPage',
          'startScreencast',
          'stopScreencast',
          'getCdpEndpoint',
        ],
      },
      sessionId: { type: 'string', minLength: 1, maxLength: 128 },
      streamId: { type: 'string', minLength: 1, maxLength: 128 },
      maxWidth: { type: 'integer', minimum: 160, maximum: 2560 },
      maxHeight: { type: 'integer', minimum: 160, maximum: 2560 },
      quality: { type: 'integer', minimum: 20, maximum: 100 },
      conversationId: { type: 'string', minLength: 1, maxLength: 128 },
      input: { type: 'object', additionalProperties: true },
      policy: { type: 'object', additionalProperties: true },
      event: { type: 'object', additionalProperties: true },
      sealed: { type: 'string', maxLength: 65536 },
      includeFocus: { type: 'boolean' },
      region: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
        },
        required: ['x', 'y', 'width', 'height'],
        additionalProperties: false,
      },
      status: { type: 'string', enum: ['running', 'thinking', 'needs_user', 'idle'] },
      label: { type: 'string', maxLength: 240 },
      reason: { type: 'string', maxLength: 500 },
      x: { type: 'number' },
      y: { type: 'number' },
      preset: { type: 'string', enum: ['mobile', 'desktop'] },
      publisherId: { type: 'string', minLength: 1, maxLength: 128 },
      url: { type: 'string', minLength: 1, maxLength: 2048 },
    },
    required: ['version', 'op', 'sessionId'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'array',
    minItems: 1,
    maxItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'value'],
      properties: {
        type: { const: 'json' },
        value: {
          type: 'object',
          properties: {
            version: { type: 'integer', const: EMBEDDED_BROWSER_PROTOCOL_VERSION },
            ok: { type: 'boolean' },
            result: { type: 'object', additionalProperties: true },
            vault: { type: 'object', additionalProperties: true },
            tabs: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  url: { type: 'string' },
                  title: { type: 'string' },
                  active: { type: 'boolean' },
                },
                required: ['id', 'url', 'title', 'active'],
                additionalProperties: false,
              },
            },
            screencastStarted: { type: 'boolean' },
            cdpEndpoint: { type: 'string' },
            frame: { type: 'object', additionalProperties: true },
            viewport: { type: 'object', additionalProperties: true },
            error: { type: 'object', additionalProperties: true },
          },
          required: ['version', 'ok'],
          additionalProperties: false,
        },
      },
    },
  },
  policyId: 'browser.desktop-managed',
  sensitivity: 'private',
  effect: 'write',
  confirmation: 'never',
  requiresForeground: false,
  requiredPermissions: ['browser-control'],
  timeoutMs: 45_000,
  maxConcurrency: 4,
  supportsCancellation: true,
  idempotent: false,
  resultKinds: ['json'],
} as const;
