import type { DatabaseSync } from 'node:sqlite';

const CN_NARROW_MARKER_SQL_RE = /仅[\s\S]*当前会话|只[\s\S]*当前会话|仅[\s\S]*本次会话/u;
const EN_NARROW_MARKER_SQL_RE = /only[\s\S]*this[\s\S]*(?:chat|session)/;

/**
 * Exact JS equivalent of the SQLite `hasNarrowSessionMarker` LIKE predicate:
 *   f.content LIKE '%仅%当前会话%' OR f.content LIKE '%只%当前会话%' OR f.content LIKE '%仅%本次会话%'
 *   OR lower(f.content) LIKE '%only%this%chat%' OR lower(f.content) LIKE '%only%this%session%'
 */
export function matchesNarrowSessionMarkerSql(content: string): boolean {
  if (!content) return false;
  if (CN_NARROW_MARKER_SQL_RE.test(content)) return true;
  return EN_NARROW_MARKER_SQL_RE.test(content.toLowerCase());
}

/** Insert a narrow-session marker row only when a user entry matches the marker predicate. */
export function indexNarrowSessionMarkerOnInsert(
  db: DatabaseSync,
  params: {
    entryId: string;
    conversationId: string;
    transcriptId: string;
    role: string | null;
    content: string;
  },
): void {
  if (params.role !== 'user' || !params.content.trim() || !matchesNarrowSessionMarkerSql(params.content)) {
    return;
  }
  db.prepare(
    `INSERT OR REPLACE INTO transcript_narrow_markers (entry_id, conversation_id, transcript_id)
     VALUES (?, ?, ?)`,
  ).run(params.entryId, params.conversationId, params.transcriptId);
}

/** Upsert or remove a narrow-session marker row when an existing entry is updated in place. */
export function syncNarrowSessionMarkerOnUpdate(
  db: DatabaseSync,
  params: {
    entryId: string;
    conversationId: string;
    transcriptId: string;
    role: string | null;
    content: string;
  },
): void {
  if (params.role === 'user' && params.content.trim() && matchesNarrowSessionMarkerSql(params.content)) {
    db.prepare(
      `INSERT OR REPLACE INTO transcript_narrow_markers (entry_id, conversation_id, transcript_id)
       VALUES (?, ?, ?)`,
    ).run(params.entryId, params.conversationId, params.transcriptId);
    return;
  }
  db.prepare(`DELETE FROM transcript_narrow_markers WHERE entry_id = ?`).run(params.entryId);
}
