import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { parseResolvedMessageReplyTo } from '@xopcai/gateway-contract';
import { archiveSpaceTurn } from '../../space/ingest.js';
import type { MediaRef } from '../../media/types.js';
import type { CompactionBoundarySummary } from '../../session/types.js';
import {
  buildSessionContextForLlm,
  isRuntimeOnlyTranscriptMessage,
  isTranscriptSideChatOriginEntry,
  type TranscriptStoredRow,
  type XopcTranscriptCompactionEntry,
} from '../../session/session-context-for-llm.js';
import { VOICE_TRANSCRIPT_TYPE, voiceTranscriptMessage } from '../../session/voice-transcript.js';
import {
  classifyStoredRow,
  estimateTokensFromMessages,
  extractFtsContent,
  transcriptEntryRowToStoredRow,
  type TranscriptEntryRow,
} from './row-mappers.js';
import { getCurrentTranscriptId, readCurrentTranscriptId } from './session-repository.js';
import { advanceConversationReadCursorOnUserMessage } from './conversation-unread-repository.js';
import { escapeFts5Query, buildFts5SearchQuery, sessionHanSearchTerms, escapeSqlLike } from './fts.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
import { visibleHistoryPrefix } from './history-prefix.js';
import { indexNarrowSessionMarkerOnInsert } from './narrow-session-marker.js';
import { bumpSessionInputRevision } from './session-input-repository.js';

export interface TranscriptSourceEntry {
  entryId: string;
  seq: number;
  createdAt: number;
  row: TranscriptStoredRow;
}

export interface CompactionSourceSnapshot {
  fingerprint?: string;
  transcriptId: string;
  lastSeq: number;
  entries: TranscriptSourceEntry[];
}

export interface SessionTranscriptRecallMatch {
  entryId: string;
  seq: number;
  role: string | null;
  createdAt: number;
  content: string;
}

export interface SessionTranscriptReadOptions {
  roles?: string[];
  since?: number;
  until?: number;
  offset?: number;
  limit?: number;
  order?: 'asc' | 'desc';
}

export interface SessionTranscriptReadResult {
  entries: SessionTranscriptRecallMatch[];
  total: number;
  offset: number;
  hasMore: boolean;
}

function nextSeq(db: DatabaseSync, transcriptId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM transcript_entries WHERE transcript_id = ?`)
    .get(transcriptId) as { max_seq: number };
  return (row.max_seq ?? 0) + 1;
}

function shouldRevealSessionForUserMessage(db: DatabaseSync, conversationId: string): boolean {
  const row = db.prepare(`SELECT custom_data_json FROM sessions WHERE conversation_id = ?`)
    .get(conversationId) as { custom_data_json?: string | null } | undefined;
  if (!row?.custom_data_json) return true;
  try {
    const customData = JSON.parse(row.custom_data_json) as Record<string, unknown>;
    return customData.deferVisibilityUntilOutput !== true
      && customData.keepHiddenFromSessionList !== true;
  } catch {
    return true;
  }
}

function insertEntry(
  db: DatabaseSync,
  params: {
    transcriptId: string;
    conversationId: string;
    row: TranscriptStoredRow;
    entryId?: string;
    createdAt?: number;
  },
): TranscriptEntryRow {
  const { entryKind, role } = classifyStoredRow(params.row);
  const entryId = params.entryId ?? randomUUID();
  const seq = nextSeq(db, params.transcriptId);
  const createdAt = params.createdAt ?? Date.now();
  const payloadJson = JSON.stringify(params.row);

  db.prepare(
    `INSERT INTO transcript_entries (entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(entryId, params.transcriptId, seq, entryKind, role, payloadJson, createdAt);

  const content = extractFtsContent(params.row);
  if (content.trim()) {
    db.prepare(
      `INSERT INTO transcript_fts (content, conversation_id, transcript_id, entry_id)
       VALUES (?, ?, ?, ?)`,
    ).run(content, params.conversationId, params.transcriptId, entryId);
    db.prepare(
      `INSERT INTO transcript_search_fts (search_text, conversation_id, transcript_id, entry_id)
       VALUES (xopc_memory_search_text(?), ?, ?, ?)`,
    ).run(content, params.conversationId, params.transcriptId, entryId);
    indexNarrowSessionMarkerOnInsert(db, {
      entryId,
      conversationId: params.conversationId,
      transcriptId: params.transcriptId,
      role,
      content,
    });
  }

  return {
    entry_id: entryId,
    transcript_id: params.transcriptId,
    seq,
    entry_kind: entryKind,
    role,
    payload_json: payloadJson,
    created_at: createdAt,
  };
}

function isUserMessageRow(row: TranscriptStoredRow): boolean {
  const classified = classifyStoredRow(row);
  return classified.entryKind === 'message' && classified.role === 'user';
}

function withSessionInputContextMetadata(
  db: DatabaseSync,
  conversationId: string,
  row: TranscriptStoredRow,
): TranscriptStoredRow {
  const classified = classifyStoredRow(row);
  if (classified.entryKind !== 'message' || !['user', 'assistant', 'toolResult'].includes(classified.role ?? '')) return row;
  const message = row as AgentMessage & { turnId?: unknown; metadata?: unknown };
  const turnId = typeof message.turnId === 'string' ? message.turnId.trim() : '';
  if (!turnId) return row;
  const metadata = message.metadata && typeof message.metadata === 'object' && !Array.isArray(message.metadata)
    ? message.metadata as Record<string, unknown>
    : {};
  if (classified.role === 'user' && metadata.steered === true) return row;
  const input = db.prepare(
    `SELECT client_message_id, context_refs_json, reply_to_json, origin_json FROM session_inputs
     WHERE conversation_id = ? AND run_id = ?
     LIMIT 1`,
  ).get(conversationId, turnId) as {
    client_message_id: string;
    context_refs_json: string | null;
    reply_to_json: string | null;
    origin_json: string;
  } | undefined;
  if (!input) return row;
  const origin = JSON.parse(input.origin_json) as { type?: string; channel?: string };
  const voiceConversation = origin.type === 'channel' && origin.channel === 'voice';
  const voiceDelegation = voiceConversation && input.client_message_id.startsWith('voice-action:');
  if (!isUserMessageRow(row)) return voiceConversation
    ? { ...message, metadata: { ...metadata, voiceConversation: true, voiceDelegation } } as unknown as TranscriptStoredRow : row;

  let sourceContexts = metadata.sourceContexts;
  try {
    if ((!Array.isArray(sourceContexts) || sourceContexts.length === 0) && input.context_refs_json) {
      const parsed = JSON.parse(input.context_refs_json) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) sourceContexts = parsed;
    }
  } catch {
    sourceContexts = metadata.sourceContexts;
  }
  let replyTo = metadata.replyTo;
  try {
    if (!replyTo && input.reply_to_json) {
      replyTo = parseResolvedMessageReplyTo(JSON.parse(input.reply_to_json));
    }
  } catch {
    replyTo = metadata.replyTo;
  }
  return {
    ...message,
    metadata: {
      ...metadata,
      ...(voiceConversation ? { voiceConversation: true, voiceDelegation, hiddenFromClient: true } : {}),
      clientMessageId: input.client_message_id,
      ...(Array.isArray(sourceContexts) && sourceContexts.length > 0 ? { sourceContexts } : {}),
      ...(replyTo ? { replyTo } : {}),
    },
  } as unknown as TranscriptStoredRow;
}

