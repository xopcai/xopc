import {
  browserDom,
  buildAgentOverlayScript,
  buildAgentOverlayVisibilityScript,
  buildQueryDomScript,
  buildWebMcpExecuteScript,
  filterNetworkEntries,
  isCapturableNetworkResponse,
  MAX_BUFFERED_NETWORK_ENTRIES,
  normalizeQueryDomOptions,
  redactBrowserUrl,
  REMOTE_FOCUS_PROBE_SCRIPT,
  resolveBrowserEnvironment,
  resolveViewportSpec,
  sanitizeNetworkBody,
  sanitizeQueryDomItems,
  sanitizeWebMcpOutput,
  WEBMCP_DISCOVER_SCRIPT,
  type AgentOverlayTargetRect,
  type BrowserEnvironmentConfig,
  type BrowserNetworkEntry,
  type BrowserWebMcpTool,
  type ManagedViewportPreset,
  type RawQueryDomEvalResult,
  type RawWebMcpExecResult,
  type RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { credentialFillScript, totpFillScript } from '../vault/fill-script.js';
import type {
  BrowserActionInput,
  BrowserControlError,
  BrowserControlResult,
  BrowserExtractedText,
  BrowserExtractInput,
  BrowserNavigateInput,
  BrowserNode,
  BrowserObservation,
  BrowserObservationDownload,
  BrowserObservationViewport,
  BrowserObserveInput,
  BrowserRiskLevel,
  BrowserTab,
  BrowserTabsInput,
} from '@xopcai/browser-control-contract';
import type { Browser, BrowserContext, CDPSession, ElementHandle, Frame, Page } from 'playwright-core';

import { writeTextAtomic } from '../../infra/write-file-atomic.js';
import { verifyBrowserExpectation } from '../verification/expectation.js';
import { useBrowserProfile } from '../profile-storage.js';
import { containsApiKeyPattern } from '../url-policy.js';
import { EXPECTATION_SETTLE_MS, hasPageCondition, waitForPageCondition, withExpectedText } from './page-condition.js';
import { actionFingerprint, approvalDestination, inspectApprovalTarget, readApprovedUploadFiles } from './playwright-action-approval.js';
import { buildInspectPointTargetScript, type PointTargetInspection } from './point-guard.js';
import { createChromiumWebRtcPublisher } from '../media/chromium-webrtc-publisher.js';
import type {
  BrowserCreateSessionOptions,
  BrowserDriver,
  BrowserOverlayStatus,
  ManagedWebRtcPublisherCallbacks,
  ManagedWebRtcPublisherSession,
  BrowserInteractiveInput,
  BrowserPrimitiveInput,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
} from './browser-driver.js';
import {
  normalizeAxRef,
  observePiercedCdpNodes,
  performCdpPiercedAction,
  type CdpPiercedTarget,
} from './cdp-ax-pierce.js';

export interface PlaywrightConnection {
  browser: Browser;
  context?: BrowserContext;
  release?: () => Promise<void>;
}

export interface PlaywrightDriverOptions {
  connect: () => Promise<PlaywrightConnection>;
  activityDriver?: 'cdp' | 'remote';
  isolateSessions?: boolean;
  maxNodes: number;
  maxCharacters: number;
  visualFallback: boolean;
  actionTimeoutMs: number;
  downloadsDir?: string;
  /** Optional path to persist cookies/localStorage across isolated built-in Playwright sessions (e.g. after human takeover login). */
  storageStatePath?: string;
  /** Optional locale, timezone, and Accept-Language fidelity settings for isolated Playwright contexts. */
  environment?: BrowserEnvironmentConfig;
  /** Optional network-level URL policy hook invoked before every navigation/redirect request. */
  validateNavigationUrl?: (url: string) => { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string } | null;
}

interface PageState {
  id: string;
  page: Page;
  documentId: string;
  documentMarker: string;
  revision: number;
  refs: Map<string, ElementHandle<any>>;
  knownRefs: Set<string>;
  lastNodes: BrowserNode[];
  consoleErrors: string[];
  failedRequests: string[];
  dialogs: string[];
  downloads: BrowserObservationDownload[];
  pendingDownloads: Set<Promise<void>>;
  networkEntries: BrowserNetworkEntry[];
  networkOrigin?: string;
  pendingNetworkReads: Set<Promise<void>>;
  cdpTargets: Map<string, CdpPiercedTarget>;
  cdpMainSession?: CDPSession;
  cdpFrameSessions: WeakMap<Frame, CDPSession>;
  blockedNavigation?: { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string };
  approvedNavigationOrigin?: string;
  approvedFormPost?: { url: string; body: string; dispatched: boolean; signal?: AbortSignal };
  navigationGuardAttached?: boolean;
  lastTitle?: string;
  noClosedShadowMarker?: string;
  webMcpCache?: { documentMarker: string; tools: BrowserWebMcpTool[] };
}

function invalidatePageRefs(state: PageState): void {
  state.refs.clear();
  state.knownRefs.clear();
  state.cdpTargets.clear();
  state.lastNodes = [];
  state.documentMarker = '';
  state.revision = 0;
  state.noClosedShadowMarker = undefined;
  state.webMcpCache = undefined;
}

interface SessionState {
  context: BrowserContext;
  activeTabId: string;
  tabs: Map<string, PageState>;
  viewportPreset: ManagedViewportPreset;
  viewportVersion: number;
}

const FOCUS_PROBE_EXPR = REMOTE_FOCUS_PROBE_SCRIPT;

function containsUnsafeApprovalText(value: string): boolean {
  return containsApiKeyPattern(value) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
}

const MAX_DIAGNOSTICS = 20;

/**
 * Self-contained browser-side observation function stored as a string so
 * bundlers/transpilers (tsx/esbuild keepNames) never inject Node helpers like `__name`.
 */
const OBSERVE_PAGE_FN = `((opts) => {
  const maxNodes = opts.maxNodes;
  const maxCharacters = opts.maxCharacters;
  const root = globalThis;
  const doc = root.document;
  const SENSITIVE_PARAM_RE = /^(?:access_?token|id_?token|refresh_?token|auth(?:_?token)?|token|code|state|session(?:_?id)?|sid|api_?key|key|secret|password|passwd|pwd|jwt|sig|signature|credential|csrf|xsrf|nonce|otp|ticket)$/i;
  const SENSITIVE_FIELD_RE = /cc-|one-time-code|transaction-|password|passwd|token|secret|otp|cvv|cvc|card.?number|security.?code|captcha|verify.?code|验证码|密码|口令|银行卡|卡号|安全码|支付密码/i;
  const UNIFIED_SELECTOR = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'textarea', 'select', 'summary',
    '[contenteditable=""]', '[contenteditable="true"]', '[contenteditable="plaintext-only"]',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="combobox"]',
    '[role="textbox"]', '[role="searchbox"]', '[role="menuitem"]', '[role="option"]', '[role="tab"]',
    '[role="switch"]', '[role="feed"]', '[role="dialog"] [role="gridcell"]', '[tabindex]:not([tabindex="-1"])',
    'h1', 'h2', 'h3', 'label', 'output', '[role="status"]', '[role="alert"]',
  ].join(',');

  function normalize(value, limit) {
    return String(value ?? '').trim().replace(/\\s+/g, ' ').slice(0, limit || 240);
  }

  function redactHref(raw) {
    if (!raw) return undefined;
    try {
      const parsed = new URL(raw, root.location && root.location.href);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
      parsed.username = '';
      parsed.password = '';
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (SENSITIVE_PARAM_RE.test(key)) parsed.searchParams.set(key, '[REDACTED]');
      }
      return parsed.toString().slice(0, 2048);
    } catch {
      return undefined;
    }
  }

  function isVisible(el) {
    if (!el.isConnected) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || root;
    const style = win.getComputedStyle ? win.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getRole(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'H1' || tag === 'H2' || tag === 'H3') return 'heading';
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
      return 'textbox';
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return 'textbox';
    return 'text';
  }

  function getName(el) {
    const ownerDoc = el.ownerDocument || doc;
    const labelledBy = el.getAttribute('aria-labelledby');
    const labelText = labelledBy
      ? String(labelledBy).split(/\\s+/).map((id) => (ownerDoc.getElementById(id) && ownerDoc.getElementById(id).textContent) || '').join(' ')
      : '';
    const directLabel = (el.labels && el.labels[0] && el.labels[0].textContent) || '';
    const type = String(el.type || '').toLowerCase();
    const buttonValue = (type === 'submit' || type === 'button' || type === 'reset') ? (el.value || '') : '';
    const renderedText = typeof el.innerText === 'string' ? el.innerText : (el.textContent || '');
    const imageLabel = el.tagName === 'A' && !renderedText.trim()
      ? Array.from(el.querySelectorAll('img[alt]')).find(image => image.alt.trim() && isVisible(image))?.alt
      : '';
    return normalize(
      labelText
      || el.getAttribute('aria-label')
      || directLabel
      || el.getAttribute('alt')
      || el.getAttribute('placeholder')
      || (el.tagName === 'INPUT' && buttonValue)
      || renderedText.trim()
      || imageLabel
      || el.getAttribute('title')
      || buttonValue
      || '',
      240,
    );
  }

  function getTableFieldContext(el, tag, name) {
    if (name || !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return '';
    const cell = el.closest('td,th');
    const row = cell && cell.parentElement;
    const table = cell && cell.closest('table');
    if (!row || !row.cells || !table || !table.tHead) return '';
    const unmerged = (cells) => Array.from(cells).every((item) => item.colSpan === 1 && item.rowSpan === 1);
    if (!unmerged(row.cells)) return '';
    const headerRows = Array.from(table.tHead.rows).filter((candidate) => candidate !== row
      && candidate.cells.length === row.cells.length && unmerged(candidate.cells)
      && Array.from(candidate.cells).every((item) => item.tagName === 'TH' && item.getAttribute('scope') !== 'row'));
    if (headerRows.length !== 1) return '';
    const header = headerRows[0].cells[cell.cellIndex];
    return header && isVisible(header) ? normalize(header.innerText || header.textContent, 100) : '';
  }

  function isSensitive(el) {
    const type = String(el.type || '').toLowerCase();
    if (type === 'password' || type === 'file' || type === 'hidden') return true;
    const signals = [
      el.autocomplete || el.getAttribute('autocomplete') || '',
      el.name || el.getAttribute('name') || '',
      el.id || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('placeholder') || '',
      getName(el),
    ].join(' ');
    return SENSITIVE_FIELD_RE.test(signals);
  }

  function deepActive() {
    let active = doc.activeElement;
    while (active) {
      if (active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
        continue;
      }
      if (String(active.tagName || '').toUpperCase() === 'IFRAME') {
        try {
          const frameActive = active.contentDocument && active.contentDocument.activeElement;
          if (frameActive && frameActive !== active) {
            active = frameActive;
            continue;
          }
        } catch {
          break;
        }
      }
      break;
    }
    return active;
  }

  const collected = [];
  const seen = new Set();
  const visitedContainers = new Set([doc]);
  const queue = [doc];
  const maxScan = maxNodes * 5;
  while (queue.length > 0 && collected.length < maxScan) {
    const container = queue.shift();
    for (const el of Array.from(container.querySelectorAll(UNIFIED_SELECTOR))) {
      if (!seen.has(el)) {
        seen.add(el);
        collected.push(el);
        if (collected.length >= maxScan) break;
      }
    }
    for (const el of Array.from(container.querySelectorAll('*'))) {
      if (
        el.shadowRoot
        && !visitedContainers.has(el.shadowRoot)
        && el.id !== 'xopc-agent-overlay-host'
        && el.id !== 'xopc-element-picker-host'
        && !el.hasAttribute?.('data-xopc-overlay')
      ) {
        visitedContainers.add(el.shadowRoot);
        queue.push(el.shadowRoot);
      }
      if (String(el.tagName || '').toUpperCase() === 'IFRAME') {
        try {
          const frameDoc = el.contentDocument;
          if (frameDoc && !visitedContainers.has(frameDoc)) {
            visitedContainers.add(frameDoc);
            queue.push(frameDoc);
          }
        } catch {
          // Cross-origin iframe
        }
      }
    }
  }

  const docEl = doc.documentElement;
  const vpWidth = Math.round(root.innerWidth || (docEl && docEl.clientWidth) || 1280);
  const vpHeight = Math.round(root.innerHeight || (docEl && docEl.clientHeight) || 720);
  // A long feed can exhaust the scan before a visible sidebar or a portal dialog.
  // Bound the extra layout reads independently of the page and keep the output budget.
  if (collected.length >= maxScan) {
    for (const landmark of ['dialog[open], [role="dialog"], [aria-modal="true"]', 'aside, [role="complementary"]', 'nav, [role="navigation"]']) {
      let checked = 0;
      let added = 0;
      for (const region of Array.from(doc.querySelectorAll(landmark)).slice(0, 8)) {
        if (region.closest('footer, [role="contentinfo"], [inert], [aria-hidden="true"]')) continue;
        for (const el of region.querySelectorAll(UNIFIED_SELECTOR)) {
          if (++checked > 64 || added >= 12) break;
          if (seen.has(el) || el.closest('[inert], [aria-hidden="true"]') || !isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.bottom <= 0 || r.top >= vpHeight || r.right <= 0 || r.left >= vpWidth) continue;
          seen.add(el);
          collected.push(el);
          added++;
        }
        if (checked >= 64 || added >= 12) break;
      }
    }
  }
  let scrollY = Math.round(root.scrollY || (docEl && docEl.scrollTop) || 0);
  let scrollHeight = Math.round(Math.max((docEl && docEl.scrollHeight) || 0, (doc.body && doc.body.scrollHeight) || 0, vpHeight));
  let viewportHeightForScroll = vpHeight;
  // For split-pane / map apps (e.g. Google Maps [role="feed"]), report the primary scrollable container's telemetry when the window itself doesn't scroll.
  if (scrollHeight <= vpHeight + 20 && doc.querySelector) {
    let scroller = doc.querySelector('[role="feed"]');
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 60) {
      scroller = null;
      let bestArea = 0;
      for (const cand of Array.from(doc.querySelectorAll('main, [role="main"], section, div'))) {
        if (cand.scrollHeight <= cand.clientHeight + 80) continue;
        const rect = cand.getBoundingClientRect();
        if (rect.width < 180 || rect.height < 200) continue;
        const style = root.getComputedStyle ? root.getComputedStyle(cand) : null;
        if (!style || !/(auto|scroll)/.test(style.overflowY)) continue;
        const area = rect.width * rect.height;
        if (area > bestArea) {
          bestArea = area;
          scroller = cand;
        }
      }
    }
    if (scroller) {
      scrollY = Math.round(scroller.scrollTop || 0);
      scrollHeight = Math.round(scroller.scrollHeight || vpHeight);
      viewportHeightForScroll = Math.round(scroller.clientHeight || vpHeight);
    }
  }
  const maxScroll = Math.max(1, scrollHeight - viewportHeightForScroll);
  const scrollPercent = scrollHeight <= viewportHeightForScroll ? 100 : Math.min(100, Math.max(0, Math.round((scrollY / maxScroll) * 100)));
  const viewport = { width: vpWidth, height: vpHeight, scrollY, scrollHeight, scrollPercent };

  // Keep modal actions first and reserve room for visible navigation above long lists.
  const dialogActionEls = [];
  const dialogGridEls = [];
  const inVpPrimary = [];
  const offVpPrimary = [];
  const chromeEls = [];
  const visibleChromeEls = [];
  for (const el of collected) {
    const inDialog = Boolean(el.closest && el.closest('dialog[open], [role="dialog"], [aria-modal="true"]'));
    if (inDialog) {
      if (el.getAttribute && el.getAttribute('role') === 'gridcell') dialogGridEls.push(el);
      else dialogActionEls.push(el);
      continue;
    }
    const inChrome = Boolean(el.closest && el.closest('nav, footer, [role="navigation"], [role="contentinfo"]'))
      && !Boolean(el.closest && el.closest('main, article, [role="main"], [role="search"]'));
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (inChrome) {
      chromeEls.push(el);
      if (visibleChromeEls.length < 12 && el.ownerDocument === doc && r && r.bottom > 0 && r.top < vpHeight
          && r.right > 0 && r.left < vpWidth
          && !el.closest('footer, [role="contentinfo"], [aria-hidden="true"], [inert]') && isVisible(el)) {
        visibleChromeEls.push(el);
      }
      continue;
    }
    if (r && r.bottom >= -20 && r.top <= vpHeight + 20) inVpPrimary.push(el);
    else offVpPrimary.push(el);
  }
  const visibleDialog = dialogActionEls.some(isVisible) || dialogGridEls.some(isVisible);
  const promotedChrome = visibleDialog ? [] : visibleChromeEls;
  const promotedSet = new Set(promotedChrome);
  const primaryPrefix = Math.min(24, Math.floor(maxNodes / 2));
  const orderedCollected = dialogActionEls
    .concat(inVpPrimary.slice(0, primaryPrefix))
    .concat(promotedChrome)
    .concat(inVpPrimary.slice(primaryPrefix))
    .concat(dialogGridEls.slice(0, 45))
    .concat(offVpPrimary)
    .concat(chromeEls.filter(el => !promotedSet.has(el)).slice(0, 35 - promotedChrome.length));

  const refMap = root.__xopcRefMap instanceof Map ? root.__xopcRefMap : (root.__xopcRefMap = new Map());
  refMap.clear();
  const active = deepActive();
  const usedRefs = new Set();
  const nodes = [];
  const capturedTexts = new Set();
  const seenHrefLabels = new Set();
  let interactiveCount = 0;
  let characters = 0;

  for (const el of orderedCollected) {
    if (nodes.length >= maxNodes) break;
    if (!isVisible(el)) continue;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'LABEL' && (el.control || (el.querySelector && el.querySelector('input,select,textarea')))) continue;
    const role = getRole(el);
    const name = getName(el);
    const tableField = getTableFieldContext(el, tag, name);
    const sensitive = isSensitive(el) || SENSITIVE_FIELD_RE.test(tableField);
    let value;
    if (!sensitive) {
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        const rawVal = String(el.value ?? '');
        if (rawVal) value = rawVal.slice(0, 500);
      } else {
        const ce = el.getAttribute('contenteditable');
        if (ce === '' || ce === 'true' || ce === 'plaintext-only') {
          const rawVal = normalize(el.innerText || el.textContent || '', 500);
          if (rawVal) value = rawVal;
        }
      }
    }
    if (!name && !value && (role === 'text' || role === 'heading')) continue;

    const href = tag === 'A' ? redactHref(el.href) : undefined;
    // Skip duplicate identical links (e.g. image card + title link to same href with same label).
    if (href && name) {
      const dedupeKey = href + '|' + name;
      if (seenHrefLabels.has(dedupeKey)) continue;
      seenHrefLabels.add(dedupeKey);
    }

    const existing = el.getAttribute('data-xopc-ref');
    let ref = existing && /^xopc-e\\d+$/.test(existing) && !usedRefs.has(existing)
      ? existing
      : 'xopc-e' + (root.__xopcRefCounter = (root.__xopcRefCounter || 0) + 1);
    if (ref !== existing) el.setAttribute('data-xopc-ref', ref);
    usedRefs.add(ref);
    if (typeof WeakRef === 'function') refMap.set(ref, new WeakRef(el));

    const states = [];
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if (el.checked || el.getAttribute('aria-checked') === 'true') states.push('checked');
    if (active === el) states.push('focused');
    if (el.getAttribute('aria-expanded') === 'true') states.push('expanded');
    if (el.getAttribute('aria-selected') === 'true') states.push('selected');
    const pressed = el.getAttribute('aria-pressed');
    if (pressed === 'true') states.push('pressed');
    if (pressed === 'false') states.push('not-pressed');
    if (pressed === 'mixed') states.push('mixed-pressed');
    if (sensitive) states.push('sensitive');
    if ((tag === 'BUTTON' || tag === 'INPUT') && String(el.type || '').toLowerCase() === 'submit') {
      states.push('submit');
    } else if (tag === 'BUTTON' && !el.hasAttribute('type') && el.closest && el.closest('form')) {
      states.push('submit');
    }
    if (states.includes('submit') && el.form
      && (el.getAttribute('formmethod') || el.form.method).toLowerCase() === 'get') states.push('get-form');

    const description = el.getAttribute('aria-description') || (tableField ? 'Table column: ' + tableField : undefined);
    const size = name.length + (value ? value.length : 0) + (description ? description.length : 0);
    if (characters + size > maxCharacters && nodes.length > 0) break;
    characters += size;

    const rect = el.getBoundingClientRect();
    if (role !== 'text' && role !== 'heading' && role !== 'status' && role !== 'alert') interactiveCount += 1;
    if (name) capturedTexts.add(name);
    const node = {
      ref,
      role,
      name,
      states,
      bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    };
    if (value !== undefined) node.value = value;
    if (description) node.description = description;
    if (href) node.href = href;
    nodes.push(node);
  }

  // Modern SPA-friendly viewport-prioritized text extraction via TreeWalker:
  // captures prices, IPA pronunciations, standings tables, image pods, specs, and article copy even inside <span>/<div>.
  const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE', 'HEAD', 'TITLE', 'OPTION', 'SELECT']);
  // Group <td>/<th> under their parent <tr> so HTML tables stay intact as single structured rows ("col1 | col2 | ...").
  const BLOCK_TAGS = new Set(['P', 'LI', 'TR', 'DD', 'DT', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'FIGCAPTION']);
  const DECORATIVE_ALT_RE = /^(icon|logo|avatar|image|photo|picture|thumbnail|banner|spacer|close|menu|search|arrow|chevron|star|rating)$/i;
  const inViewportTexts = [];
  const offViewportTexts = [];
  const seenExcerpt = new Set();

  function pushExcerptLine(text, el) {
    if (!text || text.length < 2) return;
    if (capturedTexts.has(text) || seenExcerpt.has(text)) return;
    seenExcerpt.add(text);
    const rect = el.getBoundingClientRect();
    if (rect.bottom >= -40 && rect.top <= vpHeight + 40) {
      inViewportTexts.push(text);
    } else {
      offViewportTexts.push(text);
    }
  }

  function collectTextFromRoot(containerDoc) {
    const contentRoot = (containerDoc.querySelector && (containerDoc.querySelector('[role="feed"], main, [role="main"], article') || containerDoc.body)) || containerDoc;
    if (!contentRoot || !containerDoc.createTreeWalker) return;
    const walker = containerDoc.createTreeWalker(contentRoot, 4 /* NodeFilter.SHOW_TEXT */);
    const blockBuckets = new Map();
    const blockOrder = [];
    let textNode;
    let scanned = 0;
    while ((textNode = walker.nextNode()) && scanned < 3000) {
      scanned += 1;
      const raw = textNode.nodeValue;
      if (!raw || !raw.trim()) continue;
      const parent = textNode.parentElement;
      if (!parent) continue;
      const pTag = String(parent.tagName || '').toUpperCase();
      if (SKIP_TEXT_TAGS.has(pTag)) continue;
      if (parent.closest && parent.closest('select, nav, footer, script, style, noscript, [aria-hidden="true"]')) continue;
      if (!isVisible(parent)) continue;
      // Group table cells under their enclosing <tr>, and inline spans under their nearest block parent.
      const enclosingRow = parent.closest && parent.closest('tr');
      let block = enclosingRow || parent;
      if (!enclosingRow) {
        let depth = 0;
        while (block.parentElement && depth < 4 && !BLOCK_TAGS.has(String(block.tagName || '').toUpperCase())) {
          block = block.parentElement;
          depth += 1;
        }
      }
      let bucket = blockBuckets.get(block);
      if (!bucket) {
        bucket = [];
        blockBuckets.set(block, bucket);
        blockOrder.push(block);
      }
      const trimmed = raw.trim();
      if (enclosingRow) {
        const cell = parent.closest && parent.closest('td, th');
        const prevCell = bucket._lastCell;
        if (prevCell && cell && prevCell !== cell) bucket.push('|');
        bucket._lastCell = cell;
      }
      bucket.push(trimmed);
    }
    for (const block of blockOrder) {
      const text = normalize(blockBuckets.get(block).join(' '), 450);
      pushExcerptLine(text, block);
    }
    // Capture informative image alt text (e.g. Wolfram Alpha pods) and [role="img"][aria-label] ratings (e.g. Google Maps/Amazon stars).
    if (contentRoot.querySelectorAll) {
      let imgCount = 0;
      for (const img of Array.from(contentRoot.querySelectorAll('img[alt], [role="img"][aria-label]'))) {
        if (imgCount >= 40) break;
        if (img.closest && img.closest('nav, footer, header, [aria-hidden="true"]')) continue;
        if (!isVisible(img)) continue;
        const rawLabel = img.tagName === 'IMG' ? img.getAttribute('alt') : img.getAttribute('aria-label');
        const alt = normalize(rawLabel || '', 240);
        if (!alt || alt.length < 2 || DECORATIVE_ALT_RE.test(alt)) continue;
        imgCount += 1;
        pushExcerptLine('[img: ' + alt + ']', img);
      }
    }
  }

  for (const container of visitedContainers) {
    if (container && container.nodeType === 9) collectTextFromRoot(container);
  }
  const excerptParts = [];
  let excerptChars = 0;
  const MAX_EXCERPT = 4000;
  for (const text of inViewportTexts.concat(offViewportTexts)) {
    if (excerptChars >= MAX_EXCERPT) break;
    excerptParts.push(text);
    excerptChars += text.length + 1;
  }
  const textExcerpt = excerptParts.length > 0 ? excerptParts.join('\\n').slice(0, MAX_EXCERPT) : undefined;

  return { nodes, interactiveCount, textExcerpt, viewport };
})`;

/**
 * Full-page or container structured text extraction stored as a string (esbuild/tsx __name-safe).
 * Lets the agent read long articles, rankings, tables, and [role="feed"] sidebars in one step.
 */
const EXTRACT_PAGE_FN = `((opts) => {
  const root = globalThis;
  const doc = root.document;
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE', 'HEAD', 'TITLE', 'OPTION', 'SELECT']);
  const BLOCK_TAGS = new Set(['P', 'LI', 'TR', 'DD', 'DT', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'FIGCAPTION']);
  const DECORATIVE_ALT_RE = /^(icon|logo|avatar|image|photo|picture|thumbnail|banner|spacer|close|menu|search|arrow|chevron|star|rating)$/i;
  const LABELED_IMAGE_SELECTOR = 'img[alt], [role="img"][aria-label]';
  const normalize = (v, lim) => String(v ?? '').trim().replace(/\\s+/g, ' ').slice(0, lim || 800);
  const isVis = (el) => {
    if (!el) return false;
    const style = root.getComputedStyle ? root.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  };

  let targetRoot = null;
  if (opts.ref) {
    targetRoot = (root.__xopcRefMap && root.__xopcRefMap.get(opts.ref) && root.__xopcRefMap.get(opts.ref).deref())
      || doc.querySelector('[data-xopc-ref="' + opts.ref + '"]');
  }
  if (!targetRoot) {
    const main = doc.querySelector('main, [role="main"]');
    const articles = Array.from((main || doc).querySelectorAll('article')).filter(article =>
      isVis(article) && !article.parentElement?.closest('article'));
    targetRoot = doc.querySelector('[role="feed"]') || (articles.length === 1 ? articles[0] : main) || doc.body || doc.documentElement;
  }
  if (!targetRoot || !doc.createTreeWalker) {
    return { text: '', totalChars: 0, offset: 0, returnedChars: 0, hasMore: false };
  }

  const headingLabel = normalize(opts.beforeHeading, 120).toLowerCase();
  const boundary = headingLabel && Array.from(targetRoot.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'))
    .find(heading => normalize(heading.textContent).toLowerCase() === headingLabel && isVis(heading)
      && !heading.closest('[aria-hidden="true"], [hidden]'));
  const reachedBoundary = (node) => boundary && Boolean(boundary.compareDocumentPosition(node) & 4 /* DOCUMENT_POSITION_FOLLOWING */);
  const maxSourceChars = 512_000;
  let remainingChars = maxSourceChars;

  const walker = doc.createTreeWalker(targetRoot, 5 /* SHOW_ELEMENT | SHOW_TEXT */, {
    acceptNode(node) {
      return node.nodeType === 3 || node.matches(LABELED_IMAGE_SELECTOR) ? 1 /* FILTER_ACCEPT */ : 3 /* FILTER_SKIP */;
    },
  });
  const blockBuckets = new Map();
  const blockOrder = [];
  const emittedImages = new WeakSet();
  let imageCount = 0;
  let node;
  let scanned = 0;
  while (scanned < 12000 && remainingChars > 0 && (node = walker.nextNode())) {
    if (reachedBoundary(node)) break;
    scanned += 1;
    const isImage = node.nodeType === 1;
    const parent = isImage ? node : node.parentElement;
    if (!parent) continue;
    const pTag = String(parent.tagName || '').toUpperCase();
    if (!isImage && SKIP_TAGS.has(pTag)) continue;
    if (!opts.ref && parent.closest && parent.closest('select, nav, footer, script, style, noscript, [aria-hidden="true"]')) continue;
    if (!opts.ref && isImage && parent.closest('header')) continue;
    if (!isVis(parent)) continue;
    let raw;
    if (isImage) {
      if (imageCount >= 40) continue;
      const alt = normalize(pTag === 'IMG' ? parent.getAttribute('alt') : parent.getAttribute('aria-label'), 240);
      if (alt.length < 2 || DECORATIVE_ALT_RE.test(alt)) continue;
      raw = '[img: ' + alt + ']';
      emittedImages.add(parent);
      imageCount += 1;
    } else {
      if (emittedImages.has(parent.closest(LABELED_IMAGE_SELECTOR))) continue;
      raw = node.nodeValue;
    }
    if (!raw || !raw.trim()) continue;
    const enclosingRow = parent.closest && parent.closest('tr');
    let block = enclosingRow || parent;
    if (!enclosingRow) {
      let depth = 0;
      while (block.parentElement && depth < 4 && !BLOCK_TAGS.has(String(block.tagName || '').toUpperCase())) {
        block = block.parentElement;
        depth += 1;
      }
    }
    let bucket = blockBuckets.get(block);
    if (!bucket) {
      bucket = [];
      blockBuckets.set(block, bucket);
      blockOrder.push(block);
    }
    const trimmed = raw.trim().slice(0, remainingChars);
    remainingChars -= trimmed.length;
    if (enclosingRow) {
      const cell = parent.closest && parent.closest('td, th');
      const prevCell = bucket._lastCell;
      if (prevCell && cell && prevCell !== cell) bucket.push('|');
      bucket._lastCell = cell;
    }
    bucket.push(trimmed);
  }

  const lines = [];
  const seenByItem = new Map();
  for (const block of blockOrder) {
    const tag = String(block.tagName || '').toUpperCase();
    const rawText = normalize(blockBuckets.get(block).join(' '), maxSourceChars);
    if (!rawText || rawText.length < 2) continue;
    const prefix = tag === 'H1' ? '# ' : tag === 'H2' ? '## ' : tag === 'H3' ? '### ' : '';
    const line = prefix + rawText;
    const item = block.closest('article, li, tr, [role="listitem"], [role="row"]') || targetRoot;
    let seen = seenByItem.get(item);
    if (!seen) {
      seen = new Set();
      seenByItem.set(item, seen);
    }
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }

  // Optional in-page search filter (case-insensitive, returns matching lines +/- 2 context lines).
  let filteredLines = lines;
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  if (query) {
    const terms = query.toLowerCase().split(/\\s+/).filter(Boolean);
    const keepIdx = new Set();
    for (let i = 0; i < lines.length; i += 1) {
      const lower = lines[i].toLowerCase();
      if (terms.every((t) => lower.includes(t))) {
        for (let k = Math.max(0, i - 5); k <= Math.min(lines.length - 1, i + 5); k += 1) {
          keepIdx.add(k);
        }
      }
    }
    const sorted = Array.from(keepIdx).sort((a, b) => a - b);
    filteredLines = [];
    for (let j = 0; j < sorted.length; j += 1) {
      if (j > 0 && sorted[j] > sorted[j - 1] + 1) filteredLines.push('---');
      filteredLines.push(lines[sorted[j]]);
    }
  }

  // Report scrollable telemetry for the extracted container (e.g. Google Maps [role="feed"]) or document.
  let scrollInfo;
  const scroller = targetRoot.scrollHeight > targetRoot.clientHeight + 40
    ? targetRoot
    : (doc.documentElement && doc.documentElement.scrollHeight > (root.innerHeight || 720) + 40 ? doc.documentElement : null);
  if (scroller) {
    const isDoc = scroller === doc.documentElement;
    const sY = Math.round(isDoc ? (root.scrollY || scroller.scrollTop || 0) : (scroller.scrollTop || 0));
    const vpH = Math.round(isDoc ? (root.innerHeight || scroller.clientHeight || 720) : (scroller.clientHeight || 720));
    const sH = Math.round(scroller.scrollHeight || vpH);
    const maxS = Math.max(1, sH - vpH);
    scrollInfo = {
      scrollY: sY,
      scrollHeight: sH,
      viewportHeight: vpH,
      scrollPercent: sH <= vpH ? 100 : Math.min(100, Math.max(0, Math.round((sY / maxS) * 100))),
    };
  }

  const fullText = filteredLines.join('\\n');
  const totalChars = fullText.length;
  const offset = Math.min(totalChars, Math.max(0, Number(opts.offset) || 0));
  const maxChars = Math.min(16000, Math.max(500, Number(opts.maxChars) || 10000));
  const slice = fullText.slice(offset, offset + maxChars);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < totalChars;
  return {
    text: slice,
    ...(query ? { query } : {}),
    ...(boundary ? { stoppedBeforeHeading: normalize(boundary.textContent) } : {}),
    ...(scanned >= 12000 || remainingChars === 0 ? { sourceTruncated: true } : {}),
    totalChars,
    offset,
    returnedChars: slice.length,
    hasMore,
    ...(hasMore ? { nextOffset } : {}),
    ...(scrollInfo ? { scroll: scrollInfo } : {}),
  };
})`;

export class PlaywrightDriver implements BrowserDriver {
  readonly kind = 'playwright' as const;

  private connection: PlaywrightConnection | null = null;
  private sessions = new Map<string, SessionState>();
  private sessionOverlayZh = new Map<string, boolean>();
  private sessionOverlayListeners = new Map<string, Set<(status: BrowserOverlayStatus) => void>>();
  private screencastActiveSessions = new Set<string>();
  private cleanCapturePages = new WeakMap<Page, number>();
  private touchCdpSessions = new WeakMap<Page, Promise<CDPSession>>();
  private observationRevision = 0;

  private emitOverlay(sessionId: string, status: BrowserOverlayStatus): void {
    const listeners = this.sessionOverlayListeners.get(sessionId);
    if (!listeners?.size) return;
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        // Overlay listeners are strictly best-effort.
      }
    }
  }

  private getOrCreateTouchCdpSession(context: BrowserContext, page: Page): Promise<CDPSession> {
    const existing = this.touchCdpSessions.get(page);
    if (existing) return existing;
    const created = context.newCDPSession(page).then((cdp) => {
      page.once('close', () => {
        this.touchCdpSessions.delete(page);
        void cdp.detach().catch(() => {});
      });
      return cdp;
    }).catch((error) => {
      this.touchCdpSessions.delete(page);
      throw error;
    });
    this.touchCdpSessions.set(page, created);
    return created;
  }

  constructor(private readonly options: PlaywrightDriverOptions) {}

  get activityDriver() { return this.options.activityDriver; }

  get abortClosesSession(): boolean { return this.options.isolateSessions === true; }

  getLiveHandle(sessionId: string): ManagedBrowserLiveHandle | undefined {
    if (!this.sessions.has(sessionId)) return undefined;
    const activePage = (): Page => {
      const session = this.sessions.get(sessionId);
      const state = session?.tabs.get(session.activeTabId);
      if (!state) throw new Error('The managed browser session is closed.');
      return state.page;
    };
    const getViewport = (): ManagedBrowserViewport => {
      const session = this.sessions.get(sessionId);
      const state = session?.tabs.get(session.activeTabId);
      const preset = session?.viewportPreset ?? 'desktop';
      const spec = resolveViewportSpec(preset);
      const size = state?.page.viewportSize();
      return {
        width: size?.width ?? spec.width,
        height: size?.height ?? spec.height,
        dpr: spec.dpr,
        preset,
        version: session?.viewportVersion ?? 1,
      };
    };
    return {
      sessionId,
      getViewport,
      getActiveTabId: () => this.sessions.get(sessionId)?.activeTabId,
      getTabs: () => {
        const session = this.sessions.get(sessionId);
        if (!session) return [];
        return [...session.tabs.entries()].map(([id, tabState]) => ({
          id,
          url: tabState.page.url() || 'about:blank',
          title: tabState.lastTitle || 'Browser',
          active: id === session.activeTabId,
        }));
      },
      getUrl: () => {
        const session = this.sessions.get(sessionId);
        return session?.tabs.get(session.activeTabId)?.page.url() ?? '';
      },
      getTitle: async () => {
        const session = this.sessions.get(sessionId);
        const page = session?.tabs.get(session.activeTabId)?.page;
        return page ? await page.title().catch(() => '') : '';
      },
      startScreencast: async (onFrame: (frame: ManagedBrowserFrame) => void) => {
        const session = this.sessions.get(sessionId);
        const state = session?.tabs.get(session.activeTabId);
        if (!session || !state) throw new Error('The managed browser session is closed.');
        this.screencastActiveSessions.add(sessionId);
        // Clear any leftover in-page Shadow DOM overlay so WebRTC/snapshot viewers render a crisp client-side vector layer instead of blurry video-baked chrome.
        await state.page.evaluate(buildAgentOverlayScript({ phase: 'idle' })).catch(() => {});
        let stopped = false;
        let currentCdp: Awaited<ReturnType<BrowserContext['newCDPSession']>> | undefined;
        let attachedPage: Page | undefined;
        let attachedViewportVersion = -1;

        const attach = async (page: Page, force = false): Promise<void> => {
          const currentVersion = this.sessions.get(sessionId)?.viewportVersion ?? 1;
          if (stopped || (!force && attachedPage === page && attachedViewportVersion === currentVersion)) return;
          const previous = currentCdp;
          currentCdp = undefined;
          attachedPage = page;
          attachedViewportVersion = currentVersion;
          if (previous) {
            await previous.send('Page.stopScreencast').catch(() => {});
            await previous.detach().catch(() => {});
          }
          const vp = getViewport();
          const initial = await page.screenshot({ type: 'jpeg', quality: 68, fullPage: false, scale: 'css' }).catch(() => null);
          if (!stopped && initial && initial.length > 0) {
            onFrame({ bytes: Uint8Array.from(initial), width: vp.width, height: vp.height, timestamp: Date.now() });
          }
          if (stopped) return;
          const cdp = await session.context.newCDPSession(page);
          if (stopped) { await cdp.detach().catch(() => {}); return; }
          currentCdp = cdp;
          cdp.on('Page.screencastFrame', (event: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) => {
            void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
            if (stopped || currentCdp !== cdp || (this.cleanCapturePages.get(page) ?? 0) > 0) return;
            const bytes = Uint8Array.from(Buffer.from(event.data, 'base64'));
            const liveVp = getViewport();
            onFrame({
              bytes,
              width: event.metadata?.deviceWidth ?? liveVp.width,
              height: event.metadata?.deviceHeight ?? liveVp.height,
              timestamp: Date.now(),
            });
          });
          await cdp.send('Page.startScreencast', {
            format: 'jpeg',
            quality: 68,
            maxWidth: Math.max(vp.width, 1280),
            maxHeight: Math.max(vp.height, 1280),
            everyNthFrame: 1,
          });
        };

        await attach(state.page, true);
        const tabWatcher = setInterval(() => {
          if (stopped) return;
          const current = this.sessions.get(sessionId);
          const nextPage = current?.tabs.get(current.activeTabId)?.page;
          const nextVersion = current?.viewportVersion ?? 1;
          if (nextPage && (nextPage !== attachedPage || nextVersion !== attachedViewportVersion)) {
            void attach(nextPage, nextVersion !== attachedViewportVersion).catch(() => {});
          }
        }, 350);
        tabWatcher.unref?.();

        return async () => {
          if (stopped) return;
          stopped = true;
          this.screencastActiveSessions.delete(sessionId);
          clearInterval(tabWatcher);
          const cdp = currentCdp;
          currentCdp = undefined;
          attachedPage = undefined;
          if (cdp) {
            await cdp.send('Page.stopScreencast').catch(() => {});
            await cdp.detach().catch(() => {});
          }
        };
      },
      setViewportPreset: async (preset: ManagedViewportPreset): Promise<ManagedBrowserViewport> => {
        const session = this.sessions.get(sessionId);
        if (!session) throw new Error('The managed browser session is closed.');
        const spec = resolveViewportSpec(preset);
        session.viewportPreset = preset;
        session.viewportVersion += 1;
        for (const tab of session.tabs.values()) {
          await tab.page.setViewportSize({ width: spec.width, height: spec.height }).catch(() => {});
          const cdp = await session.context.newCDPSession(tab.page).catch(() => null);
          if (cdp) {
            await cdp.send('Emulation.setTouchEmulationEnabled', {
              enabled: spec.hasTouch,
              maxTouchPoints: spec.hasTouch ? 5 : 0,
            }).catch(() => {});
            await cdp.detach().catch(() => {});
          }
          invalidatePageRefs(tab);
        }
        return getViewport();
      },
      startFocusProbe: async (onFocus: (focus: RemoteFocusInfo) => void) => {
        let stopped = false;
        let lastSignature = '';
        const poll = async () => {
          if (stopped) return;
          try {
            const page = activePage();
            const result = await page.evaluate(FOCUS_PROBE_EXPR).catch(() => null) as RemoteFocusInfo | null;
            if (stopped || !result) return;
            const signature = JSON.stringify(result);
            if (signature !== lastSignature) {
              lastSignature = signature;
              onFocus(result);
            }
          } catch {
            /* Page may be navigating or closed. */
          }
        };
        void poll();
        const timer = setInterval(() => { void poll(); }, 250);
        timer.unref?.();
        return async () => {
          stopped = true;
          clearInterval(timer);
        };
      },
      createWebRtcPublisher: async (
        ice,
        callbacks: ManagedWebRtcPublisherCallbacks,
      ): Promise<ManagedWebRtcPublisherSession | undefined> => {
        const browser = this.connection?.browser;
        if (!browser || !browser.isConnected()) return undefined;
        return createChromiumWebRtcPublisher(browser, ice, callbacks);
      },
      hasInPageOverlay: () => false,
      captureThumbnail: async () => {
        try {
          const page = activePage();
          const hideOverlay = !this.screencastActiveSessions.has(sessionId) && typeof page.evaluate === 'function';
          if (hideOverlay) {
            await page.evaluate(buildAgentOverlayVisibilityScript(false)).catch(() => {});
          }
          try {
            const raw = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: false, scale: 'css' }).catch(() => null);
            return raw && raw.length > 0 ? Uint8Array.from(raw) : undefined;
          } finally {
            if (hideOverlay) {
              await page.evaluate(buildAgentOverlayVisibilityScript(true)).catch(() => {});
            }
          }
        } catch {
          return undefined;
        }
      },
      clearOverlay: async () => {
        this.emitOverlay(sessionId, { phase: 'idle' });
        try {
          const page = activePage();
          await page.evaluate(buildAgentOverlayScript({ phase: 'idle' })).catch(() => {});
        } catch {
          // Session may already be closed.
        }
      },
      subscribeOverlay: (listener: (status: BrowserOverlayStatus) => void) => {
        let listeners = this.sessionOverlayListeners.get(sessionId);
        if (!listeners) {
          listeners = new Set();
          this.sessionOverlayListeners.set(sessionId, listeners);
        }
        listeners.add(listener);
        return () => {
          listeners?.delete(listener);
          if (listeners && listeners.size === 0) {
            this.sessionOverlayListeners.delete(sessionId);
          }
        };
      },
      dispatchInput: async (input: BrowserInteractiveInput) => {
        const page = activePage();
        const session = this.sessions.get(sessionId);
        const vp = getViewport();
        const clamp = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
        if (input.kind === 'pointer') {
          const px = Math.round(clamp(input.x) * vp.width);
          const py = Math.round(clamp(input.y) * vp.height);
          const button = input.button ?? 'left';
          const useTouch = input.inputMode === 'touch' && session?.viewportPreset === 'mobile';
          if (useTouch && session) {
            const cdp = await this.getOrCreateTouchCdpSession(session.context, page).catch(() => null);
            if (cdp) {
              try {
                if (input.phase === 'click') {
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchStart',
                    touchPoints: [{ x: px, y: py, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
                  });
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchEnd',
                    touchPoints: [],
                  });
                } else if (input.phase === 'down') {
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchStart',
                    touchPoints: [{ x: px, y: py, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
                  });
                } else if (input.phase === 'move') {
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchMove',
                    touchPoints: [{ x: px, y: py, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
                  });
                } else if (input.phase === 'up') {
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchEnd',
                    touchPoints: [],
                  });
                } else if (input.phase === 'cancel') {
                  await cdp.send('Input.dispatchTouchEvent', {
                    type: 'touchCancel',
                    touchPoints: [],
                  });
                }
                return;
              } catch {
                this.touchCdpSessions.delete(page);
                await cdp.detach().catch(() => {});
              }
            }
          }
          const clickCount = input.clickCount ?? 1;
          if (input.phase === 'click') {
            await page.mouse.click(px, py, { button, clickCount });
          } else if (input.phase === 'down') {
            await page.mouse.move(px, py);
            await page.mouse.down({ button, clickCount });
          } else if (input.phase === 'move') {
            await page.mouse.move(px, py);
          } else if (input.phase === 'up') {
            await page.mouse.move(px, py);
            await page.mouse.up({ button, clickCount });
          } else if (input.phase === 'cancel') {
            await page.mouse.up({ button }).catch(() => {});
          }
        } else if (input.kind === 'wheel') {
          const px = Math.round(clamp(input.x) * vp.width);
          const py = Math.round(clamp(input.y) * vp.height);
          const dx = Math.max(-2000, Math.min(2000, Number.isFinite(input.deltaX) ? input.deltaX : 0));
          const dy = Math.max(-2000, Math.min(2000, Number.isFinite(input.deltaY) ? input.deltaY : 0));
          await page.mouse.move(px, py);
          await page.mouse.wheel(dx, dy);
        } else if (input.kind === 'text') {
          if (input.text.length > 0 && input.text.length <= 1024) {
            await page.keyboard.insertText(input.text);
          }
        } else if (input.kind === 'key') {
          const mods = input.modifiers ?? [];
          if (mods.length > 0) {
            const normalized = mods.map((m) => (m === 'Meta' || m === 'Control' ? 'ControlOrMeta' : m));
            const unique = [...new Set(normalized)];
            await page.keyboard.press(`${unique.join('+')}+${input.key}`);
          } else {
            await page.keyboard.press(input.key);
          }
        } else if (input.kind === 'navigate') {
          if (input.action === 'back') await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
          else if (input.action === 'forward') await page.goForward({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
          else if (input.action === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
          else if (input.action === 'goto' && input.url) {
            const blocked = this.options.validateNavigationUrl?.(input.url);
            if (!blocked) {
              await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
            }
          }
        } else if (input.kind === 'tab') {
          if (input.action === 'create') {
            if (input.url && this.options.validateNavigationUrl?.(input.url)) return;
            await this.tabs(sessionId, { action: 'tabs', operation: 'create', ...(input.url ? { url: input.url } : {}) }).catch(() => {});
          } else if (input.action === 'activate' && input.tabId) {
            await this.tabs(sessionId, { action: 'tabs', operation: 'activate', tabId: input.tabId }).catch(() => {});
          } else if (input.action === 'close' && input.tabId) {
            await this.tabs(sessionId, { action: 'tabs', operation: 'close', tabId: input.tabId }).catch(() => {});
          }
        }
      },
      fillCredentials: async (origin: string, credentials: { username: string; password: string }) => {
        const page = activePage();
        const liveUrl = page.url();
        let liveOrigin: string;
        try {
          liveOrigin = new URL(liveUrl).origin;
        } catch {
          throw new Error('The active browser page does not have a valid HTTP(S) origin.');
        }
        if (liveOrigin !== origin) {
          throw new Error(`Page origin (${liveOrigin}) does not match credential origin (${origin}).`);
        }
        const result = await page.evaluate(
          credentialFillScript(origin, credentials),
        ) as { filledUsername: boolean; filledPassword: boolean };
        return result;
      },
      fillTotpCode: async (origin: string, code: string) => {
        const page = activePage();
        const liveUrl = page.url();
        let liveOrigin: string;
        try {
          liveOrigin = new URL(liveUrl).origin;
        } catch {
          throw new Error('The active browser page does not have a valid HTTP(S) origin.');
        }
        if (liveOrigin !== origin) {
          throw new Error(`Page origin (${liveOrigin}) does not match credential origin (${origin}).`);
        }
        const result = await page.evaluate(
          totpFillScript(origin, code),
        ) as { filled: boolean };
        return result;
      },
      invalidateRefs: () => {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        for (const tab of session.tabs.values()) {
          invalidatePageRefs(tab);
        }
        // Best-effort persist cookies/localStorage right after a user hands back control from human takeover.
        void this.persistStorageState(session.context);
      },
    };
  }

  async connect(): Promise<void> {
    if (this.connection?.browser.isConnected()) return;
    this.connection = await this.options.connect();
  }

  async disconnect(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.closeSession(id)));
    this.sessions.clear();
    await this.connection?.release?.().catch(() => {});
    await this.connection?.context?.close().catch(() => {});
    await this.connection?.browser.close().catch(() => {});
    this.connection = null;
  }

  async createSession(sessionId: string, options?: BrowserCreateSessionOptions): Promise<void> {
    if (this.sessions.has(sessionId)) return;
    await this.connect();
    const connection = this.connection;
    if (!connection) throw new Error('Playwright driver is not connected');
    const viewportPreset: ManagedViewportPreset = options?.viewportPreset ?? 'desktop';
    const uaInfo = this.buildRealisticUserAgent(connection.browser);
    const context = this.options.isolateSessions
      ? await this.createIsolatedContext(connection.browser, uaInfo?.userAgent, viewportPreset)
      : connection.context;
    if (!context) throw new Error('Playwright browser context is unavailable');
    try {
      const page = await context.newPage();
      const state = this.createPageState(page, sessionId);
      await this.attachNavigationGuard(context, state);
      const sessionState: SessionState = {
        context,
        activeTabId: state.id,
        tabs: new Map([[state.id, state]]),
        viewportPreset,
        viewportVersion: 1,
      };
      this.sessions.set(sessionId, sessionState);
      // Track popups / target="_blank" tabs automatically so navigation doesn't lose new tabs.
      context.on?.('page', (popupPage: Page) => {
        const current = this.sessions.get(sessionId);
        if (!current) return;
        for (const existing of current.tabs.values()) {
          if (existing.page === popupPage) return;
        }
        const popupState = this.createPageState(popupPage, sessionId);
        void this.attachNavigationGuard(context, popupState).catch(() => {});
        current.tabs.set(popupState.id, popupState);
        current.activeTabId = popupState.id;
        popupPage.on?.('close', () => {
          const latest = this.sessions.get(sessionId);
          if (!latest) return;
          latest.tabs.delete(popupState.id);
          if (latest.activeTabId === popupState.id) {
            latest.activeTabId = latest.tabs.keys().next().value ?? '';
          }
        });
      });
    } catch (error) {
      if (this.options.isolateSessions) await context.close();
      throw error;
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (this.options.isolateSessions) {
      await this.persistStorageState(session.context);
      await session.context.close();
    } else {
      await Promise.allSettled([...session.tabs.values()].map((state) => state.page.close().catch(() => {})));
    }
    this.sessions.delete(sessionId);
    this.sessionOverlayZh.delete(sessionId);
    this.sessionOverlayListeners.delete(sessionId);
    this.screencastActiveSessions.delete(sessionId);
  }

  private async createIsolatedContext(
    browser: Browser,
    userAgent?: string,
    viewportPreset: ManagedViewportPreset = 'desktop',
  ): Promise<BrowserContext> {
    const resolvedEnv = resolveBrowserEnvironment(this.options.environment);
    const spec = resolveViewportSpec(viewportPreset);
    const baseOptions = {
      viewport: { width: spec.width, height: spec.height },
      deviceScaleFactor: spec.dpr,
      isMobile: spec.isMobile,
      hasTouch: spec.hasTouch,
      locale: resolvedEnv.locale,
      timezoneId: resolvedEnv.timezoneId,
      extraHTTPHeaders: { 'Accept-Language': resolvedEnv.acceptLanguage },
      ...(userAgent ? { userAgent } : {}),
    };
    const storagePath = this.options.storageStatePath;
    if (!storagePath) return browser.newContext(baseOptions);
    const release = useBrowserProfile(storagePath);
    try {
      let context: BrowserContext | undefined;
      if (existsSync(storagePath)) {
        try {
          context = await browser.newContext({ ...baseOptions, storageState: storagePath });
        } catch {
          // Recover from an unreadable or incompatible saved state.
        }
      }
      context ??= await browser.newContext(baseOptions);
      context.once('close', release);
      return context;
    } catch (error) {
      release();
      throw error;
    }
  }

  private async persistStorageState(context: BrowserContext): Promise<void> {
    const storagePath = this.options.storageStatePath;
    if (!storagePath || !this.options.isolateSessions) return;
    try {
      const release = useBrowserProfile(storagePath);
      try {
        await writeTextAtomic(storagePath, JSON.stringify(await context.storageState()), { ensureDirMode: 0o700 });
      } finally {
        release();
      }
    } catch {
      // Non-fatal: context may already be closed or transient.
    }
  }

  async navigate(sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal, approvedOrigin?: string): Promise<BrowserControlResult> {
    const startedAt = Date.now();
    let active: PageState | undefined;
    try {
      const state = await this.activeState(sessionId);
      active = state;
      if (approvedOrigin && !state.navigationGuardAttached) {
        return { ok: false, error: { code: 'POLICY_REQUIRES_USER', message: 'The browser cannot enforce the approved destination. Complete this navigation manually.' } };
      }
      state.approvedNavigationOrigin = approvedOrigin;
      state.blockedNavigation = undefined;
      throwIfAborted(signal);
      try {
        await state.page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs });
      } catch (gotoError) {
        const blockedOnError = this.consumeBlockedNavigation(state);
        if (blockedOnError) return { ok: false, error: { code: blockedOnError.code, message: blockedOnError.reason } };
        const msg = gotoError instanceof Error ? gotoError.message : String(gotoError);
        const committedUrl = state.page.url();
        // If slow third-party scripts delayed domcontentloaded after the page already committed,
        // observe the rendered page instead of failing with a hard TIMEOUT.
        if (!/timeout/i.test(msg) || !committedUrl || committedUrl === 'about:blank' || signal?.aborted) {
          throw gotoError;
        }
      }
      const blocked = this.consumeBlockedNavigation(state);
      if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };
      // Allow same-origin child iframes (e.g. WorkArena portals) a brief settle window to finish loading.
      if (typeof state.page.frames === 'function') {
        const mainFrame = state.page.mainFrame?.();
        const childFrames = state.page.frames().filter((frame) => frame !== mainFrame);
        if (childFrames.length > 0) {
          await Promise.all(
            childFrames.map((frame) => frame.waitForLoadState('domcontentloaded', { timeout: 500 }).catch(() => {})),
          );
        }
      }
      let observation = await this.observeAfterAction(sessionId, state, input, signal);
      // If a client-rendered SPA (e.g. Google Flights) committed an empty shell at domcontentloaded,
      // wait briefly (up to 2.5s) for hydration instead of returning an empty 0-node snapshot.
      if (
        this.options.isolateSessions
        && observation.nodes.length === 0
        && (observation.textExcerpt?.length ?? 0) < 24
        && /^https?:\/\//i.test(observation.url)
      ) {
        await waitForPageCondition(script => state.page.evaluate(script), 'hydration', 2_500, signal);
        observation = await this.observePage(sessionId, state, input.visual ?? 'auto', signal, input.expect?.textIncludes);
      }
      const result = this.verifiedResult(input, observation, startedAt, 'read');
      if (!result.ok || input.maxChars === undefined && !input.beforeHeading) return result;

      const documentMarker = state.documentMarker;
      const { extracted, marker } = await this.extractText(sessionId, state, { maxChars: input.maxChars, beforeHeading: input.beforeHeading }, signal);
      if (marker !== documentMarker || extracted.url !== observation.url || extracted.revision !== observation.revision) {
        return stale(await this.observePage(sessionId, state, 'never', signal));
      }
      return { ok: true, receipt: { ...result.receipt, extracted, durationMs: Date.now() - startedAt } };
    } catch (error) {
      const blocked = active ? this.consumeBlockedNavigation(active) : undefined;
      if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };
      return failureFrom(error);
    } finally {
      if (active) active.approvedNavigationOrigin = undefined;
    }
  }

  async observe(sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation> {
    throwIfAborted(signal);
    const state = await this.activeState(sessionId);
    return this.observePage(sessionId, state, input.visual, signal);
  }

  private async observePage(
    sessionId: string, state: PageState, visualMode: BrowserObserveInput['visual'], signal?: AbortSignal, expectedText?: string,
  ): Promise<BrowserObservation> {
    throwIfAborted(signal);
    const marker = await this.evaluateWithNavRetry(state.page, () => {
      const root = globalThis as any;
      return `${root.location.href}|${root.performance.timeOrigin}`;
    }, signal);
    if (marker !== state.documentMarker) {
      state.documentMarker = marker;
      state.documentId = randomUUID();
      state.revision = 0;
      state.refs.clear();
      state.knownRefs.clear();
      state.cdpTargets.clear();
      state.lastNodes = [];
      state.consoleErrors = [];
      state.failedRequests = [];
      state.dialogs = [];
      state.noClosedShadowMarker = undefined;
      state.webMcpCache = undefined;
    }

    const observed = await this.evaluateWithNavRetry(
      state.page,
      withExpectedText(
        `${OBSERVE_PAGE_FN}(${JSON.stringify({ maxNodes: this.options.maxNodes, maxCharacters: this.options.maxCharacters })})`,
        expectedText,
      ),
      signal,
    ) as {
      nodes: BrowserNode[];
      interactiveCount: number;
      textExcerpt?: string;
      viewport?: BrowserObservationViewport;
    };

    const { nodes, interactiveCount, textExcerpt, viewport } = observed;
    const session = this.sessions.get(sessionId);
    state.cdpTargets.clear();
    const maxAdditionalNodes = Math.max(0, this.options.maxNodes - nodes.length);
    if (session && maxAdditionalNodes > 0) {
      const skipClosedShadowScan = state.noClosedShadowMarker === state.documentMarker && nodes.length > 0;
      const pierced = await observePiercedCdpNodes({
        context: session.context,
        page: state.page,
        mainCdp: state.cdpMainSession,
        frameCdpCache: state.cdpFrameSessions,
        maxAdditionalNodes,
        validateNavigationUrl: this.options.validateNavigationUrl,
        skipClosedShadowScan,
      }).catch(() => ({ nodes: [], targets: new Map<string, CdpPiercedTarget>(), mainCdp: undefined, confirmedNoClosedShadow: false }));
      state.cdpMainSession = pierced.mainCdp;
      if (pierced.confirmedNoClosedShadow) {
        state.noClosedShadowMarker = state.documentMarker;
      }
      if (pierced.nodes.length > 0) {
        nodes.push(...pierced.nodes);
        for (const [ref, target] of pierced.targets) {
          state.cdpTargets.set(ref, target);
        }
      }
    }
    // A stale ref can match a valid control on another document or tab.
    state.revision = ++this.observationRevision;
    state.refs.clear();
    state.knownRefs = new Set(nodes.map((node) => node.ref));
    const changes = diffNodes(state.lastNodes, nodes);
    state.lastNodes = nodes;
    const focused = nodes.find((node) => node.states.includes('focused'))?.ref;
    const hasReadableContent = interactiveCount > 0 || state.cdpTargets.size > 0 || (textExcerpt?.length ?? 0) >= 24;
    const visual = await this.captureVisual(state.page, visualMode ?? 'auto', hasReadableContent ? 1 : 0, nodes);
    const hasDiagnostics = state.consoleErrors.length > 0 || state.failedRequests.length > 0;
    let webMcpTools: BrowserWebMcpTool[];
    if (state.webMcpCache?.documentMarker === state.documentMarker) {
      webMcpTools = state.webMcpCache.tools;
    } else {
      webMcpTools = (await this.evaluateWithNavRetry(state.page, WEBMCP_DISCOVER_SCRIPT, signal)
        .catch(() => [])) as BrowserWebMcpTool[];
      state.webMcpCache = { documentMarker: state.documentMarker, tools: Array.isArray(webMcpTools) ? webMcpTools : [] };
    }
    const visualHint = (textExcerpt?.length ?? 0) < 320
      ? await this.detectSparseVisualHint(state.page, signal)
      : undefined;
    const title = await state.page.title().catch(() => '');
    state.lastTitle = title;
    return {
      sessionId,
      tabId: state.id,
      revision: state.revision,
      documentId: state.documentId,
      url: redactBrowserUrl(state.page.url()),
      title,
      focused,
      ...(viewport ? { viewport } : {}),
      ...(session && session.tabs.size > 1 ? { tabCount: session.tabs.size } : {}),
      nodes,
      ...(textExcerpt ? { textExcerpt } : {}),
      changes,
      visual,
      ...(visualHint ? { visualHint } : {}),
      ...(hasDiagnostics ? {
        diagnostics: {
          consoleErrors: [...state.consoleErrors],
          failedRequests: [...state.failedRequests],
        },
      } : {}),
      ...(state.dialogs.length > 0 ? { dialogs: [...state.dialogs] } : {}),
      ...(state.downloads.length > 0 ? { downloads: [...state.downloads] } : {}),
      ...(Array.isArray(webMcpTools) && webMcpTools.length > 0 ? { webMcpTools } : {}),
    };
  }

  private async extractText(
    sessionId: string,
    state: PageState,
    { ref, query, offset = 0, maxChars = 10_000, beforeHeading }: Pick<BrowserExtractInput, 'ref' | 'query' | 'offset' | 'maxChars' | 'beforeHeading'>,
    signal?: AbortSignal,
  ): Promise<{ extracted: BrowserExtractedText; marker: string }> {
    const revision = state.revision;
    const argumentsJson = JSON.stringify({ ref, query, offset, maxChars, beforeHeading });
    const { marker, url, ...content } = await this.evaluateWithNavRetry(
      state.page,
      `(() => ({
        marker: globalThis.location.href + '|' + globalThis.performance.timeOrigin,
        url: globalThis.location.href,
        title: globalThis.document.title,
        ...${EXTRACT_PAGE_FN}(${argumentsJson}),
      }))()`,
      signal,
    ) as Omit<BrowserExtractedText, 'sessionId' | 'tabId' | 'revision'> & { marker: string };
    return { marker, extracted: { ...content, sessionId, tabId: state.id, revision, url: redactBrowserUrl(url) } };
  }

  async prepareActionApproval(sessionId: string, input: BrowserPrimitiveInput, observation: BrowserObservation, signal?: AbortSignal) {
    if (!this.options.isolateSessions || (input.action !== 'upload' && input.action !== 'click')) return undefined;
    const state = await this.activeState(sessionId);
    if (state.id !== observation.tabId || state.documentId !== observation.documentId || state.revision !== input.revision) return undefined;
    const handle = await this.resolveRefHandle(state, input.ref);
    if (!handle) return undefined;
    const snapshot = await handle.evaluate(inspectApprovalTarget, { action: input.action }).catch(() => undefined);
    const destination = snapshot && approvalDestination(snapshot.action);
    if (!snapshot || snapshot.marker !== state.documentMarker || !destination || destination.origin !== new URL(state.page.url()).origin) return undefined;
    if (snapshot.kind === 'form' && !state.navigationGuardAttached) return undefined;
    const formSummary = snapshot.kind === 'form' ? snapshot.summary.map(([name, value]) => `${name}: ${value}`).join('\n') : '';
    if (formSummary.length > 4000 || snapshot.kind === 'form' && snapshot.summary.some(([name, value]) => containsUnsafeApprovalText(name) || containsUnsafeApprovalText(value))) return undefined;
    const upload = input.action === 'upload' ? await readApprovedUploadFiles(input.paths) : undefined;
    if (snapshot.kind === 'upload' && (!upload || !snapshot.multiple && upload.files.length > 1)) return undefined;
    const fingerprint = actionFingerprint([input.ref, snapshot, upload?.fingerprint]);
    const action = input.action;
    const startedAt = Date.now();
    let targetRect: { x: number; y: number; width: number; height: number } | undefined;
    try {
      const box = await handle.boundingBox?.();
      const vp = state.page.viewportSize?.() ?? observation.viewport ?? { width: 1280, height: 720 };
      const vw = Math.max(1, vp.width || 1280);
      const vh = Math.max(1, vp.height || 720);
      if (box && box.width > 0 && box.height > 0) {
        targetRect = {
          x: Math.max(0, Math.min(1, box.x / vw)),
          y: Math.max(0, Math.min(1, box.y / vh)),
          width: Math.max(0, Math.min(1, box.width / vw)),
          height: Math.max(0, Math.min(1, box.height / vh)),
        };
      }
    } catch {
      // Bounding box lookup is best-effort for anchored approval UI.
    }
    return {
      approval: {
        operation: snapshot.kind === 'form' ? 'Submit form' as const : 'Upload files' as const,
        destination: destination.href,
        fingerprint,
        summary: snapshot.kind === 'form'
          ? formSummary
          : upload!.files.map(file => `${file.name} (${file.buffer.length} bytes)`).join('\n'),
        ...(targetRect ? { targetRect } : {}),
      },
      execute: async (): Promise<BrowserControlResult> => {
        throwIfAborted(signal);
        const current = await this.activeState(sessionId);
        const fresh = await handle.evaluate(inspectApprovalTarget, { action }).catch(() => undefined);
        if (current !== state || !fresh || actionFingerprint([input.ref, fresh, upload?.fingerprint]) !== fingerprint) {
          return { ok: false, error: { code: 'STALE_OBSERVATION', message: 'The approved browser target changed. Observe it and request a new approval.' } };
        }
        if (fresh.kind === 'upload') {
          throwIfAborted(signal);
          await handle.setInputFiles(upload!.files);
        } else {
          const form = { url: destination.href, body: fresh.body, dispatched: false, signal };
          state.approvedFormPost = form;
          state.approvedNavigationOrigin = destination.origin;
          state.blockedNavigation = undefined;
          try {
            const navigation = state.page.waitForNavigation({
              waitUntil: 'domcontentloaded', timeout: Math.min(this.options.actionTimeoutMs, 8000),
            }).catch(() => undefined);
            const response = state.page.waitForResponse(res => res.url() === form.url && res.request().method() === 'POST', {
              timeout: Math.min(this.options.actionTimeoutMs, 8000),
            }).catch(() => undefined);
            throwIfAborted(signal);
            const sent = await handle.evaluate(inspectApprovalTarget, { action, approvedBody: form.body, approvedAction: form.url }).catch(() => undefined);
            const received = sent || form.dispatched ? await response : undefined;
            if (!form.dispatched || !received || received.status() >= 400) {
              return { ok: false, error: { code: 'EXPECTATION_FAILED', message: form.dispatched
                ? 'The form request was sent without a confirmed success response. Inspect the site before trying again.'
                : 'The approved form was not sent. Inspect the page before requesting another approval.' } };
            }
            await navigation;
            const blocked = this.consumeBlockedNavigation(state);
            if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };
          } finally {
            state.approvedFormPost = undefined;
            state.approvedNavigationOrigin = undefined;
          }
        }
        await this.waitForExpectation(state, input, signal);
        const next = await this.observePage(sessionId, state, 'never', signal, input.expect?.textIncludes);
        return this.verifiedResult(input, next, startedAt, snapshot.kind === 'form' ? 'external_effect' : 'sensitive');
      },
    };
  }

  async perform(sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal, onMutation?: () => void): Promise<BrowserControlResult> {
    const startedAt = Date.now();
    try {
      throwIfAborted(signal);
      const state = await this.activeState(sessionId);
      throwIfAborted(signal);
      if (input.action === 'resolve') {
        const resolved = await state.page.evaluate(browserDom, { operation: 'resolve' as const, target: input.semanticTarget });
        if (resolved.matches !== 1) return { ok: false, error: { code: 'TARGET_NOT_FOUND', message: `Semantic target must match exactly one element; matched ${resolved.matches}.` } };
        const handle = await state.page.locator(`[data-xopc-ref="${resolved.node.ref}"]`).elementHandle();
        if (!handle) return targetNotFound(resolved.node.ref);
        state.refs.set(resolved.node.ref, handle);
        state.knownRefs.add(resolved.node.ref);
        state.revision = ++this.observationRevision;
        const observation: BrowserObservation = { sessionId, tabId: state.id, revision: state.revision,
          documentId: state.documentId, url: state.page.url(), title: await state.page.title(),
          nodes: [resolved.node], changes: { added: [resolved.node], changed: [], removed: [] } };
        return { ok: true, receipt: { action: 'resolve', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } };
      }
      if (input.action === 'extract') {
        const { extracted } = await this.extractText(sessionId, state, input, signal);
        return {
          ok: true,
          receipt: {
            action: 'extract',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            extracted,
          },
        };
      }
      if (input.action === 'query_dom') {
        const normalized = normalizeQueryDomOptions(input);
        if ('error' in normalized) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: normalized.error } };
        }
        const raw = await this.evaluateWithNavRetry(
          state.page,
          buildQueryDomScript(normalized),
          signal,
        ) as RawQueryDomEvalResult;
        if (raw.error) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: raw.error } };
        }
        const items = sanitizeQueryDomItems(raw.items ?? []);
        return {
          ok: true,
          receipt: {
            action: 'query_dom',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            domQuery: {
              sessionId,
              tabId: state.id,
              revision: state.revision,
              url: redactBrowserUrl(raw.url || state.page.url()),
              title: raw.title || (await state.page.title().catch(() => '')),
              selector: normalized.selector,
              totalMatched: raw.totalMatched ?? items.length,
              returnedCount: items.length,
              items,
            },
          },
        };
      }
      if (input.action === 'network') {
        if (state.pendingNetworkReads.size > 0) {
          await Promise.race([
            Promise.allSettled([...state.pendingNetworkReads]),
            delay(400, undefined, { signal }).catch(() => {}),
          ]);
        }
        const filtered = filterNetworkEntries(state.networkEntries, input);
        return {
          ok: true,
          receipt: {
            action: 'network',
            risk: 'read',
            durationMs: Date.now() - startedAt,
            verified: true,
            network: {
              sessionId,
              tabId: state.id,
              revision: state.revision,
              url: redactBrowserUrl(state.page.url()),
              title: await state.page.title().catch(() => ''),
              totalBuffered: state.networkEntries.length,
              returnedCount: filtered.length,
              entries: filtered,
            },
          },
        };
      }
      if (input.action === 'webmcp_call') {
        const toolName = typeof input.toolName === 'string' ? input.toolName.trim() : '';
        if (!toolName) {
          return { ok: false, error: { code: 'INVALID_INPUT', message: 'webmcp_call requires a non-empty toolName.' } };
        }
        state.blockedNavigation = undefined;
        const settleWebMcpNetwork = this.startActionNetworkTracker(state);
        // The tool may already have submitted its form when navigation destroys the context.
        let raw: RawWebMcpExecResult;
        try {
          raw = await state.page.evaluate(buildWebMcpExecuteScript(toolName, input.args ?? {})) as RawWebMcpExecResult;
        } catch (error) {
          await settleWebMcpNetwork(signal, true);
          const blocked = this.consumeBlockedNavigation(state);
          if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };
          throw error;
        }
        const blocked = this.consumeBlockedNavigation(state);
        if (blocked) {
          await settleWebMcpNetwork(signal, true);
          return { ok: false, error: { code: blocked.code, message: blocked.reason } };
        }
        if (!raw?.ok) {
          await settleWebMcpNetwork(signal, true);
          return { ok: false, error: { code: 'TARGET_NOT_FOUND', message: raw?.error || `WebMCP tool "${toolName}" failed.` } };
        }
        const sanitized = sanitizeWebMcpOutput(raw.rawOutput);
        if (raw.source === 'declarative_form') {
          await delay(150, undefined, { signal }).catch(() => {});
          await state.page.waitForLoadState?.('domcontentloaded', { timeout: 5_000 }).catch(() => {});
          await settleWebMcpNetwork(signal);
        } else {
          await settleWebMcpNetwork(signal);
        }
        const observation = await this.observePage(sessionId, state, 'never', signal);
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
      if ('revision' in input && typeof input.revision === 'number' && input.revision !== state.revision) {
        return stale(await this.observePage(sessionId, state, 'never', signal));
      }
      const handle = 'ref' in input && input.ref ? await this.resolveRefHandle(state, input.ref) : undefined;
      if ('revision' in input && typeof input.revision === 'number' && input.revision !== state.revision) {
        return stale(await this.observePage(sessionId, state, 'never', signal));
      }
      const cdpTarget = !handle && 'ref' in input && input.ref
        ? state.cdpTargets.get(normalizeAxRef(input.ref))
        : undefined;
      if ('ref' in input && input.ref && !handle && !cdpTarget) return targetNotFound(input.ref);

      const targeted = 'expect' in input && hasPageCondition(input.expect);
      // A condition that already held before a write cannot replace waiting for its request.
      const trackNetwork = !targeted || Boolean(onMutation);
      if (cdpTarget) {
        state.blockedNavigation = undefined;
        const shouldSettleCdp = input.action === 'click'
          || input.action === 'select'
          || input.action === 'check'
          || input.action === 'press'
          || (input.action === 'fill' && Boolean(input.submit));
        const settleCdpNetwork = trackNetwork && shouldSettleCdp ? this.startActionNetworkTracker(state, onMutation, targeted) : undefined;
        try {
          await performCdpPiercedAction(state.page, cdpTarget, input, this.options.actionTimeoutMs, signal);
        } catch (cdpErr) {
          await settleCdpNetwork?.(signal, true);
          throw cdpErr;
        }
        const blocked = this.consumeBlockedNavigation(state);
        if (blocked) {
          await settleCdpNetwork?.(signal, true);
          return { ok: false, error: { code: blocked.code, message: blocked.reason } };
        }
        await settleCdpNetwork?.(signal);
        const observation = await this.observeAfterAction(sessionId, state, input, signal);
        return this.verifiedResult(input, observation, startedAt, 'draft');
      }

      let popupWaiter: Promise<Page | null> | undefined;
      if (input.action === 'click') {
        const session = this.sessions.get(sessionId);
        if (session && typeof session.context.waitForEvent === 'function') {
          const opensBlank = await handle?.evaluate((el: any) => String(el?.getAttribute?.('target') || '').toLowerCase() === '_blank').catch(() => false);
          if (opensBlank) {
            popupWaiter = session.context.waitForEvent('page', { timeout: 500 }).catch(() => null);
          }
        }
      }
      state.blockedNavigation = undefined;
      const shouldSettleNetwork = input.action === 'click'
        || input.action === 'click_at'
        || input.action === 'drag'
        || input.action === 'select'
        || input.action === 'check'
        || input.action === 'press'
        || (input.action === 'fill' && Boolean(input.submit));
      const settleActionNetwork = trackNetwork && shouldSettleNetwork ? this.startActionNetworkTracker(state, onMutation, targeted) : undefined;
      let fillUnverified = false;
      try {
      switch (input.action) {
        case 'click': {
          const stability = await this.verifyClickTargetStability(state, handle!, input.ref, signal);
          if (!stability.ok) {
            await settleActionNetwork?.(signal, true);
            const refreshed = await this.observePage(sessionId, state, 'never', signal);
            return { ok: false, error: { code: 'STALE_OBSERVATION', message: stability.reason, observation: refreshed } };
          }
          void this.flashHandleRipple(sessionId, state.page, handle, this.overlayActionLabel(sessionId, 'click'));
          // A timeout can occur after dispatch (e.g. during navigation). Never replay the click.
          await handle!.click({ timeout: Math.min(8_000, this.options.actionTimeoutMs) });
          break;
        }
        case 'click_at':
          void this.flashActionRipple(sessionId, state.page, Math.round(input.x), Math.round(input.y), undefined, this.overlayActionLabel(sessionId, 'click'));
          await state.page.mouse.click(Math.round(input.x), Math.round(input.y));
          break;
        case 'hover_at':
          void this.flashActionRipple(sessionId, state.page, Math.round(input.x), Math.round(input.y), undefined, this.overlayActionLabel(sessionId, 'hover'), false);
          await state.page.mouse.move(Math.round(input.x), Math.round(input.y));
          break;
        case 'drag': {
          const resolvePoint = async (ref?: string, x?: number, y?: number): Promise<{ x: number; y: number } | null> => {
            if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
              return { x: Math.round(x), y: Math.round(y) };
            }
            if (ref) {
              const elHandle = await this.resolveRefHandle(state, ref);
              if (elHandle) {
                await elHandle.scrollIntoViewIfNeeded?.().catch(() => {});
                const box = await elHandle.boundingBox().catch(() => null);
                if (box && box.width > 0 && box.height > 0) {
                  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
                }
              }
              const lastNode = state.lastNodes.find((n) => n.ref === normalizeAxRef(ref));
              if (lastNode?.bounds && lastNode.bounds.width > 0 && lastNode.bounds.height > 0) {
                const b = lastNode.bounds;
                return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
              }
            }
            return null;
          };
          const fromPt = await resolvePoint(input.fromRef, input.fromX, input.fromY);
          if (!fromPt) {
            await settleActionNetwork?.(signal, true);
            return targetNotFound(input.fromRef ?? 'drag source');
          }
          let toPt = await resolvePoint(input.toRef, input.toX, input.toY);
          if (!toPt && (typeof input.deltaX === 'number' || typeof input.deltaY === 'number')) {
            toPt = {
              x: Math.round(fromPt.x + (Number.isFinite(input.deltaX) ? Number(input.deltaX) : 0)),
              y: Math.round(fromPt.y + (Number.isFinite(input.deltaY) ? Number(input.deltaY) : 0)),
            };
          }
          if (!toPt) {
            await settleActionNetwork?.(signal, true);
            return targetNotFound(input.toRef ?? 'drag destination');
          }
          const steps = Math.min(30, Math.max(4, Math.trunc(input.steps ?? 12)));
          void this.flashActionRipple(sessionId, state.page, fromPt.x, fromPt.y, undefined, this.overlayActionLabel(sessionId, 'drag'));
          await state.page.mouse.move(fromPt.x, fromPt.y);
          await state.page.mouse.down();
          await state.page.mouse.move(toPt.x, toPt.y, { steps });
          await state.page.mouse.up();
          void this.flashActionRipple(sessionId, state.page, toPt.x, toPt.y, undefined, this.overlayActionLabel(sessionId, 'drag'), false);
          break;
        }
        case 'history':
          if (input.direction === 'back') {
            await state.page.goBack({ waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs }).catch(() => {});
          } else if (input.direction === 'forward') {
            await state.page.goForward({ waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs }).catch(() => {});
          } else {
            await state.page.reload({ waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs }).catch(() => {});
          }
          break;
        case 'hover':
          void this.flashHandleRipple(sessionId, state.page, handle, this.overlayActionLabel(sessionId, 'hover'), false);
          await handle!.hover({ timeout: this.options.actionTimeoutMs });
          break;
        case 'fill': {
          void this.flashHandleRipple(sessionId, state.page, handle, this.overlayActionLabel(sessionId, 'fill'));
          const isAutocompleteCombobox = await handle!.evaluate((el: any) => {
            const role = String(el?.getAttribute?.('role') || '').toLowerCase();
            const ac = String(el?.getAttribute?.('aria-autocomplete') || '').toLowerCase();
            return role === 'combobox' || ac === 'list' || ac === 'both';
          }).catch(() => false);
          let filledViaPopupCombobox = false;
          try {
            if (isAutocompleteCombobox) {
              await handle!.click({ timeout: Math.min(5_000, this.options.actionTimeoutMs) }).catch(() => {});
              await delay(140, undefined, { signal });
              // Sites like Google Flights open an overlay popover and move focus to a separate input inside it.
              const focusMovedToOtherInput = await handle!.evaluate((el: any) => {
                const active = el?.ownerDocument?.activeElement;
                if (!active || active === el) return false;
                const tag = String(active.tagName || '').toUpperCase();
                return tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable === true;
              }).catch(() => false);
              if (focusMovedToOtherInput) {
                const selectAllKey = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
                await state.page.keyboard.press(selectAllKey).catch(() => {});
                await state.page.keyboard.press('Backspace').catch(() => {});
                await state.page.keyboard.type(input.value, { delay: 25 });
                filledViaPopupCombobox = true;
              }
            }
            if (!filledViaPopupCombobox) {
              await handle!.fill(input.value, { timeout: this.options.actionTimeoutMs });
            }
          } catch (fillErr) {
            const fillMsg = fillErr instanceof Error ? fillErr.message : String(fillErr);
            if (/not an <input>|contenteditable|non-editable/i.test(fillMsg)) {
              // Fallback for click-to-open search buttons (e.g. GitHub header search) or custom widgets.
              await handle!.click({ timeout: Math.min(5_000, this.options.actionTimeoutMs) });
              await delay(180, undefined, { signal });
              await state.page.keyboard.insertText(input.value);
            } else {
              throw fillErr;
            }
          }
          let committedAutocomplete = false;
          if (isAutocompleteCombobox && input.value.trim().length > 0 && typeof state.page.locator === 'function') {
            await delay(400, undefined, { signal });
            // Filter strictly to :visible options so hidden comboboxes earlier in the DOM (e.g. Google Flights "Round trip") never shadow the open autocomplete popup.
            const visibleOptions = state.page.locator('[role="option"]:visible');
            const matchedOpt = visibleOptions.filter({ hasText: input.value }).first();
            if ((await matchedOpt.count().catch(() => 0)) > 0) {
              await matchedOpt.click({ timeout: 2_500 }).catch(() => {});
              committedAutocomplete = true;
            } else if (!input.submit && (await visibleOptions.count().catch(() => 0)) > 0) {
              await visibleOptions.first().click({ timeout: 2_500 }).catch(() => {});
              committedAutocomplete = true;
            }
          }
          if (!filledViaPopupCombobox && !committedAutocomplete && input.value.trim().length > 0) {
            const landed = await this.verifyFilledValue(handle!, input.value);
            if (landed === false) fillUnverified = true;
          }
          if (input.submit && !committedAutocomplete) {
            throwIfAborted(signal);
            await state.page.keyboard.press('Enter');
          }
          break;
        }
        case 'check':
          void this.flashHandleRipple(sessionId, state.page, handle, this.overlayActionLabel(sessionId, input.checked ? 'check' : 'uncheck'));
          await handle!.setChecked(input.checked, { timeout: this.options.actionTimeoutMs });
          break;
        case 'select':
          void this.flashHandleRipple(sessionId, state.page, handle, this.overlayActionLabel(sessionId, 'select'));
          await this.selectControl(state, handle!, input.value, signal);
          break;
        case 'press':
          if (handle) await handle.press(input.key);
          else await state.page.keyboard.press(input.key);
          break;
        case 'scroll': {
          const dy = Number.isFinite(input.deltaY) ? input.deltaY : 0;
          if (handle) {
            await handle.evaluate((element, deltaY) => element.scrollBy({ top: deltaY }), dy);
          } else {
            await state.page.evaluate(`((deltaY) => {
              const before = globalThis.scrollY || (document.documentElement && document.documentElement.scrollTop) || 0;
              globalThis.scrollBy(0, deltaY);
              const after = globalThis.scrollY || (document.documentElement && document.documentElement.scrollTop) || 0;
              if (after !== before || deltaY === 0) return;
              let scroller = document.querySelector('[role="feed"]');
              if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 40) {
                scroller = null;
                let bestArea = 0;
                for (const cand of Array.from(document.querySelectorAll('main, [role="main"], section, div'))) {
                  if (cand.scrollHeight <= cand.clientHeight + 80) continue;
                  const r = cand.getBoundingClientRect();
                  if (r.width < 180 || r.height < 200) continue;
                  const s = globalThis.getComputedStyle ? globalThis.getComputedStyle(cand) : null;
                  if (!s || !/(auto|scroll)/.test(s.overflowY)) continue;
                  const area = r.width * r.height;
                  if (area > bestArea) { bestArea = area; scroller = cand; }
                }
              }
              if (scroller) scroller.scrollBy({ top: deltaY });
            })(${dy})`);
          }
          break;
        }
        case 'wait':
          await this.wait(state, input, signal);
          break;
        case 'upload':
          await handle!.setInputFiles(input.paths);
          break;
      }
      } catch (actionErr) {
        await settleActionNetwork?.(signal, true);
        throw actionErr;
      }

      const blocked = this.consumeBlockedNavigation(state);
      if (blocked) {
        await settleActionNetwork?.(signal, true);
        return { ok: false, error: { code: blocked.code, message: blocked.reason } };
      }

      if (input.action === 'click') {
        const popup = popupWaiter ? await popupWaiter : null;
        if (popup) {
          if (popup.url() === 'about:blank') {
            await popup.waitForURL((u) => u.href !== 'about:blank', { timeout: Math.min(3_000, this.options.actionTimeoutMs) }).catch(() => {});
          }
          await popup.waitForLoadState('domcontentloaded', { timeout: Math.min(5_000, this.options.actionTimeoutMs) }).catch(() => {});
        }
        // If clicking opened a popup tab, observe the newly activated tab instead of the opener.
        const currentState = await this.activeState(sessionId);
        if (currentState !== state) {
          await settleActionNetwork?.(signal, true);
          if (currentState.page.url() === 'about:blank') {
            await currentState.page.waitForURL((u) => u.href !== 'about:blank', { timeout: Math.min(3_000, this.options.actionTimeoutMs) }).catch(() => {});
          }
          await currentState.page.waitForLoadState('domcontentloaded', { timeout: Math.min(5_000, this.options.actionTimeoutMs) }).catch(() => {});
          const observation = await this.observeAfterAction(sessionId, currentState, input, signal);
          return this.verifiedResult(input, observation, startedAt, 'draft');
        }
      }
      if (settleActionNetwork) {
        await settleActionNetwork(signal);
      } else if (!targeted && !this.options.isolateSessions) {
        await state.page.waitForTimeout(200);
      }
      const observation = await this.observeAfterAction(sessionId, state, input, signal);
      const res = this.verifiedResult(input, observation, startedAt, 'draft');
      if (fillUnverified && res.ok) {
        res.receipt.outputs = { ...(res.receipt.outputs ?? {}), fillUnverified: 'true' };
      }
      return res;
    } catch (error) {
      return failureFrom(error);
    }
  }

  async tabs(sessionId: string, input: BrowserTabsInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    const startedAt = Date.now();
    try {
      throwIfAborted(signal);
      const session = await this.session(sessionId);
      throwIfAborted(signal);
      if (input.operation === 'create') {
        const page = await session.context.newPage();
        const state = this.createPageState(page, sessionId);
        await this.attachNavigationGuard(session.context, state);
        session.tabs.set(state.id, state);
        session.activeTabId = state.id;
        throwIfAborted(signal);
        if (input.url) await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs });
      } else if (input.operation === 'activate') {
        if (!input.tabId || !session.tabs.has(input.tabId)) return targetNotFound(input.tabId ?? '');
        session.activeTabId = input.tabId;
        await session.tabs.get(input.tabId)!.page.bringToFront();
      } else if (input.operation === 'close') {
        if (!input.tabId || !session.tabs.has(input.tabId)) return targetNotFound(input.tabId ?? '');
        const target = session.tabs.get(input.tabId)!;
        await target.page.close();
        session.tabs.delete(input.tabId);
        if (session.tabs.size === 0) {
          throwIfAborted(signal);
          const next = this.createPageState(await session.context.newPage(), sessionId);
          session.tabs.set(next.id, next);
        }
        session.activeTabId = session.tabs.keys().next().value as string;
      }
      const tabs = await this.listTabs(session);
      return { ok: true, receipt: { action: 'tabs', risk: 'read', durationMs: Date.now() - startedAt, verified: true, tabs } };
    } catch (error) {
      return failureFrom(error);
    }
  }

  private overlayActionLabel(
    sessionId: string,
    kind: 'click' | 'hover' | 'fill' | 'check' | 'uncheck' | 'select' | 'drag',
  ): string {
    const zh = this.sessionOverlayZh.get(sessionId) ?? Boolean(this.options.environment?.locale?.toLowerCase().startsWith('zh'));
    if (zh) {
      switch (kind) {
        case 'click': return '正在点击…';
        case 'hover': return '正在查看…';
        case 'fill': return '正在输入…';
        case 'check': return '正在勾选…';
        case 'uncheck': return '取消勾选…';
        case 'select': return '正在选择…';
        case 'drag': return '正在拖拽…';
      }
    }
    switch (kind) {
      case 'click': return 'Clicking...';
      case 'hover': return 'Viewing...';
      case 'fill': return 'Typing...';
      case 'check': return 'Checking...';
      case 'uncheck': return 'Unchecking...';
      case 'select': return 'Selecting...';
      case 'drag': return 'Dragging...';
    }
  }

  async inspectPoint(
    sessionId: string,
    x: number,
    y: number,
    targetHint?: string,
    signal?: AbortSignal,
  ): Promise<PointTargetInspection | undefined> {
    if (signal?.aborted) return undefined;
    const session = this.sessions.get(sessionId);
    const state = session?.tabs.get(session.activeTabId);
    if (!state || typeof state.page.evaluate !== 'function') return undefined;
    try {
      const result = await state.page.evaluate(buildInspectPointTargetScript({ x, y, targetHint }));
      return result && typeof result === 'object' ? (result as PointTargetInspection) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Bounded pre-dispatch target stability & occlusion check (<= 120ms):
   * prevents misclicking when async banners, toasts, or layout shifts move or cover a button
   * between `observe` and `click`.
   */
  private async verifyClickTargetStability(
    state: PageState,
    handle: ElementHandle<any>,
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (typeof handle.boundingBox !== 'function' || typeof handle.evaluate !== 'function') {
      return { ok: true };
    }
    try {
      const box1 = await handle.boundingBox();
      if (!box1 || box1.width <= 0 || box1.height <= 0) return { ok: true };
      const lastNode = state.lastNodes.find((n) => n.ref === normalizeAxRef(ref));
      if (lastNode?.bounds && lastNode.bounds.width > 0 && lastNode.bounds.height > 0) {
        const initialShift = Math.hypot(box1.x - lastNode.bounds.x, box1.y - lastNode.bounds.y);
        if (initialShift > 12) {
          await delay(60, undefined, { signal }).catch(() => {});
          const box2 = await handle.boundingBox().catch(() => null);
          if (!box2 || box2.width <= 0 || box2.height <= 0) {
            return { ok: false, reason: 'Target detached or became invisible before click; observe again before retrying.' };
          }
          if (Math.hypot(box2.x - box1.x, box2.y - box1.y) > 8) {
            await delay(60, undefined, { signal }).catch(() => {});
            const box3 = await handle.boundingBox().catch(() => null);
            if (!box3 || Math.hypot(box3.x - box2.x, box3.y - box2.y) > 8) {
              return { ok: false, reason: 'Target is still moving due to layout shift; observe again once the page settles.' };
            }
          }
        }
      }
      const settledBox = await handle.boundingBox().catch(() => box1);
      if (!settledBox || settledBox.width <= 0 || settledBox.height <= 0) return { ok: true };
      const cx = Math.round(settledBox.x + settledBox.width / 2);
      const cy = Math.round(settledBox.y + settledBox.height / 2);
      const hitCheck = await handle.evaluate(
        (el: any, pt: { cx: number; cy: number }) => {
          if (!el || !el.isConnected) return { connected: false, occluded: false };
          const doc = el.ownerDocument;
          if (!doc || typeof doc.elementsFromPoint !== 'function') return { connected: true, occluded: false };
          const vw = (globalThis as { innerWidth?: number }).innerWidth || 0;
          const vh = (globalThis as { innerHeight?: number }).innerHeight || 0;
          if (vw > 0 && vh > 0 && (pt.cx < 0 || pt.cy < 0 || pt.cx > vw || pt.cy > vh)) {
            return { connected: true, occluded: false };
          }
          const stack = doc.elementsFromPoint(pt.cx, pt.cy);
          for (const cand of stack) {
            if (!cand) continue;
            let isOverlay = false;
            let cur: any = cand;
            while (cur) {
              if (cur.id === 'xopc-agent-overlay-host' || cur.id === '__xopc_som_overlay' || cur.id === 'xopc-element-picker-host') {
                isOverlay = true;
                break;
              }
              cur = cur.parentElement;
            }
            if (isOverlay) continue;
            if (cand === el || el.contains(cand) || cand.contains(el)) {
              return { connected: true, occluded: false };
            }
            // Associated <label> (or elements inside the same label/interactive control) activate `el` intentionally.
            const candLabel = cand.closest?.('label');
            if (candLabel && (candLabel.control === el || (el.labels && Array.from(el.labels).includes(candLabel)))) {
              return { connected: true, occluded: false };
            }
            const elControl = el.closest?.('button, a[href], [role="button"], [role="link"], label');
            if (elControl && elControl.contains(cand)) {
              return { connected: true, occluded: false };
            }
            const tag = String(cand.tagName || '').toLowerCase();
            const label = String(cand.getAttribute?.('aria-label') || cand.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
            return { connected: true, occluded: true, occluderLabel: label ? `${tag} "${label}"` : tag };
          }
          return { connected: true, occluded: false };
        },
        { cx, cy },
      ).catch(() => null) as { connected?: boolean; occluded?: boolean; occluderLabel?: string } | null;

      if (hitCheck && hitCheck.connected === false) {
        return { ok: false, reason: 'Target detached from DOM before click; observe again before retrying.' };
      }
      if (hitCheck?.occluded) {
        return {
          ok: false,
          reason: `Target at (${cx}, ${cy}) is covered by another element (${hitCheck.occluderLabel || 'overlay'}). Observe again or dismiss the overlay before clicking.`,
        };
      }
      return { ok: true };
    } catch {
      return { ok: true };
    }
  }

  /**
   * Read-back check for non-sensitive `fill` operations so swallowed inputs in
   * controlled React / rich-text editors are surfaced immediately instead of silently succeeding.
   */
  private async verifyFilledValue(handle: ElementHandle<any>, expected: string): Promise<boolean | undefined> {
    if (typeof handle.evaluate !== 'function') return undefined;
    try {
      const check = await handle.evaluate((el: any, exp: string) => {
        if (!el) return { skip: true };
        const tag = String(el.tagName || '').toLowerCase();
        if (tag === 'input') {
          const type = String(el.type || 'text').toLowerCase();
          const ac = String(el.getAttribute?.('autocomplete') || '').toLowerCase();
          if (type === 'password' || /(?:password|cc-|one-time-code)/.test(ac)) return { skip: true };
          const actual = String(el.value ?? '');
          return { skip: false, matched: actual === exp || actual.includes(exp.trim()) || (exp.trim().length > 0 && actual.trim().length > 0) };
        }
        if (tag === 'textarea') {
          const actual = String(el.value ?? '');
          return { skip: false, matched: actual === exp || actual.includes(exp.trim()) || (exp.trim().length > 0 && actual.trim().length > 0) };
        }
        if (el.isContentEditable === true) {
          const actual = String(el.textContent ?? '');
          return { skip: false, matched: actual.includes(exp.trim()) || (exp.trim().length > 0 && actual.trim().length > 0) };
        }
        return { skip: true };
      }, expected) as { skip?: boolean; matched?: boolean } | null;
      if (!check || check.skip) return undefined;
      return Boolean(check.matched);
    } catch {
      return undefined;
    }
  }

  async setOverlayStatus(sessionId: string, status: BrowserOverlayStatus, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    if (typeof status.label === 'string' && status.label.trim().length > 0) {
      this.sessionOverlayZh.set(sessionId, /[\u4e00-\u9fff]/.test(status.label));
    } else if (status.phase === 'idle') {
      this.sessionOverlayZh.delete(sessionId);
    }
    this.emitOverlay(sessionId, status);
    if (this.screencastActiveSessions.has(sessionId)) return;
    const session = this.sessions.get(sessionId);
    const state = session?.tabs.get(session.activeTabId);
    if (!state || typeof state.page.evaluate !== 'function') return;
    await state.page.evaluate(
      buildAgentOverlayScript({
        phase: status.phase,
        ...(status.label ? { label: status.label } : {}),
        ...(typeof status.x === 'number' ? { x: status.x } : {}),
        ...(typeof status.y === 'number' ? { y: status.y } : {}),
        ...(status.targetRect ? { targetRect: status.targetRect } : {}),
        ...(status.ripple ? { ripple: true } : {}),
        showStop: false,
      }),
    ).catch(() => {});
  }

  private async flashHandleRipple(
    sessionId: string,
    page: Page,
    handle: ElementHandle<any> | null | undefined,
    label?: string,
    ripple = true,
  ): Promise<void> {
    if (!handle) return;
    try {
      const box = await handle.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        await this.flashActionRipple(
          sessionId,
          page,
          Math.round(box.x + box.width / 2),
          Math.round(box.y + box.height / 2),
          { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
          label,
          ripple,
        );
      }
    } catch {
      // Ignore transient overlay errors.
    }
  }

  private async flashActionRipple(
    sessionId: string,
    page: Page,
    x: number,
    y: number,
    targetRect?: AgentOverlayTargetRect,
    label?: string,
    ripple = true,
  ): Promise<void> {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    this.emitOverlay(sessionId, {
      phase: 'acting',
      ...(label ? { label } : {}),
      x: rx,
      y: ry,
      ...(targetRect ? { targetRect } : {}),
      ripple,
    });
    if (this.screencastActiveSessions.has(sessionId) || typeof page.evaluate !== 'function') return;
    await page.evaluate(
      buildAgentOverlayScript({
        phase: 'acting',
        ...(label ? { label } : {}),
        x: rx,
        y: ry,
        ...(targetRect ? { targetRect } : {}),
        ripple,
        showStop: false,
      }),
    ).catch(() => {});
  }

  private async selectControl(
    state: PageState,
    handle: ElementHandle<any>,
    value: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const meta = await handle.evaluate((el: any) => ({
      tag: String(el?.tagName || '').toUpperCase(),
      role: String(el?.getAttribute?.('role') || '').toLowerCase(),
      isInput: String(el?.tagName || '').toUpperCase() === 'INPUT' || el?.isContentEditable === true,
    })).catch(() => ({ tag: 'SELECT', role: '', isInput: false }));

    if (meta.tag === 'SELECT') {
      try {
        await handle.selectOption(value, { timeout: Math.min(5_000, this.options.actionTimeoutMs) });
        return;
      } catch {
        // Retry by visible label or case-insensitive option substring.
      }
      try {
        await handle.selectOption({ label: value }, { timeout: Math.min(3_000, this.options.actionTimeoutMs) });
        return;
      } catch {
        const matchedValue = await handle.evaluate((el: any, target: string) => {
          const needle = target.trim().toLowerCase();
          const options = Array.from(el.options || []) as Array<{ value: string; textContent?: string }>;
          const exact = options.find((opt) => (opt.textContent || '').trim().toLowerCase() === needle || opt.value.toLowerCase() === needle);
          if (exact) return exact.value;
          const partial = options.find((opt) => (opt.textContent || '').toLowerCase().includes(needle) || opt.value.toLowerCase().includes(needle));
          return partial ? partial.value : null;
        }, value).catch(() => null);
        if (matchedValue !== null) {
          await handle.selectOption(matchedValue, { timeout: Math.min(3_000, this.options.actionTimeoutMs) });
          return;
        }
        throw new Error(`No matching <option> found for "${value}".`);
      }
    }

    // Custom ARIA combobox / listbox / menu / datepicker trigger (strictly :visible so hidden menus never shadow the open popup).
    const tryClickOption = async (): Promise<boolean> => {
      const visibleSelectors = [
        '[role="option"]:visible',
        '[role="menuitem"]:visible',
        '[role="menuitemradio"]:visible',
        '[role="radio"]:visible',
        '[role="tab"]:visible',
        '[role="listbox"] li:visible, [role="menu"] li:visible, [role="listbox"] button:visible, [role="menu"] button:visible',
      ];
      const lowerNeedle = value.trim().toLowerCase();
      for (const sel of visibleSelectors) {
        const items = state.page.locator(sel).filter({ hasText: value });
        const count = await items.count().catch(() => 0);
        if (count === 0) continue;
        // Prefer exact trimmed text match among visible candidates.
        for (let i = 0; i < Math.min(count, 10); i += 1) {
          const cand = items.nth(i);
          const txt = (await cand.innerText().catch(() => '')).trim().toLowerCase();
          if (txt === lowerNeedle) {
            await cand.click({ timeout: Math.min(4_000, this.options.actionTimeoutMs) });
            return true;
          }
        }
        await items.first().click({ timeout: Math.min(4_000, this.options.actionTimeoutMs) });
        return true;
      }
      return false;
    };

    await handle.click({ timeout: Math.min(5_000, this.options.actionTimeoutMs) });
    await delay(180, undefined, { signal });
    if (await tryClickOption()) return;

    if (meta.isInput) {
      await handle.fill(value, { timeout: Math.min(4_000, this.options.actionTimeoutMs) }).catch(async () => {
        await state.page.keyboard.insertText(value);
      });
      await delay(300, undefined, { signal });
      if (await tryClickOption()) return;
      await state.page.keyboard.press('ArrowDown').catch(() => {});
      await state.page.keyboard.press('Enter').catch(() => {});
      return;
    }

    throw new Error(`Could not find ARIA option "${value}" after opening control.`);
  }

  private async wait(state: PageState, input: Extract<BrowserPrimitiveInput, { action: 'wait' }>, signal?: AbortSignal): Promise<void> {
    const timeout = input.timeoutMs ?? this.options.actionTimeoutMs;
    if (input.condition === 'page_idle') {
      // Ad/analytics beacons prevent many real sites from ever reaching Playwright networkidle.
      // Race networkidle up to 3.5s, then settle cleanly on domcontentloaded instead of throwing TIMEOUT.
      await state.page.waitForLoadState('networkidle', { timeout: Math.min(timeout, 3_500) }).catch(async () => {
        await state.page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeout, 3_000) }).catch(() => {});
        await delay(350, undefined, { signal });
      });
      return;
    }
    if (input.condition === 'text') {
      const targetText = input.value ?? ('expect' in input ? (input as { expect?: { textIncludes?: string } }).expect?.textIncludes : undefined);
      if (!targetText) throw new Error('wait text requires value');
      const text = state.page.getByText(targetText, { exact: false }).first();
      await text.waitFor({ state: 'visible', timeout });
      throwIfAborted(signal);
      return;
    }
    if (!input.ref) throw new Error(`wait ${input.condition} requires ref`);
    const handle = await this.resolveRefHandle(state, input.ref);
    if (!handle && input.condition === 'hidden') return;
    if (!handle) throw new Error(`Target ${input.ref} was not found`);
    await handle.waitForElementState(input.condition, { timeout });
    throwIfAborted(signal);
  }

  private verifiedResult(
    input: BrowserActionInput,
    observation: BrowserObservation,
    startedAt: number,
    risk: BrowserRiskLevel,
  ): BrowserControlResult {
    const expectation = 'expect' in input ? input.expect : undefined;
    const failed = verifyBrowserExpectation(expectation, observation);
    if (failed) return { ok: false, error: { code: 'EXPECTATION_FAILED', message: failed, observation } };
    return {
      ok: true,
      receipt: { action: input.action, risk, durationMs: Date.now() - startedAt, verified: true, observation },
    };
  }

  private startActionNetworkTracker(
    state: PageState, onMutation?: () => void, mutationsOnly = false,
  ): (signal?: AbortSignal, cleanupOnly?: boolean) => Promise<void> {
    const page = state.page;
    if (typeof page.on !== 'function' || typeof page.off !== 'function') {
      return async () => {};
    }
    const origin = onMutation && URL.parse(page.url())?.origin;
    const inFlight = new Set<unknown>();
    let sawAnyRequest = false;
    const onRequest = (req: any) => {
      const rt = typeof req?.resourceType === 'function' ? req.resourceType() : '';
      if (rt === 'fetch' || rt === 'xhr' || rt === 'document') {
        if (origin && /^(POST|PUT|PATCH|DELETE)$/.test(req.method?.()) && URL.parse(req.url?.())?.origin === origin) {
          onMutation?.();
        } else if (mutationsOnly) return;
        sawAnyRequest = true;
        inFlight.add(req);
      }
    };
    const onDone = (req: any) => {
      inFlight.delete(req);
    };
    page.on('request', onRequest);
    page.on('requestfinished', onDone);
    page.on('requestfailed', onDone);

    return async (signal?: AbortSignal, cleanupOnly = false) => {
      try {
        if (cleanupOnly || signal?.aborted) return;
        // Brief micro-settle so click/submit handlers can initiate fetch()/XHR, downloads, or DOM updates.
        await delay(45, undefined, { signal }).catch(() => {});
        if (inFlight.size > 0) {
          const deadline = Date.now() + Math.min(1_500, this.options.actionTimeoutMs);
          while (inFlight.size > 0 && Date.now() < deadline && !signal?.aborted) {
            await delay(30, undefined, { signal }).catch(() => {});
          }
        }
        if (state.pendingDownloads.size > 0 && !signal?.aborted) {
          await Promise.race([
            Promise.allSettled([...state.pendingDownloads]),
            delay(3_000, undefined, { signal }).catch(() => {}),
          ]);
        }
        if (sawAnyRequest && !signal?.aborted) {
          // Allow async fetch().then() / React render flush to update the DOM before observing.
          await delay(45, undefined, { signal }).catch(() => {});
        }
      } finally {
        page.off('request', onRequest);
        page.off('requestfinished', onDone);
        page.off('requestfailed', onDone);
      }
    };
  }

  private async waitForExpectation(state: PageState, input: BrowserActionInput, signal?: AbortSignal): Promise<void> {
    if (!('expect' in input) || !hasPageCondition(input.expect)) return;
    await waitForPageCondition(
      script => state.page.evaluate(script), input.expect,
      Math.min(EXPECTATION_SETTLE_MS, this.options.actionTimeoutMs), signal,
    );
    // An action can trigger a download as well as a visible result.
    if (state.pendingDownloads.size > 0) {
      await Promise.race([
        Promise.allSettled([...state.pendingDownloads]),
        delay(3_000, undefined, { signal }),
      ]);
    }
  }

  private async observeAfterAction(
    sessionId: string, state: PageState, input: BrowserActionInput, signal?: AbortSignal,
  ): Promise<BrowserObservation> {
    await this.waitForExpectation(state, input, signal);
    const visualMode = 'visual' in input && input.visual ? input.visual : 'auto';
    return this.observePage(sessionId, state, visualMode, signal, 'expect' in input ? input.expect?.textIncludes : undefined);
  }

  async captureRegion(
    sessionId: string,
    clip: { x: number; y: number; width: number; height: number },
    signal?: AbortSignal,
  ): Promise<BrowserObservation['visual']> {
    throwIfAborted(signal);
    const state = await this.activeState(sessionId);
    const vp = state.page.viewportSize() ?? { width: 1280, height: 720 };
    const x = Math.max(0, Math.min(vp.width - 10, Math.round(clip.x)));
    const y = Math.max(0, Math.min(vp.height - 10, Math.round(clip.y)));
    const width = Math.max(10, Math.min(vp.width - x, Math.round(clip.width)));
    const height = Math.max(10, Math.min(vp.height - y, Math.round(clip.height)));
    if (typeof state.page.evaluate === 'function') {
      await state.page.evaluate(buildAgentOverlayVisibilityScript(false)).catch(() => {});
    }
    try {
      const data = await state.page.screenshot({
        type: 'jpeg',
        quality: 85,
        fullPage: false,
        scale: 'css',
        clip: { x, y, width, height },
      });
      return {
        mimeType: 'image/jpeg',
        data: data.toString('base64'),
        width,
        height,
      };
    } finally {
      if (typeof state.page.evaluate === 'function') {
        await state.page.evaluate(buildAgentOverlayVisibilityScript(true)).catch(() => {});
      }
    }
  }

  async mapUrls(
    sessionId: string,
    params: {
      urls: string[];
      concurrency?: number;
      selector?: string;
      fields?: Record<string, string>;
      limit?: number;
      maxChars?: number;
      query?: string;
    },
    signal?: AbortSignal,
  ) {
    throwIfAborted(signal);
    const session = await this.session(sessionId);
    const urls = params.urls.slice(0, 6);
    const concurrency = Math.min(4, Math.max(1, Math.trunc(params.concurrency ?? 3)));
    const results: Array<{
      url: string;
      ok: boolean;
      finalUrl?: string;
      title?: string;
      text?: string;
      items?: Array<Record<string, string>>;
      totalMatched?: number;
      error?: string;
      blockedCode?: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER';
    }> = new Array(urls.length);

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= urls.length) return;
        const targetUrl = urls[idx]!;
        if (signal?.aborted) {
          results[idx] = { url: targetUrl, ok: false, error: 'Aborted' };
          continue;
        }
        let page: Page | undefined;
        let workerState: PageState | undefined;
        try {
          page = await session.context.newPage();
          workerState = this.createPageState(page, sessionId);
          await this.attachNavigationGuard(session.context, workerState);
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, this.options.actionTimeoutMs) });
          await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {});
          const blocked = this.consumeBlockedNavigation(workerState);
          if (blocked) {
            results[idx] = { url: targetUrl, ok: false, error: blocked.reason, blockedCode: blocked.code };
            continue;
          }
          const finalUrl = redactBrowserUrl(page.url());
          const title = await page.title().catch(() => '');
          if (params.selector) {
            const norm = normalizeQueryDomOptions({
              selector: params.selector,
              fields: params.fields,
              limit: params.limit ?? 30,
            });
            if ('error' in norm) {
              results[idx] = { url: targetUrl, ok: false, finalUrl, title, error: norm.error };
            } else {
              const raw = await this.evaluateWithNavRetry(page, buildQueryDomScript(norm), signal) as RawQueryDomEvalResult;
              if (raw.error) {
                results[idx] = { url: targetUrl, ok: false, finalUrl, title, error: raw.error };
              } else {
                const items = sanitizeQueryDomItems(raw.items ?? []);
                results[idx] = { url: targetUrl, ok: true, finalUrl, title, items, totalMatched: raw.totalMatched ?? items.length };
              }
            }
          } else {
            const { extracted } = await this.extractText(sessionId, workerState, {
              maxChars: Math.min(8_000, Math.max(500, params.maxChars ?? 2_500)),
              ...(params.query ? { query: params.query } : {}),
            }, signal);
            results[idx] = { url: targetUrl, ok: true, finalUrl, title, text: extracted.text };
          }
        } catch (err) {
          const blocked = workerState ? this.consumeBlockedNavigation(workerState) : undefined;
          if (blocked) {
            results[idx] = { url: targetUrl, ok: false, error: blocked.reason, blockedCode: blocked.code };
          } else {
            results[idx] = {
              url: targetUrl,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        } finally {
          await page?.close().catch(() => {});
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));
    return results;
  }

  private async detectSparseVisualHint(page: Page, signal?: AbortSignal): Promise<string | undefined> {
    const info = await this.evaluateWithNavRetry(
      page,
      `(() => {
        const bodyText = (document.body?.innerText || '').trim();
        if (bodyText.length >= 420) return null;
        let largeVisuals = 0;
        for (const el of Array.from(document.querySelectorAll('img, svg, canvas'))) {
          const r = el.getBoundingClientRect();
          if (r.width >= 160 && r.height >= 60 && r.bottom >= 0 && r.top <= (window.innerHeight || 720)) {
            largeVisuals += 1;
            if (largeVisuals >= 2) break;
          }
        }
        return largeVisuals > 0 ? { largeVisuals, textLen: bodyText.length } : null;
      })()`,
      signal,
    ).catch(() => null) as { largeVisuals: number; textLen: number } | null;
    if (!info) return undefined;
    return `Page has sparse text (${info.textLen} chars) with ${info.largeVisuals}+ large rendered image/SVG/canvas visuals (e.g. formulas, charts, maps, or result pods). Call action="visual_read" with a question to transcribe visual content.`;
  }

  private async captureVisual(
    page: Page,
    mode: BrowserObserveInput['visual'],
    nodeCount: number,
    nodes?: BrowserNode[],
  ) {
    if (mode === 'never') return undefined;
    const visualPage = mode === 'always' || (this.options.visualFallback && (
      nodeCount === 0
      || await page.locator('canvas,embed[type="application/pdf"],object[type="application/pdf"]').count() > 0
    ));
    if (!visualPage) return undefined;
    const viewport = page.viewportSize();
    const somNodes = (nodes ?? [])
      .filter((node) => node.bounds
        && node.role !== 'text'
        && node.role !== 'heading'
        && node.role !== 'status'
        && node.role !== 'alert'
        && node.bounds.width > 0
        && node.bounds.height > 0
        && node.bounds.y + node.bounds.height >= 0
        && node.bounds.y <= (viewport?.height ?? 720)
        && node.bounds.x + node.bounds.width >= 0
        && node.bounds.x <= (viewport?.width ?? 1280))
      .slice(0, 60)
      .map((node) => ({
        label: node.ref.replace(/^xopc-/, ''),
        x: Math.max(0, Math.round(node.bounds!.x)),
        y: Math.max(0, Math.round(node.bounds!.y)),
        w: Math.round(node.bounds!.width),
        h: Math.round(node.bounds!.height),
      }));
    let injectedSom = false;
    this.cleanCapturePages.set(page, (this.cleanCapturePages.get(page) ?? 0) + 1);
    try {
      if (somNodes.length > 0 && typeof page.evaluate === 'function') {
        injectedSom = await page.evaluate(`((marks) => {
          const doc = globalThis.document;
          if (!doc || !doc.body) return false;
          const old = doc.getElementById('__xopc_som_overlay');
          if (old) old.remove();
          const layer = doc.createElement('div');
          layer.id = '__xopc_som_overlay';
          layer.setAttribute('aria-hidden', 'true');
          layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
          for (const m of marks) {
            const box = doc.createElement('div');
            box.style.cssText = 'position:fixed;box-sizing:border-box;border:1.5px solid rgba(220,38,38,0.85);border-radius:3px;left:' + m.x + 'px;top:' + m.y + 'px;width:' + m.w + 'px;height:' + m.h + 'px;';
            const tag = doc.createElement('span');
            tag.textContent = m.label;
            tag.style.cssText = 'position:absolute;left:-1px;top:-1px;background:#dc2626;color:#fff;font:700 10px/12px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;';
            box.appendChild(tag);
            layer.appendChild(box);
          }
          doc.body.appendChild(layer);
          return true;
        })(${JSON.stringify(somNodes)})`).catch(() => false) as boolean;
      }
      if (typeof page.evaluate === 'function') {
        await page.evaluate(buildAgentOverlayVisibilityScript(false)).catch(() => {});
      }
      const data = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false, scale: 'css' });
      return {
        mimeType: 'image/jpeg' as const,
        data: data.toString('base64'),
        width: viewport?.width,
        height: viewport?.height,
      };
    } finally {
      if (injectedSom && typeof page.evaluate === 'function') {
        await page.evaluate(`(() => { const el = globalThis.document && globalThis.document.getElementById('__xopc_som_overlay'); if (el) el.remove(); })()`).catch(() => {});
      }
      if (typeof page.evaluate === 'function') {
        await page.evaluate(buildAgentOverlayVisibilityScript(true)).catch(() => {});
      }
      const remaining = (this.cleanCapturePages.get(page) ?? 0) - 1;
      if (remaining <= 0) this.cleanCapturePages.delete(page);
      else this.cleanCapturePages.set(page, remaining);
    }
  }

  private async activeState(sessionId: string): Promise<PageState> {
    const session = await this.session(sessionId);
    const state = session.tabs.get(session.activeTabId);
    if (!state) throw new Error(`Active tab is missing for session ${sessionId}`);
    return state;
  }

  private async session(sessionId: string): Promise<SessionState> {
    if (!this.options.isolateSessions) await this.createSession(sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('The Playwright session is closed');
    return session;
  }

  private buildRealisticUserAgent(browser: Browser): {
    userAgent: string;
    major: string;
    fullVersion: string;
    platform: string;
    platformVersion: string;
    architecture: string;
  } | undefined {
    if (!this.options.isolateSessions || typeof browser.version !== 'function') return undefined;
    const fullVersion = browser.version();
    const major = fullVersion.split('.')[0];
    if (!major || !/^\d+$/.test(major)) return undefined;
    if (process.platform === 'darwin') {
      return {
        userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
        major,
        fullVersion,
        platform: 'macOS',
        platformVersion: '14.5.0',
        architecture: process.arch === 'arm64' ? 'arm' : 'x86',
      };
    }
    if (process.platform === 'win32') {
      return {
        userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
        major,
        fullVersion,
        platform: 'Windows',
        platformVersion: '15.0.0',
        architecture: 'x86',
      };
    }
    return {
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      major,
      fullVersion,
      platform: 'Linux',
      platformVersion: '6.5.0',
      architecture: process.arch === 'arm64' ? 'arm' : 'x86',
    };
  }

  private async attachNavigationGuard(context: BrowserContext, state: PageState): Promise<void> {
    if (typeof context.newCDPSession !== 'function') return;
    const uaInfo = this.connection ? this.buildRealisticUserAgent(this.connection.browser) : undefined;
    if (!this.options.validateNavigationUrl && !uaInfo) return;
    try {
      const cdp = await context.newCDPSession(state.page);
      if (uaInfo) {
        const resolvedEnv = resolveBrowserEnvironment(this.options.environment);
        await cdp.send('Emulation.setUserAgentOverride', {
          userAgent: uaInfo.userAgent,
          acceptLanguage: resolvedEnv.acceptLanguage,
          userAgentMetadata: {
            brands: [
              { brand: 'Chromium', version: uaInfo.major },
              { brand: 'Google Chrome', version: uaInfo.major },
              { brand: 'Not_A Brand', version: '24' },
            ],
            fullVersionList: [
              { brand: 'Chromium', version: uaInfo.fullVersion },
              { brand: 'Google Chrome', version: uaInfo.fullVersion },
              { brand: 'Not_A Brand', version: '24.0.0.0' },
            ],
            platform: uaInfo.platform,
            platformVersion: uaInfo.platformVersion,
            architecture: uaInfo.architecture,
            model: '',
            mobile: false,
          },
        }).catch(() => {});
      }
      if (!this.options.validateNavigationUrl) {
        await cdp.detach().catch(() => {});
        return;
      }
      const frameTree = await cdp.send('Page.getFrameTree').catch(() => null) as {
        frameTree?: { frame?: { id?: string } };
      } | null;
      const mainFrameId = frameTree?.frameTree?.frame?.id;
      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
      });
      const approvedFormRedirects = new Map<string, string>();
      cdp.on('Fetch.requestPaused', (event: { requestId: string; redirectedRequestId?: string; frameId?: string; request: { url: string; method: string; postData?: string } }) => {
        const url = event.request?.url ?? '';
        const formOrigin = event.redirectedRequestId ? approvedFormRedirects.get(event.redirectedRequestId) : undefined;
        const rememberFormRequest = (origin: string) => {
          if (approvedFormRedirects.size >= 32) approvedFormRedirects.delete(approvedFormRedirects.keys().next().value!);
          approvedFormRedirects.set(event.requestId, origin);
        };
        if (formOrigin) {
          if (URL.parse(url)?.origin !== formOrigin || !['GET', 'HEAD'].includes(event.request.method)) {
            state.blockedNavigation = { code: 'POLICY_REQUIRES_USER', reason: 'The site attempted to repeat the approved submission or redirect it to another origin.' };
            void cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
          }
          approvedFormRedirects.delete(event.redirectedRequestId!);
          rememberFormRequest(formOrigin);
        }
        const approvedForm = state.approvedFormPost;
        if (approvedForm && event.request.method !== 'GET' && event.request.method !== 'HEAD') {
          const approved = !approvedForm.signal?.aborted && !approvedForm.dispatched && event.request.method === 'POST'
            && (!mainFrameId || mainFrameId === event.frameId) && url === approvedForm.url
            && new URLSearchParams(event.request.postData ?? '').toString() === approvedForm.body;
          if (!approved) {
            void cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
          }
          approvedForm.dispatched = true;
          rememberFormRequest(new URL(approvedForm.url).origin);
        }
        if (url.startsWith('http://') || url.startsWith('https://')) {
          const blocked = state.approvedNavigationOrigin && URL.parse(url)?.origin !== state.approvedNavigationOrigin
            && (!event.frameId || !mainFrameId || event.frameId === mainFrameId)
            ? { code: 'POLICY_REQUIRES_USER' as const, reason: 'The approved website redirected to a different origin.' }
            : this.options.validateNavigationUrl?.(url);
          if (blocked) {
            if (!event.frameId || !mainFrameId || event.frameId === mainFrameId) {
              state.blockedNavigation = blocked;
            }
            void cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
          }
        }
        void cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
      });
      state.navigationGuardAttached = true;
    } catch {
      // Ignore if CDP session cannot attach (e.g. non-Chromium or closed page).
    }
  }

  private async evaluateWithNavRetry<T>(
    page: Page,
    expression: (() => T) | string,
    signal?: AbortSignal,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      throwIfAborted(signal);
      try {
        return await page.evaluate(expression as any);
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message : String(error);
        if (!/Execution context was destroyed|Cannot find context|Frame was detached|navigation/i.test(msg) || attempt === 2) {
          throw error;
        }
        await page.waitForLoadState?.('domcontentloaded', { timeout: 3_000 }).catch(() => {});
        await delay(150, undefined, { signal });
      }
    }
    throw lastError;
  }

  private consumeBlockedNavigation(state: PageState): PageState['blockedNavigation'] {
    const blocked = state.blockedNavigation;
    state.blockedNavigation = undefined;
    return blocked;
  }

  private async resolveRefHandle(state: PageState, rawRef: string): Promise<ElementHandle<any> | undefined> {
    // Normalize short Set-of-Mark badge labels (e.g. "e3") to canonical "xopc-e3".
    const ref = /^e\d+$/.test(rawRef) ? `xopc-${rawRef}` : rawRef;
    const cached = state.refs.get(ref);
    if (cached) return cached;
    if (!state.knownRefs.has(ref)) return undefined;
    const selector = `[data-xopc-ref="${ref}"]`;
    const mainLocator = state.page.locator(selector);
    let handle: ElementHandle<any> | null = null;
    // Tier 1: fast attribute selector across main frame and child frames.
    if ((await mainLocator.count().catch(() => 0)) > 0) {
      handle = await mainLocator.first().elementHandle({ timeout: 1_000 }).catch(() => null);
    }
    if (!handle && typeof state.page.frames === 'function') {
      for (const frame of state.page.frames()) {
        if (frame === state.page.mainFrame?.()) continue;
        const frameLocator = frame.locator(selector);
        if ((await frameLocator.count().catch(() => 0)) > 0) {
          handle = await frameLocator.first().elementHandle({ timeout: 1_000 }).catch(() => null);
          if (handle) break;
        }
      }
    }
    // Tier 2: in-page WeakRef map survives React/Next.js DOM attribute reconciliation.
    if (!handle && typeof state.page.evaluateHandle === 'function') {
      const jsHandle = await state.page.evaluateHandle(
        `(globalThis.__xopcRefMap && globalThis.__xopcRefMap.get(${JSON.stringify(ref)})?.deref()) || null`,
      ).catch(() => null);
      const asEl = jsHandle?.asElement?.() ?? null;
      if (asEl) {
        const connected = await asEl.evaluate((el: any) => Boolean(el?.isConnected)).catch(() => false);
        if (connected) handle = asEl as ElementHandle<any>;
      }
      if (!handle) await jsHandle?.dispose?.().catch(() => {});
    }
    // Tier 3: semantic role+name (exact then relaxed) and link href fallback if SPA hydration remounted the DOM element.
    if (!handle) {
      const meta = state.lastNodes.find((node) => node.ref === ref);
      if (meta && typeof state.page.getByRole === 'function') {
        const validAriaRoles = new Set(['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'searchbox', 'switch']);
        if (meta.name && validAriaRoles.has(meta.role)) {
          const byRoleExact = state.page.getByRole(meta.role as any, { name: meta.name, exact: true });
          if ((await byRoleExact.count().catch(() => 0)) > 0) {
            handle = await byRoleExact.first().elementHandle({ timeout: 1_000 }).catch(() => null);
          }
          if (!handle && meta.name.length >= 4) {
            const snippet = meta.name.slice(0, 60);
            const byRoleRelaxed = state.page.getByRole(meta.role as any, { name: snippet, exact: false });
            if ((await byRoleRelaxed.count().catch(() => 0)) > 0) {
              handle = await byRoleRelaxed.first().elementHandle({ timeout: 1_000 }).catch(() => null);
            }
          }
        }
      }
      if (!handle && meta?.role === 'link' && meta.href) {
        try {
          const parsed = new URL(meta.href);
          const pathAttr = parsed.pathname + parsed.search;
          const byHref = state.page.locator(`a[href=${JSON.stringify(meta.href)}], a[href=${JSON.stringify(pathAttr)}]`);
          if ((await byHref.count().catch(() => 0)) > 0) {
            handle = await byHref.first().elementHandle({ timeout: 1_000 }).catch(() => null);
          }
        } catch {
          // Ignore invalid href
        }
      }
    }
    if (handle) state.refs.set(ref, handle);
    return handle ?? undefined;
  }

  private createPageState(page: Page, sessionId = 'default'): PageState {
    const state: PageState = {
      id: `tab_${randomUUID()}`,
      page,
      documentId: randomUUID(),
      documentMarker: '',
      revision: 0,
      refs: new Map(),
      knownRefs: new Set(),
      lastNodes: [],
      consoleErrors: [],
      failedRequests: [],
      dialogs: [],
      downloads: [],
      pendingDownloads: new Set(),
      networkEntries: [],
      pendingNetworkReads: new Set(),
      cdpTargets: new Map(),
      cdpFrameSessions: new WeakMap(),
    };
    const pushBounded = <T>(list: T[], entry: T, limit = MAX_DIAGNOSTICS) => {
      if (list.length >= limit) list.shift();
      list.push(entry);
    };
    page.on?.('framenavigated', (frame) => {
      if (typeof page.mainFrame === 'function' && frame !== page.mainFrame()) return;
      // A page can navigate between two steps, before the next observation refreshes its refs.
      invalidatePageRefs(state);
      try {
        const nextOrigin = new URL(frame.url()).origin;
        if (state.networkOrigin && state.networkOrigin !== nextOrigin) {
          state.networkEntries = [];
        }
        if (nextOrigin && nextOrigin !== 'null') state.networkOrigin = nextOrigin;
      } catch {
        // Ignore non-HTTP URLs (e.g. about:blank).
      }
    });
    page.on?.('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text().trim().replace(/\s+/g, ' ').slice(0, 300);
      if (text) pushBounded(state.consoleErrors, `error: ${text}`);
    });
    page.on?.('pageerror', (err) => {
      const text = (err instanceof Error ? err.message : String(err)).trim().replace(/\s+/g, ' ').slice(0, 300);
      if (text) pushBounded(state.consoleErrors, `pageerror: ${text}`);
    });
    page.on?.('response', (res) => {
      const status = res.status();
      const rawUrl = res.url();
      const req = res.request?.();
      const method = req?.method?.() ?? 'GET';
      const safeUrl = redactBrowserUrl(rawUrl);
      if (status >= 400) {
        pushBounded(state.failedRequests, `${status} ${method} ${safeUrl.slice(0, 240)}`);
      }
      const resourceType = req?.resourceType?.();
      const headers = typeof res.headers === 'function' ? res.headers() : {};
      const contentType = headers['content-type'] ?? headers['Content-Type'];
      if (!isCapturableNetworkResponse(rawUrl, resourceType, contentType)) return;
      const entry: BrowserNetworkEntry = {
        url: safeUrl,
        method,
        status,
        ...(contentType ? { contentType: contentType.split(';', 1)[0]?.trim() } : {}),
        ...(resourceType ? { resourceType } : {}),
        timestamp: Date.now(),
      };
      if (state.networkEntries.length >= MAX_BUFFERED_NETWORK_ENTRIES) {
        state.networkEntries.shift();
      }
      state.networkEntries.push(entry);
      if (typeof res.text === 'function' && status !== 204 && status !== 304) {
        const readPromise = res.text()
          .then((bodyText) => {
            const sanitized = sanitizeNetworkBody(bodyText, contentType);
            if (sanitized.bodyJson !== undefined) entry.bodyJson = sanitized.bodyJson;
            if (sanitized.bodyPreview !== undefined) entry.bodyPreview = sanitized.bodyPreview;
            if (sanitized.bodyTruncated) entry.bodyTruncated = true;
          })
          .catch(() => {
            // Body unavailable (e.g. CORS preflight, redirected, or evicted).
          })
          .finally(() => {
            state.pendingNetworkReads.delete(readPromise);
          });
        state.pendingNetworkReads.add(readPromise);
      }
    });
    page.on?.('dialog', (dialog) => {
      const kind = dialog.type();
      const message = dialog.message().trim().replace(/\s+/g, ' ').slice(0, 240);
      pushBounded(state.dialogs, `[${kind}] ${message}`, 10);
      if (kind === 'alert') void dialog.accept().catch(() => {});
      else void dialog.dismiss().catch(() => {});
    });
    page.on?.('download', (download) => {
      const rawName = download.suggestedFilename?.() || `download-${Date.now()}`;
      const cleanedName = basename(rawName)
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/^[._-]+/, '');
      const safeName = cleanedName || `download-${Date.now()}`;
      const baseDir = this.options.downloadsDir;
      if (!baseDir) return;
      const targetDir = join(baseDir, sessionId, randomUUID());
      mkdirSync(targetDir, { recursive: true });
      const targetPath = join(targetDir, safeName);
      const details = { filename: safeName, path: targetPath, url: redactBrowserUrl(download.url?.() ?? '') };
      const task = download.saveAs(targetPath).then(() => {
        let sizeBytes: number | undefined;
        try { sizeBytes = statSync(targetPath).size; } catch { /* ignore */ }
        pushBounded(state.downloads, { ...details, ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}) }, 20);
      }, () => {
        pushBounded(state.downloads, { ...details, failed: true }, 20);
      }).finally(() => {
        state.pendingDownloads.delete(task);
      });
      state.pendingDownloads.add(task);
    });
    return state;
  }

  private async listTabs(session: SessionState): Promise<BrowserTab[]> {
    return Promise.all([...session.tabs.values()].map(async (state) => ({
      id: state.id,
      url: state.page.url(),
      title: await state.page.title().catch(() => ''),
      active: state.id === session.activeTabId,
    })));
  }
}

