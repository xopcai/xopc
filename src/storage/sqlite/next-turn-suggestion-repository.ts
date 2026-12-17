import type {
  NextTurnSuggestion,
  NextTurnSuggestionFeedback,
  NextTurnSuggestionResponse,
  SuggestionIntent,
  SuggestionKind,
  SuggestionStyle,
} from '@xopcai/gateway-contract';

import { recordPriorSignal } from '../../gateway/next-turn-suggestions/priors-repository.js';
import { createLogger } from '../../utils/logger.js';
import { getSqliteDatabase } from './transaction.js';

const log = createLogger('NextTurnSuggestion');
export const SUGGESTION_DISPLAY_MS = 24 * 60 * 60_000;

export type SavedSuggestionMeta = {
  agentId: string;
  intent?: SuggestionIntent;
  kind?: SuggestionKind;
  style?: SuggestionStyle;
  candidatesJson?: string;
  contextPolicyRevision?: string;
};

export type StoredReadySuggestionRow = {
  conversationId: string;
  locale: 'zh' | 'en';
  suggestionId: string;
  agentId: string;
  sourceRunId: string;
  prompt: string;
  intent: SuggestionIntent;
  style: SuggestionStyle;
  candidatesJson: string | null;
  updatedAt: number;
};

export function readNextTurnSuggestion(conversationId: string, locale: string, snapshotKey: string, now = Date.now()): NextTurnSuggestionResponse | undefined {
  const row = getSqliteDatabase().prepare(`SELECT state, payload_json FROM next_turn_suggestions
    WHERE conversation_id = ? AND locale = ? AND snapshot_key = ?`)
    .get(conversationId, locale, snapshotKey) as { state: 'ready' | 'none'; payload_json: string | null } | undefined;
  if (!row) return undefined;
  if (!row.payload_json) return { status: 'none' };
  const suggestion = JSON.parse(row.payload_json) as NextTurnSuggestion;
  // A fresh display lease must never require a new inference for the same turn.
  if (suggestion.expiresAt <= now) suggestion.expiresAt = now + SUGGESTION_DISPLAY_MS;
  return { status: row.state, suggestion };
}

export function readLatestReadySuggestionForConversation(conversationId: string): StoredReadySuggestionRow | null {
  const row = getSqliteDatabase().prepare(`SELECT conversation_id, locale, suggestion_id, agent_id,
    json_extract(payload_json, '$.sourceRunId') AS source_run_id,
    json_extract(payload_json, '$.prompt') AS prompt,
    intent, style_tag, candidates_json, updated_at
    FROM next_turn_suggestions
    WHERE conversation_id = ? AND state = 'ready' AND payload_json IS NOT NULL
    ORDER BY updated_at DESC LIMIT 1`)
    .get(conversationId) as {
      conversation_id: string;
      locale: 'zh' | 'en';
      suggestion_id: string;
      agent_id: string;
      source_run_id: string | null;
      prompt: string | null;
      intent: SuggestionIntent | null;
      style_tag: SuggestionStyle | null;
      candidates_json: string | null;
      updated_at: number;
    } | undefined;
  if (!row || !row.prompt || !row.source_run_id) return null;
  return {
    conversationId: row.conversation_id,
    locale: row.locale,
    suggestionId: row.suggestion_id,
    agentId: row.agent_id || 'main',
    sourceRunId: row.source_run_id,
    prompt: row.prompt,
    intent: row.intent ?? 'deepen',
    style: row.style_tag ?? 'direct',
    candidatesJson: row.candidates_json,
    updatedAt: row.updated_at,
  };
}

export function readRecentSessionSuggestions(
  conversationId: string,
  excludeSourceRunId?: string,
  limit = 2,
): Array<{
  prompt: string;
  intent?: SuggestionIntent;
  accepted: boolean;
}> {
  const db = getSqliteDatabase();
  const rows: Array<{ prompt: string; intent?: SuggestionIntent; accepted: boolean }> = [];
  const seen = new Set<string>();

  const outcomeRows = (excludeSourceRunId
    ? db.prepare(`SELECT suggested_prompt, suggested_intent, feedback_state
        FROM next_turn_suggestion_outcomes
        WHERE conversation_id = ? AND source_run_id <> ? ORDER BY created_at DESC LIMIT ?`)
        .all(conversationId, excludeSourceRunId, limit)
    : db.prepare(`SELECT suggested_prompt, suggested_intent, feedback_state
        FROM next_turn_suggestion_outcomes
        WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?`)
        .all(conversationId, limit)) as Array<{
      suggested_prompt: string;
      suggested_intent: SuggestionIntent;
      feedback_state: string;
    }>;
  for (const row of outcomeRows) {
    if (seen.has(row.suggested_prompt)) continue;
    seen.add(row.suggested_prompt);
    rows.push({
      prompt: row.suggested_prompt,
      intent: row.suggested_intent,
      accepted: row.feedback_state === 'submitted_exact' || row.feedback_state === 'submitted_edited',
    });
  }

  if (rows.length < limit) {
    const current = readLatestReadySuggestionForConversation(conversationId);
    if (current && current.sourceRunId !== excludeSourceRunId && !seen.has(current.prompt)) {
      const accepted = Boolean(db.prepare(`SELECT 1 FROM next_turn_suggestion_feedback
        WHERE conversation_id = ? AND suggestion_id = ? AND event IN ('accepted', 'submitted') LIMIT 1`)
        .get(conversationId, current.suggestionId));
      rows.unshift({ prompt: current.prompt, intent: current.intent, accepted });
    }
  }
  return rows.slice(0, limit);
}

