import type { AgentStreamRunStatus, AsyncHandleTrigger, ClarificationChoiceReceipt, MessageReplyTo, ProactiveProvenance, SignalQuickAction } from '@xopcai/gateway-contract';
import type { AppContextEnvelope, TaskResultDelivery, ToolActivity, TurnOutcome, UserTurnDocument } from '@xopcai/gateway-contract';

import type { VoiceCallSummaryMetadata } from '@/features/voice/realtime/voice-call-summary-card';

/** Canonical chat message model for the web UI (gateway chat + embedded agent chat). */

export type TextContent = {
  type: 'text';
  text: string;
  /** One model message segment within an assistant turn. */
  segmentId?: string;
  /** History-derived identity may be rebound to the live message id using its offset. */
  hydrated?: boolean;
  /** Pending text stays in the public answer area until the segment is classified. */
  presentation?: 'pending' | 'narration' | 'answer';
};

export type ImageContent = {
  type: 'image';
  source?: { data?: string };
};

export type ToolUseContent = {
  type: 'tool_use';
  id: string;
  /**
   * Server-assigned tool call id from run `tool_start`. Optional because
   * historical / rehydrated transcripts may not have it. Used to route
   * (or tools) run in the same assistant turn.
   */
  toolCallId?: string;
  parentToolCallId?: string;
  name: string;
  activity?: ToolActivity;
  input?: unknown;
  status: 'running' | 'done' | 'error';
  /** Tool lifecycle timing from the stream or reconstructed session transcript. */
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  /** Serialized tool output; may be an object in edge cases (normalize before parsing). */
  result?: string | unknown;
  /**
   * Live structured details streamed from the tool while it's still running
   * (run `tool_update`). Only populated for tools that call `onUpdate` with
   */
  details?: unknown;
};

/** Reasoning / thinking segment; order in `content` matches model execution (vs tools & text). */
export type ThinkingContent = {
  type: 'thinking';
  text: string;
  segmentId?: string;
  streaming?: boolean;
  startedAt?: number;
  completedAt?: number;
};

export type ReviewFindingContent = {
  title: string;
  body: string;
  priority: 0 | 1 | 2 | 3;
  confidenceScore?: number;
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
};

export type ReviewContent = {
  type: 'review';
  reviewId?: string;
  target: string;
  summary: string;
  findings: ReviewFindingContent[];
  overallCorrectness: 'patch is correct' | 'patch is incorrect' | 'unknown';
  overallExplanation: string;
  overallConfidenceScore?: number;
  generatedAt?: number;
  source?: 'model' | 'local';
  /** Isolated reviewer context state, present only while `/review` is streaming. */
  status?: 'preparing' | 'reviewing' | 'complete' | 'error';
  /** User-facing reviewer draft; never contains the model's transport JSON. */
  analysisMarkdown?: string;
  errorMessage?: string;
};

export type MessageContent = TextContent | ImageContent | ToolUseContent | ThinkingContent | ReviewContent;

export type MessageAttachment = {
  taskId?: string;
  id?: string;
  /** Stable logical file identity across published revisions (e.g. `personal-report:<taskId>`). */
  sourceFileId?: string;
  name?: string;
  type?: string;
  mimeType?: string;
  size?: number;
  content?: string;
  data?: string;
  /** Thumbnail / first-page preview (base64), optional */
  preview?: string;
  extractedText?: string;
  /** Persisted media URI — fetch via `GET /api/media/read?uri=`. */
  uri?: string;
  /** Media store bucket (`inbound`, `tts`, `outbound`) when provided by the gateway. */
  bucket?: string;
  /** Absolute media-store path from persisted transcript metadata. Do not expose as a download URL. */
  path?: string;
  /** Workspace-relative generated artifact path, used for assistant output de-dupe. */
  workspaceRelativePath?: string;
  /** Known clip length (sec). Set for recorded voice; HTML audio may omit WebM duration. */
  durationSeconds?: number;
};

/** Alias for message attachments (API / editor payloads). */
export type Attachment = MessageAttachment;

