// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Transport } from './transport.js';

describe('Transport timeouts and native bridge events', () => {
  const posted: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    posted.length = 0;
    (window as unknown as { __XOPC_NATIVE_BRIDGE__?: { postMessage: (p: string) => void } }).__XOPC_NATIVE_BRIDGE__ = {
      postMessage(payload: string) {
        posted.push(payload);
      },
    };
  });

  afterEach(() => {
    delete (window as unknown as { __XOPC_NATIVE_BRIDGE__?: unknown }).__XOPC_NATIVE_BRIDGE__;
    vi.useRealTimers();
  });

  function dispatchInit(extensionId = 'demo-space') {
    window.dispatchEvent(new CustomEvent('xopc-native-host-message', {
      detail: {
        source: 'xopc-host',
        type: 'init',
        extensionId,
        permissions: ['theme', 'storage'],
        locale: 'zh',
        theme: { mode: 'light', tokens: {} },
      },
    }));
  }

  it('uses interactionTimeout for interactive picker, approval, and share methods', async () => {
    const transport = new Transport();
    dispatchInit();
    await transport.ready;

    const pickPromise = transport.request('media.pickImage', { source: 'library' });
    const approvalPromise = transport.request('automation.reviewProposal', { proposalId: 'p1' });
    const permPromise = transport.request('ui.reviewPermissions');
    const sharePromise = transport.request('ui.share', { text: 'hello' });
    const normalPromise = transport.request('records.list', { collection: 'logs' });

    // Attach catch handlers before advancing timers so Vitest never sees an unhandled rejection.
    const normalResult = normalPromise.catch((err: Error) => err.message);

    // At 10s, normal request times out, while interactive requests remain pending.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await normalResult).toContain("Request 'records.list' timed out after 10000ms");

    // Resolve interactive requests well after the 10s default timeout (e.g. 60s).
    await vi.advanceTimersByTimeAsync(50_000);
    const reqs = posted
      .map((raw) => JSON.parse(raw) as { type: string; requestId?: string; method?: string })
      .filter((msg) => msg.type === 'request');
    for (const req of reqs) {
      if (req.method === 'records.list' || !req.requestId) continue;
      window.dispatchEvent(new CustomEvent('xopc-native-host-message', {
        detail: {
          source: 'xopc-host',
          type: 'response',
          requestId: req.requestId,
          result: { ok: true, method: req.method },
        },
      }));
    }

    await expect(pickPromise).resolves.toEqual({ ok: true, method: 'media.pickImage' });
    await expect(approvalPromise).resolves.toEqual({ ok: true, method: 'automation.reviewProposal' });
    await expect(permPromise).resolves.toEqual({ ok: true, method: 'ui.reviewPermissions' });
    await expect(sharePromise).resolves.toEqual({ ok: true, method: 'ui.share' });

    transport.dispose();
  });

  it('forwards permissions.changed host events to subscribers', async () => {
    const transport = new Transport();
    dispatchInit();
    await transport.ready;

    const handler = vi.fn();
    transport.on('permissions.changed', handler);

    window.dispatchEvent(new CustomEvent('xopc-native-host-message', {
      detail: {
        source: 'xopc-host',
        type: 'event',
        event: 'permissions.changed',
        data: { permissions: ['theme', 'storage', 'records.read'] },
      },
    }));

    expect(handler).toHaveBeenCalledWith({ permissions: ['theme', 'storage', 'records.read'] });
    transport.dispose();
  });
});
