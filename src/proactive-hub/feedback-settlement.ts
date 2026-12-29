import { z } from 'zod';

import { getAssistant, resolveAssistantOwnerId } from '../assistant/repository.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { createFocusRule, listFocusRules } from './focus-rules.js';

export const PUSH_SETTLEMENTS_NAMESPACE = 'proactive.push-settlements';
export const SOURCE_NEGATIVE_SIGNALS_NAMESPACE = 'proactive.source-negative-signals';
export const LEARNED_PREFERENCES_NAMESPACE = 'proactive.learned-preferences';

export const SETTLEMENT_WINDOW_MS = 24 * 3_600_000;
export const AUTO_DISABLE_WINDOW_MS = 14 * 86_400_000;
export const AUTO_DISABLE_THRESHOLD = 3;
export const MIN_EVIDENCE_FLOOR = 3;

const AUTO_DISABLE_EXEMPT_SOURCES = new Set([
  'task_result',
  'temporal:pulse',
  'system:task',
]);

export type PushSettlementOutcome = 'click' | 'deep_chat' | 'negative' | 'ignore';

export interface PushSettlementRecord {
  itemId: string;
  source: string;
  eventType: string;
  outcome: PushSettlementOutcome;
  deliveredAt: number;
  settledAt: number;
}

export interface SourceNegativeHistory {
  sourceKey: string;
  signals: Array<{ refId: string; at: number }>;
  autoDisabledAt?: number;
}

export interface LearnedSourcePreference {
  sourceKey: string;
  helpfulYes: number;
  helpfulPartial: number;
  helpfulNo: number;
  accuracyYes: number;
  accuracyNo: number;
  timingGood: number;
  timingBad: number;
  status: 'observing' | 'established';
  recentNotes: string[];
  recordedRefIds?: string[];
  updatedAt: number;
}

export const StructuredProactiveFeedbackSchema = z.object({
  itemId: z.string().trim().min(1).max(200).optional(),
  outreachId: z.string().trim().min(1).max(200).optional(),
  source: z.string().trim().min(1).max(160).default('proactive:assistant'),
  eventType: z.string().trim().min(1).max(160).optional(),
  helpfulness: z.enum(['yes', 'partial', 'no']),
  accuracy: z.enum(['yes', 'no', 'unsure']).optional(),
  timing: z.enum(['good', 'bad']).optional(),
  note: z.string().trim().max(2_000).optional(),
}).strict();
export type StructuredProactiveFeedbackInput = z.infer<typeof StructuredProactiveFeedbackSchema>;

function normalizeSourceKey(source: string, eventType?: string): string {
  const s = source.trim().toLowerCase();
  const e = eventType?.trim().toLowerCase();
  return e ? `${s}::${e}` : s;
}

/**
 * Pure code-only 24h push settlement backscan (zero LLM tokens).
 * Classifies delivered proactive items into click / deep_chat / negative / ignore.
 * `ignore` is explicitly recorded as a weak signal and never triggers hard source disables.
 */
