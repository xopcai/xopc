import type {
  ChatSchedule,
  ChatScheduleBusyPolicy,
  ChatScheduleMode,
  ChatScheduleRule,
  ChatScheduleRun,
  ChatScheduleSkipReason,
  ChatScheduleStatePayload,
  ChatScheduleStatus,
  ChatScheduleStoppedBy,
  ChatScheduleUpdatedEvent,
  ChatScheduleWatchDecision,
  CreateChatScheduleInput,
  UpdateChatScheduleInput,
} from '@xopcai/gateway-contract';

import type { AgentSourceContext } from '../agent/source-context/types.js';
import type { WatcherEvaluationResult } from './watcher-runner.js';

export type {
  ChatSchedule,
  ChatScheduleBusyPolicy,
  ChatScheduleMode,
  ChatScheduleRule,
  ChatScheduleRun,
  ChatScheduleSkipReason,
  ChatScheduleStatePayload,
  ChatScheduleStatus,
  ChatScheduleStoppedBy,
  ChatScheduleUpdatedEvent,
  ChatScheduleWatchDecision,
  CreateChatScheduleInput,
  UpdateChatScheduleInput,
  WatcherEvaluationResult,
};

export type ChatScheduleErrorCode =
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SESSION_BUSY'
  | 'INVALID_SCHEDULE';

export class ChatScheduleError extends Error {
  constructor(
    readonly code: ChatScheduleErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ChatScheduleError';
  }
}

export interface ChatScheduleSessionSnapshot {
  conversationId: string;
  transcriptId: string;
}

export type ChatScheduleSubmitIfIdleResult =
  | { ok: true; sessionInputId: string; agentRunId?: string }
  | { ok: false; skipReason: ChatScheduleSkipReason };

export interface ChatScheduleServiceDeps {
  getSession: (conversationId: string) => ChatScheduleSessionSnapshot | null;
  getBusySkipReason?: (conversationId: string) => ChatScheduleSkipReason | null;
  /** Checks whether a previously submitted session input is still queued or running in the coordinator. */
  isSessionInputPending?: (conversationId: string, sessionInputId: string) => boolean;
  runWatcherCheck?: (input: {
    schedule: ChatSchedule;
    roundNumber: number;
  }) => Promise<WatcherEvaluationResult>;
  submitScheduledInputIfIdle: (input: {
    conversationId: string;
    expectedTranscriptId: string;
    clientMessageId: string;
    content: string;
    sourceContexts: AgentSourceContext[];
    busyPolicy?: ChatScheduleBusyPolicy;
  }) => Promise<ChatScheduleSubmitIfIdleResult>;
  onScheduleUpdated?: (event: ChatScheduleUpdatedEvent) => void;
  now?: () => number;
}
