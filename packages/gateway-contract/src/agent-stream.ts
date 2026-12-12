import type { AsyncHandleTrigger } from './async-handle-trigger.js';
import type { ClarificationPresentation } from './clarifications.js';
import type { NotificationTarget } from './notifications.js';
import type { ProductDeliveryEnvelope } from './product-delivery.js';
import type { SecretRequestView } from './secrets.js';
import type { ToolActivity } from './tool-activity.js';
import type { TurnOutcome } from './turn-outcome.js';
import type { AgentStreamClientEffectPayload, AgentStreamUiSurfacePayload } from './ui-surface.js';

export type ChatStreamStatus = 'success' | 'error' | 'cancelled' | 'suspended';
export type AgentStreamRunStatus = ChatStreamStatus;

export type PetFeedbackTaskState = 'working' | 'waiting' | 'success' | 'error';
export type PetFeedbackSensitivity = 'public' | 'private';
export type PetFeedbackReassurance =
  | 'making_progress'
  | 'waiting_safely'
  | 'completed'
  | 'work_preserved'
  | 'details_available';
export type PetFeedbackActionType = 'open_session' | 'confirm' | 'review_error';
export type PetFeedbackActionLabel = PetFeedbackActionType;
export type PetFeedbackProgress = { completed: number; total: number };

export type LiveExecutionPhase =
  | 'understanding'
  | 'thinking'
  | 'searching'
  | 'reading'
  | 'analyzing'
  | 'editing'
  | 'running'
  | 'browsing'
  | 'creating'
  | 'delegating'
  | 'verifying'
  | 'responding'
  | 'retrying'
  | 'waiting';

/** Bounded, redacted, human-readable status projected server-side for live execution UI. */
export interface LiveExecutionStatus {
  seq: number;
  phase: LiveExecutionPhase;
  /** Layer-2 copy for work agents (concise, meaningful, may include safe entity/file/repo names). */
  text: string;
  /** Layer-1 calmer, de-technicalized short copy for personal assistant Ada. */
  ambientText: string;
  /** Optional grounded context hints for gentle vertical marquee rotation on long steps. */
  carouselHints?: string[];
  /** Optional calmer hints for personal assistant Ada. */
  ambientHints?: string[];
  locale: 'zh' | 'en';
}

export type PetFeedback = {
  version: 2;
  taskState: PetFeedbackTaskState;
  /** Present only when the producer explicitly marks a short summary as ambient-safe. */
  publicSummary?: string;
  reassurance?: PetFeedbackReassurance;
  nextAction?: { type: PetFeedbackActionType; label: PetFeedbackActionLabel };
  sensitivity: PetFeedbackSensitivity;
  progress?: PetFeedbackProgress;
};

export interface AgentStreamProgressState {
  stage: string;
  message: string;
  detail?: string;
  toolName?: string;
  timestamp: number;
  petFeedback?: PetFeedback;
}

/** Optional nested-call identity and authoritative execution timing. */
export type AgentStreamToolExecutionMetadata = {
  parentToolCallId?: string;
  durationMs?: number;
};

/** Audio persisted after a text run has finished; delivered on the sessions topic. */
export interface SessionAudioReadyEvent {
  conversationId: string;
  runId: string;
  uri: string;
  mimeType: string;
  name: string;
  createdAtMs: number;
}

export type TaskUpdateTrigger = {
  entryId: string;
  taskId: string;
  taskTitle: string;
  kind: 'progress' | 'question' | 'result' | 'failure';
};

export type AgentStreamUserTranscriptAttachment = {
  uri?: string;
  workspaceRelativePath?: string;
  mimeType?: string;
  name?: string;
  durationSeconds?: number;
};

export type AgentStreamUserTranscriptPayload = {
  text: string;
  attachments?: AgentStreamUserTranscriptAttachment[];
};

export type AgentStreamCommandStartedPayload = {
  toolCallId: string;
  command: string;
  cwd?: string;
};

