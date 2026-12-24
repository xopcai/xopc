export type XopcAssistantCallMode = 'auto' | 'natural' | 'assistant';
export interface XopcAssistantVoiceCallPreferences { openingGreetingEnabled: boolean; enginePreference?: XopcAssistantCallMode; }
export interface XopcAssistantVoiceCallPatch { openingGreetingEnabled?: boolean; enginePreference?: XopcAssistantCallMode; }

export interface XopcAssistantRecord {
  messageReactionsEnabled?: boolean;
  messageReactionsAvailable?: boolean;
  voiceCallPreferences?: XopcAssistantVoiceCallPreferences;
  agentId: string;
  conversationId: string;
  state: 'provisioning' | 'ready' | 'error';
  displayName: string;
  appearance: string;
  errorMessage: string | null;
  revision?: number;
  userCallName?: string | null;
  voicePreference?: XopcAssistantVoicePreference | null;
}

export interface XopcAssistantResponse {
  ok: boolean;
  payload: XopcAssistantRecord | null;
  error?: string;
}

export interface XopcAssistantReadTarget extends XopcAssistantReadRequest {
  conversationId: string;
}

export interface XopcAssistantUnreadSnapshot extends XopcAssistantReadTarget {
  unreadCount: number;
}

export interface XopcConversationUnreadItem extends XopcAssistantUnreadSnapshot {
  hasActiveRun: boolean;
}

export interface XopcConversationUnreadBucket {
  totalUnreadCount: number;
  unreadConversationCount: number;
  activeRunCount: number;
  byConversation: XopcConversationUnreadItem[];
}

export interface XopcConversationUnreadSummary {
  assistant: XopcConversationUnreadItem | null;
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
  key?: string;
  name?: string;
  domain?: string;
  transcriptId?: string;
  lastSeq?: number;
  unreadCount?: number;
  totalDomainUnread?: number;
  unreadConversationCount?: number;
  preview?: XopcConversationUnreadPreview;
  reason?: string;
}

export interface XopcReadAllConversationsRequest {
  scope: string;
}

export interface XopcAssistantUnreadResponse {
  ok: boolean;
  payload: XopcAssistantUnreadSnapshot | null;
}

export interface XopcAssistantReadRequest {
  transcriptId: string;
  lastSeq: number;
}

export interface XopcAssistantVoicePreference { provider: string; model: string; voice: string; }
export interface XopcAssistantVoiceOption { id: string; name: string; displayNames?: Record<string, string>; }
export interface XopcProactivitySettings {
  revision: number; mode: string; timezone: string; quietStart: number; quietEnd: number;
  dailyMessages: number; dailyModelCalls: number;
}
export interface XopcProactivitySettingsResponse { ok: boolean; payload: XopcProactivitySettings; error?: string; }
export interface XopcAssistantVoiceStatus { payload: XopcAssistantVoiceRoute; }
export interface XopcAssistantVoiceRoute { tts?: XopcAssistantVoicePreference; }
export interface XopcAssistantVoicesResponse { ok: boolean; payload: XopcAssistantVoices; error?: string; }
export interface XopcAssistantVoices { voices: XopcAssistantVoiceOption[]; }
export interface XopcAssistantProfilePatch {
  messageReactionsEnabled?: boolean;
  voiceCallPreferences?: XopcAssistantVoiceCallPatch;
  revision: number; displayName: string; appearance: string;
  voicePreference?: XopcAssistantVoicePreference | null;
}
