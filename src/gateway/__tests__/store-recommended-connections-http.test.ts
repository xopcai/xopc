import { once } from 'node:events';
import { createServer } from 'node:http';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../hono/app.js';
import type { GatewayService } from '../service.js';

it('serves Store recommendations through the authenticated Gateway and preserves the Store order', async () => {
  const items = [
    { name: 'feishu', type: 'connector', displayName: '飞书', description: '飞书连接' },
    { name: 'tencent-docs', type: 'connector', displayName: '腾讯文档', description: '文档连接' },
  ];
  const requests: string[] = [];
  const store = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items }));
  }).listen(0, '127.0.0.1');
  await once(store, 'listening');
  const storeAddress = store.address();
  if (!storeAddress || typeof storeAddress === 'string') throw new Error('Missing Store address');
  vi.stubEnv('XOPC_SKILLS_STORE_URL', `http://127.0.0.1:${storeAddress.port}`);

  const token = 'local-connector-recommendations-test';
  const app = createHonoApp({ service: {
    currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
    getResolvedAuth: () => ({ mode: 'token', token }),
    getAuthToken: () => token,
    isGatewayReady: () => true,
  } as unknown as GatewayService });
  const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!gateway.listening) await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing Gateway address');
    const url = `http://127.0.0.1:${address.port}/api/capabilities/connectors/recommended?locale=zh`;
    expect((await fetch(url)).status).toBe(401);
    expect(requests).toEqual([]);

    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, payload: { items } });
    expect(requests).toEqual(['/api/v1/packages/recommended-connections?locale=zh-CN']);
  } finally {
    gateway.closeAllConnections();
    store.closeAllConnections();
    await Promise.all([gateway, store].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    vi.unstubAllEnvs();
  }
});
