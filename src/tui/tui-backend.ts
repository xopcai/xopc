import type { ClarificationResponseCommand } from '@xopcai/gateway-contract';

import type { TuiManagementCommand } from './tui-management.js';
import type { TuiCapability, TuiCapabilityKind } from './tui-capabilities.js';
import type { ChildRunView } from '../agent/orchestration/child-run-monitor.js';
import type { TuiClarification } from './tui-clarification.js';
import type { SessionInteractionPolicy } from '../agent/session/interaction-policy.js';
import type { TuiJob, TuiHistoryMatch } from './backend-services.js';
import type { ClientHistoryMessage } from '../session/client-history.js';
import type { SessionTimelineItem } from '../session/transcript-outline.js';
import type { ExportFormat } from '../session/types.js';
import type { ReviewContext } from '../review/review-git.js';
import type { SessionInfo, TuiEventSource } from './tui-types.js';
import type { TuiChatInputDelivery, TuiChatInputState } from './tui-chat-input-state.js';
import type { TuiSideChatMessage } from './side-chat-store.js';
import type { TuiRewindCheckpoint, TuiRewindMode, TuiRewindResult } from './rewind-service.js';
import type { TurnCheckpointDiff } from '../agent/external/checkpoint.js';
import type { ProjectStatus } from '../projects/types.js';

export type { TuiChatInput, TuiChatInputDelivery, TuiChatInputState, TuiChatInputStatus } from './tui-chat-input-state.js';
export type { TuiSideChatMessage } from './side-chat-store.js';
export type { TuiRewindCheckpoint, TuiRewindMode, TuiRewindResult } from './rewind-service.js';
export { countPendingChatInputs } from './tui-chat-input-state.js';

/** Options for sending a chat message. */
export interface ChatSendOptions {
  conversationId: string;
  message: string;
  attachments?: TuiInboundAttachment[];
  thinking?: string;
}

export interface TuiInboundAttachment {
  id?: string;
  type: string;
  mimeType?: string;
  data?: string;
  name?: string;
  size?: number;
  uri?: string;
}

/** Event from an agent run or gateway topic. */
export interface TuiEvent {
  event: string;
  data: unknown;
  source?: TuiEventSource;
}

export interface TuiComposerHistoryItem {
  conversationId: string;
  id: number;
  text: string;
  createdAt: number;
}

/** Minimal session list item. */
export interface TuiSessionItem {
  agentId?: string;
  sourceChannel?: string;
  key: string;
  updatedAt?: number | null;
  model?: string | null;
  totalTokens?: number | null;
  displayName?: string;
  messageCount?: number;
  forkedFromConversationId?: string;
  cwd?: string;
}

export interface TuiAgentInfo {
  id: string;
  enabled: boolean;
  displayName?: string;
}

/** Model choice for the selector overlay. */
export interface TuiModelChoice {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
}

