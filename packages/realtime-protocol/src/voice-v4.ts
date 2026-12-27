import { z } from 'zod';

import {
  VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
  VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
  VOICE_TIMING_METRICS,
  higgsVoiceSchema,
  voicePcmFormatSchema,
  voicePurposeSchema,
  voiceRouteSchema,
} from './voice-common.js';
import type { VoiceV4AudioFrame } from './voice-frame-v4.js';

export const VOICE_REALTIME_PROTOCOL_V4 = 4 as const;
export const VOICE_REALTIME_V4_WS_PATH = '/api/voice/realtime/v4/ws' as const;
export const VOICE_REALTIME_V4_PROXY_WS_PATH = '/api/realtime/v1/ws?transport=voice-v4' as const;
export const VOICE_DEFAULT_RESUME_GRACE_MS = 30_000 as const;
export const VOICE_QUIC_MEDIA_ALPN = 'xopc/voice/media/4' as const;

const idSchema = z.uuid();
const timestampSchema = z.number().int().nonnegative();

export const VOICE_V4_MEDIA_TRANSPORTS = [
  'quic-opus',
  'webrtc-opus',
  'websocket-opus',
  'websocket-pcm',
] as const;

export const voiceMediaTransportSchema = z.enum(VOICE_V4_MEDIA_TRANSPORTS);
export type VoiceMediaTransport = z.infer<typeof voiceMediaTransportSchema>;

export const voiceAudioCodecSchema = z.enum(['opus', 'pcm_s16le']);
export type VoiceAudioCodec = z.infer<typeof voiceAudioCodecSchema>;

export const voiceLanguageV4Schema = z.enum(['auto', 'zh', 'en']);
export type VoiceLanguageV4 = z.infer<typeof voiceLanguageV4Schema>;

export const voiceInputModeV4Schema = z.enum(['server_vad', 'hybrid_eou']);
export type VoiceInputModeV4 = z.infer<typeof voiceInputModeV4Schema>;

export const voiceBargeInModeSchema = z.enum(['acoustic_instant', 'transcript_guarded']);
export type VoiceBargeInMode = z.infer<typeof voiceBargeInModeSchema>;

export const voiceBargeInConfigSchema = z.strictObject({
  enabled: z.boolean(),
  mode: voiceBargeInModeSchema,
  localFadeMs: z.number().int().min(0).max(100),
});
export type VoiceBargeInConfig = z.infer<typeof voiceBargeInConfigSchema>;

export const voiceClientCapabilitiesSchema = z.strictObject({
  hardwareAec: z.boolean(),
  localBargeInFade: z.boolean().default(true),
  richCards: z.boolean().default(true),
  multimodalInput: z.enum(['none', 'snapshot', 'live_video']).default('none'),
  platform: z.enum(['web', 'electron', 'ios', 'android', 'harmonyos']).optional(),
});
export type VoiceClientCapabilities = z.infer<typeof voiceClientCapabilitiesSchema>;

export const voiceOpusConfigSchema = z.strictObject({
  sampleRate: z.union([z.literal(16_000), z.literal(24_000), z.literal(48_000)]),
  channels: z.literal(1),
  uplinkBitrateBps: z.number().int().min(12_000).max(64_000),
  downlinkBitrateBps: z.number().int().min(16_000).max(64_000),
  dtx: z.boolean(),
  inbandFec: z.boolean(),
});
export type VoiceOpusConfig = z.infer<typeof voiceOpusConfigSchema>;

export const voiceQuicMediaContractSchema = z.strictObject({
  alpn: z.literal(VOICE_QUIC_MEDIA_ALPN),
  mediaToken: z.string().min(32).max(256),
  maxDatagramBytes: z.number().int().min(512).max(1_200),
});
export type VoiceQuicMediaContract = z.infer<typeof voiceQuicMediaContractSchema>;

export const voiceWebRtcContractSchema = z.strictObject({
  iceServers: z.array(z.strictObject({
    urls: z.array(z.string().min(1).max(256)).min(1),
    username: z.string().max(256).optional(),
    credential: z.string().max(256).optional(),
  })).max(8),
  offerRequired: z.boolean(),
});
export type VoiceWebRtcContract = z.infer<typeof voiceWebRtcContractSchema>;

