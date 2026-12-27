export type BrowserViewportPreset = 'mobile' | 'desktop';
export type BrowserLiveMode = 'managed' | 'extension';
export type BrowserLiveStatusKind = 'running' | 'needs_user' | 'human' | 'ended';
export type BrowserLiveDisplayMode = 'closed' | 'mini' | 'watch' | 'takeover';
export type BrowserLiveQuality = 'normal' | 'low' | 'snapshot';
export type BrowserAssistanceCategory = 'login' | 'form' | 'captcha' | 'mfa' | 'payment' | 'confirmation' | 'other';
export type BrowserAssistanceStatus = 'open' | 'queued' | 'resuming';
export type BrowserVaultPolicy = 'ask' | 'manual_only' | 'auto';

export type RemoteFocusInputType =
  | 'text'
  | 'password'
  | 'email'
  | 'tel'
  | 'number'
  | 'search'
  | 'url'
  | 'textarea';

export type RemoteFocusAutocomplete =
  | 'one-time-code'
  | 'username'
  | 'current-password'
  | 'new-password'
  | 'email'
  | 'tel';

export interface RemoteFocusRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RemoteFocusInfo {
  editable: boolean;
  inputType?: RemoteFocusInputType;
  autocomplete?: RemoteFocusAutocomplete;
  rect?: RemoteFocusRect;
}

export interface BrowserLiveViewport {
  preset: BrowserViewportPreset;
  width: number;
  height: number;
  dpr: number;
  isMobile: boolean;
  hasTouch: boolean;
}

