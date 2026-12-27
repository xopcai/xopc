import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    connect: vi.fn(async () => {}),
    start: vi.fn(async () => {}),
    ensurePlaybackReady: vi.fn(async () => {}),
    request: vi.fn(),
    send: vi.fn(),
    enqueue: vi.fn(),
    finish: vi.fn(),
    flush: vi.fn(async () => {}),
    bargeInFade: vi.fn(async () => 0),
    updateEpoch: vi.fn(() => 0),
    getNativeStats: vi.fn(() => ''),
    isNativeActive: vi.fn(() => false),
    syncMediaSessionState: vi.fn(),
    stop: vi.fn(async () => {}),
    duck: vi.fn(),
    setSpeaker: vi.fn<(value: boolean) => Promise<void>>(),
    setMuted: vi.fn(),
    currentProfile: vi.fn<() => unknown>(() => undefined),
    isVoiceAvailable: vi.fn(() => false),
    hasActiveRuntime: vi.fn(() => false),
    activeRuntimeKey: vi.fn<() => string | undefined>(() => undefined),
    transportCallbacks: undefined as any,
    now: 1000,
  };
});
vi.mock('../entry/src/main/ets/service/settings.ets', () => ({ appSettings: { effectiveLanguage: () => 'zh' } }));
vi.mock('@kit.AbilityKit', () => ({}));
vi.mock('@kit.BasicServicesKit', () => ({ systemDateTime: { TimeType: { STARTUP: 1 }, getUptime: () => mocks.now } }));
vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: () => crypto.randomUUID() } }));
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  XopcHttpError: class extends Error {
    status: number;
    body: string;
    constructor(status: number = 500, body: string = '') {
      super('HTTP_' + status);
      this.status = status;
      this.body = body;
    }
  },
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mocks.request,
    transferAuth: async () => ({ origin: 'https://gateway.example' }),
    currentProfile: mocks.currentProfile,
  },
}));
vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({
  xopcLinkTransport: {
    hasActiveRuntime: mocks.hasActiveRuntime,
    activeRuntimeKey: mocks.activeRuntimeKey,
  },
  xopcVoiceNative: {
    isVoiceAvailable: mocks.isVoiceAvailable,
  },
}));
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class { async materialize() {} } }));
vi.mock('../entry/src/main/ets/service/voiceCapture.ets', () => ({ voiceCapture: { async cancel() {} } }));
vi.mock('../entry/src/main/ets/service/chatReadAloud.ets', () => ({ chatReadAloud: { async stop() {} } }));
vi.mock('../entry/src/main/ets/service/voiceCallAudio.ets', () => ({ voiceCallAudio: mocks, XOPC_BARGE_IN_FADE_MS: 15 }));
vi.mock('../entry/src/main/ets/service/voiceCallTransport.ets', () => ({
  XopcVoiceCallTransport: class {
    connect = mocks.connect;
    send = mocks.send;
    constructor(callbacks: unknown) {
      mocks.transportCallbacks = callbacks;
    }
    async close() {}
  },
}));

import { XopcVoiceCall } from '../entry/src/main/ets/service/voiceCall.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';
import type { XopcVoiceAudioFrame, XopcVoiceServerEvent } from '../entry/src/main/ets/model/voice.ets';

type CallHarness = {
  transport: { send: typeof mocks.send; close: () => Promise<void> };
  onEvent(event: XopcVoiceServerEvent): void;
  onAudio(frame: XopcVoiceAudioFrame): void;
  played(id: string, milliseconds: number): void;
  buffered(id: string, milliseconds: number): void;
  supportedTimingMetrics: string[];
  release(clearSession: boolean): Promise<void>;
};

function event(type: string, responseId: string, payload: object = {}): XopcVoiceServerEvent {
  return {
    protocolVersion: 4,
    eventId: type,
    seq: 1,
    type,
    sentAt: 1,
    sessionId: 'session',
    payload: { responseId, ...payload },
  };
}

function frame(responseId: string): XopcVoiceAudioFrame {
  return {
    connectionEpoch: 1,
    streamId: 1,
    responseId,
    codec: 'pcm_s16le',
    flags: 0,
    seq: 1,
    mediaTimestampMs: 0,
    durationMs: 20,
    audio: new Uint8Array(960),
  };
}

function makeV4SessionPayload(issued: number, overrides: object = {}): object {
  return {
    sessionId: `session-${issued}`,
    ticket: `ticket-${issued}`,
    resumeToken: `resume-${issued}-`.padEnd(36, 'x'),
    resumeGraceMs: 30000,
    protocolVersion: 4,
    connectionEpoch: issued,
    websocketPath: '/api/voice/realtime/v4/ws',
    purpose: 'conversation',
    inputMode: 'hybrid_eou',
    bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
    inputFormat: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
    media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
    route: { engine: 'omni' },
    limits: { maxBinaryFrameBytes: 65536, maxSessionMs: 600000, idleTimeoutMs: 30000 },
    ...overrides,
  };
}

