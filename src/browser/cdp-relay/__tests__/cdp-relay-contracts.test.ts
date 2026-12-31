import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  DESKTOP_MANAGED_BROWSER_TOOL,
} from '@xopcai/browser-control-contract/embedded';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/index.js';
import { ExtensionCdpBackend } from '../extension-cdp-backend.js';
import { launchUnifiedPlaywrightSession } from '../session-launcher.js';
import { VirtualCdpServer, type CdpRelayEvent, type CdpTabBackend } from '../virtual-cdp-server.js';

describe('ExtensionCdpBackend concurrency throttling', () => {
  it('caps concurrent commands to 3 while poll_events runs so browser.control maxConcurrency (4) is never exceeded', async () => {
    let activeTotal = 0;
    let peakTotal = 0;
    let activeCommands = 0;
    let peakCommands = 0;
    const seenToolCallIds = new Set<string>();

    const endpointTools = {
      registry: {
        getTool: (_ep: string, name: string) =>
          name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME
            ? { descriptor: BROWSER_CONTROL_ENDPOINT_DESCRIPTOR, revision: 'rev-1' }
            : undefined,
      },
      invocations: {
        invoke: vi.fn(async (req: { toolCallId: string; arguments: { input: { op: string; method?: string } }; signal?: AbortSignal }) => {
          seenToolCallIds.add(req.toolCallId);
          activeTotal += 1;
          peakTotal = Math.max(peakTotal, activeTotal);
          const isPoll = req.arguments.input.op === 'poll_events';
          if (!isPoll) {
            activeCommands += 1;
            peakCommands = Math.max(peakCommands, activeCommands);
          }
          if (activeTotal > BROWSER_CONTROL_ENDPOINT_DESCRIPTOR.maxConcurrency) {
            throw new Error('TOOL_BUSY: Endpoint tool has reached its invocation limit');
          }
          try {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, isPoll ? 30 : 15);
              req.signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                resolve();
              }, { once: true });
            });
            return {
              content: [{
                type: 'json',
                value: {
                  ok: true,
                  receipt: {
                    action: 'cdp_relay',
                    risk: 'read',
                    durationMs: 0,
                    verified: true,
                    data: isPoll ? { events: [] } : { result: { echoed: req.arguments.input.method }, events: [] },
                  },
                },
              }],
            };
          } finally {
            activeTotal -= 1;
            if (!isPoll) activeCommands -= 1;
          }
        }),
      },
    } as unknown as EndpointToolRuntime;

    const backend = new ExtensionCdpBackend(endpointTools, 'ep-chrome-1', 'conv-1');
    const unsub = backend.onEvent(() => {});
    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, idx) => backend.sendCommand('101', `Test.cmd${idx}`, {})),
      );
      expect(results).toHaveLength(10);
      expect(results[9]).toEqual({ echoed: 'Test.cmd9' });
      expect(peakCommands).toBeLessThanOrEqual(3);
      expect(peakTotal).toBeLessThanOrEqual(BROWSER_CONTROL_ENDPOINT_DESCRIPTOR.maxConcurrency);
      expect(seenToolCallIds.size).toBeGreaterThanOrEqual(10);
    } finally {
      unsub();
      await backend.dispose();
    }
  });
});

