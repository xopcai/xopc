import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { performance } from 'node:perf_hooks';

const maxBodyBytes = 256 * 1024;
const hopHeaders = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const loginHeaders = { reddit: 'x-postmill-auto-login', shopping_admin: 'x-m2-admin-auto-login' } as const;
const privateHeaders = new Set(['authorization', 'cookie', 'set-cookie', ...Object.values(loginHeaders)]);

function forwardedHeaders(headers: IncomingHttpHeaders) {
  const result = { ...headers };
  for (const header of [...hopHeaders, ...(headers.connection?.split(',').map(value => value.trim().toLowerCase()) ?? [])]) {
    delete result[header];
  }
  return result;
}

function archiveHeaders(headers: IncomingHttpHeaders) {
  return Object.entries(headers).flatMap(([name, raw]) => privateHeaders.has(name) || raw === undefined
    ? [] : (Array.isArray(raw) ? raw : [raw]).map(value => ({ name, value })));
}

function captureBody() {
  let size = 0;
  const chunks: Buffer[] = [];
  return {
    push(chunk: Buffer) {
      size += chunk.byteLength;
      if (size <= maxBodyBytes) chunks.push(chunk);
      else chunks.length = 0;
    },
    text: () => size > 0 && size <= maxBodyBytes ? Buffer.concat(chunks).toString('utf8') : undefined,
    size: () => size,
  };
}

export function readFixtureOrigin(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || value !== url.origin) {
    throw new Error('Expected an explicit HTTP loopback fixture origin');
  }
  return url;
}

/** The benchmark site receives the original browser request. Both agents use this same observation point. */
export async function startWebArenaTrace(upstream: URL, options: { autoLogin?: string; site?: keyof typeof loginHeaders; port?: number } = {}) {
  readFixtureOrigin(upstream.origin);
  const { autoLogin, site = 'reddit', port = 0 } = options;
  type Entry = {
    startedDateTime: string;
    time: number;
    request: { method: string; url: string; headers: ReturnType<typeof archiveHeaders>; postData?: { mimeType: string; text: string } };
    response: { status: number; headers: ReturnType<typeof archiveHeaders>; redirectURL: string; content: { mimeType: string; size: number; text?: string } };
  };
  const entries: Entry[] = [];
  const requestOrder = new WeakMap<Entry, number>();
  let order = 0;
  let origin: URL;
  const server = createServer((incoming, outgoing) => {
    let url: URL;
    try {
      if (!incoming.url?.startsWith('/') || incoming.headers.host !== origin.host) throw new Error('Invalid fixture host');
      url = new URL(incoming.url, origin);
      if (url.origin !== origin.origin) throw new Error('Invalid fixture origin');
    } catch {
      outgoing.writeHead(400).end();
      return;
    }
    const sequence = order++;
    const startedDateTime = new Date().toISOString();
    const started = performance.now();
    const method = incoming.method ?? 'GET';
    const headers = forwardedHeaders(incoming.headers);
    for (const header of Object.values(loginHeaders)) delete headers[header];
    if (autoLogin) headers[loginHeaders[site]] = autoLogin;
    headers['accept-encoding'] = 'identity';
    const requestBody = captureBody();
    if (method !== 'GET' && method !== 'HEAD') incoming.on('data', requestBody.push);
    const backend = request({ hostname: upstream.hostname, port: upstream.port, path: `${url.pathname}${url.search}`, method, headers }, response => {
      const responseHeaders = forwardedHeaders(response.headers);
      const status = response.statusCode ?? 502;
      const responseBody = captureBody();
      const mimeType = response.headers['content-type'] ?? '';
      // The evaluator uses JSON response bodies for some mutations. Assets and HTML only need request metadata.
      if (mimeType.includes('application/json') && !response.headers['content-encoding']) response.on('data', responseBody.push);
      response.on('error', () => outgoing.destroy());
      response.on('end', () => {
        const requestText = url.pathname === '/login' ? undefined : requestBody.text();
        const responseText = responseBody.text();
        const entry: Entry = {
          startedDateTime,
          time: performance.now() - started,
          request: { method, url: url.href, headers: archiveHeaders(incoming.headers), ...(requestText !== undefined ? {
            postData: { mimeType: incoming.headers['content-type'] ?? '', text: requestText },
          } : {}) },
          response: { status, headers: archiveHeaders(responseHeaders), redirectURL: responseHeaders.location ?? '',
            content: { mimeType, size: responseBody.size(), ...(responseText !== undefined ? { text: responseText } : {}) } },
        };
        requestOrder.set(entry, sequence);
        entries.push(entry);
      });
      outgoing.writeHead(status, responseHeaders);
      response.pipe(outgoing);
    });
    backend.setTimeout(30_000, () => backend.destroy());
    backend.on('error', () => {
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(502).end();
    });
    outgoing.once('close', () => { if (!outgoing.writableFinished) backend.destroy(); });
    incoming.pipe(backend);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  origin = new URL(`http://127.0.0.1:${address.port}`);
  return {
    origin,
    archive: () => ({ log: { version: '1.2', creator: { name: 'xopc WebArena benchmark', version: '1' },
      entries: [...entries].sort((a, b) => requestOrder.get(a)! - requestOrder.get(b)!) } }),
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