export function appendTranscriptEntry(
  conversationId: string,
  row: TranscriptStoredRow,
  opts?: { transcriptId?: string; tokenDelta?: number; entryId?: string },
): TranscriptEntryRow {
  if (isRuntimeOnlyTranscriptMessage(row)) {
    throw new Error('Runtime-only messages cannot be persisted in a session transcript');
  }
  return runSqliteWriteTransaction((db) => {
    const transcriptId = opts?.transcriptId ?? readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) {
      throw new Error(`Session not found: ${conversationId}`);
    }
    if (opts?.entryId) {
      const existing = db.prepare('SELECT * FROM transcript_entries WHERE entry_id = ?').get(opts.entryId) as TranscriptEntryRow | undefined;
      if (existing) {
        if (existing.transcript_id !== transcriptId) throw new Error('Transcript publication belongs to another session');
        return existing;
      }
    }
    const persistedRow = withSessionInputContextMetadata(db, conversationId, row);
    const inserted = insertEntry(db, { transcriptId, conversationId, row: persistedRow, entryId: opts?.entryId });
    if ('type' in persistedRow && persistedRow.type === 'custom' && persistedRow.customType === 'turn_outcome') {
      archiveSpaceTurn(db, { conversationId, transcriptId, entryId: inserted.entry_id,
        createdAt: inserted.created_at, outcome: persistedRow.data });
    }
    if (isUserMessageRow(row)) {
      const { metadata, turnId } = row as { metadata?: { clientMessageId?: string; steered?: boolean; hiddenFromClient?: unknown }; turnId?: string };
      if (metadata?.steered && metadata.clientMessageId && turnId) {
        const now = Date.now();
        const delivered = db.prepare(`UPDATE session_inputs SET status = 'completed', error = NULL,
          version = version + 1, updated_at_ms = ? WHERE conversation_id = ? AND client_message_id = ?
          AND target_run_id = ? AND status = 'injecting' AND (expected_transcript_id IS NULL OR expected_transcript_id = ?)`)
          .run(now, conversationId, metadata.clientMessageId, turnId, transcriptId).changes;
        if (delivered) bumpSessionInputRevision(db, conversationId);
      }
      const persistedMeta = (persistedRow as { metadata?: { hiddenFromClient?: unknown } }).metadata;
      if (persistedMeta?.hiddenFromClient !== true) {
        advanceConversationReadCursorOnUserMessage(conversationId, transcriptId, inserted.seq, db);
      }
    }
    if (classifyStoredRow(persistedRow).entryKind === 'message') {
      const tokenDelta = opts?.tokenDelta ?? 0;
      const now = Date.now();
      const hiddenUpdate = isUserMessageRow(persistedRow)
        && shouldRevealSessionForUserMessage(db, conversationId)
        ? `hidden_from_session_list = 0,`
        : '';
      db.prepare(
        `UPDATE sessions SET
          message_count = message_count + 1,
          estimated_tokens = estimated_tokens + ?,
          ${hiddenUpdate}
          updated_at = ?,
          last_accessed_at = ?,
          last_interaction_at = ?
        WHERE conversation_id = ?`,
      ).run(tokenDelta, now, now, now, conversationId);
    }
    return inserted;
  });
}

function compactionRowsFingerprint(rows: readonly TranscriptEntryRow[]): string {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(JSON.stringify([row.entry_id, row.seq, row.payload_json, row.created_at]));
  return hash.digest('hex');
}

