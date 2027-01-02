// Runs only against the ephemeral, authenticated-as-a-fixture Phase E test server.
import assert from 'node:assert/strict';

import { McpClient } from '@earendil-works/pi-mcp';
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  MemoryOAuthStateStore,
  parseWwwAuthenticate,
  responseFromRedirectUrl,
  startMcpSignIn,
} from '@earendil-works/pi-mcp/oauth';

import { createXopcMcpTransport } from '../src/agent/mcp/transport.js';

const base = process.argv[2];
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const serverUrl = base + '/mcp';
const response = await fetch(serverUrl, { method: 'POST', redirect: 'error' });
assert.equal(response.status, 401);
const challenge = parseWwwAuthenticate(response.headers.get('www-authenticate'));
const store = Object.assign(new MemoryOAuthStateStore(), {
  withRefreshLock: <T,>(run: () => Promise<T>) => run(),
});
const settings = {
  clientId: 'xopc-native',
  scope: 'connectors:read connectors:execute',
  callbackUrl: 'http://127.0.0.1:45198/oauth/callback',
};
const options = { serverUrl, store, settings, clientName: 'XOPC', redirectUrl: settings.callbackUrl, challenge };
const authorization = await startMcpSignIn(options);
assert.equal(authorization.kind, 'redirect');
const url = new URL(authorization.authorizationUrl);
assert.equal(url.origin, base);
assert.equal(url.searchParams.get('resource'), serverUrl);
const consent = await fetch(url, { redirect: 'manual' });
assert.equal(consent.status, 302);
const requestId = new URL(consent.headers.get('location')!).searchParams.get('request');
const path = base + '/api/v1/oauth/authorizations/' + encodeURIComponent(requestId!);
const { items } = await (await fetch(path + '/mcp-choices', { redirect: 'error' })).json();
const account = items.find((item: { userId: string }) => item.userId === 'Utwo');
assert.equal(account.teamId, 'T1');
const { redirectTo } = await (
  await fetch(path + '/approve', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ binding: account.binding }),
  })
).json();
await completeMcpSignIn({
  ...options,
  authorization,
  response: responseFromRedirectUrl(redirectTo, authorization),
});
const provider = createMcpAuthProvider({ ...options, settings: () => settings, onChallenge: () => {} });
const client = new McpClient({ name: 'xopc-native', version: 'test', requestTimeoutMs: 5000 });
try {
  const config = { type: 'http' as const, url: serverUrl, xopcPrivateNetwork: true };
  const transport = createXopcMcpTransport()(
    { name: 'connect', config, scope: 'extension', source: 'test' },
    process.cwd(),
    provider,
  );
  await client.connect(transport);
  assert.deepEqual(
    (await client.listTools()).map((t) => t.name),
    ['slack_list_channels'],
  );
  const result = await client.callTool('slack_list_channels', { limit: 2 });
  assert.deepEqual(result.structuredContent, { channels: [{ id: 'C1', name: 'general' }], nextCursor: 'more' });
  console.log('XOPC_PI_MCP_OK');
} finally {
  await client.close();
}
