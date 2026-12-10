import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  destroy: vi.fn(),
  ownsProxyOrigin: vi.fn(() => false),
}));

vi.mock('@kit.NetworkKit', () => ({
  http: {
    createHttp: () => ({ request: mocks.request, destroy: mocks.destroy }),
    RequestMethod: { GET: 'GET' },
    HttpDataType: { STRING: 'string' },
  },
}));
vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({
  signedHttpRequest: (connection: { request: typeof mocks.request }, url: string, options: unknown) =>
    connection.request(url, options),
}));
vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({
  xopcLinkTransport: { ownsProxyOrigin: mocks.ownsProxyOrigin },
}));

import { XopcTransport } from '../entry/src/main/ets/service/transport.ets';

describe('XopcTransport response bounds and error mapping', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('uses a 16 MB maxLimit for JSON API responses', async () => {
    mocks.request.mockResolvedValueOnce({ responseCode: 200, result: '{"ok":true}' });
    await expect(new XopcTransport().request('https://gateway.test', '/api/sessions/c/history?view=compact&limit=20'))
      .resolves.toBe('{"ok":true}');
    expect(mocks.request).toHaveBeenCalledWith(
      'https://gateway.test/api/sessions/c/history?view=compact&limit=20',
      expect.objectContaining({ maxLimit: 16 * 1024 * 1024 }),
    );
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('maps HarmonyOS maxLimit overflow error 2300023 to RESPONSE_TOO_LARGE', async () => {
    const overflow = Object.assign(new Error('Failed writing received data to disk/application'), { code: 2300023 });
    mocks.request.mockRejectedValueOnce(overflow);
    await expect(new XopcTransport().request('https://gateway.test', '/api/sessions/c/history?view=compact&limit=20'))
      .rejects.toThrow('RESPONSE_TOO_LARGE');
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });
});
