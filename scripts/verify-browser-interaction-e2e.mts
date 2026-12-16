import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Browser, ElectronApplication } from 'playwright-core';
const { chromium, _electron } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');

import { seedTestAgentCatalog } from '../src/agent-catalog/test-support.js';
import { AgentDefaultsSchema } from '../src/agent-config/schema.js';
import { ConfigSchema } from '../src/config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../src/storage/sqlite/connection.js';
import { localConnectionEnvironment, prepareLocalConnectionLayout, withTimeout } from './electron-local-connection-support.mjs';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

const uiRoot = join(process.cwd(), 'dist/gateway/static/root');
await access(join(uiRoot, 'index.html'));

const files = {
  '/one.csv': 'name,total\nfirst,10\n',
  '/two.csv': 'name,total\nsecond,20\n',
};
let submitted = '';
let openedForm = false;
let firstDownloadAt: number | undefined;
let interruptedRequests = 0;
let approvalTargetVisits = 0;
const approvedWrites: string[] = [];
let changedForm = false;
const site = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://fixture.test').pathname;
  if (path === '/') response.setHeader('Set-Cookie', 'xopc_browser_e2e_profile=fixture; Path=/');
  if (path === '/form') openedForm = true;
  if (path === '/form-change-status') {
    response.writeHead(200, { 'Cache-Control': 'no-store' }).end(changedForm ? 'changed' : 'original');
    return;
  }
  if (path === '/approval-target') {
    approvalTargetVisits += 1;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h1>Approved destination</h1>');
    return;
  }
  if (path === '/check' && request.method === 'POST') {
    for await (const chunk of request) submitted += chunk;
    response.writeHead(303, { Location: '/files' }).end();
    return;
  }
  if ((path === '/form-result' || path === '/upload-result') && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    approvedWrites.push(`${path}:${body}`);
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>Fixture receipt</p>');
    return;
  }
  if (path === '/oauth') {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      error: 'invalid_request', error_description: 'redirect_uri is invalid',
    }));
    return;
  }
  if (path === '/broken.csv') {
    interruptedRequests += 1;
    response.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="broken.csv"', 'Content-Length': '8192' });
    response.write('name,total\n');
    setTimeout(() => response.destroy(), 150);
    return;
  }
  const content = files[path as keyof typeof files];
  if (content) {
    firstDownloadAt ??= performance.now();
    response.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${path.slice(1)}"` }).end(content);
    return;
  }
  const page = path === '/standard-form' || path === '/changing-form'
    ? '<form method="post" action="/form-result"><label>Fixture note <input name="note" value="Bound content"></label><button type="submit">Submit fixture</button></form>'
      + (path === '/changing-form' ? `<script>setInterval(async () => {
        if (await (await fetch('/form-change-status')).text() === 'changed') document.querySelector('input').value = 'Changed content';
      }, 150);</script>` : '')
    : path === '/standard-upload'
    ? `<form action="/upload-result"><input aria-label="Fixture upload" type="file" name="file"></form>
       <script>document.querySelector('input').onchange = async e => { await fetch('/upload-result', { method: 'POST', body: await e.target.files[0].text() }); };</script>`
    : path === '/'
    ? '<a href="/form">Open test form</a>'
    : path === '/files' || path === '/partial'
    ? `<p role="status">Fixture accepted</p><a href="/one.csv" download>One CSV</a><a href="/${path === '/partial' ? 'broken' : 'two'}.csv" download>Two CSV</a>`
    : '<form method="post" action="/check"><label>Fixture note <input autofocus name="note"></label></form>';
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Browser interaction fixture</title>${page}`);
});
const siteUrl = await listen(site);

const stages = new Map<string, number>();
const modelErrors: string[] = [];
let lastFixtureToolResult: string | undefined;
let assistanceRequestedAt = 0;
let voluntaryContinuations = 0;
let unblockStoppedModel!: () => void;
const stoppedModelMayFinish = new Promise<void>(resolve => { unblockStoppedModel = resolve; });
let allowAssistance!: () => void;
const browserMayRequestAssistance = new Promise<void>(resolve => { allowAssistance = resolve; });
let unblockModel!: () => void;
const modelMayFinish = new Promise<void>(resolve => { unblockModel = resolve; });
const downloadAction = { action: 'run_script', code: `
  const first = await browser.observe();
  await browser.click(first.nodes.find(n => n.name === 'One CSV').ref);
  const next = await browser.observe();
  await browser.click(next.nodes.find(n => n.name === 'Two CSV').ref);
  return 'Read both download receipts';
