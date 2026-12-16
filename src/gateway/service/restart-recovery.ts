import crypto from 'node:crypto';

import {
  classifyToolSideEffect,
  isAutoReconcilableTool,
  PURE_READ_ONLY_TOOLS,
} from '../../agent/orchestration/tool-side-effect.js';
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
import {
  bumpSessionInputRevision,
  hasVisibleAssistantReplyForRun,
  INTERRUPTED_INPUT_BLOCKER_SQL,
} from '../../storage/sqlite/session-input-repository.js';
import { readSessionInputControl } from '../../storage/sqlite/session-input-control-repository.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('RestartRecovery');

export interface RestartRecoverySummary {
  resumedConversations: string[];
  skippedConversations: string[];
  resumedResearchCheckpoints: string[];
}

export interface SessionRecoveryView {
  conversationId: string;
  sentinel?: RestartSentinelRecord;
  unresolvedTools: ToolExecutionJournalEntry[];
  unconfirmedEffect?: UnconfirmedToolEffect;
  hasUnconfirmedSideEffects: boolean;
  streamCheckpoint?: RunStreamCheckpoint;
  pausedForReview: boolean;
  interruptedInputId?: string;
  interruptedInputPreview?: string;
}

function summarizeInputPreview(content: string | null | undefined): string | undefined {
  if (!content) return undefined;
  const trimmed = content.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.length > 140 ? `${trimmed.slice(0, 140)}…` : trimmed;
}

function readSentinelUnconfirmedEffect(sentinel?: RestartSentinelRecord): UnconfirmedToolEffect | undefined {
  const raw = sentinel?.detail?.unconfirmedEffect;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.cause !== 'aborted_turn' && obj.cause !== 'failed_tool' && obj.cause !== 'missing_tool_result') {
    return undefined;
  }
  return {
    cause: obj.cause,
    ...(typeof obj.toolCallId === 'string' ? { toolCallId: obj.toolCallId } : {}),
    ...(typeof obj.toolName === 'string' ? { toolName: obj.toolName } : {}),
  };
}

function computeHasUnconfirmedSideEffects(
  unresolvedTools: readonly ToolExecutionJournalEntry[],
  sentinel?: RestartSentinelRecord,
): boolean {
  if (unresolvedTools.some((entry) => !isAutoReconcilableTool(entry.sideEffectLevel))) {
    return true;
  }
  if (sentinel?.status === 'paused_for_review') {
    if (readSentinelUnconfirmedEffect(sentinel)) return true;
    const detailTools = sentinel.detail?.unresolvedTools;
    if (Array.isArray(detailTools) && detailTools.length > 0) return true;
  }
  return false;
}

function clearReviewPause(
  conversationId: string,
  options?: { keepPausedIfQueued?: boolean },
): void {
  runSqliteWriteTransaction((db) => {
    const remainingBlocker = db.prepare(`SELECT 1 FROM session_inputs blocker
      WHERE blocker.conversation_id = ? AND ${INTERRUPTED_INPUT_BLOCKER_SQL} LIMIT 1`)
      .get(conversationId);
    if (remainingBlocker) return;

    const keepPaused = Boolean(
      options?.keepPausedIfQueued
      && db.prepare(`SELECT 1 FROM session_inputs
        WHERE conversation_id = ? AND kind = 'message' AND status = 'queued' LIMIT 1`)
        .get(conversationId),
    );
    const changes = db.prepare(`UPDATE session_input_control
      SET paused = CASE WHEN ? THEN paused ELSE 0 END,
          review_required = 0,
          version = version + 1
      WHERE conversation_id = ? AND review_required = 1`)
      .run(Number(keepPaused), conversationId).changes;
    if (Number(changes) > 0) {
      bumpSessionInputRevision(db, conversationId);
    }
  });
}

