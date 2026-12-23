import { createHash, randomUUID } from 'node:crypto';

import type { SuggestionIntent, SuggestionStyle } from '@xopcai/gateway-contract';

import { inferMemorySensitivity } from '../../agent/memory/sensitivity.js';
import type { Config } from '../../config/schema.js';
import { readLatestReadySuggestionForConversation } from '../../storage/sqlite/next-turn-suggestion-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { createLogger } from '../../utils/logger.js';
import { isCjkDominant } from './generator.js';
import { recordActualFollowUpLength, recordPriorSignal } from './priors-repository.js';
import { promptLexicalOverlap, type RankedSuggestionCandidate } from './ranker.js';

const log = createLogger('NextTurnSuggestion');

export type SuggestionOutcomeFeedbackState =
  | 'submitted_exact'
  | 'submitted_edited'
  | 'dismissed'
  | 'ignored_followed';

export type StoredSuggestionOutcome = {
  outcomeId: string;
  conversationId: string;
  agentId: string;
  locale: 'zh' | 'en';
  suggestionId: string;
  sourceRunId: string;
  suggestedPrompt: string;
  suggestedIntent: SuggestionIntent;
  suggestedStyle: SuggestionStyle;
  candidatesSummaryJson: string | null;
  feedbackState: SuggestionOutcomeFeedbackState;
  actualNextPreview: string;
  actualNextCharLen: number;
  actualNextHash: string;
  createdAt: number;
  deleteAfter: number;
  synthesizedAt: number | null;
  phaseIndex?: number | null;
  phaseReason?: string | null;
};

const OUTCOME_TTL_MS = 14 * 86_400_000;
const FOLLOW_UP_WINDOW_MS = 30 * 60_000;
const MAX_PREVIEW_CHARS = 240;
const IMPLICIT_MATCH_THRESHOLD = 0.45;

