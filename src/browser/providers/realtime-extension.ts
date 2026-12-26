import crypto from 'node:crypto';

import {
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  BROWSER_EXTENSION_PROTOCOL_VERSION,
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
  type BrowserActionInput,
  type BrowserWireResult,
} from '@xopcai/browser-control-contract';

import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { getBrowserTabBindingById } from '../../storage/sqlite/browser-tab-binding-repository.js';

export interface RealtimeExtensionProviderConfig {
  connectionTimeout?: number;
  commandTimeout?: number;
}

function stripUndefinedValues<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedValues(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedValues(v);
      }
    }
    return out as T;
  }
  return value;
}

export class RealtimeExtensionBrowserProvider {
  readonly name = 'extension';
  private readonly connectionTimeout: number;
  private readonly commandTimeout: number;

  constructor(
    private readonly runtime: EndpointToolRuntime,
    config: RealtimeExtensionProviderConfig = {},
  ) {
    this.connectionTimeout = config.connectionTimeout ?? 30_000;
    this.commandTimeout = config.commandTimeout ?? 30_000;
  }

  async start(): Promise<void> {}

  async waitForConnection(timeoutMs = this.connectionTimeout): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.browserEndpoints().length === 0) {
      if (Date.now() >= deadline) {
        throw new Error(`Extension connection timeout after ${timeoutMs}ms. Open the xopc Chrome extension and connect it to this Gateway.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async send(input: BrowserActionInput, timeoutMs = this.commandTimeout, visualFallback = true, signal?: AbortSignal): Promise<BrowserWireResult> {
    const endpoint = this.endpointForInput(input);
    if (!endpoint) {
      if (input.target?.kind === 'endpoint') {
        throw new Error(`The Chrome endpoint bound to this Session is offline (${input.target.endpointId}). Reconnect that browser or bind another one.`);
      }
      if (this.browserEndpoints().length > 1) {
        throw new Error('Multiple Chrome extensions are connected. Attach this Session to a tab or choose a browser device first.');
      }
      throw new Error('Extension not connected to this Gateway. Open the xopc Chrome extension and connect it first.');
    }
    const tool = this.runtime.registry.getTool(endpoint.endpointId, BROWSER_CONTROL_ENDPOINT_TOOL_NAME)
      ?? this.runtime.registry.getTool(endpoint.endpointId, DESKTOP_CHROME_CONTROL_TOOL_NAME);
    if (!tool) throw new Error('Connected browser extension does not support authenticated Realtime browser control. Reload or update the extension.');
    const id = crypto.randomUUID();
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await this.runtime.invocations.invoke({
        endpointId: endpoint.endpointId,
        toolCallId: `browser-control:${id}`,
        toolName: tool.descriptor.name,
        arguments: { input: stripUndefinedValues(input), timeoutMs, visualFallback },
        descriptorRevision: tool.revision,
        signal: controller.signal,
      });
      const value = response.content.find((item) => item.type === 'json');
      if (!value || !value.value || typeof value.value !== 'object') {
        throw new Error('Browser extension returned an invalid Realtime result');
      }
      return { id, connectionId: endpoint.endpointId, result: value.value as BrowserWireResult['result'] };
    } catch (error) {
      if (timedOut && !signal?.aborted) {
        throw new Error(`Browser extension timed out after ${timeoutMs}ms while executing ${input.action}.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  isConnected(): boolean {
    return this.browserEndpoints().length > 0;
  }

  getConnectionStatus() {
    const endpoints = this.browserEndpoints();
    const endpoint = endpoints.length === 1 ? endpoints[0] : undefined;
    return {
      socketConnected: endpoints.length > 0,
      connected: endpoints.length > 0,
      protocolVersion: endpoints.length > 0 ? BROWSER_EXTENSION_PROTOCOL_VERSION : null,
      expectedProtocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      extensionVersion: endpoint?.appVersion ?? null,
      principalId: endpoint?.principalId ?? null,
      endpointCount: endpoints.length,
      selectionRequired: endpoints.length > 1,
      transport: 'gateway-realtime' as const,
    };
  }

  async shutdown(): Promise<void> {}

  private endpointForInput(input: BrowserActionInput) {
    if (input.target?.kind === 'attached_tab') {
      const binding = getBrowserTabBindingById(input.target.bindingId);
      const endpoint = binding ? this.runtime.registry.get(binding.endpointId) : undefined;
      if (!binding || !endpoint || endpoint.principalId !== binding.principalId) return undefined;
      return endpoint;
    }
    if (input.target?.kind === 'endpoint') {
      const endpoint = this.runtime.registry.get(input.target.endpointId);
      if (!endpoint || !this.isChromeCapableEndpoint(endpoint)) {
        return undefined;
      }
      return endpoint;
    }
    return this.defaultEndpoint();
  }

  private defaultEndpoint() {
    const endpoints = this.browserEndpoints();
    return endpoints.length === 1 ? endpoints[0] : undefined;
  }

  private isChromeCapableEndpoint(endpoint: { kind: string; tools: ReadonlyArray<{ descriptor: { name: string } }> }): boolean {
    if (endpoint.kind === 'browser') {
      return endpoint.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME);
    }
    if (endpoint.kind === 'desktop') {
      return endpoint.tools.some((tool) => tool.descriptor.name === DESKTOP_CHROME_CONTROL_TOOL_NAME);
    }
    return false;
  }

  private browserEndpoints() {
    return this.runtime.registry.list()
      .filter((endpoint) => this.isChromeCapableEndpoint(endpoint))
      .sort((left, right) => right.lastHeartbeatAt - left.lastHeartbeatAt);
  }
}