export const negotiatedMediaV4Schema = z.strictObject({
  transport: voiceMediaTransportSchema,
  codec: voiceAudioCodecSchema,
  frameDurationMs: z.literal(20),
  opus: voiceOpusConfigSchema.optional(),
  quicMedia: voiceQuicMediaContractSchema.optional(),
  webrtc: voiceWebRtcContractSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.codec === 'opus' && !value.opus) {
    ctx.addIssue({ code: 'custom', path: ['opus'], message: 'Opus config is required for opus codec' });
  }
  if (value.transport === 'quic-opus' && !value.quicMedia) {
    ctx.addIssue({ code: 'custom', path: ['quicMedia'], message: 'quicMedia contract is required for quic-opus' });
  }
  if (value.transport === 'webrtc-opus' && !value.webrtc) {
    ctx.addIssue({ code: 'custom', path: ['webrtc'], message: 'webrtc contract is required for webrtc-opus' });
  }
});
export type NegotiatedMediaV4 = z.infer<typeof negotiatedMediaV4Schema>;

const createVoiceSessionRequestV4BaseSchema = z.strictObject({
  purpose: voicePurposeSchema,
  naturalBackend: z.literal('higgs').optional(),
  testHiggsVoice: higgsVoiceSchema.optional(),
  conversationId: z.string().min(1).max(512).optional(),
  language: voiceLanguageV4Schema.optional(),
  supportedProtocolVersions: z.tuple([z.literal(VOICE_REALTIME_PROTOCOL_V4)]),
  mediaPreferences: z.array(voiceMediaTransportSchema).min(1).max(4),
  clientCapabilities: voiceClientCapabilitiesSchema.optional(),
});

export const createVoicePreflightRequestV4Schema = createVoiceSessionRequestV4BaseSchema.superRefine((value, context) => {
  if (value.naturalBackend && value.purpose !== 'conversation') {
    context.addIssue({ code: 'custom', path: ['naturalBackend'], message: 'naturalBackend requires conversation purpose' });
  }
  if (value.testHiggsVoice && (value.purpose !== 'conversation' || value.conversationId || value.naturalBackend)) {
    context.addIssue({ code: 'custom', path: ['testHiggsVoice'], message: 'A Higgs test call requires a standalone natural voice session' });
  }
});
export type CreateVoicePreflightRequestV4 = z.infer<typeof createVoicePreflightRequestV4Schema>;

export const createVoiceSessionRequestV4Schema = createVoiceSessionRequestV4BaseSchema.superRefine((value, context) => {
  if (value.purpose === 'conversation' && !value.conversationId && !value.testHiggsVoice) {
    context.addIssue({ code: 'custom', path: ['conversationId'], message: 'conversationId is required for conversation' });
  }
  if (value.naturalBackend && value.purpose !== 'conversation') {
    context.addIssue({ code: 'custom', path: ['naturalBackend'], message: 'naturalBackend requires conversation purpose' });
  }
  if (value.testHiggsVoice && (value.purpose !== 'conversation' || value.conversationId || value.naturalBackend)) {
    context.addIssue({ code: 'custom', path: ['testHiggsVoice'], message: 'A Higgs test call requires a standalone natural voice session' });
  }
});
export type CreateVoiceSessionRequestV4 = z.infer<typeof createVoiceSessionRequestV4Schema>;

export const createVoiceSessionResponseV4Schema = z.strictObject({
  timingMetrics: z.array(z.enum(VOICE_TIMING_METRICS)).optional(),
  sessionId: idSchema,
  ticket: z.string().min(32).max(512),
  ticketExpiresAt: z.iso.datetime(),
  resumeToken: z.string().min(32).max(512),
  resumeGraceMs: z.number().int().min(5_000).max(60_000),
  websocketPath: z.literal(VOICE_REALTIME_V4_WS_PATH),
  protocolVersion: z.literal(VOICE_REALTIME_PROTOCOL_V4),
  connectionEpoch: z.number().int().min(1).max(0xffff),
  purpose: voicePurposeSchema,
  inputMode: voiceInputModeV4Schema,
  bargeIn: voiceBargeInConfigSchema,
  inputFormat: voicePcmFormatSchema,
  media: negotiatedMediaV4Schema,
  limits: z.strictObject({
    maxBinaryFrameBytes: z.literal(VOICE_REALTIME_MAX_BINARY_FRAME_BYTES),
    maxSessionMs: z.number().int().positive(),
    idleTimeoutMs: z.number().int().positive(),
  }),
  route: voiceRouteSchema,
});
export type CreateVoiceSessionResponseV4 = z.infer<typeof createVoiceSessionResponseV4Schema>;

