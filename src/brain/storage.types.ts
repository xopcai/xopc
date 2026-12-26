import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

import type { CognitiveProfileStore } from '../agent/bootstrap/profile-store.js';
import type { CognitiveSkillStore } from '../agent/skills/skill-store.js';
import type { TranscriptStoredRow } from '../session/session-context-for-llm.js';

export type BrainToolSideEffectLevel = 'read_only' | 'idempotent' | 'reconcilable' | 'irreversible';
export type BrainToolJournalStatus = 'started' | 'completed' | 'failed' | 'skipped_by_user';

export interface BrainSessionMetadata {
  conversationId: string;
  transcriptId: string;
  agentId?: string;
  projectId?: string;
  cwd?: string;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface BrainSessionInputSnapshot {
  id: string;
  runId?: string;
  createdAtMs: number;
  clientMessageId?: string;
  origin?: {
    type: string;
    channel?: string;
  };
  restartContinuation?: {
    recoveryNote?: string;
  };
}

export interface BrainSessionStore {
  ensureSession(conversationId: string, cwd: string): Promise<BrainSessionMetadata>;
  getMetadata(conversationId: string): Promise<BrainSessionMetadata | undefined>;
  loadTranscriptRows(conversationId: string): Promise<TranscriptStoredRow[]>;
  appendTranscriptRow(conversationId: string, row: TranscriptStoredRow): Promise<void>;
  findSessionInputByRunId(conversationId: string, runId: string): Promise<BrainSessionInputSnapshot | undefined>;
}

export interface BrainInteractionPolicy {
  mode: 'default' | 'plan';
  access: 'configured' | 'read-only';
  approvalTier?: 'ask' | 'auto' | 'full';
  sandbox?: 'workspace-write' | 'unrestricted';
  network?: boolean;
}

export interface BrainResumeInput {
  content: string;
}

export interface BrainActiveClarification {
  id: string;
  kind?: string;
}

export interface BrainToolJournalEntry {
  id: string;
  conversationId: string;
  transcriptId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  sideEffectLevel: BrainToolSideEffectLevel;
  status: BrainToolJournalStatus;
  result?: unknown;
  error?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BrainTurnStateStore {
  getInteractionPolicy(conversationId: string): Promise<BrainInteractionPolicy>;
  isClarificationSuspended(conversationId: string, runId: string): Promise<boolean>;
  getActiveClarification(conversationId: string): Promise<BrainActiveClarification | undefined>;
  isSecretRequestSuspended(conversationId: string, runId: string): Promise<boolean>;
  isConnectionSuspended(conversationId: string, runId: string): Promise<boolean>;
  isTaskWaitSuspended(conversationId: string): Promise<boolean>;
  getClarificationResumeInput(conversationId: string, runId: string): Promise<BrainResumeInput | undefined>;
  getConnectionResumeInput(conversationId: string, runId: string): Promise<BrainResumeInput | undefined>;
  getSecretResumeInput(conversationId: string, runId: string): Promise<BrainResumeInput | undefined>;
  findCompletedToolJournalEntry(params: {
    conversationId: string;
    transcriptId: string;
    toolName: string;
    args: unknown;
    sinceMs: number;
  }): Promise<BrainToolJournalEntry | undefined>;
  beginToolExecutionJournal(params: {
    conversationId: string;
    transcriptId: string;
    runId: string;
    toolCallId: string;
    toolName: string;
    args: unknown;
    sideEffectLevel: BrainToolSideEffectLevel;
    preWorkspaceRev?: string;
  }): Promise<void>;
  settleToolExecutionJournal(params: {
    conversationId: string;
    transcriptId: string;
    toolCallId: string;
    status: Exclude<BrainToolJournalStatus, 'started'>;
    result?: unknown;
    error?: string;
  }): Promise<void>;
}

export interface BrainAgentRuntimeConfig {
  agentId?: string;
  thinkingLevel?: ThinkingLevel;
  cloudCreditLimitPerRunMicro?: string;
  responseLanguage?: string;
  /** Tool names explicitly denied for this agent (prevents delegation escalation). */
  deniedTools?: ReadonlySet<string>;
}

export interface BrainAgentConfigStore {
  resolveEffectiveRuntimeConfig(conversationId: string): Promise<BrainAgentRuntimeConfig | undefined>;
}

export interface BrainMemoryItem {
  id: string;
  content: string;
  score?: number;
  source?: string;
  tags?: string[];
  createdAtMs: number;
}

export interface BrainMemoryStore {
  getUserContextSummary(conversationId: string): Promise<string | undefined>;
  recall(params: {
    query: string;
    conversationId: string;
    agentId?: string;
    limit?: number;
  }): Promise<BrainMemoryItem[]>;
  write(item: Omit<BrainMemoryItem, 'id' | 'createdAtMs'>): Promise<BrainMemoryItem>;
}

export interface BrainAutomationFireClaim {
  claimed: boolean;
  fireId: string;
  status: 'pending' | 'waking' | 'queued' | 'running' | 'completed' | 'skipped' | 'failed';
}

export interface BrainAutomationStore {
  claimFire(params: {
    automationId: string;
    scheduledAtMs: number;
    idempotencyKey: string;
  }): Promise<BrainAutomationFireClaim>;
  recordFireOutcome(
    fireId: string,
    outcome: {
      status: 'completed' | 'failed' | 'skipped';
      runId?: string;
      errorMessage?: string;
    },
  ): Promise<void>;
}

/**
 * Storage abstraction for the ADR 0004 multi-tenant stateless Cloud Brain and
 * single-user local SQLite runtime.
 *
 * All methods are async so remote stores (PostgreSQL + pgvector + Redis in
 * xopc-platform) and local SQLite adapters share one contract without leaking
 * multi-tenant or database-driver details into @xopcai/xopc.
 */
export interface BrainStorageProvider {
  readonly sessions: BrainSessionStore;
  readonly turnState: BrainTurnStateStore;
  readonly agentConfig: BrainAgentConfigStore;
  readonly memory?: BrainMemoryStore;
  readonly automations?: BrainAutomationStore;
  readonly profiles?: CognitiveProfileStore;
  readonly skills?: CognitiveSkillStore;
}
