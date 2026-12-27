import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME, DESKTOP_CHROME_CONTROL_TOOL_NAME } from '@xopcai/browser-control-contract';

import {
  BrowserSessionManager,
  checkBrowserReadiness,
  findDesktopManagedBrowserEndpoint,
  type BrowserNotReadyError,
  type BrowserPreferredTarget,
} from '../../../browser/index.js';
import type { BrowserVaultService } from '../../../browser/vault/browser-vault.js';
import type { Config } from '../../../config/schema.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/index.js';
import { getBrowserTabBinding } from '../../../storage/sqlite/browser-tab-binding-repository.js';
import { createLogger } from '../../../utils/logger.js';
import type { GatewayClarifyRequestFn } from '../clarify-tool.js';
import { createBrowserActionApproval, createBrowserNavigationApproval } from './tool/navigation-approval.js';

const log = createLogger('BrowserRuntimeHost');

export interface BrowserRuntimeHostDeps {
  workspace: string;
  getConfig?: () => Config | undefined;
  endpointTools?: EndpointToolRuntime;
  getBrowserVault?: () => BrowserVaultService | undefined;
  emitBrowserEvent?: (type: string, payload: unknown) => void;
  gatewayClarify?: { requestClarification: GatewayClarifyRequestFn };
  sharedBrowserSessionManager?: { sessionManager: BrowserSessionManager; taskKey: string };
}

/**
 * Owns the stateful BrowserSessionManager singleton, approval/liveSink bridging,
 * and 30s TTL browser readiness probe cache — kept separate from the stateless
 * tool assembly in AgentToolsFactory.
 */
export class BrowserRuntimeHost {
  private browserSessionManager: BrowserSessionManager | null = null;
  private browserReadinessCache: {
    key: string;
    expiresAt: number;
    inflight?: Promise<BrowserNotReadyError | null>;
    result?: BrowserNotReadyError | null;
  } | null = null;

  constructor(private readonly deps: BrowserRuntimeHostDeps) {}

  desktopManagedBrowserEndpointId(): string | undefined {
    return findDesktopManagedBrowserEndpoint(this.deps.endpointTools);
  }

