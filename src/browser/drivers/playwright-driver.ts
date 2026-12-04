import { browserDom, redactBrowserUrl } from '@xopcai/browser-control-contract';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type {
  BrowserActionInput,
  BrowserControlError,
  BrowserControlResult,
  BrowserNavigateInput,
  BrowserNode,
  BrowserObservation,
  BrowserObservationDownload,
  BrowserObservationViewport,
  BrowserObserveInput,
  BrowserTab,
  BrowserTabsInput,
} from '@xopcai/browser-control-contract';
import type { Browser, BrowserContext, ElementHandle, Page } from 'playwright-core';

import { verifyBrowserExpectation } from '../verification/expectation.js';
import type {
  BrowserDriver,
  BrowserInteractiveInput,
  BrowserPrimitiveInput,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
} from './browser-driver.js';

export interface PlaywrightConnection {
  browser: Browser;
  context?: BrowserContext;
  release?: () => Promise<void>;
}

export interface PlaywrightDriverOptions {
  connect: () => Promise<PlaywrightConnection>;
  isolateSessions?: boolean;
  maxNodes: number;
  maxCharacters: number;
  visualFallback: boolean;
  actionTimeoutMs: number;
  downloadsDir?: string;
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
  blockedNavigation?: { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string };
}

interface SessionState {
  context: BrowserContext;
  activeTabId: string;
  tabs: Map<string, PageState>;
}

