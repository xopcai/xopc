import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

export type SideChatStatus = 'idle' | 'running' | 'waiting-approval' | 'waiting-input' | 'promoting' | 'closing';

export const MAX_SIDE_CHAT_PENDING_FOLLOW_UPS = 10;

export interface SideChatPendingFollowUpAttachment {
  id?: string;
  type: string;
  mimeType?: string;
  name?: string;
  size?: number;
  uri?: string;
  durationSeconds?: number;
}

export interface SideChatPendingFollowUp {
  id: string;
  clientMessageId: string;
  content: string;
  attachments?: SideChatPendingFollowUpAttachment[];
  version: number;
  status: 'queued';
  createdAt: string;
}

export type SideChatSelection =
  | {
      id: string;
      type: 'message';
      messageId: string;
      role: string;
      content: string;
      label?: string;
    }
  | {
      id: string;
      type: 'text';
      text: string;
      sourceMessageId?: string;
      label?: string;
    }
  | {
      id: string;
      type: 'file-range';
      path: string;
      startLine: number;
      endLine: number;
      text: string;
      contentHash?: string;
      label?: string;
    }
  | {
      id: string;
      type: 'diff';
      diff: string;
      path?: string;
      label?: string;
    };

export interface SideChatContextSnapshot {
  parentConversationId: string;
  parentTranscriptId: string;
  parentMessageCount: number;
  createdAt: string;
  selections: SideChatSelection[];
  contentHash: string;
}

export interface SideChatConfig {
  agentId: string;
  modelRef: string;
  thinkingLevel: ThinkingLevel;
  serviceTier?: string;
}

export interface SideChatView {
  id: string;
  parentConversationId: string;
  parentTitle?: string;
  preview?: string;
  clientInstanceId: string;
  status: SideChatStatus;
  createdAt: string;
  lastActiveAt: string;
  lastSeenAt: string;
  expiresAt: string | null;
  serverNow?: string;
  runId?: string;
  clarification?: ClarificationPresentation & {
    requestId: string;
    kind: 'input' | 'approval';
    question: string;

    expiresAt?: number;
  };
  messageCount: number;
  pendingFollowUps?: SideChatPendingFollowUp[];
  queuePaused?: boolean;
  context: SideChatContextSnapshot;
  config: SideChatConfig;
}

export interface SideChatListResult {
  sideChats: SideChatView[];
  limit: number;
  serverNow: string;
}

export interface CreateSideChatInput {
  parentConversationId: string;
  clientInstanceId: string;
  selections?: SideChatSelection[];
  config?: Partial<SideChatConfig>;
}
