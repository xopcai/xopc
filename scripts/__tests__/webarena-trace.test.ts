import type { AddressInfo } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';

import { describe, expect, it } from 'vitest';

import { readFixtureOrigin, startWebArenaTrace } from '../browser-benchmark/webarena-trace.js';

describe('WebArena fixture tracing', () => {
  it.each([
    ['reddit', 'x-postmill-auto-login', 'x-m2-admin-auto-login'],
    ['shopping_admin', 'x-m2-admin-auto-login', 'x-postmill-auto-login'],
  ] as const)('records %s requests and redacts fixture credentials', async (site, loginHeader, otherLoginHeader) => {
    const received: Array<{ url: string | undefined; login: string | string[] | undefined; otherLogin: string | string[] | undefined; body: string }> = [];
    const upstream = createHttpServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      received.push({ url: req.url, login: req.headers[loginHeader], otherLogin: req.headers[otherLoginHeader], body });
      res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json', 'set-cookie': 'session=fixture-value' });
      res.end(JSON.stringify({ accepted: true }));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const trace = await startWebArenaTrace(new URL(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`), { autoLogin: 'test:password', site });
    try {
      const result = await fetch(new URL('/vote?test=1', trace.origin), { method: 'POST', body: 'choice=1',
        headers: { 'content-type': 'application/x-www-form-urlencoded', [loginHeader]: 'client:spoofed', [otherLoginHeader]: 'wrong-site:spoofed' } });
      await result.json();
      expect((await fetch(`${trace.origin.origin}//127.0.0.1:1/local`)).status).toBe(400);
      expect(received).toEqual([{ url: '/vote?test=1', login: 'test:password', otherLogin: undefined, body: 'choice=1' }]);
      const archive = trace.archive();
      expect(archive.log.entries[0]).toMatchObject({ request: { method: 'POST', url: `${trace.origin.origin}/vote?test=1`,
        postData: { text: 'choice=1' } }, response: { status: 201, content: { text: '{"accepted":true}' } } });
      expect(JSON.stringify(archive)).not.toMatch(/spoofed|test:password|fixture-value/);
    } finally {
      await trace.close();
      upstream.close();
    }
  });

  it('requires an explicit loopback HTTP origin', () => {
    for (const value of ['https://127.0.0.1:8000', 'http://example.com:8000', 'http://127.0.0.1:8000/path']) {
      expect(() => readFixtureOrigin(value)).toThrow();
    }
  });
});
