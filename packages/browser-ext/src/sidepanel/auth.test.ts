import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatBrowserPairingInvitation } from '@xopcai/gateway-contract';

import {
  autoConnectLocalGateway,
  cancelPendingBrowserPairing,
  gatewayFetch,
  pairGateway,
  parseBrowserPairingInvitation,
  readPendingBrowserPairing,
  readProfile,
} from './auth';

let deviceKeys: CryptoKeyPair;
beforeEach(async () => {
  deviceKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  vi.stubGlobal('indexedDB', { open: () => {
    const opening: Record<string, unknown> = {};
    queueMicrotask(() => {
      opening.result = { close() {}, transaction: () => ({ objectStore: () => ({ get: () => {
        const reading: Record<string, unknown> = {};
        queueMicrotask(() => { reading.result = deviceKeys; (reading.onsuccess as () => void)(); });
        return reading;
      } }) }) };
      (opening.onsuccess as () => void)();
    });
    return opening;
  } });
});
afterEach(() => vi.unstubAllGlobals());

function invitation(overrides: Record<string, unknown> = {}): string {
  const payload = {
    version: 3,
    targetKind: 'browser',
    pairingToken: `xopc_pair_00000000-0000-4000-8000-000000000000_${'a'.repeat(43)}`,
    gatewayId: '00000000-0000-4000-8000-000000000000',
    gatewayName: 'Workstation',
    gatewayPublicKey: 'b'.repeat(43),
    routes: [{ id: 'secure-link', kind: 'custom-https', url: 'https://gateway.example.com' }],
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
  const encoded = btoa(JSON.stringify(payload))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return formatBrowserPairingInvitation(encoded);
}

describe('parseBrowserPairingInvitation', () => {
  it('accepts a current browser invitation copied from xopc', () => {
    expect(parseBrowserPairingInvitation(invitation())).toMatchObject({
      version: 3,
      targetKind: 'browser',
      gatewayId: '00000000-0000-4000-8000-000000000000',
    });
  });

  it('rejects navigable links', () => {
    expect(() => parseBrowserPairingInvitation('https://link.xopc.ai/connect#p=payload'))
      .toThrow('Browser pairing invitation is invalid');
  });

  it('rejects invitations created for phones', () => {
    expect(() => parseBrowserPairingInvitation(invitation({ targetKind: 'mobile' })))
      .toThrow('Pairing invitation version is not supported');
  });
});

describe('background local auto-connect', () => {
  it('respects an explicit opt-out without contacting the native host', async () => {
    const sendNativeMessage = vi.fn();
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn().mockResolvedValue({ 'xopc.browser.auto-connect': false }) } },
      runtime: { sendNativeMessage },
    });
    expect(await autoConnectLocalGateway()).toBeUndefined();
    expect(sendNativeMessage).not.toHaveBeenCalled();
  });

  it('tries native discovery without a side panel and tolerates an offline Gateway', async () => {
    const sendNativeMessage = vi.fn().mockResolvedValue({ ok: false, error: 'Gateway offline' });
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn().mockResolvedValue({}) } },
      runtime: { id: 'extension', sendNativeMessage },
    });
    expect(await autoConnectLocalGateway()).toBeUndefined();
    expect(sendNativeMessage).toHaveBeenCalledWith('ai.xopc.browser', expect.objectContaining({ type: 'bootstrap', extensionId: 'extension' }));
  });

  it('preserves a pending remote invitation for the side panel', async () => {
    const sendNativeMessage = vi.fn();
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn().mockResolvedValue({ 'xopc.browser.pairing': { invitation: invitation() } }) } },
      runtime: { sendNativeMessage },
    });
    expect(await autoConnectLocalGateway()).toBeUndefined();
    expect(sendNativeMessage).not.toHaveBeenCalled();
  });
});

