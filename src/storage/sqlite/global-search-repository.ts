import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';

import { durableTaskSqlClause } from '../../tasks/task-visibility.js';
import {
  buildGlobalSearchFtsQuery,
  buildTrigramSearchQuery,
  globalSearchTokens,
} from './fts.js';
import type { TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import { extractFtsContent } from './row-mappers.js';
import { getSqliteDatabase } from './transaction.js';

export type GlobalSearchEntityKind =
  | 'session'
  | 'project'
  | 'task'
  | 'note'
  | 'calendar_event'
  | 'automation'
  | 'local_app'
  | 'agent';

export interface GlobalSearchCandidate {
  kind: GlobalSearchEntityKind;
  entityId: string;
  title: string;
  content: string;
  /** Lower is better (comparable across FTS/trigram/title match tiers). */
  score: number;
}

export interface FastProjectHit {
  id: string;
  name: string;
  description?: string;
  brief?: string;
  status: string;
  updatedAt: number;
  score: number;
}

export interface FastNoteHit {
  id: string;
  title: string;
  snippet?: string;
  content: string;
  projectId?: string;
  updatedAt: number;
  score: number;
}

export interface FastTaskHit {
  id: string;
  title: string;
  summary?: string;
  phase: string;
  resolution?: string | null;
  projectId?: string;
  updatedAt: number;
  score: number;
}

export interface FastCalendarHit {
  id: string;
  title: string;
  startAtMs: number;
  endAtMs: number;
  allDay: boolean;
  timezone: string;
  status: string;
  source: string;
  location?: string | null;
  notes?: string | null;
  updatedAtMs: number;
  score: number;
}

export interface FastSessionHit {
  conversationId: string;
  title: string;
  summary?: string;
  projectId?: string;
  updatedAt: number;
  score: number;
}

export interface FastAutomationHit {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  projectId?: string;
  updatedAt: number;
  score: number;
}

export interface FastLocalAppHit {
  id: string;
  name: string;
  description?: string;
  status: string;
  enabled: boolean;
  projectId?: string;
  updatedAt: number;
  score: number;
}

export interface FastAgentHit {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  updatedAt: number;
  score: number;
}

export function cleanSearchSnippetText(role: string, rawContent: string): string {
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

function titleMatchTier(title: string, normalizedQuery: string, tokens: string[]): number {
  const lowerTitle = title.normalize('NFKC').trim().toLowerCase();
  if (!lowerTitle) return 4;
  if (lowerTitle === normalizedQuery) return 0;
  if (lowerTitle.startsWith(normalizedQuery)) return 1;
  if (lowerTitle.includes(normalizedQuery)) return 2;
  if (tokens.length > 1 && tokens.every((token) => lowerTitle.includes(token))) return 2.5;
  return 3.5;
}

/**
 * Compute a unified relevance score where lower is better:
 * - Tier 0..3.5 from title match quality
 * - Fractional adjustment from BM25 rank (more negative = better)
 * - Small recency tie-breaker (newer items float slightly higher within same tier)
 */
function computeUnifiedScore(
  title: string,
  normalizedQuery: string,
  tokens: string[],
  bm25Rank: number,
  updatedAtMs: number,
  sourcePenalty = 0,
): number {
  const tier = titleMatchTier(title, normalizedQuery, tokens);
  const bm25Component = Number.isFinite(bm25Rank)
    ? 1 / (1 + Math.exp(-bm25Rank * 0.25)) * 0.4
    : 0.25;
  const ageDays = Math.max(0, (Date.now() - (updatedAtMs || 0)) / 86_400_000);
  const recencyComponent = Math.min(0.15, Math.log1p(ageDays) * 0.025);
  return tier + bm25Component + recencyComponent + sourcePenalty;
}

function extractMatchSnippet(text: string, normalizedQuery: string, tokens: string[]): string | undefined {
  if (!text) return undefined;
  const lower = text.normalize('NFKC').toLowerCase();
  let matchIndex = normalizedQuery ? lower.indexOf(normalizedQuery) : -1;
  if (matchIndex < 0) {
    for (const token of tokens) {
      const idx = lower.indexOf(token);
      if (idx >= 0) {
        matchIndex = idx;
        break;
      }
    }
  }
  if (matchIndex < 0) return undefined;
  const start = Math.max(0, matchIndex - 70);
  return text.slice(start, start + 320) || undefined;
}

function queryGlobalDocsByKind(
  kind: GlobalSearchEntityKind,
  rawQuery: string,
  candidateLimit: number,
): Map<string, { title: string; content: string; rank: number; penalty: number }> {
  const db = getSqliteDatabase();
  const andQuery = buildGlobalSearchFtsQuery(rawQuery, 'and');
  const trigramQuery = buildTrigramSearchQuery(rawQuery);
  const tokens = globalSearchTokens(rawQuery);
  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const candidates = new Map<string, { title: string; content: string; rank: number; penalty: number }>();

  const record = (
    entityId: string,
    title: string,
    content: string,
    rank: number,
    penalty: number,
  ) => {
    const existing = candidates.get(entityId);
    if (!existing || penalty < existing.penalty || (penalty === existing.penalty && rank < existing.rank)) {
      candidates.set(entityId, { title, content, rank, penalty });
    }
  };

  if (andQuery) {
    const rows = db.prepare(`
      SELECT d.entity_id AS entityId, d.title AS title, d.content AS content,
             bm25(global_search_fts, 10.0, 1.0) AS rank
      FROM global_search_fts
      JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid
      WHERE global_search_fts MATCH ? AND d.kind = ?
      ORDER BY rank ASC
      LIMIT ?
    `).all(andQuery, kind, candidateLimit) as Array<{
      entityId: string;
      title: string;
      content: string;
      rank: number;
    }>;

    // For 3+-char CJK tokens matched via adjacent bigrams, confirm contiguous match
    // on the actual doc text to prevent false positives across unrelated sentences.
    const longHanTokens = tokens.filter((t) => /^\p{Script=Han}{3,}$/u.test(t));
    for (const row of rows) {
      if (longHanTokens.length > 0) {
        const hay = `${row.title}\n${row.content}`.normalize('NFKC').toLowerCase();
        if (!longHanTokens.every((tok) => hay.includes(tok))) continue;
      }
      record(row.entityId, row.title, row.content, row.rank, 0);
    }
  }

  // Trigram index catches English mid-word / camelCase substrings (length >= 3).
  if (trigramQuery && candidates.size < candidateLimit) {
    const triRows = db.prepare(`
      SELECT d.entity_id AS entityId, d.title AS title, d.content AS content,
             bm25(global_search_trigram, 10.0, 1.0) AS rank
      FROM global_search_trigram
      JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid
      WHERE global_search_trigram MATCH ? AND d.kind = ?
      ORDER BY rank ASC
      LIMIT ?
    `).all(trigramQuery, kind, candidateLimit) as Array<{
      entityId: string;
      title: string;
      content: string;
      rank: number;
    }>;
    for (const row of triRows) {
      record(row.entityId, row.title, row.content, row.rank, 0.25);
    }
  }

  // Relax multi-term queries to OR only when strict AND + trigram found too few matches.
  if (tokens.length > 1 && candidates.size < Math.min(candidateLimit, 4)) {
    const orQuery = buildGlobalSearchFtsQuery(rawQuery, 'or');
    if (orQuery && orQuery !== andQuery) {
      const orRows = db.prepare(`
        SELECT d.entity_id AS entityId, d.title AS title, d.content AS content,
               bm25(global_search_fts, 10.0, 1.0) AS rank
        FROM global_search_fts
        JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid
        WHERE global_search_fts MATCH ? AND d.kind = ?
        ORDER BY rank ASC
        LIMIT ?
      `).all(orQuery, kind, candidateLimit) as Array<{
        entityId: string;
        title: string;
        content: string;
        rank: number;
      }>;
      for (const row of orRows) {
        if (!candidates.has(row.entityId)) {
          record(row.entityId, row.title, row.content, row.rank, 0.8);
        }
      }
    }
  }

  // Handle non-alphanumeric symbol queries (e.g. paths or punctuation) if FTS tokens were empty.
  if (!andQuery && normalizedQuery) {
    const likeRows = db.prepare(`
      SELECT entity_id AS entityId, title, content
      FROM global_search_docs
      WHERE kind = ? AND (instr(lower(title), ?) > 0 OR instr(lower(content), ?) > 0)
      LIMIT ?
    `).all(kind, normalizedQuery, normalizedQuery, candidateLimit) as Array<{
      entityId: string;
      title: string;
      content: string;
    }>;
    for (const row of likeRows) {
      record(row.entityId, row.title, row.content, 0, 0.3);
    }
  }

  return candidates;
}

export function searchProjectsFast(
  rawQuery: string,
  options: { limit: number; projectId?: string },
): { items: FastProjectHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 32);
  const candidates = queryGlobalDocsByKind('project', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const params: Array<string | number> = [...ids];
  const projectFilter = options.projectId ? ' AND p.project_id = ?' : '';
  if (options.projectId) params.push(options.projectId);

  const rows = db.prepare(`
    SELECT p.project_id, p.name, p.description, p.brief, p.status, p.updated_at
    FROM projects p
    WHERE p.project_id IN (${placeholders})
      AND NOT EXISTS (
        SELECT 1 FROM local_apps la
        WHERE la.project_id = p.project_id AND la.source_kind = 'store' AND la.customized = 0
      )
      ${projectFilter}
  `).all(...params) as Array<{
    project_id: string;
    name: string;
    description: string | null;
    brief: string | null;
    status: string;
    updated_at: number;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastProjectHit[] = rows.map((row) => {
    const match = candidates.get(row.project_id)!;
    return {
      id: row.project_id,
      name: row.name,
      description: row.description ?? undefined,
      brief: row.brief ?? undefined,
      status: row.status,
      updatedAt: row.updated_at,
      score: computeUnifiedScore(row.name, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchNotesFast(
  rawQuery: string,
  options: { limit: number; projectId?: string },
): { items: FastNoteHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 40);
  const candidates = queryGlobalDocsByKind('note', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const params: Array<string | number> = [...ids];
  const projectFilter = options.projectId
    ? `AND EXISTS (
         SELECT 1 FROM object_links l
         WHERE l.relation = 'belongs_to'
           AND l.from_kind = 'note' AND l.from_id = n.note_id
           AND l.to_kind = 'project' AND l.to_id = ?
       )`
    : '';
  if (options.projectId) params.push(options.projectId);

  const rows = db.prepare(`
    SELECT n.note_id, n.title, n.snippet, n.updated_at,
           (SELECT l.to_id FROM object_links l
            WHERE l.from_kind = 'note' AND l.from_id = n.note_id
              AND l.to_kind = 'project' AND l.relation = 'belongs_to'
            ORDER BY l.to_id LIMIT 1) AS project_id
    FROM notes n
    WHERE n.note_id IN (${placeholders})
      AND n.status NOT IN ('trashed', 'archived')
      ${projectFilter}
  `).all(...params) as Array<{
    note_id: string;
    title: string | null;
    snippet: string | null;
    updated_at: number;
    project_id: string | null;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastNoteHit[] = rows.map((row) => {
    const match = candidates.get(row.note_id)!;
    const title = row.title?.trim() || 'Untitled note';
    const contentSnippet = extractMatchSnippet(match.content, normalizedQuery, tokens);
    return {
      id: row.note_id,
      title,
      snippet: contentSnippet ?? row.snippet ?? undefined,
      content: match.content,
      projectId: options.projectId ?? row.project_id ?? undefined,
      updatedAt: row.updated_at,
      score: computeUnifiedScore(title, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchTasksFast(
  rawQuery: string,
  options: { limit: number; projectId?: string },
): { items: FastTaskHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 40);
  const candidates = queryGlobalDocsByKind('task', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const params: Array<string | number> = [...ids];
  const projectFilter = options.projectId ? ' AND t.project_id = ?' : '';
  if (options.projectId) params.push(options.projectId);

  const rows = db.prepare(`
    SELECT t.task_id, t.title, t.body, t.phase, t.resolution, t.project_id, t.updated_at,
           c.objective AS contract_objective, c.brief AS contract_brief
    FROM tasks t
    LEFT JOIN task_contracts c
      ON c.task_id = t.task_id AND c.version = t.latest_contract_version
    WHERE t.task_id IN (${placeholders})
      AND ${durableTaskSqlClause('t')}
      ${projectFilter}
  `).all(...params) as Array<{
    task_id: string;
    title: string;
    body: string | null;
    phase: string;
    resolution: string | null;
    project_id: string | null;
    updated_at: number;
    contract_objective: string | null;
    contract_brief: string | null;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastTaskHit[] = rows.map((row) => {
    const match = candidates.get(row.task_id)!;
    return {
      id: row.task_id,
      title: row.title,
      summary: row.contract_objective || row.contract_brief || row.body || undefined,
      phase: row.phase,
      resolution: row.resolution,
      projectId: row.project_id ?? undefined,
      updatedAt: row.updated_at,
      score: computeUnifiedScore(row.title, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchCalendarEventsFast(
  rawQuery: string,
  options: { limit: number },
): { items: FastCalendarHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 32);
  const candidates = queryGlobalDocsByKind('calendar_event', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const rows = db.prepare(`
    SELECT event_id, title, start_at_ms, end_at_ms, all_day, timezone, status, source, location, notes, updated_at_ms
    FROM calendar_events
    WHERE event_id IN (${placeholders})
      AND status != 'cancelled'
  `).all(...ids) as Array<{
    event_id: string;
    title: string;
    start_at_ms: number;
    end_at_ms: number;
    all_day: number;
    timezone: string;
    status: string;
    source: string;
    location: string | null;
    notes: string | null;
    updated_at_ms: number;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastCalendarHit[] = rows.map((row) => {
    const match = candidates.get(row.event_id)!;
    return {
      id: row.event_id,
      title: row.title,
      startAtMs: row.start_at_ms,
      endAtMs: row.end_at_ms,
      allDay: row.all_day === 1,
      timezone: row.timezone,
      status: row.status,
      source: row.source,
      location: row.location,
      notes: row.notes,
      updatedAtMs: row.updated_at_ms,
      score: computeUnifiedScore(row.title, normalizedQuery, tokens, match.rank, row.updated_at_ms, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.startAtMs - a.startAtMs);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchSessionsFast(
  rawQuery: string,
  options: {
    limit: number;
    projectId?: string;
    canRead: (id: string) => boolean;
    /** Optional batch pre-filter for candidate conversation IDs to avoid per-session policy checks. */
    filterReadable?: (ids: readonly string[]) => Set<string>;
    canReadEntry?: (id: string, entryId: string, text: string) => boolean;
  },
): { items: FastSessionHit[]; truncated: boolean } {
  const db = getSqliteDatabase();
  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const longHanTokens = tokens.filter((t) => /^\p{Script=Han}{3,}$/u.test(t));
  const candidateLimit = Math.max(options.limit * 5, 48);

  const byConversation = new Map<string, FastSessionHit>();
  const canReadCache = new Map<string, boolean>();
  const primeCanReadCache = (conversationIds: readonly string[]) => {
    if (!options.filterReadable) return;
    const uncached = [...new Set(conversationIds)].filter(id => !canReadCache.has(id));
    if (uncached.length === 0) return;
    const allowed = options.filterReadable(uncached);
    for (const id of uncached) {
      canReadCache.set(id, allowed.has(id));
    }
  };
  const canReadConversation = (conversationId: string): boolean => {
    const cached = canReadCache.get(conversationId);
    if (cached !== undefined) return cached;
    const allowed = options.canRead(conversationId);
    canReadCache.set(conversationId, allowed);
    return allowed;
  };

  // 1. Metadata matches (session title, tags, channel, conversation_id) via global_search_fts + trigram
  const metaCandidates = queryGlobalDocsByKind('session', rawQuery, candidateLimit);
  if (metaCandidates.size > 0) {
    const ids = [...metaCandidates.keys()];
    const placeholders = ids.map(() => '?').join(', ');
    const params: Array<string | number> = [...ids];
    const projectFilter = options.projectId ? ' AND s.project_id = ?' : '';
    if (options.projectId) params.push(options.projectId);

    const rows = db.prepare(`
      SELECT s.conversation_id, s.name, s.project_id, s.updated_at
      FROM sessions s
      WHERE s.conversation_id IN (${placeholders})
        AND s.status != 'archived'
        AND s.hidden_from_session_list = 0
        ${projectFilter}
    `).all(...params) as Array<{
      conversation_id: string;
      name: string | null;
      project_id: string | null;
      updated_at: number;
    }>;

    primeCanReadCache(rows.map(row => row.conversation_id));
    for (const row of rows) {
      if (!canReadConversation(row.conversation_id)) continue;
      const match = metaCandidates.get(row.conversation_id)!;
      const title = row.name?.trim() || 'Untitled conversation';
      byConversation.set(row.conversation_id, {
        conversationId: row.conversation_id,
        title,
        projectId: row.project_id ?? undefined,
        updatedAt: row.updated_at,
        score: computeUnifiedScore(title, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
      });
    }
  }

  // 2. Single-pass indexed transcript content search via transcript_search_fts (NO full table scan!)
  const runTranscriptFts = (ftsQuery: string, penalty: number, rowCap: number) => {
    if (!ftsQuery) return;
    const params: Array<string | number> = [ftsQuery];
    const projectFilter = options.projectId ? ' AND s.project_id = ?' : '';
    if (options.projectId) params.push(options.projectId);
    params.push(rowCap);

    const rows = db.prepare(`
      SELECT f.conversation_id AS conversationId,
             f.entry_id AS entryId,
             e.role AS role,
             e.payload_json AS payloadJson,
             s.name AS sessionName,
             s.project_id AS projectId,
             s.updated_at AS updatedAt,
             bm25(transcript_search_fts) AS rank
      FROM transcript_search_fts f
      JOIN transcript_entries e ON e.entry_id = f.entry_id
      JOIN sessions s ON s.active_transcript_id = e.transcript_id
        AND s.conversation_id = f.conversation_id
      WHERE transcript_search_fts MATCH ?
        AND s.status != 'archived'
        AND s.hidden_from_session_list = 0
        AND e.role IN ('user', 'assistant')
        AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
        ${projectFilter}
      ORDER BY rank ASC, e.seq DESC
      LIMIT ?
    `).all(...params) as Array<{
      conversationId: string;
      entryId: string;
      role: string;
      payloadJson: string;
      sessionName: string | null;
      projectId: string | null;
      updatedAt: number;
      rank: number;
    }>;

    primeCanReadCache(rows.map(row => row.conversationId));
    for (const row of rows) {
      if (!canReadConversation(row.conversationId)) continue;
      let rawText = '';
      try {
        rawText = extractFtsContent(JSON.parse(row.payloadJson) as TranscriptStoredRow);
      } catch {
        continue;
      }
      if (!rawText) continue;
      if (options.canReadEntry && !options.canReadEntry(row.conversationId, row.entryId, rawText)) {
        continue;
      }
      const cleaned = cleanSearchSnippetText(row.role, rawText);
      if (!cleaned) continue;
      const lowerCleaned = cleaned.normalize('NFKC').toLowerCase();
      if (longHanTokens.length > 0 && !longHanTokens.every((tok) => lowerCleaned.includes(tok))) {
        continue;
      }
      const snippet = extractMatchSnippet(cleaned, normalizedQuery, tokens);
      if (!snippet) continue;

      const title = row.sessionName?.trim() || 'Untitled conversation';
      const score = computeUnifiedScore(title, normalizedQuery, tokens, row.rank, row.updatedAt, penalty);
      const existing = byConversation.get(row.conversationId);
      if (!existing) {
        byConversation.set(row.conversationId, {
          conversationId: row.conversationId,
          title,
          summary: snippet,
          projectId: row.projectId ?? undefined,
          updatedAt: row.updatedAt,
          score,
        });
      } else {
        if (!existing.summary) existing.summary = snippet;
        if (score < existing.score) existing.score = score;
      }
    }
  };

  const andTranscriptQuery = buildGlobalSearchFtsQuery(rawQuery, 'and');
  const rowCap = Math.max(options.limit * 10, 80);
  runTranscriptFts(andTranscriptQuery, 0.1, rowCap);

  if (tokens.length > 1 && byConversation.size < options.limit) {
    const orTranscriptQuery = buildGlobalSearchFtsQuery(rawQuery, 'or');
    if (orTranscriptQuery && orTranscriptQuery !== andTranscriptQuery) {
      runTranscriptFts(orTranscriptQuery, 0.85, rowCap);
    }
  }

  const results = [...byConversation.values()].sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);
  return {
    items: results.slice(0, options.limit),
    truncated: results.length > options.limit,
  };
}

export function searchAutomationsFast(
  rawQuery: string,
  options: { limit: number; projectId?: string },
): { items: FastAutomationHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 32);
  const candidates = queryGlobalDocsByKind('automation', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const params: Array<string | number> = [...ids];
  const projectFilter = options.projectId ? ' AND a.project_id = ?' : '';
  if (options.projectId) params.push(options.projectId);

  const rows = db.prepare(`
    SELECT a.automation_id, a.name, a.description, a.enabled, a.project_id, a.updated_at_ms
    FROM automations a
    WHERE a.automation_id IN (${placeholders})
      ${projectFilter}
  `).all(...params) as Array<{
    automation_id: string;
    name: string;
    description: string | null;
    enabled: number;
    project_id: string | null;
    updated_at_ms: number;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastAutomationHit[] = rows.map((row) => {
    const match = candidates.get(row.automation_id)!;
    return {
      id: row.automation_id,
      name: row.name,
      description: row.description ?? undefined,
      enabled: row.enabled === 1,
      projectId: row.project_id ?? undefined,
      updatedAt: row.updated_at_ms,
      score: computeUnifiedScore(row.name, normalizedQuery, tokens, match.rank, row.updated_at_ms, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchLocalAppsFast(
  rawQuery: string,
  options: { limit: number; projectId?: string },
): { items: FastLocalAppHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 32);
  const candidates = queryGlobalDocsByKind('local_app', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();
  const params: Array<string | number> = [...ids];
  const projectFilter = options.projectId ? ' AND la.project_id = ?' : '';
  if (options.projectId) params.push(options.projectId);

  const rows = db.prepare(`
    SELECT la.app_id, la.name, la.description, la.idea, la.status, la.enabled, la.project_id, la.updated_at
    FROM local_apps la
    WHERE la.app_id IN (${placeholders})
      ${projectFilter}
  `).all(...params) as Array<{
    app_id: string;
    name: string;
    description: string | null;
    idea: string;
    status: string;
    enabled: number;
    project_id: string;
    updated_at: number;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastLocalAppHit[] = rows.map((row) => {
    const match = candidates.get(row.app_id)!;
    return {
      id: row.app_id,
      name: row.name,
      description: row.description || row.idea || undefined,
      status: row.status,
      enabled: row.enabled === 1,
      projectId: row.project_id ?? undefined,
      updatedAt: row.updated_at,
      score: computeUnifiedScore(row.name, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}

export function searchAgentsFast(
  rawQuery: string,
  options: { limit: number },
): { items: FastAgentHit[]; truncated: boolean } {
  const candidateLimit = Math.max(options.limit * 4, 24);
  const candidates = queryGlobalDocsByKind('agent', rawQuery, candidateLimit);
  if (candidates.size === 0) return { items: [], truncated: false };

  const ids = [...candidates.keys()];
  const placeholders = ids.map(() => '?').join(', ');
  const db = getSqliteDatabase();

  const rows = db.prepare(`
    SELECT id, enabled, profile_json, updated_at
    FROM agents
    WHERE id IN (${placeholders})
      AND deleted_at IS NULL
      AND enabled = 1
  `).all(...ids) as Array<{
    id: string;
    enabled: number;
    profile_json: string | null;
    updated_at: number;
  }>;

  const normalizedQuery = rawQuery.normalize('NFKC').trim().toLowerCase();
  const tokens = globalSearchTokens(rawQuery);
  const scored: FastAgentHit[] = rows.map((row) => {
    const match = candidates.get(row.id)!;
    let name = row.id;
    let description: string | undefined;
    if (row.profile_json) {
      try {
        const parsed = JSON.parse(row.profile_json) as { name?: string; description?: string; role?: string };
        if (typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
        description = (typeof parsed.description === 'string' && parsed.description.trim())
          || (typeof parsed.role === 'string' && parsed.role.trim())
          || undefined;
      } catch {
        // Ignore malformed profile_json
      }
    }
    return {
      id: row.id,
      name,
      description,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
      score: computeUnifiedScore(name, normalizedQuery, tokens, match.rank, row.updated_at, match.penalty),
    };
  });
  scored.sort((a, b) => a.score - b.score || b.updatedAt - a.updatedAt);

  return {
    items: scored.slice(0, options.limit),
    truncated: scored.length > options.limit || candidates.size >= candidateLimit,
  };
}
