import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { NOTE_RECORDING_LIVE_WS_PATH, NOTE_RECORDING_LIVE_WS_PROTOCOL } from '@xopcai/gateway-contract';

import { DesktopGatewayTransport } from '../gateway/desktop-transport.js';
import { registerSideChatRoutes } from '../../src/gateway/hono/routes/side-chats.js';
import { registerPublicLocalAppPreviewRoutes } from '../../src/gateway/hono/routes/local-apps.js';
import { registerPublicExtensionAssetRoutes } from '../../src/gateway/hono/routes/extension-ui-assets.js';
import { LOCAL_APP_RUNTIME_BRIDGE_HASH } from '../../src/local-apps/preview-runtime-bridge.js';
import type { AuthenticatedRouteDeps } from '../../src/gateway/hono/routes/deps.js';
import type { GatewayService } from '../../src/gateway/service.js';

let root: string;
let transport: DesktopGatewayTransport;
let servers: Array<ReturnType<typeof createServer>>;
let peers: WebSocketServer[];
let calls: Array<{ id: string; path?: string; token?: string; body: string }>;
async function backend(id: string) {
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    calls.push({ id, path: req.url, token: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    if (req.url === '/api/html') { res.setHeader('Content-Type', 'text/html'); res.end('<script>untrusted()</script>'); return; }
    res.setHeader('Content-Type', 'application/json'); res.setHeader('Set-Cookie', 'upstream=secret');
    res.end(JSON.stringify({ conversationId: id + ':owner', id }));
  });
  const wss = new WebSocketServer({ server }); peers.push(wss);
  wss.on('connection', (ws, req) => { expect(req.headers.origin).toBe(`http://127.0.0.1:${(server.address() as { port: number }).port}`); ws.on('message', message => ws.send(id + ':' + message)); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); servers.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: id + '-token', scope: id };
}
async function login() {
  const response = await fetch(transport.origin + '/api/browser-session', { method: 'POST', headers: { Origin: transport.origin, Authorization: `Bearer ${transport.credential}` } });
  expect(response.status).toBe(200);
  return response.headers.get('set-cookie')!.split(';')[0];
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xopc-transport-')); await writeFile(join(root, 'index.html'), '<div id="root">bundled UI</div>');
  servers = []; peers = []; calls = []; transport = new DesktopGatewayTransport(root); await transport.start();
});
afterEach(async () => {
  await transport.close();
  for (const wss of peers) { for (const peer of wss.clients) peer.terminate(); wss.close(); }
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  await rm(root, { recursive: true, force: true });
});

it('keeps application resources local and moves every API request to the selected Gateway', async () => {
  const a = await backend('a'), b = await backend('b'); transport.select(a);
  expect(await (await fetch(transport.origin)).text()).toContain('bundled UI'); expect(calls).toHaveLength(0);
  const oldCookie = await login();
  const result = await fetch(transport.origin + '/api/upload', { method: 'POST', headers: { Cookie: oldCookie, Origin: transport.origin, 'Content-Type': 'application/octet-stream' }, body: 'binary-upload' });
  expect(result.headers.get('set-cookie')).toBeNull(); expect((await result.json()).id).toBe('a');
  expect(calls.at(-1)).toMatchObject({ id: 'a', token: 'Bearer a-token', body: 'binary-upload' });
  transport.select(b);
  expect((await fetch(transport.origin + '/api/config', { headers: { Cookie: oldCookie } })).status).toBe(401);
  const cookie = await login();
  expect((await (await fetch(transport.origin + '/api/config', { headers: { Cookie: cookie } })).json()).id).toBe('b');
  expect(await (await fetch(transport.origin)).text()).toContain('bundled UI');
});