describe('VirtualCdpServer multi-session Target.attachToTarget & detach', () => {
  it('allocates distinct sessionIds for Target.attachToTarget, fans out events, and detaches cleanly', async () => {
    const listeners = new Set<(event: CdpRelayEvent) => void>();
    const backend: CdpTabBackend = {
      listTabs: async () => [{ tabId: 't1', title: 'Tab 1', url: 'https://example.com' }],
      createTab: async () => ({ tabId: 't2', title: '', url: 'about:blank' }),
      activateTab: async () => {},
      closeTab: async () => {},
      sendCommand: async (_tabId, method) => {
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: 'frame-t1' } } };
        }
        return { okMethod: method };
      },
      onEvent: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };

    const server = new VirtualCdpServer(backend);
    const wsUrl = await server.start();
    const ws = new WebSocket(wsUrl);
    const received: Array<Record<string, unknown>> = [];

    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.on('message', (raw) => {
        received.push(JSON.parse(String(raw)) as Record<string, unknown>);
      });

      const rpc = (id: number, method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
        new Promise<Record<string, unknown>>((resolve) => {
          const onMsg = (raw: unknown) => {
            const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
            if (parsed.id === id) {
              ws.off('message', onMsg);
              resolve(parsed);
            }
          };
          ws.on('message', onMsg);
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });

      await rpc(1, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const firstAttached = received.find((m) => m.method === 'Target.attachedToTarget');
      const primarySessionId = (firstAttached?.params as { sessionId?: string } | undefined)?.sessionId;
      expect(primarySessionId).toBeTruthy();

      const browserAttachRes = await rpc(2, 'Target.attachToBrowserTarget');
      const browserSessionId = (browserAttachRes.result as { sessionId?: string } | undefined)?.sessionId;
      expect(browserSessionId).toBeTruthy();

      const attachRes = await rpc(3, 'Target.attachToTarget', { targetId: 'frame-t1', flatten: true }, browserSessionId);
      const secondarySessionId = (attachRes.result as { sessionId?: string } | undefined)?.sessionId;
      expect(secondarySessionId).toBeTruthy();
      expect(secondarySessionId).not.toBe(primarySessionId);
      // Secondary attach must NOT emit Target.attachedToTarget (Playwright asserts unique page targets).
      expect(received.filter((m) => m.method === 'Target.attachedToTarget')).toHaveLength(1);

      // Events should fan out to both primary and secondary CDP sessions.
      received.length = 0;
      for (const listener of listeners) {
        listener({ tabId: 't1', method: 'Page.screencastFrame', params: { sessionId: 42 } });
      }
      await new Promise((r) => setTimeout(r, 30));
      const frameSessions = received
        .filter((m) => m.method === 'Page.screencastFrame')
        .map((m) => m.sessionId);
      expect(frameSessions).toEqual(expect.arrayContaining([primarySessionId, secondarySessionId]));

      // Detaching the secondary session should leave the primary session intact and NOT emit Target.detachedFromTarget.
      await rpc(4, 'Target.detachFromTarget', { sessionId: secondarySessionId }, browserSessionId);
      expect(received.filter((m) => m.method === 'Target.detachedFromTarget')).toHaveLength(0);
      received.length = 0;
      for (const listener of listeners) {
        listener({ tabId: 't1', method: 'Page.loadEventFired', params: {} });
      }
      await new Promise((r) => setTimeout(r, 30));
      const loadSessions = received
        .filter((m) => m.method === 'Page.loadEventFired')
        .map((m) => m.sessionId);
      expect(loadSessions).toEqual([primarySessionId]);

      const primaryCmd = await rpc(5, 'Runtime.evaluate', { expression: '1+1' }, primarySessionId);
      expect(primaryCmd.result).toEqual({ okMethod: 'Runtime.evaluate' });

      const detachedCmd = await rpc(6, 'Runtime.evaluate', { expression: '1+1' }, secondarySessionId);
      expect(detachedCmd.error).toBeTruthy();
    } finally {
      ws.close();
      await server.close();
    }
  });
});