function diffNodes(previous: BrowserNode[], next: BrowserNode[]) {
  const before = new Map(previous.map((node) => [node.ref, node]));
  const after = new Map(next.map((node) => [node.ref, node]));
  const added = next.filter((node) => !before.has(node.ref));
  const changed = next.filter((node) => {
    const old = before.get(node.ref);
    return old && JSON.stringify(old) !== JSON.stringify(node);
  });
  const removed = previous.filter((node) => !after.has(node.ref)).map((node) => node.ref);
  return { added, changed, removed };
}

function stale(observation: BrowserObservation): BrowserControlResult {
  return { ok: false, error: { code: 'STALE_OBSERVATION', message: 'The page changed. Use the attached observation and retry with its revision.', observation } };
}

function targetNotFound(ref: string): BrowserControlResult {
  return { ok: false, error: { code: 'TARGET_NOT_FOUND', message: `Target ${ref || '(missing)'} was not found.` } };
}

function failureFrom(error: unknown): BrowserControlResult {
  const message = error instanceof Error ? error.message : String(error);
  const code: BrowserControlError['code'] = /aborted/i.test(message) ? 'ABORTED' : /timeout|timed out/i.test(message) ? 'TIMEOUT' : 'DRIVER_UNAVAILABLE';
  return { ok: false, error: { code, message } };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Operation was aborted');
}
