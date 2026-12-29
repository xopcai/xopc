import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { describe, expect, it, vi } from 'vitest';

import {
  captureElectronScreenshotWithProbes,
  ElectronManagedCdpBridge,
} from '../managed-cdp-host.js';

function createMockWebContents() {
  const dbg = Object.assign(new EventEmitter(), {
    attached: false,
    isAttached() { return this.attached; },
    attach: vi.fn(function (this: any) { this.attached = true; }),
    detach: vi.fn(function (this: any) { this.attached = false; }),
    sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'frame-main' } } };
      }
      return { ok: true, method, params };
    }),
  });
  const wc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getTitle: () => 'Fixture',
    getURL: () => 'https://example.com/',
    debugger: dbg,
  });
  return { wc: wc as unknown as Electron.WebContents, dbg };
}

function rpc(ws: WebSocket, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = payload.id as number;
  return new Promise((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.id === id) {
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify(payload), (err) => {
      if (err) {
        ws.off('message', onMessage);
        reject(err);
      }
    });
  });
}

describe('ElectronManagedCdpBridge network & lifecycle optimizations', () => {
  it('caps Network.enable buffers, filters noise, isolates page-level Target.setAutoAttach, and detaches debugger cleanly on close', async () => {
    const { wc, dbg } = createMockWebContents();
    const bridge = new ElectronManagedCdpBridge();
    const endpoint = await bridge.getOrCreateEndpoint('sess-1', {
      listTabs: () => [{ tabId: 'tab-1', contents: wc }],
      createTab: async () => ({ tabId: 'tab-2', contents: wc }),
      activateTab: async () => {},
      closeTab: async () => {},
    });

    const ws = new WebSocket(endpoint);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const receivedEvents: Array<{ method?: string; sessionId?: string }> = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { method?: string; sessionId?: string };
      if (msg.method) receivedEvents.push(msg);
    });

    // Auto-attach yields primary session.
    await rpc(ws, { id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true } });
    const attached = receivedEvents.find((e) => e.method === 'Target.attachedToTarget') as
      | { params?: { sessionId?: string } }
      | undefined;
    const sessionId = attached?.params?.sessionId;
    expect(sessionId).toBeTruthy();

    // 1. Document-only Fetch.enable forwards cleanly and is torn down via Fetch.disable on close.
    await rpc(ws, {
      id: 2,
      sessionId,
      method: 'Fetch.enable',
      params: { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] },
    });
    expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
    });

    // 2. Network.enable receives bounded memory buffer caps.
    await rpc(ws, { id: 3, sessionId, method: 'Network.enable', params: {} });
    expect(dbg.sendCommand).toHaveBeenCalledWith('Network.enable', expect.objectContaining({
      maxTotalBufferSize: expect.any(Number),
      maxResourceBufferSize: expect.any(Number),
    }));

    // 4. High-frequency Network.dataReceived noise is dropped before hitting WebSocket.
    const countBefore = receivedEvents.length;
    dbg.emit('message', {}, 'Network.dataReceived', { requestId: 'r1', dataLength: 4096 });
    dbg.emit('message', {}, 'Network.resourceChangedPriority', { requestId: 'r1' });
    dbg.emit('message', {}, 'Network.responseReceived', { requestId: 'r1' });
    await new Promise((r) => setTimeout(r, 30));
    const after = receivedEvents.slice(countBefore).map((e) => e.method);
    expect(after).toEqual(['Network.responseReceived']);

    // 5. Page-level Target.setAutoAttach and Browser.getWindowForTarget are intercepted cleanly
    // without forwarding waitForDebuggerOnStart: true to webContents.debugger (which would freeze Workers/OOPIFs).
    const autoAttachRes = await rpc(ws, {
      id: 5,
      sessionId,
      method: 'Target.setAutoAttach',
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    });
    expect(autoAttachRes.result).toEqual({});
    expect(dbg.sendCommand).not.toHaveBeenCalledWith('Target.setAutoAttach', expect.anything());

    const winBoundsRes = await rpc(ws, {
      id: 6,
      sessionId,
      method: 'Browser.getWindowForTarget',
      params: {},
    });
    expect((winBoundsRes.result as { windowId?: number })?.windowId).toBe(1);
    expect(dbg.sendCommand).not.toHaveBeenCalledWith('Browser.getWindowForTarget', expect.anything());

    // 6. Focus emulation is enabled automatically when the bridge attaches debugger.
    expect(dbg.sendCommand).toHaveBeenCalledWith('Emulation.setFocusEmulationEnabled', { enabled: true });

    // 7. Closing session disables Fetch and detaches webContents.debugger cleanly.
    ws.close();
    await bridge.closeSession('sess-1');
    expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.disable', expect.anything());
    expect(dbg.detach).toHaveBeenCalledOnce();
    expect(dbg.isAttached()).toBe(false);
  });

  it('wakes stalled Electron Page.captureScreenshot with invalidate + quality:1 probe and falls back to capturePage on timeout', async () => {
    // Case A: primary screenshot resolves once the quality:1 probe kicks the compositor.
    let resolvePrimary: ((val: { data: string }) => void) | undefined;
    const invalidate = vi.fn();
    const sendCommand = vi.fn((method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.captureScreenshot' && params?.quality === 1) {
        resolvePrimary?.({ data: 'probed-ok-b64' });
        return Promise.resolve({ data: 'probe' });
      }
      if (method === 'Page.captureScreenshot') {
        return new Promise<{ data: string }>((resolve) => {
          resolvePrimary = resolve;
        });
      }
      return Promise.resolve({});
    });
    const wcProbed = {
      isDestroyed: () => false,
      invalidate,
      debugger: { isAttached: () => true, sendCommand },
    } as unknown as Electron.WebContents;

    const probedResult = await captureElectronScreenshotWithProbes(
      wcProbed,
      { format: 'jpeg', quality: 75 },
      { probeOffsetsMs: [15, 60], timeoutMs: 300 },
    );
    expect(probedResult).toEqual({ data: 'probed-ok-b64' });
    expect(invalidate).toHaveBeenCalled();

    // Case B: CDP hangs past timeout -> falls back to contents.capturePage() for unclipped viewport capture.
    const hangingSend = vi.fn(() => new Promise<never>(() => {}));
    const capturePage = vi.fn(async () => ({
      toJPEG: () => Buffer.from('fallback-jpeg-bytes'),
      toPNG: () => Buffer.from('fallback-png-bytes'),
    }));
    const wcFallback = {
      isDestroyed: () => false,
      invalidate: vi.fn(),
      capturePage,
      debugger: { isAttached: () => true, sendCommand: hangingSend },
    } as unknown as Electron.WebContents;

    const fallbackResult = await captureElectronScreenshotWithProbes(
      wcFallback,
      { format: 'jpeg', quality: 70 },
      { probeOffsetsMs: [10], timeoutMs: 40 },
    );
    expect(capturePage).toHaveBeenCalledOnce();
    expect(fallbackResult.data).toBe(Buffer.from('fallback-jpeg-bytes').toString('base64'));
  });
});