` };
const modelRequests: Array<{ scenario: string; hasBrowser: boolean; tools: string[] }> = [];
const model = createServer(async (request, response) => {
  try {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    const history = JSON.stringify(input.messages);
    const previousTool = input.messages?.findLast((message: { role: string }) => message.role === 'tool');
    if (typeof previousTool?.content === 'string') lastFixtureToolResult = previousTool.content.slice(0, 1600);
    const toolNames: string[] = (input.tools ?? []).map((tool: { function?: { name: string } }) => tool.function?.name).filter(Boolean);
    const writeScenario = history.match(/BROWSER_WRITE_(SUBMIT_ALLOW|SUBMIT_DENY|SUBMIT_CHANGED|UPLOAD_ALLOW)_E2E/)?.[1];
    const scenario = !toolNames.length ? '' : writeScenario ?? (history.includes('BROWSER_OAUTH_E2E') ? 'oauth'
      : history.includes('BROWSER_VOLUNTARY_E2E') ? 'voluntary'
        : history.includes('BROWSER_STOP_E2E') ? 'stop'
        : history.includes('BROWSER_APPROVE_E2E') ? 'approve'
        : history.includes('BROWSER_DENY_E2E') ? 'deny'
        : history.includes('BROWSER_PARTIAL_E2E') ? 'partial' : history.includes('BROWSER_HANDOFF_E2E') ? 'handoff' : '');
    const hasBrowser = toolNames.includes('browser_use');
    const browserChild = history.includes('You are an isolated **Browser Subagent**');
    modelRequests.push({ scenario, hasBrowser, tools: toolNames });
    const stage = stages.get(scenario) ?? 0;
    const targetUrl = `${siteUrl.replace('127.0.0.1', 'localhost')}/approval-target`;
    const uploadObservation = (input.messages as Array<{ role: string; content?: unknown }>).findLast(message =>
      message.role === 'tool' && typeof message.content === 'string' && message.content.includes('Fixture upload'))?.content;
    const uploadText = typeof uploadObservation === 'string' ? uploadObservation : '';
    const uploadRevision = Number(uploadText.match(/Revision: (\d+)/)?.[1]);
    const uploadRef = uploadText.split('\n').find(line => line.includes('Fixture upload') && /xopc-e\d+/.test(line))?.match(/xopc-e\d+/)?.[0];
    const uploadAction = { action: 'upload', paths: [join(root, 'fixture-upload.txt')], revision: uploadRevision, ref: uploadRef };
    const submitAction = { action: 'run_script', code: "const page = await browser.observe(); return await browser.click(page.nodes.find(node => node.name === 'Submit fixture').ref);" };
    const actions = writeScenario ? writeScenario === 'UPLOAD_ALLOW'
      ? [{ action: 'navigate', url: `${siteUrl}/standard-upload` }, uploadAction, uploadAction]
      : writeScenario === 'SUBMIT_CHANGED'
        ? [{ action: 'navigate', url: `${siteUrl}/changing-form` }, submitAction, submitAction, submitAction]
        : [{ action: 'navigate', url: `${siteUrl}/standard-form` }, submitAction, submitAction]
      : scenario === 'approve' || scenario === 'deny' ? [
      { action: 'navigate', url: siteUrl },
      { action: 'navigate', url: targetUrl },
      { action: 'navigate', url: targetUrl },
    ] : scenario === 'voluntary' || scenario === 'stop' ? [{ action: 'navigate', url: `${siteUrl}/form` }] : scenario === 'oauth'
      ? [{ action: 'navigate', url: `${siteUrl}/oauth?code=fixture-secret-marker&state=fixture-secret-marker` }]
      : scenario === 'partial' ? [{ action: 'navigate', url: `${siteUrl}/partial` }, downloadAction, { action: 'observe' }] : [
          { action: 'navigate', url: siteUrl },
          { action: 'run_script', code: `const page = await browser.observe(); return await browser.click(page.nodes.find(node => node.name === 'Open test form').ref);` },
          { action: 'request_user', reason: 'Enter the fixture note and submit the form.' },
          downloadAction,
        ];
    const shouldDelegate = scenario === 'handoff' && stage === 0 && !browserChild;
    const shouldLoadBrowser = scenario && !shouldDelegate && !hasBrowser && stage < actions.length && toolNames.includes('tool_search');
    if (shouldDelegate) assert(toolNames.includes('delegate_subagent'));
    if (browserChild) assert.deepEqual(toolNames, ['browser_use']);
    const action = shouldDelegate ? { mode: 'browser', goal: 'BROWSER_HANDOFF_E2E: Open the fixture and ask the user to complete the form.' }
      : shouldLoadBrowser ? { query: 'browser_use', limit: 1 } : scenario && hasBrowser ? actions[stage] : undefined;
    if (action && !shouldDelegate && !shouldLoadBrowser) stages.set(scenario, stage + 1);
    if (scenario === 'handoff' && action && 'action' in action && action.action === 'request_user') {
      await browserMayRequestAssistance;
      assistanceRequestedAt = performance.now();
    }
    const voluntaryContinuation = scenario === 'voluntary' && history.includes('用户已完成浏览器上的人工操作');
    if (voluntaryContinuation) voluntaryContinuations += 1;
    if (scenario === 'voluntary' && stage === 1 && !voluntaryContinuation) await modelMayFinish;
    if (scenario === 'stop' && stage === 1) await stoppedModelMayFinish;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const envelope = { id: randomUUID(), object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'lab' };
    const send = (delta: object, finish_reason: string | null = null) => {
      response.write(`data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    };
    send({ role: 'assistant' });
    if (action) {
      send({ tool_calls: [{
        index: 0, id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function',
        function: { name: shouldDelegate ? 'delegate_subagent' : shouldLoadBrowser ? 'tool_search' : 'browser_use', arguments: JSON.stringify(action) },
      }] });
      send({}, 'tool_calls');
    } else {
      const content = writeScenario && stage >= actions.length ? `BROWSER_WRITE_${writeScenario}_RESULT` : scenario === 'handoff' && stage >= actions.length ? 'BROWSER_HANDOFF_RESULT'
        : scenario === 'oauth' ? 'BROWSER_OAUTH_RESULT' : voluntaryContinuation ? 'BROWSER_VOLUNTARY_RESULT'
          : scenario === 'approve' || scenario === 'deny' ? 'BROWSER_APPROVAL_RESULT' : 'Browser interaction fixture';
      send({ content });
      send({}, 'stop');
    }
    response.end('data: [DONE]\n\n');
  } catch (error) {
    modelErrors.push(String(error));
    response.end();
  }
});
const modelUrl = await listen(model);
const portProbe = createServer();
const base = await listen(portProbe);
await new Promise<void>(resolve => portProbe.close(() => resolve()));
const port = Number(new URL(base).port);
const root = await mkdtemp(join(tmpdir(), 'xopc-browser-interaction-'));
await writeFile(join(root, 'fixture-upload.txt'), 'The approved fixture file.');
const token = randomUUID();
const native = process.argv.includes('--electron');
const verifyLogin = native && process.argv.includes('--verify-site-login');
const evidenceDirectory = process.env.XOPC_BROWSER_E2E_EVIDENCE;
if (evidenceDirectory) await mkdir(evidenceDirectory, { recursive: true });
Object.assign(process.env, {
  XOPC_STATE_DIR: root, XOPC_CONFIG_PATH: join(root, 'xopc.json'), XOPC_WORKSPACE: root,
  XOPC_UI_STATIC_ROOT: uiRoot,
  PI_CODING_AGENT_DIR: join(root, 'pi'), XOPC_LOG_LEVEL: 'info', XOPC_LOG_CONSOLE: 'true',
});
await writeFile(join(root, 'xopc.json'), JSON.stringify(ConfigSchema.parse({
  gateway: { port, auth: { mode: 'token', token } },
  browser: {
    enabled: true,
    driver: native ? { kind: 'extension' } : { kind: 'playwright', headless: true },
    ...(native ? {} : { profile: { storage: 'named', name: 'e2e' } }),
    security: { allowedPrivateHosts: ['127.0.0.1', 'localhost'], crossDomainNavigation: 'ask' },
  },
})));
if (!native) {
  const profileRoot = join(root, 'browser-profiles');
  await mkdir(profileRoot, { recursive: true });
  const cookie = { path: '/', value: 'fixture', expires: -1, secure: false, httpOnly: false, sameSite: 'Lax' };
  await writeFile(join(profileRoot, 'e2e.storage-state.json'), JSON.stringify({
    cookies: [{ ...cookie, domain: '127.0.0.1', name: 'cleared_cookie' }, { ...cookie, domain: 'localhost', name: 'unrelated_cookie' }],
    origins: [{ origin: siteUrl, localStorage: [{ name: 'clear', value: 'fixture' }] }],
  }));
}
await writeFile(join(root, 'models.json'), JSON.stringify({
  providers: { 'browser-lab': { baseUrl: `${modelUrl}/v1`, api: 'openai-completions', apiKey: 'synthetic-key', models: [
    { id: 'lab', name: 'Browser controlled model', input: ['text'], reasoning: false, contextWindow: 128000, maxTokens: 2048 },
  ] } },
}));
const route = { primary: 'browser-lab/lab', fallbacks: [] };
openXopcDatabase();
seedTestAgentCatalog({
  defaults: AgentDefaultsSchema.parse({
    models: { chat: route, background: route, intents: Object.fromEntries(['fast', 'reasoning', 'coding', 'review', 'vision', 'understanding'].map(key => [key, route])) },
    tools: { browser_use: { mode: 'allow' } },
    runtime: { maxTurns: 10, timeoutMs: 90_000 },
  }),
  agents: [{ id: 'main', enabled: true, workspace: root, profile: { name: 'Main' } }],
});
closeXopcDatabase();

