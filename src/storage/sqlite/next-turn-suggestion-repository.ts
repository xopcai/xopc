import type {
  NextTurnSuggestion,
  NextTurnSuggestionFeedback,
  NextTurnSuggestionResponse,
  SuggestionIntent,
  SuggestionKind,
  SuggestionStyle,
} from '@xopcai/gateway-contract';

import { recordPriorSignal } from '../../gateway/next-turn-suggestions/priors-repository.js';
import {
  findLatestServedPhase,
  findPhaseBySuggestionId,
  MAX_REPLAN_COUNT,
  parseCompiledSchedule,
  resolveScheduleAt,
  type CompiledSchedulePhase,
  type CompiledSuggestionSchedule,
} from '../../gateway/next-turn-suggestions/schedule.js';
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
  timezone?: string;
  scheduleJson?: string;
  replanCount?: number;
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
  servedAt: number;
  expiresAt: number;
  phaseIndex: number;
  phaseReason: string;
};

export type NextTurnSuggestionCacheLookup =
  | { kind: 'miss' }
  | { kind: 'resolved'; response: NextTurnSuggestionResponse }
  | {
      kind: 'replan_needed';
      replanCount: number;
      previousSchedule: CompiledSuggestionSchedule;
    };

function buildSuggestionFromPhase(
  base: NextTurnSuggestion,
  phase: CompiledSchedulePhase,
): NextTurnSuggestion {
  return {
    ...base,
    id: phase.suggestionId,
    prompt: phase.prompt,
    expiresAt: phase.endAt,
    intent: phase.intent,
    kind: phase.kind,
    phaseIndex: phase.phaseIndex,
    phaseReason: phase.phaseReason,
  };
}

export function readNextTurnSuggestionWithSchedule(
  conversationId: string,
  locale: string,
  snapshotKey: string,
  now = Date.now(),
): NextTurnSuggestionCacheLookup {
  const row = getSqliteDatabase().prepare(`SELECT state, payload_json, schedule_json, replan_count, expires_at
    FROM next_turn_suggestions
    WHERE conversation_id = ? AND locale = ? AND snapshot_key = ?`)
    .get(conversationId, locale, snapshotKey) as {
      state: 'ready' | 'none';
      payload_json: string | null;
      schedule_json: string | null;
      replan_count: number | null;
      expires_at: number;
    } | undefined;
  if (!row) return { kind: 'miss' };

  const schedule = parseCompiledSchedule(row.schedule_json);
  if (schedule) {
    if (schedule.phases.length === 0 || !row.payload_json) {
      return { kind: 'resolved', response: { status: 'none' } };
    }
    let base: NextTurnSuggestion;
    try {
      base = JSON.parse(row.payload_json) as NextTurnSuggestion;
    } catch {
      return { kind: 'miss' };
    }
    const resolution = resolveScheduleAt(schedule, now);
    if (resolution.kind === 'active') {
      return {
        kind: 'resolved',
        response: {
          status: 'ready',
          suggestion: buildSuggestionFromPhase(base, resolution.phase),
        },
      };
    }
    if (resolution.kind === 'gap') {
      return {
        kind: 'resolved',
        response: {
          status: 'none',
          nextRefreshAt: resolution.nextRefreshAt,
        },
      };
    }
    const replanCount = row.replan_count ?? 0;
    if (resolution.afterSchedule === 'replan' && replanCount < MAX_REPLAN_COUNT) {
      return {
        kind: 'replan_needed',
        replanCount,
        previousSchedule: schedule,
      };
    }
    return { kind: 'resolved', response: { status: 'none' } };
  }

  if (!row.payload_json || row.state === 'none') {
    return { kind: 'resolved', response: { status: 'none' } };
  }
  let suggestion: NextTurnSuggestion;
  try {
    suggestion = JSON.parse(row.payload_json) as NextTurnSuggestion;
  } catch {
    return { kind: 'miss' };
  }
  if (suggestion.expiresAt <= now) {
    return { kind: 'resolved', response: { status: 'none' } };
  }
  return { kind: 'resolved', response: { status: 'ready', suggestion } };
}