describe('launchUnifiedPlaywrightSession Electron cleanup on startup failure', () => {
  it('calls closeSession when getCdpEndpoint fails after createSession succeeded', async () => {
    const ops: string[] = [];
    const endpointTools = {
      registry: {
        list: () => [{
          endpointId: 'ep-desktop-1',
          kind: 'desktop',
          tools: [{ descriptor: DESKTOP_MANAGED_BROWSER_DESCRIPTOR, revision: 'rev-1' }],
        }],
        getTool: (_ep: string, name: string) =>
          name === DESKTOP_MANAGED_BROWSER_TOOL
            ? { descriptor: DESKTOP_MANAGED_BROWSER_DESCRIPTOR, revision: 'rev-1' }
            : undefined,
      },
      invocations: {
        invoke: vi.fn(async (req: { arguments: { op: string } }) => {
          const op = req.arguments.op;
          ops.push(op);
          if (op === 'createSession') {
            return { content: [{ type: 'json', value: { version: 1, ok: true, tabs: [] } }] };
          }
          if (op === 'getCdpEndpoint') {
            throw new Error('Simulated getCdpEndpoint failure');
          }
          if (op === 'closeSession') {
            return { content: [{ type: 'json', value: { version: 1, ok: true } }] };
          }
          throw new Error(`Unexpected op: ${op}`);
        }),
      },
    } as unknown as EndpointToolRuntime;

    await expect(
      launchUnifiedPlaywrightSession({
        sessionId: 'bs_cleanup_test',
        conversationId: 'conv-cleanup',
        config: BrowserConfigSchema.parse({ enabled: true, driver: { kind: 'electron' } }),
        endpointTools,
      }),
    ).rejects.toThrow('Simulated getCdpEndpoint failure');

    expect(ops).toEqual(['createSession', 'getCdpEndpoint', 'closeSession']);
  });
});

describe('VirtualCdpServer attachOnlyActiveTab scoping', () => {
  it('auto-attaches only the active tab on connect instead of every open Chrome tab, while still attaching newly created tabs', async () => {
    const attachedCommands: Array<{ tabId: string; method: string }> = [];
    const backend: CdpTabBackend = {
      listTabs: async () => [
        { tabId: 't1', title: 'Background 1', url: 'https://bg1.example.com', active: false },
        { tabId: 't2', title: 'Active 12306', url: 'https://kyfw.12306.cn', active: true },
        { tabId: 't3', title: 'Background 2', url: 'https://bg2.example.com', active: false },
      ],
      createTab: async (url) => ({ tabId: 't4', title: 'Created', url: url ?? 'about:blank', active: false }),
      activateTab: async () => {},
      closeTab: async () => {},
      sendCommand: async (tabId, method) => {
        attachedCommands.push({ tabId, method });
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: `frame-${tabId}` } } };
        }
        return {};
      },
      onEvent: () => () => {},
    };

    const server = new VirtualCdpServer(backend, undefined, { attachOnlyActiveTab: true });
    const wsUrl = await server.start();
    const ws = new WebSocket(wsUrl);
    const received: Array<Record<string, unknown>> = [];

    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.on('message', (raw) => {
        received.push(JSON.parse(String(raw)) as Record<string, unknown>);
      });
      const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
        new Promise<Record<string, unknown>>((resolve) => {
          const onMsg = (raw: unknown) => {
            const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
            if (parsed.id === id) {
              ws.off('message', onMsg);
              resolve(parsed);
            }
          };
          ws.on('message', onMsg);
          ws.send(JSON.stringify({ id, method, params }));
        });

      await rpc(1, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const attachedEvents = received.filter((m) => m.method === 'Target.attachedToTarget');
      expect(attachedEvents).toHaveLength(1);
      expect((attachedEvents[0]?.params as { targetInfo?: { targetId?: string; url?: string } })?.targetInfo).toMatchObject({
        targetId: 'frame-t2',
        url: 'https://kyfw.12306.cn',
      });
      expect(attachedCommands.map((c) => c.tabId)).toEqual(['t2']);

      const created = await rpc(2, 'Target.createTarget', { url: 'https://new.example.com' });
      expect((created.result as { targetId?: string })?.targetId).toBe('frame-t4');
      expect(received.filter((m) => m.method === 'Target.attachedToTarget')).toHaveLength(2);
    } finally {
      ws.close();
      await server.close();
    }
  });
});
