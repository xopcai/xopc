import crypto from 'node:crypto';

import { isAutoReplaySafeTool, PURE_READ_ONLY_TOOLS } from '../../agent/orchestration/tool-side-effect.js';
import { findUnconfirmedToolEffect, type UnconfirmedToolEffect } from '../../agent/orchestration/turn-recovery.js';
import {
  getLatestRunStreamCheckpointForConversation,
  getRestartSentinel,
  getSessionInputById,
  getSqliteDatabase,
  insertSessionInput,
  listInterruptedResearchCheckpoints,
  listPendingRestartSentinels,
  listUnresolvedToolJournalEntries,
  loadTranscriptRowsForSession,
  releaseInterruptedResearchCheckpointLease,
  resolveUnresolvedToolJournalEntries,
  runSqliteWriteTransaction,
  updateRestartSentinelStatus,
  type RestartSentinelRecord,
  type RunStreamCheckpoint,
  type ToolExecutionJournalEntry,
} from '../../storage/sqlite/index.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';
import { bumpSessionInputRevision } from '../../storage/sqlite/session-input-repository.js';
import { readSessionInputControl } from '../../storage/sqlite/session-input-control-repository.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('RestartRecovery');

export interface RestartRecoverySummary {
  resumedConversations: string[];
  pausedConversations: string[];
  resumedResearchCheckpoints: string[];
}

export interface SessionRecoveryView {
  conversationId: string;
  sentinel?: RestartSentinelRecord;
  unresolvedTools: ToolExecutionJournalEntry[];
  streamCheckpoint?: RunStreamCheckpoint;
  pausedForReview: boolean;
  interruptedInputId?: string;
}

export type SessionRecoveryAction = 'mark_completed_and_resume' | 'retry_and_resume' | 'abort';

function clearAutoPauseIfUnblocked(conversationId: string): void {
  runSqliteWriteTransaction((db) => {
    const remaining = db.prepare(`SELECT 1 FROM session_inputs
      WHERE conversation_id = ? AND kind = 'message' AND status = 'interrupted' LIMIT 1`)
      .get(conversationId);
    if (remaining) return;
    db.prepare(`UPDATE session_input_control
      SET paused = 0, review_required = 0, version = version + 1
      WHERE conversation_id = ? AND review_required = 1`).run(conversationId);
    bumpSessionInputRevision(db, conversationId);
  });
}

function pauseForReview(conversationId: string): void {
  runSqliteWriteTransaction((db) => {
    const exists = db.prepare('SELECT 1 FROM sessions WHERE conversation_id = ?').get(conversationId);
    if (!exists) return;
    db.prepare(`INSERT INTO session_input_control(conversation_id, paused, review_required, version)
      VALUES (?, 1, 1, 1)
      ON CONFLICT(conversation_id) DO UPDATE SET
        paused = 1, review_required = 1, version = version + 1`).run(conversationId);
    bumpSessionInputRevision(db, conversationId);
  });
}

/**
 * Evaluate pending restart sentinels and interrupted research checkpoints on Gateway boot.
 * Safe runs auto-resume immediately; runs with unconfirmed mutating/irreversible side effects
 * pause cleanly for explicit user confirmation.
 */