export function appendCompactionBoundaryIfUnchanged(
  conversationId: string,
  expected: Pick<CompactionSourceSnapshot, 'transcriptId' | 'lastSeq'> & { fingerprint?: string },
  row: Omit<XopcTranscriptCompactionEntry, 'baseSeq'>,
  options?: { allowTailAppends?: boolean },
): TranscriptEntryRow | null {
  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) throw new Error(`Session not found: ${conversationId}`);
    if (transcriptId !== expected.transcriptId) return null;
    const currentLastSeq = nextSeq(db, transcriptId) - 1;
    const allowTailAppends = options?.allowTailAppends === true;
    if (!allowTailAppends) {
      if (currentLastSeq !== expected.lastSeq) return null;
      if (expected.fingerprint) {
        const rows = db.prepare('SELECT entry_id, seq, payload_json, created_at FROM transcript_entries WHERE transcript_id = ? ORDER BY seq ASC')
          .all(transcriptId) as TranscriptEntryRow[];
        if (compactionRowsFingerprint(rows) !== expected.fingerprint) return null;
      }
      const boundary = { ...row, baseSeq: expected.lastSeq };
      const inserted = insertEntry(db, { transcriptId, conversationId, row: boundary });
      const now = Date.now();
      db.prepare(
        `UPDATE sessions SET
          message_count = ?,
          estimated_tokens = ?,
          compacted_count = compacted_count + 1,
          updated_at = ?,
          last_accessed_at = ?,
          last_interaction_at = ?
         WHERE conversation_id = ?`,
      ).run(boundary.messages.length, boundary.tokensAfter, now, now, now, conversationId);
      return inserted;
    }

    if (currentLastSeq < expected.lastSeq) return null;
    const rows = db.prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries
       WHERE transcript_id = ?
       ORDER BY seq ASC`,
    ).all(transcriptId) as TranscriptEntryRow[];
    const prefixRows = rows.filter((entry) => entry.seq <= expected.lastSeq);
    if ((prefixRows.at(-1)?.seq ?? 0) !== expected.lastSeq) return null;
    if (expected.fingerprint && compactionRowsFingerprint(prefixRows) !== expected.fingerprint) return null;

    const tailRows = rows.filter((entry) => entry.seq > expected.lastSeq);
    let boundary: XopcTranscriptCompactionEntry = { ...row, baseSeq: expected.lastSeq };
    if (tailRows.length > 0) {
      const tailStoredRows: TranscriptStoredRow[] = [];
      for (const tailRow of tailRows) {
        if (tailRow.entry_kind === 'compaction') return null;
        const storedRow = transcriptEntryRowToStoredRow(tailRow);
        if (isTranscriptSideChatOriginEntry(storedRow)) return null;
        tailStoredRows.push(storedRow);
      }
      const carriedMessages = buildSessionContextForLlm([boundary, ...tailStoredRows]);
      boundary = {
        ...boundary,
        messages: carriedMessages,
        tokensAfter: estimateTokensFromMessages(carriedMessages),
      };
    }

    const inserted = insertEntry(db, { transcriptId, conversationId, row: boundary });
    const now = Date.now();
    db.prepare(
      `UPDATE sessions SET
        message_count = ?,
        estimated_tokens = ?,
        compacted_count = compacted_count + 1,
        updated_at = ?,
        last_accessed_at = ?,
        last_interaction_at = ?
       WHERE conversation_id = ?`,
    ).run(boundary.messages.length, boundary.tokensAfter, now, now, now, conversationId);
    return inserted;
  });
}

export function loadCompactionSourceSnapshot(conversationId: string): CompactionSourceSnapshot | null {
  const db = getSqliteDatabase();
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return null;
  const rows = db
    .prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries
       WHERE transcript_id = ?
       ORDER BY seq ASC`,
    )
    .all(transcriptId) as TranscriptEntryRow[];
  return {
    transcriptId,
    lastSeq: rows.at(-1)?.seq ?? 0,
    fingerprint: compactionRowsFingerprint(rows),
    entries: rows.map((entry) => ({
      entryId: entry.entry_id,
      seq: entry.seq,
      createdAt: entry.created_at,
      row: transcriptEntryRowToStoredRow(entry),
    })),
  };
}

