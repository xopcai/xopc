import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InMemoryTranscriptRuntime } from '../../agent/embedded/transcript-runtime.js';
import { createBrowserDriver } from '../drivers/create-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { BrowserSubagentRegistry } from '../subagent-registry.js';
import { BrowserConfigSchema } from '../../config/schema.js';
import { EndpointToolRuntime } from '../../endpoint-tools/index.js';

describe('BrowserSubagentRegistry (resumable browser subagent lifecycle)', () => {
  it('saves, retrieves, scopes by parentConversationId, and enforces TTL + LRU', () => {
    let now = 1_000;
    const registry = new BrowserSubagentRegistry(2, 5_000, () => now);
    const rt1 = new InMemoryTranscriptRuntime({ runtimeId: 'child-1', cwd: '/tmp' });
    const rt2 = new InMemoryTranscriptRuntime({ runtimeId: 'child-2', cwd: '/tmp' });
    const rt3 = new InMemoryTranscriptRuntime({ runtimeId: 'child-3', cwd: '/tmp' });

    registry.save({
      resumeId: 'child-1',
      parentConversationId: 'parent-a',
      workspace: '/tmp',
      transcriptRuntime: rt1,
      browserSessionId: 'bs-1',
      lastUrl: 'https://example.com/step1',
    });

    // Cross-conversation access must be denied.
    expect(registry.get('child-1', 'parent-b')).toBeUndefined();
    expect(registry.get('child-1', 'parent-a')?.browserSessionId).toBe('bs-1');

    // LRU eviction when maxEntries (2) exceeded.
    now = 2_000;
    registry.save({ resumeId: 'child-2', parentConversationId: 'parent-a', workspace: '/tmp', transcriptRuntime: rt2 });
    now = 2_500;
    // Touch child-1 so child-2 becomes the LRU entry.
    expect(registry.get('child-1', 'parent-a')).toBeDefined();
    now = 3_000;
    registry.save({ resumeId: 'child-3', parentConversationId: 'parent-a', workspace: '/tmp', transcriptRuntime: rt3 });
    expect(registry.size()).toBe(2);
    expect(registry.get('child-2', 'parent-a')).toBeUndefined();
    expect(registry.get('child-1', 'parent-a')).toBeDefined();

    // TTL expiration.
    now = 10_000;
    expect(registry.get('child-1', 'parent-a')).toBeUndefined();
    expect(registry.size()).toBe(0);
  });
});

describe('PlaywrightDriver Set-of-Mark overlay & ARIA combobox select', () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = '';
  let runtime: BrowserRuntime;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
      <html>
        <head><title>ARIA & SoM Fixture</title></head>
        <body>
          <main>
            <h1>Controls Test</h1>
            <label for="native-sort">Sort</label>
            <select id="native-sort">
              <option value="rel">Relevance</option>
              <option value="price_asc">Price: Low to High</option>
            </select>
            <button id="aria-trigger" role="combobox" aria-haspopup="listbox" aria-expanded="false">Choose Destination</button>
            <ul id="aria-menu" role="listbox" style="display:none">
              <li role="option" data-val="cancun">Cancun, Mexico</li>
              <li role="option" data-val="tulum">Tulum, Mexico</li>
            </ul>
            <p id="selected-out">none</p>
          </main>
          <script>
            const trigger = document.getElementById('aria-trigger');
            const menu = document.getElementById('aria-menu');
            const out = document.getElementById('selected-out');
            const nativeSel = document.getElementById('native-sort');
            nativeSel.addEventListener('change', () => {
              out.textContent = 'native:' + nativeSel.value;
            });
            trigger.addEventListener('click', () => {
              const open = menu.style.display === 'none';
              menu.style.display = open ? 'block' : 'none';
              trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
            });
            menu.querySelectorAll('[role="option"]').forEach((opt) => {
              opt.addEventListener('click', () => {
                trigger.textContent = opt.textContent;
                menu.style.display = 'none';
                out.textContent = 'aria:' + opt.getAttribute('data-val');
              });
            });
          </script>
        </body>
      </html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });
    runtime = new BrowserRuntime({
      createDriver: () => createBrowserDriver(config, new EndpointToolRuntime()),
      getConfig: () => config,
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('selects custom ARIA combobox options, native <select> by visible label, and cleans up SoM overlay after screenshot', async () => {
    const nav = await runtime.execute('conv-som', { action: 'navigate', url: baseUrl });
    if (!nav.ok) throw new Error(`nav failed: ${JSON.stringify(nav.error)}`);
    if (!nav.ok || !nav.receipt.observation) throw new Error('Expected observation');

    // 1. Native <select> matched by visible label instead of internal value attribute.
    const nativeNode = nav.receipt.observation.nodes.find((n) => n.role === 'combobox' && n.name.includes('Sort'));
    expect(nativeNode).toBeDefined();
    const selNative = await runtime.execute('conv-som', {
      action: 'select',
      sessionId: nav.receipt.observation.sessionId,
      revision: nav.receipt.observation.revision,
      ref: nativeNode!.ref,
      value: 'Price: Low to High',
    });
    expect(selNative.ok).toBe(true);
    if (!selNative.ok || !selNative.receipt.observation) throw new Error('Expected native select observation');
    expect(selNative.receipt.observation.textExcerpt).toContain('native:price_asc');

    // 2. Custom ARIA role="combobox" + role="listbox" selection.
    const ariaNode = selNative.receipt.observation.nodes.find((n) => n.name.includes('Choose Destination'));
    expect(ariaNode).toBeDefined();
    const selAria = await runtime.execute('conv-som', {
      action: 'select',
      sessionId: selNative.receipt.observation.sessionId,
      revision: selNative.receipt.observation.revision,
      ref: ariaNode!.ref,
      value: 'Tulum, Mexico',
    });
    expect(selAria.ok).toBe(true);
    if (!selAria.ok || !selAria.receipt.observation) throw new Error('Expected ARIA select observation');
    expect(selAria.receipt.observation.textExcerpt).toContain('aria:tulum');

    // 3. Set-of-Mark screenshot via observe(visual="always") returns JPEG and removes temporary overlay from DOM.
    const visualObs = await runtime.execute('conv-som', {
      action: 'observe',
      sessionId: selAria.receipt.observation.sessionId,
      visual: 'always',
    });
    expect(visualObs.ok).toBe(true);
    if (!visualObs.ok || !visualObs.receipt.observation) throw new Error('Expected visual observation');
    expect(visualObs.receipt.observation.visual?.mimeType).toBe('image/jpeg');
    expect((visualObs.receipt.observation.visual?.data.length ?? 0)).toBeGreaterThan(500);
    // Ensure overlay did not leak into observed DOM nodes or textExcerpt.
    expect(visualObs.receipt.observation.textExcerpt ?? '').not.toContain('__xopc_som_overlay');
  }, 30_000);
});
