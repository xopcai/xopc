import crypto from 'node:crypto';

import {
  classifyToolSideEffect,
  isAutoReconcilableTool,
  isAutoReplaySafeTool,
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
  type ToolSideEffectLevel,
} from '../../storage/sqlite/index.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';
import { bumpSessionInputRevision, INTERRUPTED_INPUT_BLOCKER_SQL } from '../../storage/sqlite/session-input-repository.js';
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
  unconfirmedEffect?: UnconfirmedToolEffect;
  hasUnconfirmedSideEffects: boolean;
  streamCheckpoint?: RunStreamCheckpoint;
  pausedForReview: boolean;
  interruptedInputId?: string;
  interruptedInputPreview?: string;
}

export interface PendingSessionRecoverySummary {
  conversationId: string;
  title: string;
  projectId?: string;
  pausedForReview: boolean;
  hasUnconfirmedSideEffects: boolean;
  unresolvedTools: Array<{
    toolCallId: string;
    toolName: string;
    sideEffectLevel: ToolSideEffectLevel;
  }>;
  unconfirmedEffect?: UnconfirmedToolEffect;
  interruptedInputId?: string;
  interruptedInputPreview?: string;
  reason: string;
  updatedAtMs: number;
}

export type SessionRecoveryAction = 'mark_completed_and_resume' | 'retry_and_resume' | 'abort';

