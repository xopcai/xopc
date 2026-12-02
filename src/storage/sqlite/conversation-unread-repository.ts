import type { DatabaseSync } from 'node:sqlite';
import { TASK_RESULT_DELIVERY_TYPE } from '@xopcai/gateway-contract';

import { SESSION_SOURCE_SQL } from './session-identity-sql.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export type ConversationUnreadDomain = 'ada' | 'conversations';

export type ConversationUnreadReason =
  | 'assistant_reply'
  | 'proactive'
  | 'task_result'
  | 'marked_read'
  | 'user_message'
  | 'reset'
  | 'archived'
  | 'deleted'
  | 'updated';

export interface ConversationUnreadSnapshot {
  conversationId: string;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
}

export interface ConversationUnreadItem extends ConversationUnreadSnapshot {
  hasActiveRun: boolean;
}

export interface ConversationUnreadSummary {
  ada: ConversationUnreadItem | null;
  conversations: {
    totalUnreadCount: number;
    unreadConversationCount: number;
    activeRunCount: number;
    byConversation: ConversationUnreadItem[];
  };
}

export interface ConversationUnreadPreview {
  title: string;
  text: string;
}

export interface ConversationUnreadEventPayload {
  conversationId: string;
  domain: ConversationUnreadDomain;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
  totalDomainUnread: number;
  unreadConversationCount: number;
  preview?: ConversationUnreadPreview | null;
  reason: ConversationUnreadReason;
}

const DELIVERABLE_UNREAD_ENTRY_SQL = `(
  (e.role = 'assistant'
    AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) != 1
    AND COALESCE(json_extract(e.payload_json, '$.stopReason'), '') != 'toolUse'
    AND (
      EXISTS (
        SELECT 1 FROM json_each(e.payload_json, '$.content')
        WHERE (json_extract(value, '$.type') = 'text' AND length(trim(json_extract(value, '$.text'))) > 0)
           OR json_extract(value, '$.type') IN ('image', 'audio', 'video', 'file', 'document', 'media')
      )
      OR (
        json_type(e.payload_json, '$.content') = 'text'
        AND length(trim(json_extract(e.payload_json, '$.content'))) > 0
      )
    )
  )
  OR (json_extract(e.payload_json, '$.customType') = 'personal_proactive_message')
  OR (json_extract(e.payload_json, '$.customType') = ?
    AND json_extract(e.payload_json, '$.details.deliveryId') LIKE 'reply:%')
)`;

const VISIBLE_PREVIEW_ENTRY_SQL = `(
  (e.role IN ('user', 'assistant')
    AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) != 1
    AND (e.role != 'assistant' OR COALESCE(json_extract(e.payload_json, '$.stopReason'), '') != 'toolUse')
    AND (
      EXISTS (
        SELECT 1 FROM json_each(e.payload_json, '$.content')
        WHERE (
          json_extract(value, '$.type') = 'text'
          AND length(trim(json_extract(value, '$.text'))) > 0
          AND trim(json_extract(value, '$.text')) != 'NO_REPLY'
        )
        OR json_extract(value, '$.type') IN ('image', 'audio', 'video', 'file', 'document', 'media')
      )
      OR (
        json_type(e.payload_json, '$.content') = 'text'
        AND length(trim(json_extract(e.payload_json, '$.content'))) > 0
        AND trim(json_extract(e.payload_json, '$.content')) != 'NO_REPLY'
      )
    )
  )
  OR (json_extract(e.payload_json, '$.customType') = 'personal_proactive_message')
  OR (json_extract(e.payload_json, '$.customType') = ?
    AND json_extract(e.payload_json, '$.details.deliveryId') LIKE 'reply:%')
)`;

const IS_PERSONAL_SESSION_SQL =
  `COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.personalAgent') END, 0) = 1`;

