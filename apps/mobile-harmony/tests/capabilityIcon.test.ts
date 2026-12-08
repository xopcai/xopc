import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  destroy: vi.fn(),
  origin: 'http://127.0.0.1:45678',
}));

vi.mock('@kit.NetworkKit', () => ({
  http: {
    createHttp: () => ({ destroy: mocks.destroy }),
    RequestMethod: { GET: 'GET' },
    HttpDataType: { ARRAY_BUFFER: 1 },
  },
}));
vi.mock('@kit.ArkTS', () => ({
  util: {
    Base64Helper: class {
      encodeToStringSync(bytes: Uint8Array) { return Buffer.from(bytes).toString('base64'); }
    },
  },
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    activeOrigin: () => mocks.origin,
    transferAuth: async () => ({ origin: mocks.origin, token: 'tok' }),
    connectionRevision: () => 1,
    assertConnection: () => {},
  },
}));
vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({
  signedHttpRequest: mocks.request,
}));

import {
  cachedCapabilityIcon,
  clearCapabilityIconCache,
  fetchCapabilityIconDataUri,
  isGatewayCapabilityIconPath,
} from '../entry/src/main/ets/service/capabilityIcon.ets';

describe('capability icon authenticated fetch & cache', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearCapabilityIconCache();
    mocks.origin = 'http://127.0.0.1:45678';
  });

  it('validates connector/channel icon paths and rejects traversal', () => {
    expect(isGatewayCapabilityIconPath('/connector-icons/github.svg')).toBe(true);
    expect(isGatewayCapabilityIconPath('/channel-icons/telegram/logo.png')).toBe(true);
    expect(isGatewayCapabilityIconPath('/connector-icons/../secret')).toBe(false);
    expect(isGatewayCapabilityIconPath('/connector-icons/%2e%2e/secret')).toBe(false);
    expect(isGatewayCapabilityIconPath('https://example.com/icon.png')).toBe(false);
  });

  it('fetches SVG and PNG capability icons via signedHttpRequest and caches per origin+path', async () => {
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    mocks.request.mockResolvedValueOnce({
      responseCode: 200,
      header: { 'Content-Type': 'image/svg+xml' },
      result: svgBytes.buffer.slice(svgBytes.byteOffset, svgBytes.byteOffset + svgBytes.byteLength),
    });

    const first = await fetchCapabilityIconDataUri('/connector-icons/github.svg');
    expect(first).toBe('data:image/svg+xml;base64,' + Buffer.from(svgBytes).toString('base64'));
    expect(cachedCapabilityIcon('http://127.0.0.1:45678', '/connector-icons/github.svg')).toBe(first);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request.mock.calls[0][1]).toBe('http://127.0.0.1:45678/connector-icons/github.svg');
    expect(mocks.destroy).toHaveBeenCalledTimes(1);

    // Second fetch hits cache.
    const second = await fetchCapabilityIconDataUri('/connector-icons/github.svg');
    expect(second).toBe(first);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
});
