import type { ToolCall } from '@earendil-works/pi-ai';
import type {
  ClarificationQuestion,
  ClarificationQuestionAnswer,
  ModelThinkingCapabilities,
} from '@xopcai/gateway-contract';

import type {
  ExternalAgentExecution,
  ExternalAgentKind,
  ExternalPermissionMode,
} from '../../agent-config/schema.js';
import type { SessionInteractionPolicy } from '../session/interaction-policy-state.js';
import type { AgentSourceContext } from '../source-context/types.js';
import type { TurnPlanStep } from '../tools/update-plan-tool.js';
import type { GatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import type { UserTurnAttachment } from '../../gateway/user-turn-input.js';
import type { ResolvedMessageReplyTo } from '@xopcai/gateway-contract';
import type { ExternalMcpServerSpec } from './mcp-bridge.js';

export type ExternalRuntimeStatus = 'ready' | 'not_installed' | 'unauthenticated' | 'warning' | 'error';

export type ExternalRuntimeServiceTier = {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
};

export type ExternalRuntimeModelOption = {
  id: string;
  label: string;
  isDefault?: boolean;
  /** Model context window size in tokens (used for context meter & compaction hints). */
  contextWindow?: number;
  /** Normalized thinking/reasoning capabilities for the chat effort slider. */
  thinking?: ModelThinkingCapabilities;
  /** Optional protocol-native config id for thinking effort (e.g. ACP `thought_level` / `effort`). */
  thinkingConfigId?: string;
  /** Optional speed / service tier options (e.g. Codex `fast`, `priority`, `ultrafast`). */
  serviceTiers?: ExternalRuntimeServiceTier[];
};

export type ExternalRuntimeRateLimitWindow = {
  usedPercent: number;
  windowDurationMins?: number;
  resetsAt?: number;
};

export type ExternalRuntimeRateLimits = {
  planLabel?: string;
  primary?: ExternalRuntimeRateLimitWindow;
  secondary?: ExternalRuntimeRateLimitWindow;
};

export type ExternalRuntimeCommand = {
  name: string;
  description?: string;
  source: 'skill' | 'command';
};

export type ExternalRuntimeAccountInfo = {
  label?: string;
  authMode?: string;
};

export type ExternalRuntimeFastDetection = {
  kind: ExternalAgentKind;
  label: string;
  installed: boolean;
  executablePath?: string;
  checkedAt: number;
};

export type ExternalRuntimeProbeResult = {
  kind: ExternalAgentKind;
  label: string;
  installed: boolean;
  status: ExternalRuntimeStatus;
  executablePath?: string;
  version?: string;
  account?: ExternalRuntimeAccountInfo;
  rateLimits?: ExternalRuntimeRateLimits;
  commands?: ExternalRuntimeCommand[];
  message?: string;
  hintCommand?: string;
  models: ExternalRuntimeModelOption[];
  checkedAt: number;
};

export type ExternalRuntimeAuthMode = 'browser' | 'device_code' | 'api_key';

export type ExternalRuntimeAuthPhase =
  | 'starting'
  | 'waiting'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type ExternalRuntimeAuthInputKind = 'code_or_url' | 'callback_url';

export type ExternalRuntimeAuthFlowSnapshot = {
  flowId: string;
  kind: ExternalAgentKind;
  mode: ExternalRuntimeAuthMode;
  phase: ExternalRuntimeAuthPhase;
  authorizationUrl?: string;
  userCode?: string;
  inputKind?: ExternalRuntimeAuthInputKind;
  message?: string;
  probe?: ExternalRuntimeProbeResult;
  expiresAt: string;
};

export type StartExternalRuntimeAuthInput = {
  execution: ExternalAgentExecution;
  mode?: ExternalRuntimeAuthMode;
  apiKey?: string;
};

export type ExternalSteeringMode = 'native' | 'interrupt_restart';

export type ExternalRuntimeCapabilities = {
  /** Whether the runtime accepts file/image attachments or extra turn context refs. */
  supportsAttachments: boolean;
  /** Whether the external runtime manages its own model/thinking selection. */
  managesOwnModel: boolean;
  /** Whether the runtime requires a workspace directory on disk. */
  requiresWorkspace: boolean;
  /** Whether gateway principals must hold workspace.write scope. */
  requiresWorkspaceWrite: boolean;
  /** How mid-turn steering is executed: native RPC (Codex turn/steer) or cancel-and-resume (ACP). */
  steeringMode?: ExternalSteeringMode;
};

export type ExternalTurnSteerInput = {
  content: string;
  attachments: ExternalTurnAttachment[];
  clientMessageId?: string;
};

export type ExternalTurnSteerHandler = (input: ExternalTurnSteerInput) => Promise<void>;

export type ExternalSessionIdentity = {
  conversationId: string;
  transcriptId: string;
  runtimeKind: ExternalAgentKind;
  agentId: string;
  cwd: string;
};

export type ExternalSessionBinding = {
  transcriptId: string;
  runtimeKind: ExternalAgentKind;
  agentId: string;
  cwd: string;
  nativeSessionId: string;
  resumeCursor?: string;
  metadata?: Record<string, unknown>;
};

export type ExternalRuntimeToolCall = {
  /** Provider-native item/tool call id (unique within a turn). */
  id: string;
  /** Normalized xopc tool name (e.g. exec_command, apply_patch, web_search). */
  toolName: string;
  args: ToolCall['arguments'];
};

export type ExternalRuntimeToolResult = {
  id: string;
  isError: boolean;
  content: Array<{ type: 'text'; text: string }>;
  details: Record<string, unknown>;
};

export type ExternalRuntimeUsage = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
};