describe('browser pairing recovery', () => {
  it('clears a completed pairing journal when the durable profile exists', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn().mockResolvedValue({
        'xopc.browser.profile': {
          gatewayId: 'gateway-1', gatewayName: 'Workstation', gatewayUrl: 'https://gateway.example.com',
          gatewayPublicKey: 'key', deviceId: 'device-1', refreshToken: 'refresh', accessToken: 'access',
          accessTokenExpiresAt: Date.now() + 60_000,
        },
        'xopc.browser.pairing': {
          requestId: 'request-1',
          payload: { gatewayId: 'gateway-1' },
          completed: { deviceId: 'device-1', gatewayName: 'Workstation' },
        },
      }),
      remove,
    } } });

    expect((await readProfile())?.deviceId).toBe('device-1');
    expect(remove).toHaveBeenCalledWith('xopc.browser.pairing');
  });

  it('keeps an in-progress pairing journal when an older profile still exists', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn().mockResolvedValue({
        'xopc.browser.profile': {
          gatewayId: 'gateway-1', gatewayName: 'Workstation', gatewayUrl: 'https://gateway.example.com',
          gatewayPublicKey: 'key', deviceId: 'device-1', refreshToken: 'refresh', accessToken: 'access',
          accessTokenExpiresAt: Date.now() + 60_000,
        },
        'xopc.browser.pairing': {
          requestId: 'request-2',
          payload: { gatewayId: 'gateway-1' },
        },
      }),
      remove,
    } } });

    expect((await readProfile())?.deviceId).toBe('device-1');
    expect(remove).not.toHaveBeenCalled();
  });

  it('clears an expired pending pairing journal when reading pending state', async () => {
    const expired = invitation({ expiresAt: Date.now() - 1_000 });
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn().mockResolvedValue({
        'xopc.browser.pairing': {
          invitation: expired,
          payload: parseBrowserPairingInvitation(expired, true),
          requestId: 'req-expired',
        },
      }),
      remove,
    } } });

    expect(await readPendingBrowserPairing()).toBeUndefined();
    expect(remove).toHaveBeenCalledWith('xopc.browser.pairing');
  });

  it('always clears a stuck pending pairing journal on cancel even when the old gateway is unreachable', async () => {
    const stuck = invitation({ routes: [{ id: 'local', kind: 'local-browser', url: 'http://127.0.0.1:18790' }] });
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn().mockResolvedValue({
        'xopc.browser.pairing': {
          invitation: stuck,
          payload: parseBrowserPairingInvitation(stuck, true),
          requestId: 'req-stuck',
        },
      }),
      remove,
    } } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(cancelPendingBrowserPairing()).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith('xopc.browser.pairing');
  });

  it('replaces a stale local-browser journal on retry instead of throwing PAIRING_ALREADY_PENDING', async () => {
    const oldLocal = invitation({
      pairingToken: `xopc_pair_00000000-0000-4000-8000-000000000000_${'1'.repeat(43)}`,
      routes: [{ id: 'local', kind: 'local-browser', url: 'http://127.0.0.1:18790' }],
    });
    const nextLocal = invitation({
      pairingToken: `xopc_pair_00000000-0000-4000-8000-000000000000_${'2'.repeat(43)}`,
      routes: [{ id: 'local', kind: 'local-browser', url: 'http://127.0.0.1:18790' }],
    });
    const store: Record<string, unknown> = {
      'xopc.browser.pairing': {
        invitation: oldLocal,
        payload: parseBrowserPairingInvitation(oldLocal, true),
        requestId: 'req-old',
        idempotencyKey: 'idem-old',
        initialRefreshToken: 'xopc_rt_old',
      },
    };
    const remove = vi.fn(async (key: string) => { delete store[key]; });
    const set = vi.fn(async (update: Record<string, unknown>) => Object.assign(store, update));
    vi.stubGlobal('chrome', {
      runtime: { id: 'gopbfhaojnnhiheiikblejnpgmfmkmgd' },
      storage: { local: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.map(k => [k, store[k]]));
        }),
        set,
        remove,
      } },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'PAIRING_TOKEN_INVALID' } }), { status: 400 })));

    await expect(pairGateway(nextLocal, () => undefined)).rejects.toThrow('PAIRING_TOKEN_INVALID');
    expect(remove).toHaveBeenCalledWith('xopc.browser.pairing');
    expect(store['xopc.browser.pairing']).toBeUndefined();
  });

  it('still rejects replacing an active non-expired remote pairing journal', async () => {
    const activeRemote = invitation({
      pairingToken: `xopc_pair_00000000-0000-4000-8000-000000000000_${'3'.repeat(43)}`,
      routes: [{ id: 'remote', kind: 'custom-https', url: 'https://gateway.example.com' }],
    });
    const otherInvite = invitation({
      pairingToken: `xopc_pair_00000000-0000-4000-8000-000000000000_${'4'.repeat(43)}`,
      routes: [{ id: 'local', kind: 'local-browser', url: 'http://127.0.0.1:18790' }],
    });
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(true) },
      storage: { local: {
        get: vi.fn().mockResolvedValue({
          'xopc.browser.pairing': {
            invitation: activeRemote,
            payload: parseBrowserPairingInvitation(activeRemote, true),
            requestId: 'req-remote',
          },
        }),
      } },
    });

    await expect(pairGateway(otherInvite, () => undefined)).rejects.toThrow('PAIRING_ALREADY_PENDING');
  });
});