function settleSkippedRestartInput(
  conversationId: string,
  inputId: string,
  status: 'failed' | 'completed',
  error: string | null,
  now: number,
): boolean {
  return runSqliteWriteTransaction((db) => {
    const result = db.prepare(`UPDATE session_inputs
      SET status = ?, error = ?, version = version + 1, updated_at_ms = ?
      WHERE id = ? AND conversation_id = ?
        AND kind = 'message'
        AND status = 'interrupted'
        AND task_run_id IS NULL
        AND effective_delivery = 'next'
        AND COALESCE(json_extract(payload_json, '$.connectionBarrier'), 0) != 1`)
      .run(status, error, now, inputId, conversationId);
    if (Number(result.changes) > 0) {
      bumpSessionInputRevision(db, conversationId);
      return true;
    }
    return false;
  });
}

/**
 * Evaluate pending restart sentinels and interrupted research checkpoints on Gateway boot.
 * Only conversations interrupted by an app upgrade (`reason = 'update'`) are eligible for
 * automatic resume; safe and locally reconcilable runs auto-resume immediately, while
 * non-upgrade restarts and runs with unconfirmed irreversible side effects are cleanly
 * skipped without pausing for user confirmation.
 */
export function reconcileRestartSentinels(now = Date.now()): RestartRecoverySummary {
  const resumedConversations: string[] = [];
  const skippedConversations: string[] = [];
  const resumedResearchCheckpoints: string[] = [];
  const freshUpdateConversations = new Set<string>();
  const skipResearchConversations = new Set<string>();

  const pending = listPendingRestartSentinels();
  for (const sentinel of pending) {
    const { conversationId } = sentinel;
    const db = getSqliteDatabase();
    const currentTranscriptId = readCurrentTranscriptId(db, conversationId) ?? undefined;

    if (sentinel.reason !== 'update') {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: currentTranscriptId,
        runId: sentinel.runId,
        resolution: 'mark_failed',
        note: 'Non-update restart; automatic conversation resume only runs after an app upgrade.',
        now,
      });
      if (sentinel.inputId) {
        const alreadyReplied = hasVisibleAssistantReplyForRun(conversationId, sentinel.runId);
        settleSkippedRestartInput(
          conversationId,
          sentinel.inputId,
          alreadyReplied ? 'completed' : 'failed',
          alreadyReplied ? null : 'Interrupted by restart; skipped automatic resume',
          now,
        );
      }
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'non_update_restart' }, now);
      clearReviewPause(conversationId, { keepPausedIfQueued: true });
      skippedConversations.push(conversationId);
      skipResearchConversations.add(conversationId);
      continue;
    }

    if (sentinel.expiresAtMs < now) {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: currentTranscriptId,
        runId: sentinel.runId,
        resolution: 'mark_failed',
        note: 'Interrupted by restart; recovery window expired without automatic resume.',
        now,
      });
      if (sentinel.inputId) {
        const alreadyReplied = hasVisibleAssistantReplyForRun(conversationId, sentinel.runId);
        settleSkippedRestartInput(
          conversationId,
          sentinel.inputId,
          alreadyReplied ? 'completed' : 'failed',
          alreadyReplied ? null : 'Interrupted by restart; recovery window expired',
          now,
        );
      }
      updateRestartSentinelStatus(conversationId, 'expired', { expiredAtMs: now }, now);
      clearReviewPause(conversationId, { keepPausedIfQueued: true });
      skippedConversations.push(conversationId);
      skipResearchConversations.add(conversationId);
      continue;
    }

    if (sentinel.transcriptId && currentTranscriptId !== sentinel.transcriptId) {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: sentinel.transcriptId,
        runId: sentinel.runId,
        resolution: 'mark_failed',
        note: 'Interrupted by restart; session transcript changed before recovery.',
        now,
      });
      if (sentinel.inputId) {
        settleSkippedRestartInput(
          conversationId,
          sentinel.inputId,
          'failed',
          'Interrupted by restart; session transcript changed',
          now,
        );
      }
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'transcript_changed' }, now);
      clearReviewPause(conversationId, { keepPausedIfQueued: true });
      skippedConversations.push(conversationId);
      skipResearchConversations.add(conversationId);
      continue;
    }

    freshUpdateConversations.add(conversationId);
    const input = sentinel.inputId ? getSessionInputById(conversationId, sentinel.inputId) : undefined;
    if (
      !input
      || input.kind !== 'message'
      || input.status !== 'interrupted'
      || input.taskRunId
      || input.payload?.connectionBarrier
      || (input.expectedTranscriptId && currentTranscriptId && input.expectedTranscriptId !== currentTranscriptId)
    ) {
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'input_not_interrupted_message' }, now);
      continue;
    }

    if (hasVisibleAssistantReplyForRun(conversationId, sentinel.runId)) {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: currentTranscriptId,
        runId: sentinel.runId,
        resolution: 'mark_failed',
        note: 'Interrupted after visible assistant reply was persisted; skipped automatic resume.',
        now,
      });
      settleSkippedRestartInput(conversationId, input.id, 'completed', null, now);
      updateRestartSentinelStatus(conversationId, 'skipped', { skipReason: 'already_replied' }, now);
      clearReviewPause(conversationId);
      skippedConversations.push(conversationId);
      skipResearchConversations.add(conversationId);
      log.info(
        { conversationId, runId: sentinel.runId, inputId: input.id },
        'Skipped restart recovery because a visible assistant reply was already persisted',
      );
      continue;
    }

    const unresolved = listUnresolvedToolJournalEntries({ conversationId, runId: sentinel.runId });
    const irreversibleUnresolved = unresolved.filter((entry) => !isAutoReconcilableTool(entry.sideEffectLevel));
    const reconcilableUnresolved = unresolved.filter((entry) => entry.sideEffectLevel === 'reconcilable');
    const unresolvedByCallId = new Map(unresolved.map((entry) => [entry.toolCallId, entry]));
    const reconcilableToolNames = new Set<string>(reconcilableUnresolved.map((entry) => entry.toolName));

    let transcriptEffect: UnconfirmedToolEffect | undefined;
    try {
      transcriptEffect = findUnconfirmedToolEffect(
        loadTranscriptRowsForSession(conversationId),
        {
          allowFailedReadTools: PURE_READ_ONLY_TOOLS,
          allowMissingReadTools: PURE_READ_ONLY_TOOLS,
          allowAcknowledgedFailedTools: true,
          allowSupersededAbortedTurns: true,
          isAutoResumableToolCall: ({ toolCallId, toolName, arguments: args }) => {
            const journalEntry = toolCallId ? unresolvedByCallId.get(toolCallId) : undefined;
            if (journalEntry) {
              if (journalEntry.sideEffectLevel === 'reconcilable') {
                reconcilableToolNames.add(journalEntry.toolName);
              }
              return isAutoReconcilableTool(journalEntry.sideEffectLevel);
            }
            if (!toolName) return false;
            const level = classifyToolSideEffect(toolName, args);
            if (level === 'reconcilable') {
              reconcilableToolNames.add(toolName);
            }
            return isAutoReconcilableTool(level);
          },
        },
      );
    } catch {
      // Sessions without a transcript row yet can still resume safely if no journaled tool started.
      transcriptEffect = undefined;
    }

    if (irreversibleUnresolved.length > 0 || transcriptEffect) {
      if (unresolved.length > 0) {
        resolveUnresolvedToolJournalEntries({
          conversationId,
          transcriptId: currentTranscriptId,
          runId: sentinel.runId,
          resolution: 'mark_failed',
          note: 'Interrupted by restart during non-auto-resumable operation; skipped automatic resume.',
          now,
        });
      }
      settleSkippedRestartInput(
        conversationId,
        input.id,
        'failed',
        'Interrupted by restart; skipped automatic resume due to unconfirmed side effects',
        now,
      );
      updateRestartSentinelStatus(
        conversationId,
        'skipped',
        {
          skipReason: 'unconfirmed_irreversible_side_effect',
          unconfirmedEffect: transcriptEffect ?? null,
          unresolvedTools: irreversibleUnresolved.map((entry) => ({
            toolCallId: entry.toolCallId,
            toolName: entry.toolName,
            sideEffectLevel: entry.sideEffectLevel,
            idempotencyKey: entry.idempotencyKey,
            preWorkspaceRev: entry.preWorkspaceRev ?? null,
          })),
        },
        now,
      );
      clearReviewPause(conversationId, { keepPausedIfQueued: true });
      skippedConversations.push(conversationId);
      skipResearchConversations.add(conversationId);
      log.warn(
        {
          conversationId,
          runId: sentinel.runId,
          unsafeToolCount: irreversibleUnresolved.length,
          transcriptEffect,
        },
        'Skipped automatic restart resume due to unconfirmed irreversible tool side effect',
      );
      continue;
    }

    // Settle any read-only, idempotent, or reconcilable in-flight journal rows before auto-resuming.
    if (unresolved.length > 0) {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: currentTranscriptId,
        runId: sentinel.runId,
        resolution: 'mark_failed',
        note: reconcilableToolNames.size > 0
          ? `Interrupted by restart during reconcilable operation(s): ${[...reconcilableToolNames].join(', ')}. Inspect current state before retrying.`
          : 'Interrupted by restart during replay-safe read-only operation.',
        now,
      });
    }

    const recoveryNote = reconcilableToolNames.size > 0
      ? `The Gateway restarted while local/reconcilable operation(s) (${[...reconcilableToolNames].join(', ')}) were in progress. Inspect the current workspace or file state first to verify whether they already took effect, then continue the remaining work without repeating completed changes.`
      : undefined;

    // Safe to resume automatically: re-queue the interrupted input as a restart continuation.
    runSqliteWriteTransaction((writeDb) => {
      const payload = {
        restartContinuation: true as const,
        previousRunId: sentinel.runId,
        reason: sentinel.reason,
        ...(recoveryNote ? { recoveryNote } : {}),
      };
      writeDb.prepare(`UPDATE session_inputs
        SET status = 'queued', error = NULL, payload_json = ?, version = version + 1, updated_at_ms = ?
        WHERE id = ? AND status = 'interrupted'`)
        .run(JSON.stringify(payload), now, input.id);
      bumpSessionInputRevision(writeDb, conversationId);
    });
    updateRestartSentinelStatus(conversationId, 'resumed', {
      resumedAtMs: now,
      ...(reconcilableToolNames.size > 0 ? { autoReconciledTools: [...reconcilableToolNames] } : {}),
    }, now);
    clearReviewPause(conversationId);
    resumedConversations.push(conversationId);
    log.info(
      {
        conversationId,
        runId: sentinel.runId,
        inputId: input.id,
        reason: sentinel.reason,
        autoReconciledTools: [...reconcilableToolNames],
      },
      'Auto-resumed interrupted session after restart',
    );
  }

  // Clean up any legacy paused_for_review sentinels and stale restart-interrupted inputs
  // that did not qualify for automatic resume, so sessions never block waiting for confirmation.
  const db = getSqliteDatabase();
  const legacyPausedSentinels = db.prepare(`SELECT conversation_id, run_id, input_id
    FROM restart_sentinels WHERE status = 'paused_for_review'`)
    .all() as Array<{ conversation_id: string; run_id: string; input_id: string | null }>;
  for (const row of legacyPausedSentinels) {
    const currentTranscriptId = readCurrentTranscriptId(db, row.conversation_id) ?? undefined;
    resolveUnresolvedToolJournalEntries({
      conversationId: row.conversation_id,
      transcriptId: currentTranscriptId,
      runId: row.run_id,
      resolution: 'mark_failed',
      note: 'Interrupted by restart; skipped automatic resume without manual confirmation.',
      now,
    });
    if (row.input_id) {
      settleSkippedRestartInput(
        row.conversation_id,
        row.input_id,
        'failed',
        'Interrupted by restart; skipped automatic resume',
        now,
      );
    }
    updateRestartSentinelStatus(
      row.conversation_id,
      'skipped',
      { skipReason: 'auto_resume_only' },
      now,
    );
    clearReviewPause(row.conversation_id, { keepPausedIfQueued: true });
    skippedConversations.push(row.conversation_id);
  }

  const staleRestartInputs = db.prepare(`SELECT id, conversation_id, run_id
    FROM session_inputs
    WHERE kind = 'message'
      AND status = 'interrupted'
      AND effective_delivery = 'next'
      AND task_run_id IS NULL
      AND error = 'Gateway restarted during delivery'
      AND COALESCE(json_extract(payload_json, '$.connectionBarrier'), 0) != 1`)
    .all() as Array<{ id: string; conversation_id: string; run_id: string | null }>;
  for (const row of staleRestartInputs) {
    const currentTranscriptId = readCurrentTranscriptId(db, row.conversation_id) ?? undefined;
    if (row.run_id) {
      resolveUnresolvedToolJournalEntries({
        conversationId: row.conversation_id,
        transcriptId: currentTranscriptId,
        runId: row.run_id,
        resolution: 'mark_failed',
        note: 'Interrupted by restart outside automatic recovery window; skipped automatic resume.',
        now,
      });
    }
    const alreadyReplied = Boolean(row.run_id && hasVisibleAssistantReplyForRun(row.conversation_id, row.run_id));
    settleSkippedRestartInput(
      row.conversation_id,
      row.id,
      alreadyReplied ? 'completed' : 'failed',
      alreadyReplied ? null : 'Interrupted by restart; skipped automatic resume',
      now,
    );
    clearReviewPause(row.conversation_id, { keepPausedIfQueued: true });
    skippedConversations.push(row.conversation_id);
  }

  // Release dead leases on interrupted research checkpoints; auto-resume only those from app updates.
  const interruptedResearch = listInterruptedResearchCheckpoints();
  for (const cp of interruptedResearch) {
    releaseInterruptedResearchCheckpointLease(cp.id, now);
    if (!freshUpdateConversations.has(cp.conversationId)) continue;
    if (skipResearchConversations.has(cp.conversationId)) continue;
    if (resumedConversations.includes(cp.conversationId)) continue;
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
    skippedConversations: [...new Set(skippedConversations)],
    resumedResearchCheckpoints,
  };
}

