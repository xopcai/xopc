import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ManagedComposioClient } from '../../src/connectors/composio-managed-client.js';

// Optional cross-check against the companion server checkout. No network or user state.
const root = resolve(process.argv[2] ?? '../xopc-platform/apps/model-gateway/src');
const load = (file: string) => import(pathToFileURL(resolve(root, file + '.ts')).href);
const { createComposioRoutes } = await load('composio-routes');
const { PrivateTriggers, migratePrivateTriggers } = await load('private-triggers');
const db = new DatabaseSync(':memory:');
db.exec(
  "CREATE TABLE connector_composio_connection(composio_account_id TEXT,user_id TEXT,status TEXT,composio_user_id TEXT,toolkit TEXT); INSERT INTO connector_composio_connection VALUES ('account','owner','ACTIVE','principal','slack');",
);
migratePrivateTriggers(db);
const registry = new PrivateTriggers(db);
const account = {
  composio_account_id: 'account',
  user_id: 'owner',
  status: 'ACTIVE',
  toolkit: 'slack',
  composio_user_id: 'principal',
};
const slug = 'SLACK_CHANNEL_MESSAGE_RECEIVED';
let live = false;
const api = {
  getType: async () => ({
    slug,
    toolkit: { slug: 'slack' },
    config: { properties: { channel_id: { type: 'string' } } },
  }),
  listActive: async () => ({
    items: live
      ? [{ id: 'trigger', connectedAccountId: 'account', triggerName: slug, triggerConfig: { channel_id: 'C123' } }]
      : [],
  }),
  create: async () => {
    assert(!live);
    live = true;
    return { triggerId: 'trigger' };
  },
  delete: async () => {
    assert(live);
    live = false;
  },
};
const routes = createComposioRoutes({
  service: {
    privateTrigger: (user: string, command: unknown) => {
      assert.equal(user, account.user_id);
      return registry.command(api, account, command);
    },
  },
  requireScope:
    (scope: string) =>
    async (
      c: { req: { header: (k: string) => string }; set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      assert(['connectors:read', 'connectors:manage'].includes(scope));
      assert.equal(c.req.header('authorization'), 'Bearer fixture');
      c.set('oauth', { sub: 'owner' });
      await next();
    },
});
const client = new ManagedComposioClient({
  routerUrl: 'https://router.test/v1',
  credentials: { resolveApiKey: async () => 'fixture' },
  fetchImpl: ((input: string, init: RequestInit) => {
    assert(input.startsWith('https://router.test/v1/connectors/composio/'));
    return routes.request(input.slice('https://router.test/v1/connectors/composio'.length), init);
  }) as typeof fetch,
});
const args = { key: randomUUID(), accountId: 'account', channel: 'C123' };
const send = (action: Parameters<typeof client.privateTrigger>[0]['action'], after = 0) =>
  client.privateTrigger({ ...args, action, after });
await send('describe');
assert(!live);
await send('ensure');
await send('ensure');
await send('inspect');
await send('renew');
const meta = { trigger_id: 'trigger', trigger_slug: slug, user_id: 'principal', connected_account_id: 'account' };
for (const user_id of ['wrong', 'principal', 'principal'])
  registry.receive('delivery', { ...meta, user_id }, { channel: 'C123', text: 'private' });
const result = (await send('read')) as { items: unknown[]; nextCursor: number };
assert.deepEqual(result.items, [{ delivery: 'delivery', sequence: 1 }]);
assert.deepEqual(((await send('read', result.nextCursor)) as { items: unknown[] }).items, []);
await send('release');
await send('release');
assert(!live);
db.close();
console.log('PASS managed client → companion Hono routes → SQL lease → private cursor → release');