const webRtcSignalPayloadSchema = z.strictObject({
  kind: z.enum(['offer', 'answer', 'candidate']),
  sdp: z.string().max(64 * 1024).optional(),
  candidate: z.string().max(4 * 1024).optional(),
  sdpMid: z.string().max(128).nullable().optional(),
  sdpMLineIndex: z.number().int().nonnegative().nullable().optional(),
});

export const VOICE_V4_METRIC_NAMES = [
  'speech_end_to_audio_received',
  'speech_end_to_audio_scheduled',
  'speech_end_to_audio_buffered',
  'local_stop',
  'barge_in_fade_ms',
  'reconnect_resume_ms',
  'jitter_ms',
  'underrun_count',
  'plc_rate_pct',
] as const;

const metricSampleSchema = z.strictObject({
  name: z.enum(VOICE_V4_METRIC_NAMES),
  valueMs: z.number().finite().min(0).max(600_000).optional(),
  count: z.number().int().min(0).max(1_000_000).optional(),
  responseId: z.string().min(1).max(160).optional(),
  pathKind: z.enum(['direct_lan', 'direct_ipv6', 'direct_ipv4', 'relay', 'websocket', 'unknown']).optional(),
});

const clientEnvelopeV4 = <TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) => z.strictObject({
  protocolVersion: z.literal(VOICE_REALTIME_PROTOCOL_V4),
  messageId: idSchema,
  type: z.literal(type),
  sentAt: timestampSchema,
  payload,
});

export const voiceClientMessageV4Schema = z.discriminatedUnion('type', [
  clientEnvelopeV4('session.start', z.strictObject({
    sessionId: idSchema,
    ticket: z.string().min(32).max(512),
    clientCapabilities: voiceClientCapabilitiesSchema.optional(),
  })),
  clientEnvelopeV4('session.resume', z.strictObject({
    sessionId: idSchema,
    resumeToken: z.string().min(32).max(512),
    lastServerSeq: z.number().int().nonnegative(),
    activeResponseId: z.string().min(1).max(160).optional(),
    playedDurationMs: z.number().int().nonnegative().max(3_600_000).optional(),
    clientCapabilities: voiceClientCapabilitiesSchema.optional(),
  })),
  clientEnvelopeV4('media.webrtc.signal', webRtcSignalPayloadSchema),
  clientEnvelopeV4('media.transport.fallback', z.strictObject({
    from: voiceMediaTransportSchema,
    to: z.enum(['websocket-opus', 'websocket-pcm']),
    reason: z.string().min(1).max(160),
  })),
  clientEnvelopeV4('barge_in.local', z.strictObject({
    responseId: z.string().min(1).max(160),
    playedDurationMs: z.number().int().nonnegative().max(3_600_000),
    detectedAtMs: timestampSchema,
    peakRms: z.number().finite().min(0).max(1).optional(),
  })),
  clientEnvelopeV4('approval.decision', z.strictObject({
    requestId: z.string().min(1).max(160),
    decision: z.enum(['approve', 'reject']),
    source: z.enum(['tap', 'voice']),
    spokenUtteranceId: z.string().min(1).max(160).optional(),
  })),
  clientEnvelopeV4('input.multimodal_attachment', z.strictObject({
    attachmentId: z.string().min(1).max(160),
    mimeType: z.string().min(3).max(120),
    kind: z.enum(['image', 'screen']),
    urlOrBase64Ref: z.string().min(1).max(128 * 1024),
    caption: z.string().max(2_000).optional(),
  })),
  clientEnvelopeV4('session.metrics_batch', z.strictObject({
    samples: z.array(metricSampleSchema).min(1).max(64),
  })),
  clientEnvelopeV4('session.metric', z.strictObject({
    responseId: z.string().min(1).max(160),
    metric: z.enum(VOICE_TIMING_METRICS),
    durationMs: z.number().finite().min(0).max(600_000),
  })),
  clientEnvelopeV4('input.mute', z.strictObject({ muted: z.boolean() })),
  clientEnvelopeV4('input.commit', z.strictObject({})),
  clientEnvelopeV4('response.stop_playback', z.strictObject({ responseId: z.string().min(1).max(160) })),
  clientEnvelopeV4('task.cancel', z.strictObject({ taskId: z.string().min(1).max(160) })),
  clientEnvelopeV4('response.audio.played', z.strictObject({
    responseId: z.string().min(1).max(160),
    playedDurationMs: z.number().int().nonnegative().max(3_600_000),
  })),
  clientEnvelopeV4('session.stop', z.strictObject({
    reason: z.enum(['user_finished', 'surface_closed', 'replaced']),
  })),
  clientEnvelopeV4('session.ping', z.strictObject({})),
]);
export type VoiceClientMessageV4 = z.infer<typeof voiceClientMessageV4Schema>;