export interface BrowserTabSummary {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

export interface BrowserLoginFormHints {
  hasPasswordInput: boolean;
  hasOtpInput: boolean;
  hasQrLoginCue: boolean;
}

export interface BrowserLiveStatus {
  available: boolean;
  mode: BrowserLiveMode;
  interactive: boolean;
  webrtcAvailable: boolean;
  status: BrowserLiveStatusKind;
  outcome?: string;
  stopped?: boolean;
  runId?: string;
  browserSessionId?: string;
  previewTargetId?: string;
  assistanceId?: string;
  assistanceStatus?: BrowserAssistanceStatus;
  assistanceCategory?: BrowserAssistanceCategory;
  assistanceVaultAvailable?: boolean;
  assistanceFormHints?: BrowserLoginFormHints;
  approvalPending?: boolean;
  takeoverPending?: boolean;
  handoffBrowser?: string;
  reason?: string;
  actionLabel?: string;
  url: string;
  title: string;
  viewport: BrowserLiveViewport;
  ownControl: boolean;
  controlOwner?: string;
  controlEpoch: number;
  vaultOrigin?: string;
  privacyPaused: boolean;
  looksResolved?: boolean;
  focus?: RemoteFocusInfo;
  tabs?: BrowserTabSummary[];
}

// A neutral live event can hide the frame before the owner's takeover response arrives.
export function acceptsBrowserTakeover(current: BrowserLiveStatus | undefined, next: BrowserLiveStatus,
  sessionId: string): boolean {
  if (!current?.available || current.browserSessionId !== sessionId || current.status === 'ended') return false;
  return next.browserSessionId === sessionId && next.available && next.ownControl && !next.privacyPaused &&
    next.controlEpoch > 0 && (current.controlEpoch < next.controlEpoch ||
      (current.controlEpoch === next.controlEpoch && current.status === 'human'));
}

export interface BrowserLiveEventUpdate {
  conversationId: string;
  status: BrowserLiveStatus;
}

export interface BrowserLiveSurfaceTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface BrowserContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PipCornerPoint {
  x: number;
  y: number;
}

export const MOBILE_VIEWPORT_WIDTH: number = 390;
export const MOBILE_VIEWPORT_HEIGHT: number = 844;
export const DESKTOP_VIEWPORT_WIDTH: number = 1280;
export const DESKTOP_VIEWPORT_HEIGHT: number = 720;
export const BROWSER_MIN_ZOOM: number = 1;
export const BROWSER_MAX_ZOOM: number = 4;

const VALID_INPUT_TYPES: string[] = [
  'text', 'password', 'email', 'tel', 'number', 'search', 'url', 'textarea'
];
const VALID_AUTOCOMPLETE_VALUES: string[] = [
  'one-time-code', 'username', 'current-password', 'new-password', 'email', 'tel'
];

export function defaultViewportForPreset(preset: BrowserViewportPreset): BrowserLiveViewport {
  if (preset === 'desktop') {
    return {
      preset: 'desktop',
      width: DESKTOP_VIEWPORT_WIDTH,
      height: DESKTOP_VIEWPORT_HEIGHT,
      dpr: 1,
      isMobile: false,
      hasTouch: false
    };
  }
  return {
    preset: 'mobile',
    width: MOBILE_VIEWPORT_WIDTH,
    height: MOBILE_VIEWPORT_HEIGHT,
    dpr: 2,
    isMobile: true,
    hasTouch: true
  };
}

export function aspectRatioForViewport(
  viewport?: BrowserLiveViewport,
  videoWidth: number = 0,
  videoHeight: number = 0
): number {
  if (videoWidth > 0 && videoHeight > 0 && Number.isFinite(videoWidth) && Number.isFinite(videoHeight)) {
    return videoWidth / videoHeight;
  }
  if (viewport && viewport.width > 0 && viewport.height > 0) {
    return viewport.width / viewport.height;
  }
  return MOBILE_VIEWPORT_WIDTH / MOBILE_VIEWPORT_HEIGHT;
}

export function computeContainedContentRect(
  containerWidth: number,
  containerHeight: number,
  contentWidth: number,
  contentHeight: number
): BrowserContentRect {
  if (
    !Number.isFinite(containerWidth) || !Number.isFinite(containerHeight)
    || containerWidth <= 0 || containerHeight <= 0
  ) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  const safeContentW = Number.isFinite(contentWidth) && contentWidth > 0 ? contentWidth : containerWidth;
  const safeContentH = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : containerHeight;
  const containerAspect = containerWidth / containerHeight;
  const contentAspect = safeContentW / safeContentH;
  if (contentAspect > containerAspect) {
    const fittedWidth = containerWidth;
    const fittedHeight = containerWidth / contentAspect;
    return {
      left: 0,
      top: (containerHeight - fittedHeight) / 2,
      width: fittedWidth,
      height: fittedHeight
    };
  }
  const fittedHeight = containerHeight;
  const fittedWidth = containerHeight * contentAspect;
  return {
    left: (containerWidth - fittedWidth) / 2,
    top: 0,
    width: fittedWidth,
    height: fittedHeight
  };
}

export function clampSurfaceTransform(
  scale: number,
  offsetX: number,
  offsetY: number,
  containerWidth: number,
  containerHeight: number,
  minScale: number = BROWSER_MIN_ZOOM,
  maxScale: number = BROWSER_MAX_ZOOM
): BrowserLiveSurfaceTransform {
  const safeScale = Number.isFinite(scale)
    ? Math.max(minScale, Math.min(maxScale, scale))
    : minScale;
  if (safeScale <= 1.0001 || containerWidth <= 0 || containerHeight <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }
  const maxPanX = (containerWidth * (safeScale - 1)) / 2;
  const maxPanY = (containerHeight * (safeScale - 1)) / 2;
  const clampedX = Number.isFinite(offsetX) ? Math.max(-maxPanX, Math.min(maxPanX, offsetX)) : 0;
  const clampedY = Number.isFinite(offsetY) ? Math.max(-maxPanY, Math.min(maxPanY, offsetY)) : 0;
  return { scale: safeScale, offsetX: clampedX, offsetY: clampedY };
}

/**
 * Inverse-maps a touch point inside the gesture container (with center-anchored GPU zoom & pan)
 * to normalized [0, 1] browser viewport coordinates accounting for object-fit: contain letterboxing.
 */
export function mapTouchToNormalizedViewport(
  touchX: number,
  touchY: number,
  containerWidth: number,
  containerHeight: number,
  contentWidth: number,
  contentHeight: number,
  transform: BrowserLiveSurfaceTransform,
  clampToEdges: boolean = false
): NormalizedPoint | undefined {
  if (
    !Number.isFinite(touchX) || !Number.isFinite(touchY)
    || !Number.isFinite(containerWidth) || !Number.isFinite(containerHeight)
    || containerWidth <= 0 || containerHeight <= 0
  ) {
    return undefined;
  }
  const rect = computeContainedContentRect(containerWidth, containerHeight, contentWidth, contentHeight);
  if (rect.width <= 0 || rect.height <= 0) {
    return undefined;
  }
  const scale = Number.isFinite(transform.scale) && transform.scale > 0 ? transform.scale : 1;
  const offsetX = Number.isFinite(transform.offsetX) ? transform.offsetX : 0;
  const offsetY = Number.isFinite(transform.offsetY) ? transform.offsetY : 0;
  const centerX = containerWidth / 2;
  const centerY = containerHeight / 2;
  const localX = centerX + (touchX - centerX - offsetX) / scale;
  const localY = centerY + (touchY - centerY - offsetY) / scale;
  const normX = (localX - rect.left) / rect.width;
  const normY = (localY - rect.top) / rect.height;
  if (!clampToEdges && (normX < 0 || normX > 1 || normY < 0 || normY > 1)) {
    return undefined;
  }
  return {
    x: Math.max(0, Math.min(1, normX)),
    y: Math.max(0, Math.min(1, normY))
  };
}

export function snapPipCorner(
  x: number,
  y: number,
  cardWidth: number,
  cardHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  topInset: number,
  bottomInset: number,
  margin: number = 12
): PipCornerPoint {
  const minX = margin;
  const maxX = Math.max(minX, viewportWidth - cardWidth - margin);
  const minY = Math.max(margin, topInset + margin);
  const maxY = Math.max(minY, viewportHeight - bottomInset - cardHeight - margin);
  const centerX = x + cardWidth / 2;
  const centerY = y + cardHeight / 2;
  const snappedX = centerX < viewportWidth / 2 ? minX : maxX;
  const snappedY = centerY < viewportHeight / 2 ? minY : maxY;
  return { x: snappedX, y: snappedY };
}

const HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS: string[] = [
  'alipay.com',
  'paypal.com',
  'stripe.com',
  'icbc.com.cn',
  'cmbchina.com',
  'ccb.com',
  'boc.cn',
  'bankofchina.com',
  'abchina.com',
  'bankcomm.com',
  'psbc.com',
  'cgbchina.com.cn',
  'spdb.com.cn',
  'cebbank.com',
  'citicbank.com',
  'pingan.com',
  'unionpay.com',
  '95516.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'citibank.com',
  'capitalone.com',
  'americanexpress.com',
  'hsbc.com',
  'barclays.co.uk',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
  'interactivebrokers.com',
  'futunn.com',
  'moomoo.com',
  'eastmoney.com',
  'coinbase.com',
  'binance.com',
  'okx.com',
  'kraken.com',
  'wise.com',
  'revolut.com',
];

const HIGH_RISK_HOST_LABEL_RE: RegExp = /(?:^|\.)(?:bank|ebank|mybank|netbank|onlinebank|pay|payment|cashier|wallet|checkout|billing|broker|trading|crypto)(?:\.|$)/i;

export function isSensitiveFinancialOrigin(originOrUrl: string): boolean {
  const domain = extractDisplayDomain(originOrUrl).toLowerCase();
  if (!domain) return false;
  const colonIdx = domain.indexOf(':');
  const host = (colonIdx >= 0 ? domain.slice(0, colonIdx) : domain).replace(/\.+$/, '');
  if (!host) return false;
  for (let i = 0; i < HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS.length; i++) {
    const suffix = HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS[i];
    if (host === suffix || host.endsWith('.' + suffix)) {
      return true;
    }
  }
  return HIGH_RISK_HOST_LABEL_RE.test(host);
}

export function vaultPolicyLabel(policy?: string): string {
  if (policy === 'auto') return '自动填';
  if (policy === 'manual_only') return '仅手动';
  return '每次询问';
}

export function vaultPolicyHint(policy?: string): string {
  if (policy === 'auto') return '助手可在此网站自动填入此账号，无需每次打扰。';
  if (policy === 'manual_only') return '仅在你亲自接管网页时由你点选填入。';
  return '以后助手填入前会先征求你的同意。';
}

export function extractDisplayDomain(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  const schemeIdx = trimmed.indexOf('://');
  let rest = schemeIdx >= 0 ? trimmed.slice(schemeIdx + 3) : trimmed;
  const slashIdx = rest.indexOf('/');
  if (slashIdx >= 0) rest = rest.slice(0, slashIdx);
  const queryIdx = rest.indexOf('?');
  if (queryIdx >= 0) rest = rest.slice(0, queryIdx);
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) rest = rest.slice(0, hashIdx);
  const atIdx = rest.lastIndexOf('@');
  if (atIdx >= 0) rest = rest.slice(atIdx + 1);
  return rest || trimmed;
}

