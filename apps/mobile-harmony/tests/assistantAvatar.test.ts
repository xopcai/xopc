import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    request: vi.fn(),
    destroy: vi.fn(),
    origin: 'http://127.0.0.1:45678',
    gatewayId: 'gw-harmony-1',
  };
});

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
    currentProfile: () => ({ gatewayId: mocks.gatewayId }),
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
  assistantAvatarStore,
  cachedAssistantAvatar,
  clearAssistantAvatarCache,
  fetchAssistantAvatar,
  hasAssistantAvatarCache,
  isAssistantAvatarVerified,
  storeAssistantAvatarCache,
} from '../entry/src/main/ets/service/assistantAvatar.ets';

describe('assistant avatar fetch & cache', () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1]);

  beforeEach(() => {
    vi.resetAllMocks();
    clearAssistantAvatarCache();
    mocks.origin = 'http://127.0.0.1:45678';
    mocks.gatewayId = 'gw-harmony-1';
  });

  it('caches fetched assistant avatar synchronously and deduplicates concurrent loads', async () => {
    let resolveRequest!: (value: { responseCode: number; result: ArrayBuffer }) => void;
    mocks.request.mockImplementationOnce(
      () => new Promise((r) => { resolveRequest = r; }),
    );

    const firstPromise = fetchAssistantAvatar('assistant-ada', undefined, 'rev:5');
    const secondPromise = fetchAssistantAvatar('assistant-ada', undefined, 'rev:5');
    await Promise.resolve();
    await Promise.resolve();
    resolveRequest({
      responseCode: 200,
      result: pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    });

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    const expected = 'data:image/png;base64,' + Buffer.from(pngBytes).toString('base64');
    expect(first).toBe(expected);
    expect(second).toBe(expected);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(cachedAssistantAvatar('assistant-ada')).toBe(expected);
    expect(isAssistantAvatarVerified('assistant-ada', 'rev:5')).toBe(true);
    expect(isAssistantAvatarVerified('assistant-ada', 'rev:6')).toBe(false);
    expect(hasAssistantAvatarCache()).toBe(true);
  });

  it('primes cache immediately on upload and bumps reactive store version', () => {
    const before = assistantAvatarStore.version;
    const uploadedUri = 'data:image/jpeg;base64,/9j/4AAQ';
    storeAssistantAvatarCache('assistant-ada', uploadedUri, 9);

    expect(assistantAvatarStore.version).toBeGreaterThan(before);
    expect(cachedAssistantAvatar('assistant-ada')).toBe(uploadedUri);
    expect(cachedAssistantAvatar('assistant-ada', 'xopc:custom')).toBe(uploadedUri);
    expect(isAssistantAvatarVerified('assistant-ada', 'rev:9')).toBe(true);

    clearAssistantAvatarCache();
    expect(cachedAssistantAvatar('assistant-ada')).toBe('');
    expect(hasAssistantAvatarCache()).toBe(false);
  });

  it('ignores stale in-flight fetches that finish after a newer upload', async () => {
    let resolveStale!: (value: { responseCode: number; result: ArrayBuffer }) => void;
    mocks.request.mockImplementationOnce(
      () => new Promise((r) => { resolveStale = r; }),
    );

    const stalePromise = fetchAssistantAvatar('assistant-ada', undefined, 'rev:1');
    await Promise.resolve();
    await Promise.resolve();

    const uploadedUri = 'data:image/jpeg;base64,/9j/NEWUPLOAD';
    storeAssistantAvatarCache('assistant-ada', uploadedUri, 2);

    resolveStale({
      responseCode: 200,
      result: pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    });

    const staleResult = await stalePromise;
    expect(staleResult).toBe(uploadedUri);
    expect(cachedAssistantAvatar('assistant-ada')).toBe(uploadedUri);
    expect(isAssistantAvatarVerified('assistant-ada', 'rev:2')).toBe(true);
  });

  it('renders cached custom avatars synchronously without falling back to Loopi while loading', () => {
    const viewSource = readFileSync(
      resolve(__dirname, '../entry/src/main/ets/view/AssistantAvatar.ets'),
      'utf8',
    );
    const settingsSource = readFileSync(
      resolve(__dirname, '../entry/src/main/ets/view/AssistantSettings.ets'),
      'utf8',
    );
    expect(viewSource).toContain('cachedAssistantAvatar(this.agentId, reference)');
    expect(viewSource).toContain('else if (this.resolvedPicture)');
    expect(viewSource).toContain('else if (this.awaitingCustomPicture)');
    expect(settingsSource).toContain('storeAssistantAvatarCache(');
  });
});
