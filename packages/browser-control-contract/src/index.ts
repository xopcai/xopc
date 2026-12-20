export type BrowserVisualMode = 'never' | 'auto' | 'always';
export * from './dom.js';
export * from './expectation.js';
export * from './query-dom.js';
export * from './network.js';
export * from './ax-tree.js';
export * from './webmcp.js';
export * from './managed-live.js';
export * from './agent-overlay.js';
export * from './cdp-engine.js';
export { redactBrowserUrl, SENSITIVE_URL_PARAM_PATTERN } from './url-redact.js';
import type { BrowserSemanticTarget } from './dom.js';
export type BrowserRiskLevel = 'read' | 'draft' | 'external_effect' | 'destructive' | 'sensitive';

export type BrowserTarget =
  | { kind: 'automation_window' }
  | { kind: 'attached_tab'; bindingId: string }
  | { kind: 'endpoint'; endpointId: string }
  | { kind: 'embedded_tab'; grantId: string };

export const BROWSER_EXTENSION_PROTOCOL_VERSION = 5;

export const BROWSER_CONTROL_ENDPOINT_TOOL_NAME = 'browser.control';

export const BROWSER_CONTROL_ENDPOINT_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['input'],
  properties: {
    input: { type: 'object' },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 120_000 },
    visualFallback: { type: 'boolean' },
  },
} as const;

export const BROWSER_CONTROL_ENDPOINT_OUTPUT_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'value'],
    properties: {
      type: { const: 'json' },
      value: {},
    },
  },
} as const;

export const BROWSER_CONTROL_ENDPOINT_DESCRIPTOR = {
  name: BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  title: 'Browser control transport',
  description: 'Internal authenticated transport for xopc browser-control actions.',
  inputSchema: BROWSER_CONTROL_ENDPOINT_INPUT_SCHEMA,
  outputSchema: BROWSER_CONTROL_ENDPOINT_OUTPUT_SCHEMA,
  policyId: 'browser.control',
  sensitivity: 'private',
  effect: 'write',
  confirmation: 'never',
  requiresForeground: false,
  requiredPermissions: ['browser-control'],
  timeoutMs: 120_000,
  maxConcurrency: 4,
  supportsCancellation: true,
  idempotent: false,
  resultKinds: ['json'],
} as const;

export interface BrowserExpectation {
  urlIncludes?: string;
  titleIncludes?: string;
  textIncludes?: string;
  ref?: string;
  state?: 'visible' | 'hidden';
}

export interface BrowserInputBase {
  sessionId?: string;
  target?: BrowserTarget;
}

export interface BrowserObserveInput extends BrowserInputBase {
  action: 'observe';
  visual?: BrowserVisualMode;
}

export interface BrowserNavigateInput extends BrowserInputBase {
  action: 'navigate';
  url: string;
  maxChars?: number;
  beforeHeading?: string;
  visual?: 'never' | 'auto' | 'always';
  expect?: BrowserExpectation;
}

export interface BrowserRefInput extends BrowserInputBase {
  revision: number;
  ref: string;
  expect?: BrowserExpectation;
}

export interface BrowserClickInput extends BrowserRefInput {
  action: 'click';
}

export interface BrowserHoverInput extends BrowserRefInput {
  action: 'hover';
}

export interface BrowserClickAtInput extends BrowserInputBase {
  action: 'click_at';
  x: number;
  y: number;
  expect?: BrowserExpectation;
}

export interface BrowserHoverAtInput extends BrowserInputBase {
  action: 'hover_at';
  x: number;
  y: number;
  expect?: BrowserExpectation;
}

export interface BrowserDragInput extends BrowserInputBase {
  action: 'drag';
  revision?: number;
  fromRef?: string;
  toRef?: string;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  steps?: number;
  expect?: BrowserExpectation;
}

export interface BrowserHistoryInput extends BrowserInputBase {
  action: 'history';
  direction: 'back' | 'forward' | 'reload';
  expect?: BrowserExpectation;
}

