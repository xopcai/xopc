import { randomUUID } from 'node:crypto';

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { ResolvedMessageReplyTo } from '@xopcai/gateway-contract';
import type { AgentSourceContext, SourceContextRefSummary } from '../../agent/source-context/types.js';

import {
  buildSessionContextForLlm,
  buildSessionDisplayMessages,
  type TranscriptStoredRow,
} from '../../session/session-context-for-llm.js';
import {
  estimateTokensFromMessages,
  transcriptEntryRowToStoredRow,
  type TranscriptEntryRow,
} from './row-mappers.js';
import { authorizeSessionInput, readSessionInputControl } from './session-input-control-repository.js';
import { DurableState } from './durable-state.js';
import { readCurrentTranscriptId } from './session-instance-repository.js';
import { getXopcDatabase } from './connection.js';
import { runSqliteWriteTransaction } from './transaction.js';

export type ReplaceLatestSessionTurnInput = {
  conversationId: string;
  targetTurnId: string;
  expectedTranscriptId?: string;
  controlVersion?: number;
  clientMessageId: string;
  content: string;
  attachments?: unknown[];
  contextRefs?: SourceContextRefSummary[];
  contextSnapshots?: AgentSourceContext[];
  replyTo?: ResolvedMessageReplyTo;
  thinking?: string;
  origin: TurnOrigin;
};

type ExternalTurnReplacement = {
  input: ReplaceLatestSessionTurnInput & { expectedTranscriptId: string };
  state: 'reserved' | 'rolling_back' | 'native_rolled_back' | 'rolled_back';
};

const externalReplacements = new DurableState<ExternalTurnReplacement>('external.turn-replacements');
export const activeExternalTurnReplacements = new Set<string>();

export function getExternalTurnReplacement(conversationId: string) {
  const transcriptId = readCurrentTranscriptId(getXopcDatabase().db, conversationId);
  return transcriptId ? externalReplacements.get(transcriptId) : undefined;
}

export function listActiveExternalTurnReplacementConversations(): string[] {
  const db = getXopcDatabase().db;
  return externalReplacements.entries().flatMap(([transcriptId, { input }]) =>
    readCurrentTranscriptId(db, input.conversationId) === transcriptId ? [input.conversationId] : []);
}

export function updateExternalTurnReplacement(transcriptId: string, state?: Exclude<ExternalTurnReplacement['state'], 'reserved'>): void {
  if (!state) {
    externalReplacements.delete(transcriptId);
    return;
  }
  const reservation = externalReplacements.get(transcriptId);
  if (!reservation) throw new Error('External turn replacement reservation is missing');
  externalReplacements.set(transcriptId, { ...reservation, state });
}

export type ReplaceLatestSessionTurnResult =
  | {
      ok: true;
      idempotent: boolean;
      inputId: string;
      removedMessages: AgentMessage[];
      remainingMessages: AgentMessage[];
    }
  | {
      ok: false;
      code: 'TARGET_NOT_FOUND' | 'NOT_LATEST' | 'SESSION_BUSY';
    };

function isUserRow(row: TranscriptStoredRow): boolean {
  return (row as { role?: unknown }).role === 'user';
}