const CLOSING_RE = /^(?:谢谢[，,。!！\s]*(?:先这样|不用了|结束了)?|先这样|不用了|好的?|嗯+|收到|没问题|ok|yes|thanks[,.!\s]*(?:that's all|that is all)?|that's all)[。!！.\s]*$/iu;
const MEMORY_DENIAL_RE = /(?:不要|别|不必|无需).{0,8}(?:记住|记录|保存)|\b(?:do not|don't|never)\s+(?:remember|record|save)\b/iu;

function inferObservedStyle(text: string): SuggestionStyle {
  const cjk = isCjkDominant(text);
  if (text.length <= (cjk ? 14 : 30)) return 'terse';
  if (/[?？]$/.test(text) && text.length >= (cjk ? 22 : 48)) return 'conversational';
  return 'direct';
}

function parseRankedCandidates(candidatesJson: string | null): RankedSuggestionCandidate[] {
  if (!candidatesJson) return [];
  try {
    const parsed = JSON.parse(candidatesJson) as { ranked?: RankedSuggestionCandidate[] };
    return Array.isArray(parsed.ranked) ? parsed.ranked : [];
  } catch {
    return [];
  }
}

/**
 * Records a short-lived comparison sample between the previous ready suggestion
 * and the user's real next message, plus updates zero-LLM implicit match priors.
 */
export function recordSuggestionOutcomeFromFollowUp(input: {
  config: Config;
  conversationId: string;
  userText: string;
  now?: number;
}): StoredSuggestionOutcome | null {
  const now = input.now ?? Date.now();
  const trimmed = input.userText.trim();
  if (!trimmed || trimmed.length < 2 || CLOSING_RE.test(trimmed) || MEMORY_DENIAL_RE.test(trimmed)) {
    return null;
  }
  if (inferMemorySensitivity(trimmed) !== 'normal') return null;

  const access = resolveUserContextSessionAccess(input.config, input.conversationId);
  if (!access.userModel || input.config.userContext.userModel.writePolicy !== 'allow') {
    return null;
  }

  const latest = readLatestReadySuggestionForConversation(input.conversationId, now);
  if (!latest) return null;
  const phaseActive = latest.servedAt <= now && now < latest.expiresAt;
  const sinceEnd = latest.expiresAt > 0 ? now - latest.expiresAt : now - latest.updatedAt;
  if (!phaseActive && sinceEnd > FOLLOW_UP_WINDOW_MS) return null;

  const db = getSqliteDatabase();
  const alreadyRecorded = db.prepare(`SELECT 1 FROM next_turn_suggestion_outcomes
    WHERE conversation_id = ? AND suggestion_id = ? LIMIT 1`)
    .get(input.conversationId, latest.suggestionId);
  if (alreadyRecorded) return null;

  const feedbackRows = db.prepare(`SELECT event, edited FROM next_turn_suggestion_feedback
    WHERE conversation_id = ? AND suggestion_id = ?`)
    .all(input.conversationId, latest.suggestionId) as Array<{ event: string; edited: number }>;

  const submittedRow = feedbackRows.find(row => row.event === 'submitted');
  const dismissedRow = feedbackRows.find(row => row.event === 'dismissed');
  let feedbackState: SuggestionOutcomeFeedbackState;
  if (submittedRow) {
    feedbackState = submittedRow.edited ? 'submitted_edited' : 'submitted_exact';
  } else if (dismissedRow) {
    feedbackState = 'dismissed';
  } else {
    feedbackState = 'ignored_followed';
  }

  const ranked = parseRankedCandidates(latest.candidatesJson);
  const candidatesSummary = ranked.slice(0, 3).map(item => ({
    prompt: item.prompt,
    intent: item.intent,
    style: item.style,
    score: Math.round(item.score * 1000) / 1000,
  }));

  // Implicit match detection: if the user typed something close to a candidate (especially a runner-up),
  // credit that candidate's intent prior without needing an LLM call.
  if (feedbackState === 'ignored_followed' || feedbackState === 'dismissed') {
    let bestCandidate: RankedSuggestionCandidate | null = null;
    let bestOverlap = 0;
    for (const candidate of ranked) {
      const overlap = promptLexicalOverlap(candidate.prompt, trimmed);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestCandidate = candidate;
      }
    }
    if (bestCandidate && bestOverlap >= IMPLICIT_MATCH_THRESHOLD) {
      recordPriorSignal({
        agentId: latest.agentId,
        locale: latest.locale,
        dimension: 'intent',
        bucket: bestCandidate.intent,
        event: 'implicit_match',
        actualCharLen: trimmed.length,
        now,
      });
    }
  }

  recordActualFollowUpLength({
    agentId: latest.agentId,
    locale: latest.locale,
    style: inferObservedStyle(trimmed),
    actualCharLen: trimmed.length,
    now,
  });

  const outcomeId = randomUUID();
  const preview = trimmed.replace(/\s+/gu, ' ').slice(0, MAX_PREVIEW_CHARS);
  const actualNextHash = createHash('sha256').update(trimmed).digest('hex');
  const deleteAfter = now + OUTCOME_TTL_MS;
  const candidatesSummaryJson = candidatesSummary.length ? JSON.stringify(candidatesSummary) : null;

  runSqliteWriteTransaction((writeDb) => {
    writeDb.prepare(`INSERT INTO next_turn_suggestion_outcomes (
      outcome_id, conversation_id, agent_id, locale, suggestion_id, source_run_id,
      suggested_prompt, suggested_intent, suggested_style, candidates_summary_json,
      feedback_state, actual_next_preview, actual_next_char_len, actual_next_hash,
      created_at, delete_after, synthesized_at, phase_index, phase_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`).run(
      outcomeId,
      input.conversationId,
      latest.agentId,
      latest.locale,
      latest.suggestionId,
      latest.sourceRunId,
      latest.prompt,
      latest.intent,
      latest.style,
      candidatesSummaryJson,
      feedbackState,
      preview,
      trimmed.length,
      actualNextHash,
      now,
      deleteAfter,
      latest.phaseIndex,
      latest.phaseReason,
    );
  });

  log.debug({
    conversationId: input.conversationId,
    agentId: latest.agentId,
    suggestionId: latest.suggestionId,
    feedbackState,
    phaseIndex: latest.phaseIndex,
    phaseReason: latest.phaseReason,
    actualNextCharLen: trimmed.length,
  }, 'Recorded next turn suggestion outcome');

  return {
    outcomeId,
    conversationId: input.conversationId,
    agentId: latest.agentId,
    locale: latest.locale,
    suggestionId: latest.suggestionId,
    sourceRunId: latest.sourceRunId,
    suggestedPrompt: latest.prompt,
    suggestedIntent: latest.intent,
    suggestedStyle: latest.style,
    candidatesSummaryJson,
    feedbackState,
    actualNextPreview: preview,
    actualNextCharLen: trimmed.length,
    actualNextHash,
    createdAt: now,
    deleteAfter,
    synthesizedAt: null,
    phaseIndex: latest.phaseIndex,
    phaseReason: latest.phaseReason,
  };
}

type OutcomeRow = {
  outcome_id: string;
  conversation_id: string;
  agent_id: string;
  locale: 'zh' | 'en';
  suggestion_id: string;
  source_run_id: string;
  suggested_prompt: string;
  suggested_intent: SuggestionIntent;
  suggested_style: SuggestionStyle;
  candidates_summary_json: string | null;
  feedback_state: SuggestionOutcomeFeedbackState;
  actual_next_preview: string;
  actual_next_char_len: number;
  actual_next_hash: string;
  created_at: number;
  delete_after: number;
  synthesized_at: number | null;
  phase_index: number | null;
  phase_reason: string | null;
};

function fromRow(row: OutcomeRow): StoredSuggestionOutcome {
  return {
    outcomeId: row.outcome_id,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    locale: row.locale,
    suggestionId: row.suggestion_id,
    sourceRunId: row.source_run_id,
    suggestedPrompt: row.suggested_prompt,
    suggestedIntent: row.suggested_intent,
    suggestedStyle: row.suggested_style,
    candidatesSummaryJson: row.candidates_summary_json,
    feedbackState: row.feedback_state,
    actualNextPreview: row.actual_next_preview,
    actualNextCharLen: row.actual_next_char_len,
    actualNextHash: row.actual_next_hash,
    createdAt: row.created_at,
    deleteAfter: row.delete_after,
    synthesizedAt: row.synthesized_at,
    phaseIndex: row.phase_index,
    phaseReason: row.phase_reason,
  };
}

export function listPendingSuggestionOutcomes(agentId: string, limit = 30, now = Date.now()): StoredSuggestionOutcome[] {
  const rows = getSqliteDatabase().prepare(`SELECT * FROM next_turn_suggestion_outcomes
    WHERE agent_id = ? AND synthesized_at IS NULL AND delete_after > ?
    ORDER BY created_at DESC LIMIT ?`)
    .all(agentId, now, limit) as OutcomeRow[];
  return rows.map(fromRow);
}

export function listAgentsEligibleForTendencySynthesis(
  minOutcomes: number,
  minDistinctConversations: number,
  now = Date.now(),
): string[] {
  const rows = getSqliteDatabase().prepare(`SELECT agent_id
    FROM next_turn_suggestion_outcomes
    WHERE synthesized_at IS NULL AND delete_after > ?
    GROUP BY agent_id
    HAVING COUNT(*) >= ? AND COUNT(DISTINCT conversation_id) >= ?`)
    .all(now, minOutcomes, minDistinctConversations) as Array<{ agent_id: string }>;
  return rows.map(row => row.agent_id);
}

export function getLastSuggestionSynthesisAt(agentId: string): number | null {
  const row = getSqliteDatabase().prepare(`SELECT MAX(synthesized_at) AS last_at
    FROM next_turn_suggestion_outcomes WHERE agent_id = ? AND synthesized_at IS NOT NULL`)
    .get(agentId) as { last_at: number | null } | undefined;
  return row?.last_at ?? null;
}

export function markSuggestionOutcomesSynthesized(outcomeIds: string[], now = Date.now()): number {
  if (!outcomeIds.length) return 0;
  return runSqliteWriteTransaction((db) => {
    const stmt = db.prepare('UPDATE next_turn_suggestion_outcomes SET synthesized_at = ? WHERE outcome_id = ?');
    let updated = 0;
    for (const id of outcomeIds) {
      updated += Number(stmt.run(now, id).changes);
    }
    return updated;
  });
}

export function pruneExpiredSuggestionOutcomes(now = Date.now()): number {
  return Number(
    getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_outcomes WHERE delete_after <= ?').run(now).changes,
  );
}
