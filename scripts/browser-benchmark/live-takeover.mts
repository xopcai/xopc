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
// The Android test holds a dedicated app WebView open. ADB carries signaling only.
const serial = process.env.XOPC_PROBE_ANDROID_SERIAL;
const devices = serial ? await playwright._android.devices({ omitDriverInstall: true }) : [];
const device = devices.find(d => d.serial() === serial);
const viewer = serial ? undefined : await playwright.chromium.launch();
let verified = false;
let mobilePage: import('playwright-core').Page | undefined;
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
  if (serial) {
    assert(device, 'The selected Android test device is not connected');
    const webView = await device.webView({ pkg: 'ai.xopc.xopc' }, { timeout: 20_000 });
    const target = await webView.page();
    await target.waitForURL('https://appassets.androidplatform.net/assets/managed-browser-rtc.html', { timeout: 5000 });
    await target.waitForFunction('window.xopcNetworkProbe === true', undefined, { timeout: 5000 });
    mobilePage = target;
  }
  const page = mobilePage ?? await viewer!.newPage({ viewport: { width: 412, height: 745 } });
  if (!mobilePage) {
    await page.goto(pathToFileURL(join(import.meta.dirname, '../../packages/browser-control-contract/webrtc-player/managed-browser-rtc.html')).href);
  }
  await page.exposeFunction('fromPlayer', (raw: string) => {
    const message = JSON.parse(raw);
    if (message.type === 'signal') return live.handleWebRtcSignal('view', 'peer', message.signal);
  });
  await page.evaluate(`{
    window.events = [];
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(...args) { super(...args); window.receiver = this; }
    };
    const channel = new MessageChannel();
    window.__xopcReceive = msg => channel.port1.postMessage(JSON.stringify(msg));
    channel.port1.onmessage = ({data}) => {
      const msg = JSON.parse(data);
      if (msg.type === 'signal') return window.fromPlayer(data);
      window.events.push(msg.type === 'dc_message' ? msg.payload : msg);
    };
    window.postMessage('xopc-browser-preview', '*', [channel.port2]);
    const video = document.getElementById('video');
    const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    function paint() {
      ctx.drawImage(video, Math.floor(video.videoWidth / 4), Math.floor(video.videoHeight / 4), 1, 1, 0, 0, 1, 1);
      const [r,g] = ctx.getImageData(0,0,1,1).data;
      window.pixel = [r, g];
      if (r > 100 && g < 50) window.red = true;
      if (g > 100 && r < 50) window.green = performance.now();
      else video.requestVideoFrameCallback(paint);
    }
    video.requestVideoFrameCallback(paint);
  }`);
  await page.waitForFunction("events.some(e=>e.type==='ready')", undefined, { timeout: 3000 });
  let signals = Promise.resolve();
  const start = performance.now();
  const actor = { actorKey: 'mobile', principalId: 'fixture', deviceName: 'Test viewer' };
  assert(await live.openWebRtcViewer(id, 'view', {
    peerId: 'peer', actor, isActive: () => true,
    send: msg => {
      if (msg.type !== 'accepted' && msg.type !== 'signal') return;
      if (msg.type === 'accepted' && msg.ice && serial?.startsWith('emulator-')) {
        // Only remap receiver URLs. The publisher uses the original host address.
        const iceServers = msg.ice.iceServers.map(server => ({
          ...server, urls: server.urls.map(url => url.replace(/^turn:127[.]0[.]0[.]1:/, 'turn:10.0.2.2:')),
        }));
        msg = { ...msg, ice: { ...msg.ice, iceServers } };
      }
      signals = signals.then(() => page.evaluate(message => {
        (globalThis as unknown as { __xopcReceive(m: unknown): void }).__xopcReceive(message);
      }, msg));
    },
  }));
  const wait = async (check: string) => {
    const deadline = performance.now() + 8000;
    while (!await page.evaluate(check)) {
      if (performance.now() >= deadline) {
        const diagnostic = await page.evaluate(`JSON.stringify({
          pixel: window.pixel, width: document.getElementById('video').videoWidth,
          state: window.receiver?.connectionState, events: events.slice(-5).map(e => e.type),
        })`);
        throw new Error(`Timed out waiting for ${check} (${diagnostic})`);
      }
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
  const path = await page.evaluate<{ local?: string; remote?: string; codec?: string; rttMs?: number }>(`(async () => {
    const stats = await receiver.getStats();
    const values = [...stats.values()];
    const pair = stats.get(values.find(s => s.type === 'transport' && s.selectedCandidatePairId)?.selectedCandidatePairId);
    const video = values.find(s => s.type === 'inbound-rtp' && s.kind === 'video');
    return {
      local: stats.get(pair?.localCandidateId)?.candidateType,
      remote: stats.get(pair?.remoteCandidateId)?.candidateType,
      codec: stats.get(video?.codecId)?.mimeType,
      rttMs: pair?.currentRoundTripTime == null ? undefined : Math.round(pair.currentRoundTripTime * 1000),
    };
  })()`);
  assert(path.local && path.remote && path.codec, 'Missing selected ICE pair or video codec');
  if (process.env.XOPC_BROWSER_PREVIEW_FORCE_RELAY === '1') {
    assert(path.local === 'relay' && path.remote === 'relay', 'Forced TURN requires two relay candidates');
  }
  verified = true;
  console.log(JSON.stringify({ receiver: serial ? 'android-webview' : 'chromium', path, readyMs, clickToPixelMs: await page.evaluate('Math.round(window.green-window.clickTime)'),
    duplicateRejected: true, staleInputRejected: true, queued: true, verifiedClicks: 1 }));
} finally {
  live.close();
  await runtime.shutdown();
  const title = verified ? 'xopc-probe-complete' : 'xopc-probe-failed';
  await mobilePage?.evaluate(`document.title = '${title}'`).catch(() => {});
  await Promise.all(devices.map(d => d.close()));
  await viewer?.close();
  closeXopcDatabase();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
