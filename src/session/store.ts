import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai/compat';

import { IdleCompactionScheduler } from '../agent/memory/idle-compaction-scheduler.js';
import type { ResolvedCompactionPolicy } from '../agent/memory/compaction-policy.js';
import type { Config } from '../config/schema.js';
import type { SessionAgentConfig } from './config-types.js';
import { resolveStateDir } from '../config/paths-state.js';
import { resolveEffectiveAgentProfile } from '../config/agent-profile.js';
import { readPostCompactionContext } from '../agent/reply/post-compaction-context.js';
import { resolveCompactionPolicy } from '../agent/memory/compaction-policy.js';
import { deleteMusicArtifact } from '../music-generation/artifact.js';
import { listMusicJobIds } from '../music-generation/repository.js';
import { deleteVideoArtifact } from '../video-generation/artifact.js';
import { deleteVideoDraft } from '../video-generation/drafts.js';
import { deleteVideoJobPlacements, listVideoJobIds } from '../video-generation/repository.js';
import { createLogger } from '../utils/logger.js';
import {
  SessionCompactor,
  type CompactionCheckpointStore,
  type CompactionConfig,
  type CompactionExecutionOptions,
  type CompactionResult,
} from '../agent/memory/compaction.js';
import { SlidingWindow, type WindowConfig } from '../agent/memory/window.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import {
  requireXopcDatabase,
  appendCompactionBoundaryIfUnchanged,
  appendTranscriptEntry,
  archiveOldSessionRecords,
  deleteSessionRecord,
  ensureSessionRecord,
  estimateTokensFromMessages,
  findMainSessionRecord,
  getSessionConfig,
  getGlobalSessionStats,
  getSessionMetadata,
  getTranscriptSyncState,
  findConversationIdByTranscriptId,
  listCompactionBoundaries,
  listSessionMetadata,
  listSessionsByAccount,
  listSessionsByAgent,
  listSessionsByPeer,
  loadLlmMessagesForSession,
  loadTranscriptDeltaMessages,
  listTaskUpdateRunIds,
  listTaskUpdateTriggers,
  loadCompactionSourceSnapshot,
  paginateTranscriptMessages,
  loadTranscriptHistoryRowsForSession,
  loadTranscriptRowsForSession,
  patchSessionMetadata,
  readSessionTranscriptEntries,
  replaceTranscriptRows,
  resetSessionRecord,
  restoreBeforeCompactionBoundary,
  runSqliteWriteTransaction,
  searchSessionTranscript,
  setSessionConfig,
  type SessionMetadataSeed,
  type SessionTranscriptReadOptions,
  type SessionTranscriptReadResult,
} from '../storage/sqlite/index.js';
import type { TranscriptCompactionRecord, XopcSessionTranscriptV1 } from './transcript-format.js';
import {
  buildSessionDisplayMessages,
  buildSessionContextForLlm,
  isTranscriptCompactionEntry,
  isRuntimeOnlyTranscriptMessage,
  mergeLlmMessagesPreservingContextRows,
  transcriptRowsFromJsonArray,
  type TranscriptStoredRow,
  type XopcTranscriptContextEntry,
  type XopcTranscriptCustomMessageEntry,
  type XopcTranscriptCustomStateEntry,
} from './session-context-for-llm.js';
import type {
  SessionMetadata,
  SessionDetail,
  SessionListQuery,
  PaginatedResult,
  GlobalSessionStats,
  ExportFormat,
  SessionExport,
  SessionTranscriptSummary,
  CompactionBoundarySummary,
} from './types.js';
import { SessionStatus } from './types.js';
import type { Message } from './types.js';
import type { SessionTranscriptUpdate } from './transcript-events.js';
import { isAppendOnlyLlmTranscriptMessage } from './transcript-stats.js';
import { transcriptRowsToClientHistory } from './client-history.js';
import { compactHistory } from './compact-history.js';
import { backfillStructuredTurnOutcomes } from './turn-outcome-projector.js';
import { computeTranscriptUserRoundDeleteRange } from './user-round-delete.js';
import type { SessionFindResult } from './session-find.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, canResumeAfterModelFailure } from '../agent/orchestration/turn-recovery.js';
import { archiveFailedModelAttempts } from '../storage/sqlite/transcript-repository.js';

const log = createLogger('SessionStore');

const INDEX_VERSION = '1.0';

export interface SessionStoreOptions {
  config: Config;
}

export interface SessionCompactionHooks {
  before?: (event: {
    conversationId: string;
    messageCount: number;
    tokenCount: number;
  }) => Promise<void> | void;
  after?: (event: {
    conversationId: string;
    messageCount: number;
    tokenCount: number;
    compactedCount: number;
  }) => Promise<void> | void;
}

type SessionCompactionHookEvent = {
  conversationId: string;
  messageCount: number;
  tokenCount: number;
  compactedCount?: number;
};

export type ModelFallbackPreparation = 'prompt' | 'resume' | 'unsafe';

export interface ForkSessionAtTurnOptions {
  targetKey: string;
  lastTurnId: string;
  targetMetadata: SessionMetadataSeed;
}

export interface ForkSessionResult {
  conversationId: string;
  rowCount: number;
  lastTurnId?: string;
}

export interface CreateSessionFromRowsOptions {
  targetKey: string;
  cwd: string;
  metadata: SessionMetadataSeed & { agentId: string };
  rows: TranscriptStoredRow[];
  config?: SessionAgentConfig;
}

function isTranscriptMessageRole(row: TranscriptStoredRow | undefined, role: string): boolean {
  return !!row && typeof row === 'object' && 'role' in row && row.role === role;
}

function isErrorAssistantRow(row: TranscriptStoredRow | undefined, includeAborted = false): boolean {
  if (!isTranscriptMessageRole(row, 'assistant')) return false;
  const stopReason = (row as { stopReason?: unknown }).stopReason;
  return stopReason === 'error' || (includeAborted && stopReason === 'aborted');
}

function transcriptPrefixMatches(
  expected: readonly TranscriptStoredRow[],
  current: readonly TranscriptStoredRow[],
): boolean {
  if (current.length < expected.length) return false;
  return expected.every((row, index) => JSON.stringify(row) === JSON.stringify(current[index]));
}

export interface PreparedCompaction {
  conversationId: string;
  snapshot: NonNullable<ReturnType<typeof loadCompactionSourceSnapshot>>;
  result: CompactionResult;
}

const COMPACT_HISTORY_MAX_RAW_ROWS = 400;
const COMPACT_HISTORY_MAX_BYTES = 1_500_000;

export type HistorySyncMode = 'snapshot' | 'delta' | 'unchanged';

interface ParsedSyncToken {
  transcriptId: string;
  revision: number;
  count: number;
  bytes: number;
  reactionStamp: string;
}

function formatHistorySyncToken(state: {
  transcriptId: string;
  revision: number;
  count: number;
  bytes: number;
  reactionStamp: string;
}): string {
  return `v1:${state.transcriptId}:${state.revision}:${state.count}:${state.bytes}:${state.reactionStamp}`;
}