describe('browser access recovery', () => {
  it.each(['gatewayId', 'deviceId', 'gatewayPublicKey'] as const)('never retries an old request after %s changes', async (field) => {
    const original = {
      gatewayId: 'gateway-1', gatewayName: 'Workstation', gatewayUrl: 'https://gateway.example.com',
      gatewayPublicKey: 'key', deviceId: 'device-1', refreshToken: 'refresh', accessToken: 'access',
      accessTokenExpiresAt: Date.now() + 120_000,
    };
    let current = original;
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn(async () => ({ 'xopc.browser.profile': current })),
    } } });
    const fetch = vi.fn(async () => {
      current = { ...original, [field]: 'changed', accessToken: 'new-access' };
      return new Response('', { status: 401 });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(gatewayFetch('/api/sessions/session/inputs', { method: 'POST', body: 'private input' }))
      .rejects.toThrow('Gateway identity changed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a captured identity before sending to a different profile', async () => {
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn(async () => ({ 'xopc.browser.profile': {
        gatewayId: 'new', gatewayUrl: 'https://new.example.com', deviceId: 'device', gatewayPublicKey: 'key',
        refreshToken: 'refresh', accessToken: 'access', accessTokenExpiresAt: Date.now() + 120_000,
      } })),
    } } });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(gatewayFetch('/api/status', {}, { gatewayId: 'old', deviceId: 'device', gatewayPublicKey: 'key' }))
      .rejects.toThrow('Gateway identity changed');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses a concurrently refreshed profile after a 401 without restoring the stale refresh token', async () => {
    const oldProfile = {
      gatewayId: 'gateway-1', gatewayName: 'Workstation', gatewayUrl: 'https://gateway.example.com',
      gatewayPublicKey: 'key', deviceId: 'device-1', refreshToken: 'refresh-old', accessToken: 'access-old',
      accessTokenExpiresAt: Date.now() + 60_000,
    };
    const newProfile = {
      ...oldProfile,
      refreshToken: 'refresh-new',
      accessToken: 'access-new',
      accessTokenExpiresAt: Date.now() + 120_000,
    };
    const values: Record<string, unknown> = { 'xopc.browser.profile': oldProfile };
    const set = vi.fn(async (update: Record<string, unknown>) => Object.assign(values, update));
    const remove = vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key];
    });
    vi.stubGlobal('chrome', { storage: { local: {
      get: vi.fn(async (keys: string | string[]) => {
        const requested = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(requested.map(key => [key, values[key]]));
      }),
      set,
      remove,
    } } });
    const authorizations: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get('Authorization') ?? '';
      authorizations.push(authorization);
      if (authorization === 'Bearer access-old') {
        values['xopc.browser.profile'] = newProfile;
        return new Response('', { status: 401 });
      }
      return new Response('{}', { status: 200 });
    }));

    await expect(gatewayFetch('/api/status')).resolves.toMatchObject({ status: 200 });
    expect(authorizations).toEqual(['Bearer access-old', 'Bearer access-new']);
    expect(values['xopc.browser.profile']).toEqual(newProfile);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});