export function reconcileRestartSentinels(now = Date.now()): RestartRecoverySummary {
  const resumedConversations: string[] = [];
  const pausedConversations: string[] = [];
  const resumedResearchCheckpoints: string[] = [];
  const freshRestartConversations = new Set<string>();

  const pending = listPendingRestartSentinels();
  for (const sentinel of pending) {
    const { conversationId } = sentinel;
    if (sentinel.expiresAtMs < now) {
      updateRestartSentinelStatus(conversationId, 'expired', { expiredAtMs: now }, now);
      continue;
    }

    const db = getSqliteDatabase();
    const currentTranscriptId = readCurrentTranscriptId(db, conversationId);
    if (sentinel.transcriptId && currentTranscriptId !== sentinel.transcriptId) {
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'transcript_changed' }, now);
      continue;
    }

    freshRestartConversations.add(conversationId);
    const input = sentinel.inputId ? getSessionInputById(conversationId, sentinel.inputId) : undefined;
    if (!input || input.kind !== 'message' || input.status !== 'interrupted' || input.taskRunId) {
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'input_not_interrupted_message' }, now);
      continue;
    }

    const unresolved = listUnresolvedToolJournalEntries({ conversationId, runId: sentinel.runId });
    const unsafeUnresolved = unresolved.filter((entry) => !isAutoReplaySafeTool(entry.sideEffectLevel));
    let transcriptEffect: UnconfirmedToolEffect | undefined;
    try {
      transcriptEffect = findUnconfirmedToolEffect(
        loadTranscriptRowsForSession(conversationId),
        { allowMissingReadTools: PURE_READ_ONLY_TOOLS },
      );
    } catch {
      // Sessions without a transcript row yet can still resume safely if no journaled tool started.
      transcriptEffect = undefined;
    }

    if (unsafeUnresolved.length > 0 || transcriptEffect) {
      updateRestartSentinelStatus(
        conversationId,
        'paused_for_review',
        {
          unconfirmedEffect: transcriptEffect ?? null,
          unresolvedTools: unsafeUnresolved.map((entry) => ({
            toolCallId: entry.toolCallId,
            toolName: entry.toolName,
            sideEffectLevel: entry.sideEffectLevel,
            idempotencyKey: entry.idempotencyKey,
            preWorkspaceRev: entry.preWorkspaceRev ?? null,
          })),
        },
        now,
      );
      pauseForReview(conversationId);
      pausedConversations.push(conversationId);
      log.warn(
        {
          conversationId,
          runId: sentinel.runId,
          unsafeToolCount: unsafeUnresolved.length,
          transcriptEffect,
        },
        'Paused interrupted session for user review due to unconfirmed tool side effect',
      );
      continue;
    }

    // Safe to resume automatically: re-queue the interrupted input as a restart continuation.
    runSqliteWriteTransaction((writeDb) => {
      const payload = {
        restartContinuation: true as const,
        previousRunId: sentinel.runId,
        reason: sentinel.reason,
      };
      writeDb.prepare(`UPDATE session_inputs
        SET status = 'queued', error = NULL, payload_json = ?, version = version + 1, updated_at_ms = ?
        WHERE id = ? AND status = 'interrupted'`)
        .run(JSON.stringify(payload), now, input.id);
      bumpSessionInputRevision(writeDb, conversationId);
    });
    updateRestartSentinelStatus(conversationId, 'resumed', { resumedAtMs: now }, now);
    clearAutoPauseIfUnblocked(conversationId);
    resumedConversations.push(conversationId);
    log.info(
      { conversationId, runId: sentinel.runId, inputId: input.id, reason: sentinel.reason },
      'Auto-resumed interrupted session after graceful restart',
    );
  }

  // Release dead leases on interrupted research checkpoints; auto-resume those from fresh restarts.
  const interruptedResearch = listInterruptedResearchCheckpoints();
  for (const cp of interruptedResearch) {
    releaseInterruptedResearchCheckpointLease(cp.id, now);
    if (!freshRestartConversations.has(cp.conversationId)) continue;
    if (pausedConversations.includes(cp.conversationId)) continue;
    if (resumedConversations.includes(cp.conversationId)) continue;
    const db = getSqliteDatabase();
    const sessionRow = db.prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id = ?')
      .get(cp.conversationId) as { active_transcript_id: string } | undefined;
    if (!sessionRow) continue;
    insertSessionInput({
      id: crypto.randomUUID(),
      conversationId: cp.conversationId,
      clientMessageId: `research-resume:${cp.id}`,
      expectedTranscriptId: sessionRow.active_transcript_id,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: `Resume the interrupted research sub-agent with delegate_subagent({ mode: "research", resumeId: "${cp.id}", goal: ${JSON.stringify(cp.goal)} }).`,
      origin: { type: 'system', source: 'internal' },
    });
    resumedResearchCheckpoints.push(cp.id);
    resumedConversations.push(cp.conversationId);
    log.info({ conversationId: cp.conversationId, checkpointId: cp.id }, 'Queued automatic resume for interrupted research checkpoint');
  }

  return {
    resumedConversations: [...new Set(resumedConversations)],
    pausedConversations: [...new Set(pausedConversations)],
    resumedResearchCheckpoints,
  };
}

