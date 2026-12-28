import {
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  type BrowserCdpRelayInput,
  type BrowserControlResult,
} from '@xopcai/browser-control-contract';

import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { CdpRelayEvent, CdpRelayTabInfo, CdpTabBackend } from './virtual-cdp-server.js';

interface RelayPayload {
  tabs?: CdpRelayTabInfo[];
  tab?: CdpRelayTabInfo;
  result?: Record<string, unknown>;
  events?: CdpRelayEvent[];
}

/**
 * Gateway-side `CdpTabBackend` that drives a connected Chrome Extension over
 * `BROWSER_CONTROL_ENDPOINT_TOOL_NAME` (`action: 'cdp_relay'`), feeding real-time
 * `chrome.debugger` commands and long-polled CDP events into `VirtualCdpServer`.
 */
export class ExtensionCdpBackend implements CdpTabBackend {
  /** Reserve 1 slot out of `browser.control` maxConcurrency (4) for `poll_events`. */
  private static readonly MAX_CONCURRENT_COMMANDS = 3;

  private readonly listeners = new Set<(event: CdpRelayEvent) => void>();
  private readonly tabClosedListeners = new Set<(tabId: string) => void>();
  private polling = false;
  private pollAbort: AbortController | null = null;
  private inFlightCommands = 0;
  private readonly commandQueue: Array<() => void> = [];
  private nextCallSeq = 1;

  constructor(
    private readonly endpointTools: EndpointToolRuntime,
    private readonly endpointId: string,
    private readonly conversationId: string,
    private readonly controlToolName: string = BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  ) {}

  async listTabs(): Promise<CdpRelayTabInfo[]> {
    const data = await this.invokeCommand({ action: 'cdp_relay', op: 'list_tabs' });
    return data.tabs ?? [];
  }

  async createTab(url?: string): Promise<CdpRelayTabInfo> {
    const data = await this.invokeCommand({ action: 'cdp_relay', op: 'create_tab', ...(url ? { url } : {}) });
    if (!data.tab) throw new Error('Chrome extension did not return created tab metadata.');
    return data.tab;
  }

  async activateTab(tabId: string): Promise<void> {
    await this.invokeCommand({ action: 'cdp_relay', op: 'activate_tab', tabId });
  }

  async closeTab(tabId: string): Promise<void> {
    await this.invokeCommand({ action: 'cdp_relay', op: 'close_tab', tabId });
  }

  async sendCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const data = await this.invokeCommand({
      action: 'cdp_relay',
      op: 'send_command',
      tabId,
      method,
      params: params ?? {},
    });
    return data.result ?? {};
  }

  onEvent(listener: (event: CdpRelayEvent) => void): () => void {
    this.listeners.add(listener);
    this.startPolling();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.tabClosedListeners.size === 0) {
        this.stopPolling();
      }
    };
  }

  onTabClosed(listener: (tabId: string) => void): () => void {
    this.tabClosedListeners.add(listener);
    this.startPolling();
    return () => {
      this.tabClosedListeners.delete(listener);
      if (this.listeners.size === 0 && this.tabClosedListeners.size === 0) {
        this.stopPolling();
      }
    };
  }

  async dispose(): Promise<void> {
    this.stopPolling();
    this.listeners.clear();
    this.tabClosedListeners.clear();
    await this.invokeCommand({ action: 'cdp_relay', op: 'detach_all' }).catch(() => {});
  }

  private async invokeCommand(input: BrowserCdpRelayInput, signal?: AbortSignal): Promise<RelayPayload> {
    while (this.inFlightCommands >= ExtensionCdpBackend.MAX_CONCURRENT_COMMANDS) {
      await new Promise<void>((resolve) => {
        this.commandQueue.push(resolve);
      });
    }
    this.inFlightCommands += 1;
    try {
      return await this.invoke(input, signal);
    } finally {
      this.inFlightCommands -= 1;
      const next = this.commandQueue.shift();
      next?.();
    }
  }

  private startPolling(): void {
    if (this.polling) return;
    this.polling = true;
    const abort = new AbortController();
    this.pollAbort = abort;

    void (async () => {
      while (this.polling && !abort.signal.aborted) {
        try {
          await this.invoke({ action: 'cdp_relay', op: 'poll_events', waitMs: 250 }, abort.signal);
        } catch {
          if (!this.polling || abort.signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    })();
  }

  private stopPolling(): void {
    this.polling = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
  }

  private emitEvents(events?: CdpRelayEvent[]): void {
    if (!events?.length) return;
    for (const event of events) {
      if (event.method === 'xopc.tabClosed') {
        for (const listener of this.tabClosedListeners) {
          try {
            listener(event.tabId);
          } catch {
            // Isolate broken listener.
          }
        }
        continue;
      }
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch {
          // Isolate broken listener.
        }
      }
    }
  }

  private async invoke(input: BrowserCdpRelayInput, signal?: AbortSignal): Promise<RelayPayload> {
    const tool = this.endpointTools.registry.getTool(this.endpointId, this.controlToolName);
    if (!tool) {
      throw new Error(`Chrome extension endpoint "${this.endpointId}" is no longer connected.`);
    }
    const raw = await this.endpointTools.invocations.invoke({
      endpointId: this.endpointId,
      toolCallId: `cdp-relay:${this.conversationId}:${Date.now()}:${this.nextCallSeq++}`,
      toolName: this.controlToolName,
      descriptorRevision: tool.revision,
      arguments: { input, timeoutMs: 30_000, visualFallback: false },
      signal,
    });
    const first = raw.content?.[0];
    const result = (first && first.type === 'json' ? first.value : undefined) as BrowserControlResult | undefined;
    if (!result) {
      throw new Error('Chrome extension returned an empty CDP relay response.');
    }
    if (!result.ok) {
      throw new Error(result.error.message || result.error.code);
    }
    const payload = ((result.receipt as { data?: RelayPayload }).data ?? {}) as RelayPayload;
    this.emitEvents(payload.events);
    return payload;
  }
}
