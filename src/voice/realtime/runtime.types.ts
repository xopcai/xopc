import type {
  CreateVoiceSessionRequestV4,
  NegotiatedMediaV4,
  VoiceBargeInConfig,
  VoiceClientCapabilities,
  VoiceMediaTransport,
  VoiceProviderRoute,
} from '@xopcai/realtime-protocol/voice';

import type { Config } from '../../config/schema.js';
import type { MediaUnderstandingProvider } from '../../media-understanding/types.js';
import type { VoiceConversationContext } from './conversation-context.js';
import type { OmniTranscript } from './omniEngine.js';
import type { OmniRoute } from './omniRoute.js';
import type { VoiceAgentBroker } from './agentBroker.js';
import type { VoiceChatPublication } from './chat-publication.js';
import type { VoiceFastPathService } from './fast-path-tools.js';
import type { SemanticTurnEvaluator } from './semanticTurnDetector.js';

export interface ResolvedStreamingStt {
  plugin: MediaUnderstandingProvider & Required<Pick<MediaUnderstandingProvider, 'openAudioStream' | 'streamingAudio'>>;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  language?: string;
  prompt?: string;
  speechNoiseThreshold?: number;
  route: VoiceProviderRoute;
}

export interface VoiceTicketClaim {
  sessionId: string;
  protocolVersion: 4;
  connectionEpoch: number;
  resumeToken: string;
  resumeGraceMs: number;
  negotiatedTransport: VoiceMediaTransport;
  negotiatedMediaV4: NegotiatedMediaV4;
  mediaToken?: string;
  bargeInConfig: VoiceBargeInConfig;
  clientCapabilities?: VoiceClientCapabilities;
  principalId: string;
  request: CreateVoiceSessionRequestV4;
  inputMode: 'server_vad' | 'hybrid_eou';
  idleTimeoutMs: number;
  maxSessionMs: number;
  silenceDurationMs: number;
  stt?: ResolvedStreamingStt;
  omni?: OmniRoute;
  conversationSessionId?: string;
  config: Config;
  createdAt: number;
  expiresAt: number;
}

export interface VoiceApprovalResolutionInput {
  requestId: string;
  decision: 'approve' | 'reject';
  source: 'tap' | 'voice';
  principalId: string;
  conversationId?: string;
  spokenUtteranceId?: string;
}

export interface VoiceApprovalResolutionResult {
  ok: boolean;
  status: 'approved' | 'rejected' | 'expired' | 'error';
  message?: string;
}

export interface VoiceDaemonSignalPayload {
  kind: 'offer' | 'answer' | 'candidate';
  sdp?: string;
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export interface VoiceDaemonMediaStats {
  rttMs: number;
  jitterMs: number;
  packetLossPct: number;
  plcRatePct: number;
  level: 'good' | 'fair' | 'poor';
}

export interface VoiceMediaDaemonBridge {
  isAvailable(): boolean;
  openSession(input: {
    sessionId: string;
    mediaToken: string;
    mode: 'quic_opus' | 'webrtc_opus';
    ipcSocketPath?: string;
    connectionEpoch: number;
    opusConfig?: {
      sampleRate: number;
      channels: number;
      uplinkBitrateBps: number;
      downlinkBitrateBps: number;
      dtx: boolean;
      inbandFec: boolean;
    };
  }): Promise<boolean>;
  updateEpoch(sessionId: string, connectionEpoch: number): Promise<boolean>;
  sendWebRtcSignal(sessionId: string, signal: VoiceDaemonSignalPayload): Promise<VoiceDaemonSignalPayload | null>;
  closeSession(sessionId: string): Promise<boolean>;
  getStats(sessionId: string): Promise<VoiceDaemonMediaStats | null>;
}

export interface VoiceRealtimeRuntimeOptions {
  publishConversationContent?: (conversationId: string, expectedTranscriptId: string, publication: VoiceChatPublication) => Promise<void>;
  /** Confirmed non-echo speech invalidates background reply drafts before turn commit. */
  onConversationInput?: (conversationId: string) => void;
  isPrincipalActive?: (principalId: string) => boolean;
  recordOmniTranscript?: (conversationId: string, callId: string, entry: OmniTranscript, expectedTranscriptId: string) => Promise<void>;
  getConversationContext?: (
    conversationId: string,
    expectedTranscriptId: string,
    baseInstructions: string,
    actions?: boolean,
    excludeVoiceResultTurnIds?: ReadonlySet<string>,
  ) => Promise<VoiceConversationContext>;
  getSessionIdentity?: (conversationId: string) => Promise<string | undefined>;
  getConfig: () => Config;
  sessionExists: (conversationId: string) => Promise<boolean>;
  sessionBusy: (conversationId: string) => boolean;
  agentBroker: VoiceAgentBroker;
  /** Optional low-latency in-process fast path for read-only lookups and safe local capture. */
  fastPath?: VoiceFastPathService;
  /** Optional Rust `ort` daemon semantic EOU evaluator (120ms budget, heuristic fallback). */
  semanticTurnEvaluator?: SemanticTurnEvaluator;
  /** Optional `xopc-link-daemon` Rust media bridge for `quic-opus` and `str0m` `webrtc-opus`. */
  voiceMediaDaemon?: VoiceMediaDaemonBridge;
  /** Optional zero-polling approval/clarification resolver wired from Gateway. */
  resolveApproval?: (input: VoiceApprovalResolutionInput) => Promise<VoiceApprovalResolutionResult> | VoiceApprovalResolutionResult;
}