export function getSessionRecoveryState(conversationId: string): SessionRecoveryView {
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId) ?? undefined;
  const sentinel = getRestartSentinel(conversationId);
  const unresolvedTools = listUnresolvedToolJournalEntries({ conversationId, transcriptId });
  const streamCheckpoint = getLatestRunStreamCheckpointForConversation(conversationId);
  const control = readSessionInputControl(conversationId);
  const interruptedRow = db.prepare(`SELECT id FROM session_inputs
    WHERE conversation_id = ? AND kind = 'message' AND status = 'interrupted'
    ORDER BY position ASC, created_at_ms ASC LIMIT 1`)
    .get(conversationId) as { id: string } | undefined;

  return {
    conversationId,
    ...(sentinel ? { sentinel } : {}),
    unresolvedTools,
    ...(streamCheckpoint ? { streamCheckpoint } : {}),
    pausedForReview: control.reviewRequired || sentinel?.status === 'paused_for_review',
    ...(interruptedRow ? { interruptedInputId: interruptedRow.id } : {}),
  };
}

export function resolveSessionRecovery(params: {
  conversationId: string;
  action: SessionRecoveryAction;
  note?: string;
  now?: number;
}): { ok: boolean; shouldDrain: boolean; error?: string } {
  const now = params.now ?? Date.now();
  const { conversationId, action } = params;
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId) ?? undefined;
  const sentinel = getRestartSentinel(conversationId);
  const interrupted = db.prepare(`SELECT id, run_id FROM session_inputs
    WHERE conversation_id = ? AND kind = 'message' AND status = 'interrupted'
    ORDER BY position ASC, created_at_ms ASC LIMIT 1`)
    .get(conversationId) as { id: string; run_id: string | null } | undefined;

  if (!interrupted && !sentinel) {
    return { ok: false, shouldDrain: false, error: 'No interrupted session recovery is pending.' };
  }

  const targetRunId = interrupted?.run_id ?? sentinel?.runId;

  if (action === 'abort') {
    resolveUnresolvedToolJournalEntries({
      conversationId,
      transcriptId,
      runId: targetRunId,
      resolution: 'mark_failed',
      note: params.note ?? 'Aborted by user during recovery review.',
      now,
    });
    runSqliteWriteTransaction((writeDb) => {
      if (interrupted) {
        writeDb.prepare(`UPDATE session_inputs SET status = 'cancelled', error = NULL, version = version + 1, updated_at_ms = ?
          WHERE id = ? AND status = 'interrupted'`).run(now, interrupted.id);
      }
      bumpSessionInputRevision(writeDb, conversationId);
    });
    if (sentinel) updateRestartSentinelStatus(conversationId, 'skipped', { resolvedAction: action, resolvedAtMs: now }, now);
    clearAutoPauseIfUnblocked(conversationId);
    return { ok: true, shouldDrain: false };
  }

  const journalResolution = action === 'mark_completed_and_resume' ? 'mark_completed' : 'mark_failed';
  const recoveryNote = action === 'mark_completed_and_resume'
    ? (params.note?.trim() || 'The user confirmed the interrupted tool operation already took effect. Do NOT repeat it; continue the remaining work.')
    : (params.note?.trim() || 'The user confirmed the interrupted tool operation did not take effect. You may retry it safely and continue.');

  resolveUnresolvedToolJournalEntries({
    conversationId,
    transcriptId,
    runId: targetRunId,
    resolution: journalResolution,
    note: recoveryNote,
    now,
  });

  if (interrupted) {
    runSqliteWriteTransaction((writeDb) => {
      const payload = {
        restartContinuation: true as const,
        previousRunId: targetRunId ?? interrupted.id,
        reason: 'user_recovery' as const,
        recoveryNote,
      };
      writeDb.prepare(`UPDATE session_inputs
        SET status = 'queued', error = NULL, payload_json = ?, version = version + 1, updated_at_ms = ?
        WHERE id = ? AND status = 'interrupted'`)
        .run(JSON.stringify(payload), now, interrupted.id);
      bumpSessionInputRevision(writeDb, conversationId);
    });
  }

  if (sentinel) updateRestartSentinelStatus(conversationId, 'resumed', { resolvedAction: action, resolvedAtMs: now }, now);
  clearAutoPauseIfUnblocked(conversationId);
  return { ok: true, shouldDrain: true };
}
