import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import { SessionManager, type FileEntry } from '@earendil-works/pi-coding-agent';

import {
  SessionCompactor,
  type CompactionExecutionOptions,
  type CompactionResult,
} from '../agent/compaction/compaction.js';
import type { EmbeddedTranscriptRuntime } from '../agent/embedded/transcript-runtime.js';
import {
  buildSessionContextForLlm,
  type TranscriptStoredRow,
  type XopcTranscriptCustomMessageEntry,
} from '../session/session-context-for-llm.js';
import { storedRowsToFileEntries } from '../session/stored-rows-to-file-entries.js';
import { createLogger } from '../utils/logger.js';
import type { BrainSessionStore } from './storage.types.js';

const log = createLogger('BrainTranscript');

type SessionManagerHydrationTarget = {
  fileEntries: FileEntry[];
  sessionId: string;
  flushed: boolean;
  byId: Map<string, unknown>;
  labelsById: Map<string, unknown>;
  leafId: string | null;
  _buildIndex: () => void;
};

/**
 * Hydrate an in-memory pi `SessionManager` from stored transcript rows without
 * touching SQLite or the local filesystem.
 */
export function hydrateInMemorySessionManager(params: {
  transcriptId: string;
  cwd: string;
  rows: readonly TranscriptStoredRow[];
}): SessionManager {
  const sm = SessionManager.inMemory(params.cwd);
  const entries = storedRowsToFileEntries({
    transcriptId: params.transcriptId,
    cwd: params.cwd,
    rows: [...params.rows],
  });

  const internal = sm as unknown as SessionManagerHydrationTarget;
  internal.fileEntries = entries;
  internal.sessionId = params.transcriptId;
  internal.flushed = true;
  internal._buildIndex();
  return sm;
}

export interface CreateBrainTranscriptRuntimeParams {
  conversationId: string;
  cwd: string;
  sessions: BrainSessionStore;
  /** Optional persistence error handler; when omitted, `flushWrites()` rethrows the first unhandled write error. */
  onPersistError?: (error: unknown) => void;
}

export interface BrainTranscriptRuntime extends EmbeddedTranscriptRuntime {
  flushWrites(): Promise<void>;
}

/**
 * Create a database-agnostic `EmbeddedTranscriptRuntime` backed by `BrainSessionStore`.
 * Hydrates pi's in-memory `SessionManager` from `sessions.loadTranscriptRows()` and
 * streams newly appended messages and custom resume messages back via `sessions.appendTranscriptRow()`.
 */
export async function createBrainTranscriptRuntime(
  params: CreateBrainTranscriptRuntimeParams,
): Promise<BrainTranscriptRuntime> {
  const meta = await params.sessions.ensureSession(params.conversationId, params.cwd);
  const initialRows = await params.sessions.loadTranscriptRows(params.conversationId);
  const compactor = new SessionCompactor();
  let writeChain: Promise<void> = Promise.resolve();
  let unhandledPersistError: unknown;

  const enqueueWrite = (row: TranscriptStoredRow): void => {
    writeChain = writeChain
      .then(() => params.sessions.appendTranscriptRow(params.conversationId, row))
      .catch((error) => {
        if (params.onPersistError) {
          params.onPersistError(error);
        } else {
          unhandledPersistError ??= error;
          log.error(
            { err: error, conversationId: params.conversationId, transcriptId: meta.transcriptId },
            `Failed to persist brain transcript row: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
  };

  let cachedSm: SessionManager | undefined;

  const openSessionManager = (cwd: string): SessionManager => {
    if (cachedSm) return cachedSm;
    const sm = hydrateInMemorySessionManager({
      transcriptId: meta.transcriptId,
      cwd,
      rows: initialRows,
    });
    const baseAppend = sm.appendMessage.bind(sm);
    sm.appendMessage = ((message: Parameters<SessionManager['appendMessage']>[0]) => {
      const id = baseAppend(message);
      enqueueWrite(message as unknown as TranscriptStoredRow);
      return id;
    }) as SessionManager['appendMessage'];

    const baseAppendCustomMessage = sm.appendCustomMessageEntry.bind(sm);
    sm.appendCustomMessageEntry = ((
      customType: Parameters<SessionManager['appendCustomMessageEntry']>[0],
      content: Parameters<SessionManager['appendCustomMessageEntry']>[1],
      display: Parameters<SessionManager['appendCustomMessageEntry']>[2],
      details?: Parameters<SessionManager['appendCustomMessageEntry']>[3],
    ) => {
      const id = baseAppendCustomMessage(customType, content, display, details);
      const customRow: XopcTranscriptCustomMessageEntry = {
        role: 'custom',
        customType,
        content: typeof content === 'string' ? content : JSON.stringify(content),
        display,
      };
      enqueueWrite(customRow);
      return id;
    }) as SessionManager['appendCustomMessageEntry'];

    cachedSm = sm;
    return sm;
  };

  return {
    runtimeId: params.conversationId,
    transcriptId: meta.transcriptId,
    persistent: true,
    openSessionManager,
    async loadMessages(): Promise<AgentMessage[]> {
      await writeChain;
      const rows = await params.sessions.loadTranscriptRows(params.conversationId);
      return buildSessionContextForLlm(rows);
    },
    async compact(
      _messages: AgentMessage[],
      model: Model<Api>,
      instructions?: string,
      force?: boolean,
      options?: CompactionExecutionOptions,
    ): Promise<CompactionResult> {
      await writeChain;
      const rows = await params.sessions.loadTranscriptRows(params.conversationId);
      const sources = rows.map((row, index) => ({
        entryId: `row-${index + 1}`,
        seq: index + 1,
        createdAt: Date.now(),
        row,
      }));
      const result = await compactor.compact(sources, model, instructions, force, options);
      if (result.compacted && result.handover && result.audit) {
        await params.sessions.appendTranscriptRow(params.conversationId, {
          type: 'compaction',
          at: new Date().toISOString(),
          baseSeq: rows.length,
          plannerVersion: 3,
          summaryModelRef: result.summaryModelRef ?? 'unknown',
          qualityAudit: result.qualityAudit ?? 'disabled',
          handover: result.handover,
          audit: result.audit,
          summary: result.summary,
          messages: result.messages,
          firstKeptIndex: result.firstKeptIndex,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
        });
        cachedSm?.appendCompaction(
          result.summary,
          result.firstKeptEntryId ?? '',
          result.tokensBefore,
          {
            plannerVersion: result.plannerVersion,
            summaryModelRef: result.summaryModelRef,
            qualityAudit: result.qualityAudit,
          },
        );
      }
      return result;
    },
    async flushWrites(): Promise<void> {
      await writeChain;
      if (unhandledPersistError !== undefined) {
        const error = unhandledPersistError;
        unhandledPersistError = undefined;
        throw error;
      }
    },
  };
}