const gateway = native ? undefined : spawn(process.execPath, [
  'dist/src/cli/bin.js', 'gateway', '--port', String(port), '--no-hot-reload',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
gateway?.stdout.on('data', chunk => { logs = (logs + chunk).slice(-24_000); });
gateway?.stderr.on('data', chunk => { logs = (logs + chunk).slice(-24_000); });
let browser: Browser | undefined;
let electron: ElectronApplication | undefined;
let cleanupLayout: (() => Promise<void>) | undefined;
let diagnosticPage: import('playwright-core').Page | undefined;
let loginSite: Server | undefined;
let loginOrigin: string | undefined;
try {
  if (native) {
    const extraArgs: string[] = [];
    if (verifyLogin) {
      const certPath = join(root, 'fixture-tls.pem');
      const keyPath = join(root, 'fixture-tls-key.pem');
      execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1', '-out', certPath, '-keyout', keyPath], { stdio: 'ignore' });
      const cert = await readFile(certPath);
      const spki = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
      extraArgs.push(`--ignore-certificate-errors-spki-list=${createHash('sha256').update(spki).digest('base64')}`);
      loginSite = createTlsServer({ cert, key: await readFile(keyPath) }, (_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end('<form method="post" action="/sign-in"><input name="username" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button>Sign in</button></form>');
      });
      loginOrigin = (await listen(loginSite)).replace('http:', 'https:');
    }
    cleanupLayout = await prepareLocalConnectionLayout(process.cwd());
    electron = await _electron.launch({
      args: [...extraArgs, 'out/main/index.js'],
      env: {
        ...localConnectionEnvironment(process.env, process.cwd(), root, join(root, 'xopc.json'), join(root, 'workspace')),
        XOPC_LOG_CONSOLE: 'true', XOPC_LOG_LEVEL: process.env.XOPC_BROWSER_E2E_LOG_LEVEL || 'info',
      },
      timeout: 35_000,
    });
    electron.process().stdout?.on('data', chunk => { logs = (logs + chunk).slice(-24_000); });
    electron.process().stderr?.on('data', chunk => { logs = (logs + chunk).slice(-24_000); });
  }
  for (let attempt = 0; ; attempt++) {
    assert((!gateway || gateway.exitCode === null) && attempt < 180, 'Gateway failed to start');
    if (await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) }).then(res => res.ok).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!electron) browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const context = electron?.context() ?? await browser!.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'en-US' });
  await context.addInitScript(() => localStorage.setItem('xopc.language', 'en'));
  const snapshotOnly = !native && process.argv.includes('--snapshot-only');
  const verifyVideo = !native && process.argv.includes('--verify-video');
  if (snapshotOnly) await context.addInitScript(() => Reflect.deleteProperty(window, 'RTCPeerConnection'));
  if (verifyVideo) {
    await context.addInitScript(() => {
      const diagnostics: Array<Record<string, unknown>> = [];
      Object.assign(window, { xopcBrowserRtcDiagnostics: diagnostics });
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(configuration?: RTCConfiguration) {
          super(configuration);
          this.addEventListener('connectionstatechange', () => {
            diagnostics.push({ connection: this.connectionState, ice: this.iceConnectionState });
            if (this.connectionState === 'connected') {
              window.setTimeout(() => void this.getStats().then(report => {
                report.forEach(stat => {
                  if (stat.type === 'inbound-rtp') {
                    diagnostics.push({ packetsReceived: stat.packetsReceived, framesDecoded: stat.framesDecoded });
                  }
                });
              }), 1500);
            }
          });
        }
      };
    });
  }
  const auth = await context.request.post(`${base}/api/browser-session`, {
    headers: { Authorization: `Bearer ${token}`, Origin: base, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert(auth.ok(), await auth.text());
  const authHeaders = { Authorization: `Bearer ${token}` };
  const onboarding = await context.request.patch(`${base}/api/onboarding/work-discovery`, {
    headers: authHeaders, data: { status: 'dismissed' },
  });
  assert(onboarding.ok(), await onboarding.text());
  const cloud = await context.request.put(`${base}/api/models/cloud-onboarding`, { headers: authHeaders });
  assert(cloud.ok(), await cloud.text());
  const page = electron ? await electron.firstWindow() : await context.newPage();
  let uiOrigin = base;
  if (electron) {
    await page.waitForURL(url => url.hostname === '127.0.0.1' && url.pathname === '/');
    await page.waitForFunction(() => Boolean(window.electronAPI?.browser && document.querySelector('[contenteditable]')));
    uiOrigin = new URL(page.url()).origin;
    // The desktop endpoint must register before selecting the native browser driver.
    for (let attempt = 0; ; attempt++) {
      const ready = await context.request.get(`${base}/api/endpoint-tools/devices`, { headers: authHeaders });
      const status = await ready.text();
      if (status.includes('desktop.managed_browser.control')) break;
      assert(attempt < 50, 'The desktop browser endpoint did not register');
      await page.waitForTimeout(200);
    }
  }
  diagnosticPage = page;
  page.setDefaultTimeout(30_000);
  if (!native) {
    const clearSite = (origin: string) => context.request.post(`${base}/api/browser/profile/clear-site`, { headers: authHeaders, data: { origin } });
    assert.equal((await clearSite(`${siteUrl}/form`)).status(), 400);
    await page.goto(`${uiOrigin}/#/settings/agent-browser`);
    await page.getByRole('button', { name: 'Show advanced settings', exact: true }).click();
    await page.getByText('Launch options', { exact: true }).click();
    await page.getByLabel('Website whose sign-in data will be cleared').fill(siteUrl);
    await page.getByRole('button', { name: 'Clear site sign-in data', exact: true }).click();
    const clearing = page.waitForResponse(result => new URL(result.url()).pathname === '/api/browser/profile/clear-site');
    await page.getByRole('dialog').getByRole('button', { name: 'Clear', exact: true }).click();
    const cleared = await clearing;
    assert(cleared.ok(), await cleared.text());
    assert.deepEqual(await cleared.json(), { ok: true, cookies: 1, origins: 1 });
    await page.getByText(`Cleared saved sign-in data for ${siteUrl}.`, { exact: true }).waitFor();
    if (evidenceDirectory && verifyVideo) await page.screenshot({ path: join(evidenceDirectory, 'profile-cleared.png') });
  }
  if (electron && loginOrigin) {
    const loginTab = await page.evaluate(async origin => {
      const api = window.electronAPI!.browser!;
      const tab = await api.ensure({ workspaceTabId: 'site-login-fixture', scope: 'site-login-fixture', identity: 'site-login-fixture' });
      await api.navigate(tab.id, origin);
      return tab.id;
    }, loginOrigin);
    await electron.evaluate(async ({ webContents }, origin) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(origin) && !contents.isLoading());
        if (guest && await guest.executeJavaScript('Boolean(document.querySelector("form"))')) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('The native HTTPS fixture did not finish loading');
    }, loginOrigin);
    await page.evaluate(async tabId => window.electronAPI!.browser!.present(tabId, { x: 100, y: 150, width: 600, height: 400 }), loginTab);
    const saved = await page.evaluate(async ({ tabId, origin }) => window.electronAPI!.browser!.siteLogin!({
      action: 'save', tabId, origin, username: 'fixture-user', password: 'synthetic-login-value',
    }), { tabId: loginTab, origin: loginOrigin });
    assert.deepEqual(saved, { ok: true, saved: true });
    const vault = join(root, 'electron', 'browser-site-logins');
    const [record] = await readdir(vault);
    assert(record);
    const encrypted = await readFile(join(vault, record), 'utf8');
    assert(!Buffer.from(encrypted, 'base64').includes('synthetic-login-value'));
    const filled = await page.evaluate(async ({ tabId, origin }) => window.electronAPI!.browser!.siteLogin!({ action: 'fill', tabId, origin }), { tabId: loginTab, origin: loginOrigin });
    assert.deepEqual(filled, { ok: true, saved: true });
    const guestFilled = await electron.evaluate(async ({ webContents }, origin) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(origin));
      return guest?.executeJavaScript(`document.querySelector('[name=username]').value === 'fixture-user' && document.querySelector('[name=password]').value === 'synthetic-login-value'`);
    }, loginOrigin);
    assert.equal(guestFilled, true);
    const result = await page.evaluate(async ({ tabId, origin }) => {
      const api = window.electronAPI!.browser!;
      const wrongOrigin = await api.siteLogin!({ action: 'fill', tabId, origin: 'https://elsewhere.invalid' });
      const removed = await api.siteLogin!({ action: 'forget', tabId, origin });
      await api.close(tabId);
      return { wrongOrigin: wrongOrigin.ok, removed: removed.ok && !removed.saved };
    }, { tabId: loginTab, origin: loginOrigin });
    assert.deepEqual(result, { wrongOrigin: false, removed: true });
    assert.equal((await readdir(vault)).length, 0);
  }
  const previewSignals: string[] = [];
  page.on('websocket', socket => {
    const trace = (direction: string, raw: string | Buffer) => {
      try {
        const frame = JSON.parse(String(raw));
        if (frame.kind === 'browser.preview') previewSignals.push([direction, frame.payload.type, frame.payload.mode, frame.payload.signal?.type, frame.payload.reason].filter(Boolean).join(' '));
      } catch { /* Non-JSON websocket payload. */ }
    };
    socket.on('framesent', frame => trace('sent', frame.payload));
    socket.on('framereceived', frame => trace('received', frame.payload));
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const startConversation = async (content: string) => {
    const id = randomUUID();
    const response = await context.request.post(`${base}/api/sessions/${id}/inputs`, {
      headers: authHeaders,
      data: {
        kind: 'start', clientMessageId: randomUUID(),
        creation: { agentId: 'main', projectId: null, execution: null, temporary: false, model: 'browser-lab/lab', thinkingLevel: 'off' },
        input: { content }, origin: { type: 'system', source: 'cli' },
      },
    });
    assert(response.ok(), await response.text());
    await page.goto(`${uiOrigin}/#/chat/${id}`);
    return id;
  };
  const handoffPrompt = `BROWSER_HANDOFF_E2E: 请用内置浏览器打开 ${siteUrl}，让我在网页上填写表单，再下载两份 CSV。`;
  await page.goto(`${uiOrigin}/#/chat/new`);
  const editor = page.locator('[contenteditable="true"][role="textbox"]');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  // Model hydration can replace the draft editor during startup.
  for (let attempt = 0; ; attempt++) {
    if (await editor.innerText() !== handoffPrompt) await editor.fill(handoffPrompt);
    if (await send.isEnabled()) {
      await send.click();
      break;
    }
    assert(attempt < 60, 'The draft composer did not enable Send');
    await page.waitForTimeout(200);
  }
  await page.waitForURL(url => /^#\/chat\/[0-9a-f-]{36}(?:\?|$)/.test(url.hash));
  const conversationId = /^#\/chat\/([0-9a-f-]{36})/.exec(new URL(page.url()).hash)?.[1];
  assert(conversationId);
  const previewPath = `${base}/api/browser/preview/${conversationId}`;
  let runningTarget;
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await context.request.get(previewPath, { headers: authHeaders });
    runningTarget = await response.json();
    if (runningTarget.available) break;
    await page.waitForTimeout(250);
  }
  assert(runningTarget?.runId && runningTarget.browserSessionId, `No running browser target: ${JSON.stringify(runningTarget)}`);
  assert.equal(runningTarget.mode, 'managed');
  if (native) assert.equal(runningTarget.driver, 'desktop');
  else {
    const busyClear = await context.request.post(`${base}/api/browser/profile/clear-site`, { headers: authHeaders, data: { origin: siteUrl } });
    assert.equal(busyClear.status(), 409, 'Clearing cannot race a live browser profile');
  }
  for (let attempt = 0; attempt < 35 && !openedForm; attempt++) await page.waitForTimeout(250);
  assert(openedForm, 'The browser must follow the form link before the preview pane opens');
  const activity = page.locator('[data-browser-activity]');
  await activity.getByAltText('Live browser view').waitFor();
  await activity.getByRole('button', { name: 'Collapse live preview' }).click();
  await activity.getByRole('button', { name: 'Open browser', exact: true }).click();
  if (!native) await page.locator('[data-managed-browser-frame]').waitFor();
  if (verifyVideo) {
    await page.locator('[data-managed-browser-frame="video"]').waitFor({ timeout: 8000 }).catch(async error => {
      const video = await page.locator('[data-managed-browser-stage] video').evaluate((element: HTMLVideoElement) => ({
        readyState: element.readyState, networkState: element.networkState, width: element.videoWidth,
        mediaError: element.error?.code,
      })).catch(() => undefined);
      const rtc = await page.evaluate(() => Reflect.get(window, 'xopcBrowserRtcDiagnostics'));
      console.error({ previewSignals, video, rtc });
      throw error;
    });
  }
  const visualTransport = native ? 'native' : await page.locator('[data-managed-browser-frame]').getAttribute('data-managed-browser-frame');
  if (snapshotOnly) assert.equal(visualTransport, 'snapshot');
  if (evidenceDirectory && verifyVideo) await page.screenshot({ path: join(evidenceDirectory, 'web-live-video.png') });
  allowAssistance();
  const handoff = page.locator('[data-browser-activity-state="needs-user"]');
  const takeOver = handoff.getByRole('button', { name: 'Take control', exact: true });
  await takeOver.waitFor();
  const activeWait = await (await context.request.get(previewPath, { headers: authHeaders })).json();
  let notificationCount = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await context.request.get(`${base}/api/notifications?limit=100&since=0`, { headers: authHeaders });
    assert(response.ok(), await response.text());
    const events = (await response.json()).items as Array<{ target: { browserWaitId?: string }; type: string }>;
    notificationCount = events.filter(item => item.type === 'chat.needs_input' && item.target.browserWaitId === activeWait.assistanceId).length;
    if (notificationCount) break;
    await page.waitForTimeout(150);
  }
  assert.equal(notificationCount, 1, 'A chat browser wait should publish one notification');
  assert.equal(await page.getByAltText('Live browser view').count(), 0);
  assert(assistanceRequestedAt > 0);
  const assistanceToActionMs = Math.round(performance.now() - assistanceRequestedAt);
  let controllerPage = page;
  if (browser) {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-US' });
    await phone.addInitScript(() => localStorage.setItem('xopc.language', 'en'));
    if (snapshotOnly) await phone.addInitScript(() => Reflect.deleteProperty(window, 'RTCPeerConnection'));
    if (verifyVideo) await phone.addInitScript(() => {
      const create = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (label, options) {
        const channel = create.call(this, label, options);
        if (label === 'control') Reflect.set(window, 'xopcBrowserRtcControl', channel);
        return channel;
      };
    });
    const phoneSession = await phone.request.post(`${base}/api/browser-session`, {
      headers: { ...authHeaders, Origin: base, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert(phoneSession.ok(), await phoneSession.text());
    controllerPage = await phone.newPage();
    await controllerPage.goto(`${uiOrigin}/#/chat/${conversationId}?browserWait=${activeWait.assistanceId}`);
  }
  await controllerPage.locator('[data-browser-activity-state="needs-user"]').getByRole('button', { name: 'Take control', exact: true }).last().click();
  await controllerPage.getByRole('button', { name: 'Done, hand back', exact: true }).waitFor();
  if (verifyVideo) await controllerPage.locator('[data-managed-browser-frame="video"]').waitFor();
  if (snapshotOnly) await controllerPage.locator('[data-managed-browser-frame="snapshot"]').waitFor();
  if (evidenceDirectory && verifyVideo) {
    await controllerPage.screenshot({ path: join(evidenceDirectory, 'mobile-web-takeover.png') });
  }
  const prefix = `${base}/api/browser/managed/${conversationId}`;
  const browserMutationHeaders = { Origin: base, 'Sec-Fetch-Site': 'same-origin' };
  const neutralResponse = await context.request.get(`${base}/api/browser/preview/${conversationId}`, { headers: authHeaders });
  const status = await neutralResponse.json();
  assert.equal(status.status, 'human');
  assert.equal(status.browserSessionId, runningTarget.browserSessionId);
  assert.equal(status.runId, runningTarget.runId);
  assert.equal((await context.request.get(`${prefix}/frame?after=0&clientId=other-client`, { headers: authHeaders })).status(), 423);
  assert.equal((await context.request.post(`${prefix}/takeover`, {
    headers: authHeaders, data: { clientId: 'other-client', browserSessionId: status.browserSessionId, assistanceId: status.assistanceId },
  })).status(), 409);
  assert.equal((await context.request.post(`${prefix}/stop`, {
    headers: browserMutationHeaders,
    data: { clientId: 'old-client', browserSessionId: 'old-session', assistanceId: status.assistanceId },
  })).status(), 409);
  if (electron) {
    await page.getByText(/You are in control/).waitFor();
    const saved = await context.request.post(`${base}/api/browser/vault`, {
      headers: authHeaders,
      data: { origin: siteUrl, username: 'qa@example.test', password: 'fixture-only', totpSecret: 'JBSWY3DPEHPK3PXP' },
    });
    assert(saved.ok(), 'Fixture login could not be saved');
    await electron.evaluate(async ({ webContents }, origin) => {
      const guest = webContents.getAllWebContents().find(w => w.getURL().startsWith(origin));
      if (!guest) throw new Error('No managed guest');
      await guest.executeJavaScript(`document.body.insertAdjacentHTML('beforeend',
        '<form id="login"><input autocomplete="username"><input type="password"><input autocomplete="one-time-code"></form>')`);
    }, siteUrl);
    await page.getByRole('button', { name: 'Credential Vault' }).click();
    await page.getByRole('button', { name: 'Fill', exact: true }).click();
    await page.getByText(/Username and password filled/).waitFor();
    await page.getByRole('button', { name: '2FA code' }).click();
    await page.getByText(/Code filled|Code expired/).waitFor();
    if (evidenceDirectory) await page.screenshot({ path: join(evidenceDirectory, 'electron-vault.png') });
    await page.keyboard.press('Escape');
    await electron.evaluate(async ({ BrowserWindow }, origin) => {
      let guest: Electron.WebContentsView | undefined;
      for (let attempt = 0; !guest && attempt < 50; attempt++) {
        guest = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
          .find(view => 'webContents' in view && (view as Electron.WebContentsView).webContents.getURL().startsWith(origin)) as Electron.WebContentsView | undefined;
        if (!guest) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!guest) throw new Error('Native WebContentsView was not presented');
      const contents = guest.webContents;
      const correct = await contents.executeJavaScript(`(() => {
        const form = document.querySelector('#login');
        const [user, pass, code] = form.elements;
        form.remove();
        return user.value === 'qa@example.test' && pass.value === 'fixture-only' && /^[0-9]{6}$/.test(code.value);
      })()`);
      if (!correct) throw new Error('Native guest did not receive login and code');
      contents.focus();
      await contents.executeJavaScript('document.querySelector("input").focus()');
      await contents.insertText('中文浏览器接管');
      const value = await contents.executeJavaScript('document.querySelector("input").value');
      if (value !== '中文浏览器接管') throw new Error('Native browser did not receive Chinese text');
      await contents.executeJavaScript('document.querySelector("form").requestSubmit()');
      for (let attempt = 0; !contents.getURL().endsWith('/files'); attempt++) {
        if (attempt === 49) throw new Error('Native browser did not reach the downloads page');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }, siteUrl);
  } else {
    if (verifyVideo) {
      await controllerPage.waitForFunction(() => Reflect.get(window, 'xopcBrowserRtcControl')?.readyState === 'open');
    }
    await controllerPage.getByRole('button', { name: 'Toggle text helper' }).click();
    const text = controllerPage.getByPlaceholder('Paste or send text to focused field');
    await text.fill('中文浏览器接管');
    const input = controllerPage.waitForResponse(response => response.url().endsWith('/input') && response.status() === 204, { timeout: 800 }).catch(() => null);
    await text.press('Enter');
    const inputResponse = await input;
    if (verifyVideo) assert.equal(inputResponse, null, 'DataChannel input should not use the HTTP fallback');
    if (snapshotOnly) assert(inputResponse, 'Snapshot-only control should use HTTP input');
    await controllerPage.locator('[data-managed-browser-stage]').press('Enter');
  }
  for (let attempt = 0; attempt < 30 && !submitted; attempt++) await page.waitForTimeout(100);
  assert.equal(new URLSearchParams(submitted).get('note'), '中文浏览器接管');
  assert.equal((await context.request.post(`${prefix}/handback`, { headers: browserMutationHeaders, data: {
    clientId: 'old-client', epoch: status.controlEpoch, browserSessionId: 'old-session', assistanceId: status.assistanceId,
  } })).status(), 409);
  const handbackAt = performance.now();
  await controllerPage.getByRole('button', { name: 'Done, hand back', exact: true }).click();
  await page.getByText('BROWSER_HANDOFF_RESULT', { exact: true }).waitFor();
  const downloadCard = activity.filter({ hasText: 'Downloaded 2 files' });
  await downloadCard.getByText('one.csv', { exact: true }).waitFor();
  await downloadCard.getByText('two.csv', { exact: true }).waitFor();
  if (controllerPage !== page) {
    await controllerPage.locator('[data-browser-activity]').filter({ hasText: 'Downloaded 2 files' }).getByText('two.csv', { exact: true }).waitFor();
  }
  if (evidenceDirectory) await page.screenshot({ path: join(evidenceDirectory, native ? 'electron-result.png' : 'web-result.png') });
  await page.reload();
  await downloadCard.getByText('one.csv', { exact: true }).waitFor();
  await downloadCard.getByText('two.csv', { exact: true }).waitFor();

  const hashes = [];
  for (const file of ['one.csv', 'two.csv']) {
    const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/media/read');
    await downloadCard.getByText(file, { exact: true }).click();
    const artifact = await read;
    assert(artifact.ok(), await artifact.text());
    hashes.push(createHash('sha256').update(await artifact.body()).digest('hex'));
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(hashes.sort(), Object.values(files).map(content => createHash('sha256').update(content).digest('hex')).sort());
  assert(firstDownloadAt && firstDownloadAt > handbackAt);

  const oauthConversationId = await startConversation('BROWSER_OAUTH_E2E: Open the fixture OAuth page and describe the error.');
  const oauthCard = activity.filter({ hasText: 'The sign-in page rejected the callback address' });
  await oauthCard.waitFor();
  assert(!((await oauthCard.textContent()) ?? '').includes('fixture-secret-marker'));
  await page.reload();
  await oauthCard.waitFor();
  assert.equal(await oauthCard.getByRole('button', { name: 'Take control' }).count(), 0);
  for (const historyPath of ['messages', 'history?view=compact', 'history']) {
    const history = await context.request.get(`${base}/api/sessions/${oauthConversationId}/${historyPath}`, { headers: authHeaders });
    assert(history.ok(), await history.text());
    assert(!(await history.text()).includes('fixture-secret-marker'), `OAuth parameters leaked through ${historyPath}`);
  }

  const voluntaryId = await startConversation('BROWSER_VOLUNTARY_E2E: Open the fixture for a voluntary takeover.');
  const draftEditor = page.locator('[contenteditable="true"][role="textbox"]');
  await draftEditor.fill('Draft kept during browsing');
  const voluntaryPreview = `${base}/api/browser/preview/${voluntaryId}`;
  const voluntaryPrefix = `${base}/api/browser/managed/${voluntaryId}`;
  const postControl = async (action: string, data: object) => {
    const response = await context.request.post(`${voluntaryPrefix}/${action}`, { headers: browserMutationHeaders, data });
    assert(response.ok(), await response.text());
    return (await response.json()).payload;
  };
  let session: { browserSessionId?: string; status?: string } = {};
  for (let attempt = 0; !session.browserSessionId && attempt < 100; attempt++) {
    const response = await context.request.get(voluntaryPreview, { headers: authHeaders });
    assert(response.ok(), await response.text());
    session = await response.json();
    if (!session.browserSessionId) await page.waitForTimeout(150);
  }
  assert(session.browserSessionId);
  assert.equal(session.status, 'running');
  assert(await draftEditor.evaluate(element => document.activeElement === element && element.textContent === 'Draft kept during browsing'));
  const browserSessionId = session.browserSessionId;
  const firstLease = await postControl('takeover', { clientId: 'voluntary-1', browserSessionId });
  assert(firstLease.ownControl && firstLease.assistanceId);
  const released = await postControl('release', { clientId: 'voluntary-1', epoch: firstLease.controlEpoch });
  assert.equal(released.status, 'needs_user');
  const clientId = 'voluntary-2';
  const assistanceId = firstLease.assistanceId;
  const secondLease = await postControl('takeover', { clientId, browserSessionId, assistanceId });
  assert(secondLease.ownControl && secondLease.controlEpoch > firstLease.controlEpoch);
  const handback = { clientId, browserSessionId, assistanceId, epoch: secondLease.controlEpoch };
  const returns = await Promise.all([postControl('handback', handback), postControl('handback', handback)]);
  assert.deepEqual(returns.map(result => result.assistanceStatus), ['queued', 'queued']);
  unblockModel();
  await page.getByText('BROWSER_VOLUNTARY_RESULT', { exact: true }).waitFor();
  assert.equal(voluntaryContinuations, 1);
  await startConversation('BROWSER_PARTIAL_E2E: Download both fixture files and report the interrupted download.');
  const partialCard = activity.filter({ hasText: 'Downloaded 1 file' });
  await partialCard.getByText('Unavailable · broken.csv', { exact: true }).waitFor();
  await partialCard.getByText('one.csv', { exact: true }).waitFor();
  await page.reload();
  await partialCard.getByText('Unavailable · broken.csv', { exact: true }).waitFor();
  assert.equal(await activity.filter({ hasText: 'Downloaded 2 files' }).count(), 0);

  const stopId = await startConversation('BROWSER_STOP_E2E: Open the fixture and wait.');
  const stopResponse = page.waitForResponse(r => r.url().endsWith(`/managed/${stopId}/stop`));
  await activity.getByRole('button', { name: 'Stop task', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Stop browser task?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await activity.getByRole('button', { name: 'Stop task', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Stop task', exact: true }).click();
  assert((await stopResponse).ok());
  unblockStoppedModel();
  const stopped = await (await context.request.get(`${base}/api/browser/preview/${stopId}`, { headers: authHeaders })).json();
  assert.equal(stopped.outcome, 'stopped');
  assert.equal(stopped.available, false);
  await page.reload();
  const reloaded = await (await context.request.get(`${base}/api/browser/preview/${stopId}`, { headers: authHeaders })).json();
  assert.equal(reloaded.outcome, 'stopped');

  if (!native) {
    for (const decision of ['Deny', 'Allow once']) {
      const isApprove = decision === 'Allow once';
      await startConversation(`BROWSER_${isApprove ? 'APPROVE' : 'DENY'}_E2E: Open the next verified website.`);
      const card = page.locator('section[data-clarification-id]').filter({ hasText: 'Open website' });
      await card.getByRole('button', { name: decision, exact: true }).waitFor();
      assert.equal(approvalTargetVisits, 0, 'The destination must not be visited while approval is pending');
      await card.getByRole('button', { name: decision, exact: true }).click();
      await page.getByText('BROWSER_APPROVAL_RESULT', { exact: true }).waitFor();
      assert.equal(approvalTargetVisits, isApprove ? 1 : 0);
    }
    const profilePath = join(root, 'browser-profiles', 'e2e.storage-state.json');
    const saved = JSON.parse(await readFile(profilePath, 'utf8')) as { cookies: Array<{ name: string; value: string }> };
    assert(saved.cookies.some(cookie => cookie.name === 'xopc_browser_e2e_profile' && cookie.value === 'fixture'));
    assert(saved.cookies.some(cookie => cookie.name === 'unrelated_cookie'));
    assert(!saved.cookies.some(cookie => cookie.name === 'cleared_cookie'));
    await assert.rejects(access(join(root, 'runtime', 'browser-profile', 'storage-state.json')));
    const writes = [];
    for (const [scenario, label, decision, expected] of [
      ['SUBMIT_DENY', 'Submit form', 'Deny', undefined],
      ['SUBMIT_ALLOW', 'Submit form', 'Allow once', '/form-result:note=Bound+content'],
      ['UPLOAD_ALLOW', 'Upload files', 'Allow once', '/upload-result:The approved fixture file.'],
    ]) {
      await startConversation(`BROWSER_WRITE_${scenario}_E2E: Complete this fixture browser action.`);
      const card = page.locator('section[data-clarification-id]').filter({ hasText: label });
      await card.getByRole('button', { name: decision, exact: true }).waitFor();
      assert.deepEqual(approvedWrites, writes);
      if (evidenceDirectory && verifyVideo && scenario === 'SUBMIT_ALLOW') await page.screenshot({ path: join(evidenceDirectory, 'form-approval.png') });
      await card.getByRole('button', { name: decision, exact: true }).click();
      await page.locator('[data-chat-message-row]').getByText(`BROWSER_WRITE_${scenario}_RESULT`, { exact: true }).waitFor();
      if (expected) writes.push(expected);
      for (let i = 0; i < 20 && approvedWrites.length < writes.length; i++) await page.waitForTimeout(100);
      assert.deepEqual(approvedWrites, writes);
    }
    await startConversation('BROWSER_WRITE_SUBMIT_CHANGED_E2E: Complete the fixture browser form.');
    const oldForm = page.locator('section[data-clarification-id]').filter({ hasText: 'note: Bound content' });
    await oldForm.getByRole('button', { name: 'Allow once', exact: true }).waitFor();
    changedForm = true;
    await page.waitForTimeout(600);
    await oldForm.getByRole('button', { name: 'Allow once', exact: true }).click();
    const newForm = page.locator('section[data-clarification-id]').filter({ hasText: 'note: Changed content' });
    await newForm.getByRole('button', { name: 'Deny', exact: true }).click();
    await page.locator('[data-chat-message-row]').getByText('BROWSER_WRITE_SUBMIT_CHANGED_RESULT', { exact: true }).waitFor();
    assert.deepEqual(approvedWrites, writes, 'A changed form requires a new decision and must not send with the old approval');
  }
  assert.deepEqual(modelErrors, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, engine: native ? 'electron' : 'playwright', visualTransport, timingsMs: {
    assistanceToAction: assistanceToActionMs, handbackToFirstDownload: Math.round(firstDownloadAt - handbackAt),
  }, checks: [
    'prompt sent in the chat composer', 'authenticated live Gateway and Chromium', 'browser delegation and first live page',
    'background link navigation before the preview pane opens',
    ...(native ? ['native vault fill and TOTP verified inside WebContentsView'] : []),
    'one-click takeover from chat', 'Chinese form input',
    'other viewer privacy and busy response', 'stale-session rejection', 'handback and continuation',
    'two independently published downloads with matching SHA-256', 'history reload', 'OAuth callback error without URL parameters',
    'voluntary takeover, release and reacquisition', 'concurrent handback resumes exactly once',
    'background browsing preserves the focused draft',
    'partial download failure preserves the completed file and names the failed file',
    'on-demand thumbnail clears when manual input is required',
    'normal chat takeover publishes one task-scoped notification',
    'task-specific stop is recorded and available after reload',
    ...(!native ? ['independent 390×844 browser client took over and both clients recovered the files',
      'website approval denies without dispatch and allows the bound destination once',
      'named Gateway profile persists fixtures separately from the existing profile',
      'clearing one site removes its stored data, preserves unrelated cookies and refuses active profiles',
      'form deny makes no request and approve submits precisely the verified body once',
      'a changed form invalidates the original approval and requires a new decision',
      'approved file selection permits the exact fixture bytes to reach the site'] : []),
    ...(verifyVideo ? ['WebRTC video first frame and DataChannel control'] : []),
    ...(snapshotOnly ? ['snapshot preview and HTTP control with WebRTC disabled'] : []),
    ...(verifyLogin ? ['Electron OS-encrypted site login fills only the current HTTPS form and can be removed'] : []),
  ] }));
} catch (error) {
  console.error({ stages: Object.fromEntries(stages), interruptedRequests, modelErrors, modelRequests, lastFixtureToolResult,
    pageText: (await diagnosticPage?.locator('body').innerText({ timeout: 1000 }).catch(() => ''))?.slice(-2500),
    logs: logs.split('\n').filter(line => !/video-generation|image-generation|music-generation|config.json|Token:/.test(line)).slice(-36).join('\n'),
  });
  throw error;
} finally {
  allowAssistance();
  unblockModel();
  unblockStoppedModel();
  await browser?.close();
  if (electron) {
    await withTimeout(electron.close(), 10_000, 'Electron test cleanup timed out')
      .catch(() => electron?.process().kill('SIGKILL'));
  }
  await cleanupLayout?.();
  if (gateway?.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await withTimeout(stopped, 10_000, 'Gateway test cleanup timed out').catch(async () => {
      gateway.kill('SIGKILL');
      await stopped;
    });
  }
  model.closeAllConnections();
  site.closeAllConnections();
  if (loginSite) {
    loginSite.closeAllConnections();
    await new Promise<void>(resolve => loginSite!.close(() => resolve()));
  }
  await Promise.all([new Promise<void>(resolve => model.close(() => resolve())), new Promise<void>(resolve => site.close(() => resolve()))]);
  await rm(root, { recursive: true, force: true });
}