export type AgentStreamCommandOutputDeltaPayload = {
  toolCallId: string;
  stream: 'stdout' | 'stderr';
  delta: string;
};

export type AgentStreamCommandCompletedPayload = {
  toolCallId: string;
  command: string;
  cwd?: string;
  exitCode: number | null;
  durationMs?: number;
  timedOut?: boolean;
  truncated?: boolean;
};

export type AgentStreamPatchAppliedPayload = {
  toolCallId: string;
  changes: unknown[];
  diff: string;
  added: number;
  removed: number;
};

export type AgentStreamTurnDiffPayload = {
  files: string[];
  diff: string;
  added: number;
  removed: number;
};

export type AgentStreamTurnOutcomePayload = TurnOutcome;

export type TurnPlanStatus = 'pending' | 'in_progress' | 'completed';

export type AgentStreamTurnPlanUpdatedPayload = {
  explanation?: string;
  plan: { step: string; status: TurnPlanStatus }[];
};

export type TaskPlanSource = 'update_plan' | 'todo';
export type TaskPlanScope = 'turn' | 'session';
export type TaskPlanStatus = TurnPlanStatus | 'cancelled';

export type AgentStreamReviewPayload = {
  review: unknown;
};

export type AgentStreamTtsAudioPayload = {
  uri: string;
  mimeType: string;
  name: string;
  attachTo?: 'last_assistant';
  messageId?: string;
};

export type AgentStreamClarifyRequestPayload = ClarificationPresentation & {
  requestId: string;
  kind: 'input' | 'approval';
  question: string;
  version: number;
  createdAt: number;
  expiresAt?: number;
  petFeedback?: PetFeedback;
};

export type AgentStreamSecretRequestPayload = SecretRequestView & {
  petFeedback?: PetFeedback;
};

export type AgentStreamRunEndPayload = {
  runId: string;
  conversationId: string;
  status: AgentStreamRunStatus;
  summary?: string;
};

/** Global gateway event emitted once after a webchat run reaches a terminal state. */
export type AgentRunEndedEvent = {
  schemaVersion: 1;
  runId: string;
  conversationId: string;
  status: AgentStreamRunStatus;
  completedAtMs: number;
  target: NotificationTarget;
  source: 'webchat';
  sessionTitle?: string;
  responsePreview?: string;
};

// ============================================================================
// Authoritative 31-event `run:<runId>` Chat Stream Protocol
// ============================================================================

export interface ChatStreamEnvelope<TType extends string, TPayload> {
  type: TType;
  runId: string;
  conversationId: string;
  timestamp: number;
  payload: TPayload;
}

export type RunStartEvent = ChatStreamEnvelope<'run_start', {
  channel: string;
  startsNewBubble?: boolean;
  taskTrigger?: TaskUpdateTrigger;
  asyncHandleTrigger?: AsyncHandleTrigger;
  textSurface?: 'conversation';
  liveStatus?: LiveExecutionStatus;
}>;
export type UserMessageEvent = ChatStreamEnvelope<'user_message', { message: unknown }>;
export type UserTranscriptEvent = ChatStreamEnvelope<'user_transcript', { text: string; media?: unknown }>;
export type AssistantMessageStartEvent = ChatStreamEnvelope<'assistant_message_start', {
  messageId: string;
  textSurface?: 'conversation';
}>;
export type AssistantDeltaEvent = ChatStreamEnvelope<'assistant_delta', {
  messageId: string;
  delta: string;
  textSurface?: 'conversation';
  /** UTF-16 offset before this delta. */
  offset?: number;
  liveStatus?: LiveExecutionStatus;
}>;
export type ThinkingDeltaEvent = ChatStreamEnvelope<'thinking_delta', { messageId: string; delta: string }>;
export type ThinkingEndEvent = ChatStreamEnvelope<'thinking_end', { messageId: string }>;
export type ToolStartEvent = ChatStreamEnvelope<
  'tool_start',
  {
    messageId: string;
    toolCallId: string;
    toolName: string;
    args?: unknown;
    activity: ToolActivity;
    liveStatus?: LiveExecutionStatus;
  } & AgentStreamToolExecutionMetadata
