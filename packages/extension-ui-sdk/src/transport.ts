import type {
  ExtensionEventMessage,
  ExtensionRequest,
  ExtensionToHostMessage,
  HostEnvironmentInfo,
  HostInit,
  HostResponse,
  HostToExtensionMessage,
} from './types.js';

interface NativeBridgeHandle {
  postMessage(payload: string): void;
}

function getNativeBridge(): NativeBridgeHandle | undefined {
  if (typeof window === 'undefined') return undefined;
  const candidate = (window as unknown as { __XOPC_NATIVE_BRIDGE__?: NativeBridgeHandle }).__XOPC_NATIVE_BRIDGE__;
  return candidate && typeof candidate.postMessage === 'function' ? candidate : undefined;
}

function applyEnvironmentToDocument(env?: HostEnvironmentInfo): void {
  if (!env || typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  root.dataset.xopcPlatform = env.platform;
  root.dataset.xopcSurface = env.surface;
  root.dataset.xopcConnectivity = env.connectivity;
  root.style.setProperty('--xopc-safe-top', `${Math.max(0, env.safeArea.top)}px`);
  root.style.setProperty('--xopc-safe-bottom', `${Math.max(0, env.safeArea.bottom)}px`);
  root.style.setProperty('--xopc-tabbar-inset', `${Math.max(0, env.tabBarInset)}px`);
}

type PendingRequest = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const INTERACTION_METHODS = new Set([
  'files.pickAttachment',
  'media.pickImage',
  'automation.reviewProposal',
  'apps.reviewRequest',
  'ui.reviewPermissions',
  'ui.share',
]);

export type TransportOptions = {
  timeout?: number;
};

export class Transport {
  private extensionId = '';
  private pending = new Map<string, PendingRequest>();
  private eventHandlers = new Map<string, Set<(data: unknown) => void>>();
  private initResolve: ((init: HostInit) => void) | null = null;
  private initPromise: Promise<HostInit>;
  private disposed = false;
  private readonly timeout: number;
  private readonly delegationTimeout: number;
  private readonly interactionTimeout: number;
  private requestCounter = 0;

  constructor(options?: TransportOptions) {
    this.timeout = options?.timeout ?? 10_000;
    this.delegationTimeout = options?.timeout ?? 35_000;
    this.interactionTimeout = options?.timeout ?? 125_000;
    this.initPromise = new Promise<HostInit>((resolve) => {
      this.initResolve = resolve;
    });
    window.addEventListener('message', this.handleMessage);
    window.addEventListener('xopc-native-host-message', this.handleNativeEvent as EventListener);
    // A module can await whenReady before window.load. Request init instead of waiting for load.
    this.postToHost({ source: 'xopc-extension', extensionId: '', type: 'event', event: 'ui.connect' });
  }

  private postToHost(message: ExtensionToHostMessage): void {
    const native = getNativeBridge();
    if (native) {
      native.postMessage(JSON.stringify(message));
      return;
    }
    window.parent.postMessage(message, '*');
  }

  get ready(): Promise<HostInit> {
    return this.initPromise;
  }

  get id(): string {
    return this.extensionId;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('message', this.handleMessage);
    window.removeEventListener('xopc-native-host-message', this.handleNativeEvent as EventListener);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Transport disposed'));
    }
    this.pending.clear();
    this.eventHandlers.clear();
  }

  async request<T = unknown>(method: string, params?: unknown): Promise<T> {
    await this.initPromise;
    if (this.disposed) {
      throw new Error('Transport disposed');
    }
    const requestId = this.nextRequestId();
    const timeout = this.resolveRequestTimeout(method, params);
    const message: ExtensionRequest = {
      source: 'xopc-extension',
      extensionId: this.extensionId,
      type: 'request',
      requestId,
      method,
      params,
    };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Request '${method}' timed out after ${timeout}ms`));
      }, timeout);
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.postToHost(message);
    });
  }

  emit(event: string, data?: unknown): void {
    if (!this.extensionId || this.disposed) return;
    const message: ExtensionEventMessage = {
      source: 'xopc-extension',
      extensionId: this.extensionId,
      type: 'event',
      event,
      data,
    };
    this.postToHost(message);
  }

  on(event: string, handler: (data: unknown) => void): () => void {
    let set = this.eventHandlers.get(event);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(event, set);
    }
    set.add(handler);
    return () => {
      set!.delete(handler);
      if (set!.size === 0) {
        this.eventHandlers.delete(event);
      }
    };
  }

  private resolveRequestTimeout(method: string, params?: unknown): number {
    if (INTERACTION_METHODS.has(method)) {
      return this.interactionTimeout;
    }
    if (
      method === 'capability.call'
      && params
      && typeof params === 'object'
      && 'id' in params
      && typeof params.id === 'string'
      && (params.id === 'xopc.agent.delegate' || params.id.startsWith('xopc.connectors.'))
    ) {
      return this.delegationTimeout;
    }
    return this.timeout;
  }

  private nextRequestId(): string {
    this.requestCounter += 1;
    return `req_${Date.now()}_${this.requestCounter}`;
  }

  private handleNativeEvent = (event: CustomEvent<HostToExtensionMessage>): void => {
    this.dispatchHostMessage(event.detail);
  };

  private handleMessage = (event: MessageEvent): void => {
    if (typeof window !== 'undefined') {
      if (window.parent !== window) {
        if (event.source !== window.parent) return;
      } else if (event.source !== null && event.source !== window) {
        return;
      }
    }
    this.dispatchHostMessage(event.data as HostToExtensionMessage | undefined);
  };

  private dispatchHostMessage(msg: HostToExtensionMessage | undefined): void {
    if (this.disposed) return;
    if (!msg || msg.source !== 'xopc-host') return;

    switch (msg.type) {
      case 'init': {
        if (this.extensionId && msg.extensionId !== this.extensionId) return;
        this.extensionId = msg.extensionId;
        applyEnvironmentToDocument(msg.environment);
        this.initResolve?.(msg);
        this.initResolve = null;
        return;
      }
      case 'response': {
        const r = msg as HostResponse;
        const pending = this.pending.get(r.requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(r.requestId);
        if (r.error) {
          pending.reject(new Error(r.error.message || `Error ${r.error.code}`));
        } else {
          pending.resolve(r.result);
        }
        return;
      }
      case 'event': {
        const ev = msg as { event: string; data?: unknown };
        if (ev.event === 'environment.changed' && ev.data && typeof ev.data === 'object') {
          applyEnvironmentToDocument(ev.data as HostEnvironmentInfo);
        } else if (ev.event === 'connectivity.changed' && ev.data && typeof ev.data === 'object' && 'state' in ev.data) {
          const state = (ev.data as { state?: string }).state;
          if ((state === 'online' || state === 'offline') && typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.dataset.xopcConnectivity = state;
          }
        }
        const handlers = this.eventHandlers.get(ev.event);
        if (handlers) {
          for (const h of handlers) {
            try {
              h(ev.data);
            } catch {
              /* ignore handler errors */
            }
          }
        }
        return;
      }
      default:
        return;
    }
  }
}
