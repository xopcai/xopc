import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { createHonoApp } from '../hono/app.js';
import { GatewayService } from '../service.js';

it('reads optional targets and signals binding changes without broadcasting device details', async () => {
  initializeTestAgentCatalog();
  const configPath = join(process.env.XOPC_STATE_DIR!, 'execution-target-config.json');
  const token = 'execution-target-test-token';
  writeFileSync(configPath, JSON.stringify(ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } })));
  const service = new GatewayService({ configPath, enableHotReload: false });
  const app = createHonoApp({ service, listenHost: '127.0.0.1' });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await once(server, 'listening');
  const conversationId = createConversation({ agentId: 'main' }).key;
  const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/endpoint-tools/targets/${conversationId}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const changes: unknown[] = [];
  const subscription = service.realtime.broker.subscribe('sessions', undefined, event => {
    if (event.payload.event === 'session.endpoint.target.changed') changes.push(event.payload.data);
  });
  try {
    expect((await fetch(path + '?optional=1')).status).toBe(401);
    expect((await fetch(path, { headers })).status).toBe(404);
    const empty = await fetch(path + '?optional=1', { headers });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ ok: true, payload: null });
    service.endpointTools.registry.register({
      principalId: 'principal', endpointId: 'test-web', connectionInstanceId: 'instance', displayName: 'Tab',
      kind: 'web', platform: 'web', appVersion: '1.0.0', availability: 'foreground', signedAt: Date.now(),
      signature: 'signature', nonce: 'nonce', tools: [],
    }, 'connection', { readyState: 1, send() {}, close() {} });
    const put = await fetch(path, { headers, method: 'PUT', body: JSON.stringify({ endpointId: 'test-web' }) });
    expect(put.status).toBe(200);
    expect(changes).toEqual([{ conversationId }]);
    expect(await (await fetch(path + '?optional=1', { headers })).json()).toMatchObject({ payload: { endpointId: 'test-web' } });
    expect((await fetch(path, { headers, method: 'DELETE' })).status).toBe(200);
    expect(changes).toEqual([{ conversationId }, { conversationId }]);
  } finally {
    subscription.unsubscribe();
    service.endpointTools.registry.remove('test-web', 'connection');
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.stop();
  }
}, 30_000);
