import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import {
  CloudAuthHttpError,
  fetchCloudBootstrap,
  refreshCloudSession,
  sendCloudEmailOtp,
  verifyCloudEmailOtp,
} from '../gateway/cloud-auth.js';
import { DesktopGatewaySettings } from '../gateway/desktop-settings.js';
import { DesktopGatewayTransport } from '../gateway/desktop-transport.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Electron XOPC Cloud dual-mode auth, settings, and transport', () => {
  it('sends/verifies Email OTP, refreshes tokens, and fetches bootstrap with clientKind=electron', async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: string | null }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? 'GET', headers, body: init?.body ? String(init.body) : null });

      if (url.endsWith('/api/auth/email-otp/send-verification-otp')) {
        return Response.json({ success: true });
      }
      if (url.endsWith('/api/cloud/mobile/auth/email-otp')) {
        return Response.json({
          ok: true,
          accessToken: 'elec_at_1',
          refreshToken: 'elec_rt_1',
          tokenType: 'Bearer',
          expiresIn: 3600,
          refreshExpiresAt: Date.now() + 86_400_000,
          grantId: 'cmg_e1',
          baseUrl: 'https://app.xopc.ai',
          user: { id: 'u1', email: 'alice@example.com', name: 'Alice' },
        });
      }
      if (url.endsWith('/api/cloud/mobile/auth/refresh')) {
        return Response.json({
          ok: true,
          accessToken: 'elec_at_2',
          refreshToken: 'elec_rt_2',
          tokenType: 'Bearer',
          expiresIn: 3600,
          refreshExpiresAt: Date.now() + 86_400_000,
          grantId: 'cmg_e1',
          baseUrl: 'https://app.xopc.ai',
        });
      }
      if (url.endsWith('/api/cloud/bootstrap')) {
        return Response.json({
          ok: true,
          user: { id: 'u1', email: 'alice@example.com', name: 'Alice' },
          credits: { availableCreditMicro: '2000000', reservedCreditMicro: '0' },
          cell: { endpointId: 'cell-1', lifecycle: 'wakeable', wakeRequired: true },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    await sendCloudEmailOtp({ email: 'Alice@Example.com', fetchImpl: mockFetch });
    const tokens = await verifyCloudEmailOtp({
      email: 'alice@example.com',
      otp: '123456',
      deviceName: 'MacBook Pro',
      fetchImpl: mockFetch,
    });
    expect(tokens.accessToken).toBe('elec_at_1');
    expect(JSON.parse(calls[1]!.body!)).toMatchObject({
      email: 'alice@example.com',
      otp: '123456',
      clientKind: 'electron',
      deviceName: 'MacBook Pro',
    });

    const rotated = await refreshCloudSession({ refreshToken: tokens.refreshToken, fetchImpl: mockFetch });
    expect(rotated.accessToken).toBe('elec_at_2');

    const boot = await fetchCloudBootstrap({ accessToken: rotated.accessToken, fetchImpl: mockFetch });
    expect(boot.credits.availableCreditMicro).toBe('2000000');
    expect(calls.every((c) => c.headers.get('x-xopc-client-kind') === 'electron')).toBe(true);

    const unauthorizedFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: 'Authentication required' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    await expect(
      fetchCloudBootstrap({ accessToken: 'expired', fetchImpl: unauthorizedFetch }),
    ).rejects.toSatisfy((err: unknown) => err instanceof CloudAuthHttpError && err.status === 401 && err.message === 'Authentication required');
    await expect(
      refreshCloudSession({ refreshToken: 'revoked', fetchImpl: unauthorizedFetch }),
    ).rejects.toSatisfy((err: unknown) => err instanceof CloudAuthHttpError && err.status === 401);
  });

  it('persists encrypted cloud credentials alongside remote config in DesktopGatewaySettings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-electron-cloud-settings-'));
    tempDirs.push(dir);
    const settings = new DesktopGatewaySettings(join(dir, 'desktop-gateway.json'), {
      encrypt: async (v) => Buffer.from(`enc:${v}`, 'utf8'),
      decrypt: async (b) => b.toString('utf8').replace(/^enc:/, ''),
    });

    const saved = await settings.configureCloud({
      origin: 'https://app.xopc.ai',
      accessToken: 'at_secret',
      refreshToken: 'rt_secret',
      accessTokenExpiresAt: 1_900_000_000_000,
      email: 'alice@example.com',
    });
    await settings.write(saved);

    const loaded = await settings.read();
    expect(loaded.mode).toBe('cloud');
    const creds = await settings.cloud(loaded);
    expect(creds).toMatchObject({
      origin: 'https://app.xopc.ai',
      accessToken: 'at_secret',
      refreshToken: 'rt_secret',
      email: 'alice@example.com',
    });

    const cleared = await settings.clearCloud('local');
    expect(cleared.mode).toBe('local');
    expect(cleared.cloud).toBeUndefined();
  });

  it('proxies Cloud HTTP + WebSocket with Bearer token, x-xopc-client-kind=electron, and 401 token refresh', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-electron-cloud-transport-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, 'index.html'), '<html></html>');

    let httpCalls = 0;
    let capturedWsAuth: string | undefined;
    let capturedWsKind: string | undefined;
    const upstreamWss = new WebSocketServer({ noServer: true });
    const upstream = http.createServer((req, res) => {
      httpCalls += 1;
      if (httpCalls === 1) {
        expect(req.headers.authorization).toBe('Bearer expired_tok');
        expect(req.headers['x-xopc-client-kind']).toBe('electron');
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        return;
      }
      expect(req.headers.authorization).toBe('Bearer refreshed_tok');
      expect(req.headers['x-xopc-client-kind']).toBe('electron');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, count: httpCalls }));
    });
    upstream.on('upgrade', (req, socket, head) => {
      capturedWsAuth = req.headers.authorization;
      capturedWsKind = req.headers['x-xopc-client-kind'] as string | undefined;
      upstreamWss.handleUpgrade(req, socket, head, (ws) => {
        ws.send('cloud-ws-ok');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    const upstreamPort = (upstream.address() as { port: number }).port;

    const transport = new DesktopGatewayTransport(dir);
    await transport.start(0);
    const onRefresh = vi.fn().mockResolvedValue('refreshed_tok');
    transport.select({
      origin: `http://127.0.0.1:${upstreamPort}`,
      token: 'expired_tok',
      scope: 'cloud:test',
      isCloud: true,
      onCloudUnauthorized: onRefresh,
    });

    try {
      // Cloud mode POST /api/browser-session sets loopback cookie locally without hitting upstream!
      const sessionRes = await fetch(`${transport.origin}/api/browser-session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${transport.credential}` },
      });
      expect(sessionRes.status).toBe(200);
      expect(httpCalls).toBe(0);
      const cookie = sessionRes.headers.get('set-cookie')!.split(';')[0]!;

      // First GET hits 401 -> singleflight refresh -> retries with refreshed_tok -> 200!
      const apiRes = await fetch(`${transport.origin}/api/sessions`, {
        headers: { cookie },
      });
      expect(apiRes.status).toBe(200);
      expect(await apiRes.json()).toEqual({ ok: true, count: 2 });
      expect(onRefresh).toHaveBeenCalledTimes(1);

      // WebSocket upgrade carries updated Bearer token + x-xopc-client-kind: electron!
      const wsMsg = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`${transport.origin.replace(/^http/, 'ws')}/api/realtime/v1/ws`, {
          headers: { cookie, origin: transport.origin },
        });
        ws.once('message', (data) => {
          ws.close();
          resolve(data.toString());
        });
        ws.once('error', reject);
      });
      expect(wsMsg).toBe('cloud-ws-ok');
      expect(capturedWsAuth).toBe('Bearer refreshed_tok');
      expect(capturedWsKind).toBe('electron');
    } finally {
      transport.close();
      upstreamWss.close();
      upstream.close();
    }
  });
});
