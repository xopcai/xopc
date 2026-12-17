import { randomUUID } from 'node:crypto';
import {
  resolveBrowserEnvironment,
  type BrowserActionInput,
  type BrowserControlResult,
  type BrowserNavigateInput,
  type BrowserObservation,
  type BrowserObserveInput,
  type BrowserTabsInput,
  type BrowserTarget,
  type ManagedViewportPreset,
  type RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_TOOL,
  EMBEDDED_BROWSER_LAUNCH_ENV,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  type DesktopManagedBrowserPolicy,
  type DesktopManagedBrowserReply,
  type DesktopManagedBrowserRequest,
} from '@xopcai/browser-control-contract/embedded';

import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import { sealDesktopFill, type DesktopFill } from '../vault/desktop-fill.js';
import { createLoopbackWebRtcPublisher } from '../media/chromium-webrtc-publisher.js';
import type {
  BrowserCreateSessionOptions,
  BrowserDriver,
  BrowserInteractiveInput,
  BrowserOverlayStatus,
  BrowserPrimitiveInput,
  ManagedBrowserFrame,
  ManagedBrowserLiveHandle,
  ManagedBrowserViewport,
  ManagedWebRtcPublisherCallbacks,
  ManagedWebRtcPublisherSession,
} from './browser-driver.js';

const DESKTOP_FRAME_ACTIVE_INTERVAL_MS = 120;
const DESKTOP_FRAME_IDLE_INTERVAL_MS = 350;
const DESKTOP_FRAME_ACTIVE_WINDOW_MS = 1500;

export interface DesktopManagedBrowserDriverOptions {
  endpointTools: EndpointToolRuntime;
  endpointId: string;
  getConfig: () => Config['browser'];
  getConversationId?: (sessionId: string) => string | undefined;
}

/**
 * Find the local Electron desktop endpoint that provides native WebContentsView managed browser control.
 */
export function findDesktopManagedBrowserEndpoint(endpointTools: EndpointToolRuntime | undefined): string | undefined {
  if (!endpointTools) return undefined;
  const candidates = endpointTools.registry
    .list()
    .filter((endpoint) => endpoint.kind === 'desktop'
      && endpoint.tools.some((tool) => tool.descriptor.name === DESKTOP_MANAGED_BROWSER_TOOL))
    .sort((a, b) => {
      if (Boolean(a.localTransport) !== Boolean(b.localTransport)) return a.localTransport ? -1 : 1;
      return b.lastHeartbeatAt - a.lastHeartbeatAt;
    });
  return candidates[0]?.endpointId;
}

/**
 * Native Electron built-in browser driver backed by `WebContentsView` inside the right-hand workspace pane.
 * Also implements `getLiveHandle` so Mobile and Web clients can stream frames and interact remotely.
 */
export class DesktopManagedBrowserDriver implements BrowserDriver {
  readonly kind = 'desktop' as const;
  private readonly sessions = new Map<string, {
    url: string;
    title: string;
    width: number;
    height: number;
    dpr: number;
    viewportPreset: ManagedViewportPreset;
    viewportVersion: number;
    tabId?: string;
    liveHandle?: ManagedBrowserLiveHandle;
  }>();

  constructor(private readonly options: DesktopManagedBrowserDriverOptions) {}

  async connect(): Promise<void> {
    this.requireTool();
  }