export function settleDeliveredProactivePushes(
  ownerId: string,
  now = Date.now(),
): PushSettlementRecord[] {
  const db = getSqliteDatabase();
  const settlementStore = new DurableState<PushSettlementRecord>(PUSH_SETTLEMENTS_NAMESPACE, ownerId);
  const cutoff = now - SETTLEMENT_WINDOW_MS;

  const rows = db.prepare(`
    SELECT id, state, provenance_json, conversation_entry_id, human_resolution_json, created_at, updated_at
    FROM proactive_items
    WHERE owner_id = ?
      AND state IN ('delivered', 'acted', 'muted')
      AND created_at <= ?
    ORDER BY created_at DESC
    LIMIT 60
  `).all(ownerId, cutoff) as Array<{
    id: string;
    state: string;
    provenance_json: string;
    conversation_entry_id: string | null;
    human_resolution_json: string | null;
    created_at: number;
    updated_at: number;
  }>;

  const personal = getAssistant(ownerId);
  const settled: PushSettlementRecord[] = [];

  for (const row of rows) {
    if (settlementStore.get(row.id)) continue;

    let source = 'unknown';
    let eventType = 'unknown';
    try {
      const prov = JSON.parse(row.provenance_json) as { source?: string; eventType?: string };
      source = prov.source ?? source;
      eventType = prov.eventType ?? eventType;
    } catch {
      // ignore malformed provenance
    }

    let outcome: PushSettlementOutcome = 'ignore';
    if (row.state === 'muted') {
      outcome = 'negative';
    } else if (row.state === 'acted') {
      outcome = 'click';
    } else if (row.conversation_entry_id && personal?.conversationId) {
      // Check whether the user followed up in the assistant conversation within 24h of the push.
      const followup = db.prepare(`
        SELECT 1 FROM transcript_entries te
        JOIN transcripts t ON t.transcript_id = te.transcript_id
        WHERE t.conversation_id = ?
          AND te.role = 'user'
          AND te.created_at > ?
          AND te.created_at <= ?
        LIMIT 1
      `).get(personal.conversationId, row.updated_at, row.updated_at + SETTLEMENT_WINDOW_MS);
      if (followup) {
        outcome = 'deep_chat';
      }
    }

    const record: PushSettlementRecord = {
      itemId: row.id,
      source,
      eventType,
      outcome,
      deliveredAt: row.created_at,
      settledAt: now,
    };
    settlementStore.set(row.id, record);
    settled.push(record);
  }

  // Also settle 24h+ dispatched chat_schedule_runs scoped to this owner (their assistant conversation,
  // plus non-assistant workspace conversations when settling the default local owner; never another owner's assistant).
  const isDefaultOwner = ownerId === resolveAssistantOwnerId();
  const ownedAssistantConvId = personal?.conversationId ?? '';
  const scheduleRuns = ownedAssistantConvId || isDefaultOwner
    ? (db.prepare(`
        SELECT run_id, schedule_id, conversation_id, triggered_at_ms
        FROM chat_schedule_runs
        WHERE status = 'succeeded'
          AND decision = 'dispatch'
          AND triggered_at_ms <= ?
          AND (
            conversation_id = ?
            OR (
              ? = 1
              AND conversation_id NOT IN (
                SELECT conversation_id
                FROM sessions
                WHERE json_extract(custom_data_json, '$.assistant') = 1
                  AND conversation_id <> ?
              )
            )
          )
        ORDER BY triggered_at_ms DESC
        LIMIT 40
      `).all(cutoff, ownedAssistantConvId, isDefaultOwner ? 1 : 0, ownedAssistantConvId) as Array<{
        run_id: string;
        schedule_id: string;
        conversation_id: string;
        triggered_at_ms: number;
      }>)
    : [];

  for (const run of scheduleRuns) {
    const key = `chat_schedule_run:${run.run_id}`;
    if (settlementStore.get(key)) continue;
    const followup = db.prepare(`
      SELECT 1 FROM transcript_entries te
      JOIN transcripts t ON t.transcript_id = te.transcript_id
      WHERE t.conversation_id = ?
        AND te.role = 'user'
        AND te.created_at > ?
        AND te.created_at <= ?
      LIMIT 1
    `).get(run.conversation_id, run.triggered_at_ms, run.triggered_at_ms + SETTLEMENT_WINDOW_MS);
    const record: PushSettlementRecord = {
      itemId: key,
      source: 'chat_schedule',
      eventType: run.schedule_id,
      outcome: followup ? 'deep_chat' : 'ignore',
      deliveredAt: run.triggered_at_ms,
      settledAt: now,
    };
    settlementStore.set(key, record);
    settled.push(record);
  }

  return settled;
}

/**
 * Deterministic 3-in-14d source auto-disable: when a fine-grained source accumulates
 * 3 distinct negative / reduce-frequency signals within 14 days, automatically create
 * a mute Focus Rule without calling an LLM. Excludes task_result / pulse digests.
 */