export type ExternalRuntimeEvent =
  | {
      type: 'session_bound';
      nativeSessionId: string;
      resumeCursor?: string;
      model?: string;
      metadata?: Record<string, unknown>;
      /** Set true when the runtime intentionally rotated its native session id (e.g. /clear). */
      rotated?: boolean;
    }
  | { type: 'text_delta'; itemId: string; delta: string }
  | { type: 'text_done'; itemId: string; text?: string }
  | { type: 'thinking_delta'; itemId: string; delta: string }
  | { type: 'thinking_done'; itemId: string; text?: string }
  | { type: 'tool_start'; tool: ExternalRuntimeToolCall }
  | { type: 'tool_update'; tool: ExternalRuntimeToolCall }
  | { type: 'tool_output_delta'; id: string; delta: string; stream?: 'stdout' | 'stderr' }
  | { type: 'tool_end'; result: ExternalRuntimeToolResult }
  | { type: 'plan_updated'; explanation?: string; steps: TurnPlanStep[] }
  | { type: 'title_updated'; title: string }
  | { type: 'usage'; usage: ExternalRuntimeUsage }
  | { type: 'turn_done'; status: 'completed' | 'interrupted' | 'failed'; errorMessage?: string };

export type ExternalTurnAttachment = {
  type: 'image' | 'file';
  name?: string;
  mimeType?: string;
  localPath?: string;
  base64?: string;
  workspaceRelativePath?: string;
};

export type ExternalInteractionChoice = {
  id: string;
  label: string;
  description?: string;
};

export type ExternalInteractionRequest =
  | {
      kind: 'approval';
      title?: string;
      question: string;
      detail?: string;
      actionKind?: 'command' | 'file_change' | 'other';
      /** Driver-supplied identity. UI text alone is never a reusable authorization. */
      operation?: { runtime: string; workspace: string } & (
        | { kind: 'command'; command: string; cwd: string }
        | { kind: 'file_change'; file: string; action: string }
      );
    }
  | {
      kind: 'question';
      title?: string;
      question: string;
      choices?: ExternalInteractionChoice[];
      recommendedChoiceId?: string;
      /** Multi-question / multi-choice structured payload (Clarification schema v2). */
      questions?: ClarificationQuestion[];
      allowFreeText?: boolean;
    };

export type ExternalInteractionResponse =
  | { kind: 'approval'; decision: 'approve' | 'deny' }
  | {
      kind: 'question';
      choiceId?: string;
      answers?: ClarificationQuestionAnswer[];
      text?: string;
      agentDecide?: boolean;
      cancelled?: boolean;
    };