const transcriptPayloadV4Schema = z.strictObject({
  utteranceId: z.string().min(1).max(160),
  revision: z.number().int().positive(),
  text: z.string().max(32 * 1024),
  language: z.enum(['zh', 'en']).optional(),
});

const clarificationQuestionIdV4Schema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const clarificationQuestionChoiceV4Schema = z.strictObject({
  id: clarificationQuestionIdV4Schema,
  label: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
});
const clarificationQuestionCommonV4 = {
  id: clarificationQuestionIdV4Schema,
  header: z.string().trim().min(1).max(24),
  question: z.string().trim().min(1).max(1_000),
};
const clarificationQuestionV4Schema = z.discriminatedUnion('type', [
  z.strictObject({ ...clarificationQuestionCommonV4, type: z.literal('text') }),
  z.strictObject({
    ...clarificationQuestionCommonV4,
    type: z.literal('single_choice'),
    choices: z.array(clarificationQuestionChoiceV4Schema).min(2).max(10),
    recommendedChoiceId: clarificationQuestionIdV4Schema.optional(),
  }),
  z.strictObject({
    ...clarificationQuestionCommonV4,
    type: z.literal('multi_choice'),
    choices: z.array(clarificationQuestionChoiceV4Schema).min(2).max(10),
    recommendedChoiceIds: z.array(clarificationQuestionIdV4Schema).min(1).max(10).optional(),
  }),
]);
const clarificationApprovalCommandV4Schema = z.strictObject({
  text: z.string().min(1).max(8_000),
  workingDirectory: z.string().max(2_000).optional(),
  removalTargets: z.array(z.string().min(1).max(500)).max(5).optional(),
  mayAccessNetwork: z.boolean().optional(),
  outsideWorkspace: z.boolean().optional(),
  truncated: z.boolean().optional(),
  actionKind: z.enum(['read', 'write', 'delete', 'network', 'exec']).optional(),
  shell: z.string().min(1).max(64).optional(),
  summary: z.string().min(1).max(500).optional(),
  accessedPaths: z.array(z.string().min(1).max(500)).max(8).optional(),
});

const serverEnvelopeV4 = <TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) => z.strictObject({
  protocolVersion: z.literal(VOICE_REALTIME_PROTOCOL_V4),
  eventId: idSchema,
  seq: z.number().int().positive(),
  type: z.literal(type),
  sentAt: timestampSchema,
  sessionId: idSchema,
  payload,
});