it('rejects untrusted browser requests and sandboxes upstream documents', async () => {
  transport.select(await backend('a'));
  expect((await fetch(transport.origin + '/api/config')).status).toBe(401);
  const cookie = await login();
  expect((await fetch(transport.origin + '/api/config', { headers: { Cookie: cookie, Origin: 'https://other.example' } })).status).toBe(403);
  const html = await fetch(transport.origin + '/api/html', { headers: { Cookie: cookie } });
  expect(html.headers.get('x-frame-options')).toBe('DENY');
  expect(html.headers.get('content-security-policy')).toContain('sandbox'); expect(html.headers.get('content-security-policy')).not.toContain('allow-same-origin');
});

it('serves the bundled HTML preview shell with its same-origin framing policy', async () => {
  transport.select(await backend('a'));
  const url = transport.origin + '/api/preview/html';
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const csp = response.headers.get('content-security-policy');
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).toContain("script-src 'unsafe-inline' https: blob:");
  expect(csp).toContain('sandbox allow-scripts');
  expect(csp).not.toContain('allow-same-origin');
  expect(await response.text()).toContain('xopc-html-preview');

  const head = await fetch(url, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(head.headers.get('content-security-policy')).toBe(csp);
  expect(await head.text()).toBe('');
  expect((await fetch(url, { method: 'POST' })).status).toBe(401);
  expect((await fetch(url + '/other')).status).toBe(401);
  expect((await fetch(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
  expect(calls).toHaveLength(0);
});

it('forwards the live recording protocol and ticket to the gateway', async () => {
  transport.select(await backend('a'));
  const cookie = await login();
  const protocols = [NOTE_RECORDING_LIVE_WS_PROTOCOL, 'a'.repeat(43)];
  const connected = once(peers[0]!, 'connection');
  const ws = new WebSocket(transport.origin.replace('http', 'ws') + NOTE_RECORDING_LIVE_WS_PATH, protocols, {
    origin: transport.origin, headers: { Cookie: cookie },
  });
  await once(ws, 'open');
  const [, req] = await connected;
  expect(req.headers['sec-websocket-protocol'].split(/,\s*/)).toEqual(protocols);
  expect(ws.protocol).toBe(NOTE_RECORDING_LIVE_WS_PROTOCOL);
  ws.close();
});

it('relays realtime and closes the old connection on Gateway switch', async () => {
  transport.select(await backend('a')); const cookie = await login();
  const ws = new WebSocket(transport.origin.replace('http', 'ws') + '/api/realtime/v1/ws', { origin: transport.origin, headers: { Cookie: cookie } });
  await once(ws, 'open'); const response = once(ws, 'message'); ws.send('hello');
  expect((await response)[0].toString()).toBe('a:hello');
  const closed = once(ws, 'close'); transport.select(await backend('b')); await closed;
  expect((await fetch(transport.origin + '/api/config', { headers: { Cookie: cookie } })).status).toBe(401);
});

it('returns structured 401 auth codes so renderer session bootstrap can exchange the desktop credential', async () => {
  const a = await backend('a'), b = await backend('b');
  transport.select(a);

  const initialProbe = await fetch(transport.origin + '/api/browser-session');
  expect(initialProbe.status).toBe(401);
  expect(await initialProbe.json()).toMatchObject({ code: 'missing_credential' });

  const missingAuthPost = await fetch(transport.origin + '/api/browser-session', {
    method: 'POST',
    headers: { Origin: transport.origin },
  });
  expect(missingAuthPost.status).toBe(401);
  expect(await missingAuthPost.json()).toMatchObject({ code: 'missing_credential' });

  const invalidAuthPost = await fetch(transport.origin + '/api/browser-session', {
    method: 'POST',
    headers: { Origin: transport.origin, Authorization: 'Bearer wrong-credential' },
  });
  expect(invalidAuthPost.status).toBe(401);
  expect(await invalidAuthPost.json()).toMatchObject({ code: 'invalid_credential' });

  const cookie = await login();
  const activeSession = await fetch(transport.origin + '/api/browser-session', { headers: { Cookie: cookie } });
  expect(activeSession.status).toBe(200);
  expect(await activeSession.json()).toMatchObject({ conversationId: 'a:owner' });

  transport.select(b);
  const expiredProbe = await fetch(transport.origin + '/api/browser-session', { headers: { Cookie: cookie } });
  expect(expiredProbe.status).toBe(401);
  expect(await expiredProbe.json()).toMatchObject({ code: 'browser_session_expired' });
});


it('preserves client ownership through real side chat routes for create, reads, heartbeat and close', async () => {
  const owner = 'side-chat-client';
  const chat = { id: 'side-1' };
  const operations: string[] = [];
  const checkOwner = (id: string, clientId: string, operation: string) => {
    expect(id).toBe(chat.id);
    expect(clientId).toBe(owner);
    operations.push(operation);
    return chat;
  };
  const app = new Hono();
  registerSideChatRoutes(app, {
    chatRateLimitMiddleware: async (_c, next) => next(),
    service: {
      sideChats: {
        create: async (input: { clientInstanceId: string }) => {
          expect(input.clientInstanceId).toBe(owner);
          operations.push('create');
          return chat;
        },
        get: (id: string, clientId: string) => checkOwner(id, clientId, 'get'),
        getMessages: (id: string, clientId: string) => { checkOwner(id, clientId, 'messages'); return []; },
        heartbeat: (id: string, clientId: string) => checkOwner(id, clientId, 'heartbeat'),
      },
      sideChatRuns: { dispose: async (id: string, clientId: string) => { checkOwner(id, clientId, 'delete'); return true; } },
    },
  } as unknown as AuthenticatedRouteDeps);
  const server = createServer(async (req, res) => {
    if (req.url === '/api/browser-session') { res.setHeader('Content-Type', 'application/json'); res.end('{}'); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const response = await app.fetch(new Request('http://localhost' + req.url, {
      method: req.method, headers: req.headers as HeadersInit, ...(body.length ? { body } : {}),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); servers.push(server);
  transport.select({ origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: 'upstream', scope: 'side-chat' });
  const cookie = await login();
  for (const [method, path, body, status] of [
    ['POST', '/api/sessions/parent/side-chats', JSON.stringify({ clientInstanceId: owner, selections: [] }), 201],
    ['GET', '/api/side-chats/side-1', undefined, 200],
    ['GET', '/api/side-chats/side-1/messages', undefined, 200],
    ['POST', '/api/side-chats/side-1/heartbeat', undefined, 200],
    ['DELETE', '/api/side-chats/side-1', undefined, 200],
  ] as const) {
    const response = await fetch(transport.origin + path, {
      method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'x-xopc-client-instance-id': owner }, body,
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ ok: true });
  }
  expect(operations).toEqual(['create', 'get', 'messages', 'heartbeat', 'delete']);
});

it('forwards x-audio-sha256 headers, query params, and Idempotency-Key through the desktop transport', async () => {
  const expectedSha = 'a'.repeat(64);
  const received: Array<{ id: string; sequence: number; sha256: string; bytes: number }> = [];
  const app = new Hono();
  app.post('/api/notes/idempotent-check', (c) => c.json({ idempotencyKey: c.req.header('idempotency-key') ?? null }));
  app.put('/api/notes/:id/recordings/chunks/:sequence', async (c) => {
    const sha256 = (c.req.header('x-audio-sha256') ?? c.req.query('sha256') ?? '').toLowerCase();
    const buf = new Uint8Array(await c.req.arrayBuffer());
    const sequence = Number(c.req.param('sequence'));
    received.push({ id: c.req.param('id'), sequence, sha256, bytes: buf.byteLength });
    return c.json({ sequence, sha256, bytes: buf.byteLength }, 201);
  });
  const server = createServer(async (req, res) => {
    if (req.url === '/api/browser-session') { res.setHeader('Content-Type', 'application/json'); res.end('{}'); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const response = await app.fetch(new Request('http://localhost' + req.url, {
      method: req.method, headers: req.headers as HeadersInit, ...(body.length ? { body } : {}),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); servers.push(server);
  transport.select({ origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: 'upstream', scope: 'notes' });
  const cookie = await login();

  const headerRes = await fetch(`${transport.origin}/api/notes/note-1/recordings/chunks/0`, {
    method: 'PUT',
    headers: { Cookie: cookie, Origin: transport.origin, 'Content-Type': 'application/octet-stream', 'x-audio-sha256': expectedSha },
    body: 'chunk-0',
  });
  expect(headerRes.status).toBe(201);

  const queryFallbackRes = await fetch(`${transport.origin}/api/notes/note-1/recordings/chunks/1?sha256=${expectedSha.toUpperCase()}`, {
    method: 'PUT',
    headers: { Cookie: cookie, Origin: transport.origin, 'Content-Type': 'application/octet-stream' },
    body: 'chunk-1',
  });
  expect(queryFallbackRes.status).toBe(201);

  const idempotentRes = await fetch(`${transport.origin}/api/notes/idempotent-check`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: transport.origin, 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-123' },
    body: '{}',
  });
  expect(await idempotentRes.json()).toEqual({ idempotencyKey: 'idem-123' });

  expect(received).toEqual([
    { id: 'note-1', sequence: 0, sha256: expectedSha, bytes: 7 },
    { id: 'note-1', sequence: 1, sha256: expectedSha, bytes: 7 },
  ]);
});

it('serves sandboxed local app preview and extension UI assets with same-origin framing, transport-scoped CSP, and opaque-origin subresource CORS', async () => {
  const appDir = join(root, 'morning-brief');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(appDir, 'ui'), { recursive: true });
  writeFileSync(join(appDir, 'ui', 'index.html'), '<!doctype html><html><body><script type="module" src="./app.js"></script></body></html>');
  writeFileSync(join(appDir, 'ui', 'app.js'), 'document.body.dataset.ready = "true";');

  const sourceHash = 'b'.repeat(64);
  const gatewayApp = new Hono();
  const mockService = {
    localApps: {
      resolveDraftPreview: (token: string) =>
        token === 'preview-tok' ? { app: { id: 'app-1' }, previewToken: 'preview-tok', uiRoot: appDir } : null,
      resolveSnapshotPreview: (token: string, hash: string) =>
        token === 'preview-tok' && hash === sourceHash
          ? { app: { id: 'app-1' }, previewToken: 'preview-tok', uiRoot: appDir, sourceHash }
          : null,
      resolveUiAsset: (extensionId: string, assetPath: string) =>
        extensionId === 'local-morning-brief' ? join(appDir, assetPath) : undefined,
    },
    getExtensionLoader: () => ({
      discoverExtensions: () => [
        {
          id: 'local-morning-brief',
          path: appDir,
          manifest: { id: 'local-morning-brief', ui: { main: 'ui/index.html' } },
        },
      ],
    }),
  } as unknown as GatewayService;

  registerPublicLocalAppPreviewRoutes(gatewayApp, mockService);
  registerPublicExtensionAssetRoutes(gatewayApp, mockService);

  const upstreamRequests: Array<{ url: string; auth?: string; origin?: string }> = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/api/browser-session') {
      res.setHeader('Content-Type', 'application/json');
      res.end('{}');
      return;
    }
    upstreamRequests.push({
      url: req.url ?? '',
      auth: req.headers.authorization,
      origin: req.headers.origin,
    });
    const host = req.headers.host || '127.0.0.1';
    const response = await gatewayApp.fetch(new Request(`http://${host}${req.url ?? '/'}`, {
      method: req.method,
      headers: req.headers as HeadersInit,
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);

  const upstreamOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  transport.select({ origin: upstreamOrigin, token: 'secret-gateway-token', scope: 'local-apps' });
  const cookie = await login();

  // 1. Preview document load from Electron renderer (same-origin iframe with desktop cookie)
  const previewHtml = await fetch(
    `${transport.origin}/api/local-apps/preview/preview-tok/snapshots/${sourceHash}/ui/index.html?xopcHostRun=1`,
    {
      headers: {
        Cookie: cookie,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Dest': 'iframe',
      },
    },
  );
  expect(previewHtml.status).toBe(200);
  expect(previewHtml.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  const previewCsp = previewHtml.headers.get('content-security-policy') ?? '';
  expect(previewCsp).toContain("frame-ancestors 'self'");
  expect(previewCsp).toContain('sandbox allow-scripts');
  expect(previewCsp).not.toContain('allow-same-origin');
  expect(previewCsp).toContain(`script-src ${transport.origin}/api/local-apps/preview/preview-tok/snapshots/${sourceHash}/ 'sha256-${LOCAL_APP_RUNTIME_BRIDGE_HASH}'`);
  expect(previewCsp).not.toContain(upstreamOrigin);
  expect(await previewHtml.text()).toContain('data-xopc-runtime-bridge');

  // 2. Opaque-origin sandboxed iframe ES module subresource (Origin: null, Sec-Fetch-Site: cross-site, no cookie)
  const previewJs = await fetch(
    `${transport.origin}/api/local-apps/preview/preview-tok/snapshots/${sourceHash}/ui/app.js`,
    {
      headers: {
        Origin: 'null',
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Dest': 'script',
      },
    },
  );
  expect(previewJs.status).toBe(200);
  expect(previewJs.headers.get('access-control-allow-origin')).toBe('null');
  expect(await previewJs.text()).toContain('dataset.ready');
  // Unauthenticated subresource requests must never leak gateway credentials upstream
  expect(upstreamRequests.at(-1)?.auth).toBeUndefined();

  // 3. Installed local app asset HTML + JS through /api/extensions/:id/assets/*
  const extHtml = await fetch(`${transport.origin}/api/extensions/local-morning-brief/assets/ui/index.html`, {
    headers: {
      Cookie: cookie,
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Dest': 'iframe',
    },
  });
  expect(extHtml.status).toBe(200);
  expect(extHtml.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  const extCsp = extHtml.headers.get('content-security-policy') ?? '';
  expect(extCsp).toContain("frame-ancestors 'self'");
  expect(extCsp).toContain('sandbox allow-scripts');
  expect(extCsp).not.toContain('allow-same-origin');
  expect(extCsp).toContain(`script-src ${transport.origin}/api/extensions/local-morning-brief/assets/`);
  expect(extCsp).not.toContain(upstreamOrigin);

  const extJs = await fetch(`${transport.origin}/api/extensions/local-morning-brief/assets/ui/app.js`, {
    headers: {
      Origin: 'null',
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Dest': 'script',
    },
  });
  expect(extJs.status).toBe(200);
  expect(extJs.headers.get('access-control-allow-origin')).toBe('null');
  expect(upstreamRequests.at(-1)?.auth).toBeUndefined();

  // 4. Security boundaries remain enforced
  expect(
    (await fetch(`${transport.origin}/api/local-apps/preview/preview-tok/draft/ui/app.js`, {
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    })).status,
  ).toBe(403);
  expect(
    (await fetch(`${transport.origin}/api/local-apps/preview/preview-tok/draft/ui/index.html`, {
      headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' },
    })).status,
  ).toBe(403);
  expect(
    (await fetch(`${transport.origin}/api/local-apps/preview/preview-tok/draft/%2e%2e/%2e%2e/config`)).status,
  ).toBe(401);
});

it('serves site.webmanifest from bundled desktop assets without authentication', async () => {
  await writeFile(join(root, 'site.webmanifest'), '{"name":"xopc"}');
  const res = await fetch(`${transport.origin}/site.webmanifest`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('{"name":"xopc"}');
});
