// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchHostedPublications, fetchHostedShareAuthStatus } from '@/features/shares/shares-api';
import { __resetAuthBarrierForTests } from '@/lib/fetch';
import { useGatewayStore } from '@/stores/gateway-store';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('hosted share API auth handling', () => {
  beforeEach(() => {
    __resetAuthBarrierForTests();
    useGatewayStore.setState({ conversationId: 'active-gateway-session', tokenExpired: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __resetAuthBarrierForTests();
  });

  it('skips capabilities probe when xopc-share OAuth is disconnected and static bearer is not configured', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        payload: { authStatus: 'disconnected', staticBearerConfigured: false },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchHostedShareAuthStatus()).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useGatewayStore.getState().conversationId).toBe('active-gateway-session');
  });

  it('keeps gateway session intact when capabilities probe returns 401 hosted_share_auth_required', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          ok: true,
          payload: { authStatus: 'disconnected' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, {
          ok: false,
          error: {
            code: 'hosted_share_auth_required',
            message: 'Connect XOPC Hosted Share before publishing',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchHostedShareAuthStatus()).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useGatewayStore.getState().conversationId).toBe('active-gateway-session');
  });

  it('degrades to disconnected when remote hosted publications reject an expired token with 401', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          ok: true,
          payload: { authStatus: 'connected', staticBearerConfigured: false },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, {
          ok: false,
          error: {
            code: 'hosted_share_auth_required',
            message: 'Connect XOPC Hosted Share before publishing',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, {
          ok: false,
          error: {
            code: 'hosted_share_auth_required',
            message: 'Connect XOPC Hosted Share before publishing',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchHostedPublications()).resolves.toEqual({
      connected: false,
      publishingAllowed: false,
      publications: [],
    });
    expect(useGatewayStore.getState().conversationId).toBe('active-gateway-session');
  });
});