  hasBrowserEndpoint(): boolean {
    return this.deps.endpointTools?.registry.list().some((endpoint) => (
      (endpoint.kind === 'browser' && endpoint.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME))
      || (endpoint.kind === 'desktop' && endpoint.tools.some((tool) => tool.descriptor.name === DESKTOP_CHROME_CONTROL_TOOL_NAME))
    )) ?? false;
  }

  hasExplicitExtensionBinding(conversationId: string | undefined): boolean {
    if (!conversationId) return false;
    try {
      if (getBrowserTabBinding(conversationId)) return true;
    } catch {
      // SQLite may be closed in lightweight unit tests without DB initialization.
    }
    const endpointBinding = this.deps.endpointTools?.targets.get(conversationId);
    if (!endpointBinding || endpointBinding.capabilityTool) return false;
    const endpoint = this.deps.endpointTools?.registry.get(endpointBinding.endpointId);
    return endpoint?.kind === 'browser'
      || Boolean(endpoint?.kind === 'desktop' && endpoint.tools.some((tool) => tool.descriptor.name === DESKTOP_CHROME_CONTROL_TOOL_NAME));
  }

  private browserReadinessKey(): string {
    return JSON.stringify({
      driver: this.deps.getConfig?.()?.browser.driver ?? null,
      extensionConnected: this.hasBrowserEndpoint(),
      desktopManagedEndpointId: this.desktopManagedBrowserEndpointId() ?? null,
    });
  }

  async checkReadinessCached(): Promise<BrowserNotReadyError | null> {
    const key = this.browserReadinessKey();
    const now = Date.now();
    const cached = this.browserReadinessCache;
    if (cached && cached.key === key && cached.expiresAt > now && cached.inflight === undefined) {
      return cached.result ?? null;
    }
    if (cached && cached.key === key && cached.inflight) {
      return cached.inflight;
    }
    const inflight = checkBrowserReadiness(this.deps.getConfig?.(), {
      extensionConnected: this.hasBrowserEndpoint(),
      checkExtensionInstall: false,
      desktopManagedConnected: Boolean(this.desktopManagedBrowserEndpointId()),
      allowElectronFallback: true,
      preferConnectedExtension: true,
    });
    this.browserReadinessCache = { key, expiresAt: now + 30_000, inflight };
    try {
      const result = await inflight;
      this.browserReadinessCache = { key, expiresAt: Date.now() + 30_000, result };
      return result;
    } catch (e) {
      this.browserReadinessCache = null;
      log.warn({ err: e }, 'browserReadiness probe failed');
      return null;
    }
  }

  async checkReadinessForTarget(
    preferredTarget?: BrowserPreferredTarget,
    conversationId?: string,
  ): Promise<BrowserNotReadyError | null> {
    const chosen = preferredTarget && preferredTarget !== 'auto' ? preferredTarget : 'auto';
    if (chosen === 'builtin') {
      const cfg = this.deps.getConfig?.();
      return checkBrowserReadiness(cfg ? { ...cfg, browser: this.builtinConfig(cfg) } : cfg, {
        desktopManagedConnected: Boolean(this.desktopManagedBrowserEndpointId()),
        checkExtensionInstall: false,
      });
    }
    if (chosen === 'chrome' || this.hasExplicitExtensionBinding(conversationId)) {
      const cfg = this.deps.getConfig?.();
      return checkBrowserReadiness(
        cfg ? { ...cfg, browser: { ...cfg.browser, driver: { kind: 'extension' } } } : cfg,
        { extensionConnected: this.hasBrowserEndpoint(), checkExtensionInstall: false },
      );
    }
    return this.checkReadinessCached();
  }

  invalidateReadinessCache(): void {
    this.browserReadinessCache = null;
    void this.browserSessionManager?.reloadDriverIfIdle();
  }

  builtinConfig(config: Config): Config['browser'] {
    return config.browser.driver.kind === 'managed_chrome'
      || config.browser.driver.kind === 'playwright'
      || config.browser.driver.kind === 'electron'
      ? config.browser
      : {
          ...config.browser,
          driver: {
            kind: 'managed_chrome',
            windowMode: 'headed',
            startMinimized: true,
            channel: 'auto',
          },
        };
  }

  getSessionManagerIfCreated(): BrowserSessionManager | null {
    return this.deps.sharedBrowserSessionManager?.sessionManager ?? this.browserSessionManager;
  }

  ensureSessionManager(): BrowserSessionManager {
    if (this.deps.sharedBrowserSessionManager) {
      return this.deps.sharedBrowserSessionManager.sessionManager;
    }
    if (!this.browserSessionManager) {
      const actionApprovalFn = this.deps.gatewayClarify
        ? createBrowserActionApproval(this.deps.gatewayClarify.requestClarification)
        : undefined;
      const navApprovalFn = this.deps.gatewayClarify
        ? createBrowserNavigationApproval(this.deps.gatewayClarify.requestClarification)
        : undefined;
      const manager: BrowserSessionManager = new BrowserSessionManager({
        getConfig: () => {
          const config = this.deps.getConfig?.();
          if (!config) throw new Error('Browser configuration is unavailable');
          return config.browser;
        },
        endpointTools: this.deps.endpointTools,
        getVault: () => this.deps.getBrowserVault?.(),
        allowedUploadRoots: () => [this.deps.workspace],
        liveSink: {
          setSource: (conversationId, source) => {
            this.deps.emitBrowserEvent?.('browser.managed.live', {
              conversationId,
              source,
              runtime: manager,
            });
          },
          clearSource: (conversationId) => {
            this.deps.emitBrowserEvent?.('browser.managed.live', {
              conversationId,
              source: undefined,
            });
          },
          notifyNeedsUser: (conversationId) => {
            this.deps.emitBrowserEvent?.('browser.assistance.required', { conversationId });
          },
        },
        requestApproval: actionApprovalFn
          ? async (conversationId, approval) => {
              const res = await actionApprovalFn(conversationId, {
                sessionId: manager.getSessionId(conversationId) ?? 'active',
                tabId: 'active',
                documentId: approval.destination,
                revision: 1,
                url: approval.destination,
                title: '',
                nodes: [],
                changes: { added: [], changed: [], removed: [] },
              }, approval);
              return res === 'approved';
            }
          : undefined,
        requestCrossDomainApproval: navApprovalFn
          ? async (conversationId, fromOrigin, toUrl) => {
              const res = await navApprovalFn(conversationId, {
                sessionId: manager.getSessionId(conversationId) ?? 'active',
                tabId: 'active',
                documentId: fromOrigin,
                revision: 1,
                url: fromOrigin,
                title: '',
                nodes: [],
                changes: { added: [], changed: [], removed: [] },
              }, toUrl);
              return res === 'approved';
            }
          : undefined,
      });
      this.browserSessionManager = manager;
    }
    return this.browserSessionManager;
  }

  getRuntimeContext(owner: string): string | undefined {
    const config = this.deps.getConfig?.();
    if (!config?.browser.enabled) return undefined;
    return this.browserSessionManager?.getRuntimeContext(owner)
      ?? (this.hasExplicitExtensionBinding(owner)
        ? this.ensureSessionManager().getRuntimeContext(owner)
        : undefined);
  }

  hasSessions(): boolean {
    return Boolean(this.browserSessionManager?.hasSessions());
  }

  async shutdown(): Promise<void> {
    this.browserReadinessCache = null;
    if (this.browserSessionManager) {
      await this.browserSessionManager.shutdown();
      this.browserSessionManager = null;
    }
  }

  async closePageForSession(conversationId: string): Promise<void> {
    await this.browserSessionManager?.closeTaskSession(conversationId);
  }
}