export function getSessionRecoveryState(conversationId: string): SessionRecoveryView {
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId) ?? undefined;
  const sentinel = getRestartSentinel(conversationId);
  const unresolvedTools = listUnresolvedToolJournalEntries({ conversationId, transcriptId });
  const unconfirmedEffect = readSentinelUnconfirmedEffect(sentinel);
  const streamCheckpoint = getLatestRunStreamCheckpointForConversation(conversationId);
  const control = readSessionInputControl(conversationId);
  const interruptedRow = db.prepare(`SELECT id, content FROM session_inputs blocker
    WHERE blocker.conversation_id = ? AND ${INTERRUPTED_INPUT_BLOCKER_SQL} AND blocker.task_run_id IS NULL
    ORDER BY position ASC, created_at_ms ASC LIMIT 1`)
    .get(conversationId) as { id: string; content: string } | undefined;
  const hasUnconfirmedSideEffects = computeHasUnconfirmedSideEffects(unresolvedTools, sentinel);
  const interruptedInputPreview = summarizeInputPreview(interruptedRow?.content);

  return {
    conversationId,
    ...(sentinel ? { sentinel } : {}),
    unresolvedTools,
    ...(unconfirmedEffect ? { unconfirmedEffect } : {}),
    hasUnconfirmedSideEffects,
    ...(streamCheckpoint ? { streamCheckpoint } : {}),
    pausedForReview: control.reviewRequired || sentinel?.status === 'paused_for_review',
    ...(interruptedRow ? { interruptedInputId: interruptedRow.id } : {}),
    ...(interruptedInputPreview ? { interruptedInputPreview } : {}),
  };
}
