import { describe, expect, it } from 'vitest';

import {
  VOICE_DEFAULT_RESUME_GRACE_MS,
  VOICE_QUIC_MEDIA_ALPN,
  VOICE_REALTIME_PROTOCOL_V4,
  VOICE_REALTIME_PROTOCOL_VERSION,
  VOICE_REALTIME_V4_WS_PATH,
  VOICE_REALTIME_WS_PATH,
  VOICE_V4_FRAME_FLAGS,
  VOICE_V4_FRAME_HEADER_BYTES,
  VoiceReceiveStateV4,
  createVoiceSessionRequestSchema,
  createVoiceSessionRequestV4Schema,
  createVoiceSessionResponseV4Schema,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
  isVoiceV4Frame,
  parseVoiceClientMessageV4,
  parseVoiceServerEventV4,
  type CreateVoiceSessionResponseV4,
  type VoiceServerEventV4,
} from './voice.js';

describe('voice realtime protocol v4', () => {
  it('validates v4 negotiation with mediaPreferences and clientCapabilities and rejects retired v3', () => {
    expect(VOICE_REALTIME_PROTOCOL_VERSION).toBe(4);
    expect(VOICE_REALTIME_WS_PATH).toBe('/api/voice/realtime/v4/ws');
    const parsed = createVoiceSessionRequestV4Schema.parse({
      purpose: 'conversation',
      conversationId: 'conv-1',
      language: 'auto',
      supportedProtocolVersions: [4],
      mediaPreferences: ['quic-opus', 'websocket-opus', 'websocket-pcm'],
      clientCapabilities: {
        hardwareAec: true,
        localBargeInFade: true,
        richCards: true,
        multimodalInput: 'snapshot',
        platform: 'ios',
      },
    });
    expect(parsed.supportedProtocolVersions).toEqual([4]);
    expect(createVoiceSessionRequestSchema.safeParse(parsed).success).toBe(true);

    // Rejects retired v3 requests
    expect(createVoiceSessionRequestV4Schema.safeParse({
      purpose: 'dictation',
      supportedProtocolVersions: [3],
      mediaPreferences: ['websocket-pcm'],
    }).success).toBe(false);
    expect(createVoiceSessionRequestV4Schema.safeParse({
      purpose: 'dictation',
      supportedProtocolVersions: [4, 3],
      mediaPreferences: ['websocket-pcm'],
    }).success).toBe(false);
  });

  it('validates negotiated media contracts for opus, quic-opus, and webrtc-opus', () => {
    const base: CreateVoiceSessionResponseV4 = {
      sessionId: crypto.randomUUID(),
      ticket: 't'.repeat(32),
      ticketExpiresAt: new Date().toISOString(),
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: VOICE_DEFAULT_RESUME_GRACE_MS,
      websocketPath: VOICE_REALTIME_V4_WS_PATH,
      protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
      connectionEpoch: 1,
      purpose: 'conversation',
      inputMode: 'hybrid_eou',
      bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      media: {
        transport: 'quic-opus',
        codec: 'opus',
        frameDurationMs: 20,
        opus: {
          sampleRate: 24_000,
          channels: 1,
          uplinkBitrateBps: 24_000,
          downlinkBitrateBps: 32_000,
          dtx: true,
          inbandFec: true,
        },
        quicMedia: {
          alpn: VOICE_QUIC_MEDIA_ALPN,
          mediaToken: 'm'.repeat(32),
          maxDatagramBytes: 1_200,
        },
      },
      limits: { maxBinaryFrameBytes: 65_536, maxSessionMs: 600_000, idleTimeoutMs: 30_000 },
      route: { engine: 'omni', omni: { provider: 'boson', model: 'higgs-realtime', managed: false } },
    };
    expect(createVoiceSessionResponseV4Schema.parse(base).media.transport).toBe('quic-opus');

    // Missing quicMedia contract for quic-opus must fail
    const badQuic = {
      ...base,
      media: { ...base.media, quicMedia: undefined },
    };
    expect(createVoiceSessionResponseV4Schema.safeParse(badQuic).success).toBe(false);
  });

  it('round-trips compact 24-byte XOP4 binary frames for PCM16 and Opus (including DTX)', () => {
    const opusPayload = new Uint8Array([0xfc, 0x11, 0x22, 0x33, 0x44]);
    const encoded = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'opus',
      connectionEpoch: 3,
      durationMs: 20,
      streamId: 42,
      seq: 101,
      timestampMs: 2_020,
      flags: VOICE_V4_FRAME_FLAGS.start | VOICE_V4_FRAME_FLAGS.hasFec,
      payload: opusPayload,
    });
    expect(encoded.byteLength).toBe(VOICE_V4_FRAME_HEADER_BYTES + opusPayload.byteLength);
    expect(isVoiceV4Frame(encoded)).toBe(true);

    const decoded = decodeVoiceV4Frame(encoded, 'downlink');
    expect(decoded).toEqual({
      kind: 'downlink',
      codec: 'opus',
      connectionEpoch: 3,
      durationMs: 20,
      streamId: 42,
      seq: 101,
      timestampMs: 2_020,
      flags: VOICE_V4_FRAME_FLAGS.start | VOICE_V4_FRAME_FLAGS.hasFec,
      payload: opusPayload,
    });

    // Empty payload is allowed for Opus DTX frame, rejected for non-DTX Opus and PCM16
    const dtx = encodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'opus',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 1,
      seq: 1,
      timestampMs: 0,
      flags: VOICE_V4_FRAME_FLAGS.dtx,
      payload: new Uint8Array(0),
    });
    expect(decodeVoiceV4Frame(dtx, 'uplink').payload.byteLength).toBe(0);
    expect(() => encodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'opus',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 1,
      seq: 1,
      timestampMs: 0,
      payload: new Uint8Array(0),
    })).toThrow();
    expect(() => encodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'pcm_s16le',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 1,
      seq: 1,
      timestampMs: 0,
      payload: new Uint8Array(3),
    })).toThrow();
  });

  it('parses v4 client and server control events including resume, barge_in.local, and approval.requested', () => {
    const sessionId = crypto.randomUUID();
    expect(parseVoiceClientMessageV4({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'session.resume',
      sentAt: Date.now(),
      payload: { sessionId, resumeToken: 'r'.repeat(32), lastServerSeq: 12, playedDurationMs: 420 },
    }).type).toBe('session.resume');

    expect(parseVoiceClientMessageV4({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'barge_in.local',
      sentAt: Date.now(),
      payload: { responseId: 'resp-1', playedDurationMs: 320, detectedAtMs: Date.now(), peakRms: 0.24 },
    }).type).toBe('barge_in.local');

    expect(parseVoiceClientMessageV4({
      protocolVersion: 4,
      messageId: crypto.randomUUID(),
      type: 'approval.decision',
      sentAt: Date.now(),
      payload: { requestId: 'req-1', decision: 'approve', source: 'tap' },
    }).type).toBe('approval.decision');

    expect(parseVoiceServerEventV4({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 5,
      type: 'approval.requested',
      sentAt: Date.now(),
      sessionId,
      payload: {
        requestId: 'req-1',
        kind: 'approval',
        title: 'Send email to team',
        summary: 'Send weekly status report to engineering@example.com',
        operation: 'mail.send',
        riskLevel: 'high',
        allowVoiceConfirm: false,
        version: 1,
        createdAt: Date.now(),
      },
    }).type).toBe('approval.requested');
  });

  it('tracks session.ready, streamId mapping, and session.resumed epoch advancement in VoiceReceiveStateV4', () => {
    const sessionId = crypto.randomUUID();
    const session: CreateVoiceSessionResponseV4 = {
      sessionId,
      ticket: 't'.repeat(32),
      ticketExpiresAt: new Date().toISOString(),
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: 30_000,
      websocketPath: VOICE_REALTIME_V4_WS_PATH,
      protocolVersion: 4,
      connectionEpoch: 1,
      purpose: 'conversation',
      inputMode: 'hybrid_eou',
      bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
      limits: { maxBinaryFrameBytes: 65_536, maxSessionMs: 600_000, idleTimeoutMs: 30_000 },
      route: { engine: 'omni', omni: { provider: 'boson', model: 'higgs-realtime', managed: false } },
    };
    const state = new VoiceReceiveStateV4(session);
    const ready: VoiceServerEventV4 = {
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 1,
      type: 'session.ready',
      sentAt: 1,
      sessionId,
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
    };
    state.event(ready);
    state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 2,
      type: 'response.created',
      sentAt: 2,
      sessionId,
      payload: { responseId: 'resp-1', streamId: 7 },
    });
    expect(state.audioV4({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 1,
      durationMs: 20,
      streamId: 7,
      seq: 1,
      timestampMs: 0,
      payload: new Uint8Array(960),
    })).toEqual({ accepted: true, responseId: 'resp-1' });

    // Resume advances connectionEpoch and resets downlink audio seq
    state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 3,
      type: 'session.resumed',
      sentAt: 3,
      sessionId,
      payload: {
        connectionEpoch: 2,
        replayedEventCount: 0,
        bargeIn: session.bargeIn,
        media: session.media,
      },
    });
    expect(state.currentEpoch).toBe(2);
    expect(state.audioV4({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 2,
      durationMs: 20,
      streamId: 7,
      seq: 1,
      timestampMs: 20,
      payload: new Uint8Array(960),
    })).toEqual({ accepted: true, responseId: 'resp-1' });
  });

  it('accepts v2 multi-question clarifications and exec/tiered approval fields in response.clarification', () => {
    const sessionId = crypto.randomUUID();
    const v2Clarification = parseVoiceServerEventV4({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 10,
      type: 'response.clarification',
      sentAt: Date.now(),
      sessionId,
      payload: {
        schemaVersion: 2,
        questions: [
          {
            id: 'q1',
            header: 'Environment',
            question: 'Which environment should I deploy to?',
            type: 'single_choice',
            choices: [
              { id: 'staging', label: 'Staging', description: 'Preview cluster' },
              { id: 'prod', label: 'Production' },
            ],
            recommendedChoiceId: 'staging',
          },
          {
            id: 'q2',
            header: 'Notes',
            question: 'Any release notes?',
            type: 'text',
          },
        ],
        responseId: 'resp-v2',
        requestId: 'req-v2',
        kind: 'input',
        question: 'Which environment should I deploy to?',
        version: 1,
        createdAt: Date.now(),
      },
    });
    expect(v2Clarification.type).toBe('response.clarification');

    const tieredApproval = parseVoiceServerEventV4({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 11,
      type: 'response.clarification',
      sentAt: Date.now(),
      sessionId,
      payload: {
        responseId: 'resp-exec',
        requestId: 'req-exec',
        kind: 'approval',
        question: 'Run shell command to clean build artifacts?',
        version: 1,
        createdAt: Date.now(),
        approval: {
          operation: 'bash.exec',
          target: '/workspace/dist',
          impact: 'Removes compiled build output',
          argumentsPreview: { command: 'rm -rf dist' },
          command: {
            text: 'rm -rf dist',
            workingDirectory: '/workspace',
            removalTargets: ['dist'],
            mayAccessNetwork: false,
            outsideWorkspace: false,
            truncated: false,
            actionKind: 'delete',
            shell: 'zsh',
            summary: 'Delete dist folder',
            accessedPaths: ['/workspace/dist'],
          },
          riskTier: 'tier3',
          rationale: 'Destructive filesystem delete',
          allowedDecisions: ['approve', 'deny'],
          rememberScope: {
            signature: 'bash.exec:rm-dist',
            label: 'Clean dist in workspace',
          },
        },
      },
    });
    expect(tieredApproval.type).toBe('response.clarification');
    if (tieredApproval.type === 'response.clarification') {
      expect(tieredApproval.payload.approval?.riskTier).toBe('tier3');
      expect(tieredApproval.payload.approval?.command?.actionKind).toBe('delete');
    }
  });

  it('allows monotonic sequence jumps during resume eviction and modular epoch wrap 0xffff -> 1', () => {
    const sessionId = crypto.randomUUID();
    const session: CreateVoiceSessionResponseV4 = {
      sessionId,
      ticket: 't'.repeat(32),
      ticketExpiresAt: new Date().toISOString(),
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: 30_000,
      websocketPath: VOICE_REALTIME_V4_WS_PATH,
      protocolVersion: 4,
      connectionEpoch: 0xffff,
      purpose: 'conversation',
      inputMode: 'hybrid_eou',
      bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
      limits: { maxBinaryFrameBytes: 65_536, maxSessionMs: 600_000, idleTimeoutMs: 30_000 },
      route: { engine: 'omni', omni: { provider: 'boson', model: 'higgs-realtime', managed: false } },
    };
    const state = new VoiceReceiveStateV4(session);
    state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 1,
      type: 'session.ready',
      sentAt: 1,
      sessionId,
      payload: {
        purpose: session.purpose,
        connectionEpoch: 0xffff,
        resumeGraceMs: 30_000,
        inputMode: session.inputMode,
        bargeIn: session.bargeIn,
        inputFormat: session.inputFormat,
        media: session.media,
        route: session.route,
        heartbeatIntervalMs: 15_000,
      },
    });

    // Simulate >128 events evicted before reconnecting
    state.beginResume();
    state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 150,
      type: 'session.pong',
      sentAt: 2,
      sessionId,
      payload: {},
    });
    state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 151,
      type: 'session.resumed',
      sentAt: 3,
      sessionId,
      payload: {
        connectionEpoch: 1,
        replayedEventCount: 1,
        bargeIn: session.bargeIn,
        media: session.media,
      },
    });
    expect(state.currentEpoch).toBe(1);
    expect(state.lastEventSeq).toBe(151);

    // Strict +1 order is re-enforced immediately after session.resumed
    expect(() => state.event({
      protocolVersion: 4,
      eventId: crypto.randomUUID(),
      seq: 153,
      type: 'session.pong',
      sentAt: 4,
      sessionId,
      payload: {},
    })).toThrow('Invalid voice event sequence');
  });
});