const ORDINARY_VISIBLE_CONVERSATION_SQL = `(
  s.hidden_from_session_list = 0
  AND s.status != 'archived'
  AND s.session_type = 'chat'
  AND NOT (${IS_PERSONAL_SESSION_SQL})
  AND ${SESSION_SOURCE_SQL} != 'automation'
  AND NOT (
    s.source_channel = 'automation'
    AND (
      COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.systemInternal') END, 0) = 1
      OR COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.automationId') END, '') LIKE 'system-memory-%'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM task_sessions worker
    JOIN task_origin_links origin ON origin.task_id = worker.task_id
    JOIN sessions parent ON parent.conversation_id = origin.conversation_id
    WHERE worker.conversation_id = s.conversation_id AND worker.role = 'execution'
      AND (
        COALESCE(CASE WHEN json_valid(parent.custom_data_json)
          THEN json_extract(parent.custom_data_json, '$.keepHiddenFromSessionList') END, 0) = 1
        OR parent.hidden_from_session_list = 0
      )
  )
)`;

function effectiveReadSeq(row: {
  transcriptId: string;
  cursorTranscriptId: string | null;
  cursorSeq: number | null;
  legacyTranscriptId: string | null;
  legacySeq: number | null;
}): number {
  if (row.cursorTranscriptId === row.transcriptId && typeof row.cursorSeq === 'number') {
    return Math.max(0, Math.trunc(row.cursorSeq));
  }
  if (row.legacyTranscriptId === row.transcriptId && typeof row.legacySeq === 'number') {
    return Math.max(0, Math.trunc(row.legacySeq));
  }
  return 0;
}

