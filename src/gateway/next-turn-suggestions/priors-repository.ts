import type { SuggestionIntent, SuggestionStyle } from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';

export type PriorDimension = 'intent' | 'style';
export type PriorEvent = 'shown' | 'accepted' | 'submitted' | 'dismissed' | 'implicit_match';

export type DecayedPriorRow = {
  agentId: string;
  locale: 'zh' | 'en';
  dimension: PriorDimension;
  bucket: string;
  shown: number;
  accepted: number;
  submitted: number;
  edited: number;
  dismissed: number;
  implicitMatch: number;
  avgActualCharLen: number;
  actualLenWeight: number;
  updatedAt: number;
};

export type AgentSuggestionPriors = {
  intents: Map<SuggestionIntent, DecayedPriorRow>;
  styles: Map<SuggestionStyle, DecayedPriorRow>;
  avgActualCharLen: number | null;
  actualLenWeight: number;
  versionBucket: string;
};

const HALF_LIFE_MS = 14 * 86_400_000;
const MIN_DECAY_FACTOR = 1e-6;

export function decayFactor(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
  return Math.max(MIN_DECAY_FACTOR, Math.pow(0.5, elapsedMs / HALF_LIFE_MS));
}

type RawPriorRow = {
  agent_id: string;
  locale: 'zh' | 'en';
  dimension: PriorDimension;
  bucket: string;
  decayed_shown: number;
  decayed_accepted: number;
  decayed_submitted: number;
  decayed_edited: number;
  decayed_dismissed: number;
  decayed_implicit_match: number;
  avg_actual_char_len: number;
  actual_len_weight: number;
  updated_at: number;
};

function decayedRow(row: RawPriorRow, now: number): DecayedPriorRow {
  const factor = decayFactor(now - row.updated_at);
  return {
    agentId: row.agent_id,
    locale: row.locale,
    dimension: row.dimension,
    bucket: row.bucket,
    shown: row.decayed_shown * factor,
    accepted: row.decayed_accepted * factor,
    submitted: row.decayed_submitted * factor,
    edited: row.decayed_edited * factor,
    dismissed: row.decayed_dismissed * factor,
    implicitMatch: row.decayed_implicit_match * factor,
    avgActualCharLen: row.avg_actual_char_len,
    actualLenWeight: row.actual_len_weight * factor,
    updatedAt: row.updated_at,
  };
}

export function recordPriorSignal(input: {
  agentId: string;
  locale: 'zh' | 'en';
  dimension: PriorDimension;
  bucket: string;
  event: PriorEvent;
  edited?: boolean;
  actualCharLen?: number;
  now?: number;
}): void {
  const now = input.now ?? Date.now();
  runSqliteWriteTransaction((db) => {
    const existing = db.prepare(`SELECT * FROM next_turn_intent_priors
      WHERE agent_id = ? AND locale = ? AND dimension = ? AND bucket = ?`)
      .get(input.agentId, input.locale, input.dimension, input.bucket) as RawPriorRow | undefined;
    const factor = existing ? decayFactor(now - existing.updated_at) : 1;
    let shown = (existing?.decayed_shown ?? 0) * factor;
    let accepted = (existing?.decayed_accepted ?? 0) * factor;
    let submitted = (existing?.decayed_submitted ?? 0) * factor;
    let edited = (existing?.decayed_edited ?? 0) * factor;
    let dismissed = (existing?.decayed_dismissed ?? 0) * factor;
    let implicitMatch = (existing?.decayed_implicit_match ?? 0) * factor;
    let avgLen = existing?.avg_actual_char_len ?? 0;
    let lenWeight = (existing?.actual_len_weight ?? 0) * factor;

    switch (input.event) {
      case 'shown': shown += 1; break;
      case 'accepted': accepted += 1; break;
      case 'submitted':
        submitted += 1;
        if (input.edited) edited += 1;
        break;
      case 'dismissed': dismissed += 1; break;
      case 'implicit_match': implicitMatch += 1; break;
    }

    if (typeof input.actualCharLen === 'number' && Number.isFinite(input.actualCharLen) && input.actualCharLen > 0) {
      const clamped = Math.min(400, input.actualCharLen);
      avgLen = (avgLen * lenWeight + clamped) / (lenWeight + 1);
      lenWeight += 1;
    }

    db.prepare(`INSERT INTO next_turn_intent_priors (
      agent_id, locale, dimension, bucket,
      decayed_shown, decayed_accepted, decayed_submitted, decayed_edited,
      decayed_dismissed, decayed_implicit_match, avg_actual_char_len, actual_len_weight, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent_id, locale, dimension, bucket) DO UPDATE SET
      decayed_shown = excluded.decayed_shown,
      decayed_accepted = excluded.decayed_accepted,
      decayed_submitted = excluded.decayed_submitted,
      decayed_edited = excluded.decayed_edited,
      decayed_dismissed = excluded.decayed_dismissed,
      decayed_implicit_match = excluded.decayed_implicit_match,
      avg_actual_char_len = excluded.avg_actual_char_len,
      actual_len_weight = excluded.actual_len_weight,
      updated_at = excluded.updated_at`).run(
      input.agentId, input.locale, input.dimension, input.bucket,
      shown, accepted, submitted, edited, dismissed, implicitMatch, avgLen, lenWeight, now,
    );
  });
}

