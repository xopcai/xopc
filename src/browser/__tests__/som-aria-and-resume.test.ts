import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InMemoryTranscriptRuntime } from '../../agent/embedded/transcript-runtime.js';
import { createBrowserUseTool } from '../../agent/tools/browser/tool/browser-use-tool.js';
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
    server = createServer((req, res) => {
      if (req.url === '/set-login') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': 'xopc_demo_auth=signed-in-user; Path=/; HttpOnly',
        });
        res.end('<main><h1>Signed In</h1></main>');
        return;
      }
      if (req.url === '/check-login') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        const authed = (req.headers.cookie ?? '').includes('xopc_demo_auth=signed-in-user');
        res.end(`<main><h1>${authed ? 'Authenticated Session Active' : 'Guest Session'}</h1></main>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (req.url === '/forum-list') {
        res.end('<main><h1>Most recent posts</h1><article><h2><a href="/first">First post</a></h2><p>First description</p></article><article><h2><a href="/second">Second post</a></h2><p>Second description</p></article></main>');
        return;
      }
      if (req.url === '/long-page' || req.url === '/long-page?dialog') {
        res.end(`<header style="position:sticky;top:0;background:white"><nav><a href="/first">Create item</a></nav></header>
          <main><h1>Inventory</h1><button>Filter inventory</button>
          ${Array.from({ length: 220 }, (_, index) => `<article style="height:100px"><a href="/item/${index}">Item ${index}</a></article>`).join('')}
          </main><footer><nav><a href="/second">Footer help</a></nav></footer>
          ${req.url.endsWith('?dialog') ? '<dialog><button>Dismiss inventory dialog</button></dialog><script>document.querySelector("dialog").showModal()</script>' : ''}`);
        return;
      }
      if (req.url === '/first' || req.url === '/second') {
        res.end(req.url === '/first' ? '<main><h1>First full article</h1></main>' : '<main><h1>Second full article</h1></main>');
        return;
      }
      if (req.url === '/scoped') {
        res.end(`<main><h1>Original article</h1><section aria-hidden="true"><h2>Comments</h2></section>
          <p>${'Article text in the same paragraph. '.repeat(52)}Last sentence in the article.</p>
          <h2><span>Comments</span></h2><p>Comment text from a reader.</p><img alt="Comment attachment"></main>`);
        return;
      }
      if (req.url === '/async-result') {
        res.end(`<main><input aria-label="Search"><button type="button">Lookup</button>
          </main><div id="async-result">Waiting</div><script>
          let writes = 0;
          document.querySelector('button').onclick = () => {
            const count = ++writes;
            // This unrelated request must not block a verified result.
            fetch('/background');
            setTimeout(() => {
              document.querySelector('#async-result').textContent = 'Result: ' + document.querySelector('input').value;
              document.title = 'Lookups: ' + count;
              history.pushState({}, '', '/completed');
            }, 125);
          };
        </script>`);
        return;
      }
      if (req.url === '/background') {
        setTimeout(() => res.end('done'), 2_000);
        return;
      }
      if (req.url === '/filters') {
        res.end(`<main><h1>Reviews</h1><form action="/filtered"><table><thead><tr><th>Nickname</th><th>Product</th><th>Password</th></tr>
          <tr><th><input aria-label="Reviewer"></th><th><input name="product"></th><th><input value="private-value"></th></tr></thead></table>
          <button type="submit">Search</button></form></main>`);
        return;
      }
      if (req.url === '/filtered?product=Fleece') {
        res.end('<main><h1>Filtered reviews</h1><input aria-label="Unchanged field" value="new page"></main>');
        return;
      }
      if (req.url === '/linked-images') {
        res.end(`<main><h1>Featured items</h1>
          <a href="/first"><style>.fixture-style-marker { width: 80px }</style><img alt="First post" width="80" height="30"></a>
          <a href="/first">First post</a>
          <a href="/second" aria-label="Open second post"><img alt="Preview" width="80" height="30"></a>
          <a href="/scoped" title="Open scoped article"><img alt="Hidden preview" hidden><img alt="" width="80" height="30"></a>
          <a href="/scoped?view=image"><img alt="Open article from image" width="80" height="30"></a>
        </main>`);
        return;
      }
      if (req.url === '/results-with-ratings') {
        res.end(`<div role="feed" aria-label="Search results">
          <article><h3>First result</h3><div><span role="img" aria-label="4.2 stars">★★★★★</span> <span>120 reviews</span></div><p>Closes at 18:00</p></article>
          <article><h3>Second result</h3><div><img src="missing.png" alt="4.8 stars" width="36" height="16"> <span>120 reviews</span></div><p>Closes at 18:00</p></article>
          <article><h3>Third result</h3><div><span role="img" aria-label="4.8 stars">★★★★★</span> <span>320 reviews</span></div>
          <span role="img" aria-label="Hidden annotation" aria-hidden="true">Hidden annotation</span></article>
        </div>`);
        return;
      }
      res.end(`<!doctype html>
      <html>
        <head><title>ARIA & SoM Fixture</title></head>
        <body style="margin:0;height:100vh;overflow:hidden;">
          <main style="display:flex;height:100vh;">
            <div style="flex:1;padding:12px;">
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
              <input id="airport-input" role="combobox" aria-label="Where to?" aria-autocomplete="list" />
              <ul id="airport-list" role="listbox" style="display:none">
                <li role="option" data-code="LAX">Los Angeles International (LAX)</li>
              </ul>
              <p id="selected-out">none</p>
            </div>
            <div id="results-feed" role="feed" style="width:320px;height:300px;overflow-y:auto;border:1px solid #ccc;">
              ${Array.from({ length: 18 }, (_, i) => `<div style="height:60px;padding:8px;">Salon #${i + 1} — Downtown Seattle Beauty Studio <span role="img" style="display:inline-block;width:60px;height:14px;" aria-label="4.9 stars ${100 + i} Reviews"></span></div>`).join('')}
            </div>
          </main>
          <script>
            const trigger = document.getElementById('aria-trigger');
            const menu = document.getElementById('aria-menu');
            const out = document.getElementById('selected-out');
            const nativeSel = document.getElementById('native-sort');
            const airportInput = document.getElementById('airport-input');
            const airportList = document.getElementById('airport-list');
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
            airportInput.addEventListener('input', () => {
              airportList.style.display = airportInput.value.length > 0 ? 'block' : 'none';
            });
            airportList.querySelectorAll('[role="option"]').forEach((opt) => {
              opt.addEventListener('click', () => {
                airportInput.value = opt.textContent;
                airportList.style.display = 'none';
                out.textContent = 'airport:' + opt.getAttribute('data-code');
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

  it('extracts all article entries in their displayed order from the main list', async () => {
    expect((await runtime.execute('conv-forum-list', { action: 'navigate', url: `${baseUrl}/forum-list` })).ok).toBe(true);
    const result = await runtime.execute('conv-forum-list', { action: 'extract' });
    if (!result.ok || !result.receipt.extracted) throw new Error('Expected extracted list');
    expect(result.receipt.extracted.text).toMatch(/Most recent posts[\s\S]*First post[\s\S]*First description[\s\S]*Second post[\s\S]*Second description/);
  });

  it('keeps visible navigation controls ahead of offscreen list entries', async () => {
    const owner = 'conv-long-page';
    const result = await runtime.execute(owner, { action: 'navigate', url: `${baseUrl}/long-page` });
    if (!result.ok || !result.receipt.observation) throw new Error('Expected a browser observation');
    const { nodes, revision } = result.receipt.observation;
    const filter = nodes.findIndex(node => node.name === 'Filter inventory');
    const create = nodes.findIndex(node => node.name === 'Create item');
    const offscreen = nodes.findIndex(node => node.name === 'Item 20');
    expect(filter).toBeGreaterThanOrEqual(0);
    expect(create).toBeGreaterThan(filter);
    expect(offscreen).toBeGreaterThan(create);
    expect(nodes.some(node => node.name === 'Footer help')).toBe(false);
    const clicked = await runtime.execute(owner, { action: 'click', revision, ref: nodes[create]!.ref });
    expect(clicked.ok && clicked.receipt.observation?.url).toBe(`${baseUrl}/first`);
  });

  it('keeps native dialog controls ahead of background navigation', async () => {
    const result = await runtime.execute('conv-long-page-dialog', { action: 'navigate', url: `${baseUrl}/long-page?dialog` });
    if (!result.ok || !result.receipt.observation) throw new Error('Expected a browser observation');
    const { nodes } = result.receipt.observation;
    expect(nodes[0]?.name).toBe('Dismiss inventory dialog');
    expect(nodes.some(node => node.name === 'Create item')).toBe(false);
  });

  it('rejects a ref from an earlier document even when a reload produces the same controls', async () => {
    const task = 'conv-stale-document';
    const navigate = () => runtime.execute(task, { action: 'navigate', url: `${baseUrl}/forum-list` });
    const first = await navigate();
    if (!first.ok || !first.receipt.observation) throw new Error('Missing first observation');
    const { nodes, revision, documentId } = first.receipt.observation;
    const firstLink = nodes.find(node => node.name === 'First post' && node.role === 'link');
    if (!firstLink) throw new Error('Missing fixture link');

    const current = await navigate();
    if (!current.ok || !current.receipt.observation) throw new Error('Missing reloaded observation');
    expect(current.receipt.observation.documentId).not.toBe(documentId);
    expect(current.receipt.observation.revision).toBeGreaterThan(revision);
    expect(await runtime.execute(task, { action: 'click', ref: firstLink.ref, revision })).toMatchObject({
      ok: false, error: { code: 'STALE_OBSERVATION' },
    });
    expect(runtime.getLastObservationForTask(task)?.url).toBe(`${baseUrl}/forum-list`);
  });

  it('opens a URL and returns bounded text in one browser tool call', async () => {
    const task = 'conv-navigation-reading';
    const tool = createBrowserUseTool({ getRuntime: () => runtime, getTaskId: () => task });
    const result = await tool.execute('navigate-and-read', { action: 'navigate', url: baseUrl, maxChars: 500 });
    expect(result.details).toMatchObject({ ok: true, receipt: {
      action: 'navigate', observation: { url: `${baseUrl}/` },
      extracted: { url: `${baseUrl}/`, returnedChars: 500, nextOffset: 500, hasMore: true },
    } });
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('Extracted: chars 0-500') }]);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Salon #1') });
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/Current controls \(preview\):[\s\S]*xopc-e\d+ combobox "Sort"/) });
    expect(result.content[0]).not.toMatchObject({ text: expect.stringContaining('Interactive elements:') });
    expect(runtime.getLastObservationForTask(task)?.nodes.length).toBeGreaterThan(0);
  });

  it('reads same-site links in order and rejects a mixed-site batch before navigating', async () => {
    const task = 'conv-page-reading';
    const tool = createBrowserUseTool({ getRuntime: () => runtime, getTaskId: () => task });
    await tool.execute('list', { action: 'navigate', url: `${baseUrl}/forum-list` });
    const blocked = await tool.execute('mixed', { action: 'read_pages', urls: ['/first', 'https://example.com/'] });
    expect(blocked.details).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(runtime.getLastObservationForTask(task)?.url).toBe(`${baseUrl}/forum-list`);

    const read = await tool.execute('read', { action: 'read_pages', urls: ['/first', '/second'] });
    expect(read.details).toMatchObject({ ok: true, pages: [
      { url: `${baseUrl}/first`, text: '# First full article' },
      { url: `${baseUrl}/second`, text: '# Second full article' },
    ] });
    expect(runtime.getLastObservationForTask(task)?.url).toBe(`${baseUrl}/second`);
  });

  it('paginates the full original paragraph before the named visible heading', async () => {
    const task = 'conv-scoped-reading';
    const tool = createBrowserUseTool({ getRuntime: () => runtime, getTaskId: () => task });
    const read = await tool.execute('read', {
      action: 'navigate', url: `${baseUrl}/scoped`, maxChars: 1200, beforeHeading: 'Comments',
    });
    expect(read.details).toMatchObject({ ok: true, receipt: { extracted: { stoppedBeforeHeading: 'Comments', nextOffset: 1200 } } });
    const next = await tool.execute('continue', { action: 'extract', offset: 1200, beforeHeading: 'Comments' });
    expect(next.details).toMatchObject({ ok: true, receipt: { extracted: { hasMore: false, stoppedBeforeHeading: 'Comments' } } });
    expect(next.content[0]).toMatchObject({ text: expect.stringContaining('Last sentence in the article.') });
    expect(next.content[0]).not.toMatchObject({ text: expect.stringMatching(/Comment text from a reader|Comment attachment/) });
  });

  it('names image links from visible labels and keeps markup out of the observation', async () => {
    const task = 'conv-linked-images';
    const result = await runtime.execute(task, { action: 'navigate', url: `${baseUrl}/linked-images` });
    if (!result.ok || !result.receipt.observation) throw new Error('Expected observation');
    const links = result.receipt.observation.nodes.filter(node => node.role === 'link');
    expect(links.map(node => node.name)).toEqual(['First post', 'Open second post', 'Open scoped article', 'Open article from image']);
    expect(JSON.stringify(result.receipt.observation)).not.toMatch(/fixture-style-marker|Hidden preview/);
    const resolved = await runtime.execute(task, { action: 'resolve', semanticTarget: { role: 'link', name: 'Open article from image' } });
    expect(resolved).toMatchObject({ ok: true, receipt: { observation: { nodes: [
      expect.objectContaining({ name: 'Open article from image', href: `${baseUrl}/scoped?view=image` }),
    ] } } });
  });

  it('extracts each result badge beside its review count and preserves repeated details per result', async () => {
    const result = await runtime.execute('conv-rating-results', {
      action: 'navigate', url: `${baseUrl}/results-with-ratings`, maxChars: 1200,
    });
    expect(result).toMatchObject({ ok: true, receipt: { extracted: { text: [
      '### First result', '[img: 4.2 stars] 120 reviews', 'Closes at 18:00',
      '### Second result', '[img: 4.8 stars] 120 reviews', 'Closes at 18:00',
      '### Third result', '[img: 4.8 stars] 320 reviews',
    ].join('\n') } } });
  });

  it('exposes an unlabeled filter’s table column while preserving native labels and redacting sensitive values', async () => {
    const tool = createBrowserUseTool({ getRuntime: () => runtime, getTaskId: () => 'conv-table-filters' });
    const result = await tool.execute('filters', { action: 'navigate', url: `${baseUrl}/filters`, maxChars: 700 });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('textbox "" context="Table column: Product"') });
    const observed = runtime.getLastObservationForTask('conv-table-filters');
    expect(observed?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Reviewer' }),
      expect.objectContaining({ name: '', description: 'Table column: Password', states: ['sensitive'] }),
    ]));
    expect(JSON.stringify(result)).not.toContain('private-value');
  });

  it('verifies async DOM, URL and title changes with one observation per step despite unrelated traffic', async () => {
    const task = 'conv-targeted-lookup';
    const nav = await runtime.execute(task, { action: 'navigate', url: `${baseUrl}/async-result` });
    if (!nav.ok || !nav.receipt.observation) throw new Error('Expected lookup form');
    const { nodes, revision } = nav.receipt.observation;
    const result = await runtime.execute(task, {
      action: 'sequence', revision,
      steps: [
        { action: 'fill', ref: nodes.find(n => n.name === 'Search')!.ref, value: 'Lemon' },
        { action: 'click', ref: nodes.find(n => n.name === 'Lookup')!.ref },
      ],
      expect: { textIncludes: 'Result: Lemon', titleIncludes: 'Lookups: 1', urlIncludes: '/completed' },
    });
    expect(result).toMatchObject({ ok: true, receipt: { verified: true,
      observation: { revision: revision + 2, title: 'Lookups: 1', textExcerpt: expect.stringContaining('Result: Lemon') },
    } });
    if (result.ok) expect(result.receipt.durationMs).toBeLessThan(1_500);
  });

  it('returns the new observation for navigation on the last sequence step and stops before later inputs', async () => {
    for (const trailingAction of [false, true]) {
      const task = `conv-filter-submit-${trailingAction}`;
      const nav = await runtime.execute(task, { action: 'navigate', url: `${baseUrl}/filters` });
      if (!nav.ok || !nav.receipt.observation) throw new Error('Expected filter form observation');
      const { nodes, revision, sessionId } = nav.receipt.observation;
      const product = nodes.find(node => node.description === 'Table column: Product')!;
      const search = nodes.find(node => node.role === 'button' && node.name === 'Search')!;
      const result = await runtime.execute(task, { action: 'sequence', revision, sessionId, steps: [
        { action: 'fill', ref: product.ref, value: 'Fleece' },
        { action: 'click', ref: search.ref },
        ...(trailingAction ? [{ action: 'fill' as const, ref: product.ref, value: 'Unexpected input' }] : []),
      ] });
      if (trailingAction) expect(result).toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION' } });
      else expect(result).toMatchObject({ ok: true, receipt: { action: 'sequence', observation: { url: `${baseUrl}/filtered?product=Fleece` } } });
      expect(runtime.getLastObservationForTask(task)?.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Unchanged field', value: 'new page' }),
      ]));
    }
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

    // 4. Autocomplete combobox fill commits matching [role="option"] automatically.
    const airportNode = visualObs.receipt.observation.nodes.find((n) => n.name.includes('Where to?'));
    expect(airportNode).toBeDefined();
    const fillAirport = await runtime.execute('conv-som', {
      action: 'fill',
      sessionId: visualObs.receipt.observation.sessionId,
      revision: visualObs.receipt.observation.revision,
      ref: airportNode!.ref,
      value: 'Los Angeles',
    });
    expect(fillAirport.ok).toBe(true);
    if (!fillAirport.ok || !fillAirport.receipt.observation) throw new Error('Expected fill observation');
    expect(fillAirport.receipt.observation.viewport?.scrollHeight ?? 0).toBeGreaterThan(300);

    // 5. Split-pane [role="feed"] auto-scroll when window doesn't scroll.
    const scrolled = await runtime.execute('conv-som', {
      action: 'scroll',
      sessionId: fillAirport.receipt.observation.sessionId,
      revision: fillAirport.receipt.observation.revision,
      deltaY: 400,
    });
    expect(scrolled.ok).toBe(true);
    if (!scrolled.ok || !scrolled.receipt.observation) throw new Error('Expected scroll observation');
    expect(scrolled.receipt.observation.viewport?.scrollY ?? 0).toBeGreaterThan(0);

    // 6. Full structured extract with pagination (offset + maxChars) reads [role="feed"] items in 1 step.
    const ext1 = await runtime.execute('conv-som', {
      action: 'extract',
      sessionId: scrolled.receipt.observation.sessionId,
      offset: 0,
      maxChars: 500,
    });
    expect(ext1.ok).toBe(true);
    if (!ext1.ok || !ext1.receipt.extracted) throw new Error('Expected extracted receipt');
    expect(ext1.receipt.extracted.text).toContain('Salon #1');
    expect(ext1.receipt.extracted.hasMore).toBe(true);
    expect(ext1.receipt.extracted.nextOffset).toBe(500);

    const ext2 = await runtime.execute('conv-som', {
      action: 'extract',
      sessionId: scrolled.receipt.observation.sessionId,
      offset: ext1.receipt.extracted.nextOffset,
      maxChars: 2000,
    });
    expect(ext2.ok).toBe(true);
    if (!ext2.ok || !ext2.receipt.extracted) throw new Error('Expected second extracted receipt');
    expect(ext2.receipt.extracted.text).toContain('Salon #18');
    expect(ext2.receipt.extracted.text).toContain('4.9 stars');
    expect(ext2.receipt.extracted.scroll?.scrollHeight ?? 0).toBeGreaterThan(300);

    // 7. In-page query search on extract returns targeted matches without reading the whole feed.
    const extQuery = await runtime.execute('conv-som', {
      action: 'extract',
      sessionId: scrolled.receipt.observation.sessionId,
      query: 'Salon #15',
    });
    expect(extQuery.ok).toBe(true);
    if (!extQuery.ok || !extQuery.receipt.extracted) throw new Error('Expected query extracted receipt');
    expect(extQuery.receipt.extracted.text).toContain('Salon #15');
    expect(extQuery.receipt.extracted.text).not.toContain('Salon #1\n');
  }, 30_000);

  it('persists cookies across isolated built-in Playwright sessions when storageStatePath is configured', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'xopc-browser-storage-state-'));
    const storageStatePath = join(profileDir, 'storage-state.json');
    const config = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      security: { allowedPrivateHosts: ['127.0.0.1'] },
    });
    const persistentRuntime = new BrowserRuntime({
      createDriver: () => createBrowserDriver(config, new EndpointToolRuntime(), { storageStatePath }),
      getConfig: () => config,
    });
    try {
      const loginRes = await persistentRuntime.execute('conv-login-1', { action: 'navigate', url: `${baseUrl}/set-login` });
      expect(loginRes.ok).toBe(true);
      await persistentRuntime.closeTaskSession('conv-login-1');
      expect(existsSync(storageStatePath)).toBe(true);

      const checkRes = await persistentRuntime.execute('conv-login-2', { action: 'navigate', url: `${baseUrl}/check-login` });
      expect(checkRes.ok).toBe(true);
      if (!checkRes.ok || !checkRes.receipt.observation) throw new Error('Expected observation');
      expect(checkRes.receipt.observation.nodes.some((n) => n.name.includes('Authenticated Session Active'))).toBe(true);
    } finally {
      await persistentRuntime.shutdown();
      rmSync(profileDir, { recursive: true, force: true });
    }
  }, 30_000);
});