export function searchSessionTranscript(
  conversationId: string,
  query: string,
  options: { limit?: number; beforeSeq?: number; orderBySeq?: boolean; matchMode?: 'keyword' | 'phrase' } = {},
): SessionTranscriptRecallMatch[] {
  const transcriptId = getCurrentTranscriptId(conversationId);
  const normalized = query.trim();
  if (!transcriptId || !normalized) return [];
  const limit = Math.min(20, Math.max(1, options.limit ?? 8));
  const beforeSeq = options.beforeSeq ?? Number.MAX_SAFE_INTEGER;
  const db = getSqliteDatabase();
  const phrase = options.matchMode !== 'keyword';
  const hanTerms = phrase ? [] : sessionHanSearchTerms(normalized);
  const ftsRows = db
    .prepare(
      `SELECT e.entry_id, e.seq, e.role, e.created_at, f.content
       FROM transcript_fts f
       JOIN transcript_entries e
         ON e.transcript_id = f.transcript_id AND e.entry_id = f.entry_id
       WHERE (transcript_fts MATCH ?)
         AND f.transcript_id = ?
         AND e.entry_kind <> 'compaction'
         AND e.seq < ?
       ORDER BY ${options.orderBySeq ? 'e.seq DESC' : 'bm25(transcript_fts), e.seq DESC'}
       LIMIT ?`,
    )
    .all(phrase ? escapeFts5Query(normalized) : buildFts5SearchQuery(normalized), transcriptId, beforeSeq, limit);
  const literalTerms = [normalized, ...hanTerms];
  const literalRows = phrase ? db.prepare(`SELECT entry_id, seq, role, created_at, payload_json AS content
    FROM transcript_entries WHERE transcript_id = ? AND entry_kind <> 'compaction' AND seq < ?
      AND payload_json LIKE ? ESCAPE '\\' ORDER BY seq DESC LIMIT ?`)
    .all(transcriptId, beforeSeq, `%${escapeSqlLike(normalized)}%`, limit)
    : db.prepare(`SELECT e.entry_id, e.seq, e.role, e.created_at, f.content
    FROM transcript_fts f JOIN transcript_entries e
      ON e.transcript_id = f.transcript_id AND e.entry_id = f.entry_id
    WHERE f.transcript_id = ? AND e.entry_kind <> 'compaction' AND e.seq < ?
      AND (${literalTerms.map(() => "f.content LIKE ? ESCAPE '\\'").join(' OR ')})
    ORDER BY e.seq DESC LIMIT ?`)
    .all(transcriptId, beforeSeq, ...literalTerms.map(term => `%${escapeSqlLike(term)}%`), limit);
  const seen = new Set<string>();
  const matches = [...ftsRows, ...literalRows]
    .flatMap((row) => {
      const result = row as {
        entry_id: string;
        seq: number;
        role: string | null;
        created_at: number;
        content: string;
      };
      if (seen.has(result.entry_id)) return [];
      seen.add(result.entry_id);
      return [{
        entryId: result.entry_id,
        seq: result.seq,
        role: result.role,
        createdAt: result.created_at,
        content: result.content,
      }];
    });
  if (options.orderBySeq) matches.sort((a, b) => b.seq - a.seq);
  return matches.slice(0, limit);
}

/** Read chronological text entries from a session's active transcript, including voice turns. */
export function readSessionTranscriptEntries(
  conversationId: string,
  options: SessionTranscriptReadOptions = {},
): SessionTranscriptReadResult {
  const transcriptId = getCurrentTranscriptId(conversationId);
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.min(200, Math.max(1, options.limit ?? 40));
  if (!transcriptId) {
    return { entries: [], total: 0, offset, hasMore: false };
  }
  const db = getSqliteDatabase();
  const conditions = [`transcript_id = ?`, `entry_kind <> 'compaction'`];
  const params: Array<string | number> = [transcriptId];
  if (options.since !== undefined) {
    conditions.push(`created_at >= ?`);
    params.push(options.since);
  }
  if (options.until !== undefined) {
    conditions.push(`created_at <= ?`);
    params.push(options.until);
  }
  const orderSql = options.order === 'desc' ? 'DESC' : 'ASC';
  const rows = db
    .prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries
       WHERE ${conditions.join(' AND ')}
       ORDER BY seq ${orderSql}`,
    )
    .all(...params) as TranscriptEntryRow[];

  const allowedRoles = options.roles?.length ? new Set(options.roles) : new Set(['user', 'assistant']);
  const entries: SessionTranscriptRecallMatch[] = [];
  for (const row of rows) {
    const stored = transcriptEntryRowToStoredRow(row);
    let logicalRole = row.role;
    let content = '';
    if (
      row.role === 'custom'
      && stored
      && typeof stored === 'object'
      && (stored as { customType?: unknown }).customType === VOICE_TRANSCRIPT_TYPE
    ) {
      const projected = voiceTranscriptMessage(stored as { content?: unknown; details?: unknown; timestamp?: string | number });
      if (!projected) continue;
      logicalRole = projected.role;
      content = extractFtsContent(projected);
    } else if (row.entry_kind === 'message') {
      content = extractFtsContent(stored);
    } else {
      continue;
    }
    if (!logicalRole || !allowedRoles.has(logicalRole)) continue;
    const trimmed = content.trim();
    if (!trimmed) continue;
    entries.push({
      entryId: row.entry_id,
      seq: row.seq,
      role: logicalRole,
      createdAt: row.created_at,
      content: trimmed,
    });
  }

  const total = entries.length;
  const page = entries.slice(offset, offset + limit);
  return {
    entries: page,
    total,
    offset,
    hasMore: offset + page.length < total,
  };
}

export function loadTranscriptRowsForSession(conversationId: string): TranscriptStoredRow[] {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) {
    return [];
  }
  return loadTranscriptRows(transcriptId);
}

export function loadRecentUserTranscriptRows(conversationId: string, limit: number): TranscriptStoredRow[] {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return [];
  const rows = getSqliteDatabase().prepare(
    `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
     FROM transcript_entries WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user'
     ORDER BY seq DESC LIMIT ?`,
  ).all(transcriptId, limit) as TranscriptEntryRow[];
  return rows.map(transcriptEntryRowToStoredRow);
}

export function loadTranscriptHistoryRowsForSession(conversationId: string): TranscriptStoredRow[] {
  if (!getCurrentTranscriptId(conversationId)) {
    return [];
  }
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT e.entry_id, e.transcript_id, e.seq, e.entry_kind, e.role, e.payload_json, e.created_at
       FROM transcript_entries e
       JOIN transcripts t ON t.transcript_id = e.transcript_id
       WHERE t.conversation_id = ?
         AND (t.status = 'active' OR t.archive_reason IN ('reset', 'stale'))
       ORDER BY t.created_at ASC, t.rowid ASC, e.seq ASC`,
    )
    .all(conversationId) as TranscriptEntryRow[];
  return rows.map(transcriptEntryRowToStoredRow);
}