export interface BatchSessionRecoveryResult {
  resolved: string[];
  drained: string[];
  failed: Array<{ conversationId: string; error: string }>;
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

function clearAutoPauseIfUnblocked(conversationId: string): void {
  runSqliteWriteTransaction((db) => {
    const remaining = db.prepare(`SELECT 1 FROM session_inputs blocker
      WHERE blocker.conversation_id = ? AND ${INTERRUPTED_INPUT_BLOCKER_SQL} LIMIT 1`)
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
 * Safe and locally reconcilable runs auto-resume immediately; runs with unconfirmed
 * irreversible side effects pause cleanly for explicit user confirmation.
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
      updateRestartSentinelStatus(
        conversationId,
        'paused_for_review',
        {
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
      pauseForReview(conversationId);
      pausedConversations.push(conversationId);
      log.warn(
        {
          conversationId,
          runId: sentinel.runId,
          unsafeToolCount: irreversibleUnresolved.length,
          transcriptEffect,
        },
        'Paused interrupted session for user review due to unconfirmed irreversible tool side effect',
      );
      continue;
    }

    // Settle any read-only, idempotent, or reconcilable in-flight journal rows before auto-resuming.
    if (unresolved.length > 0) {
      resolveUnresolvedToolJournalEntries({
        conversationId,
        transcriptId: currentTranscriptId ?? undefined,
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
    clearAutoPauseIfUnblocked(conversationId);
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

/**
 * List all active sessions currently awaiting interruption recovery across the Gateway,
 * so the UI can surface them globally and allow one-click batch resume.
 */
export function listPendingSessionRecoveries(): PendingSessionRecoverySummary[] {
  const db = getSqliteDatabase();
  const rows = db.prepare(`SELECT
      s.conversation_id,
      s.name,
      s.project_id,
      s.updated_at,
      sentinel.status AS sentinel_status,
      sentinel.reason AS sentinel_reason,
      sentinel.updated_at_ms AS sentinel_updated_at_ms,
      input.id AS interrupted_input_id,
      input.content AS interrupted_content,
      input.updated_at_ms AS interrupted_updated_at_ms
    FROM sessions s
    LEFT JOIN restart_sentinels sentinel
      ON sentinel.conversation_id = s.conversation_id
      AND sentinel.status = 'paused_for_review'
    LEFT JOIN session_inputs input
      ON input.id = (
        SELECT blocker.id FROM session_inputs blocker
        WHERE blocker.conversation_id = s.conversation_id
          AND ${INTERRUPTED_INPUT_BLOCKER_SQL}
          AND blocker.task_run_id IS NULL
        ORDER BY blocker.position ASC, blocker.created_at_ms ASC
        LIMIT 1
      )
    WHERE s.status != 'archived'
      AND s.hidden_from_session_list = 0
      AND (input.id IS NOT NULL OR sentinel.conversation_id IS NOT NULL)
    ORDER BY MAX(COALESCE(input.updated_at_ms, 0), COALESCE(sentinel.updated_at_ms, 0), s.updated_at) DESC`)
    .all() as Array<{
      conversation_id: string;
      name: string | null;
      project_id: string | null;
      updated_at: number;
      sentinel_status: string | null;
      sentinel_reason: string | null;
      sentinel_updated_at_ms: number | null;
      interrupted_input_id: string | null;
      interrupted_content: string | null;
      interrupted_updated_at_ms: number | null;
    }>;

  return rows.map((row) => {
    const transcriptId = readCurrentTranscriptId(db, row.conversation_id) ?? undefined;
    const sentinel = getRestartSentinel(row.conversation_id);
    const unresolvedTools = listUnresolvedToolJournalEntries({
      conversationId: row.conversation_id,
      transcriptId,
    });
    const unconfirmedEffect = readSentinelUnconfirmedEffect(sentinel);
    const hasUnconfirmedSideEffects = computeHasUnconfirmedSideEffects(unresolvedTools, sentinel);
    const control = readSessionInputControl(row.conversation_id);
    const preview = summarizeInputPreview(row.interrupted_content);
    const title = row.name?.trim() || preview || row.conversation_id;

    return {
      conversationId: row.conversation_id,
      title,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      pausedForReview: control.reviewRequired || row.sentinel_status === 'paused_for_review',
      hasUnconfirmedSideEffects,
      unresolvedTools: unresolvedTools.map((tool) => ({
        toolCallId: tool.toolCallId,
        toolName: tool.toolName,
        sideEffectLevel: tool.sideEffectLevel,
      })),
      ...(unconfirmedEffect ? { unconfirmedEffect } : {}),
      ...(row.interrupted_input_id ? { interruptedInputId: row.interrupted_input_id } : {}),
      ...(preview ? { interruptedInputPreview: preview } : {}),
      reason: row.sentinel_reason ?? 'interrupted',
      updatedAtMs: Math.max(
        row.interrupted_updated_at_ms ?? 0,
        row.sentinel_updated_at_ms ?? 0,
        row.updated_at ?? 0,
      ),
    };
  });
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
  const interrupted = db.prepare(`SELECT id, run_id FROM session_inputs blocker
    WHERE blocker.conversation_id = ? AND ${INTERRUPTED_INPUT_BLOCKER_SQL} AND blocker.task_run_id IS NULL
    ORDER BY position ASC, created_at_ms ASC LIMIT 1`)
    .get(conversationId) as { id: string; run_id: string | null } | undefined;

  if (!interrupted && !sentinel) {
    return { ok: false, shouldDrain: false, error: 'No interrupted session recovery is pending.' };
  }

  const targetRunId = interrupted?.run_id ?? sentinel?.runId;
  const unresolvedTools = listUnresolvedToolJournalEntries({ conversationId, transcriptId });
  const hasUnconfirmedSideEffects = computeHasUnconfirmedSideEffects(unresolvedTools, sentinel);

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
      writeDb.prepare(`UPDATE session_inputs AS blocker SET status = 'cancelled', error = NULL, version = version + 1, updated_at_ms = ?
        WHERE blocker.conversation_id = ? AND ${INTERRUPTED_INPUT_BLOCKER_SQL} AND blocker.task_run_id IS NULL`)
        .run(now, conversationId);
      bumpSessionInputRevision(writeDb, conversationId);
    });
    if (sentinel) updateRestartSentinelStatus(conversationId, 'skipped', { resolvedAction: action, resolvedAtMs: now }, now);
    clearAutoPauseIfUnblocked(conversationId);
    return { ok: true, shouldDrain: false };
  }

  const journalResolution = action === 'mark_completed_and_resume' ? 'mark_completed' : 'mark_failed';
  const recoveryNote = params.note?.trim()
    || (!hasUnconfirmedSideEffects
      ? 'The Gateway restarted while this turn was in progress. Continue from confirmed tool results without repeating completed operations.'
      : action === 'mark_completed_and_resume'
        ? 'The user confirmed the interrupted tool operation already took effect. Do NOT repeat it; continue the remaining work.'
        : 'The user confirmed the interrupted tool operation did not take effect. You may retry it safely and continue.');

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

export function resolveSessionRecoveryBatch(params: {
  conversationIds?: string[];
  action: SessionRecoveryAction;
  note?: string;
  now?: number;
}): BatchSessionRecoveryResult {
  const now = params.now ?? Date.now();
  const targetIds = params.conversationIds && params.conversationIds.length > 0
    ? [...new Set(params.conversationIds.map((id) => id.trim()).filter(Boolean))]
    : listPendingSessionRecoveries().map((item) => item.conversationId);

  const resolved: string[] = [];
  const drained: string[] = [];
  const failed: Array<{ conversationId: string; error: string }> = [];

  for (const conversationId of targetIds) {
    const result = resolveSessionRecovery({
      conversationId,
      action: params.action,
      note: params.note,
      now,
    });
    if (result.ok) {
      resolved.push(conversationId);
      if (result.shouldDrain) drained.push(conversationId);
    } else {
      failed.push({ conversationId, error: result.error ?? 'Recovery resolution failed' });
    }
  }

  return { resolved, drained, failed };
}