export const voiceServerEventV4Schema = z.discriminatedUnion('type', [
  serverEnvelopeV4('session.ready', z.strictObject({
    purpose: voicePurposeSchema,
    connectionEpoch: z.number().int().min(1).max(0xffff),
    resumeGraceMs: z.number().int().min(5_000).max(60_000),
    inputMode: voiceInputModeV4Schema,
    bargeIn: voiceBargeInConfigSchema,
    inputFormat: voicePcmFormatSchema,
    media: negotiatedMediaV4Schema,
    route: voiceRouteSchema,
    heartbeatIntervalMs: z.literal(VOICE_REALTIME_HEARTBEAT_INTERVAL_MS),
  })),
  serverEnvelopeV4('session.resumed', z.strictObject({
    connectionEpoch: z.number().int().min(1).max(0xffff),
    replayedEventCount: z.number().int().nonnegative(),
    activeResponseId: z.string().min(1).max(160).optional(),
    bargeIn: voiceBargeInConfigSchema,
    media: negotiatedMediaV4Schema,
  })),
  serverEnvelopeV4('session.context_updated', z.strictObject({
    reason: z.enum(['memory', 'persona', 'shared_chat']),
    revision: z.number().int().positive(),
  })),
  serverEnvelopeV4('media.webrtc.signal', webRtcSignalPayloadSchema),
  serverEnvelopeV4('media.quality', z.strictObject({
    rttMs: z.number().finite().min(0).max(60_000),
    jitterMs: z.number().finite().min(0).max(10_000),
    packetLossPct: z.number().finite().min(0).max(100),
    plcRatePct: z.number().finite().min(0).max(100),
    pathKind: z.enum(['direct_lan', 'direct_ipv6', 'direct_ipv4', 'relay', 'websocket', 'unknown']),
    level: z.enum(['good', 'fair', 'poor']),
  })),
  serverEnvelopeV4('approval.requested', z.strictObject({
    requestId: z.string().min(1).max(160),
    taskId: z.string().min(1).max(160).optional(),
    responseId: z.string().min(1).max(160).optional(),
    kind: z.enum(['approval', 'input']),
    title: z.string().min(1).max(300),
    summary: z.string().min(1).max(8_000),
    operation: z.string().min(1).max(200),
    target: z.string().max(1_000).optional(),
    impact: z.string().max(1_000).optional(),
    riskLevel: z.enum(['low', 'medium', 'high']),
    allowVoiceConfirm: z.boolean(),
    choices: z.array(z.strictObject({
      id: z.string().min(1).max(120),
      label: z.string().min(1).max(300),
      description: z.string().max(600).optional(),
    })).optional(),
    recommendedChoiceId: z.string().max(120).optional(),
    version: z.number().int().positive().default(1),
    createdAt: timestampSchema,
    expiresAt: timestampSchema.optional(),
  })),
  serverEnvelopeV4('approval.resolved', z.strictObject({
    requestId: z.string().min(1).max(160),
    status: z.enum(['approved', 'rejected', 'expired']),
  })),
  serverEnvelopeV4('agent.artifact', z.strictObject({
    taskId: z.string().min(1).max(160),
    artifactId: z.string().min(1).max(160),
    kind: z.enum(['card', 'table', 'code', 'file', 'link', 'summary']),
    title: z.string().min(1).max(300),
    preview: z.string().max(8_000),
    openUri: z.string().max(1_024).optional(),
  })),
  serverEnvelopeV4('input.speech_started', z.strictObject({ utteranceId: z.string().min(1).max(160) })),
  serverEnvelopeV4('input.speech_stopped', z.strictObject({ utteranceId: z.string().min(1).max(160) })),
  serverEnvelopeV4('input.transcript.delta', transcriptPayloadV4Schema),
  serverEnvelopeV4('input.transcript.final', transcriptPayloadV4Schema),
  serverEnvelopeV4('turn.decision', z.strictObject({
    turnId: z.string().min(1).max(160),
    disposition: z.enum(['complete', 'incomplete', 'backchannel', 'wait']),
    confidence: z.number().min(0).max(1),
    source: z.enum(['provider', 'semantic', 'heuristic']),
    committed: z.boolean(),
    latencyMs: z.number().finite().min(0).max(10_000).optional(),
  })),
  serverEnvelopeV4('turn.committed', z.strictObject({ turnId: z.string().min(1).max(160) })),
  serverEnvelopeV4('response.created', z.strictObject({
    responseId: z.string().min(1).max(160),
    streamId: z.number().int().min(1).max(0xffffffff).optional(),
  })),
  serverEnvelopeV4('task.created', z.strictObject({ responseId: z.string().min(1).max(160), taskId: z.string().min(1).max(160) })),
  serverEnvelopeV4('task.activity', z.strictObject({
    taskId: z.string().min(1).max(160),
    toolCallId: z.string().min(1).max(160),
    toolName: z.string().min(1).max(256),
    status: z.enum(['running', 'completed', 'failed']),
  })),
  serverEnvelopeV4('task.done', z.strictObject({
    taskId: z.string().min(1).max(160),
    status: z.enum(['completed', 'failed', 'cancelled', 'suspended']),
  })),
  serverEnvelopeV4('response.clarification', z.strictObject({
    schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
    questions: z.array(clarificationQuestionV4Schema).min(1).max(3).optional(),
    interactionMode: z.enum(['quick', 'compose']).optional(),
    choiceDetails: z.array(z.strictObject({ id: z.string(), label: z.string(), description: z.string().optional() })).optional(),
    recommendedChoiceId: z.string().optional(),
    approval: z.strictObject({
      operation: z.string().min(1).max(1_000),
      target: z.string().max(2_000).optional(),
      impact: z.string().max(4_000).optional(),
      argumentsPreview: z.record(z.string(), z.unknown()).optional(),
      command: clarificationApprovalCommandV4Schema.optional(),
      riskTier: z.enum(['tier2', 'tier3']).optional(),
      rationale: z.string().max(1_000).optional(),
      allowedDecisions: z.array(z.enum(['approve', 'approve_session', 'deny'])).min(1).max(3).optional(),
      rememberScope: z.strictObject({
        signature: z.string().min(1).max(256),
        label: z.string().min(1).max(200),
      }).optional(),
    }).optional(),
    responseId: z.string().min(1).max(160),
    requestId: z.string().min(1).max(160),
    kind: z.enum(['input', 'approval']),
    question: z.string().min(1).max(8_000),
    version: z.number().int().positive(),
    createdAt: z.number().nonnegative(),
    expiresAt: z.number().nonnegative().optional(),
  })),
  serverEnvelopeV4('response.text.delta', z.strictObject({
    responseId: z.string().min(1).max(160),
    delta: z.string().max(32 * 1024),
  })),
  serverEnvelopeV4('response.text.done', z.strictObject({
    responseId: z.string().min(1).max(160),
  })),
  serverEnvelopeV4('response.audio.started', z.strictObject({
    responseId: z.string().min(1).max(160),
    streamId: z.number().int().min(1).max(0xffffffff).optional(),
    format: voicePcmFormatSchema,
    codec: voiceAudioCodecSchema.optional(),
    opus: voiceOpusConfigSchema.optional(),
  })),
  serverEnvelopeV4('response.audio.done', z.strictObject({ responseId: z.string().min(1).max(160) })),
  serverEnvelopeV4('response.done', z.strictObject({
    responseId: z.string().min(1).max(160),
    finishReason: z.enum(['completed', 'text_only', 'audio_partial']),
    audio: z.boolean(),
  })),
  serverEnvelopeV4('response.cancelled', z.strictObject({
    responseId: z.string().min(1).max(160),
    reason: z.enum(['barge_in', 'client_cancelled', 'session_closed']),
  })),
  serverEnvelopeV4('session.pong', z.strictObject({})),
  serverEnvelopeV4('session.error', z.strictObject({
    code: z.string().min(1).max(80),
    message: z.string().min(1).max(500),
    recoverable: z.boolean(),
  })),
  serverEnvelopeV4('session.closed', z.strictObject({ reason: z.string().min(1).max(160) })),
]);
export type VoiceServerEventV4 = z.infer<typeof voiceServerEventV4Schema>;