export function loadTranscriptRows(transcriptId: string): TranscriptStoredRow[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries
       WHERE transcript_id = ?
       ORDER BY seq ASC`,
    )
    .all(transcriptId) as TranscriptEntryRow[];
  return rows.map(transcriptEntryRowToStoredRow);
}

export function loadLlmMessagesForSession(conversationId: string): AgentMessage[] {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return [];
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
       FROM transcript_entries
       WHERE transcript_id = ?
         AND seq >= COALESCE(
           (SELECT MAX(seq) FROM transcript_entries WHERE transcript_id = ? AND entry_kind = 'compaction'),
           1
         )
       ORDER BY seq ASC`,
    )
    .all(transcriptId, transcriptId) as TranscriptEntryRow[];
  const activeRows = rows.map(transcriptEntryRowToStoredRow);
  return buildSessionContextForLlm(activeRows);
}

export function findLatestAssistantTranscriptEntryId(conversationId: string): string | null {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return null;
  const row = getSqliteDatabase()
    .prepare(
      `SELECT entry_id
       FROM transcript_entries
       WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'assistant'
       ORDER BY seq DESC
       LIMIT 1`,
    )
    .get(transcriptId) as { entry_id: string } | undefined;
  return row?.entry_id ?? null;
}

/** Attach generated media to one exact assistant row without rewriting the transcript. */
export function appendMediaToAssistantTranscriptEntry(
  conversationId: string,
  entryId: string,
  media: MediaRef,
): boolean {
  if (!entryId.trim() || !media.uri?.trim()) return false;
  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) return false;
    const row = db
      .prepare(
        `SELECT payload_json
         FROM transcript_entries
         WHERE transcript_id = ? AND entry_id = ? AND entry_kind = 'message' AND role = 'assistant'`,
      )
      .get(transcriptId, entryId) as { payload_json: string } | undefined;
    if (!row) return false;

    let message: AgentMessage & { media?: MediaRef[] };
    try {
      message = JSON.parse(row.payload_json) as AgentMessage & { media?: MediaRef[] };
    } catch {
      return false;
    }
    const existing = Array.isArray(message.media) ? message.media : [];
    if (existing.some((item) => item?.uri === media.uri)) return true;
    const next = { ...message, media: [...existing, media] };
    const result = db.prepare(
      `UPDATE transcript_entries SET payload_json = ?
       WHERE transcript_id = ? AND entry_id = ?`,
    ).run(JSON.stringify(next), transcriptId, entryId);
    return result.changes === 1;
  });
}

export function replaceTranscriptRows(
  conversationId: string,
  rows: TranscriptStoredRow[],
): void {
  if (rows.some(isRuntimeOnlyTranscriptMessage)) {
    throw new Error('Runtime-only messages cannot be persisted in a session transcript');
  }
  runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) {
      throw new Error(`Session not found: ${conversationId}`);
    }

    db.prepare(`DELETE FROM transcript_fts WHERE transcript_id = ?`).run(transcriptId);
    db.prepare(`DELETE FROM transcript_search_fts WHERE transcript_id = ?`).run(transcriptId);
    db.prepare(`DELETE FROM transcript_entries WHERE transcript_id = ?`).run(transcriptId);

    for (const row of rows) {
      insertEntry(db, { transcriptId, conversationId, row });
    }

    const llm = buildSessionContextForLlm(rows);
    const now = Date.now();
    const hasUserMessage = llm.some((message) => message.role === 'user');
    const hiddenUpdate = hasUserMessage && shouldRevealSessionForUserMessage(db, conversationId)
      ? `hidden_from_session_list = 0,`
      : '';
    db.prepare(
      `UPDATE sessions SET
        message_count = ?,
        estimated_tokens = ?,
        ${hiddenUpdate}
        updated_at = ?,
        last_accessed_at = ?,
        last_interaction_at = ?
      WHERE conversation_id = ?`,
    ).run(llm.length, estimateTokensFromMessages(llm), now, now, now, conversationId);
  });
}

/** Keep entry identities and failed-attempt evidence while excluding failed responses from model replay. */
export function archiveFailedModelAttempts(
  conversationId: string,
  afterIndex: number,
  options?: { includeAborted?: boolean },
): void {
  runSqliteWriteTransaction(db => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) throw new Error(`Session not found: ${conversationId}`);
    const rows = db.prepare(`SELECT entry_id, payload_json FROM transcript_entries
      WHERE transcript_id = ? ORDER BY seq`).all(transcriptId) as Array<{ entry_id: string; payload_json: string }>;
    for (const row of rows.slice(afterIndex)) {
      const message = JSON.parse(row.payload_json) as { role?: string; stopReason?: string; timestamp?: number };
      const isFailedStopReason = message.stopReason === 'error'
        || (options?.includeAborted === true && message.stopReason === 'aborted');
      if (message.role !== 'assistant' || !isFailedStopReason) continue;
      const archived = { type: 'custom', customType: 'model_attempt_error', data: message,
        timestamp: new Date(message.timestamp ?? Date.now()).toISOString() };
      db.prepare(`UPDATE transcript_entries SET role = NULL, entry_kind = 'custom', payload_json = ?
        WHERE transcript_id = ? AND entry_id = ?`).run(JSON.stringify(archived), transcriptId, row.entry_id);
      db.prepare('DELETE FROM transcript_fts WHERE transcript_id = ? AND entry_id = ?').run(transcriptId, row.entry_id);
      db.prepare('DELETE FROM transcript_search_fts WHERE transcript_id = ? AND entry_id = ?').run(transcriptId, row.entry_id);
    }
    const messages = buildSessionContextForLlm(loadTranscriptRowsForSession(conversationId));
    db.prepare('UPDATE sessions SET message_count = ?, estimated_tokens = ? WHERE conversation_id = ?')
      .run(messages.length, estimateTokensFromMessages(messages), conversationId);
  });
}

