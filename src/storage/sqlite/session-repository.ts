import { cancelConnectionObjective } from './connection-wait-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { randomUUID } from 'node:crypto';
import { validateConversationId, validateTranscriptId } from '@xopcai/gateway-contract';
import type { DatabaseSync } from 'node:sqlite';

import { notifyUserContextChange } from '../../user-context/changes.js';
import { initializeSessionApprovalTier } from '../../agent/session/interaction-policy-state.js';
import type { SessionListQuery, SessionMetadata, PaginatedResult } from '../../session/types.js';
import { buildDefaultSessionMetadata, type SessionMetadataSeed } from './session-metadata.js';
import { readCurrentTranscriptId } from './session-instance-repository.js';
import {
  buildGlobalSessionStats,
  metadataToSessionInsert,
  sessionRowToMetadata,
  type SessionRow,
} from './row-mappers.js';
import { optionalTimestampToMs } from './timestamps.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
import {
  SESSION_IS_AUTOMATION_OR_SCHEDULED_SQL,
  SESSION_IS_CHANNEL_CHAT_SQL,
  SESSION_IS_CHAT_ONLY_SQL,
  SESSION_PURPOSE_SQL,
  SESSION_SOURCE_SQL,
} from './session-identity-sql.js';

import { buildFts5SearchQuery, buildGlobalSearchFtsQuery, buildTrigramSearchQuery } from './fts.js';
import { getSessionMetadata, readSessionRow, SESSION_COLUMNS, SESSION_FROM_JOIN } from './session-read-repository.js';

export { getSessionMetadata } from './session-read-repository.js';

