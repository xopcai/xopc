import { randomUUID } from 'node:crypto';
import {
  EMBEDDED_BROWSER_CONTROL_TOOL,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  EMBEDDED_BROWSER_READ_ONLY_ACTIONS,
  type EmbeddedBrowserCommand,
  type EmbeddedBrowserInput,
  type EmbeddedBrowserReply,
} from '@xopcai/browser-control-contract/embedded';
import type {
  BrowserControlResult,
  BrowserNavigateInput,
  BrowserObservation,
  BrowserObserveInput,
  BrowserTabsInput,
  BrowserTarget,
} from '@xopcai/browser-control-contract';

import type { EndpointToolRuntime } from '../../endpoint-tools/runtime.js';
import type { BrowserDriver, BrowserPrimitiveInput } from '../drivers/browser-driver.js';
import type { EmbeddedBrowserGrantRegistry, GatewayEmbeddedBrowserGrant } from './grant-registry.js';

/**
 * Dedicated BrowserDriver bound to a single Electron embedded tab grant and run.
 * Never falls back to Chrome extension, Playwright, or remote paired desktop drivers.
 */
export class EmbeddedTabBrowserDriver implements BrowserDriver {
  readonly kind = 'desktop' as const;
  private sessionId?: string;
  private used = false;

  constructor(
    private readonly endpoints: EndpointToolRuntime,
    private readonly grants: EmbeddedBrowserGrantRegistry,
    private readonly grantId: string,
    private readonly conversationId: string,
    private readonly runId: string,
  ) {}

  async connect(): Promise<void> {
    this.verifyGrant();
  }

  async disconnect(): Promise<void> {
    if (this.sessionId) {
      await this.closeSession(this.sessionId).catch(() => {});
    }
  }

  async createSession(sessionId: string): Promise<void> {
    this.verifyGrant();
    this.sessionId = sessionId;
  }

  async closeSession(sessionId: string, _target?: BrowserTarget): Promise<void> {
    if (this.sessionId && this.sessionId !== sessionId) return;
    const grant = this.grants.getActiveForRun(this.conversationId, this.runId);
    if (this.used && grant && grant.grantId === this.grantId) {
      await this.dispatch(grant, { action: 'close' }).catch(() => {});
    }
    this.grants.releaseForRun(this.runId, 'session_closed');
    this.sessionId = undefined;
    this.used = false;
  }

  async observe(_sessionId: string, input: BrowserObserveInput, signal?: AbortSignal): Promise<BrowserObservation> {
    const result = await this.send({ action: 'observe', visual: 'never' }, signal);
    if (!result.ok) throw new Error(result.error.message);
    if (!result.receipt.observation) throw new Error('Embedded browser returned no observation.');
    return result.receipt.observation;
  }

  navigate(_sessionId: string, input: BrowserNavigateInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    const { target: _target, sessionId: _session, ...rest } = input;
    return this.send(rest, signal);
  }

