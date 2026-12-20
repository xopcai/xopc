import {
  AGENT_OVERLAY_STOP_BINDING,
  AGENT_OVERLAY_TAKEOVER_BINDING,
  buildAgentOverlayDockRectsScript,
  buildAgentOverlayScript,
  REMOTE_FOCUS_PROBE_SCRIPT,
  type AgentOverlayState,
  type AgentOverlayTargetRect,
  type RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { DesktopManagedBrowserPolicy } from '@xopcai/browser-control-contract/embedded';

export const EMBEDDED_ISOLATED_WORLD_ID = 999;
const XOPC_OVERLAY_WORLD_NAME = 'xopc-overlay-world';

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
        reason: `Payment or checkout page (${host}) requires manual user completion. Call user.takeover() so the user can complete payment directly.`,
      };
    }
  }
  return null;
}

/**
 * Electron managed WebContents shell helper for LiveView screencast, frame capture,
 * remote interactive input, viewport emulation, and calm overlay dock controls.
 *
 * Page automation itself runs through `ElectronManagedCdpBridge` + Playwright.
 */
export class ElectronManagedBrowserExecutor {
  private onOverlayStop?: (wc: Electron.WebContents) => void;
  private onOverlayTakeover?: (wc: Electron.WebContents) => void;
  private readonly overlayBindings = new WeakMap<Electron.WebContents, {
    listener: (_event: Electron.Event, method: string, params: unknown) => void;
    onDetach: () => void;
  }>();
  private readonly overlayDockRects = new WeakMap<
    Electron.WebContents,
    { takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect }
  >();
  private readonly interactiveBoundsCache = new WeakMap<Electron.WebContents, { w: number; h: number; at: number }>();
  private readonly viewportPresets = new WeakMap<Electron.WebContents, 'mobile' | 'desktop'>();
  private readonly inFlightCaptures = new WeakMap<Electron.WebContents, Promise<{
    data: string;
    mimeType: 'image/jpeg';
    width: number;
    height: number;
    url: string;
    title: string;
    focus?: RemoteFocusInfo;
  }>>();

  clearTab(_tabId: string): void {
    // Retained for host lifecycle symmetry; WeakMap entries GC with WebContents.
  }

  async detachSession(wc: Electron.WebContents): Promise<void> {
    const binding = this.overlayBindings.get(wc);
    this.overlayBindings.delete(wc);
    this.interactiveBoundsCache.delete(wc);
    this.viewportPresets.delete(wc);
    this.inFlightCaptures.delete(wc);
    this.overlayDockRects.delete(wc);

    if (wc.isDestroyed()) return;
    const dbg = wc.debugger;
    if (!dbg) return;
    if (binding && typeof dbg.removeListener === 'function') {
      dbg.removeListener('message', binding.listener);
      dbg.removeListener('detach', binding.onDetach);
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

  private async ensureOverlayBindings(wc: Electron.WebContents): Promise<void> {
    if (wc.isDestroyed() || this.overlayBindings.has(wc)) return;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.isAttached !== 'function' || !dbg.isAttached() || typeof dbg.sendCommand !== 'function') {
      return;
    }
    await dbg.sendCommand('Runtime.enable').catch(() => {});
    await dbg.sendCommand('Runtime.addBinding', {
      name: AGENT_OVERLAY_STOP_BINDING,
      executionContextName: XOPC_OVERLAY_WORLD_NAME,
    }).catch(() => {});
    await dbg.sendCommand('Runtime.addBinding', {
      name: AGENT_OVERLAY_TAKEOVER_BINDING,
      executionContextName: XOPC_OVERLAY_WORLD_NAME,
    }).catch(() => {});
    const listener = (_event: Electron.Event, method: string, params: unknown) => {
      if (method !== 'Runtime.bindingCalled') return;
      const p = params as { name?: string };
      if (p.name === AGENT_OVERLAY_STOP_BINDING) {
        this.onOverlayStop?.(wc);
      } else if (p.name === AGENT_OVERLAY_TAKEOVER_BINDING) {
        this.onOverlayTakeover?.(wc);
      }
    };
    const onDetach = () => {
      this.overlayBindings.delete(wc);
    };
    dbg.on('message', listener);
    dbg.on('detach', onDetach);
    this.overlayBindings.set(wc, { listener, onDetach });
  }

  private async runInOverlayWorld<T>(wc: Electron.WebContents, code: string): Promise<T | undefined> {
    if (wc.isDestroyed()) return undefined;
    const dbg = wc.debugger;
    if (dbg && typeof dbg.isAttached === 'function' && dbg.isAttached() && typeof dbg.sendCommand === 'function') {
      try {
        await this.ensureOverlayBindings(wc);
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
      if (!p.data || wc.isDestroyed()) return;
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
          if (shot?.data) data = shot.data;
        }
      } catch {
        // Ignore transient CDP screenshot errors while navigating.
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
        // Ignore transient CDP emulation errors while navigating.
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
}