function asRecord(value: Object | undefined | null): Record<string, Object | undefined | null> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  return value as Record<string, Object | undefined | null>;
}

function readString(rec: Record<string, Object | undefined | null>, key: string): string | undefined {
  const val = rec[key];
  return typeof val === 'string' ? val : undefined;
}

function readBoolean(rec: Record<string, Object | undefined | null>, key: string): boolean | undefined {
  const val = rec[key];
  return typeof val === 'boolean' ? val : undefined;
}

function readNumber(rec: Record<string, Object | undefined | null>, key: string): number | undefined {
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function parseRemoteFocusInfo(raw: Object | undefined | null): RemoteFocusInfo | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const editable = readBoolean(rec, 'editable');
  if (editable === undefined) return undefined;

  const focus: RemoteFocusInfo = { editable };
  const inputType = readString(rec, 'inputType');
  if (inputType && VALID_INPUT_TYPES.includes(inputType)) {
    focus.inputType = inputType as RemoteFocusInputType;
  }
  const autocomplete = readString(rec, 'autocomplete');
  if (autocomplete && VALID_AUTOCOMPLETE_VALUES.includes(autocomplete)) {
    focus.autocomplete = autocomplete as RemoteFocusAutocomplete;
  }
  const rectRec = asRecord(rec['rect']);
  if (rectRec) {
    const x = readNumber(rectRec, 'x');
    const y = readNumber(rectRec, 'y');
    const width = readNumber(rectRec, 'width');
    const height = readNumber(rectRec, 'height');
    if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
      focus.rect = {
        x: Math.max(0, Math.min(1, x)),
        y: Math.max(0, Math.min(1, y)),
        width: Math.max(0, Math.min(1, width)),
        height: Math.max(0, Math.min(1, height))
      };
    }
  }
  return focus;
}