function cleanMarkdownPreview(text: string): string {
  return text
    .replace(/```[\w-]*\s*/g, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => alt.trim() || '[Image]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function extractPreviewText(payloadJson: string): string {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    if (typeof parsed.content === 'string') {
      const cleaned = cleanMarkdownPreview(parsed.content);
      if (cleaned && cleaned !== 'NO_REPLY') return cleaned;
    }
    if (Array.isArray(parsed.content)) {
      const texts: string[] = [];
      let mediaKind: string | null = null;
      for (const block of parsed.content) {
        if (!block || typeof block !== 'object') continue;
        const item = block as Record<string, unknown>;
        if (item.type === 'text' && typeof item.text === 'string') {
          const t = item.text.trim();
          if (t && t !== 'NO_REPLY') texts.push(t);
        } else if (!mediaKind && typeof item.type === 'string' && ['image', 'audio', 'video', 'file', 'document', 'media'].includes(item.type)) {
          mediaKind = item.type;
        }
      }
      if (texts.length > 0) {
        const cleaned = cleanMarkdownPreview(texts.join(' '));
        if (cleaned) return cleaned;
      }
      if (mediaKind === 'image') return '[Image]';
      if (mediaKind === 'audio') return '[Audio]';
      if (mediaKind === 'video') return '[Video]';
      if (mediaKind) return '[Attachment]';
    }
    const details = parsed.details as Record<string, unknown> | undefined;
    if (details && typeof details.text === 'string' && details.text.trim()) {
      const cleaned = cleanMarkdownPreview(details.text);
      if (cleaned) return cleaned;
    }
  } catch {
    // Ignore malformed payload preview extraction.
  }
  return '';
}

export function classifyConversationUnreadDomain(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadDomain | null {
  const row = db.prepare(
    `SELECT
       ${IS_PERSONAL_SESSION_SQL} AS isPersonal,
       CASE WHEN ${ORDINARY_VISIBLE_CONVERSATION_SQL} THEN 1 ELSE 0 END AS isOrdinary
     FROM sessions s
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as { isPersonal: number; isOrdinary: number } | undefined;
  if (!row) return null;
  if (row.isPersonal === 1) return 'ada';
  if (row.isOrdinary === 1) return 'conversations';
  return null;
}

export function readConversationUnreadSnapshot(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadSnapshot | null {
  const session = db.prepare(
    `SELECT s.active_transcript_id AS transcriptId,
       c.transcript_id AS cursorTranscriptId,
       c.last_read_seq AS cursorSeq,
       CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.personalRead.transcriptId') END AS legacyTranscriptId,
       CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.personalRead.lastSeq') END AS legacySeq
     FROM sessions s
     LEFT JOIN conversation_read_cursors c ON c.conversation_id = s.conversation_id
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as
    | {
      transcriptId: string;
      cursorTranscriptId: string | null;
      cursorSeq: number | null;
      legacyTranscriptId: string | null;
      legacySeq: number | null;
    }
    | undefined;
  if (!session?.transcriptId) return null;
  const readSeq = effectiveReadSeq(session);
  const result = db.prepare(
    `SELECT
       (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = ?) AS lastSeq,
       COUNT(*) AS unreadCount
     FROM transcript_entries e
     WHERE e.transcript_id = ? AND e.seq > ? AND ${DELIVERABLE_UNREAD_ENTRY_SQL}`,
  ).get(session.transcriptId, session.transcriptId, readSeq, TASK_RESULT_DELIVERY_TYPE) as {
    lastSeq: number;
    unreadCount: number;
  };
  return {
    conversationId,
    transcriptId: session.transcriptId,
    lastSeq: result.lastSeq ?? 0,
    unreadCount: result.unreadCount ?? 0,
  };
}

export function updateConversationReadCursor(
  conversationId: string,
  transcriptId: string,
  lastSeq: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  const safeSeq = Math.max(0, Math.trunc(lastSeq));
  const session = db.prepare(
    `SELECT s.active_transcript_id AS activeTranscriptId,
       ${IS_PERSONAL_SESSION_SQL} AS isPersonal,
       (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = s.active_transcript_id) AS maxSeq
     FROM sessions s
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as { activeTranscriptId: string; isPersonal: number; maxSeq: number } | undefined;
  if (!session || session.activeTranscriptId !== transcriptId) return;
  if (safeSeq > session.maxSeq) return;

  const now = Date.now();
  db.prepare(
    `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       transcript_id = excluded.transcript_id,
       last_read_seq = CASE
         WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
         WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
         ELSE conversation_read_cursors.last_read_seq
       END,
       updated_at = excluded.updated_at`,
  ).run(conversationId, transcriptId, safeSeq, now);

  if (session.isPersonal === 1) {
    db.prepare(
      `UPDATE sessions SET custom_data_json = json_set(COALESCE(custom_data_json, '{}'),
        '$.personalRead', json_object('transcriptId', ?, 'lastSeq', ?))
       WHERE conversation_id = ? AND active_transcript_id = ?
         AND (COALESCE(CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.personalRead.transcriptId') END, '') != ?
           OR COALESCE(CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.personalRead.lastSeq') END, 0) <= ?)`,
    ).run(transcriptId, safeSeq, conversationId, transcriptId, transcriptId, safeSeq);
  }
}

export function advanceConversationReadCursorOnUserMessage(
  conversationId: string,
  transcriptId: string,
  seq: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  const safeSeq = Math.max(0, Math.trunc(seq));
  if (safeSeq <= 0) return;
  const now = Date.now();
  db.prepare(
    `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       transcript_id = excluded.transcript_id,
       last_read_seq = CASE
         WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
         WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
         ELSE conversation_read_cursors.last_read_seq
       END,
       updated_at = excluded.updated_at`,
  ).run(conversationId, transcriptId, safeSeq, now);

  const isPersonal = db.prepare(
    `SELECT ${IS_PERSONAL_SESSION_SQL} AS isPersonal FROM sessions s WHERE s.conversation_id = ?`,
  ).get(conversationId) as { isPersonal: number } | undefined;
  if (isPersonal?.isPersonal === 1) {
    db.prepare(
      `UPDATE sessions SET custom_data_json = json_set(COALESCE(custom_data_json, '{}'),
        '$.personalRead', json_object('transcriptId', ?, 'lastSeq', ?))
       WHERE conversation_id = ? AND active_transcript_id = ?
         AND (COALESCE(CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.personalRead.transcriptId') END, '') != ?
           OR COALESCE(CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.personalRead.lastSeq') END, 0) <= ?)`,
    ).run(transcriptId, safeSeq, conversationId, transcriptId, transcriptId, safeSeq);
  }
}

export function markAllOrdinaryConversationsRead(
  db?: DatabaseSync,
): ConversationUnreadSnapshot[] {
  const now = Date.now();
  const apply = (txDb: DatabaseSync): ConversationUnreadSnapshot[] => {
    const rows = txDb.prepare(
      `SELECT
         s.conversation_id AS conversationId,
         s.active_transcript_id AS transcriptId,
         COALESCE((SELECT MAX(e.seq) FROM transcript_entries e WHERE e.transcript_id = s.active_transcript_id), 0) AS lastSeq
       FROM sessions s
       WHERE ${ORDINARY_VISIBLE_CONVERSATION_SQL}`,
    ).all() as Array<{ conversationId: string; transcriptId: string; lastSeq: number }>;

    const upsert = txDb.prepare(
      `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         transcript_id = excluded.transcript_id,
         last_read_seq = CASE
           WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
           WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
           ELSE conversation_read_cursors.last_read_seq
         END,
         updated_at = excluded.updated_at`,
    );

    const updated: ConversationUnreadSnapshot[] = [];
    for (const row of rows) {
      upsert.run(row.conversationId, row.transcriptId, row.lastSeq, now);
      updated.push({
        conversationId: row.conversationId,
        transcriptId: row.transcriptId,
        lastSeq: row.lastSeq,
        unreadCount: 0,
      });
    }
    return updated;
  };
  return db ? apply(db) : runSqliteWriteTransaction(apply);
}

export function readConversationUnreadMap(
  conversationIds: readonly string[],
  db: DatabaseSync = getSqliteDatabase(),
): Map<string, ConversationUnreadSnapshot> {
  const result = new Map<string, ConversationUnreadSnapshot>();
  const uniqueIds = [...new Set(conversationIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT
       s.conversation_id AS conversationId,
       s.active_transcript_id AS transcriptId,
       COALESCE((SELECT MAX(seq) FROM transcript_entries WHERE transcript_id = s.active_transcript_id), 0) AS lastSeq,
       (
         SELECT COUNT(*)
         FROM transcript_entries e
         WHERE e.transcript_id = s.active_transcript_id
           AND e.seq > CASE
             WHEN c.transcript_id = s.active_transcript_id THEN COALESCE(c.last_read_seq, 0)
             WHEN json_valid(s.custom_data_json)
               AND json_extract(s.custom_data_json, '$.personalRead.transcriptId') = s.active_transcript_id
               THEN COALESCE(CAST(json_extract(s.custom_data_json, '$.personalRead.lastSeq') AS INTEGER), 0)
             ELSE 0
           END
           AND ${DELIVERABLE_UNREAD_ENTRY_SQL}
       ) AS unreadCount
     FROM sessions s
     LEFT JOIN conversation_read_cursors c ON c.conversation_id = s.conversation_id
     WHERE s.conversation_id IN (${placeholders})`,
  ).all(TASK_RESULT_DELIVERY_TYPE, ...uniqueIds) as Array<{
    conversationId: string;
    transcriptId: string;
    lastSeq: number;
    unreadCount: number;
  }>;

  for (const row of rows) {
    result.set(row.conversationId, {
      conversationId: row.conversationId,
      transcriptId: row.transcriptId,
      lastSeq: row.lastSeq ?? 0,
      unreadCount: row.unreadCount ?? 0,
    });
  }
  return result;
}

export function readConversationLastMessagePreviewMap(
  conversationIds: readonly string[],
  db?: DatabaseSync,
): Map<string, string> {
  const result = new Map<string, string>();
  const uniqueIds = [...new Set(conversationIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;
  const database = db ?? getSqliteDatabase();
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = database.prepare(
    `SELECT
       s.conversation_id AS conversationId,
       (
         SELECT e.payload_json
         FROM transcript_entries e
         WHERE e.transcript_id = s.active_transcript_id
           AND ${VISIBLE_PREVIEW_ENTRY_SQL}
         ORDER BY e.seq DESC
         LIMIT 1
       ) AS payloadJson
     FROM sessions s
     WHERE s.conversation_id IN (${placeholders})`,
  ).all(TASK_RESULT_DELIVERY_TYPE, ...uniqueIds) as Array<{
    conversationId: string;
    payloadJson: string | null;
  }>;

  for (const row of rows) {
    if (!row.payloadJson) continue;
    const text = extractPreviewText(row.payloadJson);
    if (text) {
      result.set(row.conversationId, text);
    }
  }
  return result;
}

export function readConversationUnreadSummary(
  options: {
    adaConversationId?: string | null;
    activeRunConversationIds?: ReadonlySet<string>;
  } = {},
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadSummary {
  const activeRuns = options.activeRunConversationIds ?? new Set<string>();
  const adaId = options.adaConversationId?.trim() || null;

  let ada: ConversationUnreadItem | null = null;
  if (adaId) {
    const snap = readConversationUnreadSnapshot(adaId, db);
    if (snap) {
      ada = { ...snap, hasActiveRun: activeRuns.has(adaId) };
    }
  }

  const ordinaryRows = db.prepare(
    `SELECT
       s.conversation_id AS conversationId,
       s.active_transcript_id AS transcriptId,
       COALESCE((SELECT MAX(seq) FROM transcript_entries WHERE transcript_id = s.active_transcript_id), 0) AS lastSeq,
       (
         SELECT COUNT(*)
         FROM transcript_entries e
         WHERE e.transcript_id = s.active_transcript_id
           AND e.seq > CASE
             WHEN c.transcript_id = s.active_transcript_id THEN COALESCE(c.last_read_seq, 0)
             ELSE 0
           END
           AND ${DELIVERABLE_UNREAD_ENTRY_SQL}
       ) AS unreadCount
     FROM sessions s
     LEFT JOIN conversation_read_cursors c ON c.conversation_id = s.conversation_id
     WHERE ${ORDINARY_VISIBLE_CONVERSATION_SQL}
     ORDER BY s.updated_at DESC`,
  ).all(TASK_RESULT_DELIVERY_TYPE) as Array<{
    conversationId: string;
    transcriptId: string;
    lastSeq: number;
    unreadCount: number;
  }>;

  let totalUnreadCount = 0;
  let unreadConversationCount = 0;
  let activeRunCount = 0;
  const byConversation: ConversationUnreadItem[] = [];

  for (const row of ordinaryRows) {
    const unreadCount = row.unreadCount ?? 0;
    const hasActiveRun = activeRuns.has(row.conversationId);
    if (unreadCount > 0) {
      totalUnreadCount += unreadCount;
      unreadConversationCount += 1;
    }
    if (hasActiveRun) {
      activeRunCount += 1;
    }
    if (unreadCount > 0 || hasActiveRun) {
      byConversation.push({
        conversationId: row.conversationId,
        transcriptId: row.transcriptId,
        lastSeq: row.lastSeq ?? 0,
        unreadCount,
        hasActiveRun,
      });
    }
  }

  return {
    ada,
    conversations: {
      totalUnreadCount,
      unreadConversationCount,
      activeRunCount,
      byConversation,
    },
  };
}

export function buildConversationUnreadEventPayload(
  conversationId: string,
  reason: ConversationUnreadReason,
  options: {
    fallbackDomain?: ConversationUnreadDomain | null;
    adaDisplayName?: string | null;
    includePreview?: boolean;
  } = {},
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadEventPayload | null {
  const detectedDomain = classifyConversationUnreadDomain(conversationId, db);
  const domain = detectedDomain ?? options.fallbackDomain ?? null;
  if (!domain) return null;

  const snap = detectedDomain ? readConversationUnreadSnapshot(conversationId, db) : null;
  const unreadCount = snap?.unreadCount ?? 0;
  const transcriptId = snap?.transcriptId ?? '';
  const lastSeq = snap?.lastSeq ?? 0;

  let totalDomainUnread = unreadCount;
  let unreadConversationCount = unreadCount > 0 ? 1 : 0;

  if (domain === 'conversations') {
    const summary = readConversationUnreadSummary({}, db);
    totalDomainUnread = summary.conversations.totalUnreadCount;
    unreadConversationCount = summary.conversations.unreadConversationCount;
  }

  let preview: ConversationUnreadPreview | null = null;
  if (options.includePreview && unreadCount > 0 && transcriptId) {
    const meta = db.prepare(
      `SELECT name FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { name: string | null } | undefined;
    const latest = db.prepare(
      `SELECT e.payload_json AS payloadJson
       FROM transcript_entries e
       WHERE e.transcript_id = ? AND ${DELIVERABLE_UNREAD_ENTRY_SQL}
       ORDER BY e.seq DESC
       LIMIT 1`,
    ).get(transcriptId, TASK_RESULT_DELIVERY_TYPE) as { payloadJson: string } | undefined;
    const text = latest ? extractPreviewText(latest.payloadJson) : '';
    const title = domain === 'ada'
      ? (options.adaDisplayName?.trim() || 'Ada')
      : (meta?.name?.trim() || '');
    if (text) {
      preview = { title, text };
    }
  }

  return {
    conversationId,
    domain,
    transcriptId,
    lastSeq,
    unreadCount,
    totalDomainUnread,
    unreadConversationCount,
    ...(preview ? { preview } : {}),
    reason,
  };
}
