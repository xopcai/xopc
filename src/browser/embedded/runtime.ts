import type { BrowserActionInput, BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';
import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { resolveBrowserRuntimeProfile, type BrowserRuntimeProfile } from '../runtime/browser-profile.js';
import { EmbeddedTabBrowserDriver } from './driver.js';
import type { EmbeddedBrowserGrantRegistry } from './grant-registry.js';

export interface EmbeddedTabBrowserRuntimeOptions {
  endpoints: EndpointToolRuntime;
  grants: EmbeddedBrowserGrantRegistry;
  grantId: string;
  conversationId: string;
  runId: string;
  origin: string;
  getConfig: () => Config['browser'];
  emitSafeEvent?: (type: string, payload: Record<string, unknown>) => void;
}

/**
 * Isolated per-run BrowserRuntime for an authorized Electron embedded tab.
 *
 * Key invariants:
 * - Never shares the singleton local BrowserRuntime or its drivers.
 * - Forces strict `consequentialActions: 'deny'` and `uploads: 'deny'` regardless of global Browser settings.
 * - Never broadcasts raw observations, DOM nodes, text, or screenshots on Gateway event buses.
 * - Retains last observation metadata (url/title) for `request_user` checkpoints without needing a Playwright live handle.
 */
export class EmbeddedTabBrowserRuntime extends BrowserRuntime {
  private lastObservation?: BrowserObservation;

  constructor(private readonly embeddedOptions: EmbeddedTabBrowserRuntimeOptions) {
    super({
      getConfig: () => {
        const base = embeddedOptions.getConfig();
        return {
          ...base,
          security: {
            ...base.security,
            consequentialActions: 'deny',
            uploads: 'deny',
            crossDomainNavigation: 'deny',
          },
        };
      },
      createDriver: async () => new EmbeddedTabBrowserDriver(
        embeddedOptions.endpoints,
        embeddedOptions.grants,
        embeddedOptions.grantId,
        embeddedOptions.conversationId,
        embeddedOptions.runId,
      ),
      resolveTarget: () => ({ kind: 'embedded_tab', grantId: embeddedOptions.grantId }),
      allowedUploadRoots: [],
      retainSessionsUntilStopped: true,
      emit: (type, payload) => {
        if (type === 'browser.observation.created') return;
        const rec = (payload && typeof payload === 'object') ? payload as Record<string, unknown> : {};
        if (type === 'browser.action.completed') {
          const receipt = rec.receipt as { action?: string; risk?: string; durationMs?: number; verified?: boolean } | undefined;
          embeddedOptions.emitSafeEvent?.('browser.embedded.action.completed', {
            conversationId: embeddedOptions.conversationId,
            runId: embeddedOptions.runId,
            grantId: embeddedOptions.grantId,
            origin: embeddedOptions.origin,
            action: receipt?.action,
            risk: receipt?.risk,
            durationMs: receipt?.durationMs,
            verified: receipt?.verified,
          });
          return;
        }
        if (type === 'browser.session.failed') {
          const err = rec.error as { code?: string } | undefined;
          embeddedOptions.emitSafeEvent?.('browser.embedded.action.failed', {
            conversationId: embeddedOptions.conversationId,
            runId: embeddedOptions.runId,
            grantId: embeddedOptions.grantId,
            origin: embeddedOptions.origin,
            errorCode: err?.code,
          });
          return;
        }
        embeddedOptions.emitSafeEvent?.(type, {
          conversationId: embeddedOptions.conversationId,
          runId: embeddedOptions.runId,
          grantId: embeddedOptions.grantId,
          origin: embeddedOptions.origin,
          ...(typeof rec.action === 'string' ? { action: rec.action } : {}),
        });
      },
    });
  }

  getLastObservation(): BrowserObservation | undefined {
    return this.lastObservation;
  }

  override getEmbeddedAssistanceTarget() {
    const grant = this.embeddedOptions.grants.getActiveForRun(this.embeddedOptions.conversationId, this.embeddedOptions.runId);
    if (grant?.grantId !== this.embeddedOptions.grantId) return undefined;
    return { tabId: grant.tabId, origin: grant.origin, grantId: grant.grantId };
  }

  override describeProfile(): BrowserRuntimeProfile {
    const grant = this.embeddedOptions.grants.getActiveForRun(this.embeddedOptions.conversationId, this.embeddedOptions.runId);
    return resolveBrowserRuntimeProfile({
      driverKind: 'desktop',
      target: { kind: 'embedded_tab', grantId: this.embeddedOptions.grantId },
      embeddedMode: grant?.mode,
      embeddedOrigin: grant?.origin ?? this.embeddedOptions.origin,
    });
  }

  override async execute(taskKey: string, input: BrowserActionInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    // Always override any model-supplied target with this run's bound embedded_tab target.
    const forcedInput: BrowserActionInput = {
      ...input,
      target: { kind: 'embedded_tab', grantId: this.embeddedOptions.grantId },
    };
    const result = await super.execute(taskKey, forcedInput, signal);
    if (result.ok && result.receipt.observation) {
      this.lastObservation = result.receipt.observation;
    } else if (!result.ok && result.error.observation) {
      this.lastObservation = result.error.observation;
    }
    return result;
  }
}
