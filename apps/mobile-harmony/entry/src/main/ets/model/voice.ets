import { XopcClarification, XopcClarificationChoice, XopcClarificationApproval } from './clarification';

export type XopcVoiceFrameKind = 'uplink' | 'downlink' | 'uplinkProbe' | 'downlinkFeedback';
export type XopcVoiceAudioCodec = 'pcm_s16le' | 'opus';
export type XopcVoiceRiskLevel = 'low' | 'medium' | 'high';
export type XopcVoiceApprovalDecision = 'approve' | 'reject';
export type XopcVoiceApprovalSource = 'tap' | 'voice';
export type XopcVoiceArtifactKind = 'card' | 'table' | 'code' | 'file' | 'link' | 'summary';
export type XopcVoiceMediaQualityLevel = 'good' | 'fair' | 'poor';
export type XopcVoiceTranscriptRole = 'user' | 'assistant';

export interface XopcVoiceFormat {
  encoding: string;
  sampleRate: number;
  channels: number;
}

export interface XopcVoiceOpusConfig {
  sampleRate: number;
  channels: number;
  uplinkBitrateBps: number;
  downlinkBitrateBps: number;
  dtx: boolean;
  inbandFec: boolean;
}

export interface XopcVoiceQuicMedia {
  alpn: string;
  mediaToken: string;
  maxDatagramBytes?: number;
}

export interface XopcVoiceMedia {
  transport: string;
  codec: string;
  frameDurationMs: number;
  opus?: XopcVoiceOpusConfig;
  quicMedia?: XopcVoiceQuicMedia;
}

export interface XopcVoiceBargeInConfig {
  enabled: boolean;
  mode: string;
  localFadeMs: number;
}

export interface XopcVoiceClientCapabilities {
  hardwareAec: boolean;
  localBargeInFade?: boolean;
  richCards?: boolean;
  multimodalInput?: string;
  platform?: string;
}

export interface XopcVoiceLimits {
  maxBinaryFrameBytes: number;
  maxSessionMs: number;
  idleTimeoutMs: number;
}

export interface XopcVoiceRoute {
  engine: string;
}

export interface XopcVoiceSession {
  timingMetrics?: string[];
  sessionId: string;
  ticket: string;
  ticketExpiresAt: string;
  resumeToken: string;
  resumeGraceMs: number;
  websocketPath: string;
  protocolVersion: number;
  connectionEpoch: number;
  purpose: string;
  inputMode: string;
  bargeIn: XopcVoiceBargeInConfig;
  inputFormat: XopcVoiceFormat;
  media: XopcVoiceMedia;
  limits: XopcVoiceLimits;
  route: XopcVoiceRoute;
}

export interface XopcVoiceSessionRequest {
  purpose: string;
  conversationId?: string;
  language?: string;
  supportedProtocolVersions: number[];
  mediaPreferences: string[];
  clientCapabilities?: XopcVoiceClientCapabilities;
}

export interface XopcVoicePayload<T> {
  payload: T;
}

export interface XopcVoiceErrorBody {
  code?: string;
}

export interface XopcVoiceErrorEnvelope {
  error?: XopcVoiceErrorBody;
}

export interface XopcVoicePendingApproval {
  requestId: string;
  taskId?: string;
  responseId?: string;
  kind: string;
  title: string;
  summary: string;
  operation: string;
  target?: string;
  impact?: string;
  riskLevel: XopcVoiceRiskLevel;
  allowVoiceConfirm: boolean;
  argumentsPreview?: Record<string, Object>;
  choices?: XopcClarificationChoice[];
  recommendedChoiceId?: string;
  version?: number;
  createdAt?: number;
  expiresAt?: number;
}

export interface XopcVoiceArtifact {
  artifactId: string;
  taskId: string;
  kind: string;
  title: string;
  preview: string;
  content: string;
  mimeType?: string;
  url?: string;
  openUri?: string;
  createdAt: number;
}

export interface XopcVoiceTranscriptEntry {
  id: string;
  role: XopcVoiceTranscriptRole;
  text: string;
  finalized: boolean;
  timestampMs: number;
}

export interface XopcVoiceSentAttachment {
  attachmentId: string;
  mimeType: string;
  kind: 'image' | 'screen';
  caption?: string;
  byteLength: number;
  sentAtMs: number;
}