const MAX_DIAGNOSTICS = 20;
const EXPECTATION_SETTLE_MS = 1_000;
const EXPECTATION_POLL_MS = 50;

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
    '[role="switch"]', '[tabindex]:not([tabindex="-1"])',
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
    return normalize(
      labelText
      || el.getAttribute('aria-label')
      || directLabel
      || el.getAttribute('alt')
      || el.getAttribute('placeholder')
      || buttonValue
      || el.innerText
      || el.textContent
      || el.getAttribute('title')
      || '',
      240,
    );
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
  const maxScan = maxNodes * 4;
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
      if (el.shadowRoot && !visitedContainers.has(el.shadowRoot)) {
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

  const active = deepActive();
  const usedRefs = new Set();
  const nodes = [];
  const capturedTexts = new Set();
  let interactiveCount = 0;
  let characters = 0;

  for (const el of collected) {
    if (nodes.length >= maxNodes) break;
    if (!isVisible(el)) continue;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'LABEL' && (el.control || (el.querySelector && el.querySelector('input,select,textarea')))) continue;
    const role = getRole(el);
    const name = getName(el);
    const sensitive = isSensitive(el);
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

    const existing = el.getAttribute('data-xopc-ref');
    let ref = existing && /^xopc-e\\d+$/.test(existing) && !usedRefs.has(existing)
      ? existing
      : 'xopc-e' + (root.__xopcRefCounter = (root.__xopcRefCounter || 0) + 1);
    if (ref !== existing) el.setAttribute('data-xopc-ref', ref);
    usedRefs.add(ref);

    const states = [];
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if (el.checked || el.getAttribute('aria-checked') === 'true') states.push('checked');
    if (active === el) states.push('focused');
    if (el.getAttribute('aria-expanded') === 'true') states.push('expanded');
    if (el.getAttribute('aria-selected') === 'true') states.push('selected');
    if (sensitive) states.push('sensitive');
    if ((tag === 'BUTTON' || tag === 'INPUT') && String(el.type || '').toLowerCase() === 'submit') {
      states.push('submit');
    } else if (tag === 'BUTTON' && !el.hasAttribute('type') && el.closest && el.closest('form')) {
      states.push('submit');
    }

    const description = el.getAttribute('aria-description') || undefined;
    const size = name.length + (value ? value.length : 0) + (description ? description.length : 0);
    if (characters + size > maxCharacters && nodes.length > 0) break;
    characters += size;

    const rect = el.getBoundingClientRect();
    const href = tag === 'A' ? redactHref(el.href) : undefined;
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

  const docEl = doc.documentElement;
  const vpWidth = Math.round(root.innerWidth || (docEl && docEl.clientWidth) || 1280);
  const vpHeight = Math.round(root.innerHeight || (docEl && docEl.clientHeight) || 720);
  const scrollY = Math.round(root.scrollY || (docEl && docEl.scrollTop) || 0);
  const scrollHeight = Math.round(Math.max((docEl && docEl.scrollHeight) || 0, (doc.body && doc.body.scrollHeight) || 0, vpHeight));
  const maxScroll = Math.max(1, scrollHeight - vpHeight);
  const scrollPercent = scrollHeight <= vpHeight ? 100 : Math.min(100, Math.max(0, Math.round((scrollY / maxScroll) * 100)));
  const viewport = { width: vpWidth, height: vpHeight, scrollY, scrollHeight, scrollPercent };

  // Two-pass text extraction: prioritize blocks currently visible in the viewport so
  // scrolling down on long pages surfaces the newly visible content instead of top-of-page text.
  const TEXT_BLOCK_SELECTOR = 'p, li, td, th, dd, dt, h4, h5, h6, pre, blockquote, figcaption, [role="cell"], [role="listitem"]';
  const inViewportTexts = [];
  const offViewportTexts = [];
  const seenExcerpt = new Set();
  for (const container of visitedContainers) {
    const textEls = container.querySelectorAll ? Array.from(container.querySelectorAll(TEXT_BLOCK_SELECTOR)) : [];
    for (const el of textEls) {
      if (!isVisible(el)) continue;
      if (el.querySelector && el.querySelector('p, li, td, th, pre, blockquote')) continue;
      const text = normalize(el.innerText || el.textContent || '', 320);
      if (!text || text.length < 2) continue;
      if (capturedTexts.has(text) || seenExcerpt.has(text)) continue;
      seenExcerpt.add(text);
      const rect = el.getBoundingClientRect();
      if (rect.bottom >= -20 && rect.top <= vpHeight + 20) {
        inViewportTexts.push(text);
      } else {
        offViewportTexts.push(text);
      }
    }
  }
  const excerptParts = [];
  let excerptChars = 0;
  const MAX_EXCERPT = 1800;
  for (const text of inViewportTexts.concat(offViewportTexts)) {
    if (excerptChars >= MAX_EXCERPT) break;
    excerptParts.push(text);
    excerptChars += text.length + 1;
  }
  const textExcerpt = excerptParts.length > 0 ? excerptParts.join('\\n').slice(0, MAX_EXCERPT) : undefined;

  return { nodes, interactiveCount, textExcerpt, viewport };
})`;

export class PlaywrightDriver implements BrowserDriver {
  readonly kind = 'playwright' as const;

  private connection: PlaywrightConnection | null = null;
  private sessions = new Map<string, SessionState>();

  constructor(private readonly options: PlaywrightDriverOptions) {}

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
      const size = state?.page.viewportSize();
      return { width: size?.width ?? 1280, height: size?.height ?? 720, version: 1 };
    };
    return {
      sessionId,
      getViewport,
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
        let stopped = false;
        let currentCdp: Awaited<ReturnType<BrowserContext['newCDPSession']>> | undefined;
        let attachedPage: Page | undefined;

        const attach = async (page: Page): Promise<void> => {
          if (stopped || attachedPage === page) return;
          const previous = currentCdp;
          currentCdp = undefined;
          attachedPage = page;
          if (previous) {
            await previous.send('Page.stopScreencast').catch(() => {});
            await previous.detach().catch(() => {});
          }
          const initial = await page.screenshot({ type: 'jpeg', quality: 65, fullPage: false, scale: 'css' }).catch(() => null);
          if (!stopped && initial && initial.length > 0) {
            const vp = getViewport();
            onFrame({ bytes: Uint8Array.from(initial), width: vp.width, height: vp.height, timestamp: Date.now() });
          }
          if (stopped) return;
          const cdp = await session.context.newCDPSession(page);
          if (stopped) { await cdp.detach().catch(() => {}); return; }
          currentCdp = cdp;
          cdp.on('Page.screencastFrame', (event: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) => {
            void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
            if (stopped || currentCdp !== cdp) return;
            const bytes = Uint8Array.from(Buffer.from(event.data, 'base64'));
            const vp = getViewport();
            onFrame({
              bytes,
              width: event.metadata?.deviceWidth ?? vp.width,
              height: event.metadata?.deviceHeight ?? vp.height,
              timestamp: Date.now(),
            });
          });
          await cdp.send('Page.startScreencast', {
            format: 'jpeg',
            quality: 65,
            maxWidth: 1280,
            maxHeight: 720,
            everyNthFrame: 1,
          });
        };

        await attach(state.page);
        const tabWatcher = setInterval(() => {
          if (stopped) return;
          const current = this.sessions.get(sessionId);
          const nextPage = current?.tabs.get(current.activeTabId)?.page;
          if (nextPage && nextPage !== attachedPage) void attach(nextPage).catch(() => {});
        }, 500);
        tabWatcher.unref?.();

        return async () => {
          if (stopped) return;
          stopped = true;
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
      dispatchInput: async (input: BrowserInteractiveInput) => {
        const page = activePage();
        const vp = getViewport();
        const clamp = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
        if (input.kind === 'pointer') {
          const px = Math.round(clamp(input.x) * vp.width);
          const py = Math.round(clamp(input.y) * vp.height);
          const button = input.button ?? 'left';
          if (input.phase === 'click') {
            await page.mouse.click(px, py, { button });
          } else if (input.phase === 'down') {
            await page.mouse.move(px, py);
            await page.mouse.down({ button });
          } else if (input.phase === 'move') {
            await page.mouse.move(px, py);
          } else if (input.phase === 'up') {
            await page.mouse.move(px, py);
            await page.mouse.up({ button });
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
          await page.keyboard.press(input.key);
        } else if (input.kind === 'navigate') {
          if (input.action === 'back') await page.goBack({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
          else if (input.action === 'forward') await page.goForward({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
          else if (input.action === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {});
        }
      },
      invalidateRefs: () => {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        for (const tab of session.tabs.values()) {
          tab.refs.clear();
          tab.knownRefs.clear();
          tab.lastNodes = [];
          tab.documentMarker = '';
        }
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

  async createSession(sessionId: string): Promise<void> {
    if (this.sessions.has(sessionId)) return;
    await this.connect();
    const connection = this.connection;
    if (!connection) throw new Error('Playwright driver is not connected');
    const context = this.options.isolateSessions
      ? await connection.browser.newContext({ viewport: { width: 1280, height: 720 } })
      : connection.context;
    if (!context) throw new Error('Playwright browser context is unavailable');
    try {
      // Install network-level navigation/redirect guard before opening any page so
      // 302 redirects to cloud metadata or blocked domains are aborted before a packet leaves.
      if (this.options.validateNavigationUrl && typeof context.route === 'function') {
        await context.route('**/*', async (route) => {
          const req = route.request();
          if (req.isNavigationRequest()) {
            const url = req.url();
            if (url.startsWith('http://') || url.startsWith('https://')) {
              const blocked = this.options.validateNavigationUrl?.(url);
              if (blocked) {
                const current = this.sessions.get(sessionId);
                const active = current?.tabs.get(current.activeTabId);
                if (active) active.blockedNavigation = blocked;
                await route.abort('blockedbyclient').catch(() => {});
                return;
              }
              // Inspect 3xx redirects before Chromium opens a socket to the redirect target.
              if (req.method() === 'GET' && typeof route.fetch === 'function') {
                try {
                  const response = await route.fetch({ maxRedirects: 0 });
                  const status = response.status();
                  const location = response.headers()['location'];
                  if (status >= 300 && status < 400 && location) {
                    const nextUrl = new URL(location, url).toString();
                    const redirectBlocked = this.options.validateNavigationUrl?.(nextUrl);
                    if (redirectBlocked) {
                      const current = this.sessions.get(sessionId);
                      const active = current?.tabs.get(current.activeTabId);
                      if (active) active.blockedNavigation = redirectBlocked;
                      await route.abort('blockedbyclient').catch(() => {});
                      return;
                    }
                  }
                  await route.fulfill({ response }).catch(() => {});
                  return;
                } catch {
                  // Fall through to abort/continue on cancelled/closed context.
                  await route.abort().catch(() => {});
                  return;
                }
              }
            }
          }
          await route.continue().catch(() => {});
        });
      }
      const page = await context.newPage();
      const state = this.createPageState(page, sessionId);
      const sessionState: SessionState = { context, activeTabId: state.id, tabs: new Map([[state.id, state]]) };
      this.sessions.set(sessionId, sessionState);
      // Track popups / target="_blank" tabs automatically so navigation doesn't lose new tabs.
      context.on?.('page', (popupPage: Page) => {
        const current = this.sessions.get(sessionId);
        if (!current) return;
        for (const existing of current.tabs.values()) {
          if (existing.page === popupPage) return;
        }
        const popupState = this.createPageState(popupPage, sessionId);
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
    if (this.options.isolateSessions) await session.context.close();
    else for (const state of session.tabs.values()) await state.page.close().catch(() => {});
    this.sessions.delete(sessionId);
  }

  async navigate(sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    const startedAt = Date.now();
    let active: PageState | undefined;
    try {
      const state = await this.activeState(sessionId);
      active = state;
      state.blockedNavigation = undefined;
      throwIfAborted(signal);
      await state.page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs });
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
      const observation = await this.observeAfterAction(sessionId, state, input, signal);
      return this.verifiedResult(input, observation, startedAt, 'read');
    } catch (error) {
      const blocked = active ? this.consumeBlockedNavigation(active) : undefined;
      if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };
      return failureFrom(error);
    }
  }

  async observe(sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation> {
    throwIfAborted(signal);
    const state = await this.activeState(sessionId);
    return this.observePage(sessionId, state, input.visual, signal);
  }

  private async observePage(
    sessionId: string, state: PageState, visualMode: BrowserObserveInput['visual'], signal?: AbortSignal,
  ): Promise<BrowserObservation> {
    throwIfAborted(signal);
    const marker = await state.page.evaluate(() => {
      const root = globalThis as any;
      return `${root.location.href}|${root.performance.timeOrigin}`;
    });
    if (marker !== state.documentMarker) {
      state.documentMarker = marker;
      state.documentId = randomUUID();
      state.revision = 0;
      state.refs.clear();
      state.knownRefs.clear();
      state.lastNodes = [];
      state.consoleErrors = [];
      state.failedRequests = [];
      state.dialogs = [];
    }

    const observed = await state.page.evaluate(
      `${OBSERVE_PAGE_FN}(${JSON.stringify({ maxNodes: this.options.maxNodes, maxCharacters: this.options.maxCharacters })})`,
    ) as {
      nodes: BrowserNode[];
      interactiveCount: number;
      textExcerpt?: string;
      viewport?: BrowserObservationViewport;
    };

    const { nodes, interactiveCount, textExcerpt, viewport } = observed;
    state.revision += 1;
    state.refs.clear();
    state.knownRefs = new Set(nodes.map((node) => node.ref));
    const changes = diffNodes(state.lastNodes, nodes);
    state.lastNodes = nodes;
    const focused = nodes.find((node) => node.states.includes('focused'))?.ref;
    const hasReadableContent = interactiveCount > 0 || (textExcerpt?.length ?? 0) >= 24;
    const visual = await this.captureVisual(state.page, visualMode ?? 'auto', hasReadableContent ? 1 : 0);
    const hasDiagnostics = state.consoleErrors.length > 0 || state.failedRequests.length > 0;
    const session = this.sessions.get(sessionId);
    return {
      sessionId,
      tabId: state.id,
      revision: state.revision,
      documentId: state.documentId,
      url: redactBrowserUrl(state.page.url()),
      title: await state.page.title().catch(() => ''),
      focused,
      ...(viewport ? { viewport } : {}),
      ...(session && session.tabs.size > 1 ? { tabCount: session.tabs.size } : {}),
      nodes,
      ...(textExcerpt ? { textExcerpt } : {}),
      changes,
      visual,
      ...(hasDiagnostics ? {
        diagnostics: {
          consoleErrors: [...state.consoleErrors],
          failedRequests: [...state.failedRequests],
        },
      } : {}),
      ...(state.dialogs.length > 0 ? { dialogs: [...state.dialogs] } : {}),
      ...(state.downloads.length > 0 ? { downloads: [...state.downloads] } : {}),
    };
  }

  async perform(sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal): Promise<BrowserControlResult> {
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
        state.revision += 1;
        const observation: BrowserObservation = { sessionId, tabId: state.id, revision: state.revision,
          documentId: state.documentId, url: state.page.url(), title: await state.page.title(),
          nodes: [resolved.node], changes: { added: [resolved.node], changed: [], removed: [] } };
        return { ok: true, receipt: { action: 'resolve', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } };
      }
      if ('revision' in input && input.revision !== state.revision) {
        return stale(await this.observePage(sessionId, state, 'never', signal));
      }
      const handle = 'ref' in input && input.ref ? await this.resolveRefHandle(state, input.ref) : undefined;
      if ('ref' in input && input.ref && !handle) return targetNotFound(input.ref);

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
      switch (input.action) {
        case 'click':
          await handle!.click({ timeout: this.options.actionTimeoutMs });
          break;
        case 'hover':
          await handle!.hover({ timeout: this.options.actionTimeoutMs });
          break;
        case 'fill':
          await handle!.fill(input.value, { timeout: this.options.actionTimeoutMs });
          if (input.submit) {
            throwIfAborted(signal);
            await handle!.press('Enter');
          }
          break;
        case 'check':
          await handle!.setChecked(input.checked, { timeout: this.options.actionTimeoutMs });
          break;
        case 'select':
          await handle!.selectOption(input.value);
          break;
        case 'press':
          if (handle) await handle.press(input.key);
          else await state.page.keyboard.press(input.key);
          break;
        case 'scroll':
          if (handle) await handle.evaluate((element, deltaY) => element.scrollBy({ top: deltaY }), input.deltaY);
          else await state.page.evaluate(`window.scrollBy(0, ${Number.isFinite(input.deltaY) ? input.deltaY : 0})`);
          break;
        case 'wait':
          await this.wait(state, input, signal);
          break;
        case 'upload':
          await handle!.setInputFiles(input.paths);
          break;
      }

      const blocked = this.consumeBlockedNavigation(state);
      if (blocked) return { ok: false, error: { code: blocked.code, message: blocked.reason } };

      if (input.action === 'click') {
        const popup = popupWaiter ? await popupWaiter : null;
        if (popup) {
          await popup.waitForLoadState('domcontentloaded', { timeout: Math.min(5_000, this.options.actionTimeoutMs) }).catch(() => {});
        }
        // If clicking opened a popup tab, observe the newly activated tab instead of the opener.
        const currentState = await this.activeState(sessionId);
        if (currentState !== state) {
          await currentState.page.waitForLoadState('domcontentloaded', { timeout: Math.min(5_000, this.options.actionTimeoutMs) }).catch(() => {});
          const observation = await this.observeAfterAction(sessionId, currentState, input, signal);
          return this.verifiedResult(input, observation, startedAt, 'draft');
        }
      }
      if (!this.options.isolateSessions) await state.page.waitForTimeout(200);
      const observation = await this.observeAfterAction(sessionId, state, input, signal);
      return this.verifiedResult(input, observation, startedAt, 'draft');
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

  private async wait(state: PageState, input: Extract<BrowserPrimitiveInput, { action: 'wait' }>, signal?: AbortSignal): Promise<void> {
    const timeout = input.timeoutMs ?? this.options.actionTimeoutMs;
    if (input.condition === 'page_idle') {
      await state.page.waitForLoadState('networkidle', { timeout });
      return;
    }
    if (input.condition === 'text') {
      if (!input.value) throw new Error('wait text requires value');
      const text = state.page.getByText(input.value, { exact: false }).first();
      if (!this.options.isolateSessions) {
        await text.waitFor({ state: 'visible', timeout });
        return;
      }
      const deadline = Date.now() + timeout;
      do {
        throwIfAborted(signal);
        if (await text.isVisible()) return;
        await delay(Math.min(EXPECTATION_POLL_MS, Math.max(0, deadline - Date.now())), undefined, { signal });
      } while (Date.now() < deadline);
      throw new Error('Timed out waiting for the requested text');
    }
    if (!input.ref) throw new Error(`wait ${input.condition} requires ref`);
    const handle = await this.resolveRefHandle(state, input.ref);
    if (!handle && input.condition === 'hidden') return;
    if (!handle) throw new Error(`Target ${input.ref} was not found`);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const visible = await handle.isVisible().catch(() => false);
      if ((input.condition === 'visible' && visible) || (input.condition === 'hidden' && !visible)) return;
      await state.page.waitForTimeout(100);
    }
    throw new Error(`Timed out waiting for ${input.ref} to become ${input.condition}`);
  }

  private verifiedResult(
    input: BrowserActionInput,
    observation: BrowserObservation,
    startedAt: number,
    risk: 'read' | 'draft',
  ): BrowserControlResult {
    const expectation = 'expect' in input ? input.expect : undefined;
    const failed = verifyBrowserExpectation(expectation, observation);
    if (failed) return { ok: false, error: { code: 'EXPECTATION_FAILED', message: failed, observation } };
    return {
      ok: true,
      receipt: { action: input.action, risk, durationMs: Date.now() - startedAt, verified: true, observation },
    };
  }

  private async observeAfterAction(
    sessionId: string, state: PageState, input: BrowserActionInput, signal?: AbortSignal,
  ): Promise<BrowserObservation> {
    const expectation = 'expect' in input ? input.expect : undefined;
    if (!this.options.isolateSessions || !expectation) return this.observePage(sessionId, state, 'auto', signal);
    const { lastNodes, documentId } = state;
    const deadline = Date.now() + Math.min(EXPECTATION_SETTLE_MS, this.options.actionTimeoutMs);
    let observation = await this.observePage(sessionId, state, 'never', signal);
    while (verifyBrowserExpectation(expectation, observation) && Date.now() < deadline) {
      await delay(Math.min(EXPECTATION_POLL_MS, Math.max(0, deadline - Date.now())), undefined, { signal });
      observation = await this.observePage(sessionId, state, 'never', signal);
    }
    return {
      ...observation,
      changes: diffNodes(observation.documentId === documentId ? lastNodes : [], observation.nodes),
      visual: await this.captureVisual(state.page, 'auto', observation.nodes.length),
    };
  }

  private async captureVisual(page: Page, mode: BrowserObserveInput['visual'], nodeCount: number) {
    if (mode === 'never') return undefined;
    const visualPage = mode === 'always' || (this.options.visualFallback && (
      nodeCount === 0
      || await page.locator('canvas,embed[type="application/pdf"],object[type="application/pdf"]').count() > 0
    ));
    if (!visualPage) return undefined;
    const data = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false, scale: 'css' });
    const viewport = page.viewportSize();
    return {
      mimeType: 'image/jpeg' as const,
      data: data.toString('base64'),
      width: viewport?.width,
      height: viewport?.height,
    };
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

  private consumeBlockedNavigation(state: PageState): PageState['blockedNavigation'] {
    const blocked = state.blockedNavigation;
    state.blockedNavigation = undefined;
    return blocked;
  }

  private async resolveRefHandle(state: PageState, ref: string): Promise<ElementHandle<any> | undefined> {
    const cached = state.refs.get(ref);
    if (cached) return cached;
    if (!state.knownRefs.has(ref)) return undefined;
    const selector = `[data-xopc-ref="${ref}"]`;
    const mainLocator = state.page.locator(selector);
    let handle: ElementHandle<any> | null = null;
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
    };
    const pushBounded = (list: string[], entry: string, limit = MAX_DIAGNOSTICS) => {
      if (list.length >= limit) list.shift();
      list.push(entry);
    };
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
      if (status < 400) return;
      const method = res.request?.().method?.() ?? 'GET';
      const safeUrl = redactBrowserUrl(res.url()).slice(0, 240);
      pushBounded(state.failedRequests, `${status} ${method} ${safeUrl}`);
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
      const safeName = basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || `download-${Date.now()}`;
      const baseDir = this.options.downloadsDir;
      if (!baseDir) return;
      const targetDir = join(baseDir, sessionId);
      mkdirSync(targetDir, { recursive: true });
      const targetPath = join(targetDir, safeName);
      void download.saveAs(targetPath).then(() => {
        if (state.downloads.length >= 20) state.downloads.shift();
        state.downloads.push({
          filename: safeName,
          path: targetPath,
          url: redactBrowserUrl(download.url?.() ?? ''),
        });
      }).catch(() => {});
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