>;
export type ToolUpdateEvent = ChatStreamEnvelope<
  'tool_update',
  {
    messageId: string;
    toolCallId: string;
    toolName: string;
    details?: unknown;
    textDelta?: string;
  } & AgentStreamToolExecutionMetadata
>;
export type ToolEndEvent = ChatStreamEnvelope<
  'tool_end',
  {
    messageId: string;
    toolCallId: string;
    toolName: string;
    status: ChatStreamStatus;
    activity: ToolActivity;
    liveStatus?: LiveExecutionStatus;
    result?: { content?: unknown[]; details?: unknown; text?: string };
    generatedMediaId?: string;
    deliveries?: ProductDeliveryEnvelope[];
    errorMessage?: string;
  } & AgentStreamToolExecutionMetadata
>;
export type CommandStartedEvent = ChatStreamEnvelope<'command_started', {
  messageId: string;
  toolCallId: string;
  command: string;
  cwd?: string;
}>;
export type CommandOutputDeltaEvent = ChatStreamEnvelope<'command_output_delta', {
  messageId: string;
  toolCallId: string;
  stream: 'stdout' | 'stderr';
  delta: string;
}>;
export type CommandCompletedEvent = ChatStreamEnvelope<'command_completed', {
  messageId: string;
  toolCallId: string;
  command: string;
  cwd?: string;
  exitCode: number | null;
  durationMs?: number;
  timedOut?: boolean;
  truncated?: boolean;
}>;
export type PatchAppliedEvent = ChatStreamEnvelope<'patch_applied', {
  messageId: string;
  toolCallId: string;
  changes: unknown[];
  diff: string;
  added: number;
  removed: number;
}>;
export type TurnPlanUpdatedEvent = ChatStreamEnvelope<'turn_plan', {
  messageId: string;
  explanation?: string;
  plan: { step: string; status: TurnPlanStatus }[];
}>;
export type TaskPlanUpdatedEvent = ChatStreamEnvelope<'task_plan_updated', {
  messageId: string;
  planId: string;
  revision: number;
  source: TaskPlanSource;
  scope: TaskPlanScope;
  explanation?: string;
  items: { id: string; title: string; status: TaskPlanStatus }[];
}>;
export type TurnDiffEvent = ChatStreamEnvelope<'turn_diff', {
  messageId: string;
  files: string[];
  diff: string;
  added: number;
  removed: number;
}>;
export type TurnOutcomeEvent = ChatStreamEnvelope<'turn_outcome', TurnOutcome>;
export type SessionConfigUpdatedEvent = ChatStreamEnvelope<'session_config_updated', Record<string, never>>;
export type ReviewStartEvent = ChatStreamEnvelope<'review_start', {
  messageId: string;
  reviewId: string;
  target: string;
  stage: 'preparing' | 'reviewing';
}>;
export type ReviewDeltaEvent = ChatStreamEnvelope<'review_delta', {
  messageId: string;
  reviewId: string;
  delta: string;
}>;
export type ReviewEndEvent = ChatStreamEnvelope<'review_end', {
  messageId: string;
  reviewId: string;
  status: 'complete' | 'error';
  message?: string;
}>;
export type ReviewEvent = ChatStreamEnvelope<'review', { messageId: string; review: unknown }>;
export type AssistantMessageEndEvent = ChatStreamEnvelope<'assistant_message_end', {
  messageId: string;
  presentation: 'narration' | 'answer';
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
    cost?: number;
  };
}>;
export type ProgressEvent = ChatStreamEnvelope<'progress', {
  stage: string;
  message: string;
  detail?: string;
  toolName?: string;
  completed?: number;
  total?: number;
  petFeedback: PetFeedback;
  liveStatus?: LiveExecutionStatus;
}>;
export type CompactionEvent = ChatStreamEnvelope<'compaction', {
  status: 'started' | 'completed' | 'skipped';
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
}>;
export type TtsAudioEvent = ChatStreamEnvelope<'tts_audio', {
  uri: string;
  mimeType: string;
  name: string;
  attachTo?: 'last_assistant';
  messageId?: string;
}>;
export type ClarifyRequestEvent = ChatStreamEnvelope<
  'clarify_request',
  ClarificationPresentation & {
    requestId: string;
    kind: 'input' | 'approval';
    question: string;
    version: number;
    createdAt: number;
    expiresAt?: number;
    petFeedback: PetFeedback;
  }
