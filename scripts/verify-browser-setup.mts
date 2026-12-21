// Isolated real-Chrome smoke test. Enrollment/native-host/Realtime transport use a test adapter;
// the setup service, Agent tools, extension CDP relay and demo are production code.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { serve } from '@hono/node-server';
import { build } from 'esbuild';
import type { BrowserContext } from 'playwright-core';
const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
import { type BrowserActionInput, type BrowserControlResult } from '@xopcai/browser-control-contract';

import { seedTestAgentCatalog } from '../src/agent-catalog/test-support.js';
import { createXopcUseTool } from '../src/agent/tools/xopc-use-tool.js';
import { BrowserSetupService } from '../src/browser/setup/service.js';
import { readBrowserSetup } from '../src/browser/setup/repository.js';
import { ConfigSchema } from '../src/config/schema.js';
import type { EndpointToolRuntime } from '../src/endpoint-tools/index.js';
import { createHonoApp } from '../src/gateway/hono/app.js';
import type { GatewayService } from '../src/gateway/service.js';
import { openXopcDatabase, closeXopcDatabase } from '../src/storage/sqlite/connection.js';
import { createConversation } from '../src/storage/sqlite/conversation-repository.js';

const directory = await mkdtemp(join(tmpdir(), 'xopc-browser-live-'));
process.env.XOPC_STATE_DIR = directory;
let context: BrowserContext | undefined;
let gateway: ReturnType<typeof serve> | undefined;
try {
  openXopcDatabase({ path: join(directory, 'xopc.db') });
  seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace: directory }] });
  const conversation = createConversation({ agentId: 'main' }, directory);
  const extension = join(directory, 'extension'); await mkdir(extension);
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'xopc isolated Browser setup test', version: '1.0',
    background: { service_worker: 'worker.js', type: 'module' }, permissions: ['debugger', 'tabs', 'tabGroups', 'storage'], host_permissions: ['<all_urls>'] }));
  await build({ stdin: { contents: `import {executeExtensionRelayInput, wrapRelayResult} from ${JSON.stringify(resolve('packages/browser-ext/src/cdp-relay.ts'))}; globalThis.runBrowserCommand = async input => wrapRelayResult(input.action, await executeExtensionRelayInput(input));`, resolveDir: process.cwd() },
    bundle: true, format: 'esm', platform: 'browser', outfile: join(extension, 'worker.js') });
  context = await chromium.launchPersistentContext(join(directory, 'profile'), { channel: 'chromium', headless: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const send = async (input: BrowserActionInput): Promise<BrowserControlResult> => {
    return await worker.evaluate(async input => {
      const host = globalThis as unknown as { runBrowserCommand: (input: BrowserActionInput) => Promise<BrowserControlResult> };
      return host.runBrowserCommand(input);
    }, input);
  };
  const endpoint = { endpointId: 'chrome-live', principalId: 'device-live', displayName: 'Isolated Chrome', kind: 'browser', appVersion: 'test', tools: [{ descriptor: { name: 'browser.control' } }] };
  const auth = { mode: 'token' as const, token: crypto.randomUUID() };
  let config = ConfigSchema.parse({ gateway: { bind: 'loopback', auth }, browser: { enabled: false, driver: { kind: 'extension' } } });
  const setupService = new BrowserSetupService({ getConfig: () => config, saveConfig: async next => { config = next; return { saved: true }; },
    verificationOrigin: () => base,
    endpoints: { registry: { list: () => [endpoint], getTool: () => ({ revision: 1 }) },
      invocations: { invoke: async ({ arguments: { input } }: { arguments: { input: BrowserActionInput } }) =>
        ({ content: [{ type: 'json', value: await send(input) }] }) } } as unknown as EndpointToolRuntime,
    canUseBrowser: () => true, prepare: async () => ({}), doctor: async () => ({ installed: true, nativeHost: { installed: true } }), open: async () => ({}),
  });
  const service = { get currentConfig() { return config; }, getResolvedAuth: () => auth, getEffectiveListenPort: () => 18790,
    get browserSetup() { return setupService; }, getExtensionLoader: () => null, isGatewayReady: () => true, getHealth: () => ({ status: 'healthy' }) } as unknown as GatewayService;
  const app = createHonoApp({ service });
  gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!gateway.listening) await once(gateway, 'listening');
  const address = gateway.address(); assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const request = async (action: string, args: Record<string, unknown> = {}) => {
    const response = await fetch(`${base}/api/browser/setup`, { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: conversation.key, action, ...args }) });
    const data = await response.json() as { payload: { id: string; revision: number }; error?: unknown };
    assert(response.ok, JSON.stringify(data)); return data.payload;
  };
  const product = createXopcUseTool({ getBrowserSetupService: () => setupService, getCurrentAgentId: () => 'main', getCurrentConversationId: () => conversation.key });
  const started = await product.execute('start', { mode: 'browser_setup', command: 'start' }, undefined as never, undefined as never);
  const setupId = (started.details.result as { id: string }).id;
  const current = readBrowserSetup(setupId)!;
  await request('approve', { setupId, expectedRevision: current.revision });
  await request('prepare', { setupId });
  let ready = readBrowserSetup(setupId)!;
  await request('begin_verification', { setupId, endpointId: endpoint.endpointId, expectedRevision: ready.revision });
  ready = readBrowserSetup(setupId)!;
  assert.equal(ready.state, 'completed', JSON.stringify(setupService.view(ready)));
  assert(ready.attempt?.released);
  assert.equal(context.pages().filter(p => p.url().includes('browser-setup-test')).length, 0);
  const report = { ok: true, browser: await context.browser()?.version(), checks: setupService.view(ready).checks,
    coverage: ['authenticated lazy Gateway route', 'xopc_use start', 'pinned Chrome extension CDP relay', 'real demo DOM read/click/fill', 'verified session release'],
    boundaries: ['isolated controller transport adapter; production enrollment/native host/Realtime and a live language model are not exercised', 'installation helpers are covered separately; this smoke loads the isolated test extension through Chromium launch flags'] };
  const output = resolve(process.env.XOPC_BROWSER_SETUP_REPORT || '/tmp/xopc-browser-setup-live.json');
  await writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ...report, output }));
} finally {
  await context?.close();
  gateway?.closeAllConnections(); if (gateway) await new Promise<void>(r => gateway!.close(() => r()));
  closeXopcDatabase();
  await rm(directory, { recursive: true, force: true });
}

// Gateway modules own background timers; this standalone verifier must not outlive its isolated state.
process.exit(0);
