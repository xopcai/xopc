import {
  buildGlobalSearchFtsQuery,
  globalSearchTokens,
} from '../storage/sqlite/fts.js';
import { cleanSearchSnippetText } from '../storage/sqlite/global-search-repository.js';
import { extractFtsContent } from '../storage/sqlite/row-mappers.js';
import type { TranscriptStoredRow } from './session-context-for-llm.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

function extractSnippetFromRow(
  conversationId: string,
  item: { entryId: string; role: string; payloadJson: string },
  normalizedQuery: string,
  searchTerms: readonly string[],
  canRead?: (id: string, entryId: string, text: string) => boolean,
): string | undefined {
  let rawContent = '';
  try {
    rawContent = extractFtsContent(JSON.parse(item.payloadJson) as TranscriptStoredRow);
  } catch {
    return undefined;
  }
  if (!rawContent) return undefined;
  if (canRead && !canRead(conversationId, item.entryId, rawContent)) return undefined;
  const text = cleanSearchSnippetText(item.role, rawContent);
  if (!text) return undefined;
  const lower = text.normalize('NFKC').toLowerCase();
  const directIndex = normalizedQuery ? lower.indexOf(normalizedQuery) : -1;
  const termIndex = directIndex >= 0
    ? directIndex
    : searchTerms.map(term => lower.indexOf(term)).find(index => index >= 0) ?? -1;
  if (termIndex < 0) return undefined;
  const start = Math.max(0, termIndex - 70);
  return text.slice(start, start + 320) || undefined;
}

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
    const snippet = extractSnippetFromRow(conversationId, item, normalizedQuery, searchTerms, canRead);
    if (snippet) return snippet;
  }
  return undefined;
}

/**
 * Batch equivalent of `readSessionSearchSnippet` that scans the FTS5 posting list once
 * across all candidate conversations instead of once per conversation.
 */
export function readSessionSearchSnippetsBatch(
  conversationIds: readonly string[],
  rawQuery: string,
  canRead?: (id: string, entryId: string, text: string) => boolean,
): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  const uniqueIds = [...new Set(conversationIds)];
  if (uniqueIds.length === 0) return result;
  const ftsQuery = buildGlobalSearchFtsQuery(rawQuery, 'and') || buildGlobalSearchFtsQuery(rawQuery, 'or');
  if (!ftsQuery) return result;

  const db = getSqliteDatabase();
  const rows = db.prepare(`
    WITH matched AS (
      SELECT f.conversation_id AS conversationId,
             f.entry_id AS entryId,
             e.role AS role,
             e.payload_json AS payloadJson,
             bm25(transcript_search_fts) AS rank,
             e.seq AS seq
      FROM transcript_search_fts f
      JOIN transcript_entries e ON e.entry_id = f.entry_id
      JOIN sessions s ON s.active_transcript_id = e.transcript_id AND s.conversation_id = f.conversation_id
      WHERE transcript_search_fts MATCH ?
        AND f.conversation_id IN (SELECT value FROM json_each(?))
        AND e.role IN ('user','assistant')
        AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
    ),
    ranked AS (
      SELECT conversationId, entryId, role, payloadJson,
             ROW_NUMBER() OVER (PARTITION BY conversationId ORDER BY rank ASC, seq DESC) AS rn
      FROM matched
    )
    SELECT conversationId, entryId, role, payloadJson
    FROM ranked
    WHERE rn <= 25
    ORDER BY conversationId, rn ASC
  `).all(ftsQuery, JSON.stringify(uniqueIds)) as Array<{
    conversationId: string;
    entryId: string;
    role: string;
    payloadJson: string;
  }>;

  const searchTerms = globalSearchTokens(rawQuery);
  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();

  for (const item of rows) {
    if (result.has(item.conversationId)) continue;
    const snippet = extractSnippetFromRow(item.conversationId, item, normalizedQuery, searchTerms, canRead);
    if (snippet) {
      result.set(item.conversationId, snippet);
    }
  }
  return result;
}