export interface BrowserFillInput extends BrowserRefInput {
  action: 'fill';
  value: string;
  submit?: boolean;
}

export interface BrowserSelectInput extends BrowserRefInput {
  action: 'select';
  value: string;
}

export interface BrowserResolveInput extends BrowserInputBase {
  action: 'resolve';
  semanticTarget: BrowserSemanticTarget;
}

export interface BrowserCheckInput extends BrowserRefInput {
  action: 'check';
  checked: boolean;
}

export interface BrowserPressInput extends BrowserInputBase {
  action: 'press';
  revision: number;
  ref?: string;
  key: string;
  expect?: BrowserExpectation;
}

export interface BrowserScrollInput extends BrowserInputBase {
  action: 'scroll';
  revision: number;
  ref?: string;
  deltaY: number;
  expect?: BrowserExpectation;
}

export interface BrowserWaitInput extends BrowserInputBase {
  action: 'wait';
  revision: number;
  condition: 'page_idle' | 'text' | 'visible' | 'hidden';
  value?: string;
  ref?: string;
  timeoutMs?: number;
}

export interface BrowserUploadInput extends BrowserRefInput {
  action: 'upload';
  paths: string[];
}

export interface BrowserTabsInput extends BrowserInputBase {
  action: 'tabs';
  operation: 'list' | 'create' | 'activate' | 'close';
  tabId?: string;
  url?: string;
}

export type BrowserSequenceStep =
  | Omit<BrowserClickInput, 'sessionId' | 'revision'>
  | Omit<BrowserHoverInput, 'sessionId' | 'revision'>
  | Omit<BrowserFillInput, 'sessionId' | 'revision'>
  | Omit<BrowserSelectInput, 'sessionId' | 'revision'>
  | Omit<BrowserPressInput, 'sessionId' | 'revision'>
  | Omit<BrowserScrollInput, 'sessionId' | 'revision'>;

export interface BrowserSequenceInput extends BrowserInputBase {
  action: 'sequence';
  revision: number;
  steps: BrowserSequenceStep[];
  expect?: BrowserExpectation;
}

export interface BrowserExtractInput extends BrowserInputBase {
  action: 'extract';
  ref?: string;
  query?: string;
  offset?: number;
  maxChars?: number;
  beforeHeading?: string;
}

export interface BrowserQueryDomInput extends BrowserInputBase {
  action: 'query_dom';
  selector: string;
  fields?: Record<string, string>;
  limit?: number;
}

export interface BrowserRunScriptInput extends BrowserInputBase {
  action: 'run_script';
  code: string;
  timeoutMs?: number;
}

export interface BrowserNetworkInput extends BrowserInputBase {
  action: 'network';
  urlIncludes?: string;
  method?: string;
  statusMin?: number;
  statusMax?: number;
  limit?: number;
  includeBody?: boolean;
  maxBodyChars?: number;
}

export interface BrowserWebMcpCallInput extends BrowserInputBase {
  action: 'webmcp_call';
  toolName: string;
  args?: Record<string, unknown>;
}

export interface BrowserSetStatusInput extends BrowserInputBase {
  action: 'set_status';
  phase: 'idle' | 'thinking' | 'acting' | 'needs_user';
  label?: string;
  x?: number;
  y?: number;
}

export type BrowserLiveInteractiveEvent =
  | {
      kind: 'pointer';
      phase: 'down' | 'move' | 'up' | 'cancel' | 'click';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      inputMode?: 'touch' | 'mouse';
      clickCount?: 1 | 2 | 3;
      modifiers?: import('./managed-live.js').BrowserInteractiveModifier[];
    }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'text'; text: string }
  | { kind: 'key'; key: string; modifiers?: import('./managed-live.js').BrowserInteractiveModifier[] }
  | { kind: 'navigate'; action: 'back' | 'forward' | 'reload' }
  | { kind: 'navigate'; action: 'goto'; url: string }
  | { kind: 'tab'; action: 'activate' | 'close' | 'create'; tabId?: string; url?: string };