export function parseVoiceClientMessageV4(value: unknown): VoiceClientMessageV4 {
  return voiceClientMessageV4Schema.parse(value);
}

export function parseVoiceServerEventV4(value: unknown): VoiceServerEventV4 {
  return voiceServerEventV4Schema.parse(value);
}

export function isVoiceV4ControlEnvelope(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === 'object' &&
    (value as { protocolVersion?: unknown }).protocolVersion === VOICE_REALTIME_PROTOCOL_V4,
  );
}

/**
 * Shared v4 receive state supporting session.resume (re-anchored connectionEpoch
 * and event replay) as well as compact XOP4 streamId -> responseId mapping.
 */
export class VoiceReceiveStateV4 {
  private eventSeq = 0;
  private audioSeq = 0;
  private ready = false;
  private resuming = false;
  private closed = false;
  private connectionEpoch: number;
  private readonly cancelled = new Set<string>();
  private readonly streamToResponse = new Map<number, string>();

  constructor(private readonly session: CreateVoiceSessionResponseV4) {
    this.connectionEpoch = session.connectionEpoch;
  }

  get lastEventSeq(): number {
    return this.eventSeq;
  }

  get currentEpoch(): number {
    return this.connectionEpoch;
  }

  /**
   * Marks the receive state as resuming so replayed events after >128-event
   * eviction can advance monotonically until `session.resumed` re-anchors strict `+1` order.
   */
  beginResume(): void {
    if (!this.closed) {
      this.resuming = true;
    }
  }