  async disconnect(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.closeSession(id)));
    this.sessions.clear();
  }

  async createSession(sessionId: string, options?: BrowserCreateSessionOptions): Promise<void> {
    if (this.sessions.has(sessionId)) return;
    const conversationId = this.options.getConversationId?.(sessionId);
    const reply = await this.invoke({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'createSession',
      sessionId,
      ...(conversationId ? { conversationId } : {}),
    });
    if (!reply.ok) {
      throw new Error(reply.error?.message || 'Failed to create desktop built-in browser session.');
    }
    const preset: ManagedViewportPreset = options?.viewportPreset === 'mobile' ? 'mobile' : 'desktop';
    const session = {
      url: '',
      title: 'Browser',
      width: preset === 'mobile' ? 390 : 1280,
      height: preset === 'mobile' ? 844 : 720,
      dpr: preset === 'mobile' ? 2 : 1,
      viewportPreset: preset,
      viewportVersion: 1,
    };
    this.sessions.set(sessionId, session);
    if (preset === 'mobile') {
      const vpReply = await this.invoke({
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        op: 'setViewportPreset',
        sessionId,
        preset,
      }).catch(() => undefined);
      if (vpReply?.ok && vpReply.viewport) {
        session.width = vpReply.viewport.width;
        session.height = vpReply.viewport.height;
        session.dpr = vpReply.viewport.dpr ?? 2;
      }
    }
  }

  async closeSession(sessionId: string, _target?: BrowserTarget): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    this.sessions.delete(sessionId);
    await this.invoke({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'closeSession',
      sessionId,
    }).catch(() => {});
  }

  async navigate(sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.executeAction(sessionId, input, signal);
  }

  async observe(sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation> {
    const res = await this.executeAction(sessionId, input, signal);
    if (!res.ok) throw new Error(res.error.message);
    if (!res.receipt.observation) throw new Error('Desktop built-in browser returned no observation.');
    return res.receipt.observation;
  }

  async perform(sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.executeAction(sessionId, input, signal);
  }

  async tabs(sessionId: string, input: BrowserTabsInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.executeAction(sessionId, input, signal);
  }

  async setOverlayStatus(sessionId: string, status: BrowserOverlayStatus, signal?: AbortSignal): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    const mappedStatus = status.phase === 'acting' ? 'running' : status.phase;
    await this.invoke({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'setStatus',
      sessionId,
      status: mappedStatus,
      ...(status.label ? { label: status.label } : {}),
      ...(typeof status.x === 'number' ? { x: status.x } : {}),
      ...(typeof status.y === 'number' ? { y: status.y } : {}),
    }, signal).catch(() => {});
  }

  async captureRegion(
    sessionId: string,
    region: { x: number; y: number; width: number; height: number },
    signal?: AbortSignal,
  ): Promise<{ mimeType: 'image/jpeg' | 'image/png'; data: string; width?: number; height?: number } | undefined> {
    const reply = await this.invoke({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'captureRegion',
      sessionId,
      region,
    }, signal).catch(() => undefined);
    if (!reply?.ok || !reply.frame?.data) return undefined;
    return {
      mimeType: reply.frame.mimeType,
      data: reply.frame.data,
      width: reply.frame.width,
      height: reply.frame.height,
    };
  }

  getLiveHandle(sessionId: string): ManagedBrowserLiveHandle | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    if (session.liveHandle) return session.liveHandle;
    const getViewport = (): ManagedBrowserViewport => {
      const state = this.sessions.get(sessionId);
      return {
        width: state?.width ?? 1280,
        height: state?.height ?? 720,
        dpr: state?.dpr ?? 1,
        preset: state?.viewportPreset ?? 'desktop',
        version: state?.viewportVersion ?? 1,
      };
    };
    const focusSubscriptions = new Set<{ listener: (focus: RemoteFocusInfo) => void; signature?: string }>();
    const capture = async () => {
      const subscriptions = [...focusSubscriptions];
      const reply = await this.invoke({
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        op: 'captureFrame',
        sessionId,
        ...(subscriptions.length ? { includeFocus: true } : {}),
      });
      if (reply.ok && reply.frame && this.sessions.get(sessionId) === session) {
        const { url, title, width, height, focus } = reply.frame;
        Object.assign(session, { url, title, width, height });
        if (focus) {
          const signature = JSON.stringify(focus);
          for (const subscription of subscriptions) {
            if (!focusSubscriptions.has(subscription) || subscription.signature === signature) continue;
            subscription.signature = signature;
            subscription.listener(focus);
          }
        }
      }
      return reply;
    };
    let screencastActive = false;
    let activeUntil = 0;
    let lastFrameData = '';
    const secret = process.env[EMBEDDED_BROWSER_LAUNCH_ENV];
    const fill = async (value: DesktopFill) => {
      if (!secret || this.sessions.get(sessionId) !== session) throw new Error('Browser session closed.');
      const reply = await this.invoke({
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION, op: 'vaultFill', sessionId,
        sealed: sealDesktopFill(secret, sessionId, value),
      });
      if (!reply.ok || !reply.vault) throw new Error('Could not fill this page.');
      return reply.vault;
    };
    session.liveHandle = {
      ...(secret ? {
        fillCredentials: async (origin: string, { username, password }: { username: string; password: string }) => {
          const result = await fill({ origin, username, password });
          if (!('filledPassword' in result)) throw new Error('Invalid fill result.');
          return result;
        },
        fillTotpCode: async (origin: string, code: string) => {
          const result = await fill({ origin, code });
          if (!('filled' in result)) throw new Error('Invalid code result.');
          return result;
        },
      } : {}),
      sessionId,
      getViewport,
      getUrl: () => this.sessions.get(sessionId)?.url ?? '',
      getActiveTabId: () => this.sessions.get(sessionId)?.tabId,
      getTitle: async () => this.sessions.get(sessionId)?.title ?? 'Browser',
      startScreencast: async (onFrame: (frame: ManagedBrowserFrame) => void) => {
        let stopped = false;
        screencastActive = true;
        lastFrameData = '';
        activeUntil = Date.now() + DESKTOP_FRAME_ACTIVE_WINDOW_MS;
        const poll = async () => {
          while (!stopped && this.sessions.get(sessionId) === session) {
            try {
              const reply = await capture();
              if (stopped || this.sessions.get(sessionId) !== session) break;
              if (reply.ok && reply.frame && reply.frame.data && reply.frame.data !== lastFrameData) {
                lastFrameData = reply.frame.data;
                activeUntil = Date.now() + DESKTOP_FRAME_ACTIVE_WINDOW_MS;
                onFrame({
                  bytes: Buffer.from(reply.frame.data, 'base64'),
                  width: reply.frame.width,
                  height: reply.frame.height,
                  timestamp: Date.now(),
                });
              }
            } catch {
              // Transient capture error; retry on next interval.
            }
            const interval = Date.now() < activeUntil
              ? DESKTOP_FRAME_ACTIVE_INTERVAL_MS
              : DESKTOP_FRAME_IDLE_INTERVAL_MS;
            await new Promise((r) => setTimeout(r, interval));
          }
        };
        void poll();
        return async () => { stopped = true; screencastActive = false; lastFrameData = ''; };
      },
      startFocusProbe: async (onFocus: (focus: RemoteFocusInfo) => void) => {
        const subscription = { listener: onFocus };
        focusSubscriptions.add(subscription);
        // Focus normally rides on screencast frames; poll on its own only when no viewer is streaming.
        let polling = false;
        const timer = setInterval(() => {
          if (polling || screencastActive || this.sessions.get(sessionId) !== session) return;
          polling = true;
          void capture().catch(() => {}).finally(() => { polling = false; });
        }, 400);
        timer.unref?.();
        return async () => {
          clearInterval(timer);
          focusSubscriptions.delete(subscription);
        };
      },
      dispatchInput: async (input: BrowserInteractiveInput) => {
        activeUntil = Date.now() + DESKTOP_FRAME_ACTIVE_WINDOW_MS;
        await this.invoke({
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          op: 'dispatchInput',
          sessionId,
          event: input as unknown as Record<string, unknown>,
        });
      },
      setViewportPreset: async (preset: ManagedViewportPreset): Promise<ManagedBrowserViewport> => {
        const state = this.sessions.get(sessionId);
        if (!state) throw new Error('The desktop managed browser session is closed.');
        const reply = await this.invoke({
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          op: 'setViewportPreset',
          sessionId,
          preset,
        });
        if (!reply.ok) {
          throw new Error(reply.error?.message || 'Failed to switch desktop browser viewport preset.');
        }
        state.viewportPreset = preset;
        state.viewportVersion += 1;
        if (reply.viewport) {
          state.width = reply.viewport.width;
          state.height = reply.viewport.height;
          state.dpr = reply.viewport.dpr ?? (preset === 'mobile' ? 2 : 1);
        } else {
          state.width = preset === 'mobile' ? 390 : 1280;
          state.height = preset === 'mobile' ? 844 : 720;
          state.dpr = preset === 'mobile' ? 2 : 1;
        }
        lastFrameData = '';
        activeUntil = Date.now() + DESKTOP_FRAME_ACTIVE_WINDOW_MS;
        return getViewport();
      },
      createWebRtcPublisher: async (
        ice,
        callbacks: ManagedWebRtcPublisherCallbacks,
      ): Promise<ManagedWebRtcPublisherSession | undefined> => {
        if (!this.sessions.has(sessionId)) return undefined;
        const publisherId = randomUUID();
        return createLoopbackWebRtcPublisher(async (pageUrl) => {
          const opened = await this.invoke({
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            op: 'openPublisherPage',
            sessionId,
            publisherId,
            url: pageUrl,
          });
          if (!opened.ok) {
            throw new Error(opened.error?.message || 'Desktop failed to open ephemeral WebRTC publisher page.');
          }
          return async () => {
            await this.invoke({
              version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
              op: 'closePublisherPage',
              sessionId,
              publisherId,
            }).catch(() => {});
          };
        }, ice, callbacks);
      },
      invalidateRefs: () => {
        // Native WebContentsView refreshes refs on next observe automatically.
      },
    };
    return session.liveHandle;
  }

  private buildPolicy(): DesktopManagedBrowserPolicy {
    const cfg = this.options.getConfig();
    return {
      allowedPrivateHosts: cfg.security.allowedPrivateHosts,
      domainPolicy: cfg.security.domainPolicy,
      maxNodes: cfg.observation.maxNodes,
      maxCharacters: cfg.observation.maxCharacters,
      visualFallback: cfg.observation.visualFallback,
      actionTimeoutMs: cfg.limits.actionTimeoutMs,
      environment: resolveBrowserEnvironment(cfg.environment),
    };
  }

  private async executeAction(
    sessionId: string,
    input: BrowserActionInput,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const conversationId = this.options.getConversationId?.(sessionId);
    const reply = await this.invoke({
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      op: 'action',
      sessionId,
      ...(conversationId ? { conversationId } : {}),
      input,
      policy: this.buildPolicy(),
    }, signal);
    if (!reply.ok || !reply.result) {
      return {
        ok: false,
        error: {
          code: 'DRIVER_UNAVAILABLE',
          message: reply.error?.message || 'Desktop built-in browser command failed.',
        },
      };
    }
    const obs = reply.result.ok ? reply.result.receipt.observation : reply.result.error.observation;
    if (obs) {
      const state = this.sessions.get(sessionId);
      if (state) {
        state.url = obs.url;
        state.title = obs.title;
        state.tabId = obs.tabId;
      }
    }
    return reply.result;
  }

  private requireTool() {
    const tool = this.options.endpointTools.registry.getTool(this.options.endpointId, DESKTOP_MANAGED_BROWSER_TOOL);
    if (!tool) {
      throw new Error('Desktop built-in browser endpoint is unavailable.');
    }
    return tool;
  }

  private async invoke(request: DesktopManagedBrowserRequest, signal?: AbortSignal): Promise<DesktopManagedBrowserReply> {
    const tool = this.requireTool();
    const sanitized = stripUndefined(request) as Record<string, unknown>;
    const response = await this.options.endpointTools.invocations.invoke({
      endpointId: this.options.endpointId,
      toolCallId: `desktop-managed-browser:${randomUUID()}`,
      toolName: DESKTOP_MANAGED_BROWSER_TOOL,
      arguments: sanitized,
      descriptorRevision: tool.revision,
      signal,
    });
    const jsonPart = response.content.find((item) => item.type === 'json');
    if (!jsonPart || !jsonPart.value || typeof jsonPart.value !== 'object') {
      throw new Error('Desktop built-in browser returned an invalid response.');
    }
    return jsonPart.value as DesktopManagedBrowserReply;
  }
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : stripUndefined(item)));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
}