export function readNextTurnSuggestion(
  conversationId: string,
  locale: string,
  snapshotKey: string,
  now = Date.now(),
): NextTurnSuggestionResponse | undefined {
  const lookup = readNextTurnSuggestionWithSchedule(conversationId, locale, snapshotKey, now);
  return lookup.kind === 'resolved' ? lookup.response : undefined;
}

export function readLatestReadySuggestionForConversation(
  conversationId: string,
  now = Date.now(),
): StoredReadySuggestionRow | null {
  const row = getSqliteDatabase().prepare(`SELECT conversation_id, locale, suggestion_id, agent_id,
    json_extract(payload_json, '$.sourceRunId') AS source_run_id,
    json_extract(payload_json, '$.prompt') AS prompt,
    intent, style_tag, candidates_json, schedule_json, updated_at, expires_at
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
      schedule_json: string | null;
      updated_at: number;
      expires_at: number;
    } | undefined;
  if (!row || !row.prompt || !row.source_run_id) return null;

  const schedule = parseCompiledSchedule(row.schedule_json);
  if (schedule && schedule.phases.length > 0) {
    const served = findLatestServedPhase(schedule, now);
    if (!served) return null;
    return {
      conversationId: row.conversation_id,
      locale: row.locale,
      suggestionId: served.suggestionId,
      agentId: row.agent_id || 'main',
      sourceRunId: row.source_run_id,
      prompt: served.prompt,
      intent: served.intent,
      style: served.style,
      candidatesJson: served.phaseIndex === 0 ? row.candidates_json : null,
      updatedAt: row.updated_at,
      servedAt: served.startAt,
      expiresAt: served.endAt,
      phaseIndex: served.phaseIndex,
      phaseReason: served.phaseReason,
    };
  }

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
    servedAt: row.updated_at,
    expiresAt: row.expires_at,
    phaseIndex: 0,
    phaseReason: 'immediate',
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
     agent_id, intent, kind, style_tag, candidates_json, context_policy_revision, updated_at,
     timezone, schedule_json, replan_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, locale) DO UPDATE SET
    snapshot_key = excluded.snapshot_key, suggestion_id = excluded.suggestion_id, state = excluded.state,
    payload_json = excluded.payload_json, expires_at = excluded.expires_at,
    agent_id = excluded.agent_id, intent = excluded.intent, kind = excluded.kind,
    style_tag = excluded.style_tag, candidates_json = excluded.candidates_json,
    context_policy_revision = excluded.context_policy_revision, updated_at = excluded.updated_at,
    timezone = excluded.timezone, schedule_json = excluded.schedule_json, replan_count = excluded.replan_count`)
    .run(
      conversationId, locale, snapshotKey, id,
      suggestion ? 'ready' : 'none', suggestion ? JSON.stringify(suggestion) : null, expiresAt,
      agentId, meta?.intent ?? suggestion?.intent ?? null, meta?.kind ?? suggestion?.kind ?? null,
      meta?.style ?? null, meta?.candidatesJson ?? null, meta?.contextPolicyRevision ?? null, now,
      meta?.timezone ?? null, meta?.scheduleJson ?? null, meta?.replanCount ?? 0,
    );
  getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_feedback WHERE created_at < ?').run(now - 30 * 86_400_000);
  getSqliteDatabase().prepare('DELETE FROM next_turn_suggestion_outcomes WHERE delete_after <= ?').run(now);
}

type FeedbackTarget = {
  sourceRunId: string | null;
  agentId: string;
  locale: 'zh' | 'en';
  intent: SuggestionIntent | null;
  styleTag: SuggestionStyle | null;
  phaseIndex: number | null;
  phaseReason: string | null;
};