export interface MessageContextRef {
  refId?: string;
  kind: 'result' | 'note' | 'task' | 'file' | 'session' | 'browser_tab' | 'mcp_resource';
  sourceId: string;
  version: string;
  title: string;
  fileKind?: 'file' | 'directory';
  tokenEstimate?: number;
  truncated?: boolean;
}

export interface AgentMessageReaction { emoji: string; actorName: string; entryId: string; clientMessageId: string; }

export interface Message {
  agentReaction?: AgentMessageReaction;
  transcriptEntryId?: string;
  savedSpaceItemId?: string;
  role: 'user' | 'assistant' | 'task';
  content: MessageContent[];
  clarificationChoice?: ClarificationChoiceReceipt;
  /** Server-assigned mode for public Personal AI text, including live pending segments. */
  textSurface?: 'conversation';
  /** Visible provenance for a background Task update; never model input. */
  taskTrigger?: {
    entryId: string;
    taskId: string;
    taskTitle: string;
    kind: 'progress' | 'question' | 'result' | 'failure';
  };
  /** Visible provenance for a detached background command or sub-agent completion; never model input. */
  asyncHandleTrigger?: AsyncHandleTrigger;
  /** Client-only delivery state for an optimistic user message. */
  deliveryStatus?: 'sending' | 'accepted' | 'failed';
  /** Client-only status shown before the first assistant stream event. */
  pendingResponseStatus?: 'sending' | 'waiting';
  /** Client-only identity used to update one optimistic submission in place. */
  clientSubmissionId?: string;
  /** Durable input identity shared by a queued steer and its transcript row. */
  clientMessageId?: string;
  pendingSteer?: boolean;
  /** Assistant output before a steering input in the same run. */
  beforeSteer?: boolean;
  /** Client-only frozen page context retained only while an optimistic send can be retried. */
  pendingAppContext?: AppContextEnvelope;
  /** Stable server run identifier used to attribute context and feedback. */
  turnId?: string;
  /** Last authoritative run terminal; a disconnected stream alone is not completion. */
  runStatus?: AgentStreamRunStatus;
  /** A normalized transcript snapshot, as opposed to a locally interrupted stream. */
  fromHistory?: boolean;
  /** Separates an unsolicited Agent update from the preceding assistant reply. */
  startsNewBubble?: boolean;
  /** Client-only identity that survives live-to-persisted message reconciliation. */
  renderKey?: string;
  /** Client-only hint: reveal this live response progressively even if the transport already ended. */
  progressiveRender?: boolean;
  attachments?: MessageAttachment[];
  /** Generated media job/draft IDs anchored to this assistant reply (preserved in compact history). */
  generatedMediaIds?: string[];
  /** Structured completion result for this run. */
  outcome?: TurnOutcome;
  taskResultDelivery?: TaskResultDelivery;
  voiceCallSummary?: VoiceCallSummaryMetadata;
  personalProvenance?: ProactiveProvenance;
  quickActions?: SignalQuickAction[];
  contextRefs?: MessageContextRef[];
  sourceDevice?: { endpointId: string; name: string };
  scheduledFollowUp?: {
    scheduleId: string;
    roundNumber?: number;
    mode?: 'watch' | 'direct';
    label?: string;
  };
  /** Authored ordering of explicit @ references within the user message. */
  userTurnDocument?: UserTurnDocument;
  /** Structured frozen quote snapshot when this user message replies to an earlier message. */
  replyTo?: MessageReplyTo;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
    cost?: number;
  };
  timestamp?: number;
  /** Earliest assistant fragment timestamp after live/history aggregation. */
  startedAt?: number;
  /** Client-observed end of a live assistant run, used to freeze elapsed activity time. */
  completedAt?: number;
}

export interface ProgressState {
  stage: string;
  message: string;
  detail?: string;
  toolName?: string;
  completed?: number;
  total?: number;
  timestamp: number;
}

/** Session `agent-config.reasoningLevel` (matches server). */
export type ReasoningLevel = 'off' | 'on' | 'stream';

export function coerceReasoningLevel(raw: string | undefined): ReasoningLevel {
  if (raw === 'on' || raw === 'stream' || raw === 'off') return raw;
  return 'on';
}
