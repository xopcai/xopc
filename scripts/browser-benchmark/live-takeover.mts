import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import playwright from 'playwright-core';

import { browserAssistance, queueBrowserAssistance, requireBrowserAssistance } from '../../src/browser/assistance.js';
import { createBrowserDriver } from '../../src/browser/drivers/create-driver.js';
import { ManagedBrowserLiveRuntime } from '../../src/browser/managed-live-runtime.js';
import { BrowserRuntime } from '../../src/browser/runtime/browser-runtime.js';
import { BrowserConfigSchema } from '../../src/config/schema.js';
import { EndpointToolRuntime } from '../../src/endpoint-tools/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../src/storage/sqlite/connection.js';
import { createConversation } from '../../src/storage/sqlite/conversation-repository.js';

// The mobile host bridge and signaling stay in process. Media and control cross a real peer connection.
const root = await mkdtemp(join(tmpdir(), 'xopc-live-takeover-'));
const id = randomUUID();
const run = randomUUID();
const viewer = await playwright.chromium.launch();
const server = createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><title>Login fixture</title>
    <button style="position:fixed;inset:0;width:100%;height:100%;background:#a00;color:white"
      onclick="this.textContent='Signed in '+(++window.count);this.style.background='#0a0'">Sign in</button>
    <script>window.count=0</script>`);
});
const config = BrowserConfigSchema.parse({
  enabled: true, driver: { kind: 'playwright', headless: true },
  security: { allowedPrivateHosts: ['127.0.0.1'] },
});
const live: ManagedBrowserLiveRuntime = new ManagedBrowserLiveRuntime({
  isRunActive: () => true,
  getActiveRunId: () => run,
  waitForIdle: key => runtime.waitForIdle(key),
  setHumanControlled: (key, active) => runtime.setHumanControlled(key, active),
  pinSession: key => runtime.pinSession(key),
  unpinSession: key => runtime.unpinSession(key),
  suspendForTakeover: (key, checkpoint) => requireBrowserAssistance(key, run, 'fixture', checkpoint, false),
  resumeBrowserAssistance: (key, wait) => queueBrowserAssistance(key, wait),
});
const runtime = new BrowserRuntime({
  getConfig: () => config,
  createDriver: () => createBrowserDriver(config, new EndpointToolRuntime(), { downloadsDir: root }),
  publishManagedLive: (key, source) => source ? live.setSource(key, source) : live.clearSource(key),
});
try {
  openXopcDatabase({ path: ':memory:' });
  createConversation({ agentId: 'main', sourceChannel: 'webchat', sourceChatId: 'isolated' }, root, id);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const initial = await runtime.execute(id, { action: 'navigate', url: `http://127.0.0.1:${addr.port}/` });
  assert(initial.ok && initial.receipt.observation);
  const before = initial.receipt.observation;
  const browserSessionId = live.status(id)?.browserSessionId;
  assert(browserSessionId);
  const page = await viewer.newPage({ viewport: { width: 412, height: 745 } });
  await page.exposeFunction('fromPlayer', (raw: string) => {
    const message = JSON.parse(raw);
    if (message.type === 'signal') return live.handleWebRtcSignal('view', 'peer', message.signal);
  });
  await page.addInitScript(`{
    window.events = [];
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(...args) { super(...args); window.receiver = this; }
    };
    window.webkit = { messageHandlers: { xopcBrowserLive: { postMessage: raw => {
      const msg = JSON.parse(raw);
      if (msg.type === 'signal') return window.fromPlayer(raw);
      window.events.push(msg.type === 'dc_message' ? msg.payload : msg);
    } } } };
  }`);
  await page.goto(pathToFileURL(join(import.meta.dirname, '../../packages/browser-control-contract/webrtc-player/managed-browser-rtc.html')).href);
  await page.evaluate(`{
    const video = document.getElementById('video');
    const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    function paint() {
      ctx.drawImage(video, 0, 0, 1, 1);
      const [r,g] = ctx.getImageData(0,0,1,1).data;
      if (r > 100 && g < 50) window.red = true;
      if (g > 100 && r < 50) window.green = performance.now();
      else video.requestVideoFrameCallback(paint);
    }
    video.requestVideoFrameCallback(paint);
  }`);
  let signals = Promise.resolve();
  const start = performance.now();
  const actor = { actorKey: 'mobile', principalId: 'fixture', deviceName: 'Test viewer' };
  assert(await live.openWebRtcViewer(id, 'view', {
    peerId: 'peer', actor, isActive: () => true,
    send: msg => {
      if (msg.type !== 'accepted' && msg.type !== 'signal') return;
      signals = signals.then(() => page.evaluate(message => {
        (globalThis as unknown as { __xopcReceive(m: unknown): void }).__xopcReceive(message);
      }, msg));
    },
  }));
  const wait = async (check: string) => {
    const deadline = performance.now() + 8000;
    while (!await page.evaluate(check)) {
      if (performance.now() >= deadline) throw new Error('Timed out waiting for ' + check);
      await delay(10);
    }
  };
  const send = (payload: object) => page.evaluate(msg => {
    (globalThis as unknown as { __xopcReceive(m: unknown): void }).__xopcReceive({ type: 'dc_send', payload: msg });
  }, payload);
  await wait("events.some(e=>e.type==='playing') && events.some(e=>e.type==='dc_open')");
  const readyMs = Math.round(performance.now() - start);
  await wait('window.red');
  await send({ type: 'takeover', browserSessionId });
  await wait("events.some(e=>e.type==='status' && e.snapshot.ownControl)");
  const epoch = live.status(id, actor.actorKey)?.controlEpoch;
  const assistanceId = browserAssistance(id)?.id;
  assert(epoch && assistanceId);
  assert.equal((await runtime.execute(id, { action: 'observe' })).ok, false);
  const input = { type: 'input', epoch, seq: 1, event: { kind: 'pointer', phase: 'click', x: 0.5, y: 0.5 } };
  await page.evaluate('window.clickTime=performance.now()');
  await send(input);
  await wait("window.green && events.some(e=>e.type==='ack' && e.seq===1)");
  await send(input);
  await wait("events.some(e=>e.code==='BROWSER_INPUT_SEQUENCE')");
  await send({ type: 'handback', browserSessionId, epoch, assistanceId });
  await wait("events.some(e=>e.type==='status' && e.snapshot.controlEpoch>0 && !e.snapshot.ownControl)");
  assert.equal(browserAssistance(id)?.status, 'queued');
  await send({ ...input, seq: 2 });
  await wait("events.some(e=>e.code==='BROWSER_CONTROL_LOST')");
  const result = await runtime.execute(id, { action: 'observe' });
  assert(result.ok && result.receipt.observation);
  assert(result.receipt.observation.revision > before.revision);
  assert(result.receipt.observation.nodes.some(n => n.name === 'Signed in 1'));
  await signals;
  const path = await page.evaluate<{ local?: string; remote?: string; codec?: string }>(`(async () => {
    const stats = await receiver.getStats();
    const values = [...stats.values()];
    const pair = stats.get(values.find(s => s.type === 'transport' && s.selectedCandidatePairId)?.selectedCandidatePairId);
    const video = values.find(s => s.type === 'inbound-rtp' && s.kind === 'video');
    return {
      local: stats.get(pair?.localCandidateId)?.candidateType,
      remote: stats.get(pair?.remoteCandidateId)?.candidateType,
      codec: stats.get(video?.codecId)?.mimeType,
    };
  })()`);
  if (process.env.XOPC_BROWSER_PREVIEW_FORCE_RELAY === '1') {
    assert(path.local === 'relay' && path.remote === 'relay', 'Forced TURN requires two relay candidates');
  }
  console.log(JSON.stringify({ path, readyMs, clickToPixelMs: await page.evaluate('Math.round(window.green-window.clickTime)'),
    duplicateRejected: true, staleInputRejected: true, queued: true, verifiedClicks: 1 }));
} finally {
  live.close();
  await runtime.shutdown();
  await viewer.close();
  closeXopcDatabase();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
