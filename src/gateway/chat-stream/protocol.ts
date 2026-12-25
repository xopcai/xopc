/**
 * Gateway `run:<runId>` chat stream protocol barrel.
 *
 * The authoritative 31-event `ChatStreamEvent` specification lives in
 * `@xopcai/gateway-contract` so Web, TUI, Browser Extension, and Gateway
 * share a single compile-time contract without drift.
 */

export {
  CHAT_STREAM_EVENT_TYPES,
  isChatStreamEventType,
  type AssistantDeltaEvent,
  type AssistantMessageEndEvent,
  type AssistantMessageStartEvent,
  type ChatStreamEnvelope,
  type ChatStreamEvent,
  type ChatStreamEventType,
  type ChatStreamStatus,
  type ClarifyRequestEvent,
  type CommandCompletedEvent,
  type CommandOutputDeltaEvent,
  type CommandStartedEvent,
  type CompactionEvent,
  type LiveExecutionPhase,
  type LiveExecutionStatus,
  type PatchAppliedEvent,
  type ProgressEvent,
  type ReviewDeltaEvent,
  type ReviewEndEvent,
  type ReviewEvent,
  type ReviewStartEvent,
  type RunEndEvent,
  type RunStartEvent,
  type SecretRequestEvent,
  type SessionConfigUpdatedEvent,
  type StreamErrorEvent,
  type TaskPlanScope,
  type TaskPlanSource,
  type TaskPlanStatus,
  type TaskPlanUpdatedEvent,
  type TaskUpdateTrigger,
  type ThinkingDeltaEvent,
  type ThinkingEndEvent,
  type ToolEndEvent,
  type ToolStartEvent,
  type ToolUpdateEvent,
  type TtsAudioEvent,
  type TurnDiffEvent,
  type TurnOutcomeEvent,
  type TurnPlanStatus,
  type TurnPlanUpdatedEvent,
  type UserMessageEvent,
  type UserTranscriptEvent,
} from '@xopcai/gateway-contract';