function parseHistorySyncToken(raw: string | undefined): ParsedSyncToken | null {
  if (!raw || raw.length > 256 || !raw.startsWith('v1:')) return null;
  const parts = raw.split(':');
  if (parts.length !== 6) return null;
  const [, transcriptId, revRaw, countRaw, bytesRaw, reactionStamp] = parts;
  if (!transcriptId || !reactionStamp) return null;
  const revision = Number(revRaw);
  const count = Number(countRaw);
  const bytes = Number(bytesRaw);
  if (!Number.isSafeInteger(revision) || revision < 0
    || !Number.isSafeInteger(count) || count < 0
    || !Number.isSafeInteger(bytes) || bytes < 0) return null;
  return { transcriptId, revision, count, bytes, reactionStamp };
}

export class SessionStore {
  readonly idleCompaction = new IdleCompactionScheduler();
  private window: SlidingWindow;
  private compactor: SessionCompactor;
  private compactionHooks: SessionCompactionHooks = {};
  private readonly compactionTails = new Map<string, Promise<void>>();
  private readonly mutationTails = new Map<string, Promise<void>>();

  private compactionCheckpoint(key: string): CompactionCheckpointStore {
    const state = new DurableState<unknown>('session-compaction-progress', key);
    return {
      load: () => state.get('active'),
      save: (checkpoint) => state.set('active', checkpoint),
      clear: () => { state.delete('active'); },
    };
  }

  private clearCompactionCheckpoint(
    key: string,
    checkpoint: CompactionCheckpointStore = this.compactionCheckpoint(key),
  ): void {
    try {
      checkpoint.clear();
    } catch (err) {
      log.warn({ err, conversationId: key, phase: 'checkpoint_clear' }, 'Compaction checkpoint cleanup failed');
    }
  }

  constructor(
    private options: SessionStoreOptions,
    windowConfig?: Partial<WindowConfig>,
    compactionConfig?: Partial<CompactionConfig>,
  ) {
    this.window = new SlidingWindow(windowConfig);
    this.compactor = new SessionCompactor({ ...resolveCompactionPolicy(options.config), ...compactionConfig });
  }

  /** Refresh policy for subsequent compactions without changing an in-flight request. */
  updateConfig(config: Config): void {
    this.idleCompaction.cancelAll();
    this.options = { ...this.options, config };
    this.compactor = new SessionCompactor(resolveCompactionPolicy(config));
  }

  setCompactionHooks(hooks: SessionCompactionHooks): void {
    this.compactionHooks = hooks;
  }

  private async runCompactionHook(
    phase: 'before' | 'after',
    event: SessionCompactionHookEvent,
  ): Promise<void> {
    try {
      if (phase === 'before') {
        await this.compactionHooks.before?.(event);
      } else {
        await this.compactionHooks.after?.({
          ...event,
          compactedCount: event.compactedCount ?? 0,
        });
      }
    } catch (err) {
      log.warn(
        { err, phase, conversationId: event.conversationId },
        `Session compaction ${phase} hook failed`,
      );
    }
  }

  private resolveWorkspaceCwd(conversationId: string, seed?: SessionMetadataSeed): string {
    const existing = getSessionMetadata(conversationId);
    const agentId = existing?.agentId ?? seed?.agentId ?? seed?.routing?.agentId;
    if (!agentId) throw new Error(`Conversation not found: ${conversationId}`);
    return resolveEffectiveAgentProfile(agentId).resolvedWorkspacePath;
  }

