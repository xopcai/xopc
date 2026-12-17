import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';

import { buildFts5SearchQuery, escapeSqlLike, sessionHanSearchTerms, sessionSearchTerms } from '../storage/sqlite/fts.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

function cleanSnippetText(role: string, rawContent: string): string {
  const withoutEnvelope = role === 'user' ? stripUserMessageForDisplay(rawContent) : rawContent;
  return withoutEnvelope
    .replace(/<source_contexts>[\s\S]*?<\/source_contexts>/giu, ' ')
    .replace(/<\/?(?:source_contexts?|user_message|xopc_task_execution)\b[^>]*>/giu, ' ')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\n)\s{0,3}#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*>\s?/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function readSessionSearchSnippet(
  conversationId: string, rawQuery: string, canRead?: (id: string, entryId: string, text: string) => boolean,
): string | undefined {
  const hanTerms = sessionHanSearchTerms(rawQuery);
  const query = buildFts5SearchQuery(rawQuery);
  const rows = getSqliteDatabase().prepare(`
    SELECT f.entry_id AS entryId, e.role AS role, f.content
    FROM transcript_fts f JOIN transcript_entries e ON e.transcript_id = f.transcript_id AND e.entry_id = f.entry_id
    JOIN sessions s ON s.active_transcript_id = e.transcript_id AND s.conversation_id = f.conversation_id
    WHERE f.conversation_id = ? AND e.role IN ('user','assistant')
      AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
      AND (f.entry_id IN (SELECT entry_id FROM transcript_fts WHERE transcript_fts MATCH ? AND conversation_id = ?)
        ${hanTerms.map(() => "OR f.content LIKE ? ESCAPE '\\'").join(' ')})
    ORDER BY e.seq ASC LIMIT 50
  `).all(conversationId, query, conversationId, ...hanTerms.map(term => `%${escapeSqlLike(term)}%`)) as Array<{
    entryId: string;
    role: string;
    content: string;
  }>;
  const searchTerms = sessionSearchTerms(rawQuery);
  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();

  for (const item of rows) {
    if (canRead && !canRead(conversationId, item.entryId, item.content)) continue;
    const text = cleanSnippetText(item.role, item.content);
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