export function parseBrowserLiveViewport(raw: Object | undefined | null): BrowserLiveViewport {
  const rec = asRecord(raw);
  if (!rec) return defaultViewportForPreset('mobile');
  const rawPreset = readString(rec, 'preset');
  const width = readNumber(rec, 'width');
  const height = readNumber(rec, 'height');
  const inferredPreset: BrowserViewportPreset = rawPreset === 'desktop'
    ? 'desktop'
    : rawPreset === 'mobile'
      ? 'mobile'
      : (width !== undefined && height !== undefined && width > height ? 'desktop' : 'mobile');
  const fallback = defaultViewportForPreset(inferredPreset);
  return {
    preset: inferredPreset,
    width: width !== undefined && width > 0 ? width : fallback.width,
    height: height !== undefined && height > 0 ? height : fallback.height,
    dpr: readNumber(rec, 'dpr') ?? fallback.dpr,
    isMobile: readBoolean(rec, 'isMobile') ?? fallback.isMobile,
    hasTouch: readBoolean(rec, 'hasTouch') ?? fallback.hasTouch
  };
}

export function parseBrowserLiveStatus(raw: Object | undefined | null): BrowserLiveStatus | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const available = readBoolean(rec, 'available');
  if (available === undefined) return undefined;
  const modeRaw = readString(rec, 'mode');
  const mode: BrowserLiveMode = modeRaw === 'extension' ? 'extension' : 'managed';
  const statusRaw = readString(rec, 'status');
  const statusKind: BrowserLiveStatusKind =
    statusRaw === 'needs_user' || statusRaw === 'human' || statusRaw === 'ended' || statusRaw === 'running'
      ? statusRaw
      : (available ? 'running' : 'ended');
  const epochRaw = readNumber(rec, 'controlEpoch');
  const assistanceStatusRaw = readString(rec, 'assistanceStatus');
  const assistanceStatus: BrowserAssistanceStatus | undefined =
    assistanceStatusRaw === 'open' || assistanceStatusRaw === 'queued' || assistanceStatusRaw === 'resuming'
      ? assistanceStatusRaw
      : undefined;
  const categoryRaw = readString(rec, 'assistanceCategory');
  const assistanceCategory: BrowserAssistanceCategory | undefined =
    categoryRaw === 'login' || categoryRaw === 'form' || categoryRaw === 'captcha' || categoryRaw === 'mfa'
      || categoryRaw === 'payment' || categoryRaw === 'confirmation' || categoryRaw === 'other'
      ? categoryRaw
      : undefined;
  const parsed: BrowserLiveStatus = {
    available,
    mode,
    interactive: readBoolean(rec, 'interactive') ?? (mode === 'managed' && available),
    webrtcAvailable: readBoolean(rec, 'webrtcAvailable') ?? false,
    status: statusKind,
    outcome: readString(rec, 'outcome'),
    stopped: readBoolean(rec, 'stopped'),
    runId: readString(rec, 'runId'),
    browserSessionId: readString(rec, 'browserSessionId'),
    previewTargetId: readString(rec, 'previewTargetId'),
    assistanceId: readString(rec, 'assistanceId'),
    assistanceStatus,
    assistanceCategory,
    assistanceVaultAvailable: readBoolean(rec, 'assistanceVaultAvailable'),
    assistanceFormHints: parseLoginFormHints(rec['assistanceFormHints']),
    approvalPending: readBoolean(rec, 'approvalPending'),
    takeoverPending: readBoolean(rec, 'takeoverPending'),
    handoffBrowser: readString(rec, 'handoffBrowser'),
    reason: readString(rec, 'reason'),
    actionLabel: readString(rec, 'actionLabel'),
    url: readString(rec, 'url') ?? '',
    title: readString(rec, 'title') ?? '',
    viewport: parseBrowserLiveViewport(rec['viewport']),
    ownControl: readBoolean(rec, 'ownControl') ?? false,
    vaultOrigin: available && mode === 'managed' && readBoolean(rec, 'ownControl') === true &&
      !readBoolean(rec, 'privacyPaused') && epochRaw !== undefined && epochRaw > 0 ? readString(rec, 'vaultOrigin') : undefined,
    controlOwner: readString(rec, 'controlOwner'),
    controlEpoch: epochRaw !== undefined && epochRaw >= 0 ? Math.floor(epochRaw) : 0,
    privacyPaused: readBoolean(rec, 'privacyPaused') ?? false,
    looksResolved: readBoolean(rec, 'looksResolved'),
    focus: parseRemoteFocusInfo(rec['focus']),
    tabs: parseBrowserTabs(rec['tabs'])
  };
  return parsed;
}

