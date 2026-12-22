import type { DatabaseSync } from 'node:sqlite';
import { TASK_RESULT_DELIVERY_TYPE } from '@xopcai/gateway-contract';

import { SESSION_SOURCE_SQL } from './session-identity-sql.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export type ConversationUnreadDomain = 'assistant' | 'conversations';

export type ConversationUnreadReason =
  | 'assistant_reply'
  | 'proactive'
  | 'task_result'
  | 'marked_read'
  | 'marked_unread'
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
  assistant: ConversationUnreadItem | null;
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
  OR (json_extract(e.payload_json, '$.customType') = 'proactive_message')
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
  OR (json_extract(e.payload_json, '$.customType') = 'proactive_message')
  OR (json_extract(e.payload_json, '$.customType') = ?
    AND json_extract(e.payload_json, '$.details.deliveryId') LIKE 'reply:%')
)`;

const IS_ASSISTANT_SESSION_SQL =
  `COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.assistant') END, 0) = 1`;

const ORDINARY_VISIBLE_CONVERSATION_SQL = `(
  s.hidden_from_session_list = 0
  AND s.status != 'archived'
  AND s.session_type = 'chat'
  AND NOT (${IS_ASSISTANT_SESSION_SQL})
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
       ${IS_ASSISTANT_SESSION_SQL} AS isAssistant,
       CASE WHEN ${ORDINARY_VISIBLE_CONVERSATION_SQL} THEN 1 ELSE 0 END AS isOrdinary
     FROM sessions s
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as { isAssistant: number; isOrdinary: number } | undefined;
  if (!row) return null;
  if (row.isAssistant === 1) return 'assistant';
  if (row.isOrdinary === 1) return 'conversations';
  return null;
}

const unreadCacheReady = new WeakSet<DatabaseSync>();
const READ_SEQ_SQL = 'CASE WHEN c.transcript_id = s.active_transcript_id THEN COALESCE(c.last_read_seq, 0) ELSE 0 END';

// Keep only counts for large unread ranges. Triggers roll back together with local
// edits. data_version rejects entries after a commit from another connection.
function prepareUnreadCache(db: DatabaseSync): boolean {
  if (unreadCacheReady.has(db)) return true;
  if (db.isTransaction || db.prepare('PRAGMA query_only').get()?.query_only) return false;
  db.exec(`
    CREATE TEMP TABLE unread_ranges (
      transcript_id TEXT PRIMARY KEY, version INTEGER, read_seq INTEGER, last_seq INTEGER, unread INTEGER
    );
    CREATE TEMP TRIGGER unread_insert BEFORE INSERT ON main.transcript_entries BEGIN
      DELETE FROM unread_ranges WHERE (transcript_id = NEW.transcript_id AND last_seq >= NEW.seq)
        OR transcript_id = (SELECT transcript_id FROM transcript_entries WHERE entry_id = NEW.entry_id);
    END;
    CREATE TEMP TRIGGER unread_edit BEFORE UPDATE ON main.transcript_entries BEGIN
      DELETE FROM unread_ranges WHERE transcript_id IN (OLD.transcript_id, NEW.transcript_id)
        OR transcript_id = (SELECT transcript_id FROM transcript_entries WHERE entry_id = NEW.entry_id);
    END;
    CREATE TEMP TRIGGER unread_remove BEFORE DELETE ON main.transcript_entries BEGIN
      DELETE FROM unread_ranges WHERE transcript_id = OLD.transcript_id;
    END;
  `);
  unreadCacheReady.add(db);
  return true;
}

function readUnreadRows(db: DatabaseSync, ids?: readonly string[]): ConversationUnreadSnapshot[] {
  const cache = prepareUnreadCache(db);
  const version = cache ? Number(db.prepare('PRAGMA data_version').get()?.data_version) : 0;
  const rows = db.prepare(
    `SELECT s.conversation_id AS conversationId, s.active_transcript_id AS transcriptId,
       COALESCE((SELECT MAX(seq) FROM transcript_entries WHERE transcript_id = s.active_transcript_id), 0) AS lastSeq,
       ${READ_SEQ_SQL} AS readSeq,
       ${cache ? 'r.last_seq' : 'NULL'} AS cachedSeq,
       ${cache ? 'COALESCE(r.unread, 0) +' : ''} (
         SELECT COUNT(*) FROM transcript_entries e
         WHERE e.transcript_id = s.active_transcript_id
           AND e.seq > ${cache ? `COALESCE(r.last_seq, ${READ_SEQ_SQL})` : READ_SEQ_SQL}
           AND ${DELIVERABLE_UNREAD_ENTRY_SQL}
       ) AS unreadCount,
       COALESCE(c.manual_unread, 0) AS manualUnread
     FROM sessions s
     LEFT JOIN conversation_read_cursors c ON c.conversation_id = s.conversation_id
     ${cache ? `LEFT JOIN temp.unread_ranges r ON r.transcript_id = s.active_transcript_id
       AND r.version = ? AND r.read_seq = ${READ_SEQ_SQL}` : ''}
     WHERE ${ids ? `s.conversation_id IN (${ids.map(() => '?').join(', ')})` : ORDINARY_VISIBLE_CONVERSATION_SQL + ' ORDER BY s.updated_at DESC'}`,
  ).all(TASK_RESULT_DELIVERY_TYPE, ...(cache ? [version] : []), ...(ids ?? [])) as Array<{
    conversationId: string;
    transcriptId: string;
    lastSeq: number;
    unreadCount: number;
    manualUnread: number;
    readSeq: number;
    cachedSeq: number | null;
  }>;

  if (cache) {
    const changed = rows.filter(row => row.lastSeq !== row.cachedSeq && row.lastSeq - row.readSeq >= 64);
    if (changed.length) {
      const save = db.prepare('INSERT OR REPLACE INTO temp.unread_ranges VALUES (?, ?, ?, ?, ?)');
      for (const row of changed.slice(0, 512)) {
        save.run(row.transcriptId, version, row.readSeq, row.lastSeq, row.unreadCount);
      }
      db.exec('DELETE FROM temp.unread_ranges WHERE rowid IN (SELECT rowid FROM temp.unread_ranges ORDER BY rowid DESC LIMIT -1 OFFSET 512)');
    }
  }
  return rows.map(({ conversationId, transcriptId, lastSeq, unreadCount, manualUnread }) => ({
    conversationId,
    transcriptId,
    lastSeq,
    unreadCount: Math.max(unreadCount, manualUnread ? 1 : 0),
  }));
}

export function readConversationUnreadSnapshot(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadSnapshot | null {
  const row = readUnreadRows(db, [conversationId])[0];
  return row?.transcriptId ? row : null;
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
       (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = s.active_transcript_id) AS maxSeq
     FROM sessions s
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as { activeTranscriptId: string; maxSeq: number } | undefined;
  if (!session || session.activeTranscriptId !== transcriptId) return;
  if (safeSeq > session.maxSeq) return;

  const now = Date.now();
  db.prepare(
    `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, manual_unread, updated_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       transcript_id = excluded.transcript_id,
       last_read_seq = CASE
         WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
         WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
         ELSE conversation_read_cursors.last_read_seq
       END,
       manual_unread = 0,
       updated_at = excluded.updated_at`,
  ).run(conversationId, transcriptId, safeSeq, now);
}

export function markConversationUnread(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadSnapshot | null {
  const session = db.prepare(
    `SELECT s.active_transcript_id AS activeTranscriptId,
       (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = s.active_transcript_id) AS maxSeq
     FROM sessions s
     WHERE s.conversation_id = ?`,
  ).get(conversationId) as { activeTranscriptId: string; maxSeq: number } | undefined;
  if (!session?.activeTranscriptId) return null;

  const now = Date.now();
  db.prepare(
    `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, manual_unread, updated_at)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       transcript_id = excluded.transcript_id,
       last_read_seq = CASE
         WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
         ELSE conversation_read_cursors.last_read_seq
       END,
       manual_unread = 1,
       updated_at = excluded.updated_at`,
  ).run(conversationId, session.activeTranscriptId, session.maxSeq, now);
  return readConversationUnreadSnapshot(conversationId, db);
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
    `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, manual_unread, updated_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       transcript_id = excluded.transcript_id,
       last_read_seq = CASE
         WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
         WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
         ELSE conversation_read_cursors.last_read_seq
       END,
       manual_unread = 0,
       updated_at = excluded.updated_at`,
  ).run(conversationId, transcriptId, safeSeq, now);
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
      `INSERT INTO conversation_read_cursors (conversation_id, transcript_id, last_read_seq, manual_unread, updated_at)
       VALUES (?, ?, ?, 0, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         transcript_id = excluded.transcript_id,
         last_read_seq = CASE
           WHEN conversation_read_cursors.transcript_id != excluded.transcript_id THEN excluded.last_read_seq
           WHEN excluded.last_read_seq > conversation_read_cursors.last_read_seq THEN excluded.last_read_seq
           ELSE conversation_read_cursors.last_read_seq
         END,
         manual_unread = 0,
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
  for (const row of readUnreadRows(db, uniqueIds)) result.set(row.conversationId, row);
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
    assistantConversationId?: string | null;
    activeRunConversationIds?: ReadonlySet<string>;
  } = {},
  db: DatabaseSync = getSqliteDatabase(),
): ConversationUnreadSummary {
  const activeRuns = options.activeRunConversationIds ?? new Set<string>();
  const assistantId = options.assistantConversationId?.trim() || null;

  let assistant: ConversationUnreadItem | null = null;
  if (assistantId) {
    const snap = readConversationUnreadSnapshot(assistantId, db);
    if (snap) {
      assistant = { ...snap, hasActiveRun: activeRuns.has(assistantId) };
    }
  }

  const ordinaryRows = readUnreadRows(db);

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
    assistant,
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
    assistantDisplayName?: string | null;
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
    const title = domain === 'assistant'
      ? (options.assistantDisplayName?.trim() || 'Ada')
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
