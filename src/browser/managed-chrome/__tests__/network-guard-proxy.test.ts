import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { ManagedChromeNetworkGuardProxy } from '../network-guard-proxy.js';

function httpViaProxy(
  proxyPort: number,
  targetUrl: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: proxyPort,
        method: 'GET',
        path: targetUrl,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function connectViaProxy(
  proxyPort: number,
  authority: string,
): Promise<{ status: number; payload?: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
    });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        resolve({ status: res.statusCode ?? 0 });
        return;
      }
      socket.write(`GET /ping HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`);
      const chunks: Buffer[] = [];
      socket.on('data', (c) => chunks.push(Buffer.from(c)));
      socket.on('end', () => resolve({ status: 200, payload: Buffer.concat(chunks).toString('utf8') }));
      socket.on('error', () => resolve({ status: 200, payload: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('ManagedChromeNetworkGuardProxy', () => {
  const servers: Server[] = [];
  const proxies: ManagedChromeNetworkGuardProxy[] = [];

  afterEach(async () => {
    await Promise.all(proxies.splice(0).map((p) => p.close()));
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  });

  async function startEchoServer(): Promise<number> {
    const srv = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ok:${req.url}`);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    servers.push(srv);
    return (srv.address() as AddressInfo).port;
  }

  it('blocks loopback, private IPs, cloud metadata, and DNS-rebinding targets by default', async () => {
    const echoPort = await startEchoServer();
    const proxy = new ManagedChromeNetworkGuardProxy({
      upstreamProxy: null,
      lookup: async (hostname) => {
        if (hostname === 'rebind-local.example') return [{ address: '127.0.0.1', family: 4 }];
        if (hostname === 'rebind-imds.example') return [{ address: '169.254.169.254', family: 4 }];
        if (hostname === 'rebind-v6.example') return [{ address: '::ffff:127.0.0.1', family: 6 }];
        return [{ address: '93.184.216.34', family: 4 }];
      },
    });
    proxies.push(proxy);
    await proxy.start();
    proxy.setSessionPolicy('s1', { allowedPrivateHosts: [] });

    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${echoPort}/secret`)).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, `http://localhost:${echoPort}/secret`)).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, 'http://169.254.169.254/latest/meta-data/')).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, 'http://metadata.google.internal/computeMetadata/v1/')).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, `http://rebind-local.example:${echoPort}/`)).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, 'http://rebind-imds.example/')).status).toBe(403);
    expect((await connectViaProxy(proxy.listenPort, 'rebind-v6.example:443')).status).toBe(403);
  });

  it('allows explicitly allowlisted private hosts for HTTP and CONNECT while still blocking cloud metadata', async () => {
    const echoPort = await startEchoServer();
    const proxy = new ManagedChromeNetworkGuardProxy({ upstreamProxy: null });
    proxies.push(proxy);
    await proxy.start();
    proxy.setSessionPolicy('s1', {
      allowedPrivateHosts: ['127.0.0.1', '169.254.169.254'],
    });

    const httpRes = await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${echoPort}/hello`);
    expect(httpRes.status).toBe(200);
    expect(httpRes.body).toBe('ok:/hello');

    const connectRes = await connectViaProxy(proxy.listenPort, `127.0.0.1:${echoPort}`);
    expect(connectRes.status).toBe(200);
    expect(connectRes.payload).toContain('ok:/ping');

    // Cloud IMDS remains unconditionally blocked even if mistakenly added to allowedPrivateHosts.
    expect((await httpViaProxy(proxy.listenPort, 'http://169.254.169.254/latest/meta-data/')).status).toBe(403);
  });

  it('enforces domainPolicy denylist, allowlist, and navigationOrigin', async () => {
    const echoPort = await startEchoServer();
    const proxy = new ManagedChromeNetworkGuardProxy({
      upstreamProxy: null,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    proxies.push(proxy);
    await proxy.start();

    proxy.setSessionPolicy('s1', {
      allowedPrivateHosts: ['127.0.0.1', 'blocked.example'],
      domainPolicy: { mode: 'open', denylist: ['blocked.example'], allowlist: [], protectedPaymentPatterns: true },
    });
    expect((await httpViaProxy(proxy.listenPort, `http://blocked.example:${echoPort}/`)).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${echoPort}/ok`)).status).toBe(200);

    proxy.setSessionPolicy('s1', {
      allowedPrivateHosts: ['127.0.0.1'],
      navigationOrigin: `http://127.0.0.1:${echoPort}`,
    });
    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${echoPort}/same`)).status).toBe(200);
    expect((await httpViaProxy(proxy.listenPort, 'http://127.0.0.1:9/other-port')).status).toBe(403);
  });

  it('chains allowed external traffic to an upstream HTTP proxy while bypassing it for allowlisted private hosts', async () => {
    const echoPort = await startEchoServer();
    let upstreamSeenUrl = '';
    const upstreamProxy = createServer((req, res) => {
      upstreamSeenUrl = req.url ?? '';
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('via-upstream');
    });
    await new Promise<void>((r) => upstreamProxy.listen(0, '127.0.0.1', () => r()));
    servers.push(upstreamProxy);
    const upstreamPort = (upstreamProxy.address() as AddressInfo).port;

    const proxy = new ManagedChromeNetworkGuardProxy({
      upstreamProxy: {
        httpProxy: `http://127.0.0.1:${upstreamPort}`,
        httpsProxy: `http://127.0.0.1:${upstreamPort}`,
        noProxy: 'localhost,127.0.0.1',
      },
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    proxies.push(proxy);
    await proxy.start();
    proxy.setSessionPolicy('s1', { allowedPrivateHosts: ['127.0.0.1'] });

    const externalRes = await httpViaProxy(proxy.listenPort, 'http://example.com/test');
    expect(externalRes.status).toBe(200);
    expect(externalRes.body).toBe('via-upstream');
    expect(upstreamSeenUrl).toBe('http://example.com/test');

    // Allowlisted private host connects directly without hitting upstream proxy.
    const localRes = await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${echoPort}/direct`);
    expect(localRes.status).toBe(200);
    expect(localRes.body).toBe('ok:/direct');
  });

  it('temporarily allows a registered internal loopback port for WebRTC publisher HTTP+CONNECT without exposing other local ports', async () => {
    const publisherPort = await startEchoServer();
    const otherPort = await startEchoServer();
    const proxy = new ManagedChromeNetworkGuardProxy({ upstreamProxy: null });
    proxies.push(proxy);
    await proxy.start();
    proxy.setSessionPolicy('s1', {
      allowedPrivateHosts: [],
      navigationOrigin: 'https://app.example.com',
      domainPolicy: { mode: 'allowlist', allowlist: ['app.example.com'], denylist: [], protectedPaymentPatterns: true },
    });

    // Blocked before registration
    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${publisherPort}/?token=abc`)).status).toBe(403);
    expect((await connectViaProxy(proxy.listenPort, `127.0.0.1:${publisherPort}`)).status).toBe(403);

    // Allowed ONLY on exact 127.0.0.1:<publisherPort> once registered
    const release = proxy.allowLoopbackPort(publisherPort);
    const httpRes = await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${publisherPort}/?token=abc`);
    expect(httpRes.status).toBe(200);
    expect(httpRes.body).toBe('ok:/?token=abc');

    const connectRes = await connectViaProxy(proxy.listenPort, `127.0.0.1:${publisherPort}`);
    expect(connectRes.status).toBe(200);
    expect(connectRes.payload).toContain('ok:/ping');

    // Other loopback ports and IMDS remain blocked
    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${otherPort}/secret`)).status).toBe(403);
    expect((await httpViaProxy(proxy.listenPort, 'http://169.254.169.254/latest/meta-data/')).status).toBe(403);

    // Revoking immediately closes access
    release();
    expect((await httpViaProxy(proxy.listenPort, `http://127.0.0.1:${publisherPort}/?token=abc`)).status).toBe(403);
    expect((await connectViaProxy(proxy.listenPort, `127.0.0.1:${publisherPort}`)).status).toBe(403);
  });
});
