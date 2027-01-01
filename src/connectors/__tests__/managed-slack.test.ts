import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { browserLink, ConnectOAuth } from '../../auth/oauth/connect.js';
import type { Config } from '../../config/schema.js';
import { advanceManaged, connectClient, managedNeed } from '../managed-slack.js';

const issuer = 'https://console.example';
const resource = 'https://connect.example/v1';
const endpoint = { issuer, resource, platformId: 'test' };
const discovery = { platformId: 'test', capabilities: { connectors: true }, endpoints: { controlApi: issuer + '/api/v1', authorizationServer: issuer } };
const config = { platform: { mode: 'connected', discovery } } as Config;
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('rejects mismatched discovery and browser origins before disclosing credentials', async () => {
  vi.stubEnv('XOPC_CONNECT_SLACK', '1');
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    schemaVersion: '1', platformId: 'other', authorizationServer: issuer, rest: resource, features: ['managed'],
  }));
  await expect(connectClient(config)).rejects.toThrow('mismatch');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(() => browserLink(issuer + '@attacker.example/oauth/device', issuer, '/oauth/device')).toThrow();
});

it('isolates grants, rotates once after a 401 and pins a multi-account choice across rechecks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xopc-connect-'));
  vi.stubEnv('XOPC_CONNECT_SLACK', '1');
  vi.stubEnv('XOPC_CREDENTIALS_DIR', directory);
  let refreshes = 0;
  let epoch = 2;
  const auth = new ConnectOAuth(endpoint, undefined, AbortSignal.timeout(10000));
  const grant = { refresh_token: 'rotate', expires_in: 3600, scope: 'offline_access connectors:execute connectors:manage connectors:read' };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/discovery')) return Response.json({
      schemaVersion: '1', platformId: 'test', authorizationServer: issuer, rest: resource, features: ['managed'],
    });
    if (url.endsWith('/device_authorization')) return Response.json({
      verification_uri_complete: issuer + '/oauth/device?user_code=code', device_code: 'device', interval: 0.001, expires_in: 60,
    });
    if (url.endsWith('/token')) {
      const form = init!.body as URLSearchParams;
      expect(form.get('resource')).toBe(resource);
      if (form.has('refresh_token')) refreshes++;
      return Response.json({ ...grant, access_token: refreshes ? 'new' : 'old' });
    }
    if (new Headers(init!.headers).get('authorization') === 'Bearer old') return new Response(null, { status: 401 });
    if (url.endsWith('/connections')) return Response.json({ items: ['A', 'B'].map(connectionId => ({
      connectionId, account: { label: 'Team', teamId: connectionId, userId: 'U' }, connectorId: 'slack',
      backend: 'xopc_connect', epoch, status: 'active', capabilities: { 'channels.list': { state: 'ready' } },
    })) });
    expect(url).toBe(resource + '/tools?connectionId=B');
    return Response.json({ items: [{ name: 'slack_list_channels', effect: 'read', approval: 'never', delivery: 'standard', revision: 'v2' }] });
  });
  try {
    const { attempt } = await auth.start();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(await auth.poll(attempt.id)).toBe('connected');
    expect(await new ConnectOAuth(endpoint, 'other', auth.signal).token()).toBeUndefined();
    const [need] = await Promise.all([managedNeed(config), managedNeed(config)]);
    expect(refreshes).toBe(1);
    expect(need.managed?.stage).toBe('choose');
    const selected = await advanceManaged(config, need, { action: 'select_account', accountId: 'B', idempotencyKey: 'choice' });
    expect(selected.need.connectionId).toBe('B');
    epoch++;
    const changed = await advanceManaged(config, selected.need, { action: 'check', idempotencyKey: 'verify' });
    expect(changed.need.connectionId).toBeUndefined();
    expect(changed.need.managed?.failure).toBe('changed');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