function rowTurnId(row: TranscriptStoredRow): string | undefined {
  const value = (row as { turnId?: unknown }).turnId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function validateTargetRows(
  rows: TranscriptStoredRow[],
  targetTurnId: string,
): { ok: true; targetIndex: number } | { ok: false; code: 'TARGET_NOT_FOUND' | 'NOT_LATEST' } {
  const targetIndex = rows.findIndex(
    (row) => {
      const { role, metadata } = row as { role?: unknown; metadata?: { steered?: boolean; clientMessageId?: string } };
      if (role !== 'user') return false;
      if (metadata?.steered && metadata.clientMessageId) return `steer:${metadata.clientMessageId}` === targetTurnId;
      return rowTurnId(row) === targetTurnId;
    },
  );
  if (targetIndex < 0) return { ok: false, code: 'TARGET_NOT_FOUND' };
  if (rows.slice(targetIndex + 1).some(isUserRow)) return { ok: false, code: 'NOT_LATEST' };
  return { ok: true, targetIndex };
}

/** Validate before aborting a run; the transactional mutation validates again. */
export function validateLatestSessionTurnTarget(
  conversationId: string,
  targetTurnId: string,
  expectedTranscriptId?: string,
): { ok: true } | { ok: false; code: 'TARGET_NOT_FOUND' | 'NOT_LATEST' } {
  const { db } = getXopcDatabase();
  const session = db
    .prepare(`SELECT active_transcript_id AS transcript_id FROM sessions WHERE conversation_id = ?`)
    .get(conversationId) as { transcript_id: string } | undefined;
  if (!session || (expectedTranscriptId && session.transcript_id !== expectedTranscriptId)) return { ok: false, code: 'TARGET_NOT_FOUND' };
  const entries = db
    .prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries WHERE transcript_id = ? ORDER BY seq ASC`,
    )
    .all(session.transcript_id) as TranscriptEntryRow[];
  const result = validateTargetRows(entries.map(transcriptEntryRowToStoredRow), targetTurnId);
  return result.ok ? { ok: true } : result;
}

/**
 * Replace the latest persisted user turn with a durable queued input.
 * Transcript deletion and input insertion share one SQLite transaction so a
 * failed enqueue cannot leave the conversation without the original turn.
 */
export function replaceLatestSessionTurnAndQueueInput(
  input: ReplaceLatestSessionTurnInput,
  externalPhase?: 'reserve' | 'complete',
): ReplaceLatestSessionTurnResult {
  return runSqliteWriteTransaction((db) => {
    const existing = db
      .prepare(`SELECT id FROM session_inputs WHERE conversation_id = ? AND client_message_id = ?`)
      .get(input.conversationId, input.clientMessageId) as { id: string } | undefined;
    if (existing) {
      return {
        ok: true,
        idempotent: true,
        inputId: existing.id,
        removedMessages: [],
        remainingMessages: [],
      };
    }

    const session = db
      .prepare(`SELECT active_transcript_id AS transcript_id FROM sessions WHERE conversation_id = ?`)
      .get(input.conversationId) as { transcript_id: string } | undefined;
    if (!session) return { ok: false, code: 'TARGET_NOT_FOUND' };

    db.prepare(
      `INSERT INTO session_input_runtime(conversation_id, revision, updated_at_ms)
       VALUES (?, 0, ?) ON CONFLICT(conversation_id) DO NOTHING`,
    ).run(input.conversationId, Date.now());

    const runtime = db
      .prepare(`SELECT active_run_id FROM session_input_runtime WHERE conversation_id = ?`)
      .get(input.conversationId) as { active_run_id: string | null } | undefined;
    const control = readSessionInputControl(input.conversationId);
    const reservation = externalReplacements.get(session.transcript_id);
    if (externalPhase === 'complete') {
      if (reservation?.state !== 'rolled_back' || reservation.input.clientMessageId !== input.clientMessageId
        || reservation.input.targetTurnId !== input.targetTurnId) return { ok: false, code: 'SESSION_BUSY' };
    } else if (reservation) return { ok: false, code: 'SESSION_BUSY' };
    if (externalPhase !== 'complete' && input.controlVersion !== undefined && input.controlVersion !== control.version) return { ok: false, code: 'SESSION_BUSY' };
    if (input.expectedTranscriptId && session.transcript_id !== input.expectedTranscriptId) return { ok: false, code: 'TARGET_NOT_FOUND' };
    const pending = db
      .prepare(
        `SELECT 1 AS found FROM session_inputs
         WHERE conversation_id = ? AND status IN ('running', 'injecting', 'interrupted')
         LIMIT 1`,
      )
      .get(input.conversationId) as { found: number } | undefined;
    const queued = !control.paused && db.prepare("SELECT 1 FROM session_inputs WHERE conversation_id = ? AND status = 'queued' LIMIT 1").get(input.conversationId);
    if (runtime?.active_run_id || pending || queued || control.phase === 'stopping') return { ok: false, code: 'SESSION_BUSY' };

    const entries = db
      .prepare(
        `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
         FROM transcript_entries WHERE transcript_id = ? ORDER BY seq ASC`,
      )
      .all(session.transcript_id) as TranscriptEntryRow[];
    const rows = entries.map(transcriptEntryRowToStoredRow);
    const target = validateTargetRows(rows, input.targetTurnId);
    if (target.ok === false) return target;
    if (externalPhase === 'reserve') {
      externalReplacements.set(session.transcript_id, { input: { ...input, expectedTranscriptId: session.transcript_id }, state: 'reserved' });
      return { ok: true, idempotent: false, inputId: '', removedMessages: [], remainingMessages: [] };
    }

    const targetSeq = entries[target.targetIndex]!.seq;
    const removedEntries = entries.filter(
      (entry) => entry.seq >= targetSeq && entry.entry_kind !== 'compaction',
    );
    const remainingEntries = entries.filter(
      (entry) => entry.seq < targetSeq && entry.entry_kind !== 'compaction',
    );
    const deleteEntries = entries.filter(
      (entry) => entry.seq >= targetSeq || entry.entry_kind === 'compaction',
    );
    const removedRows = removedEntries.map(transcriptEntryRowToStoredRow);
    const remainingRows = remainingEntries.map(transcriptEntryRowToStoredRow);

    const deleteFts = db.prepare(`DELETE FROM transcript_fts WHERE entry_id = ?`);
    const deleteSearchFts = db.prepare(`DELETE FROM transcript_search_fts WHERE entry_id = ?`);
    const deleteEntry = db.prepare(`DELETE FROM transcript_entries WHERE entry_id = ?`);
    for (const entry of deleteEntries) {
      deleteFts.run(entry.entry_id);
      deleteSearchFts.run(entry.entry_id);
      deleteEntry.run(entry.entry_id);
    }

    const llm = buildSessionContextForLlm(remainingRows);
    const now = Date.now();
    db.prepare(
      `UPDATE sessions SET message_count = ?, estimated_tokens = ?, compacted_count = 0,
       updated_at = ?, last_accessed_at = ?, last_interaction_at = ? WHERE conversation_id = ?`,
    ).run(
      llm.length,
      estimateTokensFromMessages(llm),
      now,
      now,
      now,
      input.conversationId,
    );

    const maxPosition = db
      .prepare(
        `SELECT COALESCE(MAX(position), 0) AS value FROM session_inputs
         WHERE conversation_id = ? AND status IN ('queued', 'running', 'injecting', 'interrupted')`,
      )
      .get(input.conversationId) as { value: number };
    const inputId = randomUUID();
    if (control.paused) {
      authorizeSessionInput(input.conversationId, inputId, externalPhase === 'complete' ? control.version : input.controlVersion, true);
      db.prepare('UPDATE session_input_control SET review_required = 1 WHERE conversation_id = ?').run(input.conversationId);
    }
    db.prepare(
      `INSERT INTO session_inputs(id, conversation_id, client_message_id,
       expected_transcript_id, requested_delivery, effective_delivery, status, content, attachments_json,
       context_refs_json, context_snapshots_json, reply_to_json, thinking, origin_json, position,
       target_run_id, version, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, 'next', 'next', 'queued', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`,
    ).run(
      inputId,
      input.conversationId,
      input.clientMessageId,
      session.transcript_id,
      input.content,
      input.attachments ? JSON.stringify(input.attachments) : null,
      input.contextRefs ? JSON.stringify(input.contextRefs) : null,
      input.contextSnapshots ? JSON.stringify(input.contextSnapshots) : null,
      input.replyTo ? JSON.stringify(input.replyTo) : null,
      input.thinking ?? null,
      JSON.stringify(input.origin),
      maxPosition.value + 1,
      now,
      now,
    );
    db.prepare(
      `UPDATE session_input_runtime SET revision = revision + 1, updated_at_ms = ?
       WHERE conversation_id = ?`,
    ).run(now, input.conversationId);

    if (externalPhase === 'complete') externalReplacements.delete(session.transcript_id);
    return {
      ok: true,
      idempotent: false,
      inputId,
      removedMessages: buildSessionDisplayMessages(removedRows),
      remainingMessages: buildSessionDisplayMessages(remainingRows),
    };
  });
}
