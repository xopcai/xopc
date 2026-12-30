import type { Agent, AgentEvent, AgentMessage, AgentToolResult, ThinkingLevel } from '@earendil-works/pi-agent-core';
import type {
  AssistantMessageEvent,
  Model,
  Api,
  ImageContent,
} from '@earendil-works/pi-ai';
import type { AgentStreamUiSurfacePayload, TurnOutcome } from '@xopcai/gateway-contract';

import type { BrainStorageProvider } from '../../brain/storage.types.js';
import type { WorkspaceContextSource } from '../../brain/context-source.js';
import type { SessionStore } from '../../session/store.js';
import type { EmbeddedSessionRunnerPool } from './session-runner.js';
import type { EmbeddedTranscriptRuntime } from './transcript-runtime.js';
import type { AgentTurnPolicy } from '../orchestration/agent-turn-policy.js';

export type EmbeddedStreamEvent =
  | { type: 'agent_start'; runId?: string }
  | { type: 'agent_end'; runId?: string; aborted?: boolean }
  | { type: 'message_start'; runId?: string; message: AgentMessage }
  | {
      type: 'message_update';
      runId?: string;
      message: AgentMessage;
      assistantMessageEvent?: AssistantMessageEvent;
    }
  | { type: 'message_end'; runId?: string; message: AgentMessage }
  | { type: 'tool_execution_start'; runId?: string; toolCallId: string; parentToolCallId?: string; toolName: string; args: unknown }
  | {
      type: 'tool_execution_update';
      parentToolCallId?: string;
      runId?: string;
      toolCallId: string;
      toolName: string;
      args: unknown;
      partialResult: AgentToolResult<any>;
    }
  | {
      type: 'tool_execution_end';
      parentToolCallId?: string;
      runId?: string;
      toolCallId: string;
      toolName: string;
      result: AgentToolResult<any>;
      isError: boolean;
      durationMs?: number;
    }
  | { type: 'progress'; runId?: string; stage: string; message: string; completed?: number; total?: number }
  | { type: 'error'; runId?: string; content: string }
  | { type: 'turn_outcome'; runId?: string; outcome: TurnOutcome }
  | { type: 'ui_surface'; runId?: string; payload: AgentStreamUiSurfacePayload }
  | {
      type: 'compaction';
      runId?: string;
      status: 'started' | 'completed' | 'skipped';
      tokensBefore?: number;
      tokensAfter?: number;
      summary?: string;
    };

export type RunXopcEmbeddedTurnParams = {
  conversationId: string;
  /** Host-owned parent identity for ephemeral runs that inherit its tools. */
  toolPolicyConversationId?: string;
  runId: string;
  gatewayRunStartedMonotonic?: number;
  preparationTimings?: Record<string, number>;
  userMessage: AgentMessage;
  model: Model<Api>;
  modelRef: string;
  tools: import('@earendil-works/pi-agent-core').AgentTool[];
  systemPrompt: string;
  thinkingLevel?: ThinkingLevel;
  compactionPolicy?: import('../compaction/compaction-policy.js').ResolvedCompactionPolicy;
  promptCachePolicy?: import('../../providers/prompt-cache-plan.js').PromptCachePolicy;
  codemode?: import('./codemode-extension.js').CodemodePolicy;
  mcp?: import('@earendil-works/pi-coding-agent').LoadedMcpConfig;
  workspaceDir: string;
  /** Host-owned temporary trust; persisted project decisions always take precedence. */
  isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
  sessionStore?: SessionStore;
  transcriptRuntime?: EmbeddedTranscriptRuntime;
  timeoutMs: number;
  /** One bounded deadline extension for an already-dispatched budget handoff. */
  timeoutExtensionMs?: () => number;
  turnPolicy?: AgentTurnPolicy;
  abortSignal?: AbortSignal;
  onEvent?: (event: EmbeddedStreamEvent) => void;
  onAgentEvent?: (event: AgentEvent) => void;
  /** Synchronizes post-turn transcript messages back to the host session holder. */
  onTurnMessagesSynced?: (messages: AgentMessage[]) => void;
  images?: ImageContent[];
  /** Frozen per-turn factual `<turn_context>` block injected in-memory at request time (never persisted). */
  turnContextBlock?: string;
  /** Continue from the persisted trailing user row instead of appending it again. */
  resumeLastUserMessage?: boolean;
  recoveryMessage?: string;
  recoveryReason?: string;
  verifyChanges?: boolean;
  requireVisibleReply?: boolean;
  /** Optional storage provider for stateless/diskless Cloud Brain execution (ADR 0004). */
  brainStorage?: BrainStorageProvider;
  /** Optional workspace instruction/revision provider (defaults to local FS RepositoryInstructions). */
  workspaceContextSource?: WorkspaceContextSource;
  /** Skip local ~/.xopc disk reads/writes and local git checkpointing (ADR 0004). */
  diskless?: boolean;
  /** Optional per-request API key resolver for multi-tenant Brain workers. */
  resolveApiKey?: (providerId: string) => Promise<string | undefined>;
  /** Optional custom LLM stream function override. */
  streamFn?: Agent['streamFunction'];
  /** Optional isolated session runner pool (defaults to process-wide pool). */
  sessionRunnerPool?: EmbeddedSessionRunnerPool;
};

export type RunXopcEmbeddedTurnResult = {
  terminationReason?: import('../orchestration/run-termination.js').AgentTerminationReason;
  ok: boolean;
  stopReason?: 'browser_assistance_required' | 'connection_required' | 'clarification_required' | 'secret_request_required' | 'policy_limit' | 'response_truncated';
  /** False for harness failures that must not trigger another model attempt. */
  retryable?: boolean;
  errorMessage?: string;
  lastAssistantText?: string;
};
