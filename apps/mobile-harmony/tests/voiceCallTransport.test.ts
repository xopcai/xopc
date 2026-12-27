vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({
  connectionProof: async () => ({ 'X-Xopc-Proof': 'test-proof' }),
}));
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeVoiceV4Frame } from '../../../packages/realtime-protocol/src/voice-frame-v4';

const mocks = vi.hoisted(() => ({ create: vi.fn(), warn: vi.fn(), info: vi.fn(), now: 1000 }));
vi.mock('@kit.NetworkKit', () => ({ webSocket: { createWebSocket: mocks.create } }));
vi.mock('@kit.BasicServicesKit', () => ({ systemDateTime: { TimeType: { STARTUP: 1 }, getUptime: () => mocks.now } }));
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { warn: mocks.warn, info: mocks.info } }));
vi.mock('@kit.ArkTS', () => ({
  util: {
    generateRandomUUID: () => randomUUID(),
    TextEncoder: class {
      encodeInto(value: string): Uint8Array {
        return new TextEncoder().encode(value);
      }
    },
    TextDecoder: class {
      decodeToString(value: Uint8Array): string {
        return new TextDecoder('utf-8', { fatal: true }).decode(value);
      }
    },
  },
}));

import { XopcVoiceCallTransport } from '../entry/src/main/ets/service/voiceCallTransport.ets';
import type { XopcVoiceSession } from '../entry/src/main/ets/model/voice.ets';

class FakeSocket {
  listeners = new Map<string, (...args: any[]) => void>();
  send = vi.fn(async () => true);
  close = vi.fn(async () => {});
  connect = vi.fn(async () => {
    this.listeners.get('open')?.({ code: 0 }, {});
  });
  on(event: string, listener: (...args: any[]) => void): void {
    this.listeners.set(event, listener);
  }
  off(event: string): void {
    this.listeners.delete(event);
  }
  event(seq: number, type: string, payload: object, protocolVersion = 4): void {
    this.listeners.get('message')?.(
      { code: 0 },
      JSON.stringify({
        protocolVersion,
        eventId: randomUUID(),
        seq,
        type,
        sentAt: Date.now(),
        sessionId: 'voice-session',
        payload,
      }),
    );
  }
  binary(buf: ArrayBuffer): void {
    this.listeners.get('message')?.({ code: 0 }, buf);
  }
}

function makeV4Session(overrides: Partial<XopcVoiceSession> = {}): XopcVoiceSession {
  return {
    sessionId: 'voice-session',
    ticket: 't'.repeat(32),
    ticketExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    resumeToken: 'r'.repeat(32),
    resumeGraceMs: 30_000,
    websocketPath: '/api/voice/realtime/v4/ws',
    protocolVersion: 4,
    connectionEpoch: 7,
    purpose: 'conversation',
    inputMode: 'hybrid_eou',
    bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
    inputFormat: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
    media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
    limits: { maxBinaryFrameBytes: 65536, maxSessionMs: 60000, idleTimeoutMs: 30000 },
    route: { engine: 'omni' },
    ...overrides,
  };
}

function xop4Identity(frame: ArrayBuffer): {
  magic: number;
  version: number;
  kind: number;
  epoch: number;
  streamId: number;
  seq: number;
  timestampMs: number;
} {
  const header = new DataView(frame);
  return {
    magic: header.getUint32(0, false),
    version: header.getUint8(4),
    kind: header.getUint8(5),
    epoch: header.getUint16(8, false),
    streamId: header.getUint32(12, false),
    seq: header.getUint32(16, false),
    timestampMs: header.getUint32(20, false),
  };
}

