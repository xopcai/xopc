import type { CreateVoiceSessionRequest, VoiceProviderRoute } from '@xopcai/realtime-protocol/voice';

import type { Config } from '../../config/schema.js';
import type { MediaUnderstandingProvider } from '../../media-understanding/types.js';
import type { VoiceConversationContext } from './conversation-context.js';
import type { OmniTranscript } from './omniEngine.js';
import type { OmniRoute } from './omniRoute.js';
import type { VoiceAgentBroker } from './agentBroker.js';
import type { VoiceChatPublication } from './chat-publication.js';

export interface ResolvedStreamingStt {
  plugin: MediaUnderstandingProvider & Required<Pick<MediaUnderstandingProvider, 'openAudioStream' | 'streamingAudio'>>;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  language?: string;
  prompt?: string;
  route: VoiceProviderRoute;
}

export interface VoiceTicketClaim {
  sessionId: string;
  connectionEpoch: number;
  principalId: string;
  request: CreateVoiceSessionRequest;
  inputMode: 'server_vad';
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
}
