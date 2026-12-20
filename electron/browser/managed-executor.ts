import { randomUUID } from 'node:crypto';
import {
  AGENT_OVERLAY_HOST_ID,
  AGENT_OVERLAY_STOP_BINDING,
  AGENT_OVERLAY_TAKEOVER_BINDING,
  AGENT_PICKER_HOST_ID,
  buildAgentOverlayDockRectsScript,
  buildAgentOverlayScript,
  buildAgentOverlayVisibilityScript,
  buildQueryDomScript,
  buildWebMcpExecuteScript,
  cdpUploadViaFileChooser,
  extractPiercedAxNodes,
  filterNetworkEntries,
  indexCdpDomTree,
  isCapturableNetworkResponse,
  isPiercableIframeUrl,
  MAX_BUFFERED_NETWORK_ENTRIES,
  normalizeQueryDomOptions,
  quadToBounds,
  redactBrowserUrl,
  sanitizeNetworkBody,
  sanitizeQueryDomItems,
  sanitizeWebMcpOutput,
  REMOTE_FOCUS_PROBE_SCRIPT,
  WEBMCP_DISCOVER_SCRIPT,
  verifyBrowserResult,
  type AgentOverlayState,
  type AgentOverlayTargetRect,
  type BrowserActionInput,
  type BrowserControlResult,
  type BrowserExtractInput,
  type BrowserExtractedText,
  type BrowserNavigateInput,
  type BrowserNetworkEntry,
  type BrowserNode,
  type BrowserObservation,
  type BrowserObservationChanges,
  type BrowserRiskLevel,
  type BrowserWebMcpTool,
  type CdpAxNode,
  type CdpDomNode,
  type RawQueryDomEvalResult,
  type RawWebMcpExecResult,
  type RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { DesktopManagedBrowserPolicy } from '@xopcai/browser-control-contract/embedded';
import {
  buildEmbeddedDomScript,
  type EmbeddedDomInspectResult,
  type EmbeddedDomObserveResult,
} from '@xopcai/browser-control-contract/observe-script';

import { EXPECTATION_SETTLE_MS, hasPageCondition, waitForPageCondition, withExpectedText } from '../../src/browser/drivers/page-condition.js';
import { EMBEDDED_ISOLATED_WORLD_ID } from './native-executor.js';

/** Maps remote takeover key names to Electron `sendInputEvent` key codes. */
const REMOTE_KEY_CODES: Record<string, string> = {
  Enter: 'Return',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Escape: 'Escape',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

export interface ManagedWebContentsTarget {
  tabId: string;
  contents: Electron.WebContents;
  documentGeneration: () => number;
  markProgrammaticNavigation: (url: string) => void;
  setActionLabel: (label?: string) => void;
}

interface ElectronCdpPiercedTarget {
  sessionId?: string;
  backendNodeId: number;
  frameUrl: string;
}

interface ManagedObservationCache {
  documentGeneration: number;
  documentId: string;
  revision: number;
  nodes: BrowserNode[];
  cdpTargets: Map<string, ElectronCdpPiercedTarget>;
}

const PROTECTED_PAYMENT_HOSTS = [
  /(?:^|\.)checkout\.stripe\.com$/i,
  /(?:^|\.)billing\.stripe\.com$/i,
  /(?:^|\.)pay\.stripe\.com$/i,
  /(?:^|\.)paypal\.com$/i,
  /(?:^|\.)checkout\.shopify\.com$/i,
  /(?:^|\.)pay\.google\.com$/i,
  /(?:^|\.)checkout\.paddle\.com$/i,
  /(?:^|\.)alipay\.com$/i,
  /(?:^|\.)pay\.weixin\.qq\.com$/i,
];

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
]);

function isPrivateOrLocalIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local')) return true;
  if (clean === '::1' || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;
  const parts = clean.split('.').map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts as [number, number, number, number];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function matchesDomainRule(host: string, rule: string): boolean {
  const h = host.toLowerCase();
  const r = rule.toLowerCase();
  if (r.startsWith('*.')) {
    const suffix = r.slice(2);
    return h === suffix || h.endsWith(`.${suffix}`);
  }
  return h === r;
}

export function validateManagedNavigationUrl(
  rawUrl: string,
  policy?: DesktopManagedBrowserPolicy,
): { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { code: 'BLOCKED_URL', reason: 'Invalid navigation URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { code: 'BLOCKED_URL', reason: `Blocked unsupported URL scheme: ${parsed.protocol}` };
  }
  const host = parsed.hostname.toLowerCase();
  if (CLOUD_METADATA_HOSTS.has(host)) {
    return { code: 'BLOCKED_URL', reason: 'Blocked: cloud metadata address.' };
  }
  const allowedPrivate = (policy?.allowedPrivateHosts ?? []).some((h) => h.toLowerCase() === host);
  if (!allowedPrivate && isPrivateOrLocalIp(host)) {
    return { code: 'BLOCKED_URL', reason: `Blocked private or loopback host: ${host}` };
  }
  const dp = policy?.domainPolicy;
  if (dp) {
    if (dp.denylist.some((rule) => matchesDomainRule(host, rule))) {
      return { code: 'BLOCKED_URL', reason: `Blocked: domain "${host}" is denied by browser domain policy.` };
    }
    if (dp.mode === 'allowlist' && !dp.allowlist.some((rule) => matchesDomainRule(host, rule))) {
      return { code: 'BLOCKED_URL', reason: `Blocked: domain "${host}" is not in the browser allowlist.` };
    }
    if (dp.protectedPaymentPatterns && PROTECTED_PAYMENT_HOSTS.some((re) => re.test(host))) {
      return {
        code: 'POLICY_REQUIRES_USER',
        reason: `Payment or checkout page (${host}) requires manual user completion. Call request_user so the user can complete payment directly.`,
      };
    }
  }
  return null;
}

function fail(
  code: Extract<BrowserControlResult, { ok: false }>['error']['code'],
  message: string,
  observation?: BrowserObservation,
): BrowserControlResult {
  return { ok: false, error: { code, message, ...(observation ? { observation } : {}) } };
}

function computeChanges(previous: BrowserNode[], next: BrowserNode[]): BrowserObservationChanges {
  const prevByRef = new Map(previous.map((n) => [n.ref, n]));
  const nextByRef = new Map(next.map((n) => [n.ref, n]));
  const added: BrowserNode[] = [];
  const changed: BrowserNode[] = [];
  const removed: string[] = [];
  for (const node of next) {
    const prev = prevByRef.get(node.ref);
    if (!prev) added.push(node);
    else if (prev.name !== node.name || prev.value !== node.value || prev.states.join(',') !== node.states.join(',')) {
      changed.push(node);
    }
  }
  for (const ref of prevByRef.keys()) {
    if (!nextByRef.has(ref)) removed.push(ref);
  }
  return { added, changed, removed };
}

function formatActionLabel(input: BrowserActionInput): string {
  switch (input.action) {
    case 'navigate': {
      try {
        const u = new URL(input.url);
        const path = u.pathname === '/' ? '' : u.pathname.slice(0, 28);
        return `Open ${u.host}${path}`;
      } catch {
        return 'Navigating…';
      }
    }
    case 'observe':
      return 'Inspecting page';
    case 'extract':
      return input.query ? `Searching page: "${input.query.slice(0, 28)}"` : 'Reading page content';
    case 'query_dom':
      return 'Reading page content';
    case 'network':
      return 'Inspecting network responses';
    case 'webmcp_call':
      return `Running site tool ${input.toolName.slice(0, 24)}`;
    case 'run_script':
      return 'Working on the page';
    case 'click':
      return 'Selecting a page control';
    case 'click_at':
      return 'Selecting an item on the page';
    case 'hover':
      return 'Revealing page options';
    case 'fill':
      return 'Filling in a field';
    case 'select':
      return 'Choosing an option';
    case 'check':
      return input.checked === false ? 'Clearing a checkbox' : 'Selecting a checkbox';
    case 'press':
      return `Pressing ${input.key}`;
    case 'scroll':
      return input.deltaY < 0 ? 'Scrolling up' : 'Scrolling down';
    case 'wait':
      return 'Waiting for page update';
    case 'history':
      return input.direction === 'back' ? 'Going back' : input.direction === 'forward' ? 'Going forward' : 'Reloading page';
    case 'upload':
      return 'Uploading file';
    default:
      return 'Working on page';
  }
}

type BrowserTextOptions = Pick<BrowserExtractInput, 'maxChars' | 'offset' | 'query' | 'beforeHeading'>;
type BrowserTextContent = Omit<BrowserExtractedText, 'sessionId' | 'tabId' | 'revision' | 'url' | 'title'>;

const EXTRACT_PAGE_SCRIPT = (opts: BrowserTextOptions) => `(() => {
  const opts = ${JSON.stringify(opts)};
  const doc = document;
  const maxSourceChars = 48000;
  function normalize(value, limit) {
    return String(value ?? '').trim().replace(/\\s+/g, ' ').slice(0, limit || 1200);
  }
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (
      el.id === 'xopc-managed-agent-pill'
      || el.id === 'xopc-som-overlay'
      || el.id === 'xopc-managed-action-ripple'
      || el.id === '${AGENT_OVERLAY_HOST_ID}'
      || el.id === '${AGENT_PICKER_HOST_ID}'
    ) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  const feed = doc.querySelector('[role="feed"]');
  const main = (feed && isVisible(feed) ? feed : null)
    || doc.querySelector('main, [role="main"], article')
    || doc.body;
  if (!main) return { text: '', totalChars: 0, offset: 0, returnedChars: 0, hasMore: false };

  let boundary = null;
  if (opts.beforeHeading) {
    const needle = String(opts.beforeHeading).trim().toLowerCase();
    for (const h of main.querySelectorAll('h1,h2,h3,h4,[role="heading"]')) {
      if (isVisible(h) && normalize(h.textContent, 200).toLowerCase().includes(needle)) {
        boundary = h;
        break;
      }
    }
  }

  const lines = [];
  const seen = new Set();
  const blocks = main.querySelectorAll('h1,h2,h3,h4,p,li,tr,article,section > div,figcaption,dd,dt,blockquote,pre,code,[role="listitem"],[role="row"],[role="status"],[role="alert"]');
  const candidates = blocks.length > 0 ? Array.from(blocks) : [main];
  for (const el of candidates) {
    if (boundary && (el === boundary || (boundary.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))) break;
    if (!isVisible(el)) continue;
    if (el.closest('#xopc-managed-agent-pill, #xopc-som-overlay, #xopc-managed-action-ripple, #${AGENT_OVERLAY_HOST_ID}, #${AGENT_PICKER_HOST_ID}, script, style, noscript, svg')) continue;
    // Skip container blocks that have nested block children we will visit individually.
    if (el.tagName === 'DIV' && el.querySelector('h1,h2,h3,p,li,tr,article')) continue;
    let text = '';
    if (el.tagName === 'TR') {
      const cells = Array.from(el.querySelectorAll('th,td')).map(c => normalize(c.innerText || c.textContent, 300)).filter(Boolean);
      text = cells.join(' | ');
    } else {
      const parts = [];
      for (const imgRating of el.querySelectorAll('[role="img"][aria-label]')) {
        const lbl = normalize(imgRating.getAttribute('aria-label'), 80);
        if (lbl && /\\d|star|rating|星|分/i.test(lbl)) parts.push('[' + lbl + ']');
      }
      const raw = normalize(el.innerText || el.textContent, 1600);
      if (raw) parts.unshift(raw);
      text = parts.join(' ');
    }
    if (!text || text.length < 2) continue;
    const tag = el.tagName;
    const prefix = tag === 'H1' ? '# ' : tag === 'H2' ? '## ' : tag === 'H3' ? '### ' : '';
    const line = prefix + text;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
    if (lines.length >= 2500) break;
  }

  let filtered = lines;
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  if (query) {
    const terms = query.toLowerCase().split(/\\s+/).filter(Boolean);
    const keep = new Set();
    for (let i = 0; i < lines.length; i += 1) {
      const lower = lines[i].toLowerCase();
      if (terms.every(t => lower.includes(t))) {
        for (let k = Math.max(0, i - 5); k <= Math.min(lines.length - 1, i + 5); k += 1) keep.add(k);
      }
    }
    const sorted = Array.from(keep).sort((a, b) => a - b);
    filtered = [];
    for (let j = 0; j < sorted.length; j += 1) {
      if (j > 0 && sorted[j] > sorted[j - 1] + 1) filtered.push('---');
      filtered.push(lines[sorted[j]]);
    }
  }

  let scrollInfo;
  const scroller = main.scrollHeight > main.clientHeight + 40
    ? main
    : (doc.documentElement && doc.documentElement.scrollHeight > (window.innerHeight || 720) + 40 ? doc.documentElement : null);
  if (scroller) {
    const isDoc = scroller === doc.documentElement;
    const sY = Math.round(isDoc ? (window.scrollY || scroller.scrollTop || 0) : (scroller.scrollTop || 0));
    const vpH = Math.round(isDoc ? (window.innerHeight || scroller.clientHeight || 720) : (scroller.clientHeight || 720));
    const sH = Math.round(scroller.scrollHeight || vpH);
    const maxS = Math.max(1, sH - vpH);
    scrollInfo = {
      scrollY: sY,
      scrollHeight: sH,
      viewportHeight: vpH,
      scrollPercent: sH <= vpH ? 100 : Math.min(100, Math.max(0, Math.round((sY / maxS) * 100))),
    };
  }

  const fullText = filtered.join('\\n').slice(0, maxSourceChars);
  const totalChars = fullText.length;
  const offset = Math.min(totalChars, Math.max(0, Number(opts.offset) || 0));
  const maxChars = Math.min(16000, Math.max(500, Number(opts.maxChars) || 10000));
  const slice = fullText.slice(offset, offset + maxChars);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < totalChars;
  return {
    text: slice,
    ...(query ? { query } : {}),
    ...(boundary ? { stoppedBeforeHeading: normalize(boundary.textContent, 120) } : {}),
    totalChars,
    offset,
    returnedChars: slice.length,
    hasMore,
    ...(hasMore ? { nextOffset } : {}),
    ...(scrollInfo ? { scroll: scrollInfo } : {}),
  };
})()`;

const XOPC_OVERLAY_WORLD_NAME = 'xopc-overlay';

const TOGGLE_PILL_VISIBILITY_SCRIPT = (visible: boolean) => buildAgentOverlayVisibilityScript(visible);

const SOM_OVERLAY_SCRIPT = (
  show: boolean,
  marks: Array<{ label: string; x: number; y: number; w: number; h: number }> = [],
) => `(() => {
  const id = 'xopc-som-overlay';
  const existing = document.getElementById(id);
  if (existing) existing.remove();
  if (!${show}) return true;
  const marks = ${JSON.stringify(marks)};
  const container = document.createElement('div');
  container.id = id;
  container.setAttribute('aria-hidden', 'true');
  container.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;';
  if (marks.length > 0) {
    for (const m of marks) {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:1.5px solid rgba(220,38,38,0.85);border-radius:3px;left:' + m.x + 'px;top:' + m.y + 'px;width:' + m.w + 'px;height:' + m.h + 'px;';
      const badge = document.createElement('span');
      badge.textContent = m.label;
      badge.style.cssText = 'position:absolute;left:-1px;top:-1px;background:#dc2626;color:#fff;font:700 10px/12px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;';
      box.appendChild(badge);
      container.appendChild(box);
    }
  } else {
    const nodes = document.querySelectorAll('[data-xopc-ref]');
    for (const el of nodes) {
      const ref = el.getAttribute('data-xopc-ref');
      if (!ref) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
      const shortRef = ref.replace(/^xopc-/, '');
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:1.5px solid rgba(220,38,38,0.85);border-radius:3px;left:' + Math.max(0, Math.round(rect.left)) + 'px;top:' + Math.max(0, Math.round(rect.top)) + 'px;width:' + Math.round(rect.width) + 'px;height:' + Math.round(rect.height) + 'px;';
      const badge = document.createElement('span');
      badge.textContent = shortRef;
      badge.style.cssText = 'position:absolute;left:-1px;top:-1px;background:#dc2626;color:#fff;font:700 10px/12px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;';
      box.appendChild(badge);
      container.appendChild(box);
    }
  }
  (document.documentElement || document.body)?.appendChild(container);
  return true;
})()`;

function normalizeRef(ref: string): string {
  const trimmed = ref.trim();
  if (/^(?:xopc-)?e\d+$/i.test(trimmed)) return trimmed.toLowerCase().replace(/^xopc-/, '');
  if (/^ax\d+$/i.test(trimmed)) return `xopc-${trimmed.toLowerCase()}`;
  return trimmed;
}

interface BufferedNetworkRecord {
  entry: BrowserNetworkEntry;
  requestId: string;
  contentType?: string;
  finished: boolean;
  bodyLoaded: boolean;
}

export class ElectronManagedBrowserExecutor {
  private readonly caches = new Map<string, ManagedObservationCache>();
  private onOverlayStop?: (wc: Electron.WebContents) => void;
  private onOverlayTakeover?: (wc: Electron.WebContents) => void;
  private readonly lastOverlayLabel = new WeakMap<Electron.WebContents, string>();
  private readonly overlayDockRects = new WeakMap<Electron.WebContents, { takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect }>();
  private readonly cdpGuarded = new WeakMap<
    Electron.WebContents,
    { listener: (event: Electron.Event, method: string, params: unknown) => void; onDetach: () => void }
  >();
  private readonly blockedNavigations = new WeakMap<Electron.WebContents, { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string }>();
  private readonly activePolicy = new WeakMap<Electron.WebContents, DesktopManagedBrowserPolicy>();
  private readonly appliedEnvironment = new WeakMap<Electron.WebContents, string>();
  private readonly oopifSessions = new WeakMap<Electron.WebContents, Map<string, { sessionId: string; url: string }>>();
  private readonly networkBuffers = new WeakMap<Electron.WebContents, {
    origin?: string;
    records: BufferedNetworkRecord[];
    pending: Map<string, BufferedNetworkRecord>;
  }>();
  private readonly inFlightCaptures = new WeakMap<Electron.WebContents, Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
    url: string;
    title: string;
    focus?: RemoteFocusInfo;
  }>>();

  private readonly noClosedShadowGeneration = new WeakMap<Electron.WebContents, number>();
  private readonly webMcpCache = new WeakMap<Electron.WebContents, { generation: number; tools: BrowserWebMcpTool[] }>();
  private readonly cleanCaptureDepth = new WeakMap<Electron.WebContents, number>();

  private async withCleanCaptureSuspended<T>(wc: Electron.WebContents, fn: () => Promise<T>): Promise<T> {
    this.cleanCaptureDepth.set(wc, (this.cleanCaptureDepth.get(wc) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const next = (this.cleanCaptureDepth.get(wc) ?? 0) - 1;
      if (next <= 0) this.cleanCaptureDepth.delete(wc);
      else this.cleanCaptureDepth.set(wc, next);
    }
  }

  private getOopifSessions(wc: Electron.WebContents): Map<string, { sessionId: string; url: string }> {
    let map = this.oopifSessions.get(wc);
    if (!map) {
      map = new Map();
      this.oopifSessions.set(wc, map);
    }
    return map;
  }

  private getNetworkBuffer(wc: Electron.WebContents) {
    let buf = this.networkBuffers.get(wc);
    if (!buf) {
      buf = { records: [], pending: new Map() };
      this.networkBuffers.set(wc, buf);
    }
    return buf;
  }

  clearTab(tabId: string): void {
    this.caches.delete(tabId);
  }

  /**
   * Release CDP debugger domains and detach from a WebContents when a managed
   * session ends so manual browsing incurs zero Fetch/Network/Target overhead.
   */
  async detachSession(wc: Electron.WebContents): Promise<void> {
    const guarded = this.cdpGuarded.get(wc);
    this.cdpGuarded.delete(wc);
    this.blockedNavigations.delete(wc);
    this.activePolicy.delete(wc);
    this.appliedEnvironment.delete(wc);
    this.oopifSessions.delete(wc);
    this.networkBuffers.delete(wc);
    this.interactiveBoundsCache.delete(wc);
    this.viewportPresets.delete(wc);
    this.inFlightCaptures.delete(wc);
    this.noClosedShadowGeneration.delete(wc);
    this.webMcpCache.delete(wc);
    this.cleanCaptureDepth.delete(wc);
    this.overlayDockRects.delete(wc);

    if (wc.isDestroyed()) return;
    const dbg = wc.debugger;
    if (!dbg) return;
    if (guarded) {
      if (typeof dbg.removeListener === 'function') {
        dbg.removeListener('message', guarded.listener);
        dbg.removeListener('detach', guarded.onDetach);
      }
    }
    if (typeof dbg.isAttached === 'function' && dbg.isAttached()) {
      await Promise.allSettled([
        dbg.sendCommand('Fetch.disable'),
        dbg.sendCommand('Network.disable'),
        dbg.sendCommand('Target.setAutoAttach', {
          autoAttach: false,
          waitForDebuggerOnStart: false,
        }),
      ]);
      try {
        if (typeof dbg.detach === 'function' && !wc.isDestroyed() && dbg.isAttached()) {
          dbg.detach();
        }
      } catch {
        // Ignore detach races if WebContents closed concurrently.
      }
    }
  }

  private async runIsolated<T>(wc: Electron.WebContents, code: string, userGesture = false): Promise<T> {
    if (wc.isDestroyed()) throw new Error('Browser tab is destroyed');
    const mainFrame = wc.mainFrame as unknown as {
      executeJavaScriptInIsolatedWorld?: (worldId: number, scripts: Array<{ code: string }>, userGesture?: boolean) => Promise<T>;
    } | null;
    if (typeof mainFrame?.executeJavaScriptInIsolatedWorld === 'function') {
      return await mainFrame.executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], userGesture);
    }
    if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
      return await wc.executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], userGesture) as T;
    }
    return await wc.executeJavaScript(code, userGesture) as T;
  }

  setOverlayStopHandler(handler: ((wc: Electron.WebContents) => void) | undefined): void {
    this.onOverlayStop = handler;
  }

  setOverlayTakeoverHandler(handler: ((wc: Electron.WebContents) => void) | undefined): void {
    this.onOverlayTakeover = handler;
  }

  getOverlayDockRects(wc: Electron.WebContents): { takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect } | undefined {
    return this.overlayDockRects.get(wc);
  }

  private async runInOverlayWorld<T>(wc: Electron.WebContents, code: string): Promise<T | undefined> {
    if (wc.isDestroyed()) return undefined;
    const dbg = wc.debugger;
    if (dbg && typeof dbg.isAttached === 'function' && dbg.isAttached() && typeof dbg.sendCommand === 'function') {
      try {
        const tree = await dbg.sendCommand('Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } } | null;
        const frameId = tree?.frameTree?.frame?.id;
        if (frameId) {
          const world = await dbg.sendCommand('Page.createIsolatedWorld', {
            frameId,
            worldName: XOPC_OVERLAY_WORLD_NAME,
            grantUniveralAccess: true,
          }) as { executionContextId?: number } | null;
          if (typeof world?.executionContextId === 'number') {
            const evalRes = await dbg.sendCommand('Runtime.evaluate', {
              contextId: world.executionContextId,
              expression: code,
              returnByValue: true,
            }) as { result?: { value?: T } } | null;
            return evalRes?.result?.value;
          }
        }
      } catch {
        // Fall back to Electron isolated world when CDP frame tree or isolated world creation is unavailable.
      }
    }
    return await this.runIsolated<T>(wc, code).catch(() => undefined);
  }

  async updateAgentOverlay(wc: Electron.WebContents, state: AgentOverlayState): Promise<void> {
    if (wc.isDestroyed() || !wc.getURL()) return;
    if (state.label) this.lastOverlayLabel.set(wc, state.label);
    else if (state.phase === 'idle') this.lastOverlayLabel.delete(wc);
    await this.runInOverlayWorld(wc, buildAgentOverlayScript(state)).catch(() => {});
    if (state.phase === 'idle' || (!state.showStop && !state.showTakeover)) {
      this.overlayDockRects.delete(wc);
      return;
    }
    const rects = await this.runInOverlayWorld<{ takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect } | null>(
      wc,
      buildAgentOverlayDockRectsScript(),
    ).catch(() => null);
    if (rects && (rects.takeover || rects.stop)) {
      this.overlayDockRects.set(wc, rects);
    }
  }

  private actionOverlayText(
    wc: Electron.WebContents,
    kind: 'click' | 'hover' | 'fill' | 'check' | 'uncheck' | 'select' | 'upload' | 'drag',
    targetName?: string,
  ): string {
    const prev = this.lastOverlayLabel.get(wc);
    const zh = typeof prev === 'string' && /[\u4e00-\u9fff]/.test(prev);
    const trimmed = targetName?.trim().replace(/\s+/g, ' ').slice(0, 22);
    if (zh) {
      switch (kind) {
        case 'click': return trimmed ? `点击 ${trimmed}` : '正在点击…';
        case 'hover': return trimmed ? `查看 ${trimmed}` : '正在查看…';
        case 'fill': return trimmed ? `输入 ${trimmed}` : '正在输入…';
        case 'check': return trimmed ? `勾选 ${trimmed}` : '正在勾选…';
        case 'uncheck': return trimmed ? `取消勾选 ${trimmed}` : '取消勾选…';
        case 'select': return trimmed ? `选择 ${trimmed}` : '正在选择…';
        case 'upload': return '正在上传文件…';
        case 'drag': return '正在拖拽…';
      }
    }
    switch (kind) {
      case 'click': return trimmed ? `Clicking ${trimmed}` : 'Clicking...';
      case 'hover': return trimmed ? `Viewing ${trimmed}` : 'Viewing...';
      case 'fill': return trimmed ? `Typing in ${trimmed}` : 'Typing...';
      case 'check': return trimmed ? `Checking ${trimmed}` : 'Checking...';
      case 'uncheck': return trimmed ? `Unchecking ${trimmed}` : 'Unchecking...';
      case 'select': return trimmed ? `Selecting ${trimmed}` : 'Selecting...';
      case 'upload': return 'Uploading file...';
      case 'drag': return 'Dragging...';
    }
  }

  async updateFloatingPill(wc: Electron.WebContents, label: string | null): Promise<void> {
    if (wc.isDestroyed() || !wc.getURL()) return;
    if (!label) {
      await this.updateAgentOverlay(wc, { phase: 'idle' });
      return;
    }
    await this.updateAgentOverlay(wc, {
      phase: 'acting',
      label,
      showStop: true,
      showTakeover: true,
    });
  }

  private flashActionRipple(
    wc: Electron.WebContents,
    x: number,
    y: number,
    targetRect?: AgentOverlayTargetRect,
    labelOverride?: string,
    ripple = true,
  ): void {
    if (wc.isDestroyed() || !wc.getURL() || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const label = labelOverride ?? this.lastOverlayLabel.get(wc);
    void this.runInOverlayWorld(
      wc,
      buildAgentOverlayScript({
        phase: 'acting',
        ...(label ? { label } : {}),
        x,
        y,
        ...(targetRect ? { targetRect } : {}),
        ripple,
        showStop: true,
        showTakeover: true,
      }),
    ).catch(() => {});
  }

  private async attachCdpGuard(wc: Electron.WebContents, policy?: DesktopManagedBrowserPolicy): Promise<void> {
    if (policy) this.activePolicy.set(wc, policy);
    if (wc.isDestroyed()) return;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.attach !== 'function') return;
    try {
      if (!this.cdpGuarded.has(wc)) {
        if (!dbg.isAttached()) dbg.attach('1.3');
        const mainTree = await dbg.sendCommand('Page.getFrameTree').catch(() => null) as {
          frameTree?: { frame?: { id?: string } };
        } | null;
        const mainFrameId = mainTree?.frameTree?.frame?.id;
        await dbg.sendCommand('Fetch.enable', {
          patterns: [{ urlPattern: '*', resourceType: 'Document' }],
        });
        await dbg.sendCommand('Network.enable', {
          maxTotalBufferSize: 10_000_000,
          maxResourceBufferSize: 2_000_000,
        }).catch(() => {});
        await dbg.sendCommand('Runtime.enable').catch(() => {});
        await dbg.sendCommand('Runtime.addBinding', {
          name: AGENT_OVERLAY_STOP_BINDING,
          executionContextName: XOPC_OVERLAY_WORLD_NAME,
        }).catch(() => {});
        await dbg.sendCommand('Runtime.addBinding', {
          name: AGENT_OVERLAY_TAKEOVER_BINDING,
          executionContextName: XOPC_OVERLAY_WORLD_NAME,
        }).catch(() => {});
        await dbg.sendCommand('Target.setAutoAttach', {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        }).catch(() => {});
        const oopifs = this.getOopifSessions(wc);
        const netBuf = this.getNetworkBuffer(wc);
        const requestMethods = new Map<string, string>();
        const listener = (_event: Electron.Event, method: string, params: unknown) => {
          if (method === 'Runtime.bindingCalled') {
            const p = params as { name?: string };
            if (p.name === AGENT_OVERLAY_STOP_BINDING) {
              this.onOverlayStop?.(wc);
            } else if (p.name === AGENT_OVERLAY_TAKEOVER_BINDING) {
              this.onOverlayTakeover?.(wc);
            }
            return;
          }
          if (method === 'Target.attachedToTarget') {
            const p = params as { sessionId?: string; targetInfo?: { targetId?: string; type?: string; url?: string } };
            if (p.sessionId && p.targetInfo?.type === 'iframe') {
              oopifs.set(p.sessionId, { sessionId: p.sessionId, url: p.targetInfo.url ?? '' });
            }
            return;
          }
          if (method === 'Target.detachedFromTarget') {
            const p = params as { sessionId?: string };
            if (p.sessionId) oopifs.delete(p.sessionId);
            return;
          }
          if (method === 'Target.targetInfoChanged') {
            const p = params as { targetInfo?: { type?: string; url?: string } };
            if (p.targetInfo?.type === 'iframe' && p.targetInfo.url) {
              for (const entry of oopifs.values()) {
                if (!entry.url) entry.url = p.targetInfo.url;
              }
            }
            return;
          }
          if (method === 'Fetch.requestPaused') {
            const p = params as { requestId: string; frameId?: string; request?: { url?: string } };
            const reqUrl = p.request?.url ?? '';
            const blocked = reqUrl && (reqUrl.startsWith('http://') || reqUrl.startsWith('https://'))
              ? validateManagedNavigationUrl(reqUrl, this.activePolicy.get(wc))
              : null;
            if (blocked) {
              if (!p.frameId || !mainFrameId || p.frameId === mainFrameId) {
                this.blockedNavigations.set(wc, blocked);
              }
              void dbg.sendCommand('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            } else {
              void dbg.sendCommand('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
            }
            return;
          }
          if (method === 'Network.requestWillBeSent') {
            const p = params as { requestId?: string; request?: { method?: string } };
            if (p.requestId && p.request?.method) {
              if (requestMethods.size > 200) requestMethods.clear();
              requestMethods.set(p.requestId, p.request.method);
            }
            return;
          }
          if (method === 'Network.responseReceived') {
            const p = params as {
              requestId?: string;
              type?: string;
              response?: { url?: string; status?: number; mimeType?: string };
            };
            const reqId = p.requestId;
            const rawUrl = p.response?.url ?? '';
            const mimeType = p.response?.mimeType ?? '';
            const resourceType = p.type ?? '';
            if (!reqId || !isCapturableNetworkResponse(rawUrl, resourceType, mimeType)) return;
            const httpMethod = requestMethods.get(reqId) ?? 'GET';
            requestMethods.delete(reqId);
            const status = Number(p.response?.status ?? 0);
            const entry: BrowserNetworkEntry = {
              url: redactBrowserUrl(rawUrl),
              method: httpMethod,
              status,
              ...(mimeType ? { contentType: mimeType.split(';', 1)[0]?.trim() } : {}),
              ...(resourceType ? { resourceType: resourceType.toLowerCase() } : {}),
              timestamp: Date.now(),
            };
            const record: BufferedNetworkRecord = {
              entry,
              requestId: reqId,
              contentType: mimeType,
              finished: false,
              bodyLoaded: status === 204 || status === 304,
            };
            if (netBuf.records.length >= MAX_BUFFERED_NETWORK_ENTRIES) netBuf.records.shift();
            netBuf.records.push(record);
            netBuf.pending.set(reqId, record);
            return;
          }
          if (method === 'Network.loadingFinished') {
            const p = params as { requestId?: string };
            const reqId = p.requestId;
            if (!reqId) return;
            const pending = netBuf.pending.get(reqId);
            if (!pending) return;
            netBuf.pending.delete(reqId);
            pending.finished = true;
            return;
          }
          if (method === 'Network.loadingFailed') {
            const p = params as { requestId?: string };
            if (p.requestId) {
              netBuf.pending.delete(p.requestId);
              requestMethods.delete(p.requestId);
            }
          }
        };
        const onDetach = () => {
          this.cdpGuarded.delete(wc);
          this.oopifSessions.delete(wc);
          this.appliedEnvironment.delete(wc);
          if (typeof dbg.removeListener === 'function') {
            dbg.removeListener('message', listener);
          }
        };
        dbg.on('message', listener);
        if (typeof dbg.once === 'function') {
          dbg.once('detach', onDetach);
        }
        this.cdpGuarded.set(wc, { listener, onDetach });
      }

      const env = policy?.environment;
      if (env && (env.locale || env.timezoneId || env.acceptLanguage)) {
        const key = `${env.locale ?? ''}|${env.timezoneId ?? ''}|${env.acceptLanguage ?? ''}`;
        if (this.appliedEnvironment.get(wc) !== key) {
          this.appliedEnvironment.set(wc, key);
          if (env.locale) {
            await dbg.sendCommand('Emulation.setLocaleOverride', { locale: env.locale }).catch(() => {});
          }
          if (env.timezoneId) {
            await dbg.sendCommand('Emulation.setTimezoneOverride', { timezoneId: env.timezoneId }).catch(() => {});
          }
          if (env.acceptLanguage) {
            await dbg.sendCommand('Network.setExtraHTTPHeaders', {
              headers: { 'Accept-Language': env.acceptLanguage },
            }).catch(() => {});
          }
        }
      }
    } catch {
      // Best-effort: fallback URL validation still enforces pre-navigation rules.
    }
  }

  private async collectPiercedCdpNodes(
    wc: Electron.WebContents,
    pageUrl: string,
    maxAdditionalNodes: number,
    documentGeneration: number,
    hasDomNodes: boolean,
  ): Promise<{ nodes: BrowserNode[]; targets: Map<string, ElectronCdpPiercedTarget> }> {
    const nodes: BrowserNode[] = [];
    const targets = new Map<string, ElectronCdpPiercedTarget>();
    if (maxAdditionalNodes <= 0 || wc.isDestroyed()) return { nodes, targets };
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.isAttached !== 'function' || !dbg.isAttached()) return { nodes, targets };

    const policy = this.activePolicy.get(wc);
    let nextRefIndex = 1;

    // 1. Main frame: scan closed shadow roots ONCE per documentGeneration (skip on subsequent observes when confirmed empty).
    let mainDomIndex: ReturnType<typeof indexCdpDomTree> | undefined;
    const skipClosedShadow = hasDomNodes && this.noClosedShadowGeneration.get(wc) === documentGeneration;
    try {
      if (!skipClosedShadow) {
        const docRes = await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true }) as { root?: CdpDomNode };
        mainDomIndex = indexCdpDomTree(docRes?.root, pageUrl);
        if (mainDomIndex.closedShadowBackendIds.size === 0) {
          this.noClosedShadowGeneration.set(wc, documentGeneration);
        } else {
          const axRes = await dbg.sendCommand('Accessibility.getFullAXTree') as { nodes?: CdpAxNode[] };
          const pierced = extractPiercedAxNodes({
            axNodes: axRes?.nodes ?? [],
            domIndex: mainDomIndex,
            onlyUnstamped: true,
            onlyClosedShadow: true,
            startRefIndex: nextRefIndex,
            maxNodes: maxAdditionalNodes,
          });
          for (const item of pierced) {
            nodes.push(item.node);
            targets.set(item.node.ref, { backendNodeId: item.backendNodeId, frameUrl: pageUrl });
            nextRefIndex += 1;
          }
        }
      }
      // The DOM observer does not collect nodes inside iframes.
      if (nodes.length < maxAdditionalNodes) {
        const treeRes = await dbg.sendCommand('Page.getFrameTree').catch(() => null) as {
          frameTree?: { frame?: { id?: string; url?: string }; childFrames?: unknown[] };
        } | null;
        const childFrames: Array<{ id: string; url: string }> = [];
        const walk = (node: { frame?: { id?: string; url?: string }; childFrames?: unknown[] } | undefined, isRoot: boolean) => {
          if (!node) return;
          if (!isRoot && node.frame?.id && node.frame?.url) {
            childFrames.push({ id: node.frame.id, url: node.frame.url });
          }
          if (Array.isArray(node.childFrames)) {
            for (const c of node.childFrames) walk(c as { frame?: { id?: string; url?: string }; childFrames?: unknown[] }, false);
          }
        };
        walk(treeRes?.frameTree, true);
        const eligibleFrames = childFrames
          .filter((cf) => isPiercableIframeUrl(cf.url) && !validateManagedNavigationUrl(cf.url, policy))
          .slice(0, 6);
        if (eligibleFrames.length > 0) {
          if (!mainDomIndex) {
            const docRes = await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true }) as { root?: CdpDomNode };
            mainDomIndex = indexCdpDomTree(docRes?.root, pageUrl);
          }
          const frameResults = await Promise.allSettled(
            eligibleFrames.map(async (cf) => ({
              cf,
              axRes: await dbg.sendCommand('Accessibility.getFullAXTree', { frameId: cf.id }) as { nodes?: CdpAxNode[] },
            })),
          );
          for (const settled of frameResults) {
            if (settled.status !== 'fulfilled' || nodes.length >= maxAdditionalNodes) continue;
            const { cf, axRes } = settled.value;
            const frameHost = (() => { try { return new URL(cf.url).hostname; } catch { return 'iframe'; } })();
            const pierced = extractPiercedAxNodes({
              axNodes: axRes?.nodes ?? [],
              domIndex: mainDomIndex,
              onlyUnstamped: false,
              frameTag: frameHost,
              startRefIndex: nextRefIndex,
              maxNodes: maxAdditionalNodes - nodes.length,
            });
            for (const item of pierced) {
              nodes.push(item.node);
              targets.set(item.node.ref, { backendNodeId: item.backendNodeId, frameUrl: cf.url });
              nextRefIndex += 1;
            }
          }
        }
      }
    } catch {
      // Non-fatal: continue with standard DOM observation.
    }

    // 2. Cross-origin OOPIF targets attached via Target.setAutoAttach (queried in parallel).
    const oopifs = this.oopifSessions.get(wc);
    if (oopifs && oopifs.size > 0 && nodes.length < maxAdditionalNodes) {
      const eligibleOopifs = [...oopifs.values()]
        .filter((frameInfo) => isPiercableIframeUrl(frameInfo.url) && !validateManagedNavigationUrl(frameInfo.url, policy))
        .slice(0, 6);
      const oopifResults = await Promise.allSettled(
        eligibleOopifs.map(async (frameInfo) => {
          const [docRes, axRes] = await Promise.all([
            dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true }, frameInfo.sessionId) as Promise<{ root?: CdpDomNode }>,
            dbg.sendCommand('Accessibility.getFullAXTree', {}, frameInfo.sessionId) as Promise<{ nodes?: CdpAxNode[] }>,
          ]);
          return { frameInfo, docRes, axRes };
        }),
      );
      for (const settled of oopifResults) {
        if (settled.status !== 'fulfilled' || nodes.length >= maxAdditionalNodes) continue;
        const { frameInfo, docRes, axRes } = settled.value;
        const domIndex = indexCdpDomTree(docRes?.root, frameInfo.url);
        const frameHost = (() => {
          try { return new URL(frameInfo.url).hostname; } catch { return 'iframe'; }
        })();
        const pierced = extractPiercedAxNodes({
          axNodes: axRes?.nodes ?? [],
          domIndex,
          onlyUnstamped: false,
          frameTag: frameHost,
          startRefIndex: nextRefIndex,
          maxNodes: maxAdditionalNodes - nodes.length,
        });
        for (const item of pierced) {
          nodes.push(item.node);
          targets.set(item.node.ref, {
            sessionId: frameInfo.sessionId,
            backendNodeId: item.backendNodeId,
            frameUrl: frameInfo.url,
          });
          nextRefIndex += 1;
        }
      }
    }

    return { nodes, targets };
  }

  private async performCdpPiercedAction(
    wc: Electron.WebContents,
    cdpTarget: ElectronCdpPiercedTarget,
    input: BrowserActionInput,
  ): Promise<BrowserRiskLevel> {
    const dbg = wc.debugger;
    const send = <T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> =>
      dbg.sendCommand(method, params ?? {}, cdpTarget.sessionId) as Promise<T>;
    const { backendNodeId } = cdpTarget;

    const resolveObj = async (): Promise<string> => {
      const resolved = await send<{ object?: { objectId?: string } }>('DOM.resolveNode', { backendNodeId });
      const objectId = resolved?.object?.objectId;
      if (!objectId) throw new Error('Pierced CDP element is no longer attached.');
      return objectId;
    };

    if (input.action === 'hover') {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const box = await send<{ model?: { border?: number[]; content?: number[] } }>('DOM.getBoxModel', { backendNodeId }).catch(() => null);
      const b = quadToBounds(box?.model?.border ?? box?.model?.content);
      if (b && !cdpTarget.sessionId) {
        const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
        wc.sendInputEvent({ type: 'mouseMove', x: Math.round(b.cx * zoom), y: Math.round(b.cy * zoom) });
      }
      return 'read';
    }
    if (input.action === 'click') {
      this.blockedNavigations.delete(wc);
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      if (!cdpTarget.sessionId) {
        const box = await send<{ model?: { border?: number[]; content?: number[] } }>('DOM.getBoxModel', { backendNodeId }).catch(() => null);
        const b = quadToBounds(box?.model?.border ?? box?.model?.content);
        if (b) {
          await this.dispatchClickCoords(wc, b.cx, b.cy);
          return 'draft';
        }
      }
      const objectId = await resolveObj();
      await send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function() { this.scrollIntoView?.({ block: "center" }); this.click?.(); }',
      });
      return 'draft';
    }
    if (input.action === 'fill') {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      await send('DOM.focus', { backendNodeId }).catch(() => {});
      const objectId = await resolveObj();
      await send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: input.value }],
        functionDeclaration: `function(val) {
          this.focus?.();
          const tag = (this.tagName || '').toUpperCase();
          if (tag === 'INPUT' || tag === 'TEXTAREA') {
            const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(this, val);
            else this.value = val;
            this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          } else if (this.isContentEditable) {
            this.textContent = val;
            this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          }
        }`,
      });
      if (input.submit) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      }
      return 'draft';
    }
    if (input.action === 'select') {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const objectId = await resolveObj();
      await send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: input.value }],
        functionDeclaration: `function(val) {
          if ((this.tagName || '').toUpperCase() === 'SELECT') {
            const needle = String(val).trim().toLowerCase();
            const opts = Array.from(this.options || []);
            const match = opts.find(o => o.value === val || (o.textContent || '').trim() === val)
              || opts.find(o => o.value.toLowerCase() === needle || (o.textContent || '').trim().toLowerCase() === needle)
              || opts.find(o => (o.textContent || '').toLowerCase().includes(needle));
            if (match) {
              this.value = match.value;
              this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
              this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
            }
          } else {
            this.click?.();
          }
        }`,
      });
      return 'draft';
    }
    if (input.action === 'check') {
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const objectId = await resolveObj();
      await send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: input.checked }],
        functionDeclaration: `function(desired) {
          const cur = typeof this.checked === 'boolean' ? this.checked : this.getAttribute?.('aria-checked') === 'true';
          if (cur !== Boolean(desired)) this.click?.();
        }`,
      });
      return 'draft';
    }
    if (input.action === 'press') {
      await send('DOM.focus', { backendNodeId }).catch(() => {});
      const key = input.key === 'Enter' ? 'Return' : input.key;
      wc.sendInputEvent({ type: 'keyDown', keyCode: key });
      wc.sendInputEvent({ type: 'keyUp', keyCode: key });
      return 'draft';
    }
    if (input.action === 'upload') {
      await send('DOM.setFileInputFiles', { backendNodeId, files: input.paths });
      return 'sensitive';
    }
    return 'draft';
  }

  private async observeInternal(
    target: ManagedWebContentsTarget,
    sessionId: string,
    opts: { maxNodes?: number; visual?: 'auto' | 'always' | 'never'; visualFallback?: boolean; expectedText?: string } = {},
  ): Promise<BrowserObservation> {
    const wc = target.contents;
    const code = buildEmbeddedDomScript({
      op: 'observe',
      maxNodes: opts.maxNodes ?? 180,
      maxTextLength: 240,
    });
    const raw = await this.runIsolated<EmbeddedDomObserveResult & { error?: string; textExcerpt?: string }>(
      wc, withExpectedText(code, opts.expectedText),
    );
    if (!raw || raw.error) {
      throw new Error(raw?.error || 'Failed to observe page');
    }

    const generation = target.documentGeneration();
    const maxAdditional = Math.max(0, (opts.maxNodes ?? 180) - raw.nodes.length);
    const pierced = await this.collectPiercedCdpNodes(wc, raw.url, maxAdditional, generation, raw.nodes.length > 0);
    const mergedNodes = pierced.nodes.length > 0 ? [...raw.nodes, ...pierced.nodes] : raw.nodes;

    const existing = this.caches.get(target.tabId);
    const sameDoc = existing && existing.documentGeneration === generation;
    const documentId = sameDoc ? existing.documentId : `${target.tabId}:g${generation}:${randomUUID().slice(0, 8)}`;
    const revision = sameDoc ? existing.revision + 1 : 1;
    const changes = sameDoc ? computeChanges(existing.nodes, mergedNodes) : { added: mergedNodes, changed: [], removed: [] };

    this.caches.set(target.tabId, {
      documentGeneration: generation,
      documentId,
      revision,
      nodes: mergedNodes,
      cdpTargets: pierced.targets,
    });

    let shouldCaptureVisual = opts.visual === 'always'
      || (opts.visual !== 'never' && opts.visualFallback !== false && mergedNodes.length === 0);
    if (!shouldCaptureVisual && opts.visual !== 'never' && opts.visualFallback !== false) {
      shouldCaptureVisual = await this.runIsolated<boolean>(
        wc,
        `(() => Boolean(document.querySelector('canvas,embed[type="application/pdf"],object[type="application/pdf"]')))()`,
      ).catch(() => false);
    }
    let visual: BrowserObservation['visual'];
    if (shouldCaptureVisual && (typeof wc.capturePage === 'function' || wc.debugger)) {
      const vpW = raw.viewport?.width || 1280;
      const vpH = raw.viewport?.height || 720;
      const somMarks = mergedNodes
        .filter((node) => node.bounds
          && node.role !== 'text'
          && node.role !== 'heading'
          && node.role !== 'status'
          && node.role !== 'alert'
          && node.bounds.width > 0
          && node.bounds.height > 0
          && node.bounds.y + node.bounds.height >= 0
          && node.bounds.y <= vpH
          && node.bounds.x + node.bounds.width >= 0
          && node.bounds.x <= vpW)
        .slice(0, 60)
        .map((node) => ({
          label: node.ref.replace(/^xopc-/, ''),
          x: Math.max(0, Math.round(node.bounds!.x)),
          y: Math.max(0, Math.round(node.bounds!.y)),
          w: Math.round(node.bounds!.width),
          h: Math.round(node.bounds!.height),
        }));
      await this.withCleanCaptureSuspended(wc, async () => {
        try {
          await this.runIsolated(wc, TOGGLE_PILL_VISIBILITY_SCRIPT(false)).catch(() => {});
          await this.runIsolated(wc, SOM_OVERLAY_SCRIPT(true, somMarks)).catch(() => {});
          const image = typeof wc.capturePage === 'function'
            ? await wc.capturePage().catch(() => undefined)
            : undefined;
          const jpeg = image && !image.isEmpty() ? image.toJPEG(78).toString('base64') : undefined;
          const fallback = !jpeg && wc.debugger
            ? await (async () => {
                if (!wc.debugger.isAttached() && typeof wc.debugger.attach === 'function') {
                  wc.debugger.attach('1.3');
                }
                return wc.debugger.isAttached()
                  ? await wc.debugger.sendCommand('Page.captureScreenshot', {
                      format: 'jpeg', quality: 78, fromSurface: true,
                    }).catch(() => undefined) as { data?: string } | undefined
                  : undefined;
              })()
            : undefined;
          const data = jpeg || fallback?.data;
          if (data) {
            visual = {
              mimeType: 'image/jpeg',
              data,
              ...(raw.viewport?.width ? { width: raw.viewport.width } : {}),
              ...(raw.viewport?.height ? { height: raw.viewport.height } : {}),
            };
          }
        } finally {
          await this.runIsolated(wc, SOM_OVERLAY_SCRIPT(false)).catch(() => {});
          await this.runIsolated(wc, TOGGLE_PILL_VISIBILITY_SCRIPT(true)).catch(() => {});
        }
      });
    }

    let webMcpTools: BrowserWebMcpTool[];
    const cachedMcp = this.webMcpCache.get(wc);
    if (cachedMcp && cachedMcp.generation === generation) {
      webMcpTools = cachedMcp.tools;
    } else {
      webMcpTools = typeof wc.executeJavaScript === 'function'
        ? await (wc.executeJavaScript(WEBMCP_DISCOVER_SCRIPT, true) as Promise<BrowserWebMcpTool[]>).catch(() => [] as BrowserWebMcpTool[])
        : [];
      this.webMcpCache.set(wc, { generation, tools: Array.isArray(webMcpTools) ? webMcpTools : [] });
    }

    const siteIssue = mergedNodes.length === 0 ? await this.runIsolated<'oauth_redirect' | undefined>(wc, `(() => {
      const text = document.querySelector('pre')?.textContent ?? document.body?.innerText ?? '';
      if (!text || text.length > 1200) return;
      try {
        const body = JSON.parse(text);
        if (body?.error === 'invalid_request' && typeof body.error_description === 'string'
          && /redirect_uri/i.test(body.error_description)) return 'oauth_redirect';
      } catch { /* A non-JSON response has no structured OAuth error. */ }
    })()`).catch(() => undefined) : undefined;

    const viewport = raw.viewport
      ? {
          width: raw.viewport.width,
          height: raw.viewport.height,
          scrollX: raw.viewport.scrollX,
          scrollY: raw.viewport.scrollY,
          scrollHeight: raw.viewport.scrollHeight ?? raw.viewport.height,
          scrollPercent: raw.viewport.scrollPercent ?? 100,
        }
      : undefined;

    return {
      sessionId,
      tabId: target.tabId,
      revision,
      documentId,
      url: raw.url,
      title: raw.title,
      ...(raw.textExcerpt ? { textExcerpt: raw.textExcerpt } : {}),
      ...(viewport ? { viewport } : {}),
      ...(siteIssue ? { siteIssue } : {}),
      ...(raw.focused ? { focused: raw.focused } : {}),
      nodes: mergedNodes,
      changes,
      ...(visual ? { visual } : {}),
      ...(Array.isArray(webMcpTools) && webMcpTools.length > 0 ? { webMcpTools } : {}),
      ...(raw.omittedNodeCount > 0
        ? { truncation: { omittedNodeCount: raw.omittedNodeCount, visualOmitted: !visual, changesOmitted: false } }
        : {}),
    };
  }

  private async observeText(
    target: ManagedWebContentsTarget,
    sessionId: string,
    input: BrowserExtractInput | BrowserNavigateInput,
    startedAt: number,
    policy?: DesktopManagedBrowserPolicy,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const generation = target.documentGeneration();
    const observation = await this.observeInternal(target, sessionId, {
      maxNodes: policy?.maxNodes,
      visual: input.action === 'navigate' ? 'auto' : 'never',
      expectedText: input.action === 'navigate' ? input.expect?.textIncludes : undefined,
      visualFallback: policy?.visualFallback,
    });
    const content = await this.runIsolated<BrowserTextContent>(target.contents, EXTRACT_PAGE_SCRIPT({
      maxChars: input.maxChars,
      beforeHeading: input.beforeHeading,
      ...(input.action === 'extract' ? { offset: input.offset, query: input.query } : {}),
    }));
    signal?.throwIfAborted();
    if (target.documentGeneration() !== generation) {
      const fresh = await this.observeInternal(target, sessionId, { maxNodes: policy?.maxNodes, visual: 'never' });
      return fail('STALE_OBSERVATION', 'The page changed while reading its text. Retry on the current page.', fresh);
    }

    const { tabId, revision, url, title } = observation;
    return {
      ok: true,
      receipt: {
        action: input.action,
        risk: 'read',
        durationMs: Date.now() - startedAt,
        verified: true,
        observation,
        extracted: { ...content, sessionId, tabId, revision, url: redactBrowserUrl(url), title },
      },
    };
  }

  private async settleActionNetwork(
    wc: Electron.WebContents,
    signal?: AbortSignal,
    maxWaitMs = 1_000,
    initialDelayMs = 40,
  ): Promise<void> {
    if (wc.isDestroyed() || signal?.aborted) return;
    await new Promise((r) => setTimeout(r, initialDelayMs));
    const netBuf = this.networkBuffers.get(wc);
    if (netBuf && netBuf.pending.size > 0) {
      const deadline = Date.now() + maxWaitMs;
      while (netBuf.pending.size > 0 && Date.now() < deadline && !wc.isDestroyed() && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, 35));
      }
      if (!wc.isDestroyed() && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  }

  private async dispatchDragCoords(
    wc: Electron.WebContents,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    steps = 12,
  ): Promise<void> {
    const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    const sx = Math.round(fromX * zoom);
    const sy = Math.round(fromY * zoom);
    const ex = Math.round(toX * zoom);
    const ey = Math.round(toY * zoom);
    wc.sendInputEvent({ type: 'mouseMove', x: sx, y: sy });
    wc.sendInputEvent({ type: 'mouseDown', x: sx, y: sy, button: 'left', clickCount: 1 });
    const count = Math.min(30, Math.max(4, Math.trunc(steps)));
    for (let i = 1; i <= count; i += 1) {
      const t = i / count;
      wc.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(sx + (ex - sx) * t),
        y: Math.round(sy + (ey - sy) * t),
      });
      await new Promise((r) => setTimeout(r, 12));
    }
    wc.sendInputEvent({ type: 'mouseUp', x: ex, y: ey, button: 'left', clickCount: 1 });
  }

  private async waitForLoad(wc: Electron.WebContents, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (!wc.isLoading()) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        wc.removeListener('did-stop-loading', onDone);
        wc.removeListener('did-fail-load', onDone);
        wc.removeListener('destroyed', onDestroyed);
        signal?.removeEventListener('abort', onAbort);
      };
      const onDone = () => { cleanup(); resolve(); };
      const onDestroyed = () => { cleanup(); reject(new Error('Tab closed during navigation')); };
      const onAbort = () => { cleanup(); reject(new Error('Navigation aborted')); };
      const timer = setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
      wc.once('did-stop-loading', onDone);
      wc.once('did-fail-load', onDone);
      wc.once('destroyed', onDestroyed);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async dispatchClickCoords(wc: Electron.WebContents, x: number, y: number): Promise<void> {
    if (wc.debugger?.isAttached()) {
      const point = { x: Math.max(0, x), y: Math.max(0, y) };
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
      return;
    }
    const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    const px = Math.max(0, Math.round(x * zoom));
    const py = Math.max(0, Math.round(y * zoom));
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
    wc.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
  }

  async startNativeScreencast(
    wc: Electron.WebContents,
    opts: { maxWidth?: number; maxHeight?: number; quality?: number },
    onFrame: (frame: { bytes: Uint8Array; width: number; height: number; url: string; title: string }) => void,
  ): Promise<() => Promise<void>> {
    if (wc.isDestroyed() || !wc.debugger || typeof wc.debugger.sendCommand !== 'function') {
      throw new Error('CDP screencast is unavailable for this WebContents.');
    }
    const dbg = wc.debugger;
    if (!dbg.isAttached() && typeof dbg.attach === 'function') {
      dbg.attach('1.3');
    }
    if (!dbg.isAttached()) {
      throw new Error('Could not attach CDP debugger for screencast.');
    }
    let stopped = false;
    const listener = (_event: Electron.Event, method: string, params: unknown) => {
      if (stopped || method !== 'Page.screencastFrame') return;
      const p = params as {
        data?: string;
        sessionId?: number;
        metadata?: { deviceWidth?: number; deviceHeight?: number };
      };
      if (typeof p.sessionId === 'number') {
        void dbg.sendCommand('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      }
      if (!p.data || wc.isDestroyed() || (this.cleanCaptureDepth.get(wc) ?? 0) > 0) return;
      const bytes = Uint8Array.from(Buffer.from(p.data, 'base64'));
      const cached = this.interactiveBoundsCache.get(wc);
      onFrame({
        bytes,
        width: p.metadata?.deviceWidth || cached?.w || 1280,
        height: p.metadata?.deviceHeight || cached?.h || 720,
        url: wc.getURL() || '',
        title: wc.getTitle() || 'Browser',
      });
    };
    dbg.on('message', listener);
    try {
      await dbg.sendCommand('Page.startScreencast', {
        format: 'jpeg',
        quality: opts.quality ?? 68,
        maxWidth: opts.maxWidth ?? 1280,
        maxHeight: opts.maxHeight ?? 1280,
        everyNthFrame: 1,
      });
    } catch (error) {
      dbg.removeListener('message', listener);
      throw error;
    }
    return async () => {
      if (stopped) return;
      stopped = true;
      if (typeof dbg.removeListener === 'function') {
        dbg.removeListener('message', listener);
      }
      if (!wc.isDestroyed() && dbg.isAttached()) {
        await dbg.sendCommand('Page.stopScreencast').catch(() => {});
      }
    };
  }

  async captureFrame(
    wc: Electron.WebContents,
    options?: { includeFocus?: boolean; bounds?: { width: number; height: number } },
  ): Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
    url: string;
    title: string;
    focus?: RemoteFocusInfo;
  }> {
    if (wc.isDestroyed()) throw new Error('Tab is destroyed');
    if (!options?.includeFocus) {
      const existing = this.inFlightCaptures.get(wc);
      if (existing) return existing;
    }
    const task = this.captureFrameUncached(wc, options).finally(() => {
      if (this.inFlightCaptures.get(wc) === task) {
        this.inFlightCaptures.delete(wc);
      }
    });
    if (!options?.includeFocus) {
      this.inFlightCaptures.set(wc, task);
    }
    return task;
  }

  private async captureFrameUncached(
    wc: Electron.WebContents,
    options?: { includeFocus?: boolean; bounds?: { width: number; height: number } },
  ): Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
    url: string;
    title: string;
    focus?: RemoteFocusInfo;
  }> {
    if (wc.isDestroyed()) throw new Error('Tab is destroyed');
    const [captured, focus] = await Promise.all([
      typeof wc.capturePage === 'function' ? wc.capturePage().catch(() => undefined) : Promise.resolve(undefined),
      options?.includeFocus
        ? this.runIsolated<RemoteFocusInfo>(wc, REMOTE_FOCUS_PROBE_SCRIPT).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    // Remote viewers map input in CSS pixels; downscale HiDPI captures to keep frames small and fast.
    let cssWidth = 0;
    let cssHeight = 0;
    if (this.viewportPresets.get(wc) === 'mobile') {
      cssWidth = 390;
      cssHeight = 844;
    } else if (options?.bounds && options.bounds.width > 0 && options.bounds.height > 0) {
      const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
      cssWidth = Math.round(options.bounds.width / zoom);
      cssHeight = Math.round(options.bounds.height / zoom);
      this.interactiveBoundsCache.set(wc, { w: cssWidth, h: cssHeight, at: Date.now() });
    } else {
      const now = Date.now();
      let cachedBounds = this.interactiveBoundsCache.get(wc);
      if (!cachedBounds || now - cachedBounds.at > 1000) {
        const measured = await this.runIsolated<{ w: number; h: number }>(
          wc,
          '(() => ({ w: window.innerWidth || 0, h: window.innerHeight || 0 }))()',
        ).catch(() => ({ w: cachedBounds?.w ?? 0, h: cachedBounds?.h ?? 0 }));
        cachedBounds = { w: measured.w || cachedBounds?.w || 0, h: measured.h || cachedBounds?.h || 0, at: now };
        this.interactiveBoundsCache.set(wc, cachedBounds);
      }
      cssWidth = cachedBounds.w;
      cssHeight = cachedBounds.h;
    }

    let data = '';
    let width = cssWidth || 1280;
    let height = cssHeight || 720;

    if (captured && !captured.isEmpty()) {
      const raw = captured.getSize();
      const targetWidth = Math.min(1280, cssWidth > 0 ? cssWidth : raw.width);
      const image = raw.width > targetWidth && targetWidth > 0
        ? captured.resize({ width: targetWidth, quality: 'good' })
        : captured;
      const size = image.getSize();
      data = image.toJPEG(72).toString('base64');
      width = size.width || width;
      height = size.height || height;
    }

    // Hidden or unattached WebContentsViews return an empty NativeImage from capturePage();
    // fall back to CDP Page.captureScreenshot so desktop preview and mobile live view stay populated.
    if (!data && wc.debugger) {
      try {
        if (!wc.debugger.isAttached() && typeof wc.debugger.attach === 'function') {
          wc.debugger.attach('1.3');
        }
        if (wc.debugger.isAttached()) {
          const shot = await wc.debugger.sendCommand('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 72,
            fromSurface: true,
          }) as { data?: string } | undefined;
          if (shot?.data) {
            data = shot.data;
          }
        }
      } catch {
        // Ignore transient CDP screenshot errors while the view is initializing or navigating.
      }
    }

    return {
      data,
      mimeType: 'image/jpeg',
      width,
      height,
      url: wc.getURL() || '',
      title: wc.getTitle() || 'Browser',
      ...(focus && typeof focus === 'object' ? { focus } : {}),
    };
  }

  /** Capture a clipped CSS-pixel region for 2-stage zoom grounding and `visual_read(region=...)`. */
  async captureRegion(
    wc: Electron.WebContents,
    region: { x: number; y: number; width: number; height: number },
  ): Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
    url: string;
    title: string;
  }> {
    if (wc.isDestroyed()) throw new Error('Tab is destroyed');
    const measured = await this.runIsolated<{ w: number; h: number }>(
      wc,
      '(() => ({ w: window.innerWidth || 1280, h: window.innerHeight || 720 }))()',
    ).catch(() => ({ w: 1280, h: 720 }));
    const x = Math.max(0, Math.min(measured.w - 1, Math.round(region.x)));
    const y = Math.max(0, Math.min(measured.h - 1, Math.round(region.y)));
    const width = Math.max(10, Math.min(measured.w - x, Math.round(region.width)));
    const height = Math.max(10, Math.min(measured.h - y, Math.round(region.height)));

    let data = '';
    if (typeof wc.capturePage === 'function') {
      const captured = await wc.capturePage({ x, y, width, height }).catch(() => undefined);
      if (captured && !captured.isEmpty()) {
        data = captured.toJPEG(85).toString('base64');
      }
    }
    if (!data && wc.debugger) {
      try {
        if (!wc.debugger.isAttached() && typeof wc.debugger.attach === 'function') {
          wc.debugger.attach('1.3');
        }
        if (wc.debugger.isAttached()) {
          const shot = await wc.debugger.sendCommand('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 85,
            fromSurface: true,
            clip: { x, y, width, height, scale: 1 },
          }) as { data?: string } | undefined;
          if (shot?.data) data = shot.data;
        }
      } catch {
        // Ignore transient CDP screenshot errors.
      }
    }
    return {
      data,
      mimeType: 'image/jpeg',
      width,
      height,
      url: wc.getURL() || '',
      title: wc.getTitle() || 'Browser',
    };
  }

  private readonly interactiveBoundsCache = new WeakMap<Electron.WebContents, { w: number; h: number; at: number }>();
  private readonly viewportPresets = new WeakMap<Electron.WebContents, 'mobile' | 'desktop'>();

  async setViewportPreset(
    wc: Electron.WebContents,
    preset: 'mobile' | 'desktop',
  ): Promise<{ width: number; height: number; dpr: number; preset: 'mobile' | 'desktop' }> {
    if (wc.isDestroyed()) throw new Error('Tab is destroyed');
    const isMobile = preset === 'mobile';
    const dbg = wc.debugger;
    if (dbg) {
      try {
        if (!dbg.isAttached() && typeof dbg.attach === 'function') {
          dbg.attach('1.3');
        }
        if (dbg.isAttached()) {
          if (isMobile) {
            await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
              width: 390,
              height: 844,
              deviceScaleFactor: 2,
              mobile: true,
              screenWidth: 390,
              screenHeight: 844,
            });
          } else {
            await dbg.sendCommand('Emulation.clearDeviceMetricsOverride');
          }
          await dbg.sendCommand('Emulation.setTouchEmulationEnabled', {
            enabled: isMobile,
            maxTouchPoints: isMobile ? 5 : 0,
          }).catch(() => {});
        }
      } catch {
        // Ignore transient CDP emulation errors while page is navigating.
      }
    }
    this.viewportPresets.set(wc, preset);
    this.interactiveBoundsCache.delete(wc);
    if (isMobile) {
      return { width: 390, height: 844, dpr: 2, preset: 'mobile' };
    }
    const measured = await this.runIsolated<{ w: number; h: number }>(
      wc,
      '(() => ({ w: window.innerWidth || 1280, h: window.innerHeight || 720 }))()',
    ).catch(() => ({ w: 1280, h: 720 }));
    return {
      width: measured.w > 0 ? measured.w : 1280,
      height: measured.h > 0 ? measured.h : 720,
      dpr: 1,
      preset: 'desktop',
    };
  }

  async dispatchInteractiveInput(
    wc: Electron.WebContents,
    event: Record<string, unknown>,
    knownBounds?: { width: number; height: number },
  ): Promise<void> {
    if (wc.isDestroyed()) return;
    const kind = String(event.kind ?? '');
    const mapModifiers = (raw: unknown): Array<'control' | 'meta' | 'alt' | 'shift'> => {
      if (!Array.isArray(raw)) return [];
      const out: Array<'control' | 'meta' | 'alt' | 'shift'> = [];
      for (const item of raw) {
        if (item === 'Control') out.push(process.platform === 'darwin' ? 'meta' : 'control');
        else if (item === 'Meta') out.push(process.platform === 'darwin' ? 'meta' : 'control');
        else if (item === 'Alt') out.push('alt');
        else if (item === 'Shift') out.push('shift');
      }
      return [...new Set(out)];
    };

    if (kind === 'text') {
      const text = String(event.text ?? '');
      if (!text) return;
      wc.focus();
      if (wc.debugger?.isAttached()) {
        try {
          await wc.debugger.sendCommand('Input.insertText', { text });
          return;
        } catch {
          // Fall back to Electron WebContents insertText.
        }
      }
      await wc.insertText(text);
      return;
    }

    if (kind === 'key') {
      const key = String(event.key ?? '');
      const keyCode = REMOTE_KEY_CODES[key] ?? (key.length === 1 ? key : '');
      if (!keyCode) return;
      const modifiers = mapModifiers(event.modifiers);
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode, ...(modifiers.length ? { modifiers } : {}) });
      const hasCommandMod = modifiers.includes('control') || modifiers.includes('meta') || modifiers.includes('alt');
      if (!hasCommandMod) {
        const char = key === 'Enter' ? '\r' : key === 'Tab' ? '\t' : key === 'Space' ? ' ' : key.length === 1 ? key : '';
        if (char) wc.sendInputEvent({ type: 'char', keyCode: char, ...(modifiers.length ? { modifiers } : {}) });
      }
      wc.sendInputEvent({ type: 'keyUp', keyCode, ...(modifiers.length ? { modifiers } : {}) });
      return;
    }

    if (kind === 'navigate') {
      if (event.action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      else if (event.action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      else if (event.action === 'reload') wc.reload();
      else if (event.action === 'goto' && typeof event.url === 'string' && /^https?:\/\//i.test(event.url.trim())) {
        await wc.loadURL(event.url.trim()).catch(() => {});
      }
      return;
    }

    // Only pointer/wheel events need viewport dimensions. Prefer synchronous WebContentsView bounds over IPC JS.
    const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    let bounds: { w: number; h: number };
    if (this.viewportPresets.get(wc) === 'mobile') {
      bounds = { w: 390, h: 844 };
    } else if (knownBounds && knownBounds.width > 0 && knownBounds.height > 0) {
      bounds = { w: Math.round(knownBounds.width / zoom), h: Math.round(knownBounds.height / zoom) };
    } else {
      const now = Date.now();
      let cached = this.interactiveBoundsCache.get(wc);
      if (!cached || now - cached.at > 1000) {
        const measured = await this.runIsolated<{ w: number; h: number }>(
          wc,
          '(() => ({ w: window.innerWidth || 1280, h: window.innerHeight || 720 }))()',
        ).catch(() => ({ w: cached?.w ?? 1280, h: cached?.h ?? 720 }));
        cached = { ...measured, at: now };
        this.interactiveBoundsCache.set(wc, cached);
      }
      bounds = { w: cached.w, h: cached.h };
    }

    const clamp = (v: unknown) => Math.max(0, Math.min(1, Number(v) || 0));
    if (kind === 'pointer') {
      const cssX = Math.round(clamp(event.x) * bounds.w);
      const cssY = Math.round(clamp(event.y) * bounds.h);
      const x = Math.round(cssX * zoom);
      const y = Math.round(cssY * zoom);
      const button = event.button === 'right' ? 'right' : event.button === 'middle' ? 'middle' : 'left';
      const clickCount = event.clickCount === 3 ? 3 : event.clickCount === 2 ? 2 : 1;
      const modifiers = mapModifiers(event.modifiers);
      const phase = String(event.phase ?? '');
      const useTouch = event.inputMode === 'touch' && this.viewportPresets.get(wc) === 'mobile' && Boolean(wc.debugger);
      if (useTouch && wc.debugger) {
        try {
          if (!wc.debugger.isAttached() && typeof wc.debugger.attach === 'function') {
            wc.debugger.attach('1.3');
          }
          if (wc.debugger.isAttached()) {
            const point = { x: cssX, y: cssY, id: 1, radiusX: 4, radiusY: 4, force: 1 };
            if (phase === 'click') {
              wc.focus();
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
              return;
            }
            if (phase === 'down') {
              wc.focus();
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
              return;
            }
            if (phase === 'move') {
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
              return;
            }
            if (phase === 'up') {
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
              return;
            }
            if (phase === 'cancel') {
              await wc.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
              return;
            }
          }
        } catch {
          // Fall through to mouse dispatch if touch emulation command fails.
        }
      }
      if (phase === 'click') {
        wc.focus();
        wc.sendInputEvent({ type: 'mouseMove', x, y, ...(modifiers.length ? { modifiers } : {}) });
        wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount, ...(modifiers.length ? { modifiers } : {}) });
        wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount, ...(modifiers.length ? { modifiers } : {}) });
      } else if (phase === 'down') {
        wc.focus();
        wc.sendInputEvent({ type: 'mouseMove', x, y, ...(modifiers.length ? { modifiers } : {}) });
        wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount, ...(modifiers.length ? { modifiers } : {}) });
      } else if (phase === 'move') {
        wc.sendInputEvent({ type: 'mouseMove', x, y, ...(modifiers.length ? { modifiers } : {}) });
      } else if (phase === 'up' || phase === 'cancel') {
        wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount, ...(modifiers.length ? { modifiers } : {}) });
      }
    } else if (kind === 'wheel') {
      const x = Math.round(clamp(event.x) * bounds.w * zoom);
      const y = Math.round(clamp(event.y) * bounds.h * zoom);
      wc.sendInputEvent({
        type: 'mouseWheel',
        x,
        y,
        deltaX: Math.round(Number(event.deltaX) || 0),
        deltaY: -Math.round(Number(event.deltaY) || 0),
      });
    }
  }

  async execute(
    target: ManagedWebContentsTarget,
    sessionId: string,
    input: BrowserActionInput,
    policy?: DesktopManagedBrowserPolicy,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    return verifyBrowserResult(input, await this.executeAction(target, sessionId, input, policy, signal));
  }

  private async executeAction(
    target: ManagedWebContentsTarget,
    sessionId: string,
    input: BrowserActionInput,
    policy?: DesktopManagedBrowserPolicy,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const startedAt = Date.now();
    const wc = target.contents;
    const timeoutMs = policy?.actionTimeoutMs ?? 30_000;
    const label = formatActionLabel(input);
    const expected = 'expect' in input && hasPageCondition(input.expect) ? input.expect : undefined;
    const observeResult = () => this.observeInternal(target, sessionId, {
      maxNodes: policy?.maxNodes, visual: 'never',
      expectedText: input.action === 'wait' && input.condition === 'text' ? input.value : expected?.textIncludes,
    });
    const evaluate = (script: string) => this.runIsolated(wc, script);
    const settle = async (fallbackMs?: number) => {
      if (expected) {
        await waitForPageCondition(evaluate, expected, Math.min(timeoutMs, EXPECTATION_SETTLE_MS), signal);
      } else if (fallbackMs !== undefined) {
        await new Promise(resolve => setTimeout(resolve, fallbackMs));
      } else {
        await this.settleActionNetwork(wc, signal);
      }
      signal?.throwIfAborted();
    };

    try {
      signal?.throwIfAborted();
      if (!wc.getURL() && !wc.isLoadingMainFrame()) {
        // A new WebContentsView has no document to service renderer JS or CDP commands.
        await wc.loadURL('about:blank');
      }
      signal?.throwIfAborted();
      target.setActionLabel(label);
      await this.attachCdpGuard(wc, policy);
      await this.updateFloatingPill(wc, label);
      signal?.throwIfAborted();

      if (input.action === 'observe') {
        const observation = await this.observeInternal(target, sessionId, {
          maxNodes: policy?.maxNodes,
          visual: input.visual ?? 'auto',
          visualFallback: policy?.visualFallback,
        });
        return {
          ok: true,
          receipt: { action: 'observe', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if (input.action === 'extract') {
        return await this.observeText(target, sessionId, input, startedAt, policy, signal);
      }

      if (input.action === 'query_dom') {
        const normalized = normalizeQueryDomOptions(input);
        if ('error' in normalized) {
          return fail('INVALID_INPUT', normalized.error);
        }
        // `buildQueryDomScript` already excludes `#xopc-agent-overlay-host` and `#xopc-element-picker-host`,
        // so hiding/restoring the in-page overlay here is unnecessary and caused visible border flicker.
        const raw = await this.runIsolated<RawQueryDomEvalResult>(wc, buildQueryDomScript(normalized));
        if (raw.error) return fail('INVALID_INPUT', raw.error);
        const items = sanitizeQueryDomItems(raw.items ?? []);
        const cached = this.caches.get(target.tabId);
        return {
          ok: true,
          receipt: {
            action: 'query_dom',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            domQuery: {
              sessionId,
              tabId: target.tabId,
              revision: cached?.revision ?? 0,
              url: redactBrowserUrl(raw.url || wc.getURL()),
              title: raw.title || wc.getTitle(),
              selector: normalized.selector,
              totalMatched: raw.totalMatched ?? items.length,
              returnedCount: items.length,
              items,
            },
          },
        };
      }

      if (input.action === 'network') {
        const netBuf = this.getNetworkBuffer(wc);
        const includeBody = input.includeBody !== false;
        const dbg = wc.debugger;
        if (includeBody && !wc.isDestroyed() && dbg && typeof dbg.isAttached === 'function' && dbg.isAttached()) {
          const urlNeedle = typeof input.urlIncludes === 'string' ? input.urlIncludes.trim().toLowerCase() : '';
          const methodFilter = typeof input.method === 'string' ? input.method.trim().toUpperCase() : '';
          const statusMin = typeof input.statusMin === 'number' && Number.isFinite(input.statusMin) ? input.statusMin : undefined;
          const statusMax = typeof input.statusMax === 'number' && Number.isFinite(input.statusMax) ? input.statusMax : undefined;
          const limit = Math.max(1, Math.min(30, Number.isFinite(input.limit) ? Math.trunc(input.limit!) : 10));
          const toFetch: BufferedNetworkRecord[] = [];
          for (let i = netBuf.records.length - 1; i >= 0 && toFetch.length < limit; i -= 1) {
            const rec = netBuf.records[i]!;
            if (urlNeedle && !rec.entry.url.toLowerCase().includes(urlNeedle)) continue;
            if (methodFilter && rec.entry.method.toUpperCase() !== methodFilter) continue;
            if (statusMin !== undefined && rec.entry.status < statusMin) continue;
            if (statusMax !== undefined && rec.entry.status > statusMax) continue;
            toFetch.push(rec);
          }
          const bodyReads = toFetch
            .filter((rec) => rec.finished && !rec.bodyLoaded)
            .map(async (rec) => {
              rec.bodyLoaded = true;
              try {
                const res = await dbg.sendCommand('Network.getResponseBody', { requestId: rec.requestId }) as {
                  body?: string;
                  base64Encoded?: boolean;
                };
                if (!res?.body) return;
                const text = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
                const sanitized = sanitizeNetworkBody(text, rec.contentType);
                if (sanitized.bodyJson !== undefined) rec.entry.bodyJson = sanitized.bodyJson;
                if (sanitized.bodyPreview !== undefined) rec.entry.bodyPreview = sanitized.bodyPreview;
                if (sanitized.bodyTruncated) rec.entry.bodyTruncated = true;
              } catch {
                // Evicted from Chromium's buffer or tab navigated; metadata remains available.
              }
            });
          if (bodyReads.length > 0) {
            await Promise.race([
              Promise.allSettled(bodyReads),
              new Promise<void>((r) => setTimeout(r, 400)),
            ]);
          }
        }
        const entries = netBuf.records.map((r) => r.entry);
        const filtered = filterNetworkEntries(entries, input);
        const cached = this.caches.get(target.tabId);
        return {
          ok: true,
          receipt: {
            action: 'network',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            network: {
              sessionId,
              tabId: target.tabId,
              revision: cached?.revision ?? 0,
              url: redactBrowserUrl(wc.getURL()),
              title: wc.getTitle(),
              totalBuffered: entries.length,
              returnedCount: filtered.length,
              entries: filtered,
            },
          },
        };
      }

      if (input.action === 'webmcp_call') {
        const toolName = typeof input.toolName === 'string' ? input.toolName.trim() : '';
        if (!toolName) return fail('INVALID_INPUT', 'webmcp_call requires a non-empty toolName.');
        this.blockedNavigations.delete(wc);
        const raw = await (wc.executeJavaScript(buildWebMcpExecuteScript(toolName, input.args ?? {}), true) as Promise<RawWebMcpExecResult>);
        const cdpBlocked = this.blockedNavigations.get(wc);
        this.blockedNavigations.delete(wc);
        if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);
        if (!raw?.ok) {
          return fail('TARGET_NOT_FOUND', raw?.error || `WebMCP tool "${toolName}" failed.`);
        }
        if (raw.source === 'declarative_form') {
          await new Promise((r) => setTimeout(r, 200));
          if (wc.isLoading()) await this.waitForLoad(wc, 8_000, signal);
        }
        const sanitized = sanitizeWebMcpOutput(raw.rawOutput);
        const observation = await this.observeInternal(target, sessionId, { maxNodes: policy?.maxNodes, visual: 'never' });
        return {
          ok: true,
          receipt: {
            action: 'webmcp_call',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            observation,
            webMcpResult: {
              toolName,
              source: raw.source ?? 'imperative',
              url: redactBrowserUrl(raw.url || observation.url),
              title: raw.title || observation.title,
              ...sanitized,
            },
          },
        };
      }

      if (input.action === 'navigate') {
        const preBlocked = validateManagedNavigationUrl(input.url, policy);
        if (preBlocked) return fail(preBlocked.code, preBlocked.reason);
        const netBuf = this.getNetworkBuffer(wc);
        try {
          const nextOrigin = new URL(input.url).origin;
          if (netBuf.origin && netBuf.origin !== nextOrigin) {
            netBuf.records = [];
            netBuf.pending.clear();
          }
          netBuf.origin = nextOrigin;
        } catch {
          // Ignore non-HTTP URLs.
        }
        this.blockedNavigations.delete(wc);
        target.markProgrammaticNavigation(input.url);
        try {
          await wc.loadURL(input.url);
        } catch (err) {
          const cdpBlocked = this.blockedNavigations.get(wc);
          this.blockedNavigations.delete(wc);
          if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);
          const msg = err instanceof Error ? err.message : String(err);
          if (!/ERR_ABORTED/i.test(msg)) throw err;
        }
        await this.waitForLoad(wc, Math.min(timeoutMs, 15_000), signal);
        const cdpBlocked = this.blockedNavigations.get(wc);
        this.blockedNavigations.delete(wc);
        if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);
        if (expected) await settle();
        else await waitForPageCondition(evaluate, 'hydration', Math.min(timeoutMs, 2_500), signal);
        await this.updateFloatingPill(wc, label);
        if (input.maxChars !== undefined || input.beforeHeading) {
          return await this.observeText(target, sessionId, input, startedAt, policy, signal);
        }
        const observation = await this.observeInternal(target, sessionId, {
          maxNodes: policy?.maxNodes,
          visual: input.visual ?? 'auto',
          expectedText: expected?.textIncludes,
          visualFallback: policy?.visualFallback,
        });
        return {
          ok: true,
          receipt: {
            action: 'navigate',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            observation,
          },
        };
      }

      if (input.action === 'history') {
        if (input.direction === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        else if (input.direction === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        else if (input.direction === 'reload') wc.reload();
        await settle(250);
        await this.waitForLoad(wc, Math.min(timeoutMs, 12_000), signal);
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'history', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if (input.action === 'wait') {
        const waitTimeout = Math.min(Math.max(input.timeoutMs ?? 800, 100), 10_000);
        if (input.condition === 'page_idle') {
          await new Promise((r) => setTimeout(r, Math.min(waitTimeout, 1_500)));
        } else {
          const condition = input.condition === 'text'
            ? { textIncludes: input.value }
            : { ref: input.ref ? normalizeRef(input.ref) : undefined, state: input.condition };
          if (!hasPageCondition(condition)) return fail('INVALID_INPUT', 'Wait requires text or an element ref.');
          if (!await waitForPageCondition(evaluate, condition, waitTimeout, signal)) {
            const fresh = await this.observeInternal(target, sessionId, { maxNodes: policy?.maxNodes, visual: 'never' });
            return fail('TIMEOUT', 'Timed out waiting for the requested page condition.', fresh);
          }
        }
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'wait', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if ('revision' in input && typeof input.revision === 'number') {
        const cached = this.caches.get(target.tabId);
        if (!cached || cached.revision !== input.revision || cached.documentGeneration !== target.documentGeneration()) {
          const fresh = await this.observeInternal(target, sessionId, { maxNodes: policy?.maxNodes, visual: 'never' });
          return fail('STALE_OBSERVATION', 'The page changed since the last observation. Re-observe and retry with the latest ref.', fresh);
        }
      }

      if (input.action === 'scroll') {
        const delta = input.deltaY || 650;
        const targetRef = input.ref ? normalizeRef(input.ref) : undefined;
        await this.runIsolated(
          wc,
          `(() => {
            const refEl = ${JSON.stringify(targetRef ?? null)} ? document.querySelector('[data-xopc-ref="' + ${JSON.stringify(targetRef ?? '')} + '"]') : null;
            const feed = document.querySelector('[role="feed"]');
            const scroller = (refEl && refEl.scrollHeight > refEl.clientHeight + 20)
              ? refEl
              : ((feed && feed.scrollHeight > feed.clientHeight + 40) ? feed : null);
            if (scroller) scroller.scrollBy({ top: ${delta}, behavior: 'instant' });
            else window.scrollBy({ top: ${delta}, behavior: 'instant' });
          })()`,
        );
        await settle(220);
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'scroll', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if (input.action === 'click_at') {
        const coords = await this.runIsolated<{ x: number; y: number }>(
          wc,
          `(() => {
            const rawX = ${Number(input.x)};
            const rawY = ${Number(input.y)};
            const x = rawX >= 0 && rawX <= 1 ? rawX * (window.innerWidth || 1280) : rawX;
            const y = rawY >= 0 && rawY <= 1 ? rawY * (window.innerHeight || 720) : rawY;
            return { x, y };
          })()`,
        );
        this.flashActionRipple(wc, coords.x, coords.y, undefined, this.actionOverlayText(wc, 'click'));
        await this.dispatchClickCoords(wc, coords.x, coords.y);
        await settle();
        if (wc.isLoading()) await this.waitForLoad(wc, 8_000, signal);
        const cdpBlocked = this.blockedNavigations.get(wc);
        this.blockedNavigations.delete(wc);
        if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'click_at', risk: 'draft', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if (input.action === 'hover_at') {
        this.flashActionRipple(wc, Math.round(input.x), Math.round(input.y), undefined, this.actionOverlayText(wc, 'hover'), false);
        const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
        wc.sendInputEvent({ type: 'mouseMove', x: Math.round(input.x * zoom), y: Math.round(input.y * zoom) });
        await settle(120);
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'hover_at', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      if (input.action === 'drag') {
        const resolvePoint = async (ref?: string, x?: number, y?: number): Promise<{ x: number; y: number } | null> => {
          if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
            return { x: Math.round(x), y: Math.round(y) };
          }
          if (ref) {
            const norm = normalizeRef(ref);
            const cachedNode = this.caches.get(target.tabId)?.nodes.find((n) => n.ref === norm);
            if (cachedNode?.bounds && cachedNode.bounds.width > 0 && cachedNode.bounds.height > 0) {
              const b = cachedNode.bounds;
              return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
            }
            const info = await this.runIsolated<EmbeddedDomInspectResult>(wc, buildEmbeddedDomScript({ op: 'inspect', ref: norm }));
            if (info?.found && info.center) return info.center;
          }
          return null;
        };
        const fromPt = await resolvePoint(input.fromRef, input.fromX, input.fromY);
        if (!fromPt) return fail('TARGET_NOT_FOUND', `Drag source "${input.fromRef ?? ''}" was not found.`);
        let toPt = await resolvePoint(input.toRef, input.toX, input.toY);
        if (!toPt && (typeof input.deltaX === 'number' || typeof input.deltaY === 'number')) {
          toPt = {
            x: Math.round(fromPt.x + (Number.isFinite(input.deltaX) ? Number(input.deltaX) : 0)),
            y: Math.round(fromPt.y + (Number.isFinite(input.deltaY) ? Number(input.deltaY) : 0)),
          };
        }
        if (!toPt) return fail('TARGET_NOT_FOUND', `Drag destination "${input.toRef ?? ''}" was not found.`);
        this.flashActionRipple(wc, fromPt.x, fromPt.y, undefined, this.actionOverlayText(wc, 'drag'));
        await this.dispatchDragCoords(wc, fromPt.x, fromPt.y, toPt.x, toPt.y, input.steps);
        this.flashActionRipple(wc, toPt.x, toPt.y, undefined, this.actionOverlayText(wc, 'drag'), false);
        await settle();
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: 'drag', risk: 'draft', durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }

      // Ref-based interactions: validate revision & locate element.
      const normalizedRef = 'ref' in input && input.ref ? normalizeRef(input.ref) : undefined;
      let inspected: EmbeddedDomInspectResult | undefined;
      const cdpPiercedTarget = normalizedRef
        ? this.caches.get(target.tabId)?.cdpTargets.get(normalizedRef)
        : undefined;
      if (cdpPiercedTarget) {
        const risk = await this.performCdpPiercedAction(wc, cdpPiercedTarget, input);
        await settle(220);
        if (wc.isLoading()) await this.waitForLoad(wc, 8_000, signal);
        const cdpBlocked = this.blockedNavigations.get(wc);
        this.blockedNavigations.delete(wc);
        if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);
        const observation = await observeResult();
        return {
          ok: true,
          receipt: { action: input.action, risk, durationMs: Date.now() - startedAt, verified: true, observation },
        };
      }
      if (normalizedRef) {
        inspected = await this.runIsolated<EmbeddedDomInspectResult>(
          wc,
          buildEmbeddedDomScript({ op: 'inspect', ref: normalizedRef }),
        );
        if (!inspected?.found) {
          const fresh = await this.observeInternal(target, sessionId, { maxNodes: policy?.maxNodes, visual: 'never' });
          return fail('TARGET_NOT_FOUND', `Element "${normalizedRef}" was not found on the current page.`, fresh);
        }
      }

      let risk: BrowserRiskLevel = 'draft';
      if (input.action === 'hover' && inspected?.center) {
        risk = 'read';
        this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, 'hover', inspected.name), false);
        const zoom = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
        wc.sendInputEvent({ type: 'mouseMove', x: Math.round(inspected.center.x * zoom), y: Math.round(inspected.center.y * zoom) });
      } else if (input.action === 'click' && inspected?.center && normalizedRef) {
        this.blockedNavigations.delete(wc);
        this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, 'click', inspected.name));
        if (inspected.tagName === 'LABEL' || inspected.kind && ['link', 'button', 'checkbox', 'radio'].includes(inspected.kind)) {
          // Semantic activation does not require the browser view to be presented or focused.
          const activated = await this.runIsolated<EmbeddedDomInspectResult>(
            wc, buildEmbeddedDomScript({ op: 'activate', ref: normalizedRef, scrollIntoView: true, forAction: 'click' }), true,
          );
          if (!activated?.found) return fail('TARGET_NOT_FOUND', 'The page control is unavailable or covered.');
        } else {
          await this.dispatchClickCoords(wc, inspected.center.x, inspected.center.y);
        }
      } else if (input.action === 'fill' && normalizedRef) {
        if (inspected?.center) {
          this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, 'fill', inspected.name));
        }
        const isCombo = inspected?.role === 'combobox';
        if (isCombo && inspected?.center) {
          await this.dispatchClickCoords(wc, inspected.center.x, inspected.center.y);
          await new Promise((r) => setTimeout(r, 140));
          const focusMoved = await this.runIsolated<boolean>(
            wc,
            `(() => {
              const target = document.querySelector('[data-xopc-ref="' + ${JSON.stringify(normalizedRef)} + '"]');
              const active = document.activeElement;
              if (!active || active === target) return false;
              const tag = String(active.tagName || '').toUpperCase();
              return tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable === true;
            })()`,
          ).catch(() => false);
          if (focusMoved) {
            await this.runIsolated(wc, `(() => { const a = document.activeElement; if (a && 'select' in a) a.select(); })()`).catch(() => {});
          } else {
            await this.runIsolated(wc, buildEmbeddedDomScript({ op: 'prepare_fill', ref: normalizedRef }));
          }
        } else {
          await this.runIsolated(wc, buildEmbeddedDomScript({ op: 'prepare_fill', ref: normalizedRef }));
        }
        if (input.value) {
          await wc.insertText(input.value);
        }
        if (input.submit) {
          wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
          wc.sendInputEvent({ type: 'char', keyCode: '\r' });
          wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
        }
      } else if (input.action === 'check' && inspected?.center && normalizedRef) {
        this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, input.checked ? 'check' : 'uncheck', inspected.name));
        const currentlyChecked = inspected.states?.includes('checked') === true;
        if (currentlyChecked !== input.checked) {
          if (inspected.kind === 'checkbox' || inspected.kind === 'radio') {
            const activated = await this.runIsolated<EmbeddedDomInspectResult>(
              wc, buildEmbeddedDomScript({ op: 'activate', ref: normalizedRef, scrollIntoView: true, forAction: 'check' }), true,
            );
            if (!activated?.found) return fail('TARGET_NOT_FOUND', 'The checkbox is unavailable or covered.');
          } else {
            await this.dispatchClickCoords(wc, inspected.center.x, inspected.center.y);
          }
        }
      } else if (input.action === 'select' && normalizedRef) {
        if (inspected?.center) {
          this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, 'select', inspected.name));
        }
        const applied = await this.runIsolated<{ ok: boolean; reason?: string }>(
          wc,
          buildEmbeddedDomScript({ op: 'apply_select', ref: normalizedRef, value: input.value }),
        );
        if (!applied?.ok) {
          // Try custom ARIA combobox visible option click fallback.
          const ariaOk = await this.runIsolated<boolean>(
            wc,
            `(() => {
              const needle = ${JSON.stringify(input.value.trim().toLowerCase())};
              const opts = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], li'));
              for (const el of opts) {
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || st.display === 'none' || st.visibility === 'hidden') continue;
                const txt = (el.textContent || '').trim().toLowerCase();
                if (txt === needle || txt.includes(needle)) { el.click(); return true; }
              }
              return false;
            })()`,
          );
          if (!ariaOk) {
            return fail('TARGET_NOT_FOUND', `Could not select "${input.value}" on ${input.ref}.`);
          }
        }
      } else if (input.action === 'press') {
        if (inspected?.center) await this.dispatchClickCoords(wc, inspected.center.x, inspected.center.y);
        const keyCode = input.key === 'Enter' ? 'Return' : input.key;
        wc.sendInputEvent({ type: 'keyDown', keyCode });
        if (input.key.length === 1 || input.key === 'Enter') {
          wc.sendInputEvent({ type: 'char', keyCode: input.key === 'Enter' ? '\r' : input.key });
        }
        wc.sendInputEvent({ type: 'keyUp', keyCode });
      } else if (input.action === 'upload' && normalizedRef) {
        const dbg = wc.debugger;
        if (!dbg) return fail('DRIVER_UNAVAILABLE', 'CDP debugger unavailable for file upload.');
        if (!dbg.isAttached()) dbg.attach('1.3');
        let uploadedDirectly = false;
        if (inspected?.tagName === 'INPUT') {
          const docNode = await dbg.sendCommand('DOM.getDocument', { depth: 1 }) as { root: { nodeId: number } };
          const q = await dbg.sendCommand('DOM.querySelector', {
            nodeId: docNode.root.nodeId,
            selector: `[data-xopc-ref="${normalizedRef}"]`,
          }) as { nodeId?: number };
          if (q.nodeId) {
            await dbg.sendCommand('DOM.setFileInputFiles', { nodeId: q.nodeId, files: input.paths });
            uploadedDirectly = true;
          }
        }
        if (!uploadedDirectly) {
          if (!inspected?.center) return fail('TARGET_NOT_FOUND', `Upload target "${input.ref}" not found.`);
          this.flashActionRipple(wc, inspected.center.x, inspected.center.y, inspected.bounds, this.actionOverlayText(wc, 'upload', inspected.name));
          const transport = {
            send: <T = unknown>(method: string, params?: Record<string, unknown>) =>
              dbg.sendCommand(method, params ?? {}) as Promise<T>,
            onEvent: (handler: (method: string, params: unknown) => void) => {
              const listener = (_ev: Electron.Event, method: string, params: unknown) => handler(method, params);
              dbg.on('message', listener);
              return () => { dbg.removeListener?.('message', listener); };
            },
          };
          const res = await cdpUploadViaFileChooser(
            transport,
            () => this.dispatchClickCoords(wc, inspected.center!.x, inspected.center!.y),
            input.paths,
          );
          if (!res.ok) return fail('TARGET_NOT_FOUND', res.error || `Upload target "${input.ref}" did not open a file chooser.`);
        }
      }

      await settle();
      if (wc.isLoading()) await this.waitForLoad(wc, 8_000, signal);
      const cdpBlocked = this.blockedNavigations.get(wc);
      this.blockedNavigations.delete(wc);
      if (cdpBlocked) return fail(cdpBlocked.code, cdpBlocked.reason);

      await this.updateFloatingPill(wc, label);
      const observation = await observeResult();
      return {
        ok: true,
        receipt: {
          action: input.action,
          risk,
          durationMs: Date.now() - startedAt,
          verified: true,
          observation,
        },
      };
    } catch (error) {
      return fail(
        signal?.aborted ? 'ABORTED' : 'DRIVER_UNAVAILABLE',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
