import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { createBrowserSession } from '../../../../storage/sqlite/browser-session-repository.js';
import { DurableState } from '../../../../storage/sqlite/durable-state.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/connection.js';
import { createHonoApp } from '../../app.js';
import type { GatewayService } from '../../../service.js';

const mocks = vi.hoisted(() => ({ connect: vi.fn(), render: vi.fn() }));
vi.mock('../../../../connectors/managed-slack.js', async original => ({ ...await original<typeof import('../../../../connectors/managed-slack.js')>(), connectClient: mocks.connect, connectEnabled: () => true }));
vi.mock('../../../../connectors/slack-private-view.js', () => ({ renderSlackPrivateView: mocks.render }));

it('limits Slack search to a pinned local browser, transcript, account and one user gesture', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-slack-view-'));
  resetXopcDatabaseSingletonForTest();
  const database = openXopcDatabase({ path: join(dir, 'test.db') });
  const auth = { mode: 'token' as const, token: 'test-private-token' };
  const service = {
    getResolvedAuth: () => auth, currentConfig: ConfigSchema.parse({}),
    endpointTools: { registry: { list: () => [], get: () => undefined } },
    realtime: { disconnectPrincipal: () => {} }, voiceRealtime: { disconnectPrincipal: () => {} },
    noteRecordingLiveStreams: { disconnectPrincipal: () => {} }, getExtensionLoader: () => null,
    isGatewayReady: () => true, getHealth: () => ({ status: 'healthy' }),
  } as unknown as GatewayService;
  const gateway = serve({ fetch: createHonoApp({ service }).fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!gateway.listening) await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const origin = 'http://127.0.0.1:' + address.port;
    const base = origin + '/api/connectors/managed/slack-private/';
    const browser = createBrowserSession(auth);
    const conversation = createConversation({ agentId: 'main', sourceChannel: 'webchat', sourceChatId: 'owner',
      routing: { agentId: 'main', source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' } });
    const conversationId = conversation.key;
    const file = join(dir, 'fake.pem');
    writeFileSync(file, 'fake');
    for (const name of ['CA', 'CERT', 'KEY']) vi.stubEnv('XOPC_SLACK_PRIVATE_' + name + '_FILE', file);
    vi.stubEnv('XOPC_SLACK_PRIVATE_BROWSER', browser.sessionId);
    vi.stubEnv('XOPC_SLACK_PRIVATE_CONVERSATION', conversationId);
    const headers = { origin, cookie: 'xopc-local-session=' + browser.token, 'sec-fetch-site': 'same-origin',
      'sec-fetch-dest': 'empty', 'x-xopc-conversation': conversationId };
    const available = () => fetch(base + 'available', { method: 'POST', headers });
    expect((await fetch(base + 'available', { method: 'POST' })).status).toBe(401);
    expect(await (await available()).json()).toEqual({ enabled: false });
    vi.stubEnv('XOPC_SLACK_PRIVATE_ENABLED', '1');
    expect(await (await available()).json()).toEqual({ enabled: true });
    const bindings = new DurableState('hosted-share-bindings');
    bindings.set('test', { transcriptId: conversation.transcriptId, revoked: false });
    expect(await (await available()).json()).toEqual({ enabled: false });
    bindings.delete('test');
    const connectionId = randomUUID();
    const entry = { connectorId: 'slack', backend: 'xopc_connect', connectionId, status: 'active', epoch: 1,
      account: { teamId: 'T1', userId: 'U1', label: 'Test' },
      capabilities: { 'messages.search.public': { state: 'unavailable', reason: 'private_view_required' } } };
    const attemptId = randomUUID();
    let needsScope = false;
    const request = vi.fn(async (path: string, _schema: unknown, body?: unknown) => {
      if (path === '/authorizations') {
        expect(body).toEqual({ connectorId: 'slack', connectionId, capabilities: ['channels.list', 'messages.search.public'] });
        return { attemptId, status: 'pending', authorizationUrl: 'https://console.test/api/v1/connectors/slack/start' };
      }
      if (path === '/authorizations/' + attemptId) return { attemptId, status: 'awaiting_confirmation', account: entry.account };
      if (path === '/authorizations/' + attemptId + '/confirm') {
        expect(body).toEqual({ teamId: 'T1', userId: 'U1' });
        needsScope = false;
        entry.epoch++;
        return { status: 'succeeded', attemptId, connectionId };
      }
      return { items: [needsScope ? { ...entry, capabilities: { 'messages.search.public': { state: 'needs_scope' } } } : entry] };
    });
    mocks.connect.mockResolvedValue({ state: { grant: 'grant', backendId: 'local' }, request,
      oauth: { endpoint: { issuer: 'https://console.test' }, token: async () => ({ grant: 'grant', access_token: 'fake' }) } });
    const proof = { conversationId, connectionId, action: 'render', epoch: '1', nonce: randomUUID() };
    const gesture = (user = '?1') => new Promise<{ status?: number }>((resolve, reject) => {
      const req = httpRequest(base + 'gesture', { method: 'POST',
        headers: { ...headers, 'sec-fetch-user': user, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe',
          'content-type': 'application/x-www-form-urlencoded' } }, res => {
        res.resume();
        resolve({ status: res.statusCode });
      });
      req.on('error', reject);
      req.end(new URLSearchParams(proof).toString());
    });
    const search = (extra = {}) => fetch(base + 'request', { method: 'POST', headers: { ...headers, ...extra,
      'content-type': 'application/json' }, body: JSON.stringify({ ...proof, epoch: Number(proof.epoch), query: 'fixture' }) });
    expect((await gesture('?0')).status).toBe(403);
    expect((await search()).status).toBe(403);
    expect((await gesture()).status).toBe(200);
    expect((await search({ authorization: 'Bearer ' + auth.token })).status).toBe(403);
    expect((await search({ cookie: 'xopc-local-session=' + createBrowserSession(auth).token })).status).toBe(403);
    mocks.render.mockResolvedValue({ items: [], hasMore: false });
    const result = await search();
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).toEqual({ items: [], hasMore: false });
    expect((await search()).status).toBe(403);
    expect(mocks.render).toHaveBeenCalledTimes(1);
    if (process.env.XOPC_TEST_PRIVATE_CHROMIUM === '1') {
      needsScope = true;
      const { chromium } = await import('playwright-core');
      const { build } = await import('esbuild');
      const bundle = await build({
        stdin: { loader: 'tsx', resolveDir: join(process.cwd(), 'web'), contents: `
          import {createRoot} from 'react-dom/client';
          import {SlackPrivateDialog} from './src/features/chat/connections/slack-private-dialog';
          const root = createRoot(document.getElementById('root'));
          root.render(<SlackPrivateDialog zh={false} conversationId="${conversationId}" onClose={() => root.unmount()} />);
        ` },
        alias: { '@': join(process.cwd(), 'web/src') }, jsx: 'automatic', bundle: true, write: false,
        define: { 'process.env.NODE_ENV': '"production"' },
      });
      const instance = await chromium.launch({ headless: true });
      try {
        const tab = await instance.newPage();
        tab.setDefaultTimeout(4500);
        await tab.context().addCookies([{ name: 'xopc-local-session', value: browser.token, url: origin, httpOnly: true }]);
        await tab.route(origin + '/fixture', route => route.fulfill({ contentType: 'text/html',
          body: '<!doctype html><html><body><div id="root"></div></body></html>' }));
        await tab.clock.install();
        await tab.goto(origin + '/fixture');
        await tab.addScriptTag({ content: bundle.outputFiles[0].text });
        const targets = new Set<string>();
        const expectFreshTarget = async () => {
          const target = await tab.locator('form').getAttribute('target');
          expect(target).toBeTruthy();
          expect(target).toBe(await tab.locator('iframe').getAttribute('name'));
          expect(targets.has(target!)).toBe(false);
          targets.add(target!);
        };
        await tab.getByRole('button', { name: 'Request search access' }).waitFor();
        await expectFreshTarget();
        await tab.getByRole('button', { name: 'Request search access' }).click();
        await tab.getByRole('button', { name: 'Check authorization' }).click();
        await tab.getByRole('button', { name: 'Confirm account update' }).waitFor();
        await expectFreshTarget();
        await tab.getByRole('button', { name: 'Confirm account update' }).click();
        await tab.getByLabel('Search terms').waitFor();
        expect(needsScope).toBe(false);
        const text = 'marker <b>private</b>';
        mocks.render.mockResolvedValue({ items: [{ author: 'Test', text, postedAt: '2027-01-01T00:00:00Z',
          permalink: 'https://example.slack.com/archives/C1/p1704220800123456' }], hasMore: false });
        await expectFreshTarget();
        await tab.getByLabel('Search terms').fill('private-query');
        await tab.getByRole('button', { name: 'Search', exact: true }).click();
        await tab.getByText(text, { exact: true }).waitFor();
        expect(await tab.locator('article b').count()).toBe(0);
        expect(await tab.evaluate<string>('JSON.stringify([localStorage, sessionStorage, location.href])')).not.toContain('private-query');
        await tab.getByRole('button', { name: 'Clear' }).click();
        await tab.getByText(text).waitFor({ state: 'detached' });
        expect(await tab.getByLabel('Search terms').inputValue()).toBe('');
        const repeat = async () => {
          await expectFreshTarget();
          await tab.getByLabel('Search terms').fill('private-query');
          await tab.getByRole('button', { name: 'Search', exact: true }).click();
          await tab.getByText(text, { exact: true }).waitFor();
        };
        await repeat();
        await tab.clock.fastForward(61000);
        await tab.getByText(text).waitFor({ state: 'detached' });
        await repeat();
        await tab.evaluate(`
          Object.defineProperty(document, 'hidden', { configurable: true, value: true });
          document.dispatchEvent(new Event('visibilitychange'));
        `);
        await tab.getByText(text).waitFor({ state: 'detached' });
        expect(await tab.getByLabel('Search terms').inputValue()).toBe('');
        const stored = await tab.evaluate<string>('JSON.stringify([localStorage, sessionStorage, location.href, history.state])');
        expect(stored).not.toContain('private-query');
        expect(stored).not.toContain(text);
        const files = () => [database.path, database.path + '-wal'].filter(file => existsSync(file)).map(file => readFileSync(file));
        const markers = ['private-query', text, 'https://example.slack.com/archives/C1/p1704220800123456'];
        for (const marker of markers) expect(files().some(bytes => bytes.includes(marker))).toBe(false);
        database.db.exec('CREATE TABLE privacy_scan_control (value TEXT)');
        for (const marker of markers) {
          database.db.prepare('INSERT INTO privacy_scan_control VALUES (?)').run(marker);
          expect(files().some(bytes => bytes.includes(marker))).toBe(true);
        }
      } finally {
        await instance.close();
      }
    }
    proof.epoch = String(entry.epoch);
    proof.nonce = randomUUID();
    await gesture();
    mocks.render.mockImplementationOnce(async () => {
      entry.epoch++;
      return { items: [{ text: 'do-not-release' }] };
    });
    expect(await (await search()).json()).toEqual({ error: 'revision_changed' });
  } finally {
    vi.unstubAllEnvs();
    gateway.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
