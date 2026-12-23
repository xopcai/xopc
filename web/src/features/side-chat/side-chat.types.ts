import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import type { Message } from '@/features/chat/messages/messages.types';

export type SideChatSelection = {
  id: string;
  type: 'text';
  text: string;
  label?: string;
};

export type SideChatView = {
  id: string;
  parentConversationId: string;
  parentTitle?: string;
  preview?: string;
  clientInstanceId: string;
  status: 'idle' | 'running' | 'waiting-approval' | 'waiting-input' | 'promoting' | 'closing';
  createdAt: string;
  lastActiveAt: string;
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
  context: {
    parentConversationId: string;
    parentTranscriptId: string;
    parentMessageCount: number;
    createdAt: string;
    selections: SideChatSelection[];
    contentHash: string;
  };
  config: { agentId?: string; modelRef: string; thinkingLevel: string; serviceTier?: string };
};

export type SideChatTab = {
  id: string;
  parentConversationId: string;
  title: string;
  runId?: string;
  ended?: 'idle' | 'waiting' | 'unavailable' | 'promoted';
  promotedConversationId?: string;
  fresh?: boolean;
  waiting?: boolean;
  disconnected?: boolean;
  unread?: boolean;
  lastSelectedAt?: number;
};

export type SideChatConversation = {
  messages: Message[];
  streaming: boolean;
  runId?: string;
  error?: string;
};