export interface TuiSessionStats {
  totalMessages: number;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  contextRows: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

export interface TuiHistoryWindow {
  messages: HistoryMessage[];
  startRowNumber: number;
  endRowNumber: number;
  totalRows: number;
}

export type TuiExportFormat = ExportFormat | 'html';

export interface TuiCompactionResult {
  compacted: boolean;
  summary?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  transcriptSummary?: string;
}

export interface TuiBranchSummary {
  sourceConversationId: string;
  targetConversationId: string;
  rowCount: number;
  entryId?: string;
  restoredText?: string;
}

export type TuiShareAudience = 'friend' | 'colleague' | 'public';
export type TuiShareMode = 'auto' | 'force-file' | 'force-site' | 'force-zip';

export interface TuiShareRequest {
  path: string;
  audience?: TuiShareAudience;
  mode?: TuiShareMode;
  title?: string;
  description?: string;
}

export interface TuiShareResult {
  kind: string;
  shareUrl: string;
  title?: string;
  description?: string;
  thumbnailUrl?: string;
  reachability?: string;
  reachabilityHint?: string | null;
  expiresAt?: string;
  maxViews?: number | null;
  routingReason?: string;
  routingHint?: string;
}

export interface TuiStartupResources {
  context: string[];
  skills: string[];
  connectors: string[];
}

export interface TuiWorkspaceFileSearchEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface TuiStartupProjectResult {
  project: {
    id: string;
    name: string;
    defaultAgentId?: string;
    workspaceRoot?: string;
  } | null;
  created?: boolean;
  reason?: 'exact' | 'contained' | 'auto_created';
}

export type TuiProjectStatus = ProjectStatus;

export interface TuiProjectSummary {
  id: string;
  slug: string;
  name: string;
  status: TuiProjectStatus;
  defaultAgentId?: string | null;
  workspaceRoot?: string;
  description?: string;
  brief?: string;
  sessionCount?: number;
  taskCount?: number;
  activeTaskCount?: number;
}

export interface TuiCreateProjectInput {
  name?: string;
  workspaceRoot?: string;
  projectKind?: string;
  defaultAgentId?: string;
}

export interface TuiJobStreamSnapshot {
  data: string;
  offset: number;
  cols: number;
  rows: number;
  status: string;
}

export interface TuiJobStreamCallbacks {
  onSnapshot?: (snapshot: TuiJobStreamSnapshot) => void;
  onOutput: (chunk: string, offset?: number) => void;
  onExit?: (info: { status: string; exitCode: number | null }) => void;
  onError?: (message: string) => void;
}

export interface TuiJobStreamSession {
  write: (data: string) => void | Promise<void>;
  resize: (cols: number, rows: number) => void | Promise<void>;
  close: () => void;
  done: Promise<void>;
}

/** Read-only transcript tree row for current-session navigation/inspection. */
export interface TuiTranscriptTreeEntry {
  id: string;
  parentId?: string;
  depth: number;
  label: string;
  role?: string;
  userLabel?: string;
  labelTimestamp?: string;
  turn: number;
  preview?: string;
  contentText?: string;
  toolCallPreview?: string;
  createdAt?: string;
  isOnActivePath?: boolean;
  isCurrentLeaf?: boolean;
}

/**
 * Abstraction over the realtime gateway or embedded agent backend.
 *
 * Both implementations expose the same surface so the TUI core stays
 * transport-agnostic.
 */

/** Lifecycle and transport connectivity hooks for a TUI backend. */
export interface TuiBackendLifecycle {
  /** Connection metadata (for header display). */
  readonly connectionLabel: string;

  /** Lifecycle callbacks wired by the TUI. */
  onEvent?: (evt: TuiEvent) => void;
  onConnected?: () => void;
  onDisconnected?: (reason: string) => void;
  /** Realtime sequence gap. */
  onGap?: (info: { expected: number; received: number }) => void;

  /** Start the backend connection or embedded agent service. */
  start(): void;

  /** Stop the backend. */
  stop(): void | Promise<void>;

  /** Current active chat abort signal, if a run is in progress. */
  getActiveSignal?(): AbortSignal | undefined;
}

/** Chat execution, steering, clarification, and side-chat client contract. */
export interface TuiRunClient {
  /** Composer history for one conversation, shared across its clients. */
  getComposerInputHistory(conversationId: string): Promise<TuiComposerHistoryItem[]>;
  getComposerDraftDirectory(): Promise<string>;

  /** Persist one submitted chat input. */
  recordComposerInputHistory(conversationId: string, text: string): Promise<TuiComposerHistoryItem>;

  /** Send a chat message, returns the run id. */
  sendChat(opts: ChatSendOptions): Promise<{ runId: string }>;

  /** Reattach to a live gateway/webchat run when the original response stream stalled. */
  resumeChat?(opts: { conversationId: string; runId: string }): Promise<{ ok: boolean; reason?: string }>;

  /** Abort an active run. */
  abortChat(opts: { conversationId: string; runId: string }): Promise<{ ok: boolean }>;