  perform(_sessionId: string, input: BrowserPrimitiveInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    if (input.action === 'upload') {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'POLICY_REQUIRES_USER',
          message: 'File upload is disabled in embedded tab control. Call request_user so the user can upload files directly.',
        },
      });
    }
    if (
      input.action === 'query_dom'
      || input.action === 'network'
      || input.action === 'webmcp_call'
      || input.action === 'drag'
      || input.action === 'hover_at'
    ) {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'INVALID_INPUT',
          message: `Action "${input.action}" is unavailable on embedded tabs; use observe or extract.`,
        },
      });
    }
    const { target: _target, sessionId: _session, ...rest } = input;
    return this.send(rest as EmbeddedBrowserInput, signal);
  }

  tabs(_sessionId: string, _input: BrowserTabsInput, _signal?: AbortSignal): Promise<BrowserControlResult> {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        message: 'Tab management is unavailable when controlling a single authorized embedded browser tab.',
      },
    });
  }

  private verifyGrant(): { grant: GatewayEmbeddedBrowserGrant; descriptorRevision: string } {
    const grant = this.grants.getActiveForRun(this.conversationId, this.runId);
    if (!grant || grant.grantId !== this.grantId) {
      throw new Error('Embedded browser authorization is no longer active for this run. Ask the user to re-authorize the right-hand tab.');
    }
    const endpoint = this.endpoints.registry.get(grant.endpointId);
    const tool = this.endpoints.registry.getTool(grant.endpointId, EMBEDDED_BROWSER_CONTROL_TOOL);
    if (!endpoint || endpoint.kind !== 'desktop' || !tool || endpoint.connectionId !== grant.connectionInstanceId && endpoint.connectionInstanceId !== grant.connectionInstanceId) {
      throw new Error('Desktop embedded browser connection is no longer active. Reconnect and re-authorize the right-hand tab.');
    }
    return { grant, descriptorRevision: tool.revision };
  }

  private async send(input: EmbeddedBrowserInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    signal?.throwIfAborted();
    let grant: GatewayEmbeddedBrowserGrant;
    try {
      grant = this.verifyGrant().grant;
    } catch (error) {
      return {
        ok: false,
        error: { code: 'DRIVER_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) },
      };
    }

    if (grant.mode === 'read' && !EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has(input.action)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_INPUT',
          message: `Action "${input.action}" is not allowed in read-only mode on ${grant.origin}.`,
        },
      };
    }

    if (input.action === 'navigate') {
      try {
        const nextOrigin = new URL(input.url).origin;
        if (nextOrigin !== grant.origin) {
          return {
            ok: false,
            error: {
              code: 'POLICY_REQUIRES_USER',
              message: `Cross-origin navigation to ${nextOrigin} is blocked (authorized origin: ${grant.origin}). Call request_user so the user can confirm switching sites.`,
            },
          };
        }
      } catch {
        return { ok: false, error: { code: 'BLOCKED_URL', message: 'Invalid navigation URL.' } };
      }
    }

    return this.dispatch(grant, input, signal);
  }

  private async dispatch(
    grant: GatewayEmbeddedBrowserGrant,
    input: EmbeddedBrowserInput,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const tool = this.endpoints.registry.getTool(grant.endpointId, EMBEDDED_BROWSER_CONTROL_TOOL);
    if (!tool) {
      return { ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser control tool is disconnected.' } };
    }
    const command: EmbeddedBrowserCommand = {
      version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
      grantId: grant.grantId,
      runId: this.runId,
      conversationId: this.conversationId,
      epoch: grant.epoch,
      actionId: randomUUID(),
      input,
    };
    this.used = true;
    try {
      const response = await this.endpoints.invocations.invoke({
        endpointId: grant.endpointId,
        toolName: EMBEDDED_BROWSER_CONTROL_TOOL,
        descriptorRevision: tool.revision,
        toolCallId: randomUUID(),
        arguments: command as unknown as Record<string, unknown>,
        signal,
      });
      const jsonItem = response.content.find((item) => item.type === 'json');
      if (!jsonItem || jsonItem.type !== 'json' || !jsonItem.value || typeof jsonItem.value !== 'object') {
        return { ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'Desktop embedded browser returned an invalid reply.' } };
      }
      const reply = jsonItem.value as EmbeddedBrowserReply;
      if (reply.version !== EMBEDDED_BROWSER_PROTOCOL_VERSION || !reply.result) {
        return { ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'Desktop embedded browser protocol mismatch.' } };
      }
      if (reply.result.ok && reply.result.receipt.observation) {
        // Ensure semantic-only invariant: never attach screenshots on embedded tab observations.
        delete reply.result.receipt.observation.visual;
        if (this.sessionId) {
          reply.result.receipt.observation.sessionId = this.sessionId;
        }
      } else if (!reply.result.ok && reply.result.error.observation) {
        delete reply.result.error.observation.visual;
        if (this.sessionId) {
          reply.result.error.observation.sessionId = this.sessionId;
        }
      }
      return reply.result;
    } catch (error) {
      return {
        ok: false,
        error: {
          code: signal?.aborted ? 'ABORTED' : 'DRIVER_UNAVAILABLE',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }
}
