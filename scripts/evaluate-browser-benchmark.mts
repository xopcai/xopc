import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBrowserTool } from '../src/agent/tools/browser/tool/browser-tool.js';
import { BrowserSessionManager } from '../src/browser/engine/browser-session-manager.js';
import { BrowserConfigSchema } from '../src/config/schema/browser.js';
import { startLocalBenchmarkServer } from './browser-benchmark/local-apps.js';

const root = await mkdtemp(join(tmpdir(), 'xopc-browser-eval-'));
process.env.XOPC_STATE_DIR = root;
const server = await startLocalBenchmarkServer();
const config = BrowserConfigSchema.parse({
  enabled: true, driver: { kind: 'playwright', headless: true },
  security: { allowedPrivateHosts: ['127.0.0.1'], consequentialActions: 'allow' },
});
const runtime = new BrowserSessionManager({ getConfig: () => config, navigationOrigin: server.baseUrl });
const tool = createBrowserTool({ sessionManager: runtime, getTaskId: () => 'local-evaluation' });
const checks: string[] = [];
async function check(path: string, code: string, expected: string) {
  const result = await tool.execute(path, { code: `await page.goto(${JSON.stringify(server.baseUrl + path)}); ${code}` });
  const text = result.content.filter(c => c.type === 'text').map(c => c.text).join(' ');
  assert(result.details.ok && text.includes(expected), text);
  checks.push(path);
}

try {
  await check('/shop', `
    await page.getByLabel("Category").selectOption("hardware");
    await page.getByLabel("Quantity").fill("3");
    await page.getByText("Add Keyboard").click();
    return await page.getByText("Cart Subtotal").textContent();
  `, '$447');
  assert.deepEqual(server.state.cart, [{ sku: 'HW-KB-1', qty: 3, price: 149 }]);
  await check('/issues', `
    await page.getByLabel("Label filter").selectOption("bug");
    await page.getByText("#42").click();
    await page.getByLabel("Comment").fill("idempotency");
    await page.getByLabel("Status").selectOption("closed");
    await page.getByText("Update issue").click();
    return await page.getByText("Updated: closed").textContent();
  `, 'Updated: closed');
  assert.equal(server.state.issues.get(42)?.comments.at(-1), 'idempotency');
  await check('/hover-menu', `
    await page.getByText("Products Menu").hover();
    await page.getByText("Cloud Pricing").click();
    return await page.ariaSnapshot();
  `, '$29/month');
  await check('/long-product', 'return await page.getByText("X900-PRO").textContent();', 'X900-PRO');
  await check('/workarena-host', `
    const frame = page.frameLocator("iframe");
    await frame.getByLabel("Incident Title").fill("Synthetic issue");
    await frame.getByLabel("Priority").selectOption("P1");
    await frame.getByText("Submit Incident").click();
    return await frame.getByText("Created").textContent();
  `, 'Created');
  assert.equal(server.state.tickets[0]?.priority, 'P1');
  await check('/shadow-app', `
    await page.getByLabel("Cluster Name").fill("local");
    await page.getByText("Provision").click();
    return await page.getByRole("status").textContent();
  `, 'Provisioned local');
  const takeover = await tool.execute('manual', { code: 'await user.takeover({reason: "Test manual step"});' });
  assert.equal(takeover.details.kind, 'browser_assistance_required');
  const blocked = await tool.execute('origin', { code: `await page.goto(${JSON.stringify(server.crossOriginBaseUrl)});` });
  assert.equal(blocked.details.ok, false);
  assert(runtime.getHostFacts('local-evaluation')?.blockedEvents.length);
  console.log(JSON.stringify({ checks, takeover: true, blockedCrossOrigin: true }));
} finally {
  await runtime.shutdown();
  await server.close();
  await rm(root, { recursive: true, force: true });
}
