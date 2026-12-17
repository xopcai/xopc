import type { NextTurnSuggestion, NextTurnSuggestionFeedback, NextTurnSuggestionResponse } from '@xopcai/gateway-contract';

import { createLogger } from '../../utils/logger.js';
import { getSqliteDatabase } from './transaction.js';

const log = createLogger('NextTurnSuggestion');
export const SUGGESTION_DISPLAY_MS = 24 * 60 * 60_000;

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

export function saveNextTurnSuggestion(conversationId: string, locale: string, snapshotKey: string, id: string,
  expiresAt: number, suggestion: NextTurnSuggestion | null): void {
  getSqliteDatabase().prepare(`INSERT INTO next_turn_suggestions
    (conversation_id, locale, snapshot_key, suggestion_id, state, payload_json, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, locale) DO UPDATE SET
    snapshot_key = excluded.snapshot_key, suggestion_id = excluded.suggestion_id, state = excluded.state,
    payload_json = excluded.payload_json, expires_at = excluded.expires_at`)
    .run(conversationId, locale, snapshotKey, id, suggestion ? 'ready' : 'none', suggestion ? JSON.stringify(suggestion) : null, expiresAt);
  getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_feedback WHERE created_at < ?').run(Date.now() - 30 * 86_400_000);
}

export function recordNextTurnSuggestionFeedback(conversationId: string, feedback: NextTurnSuggestionFeedback): boolean {
  const db = getSqliteDatabase();
  const exists = db.prepare(`SELECT json_extract(payload_json, '$.sourceRunId') AS sourceRunId FROM next_turn_suggestions WHERE conversation_id = ? AND suggestion_id = ? AND state = 'ready'
    UNION ALL SELECT NULL FROM next_turn_suggestion_feedback WHERE conversation_id = ? AND suggestion_id = ? AND impression_id = ? AND event = 'accepted' LIMIT 1`)
    .get(conversationId, feedback.suggestionId, conversationId, feedback.suggestionId, feedback.impressionId) as { sourceRunId: string | null } | undefined;
  if (!exists) return false;
  const result = db.prepare(`INSERT OR IGNORE INTO next_turn_suggestion_feedback
    (conversation_id, suggestion_id, impression_id, event, edited, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(conversationId, feedback.suggestionId, feedback.impressionId, feedback.event, feedback.edited ? 1 : 0, Date.now());
  if (result.changes) log.info({ conversationId, sourceRunId: exists.sourceRunId, suggestionId: feedback.suggestionId,
    impressionId: feedback.impressionId, outcome: feedback.event, edited: feedback.edited }, 'Next turn suggestion ' + feedback.event);
  return true;
}