export function recordNegativeSourceSignal(
  ownerId: string,
  source: string,
  eventType: string | undefined,
  refId: string,
  now = Date.now(),
): { count: number; autoDisabled: boolean } {
  const normalizedSource = source.trim().toLowerCase();
  if (!normalizedSource || AUTO_DISABLE_EXEMPT_SOURCES.has(normalizedSource)) {
    return { count: 0, autoDisabled: false };
  }

  const sourceKey = normalizeSourceKey(normalizedSource, eventType);
  const store = new DurableState<SourceNegativeHistory>(SOURCE_NEGATIVE_SIGNALS_NAMESPACE, ownerId);
  const existing = store.get(sourceKey) ?? { sourceKey, signals: [] };

  const windowStart = now - AUTO_DISABLE_WINDOW_MS;
  const recentSignals = existing.signals.filter(s => s.at >= windowStart);
  if (!recentSignals.some(s => s.refId === refId)) {
    recentSignals.push({ refId, at: now });
  }

  let autoDisabled = false;
  if (recentSignals.length >= AUTO_DISABLE_THRESHOLD && !existing.autoDisabledAt) {
    const alreadyMuted = listFocusRules(ownerId, { enabledOnly: true, mode: 'mute' }).some(rule =>
      rule.sources.includes(normalizedSource) && rule.title.startsWith('Auto-muted:'),
    );
    if (!alreadyMuted) {
      try {
        createFocusRule(ownerId, {
          title: `Auto-muted: ${sourceKey.slice(0, 80)}`,
          instruction: `Automatically muted after ${recentSignals.length} negative signals within 14 days.`,
          mode: 'mute',
          scope: 'global',
          sources: [normalizedSource],
          enabled: true,
        }, now);
        autoDisabled = true;
      } catch {
        // Ignore if MAX_FOCUS_RULES reached
      }
    }
    existing.autoDisabledAt = now;
  }

  store.set(sourceKey, {
    ...existing,
    signals: recentSignals,
  });

  return { count: recentSignals.length, autoDisabled };
}

/**
 * Records structured 3-axis feedback (Helpfulness / Factual Accuracy / Timing)
 * and updates per-source learned preferences with an evidence floor of N = 3.
 * Intentionally omits `accuracy === 'unsure'` from preference statistics.
 */
export function recordStructuredProactiveFeedback(
  ownerId: string,
  rawInput: StructuredProactiveFeedbackInput,
  now = Date.now(),
): { preference: LearnedSourcePreference; autoDisabled: boolean } {
  const input = StructuredProactiveFeedbackSchema.parse(rawInput);
  const sourceKey = normalizeSourceKey(input.source, input.eventType);
  const store = new DurableState<LearnedSourcePreference>(LEARNED_PREFERENCES_NAMESPACE, ownerId);
  const current = store.get(sourceKey) ?? {
    sourceKey,
    helpfulYes: 0,
    helpfulPartial: 0,
    helpfulNo: 0,
    accuracyYes: 0,
    accuracyNo: 0,
    timingGood: 0,
    timingBad: 0,
    status: 'observing' as const,
    recentNotes: [],
    updatedAt: now,
  };

  const dedupeRefId = input.itemId ?? input.outreachId;
  const recordedRefIds = current.recordedRefIds ?? [];
  if (dedupeRefId && recordedRefIds.includes(dedupeRefId)) {
    return { preference: current, autoDisabled: false };
  }
  if (dedupeRefId) {
    current.recordedRefIds = [dedupeRefId, ...recordedRefIds].slice(0, 100);
  }

  if (input.helpfulness === 'yes') current.helpfulYes += 1;
  else if (input.helpfulness === 'partial') current.helpfulPartial += 1;
  else current.helpfulNo += 1;

  if (input.accuracy === 'yes') current.accuracyYes += 1;
  else if (input.accuracy === 'no') current.accuracyNo += 1;
  // `accuracy === 'unsure'` is intentionally omitted.

  if (input.timing === 'good') current.timingGood += 1;
  else if (input.timing === 'bad') current.timingBad += 1;

  if (input.note) {
    current.recentNotes = [input.note.slice(0, 240), ...current.recentNotes].slice(0, 5);
  }

  const totalSamples = current.helpfulYes + current.helpfulPartial + current.helpfulNo;
  current.status = totalSamples >= MIN_EVIDENCE_FLOOR ? 'established' : 'observing';
  current.updatedAt = now;
  store.set(sourceKey, current);

  let autoDisabled = false;
  if (input.helpfulness === 'no' || input.timing === 'bad') {
    const refId = input.itemId ?? input.outreachId ?? `fb:${now}`;
    const result = recordNegativeSourceSignal(ownerId, input.source, input.eventType, refId, now);
    autoDisabled = result.autoDisabled;
  }

  return { preference: current, autoDisabled };
}

