import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserSessionManager } from '../../src/browser/engine/browser-session-manager.js';
import { BrowserConfigSchema } from '../../src/config/schema.js';

const executablePath = process.env.XOPC_BENCH_CHROMIUM_PATH;
const output = process.env.XOPC_BENCH_OUTPUT;
const repetitions = Number(process.argv[2] ?? 12);
assert(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 100, 'Use 1–100 repetitions.');
const config = BrowserConfigSchema.parse({
  driver: { kind: 'playwright', headless: true, executablePath },
  observation: { maxNodes: 180, maxCharacters: 12_000, visualFallback: false },
  limits: { actionTimeoutMs: 7_000, sessionTimeoutMs: 60_000 },
  security: { allowedPrivateHosts: ['127.0.0.1'] },
});

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  const pages: Record<string, [string, string]> = {
    '/directory': ['Directory', Array.from({ length: 60 }, (_, index) =>
      `<a href="/reference">Reference ${index + 1}</a><br>`).join('')],
    '/reference': ['Reference 42', '<button>Reference details</button>'],
    '/form': ['Draft form', `<label for="name">Name</label><input id="name">
      <button onclick="result.textContent='Saved '+document.querySelector('#name').value">Save draft</button><button id="result">Unsaved</button>`],
    '/filters': ['Catalog', `<label for="region">Region</label>
      <select id="region"><option value="all">All</option><option value="eu">Europe</option></select>
      <label><input type="checkbox" onchange="result.textContent=region.value==='eu'&&this.checked?'Europe available':'Unfiltered'">Available only</label>
      <button id="result">Unfiltered</button>`],
    '/delayed': ['Delayed', '<button onclick="setTimeout(()=>this.textContent=\'Ready\',350)">Start</button>'],
    '/storage': ['Storage', `<button id="status"></button><script>
      if (location.search) { localStorage.setItem('private', 'alpha'); document.cookie='poc=alpha; path=/'; }
      document.querySelector('#status').textContent=(localStorage.getItem('private') ?? 'empty')+' '+(document.cookie || 'empty');
      </script>`],
  };
  const page = pages[url.pathname];
  if (!page) { response.writeHead(404).end(); return; }
  response.end(`<!doctype html><meta charset="utf-8"><title>${page[0]}</title>${page[1]}`);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
const root = await mkdtemp(join(tmpdir(), 'xopc-browser-timing-'));
process.env.XOPC_STATE_DIR = root;
const runtime = new BrowserSessionManager({ getConfig: () => config, navigationOrigin: base });
const cases = [
  ['/directory', 'await page.getByText("Reference 42").click(); return await page.title();', 'Reference 42'],
  ['/form', 'await page.getByLabel("Name").fill("中文 Ada"); await page.getByText("Save draft").click(); return await page.textContent("#result");', 'Saved 中文 Ada'],
  ['/filters', 'await page.getByLabel("Region").selectOption("eu"); await page.getByLabel("Available only").check(); return await page.textContent("#result");', 'Europe available'],
  ['/delayed', 'await page.getByText("Start").click(); return await page.getByText("Ready").textContent();', 'Ready'],
  ['/reference', 'await page.newTab(); await page.closeTab(); return await page.title();', 'Reference 42'],
] as const;
const samples = [];
try {
  const execute = async (id: string, path: string, code: string) => {
    const result = await runtime.executeScript(id, { code: `await page.goto(${JSON.stringify(base + path)}); ${code}` });
    assert(result.ok, result.text);
    return result.value;
  };
  assert.equal(await execute('main', '/storage?write', 'return await page.textContent("#status");'), 'alpha poc=alpha');
  assert.equal(await execute('other', '/storage', 'return await page.textContent("#status");'), 'empty empty');
  for (let i = 0; i < repetitions; i++) {
    for (const [path, code, expected] of cases) {
      const start = performance.now();
      assert.equal(await execute('main', path, code), expected);
      samples.push({ path, durationMs: Math.round(performance.now() - start) });
    }
  }
  const report = JSON.stringify({ repetitions, samples, isolated: true });
  if (output) await writeFile(output, report);
  console.log(report);
} finally {
  await runtime.shutdown();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