export interface BrowserLiveFrameInput extends BrowserInputBase {
  action: 'live_frame';
  quality?: number;
  /** When true, suppresses in-page DOM agent overlay while a remote live viewer renders client-side vector chrome. */
  suppressOverlay?: boolean;
}

export interface BrowserLiveInputInput extends BrowserInputBase {
  action: 'live_input';
  event: BrowserLiveInteractiveEvent;
}

export interface BrowserLiveFocusInput extends BrowserInputBase {
  action: 'live_focus';
}

export interface BrowserLiveVaultFillInput extends BrowserInputBase {
  action: 'live_vault_fill';
  origin: string;
  script: string;
  kind: 'credentials' | 'totp';
}

export interface BrowserLiveViewportInput extends BrowserInputBase {
  action: 'live_viewport';
  preset: import('./managed-live.js').ManagedViewportPreset;
}

export interface BrowserLiveFocusTabInput extends BrowserInputBase {
  action: 'live_focus_tab';
  tabId?: number;
}

export interface BrowserCloseInput extends BrowserInputBase {
  action: 'close';
}

export type BrowserActionInput =
  | BrowserObserveInput
  | BrowserNavigateInput
  | BrowserClickInput
  | BrowserClickAtInput
  | BrowserHoverAtInput
  | BrowserDragInput
  | BrowserHistoryInput
  | BrowserHoverInput
  | BrowserFillInput
  | BrowserSelectInput
  | BrowserResolveInput
  | BrowserCheckInput
  | BrowserPressInput
  | BrowserScrollInput
  | BrowserWaitInput
  | BrowserUploadInput
  | BrowserTabsInput
  | BrowserSequenceInput
  | BrowserExtractInput
  | BrowserQueryDomInput
  | BrowserRunScriptInput
  | BrowserNetworkInput
  | BrowserWebMcpCallInput
  | BrowserSetStatusInput
  | BrowserLiveFrameInput
  | BrowserLiveInputInput
  | BrowserLiveFocusInput
  | BrowserLiveVaultFillInput
  | BrowserLiveViewportInput
  | BrowserLiveFocusTabInput
  | BrowserCloseInput;

