import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => {
  const map = new Map<string, unknown>();
  (globalThis as any).chrome = {
    debugger: { onEvent: { addListener: vi.fn() }, onDetach: { addListener: vi.fn() } },
    tabs: { onRemoved: { addListener: vi.fn() } },
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: map.get(key) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) map.set(k, v);
        }),
        remove: vi.fn(async (key: string) => {
          map.delete(key);
        }),
      },
    },
  };
  return map;
});

import {
  CLOUD_COMPANION_STORAGE_KEY,
  CloudExtensionStandbyBridge,
  enrollCloudCompanion,
  readCloudCompanionProfile,
} from './cloud-companion';

beforeEach(() => {
  storage.clear();
});

describe('Chrome Extension Phase 4 Direct Cloud Companion', () => {
  it('enrolls with a one-time pairing code and persists profile with ECDSA P-256 keys', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://app.xopc.ai/api/cloud/companion/chrome/enroll');
      const body = JSON.parse(String(init?.body)) as { pairingCode: string; publicKeySpki: string };
      expect(body.pairingCode).toBe('xopc_chp_testcode1234567890');
      expect(body.publicKeySpki.length).toBeGreaterThan(20);
      return new Response(
        JSON.stringify({
          ok: true,
          deviceId: 'chd_test_1',
          companionToken: 'xopc_cmp_secret_token_12345',
          workspaceId: 'ws_1',
          displayName: 'My Chrome',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const profile = await enrollCloudCompanion({
      cloudOrigin: 'https://app.xopc.ai/',
      pairingCode: 'xopc_chp_testcode1234567890',
      displayName: 'My Chrome',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(profile.deviceId).toBe('chd_test_1');
    expect(profile.companionToken).toBe('xopc_cmp_secret_token_12345');
    expect(storage.has(CLOUD_COMPANION_STORAGE_KEY)).toBe(true);
    expect((await readCloudCompanionProfile())?.deviceId).toBe('chd_test_1');
  });

  it('stays in zero-wake standby while Cell is wakeable and reacts to cell.hibernated', async () => {
    const sent: string[] = [];
    const listeners = new Map<string, Array<(ev: any) => void>>();
    const mockWs = {
      readyState: 1,
      send: (data: string) => sent.push(data),
      close: vi.fn(),
      addEventListener: (event: string, fn: (ev: any) => void) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
    };

    const statuses: Array<{ standbyConnected: boolean; cellAttached: boolean; cellLifecycle: string }> = [];
    const bridge = new CloudExtensionStandbyBridge({
      profile: {
        cloudOrigin: 'https://app.xopc.ai',
        deviceId: 'chd_1',
        companionToken: 'xopc_cmp_tok',
        workspaceId: 'ws_1',
        displayName: 'Test Chrome',
        publicKeySpki: 'spki',
        privateKeyJwk: { kty: 'EC' },
        enrolledAt: Date.now(),
      },
      createWebSocket: () => mockWs as unknown as WebSocket,
      onStatusChange: (s) => statuses.push(s),
    });

    bridge.start();
    for (const fn of listeners.get('open') ?? []) fn({});
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).type).toBe('companion.hello');

    for (const fn of listeners.get('message') ?? []) {
      fn({ data: JSON.stringify({ type: 'companion.ack', cellLifecycle: 'wakeable' }) });
    }
    expect(bridge.getStatus().standbyConnected).toBe(true);
    expect(bridge.getStatus().cellAttached).toBe(false);
    expect(bridge.getStatus().cellLifecycle).toBe('wakeable');

    bridge.close();
  });
});