describe('Harmony realtime voice v4 transport', () => {
  let socket: FakeSocket;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.now = 1000;
    socket = new FakeSocket();
    mocks.create.mockReturnValue(socket);
  });

  it('rejects retired v3 sessions and non-v4 websocket paths', async () => {
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: vi.fn(),
      onRtt: vi.fn(),
    });
    await expect(
      transport.connect(
        'https://gateway.example',
        makeV4Session({ protocolVersion: 3, websocketPath: '/api/voice/realtime/v3/ws' }),
      ),
    ).rejects.toThrow('SECURE_ROUTE_REQUIRED');

    await expect(
      transport.connect(
        'https://gateway.example',
        makeV4Session({ websocketPath: '/api/voice/realtime/v3/ws' }),
      ),
    ).rejects.toThrow('SECURE_ROUTE_REQUIRED');
  });

  it('does not reuse a consumed ticket when the socket closes before ready', async () => {
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: vi.fn(),
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    const result = expect(connected).rejects.toThrow('NETWORK');
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(1));
    socket.listeners.get('close')?.({ code: 0 }, { code: 1006 });
    await result;
    expect(mocks.create).toHaveBeenCalledTimes(1);
    await transport.close();
  });

  it('falls back to v4 proxy before session.start and ignores stale callbacks from the first socket', async () => {
    const first = socket;
    const second = new FakeSocket();
    let staleOpen: ((...args: any[]) => void) | undefined;
    let staleClose: ((...args: any[]) => void) | undefined;
    first.connect.mockImplementation(async () => {
      staleOpen = first.listeners.get('open');
      staleClose = first.listeners.get('close');
      throw new Error('handshake failed');
    });
    mocks.create.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const close = vi.fn();
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: close,
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    await vi.waitFor(() => expect(second.send).toHaveBeenCalledTimes(1));
    expect(second.connect.mock.calls[0]?.[0]).toBe('wss://gateway.example/api/realtime/v1/ws?transport=voice-v4');
    staleOpen?.({ code: 0 }, {});
    staleClose?.({ code: 0 }, { code: 1006 });
    expect(first.send).not.toHaveBeenCalled();
    expect(second.send).toHaveBeenCalledTimes(1);
    second.event(1, 'session.ready', { connectionEpoch: 7, route: { engine: 'omni' } });
    await connected;
    expect(close).not.toHaveBeenCalled();
    await transport.close();
  });

  it('preserves fatal errors received during setup instead of retrying their ticket', async () => {
    const close = vi.fn();
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: close,
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    const result = expect(connected).rejects.toThrow('PROVIDER_UNAVAILABLE');
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(1));
    socket.event(1, 'session.error', { code: 'PROVIDER_UNAVAILABLE', recoverable: false });
    await result;
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    await transport.close();
  });

  it('returns a retryable timeout without resending session.start', async () => {
    vi.useFakeTimers();
    try {
      const transport = new XopcVoiceCallTransport({
        onEvent: vi.fn(),
        onAudio: vi.fn(),
        onClose: vi.fn(),
        onRtt: vi.fn(),
      });
      const connected = transport.connect('https://gateway.example', makeV4Session());
      const result = expect(connected).rejects.toThrow('CONNECT_TIMEOUT');
      await vi.advanceTimersByTimeAsync(30000);
      await result;
      expect(mocks.create).toHaveBeenCalledTimes(1);
      await transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves a fatal server error code and logs the transport shutdown reason', async () => {
    const close = vi.fn();
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: close,
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    socket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
    await connected;
    socket.event(2, 'session.error', { code: 'OMNI_PROVIDER_ERROR', recoverable: false });
    expect(close).toHaveBeenCalledWith('OMNI_PROVIDER_ERROR');
    expect(mocks.warn).toHaveBeenCalledWith(0x0000, 'XopcVoice', 'Voice session failed: %{public}s', 'OMNI_PROVIDER_ERROR');
    expect(mocks.warn).toHaveBeenCalledWith(0x0000, 'XopcVoice', 'Voice transport stopped: %{public}s', 'OMNI_PROVIDER_ERROR');
  });

  it('decodes XOP4 downlink audio and maps streamId to responseId', async () => {
    const onAudio = vi.fn();
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio,
      onClose: vi.fn(),
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    socket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
    await connected;

    socket.event(2, 'response.created', { responseId: 'resp-42', streamId: 11 });
    const downlink = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 7,
      durationMs: 20,
      streamId: 11,
      seq: 1,
      timestampMs: 20,
      payload: new Uint8Array(960).fill(5),
    });
    socket.binary(downlink.buffer.slice(downlink.byteOffset, downlink.byteOffset + downlink.byteLength));

    expect(onAudio).toHaveBeenCalledOnce();
    expect(onAudio.mock.calls[0]?.[0]).toMatchObject({
      connectionEpoch: 7,
      streamId: 11,
      responseId: 'resp-42',
      seq: 1,
      mediaTimestampMs: 20,
      durationMs: 20,
    });
    await transport.close();
  });

  it('automatically resumes with exponential backoff within resumeGraceMs and replays missed events', async () => {
    vi.useFakeTimers();
    try {
      const firstSocket = socket;
      const resumedSocket = new FakeSocket();
      mocks.create.mockReturnValueOnce(firstSocket).mockReturnValueOnce(resumedSocket);

      const events: string[] = [];
      const onClose = vi.fn();
      const onReconnecting = vi.fn();
      const onResumed = vi.fn();
      const onAudio = vi.fn();

      const transport = new XopcVoiceCallTransport({
        onEvent: (ev) => events.push(ev.type),
        onAudio,
        onClose,
        onRtt: vi.fn(),
        onReconnecting,
        onResumed,
      });

      const connected = transport.connect('https://gateway.example', makeV4Session());
      await vi.waitFor(() => expect(firstSocket.send).toHaveBeenCalledTimes(1));
      firstSocket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
      await connected;

      firstSocket.event(2, 'response.created', { responseId: 'resp-1', streamId: 3 });
      transport.send('response.audio.played', { responseId: 'resp-1', playedDurationMs: 160 });

      // Simulate unexpected WS drop (e.g., Wi-Fi -> 5G handoff)
      firstSocket.listeners.get('close')?.({ code: 0 }, { code: 1006 });

      // Advance past first backoff delay (250 ms)
      mocks.now += 250;
      await vi.advanceTimersByTimeAsync(250);
      await vi.waitFor(() => expect(resumedSocket.send).toHaveBeenCalledTimes(1));

      expect(onReconnecting).toHaveBeenCalledWith(1);
      const resumeMsg = JSON.parse(resumedSocket.send.mock.calls[0]?.[0] as string);
      expect(resumeMsg.protocolVersion).toBe(4);
      expect(resumeMsg.type).toBe('session.resume');
      expect(resumeMsg.payload).toMatchObject({
        sessionId: 'voice-session',
        resumeToken: 'r'.repeat(32),
        lastServerSeq: 2,
        activeResponseId: 'resp-1',
        playedDurationMs: 160,
      });

      // Server replays missed artifact event, then emits session.resumed with advanced epoch
      resumedSocket.event(3, 'agent.artifact', {
        taskId: 't-1',
        artifactId: 'a-1',
        kind: 'summary',
        title: 'Replayed',
        preview: 'Survived handoff',
      });
      resumedSocket.event(4, 'session.resumed', {
        connectionEpoch: 8,
        replayedEventCount: 1,
        activeResponseId: 'resp-1',
        bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
        media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
      });

      await vi.waitFor(() => expect(onResumed).toHaveBeenCalledWith(8, 1));
      expect(onClose).not.toHaveBeenCalled();
      expect(events).toEqual(['session.ready', 'response.created', 'agent.artifact', 'session.resumed']);

      // Downlink audio on epoch 8 with reset audioSeq = 1 is accepted seamlessly
      const postResumeAudio = encodeVoiceV4Frame({
        kind: 'downlink',
        codec: 'pcm_s16le',
        connectionEpoch: 8,
        durationMs: 20,
        streamId: 3,
        seq: 1,
        timestampMs: 180,
        payload: new Uint8Array(960).fill(9),
      });
      resumedSocket.binary(postResumeAudio.buffer.slice(postResumeAudio.byteOffset, postResumeAudio.byteOffset + postResumeAudio.byteLength));
      expect(onAudio).toHaveBeenCalledWith(expect.objectContaining({ connectionEpoch: 8, responseId: 'resp-1', seq: 1 }));
      await transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('notifies onClose when session.resume is rejected with 4401 (expired)', async () => {
    vi.useFakeTimers();
    try {
      const firstSocket = socket;
      const expiredSocket = new FakeSocket();
      expiredSocket.send.mockImplementation(async () => {
        expiredSocket.listeners.get('close')?.({ code: 0 }, { code: 4401 });
        return true;
      });
      mocks.create.mockReturnValueOnce(firstSocket).mockReturnValueOnce(expiredSocket);

      const onClose = vi.fn();
      const transport = new XopcVoiceCallTransport({
        onEvent: vi.fn(),
        onAudio: vi.fn(),
        onClose,
        onRtt: vi.fn(),
      });
      const connected = transport.connect('https://gateway.example', makeV4Session());
      await vi.waitFor(() => expect(firstSocket.send).toHaveBeenCalledTimes(1));
      firstSocket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
      await connected;

      firstSocket.listeners.get('close')?.({ code: 0 }, { code: 1006 });
      mocks.now += 250;
      await vi.advanceTimersByTimeAsync(250);
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith('SESSION_EXPIRED'));
      await transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes XOP4 audio frames before sending them to the native WebSocket', async () => {
    let releaseFirst!: () => void;
    let blocked = false;
    socket.send.mockImplementation((value) => {
      if (value instanceof ArrayBuffer && !blocked) {
        blocked = true;
        return new Promise<boolean>((resolve) => {
          releaseFirst = () => resolve(true);
        });
      }
      return Promise.resolve(true);
    });
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: vi.fn(),
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(1));
    socket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
    await connected;
    transport.send('input.mute', { muted: false });
    transport.audio(new Uint8Array(1280));
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(3));
    expect(socket.send.mock.calls[2]?.[0]).toBeInstanceOf(ArrayBuffer);
    releaseFirst();
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(4));
    const ids = [xop4Identity(socket.send.mock.calls[2]?.[0]), xop4Identity(socket.send.mock.calls[3]?.[0])];
    expect(ids.map((item) => item.magic)).toEqual([0x584f5034, 0x584f5034]);
    expect(ids.map((item) => item.version)).toEqual([4, 4]);
    expect(ids.map((item) => item.seq)).toEqual([1, 2]);
  });

  it('keeps the same streamId for duplicate unmuted state updates', async () => {
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose: vi.fn(),
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session({ route: { engine: 'agent' } }));
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    socket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'agent' } });
    await connected;
    transport.send('input.mute', { muted: false });
    transport.audio(new Uint8Array(640));
    transport.send('input.mute', { muted: false });
    transport.audio(new Uint8Array(640));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([value]) => value instanceof ArrayBuffer)).toHaveLength(2));
    const frames = socket.send.mock.calls
      .filter(([value]) => value instanceof ArrayBuffer)
      .map(([value]) => xop4Identity(value));
    expect(frames[0]?.streamId).toBe(frames[1]?.streamId);
    expect(frames.map((frame) => frame.seq)).toEqual([1, 2]);
  });

  async function readyTransport(onClose = vi.fn()): Promise<XopcVoiceCallTransport> {
    const transport = new XopcVoiceCallTransport({
      onEvent: vi.fn(),
      onAudio: vi.fn(),
      onClose,
      onRtt: vi.fn(),
    });
    const connected = transport.connect('https://gateway.example', makeV4Session());
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    socket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
    await connected;
    transport.send('input.mute', { muted: false });
    return transport;
  }

  it('keeps a fresh 120 ms batch healthy and interpolates session-relative XOP4 capture timestamps', async () => {
    const transport = await readyTransport();
    mocks.now = 2000;
    const result = transport.audio(new Uint8Array(3840), 1880);
    expect(result).toEqual({ accepted: true, quality: 'good', queueAgeMs: 0 });
    expect(transport.inputDiagnostics()).toMatchObject({ queuedAudioMs: 120, oldestWaitMs: 0 });
    expect(transport.inputDiagnostics().queuedWireBytes).toBe(6 * (24 + 640));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(6));
    const frames = socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer);
    expect(frames.map(([v]) => xop4Identity(v).timestampMs)).toEqual([880, 900, 920, 940, 960, 980]);
    await transport.close();
  });

  it('encodes session-relative uint32 XOP4 timestamps without overflow when device uptime exceeds 49.7 days', async () => {
    // > 0xffffffff ms (~57.87 days uptime)
    mocks.now = 5_000_000_000;
    const transport = await readyTransport();
    mocks.now = 5_000_000_120;
    const result = transport.audio(new Uint8Array(1920), 5_000_000_060);
    expect(result).toEqual({ accepted: true, quality: 'good', queueAgeMs: 0 });
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(3));
    const frames = socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer);
    expect(frames.map(([v]) => xop4Identity(v).timestampMs)).toEqual([60, 80, 100]);
    await transport.close();
  });

  it('accepts monotonic replayed events with sequence gaps during session.resume and enforces contiguity after resume', async () => {
    vi.useFakeTimers();
    try {
      const firstSocket = socket;
      const resumedSocket = new FakeSocket();
      mocks.create.mockReturnValueOnce(firstSocket).mockReturnValueOnce(resumedSocket);

      const received: Array<{ seq: number; type: string }> = [];
      const onClose = vi.fn();
      const onResumed = vi.fn();
      const transport = new XopcVoiceCallTransport({
        onEvent: (ev) => received.push({ seq: ev.seq, type: ev.type }),
        onAudio: vi.fn(),
        onClose,
        onRtt: vi.fn(),
        onResumed,
      });

      const connected = transport.connect('https://gateway.example', makeV4Session());
      await vi.waitFor(() => expect(firstSocket.send).toHaveBeenCalledTimes(1));
      firstSocket.event(1, 'session.ready', { connectionEpoch: 7, heartbeatIntervalMs: 15000, route: { engine: 'omni' } });
      await connected;
      firstSocket.event(2, 'response.created', { responseId: 'resp-gap', streamId: 3 });

      firstSocket.listeners.get('close')?.({ code: 0 }, { code: 1006 });
      mocks.now += 250;
      await vi.advanceTimersByTimeAsync(250);
      await vi.waitFor(() => expect(resumedSocket.send).toHaveBeenCalledTimes(1));

      // Simulate skipped session.pong + >128 evicted events before replay window starts at seq 135
      resumedSocket.event(135, 'agent.artifact', {
        taskId: 't-gap',
        artifactId: 'a-gap-1',
        kind: 'summary',
        title: 'After eviction gap',
        preview: 'Survived >128 events',
      });
      resumedSocket.event(140, 'agent.artifact', {
        taskId: 't-gap',
        artifactId: 'a-gap-2',
        kind: 'summary',
        title: 'After skipped pong',
        preview: 'Monotonic gap allowed',
      });
      resumedSocket.event(141, 'session.resumed', {
        connectionEpoch: 8,
        replayedEventCount: 2,
      });

      await vi.waitFor(() => expect(onResumed).toHaveBeenCalledWith(8, 2));
      expect(onClose).not.toHaveBeenCalled();
      expect(received).toEqual([
        { seq: 1, type: 'session.ready' },
        { seq: 2, type: 'response.created' },
        { seq: 135, type: 'agent.artifact' },
        { seq: 140, type: 'agent.artifact' },
        { seq: 141, type: 'session.resumed' },
      ]);

      // Post-resume contiguous event succeeds, whereas a post-resume gap still triggers PROTOCOL_ERROR
      resumedSocket.event(142, 'session.pong', {});
      expect(onClose).not.toHaveBeenCalled();
      resumedSocket.event(145, 'session.pong', {});
      expect(onClose).toHaveBeenCalledWith('PROTOCOL_ERROR');
      await transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards unsent audio on mute and rotates streamId after unmute', async () => {
    const transport = await readyTransport();
    let release!: () => void;
    socket.send.mockImplementation((v) =>
      v instanceof ArrayBuffer
        ? new Promise<boolean>((resolve) => {
            release = () => resolve(true);
          })
        : Promise.resolve(true),
    );
    transport.audio(new Uint8Array(3840));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(1));
    mocks.now += 150;
    expect(transport.inputQueueAgeMs()).toBe(150);
    transport.send('input.mute', { muted: true });
    expect(transport.inputDiagnostics()).toMatchObject({ queuedAudioMs: 20, droppedAudioMs: 100 });
    expect(transport.audio(new Uint8Array(640)).accepted).toBe(false);
    release();
    await vi.waitFor(() => expect(transport.inputQueueAgeMs()).toBe(0));
    socket.send.mockImplementation(async () => true);
    transport.send('input.mute', { muted: false });
    transport.audio(new Uint8Array(640));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(2));
    const identities = socket.send.mock.calls
      .filter(([v]) => v instanceof ArrayBuffer)
      .map(([v]) => xop4Identity(v));
    expect(identities[0].streamId).not.toBe(identities[1].streamId);
    expect(identities.map((v) => v.seq)).toEqual([1, 1]);
    await transport.close();
  });

  it('bounds PCM allocation and rejects old input by elapsed wait', async () => {
    const transport = await readyTransport();
    expect(transport.audio(new Uint8Array(9601))).toMatchObject({ accepted: false, quality: 'critical' });
    expect(transport.inputDiagnostics().queuedAudioMs).toBe(0);
    let release!: () => void;
    socket.send.mockImplementation((v) =>
      v instanceof ArrayBuffer
        ? new Promise<boolean>((resolve) => {
            release = () => resolve(true);
          })
        : Promise.resolve(true),
    );
    transport.audio(new Uint8Array(640));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(1));
    mocks.now += 301;
    expect(transport.audio(new Uint8Array(640))).toEqual({ accepted: false, quality: 'critical', queueAgeMs: 301 });
    release();
    await transport.close();
  });

  it('stops the session instead of replaying expired queued input', async () => {
    const closed = vi.fn();
    const transport = await readyTransport(closed);
    let release!: () => void;
    socket.send.mockImplementation((v) =>
      v instanceof ArrayBuffer
        ? new Promise<boolean>((resolve) => {
            release = () => resolve(true);
          })
        : Promise.resolve(true),
    );
    transport.audio(new Uint8Array(1280));
    await vi.waitFor(() => expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(1));
    mocks.now += 301;
    release();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledWith('INPUT_DROPPED'));
    expect(socket.send.mock.calls.filter(([v]) => v instanceof ArrayBuffer)).toHaveLength(1);
    expect(transport.inputDiagnostics().droppedAudioMs).toBe(20);
    await transport.close();
  });
});
