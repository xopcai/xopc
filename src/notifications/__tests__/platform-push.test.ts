import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  __resetCloudCellModelAuthForTests,
  ingestCloudCellModelToken,
} from '../../gateway/cloud-cell-model-auth.js';
import { getProviderAuthService } from '../../providers/provider-auth-service.js';
import {
  registerPlatformPushDevice,
  sendPlatformPush,
} from '../platform-push.js';

function makeUnsignedJwt(expSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', scope: 'push:manage', exp: expSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('platform-push in Cloud Cell mode', () => {
  const prevCloudCell = process.env.XOPC_CLOUD_CELL;

  afterEach(() => {
    __resetCloudCellModelAuthForTests();
    getProviderAuthService().invalidate();
    vi.restoreAllMocks();
    if (prevCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = prevCloudCell;
  });

  it('registers iOS APNs devices and sends push deliveries using the edge-injected Cloud Cell model token', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const token = makeUnsignedJwt(Math.floor(Date.now() / 1_000) + 3600);
    expect(ingestCloudCellModelToken(token, 'https://router.xopc.ai/v1')).toBe(true);

    const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization'), body });
      if (url.endsWith('/push/endpoints')) {
        return new Response(JSON.stringify({ endpointId: '11111111-1111-4111-8111-111111111111' }), { status: 200 });
      }
      return new Response(null, { status: 202 });
    });

    vi.stubGlobal('fetch', mockFetch);

    const ref = await registerPlatformPushDevice(
      'gw-cloud-1',
      'cloud-ios-abc123',
      'aabbccdd',
      'ios',
      'production',
    );
    expect(ref).toBe('platform-push:11111111-1111-4111-8111-111111111111');

    const receipt = await sendPlatformPush(
      {
        endpointId: '11111111-1111-4111-8111-111111111111',
        eventId: 'evt-morning-brief-1',
        locale: 'zh',
        target: { kind: 'chat', conversationId: 'conv-1' },
        expiresAt: Date.now() + 60_000,
      },
      mockFetch as unknown as typeof fetch,
    );
    expect(receipt).toBe('platform:evt-morning-brief-1');

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: 'https://router.xopc.ai/v1/push/endpoints',
      method: 'PUT',
      auth: `Bearer ${token}`,
      body: {
        gatewayId: 'gw-cloud-1',
        deviceId: 'cloud-ios-abc123',
        platform: 'ios',
        pushToken: 'aabbccdd',
        environment: 'production',
      },
    });
    expect(calls[1]).toMatchObject({
      url: 'https://router.xopc.ai/v1/push/deliveries',
      method: 'POST',
      auth: `Bearer ${token}`,
    });
  });
});