>;
export type SecretRequestEvent = ChatStreamEnvelope<
  'secret_request',
  SecretRequestView & { petFeedback: PetFeedback }
>;
export type UiSurfaceEvent = ChatStreamEnvelope<'ui_surface', AgentStreamUiSurfacePayload>;
export type ClientEffectEvent = ChatStreamEnvelope<'client_effect', AgentStreamClientEffectPayload>;
export type RunEndEvent = ChatStreamEnvelope<'run_end', {
  status: ChatStreamStatus;
  summary?: string;
  petFeedback: PetFeedback;
}>;
export type StreamErrorEvent = ChatStreamEnvelope<'error', {
  code: string;
  message: string;
  recoverable?: boolean;
  petFeedback: PetFeedback;
}>;

export type ChatStreamEvent =
  | RunStartEvent
  | UserMessageEvent
  | UserTranscriptEvent
  | AssistantMessageStartEvent
  | AssistantDeltaEvent
  | ThinkingDeltaEvent
  | ThinkingEndEvent
  | ToolStartEvent
  | ToolUpdateEvent
  | ToolEndEvent
  | CommandStartedEvent
  | CommandOutputDeltaEvent
  | CommandCompletedEvent
  | PatchAppliedEvent
  | TurnPlanUpdatedEvent
  | TaskPlanUpdatedEvent
  | TurnDiffEvent
  | TurnOutcomeEvent
  | SessionConfigUpdatedEvent
  | ReviewStartEvent
  | ReviewDeltaEvent
  | ReviewEndEvent
  | ReviewEvent
  | AssistantMessageEndEvent
  | ProgressEvent
  | CompactionEvent
  | TtsAudioEvent
  | ClarifyRequestEvent
  | SecretRequestEvent
  | UiSurfaceEvent
  | ClientEffectEvent
  | RunEndEvent
  | StreamErrorEvent;

export type ChatStreamEventType = ChatStreamEvent['type'];

export const CHAT_STREAM_EVENT_TYPES: readonly ChatStreamEventType[] = [
  'run_start',
  'user_message',
  'user_transcript',
  'assistant_message_start',
  'assistant_delta',
  'thinking_delta',
  'thinking_end',
  'tool_start',
  'tool_update',
  'tool_end',
  'command_started',
  'command_output_delta',
  'command_completed',
  'patch_applied',
  'turn_plan',
  'task_plan_updated',
  'turn_diff',
  'turn_outcome',
  'session_config_updated',
  'review_start',
  'review_delta',
  'review_end',
  'review',
  'assistant_message_end',
  'progress',
  'compaction',
  'tts_audio',
  'clarify_request',
  'secret_request',
  'ui_surface',
  'client_effect',
  'run_end',
  'error',
] as const;

const CHAT_STREAM_EVENT_SET: ReadonlySet<string> = new Set(CHAT_STREAM_EVENT_TYPES);

export function isChatStreamEventType(value: unknown): value is ChatStreamEventType {
  return typeof value === 'string' && CHAT_STREAM_EVENT_SET.has(value);
}