function resolveFeedbackTarget(conversationId: string, feedback: NextTurnSuggestionFeedback): FeedbackTarget | null {
  const db = getSqliteDatabase();
  const readyRows = db.prepare(`SELECT
      suggestion_id,
      json_extract(payload_json, '$.sourceRunId') AS sourceRunId,
      agent_id AS agentId,
      locale AS locale,
      intent AS intent,
      style_tag AS styleTag,
      schedule_json AS scheduleJson
    FROM next_turn_suggestions WHERE conversation_id = ? AND state = 'ready'`)
    .all(conversationId) as Array<{
      suggestion_id: string;
      sourceRunId: string | null;
      agentId: string | null;
      locale: 'zh' | 'en' | null;
      intent: SuggestionIntent | null;
      styleTag: SuggestionStyle | null;
      scheduleJson: string | null;
    }>;

  for (const row of readyRows) {
    const schedule = parseCompiledSchedule(row.scheduleJson);
    if (schedule) {
      const phase = findPhaseBySuggestionId(schedule, feedback.suggestionId);
      if (phase) {
        return {
          sourceRunId: row.sourceRunId,
          agentId: row.agentId || 'main',
          locale: row.locale === 'en' ? 'en' : 'zh',
          intent: phase.intent,
          styleTag: phase.style,
          phaseIndex: phase.phaseIndex,
          phaseReason: phase.phaseReason,
        };
      }
    }
    if (row.suggestion_id === feedback.suggestionId) {
      return {
        sourceRunId: row.sourceRunId,
        agentId: row.agentId || 'main',
        locale: row.locale === 'en' ? 'en' : 'zh',
        intent: row.intent,
        styleTag: row.styleTag,
        phaseIndex: 0,
        phaseReason: 'immediate',
      };
    }
  }

  const accepted = db.prepare(`SELECT agent_id AS agentId, locale, intent, style_tag AS styleTag,
      phase_index AS phaseIndex, phase_reason AS phaseReason
    FROM next_turn_suggestion_feedback
    WHERE conversation_id = ? AND suggestion_id = ? AND impression_id = ? AND event = 'accepted' LIMIT 1`)
    .get(conversationId, feedback.suggestionId, feedback.impressionId) as {
      agentId: string | null;
      locale: 'zh' | 'en' | null;
      intent: SuggestionIntent | null;
      styleTag: SuggestionStyle | null;
      phaseIndex: number | null;
      phaseReason: string | null;
    } | undefined;
  if (!accepted) return null;
  return {
    sourceRunId: null,
    agentId: accepted.agentId || 'main',
    locale: accepted.locale === 'en' ? 'en' : 'zh',
    intent: accepted.intent,
    styleTag: accepted.styleTag,
    phaseIndex: accepted.phaseIndex ?? null,
    phaseReason: accepted.phaseReason ?? null,
  };
}

export function recordNextTurnSuggestionFeedback(conversationId: string, feedback: NextTurnSuggestionFeedback): boolean {
  const target = resolveFeedbackTarget(conversationId, feedback);
  if (!target) return false;

  const db = getSqliteDatabase();
  const now = Date.now();
  const { agentId, locale, intent, styleTag, phaseIndex, phaseReason } = target;

  const result = db.prepare(`INSERT OR IGNORE INTO next_turn_suggestion_feedback
    (conversation_id, suggestion_id, impression_id, event, edited, created_at, agent_id, locale, intent, style_tag, phase_index, phase_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(conversationId, feedback.suggestionId, feedback.impressionId, feedback.event,
      feedback.edited ? 1 : 0, now, agentId, locale, intent ?? null, styleTag ?? null,
      phaseIndex ?? null, phaseReason ?? null);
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
      sourceRunId: target.sourceRunId,
      suggestionId: feedback.suggestionId,
      impressionId: feedback.impressionId,
      intent,
      styleTag,
      phaseIndex,
      phaseReason,
      outcome: feedback.event,
      edited: feedback.edited,
    }, 'Next turn suggestion ' + feedback.event);
  }
  return true;
}
