export type XopcPersonalCallMode = 'auto' | 'natural' | 'assistant';
export interface XopcPersonalVoiceCallPreferences { openingGreetingEnabled: boolean; enginePreference?: XopcPersonalCallMode; }
export interface XopcPersonalVoiceCallPatch { openingGreetingEnabled?: boolean; enginePreference?: XopcPersonalCallMode; }

export interface XopcPersonalAgentRecord {
  messageReactionsEnabled?: boolean;
  messageReactionsAvailable?: boolean;
  voiceCallPreferences?: XopcPersonalVoiceCallPreferences;
  agentId: string;
  conversationId: string;
  state: 'provisioning' | 'ready' | 'error';
  displayName: string;
  appearance: string;
  errorMessage: string | null;
  revision?: number;
  userCallName?: string | null;
  voicePreference?: XopcPersonalVoicePreference | null;
}

export interface XopcPersonalAgentResponse {
  ok: boolean;
  payload: XopcPersonalAgentRecord | null;
  error?: string;
}

export interface XopcPersonalReadTarget extends XopcPersonalReadRequest {
  conversationId: string;
}

export interface XopcPersonalUnreadSnapshot extends XopcPersonalReadTarget {
  unreadCount: number;
}

export interface XopcConversationUnreadItem extends XopcPersonalUnreadSnapshot {
  hasActiveRun: boolean;
}

export interface XopcConversationUnreadBucket {
  totalUnreadCount: number;
  unreadConversationCount: number;
  activeRunCount: number;
  byConversation: XopcConversationUnreadItem[];
}

export interface XopcConversationUnreadSummary {
  ada: XopcConversationUnreadItem | null;
  conversations: XopcConversationUnreadBucket;
}

export interface XopcConversationUnreadSummaryResponse {
  ok: boolean;
  payload: XopcConversationUnreadSummary | null;
}

export interface XopcConversationUnreadPreview {
  title?: string;
  text?: string;
}

export interface XopcSessionUnreadEventData {
  conversationId?: string;
  domain?: string;
  transcriptId?: string;
  lastSeq?: number;
  unreadCount?: number;
  totalDomainUnread?: number;
  unreadConversationCount?: number;
  preview?: XopcConversationUnreadPreview;
  reason?: string;
}

export interface XopcInAppMessageBannerItem {
  id: string;
  conversationId: string;
  domain: string;
  title: string;
  previewText: string;
  unreadCount: number;
}

export interface XopcReadAllConversationsRequest {
  scope: string;
}

export interface XopcPersonalUnreadResponse {
  ok: boolean;
  payload: XopcPersonalUnreadSnapshot | null;
}

export interface XopcPersonalReadRequest {
  transcriptId: string;
  lastSeq: number;
}

export interface XopcPersonalVoicePreference { provider: string; model: string; voice: string; }
export interface XopcPersonalVoiceOption { id: string; name: string; displayNames?: Record<string, string>; }
export interface XopcPersonalProactivity {
  revision: number; mode: string; timezone: string; quietStart: number; quietEnd: number;
  dailyMessages: number; dailyModelCalls: number;
}
export interface XopcPersonalProactivityResponse { ok: boolean; payload: XopcPersonalProactivity; error?: string; }
export interface XopcPersonalVoiceStatus { payload: XopcPersonalVoiceRoute; }
export interface XopcPersonalVoiceRoute { tts?: XopcPersonalVoicePreference; }
export interface XopcPersonalVoicesResponse { ok: boolean; payload: XopcPersonalVoices; error?: string; }
export interface XopcPersonalVoices { voices: XopcPersonalVoiceOption[]; }
export interface XopcPersonalProfilePatch {
  messageReactionsEnabled?: boolean;
  voiceCallPreferences?: XopcPersonalVoiceCallPatch;
  revision: number; displayName: string; appearance: string;
  voicePreference?: XopcPersonalVoicePreference | null;
}
