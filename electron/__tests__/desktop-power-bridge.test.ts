import { describe, expect, it, vi } from 'vitest';

import {
  DesktopPowerBridge,
  type DesktopPowerReportPayload,
} from '../power/desktop-power-bridge.js';

function makeReport(overrides?: Partial<DesktopPowerReportPayload>): DesktopPowerReportPayload {
  return {
    platform: 'darwin',
    keepAwakeEnabled: false,
    keepAwakePreferred: false,
    lidAwake: {
      supported: true,
      preferred: false,
      active: false,
      onBattery: false,
      helperInstalled: true,
      reason: 'inactive',
    },
    ...overrides,
  };
}

describe('DesktopPowerBridge (Electron)', () => {
  it('ignores non-local Gateway targets so remote Gateways cannot toggle local power', async () => {
    const fetchMock = vi.fn();
    const bridge = new DesktopPowerBridge({
      getReport: () => makeReport(),
      applyPatch: vi.fn(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    bridge.attach({ origin: 'https://remote.example.com', token: 'secret', scope: 'https://remote.example.com' });
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).not.toHaveBeenCalled();
    await bridge.detach();
  });

  it('publishes local power state, executes Gateway power commands, posts results, and notifies disconnect', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    let pollCount = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });

      if (url.includes('/api/desktop/power-commands/next')) {
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              command: { requestId: 'req-42', patch: { keepAwakeWhenLidClosedPreferred: true } },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const applyPatch = vi.fn(async () => ({
      ok: true,
      snapshot: makeReport({
        lidAwake: {
          supported: true,
          preferred: true,
          active: true,
          onBattery: false,
          helperInstalled: true,
          reason: 'active',
        },
      }),
    }));

    const bridge = new DesktopPowerBridge({
      getReport: () => makeReport(),
      applyPatch,
      fetchImpl: fetchMock as unknown as typeof fetch,
      pollTimeoutMs: 500,
      retryDelayMs: 20,
    });

    bridge.attach({ origin: 'http://127.0.0.1:18790', token: 'tok', scope: 'local' });
    await new Promise((r) => setTimeout(r, 40));

    expect(applyPatch).toHaveBeenCalledWith({ keepAwakeWhenLidClosedPreferred: true });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/desktop/power-state'))).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.method === 'POST'
          && c.url.endsWith('/api/desktop/power-commands/req-42/result')
          && (c.body as { ok?: boolean })?.ok === true,
      ),
    ).toBe(true);

    await bridge.detach({ notifyDisconnect: true });
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/api/desktop/power-state'))).toBe(true);
  });

  it('re-publishes power state automatically after Gateway restarts or initial publish fails', async () => {
    let statePostCount = 0;
    let pollCount = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (method === 'POST' && url.endsWith('/api/desktop/power-state')) {
        statePostCount += 1;
        if (statePostCount === 1) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (url.includes('/api/desktop/power-commands/next')) {
        pollCount += 1;
        if (pollCount === 1) {
          throw new Error('ECONNREFUSED');
        }
        if (pollCount === 2) {
          return new Response(JSON.stringify({ ok: true, command: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const bridge = new DesktopPowerBridge({
      getReport: () => makeReport(),
      applyPatch: vi.fn(async () => ({ ok: true, snapshot: makeReport() })),
      fetchImpl: fetchMock as unknown as typeof fetch,
      pollTimeoutMs: 500,
      retryDelayMs: 15,
    });

    bridge.attach({ origin: 'http://127.0.0.1:18790', token: 'tok', scope: 'local' });
    await new Promise((r) => setTimeout(r, 70));
    await bridge.detach({ notifyDisconnect: false });

    expect(statePostCount).toBeGreaterThanOrEqual(2);
  });
});