function insertSessionAndTranscript(
  db: DatabaseSync,
  conversationId: string,
  transcriptId: string,
  cwd: string,
  metadata: SessionMetadata,
): void {
  const row = metadataToSessionInsert(conversationId, transcriptId, metadata);
  db.prepare(
    `INSERT INTO sessions (
      conversation_id, agent_id, active_transcript_id, status, name, tags_json,
      created_at, updated_at, last_accessed_at, session_started_at, last_interaction_at,
      source_channel, source_chat_id, session_type, hidden_from_session_list,
      parent_conversation_id, project_id, routing_json, custom_data_json,
      message_count, estimated_tokens, compacted_count,
      last_flushed_at, flush_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.conversationId,
    row.agentId,
    row.transcriptId,
    row.status,
    row.name,
    row.tagsJson,
    row.createdAt,
    row.updatedAt,
    row.lastAccessedAt,
    row.sessionStartedAt,
    row.lastInteractionAt,
    row.sourceChannel,
    row.sourceChatId,
    row.sessionType,
    row.hiddenFromSessionList,
    row.parentConversationId,
    row.projectId,
    row.routingJson,
    row.customDataJson,
    row.messageCount,
    row.estimatedTokens,
    row.compactedCount,
    row.lastFlushedAt,
    row.flushCount,
  );

  const now = Date.now();
  db.prepare(
    `INSERT INTO transcripts (transcript_id, conversation_id, status, created_at, cwd)
     VALUES (?, ?, 'active', ?, ?)`,
  ).run(transcriptId, conversationId, now, cwd);
  initializeSessionApprovalTier(conversationId);
}

export function ensureSessionInTransaction(
  db: DatabaseSync,
  conversationId: string,
  cwd: string,
  seed?: SessionMetadataSeed,
): SessionMetadata {
  validateConversationId(conversationId);
  const existing = readSessionRow(db, conversationId);
  if (existing) {
    if (!existing.cwd && cwd) {
      db.prepare('UPDATE transcripts SET cwd=? WHERE transcript_id=?').run(cwd, existing.active_transcript_id);
      existing.cwd = cwd;
    }
    return sessionRowToMetadata(conversationId, existing);
  }

  const transcriptId = validateTranscriptId(randomUUID());
  const metadata = buildDefaultSessionMetadata(conversationId, seed);
  metadata.transcriptId = transcriptId;
  insertSessionAndTranscript(db, conversationId, transcriptId, cwd, metadata);
  const row = readSessionRow(db, conversationId);
  if (!row) {
    throw new Error(`Failed to create session: ${conversationId}`);
  }
  return sessionRowToMetadata(conversationId, row);
}

export function ensureSessionRecord(
  conversationId: string,
  cwd: string,
  seed?: SessionMetadataSeed,
): SessionMetadata {
  return runSqliteWriteTransaction((db) => ensureSessionInTransaction(db, conversationId, cwd, seed));
}

export { readCurrentTranscriptId } from './session-instance-repository.js';

export function getCurrentTranscriptId(conversationId: string): string | null {
  return readCurrentTranscriptId(getSqliteDatabase(), conversationId);
}

function sessionListFilter(query: SessionListQuery): { where: string; params: Array<string | number> } {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (!query.includeHidden) {
    conditions.push(
      query.includePersonalAgent
        ? `(s.hidden_from_session_list = 0 OR COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.assistant') END, 0) = 1)`
        : `s.hidden_from_session_list = 0`,
    );
    conditions.push(`NOT (s.source_channel = 'automation' AND (COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.systemInternal') END, 0) = 1 OR COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.automationId') END, '') LIKE 'system-memory-%'))`);

  }

  // Filter before LIMIT/count so automatic runs cannot crowd out conversations.
  if (query.excludeAutomationRuns) conditions.push(`${SESSION_SOURCE_SQL} != 'automation'`);
  if (query.sidebarFilter === 'automation') conditions.push(SESSION_IS_AUTOMATION_OR_SCHEDULED_SQL);
  else if (query.sidebarFilter === 'chat') conditions.push(SESSION_IS_CHAT_ONLY_SQL);
  else if (query.sidebarFilter === 'channel') conditions.push(SESSION_IS_CHANNEL_CHAT_SQL);

  if (query.rootConversationsOnly && !query.search?.trim()) {
    // A worker conversation belongs under its originating chat only while that
    // parent can still be reached from the normal conversation list.
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM task_sessions worker
      JOIN task_origin_links origin ON origin.task_id = worker.task_id
      JOIN sessions parent ON parent.conversation_id = origin.conversation_id
      WHERE worker.conversation_id = s.conversation_id AND worker.role = 'execution'
        AND (
          COALESCE(CASE WHEN json_valid(parent.custom_data_json)
            THEN json_extract(parent.custom_data_json, '$.keepHiddenFromSessionList') END, 0) = 1
          OR (parent.hidden_from_session_list = 0
            AND (parent.updated_at >= ? OR parent.status = 'pinned' OR parent.conversation_id = ?))
        )
    )`);
    params.push(query.updatedAfter ?? 0, query.includeConversationId ?? '');
  }

  if (query.sessionTypes?.length) {
    conditions.push(`s.session_type IN (${query.sessionTypes.map(() => '?').join(', ')})`);
    params.push(...query.sessionTypes);
  } else if (query.sidebarFilter === 'automation') {
    conditions.push(`s.session_type IN ('chat', 'cron')`);
  } else if (!query.includeHidden && !query.purposes?.length && !query.activity && !query.sources?.length) {
    conditions.push(`s.session_type = ?`);
    params.push('chat');
  }

  if (query.status) {
    const statuses = Array.isArray(query.status) ? query.status : [query.status];
    conditions.push(`s.status IN (${statuses.map(() => '?').join(', ')})`);
    params.push(...statuses);
  }

  if (query.excludeArchived) conditions.push(`s.status != 'archived'`);
  if (query.excludePinned) conditions.push(`s.status != 'pinned'`);
  if (query.sources?.length) {
    conditions.push(`${SESSION_SOURCE_SQL} IN (${query.sources.map(() => '?').join(',')})`);
    params.push(...query.sources);
  }
  if (query.purposes?.length) {
    conditions.push(`${SESSION_PURPOSE_SQL} IN (${query.purposes.map(() => '?').join(',')})`);
    params.push(...query.purposes);
  }
  if (query.activity === 'automatic') conditions.push(`${SESSION_SOURCE_SQL} IN ('automation', 'system')`);
  if (query.activity === 'manual') {
    conditions.push(`${SESSION_PURPOSE_SQL} = 'chat' AND ${SESSION_SOURCE_SQL} NOT IN ('automation', 'system')`);
  }
  if (query.agentId) {
    conditions.push('s.agent_id = ?');
    params.push(query.agentId);
  }

  if (query.projectId) {
    conditions.push(`s.project_id = ?`);
    params.push(query.projectId);
  } else if (query.unassigned) {
    conditions.push(`(s.project_id IS NULL OR s.project_id = '')`);
  }

  if (query.updatedAfter !== undefined) {
    const clauses = [`s.updated_at >= ?`];
    params.push(query.updatedAfter);
    if (query.includePinned && !query.excludePinned) {
      clauses.push(`s.status = 'pinned'`);
    }
    const includeConversationId = query.includeConversationId?.trim();
    if (includeConversationId) {
      clauses.push(`s.conversation_id = ?`);
      params.push(includeConversationId);
    }
    conditions.push(`(${clauses.join(' OR ')})`);
  }

  if (query.updatedBefore !== undefined) {
    conditions.push(`s.updated_at <= ?`);
    params.push(query.updatedBefore);
  }

  if (query.channel) {
    const rawChannels = query.channel
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
    const channels = [
      ...new Set(
        rawChannels.flatMap((c) => {
          if (c === 'webchat') return ['webchat', 'ui'];
          if (c === 'gateway') return ['gateway', 'webui'];
          return [c];
        }),
      ),
    ];
    if (channels.length === 0) {
      return { where: 'WHERE 0', params: [] };
    }
    conditions.push(`LOWER(s.source_channel) IN (${channels.map(() => '?').join(', ')})`);
    params.push(...channels);
  }

  if (query.tags?.length) {
    for (const tag of query.tags) {
      conditions.push(`s.tags_json LIKE ?`);
      params.push(`%"${tag}"%`);
    }
  }

  if (query.search?.trim()) {
    const rawSearch = query.search.trim();
    const ftsOrQuery = buildGlobalSearchFtsQuery(rawSearch, 'or');
    const legacyFtsQuery = buildFts5SearchQuery(rawSearch);
    const trigramQuery = buildTrigramSearchQuery(rawSearch);
    const matchClauses: string[] = [];
    if (ftsOrQuery) {
      matchClauses.push(
        `s.conversation_id IN (SELECT conversation_id FROM transcript_search_fts WHERE transcript_search_fts MATCH ?)`,
      );
      params.push(ftsOrQuery);
      matchClauses.push(
        `s.conversation_id IN (SELECT d.entity_id FROM global_search_fts JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid WHERE global_search_fts MATCH ? AND d.kind = 'session')`,
      );
      params.push(ftsOrQuery);
    }
    if (legacyFtsQuery) {
      matchClauses.push(
        `s.conversation_id IN (SELECT conversation_id FROM transcript_fts WHERE transcript_fts MATCH ?)`,
      );
      params.push(legacyFtsQuery);
    }
    if (trigramQuery) {
      matchClauses.push(
        `s.conversation_id IN (SELECT d.entity_id FROM global_search_trigram JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid WHERE global_search_trigram MATCH ? AND d.kind = 'session')`,
      );
      params.push(trigramQuery);
    }
    if (matchClauses.length > 0) {
      conditions.push(`(${matchClauses.join(' OR ')})`);
    } else {
      const like = `%${rawSearch.toLowerCase()}%`;
      conditions.push(`(LOWER(s.conversation_id) LIKE ?
        OR LOWER(COALESCE(s.name, '')) LIKE ?
        OR LOWER(s.source_channel) LIKE ?
        OR LOWER(s.source_chat_id) LIKE ?
        OR LOWER(s.tags_json) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
  }

  return { where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

export function listSessionMetadata(query: SessionListQuery = {}): PaginatedResult<SessionMetadata> {
  const db = getSqliteDatabase();
  const { where, params } = sessionListFilter(query);
  const sortColumn = sessionSortColumn(query.sortBy);
  const sortOrder = query.sortOrder === 'asc' ? 'ASC' : 'DESC';

  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;

  if (query.skipTotal && !query.sidebarContainerId) {
    const rows = db
      .prepare(
        `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN} ${where}
         ORDER BY ${sortColumn} ${sortOrder}, s.conversation_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit + 1, offset) as SessionRow[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const items = rows.map((row) => sessionRowToMetadata(row.conversation_id, row));
    return { items, total: offset + items.length, limit, offset, hasMore };
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM sessions s ${where}`)
    .get(...params) as { total: number };
  const total = countRow.total;

  const rows = query.sidebarContainerId ? db.prepare(`
    WITH candidates AS MATERIALIZED (
      SELECT s.conversation_id, s.updated_at FROM sessions s ${where}
      ORDER BY s.updated_at DESC, s.conversation_id ASC LIMIT 5000
    ), page AS MATERIALIZED (
      SELECT candidates.*, position.position FROM candidates
      LEFT JOIN sidebar_positions position ON position.container_id = ? AND position.item_id = candidates.conversation_id
      ORDER BY position.position IS NOT NULL, position.position, candidates.updated_at DESC, candidates.conversation_id ASC
      LIMIT ? OFFSET ?
    )
    SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN} JOIN page ON page.conversation_id = s.conversation_id
    ORDER BY page.position IS NOT NULL, page.position, page.updated_at DESC, page.conversation_id ASC
  `).all(...params, query.sidebarContainerId, limit, offset) as SessionRow[] : db
    .prepare(
      `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN} ${where}
       ORDER BY ${sortColumn} ${sortOrder}, s.conversation_id ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as SessionRow[];

  const items = rows.map((row) => sessionRowToMetadata(row.conversation_id, row));
  const effectiveTotal = query.sidebarContainerId ? Math.min(total, 5000) : total;
  return { items, total, limit, offset, hasMore: offset + limit < effectiveTotal };
}

export type SessionListPosition = { updatedAt: number; id: string };

export function listMobileSessionPage(
  query: SessionListQuery,
  options: { limit: number; pinned: boolean; after?: SessionListPosition; excludeId?: string },
): { items: SessionMetadata[]; next: SessionListPosition | null } {
  const { where, params } = sessionListFilter(query);
  const conditions = [
    '(s.message_count > 0 OR EXISTS (SELECT 1 FROM session_inputs si WHERE si.conversation_id = s.conversation_id))',
    options.pinned ? "s.status = 'pinned'" : "s.status != 'pinned'",
    `COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.assistant') END, 0) != 1`,
  ];
  if (query.agentId && query.activity === 'manual') {
    conditions.push(`COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.agentSetup') END, 0) != 1`);
  }
  if (options.excludeId) {
    conditions.push('s.conversation_id != ?');
    params.push(options.excludeId);
  }
  if (options.after) {
    const { updatedAt, id } = options.after;
    conditions.push('s.updated_at <= ? AND (s.updated_at < ? OR s.conversation_id > ?)');
    params.push(updatedAt, updatedAt, id);
  }

  const rows = getSqliteDatabase().prepare(`
    SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN}
    ${where ? `${where} AND` : 'WHERE'} ${conditions.join(' AND ')}
    ORDER BY s.updated_at DESC, s.conversation_id ASC LIMIT ?
  `).all(...params, options.limit + 1) as SessionRow[];
  const hasMore = rows.length > options.limit;
  if (hasMore) rows.pop();
  const last = rows.at(-1);
  return {
    items: rows.map((row) => sessionRowToMetadata(row.conversation_id, row)),
    next: hasMore && last ? { updatedAt: last.updated_at, id: last.conversation_id } : null,
  };
}

function sessionSortColumn(sortBy: SessionListQuery['sortBy']): string {
  switch (sortBy) {
    case 'createdAt':
      return 's.created_at';
    case 'messageCount':
      return 's.message_count';
    case 'lastAccessedAt':
      return 's.last_accessed_at';
    case 'updatedAt':
    default:
      return 's.updated_at';
  }
}

export function patchSessionMetadata(
  conversationId: string,
  updates: Partial<SessionMetadata>,
): SessionMetadata {
  if ('projectId' in updates) notifyUserContextChange({ kind: 'session-reset', id: conversationId });
  return runSqliteWriteTransaction((db) => {
    const existing = readSessionRow(db, conversationId);
    if (!existing) {
      throw new Error(`Session not found: ${conversationId}`);
    }

    const requestedAgentId = updates.agentId ?? updates.routing?.agentId;
    if (requestedAgentId && requestedAgentId.trim().toLowerCase() !== existing.agent_id) {
      throw new Error('Changing a conversation agent requires a new conversation');
    }
    const current = sessionRowToMetadata(conversationId, existing);
    const merged = { ...current, ...updates, key: conversationId };
    const now = Date.now();

    db.prepare(
      `UPDATE sessions SET
        status = ?,
        name = ?,
        tags_json = ?,
        updated_at = ?,
        last_accessed_at = ?,
        session_started_at = ?,
        last_interaction_at = ?,
        source_channel = ?,
        source_chat_id = ?,
        session_type = ?,
        hidden_from_session_list = ?,
        parent_conversation_id = ?,
        project_id = ?,
        routing_json = ?,
        custom_data_json = ?,
        message_count = ?,
        estimated_tokens = ?,
        compacted_count = ?,
        last_flushed_at = ?,
        flush_count = ?
      WHERE conversation_id = ?`,
    ).run(
      merged.status,
      merged.name ?? null,
      JSON.stringify(merged.tags ?? []),
      Date.parse(merged.updatedAt) || now,
      Date.parse(merged.lastAccessedAt) || now,
      merged.sessionStartedAt ? Date.parse(merged.sessionStartedAt) : existing.session_started_at,
      merged.lastInteractionAt ? Date.parse(merged.lastInteractionAt) : existing.last_interaction_at,
      merged.sourceChannel,
      merged.sourceChatId,
      merged.sessionType,
      merged.hiddenFromSessionList ? 1 : 0,
      merged.parentConversationId ?? null,
      merged.projectId ?? null,
      merged.routing ? JSON.stringify(merged.routing) : null,
      merged.customData ? JSON.stringify(merged.customData) : null,
      merged.messageCount,
      merged.estimatedTokens,
      merged.compactedCount,
      optionalTimestampToMs(merged.lastFlushedAt),
      merged.flushCount ?? 0,
      conversationId,
    );

    const row = readSessionRow(db, conversationId);
    if (!row) {
      throw new Error(`Session not found after patch: ${conversationId}`);
    }
    return sessionRowToMetadata(conversationId, row);
  });
}

/**
 * Reassign an unstarted (zero-message) conversation to a different agent in place.
 * Keeps the conversation UUID and active transcript intact while resetting stale
 * agent-specific model/thinking overrides and aligning default transcript cwd when
 * no project or manual working directory override controls it.
 */
export function reassignEmptySessionAgent(
  conversationId: string,
  nextAgentId: string,
  defaultAgentWorkspace?: string,
): SessionMetadata {
  const normalizedAgentId = nextAgentId.trim().toLowerCase();
  if (!normalizedAgentId) {
    throw new Error('Agent ID is required');
  }
  notifyUserContextChange({ kind: 'session-reset', id: conversationId });
  return runSqliteWriteTransaction((db) => {
    const existing = readSessionRow(db, conversationId);
    if (!existing) {
      throw new Error(`Session not found: ${conversationId}`);
    }
    if (existing.agent_id === normalizedAgentId) {
      return sessionRowToMetadata(conversationId, existing);
    }
    if (existing.message_count > 0) {
      throw new Error('Changing a conversation agent requires a new conversation');
    }
    const transcriptEntryCount = (db
      .prepare(
        `SELECT COUNT(1) AS count FROM transcript_entries
         WHERE transcript_id = ? AND entry_kind = 'message' AND role IN ('user', 'assistant')`,
      )
      .get(existing.active_transcript_id) as { count?: number } | undefined)?.count ?? 0;
    if (transcriptEntryCount > 0) {
      throw new Error('Changing a conversation agent requires a new conversation');
    }

    const current = sessionRowToMetadata(conversationId, existing);
    const nextRouting = current.routing
      ? { ...current.routing, agentId: normalizedAgentId }
      : undefined;
    const now = Date.now();
    db.prepare(
      `UPDATE sessions SET agent_id = ?, routing_json = ?, updated_at = ? WHERE conversation_id = ?`,
    ).run(
      normalizedAgentId,
      nextRouting ? JSON.stringify(nextRouting) : null,
      now,
      conversationId,
    );

    const configRow = db
      .prepare(`SELECT working_directory_override, updated_at FROM session_config WHERE conversation_id = ?`)
      .get(conversationId) as { working_directory_override: string | null; updated_at: number } | undefined;
    if (configRow) {
      const nextUpdatedAt = Math.max(now, (configRow.updated_at ?? 0) + 1);
      db.prepare(
        `UPDATE session_config SET
           model_override = NULL,
           provider_override = NULL,
           thinking_level = NULL,
           fixed_model = 0,
           updated_at = ?
         WHERE conversation_id = ?`,
      ).run(nextUpdatedAt, conversationId);
    }

    if (
      defaultAgentWorkspace?.trim()
      && !existing.project_id
      && !configRow?.working_directory_override?.trim()
    ) {
      db.prepare(`UPDATE transcripts SET cwd = ? WHERE transcript_id = ?`).run(
        defaultAgentWorkspace.trim(),
        existing.active_transcript_id,
      );
    }

    const updated = readSessionRow(db, conversationId);
    if (!updated) {
      throw new Error(`Session not found after agent update: ${conversationId}`);
    }
    return sessionRowToMetadata(conversationId, updated);
  });
}

export function updateSessionStats(
  conversationId: string,
  stats: { messageCount: number; estimatedTokens: number; lastInteractionAt?: number },
): void {
  runSqliteWriteTransaction((db) => {
    const now = stats.lastInteractionAt ?? Date.now();
    db.prepare(
      `UPDATE sessions SET
        message_count = ?,
        estimated_tokens = ?,
        updated_at = ?,
        last_accessed_at = ?,
        last_interaction_at = ?
      WHERE conversation_id = ?`,
    ).run(stats.messageCount, stats.estimatedTokens, now, now, now, conversationId);
  });
}

export function incrementSessionStatsOnAppend(conversationId: string, tokenDelta = 0): void {
  runSqliteWriteTransaction((db) => {
    const now = Date.now();
    db.prepare(
      `UPDATE sessions SET
        message_count = message_count + 1,
        estimated_tokens = estimated_tokens + ?,
        updated_at = ?,
        last_accessed_at = ?,
        last_interaction_at = ?
      WHERE conversation_id = ?`,
    ).run(tokenDelta, now, now, now, conversationId);
  });
}

export function resetSessionRecord(
  conversationId: string,
  cwd: string,
): { transcriptId: string; previousTranscriptId: string } | null {
  notifyUserContextChange({ kind: 'session-reset', id: conversationId });
  return runSqliteWriteTransaction((db) => {
    const existing = readSessionRow(db, conversationId);
    if (!existing) {
      return null;
    }

    cancelConnectionObjective(conversationId);
    const previousTranscriptId = existing.active_transcript_id;
    const now = Date.now();
    db.prepare(
      `UPDATE transcripts SET status = 'archived', archive_reason = 'reset', archived_at = ?
       WHERE transcript_id = ?`,
    ).run(now, previousTranscriptId);

    const newTranscriptId = validateTranscriptId(randomUUID());
    db.prepare(
      `INSERT INTO transcripts (transcript_id, conversation_id, status, created_at, cwd)
       VALUES (?, ?, 'active', ?, ?)`,
    ).run(newTranscriptId, conversationId, now, cwd);

    db.prepare(
      `UPDATE sessions SET
        active_transcript_id = ?,
        updated_at = ?,
        session_started_at = ?,
        last_interaction_at = NULL,
        message_count = 0,
        estimated_tokens = 0
      WHERE conversation_id = ?`,
    ).run(newTranscriptId, now, now, conversationId);

    return { transcriptId: newTranscriptId, previousTranscriptId };
  });
}

export function deleteSessionRecord(conversationId: string): boolean {
  notifyUserContextChange({ kind: 'session-reset', id: conversationId });
  return runSqliteWriteTransaction((db) => {
    const existing = readSessionRow(db, conversationId);
    if (!existing) {
      return false;
    }

    const now = Date.now();
    db.prepare(
      `UPDATE transcripts SET status = 'archived', archive_reason = 'delete', archived_at = ?
       WHERE transcript_id = ?`,
    ).run(now, existing.active_transcript_id);

    cancelConnectionObjective(conversationId);
    db.prepare(`DELETE FROM transcript_search_fts WHERE conversation_id = ?`).run(conversationId);
    db.prepare(`DELETE FROM sessions WHERE conversation_id = ?`).run(conversationId);
    return true;
  });
}

const DEFAULT_VISIBLE_CHAT_SESSION_WHERE = `
  s.hidden_from_session_list = 0
  AND NOT (
    s.source_channel = 'automation'
    AND (
      COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.systemInternal') END, 0) = 1
      OR COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.automationId') END, '') LIKE 'system-memory-%'
    )
  )
  AND s.session_type = 'chat'
`;

export function listSessionsByAgent(agentId: string): SessionMetadata[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(
      `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN}
       WHERE s.agent_id = ?
       ORDER BY s.updated_at DESC`,
    )
    .all(agentId.toLowerCase()) as SessionRow[];
  return rows.map((row) => sessionRowToMetadata(row.conversation_id, row));
}

export function listSessionsByAccount(accountId: string): SessionMetadata[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(
      `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN}
       WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.accountId') END = ?
       ORDER BY s.updated_at DESC, s.conversation_id ASC`,
    )
    .all(accountId) as SessionRow[];
  return rows.map((row) => sessionRowToMetadata(row.conversation_id, row));
}

export function listSessionsByPeer(peerKind: string, peerId: string): SessionMetadata[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(
      `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN}
       WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.peerKind') END = ?
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.peerId') END = ?
       ORDER BY s.updated_at DESC, s.conversation_id ASC`,
    )
    .all(peerKind, peerId) as SessionRow[];
  return rows.map((row) => sessionRowToMetadata(row.conversation_id, row));
}

export function findMainSessionRecord(channel: string, accountId: string): SessionMetadata | null {
  const db = getSqliteDatabase();
  const row = db
    .prepare(
      `SELECT ${SESSION_COLUMNS} ${SESSION_FROM_JOIN}
       WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.source') END = ?
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.accountId') END = ?
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.peerKind') END = 'dm'
         AND CASE WHEN json_valid(s.routing_json) THEN json_extract(s.routing_json, '$.peerId') END = 'main'
       ORDER BY s.updated_at DESC, s.conversation_id ASC
       LIMIT 1`,
    )
    .get(channel, accountId) as SessionRow | undefined;
  return row ? sessionRowToMetadata(row.conversation_id, row) : null;
}

export function archiveOldSessionRecords(cutoffMs: number): number {
  return runSqliteWriteTransaction((db) => {
    const now = Date.now();
    const res = db
      .prepare(
        `UPDATE sessions
         SET status = 'archived', updated_at = ?
         WHERE conversation_id IN (
           SELECT s.conversation_id
           FROM sessions s
           WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}
             AND s.status NOT IN ('archived', 'pinned')
             AND s.last_accessed_at < ?
         )`,
      )
      .run(now, cutoffMs);
    return Number(res.changes ?? 0);
  });
}

export function findConversationIdByTranscriptId(transcriptId: string): string | null {
  const db = getSqliteDatabase();
  const row = db
    .prepare(`SELECT conversation_id FROM sessions WHERE active_transcript_id = ?`)
    .get(transcriptId) as { conversation_id?: string } | undefined;
  return row?.conversation_id ?? null;
}

export function getGlobalSessionStats(): ReturnType<typeof buildGlobalSessionStats> {
  const db = getSqliteDatabase();
  const agg = db
    .prepare(
      `SELECT
         COUNT(*) AS total_sessions,
         COALESCE(SUM(CASE WHEN s.status IN ('active', 'idle') THEN 1 ELSE 0 END), 0) AS active_sessions,
         COALESCE(SUM(CASE WHEN s.status = 'archived' THEN 1 ELSE 0 END), 0) AS archived_sessions,
         COALESCE(SUM(CASE WHEN s.status = 'pinned' THEN 1 ELSE 0 END), 0) AS pinned_sessions,
         COALESCE(SUM(s.message_count), 0) AS total_messages,
         COALESCE(SUM(s.estimated_tokens), 0) AS total_tokens,
         MIN(s.created_at) AS min_created_at,
         MAX(s.created_at) AS max_created_at
       FROM sessions s
       WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}`,
    )
    .get() as {
      total_sessions: number;
      active_sessions: number;
      archived_sessions: number;
      pinned_sessions: number;
      total_messages: number;
      total_tokens: number;
      min_created_at: number | null;
      max_created_at: number | null;
    };

  const channelRows = db
    .prepare(
      `SELECT s.source_channel AS channel, COUNT(*) AS cnt
       FROM sessions s
       WHERE ${DEFAULT_VISIBLE_CHAT_SESSION_WHERE}
       GROUP BY s.source_channel`,
    )
    .all() as Array<{ channel: string; cnt: number }>;

  const byChannel: Record<string, number> = {};
  for (const row of channelRows) {
    byChannel[row.channel] = row.cnt;
  }

  return {
    totalSessions: agg.total_sessions,
    activeSessions: agg.active_sessions,
    archivedSessions: agg.archived_sessions,
    pinnedSessions: agg.pinned_sessions,
    totalMessages: agg.total_messages,
    totalTokens: agg.total_tokens,
    oldestSession: agg.min_created_at !== null ? new Date(agg.min_created_at).toISOString() : undefined,
    newestSession: agg.max_created_at !== null ? new Date(agg.max_created_at).toISOString() : undefined,
    byChannel,
  };
}

export function resolveSessionAgentId(conversationId: string): string {
  return getSessionMetadata(conversationId)?.routing?.agentId ?? 'main';
}
