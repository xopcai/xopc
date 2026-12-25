import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('./managed-browser-rtc.js', import.meta.url), 'utf8');

async function viewer(desktop = false, legacyVideo = false) {
  const events: Record<string, unknown>[] = [];
  let decoded = 0;
  let frame: (() => void) | undefined;
  const listeners: Record<string, () => void> = {};
  const on = (event: string, handler: () => void) => { listeners[event] = handler; };
  const video = {
    style: { height: '' }, videoWidth: 800, videoHeight: 600, readyState: 2, currentTime: 1,
    getBoundingClientRect: () => ({ width: 400, height: 300 }),
    requestVideoFrameCallback: (callback: () => void) => { frame = callback; return 1; },
    cancelVideoFrameCallback: () => { frame = undefined; },
    addEventListener: on,
    play: async () => { listeners.playing(); },
  };
  const requestAnimationFrame = legacyVideo ? video.requestVideoFrameCallback : (cb: () => void) => setTimeout(cb, 16);
  if (legacyVideo) Reflect.deleteProperty(video, 'requestVideoFrameCallback');
  const document = { hidden: false, body: { style: {} }, getElementById: () => video, addEventListener: on };
  const channel = {
    readyState: 'open', bufferedAmount: 0, send: vi.fn(), close() {},
    onopen() {},
    onmessage: (_event: { data: string }) => {},
  };
  const codecs = ['video/VP8', 'video/H264', 'video/rtx'].map(mimeType => ({ mimeType }));
  const transceiver = { setCodecPreferences: vi.fn() };
  const inbound = { type: 'inbound-rtp', kind: 'video', packetsReceived: 0 };
  const peer = {
    connectionState: 'connected',
    signalingState: 'stable', remoteDescription: null as { sdp: string } | null,
    addTransceiver: () => transceiver, createDataChannel: () => channel,
    createOffer: vi.fn(async (_options: object) => ({})), setLocalDescription: async () => {}, localDescription: { sdp: 'local' },
    getStats: async () => new Map([['in', { ...inbound, framesDecoded: decoded }]]),
    onconnectionstatechange() {}, ontrack(_event: { streams: object[] }) {}, close() {},
  };
  const window = {
    addEventListener: on,
    innerHeight: 745,
    visualViewport: { addEventListener: (name: string, fn: () => void) => on('viewport-' + name, fn) },
    RTCRtpReceiver: { getCapabilities: () => ({ codecs }) },
    webkit: { messageHandlers: { xopcBrowserLive: { postMessage(raw: string) { events.push(JSON.parse(raw)); } } } },
    __xopcReceive(_message: object) {},
  };
  runInNewContext(source, {
    document, window, RTCRtpReceiver: window.RTCRtpReceiver, requestAnimationFrame,
    cancelAnimationFrame: legacyVideo ? video.cancelVideoFrameCallback : clearTimeout,
    RTCPeerConnection: class { constructor() { return peer; } },
    performance: { now: () => Date.now() }, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const send = async (payload: object) => {
    window.__xopcReceive(payload);
    await vi.advanceTimersByTimeAsync(0);
  };
  const track = () => peer.ontrack({ streams: [{}] });
  await send({ type: 'accepted', takeoverId: desktop ? 'request' : undefined, dataChannel: true });
  track();
  if (desktop) channel.onmessage({ data: JSON.stringify({ type: 'active', requestId: 'request' }) });
  return {
    events, channel, peer, video, window, send, track, transceiver, inbound, frame: () => frame,
    fire: (name: string) => listeners[name](),
    present: () => { expect(frame).toBeDefined(); frame!(); },
    hidden(value: boolean) { document.hidden = value; listeners.visibilitychange(); },
    state(value: string) { peer.connectionState = value; peer.onconnectionstatechange(); },
    decoded(value: number) { decoded = value; },
    input: () => send(desktop
      ? { type: 'takeover_input', input: { type: 'key', key: 'Tab' } }
      : { type: 'dc_send', payload: { type: 'input', epoch: 1, seq: 1, event: {} } }),
  };
}

describe('mobile WebRTC player', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const sdp = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102 96\r\na=rtpmap:102 H264/90000\r\na=rtpmap:96 VP8/90000\r\n';

  it.each([true, false])('retains fallback codecs in the first offer (desktop=%s)', async desktop => {
    const v = await viewer(desktop);
    const mimeTypes = v.transceiver.setCodecPreferences.mock.calls[0][0].map((c: { mimeType: string }) => c.mimeType);
    expect(mimeTypes).toEqual(desktop ? ['video/H264', 'video/VP8', 'video/rtx'] : ['video/VP8', 'video/H264', 'video/rtx']);
  });

  it.each([true, false])('renegotiates VP8 once on a zero-frame H264 connection (desktop=%s)', async desktop => {
    const v = await viewer(desktop);
    v.peer.remoteDescription = { sdp };
    v.channel.onopen();
    await vi.advanceTimersByTimeAsync(1499);
    expect(v.peer.createOffer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(v.transceiver.setCodecPreferences).toHaveBeenLastCalledWith([{ mimeType: 'video/VP8' }, { mimeType: 'video/rtx' }]);
    expect(v.peer.createOffer).toHaveBeenNthCalledWith(2, { iceRestart: false });
    v.state('connected');
    await vi.advanceTimersByTimeAsync(1800);
    await v.input();
    expect(v.channel.send).not.toHaveBeenCalled();
    v.present();
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(v.peer.createOffer).toHaveBeenCalledTimes(2);
  });

  it('does not grant a second retry after failed VP8 renegotiation', async () => {
    const v = await viewer(true);
    v.peer.remoteDescription = { sdp };
    v.channel.onopen();
    await vi.advanceTimersByTimeAsync(6001);
    expect(v.events).toContainEqual({ type: 'failed' });
    expect(v.peer.createOffer).toHaveBeenCalledTimes(2);
  });

  it.each(['unsupported', 'partial', 'decoded', 'presented', 'privacy', 'offline', 'stopped'])(
    'skips a premature codec change when %s', async cause => {
      const v = await viewer();
      v.peer.remoteDescription = { sdp: cause === 'unsupported' ? sdp.split('a=rtpmap:96')[0] : sdp };
      v.channel.onopen();
      if (cause === 'partial') v.inbound.packetsReceived = 1;
      if (cause === 'decoded') v.decoded(1);
      if (cause === 'presented') v.present();
      if (cause === 'privacy') v.hidden(true);
      if (cause === 'offline') v.state('disconnected');
      if (cause === 'stopped') await v.send({ type: 'stop' });
      await vi.advanceTimersByTimeAsync(1600);
      expect(v.peer.createOffer).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the first-frame deadline armed after a desktop playing event with no frames', async () => {
    const v = await viewer(true);
    await vi.advanceTimersByTimeAsync(6001);
    expect(v.events).toContainEqual({ type: 'failed' });
    expect(v.events).not.toContainEqual({ type: 'presented' });
  });

  it.each([true, false])('gates input on fresh, visible media for desktop=%s', async desktop => {
    const v = await viewer(desktop);
    const ready = { type: desktop ? 'presented' : 'playing' };
    await v.input();
    expect(v.channel.send).not.toHaveBeenCalled();
    v.video.videoWidth = 0;
    v.present();
    expect(v.events).not.toContainEqual(ready);
    await vi.advanceTimersByTimeAsync(100);
    v.video.videoWidth = 800;
    v.present();
    expect(v.events.slice(-3)).toEqual([
      { type: 'video_size', width: 800, height: 600 },
      { type: 'media_state', state: 'presented', firstFrameMs: 100, sincePresentationMs: 0 },
      ready,
    ]);
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
    const stale = v.frame();
    await v.send({ type: 'privacy', active: true });
    await v.input();
    await v.send({ type: 'privacy', active: false });
    stale?.();
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
    v.present();
    v.hidden(true);
    await v.input();
    v.hidden(false);
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
    v.present();
    v.state('disconnected');
    await v.input();
    v.state('connected');
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
    v.present();
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(2);
  });

  it('retains a single static frame while ICE finishes connecting', async () => {
    const v = await viewer();
    v.state('connecting');
    v.present();
    expect(v.events).not.toContainEqual({ type: 'playing' });
    v.state('connected');
    expect(v.events).toContainEqual({ type: 'playing' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(v.events.some(e => e.state === 'stalled' || e.type === 'quality')).toBe(false);
  });

  it.each(['resize', 'playing', 'loadedmetadata', 'layout'])('retains a static frame until %s supplies geometry', async event => {
    const v = await viewer(true);
    v.video.videoWidth = 0;
    v.present();
    expect(v.events).not.toContainEqual({ type: 'presented' });
    v.video.videoWidth = 800;
    if (event === 'layout') await vi.advanceTimersByTimeAsync(16);
    else v.fire(event);
    expect(v.events).toContainEqual({ type: 'presented' });
    await vi.advanceTimersByTimeAsync(16);
    expect(v.events.filter(e => e.type === 'presented')).toHaveLength(1);
  });

  it('repairs a collapsed WebView viewport without bypassing the measured bounds check', async () => {
    const v = await viewer(true);
    v.video.getBoundingClientRect = () => ({ width: 412, height: 0 });
    v.present();
    expect(v.video.style.height).toBe('745px');
    expect(v.events).not.toContainEqual({ type: 'presented' });
    v.video.getBoundingClientRect = () => ({ width: 412, height: parseInt(v.video.style.height, 10) });
    await vi.advanceTimersByTimeAsync(16);
    expect(v.events).toContainEqual({ type: 'presented' });
    v.window.innerHeight = 412;
    v.fire('viewport-resize');
    expect(v.video.style.height).toBe('412px');
  });

  it('keeps local and remote privacy independent and does not expose payloads in telemetry', async () => {
    const v = await viewer();
    v.present();
    await v.send({ type: 'privacy', active: true });
    const remote = (active: boolean) => v.channel.onmessage({
      data: JSON.stringify({ type: 'privacy_pause', active, controlOwner: 'sensitive' }),
    });
    remote(true);
    await v.send({ type: 'privacy', active: false });
    expect(v.frame()).toBeUndefined();
    await v.input();
    expect(v.channel.send).not.toHaveBeenCalled();
    remote(false);
    v.present();
    expect(JSON.stringify(v.events.filter(event => event.type === 'media_state'))).not.toContain('sensitive');
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
  });

  it('requires progress on a legacy WebView after visibility is restored', async () => {
    const v = await viewer(true, true);
    v.present();
    v.hidden(true);
    v.hidden(false);
    v.present();
    await v.input();
    expect(v.channel.send).not.toHaveBeenCalled();
    v.video.currentTime++;
    v.present();
    await v.input();
    expect(v.channel.send).toHaveBeenCalledTimes(1);
  });

  it('cannot bypass disabled desktop input via the generic browser channel', async () => {
    const v = await viewer(true);
    v.present();
    await v.send({ type: 'disable_input' });
    await v.input();
    await v.send({ type: 'dc_send', payload: { type: 'key', key: 'Tab' } });
    expect(v.channel.send).not.toHaveBeenCalled();
  });

  it('detects new decodes without presentation and requires a new compositor frame for recovery', async () => {
    const v = await viewer();
    v.present();
    await vi.advanceTimersByTimeAsync(1000);
    v.decoded(10);
    await vi.advanceTimersByTimeAsync(1000);
    v.decoded(20);
    await vi.advanceTimersByTimeAsync(1000);
    expect(v.events).toContainEqual(expect.objectContaining({ state: 'stalled' }));
    expect(v.events).toContainEqual({ type: 'quality', quality: 'snapshot' });
    await vi.advanceTimersByTimeAsync(15_000);
    v.decoded(30);
    await vi.advanceTimersByTimeAsync(1000);
    expect(v.events.filter(e => e.type === 'playing')).toHaveLength(1);
    v.present();
    expect(v.events.filter(e => e.type === 'playing')).toHaveLength(2);
  });

  it('rejects callbacks and media notifications from the prior peer', async () => {
    const v = await viewer();
    const oldFrame = v.frame()!;
    await v.send({ type: 'stop' });
    await v.send({ type: 'accepted', dataChannel: true });
    oldFrame();
    expect(v.events).not.toContainEqual({ type: 'playing' });
    v.track();
    v.present();
    expect(v.events).toContainEqual({ type: 'playing' });
  });
});
