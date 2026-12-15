import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BrowserControlResult } from '@xopcai/browser-control-contract';

import { createBrowserDriver } from '../../src/browser/drivers/create-driver.js';
import { BrowserRuntime } from '../../src/browser/runtime/browser-runtime.js';
import { BrowserConfigSchema } from '../../src/config/schema.js';
import { EndpointToolRuntime } from '../../src/endpoint-tools/index.js';

// Measure from the DOM result to the next click on the same renderer clock.
// A second, unrelated request must neither delay nor trigger that click.
const trials = Number(process.argv[2] ?? 20);
assert(Number.isInteger(trials) && trials > 0 && trials <= 200);
let writes = 0;
let confirmations = 0;
const server = createServer((req, res) => {
  if (req.url === '/background') {
    const timer = setTimeout(() => res.end('done'), 1500);
    res.on('close', () => clearTimeout(timer));
    return;
  }
  if (req.method === 'POST') {
    if (req.url === '/save') writes++;
    if (req.url === '/confirm') confirmations++;
    res.end('ok');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><title>Feedback</title>
    <button id="save">Save draft</button><button id="confirm">Confirm draft</button>
    <p id="status">Idle</p>
    <script>
      let savedAt = null;
      const result = document.querySelector('#status');
      document.querySelector('#save').onclick = async () => {
        void fetch('/background');
        await fetch('/save', { method: 'POST' });
        setTimeout(() => {
          result.textContent = 'Draft saved';
          savedAt = performance.now();
        }, 100);
      };
      document.querySelector('#confirm').onclick = async () => {
        const delay = savedAt === null ? -1 : performance.now() - savedAt;
        await fetch('/confirm', { method: 'POST' });
        result.textContent = 'Confirmed after ' + delay.toFixed(2) + ' ms';
      };
    </script>`);
});
const root = await mkdtemp(join(tmpdir(), 'xopc-feedback-'));
const config = BrowserConfigSchema.parse({
  enabled: true, driver: { kind: 'playwright', headless: true },
  observation: { visualFallback: false },
  security: { allowedPrivateHosts: ['127.0.0.1'], consequentialActions: 'allow' },
});
const runtime = new BrowserRuntime({
  getConfig: () => config,
  createDriver: () => createBrowserDriver(config, new EndpointToolRuntime(), { downloadsDir: root }),
  allowedUploadRoots: [root],
});
function observation(result: BrowserControlResult) {
  if (!result.ok) throw new Error(result.error.code);
  assert(result.receipt.observation);
  return result.receipt.observation;
}
function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { p50: percentile(0.5), p95: percentile(0.95) };
}
try {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const rows = [];
  for (let i = 0; i < trials; i++) {
    const page = observation(await runtime.execute('feedback', {
      action: 'navigate', url: `http://127.0.0.1:${address.port}/?trial=${i}`,
    }));
    const ref = (name: string) => {
      const node = page.nodes.find(n => n.name === name && n.role === 'button');
      assert(node);
      return node.ref;
    };
    const start = performance.now();
    const after = observation(await runtime.execute('feedback', {
      action: 'sequence', revision: page.revision,
      steps: [
        { action: 'click', ref: ref('Save draft'), expect: { textIncludes: 'Draft saved' } },
        { action: 'click', ref: ref('Confirm draft'), expect: { textIncludes: 'Confirmed after' } },
      ],
    }));
    const ms = Number(after.textExcerpt?.match(/Confirmed after ([\d.]+) ms/)?.[1]);
    assert(Number.isFinite(ms) && writes === i + 1 && confirmations === writes, 'Missing result or duplicate write');
    rows.push({ eventToClickMs: ms, sequenceMs: Math.round(performance.now() - start), revisions: after.revision - page.revision });
  }
  console.log(JSON.stringify({ trials, writes, confirmations, eventToClickMs: summary(rows.map(r => r.eventToClickMs)),
    sequenceMs: summary(rows.map(r => r.sequenceMs)), revisions: summary(rows.map(r => r.revisions)), rows }));
} finally {
  await runtime.shutdown();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
