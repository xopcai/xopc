import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';
import type { Browser, BrowserContext } from 'playwright-core';

const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
const root = await mkdtemp(join(tmpdir(), 'xopc-chrome-isolation-'));
const extension = join(root, 'extension');
await mkdir(extension);
await writeFile(join(extension, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'xopc isolated browser fixture', version: '1.0.0',
  permissions: ['debugger', 'tabs', 'storage', 'scripting', 'sidePanel'],
  host_permissions: ['http://127.0.0.1/*'],
  action: {},
  background: { service_worker: 'background.js' },
}));
await build({
  stdin: {
    contents: `import * as cdp from './packages/browser-ext/src/cdp.ts';
      import { installBrowserPreview } from './packages/browser-ext/src/browser-preview.ts';
      import { automationSessions } from './packages/browser-ext/src/session-manager.ts';
      globalThis.fixtureCdp = cdp;
      globalThis.fixtureSessions = automationSessions;
      globalThis.fixturePreviewMessages = [];
      globalThis.fixturePreviewFrames = [];
      globalThis.fixtureWait = async check => {
        for (let attempt = 0; attempt < 80; attempt++) {
          if (check()) return;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error('Timed out waiting for Chrome task preview');
      };
      globalThis.fixturePreview = installBrowserPreview(message => globalThis.fixturePreviewMessages.push(message));`,
    resolveDir: resolve('.'), loader: 'ts',
  },
  bundle: true,
  plugins: [{
    name: 'fixture-preview-sink',
    setup(plugin) {
      plugin.onResolve({ filter: /^\.\/sidepanel\/auth$/ }, () => ({ path: 'preview-sink', namespace: 'fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: `export async function gatewayFetch(path, options) {
          globalThis.fixturePreviewFrames.push({ path, bytes: Array.from(options.body) });
          return new Response(null, { status: 204 });
        }`,
      }));
    },
  }],
  outfile: join(extension, 'background.js'),
});

const site = createServer((request, response) => {
  const name = request.url === '/a' ? 'A' : 'B';
  response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'xopc_profile_fixture=shared; Path=/' })
    .end(`<!doctype html><title>Window ${name}</title><button onclick="this.textContent='Done ${name}'">Action ${name}</button>`);
});
site.listen(0, '127.0.0.1');
await once(site, 'listening');
const address = site.address();
assert(address && typeof address !== 'string');
let context: BrowserContext | undefined;
let receiverBrowser: Browser | undefined;
try {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  const origin = `http://127.0.0.1:${address.port}`;
  await context.grantPermissions(['microphone'], { origin });
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))
    ?? await context.waitForEvent('serviceworker', { predicate: item => item.url().endsWith('/background.js'), timeout: 15_000 });
  const deadline = setTimeout(() => void context?.close(), 35_000);
  const result = await worker.evaluate(async origin => {
    const cdp = (globalThis as unknown as { fixtureCdp: {
      ensureAttached(tabId: number): Promise<void>;
      isControlPaused(): Promise<boolean>;
      pauseControl(): Promise<void>;
      resumeControl(): Promise<void>;
      pauseTabControl(tabId: number): Promise<void>;
      resumeTabControl(tabId: number): Promise<void>;
      evaluate(tabId: number, expression: string): Promise<unknown>;
    } }).fixtureCdp;
    const ids: Array<{ windowId: number; tabId: number }> = [];
    for (const path of ['/a', '/b']) {
      const created = await chrome.windows.create({ url: origin + path, focused: false });
      const tabId = created?.tabs?.[0]?.id;
      if (tabId == null || created?.id == null) throw new Error('Fixture window did not open');
      for (let attempt = 0; ; attempt++) {
        if ((await chrome.tabs.get(tabId)).status === 'complete') break;
        if (attempt === 49) throw new Error('Fixture page did not finish loading');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      ids.push({ windowId: created.id, tabId });
    }
    const [a, b] = ids;
    if (!a || !b || a.windowId === b.windowId) throw new Error('Expected separate browser windows');
    const aTab = a.tabId;
    const bTab = b.tabId;
    await cdp.ensureAttached(aTab);
    await cdp.ensureAttached(bTab);
    const aTitle = await cdp.evaluate(aTab, 'document.title');
    const bTitle = await cdp.evaluate(bTab, 'document.title');
    const sharedCookie = await cdp.evaluate(bTab, 'document.cookie');
    await cdp.pauseTabControl(aTab);
    const blockedTab = await cdp.evaluate(aTab, 'document.title').then(() => false, (error: Error) => error.message.includes('BROWSER_CONTROL_REVOKED'));
    const otherTab = await cdp.evaluate(bTab, 'document.title');
    await cdp.resumeTabControl(aTab);
    const resumedTab = await cdp.evaluate(aTab, 'document.title');
    await chrome.windows.remove(a.windowId);
    const afterClose = await cdp.evaluate(bTab, 'document.querySelector("button").click(); document.querySelector("button").textContent');
    const pausedAfterClose = await cdp.isControlPaused();
    await Promise.race([cdp.pauseControl(), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during pause')), 8000))]);
    const blockedByPause = await cdp.evaluate(bTab, 'document.title').then(() => false, (error: Error) => error.message.includes('BROWSER_CONTROL_REVOKED'));
    await Promise.race([cdp.resumeControl(), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during resume')), 8000))]);
    const afterResume = await Promise.race([cdp.evaluate(bTab, 'document.title'), new Promise((_, reject) => setTimeout(() => reject(new Error('Chrome fixture stalled during reattach')), 8000))]);
    const fixture = globalThis as unknown as {
      fixtureSessions: Map<string, { activeTabId: number; tabIds: number[] }>;
      fixturePreview: NonNullable<ReturnType<typeof import('../packages/browser-ext/src/browser-preview').installBrowserPreview>>;
      fixturePreviewMessages: Array<{ type: string; requestId: string }>;
      fixturePreviewFrames: Array<{ path: string; bytes: number[] }>;
      fixtureWait: (check: () => boolean) => Promise<void>;
    };
    fixture.fixtureSessions.set('session', { activeTabId: bTab, tabIds: [bTab] });
    await cdp.evaluate(bTab, 'history.replaceState(null, "", "#/login"); document.body.insertAdjacentHTML("beforeend", "<input type=password>");');
    fixture.fixturePreview.receive({ type: 'requested', requestId: 'watch', conversationId: 'conversation',
      browserSessionId: 'session', origin, tabId: bTab, viewer: 'Phone' });
    await fixture.fixtureWait(() => fixture.fixturePreviewMessages.some(message => message.type === 'accept' && message.requestId === 'watch'));
    fixture.fixturePreview.receive({ type: 'accepted', requestId: 'watch' });
    fixture.fixturePreview.receive({ type: 'quality', requestId: 'watch', quality: 'snapshot', snapshotToken: 'fixture-token' });
    await fixture.fixtureWait(() => fixture.fixturePreviewFrames.length > 0);
    const frame = fixture.fixturePreviewFrames[0]!;
    const autoPreview = frame.path === '/api/browser/preview/watch/snapshot' && frame.bytes.length > 256
      && frame.bytes[0] === 255 && frame.bytes[1] === 216;
    return { aTitle, bTitle, sharedCookie, blockedTab, otherTab, resumedTab, afterClose, pausedAfterClose, blockedByPause, afterResume,
      autoPreview };
  }, origin).finally(() => clearTimeout(deadline));
  assert.deepEqual(result, {
    aTitle: 'Window A', bTitle: 'Window B', sharedCookie: 'xopc_profile_fixture=shared', afterClose: 'Done B',
    blockedTab: true, otherTab: 'Window B', resumedTab: 'Window A',
    pausedAfterClose: false, blockedByPause: true, afterResume: 'Window B',
    autoPreview: true,
  });
  receiverBrowser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const receiverContext = await receiverBrowser.newContext();
  await receiverContext.grantPermissions(['microphone'], { origin });
  const viewer = await receiverContext.newPage();
  await viewer.goto(`${origin}/viewer`);
  const offer = await viewer.evaluate(async () => {
    const peer = new RTCPeerConnection();
    peer.addTransceiver('video', { direction: 'recvonly' });
    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    document.body.append(video);
    peer.ontrack = event => { video.srcObject = event.streams[0] ?? new MediaStream([event.track]); };
    Reflect.set(window, 'fixturePreviewPeer', peer);
    await peer.setLocalDescription(await peer.createOffer());
    await Promise.race([
      new Promise<void>(resolve => {
        if (peer.iceGatheringState === 'complete') { resolve(); return; }
        peer.addEventListener('icegatheringstatechange', () => {
          if (peer.iceGatheringState === 'complete') resolve();
        });
      }),
      new Promise<void>(resolve => setTimeout(resolve, 1500)),
    ]);
    return peer.localDescription!.sdp;
  });
  const answer = await worker.evaluate(async sdp => {
    const preview = Reflect.get(globalThis, 'fixturePreview');
    const messages = Reflect.get(globalThis, 'fixturePreviewMessages');
    const wait = Reflect.get(globalThis, 'fixtureWait');
    preview.receive({ type: 'lease', requestId: 'watch' });
    preview.receive({ type: 'quality', requestId: 'watch', quality: 'normal' });
    preview.receive({ type: 'signal', requestId: 'watch', signal: { type: 'offer', sdp } });
    await wait(() => messages.some((message: { signal?: { type: string } }) => message.signal?.type === 'answer')
      && messages.some((message: { signal?: { type: string } }) => message.signal?.type === 'candidate'));
    return messages.filter((message: { type: string }) => message.type === 'signal');
  }, offer);
  await viewer.evaluate(async messages => {
    const peer = Reflect.get(window, 'fixturePreviewPeer') as RTCPeerConnection;
    await peer.setRemoteDescription(messages.find((message: { signal: { type: string } }) => message.signal.type === 'answer').signal);
    for (const message of messages) if (message.signal.type === 'candidate') await peer.addIceCandidate(message.signal);
  }, answer);
  await viewer.waitForFunction(() => {
    const video = document.querySelector('video');
    return video && video.videoWidth > 0 && video.currentTime > 0;
  }, undefined, { timeout: 8000 }).catch(async error => {
    const rtcState = await viewer.evaluate(async () => {
      const peer = Reflect.get(window, 'fixturePreviewPeer') as RTCPeerConnection;
      const stats = Array.from((await peer.getStats()).values());
      return {
        ice: peer.iceConnectionState, connection: peer.connectionState,
        offerHostCandidates: (peer.localDescription?.sdp.match(/^a=candidate:.* typ host/gm) ?? []).length,
        incomingVideo: stats.filter(stat => stat.type === 'inbound-rtp').map(stat => ({ frames: stat.framesDecoded, packets: stat.packetsReceived })),
        pairs: stats.filter(stat => stat.type === 'candidate-pair').map(stat => stat.state),
      };
    });
    console.error(rtcState);
    throw error;
  });
  await worker.evaluate(async () => {
    const tabId = Reflect.get(globalThis, 'fixtureSessions').get('session').activeTabId;
    const cdp = Reflect.get(globalThis, 'fixtureCdp');
    await cdp.evaluate(tabId, 'location.hash = "#/checkout"; document.body.insertAdjacentHTML("beforeend", "<input autocomplete=cc-number>");');
  });
  const checkoutStart = await viewer.locator('video').evaluate(video => video.currentTime);
  await viewer.waitForFunction(time => (document.querySelector('video')?.currentTime ?? 0) > time + 0.25, checkoutStart, { timeout: 3000 });
  assert.equal(await worker.evaluate(() => Reflect.get(globalThis, 'fixturePreview').status()?.sharing), true);
  console.log(JSON.stringify({ passed: true, checks: [
    'distinct windows using the same profile', 'closing A preserves actual CDP control of B',
    'explicit Chrome pause blocks dispatch and resume restores control',
    'pausing one tab leaves the other tab controllable and restores the original tab on resume',
    'Chrome previews login and checkout in JPEG and WebRTC without a toolbar click or a content-based pause',
  ] }));
} finally {
  await receiverBrowser?.close();
  await context?.close();
  site.closeAllConnections();
  await new Promise<void>(resolve => site.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
