// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetAuthBarrierForTests, apiFetch } from '@/lib/fetch';
import { useGatewayStore } from '@/stores/gateway-store';

function makeResponse(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiFetch authBarrier', () => {
  beforeEach(() => {
    __resetAuthBarrierForTests();
    useGatewayStore.setState({ conversationId: 'good-token', tokenExpired: false, tokenDialogOpen: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __resetAuthBarrierForTests();
  });

  it('engages on first 401 and gates subsequent requests until token-saved fires', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeResponse(401, { error: 'Unauthorized', code: 'invalid_token' }))
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await apiFetch('/api/anything');
    expect(first.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second call should park on the barrier — fetch must not be invoked yet.
    const secondPromise = apiFetch('/api/anything');
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Releasing the barrier — same path the store uses on setBrowserSession.
    useGatewayStore.setState({ conversationId: 'fresh-token' });
    window.dispatchEvent(new CustomEvent('gateway-authenticated', { detail: { token: 'fresh-token' } }));

    const second = await secondPromise;
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second request must have gone out with the fresh token, not the stale one.
    const headers = (fetchMock.mock.calls[1][1] as RequestInit).headers as Headers;
    expect(headers.get('authorization')).toBeNull();
    expect((fetchMock.mock.calls[1][1] as RequestInit).credentials).toBe('same-origin');
  });

  it('coalesces concurrent 401s into a single barrier without firing dialog state changes per response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(401, { error: 'Unauthorized', code: 'invalid_token' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onUnauthSpy = vi.spyOn(useGatewayStore.getState(), 'onUnauthorized');

    // Five SWR-style parallel requests. All race past the un-engaged barrier
    // and hit the wire; subsequent calls after the latch will await it.
    const results = await Promise.all([
      apiFetch('/api/a'),
      apiFetch('/api/b'),
      apiFetch('/api/c'),
      apiFetch('/api/d'),
      apiFetch('/api/e'),
    ]);

    expect(results.every((r) => r.status === 401)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // A sixth request issued AFTER the barrier engaged must be parked.
    const blocked = apiFetch('/api/f');
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(5);

    onUnauthSpy.mockRestore();

    // Cleanup so the parked request doesn't leak into the next test.
    useGatewayStore.setState({ conversationId: 'fresh-token' });
    window.dispatchEvent(new CustomEvent('gateway-authenticated', { detail: { token: 'fresh-token' } }));
    fetchMock.mockResolvedValueOnce(makeResponse(200, { ok: true }));
    await blocked;
  });

  it('does not set JSON Content-Type for FormData bodies', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const form = new FormData();
    form.append('file', new Blob(['x'], { type: 'image/png' }), 'x.png');
    await apiFetch('/api/upload', { method: 'POST', body: form });

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get('Content-Type')).toBeNull();
  });

  it.each([
    ['hosted_share_auth_required', { ok: false, error: { code: 'hosted_share_auth_required', message: 'Connect XOPC Hosted Share before publishing' } }],
    ['SHARE_AUTH_REQUIRED', { error: 'Connect XOPC Hosted Share before publishing', code: 'SHARE_AUTH_REQUIRED' }],
    ['INVALID_ENDPOINT', { ok: false, error: { code: 'INVALID_ENDPOINT', message: 'Endpoint connection is not active' } }],
  ])('does not clear gateway session or engage authBarrier on non-gateway 401 (%s)', async (_label, body) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeResponse(401, body))
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const onUnauthSpy = vi.spyOn(useGatewayStore.getState(), 'onUnauthorized');

    const first = await apiFetch('/api/hosted-publications/capabilities');
    expect(first.status).toBe(401);
    // Caller can still read the response body after apiFetch inspects a clone.
    expect(await first.json()).toEqual(body);
    expect(onUnauthSpy).not.toHaveBeenCalled();
    expect(useGatewayStore.getState().conversationId).toBe('good-token');

    // Subsequent requests must not be blocked by authBarrier.
    const second = await apiFetch('/api/shares');
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    onUnauthSpy.mockRestore();
  });

  it('treats non-JSON 401 responses as gateway auth failures', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response('<html>Unauthorized</html>', {
        status: 401,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onUnauthSpy = vi.spyOn(useGatewayStore.getState(), 'onUnauthorized');

    const res = await apiFetch('/api/anything');
    expect(res.status).toBe(401);
    expect(onUnauthSpy).toHaveBeenCalledTimes(1);
    expect(useGatewayStore.getState().conversationId).toBeUndefined();

    onUnauthSpy.mockRestore();
  });
});
