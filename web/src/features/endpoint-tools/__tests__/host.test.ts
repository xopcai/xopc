import { EndpointToolHostController } from '@xopcai/endpoint-tools-client';
import type { RealtimeEndpointBinding, TransportState } from '@xopcai/realtime-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  attachGatewayRealtimeEndpoint: vi.fn(),
  getGatewayTransportState: vi.fn<() => TransportState | undefined>(() => undefined),
  retryGatewayRealtime: vi.fn(),
  sendGatewayEndpointHeartbeat: vi.fn(),
  sendGatewayEndpointMessage: vi.fn(),
  getOrCreateEndpointIdentity: vi.fn(),
  getEndpointId: vi.fn(() => 'principal-1:tab-1'),
  rotateEndpointIdentity: vi.fn(),
  signEndpointPayload: vi.fn(async () => 'signed'),
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: mocks.apiFetch,
}));

vi.mock('@/features/gateway/gateway-realtime', () => ({
  attachGatewayRealtimeEndpoint: mocks.attachGatewayRealtimeEndpoint,
  getGatewayTransportState: mocks.getGatewayTransportState,
  retryGatewayRealtime: mocks.retryGatewayRealtime,
  sendGatewayEndpointHeartbeat: mocks.sendGatewayEndpointHeartbeat,
  sendGatewayEndpointMessage: mocks.sendGatewayEndpointMessage,
}));

vi.mock('../identity', () => ({
  getOrCreateEndpointIdentity: mocks.getOrCreateEndpointIdentity,
  getEndpointId: mocks.getEndpointId,
  rotateEndpointIdentity: mocks.rotateEndpointIdentity,
  signEndpointPayload: mocks.signEndpointPayload,
}));

import { EndpointToolHost } from '../host';
import { clearEndpointTurnClaim, waitForEndpointTurnClaim } from '../turn-claim';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearEndpointTurnClaim();
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    hasFocus: () => true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    location: { origin: 'https://app.xopc.ai', href: 'https://app.xopc.ai/' },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof globalThis.clearTimeout>) => globalThis.clearTimeout(...args),
  });
  mocks.getGatewayTransportState.mockReturnValue(undefined);
  mocks.getOrCreateEndpointIdentity.mockResolvedValue({
    principalId: 'principal-1',
    publicKey: 'pub-key',
    privateKey: {} as CryptoKey,
  });
});