export function paginateTranscriptMessages(
  conversationId: string,
  options: {
    offset?: number;
    limit?: number;
    beforeIndex?: number;
    includeContext?: boolean;
    /** Main Chat excludes the durable voice side stream; raw exports remain complete. */
    excludeVoiceConversation?: boolean;
    /** Include reset/rollover transcripts for read-only conversation history. */
    includeArchived?: boolean;
    /** Count user turns rather than diagnostic rows for compact chat history. */
    userTurns?: boolean;
    /** Extend the trailing page backward to the opening user row within `maxRows`. */
    alignTailToUser?: boolean;
    /** Upper bound on raw transcript rows fetched when counting user turns or aligning tail. */
    maxRows?: number;
    /** Skip building LLM context messages when the caller only consumes raw rows. */
    skipLlmMessages?: boolean;
  } = {},
): {
  rows: TranscriptStoredRow[];
  messages: AgentMessage[];
  total: number;
  startSeq: number;
  endSeq: number;
  revision: number;
} {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) {
    return { rows: [], messages: [], total: 0, startSeq: 0, endSeq: 0, revision: 0 };
  }

  const db = getSqliteDatabase();
  const kinds = options.includeContext ? ['message', 'context'] : ['message'];
  const kindPlaceholders = kinds.map(() => '?').join(', ');
  const includeArchived = options.includeArchived === true;
  const transcriptWhere = includeArchived
    ? `t.conversation_id = ? AND (t.status = 'active' OR t.archive_reason IN ('reset', 'stale'))`
    : 'e.transcript_id = ?';
  const visibleWhere = options.excludeVoiceConversation ? ` AND COALESCE(json_extract(e.payload_json, '$.metadata.voiceConversation'), 0) != 1
    AND NOT (COALESCE(e.role, '') = 'custom' AND COALESCE(json_extract(e.payload_json, '$.customType'), '') IN ('voice_omni_transcript', 'voice_agent_instruction')
      AND COALESCE(json_extract(e.payload_json, '$.display'), 1) = 0)
    AND NOT (COALESCE(json_extract(e.payload_json, '$.customType'), '') = 'turn_outcome' AND EXISTS (
      SELECT 1 FROM session_inputs vi WHERE vi.conversation_id = t.conversation_id
        AND vi.run_id = json_extract(e.payload_json, '$.data.turnId')
        AND json_extract(vi.origin_json, '$.type') = 'channel' AND json_extract(vi.origin_json, '$.channel') = 'voice'))` : '';
  const transcriptArg = includeArchived ? conversationId : transcriptId;
  // Read the external write stamp before the revision so a racing append cannot
  // be counted again on the next page.
  const version = options.excludeVoiceConversation && options.includeContext && !includeArchived && !db.isTransaction
    ? Number(db.prepare('PRAGMA data_version').get()?.data_version)
    : undefined;

  const revisionRow = db.prepare(
    `SELECT COALESCE(MAX(seq), 0) AS revision
     FROM transcript_entries
     WHERE transcript_id = ? AND entry_kind IN (${kindPlaceholders})`,
  ).get(transcriptId, ...kinds) as { revision: number };

  const count = (after?: number) => (db.prepare(
    `SELECT COUNT(*) AS total
     FROM transcript_entries e JOIN transcripts t ON t.transcript_id = e.transcript_id
     WHERE ${transcriptWhere}${after === undefined ? '' : ' AND e.seq > ?'}
       AND e.entry_kind IN (${kindPlaceholders})${visibleWhere}`,
  ).get(transcriptArg, ...(after === undefined ? [] : [after]), ...kinds) as { total: number }).total;
  const prefix = version !== undefined
    ? visibleHistoryPrefix(db, conversationId, transcriptId, version, revisionRow.revision, count)
    : undefined;
  const total = prefix?.total ?? count();

  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const end = options.beforeIndex !== undefined && Number.isFinite(options.beforeIndex)
    ? Math.min(total, Math.max(0, Math.trunc(options.beforeIndex)))
    : Math.max(0, total - offset);

  // Cursors count visible rows, not seq values. Scan from the nearer end of the
  // same filtered ordering instead of numbering every payload for each page.
  function readWindow<T>(columns: string, size: number): T[] {
    if (size <= 0) return [];
    const beforeSeq = prefix?.boundaries.get(end);
    const fromTail = beforeSeq !== undefined || total - end <= end - size;
    const direction = fromTail ? 'DESC' : 'ASC';
    const order = includeArchived
      ? `t.created_at ${direction}, t.rowid ${direction}, e.seq ${direction}`
      : `e.seq ${direction}`;
    const records = db.prepare(
      `SELECT ${columns}
       FROM transcript_entries e JOIN transcripts t ON t.transcript_id = e.transcript_id
       WHERE ${transcriptWhere}${beforeSeq === undefined ? '' : ' AND e.seq < ?'}
         AND e.entry_kind IN (${kindPlaceholders})${visibleWhere}
       ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).all(transcriptArg, ...(beforeSeq === undefined ? [] : [beforeSeq]), ...kinds, size,
      beforeSeq !== undefined ? 0 : fromTail ? total - end : end - size) as T[];
    return fromTail ? records.reverse() : records;
  }

  let size = Math.min(end, limit);
  if (options.userTurns) {
    const cap = options.maxRows !== undefined && Number.isFinite(options.maxRows)
      ? Math.min(end, Math.max(1, Math.trunc(options.maxRows))) : end;
    const roles = readWindow<{ role: string | null }>('e.role', cap);
    // Keep leading context if the whole prefix fits. Otherwise prefer a user
    // boundary, falling back to the raw cap for a single oversized tool run.
    size = cap;
    let turns = 0;
    let boundary = cap;
    for (let i = roles.length - 1; i >= 0; i--) {
      if (roles[i].role !== 'user') continue;
      if (++turns > limit) break;
      boundary = roles.length - i;
    }
    if (turns > limit || cap < end) size = boundary;
  } else if (options.alignTailToUser && end > limit) {
    const cap = options.maxRows !== undefined && Number.isFinite(options.maxRows)
      ? Math.min(end, Math.max(limit, Math.trunc(options.maxRows)))
      : Math.min(end, 250);
    const roles = readWindow<{ role: string | null }>('e.role', cap);
    const defaultStart = Math.max(0, roles.length - limit);
    if (roles[defaultStart]?.role !== 'user') {
      for (let i = defaultStart; i >= 0; i--) {
        if (roles[i].role === 'user') {
          size = roles.length - i;
          break;
        }
      }
    }
  }

  const rows = readWindow<TranscriptEntryRow>(
    'e.entry_id, e.transcript_id, e.seq, e.entry_kind, e.role, e.payload_json, e.created_at',
    size,
  );
  if (prefix && rows.length && end > rows.length) {
    prefix.boundaries.set(end - rows.length, rows[0]!.seq);
    if (prefix.boundaries.size > 128) prefix.boundaries.delete(prefix.boundaries.keys().next().value!);
  }
  const storedRows = rows.map(transcriptEntryRowToStoredRow);
  const messages = options.skipLlmMessages ? [] : buildSessionContextForLlm(storedRows);
  const startSeq = rows[0]?.seq ?? 0;
  const endSeq = rows[rows.length - 1]?.seq ?? 0;
  return { rows: storedRows, messages, total, startSeq, endSeq, revision: revisionRow.revision };
}

export interface TranscriptSyncState {
  transcriptId: string;
  revision: number;
  count: number;
  bytes: number;
  prefixCount: number;
  prefixBytes: number;
  reactionStamp: string;
}

export function getTranscriptSyncState(
  conversationId: string,
  options: { includeContext?: boolean; upToSeq?: number } = {},
): TranscriptSyncState | null {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return null;
  const db = getSqliteDatabase();
  const kinds = options.includeContext ? ['message', 'context'] : ['message'];
  const kindPlaceholders = kinds.map(() => '?').join(', ');

  const current = db.prepare(
    `SELECT COUNT(*) AS cnt, COALESCE(MAX(seq), 0) AS revision, COALESCE(SUM(length(payload_json)), 0) AS bytes
     FROM transcript_entries
     WHERE transcript_id = ? AND entry_kind IN (${kindPlaceholders})`,
  ).get(transcriptId, ...kinds) as { cnt: number; revision: number; bytes: number };

  let prefixCount = current.cnt;
  let prefixBytes = current.bytes;
  if (options.upToSeq !== undefined && Number.isFinite(options.upToSeq)) {
    const upToSeq = Math.max(0, Math.trunc(options.upToSeq));
    if (upToSeq < current.revision) {
      const prefix = db.prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(length(payload_json)), 0) AS bytes
         FROM transcript_entries
         WHERE transcript_id = ? AND entry_kind IN (${kindPlaceholders}) AND seq <= ?`,
      ).get(transcriptId, ...kinds, upToSeq) as { cnt: number; bytes: number };
      prefixCount = prefix.cnt;
      prefixBytes = prefix.bytes;
    }
  }

  let reactionStamp = '0-0';
  try {
    const reaction = db.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(MAX(created_at_ms), 0) AS maxTs
       FROM session_agent_reactions
       WHERE conversation_id = ? AND transcript_id = ?`,
    ).get(conversationId, transcriptId) as { cnt: number; maxTs: number } | undefined;
    if (reaction) reactionStamp = `${reaction.cnt}-${reaction.maxTs}`;
  } catch {
    // Minimal test databases without the reactions table fall back to a constant stamp.
  }

  return {
    transcriptId,
    revision: current.revision,
    count: current.cnt,
    bytes: current.bytes,
    prefixCount,
    prefixBytes,
    reactionStamp,
  };
}

export function loadTranscriptDeltaMessages(
  conversationId: string,
  options: {
    afterSeq: number;
    maxRows: number;
    includeContext?: boolean;
    excludeVoiceConversation?: boolean;
  },
):
  | { status: 'ok'; rows: TranscriptStoredRow[]; visiblePrefixCount: number; total: number; revision: number }
  | { status: 'fallback' } {
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return { status: 'fallback' };
  const db = getSqliteDatabase();
  const kinds = options.includeContext ? ['message', 'context'] : ['message'];
  const kindPlaceholders = kinds.map(() => '?').join(', ');
  const visibleWhere = options.excludeVoiceConversation ? ` AND COALESCE(json_extract(e.payload_json, '$.metadata.voiceConversation'), 0) != 1
    AND NOT (COALESCE(e.role, '') = 'custom' AND COALESCE(json_extract(e.payload_json, '$.customType'), '') IN ('voice_omni_transcript', 'voice_agent_instruction')
      AND COALESCE(json_extract(e.payload_json, '$.display'), 1) = 0)
    AND NOT (COALESCE(json_extract(e.payload_json, '$.customType'), '') = 'turn_outcome' AND EXISTS (
      SELECT 1 FROM session_inputs vi WHERE vi.conversation_id = t.conversation_id
        AND vi.run_id = json_extract(e.payload_json, '$.data.turnId')
        AND json_extract(vi.origin_json, '$.type') = 'channel' AND json_extract(vi.origin_json, '$.channel') = 'voice'))` : '';

  const afterSeq = Math.max(0, Math.trunc(options.afterSeq));
  const maxRows = Math.max(1, Math.trunc(options.maxRows));
  const deltaRows = db.prepare(
    `SELECT e.entry_id, e.transcript_id, e.seq, e.entry_kind, e.role, e.payload_json, e.created_at
     FROM transcript_entries e
     JOIN transcripts t ON t.transcript_id = e.transcript_id
     WHERE e.transcript_id = ? AND e.entry_kind IN (${kindPlaceholders}) AND e.seq > ?${visibleWhere}
     ORDER BY e.seq ASC
     LIMIT ?`,
  ).all(transcriptId, ...kinds, afterSeq, maxRows + 1) as TranscriptEntryRow[];

  if (deltaRows.length > maxRows) {
    return { status: 'fallback' };
  }

  // If the first delta row is a tool result whose matching assistant toolCall lives before afterSeq,
  // fall back to a snapshot so tool-call / delivery / generated-media pairing stays intact.
  const firstRole = deltaRows[0]?.role;
  if (firstRole === 'tool' || firstRole === 'toolResult') {
    return { status: 'fallback' };
  }

  const prefixRow = db.prepare(
    `SELECT COUNT(*) AS total
     FROM transcript_entries e
     JOIN transcripts t ON t.transcript_id = e.transcript_id
     WHERE e.transcript_id = ? AND e.entry_kind IN (${kindPlaceholders}) AND e.seq <= ?${visibleWhere}`,
  ).get(transcriptId, ...kinds, afterSeq) as { total: number };
  const revisionRow = db.prepare(
    `SELECT COALESCE(MAX(seq), 0) AS revision
     FROM transcript_entries
     WHERE transcript_id = ? AND entry_kind IN (${kindPlaceholders})`,
  ).get(transcriptId, ...kinds) as { revision: number };

  return {
    status: 'ok',
    rows: deltaRows.map(transcriptEntryRowToStoredRow),
    visiblePrefixCount: prefixRow.total,
    total: prefixRow.total + deltaRows.length,
    revision: revisionRow.revision,
  };
}

export function listCompactionBoundaries(conversationId: string): CompactionBoundarySummary[] {
  const db = getSqliteDatabase();
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return [];
  const rows = db
    .prepare(
      `SELECT entry_id, seq, payload_json, created_at
       FROM transcript_entries
       WHERE transcript_id = ? AND entry_kind = 'compaction'
       ORDER BY seq DESC`,
    )
    .all(transcriptId) as Array<{
    entry_id: string;
    seq: number;
    payload_json: string;
    created_at: number;
  }>;

  return rows.map((row) => {
    const payload = JSON.parse(row.payload_json) as XopcTranscriptCompactionEntry;
    return {
      id: row.entry_id,
      seq: row.seq,
      createdAt: new Date(row.created_at).toISOString(),
      messageCount: payload.messages.length,
      tokensBefore: payload.tokensBefore,
      tokensAfter: payload.tokensAfter,
      summaryPreview: payload.summary.slice(0, 500),
      audit: payload.audit,
    };
  });
}

export function restoreBeforeCompactionBoundary(conversationId: string, compactionId: string): void {
  runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) throw new Error(`Session not found: ${conversationId}`);
    const boundary = db
      .prepare(
        `SELECT seq FROM transcript_entries
         WHERE transcript_id = ? AND entry_id = ? AND entry_kind = 'compaction'`,
      )
      .get(transcriptId, compactionId) as { seq: number } | undefined;
    if (!boundary) throw new Error(`Compaction boundary not found: ${compactionId}`);
    const removedEntryIds = db
      .prepare(
        `SELECT entry_id
         FROM transcript_entries
         WHERE transcript_id = ? AND seq >= ?`,
      )
      .all(transcriptId, boundary.seq) as Array<{ entry_id: string }>;
    for (const entry of removedEntryIds) {
      db.prepare(`DELETE FROM transcript_fts WHERE entry_id = ?`).run(entry.entry_id);
      db.prepare(`DELETE FROM transcript_search_fts WHERE entry_id = ?`).run(entry.entry_id);
    }
    db.prepare(`DELETE FROM transcript_entries WHERE transcript_id = ? AND seq >= ?`)
      .run(transcriptId, boundary.seq);
    const remainingEntries = db
      .prepare(
        `SELECT entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at
         FROM transcript_entries
         WHERE transcript_id = ?
         ORDER BY seq ASC`,
      )
      .all(transcriptId) as TranscriptEntryRow[];
    const restoredMessages = buildSessionContextForLlm(remainingEntries.map(transcriptEntryRowToStoredRow));
    if (restoredMessages.length === 0) {
      throw new Error(`No restorable context exists before compaction boundary: ${compactionId}`);
    }
    const tokensAfter = estimateTokensFromMessages(restoredMessages);
    const compactedCount = remainingEntries.filter((entry) => entry.entry_kind === 'compaction').length;
    const now = Date.now();
    db.prepare(
      `UPDATE sessions SET
        message_count = ?,
        estimated_tokens = ?,
        compacted_count = ?,
        updated_at = ?,
        last_accessed_at = ?,
        last_interaction_at = ?
      WHERE conversation_id = ?`,
    ).run(restoredMessages.length, tokensAfter, compactedCount, now, now, now, conversationId);
  });
}
