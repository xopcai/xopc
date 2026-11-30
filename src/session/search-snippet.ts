import { buildFts5SearchQuery, escapeSqlLike, sessionHanSearchTerms } from '../storage/sqlite/fts.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export function readSessionSearchSnippet(
  conversationId: string, rawQuery: string, canRead?: (id: string, entryId: string, text: string) => boolean,
): string | undefined {
  const hanTerms = sessionHanSearchTerms(rawQuery);
  const query = buildFts5SearchQuery(rawQuery);
  const rows = getSqliteDatabase().prepare(`
    SELECT f.entry_id AS entryId, f.content
    FROM transcript_fts f JOIN transcript_entries e ON e.transcript_id = f.transcript_id AND e.entry_id = f.entry_id
    JOIN sessions s ON s.active_transcript_id = e.transcript_id AND s.conversation_id = f.conversation_id
    WHERE f.conversation_id = ? AND e.role IN ('user','assistant')
      AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
      AND (f.entry_id IN (SELECT entry_id FROM transcript_fts WHERE transcript_fts MATCH ? AND conversation_id = ?)
        ${hanTerms.map(() => "OR f.content LIKE ? ESCAPE '\\'").join(' ')})
    ORDER BY e.seq ASC LIMIT 50
  `).all(conversationId, query, conversationId, ...hanTerms.map(term => `%${escapeSqlLike(term)}%`)) as Array<{ entryId: string; content: string }>;
  const row = rows.find(item => !canRead || canRead(conversationId, item.entryId, item.content));
  if (!row) return;
  const text = row.content.replace(/\s+/g, ' ').trim();
  const index = text.toLowerCase().indexOf(rawQuery.toLowerCase());
  const start = Math.max(0, index - 70);
  return text.slice(start, start + 320) || undefined;
}

