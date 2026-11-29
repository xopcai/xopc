import { browserDom } from '@xopcai/browser-control-contract';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type {
  BrowserActionInput,
  BrowserControlError,
  BrowserControlResult,
  BrowserNavigateInput,
  BrowserNode,
  BrowserObservation,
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
}

interface PageState {
  id: string;
  page: Page;
  documentId: string;
  documentMarker: string;
  revision: number;
  refs: Map<string, ElementHandle<any>>;
  lastNodes: BrowserNode[];
}

interface SessionState {
  context: BrowserContext;
  activeTabId: string;
  tabs: Map<string, PageState>;
}

interface RawNode {
  ref: string;
  role: string;
  name: string;
  value?: string;
  description?: string;
  states: string[];
  bounds?: { x: number; y: number; width: number; height: number };
}

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const EXPECTATION_SETTLE_MS = 1_000;
const EXPECTATION_POLL_MS = 50;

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
      const state = this.createPageState(await context.newPage());
      this.sessions.set(sessionId, { context, activeTabId: state.id, tabs: new Map([[state.id, state]]) });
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
    try {
      const state = await this.activeState(sessionId);
      throwIfAborted(signal);
      await state.page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: this.options.actionTimeoutMs });
      const observation = await this.observeAfterAction(sessionId, state, input, signal);
      return this.verifiedResult(input, observation, startedAt, 'read');
    } catch (error) {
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
      state.lastNodes = [];
    }

    const candidates = state.page.locator(INTERACTIVE_SELECTOR);
    const count = Math.min(await candidates.count(), this.options.maxNodes * 3);
    const nodes: BrowserNode[] = [];
    const refs = new Map<string, ElementHandle<any>>();
    let characters = 0;

    for (let index = 0; index < count && nodes.length < this.options.maxNodes; index += 1) {
      throwIfAborted(signal);
      const locator = candidates.nth(index);
      if (!await locator.isVisible().catch(() => false)) continue;
      const handle = await locator.elementHandle() as ElementHandle<any> | null;
      if (!handle) continue;
      let raw = await handle.evaluate((element: any, elementIndex) => {
        const html = element as any;
        const tag = element.tagName.toLowerCase();
        const input = element as any;
        const explicitRole = element.getAttribute('role');
        const implicitRole = tag === 'a' ? 'link'
          : tag === 'button' ? 'button'
          : tag === 'select' ? 'combobox'
          : tag === 'textarea' ? 'textbox'
          : tag === 'summary' ? 'button'
          : tag === 'input' && input.type === 'checkbox' ? 'checkbox'
          : tag === 'input' && input.type === 'radio' ? 'radio'
          : tag === 'input' ? 'textbox'
          : 'interactive';
        const label = tag === 'input' || tag === 'textarea' || tag === 'select'
          ? (input.labels?.[0]?.innerText ?? '')
          : '';
        const name = element.getAttribute('aria-label')
          || label
          || element.getAttribute('alt')
          || element.getAttribute('placeholder')
          || html.innerText
          || element.getAttribute('title')
          || '';
        const rect = element.getBoundingClientRect();
        const root = globalThis as typeof globalThis & { __xopcRefCounter?: number };
        root.__xopcRefCounter = (root.__xopcRefCounter ?? 0) + 1;
        const existing = element.getAttribute('data-xopc-ref');
        const ref = existing && /^xopc-e\d+$/.test(existing) ? existing : `xopc-e${root.__xopcRefCounter}`;
        if (ref !== existing) element.setAttribute('data-xopc-ref', ref);
        const states: string[] = [];
        const autocomplete = element.getAttribute('autocomplete')?.toLowerCase() ?? '';
        const sensitive = input.type === 'password' || /^(cc-|one-time-code$|transaction-)/.test(autocomplete);
        if ((element as any).disabled) states.push('disabled');
        if ((element as any).checked) states.push('checked');
        if ((globalThis as any).document.activeElement === element) states.push('focused');
        if (element.getAttribute('aria-expanded') === 'true') states.push('expanded');
        if (sensitive) states.push('sensitive');
        if ((tag === 'button' || tag === 'input') && input.type === 'submit') states.push('submit');
        return {
          ref,
          role: explicitRole || implicitRole,
          name: name.trim().replace(/\s+/g, ' ').slice(0, 240),
          value: !sensitive && 'value' in element ? String((element as any).value ?? '').slice(0, 500) : undefined,
          description: element.getAttribute('aria-description') ?? undefined,
          states,
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          elementIndex,
        } satisfies RawNode & { elementIndex: number };
      }, index);
      if (refs.has(raw.ref)) {
        const ref = `xopc-e${Date.now()}${index}`;
        await handle.evaluate((element, nextRef) => element.setAttribute('data-xopc-ref', nextRef), ref);
        raw = { ...raw, ref };
      }
      characters += raw.name.length + (raw.value?.length ?? 0) + (raw.description?.length ?? 0);
      if (characters > this.options.maxCharacters) break;
      const node: BrowserNode = raw;
      nodes.push(node);
      refs.set(node.ref, handle);
    }

    state.revision += 1;
    state.refs = refs;
    const changes = diffNodes(state.lastNodes, nodes);
    state.lastNodes = nodes;
    const focused = nodes.find((node) => node.states.includes('focused'))?.ref;
    const visual = await this.captureVisual(state.page, visualMode ?? 'auto', nodes.length);
    return {
      sessionId,
      tabId: state.id,
      revision: state.revision,
      documentId: state.documentId,
      url: state.page.url(),
      title: await state.page.title().catch(() => ''),
      focused,
      nodes,
      changes,
      visual,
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
        state.revision += 1;
        const observation: BrowserObservation = { sessionId, tabId: state.id, revision: state.revision,
          documentId: state.documentId, url: state.page.url(), title: await state.page.title(),
          nodes: [resolved.node], changes: { added: [resolved.node], changed: [], removed: [] } };
        return { ok: true, receipt: { action: 'resolve', risk: 'read', durationMs: Date.now() - startedAt, verified: true, observation } };
      }
      if ('revision' in input && input.revision !== state.revision) {
        return stale(await this.observePage(sessionId, state, 'never', signal));
      }
      const handle = 'ref' in input && input.ref ? state.refs.get(input.ref) : undefined;
      if ('ref' in input && input.ref && !handle) return targetNotFound(input.ref);

      switch (input.action) {
        case 'click':
          await handle!.click({ timeout: this.options.actionTimeoutMs });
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
          else await state.page.mouse.wheel(0, input.deltaY);
          break;
        case 'wait':
          await this.wait(state, input, signal);
          break;
        case 'upload':
          await handle!.setInputFiles(input.paths);
          break;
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
        const state = this.createPageState(page);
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
          const next = this.createPageState(await session.context.newPage());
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
    const handle = state.refs.get(input.ref);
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

  private createPageState(page: Page): PageState {
    return {
      id: `tab_${randomUUID()}`,
      page,
      documentId: randomUUID(),
      documentMarker: '',
      revision: 0,
      refs: new Map(),
      lastNodes: [],
    };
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
