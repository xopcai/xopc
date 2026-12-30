export const XOPC_HIGGS_REALTIME_REF: string = 'boson/higgs-realtime';
export type XopcHiggsVoice = 'default' | 'chloe' | 'oliver';
export const XOPC_HIGGS_REALTIME_VOICES: XopcHiggsVoice[] = ['default', 'chloe', 'oliver'];

export interface XopcAssistantVoiceCallPreferences {
  naturalModel?: string;
  higgsVoice?: XopcHiggsVoice;
}

export interface XopcAssistantVoiceCallPatch {
  naturalModel?: string | null;
  higgsVoice?: XopcHiggsVoice | null;
}

export interface XopcNaturalVoiceModelOption {
  id: string;
  name: string;
  tools?: boolean;
}

export interface XopcBosonVoiceSettings {
  credentialSource: string | null;
  defaultForNatural: boolean;
  voice: XopcHiggsVoice;
  legacyModel: string | null;
  legacyModelLabel?: string;
  naturalModels?: XopcNaturalVoiceModelOption[];
}

export interface XopcBosonVoiceSettingsResponse {
  ok: boolean;
  payload: XopcBosonVoiceSettings | null;
  error?: string;
}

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

export interface XopcProactivitySettings {
  revision: number; mode: string; timezone: string; quietStart: number; quietEnd: number;
  dailyMessages: number; dailyModelCalls: number;
}
export interface XopcProactivitySettingsResponse { ok: boolean; payload: XopcProactivitySettings; error?: string; }
export interface XopcAssistantProfilePatch {
  messageReactionsEnabled?: boolean;
  voiceCallPreferences?: XopcAssistantVoiceCallPatch;
  revision: number;
  displayName: string;
  appearance: string;
}

export interface XopcAssistantResetPayload {
  profile?: XopcAssistantRecord | null;
}

export interface XopcAssistantResetResponse {
  ok: boolean;
  payload?: XopcAssistantResetPayload;
  error?: string;
}