export interface XopcVoiceMediaQuality {
  rttMs: number;
  jitterMs: number;
  packetLossPct: number;
  plcRatePct: number;
  pathKind: string;
  level: XopcVoiceMediaQualityLevel;
}

export interface XopcVoiceEventPayload {
  connectionEpoch?: number;
  heartbeatIntervalMs?: number;
  resumeGraceMs?: number;
  replayedEventCount?: number;
  activeResponseId?: string;
  route?: XopcVoiceRoute;
  bargeIn?: XopcVoiceBargeInConfig;
  media?: XopcVoiceMedia;
  responseId?: string;
  streamId?: number;
  codec?: string;
  opus?: XopcVoiceOpusConfig;
  taskId?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
  text?: string;
  utteranceId?: string;
  revision?: number;
  delta?: string;
  audio?: boolean;
  finishReason?: string;
  reason?: string;
  code?: string;
  message?: string;
  recoverable?: boolean;
  format?: XopcVoiceFormat;
  requestId?: string;
  kind?: string;
  question?: string;
  title?: string;
  summary?: string;
  operation?: string;
  target?: string;
  impact?: string;
  riskLevel?: XopcVoiceRiskLevel;
  allowVoiceConfirm?: boolean;
  argumentsPreview?: Record<string, Object>;
  choices?: XopcClarificationChoice[];
  choiceDetails?: XopcClarificationChoice[];
  interactionMode?: string;
  recommendedChoiceId?: string;
  approval?: XopcClarificationApproval;
  artifactId?: string;
  preview?: string;
  content?: string;
  mimeType?: string;
  url?: string;
  openUri?: string;
  rttMs?: number;
  jitterMs?: number;
  packetLossPct?: number;
  plcRatePct?: number;
  pathKind?: string;
  level?: XopcVoiceMediaQualityLevel;
  version?: number;
  createdAt?: number;
  expiresAt?: number;
}

export interface XopcVoiceClarification extends XopcClarification {}

export interface XopcVoiceClientPayload {
  connectionEpoch?: number;
  sessionId?: string;
  ticket?: string;
  resumeToken?: string;
  lastServerSeq?: number;
  activeResponseId?: string;
  muted?: boolean;
  responseId?: string;
  playedDurationMs?: number;
  detectedAtMs?: number;
  peakRms?: number;
  from?: string;
  to?: string;
  taskId?: string;
  reason?: string;
  metric?: string;
  durationMs?: number;
  clientCapabilities?: XopcVoiceClientCapabilities;
  requestId?: string;
  decision?: XopcVoiceApprovalDecision;
  source?: XopcVoiceApprovalSource;
  spokenUtteranceId?: string;
  attachmentId?: string;
  mimeType?: string;
  kind?: 'image' | 'screen';
  urlOrBase64Ref?: string;
  caption?: string;
}

export interface XopcVoiceServerEvent {
  protocolVersion: number;
  eventId: string;
  seq: number;
  type: string;
  sentAt: number;
  sessionId: string;
  payload: XopcVoiceEventPayload;
}

export interface XopcVoiceV4Frame {
  kind: XopcVoiceFrameKind;
  codec: XopcVoiceAudioCodec;
  connectionEpoch: number;
  durationMs: number;
  streamId: number;
  seq: number;
  timestampMs: number;
  flags?: number;
  payload: Uint8Array;
}

export interface XopcVoiceAudioFrame {
  connectionEpoch: number;
  streamId: number;
  responseId: string;
  codec: XopcVoiceAudioCodec;
  flags: number;
  seq: number;
  mediaTimestampMs: number;
  durationMs: number;
  audio: Uint8Array;
}

export interface XopcVoiceUplinkFrame {
  connectionEpoch: number;
  streamId: number;
  seq: number;
  timestampMs: number;
  codec?: XopcVoiceAudioCodec;
  flags?: number;
  start?: boolean;
  end?: boolean;
  dtx?: boolean;
  hasFec?: boolean;
  bargeInMarker?: boolean;
  audio: Uint8Array;
}

export interface XopcVoiceCallTarget {
  conversationId: string;
  mode: string;
  background: boolean;
  name: string;
}
