// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VOICE_REALTIME_PROTOCOL_V4,
  VOICE_REALTIME_V4_WS_PATH,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
  isVoiceV4Frame,
} from '@xopcai/realtime-protocol/voice';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => `http://localhost:18791${path}` }));
vi.mock('@/features/chat/session/session-manager', () => ({
  SessionManager: class {
    materialize = vi.fn(async () => undefined);
  },
}));

import { fetchJson } from '@/lib/fetch';

import { VoiceSessionClient } from '../voice-session-client';

function fakeSessionPayload(overrides?: Partial<{
  purpose: 'conversation' | 'dictation';
  bargeInMode: 'acoustic_instant' | 'transcript_guarded';
}>) {
  const purpose = overrides?.purpose ?? 'conversation';
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    ticket: 't'.repeat(40),
    ticketExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    resumeToken: 'r'.repeat(40),
    resumeGraceMs: 30_000,
    websocketPath: VOICE_REALTIME_V4_WS_PATH,
    protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
    connectionEpoch: 1,
    purpose,
    inputMode: purpose === 'conversation' ? ('hybrid_eou' as const) : ('server_vad' as const),
    bargeIn: {
      enabled: purpose === 'conversation',
      mode: overrides?.bargeInMode ?? 'acoustic_instant',
      localFadeMs: 15,
    },
    inputFormat: { encoding: 'pcm_s16le' as const, sampleRate: 16_000 as const, channels: 1 as const },
    media: { transport: 'websocket-pcm' as const, codec: 'pcm_s16le' as const, frameDurationMs: 20 as const },
    limits: { maxBinaryFrameBytes: 65_536 as const, maxSessionMs: 600_000, idleTimeoutMs: 60_000 },
    route: purpose === 'conversation'
      ? { engine: 'omni' as const, omni: { provider: 'boson', model: 'higgs-realtime', managed: false } }
      : { engine: 'dictation' as const, stt: { provider: 'alibaba', model: 'paraformer-realtime-v2', managed: false } },
  };
}

