// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';

import { verifyGatewayCredential } from './gateway-credential-verification';

describe('verifyGatewayCredential', () => {
  beforeEach(() => {
    useGatewayStore.setState({ credentialModeKnown: true, tunnelBrowser: false });
  });

  afterEach(() => {
    useGatewayStore.setState(useGatewayStore.getInitialState());
    vi.unstubAllGlobals();
  });

  it('rejects an invalid token before it is persisted', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(verifyGatewayCredential('invalid-token')).resolves.toEqual({ status: 'rejected' });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/browser-session$/),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer invalid-token',
          'X-Xopc-Client-Kind': 'web',
        }),
      }),
    );
  });

  it('distinguishes an unreachable gateway from a rejected token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(verifyGatewayCredential('candidate-token')).resolves.toEqual({ status: 'unreachable' });
  });
});
