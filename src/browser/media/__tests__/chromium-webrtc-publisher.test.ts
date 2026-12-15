import { once } from 'node:events';
import { createRequire } from 'node:module';

import { describe, expect, it, vi } from 'vitest';

import { createLoopbackWebRtcPublisher } from '../chromium-webrtc-publisher.js';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');
const ice = { iceServers: [], iceTransportPolicy: 'all' as const };
const callbacks = () => ({ onSignal: vi.fn(), onControl: vi.fn(), onClosed: vi.fn() });
const frame = (tag: number) => ({ bytes: Uint8Array.of(tag), width: 1, height: 1, timestamp: Date.now() });

describe('Chromium publisher loopback', () => {
  it('bounds pending frames by decoder credit, drops stale work and recovers after decode errors', async () => {
    let client!: InstanceType<typeof WebSocket>;
    const received: number[] = [];
    const cb = callbacks();
    const session = await createLoopbackWebRtcPublisher(async url => {
      client = new WebSocket(url.replace('http:', 'ws:'));
      client.on('message', (data, binary) => {
        if (binary) received.push(Number(new Uint8Array(data as Buffer)[0]));
      });
      await once(client, 'open');
      client.send(JSON.stringify({ type: 'ready' }));
      return async () => { client.close(); };
    }, ice, cb);
    const ack = (result: string) => client.send(JSON.stringify({ type: 'frame_done', result }));
    try {
      for (let tag = 1; tag <= 20; tag++) session.pushFrame(frame(tag));
      await vi.waitFor(() => expect(received).toEqual([1]));
      expect(session.getStats()).toMatchObject({ framesReceived: 20, framesCoalesced: 18 });
      ack('error');
      await vi.waitFor(() => expect(received).toEqual([1, 20]));
      session.pushFrame(frame(21));
      session.setPrivacyPaused(true);
      session.pushFrame(frame(22));
      session.setPrivacyPaused(false);
      session.pushFrame(frame(23));
      ack('discarded');
      await vi.waitFor(() => expect(received).toEqual([1, 20, 23]));
      ack('painted');
      await vi.waitFor(() => expect(session.getStats()).toMatchObject({
        framesReceived: 22, framesPainted: 1, decodeErrors: 1, framesCoalesced: 18,
      }));
    } finally {
      await session.close();
    }
    session.pushFrame(frame(24));
    expect(session.getStats().framesReceived).toBe(22);
    expect(cb.onClosed).not.toHaveBeenCalled();
  });

  it('propagates failed page startup without a second unhandled rejection', async () => {
    const create = createLoopbackWebRtcPublisher(async () => { throw new Error('open failed'); }, ice, callbacks());
    await expect(create).rejects.toThrow('open failed');
  });
});
