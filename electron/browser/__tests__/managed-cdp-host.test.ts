import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { describe, expect, it, vi } from 'vitest';

import { ElectronManagedCdpBridge } from '../managed-cdp-host.js';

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
  it('preserves HTTP cache, narrows wildcard Fetch.enable to Document, caps Network.enable, filters noise, and detaches debugger on close', async () => {
    const { wc, dbg } = createMockWebContents();
    const bridge = new ElectronManagedCdpBridge();
    const endpoint = await bridge.getOrCreateEndpoint('sess-1', {
      listTabs: () => [{ tabId: 'tab-1', contents: wc }],
      createTab: async () => ({ tabId: 'tab-2', contents: wc }),
      activateTab: async () => {},
      closeTab: async () => {},
      nativeSubresourceGuard: true,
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

    // 1. Network.setCacheDisabled({ cacheDisabled: true }) is swallowed to keep Chromium HTTP cache alive.
    await rpc(ws, { id: 2, sessionId, method: 'Network.setCacheDisabled', params: { cacheDisabled: true } });
    expect(dbg.sendCommand).not.toHaveBeenCalledWith('Network.setCacheDisabled', expect.anything());

    // 2. Wildcard Fetch.enable is narrowed to resourceType: 'Document' when nativeSubresourceGuard is active.
    await rpc(ws, {
      id: 3,
      sessionId,
      method: 'Fetch.enable',
      params: { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
    });
    expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.enable', {
      handleAuthRequests: true,
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
    });

    // 3. Network.enable receives bounded memory buffer caps.
    await rpc(ws, { id: 4, sessionId, method: 'Network.enable', params: {} });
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

    // 5. Closing session disables Fetch and detaches webContents.debugger cleanly.
    ws.close();
    await bridge.closeSession('sess-1');
    expect(dbg.sendCommand).toHaveBeenCalledWith('Fetch.disable', expect.anything());
    expect(dbg.detach).toHaveBeenCalledOnce();
    expect(dbg.isAttached()).toBe(false);
  });
});
