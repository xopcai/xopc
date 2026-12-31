import { once } from 'node:events';
import { createServer } from 'node:http';

import { serve } from '@hono/node-server';
import { afterEach, expect, it, vi } from 'vitest';

import { clearStoreConnectorCatalogCache } from '../../capabilities/store-connector.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../hono/app.js';
import type { GatewayService } from '../service.js';

afterEach(() => {
  clearStoreConnectorCatalogCache();
});

it('serves Store recommendations through the authenticated Gateway and preserves the Store order', async () => {
  const items = [
    { name: 'feishu', type: 'connector', displayName: '飞书', description: '飞书连接' },
    { name: 'tencent-docs', type: 'connector', displayName: '腾讯文档', description: '文档连接' },
  ];
  const catalogItems = [
    {
      id: 'pkg-tencent-docs',
      name: 'tencent-docs',
      type: 'connector',
      description: 'Tencent Docs MCP',
      downloads: 12,
      author: { username: 'xopc', avatarUrl: null },
      latestVersion: '1.0.0',
      updatedAt: '2026-12-30T00:00:00.000Z',
      sourceMeta: { provider: 'official_mcp', official: true },
      connectorManifest: {
        contractVersion: 1,
        id: 'tencent-docs',
        displayName: 'Tencent Docs',
        description: 'Tencent Docs MCP',
        category: 'docs',
        capabilities: ['tools'],
        auth: { mode: 'oauth' },
        runtime: { type: 'mcp', serverId: 'tencent-docs' },
      },
    },
  ];
  const requests: string[] = [];
  const store = createServer((request, response) => {
    const url = request.url ?? '';
    requests.push(url);
    if (url.startsWith('/api/v1/packages/recommended-connections')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      items: catalogItems,
      meta: { page: 1, pageSize: 50, total: catalogItems.length, totalPages: 1 },
    }));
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

    const enrichedResponse = await fetch(`${url}&enrich=1`, { headers: { authorization: `Bearer ${token}` } });
    expect(enrichedResponse.status).toBe(200);
    expect(await enrichedResponse.json()).toEqual({
      ok: true,
      payload: {
        items: [
          items[0],
          { ...items[1], catalogItem: catalogItems[0] },
        ],
      },
    });
  } finally {
    gateway.closeAllConnections();
    store.closeAllConnections();
    await Promise.all([gateway, store].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    vi.unstubAllEnvs();
  }
});