describe('voice client v4-only protocol negotiation', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it('always requests v4 protocol, mediaPreferences, and default clientCapabilities for conversation and dictation', async () => {
    vi.mocked(fetchJson).mockResolvedValueOnce({ timingMetrics: ['speech_end_to_audio_scheduled'] });
    const metrics = await VoiceSessionClient.preflight({
      purpose: 'conversation',
      conversationId: 'personal-call',
    });
    expect(metrics).toEqual(['speech_end_to_audio_scheduled']);
    const preflightBody = JSON.parse(String(vi.mocked(fetchJson).mock.calls[0][1]?.body));
    expect(preflightBody).toMatchObject({
      purpose: 'conversation',
      conversationId: 'personal-call',
      supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_V4],
      mediaPreferences: ['webrtc-opus', 'websocket-pcm'],
      clientCapabilities: {
        hardwareAec: false,
        localBargeInFade: true,
        richCards: true,
        multimodalInput: 'snapshot',
        platform: 'web',
      },
    });

    const stopped = new Error('Stop before opening WebSocket');
    vi.mocked(fetchJson).mockRejectedValueOnce(stopped);
    await expect(VoiceSessionClient.connect({
      purpose: 'dictation',
      language: 'zh',
      onEvent: vi.fn(),
    })).rejects.toThrow(stopped);
    const dictationBody = JSON.parse(String(vi.mocked(fetchJson).mock.calls[1][1]?.body));
    expect(dictationBody).toMatchObject({
      purpose: 'dictation',
      language: 'zh',
      supportedProtocolVersions: [VOICE_REALTIME_PROTOCOL_V4],
      mediaPreferences: ['websocket-pcm'],
      clientCapabilities: {
        hardwareAec: false,
        localBargeInFade: true,
        richCards: true,
        multimodalInput: 'snapshot',
        platform: 'web',
      },
    });
    expect(dictationBody).not.toHaveProperty('mode');
    expect(dictationBody).not.toHaveProperty('openingGreeting');
    expect(dictationBody).not.toHaveProperty('naturalBackend');
  });

  it('encodes uplink audio as XOP4 frames, decodes downlink XOP4 audio, and rejects legacy non-XOP4 binary frames', async () => {
    const session = fakeSessionPayload();
    vi.mocked(fetchJson).mockResolvedValueOnce({ ok: true, payload: session });
    let socket!: {
      readyState: number;
      onopen: (() => void) | null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null;
      close: ReturnType<typeof vi.fn>;
      send: ReturnType<typeof vi.fn>;
    };
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { reason: string }) => void) | null = null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() {
        socket = this;
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const onAudio = vi.fn();
    const connectPromise = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'conv-xop4',
      onEvent: vi.fn(),
      onAudio,
    });
    await Promise.resolve();
    await Promise.resolve();

    socket.onopen?.();
    const startEnvelope = JSON.parse(socket.send.mock.calls[0][0] as string);
    expect(startEnvelope.protocolVersion).toBe(4);
    expect(startEnvelope.type).toBe('session.start');
    expect(startEnvelope.payload.clientCapabilities).toMatchObject({
      richCards: true,
      multimodalInput: 'snapshot',
      localBargeInFade: true,
    });

    socket.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '22222222-2222-4222-8222-222222222222',
        seq: 1,
        sessionId: session.sessionId,
        type: 'session.ready',
        sentAt: Date.now(),
        payload: {
          purpose: session.purpose,
          connectionEpoch: 1,
          resumeGraceMs: 30_000,
          inputMode: session.inputMode,
          bargeIn: session.bargeIn,
          inputFormat: session.inputFormat,
          media: session.media,
          route: session.route,
          heartbeatIntervalMs: 15_000,
        },
      }),
    });
    const client = await connectPromise;

    // Uplink PCM frame uses XOP4 binary header.
    const pcmChunk = new Uint8Array(640).fill(7);
    client.sendAudio(pcmChunk.buffer);
    const sentBinary = socket.send.mock.calls.at(-1)?.[0] as ArrayBuffer;
    const sentBytes = new Uint8Array(sentBinary);
    expect(isVoiceV4Frame(sentBytes)).toBe(true);
    const decodedUplink = decodeVoiceV4Frame(sentBytes, 'uplink');
    expect(decodedUplink.codec).toBe('pcm_s16le');
    expect(decodedUplink.payload.byteLength).toBe(640);

    // Register response stream and send valid XOP4 downlink frame.
    socket.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '22222222-2222-4222-8222-222222222223',
        seq: 2,
        sessionId: session.sessionId,
        type: 'response.created',
        sentAt: Date.now(),
        payload: { responseId: 'resp-xop4', streamId: 7 },
      }),
    });
    const downlinkPayload = new Uint8Array([1, 2, 3, 4]);
    const downlinkFrame = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 7,
      seq: 1,
      timestampMs: 20,
      payload: downlinkPayload,
    });
    socket.onmessage?.({ data: downlinkFrame.buffer as ArrayBuffer });
    expect(onAudio).toHaveBeenCalledOnce();
    expect(onAudio.mock.calls[0][1]).toBe('resp-xop4');
    expect(new Uint8Array(onAudio.mock.calls[0][0] as ArrayBuffer)).toEqual(downlinkPayload);

    // Legacy non-XOP4 binary frame is rejected immediately with protocol error 4400.
    const legacyV3Bytes = new Uint8Array([0x58, 0x4f, 0x50, 0x33, 3, 0, 0, 0]);
    socket.onmessage?.({ data: legacyV3Bytes.buffer });
    expect(socket.close).toHaveBeenCalledWith(4400, 'Invalid voice audio frame');
    client.stop('user_finished');
  });

  it('computes playedDurationMs from the provided sampleRate instead of hardcoded 24 kHz', () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const send = vi.fn();
    const client = Object.assign(Object.create(VoiceSessionClient.prototype), {
      socket: { readyState: 1, send },
    }) as VoiceSessionClient;
    client.acknowledgeAudio('reply', 24_000, 24_000);
    client.acknowledgeAudio('reply', 16_000, 16_000);
    const envelopes = send.mock.calls.map(([text]) => JSON.parse(text));
    expect(envelopes.every((env) => env.protocolVersion === 4)).toBe(true);
    expect(envelopes.map((env) => env.payload.playedDurationMs)).toEqual([500, 500]);
  });

  it('cancels a pending session when connection aborts before session.ready', async () => {
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockResolvedValueOnce({ ok: true });
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const controller = new AbortController();
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      signal: controller.signal,
      onEvent: vi.fn(),
    });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow('Realtime voice connection cancelled');
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
  });

  it('cancels a pending session when connection times out before session.ready', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockResolvedValueOnce({ ok: true });
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    const rejection = expect(pending).rejects.toThrow('Realtime voice connection timed out');
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
  });

  it('cancels a pending session and awaits cancellation when WebSocket construction throws', async () => {
    const session = fakeSessionPayload();
    let resolveCancel!: () => void;
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCancel = () => resolve({ ok: true }); }));
    vi.stubGlobal('WebSocket', class {
      constructor() {
        throw new Error('WebSocket blocked');
      }
    });
    let settled = false;
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    pending.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
    expect(settled).toBe(false);
    resolveCancel();
    await expect(pending).rejects.toThrow('WebSocket blocked');
  });

  it('cancels a pending session unconditionally and awaits cancel on socket error, close, or non-recoverable session.error before session.ready', async () => {
    for (const scenario of ['error', 'close', 'session_error'] as const) {
      vi.resetAllMocks();
      const session = fakeSessionPayload();
      let resolveCancel!: () => void;
      vi.mocked(fetchJson)
        .mockResolvedValueOnce({ ok: true, payload: session })
        .mockImplementationOnce(() => new Promise((resolve) => { resolveCancel = () => resolve({ ok: true }); }));
      let socket!: {
        onerror: (() => void) | null;
        onclose: ((event: { reason: string }) => void) | null;
        onmessage: ((event: { data: string }) => void) | null;
        close: ReturnType<typeof vi.fn>;
      };
      class FakeWebSocket {
        static OPEN = 1;
        binaryType = '';
        readyState = 0;
        onerror: (() => void) | null = null;
        onclose: ((event: { reason: string }) => void) | null = null;
        onmessage: ((event: { data: string }) => void) | null = null;
        close = vi.fn();
        send = vi.fn();
        addEventListener = vi.fn();
        constructor() {
          socket = this;
        }
      }
      vi.stubGlobal('WebSocket', FakeWebSocket);
      let settled = false;
      const onClose = vi.fn();
      const pending = VoiceSessionClient.connect({
        purpose: 'conversation',
        conversationId: 'personal-call',
        onEvent: vi.fn(),
        onClose,
      });
      pending.then(() => { settled = true; }, () => { settled = true; });
      await Promise.resolve();
      await Promise.resolve();
      if (scenario === 'error') {
        socket.onerror?.();
      } else if (scenario === 'close') {
        socket.onclose?.({ reason: 'handshake_rejected' });
      } else {
        socket.onmessage?.({
          data: JSON.stringify({
            protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
            eventId: '22222222-2222-4222-8222-222222222222',
            seq: 1,
            sessionId: session.sessionId,
            type: 'session.error',
            sentAt: Date.now(),
            payload: { code: 'SESSION_CONFLICT', message: 'Already active', recoverable: false },
          }),
        });
      }
      expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
        method: 'POST',
        body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
      });
      expect(settled).toBe(false);
      // Socket close triggered by cleanup before session.ready must not invoke onClose.
      socket.onclose?.({ reason: '' });
      expect(onClose).not.toHaveBeenCalled();
      resolveCancel();
      await expect(pending).rejects.toThrow(
        scenario === 'error'
          ? 'Realtime voice connection failed'
          : scenario === 'close'
            ? 'handshake_rejected'
            : 'Already active',
      );
    }
  });

  it('bounds waiting for pending session cancellation when cancel hangs', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockImplementationOnce(() => new Promise(() => {}));
    let socket!: { onerror: (() => void) | null };
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      onerror: (() => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() {
        socket = this;
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    let settled = false;
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    const rejection = expect(pending).rejects.toThrow('Realtime voice connection failed');
    pending.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    socket.onerror?.();
    await vi.advanceTimersByTimeAsync(1_199);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(settled).toBe(true);
  });

  it.each([false, true])('reports advertised timing metrics safely: %s', (supported) => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const send = vi.fn();
    const client = Object.assign(Object.create(VoiceSessionClient.prototype), {
      socket: { readyState: 1, send },
      timingMetrics: supported ? ['speech_end_to_audio_scheduled'] : [],
    }) as VoiceSessionClient;
    client.reportMetric('reply', 'speech_end_to_audio_received', 100);
    client.reportMetric('reply', 'speech_end_to_audio_scheduled', 180);
    const metrics = send.mock.calls.map(([text]) => JSON.parse(text).payload.metric);
    expect(metrics).toEqual(supported
      ? ['speech_end_to_audio_received', 'speech_end_to_audio_scheduled']
      : ['speech_end_to_audio_received']);
  });

  it('automatically resumes v4 conversation sessions on unexpected disconnect and sends barge_in.local', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson).mockResolvedValueOnce({ ok: true, payload: session });

    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { code?: number; reason: string }) => void) | null = null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() {
        sockets.push(this);
      }
    }
    vi.stubGlobal('WebSocket', FakeSocket);

    const onReconnecting = vi.fn();
    const onResumed = vi.fn();
    const onClose = vi.fn();
    const connectPromise = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'conv-1',
      clientCapabilities: { hardwareAec: true, localBargeInFade: true, richCards: true, multimodalInput: 'snapshot', platform: 'web' },
      onEvent: vi.fn(),
      onReconnecting,
      onResumed,
      onClose,
    });
    await Promise.resolve();
    await Promise.resolve();

    const ws1 = sockets[0];
    ws1.onopen?.();
    ws1.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '22222222-2222-4222-8222-222222222222',
        seq: 1,
        sessionId: session.sessionId,
        type: 'session.ready',
        sentAt: Date.now(),
        payload: {
          purpose: session.purpose,
          connectionEpoch: 1,
          resumeGraceMs: 30_000,
          inputMode: session.inputMode,
          bargeIn: session.bargeIn,
          inputFormat: session.inputFormat,
          media: session.media,
          route: session.route,
          heartbeatIntervalMs: 15_000,
        },
      }),
    });
    const client = await connectPromise;
    expect(client.isV4).toBe(true);
    expect(client.bargeInMode).toBe('acoustic_instant');

    // Trigger unexpected drop -> must enter resume loop instead of firing onClose
    ws1.onclose?.({ reason: 'network_lost' });
    await vi.advanceTimersByTimeAsync(300);
    expect(onReconnecting).toHaveBeenCalledWith(1);
    expect(onClose).not.toHaveBeenCalled();

    const ws2 = sockets[1];
    ws2.onopen?.();
    const resumeMsg = JSON.parse(ws2.send.mock.calls[0][0] as string);
    expect(resumeMsg.type).toBe('session.resume');
    expect(resumeMsg.payload.resumeToken).toBe(session.resumeToken);

    ws2.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '33333333-3333-4333-8333-333333333333',
        seq: 2,
        sessionId: session.sessionId,
        type: 'session.resumed',
        sentAt: Date.now(),
        payload: {
          connectionEpoch: 2,
          replayedEventCount: 0,
          bargeIn: session.bargeIn,
          media: session.media,
        },
      }),
    });
    await Promise.resolve();
    expect(onResumed).toHaveBeenCalledOnce();
    expect(client.currentEpoch).toBe(2);

    // Local hardware-AEC barge-in sends barge_in.local
    client.reportLocalBargeIn('resp-1', 24_000, 24_000, 0.35);
    const sentTypes = ws2.send.mock.calls.map(([raw]) => JSON.parse(raw as string).type);
    expect(sentTypes).toContain('barge_in.local');

    // Invalid protocol frame AFTER resume must close nextSocket with 4400 (not be silently swallowed)
    ws2.onmessage?.({ data: '{invalid-json' });
    expect(ws2.close).toHaveBeenCalledWith(4400, 'Invalid voice protocol frame');
    client.stop('user_finished');
  });

  it('wires WebRTC offer/answer when webrtc-opus is negotiated and falls back to WebSocket PCM on ICE failure', async () => {
    const base = fakeSessionPayload();
    const webrtcSession = {
      ...base,
      media: {
        transport: 'webrtc-opus' as const,
        codec: 'opus' as const,
        frameDurationMs: 20 as const,
        opus: {
          sampleRate: 24_000 as const,
          channels: 1 as const,
          uplinkBitrateBps: 24_000,
          downlinkBitrateBps: 32_000,
          dtx: true,
          inbandFec: true,
        },
        webrtc: { iceServers: [], offerRequired: true },
      },
    };
    vi.mocked(fetchJson).mockResolvedValueOnce({ ok: true, payload: webrtcSession });

    let socket!: {
      readyState: number;
      onopen: (() => void) | null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null;
      close: ReturnType<typeof vi.fn>;
      send: ReturnType<typeof vi.fn>;
    };
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { reason: string }) => void) | null = null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() { socket = this; }
    }
    let pcInstance!: {
      iceConnectionState: string;
      oniceconnectionstatechange: (() => void) | null;
      setRemoteDescription: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    };
    class FakeRTCPeerConnection {
      iceConnectionState = 'new';
      onicecandidate: ((ev: { candidate: null }) => void) | null = null;
      ontrack: ((ev: unknown) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      addTrack = vi.fn();
      createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10\r\n' }));
      setLocalDescription = vi.fn(async () => undefined);
      setRemoteDescription = vi.fn(async () => undefined);
      addIceCandidate = vi.fn(async () => undefined);
      close = vi.fn();
      constructor() { pcInstance = this; }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection);

    const fakeStream = { getAudioTracks: () => [{ id: 't1' }] } as unknown as MediaStream;
    const connectPromise = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'conv-rtc',
      mediaStream: fakeStream,
      onEvent: vi.fn(),
    });
    await Promise.resolve();
    await Promise.resolve();
    socket.onopen?.();
    socket.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '22222222-2222-4222-8222-222222222222',
        seq: 1,
        sessionId: webrtcSession.sessionId,
        type: 'session.ready',
        sentAt: Date.now(),
        payload: {
          purpose: webrtcSession.purpose,
          connectionEpoch: 1,
          resumeGraceMs: 30_000,
          inputMode: webrtcSession.inputMode,
          bargeIn: webrtcSession.bargeIn,
          inputFormat: webrtcSession.inputFormat,
          media: webrtcSession.media,
          route: webrtcSession.route,
          heartbeatIntervalMs: 15_000,
        },
      }),
    });
    const client = await connectPromise;
    await vi.waitFor(() => expect(
      socket.send.mock.calls.some(([raw]) => typeof raw === 'string' && JSON.parse(raw).type === 'media.webrtc.signal'),
    ).toBe(true));

    // Deliver server SDP answer -> forwarded into RTCPeerConnection.setRemoteDescription
    socket.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '33333333-3333-4333-8333-333333333333',
        seq: 2,
        sessionId: webrtcSession.sessionId,
        type: 'media.webrtc.signal',
        sentAt: Date.now(),
        payload: { kind: 'answer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
      }),
    });
    await vi.waitFor(() => expect(pcInstance.setRemoteDescription).toHaveBeenCalledOnce());

    // Simulate ICE failure -> sends media.transport.fallback and falls back to WebSocket PCM
    pcInstance.iceConnectionState = 'failed';
    pcInstance.oniceconnectionstatechange?.();
    const fallbackMsg = socket.send.mock.calls
      .filter(([raw]) => typeof raw === 'string')
      .map(([raw]) => JSON.parse(raw as string))
      .find((m) => m.type === 'media.transport.fallback');
    expect(fallbackMsg?.payload).toEqual({
      from: 'webrtc-opus',
      to: 'websocket-pcm',
      reason: 'ice_failed',
    });

    // Guard against oversized multimodal attachments > 128 KB
    expect(() => client.sendMultimodalAttachment({
      attachmentId: 'too-big',
      mimeType: 'image/jpeg',
      kind: 'image',
      urlOrBase64Ref: `data:image/jpeg;base64,${'A'.repeat(128 * 1024)}`,
    })).toThrow(/128 KB/);

    client.stop('user_finished');
  });

  it('keeps AbortSignal attached across reconnect resume until terminal stop', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson).mockResolvedValueOnce({ ok: true, payload: session });

    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { code?: number; reason: string }) => void) | null = null;
      onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() { sockets.push(this); }
    }
    vi.stubGlobal('WebSocket', FakeSocket);

    const controller = new AbortController();
    const connectPromise = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'conv-abort-resume',
      signal: controller.signal,
      onEvent: vi.fn(),
    });
    await Promise.resolve();
    await Promise.resolve();
    const ws1 = sockets[0];
    ws1.onopen?.();
    ws1.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '22222222-2222-4222-8222-222222222222',
        seq: 1,
        sessionId: session.sessionId,
        type: 'session.ready',
        sentAt: Date.now(),
        payload: {
          purpose: session.purpose,
          connectionEpoch: 1,
          resumeGraceMs: 30_000,
          inputMode: session.inputMode,
          bargeIn: session.bargeIn,
          inputFormat: session.inputFormat,
          media: session.media,
          route: session.route,
          heartbeatIntervalMs: 15_000,
        },
      }),
    });
    await connectPromise;

    // Drop ws1 and resume onto ws2
    ws1.onclose?.({ reason: 'network_blip' });
    await vi.advanceTimersByTimeAsync(300);
    const ws2 = sockets[1];
    ws2.onopen?.();
    ws2.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 4,
        eventId: '33333333-3333-4333-8333-333333333333',
        seq: 2,
        sessionId: session.sessionId,
        type: 'session.resumed',
        sentAt: Date.now(),
        payload: {
          connectionEpoch: 2,
          replayedEventCount: 0,
          bargeIn: session.bargeIn,
          media: session.media,
        },
      }),
    });
    await Promise.resolve();

    // Aborting controller after resume MUST still send session.stop on ws2!
    controller.abort();
    const sentTypes = ws2.send.mock.calls.map(([raw]) => JSON.parse(raw as string).type);
    expect(sentTypes).toContain('session.stop');
  });
});
