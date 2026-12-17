import type {
  BrowserControlResult,
  BrowserNavigateInput,
  BrowserObservation,
  BrowserObserveInput,
  BrowserTabsInput,
  BrowserTarget,
} from '@xopcai/browser-control-contract';

import type { BrowserDriver, BrowserOverlayStatus, BrowserPrimitiveInput } from './browser-driver.js';

type ExtensionProvider = {
  start(): Promise<void>;
  waitForConnection(timeoutMs?: number): Promise<void>;
  send(input: import('@xopcai/browser-control-contract').BrowserActionInput, timeoutMs?: number, visualFallback?: boolean, signal?: AbortSignal): Promise<import('@xopcai/browser-control-contract').BrowserWireResult>;
};

export class ExtensionDriver implements BrowserDriver {
  readonly kind = 'extension' as const;
  private readonly previewEndpoints = new Map<string, string>();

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
    await this.release();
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
    return this.send({ ...input, sessionId }, signal);
  }

  tabs(sessionId: string, input: BrowserTabsInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    return this.send({ ...input, sessionId }, signal);
  }

  async setOverlayStatus(sessionId: string, status: BrowserOverlayStatus, signal?: AbortSignal): Promise<void> {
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

  private async send(input: Parameters<ExtensionProvider['send']>[0], signal?: AbortSignal): Promise<BrowserControlResult> {
    const endpointId = input.sessionId && this.previewEndpoints.get(input.sessionId);
    const target = !input.target && endpointId ? { kind: 'endpoint' as const, endpointId } : input.target;
    const response = await this.provider.send({ ...input, ...(target ? { target } : {}) }, this.timeoutMs, this.visualFallback, signal);
    if (input.sessionId) {
      if (input.action === 'close') this.previewEndpoints.delete(input.sessionId);
      else if (response.result.ok && response.result.receipt.observation) this.previewEndpoints.set(input.sessionId, response.connectionId);
    }
    return response.result;
  }
}
