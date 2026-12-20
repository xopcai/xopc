import type {
  AgentOverlayTargetRect,
  BrowserActionInput,
  BrowserControlResult,
  BrowserNavigateInput,
  BrowserObservation,
  BrowserObserveInput,
  BrowserTabsInput,
  BrowserTarget,
  ManagedBrowserTabSummary,
  ManagedViewportPreset,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';

import { createLogger } from '../../utils/logger.js';
import { credentialFillScript, totpFillScript } from '../vault/fill-script.js';
import type {
  BrowserDriver,
  BrowserInteractiveInput,
  BrowserOverlayStatus,
  BrowserPrimitiveInput,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
} from './browser-driver.js';

type ExtensionProvider = {
  start(): Promise<void>;
  waitForConnection(timeoutMs?: number): Promise<void>;
  send(input: BrowserActionInput, timeoutMs?: number, visualFallback?: boolean, signal?: AbortSignal): Promise<import('@xopcai/browser-control-contract').BrowserWireResult>;
};

interface ExtensionLiveSessionMeta {
  url: string;
  title: string;
  activeTabId?: string;
  tabs: ManagedBrowserTabSummary[];
  viewport: ManagedBrowserViewport;
}

const log = createLogger('ExtensionDriver');

function isUnsupportedLiveActionError(error: { code: string; message: string }): boolean {
  return error.code === 'INVALID_INPUT'
    && /\b(?:not supported|unsupported)\b/i.test(error.message);
}

const DEFAULT_EXTENSION_VIEWPORT: ManagedBrowserViewport = {
  width: 1280,
  height: 720,
  version: 1,
  dpr: 1,
  preset: 'desktop',
};

function overlayFromPrimitiveInput(
  input: BrowserPrimitiveInput,
  nodeBounds?: Map<string, AgentOverlayTargetRect>,
): BrowserOverlayStatus | undefined {
  if (input.action === 'click_at' || input.action === 'hover_at') {
    return {
      phase: 'acting',
      label: input.action === 'click_at' ? 'Clicking...' : 'Hovering...',
      x: Math.round(input.x),
      y: Math.round(input.y),
      ...(input.action === 'click_at' ? { ripple: true } : {}),
    };
  }
  if (input.action === 'drag') {
    const fromRect = input.fromRef ? nodeBounds?.get(input.fromRef) : undefined;
    const x = typeof input.fromX === 'number'
      ? Math.round(input.fromX)
      : fromRect
        ? Math.round(fromRect.x + fromRect.width / 2)
        : undefined;
    const y = typeof input.fromY === 'number'
      ? Math.round(input.fromY)
      : fromRect
        ? Math.round(fromRect.y + fromRect.height / 2)
        : undefined;
    return {
      phase: 'acting',
      label: 'Dragging...',
      ...(typeof x === 'number' ? { x } : {}),
      ...(typeof y === 'number' ? { y } : {}),
      ...(fromRect ? { targetRect: fromRect } : {}),
      ripple: true,
    };
  }
  const ref = 'ref' in input ? input.ref : undefined;
  const rect = ref ? nodeBounds?.get(ref) : undefined;
  const center = rect
    ? { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
    : undefined;
  switch (input.action) {
    case 'click':
      return { phase: 'acting', label: 'Clicking...', ...center, ...(rect ? { targetRect: rect } : {}), ripple: true };
    case 'hover':
      return { phase: 'acting', label: 'Hovering...', ...center, ...(rect ? { targetRect: rect } : {}) };
    case 'fill':
      return { phase: 'acting', label: 'Typing...', ...center, ...(rect ? { targetRect: rect } : {}), ripple: true };
    case 'select':
      return { phase: 'acting', label: 'Selecting...', ...center, ...(rect ? { targetRect: rect } : {}), ripple: true };
    case 'check':
      return { phase: 'acting', label: 'Toggling...', ...center, ...(rect ? { targetRect: rect } : {}), ripple: true };
    case 'press':
      return { phase: 'acting', label: `Pressing ${input.key}`, ...center, ...(rect ? { targetRect: rect } : {}) };
    case 'scroll':
      return { phase: 'acting', label: 'Scrolling...', ...center };
    case 'upload':
      return { phase: 'acting', label: 'Uploading files...', ...center, ...(rect ? { targetRect: rect } : {}) };
    default:
      return undefined;
  }
}

export class ExtensionDriver implements BrowserDriver {
  readonly kind = 'extension' as const;
  private readonly previewEndpoints = new Map<string, string>();
  private readonly sessionMeta = new Map<string, ExtensionLiveSessionMeta>();
  private readonly liveHandles = new Map<string, ManagedBrowserLiveHandle>();
  private readonly inputQueues = new Map<string, Promise<void>>();
  private readonly screencastWakeups = new Map<string, () => void>();
  private readonly sessionOverlayListeners = new Map<string, Set<(status: BrowserOverlayStatus) => void>>();
  private readonly sessionNodeBounds = new Map<string, Map<string, AgentOverlayTargetRect>>();
  private readonly sessionOverlaySuppressed = new Set<string>();

  constructor(
    private readonly provider: ExtensionProvider,
    private readonly timeoutMs: number,
    private readonly visualFallback: boolean,
    private readonly release: () => Promise<void>,
  ) {}

  async connect(): Promise<void> {
    await this.provider.start();
    await this.provider.waitForConnection();
  }

  async disconnect(): Promise<void> {
    this.previewEndpoints.clear();
    this.sessionMeta.clear();
    this.liveHandles.clear();
    this.inputQueues.clear();
    this.screencastWakeups.clear();
    this.sessionOverlayListeners.clear();
    this.sessionNodeBounds.clear();
    this.sessionOverlaySuppressed.clear();
    await this.release();
  }

  private emitOverlay(sessionId: string, status: BrowserOverlayStatus): void {
    const listeners = this.sessionOverlayListeners.get(sessionId);
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        // Ignore overlay listener errors.
      }
    }
  }

  async createSession(_sessionId: string): Promise<void> {
    await this.connect();
  }

  async closeSession(sessionId: string, target?: BrowserTarget): Promise<void> {
    const result = await this.send({ action: 'close', sessionId, ...(target ? { target } : {}) });
    if ('error' in result) throw new Error(result.error.message);
    if (!result.receipt.verified) throw new Error('Browser control release was not verified');
  }

  navigate(sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.send({ ...input, sessionId }, signal);
  }

  async observe(sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation> {
    const result = await this.send({ ...input, sessionId }, signal);
    if ('error' in result) throw new Error(result.error.message);
    const observation = result.receipt.observation;
    if (!observation) throw new Error('Extension returned no browser observation');
    return observation;
  }

  perform(sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    const overlay = overlayFromPrimitiveInput(input, this.sessionNodeBounds.get(sessionId));
    if (overlay) this.emitOverlay(sessionId, overlay);
    return this.send({ ...input, sessionId }, signal);
  }

  tabs(sessionId: string, input: BrowserTabsInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.send({ ...input, sessionId }, signal);
  }

  async setOverlayStatus(sessionId: string, status: BrowserOverlayStatus, signal?: AbortSignal): Promise<void> {
    this.emitOverlay(sessionId, status);
    await this.send({
      action: 'set_status',
      sessionId,
      phase: status.phase,
      ...(status.label ? { label: status.label } : {}),
      ...(typeof status.x === 'number' ? { x: status.x } : {}),
      ...(typeof status.y === 'number' ? { y: status.y } : {}),
    }, signal).catch(() => {});
  }

  previewEndpoint(sessionId: string): string | undefined { return this.previewEndpoints.get(sessionId); }

  getLiveHandle(sessionId: string): ManagedBrowserLiveHandle | undefined {
    if (!this.previewEndpoints.has(sessionId)) return undefined;
    const existing = this.liveHandles.get(sessionId);
    if (existing) return existing;

    const getMeta = (): ExtensionLiveSessionMeta => {
      let meta = this.sessionMeta.get(sessionId);
      if (!meta) {
        meta = {
          url: '',
          title: '',
          tabs: [],
          viewport: { ...DEFAULT_EXTENSION_VIEWPORT },
        };
        this.sessionMeta.set(sessionId, meta);
      }
      return meta;
    };

    const handle: ManagedBrowserLiveHandle = {
      sessionId,
      getViewport: () => ({ ...getMeta().viewport }),
      getUrl: () => getMeta().url,
      getActiveTabId: () => getMeta().activeTabId,
      getTabs: () => getMeta().tabs.map((tab) => ({ ...tab })),
      getTitle: async () => getMeta().title,
      startScreencast: async (onFrame: (frame: ManagedBrowserFrame) => void) => {
        let stopped = false;
        let inFlight = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastErrorMessage = '';

        const schedule = (delayMs: number) => {
          if (stopped) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = undefined;
            void tick();
          }, delayMs);
        };

        const tick = async () => {
          if (stopped || inFlight || !this.previewEndpoints.has(sessionId)) return;
          inFlight = true;
          try {
            const result = await this.sendLive(sessionId, {
              action: 'live_frame',
              sessionId,
              quality: 55,
              suppressOverlay: true,
            }, 4_000);
            if (stopped) return;
            const live = result.ok ? result.receipt.live : undefined;
            if (live?.overlaySuppressed === true) {
              this.sessionOverlaySuppressed.add(sessionId);
            } else if (live?.frameBase64) {
              this.sessionOverlaySuppressed.delete(sessionId);
            }
            const frameBase64 = live?.frameBase64;
            if (frameBase64) {
              lastErrorMessage = '';
              const bytes = Buffer.from(frameBase64, 'base64');
              const meta = getMeta();
              onFrame({
                bytes,
                width: live?.width ?? meta.viewport.width,
                height: live?.height ?? meta.viewport.height,
                timestamp: Date.now(),
              });
              schedule(100);
              return;
            }
            if (!result.ok) {
              if (isUnsupportedLiveActionError(result.error)) {
                stopped = true;
                if (this.screencastWakeups.get(sessionId) === wake) {
                  this.screencastWakeups.delete(sessionId);
                }
                if (result.error.message !== lastErrorMessage) {
                  lastErrorMessage = result.error.message;
                  log.warn(
                    { sessionId, phase: 'live_frame', errorCode: result.error.code, errorMessage: result.error.message },
                    `Chrome extension does not support live_frame; stopping screencast polling (reload the xopc Chrome extension): ${result.error.message}`,
                  );
                }
                return;
              }
              if (result.error.message !== lastErrorMessage) {
                lastErrorMessage = result.error.message;
                log.warn(
                  { sessionId, phase: 'live_frame', errorCode: result.error.code, errorMessage: result.error.message },
                  `Chrome live_frame failed: ${result.error.message}`,
                );
              }
            }
            schedule(result.ok ? 450 : 300);
          } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            if (errorMessage !== lastErrorMessage) {
              lastErrorMessage = errorMessage;
              log.warn(
                { err, sessionId, phase: 'live_frame', errorMessage },
                `Chrome live_frame transport error: ${errorMessage}`,
              );
            }
            schedule(600);
          } finally {
            inFlight = false;
          }
        };

        const wake = () => {
          if (stopped || inFlight) return;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          void tick();
        };
        this.screencastWakeups.set(sessionId, wake);
        void tick();

        return async () => {
          stopped = true;
          this.sessionOverlaySuppressed.delete(sessionId);
          if (this.screencastWakeups.get(sessionId) === wake) {
            this.screencastWakeups.delete(sessionId);
          }
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
        };
      },
      dispatchInput: async (input: BrowserInteractiveInput) => {
        const previous = this.inputQueues.get(sessionId) ?? Promise.resolve();
        const next = previous
          .catch(() => undefined)
          .then(async () => {
            const result = await this.sendLive(sessionId, {
              action: 'live_input',
              sessionId,
              event: input,
            }, 6_000);
            if (!result.ok) {
              throw new Error(result.error.message);
            }
            this.screencastWakeups.get(sessionId)?.();
          });
        this.inputQueues.set(sessionId, next);
        try {
          await next;
        } finally {
          if (this.inputQueues.get(sessionId) === next) {
            this.inputQueues.delete(sessionId);
          }
        }
      },
      fillCredentials: async (origin, credentials) => {
        const script = credentialFillScript(origin, credentials);
        const result = await this.sendLive(sessionId, {
          action: 'live_vault_fill',
          sessionId,
          origin,
          script,
          kind: 'credentials',
        }, 6_000);
        if (!result.ok) throw new Error(result.error.message);
        return {
          filledUsername: Boolean(result.receipt.live?.filledUsername),
          filledPassword: Boolean(result.receipt.live?.filledPassword),
        };
      },
      fillTotpCode: async (origin, code) => {
        const script = totpFillScript(origin, code);
        const result = await this.sendLive(sessionId, {
          action: 'live_vault_fill',
          sessionId,
          origin,
          script,
          kind: 'totp',
        }, 6_000);
        if (!result.ok) throw new Error(result.error.message);
        return { filled: Boolean(result.receipt.live?.filled) };
      },
      setViewportPreset: async (preset: ManagedViewportPreset) => {
        const result = await this.sendLive(sessionId, {
          action: 'live_viewport',
          sessionId,
          preset,
        }, 6_000);
        if (!result.ok) throw new Error(result.error.message);
        const meta = getMeta();
        meta.viewport = {
          width: result.receipt.live?.width ?? (preset === 'mobile' ? 390 : 1280),
          height: result.receipt.live?.height ?? (preset === 'mobile' ? 844 : 720),
          dpr: result.receipt.live?.dpr ?? (preset === 'mobile' ? 2 : 1),
          preset,
          version: meta.viewport.version + 1,
        };
        return { ...meta.viewport };
      },
      startFocusProbe: async (onFocus: (focus: RemoteFocusInfo) => void) => {
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastKey = '';

        const poll = async () => {
          if (stopped || !this.previewEndpoints.has(sessionId)) return;
          try {
            const result = await this.sendLive(sessionId, { action: 'live_focus', sessionId }, 3_000);
            if (stopped) return;
            if (!result.ok && isUnsupportedLiveActionError(result.error)) {
              stopped = true;
              return;
            }
            const focus = result.ok ? result.receipt.live?.focus : undefined;
            if (focus) {
              const serialized = JSON.stringify(focus);
              if (serialized !== lastKey) {
                lastKey = serialized;
                onFocus(focus);
              }
            }
          } catch {
            // Focus probe is best-effort.
          }
          if (!stopped) {
            timer = setTimeout(() => { void poll(); }, 350);
          }
        };

        void poll();

        return async () => {
          stopped = true;
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
        };
      },
      hasInPageOverlay: () => !this.sessionOverlaySuppressed.has(sessionId),
      captureThumbnail: async () => {
        try {
          const result = await this.sendLive(sessionId, { action: 'live_frame', sessionId, quality: 55 }, 2_500);
          const frameBase64 = result.ok ? result.receipt.live?.frameBase64 : undefined;
          if (!frameBase64) return undefined;
          const bytes = Uint8Array.from(Buffer.from(frameBase64, 'base64'));
          return bytes.byteLength > 0 ? bytes : undefined;
        } catch {
          return undefined;
        }
      },
      clearOverlay: async () => {
        this.emitOverlay(sessionId, { phase: 'idle' });
        await this.setOverlayStatus(sessionId, { phase: 'idle' }).catch(() => {});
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
      invalidateRefs: () => {
        // Extension observations carry revision tokens and refresh cleanly after handback.
      },
    };

    this.liveHandles.set(sessionId, handle);
    return handle;
  }

  private updateMetaFromResult(sessionId: string, result: BrowserControlResult): void {
    let meta = this.sessionMeta.get(sessionId);
    if (!meta) {
      meta = {
        url: '',
        title: '',
        tabs: [],
        viewport: { ...DEFAULT_EXTENSION_VIEWPORT },
      };
      this.sessionMeta.set(sessionId, meta);
    }
    const obs = result.ok ? result.receipt.observation : result.error.observation;
    if (obs) {
      if (obs.url) meta.url = obs.url;
      if (obs.title !== undefined) meta.title = obs.title;
      if (obs.tabId) meta.activeTabId = obs.tabId;
      if (Array.isArray(obs.nodes)) {
        const bounds = new Map<string, AgentOverlayTargetRect>();
        for (const node of obs.nodes) {
          if (node.bounds && node.bounds.width > 1 && node.bounds.height > 1) {
            bounds.set(node.ref, {
              x: node.bounds.x,
              y: node.bounds.y,
              width: node.bounds.width,
              height: node.bounds.height,
            });
          }
        }
        this.sessionNodeBounds.set(sessionId, bounds);
      }
      if (obs.viewport && obs.viewport.width > 0 && obs.viewport.height > 0) {
        const changed = meta.viewport.width !== obs.viewport.width || meta.viewport.height !== obs.viewport.height;
        meta.viewport = {
          ...meta.viewport,
          width: obs.viewport.width,
          height: obs.viewport.height,
          preset: obs.viewport.height > obs.viewport.width ? 'mobile' : 'desktop',
          version: changed ? meta.viewport.version + 1 : meta.viewport.version,
        };
      }
    }
    if (!result.ok) return;
    if (result.receipt.tabs) {
      meta.tabs = result.receipt.tabs.map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        active: tab.active,
      }));
    }
    const live = result.receipt.live;
    if (live) {
      if (live.url !== undefined && live.url !== '') meta.url = live.url;
      if (live.title !== undefined) meta.title = live.title;
      if (live.activeTabId) meta.activeTabId = live.activeTabId;
      if (live.tabs) {
        meta.tabs = live.tabs.map((tab) => ({
          id: tab.id,
          url: tab.url,
          title: tab.title,
          active: tab.active,
        }));
      }
      if (live.width && live.height) {
        const nextPreset = live.preset ?? (live.height > live.width ? 'mobile' : 'desktop');
        const changed = meta.viewport.width !== live.width
          || meta.viewport.height !== live.height
          || meta.viewport.preset !== nextPreset;
        meta.viewport = {
          width: live.width,
          height: live.height,
          dpr: live.dpr ?? meta.viewport.dpr ?? 1,
          preset: nextPreset,
          version: changed ? meta.viewport.version + 1 : meta.viewport.version,
        };
      }
    }
  }

  private async sendLive(sessionId: string, input: BrowserActionInput, timeoutMs: number): Promise<BrowserControlResult> {
    const endpointId = this.previewEndpoints.get(sessionId);
    if (!endpointId) {
      return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Chrome extension session is not connected.' } };
    }
    const response = await this.provider.send(
      { ...input, target: { kind: 'endpoint', endpointId } },
      Math.min(this.timeoutMs, timeoutMs),
      false,
    );
    this.updateMetaFromResult(sessionId, response.result);
    return response.result;
  }

  private async send(input: Parameters<ExtensionProvider['send']>[0], signal?: AbortSignal): Promise<BrowserControlResult> {
    const endpointId = input.sessionId && this.previewEndpoints.get(input.sessionId);
    const target = !input.target && endpointId ? { kind: 'endpoint' as const, endpointId } : input.target;
    const response = await this.provider.send({ ...input, ...(target ? { target } : {}) }, this.timeoutMs, this.visualFallback, signal);
    if (input.sessionId) {
      if (input.action === 'close') {
        this.previewEndpoints.delete(input.sessionId);
        this.sessionMeta.delete(input.sessionId);
        this.liveHandles.delete(input.sessionId);
        this.inputQueues.delete(input.sessionId);
        this.sessionOverlayListeners.delete(input.sessionId);
        this.sessionNodeBounds.delete(input.sessionId);
        this.sessionOverlaySuppressed.delete(input.sessionId);
      } else {
        if (response.connectionId) {
          this.previewEndpoints.set(input.sessionId, response.connectionId);
        }
        this.updateMetaFromResult(input.sessionId, response.result);
      }
    }
    return response.result;
  }
}