  /** Inject steering text into an active run (tool-boundary delivery). */
  submitChatInput(opts: { conversationId: string; message: string; delivery: TuiChatInputDelivery }): Promise<{
    ok: boolean;
    effectiveDelivery?: TuiChatInputDelivery;
    state?: TuiChatInputState;
  }>;
  getChatInputState(conversationId: string): Promise<TuiChatInputState>;
  updateChatInput(opts: {
    conversationId: string;
    inputId: string;
    version: number;
    content: string;
  }): Promise<{ ok: boolean; state?: TuiChatInputState }>;
  removeChatInput(opts: {
    conversationId: string;
    inputId: string;
    version: number;
  }): Promise<{ ok: boolean; state?: TuiChatInputState }>;

  getClarification(conversationId: string): Promise<TuiClarification | null>;
  submitClarification(conversationId: string, requestId: string, command: ClarificationResponseCommand): Promise<void>;

  /** Ask a side question using this session as read-only background. */
  sideQuery(
    conversationId: string,
    question: string,
    options?: { signal?: AbortSignal; onDelta?: (text: string) => void; persist?: boolean },
  ): Promise<{ text: string; error?: string }>;

  /** Read backend-persisted side conversation history for a session. */
  getSideHistory?(conversationId: string): Promise<TuiSideChatMessage[]>;

  /** Clear backend-persisted side conversation history for a session. */
  clearSideHistory?(conversationId: string): Promise<void>;
}

/** Workspace, git diff/review, project binding, and interaction policy contract. */
export interface TuiWorkspaceClient {
  /** Resolve or create the project implied by the TUI launch workspace. */
  resolveStartupProject?(opts: {
    workspacePath: string;
    conversationId: string;
    agentId: string;
    autoCreate?: boolean;
  }): Promise<TuiStartupProjectResult>;

  /** Load startup resources shown in `/start` and initial help. */
  getStartupResources?(conversationId: string): Promise<TuiStartupResources>;

  /** Re-evaluate project-scoped resources after a local trust decision changes. */
  refreshWorkspaceTrust?(): void | Promise<void>;

  /** Fuzzy search files in this session's effective workspace. */
  searchWorkspaceFiles?(
    conversationId: string,
    query: string,
    options?: { limit?: number },
  ): Promise<TuiWorkspaceFileSearchEntry[]>;

  /** Load git branches/commits/status for the interactive review launcher. */
  getReviewContext?(conversationId: string): Promise<ReviewContext>;

  getInteractionPolicy(conversationId: string): Promise<SessionInteractionPolicy>;
  setInteractionPolicy(conversationId: string, policy: SessionInteractionPolicy): Promise<SessionInteractionPolicy>;
  getWorkspaceDiff(conversationId: string): Promise<string>;

  listProjects?(options?: { status?: TuiProjectStatus; limit?: number }): Promise<TuiProjectSummary[]>;
  getProject?(idOrSlug: string): Promise<TuiProjectSummary | null>;
  createProject?(input: TuiCreateProjectInput): Promise<TuiProjectSummary>;
  updateProject?(
    projectId: string,
    patch: { status?: TuiProjectStatus; defaultAgentId?: string | null },
  ): Promise<TuiProjectSummary>;
  attachSessionProject?(conversationId: string, projectId: string): Promise<void>;
  detachSessionProject?(conversationId: string, projectId: string): Promise<void>;
  listProjectSessions?(projectId: string, limit?: number): Promise<string[]>;
  listProjectTasks?(projectId: string, limit?: number): Promise<Array<{ id: string; status: string; title: string }>>;
}

/** Background PTY jobs and delegated subagent monitoring contract. */
export interface TuiJobClient {
  listSubagents(conversationId: string): Promise<ChildRunView[]>;
  getSubagent(conversationId: string, id: string): Promise<ChildRunView>;
  steerSubagent(conversationId: string, id: string, text: string): Promise<void>;
  resumeSubagent(conversationId: string, id: string, text: string): Promise<void>;
  getSubagentTranscript(conversationId: string, id: string): Promise<string>;
  stopSubagent(conversationId: string, id: string): Promise<void>;