export interface ExternalDriverTurnContext {
  conversationId: string;
  transcriptId: string;
  agentId: string;
  execution: ExternalAgentExecution;
  permissionMode: ExternalPermissionMode;
  sessionPolicy: SessionInteractionPolicy;
  /** Per-session model override chosen in chat (takes precedence over execution.model). */
  modelOverride?: string;
  /** Per-session thinking / reasoning effort level chosen in chat. */
  thinkingLevel?: string;
  /** Per-session service tier / speed override (e.g. Codex `fast`, `priority`). */
  serviceTierOverride?: string;
  runId: string;
  clientMessageId?: string;
  cwd: string;
  content: string;
  attachments: ExternalTurnAttachment[];
  /** Enabled xopc MCP servers projected into the external runtime session. */
  mcpServers?: ExternalMcpServerSpec[];
  instructions?: string;
  existingBinding?: ExternalSessionBinding;
  /** False for headless/unattended runs where interactive user prompts cannot be answered. */
  interactive?: boolean;
  signal: AbortSignal;
  emit: (event: ExternalRuntimeEvent) => void;
  requestInteraction: (request: ExternalInteractionRequest) => Promise<ExternalInteractionResponse>;
  /** Optional hook for drivers that support native mid-turn steering (e.g. Codex turn/steer). */
  registerSteerHandler?: (handler: ExternalTurnSteerHandler | null) => void;
}

export interface ExternalSessionControlContext {
  conversationId: string;
  execution: ExternalAgentExecution;
  cwd: string;
  nativeSessionId: string;
  instructions?: string;
  signal?: AbortSignal;
}

export interface ExternalAgentDriver {
  readonly kind: ExternalAgentKind;
  readonly label: string;
  readonly transcriptProvider: string;
  readonly transcriptApi: string;
  readonly defaultModelName: string;
  readonly capabilities: ExternalRuntimeCapabilities;
  runTurn(context: ExternalDriverTurnContext): Promise<void>;
  detectInstalled?(execution?: ExternalAgentExecution): ExternalRuntimeFastDetection;
  probe(execution?: ExternalAgentExecution): Promise<ExternalRuntimeProbeResult>;
  compactSession?(context: ExternalSessionControlContext): Promise<{ compacted: boolean; summary?: string }>;
  forkSession?(context: ExternalSessionControlContext): Promise<{ nativeSessionId: string; resumeCursor?: string } | null>;
  rollbackSession?(
    context: ExternalSessionControlContext & { numTurns: number },
  ): Promise<{ rolledBack: boolean; nativeSessionId?: string; resumeCursor?: string }>;
}

export type ExternalTurnEvent = { type: string; [key: string]: unknown };

export type ExternalPromptMode =
  | 'interactive_direct'
  | 'delegated_task'
  | 'headless_unattended';

export interface ExternalDelegatedTaskContext {
  taskId: string;
  taskRunId: string;
  originConversationId: string;
  assignmentEpoch: number;
  principalId: string;
  permissionCeiling?: ExternalPermissionMode;
  worktreeRoot?: string;
  worktreeEnvironmentId?: string;
  /** Optional callback invoked when a delegated HITL wait is created or parked. */
  onHitlRequested?: (payload: {
    waitId: string;
    promptId: string;
    taskId: string;
    taskRunId: string;
    originConversationId: string;
    workerConversationId: string;
    kind: 'approval' | 'input';
    question: string;
    mode: 'live_suspended' | 'parked';
  }) => void;
  /** Optional callback invoked when a delegated HITL wait resolves or cancels. */
  onHitlResolved?: (payload: {
    waitId?: string;
    promptId: string;
    taskId: string;
    taskRunId: string;
    originConversationId: string;
    resolution: string;
  }) => void;
}

export interface RunExternalProjectTurnInput {
  conversationId: string;
  transcriptId: string;
  agentId: string;
  execution: ExternalAgentExecution;
  instructions?: string;
  modelOverride?: string;
  thinkingLevel?: string;
  serviceTierOverride?: string;
  /** Optional explicit workspace path for headless Automation / Channel / CLI runs. */
  workspaceOverride?: string;
  onTitleUpdated?: (title: string) => void;
  content: string;
  attachments?: UserTurnAttachment[];
  sourceContexts?: AgentSourceContext[];
  replyTo?: ResolvedMessageReplyTo;
  hasAttachmentsOrContext: boolean;
  runId: string;
  clientMessageId?: string;
  signal: AbortSignal;
  headless?: boolean;
  promptMode?: ExternalPromptMode;
  delegatedTask?: ExternalDelegatedTaskContext;
  /** Milliseconds to hold a live external process on delegated HITL before parking (when enabled). */
  softSuspendMs?: number;
  /** Enable parking unanswered delegated external HITL waits for cross-restart resume. */
  parkedResumeEnabled?: boolean;
  interactionActor?: GatewayPrincipal;
}