  private async runStoreMutation<T>(conversationId: string, fn: () => Promise<T> | T): Promise<T> {
    const scopeKey = conversationId.trim() || '__global__';
    const previous = this.mutationTails.get(scopeKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.mutationTails.set(scopeKey, current);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.mutationTails.get(scopeKey) === current) {
        this.mutationTails.delete(scopeKey);
      }
    }
  }

  private async runCompactionExclusive<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.compactionTails.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.compactionTails.set(conversationId, current);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.compactionTails.get(conversationId) === current) {
        this.compactionTails.delete(conversationId);
      }
    }
  }

  async initialize(): Promise<void> {
    requireXopcDatabase();
    log.debug('Session store initialized (SQLite)');
  }

  getSessionsRoot(): string {
    return resolveStateDir();
  }

  async resolveTranscriptPath(
    conversationId: string,
    options?: { metadata?: SessionMetadataSeed },
  ): Promise<{ transcriptId: string; conversationId: string }> {
    requireXopcDatabase();
    const cwd = this.resolveWorkspaceCwd(conversationId, options?.metadata);
    const meta = ensureSessionRecord(conversationId, cwd, options?.metadata);
    return { transcriptId: meta.transcriptId!, conversationId };
  }

  async appendTranscriptMessage(
    conversationId: string,
    message: AgentMessage,
    options?: { metadata?: SessionMetadataSeed },
  ): Promise<void> {
    return this.runStoreMutation(conversationId, () => {
      requireXopcDatabase();
      return runSqliteWriteTransaction(() => {
        const cwd = this.resolveWorkspaceCwd(conversationId, options?.metadata);
        ensureSessionRecord(conversationId, cwd, options?.metadata);
        appendTranscriptEntry(conversationId, message);
      });
    });
  }

  async getByAgent(agentId: string): Promise<SessionMetadata[]> {
    requireXopcDatabase();
    return listSessionsByAgent(agentId);
  }

  async getByAccount(accountId: string): Promise<SessionMetadata[]> {
    requireXopcDatabase();
    return listSessionsByAccount(accountId);
  }

  async getByPeer(peerKind: string, peerId: string): Promise<SessionMetadata[]> {
    requireXopcDatabase();
    return listSessionsByPeer(peerKind, peerId);
  }

  async getMainSession(channel: string, accountId: string): Promise<SessionMetadata | null> {
    requireXopcDatabase();
    return findMainSessionRecord(channel, accountId);
  }

  async refreshIndex(): Promise<void> {
    /* no-op: SQLite is authoritative */
  }

  async list(query: SessionListQuery = {}): Promise<PaginatedResult<SessionMetadata>> {
    requireXopcDatabase();
    return listSessionMetadata(query);
  }

  async get(
    key: string,
    options?: { includeTranscriptSummary?: boolean; includeTranscriptRows?: boolean },
  ): Promise<SessionDetail | null> {
    const metadata = await this.getMetadata(key);
    if (!metadata) {
      return null;
    }
    const messages = await this.loadDisplayMessages(key);
    return this.buildSessionDetail(key, metadata, messages, options);
  }

  async getMessagePage(
    key: string,
    options: {
      offset?: number;
      limit?: number;
      before?: string;
      includeTranscriptSummary?: boolean;
      includeTranscriptRows?: boolean;
      includeContextRows?: boolean;
      compact?: boolean;
      alignTailToUser?: boolean;
      syncToken?: string;
    } = {},
  ): Promise<{
    session: SessionDetail;
    pagination: {
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
      before?: string;
      nextBeforeCursor?: string;
      revision?: number;
      syncMode?: HistorySyncMode;
      syncToken?: string;
    };
  } | null> {
    const metadata = await this.getMetadata(key);
    if (!metadata) {
      return null;
    }

    const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));
    const parsedBefore =
      options.before === undefined ? undefined : parseHistoryBeforeIndex(options.before);
    const hasBeforeCursor = parsedBefore !== undefined;

    if (options.includeContextRows) {
      const startsNewBubbleTurnIds = listTaskUpdateRunIds(key);
      const taskUpdateTriggers = listTaskUpdateTriggers(key);
      const isAssistant = metadata.customData?.assistant === true;
      const projectPage = (rows: TranscriptStoredRow[], rowNumberOffset: number) => {
        const history = transcriptRowsToClientHistory(rows, {
          rowNumberOffset,
          startsNewBubbleTurnIds,
          taskUpdateTriggers,
        });
        return options.compact ? compactHistory(history, isAssistant) : history;
      };

      const canDeltaSync = options.compact === true && !hasBeforeCursor && offset === 0;
      const parsedToken = canDeltaSync ? parseHistorySyncToken(options.syncToken) : null;
      const syncState = canDeltaSync
        ? getTranscriptSyncState(key, {
            includeContext: true,
            upToSeq: parsedToken?.revision,
          })
        : null;
      const currentSyncToken = syncState ? formatHistorySyncToken(syncState) : undefined;

      if (
        canDeltaSync &&
        parsedToken &&
        syncState &&
        parsedToken.transcriptId === syncState.transcriptId &&
        parsedToken.count === syncState.prefixCount &&
        parsedToken.bytes === syncState.prefixBytes &&
        parsedToken.reactionStamp === syncState.reactionStamp
      ) {
        if (parsedToken.revision === syncState.revision) {
          return {
            session: {
              ...metadata,
              messages: [],
              ...(options.includeTranscriptRows ? { transcriptRows: await this.loadTranscriptRows(key) } : {}),
            },
            pagination: {
              total: syncState.count,
              limit,
              offset,
              hasMore: false,
              revision: syncState.revision,
              syncMode: 'unchanged',
              syncToken: currentSyncToken,
            },
          };
        }

        if (syncState.revision > parsedToken.revision) {
          const delta = loadTranscriptDeltaMessages(key, {
            afterSeq: parsedToken.revision,
            maxRows: COMPACT_HISTORY_MAX_RAW_ROWS,
            includeContext: true,
            excludeVoiceConversation: true,
          });
          if (delta.status === 'ok') {
            const deltaMessages = projectPage(delta.rows, delta.visiblePrefixCount);
            if (Buffer.byteLength(JSON.stringify(deltaMessages), 'utf8') <= COMPACT_HISTORY_MAX_BYTES) {
              return {
                session: {
                  ...metadata,
                  messages: deltaMessages as unknown as Message[],
                  ...(options.includeTranscriptRows ? { transcriptRows: await this.loadTranscriptRows(key) } : {}),
                },
                pagination: {
                  total: delta.total,
                  limit,
                  offset,
                  hasMore: false,
                  revision: delta.revision,
                  syncMode: 'delta',
                  syncToken: currentSyncToken,
                },
              };
            }
          }
        }
      }

      const alignTailToUser = options.alignTailToUser === true && !options.compact && !hasBeforeCursor && offset === 0;
      const page = paginateTranscriptMessages(key, {
        limit,
        offset: hasBeforeCursor ? undefined : offset,
        beforeIndex: hasBeforeCursor ? parsedBefore : undefined,
        includeContext: true,
        excludeVoiceConversation: true,
        userTurns: options.compact,
        alignTailToUser,
        maxRows: options.compact ? COMPACT_HISTORY_MAX_RAW_ROWS : (alignTailToUser ? 250 : undefined),
        skipLlmMessages: true,
      });
      const endIndex = hasBeforeCursor
        ? Math.min(page.total, Math.max(0, parsedBefore!))
        : Math.max(0, page.total - offset);
      let startIndex = Math.max(0, endIndex - page.rows.length);
      let messages = projectPage(page.rows, startIndex);
      if (
        options.compact &&
        page.rows.length > 1 &&
        Buffer.byteLength(JSON.stringify(messages), 'utf8') > COMPACT_HISTORY_MAX_BYTES
      ) {
        let low = 1;
        let high = page.rows.length - 1;
        let bestTrim = high;
        let bestMessages = projectPage(page.rows.slice(high), startIndex + high);
        while (low <= high) {
          const mid = (low + high) >> 1;
          const candidate = projectPage(page.rows.slice(mid), startIndex + mid);
          if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= COMPACT_HISTORY_MAX_BYTES) {
            bestTrim = mid;
            bestMessages = candidate;
            high = mid - 1;
          } else {
            low = mid + 1;
          }
        }
        startIndex += bestTrim;
        messages = bestMessages;
      }
      const session: SessionDetail = {
        ...metadata,
        messages: messages as unknown as Message[],
        ...(options.includeTranscriptRows ? { transcriptRows: await this.loadTranscriptRows(key) } : {}),
      };
      const nextBeforeCursor = startIndex > 0 ? String(startIndex) : undefined;
      return {
        session,
        pagination: {
          total: page.total,
          limit,
          offset,
          hasMore: startIndex > 0,
          ...(hasBeforeCursor ? { before: String(endIndex) } : {}),
          ...(nextBeforeCursor ? { nextBeforeCursor } : {}),
          revision: page.revision,
          ...(canDeltaSync ? { syncMode: 'snapshot' as const, ...(currentSyncToken ? { syncToken: currentSyncToken } : {}) } : {}),
        },
      };
    }

    const displayMessages = await this.loadDisplayMessages(key);
    const page = this.paginateDisplayMessages(displayMessages, {
      limit,
      offset: hasBeforeCursor ? undefined : offset,
      beforeIndex: hasBeforeCursor ? parsedBefore : undefined,
    });

    const session = await this.buildSessionDetail(key, metadata, page.messages, options);
    const nextBeforeCursor = page.startIndex > 0 ? String(page.startIndex) : undefined;

    return {
      session,
      pagination: {
        total: page.total,
        limit,
        offset,
        hasMore: hasBeforeCursor ? page.startIndex > 0 : offset + limit < page.total,
        ...(hasBeforeCursor ? { before: String(page.endIndex) } : {}),
        ...(nextBeforeCursor ? { nextBeforeCursor } : {}),
      },
    };
  }

  private async buildSessionDetail(
    key: string,
    metadata: SessionMetadata,
    messages: AgentMessage[],
    options?: { includeTranscriptSummary?: boolean; includeTranscriptRows?: boolean },
  ): Promise<SessionDetail> {
    let transcriptSummary: SessionTranscriptSummary | undefined;
    if (options?.includeTranscriptSummary) {
      const env = await this.loadTranscriptDocument(key);
      if (env) {
        transcriptSummary = {
          id: env.id,
          version: env.version,
          createdAt: env.createdAt,
          updatedAt: env.updatedAt,
          compactionCount: env.compactions?.length ?? 0,
        };
      }
    }
    let transcriptRows: TranscriptStoredRow[] | undefined;
    if (options?.includeTranscriptRows) {
      transcriptRows = await this.loadTranscriptRows(key);
    }
    return {
      ...metadata,
      messages: this.convertMessages(messages),
      ...(transcriptSummary ? { transcriptSummary } : {}),
      ...(transcriptRows !== undefined ? { transcriptRows } : {}),
    };
  }

  async loadTranscriptRows(key: string): Promise<TranscriptStoredRow[]> {
    requireXopcDatabase();
    return loadTranscriptRowsForSession(key);
  }

  async loadTranscriptHistoryRows(key: string): Promise<TranscriptStoredRow[]> {
    requireXopcDatabase();
    return loadTranscriptHistoryRowsForSession(key);
  }

  async prepareModelFallback(
    key: string,
    rowsBeforeAttempt: readonly TranscriptStoredRow[],
    options?: { resumeTaskContinuation?: boolean; allowProviderAborted?: boolean },
  ): Promise<ModelFallbackPreparation> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const currentRows = loadTranscriptRowsForSession(key);
        if (!transcriptPrefixMatches(rowsBeforeAttempt, currentRows)) {
          return 'unsafe';
        }

        const includeAborted = options?.allowProviderAborted === true;
        const recoveryOptions = {
          allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
          allowAcknowledgedFailedTools: true,
          allowSupersededAbortedTurns: includeAborted,
        };
        const preparedRows = [...currentRows];
        let removedError = false;
        for (let index = preparedRows.length - 1; index >= rowsBeforeAttempt.length; index--) {
          if (isErrorAssistantRow(preparedRows[index], includeAborted)) {
            preparedRows.splice(index, 1);
            removedError = true;
          }
        }

        const appendedRows = preparedRows.slice(rowsBeforeAttempt.length);
        const tail = preparedRows.findLast((row) => 'role' in row && ['user', 'assistant', 'toolResult'].includes(String(row.role)));
        const onlyRecoveryMetadata = appendedRows.every((row) => 'type' in row && row.type === 'custom'
          && ['coding_run_started', 'coding_verification', 'codemode-store', 'xopc-tool-discovery-state'].includes(String((row as XopcTranscriptCustomStateEntry).customType)));
        if (removedError && options?.resumeTaskContinuation && onlyRecoveryMetadata
          && canResumeAfterModelFailure(preparedRows, recoveryOptions)) {
          archiveFailedModelAttempts(key, rowsBeforeAttempt.length, { includeAborted });
          // Re-send the host's continuation, not the original user request or a completed assistant turn.
          return 'prompt';
        }
        const canResume = (appendedRows.some((row) => isTranscriptMessageRole(row, 'user'))
          && appendedRows.filter((row) => isTranscriptMessageRole(row, 'user')).length === 1
          && (isTranscriptMessageRole(tail, 'user') || isTranscriptMessageRole(tail, 'toolResult'))
          && canResumeAfterModelFailure(preparedRows, recoveryOptions)) || (
          appendedRows.length === 1
          && isTranscriptMessageRole(appendedRows[0], 'user')
        ) || (
          removedError
          && appendedRows.length === 0
          && isTranscriptMessageRole(preparedRows.at(-1), 'user')
        ) || (
          removedError && onlyRecoveryMetadata
          && (isTranscriptMessageRole(tail, 'user') || isTranscriptMessageRole(tail, 'toolResult'))
          && canResumeAfterModelFailure(preparedRows, recoveryOptions)
        );

        if (canResume) {
          if (removedError) archiveFailedModelAttempts(key, rowsBeforeAttempt.length, { includeAborted });
          return 'resume';
        }
        if (!removedError && appendedRows.length === 0) {
          return 'prompt';
        }
        if (!removedError && appendedRows.every((row) => 'type' in row && row.type === 'custom'
          && ['coding_run_started', 'coding_verification', 'codemode-store', 'xopc-tool-discovery-state'].includes(String((row as XopcTranscriptCustomStateEntry).customType)))) {
          return 'prompt';
        }
        return 'unsafe';
      }),
    );
  }

  async getMetadata(key: string): Promise<SessionMetadata | null> {
    requireXopcDatabase();
    return getSessionMetadata(key);
  }

  async resolveKeyByTranscriptId(transcriptId: string): Promise<string | null> {
    requireXopcDatabase();
    return findConversationIdByTranscriptId(transcriptId);
  }

  async updateMetadata(key: string, updates: Partial<SessionMetadata>): Promise<void> {
    return this.runStoreMutation(key, () => {
      requireXopcDatabase();
      patchSessionMetadata(key, updates);
      log.debug({ key, updates }, 'Session metadata updated');
    });
  }

  async reset(key: string): Promise<{ transcriptId: string; previousTranscriptId: string } | null> {
    this.idleCompaction.interrupt(key);
    return this.runStoreMutation(key, () => {
      requireXopcDatabase();
      const cwd = this.resolveWorkspaceCwd(key);
      const task = resetSessionRecord(key, cwd);
      if (task) {
        deleteVideoDraft(key);
        this.clearCompactionCheckpoint(key);
        log.info({ key, ...task }, 'Session reset');
      }
      return task;
    });
  }

  async delete(key: string): Promise<boolean> {
    this.idleCompaction.interrupt(key);
    return this.runStoreMutation(key, async () => {
      requireXopcDatabase();
      const videoJobs = listVideoJobIds(key);
      const musicJobs = listMusicJobIds(key);
      const ok = deleteSessionRecord(key);
      if (ok) {
        deleteVideoDraft(key);
        deleteVideoJobPlacements(key);
        if (videoJobs.length > 0 || musicJobs.length > 0) {
          void Promise.allSettled([...videoJobs.map(deleteVideoArtifact), ...musicJobs.map(deleteMusicArtifact)]);
        }
        this.clearCompactionCheckpoint(key);
        log.info({ key }, 'Session deleted');
      }
      return ok;
    });
  }

  async deleteMany(keys: string[]): Promise<{ success: string[]; failed: string[] }> {
    const success: string[] = [];
    const failed: string[] = [];
    for (const key of keys) {
      try {
        if (await this.delete(key)) {
          success.push(key);
        } else {
          failed.push(key);
        }
      } catch {
        failed.push(key);
      }
    }
    return { success, failed };
  }

  async setStatus(key: string, status: SessionStatus): Promise<void> {
    await this.updateMetadata(key, { status });
  }

  async archive(key: string): Promise<void> {
    await this.setStatus(key, SessionStatus.ARCHIVED);
  }

  async unarchive(key: string): Promise<void> {
    await this.setStatus(key, SessionStatus.ACTIVE);
  }

  async pin(key: string): Promise<void> {
    await this.setStatus(key, SessionStatus.PINNED);
  }

  async unpin(key: string): Promise<void> {
    await this.setStatus(key, SessionStatus.ACTIVE);
  }

  async loadMessages(_key: string, _options?: { fromArchive?: boolean }): Promise<AgentMessage[]> {
    requireXopcDatabase();
    return loadLlmMessagesForSession(_key);
  }

  async loadTranscriptDocument(key: string): Promise<XopcSessionTranscriptV1 | null> {
    const metadata = await this.getMetadata(key);
    if (!metadata?.transcriptId) {
      return null;
    }
    const rows = await this.loadTranscriptRows(key);
    const compactions: TranscriptCompactionRecord[] = [];
    for (const row of rows) {
      if (isTranscriptCompactionEntry(row)) {
        compactions.push({
          at: row.at,
          baseSeq: row.baseSeq,
          plannerVersion: row.plannerVersion,
          summaryModelRef: row.summaryModelRef,
          qualityAudit: row.qualityAudit,
          handover: row.handover,
          audit: row.audit,
          summary: row.summary,
          messages: row.messages,
          firstKeptIndex: row.firstKeptIndex,
          tokensBefore: row.tokensBefore,
          tokensAfter: row.tokensAfter,
        });
      }
    }
    return {
      type: 'xopc_session_transcript',
      version: 1,
      id: metadata.transcriptId,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
      messages: rows,
      ...(compactions.length > 0 ? { compactions } : {}),
    };
  }

  async syncEmbeddedTranscriptUpdate(update: SessionTranscriptUpdate): Promise<void> {
    const conversationId = update.conversationId?.trim();
    if (!conversationId) {
      return;
    }
    return this.runStoreMutation(conversationId, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(conversationId);
        ensureSessionRecord(conversationId, cwd);

        if (update.message && isAppendOnlyLlmTranscriptMessage(update.message)) {
          appendTranscriptEntry(conversationId, update.message as AgentMessage);
        }
        if (update.customEntry) {
          appendTranscriptEntry(conversationId, { type: 'custom', ...update.customEntry });
        }
      }),
    );
  }

  async appendTranscriptContextEntry(
    key: string,
    entry: Omit<XopcTranscriptContextEntry, 'kind'> & Partial<Pick<XopcTranscriptContextEntry, 'kind'>>,
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(key);
        ensureSessionRecord(key, cwd);
        const row: XopcTranscriptContextEntry = {
          kind: 'context',
          id: typeof entry.id === 'string' ? entry.id : undefined,
          text: typeof entry.text === 'string' ? entry.text : undefined,
          data: entry.data,
          createdAt: entry.createdAt ?? new Date().toISOString(),
        };
        appendTranscriptEntry(key, row);
      }),
    );
  }

  async appendTranscriptLabelEntry(
    key: string,
    entry: { targetId: string; label?: string },
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(key);
        ensureSessionRecord(key, cwd);
        appendTranscriptEntry(key, {
          type: 'label',
          targetId: entry.targetId,
          label: entry.label?.trim() || undefined,
          timestamp: new Date().toISOString(),
        });
      }),
    );
  }

  async appendTranscriptCustomEntry(
    key: string,
    entry: { customType: string; data?: unknown },
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(key);
        ensureSessionRecord(key, cwd);
        const row: XopcTranscriptCustomStateEntry = {
          type: 'custom',
          customType: entry.customType.trim(),
          data: entry.data,
          timestamp: new Date().toISOString(),
        };
        appendTranscriptEntry(key, row);
      }),
    );
  }

  async appendTranscriptCustomMessageEntry(
    key: string,
    entry: {
      entryId?: string;
      expectedTranscriptId?: string;
      customType: string;
      content?: string | unknown[];
      display?: boolean;
      details?: unknown;
    },
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        if (entry.expectedTranscriptId && getSessionMetadata(key)?.transcriptId !== entry.expectedTranscriptId) {
          throw new Error('Voice conversation session changed');
        }
        const cwd = this.resolveWorkspaceCwd(key);
        ensureSessionRecord(key, cwd);
        const row: XopcTranscriptCustomMessageEntry = {
          role: 'custom',
          customType: entry.customType.trim(),
          content: entry.content ?? '',
          display: entry.display ?? true,
          details: entry.details,
          timestamp: Date.now(),
        };
        appendTranscriptEntry(key, row, entry.entryId ? { entryId: entry.entryId } : undefined);
      }),
    );
  }

  async appendTranscriptBashExecutionEntry(
    key: string,
    entry: {
      command: string;
      output?: string;
      exitCode?: number | null;
      signal?: string | null;
      excludeFromContext?: boolean;
      truncated?: boolean;
      fullOutputPath?: string;
    },
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(key);
        ensureSessionRecord(key, cwd);
        appendTranscriptEntry(key, {
          role: 'bashExecution',
          command: entry.command,
          output: entry.output ?? '',
          exitCode: entry.exitCode ?? null,
          signal: entry.signal ?? null,
          excludeFromContext: entry.excludeFromContext === true,
          truncated: entry.truncated === true,
          fullOutputPath: entry.fullOutputPath,
          timestamp: Date.now(),
        });
      }),
    );
  }

  async saveMessages(
    key: string,
    messages: AgentMessage[],
    options?: { metadata?: SessionMetadataSeed },
  ): Promise<void> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const cwd = this.resolveWorkspaceCwd(key, options?.metadata);
        ensureSessionRecord(key, cwd, options?.metadata);
        if (options?.metadata) patchSessionMetadata(key, options.metadata);
        const prev = loadTranscriptRowsForSession(key);
        const merged = mergeLlmMessagesPreservingContextRows(prev, messages);
        replaceTranscriptRows(key, merged);
      }),
    );
  }

  async deleteUserRound(
    key: string,
    target: number | { steerId: string },
  ): Promise<{
    deleted: number;
    removedMessages: AgentMessage[];
    remainingMessages: AgentMessage[];
  } | null> {
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const rows = loadTranscriptRowsForSession(key);
        const canonicalRows = rows.filter(
          (row) => !isTranscriptCompactionEntry(row) && !isRuntimeOnlyTranscriptMessage(row),
        );
        const range = computeTranscriptUserRoundDeleteRange(canonicalRows, target);
        if (!range) return null;

        const removedRows = canonicalRows.slice(range.startIndex, range.startIndex + range.count);
        const remainingRows = canonicalRows
          .slice(0, range.startIndex)
          .concat(canonicalRows.slice(range.startIndex + range.count));
        const removedMessages = buildSessionDisplayMessages(removedRows);
        const remainingMessages = buildSessionDisplayMessages(remainingRows);
        replaceTranscriptRows(key, remainingRows);
        return {
          deleted: removedMessages.length,
          removedMessages,
          remainingMessages,
        };
      }),
    );
  }

  /** Atomically rewind a session transcript to immediately before `targetUserRoundIndex` (0-based). */
  async rewindToUserRound(
    key: string,
    targetUserRoundIndex: number,
  ): Promise<{
    removedCount: number;
    remainingCount: number;
    removedMessages: AgentMessage[];
    remainingMessages: AgentMessage[];
    restoredPrompt?: string;
  } | null> {
    if (!Number.isInteger(targetUserRoundIndex) || targetUserRoundIndex < 0) return null;
    return this.runStoreMutation(key, () =>
      runSqliteWriteTransaction(() => {
        requireXopcDatabase();
        const rows = loadTranscriptRowsForSession(key);
        const canonicalRows = rows.filter(
          (row) => !isTranscriptCompactionEntry(row) && !isRuntimeOnlyTranscriptMessage(row),
        );
        const range = computeTranscriptUserRoundDeleteRange(canonicalRows, targetUserRoundIndex);
        if (!range) return null;

        const targetRow = canonicalRows[range.startIndex];
        const removedRows = canonicalRows.slice(range.startIndex);
        const remainingRows = canonicalRows.slice(0, range.startIndex);
        const removedMessages = buildSessionDisplayMessages(removedRows);
        const remainingMessages = buildSessionDisplayMessages(remainingRows);
        replaceTranscriptRows(key, remainingRows);

        let restoredPrompt: string | undefined;
        if (targetRow && typeof targetRow === 'object' && 'content' in targetRow) {
          const content = (targetRow as { content?: unknown }).content;
          if (typeof content === 'string') {
            restoredPrompt = content.trim() || undefined;
          } else if (Array.isArray(content)) {
            const joined = content
              .map((block) => (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text'
                ? String((block as { text?: unknown }).text ?? '')
                : ''))
              .filter(Boolean)
              .join('\n')
              .trim();
            restoredPrompt = joined || undefined;
          }
        }

        return {
          removedCount: removedMessages.length,
          remainingCount: remainingMessages.length,
          removedMessages,
          remainingMessages,
          restoredPrompt,
        };
      }),
    );
  }

  getWindowStats(messages: AgentMessage[]) {
    return this.window.getStats(messages);
  }

  async applyCompaction(
    key: string,
    result: CompactionResult,
    expectedSnapshot = loadCompactionSourceSnapshot(key),
  ): Promise<AgentMessage[]> {
    if (!expectedSnapshot) throw new Error(`Session not found: ${key}`);
    if (!result.compacted || !result.handover || !result.audit) {
      throw new Error('Cannot persist an incomplete compaction result');
    }
    const { handover, audit } = result;
    const refresh = readPostCompactionContext({
      cfg: this.options.config,
      conversationId: key,
      sectionNames: resolveCompactionPolicy(this.options.config).postCompactionSections,
    });
    // Store the model-visible refresh atomically with the exact compacted context.
    const compacted = refresh?.trim()
      ? [...result.messages, { role: 'user', content: refresh, timestamp: Date.now(), droppable: true } as AgentMessage]
      : result.messages;
    result.messages = compacted;
    if (refresh?.trim()) result.tokensAfter = this.estimateTokens(compacted);
    return this.runStoreMutation(key, async () => {
      const appended = appendCompactionBoundaryIfUnchanged(key, expectedSnapshot, {
        type: 'compaction',
        at: new Date().toISOString(),
        plannerVersion: 3,
        summaryModelRef: result.summaryModelRef ?? 'unknown',
        qualityAudit: result.qualityAudit ?? 'disabled',
        handover,
        audit,
        summary: result.summary,
        messages: compacted,
        firstKeptIndex: result.firstKeptIndex,
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
      });
      if (!appended) {
        throw new Error(`Session changed while compaction was running: ${key}`);
      }
      log.info(
        { key, tokensBefore: result.tokensBefore, tokensAfter: result.tokensAfter, keptMessages: compacted.length },
        'Session compacted',
      );
      return compacted;
    });
  }

  /** Generate against a fixed snapshot without holding the foreground compaction queue. */
  async prepareCompaction(
    key: string, model: Model<Api>, policy: ResolvedCompactionPolicy, signal: AbortSignal,
  ): Promise<PreparedCompaction> {
    signal.throwIfAborted();
    const snapshot = loadCompactionSourceSnapshot(key);
    if (!snapshot) throw new Error(`Session not found: ${key}`);
    const result = await new SessionCompactor(policy).compact(snapshot.entries, model, undefined, false, {
      conversationId: key, signal,
      // Background requests never share durable progress with foreground recovery.
    });
    signal.throwIfAborted();
    return { conversationId: key, snapshot, result };
  }

  async commitCompaction(candidate: PreparedCompaction, isCurrent: () => boolean): Promise<boolean> {
    const { conversationId, result, snapshot } = candidate;
    if (!result.compacted || !isCurrent()) return false;
    return this.runCompactionExclusive(conversationId, async () => {
      if (!isCurrent()) return false;
      const current = loadCompactionSourceSnapshot(conversationId);
      if (!current || current.transcriptId !== snapshot.transcriptId || current.lastSeq !== snapshot.lastSeq
        || current.fingerprint !== snapshot.fingerprint) return false;
      await this.applyCompaction(conversationId, result, snapshot);
      return true;
    });
  }

  async compact(
    key: string,
    messages: AgentMessage[],
    model: Model<Api>,
    instructions?: string,
    force?: boolean,
    executionOptions?: CompactionExecutionOptions,
  ): Promise<CompactionResult> {
    return this.runCompactionExclusive(key, async () => {
      executionOptions?.signal?.throwIfAborted();
      const snapshot = loadCompactionSourceSnapshot(key);
      if (!snapshot) throw new Error(`Session not found: ${key}`);
      const tokenCount = this.estimateTokens(messages);
      await this.runCompactionHook('before', {
        conversationId: key,
        messageCount: messages.length,
        tokenCount,
      });
      const checkpoint = executionOptions?.checkpoint ?? this.compactionCheckpoint(key);
      const result = await this.compactor.compact(snapshot.entries, model, instructions, force, {
        ...executionOptions,
        conversationId: key,
        checkpoint,
      });
      executionOptions?.signal?.throwIfAborted();
      if (result.compacted) {
        const compacted = await this.applyCompaction(key, result, snapshot);
        this.clearCompactionCheckpoint(key, checkpoint);
        await this.runCompactionHook('after', {
          conversationId: key,
          messageCount: compacted.length,
          tokenCount: result.tokensAfter,
          compactedCount: Math.max(0, Math.min(messages.length, result.firstKeptIndex)),
        });
      } else this.clearCompactionCheckpoint(key, checkpoint);
      return result;
    });
  }

  async getCompactionStats(key: string) {
    if (!(await this.getMetadata(key))) return undefined;
    const boundaries = listCompactionBoundaries(key);
    return {
      compactionCount: boundaries.length,
      totalTokensBefore: boundaries.reduce((sum, boundary) => sum + boundary.tokensBefore, 0),
      totalTokensAfter: boundaries.reduce((sum, boundary) => sum + boundary.tokensAfter, 0),
      auditPassedCount: boundaries.filter((boundary) => boundary.audit.status === 'passed').length,
      auditDegradedCount: boundaries.filter((boundary) => boundary.audit.status === 'degraded').length,
      auditMissingItemsFound: boundaries.reduce(
        (sum, boundary) => sum + boundary.audit.missingItemsFound,
        0,
      ),
      lastCompactionAt: boundaries[0]?.createdAt,
    };
  }

  async listCompactionBoundaries(key: string): Promise<CompactionBoundarySummary[]> {
    requireXopcDatabase();
    return listCompactionBoundaries(key);
  }

  async restoreBeforeCompactionBoundary(key: string, compactionId: string): Promise<void> {
    this.idleCompaction.interrupt(key);
    return this.runStoreMutation(key, () => {
      requireXopcDatabase();
      if (!compactionId.trim()) throw new Error('compactionId is required');
      restoreBeforeCompactionBoundary(key, compactionId);
    });
  }

  async deleteSession(key: string): Promise<boolean> {
    return this.delete(key);
  }

  async load(key: string, options?: { fromArchive?: boolean }): Promise<AgentMessage[]> {
    return this.loadMessages(key, options);
  }

  async estimateTokenUsage(_key: string, messages: AgentMessage[]): Promise<number> {
    return this.estimateTokens(messages);
  }

  async searchInSession(key: string, keyword: string): Promise<Message[]> {
    const messages = await this.loadDisplayMessages(key);
    const q = keyword.toLowerCase();
    return this.convertMessages(
      messages.filter((m) => this.extractTextContent(this.messageContent(m)).toLowerCase().includes(q)),
    );
  }

  async findInSession(key: string, query: string, limit?: number): Promise<SessionFindResult | null> {
    const metadata = await this.getMetadata(key);
    if (!metadata) return null;
    const { findSessionMessages } = await import('./session-find.js');
    const messages = transcriptRowsToClientHistory(await this.loadTranscriptRows(key), {
      startsNewBubbleTurnIds: listTaskUpdateRunIds(key),
      taskUpdateTriggers: listTaskUpdateTriggers(key),
    });
    return findSessionMessages(messages, query, limit);
  }

  recallSession(key: string, query: string, options?: { limit?: number; beforeSeq?: number; orderBySeq?: boolean; matchMode?: 'keyword' | 'phrase' }) {
    requireXopcDatabase();
    return searchSessionTranscript(key, query, options);
  }

  readSessionEntries(key: string, options?: SessionTranscriptReadOptions): SessionTranscriptReadResult {
    requireXopcDatabase();
    return readSessionTranscriptEntries(key, options);
  }

  async exportSession(key: string, format: ExportFormat): Promise<string> {
    const metadata = await this.getMetadata(key);
    if (!metadata) {
      throw new Error(`Session not found: ${key}`);
    }
    const rows = await this.loadTranscriptRows(key);
    const messages = this.convertMessages(buildSessionContextForLlm(rows));
    const payload: SessionExport = {
      version: INDEX_VERSION,
      exportedAt: new Date().toISOString(),
      metadata,
      messages,
      transcriptRows: rows,
    };
    if (format === 'json') {
      return JSON.stringify(payload, null, 2);
    }
    const lines = [`# ${metadata.name ?? metadata.key}`, '', `Exported: ${payload.exportedAt}`, ''];
    for (const msg of messages) {
      lines.push(`## ${msg.role}`, '', typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content), '');
    }
    return lines.join('\n');
  }

  async importSessionExport(
    targetKey: string,
    jsonContent: string,
  ): Promise<{ conversationId: string; rowCount: number }> {
    return this.runStoreMutation(targetKey, () => {
      requireXopcDatabase();
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonContent);
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid session export JSON: ${errorMessage}`);
      }

      const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const rowsSource = Array.isArray(record.transcriptRows) ? record.transcriptRows : undefined;
      const rows = rowsSource ? transcriptRowsFromJsonArray(rowsSource) : [];
      if (rows.length === 0) {
        throw new Error('Session export contains no importable transcript rows');
      }

      const metadata = record.metadata && typeof record.metadata === 'object'
        ? (record.metadata as Partial<SessionMetadata>)
        : {};
      const normalizedRows = backfillStructuredTurnOutcomes(rows);
      const sourceKey = typeof metadata.key === 'string' ? metadata.key : undefined;
      const sourceName = typeof metadata.name === 'string' ? metadata.name.trim() : '';

      return runSqliteWriteTransaction(() => {
        if (getSessionMetadata(targetKey)) {
          throw new Error(`Target session already exists: ${targetKey}`);
        }
        const cwd = this.resolveWorkspaceCwd(targetKey, metadata);
        ensureSessionRecord(targetKey, cwd, {
          agentId: metadata.agentId,
          sourceChannel: metadata.sourceChannel,
          sourceChatId: metadata.sourceChatId,
          sessionType: metadata.sessionType,
          routing: metadata.routing,
          customData: metadata.customData,
        });
        replaceTranscriptRows(targetKey, normalizedRows);
        patchSessionMetadata(targetKey, {
          name: sourceName ? `Import of ${sourceName}` : 'Imported session',
          tags: [...new Set([...(Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === 'string') : []), 'import'])],
          customData: {
            ...(metadata.customData && typeof metadata.customData === 'object'
              ? (metadata.customData as Record<string, unknown>)
              : {}),
            ...(sourceKey ? { importedFromConversationId: sourceKey } : {}),
            importedAt: new Date().toISOString(),
          },
        });
        return { conversationId: targetKey, rowCount: normalizedRows.length };
      });
    });
  }

  async forkSession(
    sourceKey: string,
    targetKey: string,
  ): Promise<{ conversationId: string; rowCount: number }> {
    return this.forkSessionRows(sourceKey, targetKey);
  }

  async createSessionFromRows(
    options: CreateSessionFromRowsOptions,
  ): Promise<{ conversationId: string; rowCount: number }> {
    return this.runStoreMutation(options.targetKey, () => {
      requireXopcDatabase();
      if (!options.targetKey.trim()) throw new Error('Target session key is required');
      if (options.rows.length === 0) throw new Error('Session transcript cannot be empty');
      return runSqliteWriteTransaction(() => {
        if (getSessionMetadata(options.targetKey)) {
          throw new Error(`Target session already exists: ${options.targetKey}`);
        }
        ensureSessionRecord(options.targetKey, options.cwd, options.metadata);
        replaceTranscriptRows(options.targetKey, options.rows);
        if (options.config) setSessionConfig(options.targetKey, options.config, options.cwd);
        return { conversationId: options.targetKey, rowCount: options.rows.length };
      });
    });
  }

  async forkSessionRows(
    sourceKey: string,
    targetKey: string,
    options: { throughRow?: number } = {},
  ): Promise<{ conversationId: string; rowCount: number }> {
    return this.runStoreMutation(targetKey, () => {
      requireXopcDatabase();
      return runSqliteWriteTransaction(() => {
        const sourceMetadata = getSessionMetadata(sourceKey);
        if (!sourceMetadata) {
          throw new Error(`Session not found: ${sourceKey}`);
        }
        if (getSessionMetadata(targetKey)) {
          throw new Error(`Target session already exists: ${targetKey}`);
        }
        const rows = loadTranscriptRowsForSession(sourceKey);
        if (
          options.throughRow !== undefined &&
          (options.throughRow < 1 || options.throughRow > rows.length)
        ) {
          throw new Error(`Invalid fork row: ${options.throughRow}`);
        }
        const selectedRows =
          options.throughRow === undefined ? rows : rows.slice(0, Math.max(0, Math.trunc(options.throughRow)));
        const cwd = this.resolveWorkspaceCwd(sourceKey);
        ensureSessionRecord(targetKey, cwd, {
          agentId: sourceMetadata.agentId,
          sourceChannel: sourceMetadata.sourceChannel,
          sourceChatId: sourceMetadata.sourceChatId,
          sessionType: sourceMetadata.sessionType,
          routing: sourceMetadata.routing,
          customData: sourceMetadata.customData,
        });
        replaceTranscriptRows(targetKey, selectedRows);
        const label = sourceMetadata.name?.trim() || sourceKey;
        patchSessionMetadata(targetKey, {
          name: `Fork of ${label}`,
          tags: [...new Set([...(sourceMetadata.tags ?? []), 'fork'])],
          customData: {
            ...(sourceMetadata.customData ?? {}),
            forkedFromConversationId: sourceKey,
            forkedFromTranscriptId: sourceMetadata.transcriptId,
            ...(options.throughRow !== undefined ? { forkedFromRow: selectedRows.length } : {}),
            forkedAt: new Date().toISOString(),
          },
        });
        return { conversationId: targetKey, rowCount: selectedRows.length };
      });
    });
  }

  /**
   * Atomically copy a completed turn prefix into a new session, including the
   * source session's per-session agent configuration.
   */
  async forkSessionAtTurn(
    sourceKey: string,
    options: ForkSessionAtTurnOptions,
  ): Promise<ForkSessionResult> {
    requireXopcDatabase();
    const targetKey = options.targetKey.trim();
    const lastTurnId = options.lastTurnId.trim();
    if (!targetKey) throw new Error('Target session key is required');
    if (!lastTurnId) throw new Error('lastTurnId is required');

    return runSqliteWriteTransaction(() => {
      const sourceMetadata = getSessionMetadata(sourceKey);
      if (!sourceMetadata) throw new Error(`Session not found: ${sourceKey}`);
      if (getSessionMetadata(targetKey)) {
        throw new Error(`Target session already exists: ${targetKey}`);
      }

      // Use visible history rather than only the active transcript so a turn
      // retained across an in-place reset can still be selected in the UI.
      const rows = loadTranscriptHistoryRowsForSession(sourceKey);
      let lastTurnRow = -1;
      let hasAssistantOutput = false;
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index] as TranscriptStoredRow & { turnId?: unknown; role?: unknown };
        if (row.turnId !== lastTurnId) continue;
        lastTurnRow = index;
        if (row.role === 'assistant') hasAssistantOutput = true;
      }
      if (lastTurnRow < 0 || !hasAssistantOutput) {
        throw new Error(`Completed turn not found: ${lastTurnId}`);
      }

      const selectedRows = rows.slice(0, lastTurnRow + 1);
      const sourceLabel = sourceMetadata.name?.trim() || sourceKey;
      const forkedAt = new Date().toISOString();
      const cwd = sourceMetadata.cwd?.trim() || this.resolveWorkspaceCwd(sourceKey);
      ensureSessionRecord(targetKey, cwd, {
        agentId: sourceMetadata.agentId,
        ...options.targetMetadata,
        name: `Fork of ${sourceLabel}`,
        tags: [...new Set([...(sourceMetadata.tags ?? []), 'fork'])],
        projectId: sourceMetadata.projectId,
        parentConversationId: sourceKey,
        hiddenFromSessionList: false,
        customData: {
          ...(sourceMetadata.customData ?? {}),
          ...(options.targetMetadata.customData ?? {}),
          forkedFromConversationId: sourceKey,
          forkedFromTranscriptId: sourceMetadata.transcriptId,
          forkedFromSessionName: sourceMetadata.name,
          forkedFromTurnId: lastTurnId,
          forkedAt,
        },
      });
      replaceTranscriptRows(targetKey, selectedRows);

      const sourceConfig = getSessionConfig(sourceKey);
      if (sourceConfig) setSessionConfig(targetKey, sourceConfig, cwd);

      return { conversationId: targetKey, rowCount: selectedRows.length, lastTurnId };
    });
  }

  async getStats(): Promise<GlobalSessionStats> {
    requireXopcDatabase();
    return getGlobalSessionStats();
  }

  async archiveOld(olderThanDays: number): Promise<number> {
    requireXopcDatabase();
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - olderThanDays);
    return archiveOldSessionRecords(cutoff.getTime());
  }

  estimateTokens(messages: AgentMessage[]): number {
    return estimateTokensFromMessages(messages);
  }

  private async loadDisplayMessages(key: string): Promise<AgentMessage[]> {
    requireXopcDatabase();
    return buildSessionDisplayMessages(await this.loadTranscriptRows(key));
  }

  private paginateDisplayMessages(
    messages: AgentMessage[],
    options: {
      offset?: number;
      limit?: number;
      beforeIndex?: number;
    } = {},
  ): { messages: AgentMessage[]; total: number; startIndex: number; endIndex: number } {
    const total = messages.length;
    const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));

    let startIndex: number;
    let endIndex: number;
    if (options.beforeIndex !== undefined && Number.isFinite(options.beforeIndex)) {
      endIndex = Math.min(total, Math.max(0, Math.trunc(options.beforeIndex)));
      startIndex = Math.max(0, endIndex - limit);
    } else {
      endIndex = Math.max(0, total - offset);
      startIndex = Math.max(0, endIndex - limit);
    }

    return {
      messages: messages.slice(startIndex, endIndex),
      total,
      startIndex,
      endIndex,
    };
  }

  private messageContent(msg: AgentMessage): unknown {
    return (msg as { content?: unknown }).content;
  }

  private extractTextContent(content: unknown): string {
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const item of content) {
        if (typeof item !== 'object' || item === null || !('type' in item)) {
          continue;
        }
        const c = item as { type?: string; text?: string; name?: string };
        if (c.type === 'text' && typeof c.text === 'string') {
          parts.push(c.text);
        } else if (c.type === 'toolCall' || c.type === 'tool_use') {
          parts.push(c.name ? `[${c.name}]` : '');
        }
      }
      return parts.join('');
    }
    return '';
  }

  private convertMessages(messages: AgentMessage[]): Message[] {
    return messages.map((rawMessage) => {
      const m = rawMessage as AgentMessage & Record<string, unknown>;
      const c = this.messageContent(m);
      const content: string | unknown[] =
        typeof c === 'string' ? c : Array.isArray(c) ? c : this.extractTextContent(c);
      const row: Message = {
        role: m.role as Message['role'],
        ...(typeof m.turnId === 'string' ? { turnId: m.turnId } : {}),
        ...(m.startsNewBubble === true ? { startsNewBubble: true } : {}),
        content,
        timestamp: m.timestamp ? new Date(m.timestamp as string | number).toISOString() : undefined,
        tool_call_id: (m.tool_call_id as string | undefined) || (m.toolCallId as string | undefined),
        tool_calls: m.tool_calls as Message['tool_calls'],
        name: m.name as string | undefined,
        ...(m.role === 'toolResult' && m.nestedCalls ? { nestedCalls: m.nestedCalls as Message['nestedCalls'] } : {}),
        ...(m.role === 'toolResult' && typeof m.durationMs === 'number' ? { durationMs: m.durationMs } : {}),
      };
      if (Array.isArray(m.media) && m.media.length > 0) {
        row.media = m.media as Message['media'];
      }
      if (m.metadata && typeof m.metadata === 'object') {
        row.metadata = m.metadata;
      }
      const rawUsage = m.usage as {
        input?: number;
        output?: number;
        cacheRead?: number;
        cacheWrite?: number;
        totalTokens?: number;
        total?: number;
      } | undefined;
      if (rawUsage && typeof rawUsage === 'object') {
        const inputTokens = typeof rawUsage.input === 'number' ? rawUsage.input : undefined;
        const outputTokens = typeof rawUsage.output === 'number' ? rawUsage.output : undefined;
        const cacheReadTokens = typeof rawUsage.cacheRead === 'number' ? rawUsage.cacheRead : undefined;
        const cacheWriteTokens = typeof rawUsage.cacheWrite === 'number' ? rawUsage.cacheWrite : undefined;
        const totalTokens = typeof rawUsage.totalTokens === 'number'
          ? rawUsage.totalTokens
          : typeof rawUsage.total === 'number'
            ? rawUsage.total
            : undefined;
        if (
          inputTokens !== undefined ||
          outputTokens !== undefined ||
          cacheReadTokens !== undefined ||
          cacheWriteTokens !== undefined ||
          totalTokens !== undefined
        ) {
          row.usage = {
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            totalTokens,
          };
        }
      }
      return row;
    });
  }
}

function parseHistoryBeforeIndex(value: string): number {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new Error('Invalid session history cursor');
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error('Invalid session history cursor');
  }
  return parsed;
}