/**
 * Computes negative rate for a source from settled pushes + structured feedback.
 */
export function getSourceNegativeRate(
  ownerId: string,
  source: string,
  eventType?: string,
): { negativeRate: number; sampleCount: number } {
  const normalizedSource = source.trim().toLowerCase();
  const sourceKey = normalizeSourceKey(normalizedSource, eventType);
  const prefStore = new DurableState<LearnedSourcePreference>(LEARNED_PREFERENCES_NAMESPACE, ownerId);
  const pref = prefStore.get(sourceKey) ?? prefStore.get(normalizedSource);

  const settlementStore = new DurableState<PushSettlementRecord>(PUSH_SETTLEMENTS_NAMESPACE, ownerId);
  let settledPositive = 0;
  let settledNegative = 0;
  for (const [, rec] of settlementStore.entries()) {
    if (rec.source.toLowerCase() !== normalizedSource) continue;
    if (eventType && rec.eventType.toLowerCase() !== eventType.toLowerCase()) continue;
    if (rec.outcome === 'click' || rec.outcome === 'deep_chat') settledPositive += 1;
    else if (rec.outcome === 'negative') settledNegative += 1;
  }

  const prefPositive = pref ? pref.helpfulYes + pref.helpfulPartial : 0;
  const prefNegative = pref ? pref.helpfulNo + pref.timingBad : 0;
  const sampleCount = settledPositive + settledNegative + prefPositive + prefNegative;
  if (sampleCount === 0) return { negativeRate: 0, sampleCount: 0 };
  return {
    negativeRate: Number(((settledNegative + prefNegative) / sampleCount).toFixed(4)),
    sampleCount,
  };
}

/**
 * Formats established per-source learned preferences for Decision/Scout prompts.
 * Sources still below MIN_EVIDENCE_FLOOR (`observing`) are withheld to prevent noisy drift.
 */
export function summarizeLearnedPreferencesForPrompt(
  ownerId: string,
  source?: string,
): string[] {
  const store = new DurableState<LearnedSourcePreference>(LEARNED_PREFERENCES_NAMESPACE, ownerId);
  const normalizedSource = source?.trim().toLowerCase();
  const lines: string[] = [];

  for (const [, pref] of store.entries()) {
    if (pref.status !== 'established') continue;
    if (normalizedSource && !pref.sourceKey.startsWith(normalizedSource)) continue;
    const total = pref.helpfulYes + pref.helpfulPartial + pref.helpfulNo;
    const helpfulRatio = total > 0 ? Math.round(((pref.helpfulYes + pref.helpfulPartial * 0.5) / total) * 100) : 0;
    const timingHint = pref.timingBad > pref.timingGood
      ? 'user frequently marks timing as disruptive (prefer digest/defer)'
      : 'timing generally well-received';
    const noteHint = pref.recentNotes[0] ? `; latest note: "${pref.recentNotes[0]}"` : '';
    lines.push(`[${pref.sourceKey}] helpfulness=${helpfulRatio}% (n=${total}), ${timingHint}${noteHint}`);
  }

  return lines.slice(0, 6);
}