  listJobs(conversationId: string): Promise<TuiJob[]>;
  getJob(conversationId: string, id: string): Promise<TuiJob>;
  resizeJob(conversationId: string, id: string, cols: number, rows: number): Promise<void>;
  stopJob(conversationId: string, id: string): Promise<void>;
  writeJob(conversationId: string, id: string, text: string): Promise<void>;
  attachJobStream?(
    conversationId: string,
    id: string,
    callbacks: TuiJobStreamCallbacks,
  ): Promise<TuiJobStreamSession>;
}

/** Models, agents, MCP, skills, plugins, and worktree management contract. */
export interface TuiCapabilityClient {
  manageCapability(conversationId: string, command: TuiManagementCommand): Promise<unknown>;
  listCapabilities(conversationId: string, kind: TuiCapabilityKind): Promise<TuiCapability[]>;

  /** List agents available for TUI agent switching. */
  listAgents(): Promise<TuiAgentInfo[]>;

  /** Persist the default agent for fresh TUI sessions. */
  setTuiDefaultAgent?(agentId: string): Promise<{ agentId: string }>;

  /** List available models. */
  listModels(): Promise<TuiModelChoice[]>;

  /** Refresh dynamic model catalogs after credentials change. */
  refreshModels?(): Promise<void>;
}

/** Session lifecycle, transcript history, tree/fork, export/import, and sharing contract. */
export interface TuiSessionClient {
  /** Load chat history for a session. */
  loadHistory(opts: {
    conversationId: string;
    limit?: number;
  }): Promise<{ messages: HistoryMessage[] }>;

  /** Load a bounded transcript window around a persisted row number. */
  loadHistoryWindow?(opts: {
    conversationId: string;
    rowNumber: number;
    before?: number;
    after?: number;
  }): Promise<TuiHistoryWindow>;

  /** Load current transcript rows as a tree-shaped list. */
  loadTranscriptTree(conversationId: string): Promise<TuiTranscriptTreeEntry[]>;

  /** Load current transcript rows as timeline items for turn navigation. */
  loadTimeline(conversationId: string): Promise<SessionTimelineItem[]>;

  /** Compute transcript message/token statistics. */
  getSessionStats(conversationId: string): Promise<TuiSessionStats>;

  searchHistory(conversationId: string, query: string): Promise<TuiHistoryMatch[]>;

  /** List sessions. */
  listSessions(options?: { archived?: boolean }): Promise<TuiSessionItem[]>;

  /** Fetch session info (model, tokens, thinking). */
  getSessionInfo(conversationId: string): Promise<SessionInfo>;
  createConversation(agentId: string, conversationId?: string): Promise<string>;

  /** Reset / create new session. */
  resetSession(conversationId: string): Promise<void>;

  /** Rename session display name. */
  renameSession(conversationId: string, name: string): Promise<{ ok: boolean }>;

  restoreSession(conversationId: string): Promise<void>;
  archiveSession(conversationId: string): Promise<void>;

  /** Delete session and transcript. */
  deleteSession(conversationId: string): Promise<{ ok: boolean }>;

  /** Patch session settings (e.g. model). */
  patchSession(
    conversationId: string,
    patch: Record<string, unknown>,
  ): Promise<void>;

  /** Compact session transcript (returns whether compaction ran). */
  compactSession(
    conversationId: string,
    options?: { force?: boolean; instructions?: string },
  ): Promise<TuiCompactionResult>;

  /** Export a session transcript. */
  exportSession(conversationId: string, format: ExportFormat): Promise<string>;

  /** Import an xopc JSON session export into a new session key. */
  importSession(
    targetConversationId: string,
    jsonContent: string,
  ): Promise<{ conversationId: string; rowCount: number }>;

  /** Create a share link for a workspace file/folder/site artifact. */
  createShare(
    conversationId: string,
    request: TuiShareRequest,
    options?: { agentId?: string },
  ): Promise<TuiShareResult>;

  /** Fork one session transcript into a new session key. */
  forkSession(
    sourceConversationId: string,
    targetConversationId: string,
  ): Promise<{ conversationId: string; rowCount: number }>;

