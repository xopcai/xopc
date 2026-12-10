import { XopcChatAttachment, XopcChatRow, XopcMessage } from './chat';
import { XopcClarificationApproval, XopcClarificationChoice, XopcClarificationQuestion } from './clarification';

export type XopcSideChatStatus = 'idle' | 'running' | 'waiting-approval' | 'waiting-input' | 'promoting' | 'closing';
export type XopcSideChatEndedReason = 'idle' | 'waiting' | 'unavailable' | 'promoted';

export interface XopcSideChatSelection {
  id: string;
  type: 'message' | 'text' | 'file-range' | 'diff';
  messageId?: string;
  role?: string;
  content?: string;
  text?: string;
  sourceMessageId?: string;
  path?: string;
  startLine?: number;
  endLine?: number;
  diff?: string;
  label?: string;
}

export interface XopcSideChatContextSnapshot {
  parentConversationId: string;
  parentTranscriptId: string;
  parentMessageCount: number;
  createdAt: string;
  selections: XopcSideChatSelection[];
  contentHash: string;
}

export interface XopcSideChatConfig {
  agentId: string;
  modelRef: string;
  thinkingLevel: string;
  serviceTier?: string;
}

export interface XopcSideChatClarification {
  requestId: string;
  kind: 'input' | 'approval';
  question: string;
  expiresAt?: number;
  interactionMode?: string;
  choiceDetails?: XopcClarificationChoice[];
  recommendedChoiceId?: string;
  approval?: XopcClarificationApproval;
  schemaVersion?: number;
  questions?: XopcClarificationQuestion[];
}

export interface XopcSideChatView {
  id: string;
  parentConversationId: string;
  parentTitle?: string;
  preview?: string;
  clientInstanceId: string;
  status: XopcSideChatStatus;
  createdAt: string;
  lastActiveAt: string;
  lastSeenAt: string;
  expiresAt: string | null;
  serverNow?: string;
  runId?: string;
  clarification?: XopcSideChatClarification;
  messageCount: number;
  context: XopcSideChatContextSnapshot;
  config: XopcSideChatConfig;
}

export interface XopcSideChatListResponse {
  ok: boolean;
  sideChats: XopcSideChatView[];
  limit: number;
  serverNow?: string;
}

export interface XopcSideChatViewResponse {
  ok: boolean;
  sideChat: XopcSideChatView;
}

export interface XopcSideChatMessagesResponse {
  ok: boolean;
  messages: XopcMessage[];
}

export interface XopcSideChatInputResult {
  runId: string;
  delivery: 'next' | 'steer';
}

export interface XopcSideChatInputResponse {
  ok: boolean;
  payload: XopcSideChatInputResult;
}

export interface XopcSideChatPromoteResult {
  ok: boolean;
  conversationId: string;
  created: boolean;
}

export interface XopcSideChatConfigPatch {
  agentId?: string;
  modelRef?: string;
  thinkingLevel?: string;
  serviceTier?: string | null;
}

export interface XopcSideChatDraft {
  text: string;
  attachments: XopcChatAttachment[];
}

export interface XopcSideChatReadingSnapshot {
  sideChatId: string;
  rows: XopcChatRow[];
  truncated: boolean;
  bytes: number;
  updatedAtMs: number;
}

export interface XopcSideChatErrorInfo {
  status: number;
  code: string;
  reason?: string;
  message: string;
}
