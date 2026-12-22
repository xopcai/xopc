import { createHash } from 'node:crypto';

import {
  parseTurnOutcome,
  PROACTIVE_MESSAGE_TYPE,
  TASK_RESULT_DELIVERY_TYPE,
  type SuggestionIntent,
} from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { mediaGenerationPhase } from '../../media/generation-changes.js';
import { retrievalLexicalSimilarity } from '../../utils/text-features.js';
import { getSessionMetadata, getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import { getActiveClarification } from '../../storage/sqlite/clarification-wait-repository.js';
import { readRecentSessionSuggestions } from '../../storage/sqlite/next-turn-suggestion-repository.js';
import { buildSessionContextForLlm, buildSessionDisplayMessages, isTranscriptCustomMessageEntry, type TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { inferInteractionState, type RelationshipRepairStatus, type SupportNeed } from '../../user-context/interaction-state.js';
import { canUseAssertion, getAssertionSlot, listUserAssertions } from '../../user-model/index.js';
import { getVideoDraft } from '../../video-generation/drafts.js';
import { resolveTimeZone, type PreviousPhaseSummary } from './schedule.js';

type MediaJob = { id: string; state: Parameters<typeof mediaGenerationPhase>[0] };
type SuggestionMedia = {
  id: string;
  kind: 'music' | 'video' | 'image';
  phase: ReturnType<typeof mediaGenerationPhase> | 'draft';
  title?: string;
  version?: number;
  draftRevision?: number;
  errorCode?: string;
};

export type SuggestionTendencyHint = {
  assertionId: string;
  predicate: string;
  statement: string;
  authority: 'user_explicit' | 'user_observed' | 'system_inferred';
  confidence: number;
};

export type RecentShownPrompt = {
  prompt: string;
  intent?: SuggestionIntent;
  accepted: boolean;
};

export type SuggestionTurnOutcome = {
  status: 'succeeded' | 'partial' | 'failed';
  changedFileCount?: number;
  passedCheckCount?: number;
  failedChecks?: string[];
};

export type SuggestionSnapshot = {
  conversationId: string;
  transcriptId: string;
  sourceRunId: string;
  inputRevision: number;
  transcriptCursor: number;
  agentId: string;
  timezone: string;
  lastTurnAtMs: number;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  latestTurnOutcome?: SuggestionTurnOutcome;
  media: SuggestionMedia[];
  interactionState: {
    supportNeed: SupportNeed;
    repairStatus: RelationshipRepairStatus;
    confidence: number;
  };
  userTendencies: SuggestionTendencyHint[];
  recentShownPrompts: RecentShownPrompt[];
  contextPolicyRevision: string;
  replanEpoch?: number;
  previousPhases?: PreviousPhaseSummary[];
};

const TENDENCY_KINDS = new Set(['preference', 'value', 'routine', 'derived_insight']);
const MAX_TENDENCY_HINTS = 5;
const MAX_TENDENCY_TOTAL_CHARS = 600;
const MAX_SINGLE_TENDENCY_CHARS = 120;

function readLatestTurnOutcome(
  transcriptId: string,
  afterSeq: number,
  sourceRunId: string,
): SuggestionTurnOutcome | undefined {
  const db = getSqliteDatabase();
  const rows = db.prepare(`SELECT payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND (role IS NULL OR role = 'custom')
      AND json_extract(payload_json, '$.customType') = 'turn_outcome'
    ORDER BY seq DESC LIMIT 4`).all(transcriptId, afterSeq) as Array<{ payload_json: string }>;
  if (!rows.length) return undefined;

  let matched: ReturnType<typeof parseTurnOutcome> = null;
  for (const row of rows) {
    try {
      const parsedRow = JSON.parse(row.payload_json) as { data?: unknown };
      const outcome = parseTurnOutcome(parsedRow.data);
      if (!outcome) continue;
      if (outcome.runId === sourceRunId) {
        matched = outcome;
        break;
      }
      if (!matched) matched = outcome;
    } catch {
      continue;
    }
  }
  if (!matched) return undefined;

  const changedFileCount = matched.changeSet?.files.length ?? 0;
  const passedCheckCount = matched.evidence.filter(e => e.status === 'passed').length;
  const failedChecks = matched.evidence
    .filter(e => e.status === 'failed')
    .map(e => e.label.replace(/[\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 3);

  if (matched.status === 'succeeded' && changedFileCount === 0 && passedCheckCount === 0 && failedChecks.length === 0) {
    return undefined;
  }

  return {
    status: matched.status,
    ...(changedFileCount > 0 ? { changedFileCount } : {}),
    ...(passedCheckCount > 0 ? { passedCheckCount } : {}),
    ...(failedChecks.length > 0 ? { failedChecks } : {}),
  };
}

function readAuthorizedUserTendencies(
  config: Config | undefined,
  conversationId: string,
  agentId: string,
  queryText: string,
): { enabled: boolean; hints: SuggestionTendencyHint[] } {
  if (!config) return { enabled: false, hints: [] };
  const access = resolveUserContextSessionAccess(config, conversationId);
  if (!access.userModel) return { enabled: false, hints: [] };

  const now = Date.now();
  const assertions = listUserAssertions({ statuses: ['active', 'candidate'], limit: 200 });
  const scored: Array<{ hint: SuggestionTendencyHint; rank: number }> = [];

  for (const item of assertions) {
    if (!TENDENCY_KINDS.has(item.kind)) continue;
    if (item.authority === 'external_untrusted') continue;
    if (!canUseAssertion(item, now, { use: 'recommend', agentId })) continue;
    const slot = getAssertionSlot(item.slotId);
    if (!slot) continue;
    const scopeOk = slot.scope.type === 'global'
      || (slot.scope.type === 'agent' && slot.scope.id === agentId)
      || (slot.scope.type === 'session' && slot.scope.id === conversationId);
    if (!scopeOk) continue;

    const isNextTurnPredicate = slot.predicate.startsWith('preference.next_turn.');
    const lexical = queryText ? retrievalLexicalSimilarity(queryText, item.statement) : 0;
    if (!isNextTurnPredicate && item.authority !== 'user_explicit' && lexical < 0.08 && item.confidence < 0.8) {
      continue;
    }
    const statement = item.statement.trim().slice(0, MAX_SINGLE_TENDENCY_CHARS);
    if (!statement) continue;
    const rank = (isNextTurnPredicate ? 2.0 : 0)
      + (slot.scope.type === 'agent' ? 0.35 : 0)
      + (item.authority === 'user_explicit' ? 0.5 : 0.15)
      + item.confidence * 0.4
      + lexical * 0.6;
    scored.push({
      hint: {
        assertionId: item.id,
        predicate: slot.predicate,
        statement,
        authority: item.authority,
        confidence: Math.round(item.confidence * 100) / 100,
      },
      rank,
    });
  }

  scored.sort((a, b) => b.rank - a.rank || a.hint.assertionId.localeCompare(b.hint.assertionId));
  const hints: SuggestionTendencyHint[] = [];
  let charCount = 0;
  for (const entry of scored) {
    if (hints.length >= MAX_TENDENCY_HINTS) break;
    if (charCount + entry.hint.statement.length > MAX_TENDENCY_TOTAL_CHARS) continue;
    hints.push(entry.hint);
    charCount += entry.hint.statement.length;
  }
  return { enabled: true, hints };
}

function readSuggestionMedia(conversationId: string, transcriptId: string): SuggestionMedia[] {
  const db = getSqliteDatabase();
  const music = db.prepare(`SELECT id, state, title, version_number, error_code FROM music_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as Array<MediaJob & { title: string; version_number: number; error_code: string | null }>;
  const images = db.prepare(`SELECT id, state, title, version_number, error_code FROM image_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as Array<MediaJob & { title: string; version_number: number; error_code: string | null }>;
  const videos = db.prepare(`SELECT id, state FROM video_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as MediaJob[];
  const media: SuggestionMedia[] = [
    ...music.map((job): SuggestionMedia => ({
      id: job.id,
      kind: 'music',
      phase: mediaGenerationPhase(job.state),
      title: job.title,
      version: job.version_number,
      ...(job.error_code && mediaGenerationPhase(job.state) === 'failed' ? { errorCode: job.error_code } : {}),
    })),
    ...images.map((job): SuggestionMedia => ({
      id: job.id,
      kind: 'image',
      phase: mediaGenerationPhase(job.state),
      title: job.title,
      version: job.version_number,
      ...(job.error_code && mediaGenerationPhase(job.state) === 'failed' ? { errorCode: job.error_code } : {}),
    })),
    ...videos.map((job): SuggestionMedia => ({ id: job.id, kind: 'video', phase: mediaGenerationPhase(job.state) })),
  ];
  const draft = getVideoDraft(conversationId, transcriptId);
  if (draft && !db.prepare('SELECT 1 FROM video_generation_jobs WHERE conversation_id = ? AND id = ?').get(conversationId, draft.id)) {
    media.push({ id: draft.id, kind: 'video', phase: 'draft', draftRevision: draft.revision });
  }
  return media;
}

/** Reads this conversation plus strictly authorized recommend-use tendencies; tool outputs never enter. */
export function readSuggestionSnapshot(
  conversationId: string,
  onSkip?: (reason: string) => void,
  config?: Config,
  timeZone?: string,
): SuggestionSnapshot | null {
  const skip = (reason: string) => { onSkip?.(reason); return null; };
  const metadata = getSessionMetadata(conversationId);
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!metadata || !transcriptId || metadata.sessionType !== 'chat') return skip('not_chat');
  const db = getSqliteDatabase();
  if (getActiveConnectionWait(conversationId) || getActiveClarification(conversationId)) return skip('waiting');
  const state = getSessionInputState(conversationId);
  if (state.activeRunId || state.inputs.some(input => ['queued', 'running', 'injecting'].includes(input.status))
    || (state.preparation && state.preparation.state !== 'ready')) return skip('busy');
  if (db.prepare(`SELECT 1 FROM session_inputs WHERE conversation_id = ? AND status IN ('queued','running','injecting') LIMIT 1`).get(conversationId)) return skip('queued');
  const last = db.prepare(`SELECT run_id, status, expected_transcript_id, origin_json, updated_at_ms FROM session_inputs
    WHERE conversation_id = ? AND run_id IS NOT NULL ORDER BY updated_at_ms DESC, rowid DESC LIMIT 1`)
    .get(conversationId) as { run_id: string; status: string; expected_transcript_id: string | null; origin_json: string; updated_at_ms: number } | undefined;
  if (!last || last.status !== 'completed' || (last.expected_transcript_id && last.expected_transcript_id !== transcriptId)) return skip('not_completed');
  const origin = JSON.parse(last.origin_json) as { type: string; channel?: string };
  if (origin.type !== 'endpoint' && !(origin.type === 'channel' && origin.channel === 'webchat')) return skip('origin');
  // Anchor each pair on a user row. A tool loop can produce arbitrarily many assistant rows.
  const users = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user' ORDER BY seq DESC LIMIT 3`)
    .all(transcriptId) as Array<{ seq: number; payload_json: string }>;
  if (!users.length) return skip('missing_user');
  const reply = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND seq < ? AND entry_kind = 'message' AND (
      (role = 'assistant' AND coalesce(json_extract(payload_json, '$.stopReason'), '') NOT IN ('toolUse','aborted','error')
        AND ((json_type(payload_json, '$.content') = 'text' AND trim(json_extract(payload_json, '$.content')) <> '')
          OR (json_type(payload_json, '$.content') = 'array' AND EXISTS (
            SELECT 1 FROM json_each(payload_json, '$.content') WHERE type = 'object' AND json_extract(value, '$.type') = 'text'
            AND trim(json_extract(value, '$.text')) <> '')
          AND NOT EXISTS (SELECT 1 FROM json_each(payload_json, '$.content')
            WHERE type = 'object' AND json_extract(value, '$.type') = 'toolCall'))))
      OR (role IS NULL OR role = 'custom') AND json_extract(payload_json, '$.customType') IN (?, ?)
    ) ORDER BY seq DESC LIMIT 1`);
  let transcriptCursor = 0;
  const messages: SuggestionSnapshot['messages'] = [];
  for (const [index, user] of users.entries()) {
    const answer = reply.get(transcriptId, user.seq, users[index - 1]?.seq ?? Number.MAX_SAFE_INTEGER,
      TASK_RESULT_DELIVERY_TYPE, PROACTIVE_MESSAGE_TYPE) as { seq: number; payload_json: string } | undefined;
    if (!answer) {
      if (index === 0) return skip('missing_reply');
      continue;
    }
    const rows = [user, answer].flatMap<TranscriptStoredRow>(row => {
      const stored = JSON.parse(row.payload_json) as TranscriptStoredRow;
      return isTranscriptCustomMessageEntry(stored) ? buildSessionDisplayMessages([stored]) : [stored];
    });
    const pair = buildSessionContextForLlm(rows).flatMap<SuggestionSnapshot['messages'][number]>(message => {
      if (message.role !== 'user' && message.role !== 'assistant') return [];
      const text = (typeof message.content === 'string' ? message.content : message.content
        .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).trim();
      if (!text) return [];
      if (index === 0 && message.role === 'assistant') {
        // Preserve more of the tail on the latest reply so next-step recommendations and open questions stay intact.
        return [{ role: message.role, text: text.length > 1600 ? text.slice(0, 500) + '…' + text.slice(-1099) : text }];
      }
      // Preserve final conclusions and questions at the end of long replies.
      return [{ role: message.role, text: text.length > 1600 ? text.slice(0, 800) + '…' + text.slice(-799) : text }];
    });
    if (pair.length !== 2 || pair[0].role !== 'user' || pair[1].role !== 'assistant') {
      if (index === 0) return skip('missing_text');
      continue;
    }
    if (index > 0 && JSON.stringify([...pair, ...messages]).length > 6000) break;
    messages.unshift(...pair);
    if (index === 0) transcriptCursor = answer.seq;
  }

  const latestTurnOutcome = readLatestTurnOutcome(transcriptId, users[0]!.seq, last.run_id);

  const latestUserText = messages.findLast(message => message.role === 'user')?.text ?? '';
  const inferred = inferInteractionState(latestUserText);
  const interactionState = {
    supportNeed: inferred.supportNeed,
    repairStatus: inferred.repairStatus,
    confidence: inferred.confidence,
  };
  const { enabled: userModelEnabled, hints: userTendencies } = readAuthorizedUserTendencies(
    config,
    conversationId,
    metadata.agentId,
    messages.slice(-2).map(m => m.text).join(' '),
  );
  const recentShownPrompts = readRecentSessionSuggestions(conversationId, last.run_id, 2);
  const contextPolicyRevision = createHash('sha256').update(JSON.stringify({
    userModelEnabled,
    tendencies: userTendencies.map(t => `${t.assertionId}:${t.statement}:${t.confidence}`),
  })).digest('hex').slice(0, 16);

  return {
    conversationId,
    transcriptId,
    sourceRunId: last.run_id,
    inputRevision: state.revision,
    transcriptCursor,
    agentId: metadata.agentId,
    timezone: resolveTimeZone(timeZone),
    lastTurnAtMs: Number.isFinite(last.updated_at_ms) && last.updated_at_ms > 0 ? last.updated_at_ms : Date.now(),
    messages,
    ...(latestTurnOutcome ? { latestTurnOutcome } : {}),
    media: readSuggestionMedia(conversationId, transcriptId),
    interactionState,
    userTendencies,
    recentShownPrompts,
    contextPolicyRevision,
  };
}

export function suggestionSnapshotKey(snapshot: SuggestionSnapshot, locale: string, modelRef: string | undefined): string {
  const { replanEpoch: _replanEpoch, previousPhases: _previousPhases, ...base } = snapshot;
  return createHash('sha256').update(JSON.stringify({ ...base, locale, modelRef, version: 8 })).digest('hex');
}
