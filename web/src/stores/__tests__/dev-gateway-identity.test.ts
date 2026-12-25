// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  checkExpectedDevGatewayIdentity,
  extractGatewayIdFromSession,
  useGatewayStore,
  verifyDevGatewayIdentityChallenge,
} from '../gateway-store';

describe('dev Gateway identity guard in gateway-store', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useGatewayStore.setState({
      conversationId: undefined,
      realtimeCursors: undefined,
      gatewayIdentityError: null,
      tokenExpired: false,
      tokenDialogOpen: false,
    });
  });

  it('extracts gatewayId from browser-session conversationId', () => {
    expect(extractGatewayIdFromSession('gw-dev-123:owner')).toBe('gw-dev-123');
    expect(extractGatewayIdFromSession('gw-dev-123:browser:abc')).toBe('gw-dev-123');
    expect(extractGatewayIdFromSession(undefined)).toBeUndefined();
  });

  it('rejects browser sessions from a mismatched Gateway when expected dev ID is configured', () => {
    vi.stubGlobal('__XOPC_DEV_EXPECTED_GATEWAY_ID__', 'gw-dev-expected');

    expect(checkExpectedDevGatewayIdentity('gw-dev-expected')).toBeNull();
    expect(checkExpectedDevGatewayIdentity('gw-prod-wrong')).toContain('gw-prod-wrong');

    useGatewayStore.getState().setBrowserSession('gw-prod-wrong:owner');
    expect(useGatewayStore.getState().conversationId).toBeUndefined();
    expect(useGatewayStore.getState().gatewayIdentityError).toContain('gw-dev-expected');

    useGatewayStore.getState().setBrowserSession('gw-dev-expected:owner');
    expect(useGatewayStore.getState().conversationId).toBe('gw-dev-expected:owner');
    expect(useGatewayStore.getState().gatewayIdentityError).toBeNull();
  });

  it('treats 5xx/unreachable challenge as offline rather than identity mismatch, and rejects wrong gatewayId', async () => {
    vi.stubGlobal('__XOPC_DEV_EXPECTED_GATEWAY_ID__', 'gw-dev-expected');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })));
    await expect(verifyDevGatewayIdentityChallenge()).resolves.toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { nonce: string };
        const signedPayload = btoa(
          JSON.stringify({
            purpose: 'gateway-route-v1',
            nonce: req.nonce,
            gatewayId: 'gw-prod-wrong',
            expiresAt: Date.now() + 30_000,
          }),
        )
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, '');
        return new Response(JSON.stringify({ signedPayload, signature: 'sig' }), { status: 200 });
      }),
    );
    await expect(verifyDevGatewayIdentityChallenge()).resolves.toContain('gw-prod-wrong');
  });
});