export interface BrowserNode {
  ref: string;
  role: string;
  name: string;
  value?: string;
  description?: string;
  href?: string;
  states: string[];
  parent?: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface BrowserObservationChanges {
  added: BrowserNode[];
  changed: BrowserNode[];
  removed: string[];
}

export interface BrowserVisual {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
  width?: number;
  height?: number;
}

export interface BrowserObservationDiagnostics {
  consoleErrors: string[];
  failedRequests: string[];
}

export interface BrowserObservationViewport {
  width: number;
  height: number;
  scrollY: number;
  scrollHeight: number;
  scrollPercent: number;
}

export interface BrowserObservationDownload {
  filename: string;
  path: string;
  url?: string;
  sizeBytes?: number;
  failed?: true;
}

export interface BrowserObservation {
  sessionId: string;
  tabId: string;
  revision: number;
  documentId: string;
  url: string;
  title: string;
  focused?: string;
  viewport?: BrowserObservationViewport;
  tabCount?: number;
  nodes: BrowserNode[];
  textExcerpt?: string;
  siteIssue?: 'oauth_redirect';
  changes: BrowserObservationChanges;
  visual?: BrowserVisual;
  diagnostics?: BrowserObservationDiagnostics;
  dialogs?: string[];
  downloads?: BrowserObservationDownload[];
  /** Site-declared W3C / Chrome WebMCP tools discovered on this page (only present when non-empty). */
  webMcpTools?: import('./webmcp.js').BrowserWebMcpTool[];
  /** Hint emitted when the page has sparse text with large image/SVG/canvas visuals suited for visual_read. */
  visualHint?: string;
  /** Indicates transport-level degradation applied to keep an observation deliverable. */
  truncation?: {
    omittedNodeCount: number;
    visualOmitted: boolean;
    changesOmitted: boolean;
  };
}

export interface BrowserTab {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

export interface BrowserExtractedText {
  sessionId: string;
  tabId: string;
  revision: number;
  url: string;
  title: string;
  text: string;
  query?: string;
  offset: number;
  returnedChars: number;
  totalChars: number;
  hasMore: boolean;
  stoppedBeforeHeading?: string;
  sourceTruncated?: boolean;
  nextOffset?: number;
  scroll?: {
    scrollY: number;
    scrollHeight: number;
    viewportHeight: number;
    scrollPercent: number;
  };
}

export interface BrowserDomQueryResult {
  sessionId: string;
  tabId: string;
  revision: number;
  url: string;
  title: string;
  selector: string;
  totalMatched: number;
  returnedCount: number;
  items: Array<Record<string, string>>;
}

export interface BrowserScriptResult {
  value?: unknown;
  logs: string[];
  stepsExecuted: number;
  durationMs: number;
  stateKeys: string[];
}

export interface BrowserLiveActionResult {
  frameBase64?: string;
  width?: number;
  height?: number;
  dpr?: number;
  preset?: import('./managed-live.js').ManagedViewportPreset;
  url?: string;
  title?: string;
  activeTabId?: string;
  tabs?: BrowserTab[];
  focus?: import('./managed-live.js').RemoteFocusInfo;
  filledUsername?: boolean;
  filledPassword?: boolean;
  filled?: boolean;
  /** Confirms the extension suppressed its in-page DOM agent overlay for this live frame. */
  overlaySuppressed?: boolean;
}

export interface BrowserActionReceipt {
  action: BrowserActionInput['action'];
  risk: BrowserRiskLevel;
  durationMs: number;
  verified: boolean;
  writeEvidence?: 'expectation_met' | 'page_changed' | 'unconfirmed';
  businessOutcome?: 'completed' | 'verified' | 'unknown';
  outputs?: Record<string, string>;
  observation?: BrowserObservation;
  extracted?: BrowserExtractedText;
  domQuery?: BrowserDomQueryResult;
  network?: import('./network.js').BrowserNetworkResult;
  webMcpResult?: import('./webmcp.js').BrowserWebMcpCallResult;
  scriptResult?: BrowserScriptResult;
  screenshotPath?: string;
  tabs?: BrowserTab[];
  live?: BrowserLiveActionResult;
}

export interface BrowserControlError {
  code:
    | 'ABORTED'
    | 'BLOCKED_URL'
    | 'DRIVER_UNAVAILABLE'
    | 'EXPECTATION_FAILED'
    | 'INVALID_INPUT'
    | 'POLICY_REQUIRES_USER'
    | 'SESSION_NOT_FOUND'
    | 'STALE_OBSERVATION'
    | 'TARGET_NOT_FOUND'
    | 'TIMEOUT'
    | 'UNSUPPORTED_PAGE';
  message: string;
  observation?: BrowserObservation;
}

export type BrowserControlResult =
  | { ok: true; receipt: BrowserActionReceipt }
  | { ok: false; error: BrowserControlError };

export interface BrowserWireCommand {
  id: string;
  protocolVersion: typeof BROWSER_EXTENSION_PROTOCOL_VERSION;
  connectionId: string;
  input: BrowserActionInput;
  timeoutMs: number;
  visualFallback: boolean;
}

export interface BrowserWireResult {
  id: string;
  connectionId: string;
  result: BrowserControlResult;
}

export interface BrowserWireKeepAlive {
  type: 'keepalive';
  connectionId: string;
  timestamp: number;
}

export interface BrowserExtensionStatus {
  type: 'status';
  protocolVersion: typeof BROWSER_EXTENSION_PROTOCOL_VERSION;
  extensionVersion: string;
  connectionId: string;
  principalId: string;
  connected: boolean;
  sessionCount: number;
}