afterEach(() => {
  clearEndpointTurnClaim();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function createWebHost(): EndpointToolHost {
  return new EndpointToolHost({
    kind: 'web',
    platform: 'web',
    displayName: 'Web browser',
    appVersion: '1.0.0',
    definitions: [],
    confirmReenrollment: async () => true,
  });
}

describe('EndpointToolHost', () => {
  it('keeps the Crypto receiver when replying to endpoint messages', async () => {
    const cryptoMock = {
      randomUUID() {
        if (this !== cryptoMock) throw new TypeError('Illegal invocation');
        return '00000000-0000-4000-8000-000000000001';
      },
    };
    vi.stubGlobal('crypto', cryptoMock);
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      hasFocus: () => true,
    });

    const host = new EndpointToolHost({
      kind: 'desktop',
      platform: 'darwin',
      displayName: 'Desktop',
      appVersion: '1.0.0',
      definitions: [],
      confirmReenrollment: async () => true,
    });
    const controller = (host as unknown as { controller: EndpointToolHostController }).controller;
    const send = vi.fn();
    controller.connect(send);

    await controller.handleMessage({
      protocolVersion: 3, messageId: crypto.randomUUID(), sentAt: Date.now(),
      type: 'provider.operation.query', payload: { requestId: crypto.randomUUID(), operationId: crypto.randomUUID(), providerDigest: 'a'.repeat(64) },
    });
    controller.disconnect();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      messageId: '00000000-0000-4000-8000-000000000001',
      type: 'provider.operation.status',
    }));
  });

  it('retries transient 429 principal registration instead of permanently blocking', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let registrationAttempts = 0;
    mocks.apiFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/compatibility')) {
        return jsonResponse(200, { ok: true, payload: { gatewayId: 'gw-1' } });
      }
      registrationAttempts += 1;
      if (registrationAttempts === 1) {
        return jsonResponse(429, { ok: false, error: { code: 'RATE_LIMITED' } });
      }
      return jsonResponse(201, { ok: true, payload: { id: 'principal-1' } });
    });
    mocks.attachGatewayRealtimeEndpoint.mockReturnValue(vi.fn());

    const host = createWebHost();
    try {
      await host.start();
      expect(registrationAttempts).toBe(1);
      expect(mocks.attachGatewayRealtimeEndpoint).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(registrationAttempts).toBe(2);
      expect(mocks.attachGatewayRealtimeEndpoint).toHaveBeenCalledOnce();
    } finally {
      host.stop();
      warnSpy.mockRestore();
    }
  });

  it('defers 402 registration without permanent block and recovers on turn claim wait', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let registrationAttempts = 0;
    mocks.apiFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/compatibility')) {
        return jsonResponse(200, { ok: true, payload: { gatewayId: 'gw-1' } });
      }
      registrationAttempts += 1;
      if (registrationAttempts === 1) {
        return jsonResponse(402, { ok: false, error: { code: 'insufficient_credits' } });
      }
      return jsonResponse(200, { ok: true, payload: { id: 'principal-1' } });
    });
    mocks.attachGatewayRealtimeEndpoint.mockImplementation((binding: RealtimeEndpointBinding) => {
      binding.onReady({ endpointId: 'principal-1:tab-1', turnToken: 't'.repeat(32) });
      return vi.fn();
    });

    const host = createWebHost();
    await host.start();
    expect(registrationAttempts).toBe(1);
    expect(mocks.attachGatewayRealtimeEndpoint).not.toHaveBeenCalled();

    const claim = await waitForEndpointTurnClaim();
    expect(registrationAttempts).toBe(2);
    expect(claim.endpointId).toBe('principal-1:tab-1');

    host.stop();
    warnSpy.mockRestore();
  });

  it('re-registers principal and unblocks realtime client after 4401 endpoint auth failure', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let registrations = 0;
    mocks.apiFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/compatibility')) {
        return jsonResponse(200, { ok: true, payload: { gatewayId: 'gw-1' } });
      }
      registrations += 1;
      return jsonResponse(200, { ok: true, payload: { id: 'principal-1' } });
    });
    const bindings: RealtimeEndpointBinding[] = [];
    mocks.attachGatewayRealtimeEndpoint.mockImplementation((binding: RealtimeEndpointBinding) => {
      bindings.push(binding);
      return vi.fn();
    });

    const host = createWebHost();
    await host.start();
    expect(registrations).toBe(1);
    expect(bindings).toHaveLength(1);

    mocks.getGatewayTransportState.mockReturnValue({
      phase: 'blocked',
      stage: null,
      attempt: 1,
      generation: 1,
      retryAt: null,
      blockedReason: 'authentication',
      network: 'online',
    });
    bindings[0]!.onAuthenticationFailed?.('Realtime endpoint authentication failed');
    await vi.waitFor(() => expect(registrations).toBe(2));
    expect(mocks.retryGatewayRealtime).toHaveBeenCalledOnce();

    host.stop();
    warnSpy.mockRestore();
  });

  it('wakes realtime client from backoff during turn-claim recovery without interrupting connecting', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/compatibility')) {
        return jsonResponse(200, { ok: true, payload: { gatewayId: 'gw-1' } });
      }
      return jsonResponse(200, { ok: true, payload: { id: 'principal-1' } });
    });
    mocks.attachGatewayRealtimeEndpoint.mockReturnValue(vi.fn());

    const host = createWebHost();
    await host.start();

    mocks.getGatewayTransportState.mockReturnValue({
      phase: 'connecting',
      stage: 'opening',
      attempt: 1,
      generation: 1,
      retryAt: null,
      network: 'online',
    });
    host.recoverConnection();
    expect(mocks.retryGatewayRealtime).not.toHaveBeenCalled();

    mocks.getGatewayTransportState.mockReturnValue({
      phase: 'backoff',
      stage: null,
      attempt: 3,
      generation: 2,
      retryAt: Date.now() + 15_000,
      network: 'online',
    });
    host.recoverConnection();
    expect(mocks.retryGatewayRealtime).toHaveBeenCalledOnce();

    host.stop();
  });
});