export function saveNextTurnSuggestion(conversationId: string, locale: string, snapshotKey: string, id: string,
  expiresAt: number, suggestion: NextTurnSuggestion | null, meta?: SavedSuggestionMeta): void {
  const now = Date.now();
  const agentId = meta?.agentId ?? suggestion?.agentId ?? 'main';
  getSqliteDatabase().prepare(`INSERT INTO next_turn_suggestions
    (conversation_id, locale, snapshot_key, suggestion_id, state, payload_json, expires_at,
     agent_id, intent, kind, style_tag, candidates_json, context_policy_revision, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, locale) DO UPDATE SET
    snapshot_key = excluded.snapshot_key, suggestion_id = excluded.suggestion_id, state = excluded.state,
    payload_json = excluded.payload_json, expires_at = excluded.expires_at,
    agent_id = excluded.agent_id, intent = excluded.intent, kind = excluded.kind,
    style_tag = excluded.style_tag, candidates_json = excluded.candidates_json,
    context_policy_revision = excluded.context_policy_revision, updated_at = excluded.updated_at`)
    .run(
      conversationId, locale, snapshotKey, id,
      suggestion ? 'ready' : 'none', suggestion ? JSON.stringify(suggestion) : null, expiresAt,
      agentId, meta?.intent ?? suggestion?.intent ?? null, meta?.kind ?? suggestion?.kind ?? null,
      meta?.style ?? null, meta?.candidatesJson ?? null, meta?.contextPolicyRevision ?? null, now,
    );
  getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_feedback WHERE created_at < ?').run(now - 30 * 86_400_000);
  getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_outcomes WHERE delete_after <= ?').run(now);
}

export function recordNextTurnSuggestionFeedback(conversationId: string, feedback: NextTurnSuggestionFeedback): boolean {
  const db = getSqliteDatabase();
  const exists = db.prepare(`SELECT
      json_extract(payload_json, '$.sourceRunId') AS sourceRunId,
      agent_id AS agentId,
      locale AS locale,
      intent AS intent,
      style_tag AS styleTag
    FROM next_turn_suggestions WHERE conversation_id = ? AND suggestion_id = ? AND state = 'ready'
    UNION ALL
    SELECT NULL, agent_id, locale, intent, style_tag
    FROM next_turn_suggestion_feedback
    WHERE conversation_id = ? AND suggestion_id = ? AND impression_id = ? AND event = 'accepted' LIMIT 1`)
    .get(conversationId, feedback.suggestionId, conversationId, feedback.suggestionId, feedback.impressionId) as {
      sourceRunId: string | null;
      agentId: string | null;
      locale: 'zh' | 'en' | null;
      intent: SuggestionIntent | null;
      styleTag: SuggestionStyle | null;
    } | undefined;
  if (!exists) return false;

  const now = Date.now();
  const agentId = exists.agentId || 'main';
  const locale: 'zh' | 'en' = exists.locale === 'en' ? 'en' : 'zh';
  const intent = exists.intent;
  const styleTag = exists.styleTag;

  const result = db.prepare(`INSERT OR IGNORE INTO next_turn_suggestion_feedback
    (conversation_id, suggestion_id, impression_id, event, edited, created_at, agent_id, locale, intent, style_tag)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(conversationId, feedback.suggestionId, feedback.impressionId, feedback.event,
      feedback.edited ? 1 : 0, now, agentId, locale, intent ?? null, styleTag ?? null);
  if (result.changes) {
    if (intent) {
      recordPriorSignal({
        agentId,
        locale,
        dimension: 'intent',
        bucket: intent,
        event: feedback.event,
        edited: feedback.edited,
        now,
      });
    }
    if (styleTag) {
      recordPriorSignal({
        agentId,
        locale,
        dimension: 'style',
        bucket: styleTag,
        event: feedback.event,
        edited: feedback.edited,
        now,
      });
    }
    log.info({
      conversationId,
      sourceRunId: exists.sourceRunId,
      suggestionId: feedback.suggestionId,
      impressionId: feedback.impressionId,
      intent,
      styleTag,
      outcome: feedback.event,
      edited: feedback.edited,
    }, 'Next turn suggestion ' + feedback.event);
  }
  return true;
}
