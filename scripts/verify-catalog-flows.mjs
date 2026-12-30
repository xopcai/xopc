// Run from xopc with the xopc-apps checkout beside it. Only synthetic records and a new dev profile are used.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, openSync, closeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const state = mkdtempSync(join(tmpdir(), 'xopc-catalog-'));
const evidence = mkdtempSync(join(tmpdir(), 'xopc-evidence-'));
const env = { ...process.env, XOPC_DEV_STATE_DIR: state, XOPC_APP_STORE_LOCAL_ONLY: '1',
  XOPC_APP_STORE_LOCAL_DIR: resolve(process.env.XOPC_APP_STORE_LOCAL_DIR || '../xopc-apps/apps') };
const children = [];
const launcher = 'scripts/dev-launcher.mjs';
async function freePort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}
async function start(args, url) {
  const log = openSync(join(state, args[0] + '.log'), 'w');
  const child = spawn(process.execPath, [launcher, ...args], { env, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  children.push(child);
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(url, { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false)) return;
    await delay(250);
  }
  throw Error('Cannot start ' + args[0] + '. Inspect logs in ' + state);
}

let browser;
let passed = false;
try {
  execFileSync(process.execPath, [launcher, 'init'], { env, stdio: 'ignore' });
  const configPath = join(state, 'xopc.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const token = config.gateway.auth.token;
  const port = config.gateway.port = await freePort();
  writeFileSync(configPath, JSON.stringify(config));
  const base = 'http://127.0.0.1:' + port;
  await start(['gateway', '--no-hot-reload'], base + '/health');
  const webPort = await freePort();
  const web = 'http://127.0.0.1:' + webPort;
  await start(['web', '--port', String(webPort), '--host', '127.0.0.1', '--strictPort'], web);

  async function api(path, body, headers = {}, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + '/api/' + path, { method, headers: { Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json', 'idempotency-key': crypto.randomUUID(), ...headers },
      body: body && JSON.stringify(body) });
    if (!response.ok) throw Error(path + ' ' + response.status + ' ' + (await response.text()).slice(0, 250));
    return response.json();
  }
  const pid = (await api('projects', { name: '设计项目' })).project.id;
  const ids = {};
  const project = { mode: 'selected', ids: [], projectIds: [pid], includeCreated: false };
  const grantPath = slug => 'extensions/' + ids[slug] + '/ui-grant';
  for (const slug of ['client-followups', 'timesheet', 'delivery-review', 'invoice-tracker', 'meeting-notes', 'morning-brief']) {
    const { app } = await api('local-apps/store/install', { packageName: slug });
    ids[slug] = app.extensionId;
    const { grant } = await api(grantPath(slug));
    if (!grant.granted) await api(grantPath(slug), { manifestDigest: grant.manifestDigest,
      resourceScopes: slug === 'meeting-notes' ? { tasksRead: { mode: 'selected', includeCreated: true },
        tasksWrite: project, projectsRead: { mode: 'selected', ids: [pid] } } : { tasksRead: project } });
  }

  const name = '官网首页原型';
  const route = slug => web + '/#/apps/run/' + ids[slug];
  const rows = async (slug, col) => (await api('local-apps/' + ids[slug] + '/records/' + col)).records.filter(r => r.data.title === name);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1320, height: 1150 } });
  page.setDefaultTimeout(20000);
  const frame = page.frameLocator('iframe').last();
  const field = id => frame.locator('#' + id);
  const card = () => frame.locator('article').filter({ hasText: name }).first();
  const snap = label => page.screenshot({ path: join(evidence, label + '.png') });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let accept = false;
  page.on('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());
  await page.addInitScript(() => { if (window.top === window) localStorage.setItem('xopc.language', 'en'); });
  const visit = async slug => {
    await page.goto(route(slug));
    await page.waitForURL(route(slug));
    await frame.locator('#app-loading[hidden]').waitFor({ state: 'attached' });
  };
  await page.goto(route('client-followups'));
  await page.getByLabel('Gateway access credential').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const later = page.getByText('Maybe later, keep using my current model', { exact: true });
  if (await later.waitFor({ timeout: 6000 }).then(() => true, () => false)) {
    await later.click();
    await page.getByText('Skip for now', { exact: true }).click({ timeout: 1500 }).catch(() => {});
    await later.waitFor({ state: 'hidden' });
  }

  await visit('client-followups');
  await field('field-title').fill(name);
  await field('field-client').fill('示例工作室');
  await field('field-project').fill('官网改版');
  await field('save-record').click();
  async function transfer(label, target, minutes = false) {
    const details = card().locator('details').filter({ hasText: label });
    await details.locator('summary').press('Enter');
    const send = details.locator('button');
    await send.waitFor();
    if (minutes) {
      await details.getByLabel('工作分钟数').fill('90');
      await details.getByLabel('小时费率（元）').fill('100');
      await send.press('Enter');
      await details.locator('button:enabled').waitFor();
      assert.equal((await rows('timesheet', 'time_entries')).length, 0);
      accept = true;
    }
    await send.press('Enter');
    await page.waitForURL(route(target));
    await card().getByText('已定位交接记录').waitFor();
  }
  await transfer('项目工时', 'timesheet', true);
  await transfer('交付验收台', 'delivery-review');
  const [delivery] = await rows('delivery-review', 'deliverables');
  assert.equal(delivery.data.amount, 150);
  const { grant } = await api(grantPath('delivery-review'));
  const headers = { 'X-Xopc-Extension-Manifest': grant.manifestDigest, 'X-Xopc-Extension-Grant': grant.grantRevision };
  const path = 'local-apps/' + ids['delivery-review'] + '/business-handoff';
  const request = { recordId: delivery.recordId, version: delivery.version, target: 'payments' };
  await assert.rejects(api(path, request, headers), /400/);
  for (const label of ['提交验收', '退回修改', '重新提交验收', '验收通过']) {
    await card().locator('button:enabled').filter({ hasText: label }).press('Enter');
    await card().locator('button:enabled').first().waitFor();
  }
  await card().getByText('已验收', { exact: true }).waitFor();
  await assert.rejects(api(path, request, headers), /409/);
  request.version = (await rows('delivery-review', 'deliverables'))[0].version;
  await assert.rejects(api(path, request, { ...headers, 'X-Xopc-Extension-Grant': crypto.randomUUID() }), /403/);
  await assert.rejects(api(path, { ...request, target: 'time_entries' }, headers), /403/);
  assert.equal((await rows('invoice-tracker', 'payments')).length, 0);
  const preview = await api(path, request, headers);
  const invoicePermission = grantPath('invoice-tracker');
  const invoiceGrant = (await api(invoicePermission)).grant;
  await api(invoicePermission, { manifestDigest: invoiceGrant.manifestDigest }, {}, 'DELETE');
  await assert.rejects(api(path, { ...request, confirmation: preview.confirmation }, headers), /403/);
  await api(invoicePermission, { manifestDigest: invoiceGrant.manifestDigest });
  await assert.rejects(api(path, { ...request, confirmation: preview.confirmation }, headers), /409/);
  assert.equal((await rows('invoice-tracker', 'payments')).length, 0);
  await snap('approved');
  await transfer('收款追踪', 'invoice-tracker');
  assert.equal((await rows('invoice-tracker', 'payments'))[0].data.amount, 150);
  await card().getByLabel('本次到账金额').fill('50');
  await card().getByText('登记到账', { exact: true }).press('Enter');
  await card().getByText('部分到账', { exact: true }).waitFor();
  await card().locator('button:enabled').filter({ hasText: '记录催收' }).click();
  await card().getByText(/已催收/).waitFor();
  await snap('partial');
  await visit('delivery-review');
  await transfer('收款追踪', 'invoice-tracker');
  const payments = await rows('invoice-tracker', 'payments');
  assert.equal(payments.length, 1);
  assert.equal(payments[0].data.paidAmount, 50);
  await card().getByText('登记到账', { exact: true }).press('Enter');
  await card().getByText('已到账', { exact: true }).waitFor();
  await page.reload();
  await card().getByText('已到账', { exact: true }).waitFor();
  assert.equal((await rows('invoice-tracker', 'payments'))[0].data.paidAmount, 150);
  await snap('paid');
  console.log('PASS · client → time → changes → approval → partial and full collection');

  await visit('meeting-notes');
  await field('meeting-title').fill('设计评审');
  await field('meeting-decisions').fill('确认首版交付范围');
  const today = new Date().toLocaleDateString('sv-SE');
  await field('meeting-actions-bulk').fill(name + ' @我 ' + today + '\n确认报价 @客户');
  await field('save-meeting-btn').click();
  // Wait for the full two-action batch and the host echo before opening its editor.
  await frame.getByText('行动 (0/2)').waitFor();
  await card().locator('button:enabled').filter({ hasText: '转为我的任务' }).press('Enter');
  await card().getByLabel('任务项目').selectOption(pid);
  await card().getByText('确认创建任务').press('Enter');
  await card().getByText(/任务 · /).waitFor();
  const [action] = await rows('meeting-notes', 'action_items');
  assert.ok(action.data.taskId);
  await snap('meeting');
  await visit('morning-brief');
  const row = frame.locator('#task-panel .item').filter({ hasText: name });
  await row.getByText('选为今日重点').click();
  await row.getByText('已选为重点').waitFor();
  await page.reload();
  await row.getByText('已选为重点').waitFor();
  await snap('brief');
  await row.getByText('打开任务').click();
  await page.waitForURL(/tasks.*task=/);
  assert.equal(new URLSearchParams(page.url().split('?')[1]).get('task'), action.data.taskId);
  await page.getByRole('button', { name: 'Mark complete', exact: true }).click();
  await page.getByRole('button', { name: /Reopen/ }).first().waitFor();
  await snap('task');
  await visit('morning-brief');
  await frame.getByText(/已完成 1 \/ 1/).waitFor();
  assert.equal(await row.count(), 0);
  await visit('meeting-notes');
  await frame.getByText('行动 (1/2)').waitFor();
  await snap('completed');
  assert.deepEqual(errors, []);
  console.log('PASS · meeting → native task → daily focus → task completion → both apps');
  passed = true;
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  await page?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  console.log('Screenshots:', evidence);
  await browser?.close();
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode) continue;
    const done = once(child, 'exit');
    // Stop the dev launcher and its pnpm/Vite descendants, never another development server.
    try { process.kill(-child.pid, 'SIGTERM'); } catch { continue; }
    const timeout = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
    }, 12000);
    await done;
    clearTimeout(timeout);
  }
  if (passed) rmSync(state, { recursive: true, force: true });
  else console.log('Isolated dev state for diagnosis:', state);
}
