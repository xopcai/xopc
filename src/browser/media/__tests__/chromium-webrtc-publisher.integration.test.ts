import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';
import { expect, it, vi } from 'vitest';

import { createLoopbackWebRtcPublisher } from '../chromium-webrtc-publisher.js';

it('discards a paused in-flight decode and presents a single fresh static frame over WebRTC', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const publisher = await browser.newPage();
    const receiver = await browser.newPage({ viewport: { width: 640, height: 392 } });
    await receiver.setContent('<style>body{background:red}</style>');
    const bytes = await receiver.screenshot({ type: 'jpeg', quality: 68 });
    const frame = { bytes, width: 640, height: 392, timestamp: Date.now() };

    const player = fileURLToPath(new URL('../../../../packages/browser-control-contract/webrtc-player/managed-browser-rtc.js', import.meta.url));
    const states: string[] = [];
    let signalQueue = Promise.resolve();
    const session = await createLoopbackWebRtcPublisher(async url => {
      await publisher.goto(url);
      return () => publisher.close();
    }, { iceServers: [], iceTransportPolicy: 'all' }, {
      onControl: vi.fn(),
      onClosed: vi.fn(),
      onSignal: signal => {
        signalQueue = signalQueue.then(() => receiver.evaluate(msg => {
          (globalThis as unknown as { __xopcReceive: (payload: unknown) => void }).__xopcReceive(msg);
        }, { type: 'signal', signal }));
      },
    });
    try {
      // Stall just one decode, then cross both privacy boundaries before it completes.
      await publisher.evaluate(`{
        const decode = window.createImageBitmap;
        window.createImageBitmap = async blob => {
          window.createImageBitmap = decode;
          await new Promise(resolve => { window.finishDecode = resolve; });
          return decode(blob);
        };
      }`);
      session.pushFrame(frame);
      await publisher.waitForFunction('!!window.finishDecode');
      session.setPrivacyPaused(true, 'other');
      session.setPrivacyPaused(false);
      session.pushFrame(frame);
      await publisher.waitForFunction('document.querySelector("canvas").getContext("2d").getImageData(0,0,1,1).data[0] === 11');
      await publisher.evaluate('window.finishDecode()');
      await vi.waitFor(() => expect(session.getStats().framesPainted).toBe(1));

      // Start negotiating only after the last source paint. No additional source
      // frames or synthetic interactions are allowed to unstick the sender.
      await receiver.exposeFunction('hostMessage', (raw: string) => {
        const message = JSON.parse(raw);
        if (message.type === 'signal') return session.handleSignal(message.signal);
        if (message.type === 'media_state') states.push(message.state);
      });
      await receiver.evaluate(`{
        window.webkit = { messageHandlers: { xopcBrowserLive: { postMessage: window.hostMessage } } };
        const video = document.createElement('video');
        video.id = 'video';
        video.autoplay = video.muted = true;
        document.body.append(video);
        const ctx = document.createElement('canvas').getContext('2d');
        function presented(_, meta) {
          ctx.drawImage(video, 0, 0, 1, 1);
          const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
          if (r > 180 && g < 100 && b < 100) window.receivedSize = [meta.width, meta.height];
          else video.requestVideoFrameCallback(presented);
        }
        video.requestVideoFrameCallback(presented);
      }`);
      await receiver.addScriptTag({ path: player });
      await receiver.evaluate(`window.__xopcReceive({ type: 'accepted', ice: { iceServers: [] }, dataChannel: true })`);
      const size = await receiver.waitForFunction('window.receivedSize', undefined, { timeout: 8000 });
      await vi.waitFor(() => expect(states).toContain('presented'));
      expect(states.filter(state => state === 'retry_vp8').length).toBeLessThanOrEqual(1);
      expect(await size.jsonValue()).toEqual([640, 392]);
      await vi.waitFor(() => expect(session.getStats().framesSent).toBeGreaterThan(0), { timeout: 3000 });
      expect(session.getStats()).toMatchObject({ framesReceived: 2, framesPainted: 1, decodeErrors: 0 });
    } finally {
      await session.close();
      await signalQueue;
    }
  } finally {
    await browser.close();
  }
}, 20_000);
