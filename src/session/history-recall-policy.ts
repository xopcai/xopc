import type { Config } from '../config/schema.js';
import type { CaptureScopeContext } from '../user-model/domain.js';
import { canonicalWorkspacePath } from '../projects/workspace-project.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { getSessionConfig } from '../storage/sqlite/config-repository.js';
import { getConversationRouting } from '../routing/session-key.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import { isOwnerIdentity } from '../user-context/identity-bindings.js';
import { OWNER_LEARNING_SESSION_SQL } from '../memory-store/learning/transcript-source.js';

const NARROW_SESSION_TEXT_RE = /仅.{0,8}(?:当前|本次|这个)(?:会话|对话)|只.{0,8}(?:当前|本次|这个)(?:会话|对话)|\bonly\b.{0,12}\bthis\b.{0,8}\b(?:chat|session)\b/iu;

const CHAT_SOURCE_REF_PREFIX = 'xopc://chat/';

export function hasNarrowSessionText(text: string): boolean {
  return NARROW_SESSION_TEXT_RE.test(text);
}

function hasNarrowSessionMarker(conversationId: string): boolean {
  const narrow = getSqliteDatabase().prepare(
    `SELECT 1 FROM transcript_narrow_markers WHERE conversation_id = ? LIMIT 1`,
  ).get(conversationId);
  return Boolean(narrow);
}