export function recordActualFollowUpLength(input: {
  agentId: string;
  locale: 'zh' | 'en';
  style: SuggestionStyle;
  actualCharLen: number;
  now?: number;
}): void {
  if (!Number.isFinite(input.actualCharLen) || input.actualCharLen <= 0) return;
  const now = input.now ?? Date.now();
  const clamped = Math.min(400, input.actualCharLen);
  runSqliteWriteTransaction((db) => {
    const existing = db.prepare(`SELECT * FROM next_turn_intent_priors
      WHERE agent_id = ? AND locale = ? AND dimension = 'style' AND bucket = ?`)
      .get(input.agentId, input.locale, input.style) as RawPriorRow | undefined;
    const factor = existing ? decayFactor(now - existing.updated_at) : 1;
    const prevWeight = (existing?.actual_len_weight ?? 0) * factor;
    const prevAvg = existing?.avg_actual_char_len ?? 0;
    const nextAvg = (prevAvg * prevWeight + clamped) / (prevWeight + 1);
    const nextWeight = prevWeight + 1;
    db.prepare(`INSERT INTO next_turn_intent_priors (
      agent_id, locale, dimension, bucket,
      decayed_shown, decayed_accepted, decayed_submitted, decayed_edited,
      decayed_dismissed, decayed_implicit_match, avg_actual_char_len, actual_len_weight, updated_at
    ) VALUES (?, ?, 'style', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent_id, locale, dimension, bucket) DO UPDATE SET
      decayed_shown = excluded.decayed_shown,
      decayed_accepted = excluded.decayed_accepted,
      decayed_submitted = excluded.decayed_submitted,
      decayed_edited = excluded.decayed_edited,
      decayed_dismissed = excluded.decayed_dismissed,
      decayed_implicit_match = excluded.decayed_implicit_match,
      avg_actual_char_len = excluded.avg_actual_char_len,
      actual_len_weight = excluded.actual_len_weight,
      updated_at = excluded.updated_at`).run(
      input.agentId,
      input.locale,
      input.style,
      (existing?.decayed_shown ?? 0) * factor,
      (existing?.decayed_accepted ?? 0) * factor,
      (existing?.decayed_submitted ?? 0) * factor,
      (existing?.decayed_edited ?? 0) * factor,
      (existing?.decayed_dismissed ?? 0) * factor,
      (existing?.decayed_implicit_match ?? 0) * factor,
      nextAvg,
      nextWeight,
      now,
    );
  });
}

export function readAgentSuggestionPriors(agentId: string, locale: 'zh' | 'en', now = Date.now()): AgentSuggestionPriors {
  const rows = getSqliteDatabase().prepare(`SELECT * FROM next_turn_intent_priors
    WHERE agent_id = ? AND locale = ?`).all(agentId, locale) as RawPriorRow[];
  const intents = new Map<SuggestionIntent, DecayedPriorRow>();
  const styles = new Map<SuggestionStyle, DecayedPriorRow>();
  let totalLenWeighted = 0;
  let totalLenWeight = 0;
  let totalSignalCount = 0;

  for (const raw of rows) {
    const row = decayedRow(raw, now);
    if (row.dimension === 'intent') intents.set(row.bucket as SuggestionIntent, row);
    else if (row.dimension === 'style') styles.set(row.bucket as SuggestionStyle, row);
    if (row.actualLenWeight > 0 && row.avgActualCharLen > 0) {
      totalLenWeighted += row.avgActualCharLen * row.actualLenWeight;
      totalLenWeight += row.actualLenWeight;
    }
    totalSignalCount += row.submitted + row.dismissed + row.implicitMatch;
  }

  // Coarse bucket prevents cache churn on every single impression while refreshing as preferences shift.
  const versionBucket = `p${Math.floor(totalSignalCount / 3)}`;
  return {
    intents,
    styles,
    avgActualCharLen: totalLenWeight >= 3 ? totalLenWeighted / totalLenWeight : null,
    actualLenWeight: totalLenWeight,
    versionBucket,
  };
}

export function summarizeAgentPriorsForPrompt(agentId: string, locale: 'zh' | 'en', now = Date.now()): {
  intentStats: Array<{ intent: string; submitted: number; edited: number; dismissed: number; implicitMatch: number; shown: number }>;
  styleStats: Array<{ style: string; submitted: number; edited: number; dismissed: number; shown: number }>;
  avgActualCharLen: number | null;
} {
  const priors = readAgentSuggestionPriors(agentId, locale, now);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    intentStats: [...priors.intents.values()]
      .sort((a, b) => (b.submitted + b.implicitMatch) - (a.submitted + a.implicitMatch))
      .map((row) => ({
        intent: row.bucket,
        submitted: round(row.submitted),
        edited: round(row.edited),
        dismissed: round(row.dismissed),
        implicitMatch: round(row.implicitMatch),
        shown: round(row.shown),
      })),
    styleStats: [...priors.styles.values()]
      .sort((a, b) => b.submitted - a.submitted)
      .map((row) => ({
        style: row.bucket,
        submitted: round(row.submitted),
        edited: round(row.edited),
        dismissed: round(row.dismissed),
        shown: round(row.shown),
      })),
    avgActualCharLen: priors.avgActualCharLen ? Math.round(priors.avgActualCharLen) : null,
  };
}