function parseBrowserTabs(raw: Object | undefined | null): BrowserTabSummary[] {
  if (!Array.isArray(raw)) return [];
  const tabs: BrowserTabSummary[] = [];
  for (let i = 0; i < raw.length; i++) {
    const rec = asRecord(raw[i] as Object);
    if (!rec) continue;
    const id = readString(rec, 'id');
    if (!id) continue;
    tabs.push({
      id,
      title: readString(rec, 'title') ?? '',
      url: readString(rec, 'url') ?? '',
      active: readBoolean(rec, 'active') ?? false,
    });
  }
  return tabs;
}

function parseLoginFormHints(raw: Object | undefined | null): BrowserLoginFormHints | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  return {
    hasPasswordInput: readBoolean(rec, 'hasPasswordInput') ?? false,
    hasOtpInput: readBoolean(rec, 'hasOtpInput') ?? false,
    hasQrLoginCue: readBoolean(rec, 'hasQrLoginCue') ?? false,
  };
}

export function parseBrowserLiveUpdatedEvent(raw: Object | undefined | null): BrowserLiveEventUpdate | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const conversationId = readString(rec, 'conversationId')?.trim() ?? '';
  if (!conversationId) return undefined;
  const status = parseBrowserLiveStatus(raw);
  if (!status) return undefined;
  return { conversationId, status };
}