/** Batch lookup against the indexed `transcript_narrow_markers` projection table. */
function findNarrowSessionMarkersBatch(conversationIds: readonly string[]): Set<string> {
  if (conversationIds.length === 0) return new Set();
  const rows = getSqliteDatabase().prepare(
    `SELECT DISTINCT conversation_id AS conversationId
     FROM transcript_narrow_markers
     WHERE conversation_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(conversationIds)) as Array<{ conversationId: string }>;
  return new Set(rows.map(row => row.conversationId));
}

function findDisallowedSessionScopeConversationIds(
  conversationIds: readonly string[],
  sourceConversationId?: string,
): Set<string> {
  if (conversationIds.length === 0) return new Set();
  const sourceRefs = conversationIds.map(id => `${CHAT_SOURCE_REF_PREFIX}${id}`);
  const rows = sourceConversationId === undefined
    ? getSqliteDatabase().prepare(`SELECT DISTINCT e.source_ref AS sourceRef
        FROM memory_entries e
        JOIN memory_docs d ON d.doc_id = e.doc_id
        WHERE e.source_ref IN (SELECT value FROM json_each(?))
          AND d.scope_type = 'session'`).all(JSON.stringify(sourceRefs)) as Array<{ sourceRef: string }>
    : getSqliteDatabase().prepare(`SELECT DISTINCT e.source_ref AS sourceRef
        FROM memory_entries e
        JOIN memory_docs d ON d.doc_id = e.doc_id
        WHERE e.source_ref IN (SELECT value FROM json_each(?))
          AND d.scope_type = 'session'
          AND (d.scope_id IS NULL OR d.scope_id != ?)`).all(JSON.stringify(sourceRefs), sourceConversationId) as Array<{ sourceRef: string }>;
  const disallowed = new Set<string>();
  for (const row of rows) {
    if (row.sourceRef.startsWith(CHAT_SOURCE_REF_PREFIX)) {
      disallowed.add(row.sourceRef.slice(CHAT_SOURCE_REF_PREFIX.length));
    }
  }
  return disallowed;
}

function readLinkedEntryScopes(conversationId: string, _entryId: string | null): Array<{ scope_type: string; scope_id: string | null }> {
  return getSqliteDatabase().prepare(`SELECT d.scope_type, CASE WHEN d.scope_type = 'project' THEN COALESCE(d.project_id, d.scope_id) ELSE d.scope_id END AS scope_id
    FROM memory_entries e
    JOIN memory_docs d ON d.doc_id = e.doc_id
    WHERE e.source_ref = ?`).all(`xopc://chat/${conversationId}`) as Array<{ scope_type: string; scope_id: string | null }>;
}

/** Automatic recall keeps a strict same-agent, same-workspace, same-project source boundary. */
export function canRecallConversation(config: Config | undefined, context: CaptureScopeContext, conversationId: string): boolean {
  if (!config || !resolveUserContextSessionAccess(config, context.conversationId).crossSessionHistory) return false;
  const row = getSqliteDatabase().prepare(`SELECT s.agent_id, s.project_id, t.cwd FROM sessions s
    JOIN transcripts t ON t.transcript_id = s.active_transcript_id
    WHERE s.conversation_id = ? AND ${OWNER_LEARNING_SESSION_SQL}`).get(conversationId) as { agent_id: string; project_id: string | null; cwd: string } | undefined;
  if (!row || row.agent_id !== context.agentId || (row.project_id ?? '') !== (context.projectId ?? '')) return false;
  if (canonicalWorkspacePath(row.cwd) !== canonicalWorkspacePath(context.workspaceId)) return false;
  const cwd = getSessionConfig(conversationId)?.workingDirectoryOverride;
  if (cwd && canonicalWorkspacePath(cwd) !== canonicalWorkspacePath(context.workspaceId)) return false;
  if (conversationId !== context.conversationId) {
    // Withhold mixed-scope originals as a whole: titles and assistant echoes have no field lineage.
    if (!canRecallHistoryEntry(context, conversationId, null, '')) return false;
    if (hasNarrowSessionMarker(conversationId)) return false;
  }
  const route = getConversationRouting(conversationId);
  return route?.peerKind === 'direct' && isOwnerIdentity(route)
    && resolveUserContextSessionAccess(config, conversationId).crossSessionHistory;
}

/** Reading raw evidence in automatic recall cannot widen the scope of its associated saved fact. */
export function canRecallHistoryEntry(context: CaptureScopeContext, conversationId: string, entryId: string | null, text: string): boolean {
  if (conversationId !== context.conversationId && NARROW_SESSION_TEXT_RE.test(text)) return false;
  const scopes = readLinkedEntryScopes(conversationId, entryId);
  return scopes.every(scope => scope.scope_type === 'global' || (scope.scope_type === 'workspace' && scope.scope_id
    ? canonicalWorkspacePath(scope.scope_id) === canonicalWorkspacePath(context.workspaceId)
    : Boolean(scope.scope_id && scope.scope_id === ({ agent: context.agentId, project: context.projectId, session: context.conversationId } as Record<string, string | undefined>)[scope.scope_type])));
}

/**
 * Explicit cross-session tool access allows owner direct conversations across agents,
 * projects, and workspaces (including Ada's personal conversation), while preserving
 * privacy boundaries (owner-only, non-temporary, session-only markers, and session-scoped facts).
 */
export function canSearchConversation(config: Config | undefined, context: CaptureScopeContext, conversationId: string): boolean {
  return Boolean(config && resolveUserContextSessionAccess(config, context.conversationId).crossSessionHistory
    && canShareConversationHistory(config, conversationId, context.conversationId));
}

/** Batch equivalent of `canSearchConversation` for Agent session_search and product_search tools. */
export function filterSearchableConversations(
  config: Config | undefined,
  context: CaptureScopeContext,
  conversationIds: readonly string[],
): Set<string> {
  if (!config || conversationIds.length === 0 || !resolveUserContextSessionAccess(config, context.conversationId).crossSessionHistory) {
    return new Set();
  }
  return filterShareableConversationHistory(config, conversationIds, context.conversationId);
}

export function canShareConversationHistory(config: Config, conversationId: string, sourceConversationId?: string): boolean {
  const row = getSqliteDatabase().prepare(`SELECT s.conversation_id FROM sessions s
    JOIN transcripts t ON t.transcript_id = s.active_transcript_id
    WHERE s.conversation_id = ? AND ${OWNER_LEARNING_SESSION_SQL}`).get(conversationId);
  if (!row || !resolveUserContextSessionAccess(config, conversationId).crossSessionHistory) return false;
  if (conversationId === sourceConversationId) return true;
  return canSearchHistoryEntry({ conversationId: sourceConversationId }, conversationId, null, '')
    && !hasNarrowSessionMarker(conversationId);
}

/**
 * Batch equivalent of `canShareConversationHistory` for page-level filtering.
 * Preserves all visibility boundaries (userContext.enabled, owner learning direct session,
 * user_context_mode, owner identity binding, current-session exception, linked session-scoped
 * memory entries, and SQL narrow-session marker matching) and fails closed on query errors.
 */
export function filterShareableConversationHistory(
  config: Config,
  conversationIds: readonly string[],
  sourceConversationId?: string,
): Set<string> {
  if (!config.userContext.enabled || conversationIds.length === 0) return new Set();
  const uniqueIds = [...new Set(conversationIds)];
  const eligibleRows = getSqliteDatabase().prepare(`
    SELECT s.conversation_id AS conversationId
    FROM sessions s
    JOIN transcripts t ON t.transcript_id = s.active_transcript_id
    LEFT JOIN session_config sc ON sc.conversation_id = s.conversation_id
    WHERE s.conversation_id IN (SELECT value FROM json_each(?))
      AND ${OWNER_LEARNING_SESSION_SQL}
      AND COALESCE(sc.user_context_mode, 'enabled') = 'enabled'
      AND (
        COALESCE(json_extract(s.routing_json, '$.source'), s.source_channel) IN ('webchat', 'cli', 'tui')
        OR EXISTS (
          SELECT 1 FROM owner_identity_bindings b
          WHERE b.principal_id = 'local-owner'
            AND b.revoked_at IS NULL
            AND b.channel = COALESCE(json_extract(s.routing_json, '$.source'), s.source_channel)
            AND b.account_id = COALESCE(json_extract(s.routing_json, '$.accountId'), 'default')
            AND b.peer_id = COALESCE(json_extract(s.routing_json, '$.peerId'), s.source_chat_id)
        )
      )
  `).all(JSON.stringify(uniqueIds)) as Array<{ conversationId: string }>;

  const allowed = new Set<string>();
  const crossSessionCandidates: string[] = [];
  for (const row of eligibleRows) {
    if (sourceConversationId !== undefined && row.conversationId === sourceConversationId) {
      allowed.add(row.conversationId);
    } else {
      crossSessionCandidates.push(row.conversationId);
    }
  }
  if (crossSessionCandidates.length === 0) return allowed;

  const disallowedByScope = findDisallowedSessionScopeConversationIds(crossSessionCandidates, sourceConversationId);
  const scopePassed = disallowedByScope.size > 0
    ? crossSessionCandidates.filter(id => !disallowedByScope.has(id))
    : crossSessionCandidates;
  if (scopePassed.length === 0) return allowed;

  const narrowMarked = findNarrowSessionMarkersBatch(scopePassed);
  for (const id of scopePassed) {
    if (!narrowMarked.has(id)) {
      allowed.add(id);
    }
  }
  return allowed;
}

/** Explicit cross-session reads still withhold session-only markers and session-scoped facts. */
export function canSearchHistoryEntry(context: Partial<CaptureScopeContext>, conversationId: string, entryId: string | null, text: string): boolean {
  if (conversationId !== context.conversationId && NARROW_SESSION_TEXT_RE.test(text)) return false;
  const scopes = readLinkedEntryScopes(conversationId, entryId);
  return scopes.every(scope => scope.scope_type !== 'session' || scope.scope_id === context.conversationId);
}
