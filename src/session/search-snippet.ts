import {
  buildGlobalSearchFtsQuery,
  globalSearchTokens,
} from '../storage/sqlite/fts.js';
import { cleanSearchSnippetText } from '../storage/sqlite/global-search-repository.js';
import { extractFtsContent } from '../storage/sqlite/row-mappers.js';
import type { TranscriptStoredRow } from './session-context-for-llm.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export function readSessionSearchSnippet(
  conversationId: string, rawQuery: string, canRead?: (id: string, entryId: string, text: string) => boolean,
): string | undefined {
  const ftsQuery = buildGlobalSearchFtsQuery(rawQuery, 'and') || buildGlobalSearchFtsQuery(rawQuery, 'or');
  if (!ftsQuery) return undefined;

  const db = getSqliteDatabase();
  const rows = db.prepare(`
    SELECT f.entry_id AS entryId, e.role AS role, e.payload_json AS payloadJson
    FROM transcript_search_fts f
    JOIN transcript_entries e ON e.entry_id = f.entry_id
    JOIN sessions s ON s.active_transcript_id = e.transcript_id AND s.conversation_id = f.conversation_id
    WHERE transcript_search_fts MATCH ?
      AND f.conversation_id = ?
      AND e.role IN ('user','assistant')
      AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
    ORDER BY bm25(transcript_search_fts) ASC, e.seq DESC
    LIMIT 25
  `).all(ftsQuery, conversationId) as Array<{
    entryId: string;
    role: string;
    payloadJson: string;
  }>;

  const searchTerms = globalSearchTokens(rawQuery);
  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();

  for (const item of rows) {
    let rawContent = '';
    try {
      rawContent = extractFtsContent(JSON.parse(item.payloadJson) as TranscriptStoredRow);
    } catch {
      continue;
    }
    if (!rawContent) continue;
    if (canRead && !canRead(conversationId, item.entryId, rawContent)) continue;
    const text = cleanSearchSnippetText(item.role, rawContent);
    if (!text) continue;
    const lower = text.normalize('NFKC').toLowerCase();
    const directIndex = normalizedQuery ? lower.indexOf(normalizedQuery) : -1;
    const termIndex = directIndex >= 0
      ? directIndex
      : searchTerms.map(term => lower.indexOf(term)).find(index => index >= 0) ?? -1;
    if (termIndex < 0) continue;
    const start = Math.max(0, termIndex - 70);
    return text.slice(start, start + 320) || undefined;
  }
  return undefined;
}

