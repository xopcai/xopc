import type { CDPSession, Page } from 'playwright-core';
import type {
  ManagedBrowserTabSummary,
  ManagedViewportPreset,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { BrowserPreviewIce } from '@xopcai/realtime-protocol';

import type {
  BrowserInteractiveInput,
  BrowserOverlayStatus,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
  ManagedWebRtcPublisherCallbacks,
  ManagedWebRtcPublisherSession,
} from '../drivers/browser-driver.js';
import { credentialFillScript, totpFillScript } from '../vault/fill-script.js';

const VAULT_ISOLATED_WORLD_NAME = 'xopc-vault-fill';
const DESKTOP_VIEWPORT = { width: 1280, height: 800, dpr: 1 };
const MOBILE_VIEWPORT = { width: 390, height: 844, dpr: 2 };

export interface PlaywrightLiveHandleDelegates {
  getPage: () => Page;
  getTabs: () => ManagedBrowserTabSummary[];
  getActiveTabId: () => string | undefined;
  switchTab?: (tabId: string) => Promise<void>;
  closeTab?: (tabId: string) => Promise<void>;
  createTab?: (url?: string) => Promise<void>;
  /** Optional WebRTC publisher for a managed browser. */
  createWebRtcPublisher?: (
    ice: BrowserPreviewIce,
    callbacks: ManagedWebRtcPublisherCallbacks,
  ) => Promise<ManagedWebRtcPublisherSession | undefined>;
  /** Optional screencast encoding overrides (e.g. lower rate/quality for extension relay). */
  screencastOptions?: {
    quality?: number;
    everyNthFrame?: number;
  };
  /** Optional Electron HKDF sealed credential fill bridge. */
  fillCredentials?: (
    origin: string,
    credentials: { username: string; password: string },
  ) => Promise<{ filledUsername: boolean; filledPassword: boolean }>;
  /** Optional Electron HKDF sealed TOTP fill bridge. */
  fillTotpCode?: (origin: string, code: string) => Promise<{ filled: boolean }>;
  /** True when backed by a headed native OS browser window (e.g. Managed Real Chrome). */
  hasNativeWindow?: boolean;
  /** Optional hook to restore, dock, and focus the headed native browser window. */
  focusNativeWindow?: (anchorBounds?: { x: number; y: number; width: number; height: number }) => Promise<void>;
}

/**
 * Compact `ManagedBrowserLiveHandle` backed by a Playwright `Page` + CDP session.
 * Bridges screencast, live interactive input, calm vector overlay telemetry, and
 * isolated-world Vault autofill into `ManagedBrowserLiveRuntime`.
 */
export class PlaywrightLiveHandle implements ManagedBrowserLiveHandle {
  private viewport: ManagedBrowserViewport = {
    width: DESKTOP_VIEWPORT.width,
    height: DESKTOP_VIEWPORT.height,
    dpr: DESKTOP_VIEWPORT.dpr,
    preset: 'desktop',
    version: 1,
  };
  private readonly overlayListeners = new Set<(status: BrowserOverlayStatus) => void>();
  private overlayConsumerCheck?: () => boolean;
  private cdpSession: CDPSession | null = null;
  private cdpPage: Page | null = null;

  constructor(
    readonly sessionId: string,
    private readonly delegates: PlaywrightLiveHandleDelegates,
  ) {
    this.createWebRtcPublisher = delegates.createWebRtcPublisher;
  }

  getViewport(): ManagedBrowserViewport {
    const size = this.delegates.getPage().viewportSize();
    if (size && (size.width !== this.viewport.width || size.height !== this.viewport.height)) {
      this.viewport = {
        ...this.viewport,
        width: size.width,
        height: size.height,
      };
    }
    return { ...this.viewport };
  }

  getUrl(): string {
    try {
      return this.delegates.getPage().url();
    } catch {
      return 'about:blank';
    }
  }

  getActiveTabId(): string | undefined {
    return this.delegates.getActiveTabId();
  }

  getTabs(): ManagedBrowserTabSummary[] {
    return this.delegates.getTabs();
  }

  async getTitle(): Promise<string> {
    try {
      return await this.delegates.getPage().title();
    } catch {
      return '';
    }
  }

  emitOverlay(status: BrowserOverlayStatus): void {
    for (const listener of this.overlayListeners) {
      try {
        listener(status);
      } catch {
        // Ignore broken overlay subscriber.
      }
    }
  }

  subscribeOverlay(listener: (status: BrowserOverlayStatus) => void): () => void {
    this.overlayListeners.add(listener);
    return () => {
      this.overlayListeners.delete(listener);
    };
  }

  setOverlayConsumerCheck(check?: () => boolean): void {
    this.overlayConsumerCheck = check;
  }

  hasActiveOverlayConsumer(): boolean {
    if (this.overlayListeners.size === 0) return false;
    return this.overlayConsumerCheck ? this.overlayConsumerCheck() : true;
  }

  hasInPageOverlay(): boolean {
    return false;
  }

  async clearOverlay(): Promise<void> {
    this.emitOverlay({ phase: 'idle', targetRect: null });
  }

  invalidateRefs(): void {
    // Playwright locators are resolved live; no ref cache to invalidate.
  }

  readonly createWebRtcPublisher?: PlaywrightLiveHandleDelegates['createWebRtcPublisher'];

  async startScreencast(onFrame: (frame: ManagedBrowserFrame) => void): Promise<() => Promise<void>> {
    const cdp = await this.ensureCdpSession();
    let stopped = false;

    const handler = (event: {
      data: string;
      sessionId: number;
      metadata: { deviceWidth?: number; deviceHeight?: number; timestamp?: number };
    }) => {
      if (stopped) return;
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
      const vp = this.getViewport();
      onFrame({
        bytes: Buffer.from(event.data, 'base64'),
        width: Math.round(event.metadata.deviceWidth || vp.width),
        height: Math.round(event.metadata.deviceHeight || vp.height),
        timestamp: event.metadata.timestamp ? Math.round(event.metadata.timestamp * 1000) : Date.now(),
      });
    };

    cdp.on('Page.screencastFrame', handler as never);
    const vp = this.getViewport();
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.delegates.screencastOptions?.quality ?? 70,
      maxWidth: vp.width,
      maxHeight: vp.height,
      everyNthFrame: this.delegates.screencastOptions?.everyNthFrame ?? 1,
    });

    return async () => {
      if (stopped) return;
      stopped = true;
      cdp.off('Page.screencastFrame', handler as never);
      await cdp.send('Page.stopScreencast').catch(() => {});
    };
  }

  async dispatchInput(input: BrowserInteractiveInput): Promise<void> {
    const page = this.delegates.getPage();
    if (input.kind === 'pointer') {
      const button = input.button ?? 'left';
      if (input.phase === 'move') {
        await page.mouse.move(input.x, input.y);
      } else if (input.phase === 'down') {
        await page.mouse.move(input.x, input.y);
        await page.mouse.down({ button, clickCount: input.clickCount ?? 1 });
      } else if (input.phase === 'up' || input.phase === 'cancel') {
        await page.mouse.move(input.x, input.y);
        await page.mouse.up({ button, clickCount: input.clickCount ?? 1 });
      } else {
        await page.mouse.click(input.x, input.y, { button, clickCount: input.clickCount ?? 1 });
      }
      return;
    }

    if (input.kind === 'wheel') {
      await page.mouse.move(input.x, input.y);
      await page.mouse.wheel(input.deltaX, input.deltaY);
      return;
    }

    if (input.kind === 'text') {
      await page.keyboard.insertText(input.text);
      return;
    }

    if (input.kind === 'key') {
      const chord = input.modifiers?.length ? `${input.modifiers.join('+')}+${input.key}` : input.key;
      await page.keyboard.press(chord);
      return;
    }

    if (input.kind === 'navigate') {
      if (input.action === 'back') await page.goBack().catch(() => {});
      else if (input.action === 'forward') await page.goForward().catch(() => {});
      else if (input.action === 'reload') await page.reload().catch(() => {});
      else if (input.action === 'goto') await page.goto(input.url, { waitUntil: 'domcontentloaded' });
      return;
    }

    if (input.kind === 'tab') {
      if (input.action === 'activate' && input.tabId) await this.delegates.switchTab?.(input.tabId);
      else if (input.action === 'close' && input.tabId) await this.delegates.closeTab?.(input.tabId);
      else if (input.action === 'create') await this.delegates.createTab?.(input.url);
    }
  }

  async setViewportPreset(preset: ManagedViewportPreset): Promise<ManagedBrowserViewport> {
    const page = this.delegates.getPage();
    const target = preset === 'mobile' ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT;
    await page.setViewportSize({ width: target.width, height: target.height });
    this.viewport = {
      width: target.width,
      height: target.height,
      dpr: target.dpr,
      preset,
      version: this.viewport.version + 1,
    };
    return { ...this.viewport };
  }

  async startFocusProbe(onFocus: (focus: RemoteFocusInfo) => void): Promise<() => Promise<void>> {
    let active = true;
    const poll = async () => {
      if (!active) return;
      try {
        const info = await this.delegates.getPage().evaluate(() => {
          const doc = (globalThis as {
            document?: {
              activeElement?: {
                tagName?: string;
                isContentEditable?: boolean;
                getAttribute?: (name: string) => string | null;
              } | null;
              body?: unknown;
            };
          }).document;
          const el = doc?.activeElement;
          if (!el || el === doc?.body) {
            return { editable: false, sensitive: false };
          }
          const tag = (el.tagName || '').toLowerCase();
          const type = (el.getAttribute?.('type') || '').toLowerCase();
          const editable = tag === 'input' || tag === 'textarea' || Boolean(el.isContentEditable);
          const sensitive = type === 'password' || (el.getAttribute?.('autocomplete') || '').includes('one-time-code');
          return {
            editable,
            sensitive,
            inputType: type || tag,
          };
        });
        if (active) onFocus(info as RemoteFocusInfo);
      } catch {
        // Ignore transient navigation errors during focus probe.
      }
    };
    const timer = setInterval(() => { void poll(); }, 750);
    return async () => {
      active = false;
      clearInterval(timer);
    };
  }

  async fillCredentials(
    origin: string,
    credentials: { username: string; password: string },
  ): Promise<{ filledUsername: boolean; filledPassword: boolean }> {
    if (this.delegates.fillCredentials) {
      return this.delegates.fillCredentials(origin, credentials);
    }
    const result = await this.evalInIsolatedWorld<{ filledUsername: boolean; filledPassword: boolean }>(
      credentialFillScript(origin, credentials),
    );
    return result ?? { filledUsername: false, filledPassword: false };
  }

  async fillTotpCode(origin: string, code: string): Promise<{ filled: boolean }> {
    if (this.delegates.fillTotpCode) {
      return this.delegates.fillTotpCode(origin, code);
    }
    const result = await this.evalInIsolatedWorld<{ filled: boolean }>(totpFillScript(origin, code));
    return result ?? { filled: false };
  }

  async captureThumbnail(): Promise<Uint8Array | undefined> {
    try {
      const buf = await this.delegates.getPage().screenshot({ type: 'jpeg', quality: 65 });
      return new Uint8Array(buf);
    } catch {
      return undefined;
    }
  }

  hasNativeWindow(): boolean {
    return Boolean(this.delegates.hasNativeWindow && this.delegates.focusNativeWindow);
  }

  async focusNativeWindow(anchorBounds?: { x: number; y: number; width: number; height: number }): Promise<void> {
    if (!this.delegates.focusNativeWindow) return;
    await this.delegates.focusNativeWindow(anchorBounds);
  }

  async dispose(): Promise<void> {
    if (this.cdpSession) {
      await this.cdpSession.detach().catch(() => {});
      this.cdpSession = null;
      this.cdpPage = null;
    }
    this.overlayListeners.clear();
    this.overlayConsumerCheck = undefined;
  }

  private async ensureCdpSession(): Promise<CDPSession> {
    const page = this.delegates.getPage();
    if (this.cdpSession && this.cdpPage === page) {
      return this.cdpSession;
    }
    if (this.cdpSession) {
      await this.cdpSession.detach().catch(() => {});
    }
    this.cdpSession = await page.context().newCDPSession(page);
    this.cdpPage = page;
    return this.cdpSession;
  }

  private async evalInIsolatedWorld<T>(expression: string): Promise<T | undefined> {
    const cdp = await this.ensureCdpSession();
    const tree = await cdp.send('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
    const world = await cdp.send('Page.createIsolatedWorld', {
      frameId: tree.frameTree.frame.id,
      worldName: VAULT_ISOLATED_WORLD_NAME,
      grantUniveralAccess: false,
    }) as { executionContextId: number };
    const evalRes = await cdp.send('Runtime.evaluate', {
      contextId: world.executionContextId,
      expression,
      returnByValue: true,
      awaitPromise: false,
    }) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
    if (evalRes.exceptionDetails) return undefined;
    return evalRes.result?.value;
  }
}