  resolveResponseId(streamId: number): string | undefined {
    return this.streamToResponse.get(streamId);
  }

  event(event: VoiceServerEventV4): void {
    if (this.closed) throw new Error('Voice session closed');
    if (event.sessionId !== this.session.sessionId) throw new Error('Voice session mismatch');
    if (event.seq <= this.eventSeq) throw new Error('Invalid voice event sequence');
    if (!this.resuming && event.type !== 'session.resumed' && event.seq !== this.eventSeq + 1) {
      throw new Error('Invalid voice event sequence');
    }
    this.eventSeq = event.seq;

    if (event.type === 'session.ready') {
      if (
        this.ready ||
        event.payload.connectionEpoch !== this.connectionEpoch ||
        event.payload.purpose !== this.session.purpose ||
        event.payload.inputFormat.sampleRate !== this.session.inputFormat.sampleRate ||
        event.payload.route.engine !== this.session.route.engine
      ) {
        throw new Error('Voice session mismatch');
      }
      this.ready = true;
    } else if (event.type === 'session.resumed') {
      if (event.payload.connectionEpoch === this.connectionEpoch) {
        throw new Error('Voice resume epoch must advance');
      }
      this.connectionEpoch = event.payload.connectionEpoch;
      this.audioSeq = 0;
      this.resuming = false;
      this.ready = true;
    } else if (event.type === 'response.created' && event.payload.streamId !== undefined) {
      this.registerStream(event.payload.streamId, event.payload.responseId);
    } else if (event.type === 'response.audio.started' && event.payload.streamId !== undefined) {
      this.registerStream(event.payload.streamId, event.payload.responseId);
    } else if (event.type === 'response.cancelled') {
      this.cancel(event.payload.responseId);
    } else if (event.type === 'session.closed') {
      this.ready = false;
      this.closed = true;
    }
  }

  /**
   * Validates an XOP4 downlink frame. For reliable transports (WebSocket), enforces
   * strict sequence continuity; for datagram transports, drops duplicates/reordered stale frames.
   */
  audioV4(frame: VoiceV4AudioFrame, orderedTransport = true): { accepted: boolean; responseId?: string } {
    if (!this.ready || frame.kind !== 'downlink' || frame.connectionEpoch !== this.connectionEpoch) {
      throw new Error('Invalid voice audio frame epoch');
    }
    if (orderedTransport) {
      if (frame.seq !== this.audioSeq + 1) throw new Error('Invalid voice audio sequence');
      this.audioSeq = frame.seq;
    } else {
      if (frame.seq <= this.audioSeq) return { accepted: false };
      this.audioSeq = frame.seq;
    }
    const responseId = this.streamToResponse.get(frame.streamId);
    if (!responseId || this.cancelled.has(responseId)) return { accepted: false, responseId };
    return { accepted: true, responseId };
  }

  cancel(responseId: string): void {
    if (this.cancelled.has(responseId)) return;
    if (this.cancelled.size >= 10_000) throw new Error('Voice response limit exceeded');
    this.cancelled.add(responseId);
  }

  private registerStream(streamId: number, responseId: string): void {
    if (this.streamToResponse.size >= 1_024) {
      const oldest = this.streamToResponse.keys().next().value;
      if (oldest !== undefined) this.streamToResponse.delete(oldest);
    }
    this.streamToResponse.set(streamId, responseId);
  }
}