describe('Harmony continuous voice call v4', () => {
  let call: XopcVoiceCall;
  let harness: CallHarness;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.now = 1000;
    call = new XopcVoiceCall();
    call.phase = 'connected';
    harness = call as unknown as CallHarness;
    harness.transport = { send: mocks.send, close: async () => {} };
  });

  it('keeps a failed reply in the connected call and clears its notice on new speech', () => {
    harness.onEvent(event('session.error', '', { code: 'RESPONSE_FAILED', recoverable: true }));
    expect(call.phase).toBe('connected');
    expect(call.error).toBe('RESPONSE_FAILED');
    harness.onEvent(event('input.speech_started', '', { utteranceId: 'next-input' }));
    expect(call.phase).toBe('connected');
    expect(call.error).toBe('');
  });

  it('updates the speaker immediately and applies rapid taps in order', async () => {
    let applyFirst!: () => void;
    mocks.setSpeaker
      .mockImplementationOnce(() => new Promise<void>((resolve) => { applyFirst = resolve; }))
      .mockResolvedValueOnce(undefined);
    call.setSpeaker(true);
    expect(call.speaker).toBe(true);
    call.setSpeaker(false);
    expect(call.speaker).toBe(false);
    expect(mocks.setSpeaker.mock.calls).toEqual([[true]]);
    applyFirst();
    await vi.waitFor(() => expect(mocks.setSpeaker.mock.calls).toEqual([[true], [false]]));
    expect(call.speaker).toBe(false);
  });

  it('restores the last confirmed speaker state after a route failure', async () => {
    mocks.setSpeaker.mockRejectedValueOnce(new Error('Route unavailable'));
    call.setSpeaker(true);
    expect(call.speaker).toBe(true);
    await vi.waitFor(() => expect(call.error).toBe('ROUTE_CHANGE_FAILED'));
    expect(call.speaker).toBe(false);
  });

  it('releases a fully played response when its completion event arrives', () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onAudio(frame('first'));
    harness.played('first', 20);
    harness.onEvent(event('response.done', 'first', { audio: true }));
    harness.onEvent(event('response.created', 'second'));
    harness.onAudio(frame('second'));
    expect(call.responseId).toBe('second');
    expect(mocks.send).not.toHaveBeenCalledWith('response.stop_playback', { responseId: 'second' });
    expect(mocks.enqueue).toHaveBeenLastCalledWith('second', expect.any(Uint8Array));
  });

  it('preserves the next reply while the previous renderer drain is pending', () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onAudio(frame('first'));
    harness.onEvent(event('response.done', 'first', { audio: true }));
    harness.onEvent(event('response.created', 'second'));
    harness.onEvent(event('response.text.delta', 'second', { delta: 'Second answer' }));
    harness.onAudio(frame('second'));
    expect(call.responseId).toBe('first');
    expect(mocks.send).not.toHaveBeenCalledWith('response.stop_playback', { responseId: 'second' });
    harness.played('first', 20);
    expect(call.responseId).toBe('second');
    expect(call.assistantText).toBe('Second answer');
    expect(mocks.enqueue).toHaveBeenLastCalledWith('second', expect.any(Uint8Array));
    harness.onEvent(event('response.done', 'second', { audio: true }));
    harness.played('second', 20);
    harness.onEvent(event('response.created', 'third'));
    harness.onAudio(frame('third'));
    expect(call.responseId).toBe('third');
  });

  it('clears old reply ownership and queued audio before reconnecting', async () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onAudio(frame('first'));
    harness.onEvent(event('response.done', 'first', { audio: true }));
    harness.onEvent(event('response.created', 'second'));
    harness.onAudio(frame('second'));
    await harness.release(false);
    expect(call.responseId).toBe('');
    expect(call.responseStage).toBe('');
    harness.transport = { send: mocks.send, close: async () => {} };
    harness.onEvent(event('response.created', 'reconnected'));
    harness.onAudio(frame('reconnected'));
    harness.played('first', 20);
    expect(call.responseId).toBe('reconnected');
    expect(mocks.enqueue.mock.calls.filter(([id]) => id === 'second')).toHaveLength(0);
  });

  it('keeps a queued reply after the user stops the previous playback', async () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onAudio(frame('first'));
    harness.onEvent(event('response.done', 'first', { audio: true }));
    harness.onEvent(event('response.created', 'second'));
    harness.onAudio(frame('second'));
    await call.stopReply();
    expect(mocks.flush).toHaveBeenCalledOnce();
    expect(call.responseId).toBe('second');
    expect(mocks.send).toHaveBeenCalledWith('response.stop_playback', { responseId: 'first' });
    expect(mocks.send).not.toHaveBeenCalledWith('response.stop_playback', { responseId: 'second' });
  });

  it('retains active-reply cancellation protection before server completion', () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onEvent(event('response.created', 'unexpected'));
    expect(call.responseId).toBe('first');
    expect(mocks.send).toHaveBeenCalledWith('response.stop_playback', { responseId: 'unexpected' });
  });

  it('rejects a third response.created while a second reply is already queued behind draining playback', () => {
    harness.onEvent(event('response.created', 'first'));
    harness.onAudio(frame('first'));
    harness.onEvent(event('response.done', 'first', { audio: true }));
    harness.onEvent(event('response.created', 'second'));
    harness.onEvent(event('response.text.delta', 'second', { delta: 'Second' }));
    harness.onAudio(frame('second'));

    harness.onEvent(event('response.created', 'third'));
    harness.onEvent(event('response.text.delta', 'third', { delta: 'Third' }));
    harness.onAudio(frame('third'));
    expect(mocks.send).toHaveBeenCalledWith('response.stop_playback', { responseId: 'third' });

    harness.onEvent(event('response.text.delta', 'second', { delta: ' complete' }));
    harness.played('first', 20);
    expect(call.responseId).toBe('second');
    expect(call.assistantText).toBe('Second complete');
    expect(mocks.enqueue.mock.calls.filter(([id]) => id === 'third')).toHaveLength(0);
    expect(mocks.enqueue.mock.calls.filter(([id]) => id === 'second')).toHaveLength(1);
  });

  it('keeps user mute in force when congestion recovers', async () => {
    vi.useFakeTimers();
    try {
      const state = call as any;
      state.transport.inputDiagnostics = () => ({ oldestWaitMs: 150 });
      state.transport.inputQueueAgeMs = () => 0;
      state.applyQuality({ accepted: true, quality: 'degraded', queueAgeMs: 150 });
      await call.setMuted(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.send).not.toHaveBeenCalledWith('input.mute', { muted: false });
      expect(mocks.setMuted).toHaveBeenLastCalledWith(true);
      await harness.release(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps clarification mute in force when congestion recovers', async () => {
    vi.useFakeTimers();
    try {
      const state = call as any;
      state.transport.inputDiagnostics = () => ({ oldestWaitMs: 150 });
      state.transport.inputQueueAgeMs = () => 0;
      state.applyQuality({ accepted: false, quality: 'critical', queueAgeMs: 300 });
      state.clarification = { id: 'pending', conversationId: 'conv', status: 'open', question: 'Confirm?', version: 1, kind: 'input' };
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.send).not.toHaveBeenCalledWith('input.mute', { muted: false });
      expect(mocks.setMuted).toHaveBeenLastCalledWith(true);
      await harness.release(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ducks on server speech onset in transcript_guarded mode and ignores stale stop events', () => {
    (call as any).session = { bargeIn: { enabled: true, mode: 'transcript_guarded', localFadeMs: 15 } };
    harness.onEvent(event('response.created', 'reply'));
    harness.onAudio(frame('reply'));
    harness.onEvent(event('input.speech_started', '', { utteranceId: 'user' }));
    expect(mocks.duck).toHaveBeenLastCalledWith(true);
    harness.onEvent(event('input.speech_stopped', '', { utteranceId: 'old' }));
    expect(mocks.duck).toHaveBeenLastCalledWith(true);
    harness.onEvent(event('input.speech_stopped', '', { utteranceId: 'user' }));
    expect(mocks.duck).toHaveBeenLastCalledWith(false);
  });

  it.each([false, true])('reports first native buffering only when advertised: %s', (supported) => {
    harness.supportedTimingMetrics = supported ? ['speech_end_to_audio_buffered'] : [];
    harness.onEvent(event('input.speech_started', '', { utteranceId: 'user' }));
    mocks.now = 1100;
    harness.onEvent(event('input.speech_stopped', '', { utteranceId: 'user' }));
    harness.onEvent(event('response.created', 'reply'));
    mocks.now = 1300;
    harness.onAudio(frame('reply'));
    mocks.now = 1350;
    harness.buffered('reply', 20);
    harness.buffered('reply', 40);
    const metrics = mocks.send.mock.calls.filter(
      ([type, payload]) => type === 'session.metric' && payload.metric === 'speech_end_to_audio_buffered',
    );
    expect(metrics).toEqual(
      supported
        ? [['session.metric', { responseId: 'reply', metric: 'speech_end_to_audio_buffered', durationMs: 250 }]]
        : [],
    );
  });

  it('emits receipt latency once and honors disabled barge-in', () => {
    (call as any).session = { bargeIn: { enabled: false, mode: 'transcript_guarded', localFadeMs: 0 } };
    harness.onEvent(event('input.speech_started', '', { utteranceId: 'user' }));
    mocks.now = 1100;
    harness.onEvent(event('input.speech_stopped', '', { utteranceId: 'user' }));
    harness.onEvent(event('response.created', 'reply'));
    mocks.now = 1300;
    harness.onAudio(frame('reply'));
    harness.onAudio(frame('reply'));
    expect(mocks.send.mock.calls.filter(([type]) => type === 'session.metric')).toEqual([
      ['session.metric', { responseId: 'reply', metric: 'speech_end_to_audio_received', durationMs: 200 }],
    ]);
    harness.onEvent(event('input.speech_started', '', { utteranceId: 'next' }));
    expect(mocks.duck).toHaveBeenLastCalledWith(false);
  });

  it('throttles response.audio.played acks to ~250 ms and flushes final ack on completion', () => {
    vi.useFakeTimers();
    try {
      harness.onEvent(event('response.created', 'reply'));
      harness.onAudio(frame('reply'));
      mocks.now = 1000;
      harness.buffered('reply', 20);
      mocks.now = 1020;
      harness.buffered('reply', 40);
      mocks.now = 1040;
      harness.buffered('reply', 60);
      mocks.now = 1200;
      harness.buffered('reply', 220);
      const beforeInterval = mocks.send.mock.calls.filter(([type]) => type === 'response.audio.played');
      expect(beforeInterval).toEqual([['response.audio.played', { responseId: 'reply', playedDurationMs: 20 }]]);

      mocks.now = 1260;
      harness.buffered('reply', 280);
      const afterInterval = mocks.send.mock.calls.filter(([type]) => type === 'response.audio.played');
      expect(afterInterval).toEqual([
        ['response.audio.played', { responseId: 'reply', playedDurationMs: 20 }],
        ['response.audio.played', { responseId: 'reply', playedDurationMs: 280 }],
      ]);

      mocks.now = 1300;
      harness.buffered('reply', 320);
      harness.onEvent(event('response.done', 'reply', { audio: true }));
      const afterDone = mocks.send.mock.calls.filter(([type]) => type === 'response.audio.played');
      expect(afterDone).toEqual([
        ['response.audio.played', { responseId: 'reply', playedDurationMs: 20 }],
        ['response.audio.played', { responseId: 'reply', playedDurationMs: 280 }],
        ['response.audio.played', { responseId: 'reply', playedDurationMs: 320 }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('accumulates user and assistant turns into live transcriptHistory', () => {
    harness.onEvent(event('input.transcript.delta', '', { utteranceId: 'u1', revision: 1, text: 'Hello' }));
    expect(call.userText).toBe('Hello');
    expect(call.transcriptHistory).toHaveLength(1);
    expect(call.transcriptHistory[0]).toMatchObject({ role: 'user', text: 'Hello', finalized: false });

    harness.onEvent(event('input.transcript.final', '', { utteranceId: 'u1', revision: 2, text: 'Hello world!' }));
    expect(call.userText).toBe('Hello world!');
    expect(call.transcriptHistory).toHaveLength(1);
    expect(call.transcriptHistory[0]).toMatchObject({ role: 'user', text: 'Hello world!', finalized: true });

    harness.onEvent(event('response.created', 'r1'));
    harness.onEvent(event('response.text.delta', 'r1', { delta: 'Hi there' }));
    harness.onEvent(event('response.text.done', 'r1'));
    expect(call.transcriptHistory).toHaveLength(2);
    expect(call.transcriptHistory[1]).toMatchObject({ role: 'assistant', text: 'Hi there', finalized: true });
  });

  it('handles zero-polling WS approval.requested, enforces high-risk button-only safety guard, and submits approval.decision', () => {
    // High-risk approval (even if allowVoiceConfirm were true, client clamps it to false)
    harness.onEvent(
      event('approval.requested', 'r1', {
        requestId: 'apr-high',
        taskId: 'task-1',
        kind: 'approval',
        title: 'Delete production files',
        summary: 'rm -rf /data/prod',
        operation: 'shell.exec',
        target: '/data/prod',
        impact: 'Permanent data loss',
        riskLevel: 'high',
        allowVoiceConfirm: true,
        version: 1,
        createdAt: 1000,
      }),
    );

    expect(call.pendingApprovals).toHaveLength(1);
    expect(call.pendingApprovals[0]).toMatchObject({
      requestId: 'apr-high',
      title: 'Delete production files',
      riskLevel: 'high',
      allowVoiceConfirm: false,
    });
    expect(call.requiresButtonApproval(call.pendingApprovals[0])).toBe(true);

    // Voice confirm must be blocked by safety guard
    expect(call.submitApprovalDecision('apr-high', 'approve', 'voice', 'utt-1')).toBe(false);
    expect(call.error).toBe('VOICE_CONFIRM_NOT_ALLOWED');
    expect(call.pendingApprovals).toHaveLength(1);
    expect(mocks.send).not.toHaveBeenCalledWith('approval.decision', expect.anything());

    // Explicit button tap ('tap') succeeds over WS without any HTTP call
    expect(call.submitApprovalDecision('apr-high', 'approve', 'tap')).toBe(true);
    expect(mocks.send).toHaveBeenCalledWith('approval.decision', {
      requestId: 'apr-high',
      decision: 'approve',
      source: 'tap',
    });
    expect(call.pendingApprovals).toHaveLength(0);
    expect(mocks.request).not.toHaveBeenCalled();

    // Low-risk approval with allowVoiceConfirm: true permits voice confirmation
    harness.onEvent(
      event('approval.requested', 'r2', {
        requestId: 'apr-low',
        kind: 'approval',
        title: 'Create calendar event',
        summary: 'Add team sync at 3pm',
        operation: 'calendar.create',
        riskLevel: 'low',
        allowVoiceConfirm: true,
        version: 1,
        createdAt: 2000,
      }),
    );
    expect(call.requiresButtonApproval(call.pendingApprovals[0])).toBe(false);
    expect(call.submitApprovalDecision('apr-low', 'approve', 'voice', 'utt-yes')).toBe(true);
    expect(mocks.send).toHaveBeenCalledWith('approval.decision', {
      requestId: 'apr-low',
      decision: 'approve',
      source: 'voice',
      spokenUtteranceId: 'utt-yes',
    });

    // Server-initiated approval.resolved removes pending card
    harness.onEvent(
      event('approval.requested', 'r3', {
        requestId: 'apr-remote',
        kind: 'approval',
        title: 'Send email',
        summary: 'Send status email',
        operation: 'mail.send',
        riskLevel: 'medium',
        allowVoiceConfirm: false,
        version: 1,
        createdAt: 3000,
      }),
    );
    expect(call.pendingApprovals).toHaveLength(1);
    harness.onEvent(event('approval.resolved', '', { requestId: 'apr-remote', status: 'approved' }));
    expect(call.pendingApprovals).toHaveLength(0);
  });

  it('collects agent.artifact cards and updates media.quality network state', () => {
    harness.onEvent(
      event('agent.artifact', '', {
        taskId: 'task-9',
        artifactId: 'art-1',
        kind: 'code',
        title: 'Migration SQL',
        preview: 'ALTER TABLE users ADD COLUMN role TEXT;',
        openUri: 'xopc://workspace/file?path=migrations/01.sql',
      }),
    );
    expect(call.artifacts).toHaveLength(1);
    expect(call.artifacts[0]).toMatchObject({
      artifactId: 'art-1',
      taskId: 'task-9',
      kind: 'code',
      title: 'Migration SQL',
      preview: 'ALTER TABLE users ADD COLUMN role TEXT;',
      openUri: 'xopc://workspace/file?path=migrations/01.sql',
    });

    harness.onEvent(
      event('media.quality', '', {
        rttMs: 280,
        jitterMs: 55,
        packetLossPct: 4.5,
        plcRatePct: 2.1,
        pathKind: 'relay',
        level: 'poor',
      }),
    );
    expect(call.networkQuality).toBe('critical');
    expect(call.mediaQuality).toMatchObject({ rttMs: 280, pathKind: 'relay', level: 'poor' });

    harness.onEvent(
      event('media.quality', '', {
        rttMs: 22,
        jitterMs: 3,
        packetLossPct: 0,
        plcRatePct: 0,
        pathKind: 'direct_lan',
        level: 'good',
      }),
    );
    expect(call.networkQuality).toBe('good');
  });

  it('sends input.multimodal_attachment over WS without dropping voice and guards payload limit', () => {
    const sent = call.sendMultimodalAttachment('image/jpeg', 'AQIDBA==', 'Check this diagram');
    expect(sent).toBeDefined();
    expect(call.sentAttachments).toHaveLength(1);
    expect(call.phase).toBe('connected');
    expect(call.muted).toBe(false);
    expect(mocks.send).toHaveBeenCalledWith('input.multimodal_attachment', {
      attachmentId: sent!.attachmentId,
      mimeType: 'image/jpeg',
      kind: 'image',
      urlOrBase64Ref: 'data:image/jpeg;base64,AQIDBA==',
      caption: 'Check this diagram',
    });

    // Oversized base64 payload (> 128 KB) is rejected gracefully
    const oversized = call.sendMultimodalAttachment('image/png', 'A'.repeat(130 * 1024));
    expect(oversized).toBeUndefined();
    expect(call.error).toBe('ATTACHMENT_TOO_LARGE');
    expect(call.sentAttachments).toHaveLength(1);
  });

  it('triggers 15 ms cosine barge-in fade and emits barge_in.local with Unix epoch detectedAtMs and clamped playedDurationMs', async () => {
    vi.useFakeTimers();
    try {
      const epochMs = 1_760_000_123_456;
      vi.setSystemTime(epochMs);
      mocks.now = 1000; // Monotonic uptime must NOT be used for detectedAtMs
      (call as any).session = {
        protocolVersion: 4,
        bargeIn: { enabled: true, mode: 'acoustic_instant', localFadeMs: 15 },
      };
      mocks.bargeInFade.mockResolvedValueOnce(180.6);
      harness.onEvent(event('response.created', 'reply-v4'));
      harness.onAudio(frame('reply-v4'));

      harness.onEvent(event('input.speech_started', '', { utteranceId: 'u-barge' }));
      await Promise.resolve();
      await Promise.resolve();
      expect(mocks.bargeInFade).toHaveBeenCalledWith(0, 15);
      expect(mocks.send).toHaveBeenCalledWith('barge_in.local', {
        responseId: 'reply-v4',
        playedDurationMs: 181,
        detectedAtMs: epochMs,
        peakRms: undefined,
      });
      expect(call.responseId).toBe('');

      // Clamps out-of-range playedDurationMs to [0, 3_600_000]
      mocks.bargeInFade.mockResolvedValueOnce(9_999_999);
      harness.onEvent(event('response.created', 'reply-clamp-hi'));
      harness.onAudio(frame('reply-clamp-hi'));
      await call.triggerLocalBargeIn();
      expect(mocks.send).toHaveBeenLastCalledWith('barge_in.local', {
        responseId: 'reply-clamp-hi',
        playedDurationMs: 3_600_000,
        detectedAtMs: epochMs,
        peakRms: undefined,
      });

      mocks.bargeInFade.mockResolvedValueOnce(-42);
      harness.onEvent(event('response.created', 'reply-clamp-lo'));
      harness.onAudio(frame('reply-clamp-lo'));
      await call.triggerLocalBargeIn();
      expect(mocks.send).toHaveBeenLastCalledWith('barge_in.local', {
        responseId: 'reply-clamp-lo',
        playedDurationMs: 0,
        detectedAtMs: epochMs,
        peakRms: undefined,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('updates session metadata on session.resumed without duplicating voiceCallAudio.updateEpoch', () => {
    (call as any).session = makeV4SessionPayload(1);
    harness.onEvent(
      event('session.resumed', '', {
        connectionEpoch: 9,
        bargeIn: { enabled: true, mode: 'transcript_guarded', localFadeMs: 20 },
      }),
    );
    expect((call as any).session.connectionEpoch).toBe(9);
    expect((call as any).session.bargeIn.mode).toBe('transcript_guarded');
    expect(mocks.updateEpoch).not.toHaveBeenCalled();
  });

  it('polls native OHAudio stats in quic-opus mode to transition to speaking, wait for drain on response.done, and support barge-in', async () => {
    vi.useFakeTimers();
    try {
      (call as any).nativeMediaActive = true;
      (call as any).session = makeV4SessionPayload(1);

      let statsPayload: object = {
        ok: true,
        stats: { queuedFrames: 4 },
        ohAudio: { running: true, lastStreamId: 7, lastPlayedMs: 140, lastPlaybackState: 1 },
      };
      mocks.getNativeStats.mockImplementation(() => JSON.stringify(statsPayload));

      harness.onEvent(event('response.created', 'nat-1', { streamId: 7 }));
      expect(call.responseId).toBe('nat-1');
      expect(call.responseStage).toBe('thinking');

      // First poll observes active native playback -> transitions to speaking
      await vi.advanceTimersByTimeAsync(100);
      expect(call.responseStage).toBe('speaking');

      // response.done with audio: true must NOT prematurely clear responseId while native audio is draining
      harness.onEvent(event('response.done', 'nat-1', { audio: true }));
      expect(call.responseId).toBe('nat-1');

      statsPayload = {
        ok: true,
        stats: { queuedFrames: 1 },
        ohAudio: { running: true, lastStreamId: 7, lastPlayedMs: 240, lastPlaybackState: 1 },
      };
      await vi.advanceTimersByTimeAsync(100);
      expect(call.responseId).toBe('nat-1');
      expect(call.responseStage).toBe('speaking');

      // Native playback drains to silence with 0 queued frames -> response finishes cleanly
      statsPayload = {
        ok: true,
        stats: { queuedFrames: 0 },
        ohAudio: { running: true, lastStreamId: 7, lastPlayedMs: 260, lastPlaybackState: 0 },
      };
      await vi.advanceTimersByTimeAsync(100);
      expect(call.responseId).toBe('');
      expect(call.responseStage).toBe('');

      // While draining after response.done, input.speech_started triggers local barge-in fade on the native stream
      statsPayload = {
        ok: true,
        stats: { queuedFrames: 3 },
        ohAudio: { running: true, lastStreamId: 8, lastPlayedMs: 120, lastPlaybackState: 1 },
      };
      mocks.bargeInFade.mockResolvedValueOnce(160);
      harness.onEvent(event('response.created', 'nat-2', { streamId: 8 }));
      await vi.advanceTimersByTimeAsync(100);
      harness.onEvent(event('response.done', 'nat-2', { audio: true }));
      expect(call.responseId).toBe('nat-2');

      harness.onEvent(event('input.speech_started', '', { utteranceId: 'u-nat-barge' }));
      await vi.waitFor(() => expect(mocks.bargeInFade).toHaveBeenCalledWith(8, 15));
      await vi.waitFor(() =>
        expect(mocks.send).toHaveBeenCalledWith(
          'barge_in.local',
          expect.objectContaining({ responseId: 'nat-2', playedDurationMs: 160 }),
        ),
      );
      expect(call.responseId).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs hold and mute bidirectionally with AVSession and fades playback on hold', () => {
    harness.onEvent(event('response.created', 'reply-hold'));
    harness.onAudio(frame('reply-hold'));

    call.setMuted(true);
    expect(call.muted).toBe(true);
    expect(mocks.syncMediaSessionState).toHaveBeenLastCalledWith(true, false);

    call.setHeld(true);
    expect(call.held).toBe(true);
    expect(mocks.bargeInFade).toHaveBeenCalledWith(0, 15);
    expect(mocks.syncMediaSessionState).toHaveBeenLastCalledWith(true, true);

    call.setHeld(false);
    expect(call.held).toBe(false);
    expect(mocks.syncMediaSessionState).toHaveBeenLastCalledWith(true, false);
  });
});

describe('Harmony voice v4 connection lifecycle & zero-polling', () => {
  let call: XopcVoiceCall;
  let issued: number;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    issued = 0;
    mocks.connect.mockReset().mockResolvedValue(undefined);
    mocks.ensurePlaybackReady.mockReset().mockResolvedValue(undefined);
    mocks.stop.mockReset().mockResolvedValue(undefined);
    mocks.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/status')) {
        return JSON.stringify({
          payload: {
            enabled: true,
            capabilities: { natural: { available: true }, assistant: { available: true } },
          },
        });
      }
      if (path.endsWith('/preflight')) return JSON.stringify({ ok: true });
      if (path.startsWith('/api/voice/realtime/sessions?')) {
        return JSON.stringify({ payload: makeV4SessionPayload(++issued) });
      }
      return JSON.stringify({ ok: true });
    });
    call = new XopcVoiceCall();
  });

  it('always negotiates strict v4 sessions with richCards + multimodalInput and performs zero /api/connectors/approvals polling', async () => {
    const bodies: Record<string, unknown>[] = [];
    const requestedPaths: string[] = [];
    mocks.request.mockImplementation(async (path: string, _method: string, body?: string) => {
      requestedPaths.push(path);
      if (path.startsWith('/api/voice/realtime/sessions?') && body) {
        bodies.push(JSON.parse(body));
        return JSON.stringify({ payload: makeV4SessionPayload(++issued) });
      }
      return JSON.stringify({ ok: true });
    });
    try {
      let releasePlayback!: () => void;
      mocks.ensurePlaybackReady.mockImplementationOnce(
        () => new Promise<void>((resolve) => { releasePlayback = resolve; }),
      );
      const starting = call.start({} as never, { conversationId: 'assistant', mode: 'natural', name: 'Ada', background: false });
      await vi.waitFor(() => expect(mocks.ensurePlaybackReady).toHaveBeenCalledOnce());
      expect(mocks.start).toHaveBeenCalledWith(expect.anything(), false, expect.anything(), 'Ada');
      expect(call.phase).toBe('connecting');
      releasePlayback();
      await starting;

      // Advance 30 seconds — zero HTTP polling to /api/connectors/approvals!
      await vi.advanceTimersByTimeAsync(30_000);
      expect(requestedPaths.filter((p) => p.includes('/api/connectors/approvals'))).toEqual([]);

      // In-place transport resume mutes capture during recovering and updates epoch ONCE without creating a new session
      mocks.transportCallbacks.onReconnecting(1);
      expect(call.phase).toBe('recovering');
      expect(call.resumingSession).toBe(true);
      expect(mocks.setMuted).toHaveBeenLastCalledWith(true);

      mocks.transportCallbacks.onEvent(event('session.resumed', '', { connectionEpoch: 5 }));
      mocks.transportCallbacks.onResumed(5, 2);
      expect(call.phase).toBe('connected');
      expect(call.resumingSession).toBe(false);
      expect(mocks.updateEpoch).toHaveBeenCalledTimes(1);
      expect(mocks.updateEpoch).toHaveBeenCalledWith(5);
      expect(mocks.setMuted).toHaveBeenLastCalledWith(false);
      expect(issued).toBe(1);

      await (call as any).pause('background');
      await call.resume();
      expect(bodies).toEqual([
        {
          purpose: 'conversation',
          conversationId: 'assistant',
          language: 'zh',
          supportedProtocolVersions: [4],
          mediaPreferences: ['websocket-pcm'],
          clientCapabilities: {
            hardwareAec: true,
            localBargeInFade: true,
            richCards: true,
            multimodalInput: 'snapshot',
            platform: 'harmonyos',
          },
        },
        {
          purpose: 'conversation',
          conversationId: 'assistant',
          language: 'zh',
          supportedProtocolVersions: [4],
          mediaPreferences: ['websocket-pcm'],
          clientCapabilities: {
            hardwareAec: true,
            localBargeInFade: true,
            richCards: true,
            multimodalInput: 'snapshot',
            platform: 'harmonyos',
          },
        },
      ]);
      await call.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates a fresh session and uses the proxy after a first connection timeout', async () => {
    try {
      mocks.connect.mockRejectedValueOnce(new Error('CONNECT_TIMEOUT'));
      await call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'AI', background: false });
      expect(call.phase).toBe('recovering');
      await vi.advanceTimersByTimeAsync(500);
      expect(call.phase).toBe('connected');
      expect(issued).toBe(2);
      expect(mocks.connect.mock.calls.map((args) => [args[1].ticket, args[2]])).toEqual([
        ['ticket-1', false],
        ['ticket-2', true],
      ]);
      expect(mocks.request).toHaveBeenCalledWith(
        '/api/voice/realtime/sessions/cancel',
        'POST',
        JSON.stringify({ sessionId: 'session-1', ticket: 'ticket-1' }),
      );
      await call.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds repeated initialization failures and ends recovery in paused state', async () => {
    try {
      mocks.connect.mockRejectedValue(new Error('CONNECT_TIMEOUT'));
      await call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'AI', background: false });
      await vi.advanceTimersByTimeAsync(15500);
      expect(issued).toBe(6);
      expect(call.phase).toBe('paused');
      await vi.advanceTimersByTimeAsync(30000);
      expect(issued).toBe(6);
      await call.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('extracts structured backend error.code from XopcHttpError body on session creation failure', async () => {
    try {
      for (const [status, code] of [
        [503, 'VOICE_DISABLED'],
        [503, 'PROVIDER_UNAVAILABLE'],
        [409, 'SESSION_PREPARING'],
        [409, 'SESSION_CONFLICT'],
      ] as const) {
        const instance = new XopcVoiceCall();
        mocks.request.mockRejectedValueOnce(new XopcHttpError(status, JSON.stringify({ ok: false, error: { code } })));
        await instance.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'Ada', background: false });
        expect(instance.phase).toBe('paused');
        expect(instance.error).toBe(code);
        await instance.end();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks active connected duration only while connected and freezes during pause/recovery', async () => {
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      let releaseConnect!: () => void;
      mocks.connect.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseConnect = resolve; }));
      const starting = call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'Ada', background: false });
      await vi.advanceTimersByTimeAsync(4000);
      expect(call.activeDurationMs()).toBe(0);
      releaseConnect();
      await starting;
      expect(call.phase).toBe('connected');
      await vi.advanceTimersByTimeAsync(5000);
      expect(call.activeDurationMs()).toBe(5000);
      await (call as any).pause('background');
      expect(call.phase).toBe('paused');
      await vi.advanceTimersByTimeAsync(10000);
      expect(call.activeDurationMs()).toBe(5000);
      await call.resume();
      expect(call.phase).toBe('connected');
      await vi.advanceTimersByTimeAsync(3000);
      expect(call.activeDurationMs()).toBe(8000);
      await call.end();
      expect(call.activeDurationMs()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for old audio cleanup before manual reconnection', async () => {
    try {
      let finish!: () => void;
      mocks.stop.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
      mocks.connect.mockRejectedValueOnce(new Error('CONNECT_TIMEOUT'));
      const starting = call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'AI', background: false });
      await vi.advanceTimersByTimeAsync(0);
      const resumed = call.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(issued).toBe(1);
      finish();
      await starting;
      await resumed;
      expect(issued).toBe(2);
      expect(call.phase).toBe('connected');
      await vi.advanceTimersByTimeAsync(1000);
      expect(issued).toBe(2);
      await call.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats SESSION_PREPARING and 409 SESSION_CONFLICT as transient retries during recovery', async () => {
    try {
      mocks.connect.mockRejectedValueOnce(new Error('CONNECT_TIMEOUT'));
      let sessionCalls = 0;
      mocks.request.mockImplementation(async (path: string) => {
        if (path.startsWith('/api/voice/realtime/sessions?')) {
          sessionCalls += 1;
          if (sessionCalls === 2) {
            throw new XopcHttpError(409, JSON.stringify({ ok: false, error: { code: 'SESSION_PREPARING' } }));
          }
          if (sessionCalls === 3) {
            throw new XopcHttpError(409, JSON.stringify({ ok: false, error: { code: 'SESSION_CONFLICT' } }));
          }
          return JSON.stringify({ payload: makeV4SessionPayload(++issued) });
        }
        return JSON.stringify({ ok: true });
      });
      await call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'Ada', background: false });
      expect(call.phase).toBe('recovering');
      await vi.advanceTimersByTimeAsync(500);
      expect(call.phase).toBe('recovering');
      expect(call.error).toBe('NETWORK');
      await vi.advanceTimersByTimeAsync(1000);
      expect(call.phase).toBe('recovering');
      expect(call.error).toBe('NETWORK');
      await vi.advanceTimersByTimeAsync(2000);
      expect(call.phase).toBe('connected');
      expect(sessionCalls).toBe(4);
      await call.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('negotiates quic-opus v4-only media, attaches native OHAudio, and handles AVSession + fallback callbacks', async () => {
    try {
      mocks.isVoiceAvailable.mockReturnValue(true);
      mocks.hasActiveRuntime.mockReturnValue(true);
      mocks.activeRuntimeKey.mockReturnValue('rt-p2p');
      mocks.isNativeActive.mockReturnValue(true);
      mocks.currentProfile.mockReturnValue({
        activeRouteId: 'p2p-1',
        routes: [{ id: 'p2p-1', kind: 'p2p', p2pLink: { endpointId: 'cc'.repeat(32), relayUrl: 'https://relay.xopc.ai/' } }],
      });

      const postedBodies: Record<string, unknown>[] = [];
      let capturedCallbacks: any;
      mocks.start.mockImplementationOnce(async (_ctx: unknown, _bg: unknown, callbacks: any) => {
        capturedCallbacks = callbacks;
      });
      mocks.request.mockImplementation(async (path: string, _method: string, body?: string) => {
        if (path.startsWith('/api/voice/realtime/sessions?') && body) {
          postedBodies.push(JSON.parse(body));
          return JSON.stringify({
            payload: makeV4SessionPayload(2, {
              sessionId: 'v4-quic-1',
              ticket: 'ticket-v4',
              media: {
                transport: 'quic-opus',
                codec: 'opus',
                frameDurationMs: 20,
                quicMedia: { alpn: 'xopc/voice/media/4', mediaToken: 'k'.repeat(32) },
              },
            }),
          });
        }
        return JSON.stringify({ ok: true });
      });

      await call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'Ada', background: true });
      expect(call.phase).toBe('connected');
      expect(postedBodies[0]).toMatchObject({
        supportedProtocolVersions: [4],
        mediaPreferences: ['quic-opus', 'websocket-pcm'],
        clientCapabilities: {
          hardwareAec: true,
          localBargeInFade: true,
          richCards: true,
          multimodalInput: 'snapshot',
          platform: 'harmonyos',
        },
      });
      expect(mocks.start).toHaveBeenCalledWith(
        expect.anything(),
        true,
        expect.anything(),
        'Ada',
        expect.objectContaining({
          peerEndpointId: 'cc'.repeat(32),
          sessionId: 'v4-quic-1',
          mediaToken: 'k'.repeat(32),
          connectionEpoch: 2,
          runtimeKey: 'rt-p2p',
        }),
      );

      // AVSession toggleMute -> mute on; pause -> hold on; play -> hold off
      capturedCallbacks.onToggleMute();
      expect(call.muted).toBe(true);
      capturedCallbacks.onMediaPause();
      expect(call.held).toBe(true);
      capturedCallbacks.onMediaPlay();
      expect(call.held).toBe(false);

      // Native fallback notifies control plane to switch to websocket-pcm with clamped reason
      capturedCallbacks.onNativeFallback('OHAUDIO_FAILED');
      expect(mocks.send).toHaveBeenCalledWith('media.transport.fallback', {
        from: 'quic-opus',
        to: 'websocket-pcm',
        reason: 'OHAUDIO_FAILED',
      });

      // Headset hangup ends call
      capturedCallbacks.onHeadsetButton('hangup');
      await vi.waitFor(() => expect(call.phase).toBe('idle'));
    } finally {
      mocks.isVoiceAvailable.mockReturnValue(false);
      mocks.hasActiveRuntime.mockReturnValue(false);
      mocks.activeRuntimeKey.mockReturnValue(undefined);
      mocks.isNativeActive.mockReturnValue(false);
      mocks.currentProfile.mockReturnValue(undefined);
      vi.useRealTimers();
    }
  });

  it('defers media.transport.fallback until after transport.connect resolves, uses websocket-pcm, and clamps reason to 160 chars', async () => {
    try {
      mocks.isVoiceAvailable.mockReturnValue(true);
      mocks.hasActiveRuntime.mockReturnValue(true);
      mocks.activeRuntimeKey.mockReturnValue('rt-p2p');
      mocks.isNativeActive.mockReturnValue(false);
      mocks.currentProfile.mockReturnValue({
        activeRouteId: 'p2p-1',
        routes: [{ id: 'p2p-1', kind: 'p2p', p2pLink: { endpointId: 'cc'.repeat(32), relayUrl: 'https://relay.xopc.ai/' } }],
      });

      let releaseConnect!: () => void;
      mocks.connect.mockImplementationOnce(
        () => new Promise<void>((resolve) => { releaseConnect = resolve; }),
      );
      const longReason = 'OHAUDIO_STARTUP_ERROR_' + 'X'.repeat(240);
      mocks.start.mockImplementationOnce(async (_ctx: unknown, _bg: unknown, callbacks: any) => {
        // Trigger fallback immediately while transport.connect is still pending
        callbacks.onNativeFallback(longReason);
      });
      mocks.request.mockImplementation(async (path: string) => {
        if (path.startsWith('/api/voice/realtime/sessions?')) {
          return JSON.stringify({
            payload: makeV4SessionPayload(3, {
              sessionId: 'v4-quic-fallback',
              ticket: 'ticket-v4-fb',
              media: {
                transport: 'quic-opus',
                codec: 'opus',
                frameDurationMs: 20,
                quicMedia: { alpn: 'xopc/voice/media/4', mediaToken: 'k'.repeat(32) },
              },
            }),
          });
        }
        return JSON.stringify({ ok: true });
      });

      const starting = call.start({} as never, { conversationId: 'chat', mode: 'natural', name: 'Ada', background: false });
      await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());

      // Must NOT send media.transport.fallback before transport.connect resolves
      expect(mocks.send).not.toHaveBeenCalledWith('media.transport.fallback', expect.anything());

      releaseConnect();
      await starting;

      const fallbackCalls = mocks.send.mock.calls.filter(([type]) => type === 'media.transport.fallback');
      expect(fallbackCalls).toHaveLength(1);
      expect(fallbackCalls[0]?.[1]).toEqual({
        from: 'quic-opus',
        to: 'websocket-pcm',
        reason: longReason.slice(0, 160),
      });
      expect((fallbackCalls[0]?.[1] as { reason: string }).reason.length).toBe(160);
      await call.end();
    } finally {
      mocks.isVoiceAvailable.mockReturnValue(false);
      mocks.hasActiveRuntime.mockReturnValue(false);
      mocks.activeRuntimeKey.mockReturnValue(undefined);
      mocks.isNativeActive.mockReturnValue(false);
      mocks.currentProfile.mockReturnValue(undefined);
      vi.useRealTimers();
    }
  });
});
