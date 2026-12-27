import http from 'node:http';
import fs from 'node:fs';
import net, { type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import {
  VOICE_REALTIME_PROTOCOL_V4,
  VOICE_REALTIME_V4_WS_PATH,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
  parseVoiceServerEventV4,
  type CreateVoiceSessionResponseV4,
  type VoiceServerEventV4,
} from '@xopcai/realtime-protocol/voice';

import { ConfigSchema } from '../../../config/schema.js';
import * as omniRouteModule from '../omniRoute.js';
import { VoiceRealtimeRuntime } from '../runtime.js';

vi.mock('../../../gateway/security/device-request-proof.js', () => ({ verifyDeviceConnectionProof: () => true }));

function nextEvent(ws: WebSocket, predicate?: (ev: VoiceServerEventV4) => boolean): Promise<VoiceServerEventV4> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for voice v4 event')), 5_000);
    const handler = (raw: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) return;
      const ev = parseVoiceServerEventV4(JSON.parse(raw.toString()) as unknown);
      if (!predicate || predicate(ev)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(ev);
      }
    };
    ws.on('message', handler);
  });
}

describe('VoiceRealtimeRuntime v4 (session.resume, XOP4, barge_in.local, approval.decision)', () => {
  const servers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (servers.length) {
      await servers.pop()!();
    }
  });

  it('negotiates v4, streams XOP4 frames, resumes within 30s without dropping upstream, and enforces approval voice guard', async () => {
    let upstreamSocket: WebSocket | undefined;
    const upstreamReceived: Array<Record<string, unknown>> = [];
    const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => upstreamWss.once('listening', resolve));
    const upstreamPort = (upstreamWss.address() as { port: number }).port;
    upstreamWss.on('connection', (ws) => {
      upstreamSocket = ws;
      ws.send(JSON.stringify({ type: 'session.created', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        upstreamReceived.push(msg);
        if (msg.type === 'session.update') {
          ws.send(JSON.stringify({ type: 'session.updated', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
        }
      });
    });

    const config = ConfigSchema.parse({
      voice: {
        realtime: {
          enabled: true,
          bargeIn: true,
          silenceDurationMs: 400,
          idleTimeoutMs: 60_000,
          maxConversationMs: 300_000,
          maxDictationMs: 60_000,
        },
      },
    });
    vi.spyOn(omniRouteModule, 'resolveOmniRoute').mockResolvedValue({
      route: { provider: 'alibaba', model: 'qwen-omni-turbo-realtime', managed: false },
      url: `ws://127.0.0.1:${upstreamPort}`,
      apiKey: 'test-key',
      voice: 'Cherry',
      instructions: 'You are a helpful assistant.',
      tools: true,
    });

    const resolveApproval = vi.fn().mockReturnValue({ ok: true, status: 'approved' as const });

    let emitAgentEvent: ((ev: { type: string; payload?: Record<string, unknown> }) => void) | undefined;
    const runtime = new VoiceRealtimeRuntime({
      getConfig: () => config,
      sessionExists: async () => true,
      sessionBusy: () => false,
      getSessionIdentity: async () => 'transcript-1',
      getConversationContext: async () => ({
        actions: true,
        identity: 'You are a helpful assistant.',
        history: [],
        sharedChat: '',
        isCurrent: () => true,
      }),
      recordOmniTranscript: async () => {},
      agentBroker: {
        delegate: async ({ signal }) => ({
          taskId: 'task-approval-1',
          runId: 'run-approval-1',
          events: (async function* () {
            const queue: Array<{ type: string; payload?: Record<string, unknown> }> = [];
            let wake: (() => void) | undefined;
            emitAgentEvent = (ev) => { queue.push(ev); wake?.(); };
            while (!signal.aborted) {
              if (queue.length) { yield queue.shift()!; continue; }
              await new Promise<void>((resolve) => {
                wake = resolve;
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
            }
          })(),
        }),
        cancel: async () => false,
      },
      resolveApproval,
    });

    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      if (!runtime.handleUpgrade(req, socket, head)) socket.destroy();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;

    servers.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    });

    const session = (await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-v4',
      supportedProtocolVersions: [4],
      mediaPreferences: ['websocket-pcm'],
      clientCapabilities: { hardwareAec: true, localBargeInFade: true, richCards: true, multimodalInput: 'none', platform: 'web' },
    }, 'owner')) as CreateVoiceSessionResponseV4;

    expect(session.protocolVersion).toBe(VOICE_REALTIME_PROTOCOL_V4);
    expect(session.websocketPath).toBe(VOICE_REALTIME_V4_WS_PATH);
    expect(session.bargeIn.mode).toBe('acoustic_instant');
    expect(session.resumeToken.length).toBeGreaterThanOrEqual(32);

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}${session.websocketPath}`);
    await new Promise<void>((resolve) => ws1.once('open', resolve));
    const readyPromise = nextEvent(ws1, (e) => e.type === 'session.ready');
    ws1.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.start',
      sentAt: Date.now(),
      payload: { sessionId: session.sessionId, ticket: session.ticket },
    }));
    const readyEv = await readyPromise;
    expect(readyEv.type).toBe('session.ready');
    expect(runtime.hasConversation('conv-v4')).toBe(true);

    // Send XOP4 uplink PCM frame
    const uplink = encodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'pcm_s16le',
      connectionEpoch: session.connectionEpoch,
      durationMs: 20,
      streamId: 1,
      seq: 1,
      timestampMs: 0,
      payload: new Uint8Array(640),
    });
    ws1.send(uplink);
    await vi.waitFor(() => expect(upstreamReceived.some((m) => m.type === 'input_audio_buffer.append')).toBe(true));

    // Drop ws1 unexpectedly -> session detaches into 30s resume pool (upstream stays open!)
    ws1.terminate();
    await new Promise((r) => setTimeout(r, 30));
    expect(runtime.hasConversation('conv-v4')).toBe(true);
    expect(upstreamSocket?.readyState).toBe(WebSocket.OPEN);

    // Emit an upstream response while client is briefly disconnected
    upstreamSocket!.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello there?' }));
    await new Promise((r) => setTimeout(r, 120));

    // Reconnect on ws2 with session.resume
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}${session.websocketPath}`);
    await new Promise<void>((resolve) => ws2.once('open', resolve));
    const receivedOnWs2: VoiceServerEventV4[] = [];
    ws2.on('message', (raw, isBinary) => {
      if (!isBinary) receivedOnWs2.push(parseVoiceServerEventV4(JSON.parse(raw.toString()) as unknown));
    });
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.resume',
      sentAt: Date.now(),
      payload: { sessionId: session.sessionId, resumeToken: session.resumeToken, lastServerSeq: readyEv.seq },
    }));

    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'session.resumed')).toBe(true));
    const resumedEv = receivedOnWs2.find((e) => e.type === 'session.resumed')!;
    expect(resumedEv.type === 'session.resumed' && resumedEv.payload.connectionEpoch).toBe(session.connectionEpoch + 1);

    // Verify downlink XOP4 audio arrives with new connectionEpoch
    const binaryFrames: Uint8Array[] = [];
    ws2.on('message', (raw, isBinary) => {
      if (isBinary) binaryFrames.push(new Uint8Array(raw as Buffer));
    });
    upstreamSocket!.send(JSON.stringify({ type: 'response.created', response: { id: 'resp-v4' } }));
    upstreamSocket!.send(JSON.stringify({ type: 'response.audio.delta', response_id: 'resp-v4', delta: Buffer.alloc(960).toString('base64') }));
    await vi.waitFor(() => expect(binaryFrames.length).toBeGreaterThanOrEqual(1));
    const decoded = decodeVoiceV4Frame(binaryFrames[0]!, 'downlink');
    expect(decoded.connectionEpoch).toBe(session.connectionEpoch + 1);
    expect(decoded.codec).toBe('pcm_s16le');

    // Local hardware-AEC barge-in immediately cancels active response
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'barge_in.local',
      sentAt: Date.now(),
      payload: { responseId: 'resp-v4', playedDurationMs: 20, detectedAtMs: Date.now() },
    }));
    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'response.cancelled' && e.payload.reason === 'barge_in')).toBe(true));

    // Unknown requestId must be rejected with APPROVAL_NOT_FOUND (prevents IDOR & voice-confirm bypass)
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'approval.decision',
      sentAt: Date.now(),
      payload: { requestId: 'req-unknown', decision: 'approve', source: 'voice' },
    }));
    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'session.error' && e.payload.code === 'APPROVAL_NOT_FOUND')).toBe(true));
    expect(resolveApproval).not.toHaveBeenCalled();

    // Trigger a real approval from this session's agent task
    upstreamSocket!.send(JSON.stringify({ type: 'response.created', response: { id: 'resp-tool' } }));
    upstreamSocket!.send(JSON.stringify({
      type: 'response.done',
      response: {
        id: 'resp-tool',
        status: 'completed',
        output: [{ type: 'function_call', call_id: 'call-1', name: 'agent_execute', arguments: JSON.stringify({ task: 'Delete temp file' }) }],
      },
    }));
    await vi.waitFor(() => expect(emitAgentEvent).toBeDefined());
    emitAgentEvent!({
      type: 'clarify_request',
      payload: {
        requestId: 'req-42',
        kind: 'approval',
        question: 'Confirm deleting temp file?',
        approval: { operation: 'delete_file', impact: 'Deletes temp file' },
      },
    });
    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'approval.requested' && e.payload.requestId === 'req-42')).toBe(true));

    // Voice confirm is blocked for high-risk approval
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'approval.decision',
      sentAt: Date.now(),
      payload: { requestId: 'req-42', decision: 'approve', source: 'voice' },
    }));
    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'session.error' && e.payload.code === 'VOICE_CONFIRM_NOT_ALLOWED')).toBe(true));
    expect(resolveApproval).not.toHaveBeenCalled();

    // Tap confirmation succeeds and forwards conversationId
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'approval.decision',
      sentAt: Date.now(),
      payload: { requestId: 'req-42', decision: 'approve', source: 'tap' },
    }));
    await vi.waitFor(() => expect(resolveApproval).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'req-42',
      decision: 'approve',
      conversationId: 'conv-v4',
    })));
    await vi.waitFor(() => expect(receivedOnWs2.some((e) => e.type === 'approval.resolved' && e.payload.status === 'approved')).toBe(true));

    // Explicit stop cleanly tears down session and releases reservation
    ws2.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.stop',
      sentAt: Date.now(),
      payload: { reason: 'user_finished' },
    }));
    await vi.waitFor(() => expect(runtime.hasConversation('conv-v4')).toBe(false));
    ws2.close();
  });

  it('negotiates quic-opus and webrtc-opus when voiceMediaDaemon is available and relays str0m SDP signaling', async () => {
    const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => upstreamWss.once('listening', resolve));
    const upstreamPort = (upstreamWss.address() as { port: number }).port;
    upstreamWss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'session.created', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === 'session.update') {
          ws.send(JSON.stringify({ type: 'session.updated', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
        }
      });
    });

    const config = ConfigSchema.parse({ voice: { realtime: { enabled: true, bargeIn: true } } });
    vi.spyOn(omniRouteModule, 'resolveOmniRoute').mockResolvedValue({
      route: { provider: 'alibaba', model: 'qwen-omni-turbo-realtime', managed: false },
      url: `ws://127.0.0.1:${upstreamPort}`,
      apiKey: 'test-key',
      voice: 'Cherry',
      instructions: 'You are a helpful assistant.',
      tools: true,
    });

    const openSession = vi.fn().mockResolvedValue(true);
    const closeSession = vi.fn().mockResolvedValue(true);
    const sendWebRtcSignal = vi.fn().mockResolvedValue({ kind: 'answer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' });

    const runtime = new VoiceRealtimeRuntime({
      getConfig: () => config,
      sessionExists: async () => true,
      sessionBusy: () => false,
      getSessionIdentity: async () => 'transcript-2',
      getConversationContext: async () => ({
        actions: false,
        identity: 'You are a helpful assistant.',
        history: [],
        sharedChat: '',
        isCurrent: () => true,
      }),
      recordOmniTranscript: async () => {},
      agentBroker: { delegate: async () => { throw new Error('unused'); }, cancel: async () => false },
      voiceMediaDaemon: {
        isAvailable: () => true,
        openSession,
        updateEpoch: vi.fn().mockResolvedValue(true),
        sendWebRtcSignal,
        closeSession,
        getStats: vi.fn().mockResolvedValue(null),
      },
    });

    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      if (!runtime.handleUpgrade(req, socket, head)) socket.destroy();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;

    servers.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    });

    // 1. Mobile prefers quic-opus; cancelling ticket must clean up daemon session & UDS socket
    const quicSession = (await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-quic',
      supportedProtocolVersions: [4],
      mediaPreferences: ['quic-opus', 'websocket-pcm'],
      clientCapabilities: { hardwareAec: true, localBargeInFade: true, richCards: true, multimodalInput: 'none', platform: 'ios' },
    }, 'owner')) as CreateVoiceSessionResponseV4;
    expect(quicSession.media.transport).toBe('quic-opus');
    expect(quicSession.media.codec).toBe('opus');
    expect(quicSession.media.quicMedia?.alpn).toBe('xopc/voice/media/4');
    const quicIpcPath = openSession.mock.calls[0]?.[0]?.ipcSocketPath as string | undefined;
    if (process.platform !== 'win32') {
      expect(quicIpcPath).toBeTruthy();
      expect(fs.existsSync(quicIpcPath!)).toBe(true);
    }
    await runtime.cancelSession(quicSession.sessionId, quicSession.ticket, 'owner');
    expect(closeSession).toHaveBeenCalledWith(quicSession.sessionId);
    if (quicIpcPath) expect(fs.existsSync(quicIpcPath)).toBe(false);

    // 2. Web prefers webrtc-opus and exchanges SDP offer -> answer via daemon
    const rtcSession = (await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-rtc',
      supportedProtocolVersions: [4],
      mediaPreferences: ['webrtc-opus', 'websocket-pcm'],
      clientCapabilities: { hardwareAec: true, localBargeInFade: true, richCards: true, multimodalInput: 'snapshot', platform: 'web' },
    }, 'owner')) as CreateVoiceSessionResponseV4;
    expect(rtcSession.media.transport).toBe('webrtc-opus');
    expect(rtcSession.media.webrtc?.offerRequired).toBe(true);

    const ws = new WebSocket(`ws://127.0.0.1:${port}${rtcSession.websocketPath}`);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    const readyPromise = nextEvent(ws, (e) => e.type === 'session.ready');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.start',
      sentAt: Date.now(),
      payload: { sessionId: rtcSession.sessionId, ticket: rtcSession.ticket },
    }));
    await readyPromise;

    const answerPromise = nextEvent(ws, (e) => e.type === 'media.webrtc.signal');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'media.webrtc.signal',
      sentAt: Date.now(),
      payload: { kind: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
    }));
    const answerEv = await answerPromise;
    expect(answerEv.type === 'media.webrtc.signal' && answerEv.payload.kind).toBe('answer');
    expect(sendWebRtcSignal).toHaveBeenCalledOnce();

    // Fallback cleanly closes daemon session without hanging up call
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'media.transport.fallback',
      sentAt: Date.now(),
      payload: { from: 'webrtc-opus', to: 'websocket-pcm', reason: 'ice_connect_timeout' },
    }));
    await vi.waitFor(() => expect(closeSession).toHaveBeenCalledWith(rtcSession.sessionId));
    ws.close();
  });

  it('automatically publishes a structured post-call summary on permanent teardown when outcomes occurred', async () => {
    const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => upstreamWss.once('listening', resolve));
    const upstreamPort = (upstreamWss.address() as { port: number }).port;
    upstreamWss.on('connection', (sock) => {
      sock.send(JSON.stringify({ type: 'session.created', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
      sock.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'session.update') {
          sock.send(JSON.stringify({ type: 'session.updated', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
        }
      });
    });

    const config = ConfigSchema.parse({
      voice: {
        realtime: {
          enabled: true,
          bargeIn: true,
          silenceDurationMs: 400,
          idleTimeoutMs: 60_000,
          maxConversationMs: 300_000,
          maxDictationMs: 60_000,
        },
      },
    });
    vi.spyOn(omniRouteModule, 'resolveOmniRoute').mockResolvedValue({
      route: { provider: 'alibaba', model: 'qwen-omni-turbo-realtime', managed: false },
      url: `ws://127.0.0.1:${upstreamPort}`,
      apiKey: 'test-key',
      voice: 'Cherry',
      instructions: 'You are a helpful assistant.',
      tools: true,
    });

    const published: Array<{ conversationId: string; transcriptId: string; publication: unknown }> = [];
    const runtime = new VoiceRealtimeRuntime({
      getConfig: () => config,
      sessionExists: async () => true,
      sessionBusy: () => false,
      getSessionIdentity: async () => 'transcript-summary',
      getConversationContext: async () => ({ identity: 'Ada', history: [] }),
      recordOmniTranscript: async () => {},
      publishConversationContent: async (conversationId, transcriptId, publication) => {
        published.push({ conversationId, transcriptId, publication });
      },
      agentBroker: { delegate: vi.fn(), cancel: vi.fn(async () => true) },
    });

    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, sock, head) => {
      runtime.handleUpgrade(req, sock as Socket, head);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;

    servers.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    });

    expect(runtime.getSupportedMediaTransports()).toEqual(['websocket-pcm']);
    const session = await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-summary',
      supportedProtocolVersions: [4],
      mediaPreferences: ['websocket-pcm'],
      clientCapabilities: { hardwareAec: true, localBargeInFade: true, richCards: true, multimodalInput: 'snapshot', platform: 'web' },
    }, 'owner');

    const ws = new WebSocket(`ws://127.0.0.1:${port}${session.websocketPath}`);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    const readyPromise = nextEvent(ws, (e) => e.type === 'session.ready');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.start',
      sentAt: Date.now(),
      payload: { sessionId: session.sessionId, ticket: session.ticket },
    }));
    await readyPromise;

    // Share one multimodal image during the call so the summary tracker records an outcome.
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'input.multimodal_attachment',
      sentAt: Date.now(),
      payload: {
        attachmentId: 'img-1',
        mimeType: 'image/jpeg',
        kind: 'image',
        urlOrBase64Ref: `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`,
        caption: 'whiteboard',
      },
    }));

    const closedPromise = nextEvent(ws, (e) => e.type === 'session.closed');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.stop',
      sentAt: Date.now(),
      payload: { reason: 'user_finished' },
    }));
    await closedPromise;

    await vi.waitFor(() => expect(published.length).toBe(1));
    expect(published[0]).toMatchObject({
      conversationId: 'conv-summary',
      transcriptId: 'transcript-summary',
      publication: {
        source: 'call_summary',
        publicationId: `call-summary:${session.sessionId}`,
        summary: {
          callId: session.sessionId,
          attachmentsCount: 1,
        },
      },
    });
    ws.close();
  });

  it('buffers session.pong across resume, replaces half-open socket without 4429, and pipes XOP4 over UDS IPC', async () => {
    const upstreamSockets: WebSocket[] = [];
    const upstreamReceived: Array<Record<string, unknown>> = [];
    const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => upstreamWss.once('listening', resolve));
    const upstreamPort = (upstreamWss.address() as { port: number }).port;
    upstreamWss.on('connection', (ws) => {
      upstreamSockets.push(ws);
      ws.send(JSON.stringify({ type: 'session.created', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        upstreamReceived.push(msg);
        if (msg.type === 'session.update') {
          ws.send(JSON.stringify({ type: 'session.updated', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
        }
      });
    });

    const config = ConfigSchema.parse({ voice: { realtime: { enabled: true, bargeIn: true } } });
    vi.spyOn(omniRouteModule, 'resolveOmniRoute').mockResolvedValue({
      route: { provider: 'alibaba', model: 'qwen-omni-turbo-realtime', managed: false },
      url: `ws://127.0.0.1:${upstreamPort}`,
      apiKey: 'test-key',
      voice: 'Cherry',
      instructions: 'You are a helpful assistant.',
      tools: false,
    });

    const openSession = vi.fn().mockResolvedValue(true);
    const closeSession = vi.fn().mockResolvedValue(true);
    const runtime = new VoiceRealtimeRuntime({
      getConfig: () => config,
      sessionExists: async () => true,
      sessionBusy: () => false,
      getSessionIdentity: async () => 'transcript-ipc',
      getConversationContext: async () => ({ identity: 'Ada', history: [] }),
      recordOmniTranscript: async () => {},
      agentBroker: { delegate: vi.fn(), cancel: vi.fn(async () => true) },
      voiceMediaDaemon: {
        isAvailable: () => true,
        openSession,
        updateEpoch: vi.fn().mockResolvedValue(true),
        sendWebRtcSignal: vi.fn().mockResolvedValue(null),
        closeSession,
        getStats: vi.fn().mockResolvedValue(null),
      },
    });

    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, sock, head) => {
      runtime.handleUpgrade(req, sock as Socket, head);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;
    servers.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    });

    // Open two concurrent sessions for the same principal (hits MAX_CONNECTIONS_PER_PRINCIPAL = 2)
    const s1 = await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-ipc-1',
      supportedProtocolVersions: [4],
      mediaPreferences: ['webrtc-opus', 'websocket-pcm'],
    }, 'owner');
    const s2 = await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-ipc-2',
      supportedProtocolVersions: [4],
      mediaPreferences: ['websocket-pcm'],
    }, 'owner');

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}${s1.websocketPath}`);
    await new Promise<void>((resolve) => ws1.once('open', resolve));
    const ready1Promise = nextEvent(ws1, (e) => e.type === 'session.ready');
    ws1.send(JSON.stringify({ protocolVersion: 4, messageId: crypto.randomUUID(), type: 'session.start', sentAt: Date.now(), payload: { sessionId: s1.sessionId, ticket: s1.ticket } }));
    const ready1 = await ready1Promise;

    const ws2 = new WebSocket(`ws://127.0.0.1:${port}${s2.websocketPath}`);
    await new Promise<void>((resolve) => ws2.once('open', resolve));
    const ready2Promise = nextEvent(ws2, (e) => e.type === 'session.ready');
    ws2.send(JSON.stringify({ protocolVersion: 4, messageId: crypto.randomUUID(), type: 'session.start', sentAt: Date.now(), payload: { sessionId: s2.sessionId, ticket: s2.ticket } }));
    await ready2Promise;

    // 1. Send session.ping on ws1 -> session.pong is buffered in sessionPool
    const pongPromise = nextEvent(ws1, (e) => e.type === 'session.pong');
    ws1.send(JSON.stringify({ protocolVersion: 4, messageId: crypto.randomUUID(), type: 'session.ping', sentAt: Date.now(), payload: {} }));
    const pongEv = await pongPromise;
    expect(pongEv.seq).toBe(ready1.seq + 1);

    // 2. Resume s1 while ws1 is STILL OPEN (half-open race at concurrency limit = 2) -> must NOT 4429, must replay buffered pong!
    const ws1Resume = new WebSocket(`ws://127.0.0.1:${port}${s1.websocketPath}`);
    await new Promise<void>((resolve) => ws1Resume.once('open', resolve));
    const resumedEvents: VoiceServerEventV4[] = [];
    ws1Resume.on('message', (raw, isBinary) => {
      if (!isBinary) resumedEvents.push(parseVoiceServerEventV4(JSON.parse(raw.toString()) as unknown));
    });
    ws1Resume.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.resume',
      sentAt: Date.now(),
      payload: { sessionId: s1.sessionId, resumeToken: s1.resumeToken, lastServerSeq: ready1.seq },
    }));
    await vi.waitFor(() => expect(resumedEvents.some((e) => e.type === 'session.resumed')).toBe(true));
    expect(resumedEvents.map((e) => e.type)).toEqual(['session.pong', 'session.resumed']);
    expect(resumedEvents.map((e) => e.seq)).toEqual([ready1.seq + 1, ready1.seq + 2]);

    // 3. Connect to s1's Unix Domain Socket IPC bridge and verify bidirectional XOP4 piping
    const ipcSocketPath = openSession.mock.calls[0]?.[0]?.ipcSocketPath as string | undefined;
    if (process.platform !== 'win32' && ipcSocketPath) {
      const ipcClient = net.createConnection(ipcSocketPath);
      await new Promise<void>((resolve) => ipcClient.once('connect', resolve));
      const receivedDownlinkFrames: Buffer[] = [];
      ipcClient.on('data', (chunk: Buffer) => receivedDownlinkFrames.push(chunk));

      // Send uplink XOP4 PCM frame from daemon -> runtime -> Omni upstream
      const resumedEv = resumedEvents.find((e) => e.type === 'session.resumed')!;
      const resumedEpoch = resumedEv.type === 'session.resumed' ? resumedEv.payload.connectionEpoch : s1.connectionEpoch + 1;
      const uplinkFrame = encodeVoiceV4Frame({
        kind: 'uplink',
        codec: 'pcm_s16le',
        connectionEpoch: resumedEpoch,
        durationMs: 20,
        streamId: 1,
        seq: 1,
        timestampMs: 0,
        payload: new Uint8Array(640).fill(9),
      });
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32BE(uplinkFrame.byteLength, 0);
      ipcClient.write(Buffer.concat([lenBuf, uplinkFrame]));
      await vi.waitFor(() => expect(upstreamReceived.some((m) => m.type === 'input_audio_buffer.append')).toBe(true));

      // Send multimodal attachment -> verify upstream receives input_image_buffer.append with stripped base64
      ws1Resume.send(JSON.stringify({
        protocolVersion: 4,
        messageId: crypto.randomUUID(),
        type: 'input.multimodal_attachment',
        sentAt: Date.now(),
        payload: {
          attachmentId: 'img-uds',
          mimeType: 'image/jpeg',
          kind: 'image',
          urlOrBase64Ref: `data:image/jpeg;base64,${Buffer.from('pixels').toString('base64')}`,
          caption: 'board',
        },
      }));
      await vi.waitFor(() => expect(upstreamReceived).toContainEqual(expect.objectContaining({
        type: 'input_image_buffer.append',
        image: Buffer.from('pixels').toString('base64'),
      })));

      // Send downlink audio from s1's upstream -> runtime -> daemon UDS IPC
      const s1Upstream = upstreamSockets[0]!;
      s1Upstream.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u-ipc', transcript: 'hi' }));
      await new Promise((r) => setTimeout(r, 80));
      s1Upstream.send(JSON.stringify({ type: 'response.created', response: { id: 'resp-ipc' } }));
      s1Upstream.send(JSON.stringify({ type: 'response.audio.delta', response_id: 'resp-ipc', delta: Buffer.alloc(960).toString('base64') }));
      await vi.waitFor(() => expect(Buffer.concat(receivedDownlinkFrames).byteLength).toBeGreaterThanOrEqual(4 + 24 + 960));
      const allDown = Buffer.concat(receivedDownlinkFrames);
      const downLen = allDown.readUInt32BE(0);
      const decodedDown = decodeVoiceV4Frame(new Uint8Array(allDown.subarray(4, 4 + downLen)), 'downlink');
      expect(decodedDown.connectionEpoch).toBe(resumedEpoch);
      expect(decodedDown.payload.byteLength).toBe(960);

      ipcClient.destroy();
    }

    ws1Resume.close();
    ws2.close();
  });

  it('rejects multimodal image attachments with MULTIMODAL_UNAVAILABLE on audio-only Boson Higgs routes', async () => {
    const upstreamWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => upstreamWss.once('listening', resolve));
    const upstreamPort = (upstreamWss.address() as { port: number }).port;
    upstreamWss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'session.update') {
          ws.send(JSON.stringify({ type: 'session.created', session: { input_sample_rate: 16_000, output_sample_rate: 24_000 } }));
        }
      });
    });

    const config = ConfigSchema.parse({ voice: { realtime: { enabled: true, bargeIn: true } } });
    vi.spyOn(omniRouteModule, 'resolveOmniRoute').mockResolvedValue({
      route: { provider: 'boson', model: 'higgs-realtime', managed: false },
      url: `ws://127.0.0.1:${upstreamPort}`,
      apiKey: 'test-key',
      voice: 'default',
      instructions: 'You are a helpful assistant.',
      tools: false,
    });

    const runtime = new VoiceRealtimeRuntime({
      getConfig: () => config,
      sessionExists: async () => true,
      sessionBusy: () => false,
      getSessionIdentity: async () => 'transcript-higgs',
      getConversationContext: async () => ({ identity: 'Ada', history: [] }),
      recordOmniTranscript: async () => {},
      agentBroker: { delegate: vi.fn(), cancel: vi.fn(async () => true) },
    });

    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, sock, head) => {
      runtime.handleUpgrade(req, sock as Socket, head);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;
    servers.push(async () => {
      runtime.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamWss.close(() => resolve()));
    });

    const session = await runtime.createSession({
      purpose: 'conversation',
      conversationId: 'conv-higgs-mm',
      supportedProtocolVersions: [4],
      mediaPreferences: ['websocket-pcm'],
    }, 'owner');
    const ws = new WebSocket(`ws://127.0.0.1:${port}${session.websocketPath}`);
    await new Promise<void>((resolve) => ws.once('open', resolve));
    const readyPromise = nextEvent(ws, (e) => e.type === 'session.ready');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.start',
      sentAt: Date.now(),
      payload: { sessionId: session.sessionId, ticket: session.ticket },
    }));
    await readyPromise;

    const errPromise = nextEvent(ws, (e) => e.type === 'session.error');
    ws.send(JSON.stringify({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'input.multimodal_attachment',
      sentAt: Date.now(),
      payload: {
        attachmentId: 'img-higgs',
        mimeType: 'image/jpeg',
        kind: 'image',
        urlOrBase64Ref: `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`,
      },
    }));
    const errEv = await errPromise;
    expect(errEv.type === 'session.error' && errEv.payload.code).toBe('MULTIMODAL_UNAVAILABLE');
    ws.close();
  });
});
