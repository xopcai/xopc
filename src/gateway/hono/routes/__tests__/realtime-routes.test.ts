import {
  CLIENT_BUILD_HEADER,
  CLIENT_KIND_HEADER,
  CLIENT_PLATFORM_HEADER,
  CLIENT_VERSION_HEADER,
} from '@xopcai/gateway-contract';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerRealtimeRoutes } from '../realtime.js';

function createApp() {
  const issue = vi.fn(() => ({ ticket: 'x'.repeat(43) }));
  const app = new Hono();
  app.use('*', async (c, next) => {
    setGatewayPrincipal(c, {
      kind: 'device',
      principalId: 'phone',
      deviceId: 'phone',
      scopes: ['gateway.status'],
    });
    await next();
  });
  registerRealtimeRoutes(app, {
    service: { realtime: { tickets: { issue } } },
  } as unknown as AuthenticatedRouteDeps);
  return { app, issue };
}

function ticketHeaders(overrides: Record<string, string> = {}) {
  return {
    'Content-Type': 'application/json',
    [CLIENT_KIND_HEADER]: 'ios',
    [CLIENT_VERSION_HEADER]: '0.0.241',
    [CLIENT_BUILD_HEADER]: '241',
    [CLIENT_PLATFORM_HEADER]: 'ios',
    ...overrides,
  };
}

function ticketBody(protocolVersion: number) {
  return JSON.stringify({ clientId: 'ios:phone', protocolVersion });
}

describe('realtime ticket compatibility', () => {
  it('requires clients to declare a protocol version', async () => {
    const { app, issue } = createApp();
    const response = await app.request('/api/realtime/tickets', {
      method: 'POST',
      headers: ticketHeaders(),
      body: JSON.stringify({ clientId: 'ios:phone' }),
    });

    expect(response.status).toBe(400);
    expect(issue).not.toHaveBeenCalled();
  });

  it('requires valid canonical X-Xopc-Client-* headers', async () => {
    const { app, issue } = createApp();
    const response = await app.request('/api/realtime/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: ticketBody(REALTIME_PROTOCOL_VERSION),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_CLIENT_METADATA' },
    });
    expect(issue).not.toHaveBeenCalled();
  });

  it.each([
    [REALTIME_PROTOCOL_VERSION - 1, 'CLIENT_UPDATE_REQUIRED'],
    [REALTIME_PROTOCOL_VERSION + 1, 'GATEWAY_UPDATE_REQUIRED'],
  ])('returns a non-retryable directed error for protocol %s', async (protocolVersion, code) => {
    const { app, issue } = createApp();
    const response = await app.request('/api/realtime/tickets', {
      method: 'POST',
      headers: ticketHeaders(),
      body: ticketBody(protocolVersion),
    });

    expect(response.status).toBe(426);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code,
        retryable: false,
        clientProtocolVersion: protocolVersion,
        gatewayProtocolVersion: REALTIME_PROTOCOL_VERSION,
      },
    });
    expect(issue).not.toHaveBeenCalled();
  });

  it('issues a ticket with client metadata when headers and protocol version match', async () => {
    const { app, issue } = createApp();
    const response = await app.request('/api/realtime/tickets', {
      method: 'POST',
      headers: ticketHeaders(),
      body: ticketBody(REALTIME_PROTOCOL_VERSION),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      payload: {
        ticket: expect.any(String),
        realtime: {
          minVersion: REALTIME_PROTOCOL_VERSION,
          maxVersion: REALTIME_PROTOCOL_VERSION,
        },
      },
    });
    expect(issue).toHaveBeenCalledWith(
      'ios:phone',
      'ios',
      expect.objectContaining({
        clientVersion: '0.0.241',
        clientBuild: '241',
        clientPlatform: 'ios',
      }),
    );
  });
});