  /** Fork one session transcript through a selected transcript-tree entry. */
  forkSessionAt(
    sourceConversationId: string,
    targetConversationId: string,
    entryId: string,
  ): Promise<{ conversationId: string; rowCount: number }>;

  /** Append or clear a label for a transcript entry. */
  setTranscriptLabel(
    conversationId: string,
    entryId: string,
    label: string | undefined,
  ): Promise<{ ok: boolean }>;

  /** List rewindable user turns and Git workspace checkpoint availability. */
  listCheckpoints?(conversationId: string): Promise<TuiRewindCheckpoint[]>;

  /** Read unified diff for a specific turn checkpoint. */
  getCheckpointDiff?(
    conversationId: string,
    turnId: string,
  ): Promise<{ hasBefore: boolean; hasAfter: boolean; diff: TurnCheckpointDiff | null }>;

  /** Rewind conversation transcript, workspace files, or both to a prior turn checkpoint. */
  rewindSession?(
    conversationId: string,
    options: { userRoundIndex: number; turnId?: string; mode: TuiRewindMode },
  ): Promise<TuiRewindResult>;
}

/** Extension and local shell persistence hooks on the session transcript. */
export interface TuiExtensionPersistenceClient {
  /** Append extension state for replay by TUI extension sessionManager APIs. */
  appendCustomEntry(
    conversationId: string,
    customType: string,
    data?: unknown,
  ): Promise<{ ok: boolean }>;

  /** Append a visible extension custom message. */
  appendCustomMessage(
    conversationId: string,
    message: {
      customType: string;
      content?: string | unknown[];
      display?: boolean;
      details?: unknown;
    },
  ): Promise<{ ok: boolean }>;

  /** Persist a local TUI shell execution for replay and optional LLM context. */
  appendBashExecution(
    conversationId: string,
    entry: {
      command: string;
      output?: string;
      exitCode?: number | null;
      signal?: string | null;
      excludeFromContext?: boolean;
      truncated?: boolean;
      fullOutputPath?: string;
    },
  ): Promise<{ ok: boolean }>;
}

/**
 * Unified transport-agnostic TUI backend composed from 6 domain clients.
 */
export interface TuiBackend
  extends TuiBackendLifecycle,
    TuiSessionClient,
    TuiRunClient,
    TuiWorkspaceClient,
    TuiJobClient,
    TuiCapabilityClient,
    TuiExtensionPersistenceClient {}

/** Explicit runtime capability matrix for Embedded vs Gateway backends. */
export interface TuiBackendCapabilities {
  readonly canResumeRun: boolean;
  readonly canResolveStartupProject: boolean;
  readonly canSearchWorkspaceFiles: boolean;
  readonly canLoadHistoryWindow: boolean;
  readonly canRefreshWorkspaceTrust: boolean;
  readonly canSetDefaultAgent: boolean;
  readonly canRefreshModels: boolean;
  readonly canStreamTerminal: boolean;
  readonly canPersistSideChat: boolean;
  readonly canManageProjects: boolean;
  readonly canRewindCheckpoints: boolean;
}

export function describeTuiBackendCapabilities(backend: TuiBackend): TuiBackendCapabilities {
  return {
    canResumeRun: typeof backend.resumeChat === 'function',
    canResolveStartupProject: typeof backend.resolveStartupProject === 'function',
    canSearchWorkspaceFiles: typeof backend.searchWorkspaceFiles === 'function',
    canLoadHistoryWindow: typeof backend.loadHistoryWindow === 'function',
    canRefreshWorkspaceTrust: typeof backend.refreshWorkspaceTrust === 'function',
    canSetDefaultAgent: typeof backend.setTuiDefaultAgent === 'function',
    canRefreshModels: typeof backend.refreshModels === 'function',
    canStreamTerminal: typeof backend.attachJobStream === 'function',
    canPersistSideChat: typeof backend.getSideHistory === 'function',
    canManageProjects: typeof backend.listProjects === 'function',
    canRewindCheckpoints: typeof backend.rewindSession === 'function',
  };
}

/** A single message in chat history (aligned with `ClientHistoryMessage`). */
export type HistoryMessage = ClientHistoryMessage;
