import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { TaskResultDeliverySchema, TurnOutcomeSchema, type TurnOutcome, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { afterSqliteCommit, getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { createLogger } from '../utils/logger.js';
import { hasTaskResultFileLinks, sanitizeTaskResultFileLinks } from './result-reader/result-file-links.js';
import { TaskRepository } from './task-repository.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { finalizedTaskResultId, recordTaskResultVersion } from './task-result-versions.js';

const log = createLogger('TaskResultDelivery');

const queuedListeners = new Set<() => void>();

export function onTaskResultQueued(listener: () => void): () => void {
  queuedListeners.add(listener);
  return () => { queuedListeners.delete(listener); };
}

export interface TaskResultDeliveryRow {
  delivery_id: string;
  payload_json: string;
  status: 'pending' | 'delivered' | 'stale' | 'failed';
  attempts: number;
  message_entry_id: string | null;
}

export class TaskResultDeliveryRepository {
  /** Only cards persisted in this conversation's current transcript confirm file delivery. */
  fileDeliveryState(taskId: string, conversationId: string, includeArtifact = false): {
    status: 'not_delivered' | 'pending' | 'delivered' | 'stale' | 'failed';
    availableFileCount: number;
    resultId?: string;
    artifact?: TurnOutcomeDeliverable;
  } {
    const db = getSqliteDatabase();
    const run = new TaskRunRepository().getLatestRoot(taskId);
    const row = run && db.prepare(`SELECT payload_json, status, message_entry_id FROM task_result_deliveries
      WHERE task_run_id = ? AND conversation_id = ?`).get(run.id, conversationId) as
        { payload_json: string; status: TaskResultDeliveryRow['status']; message_entry_id: string | null } | undefined;
    if (!row) return { status: 'not_delivered', availableFileCount: 0 };
    const delivery = TaskResultDeliverySchema.parse(JSON.parse(row.payload_json));
    const task = new TaskRepository().get(taskId);
    if (delivery.contractVersion !== undefined && delivery.contractVersion !== task?.latestContractVersion
      || delivery.instructionSequence !== undefined && delivery.instructionSequence !== taskInstructionSequence(taskId)) {
      return { status: 'stale', availableFileCount: 0 };
    }
    const availableFiles = delivery.outcome.deliverables.filter(item => item.availability === 'available');
    const availableFileCount = availableFiles.length;
    const inCurrentTranscript = row.message_entry_id && db.prepare(`SELECT 1 FROM transcript_entries entry
      JOIN sessions session ON session.active_transcript_id = entry.transcript_id
      WHERE entry.entry_id = ? AND session.conversation_id = ?`).get(row.message_entry_id, conversationId);
    const artifact = includeArtifact && row.status === 'delivered' && inCurrentTranscript
      ? availableFiles.find(item => item.uri && item.capabilities.some(capability => ['open', 'preview', 'download'].includes(capability))
        && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now()))
      : undefined;
    return { status: row.status === 'delivered' && (!availableFileCount || !inCurrentTranscript)
      ? 'not_delivered' : row.status, availableFileCount: row.status === 'delivered' && inCurrentTranscript ? availableFileCount : 0,
      resultId: delivery.deliveryId, ...(artifact ? { artifact } : {}) };
  }

  capture(runId: string, value: TurnOutcome): void {
    const outcome = TurnOutcomeSchema.parse({ ...value, evidence: [], changeSet: undefined });
    if (outcome.deliverables.length > 50 || JSON.stringify(outcome).length > 256_000) {
      throw new Error('Task outcome exceeds delivery limits');
    }
    runSqliteWriteTransaction(db => {
      const run = new TaskRunRepository().get(runId);
      if (!run || !['running', 'waiting', 'verifying'].includes(run.status)) return;
      const state = new TaskConversationRepository().getState(run.taskId);
      if (!state || state.activeConversationId !== run.conversationId) return;
      const inserted = db.prepare(`INSERT INTO task_run_outcomes
      (task_run_id, outcome_id, assignment_epoch, outcome_json, created_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(task_run_id, outcome_id) DO NOTHING`)
      .run(runId, outcome.outcomeId, state.assignmentEpoch, JSON.stringify(outcome), Date.now());
      if (inserted.changes) recordTaskResultVersion({
        runId, assignmentEpoch: state.assignmentEpoch, outcomeId: outcome.outcomeId,
        instructionSequence: run.instructionSequenceAtStart ?? 0,
      });
    });
  }

  selection(runId: string, epoch: number, selected: boolean, hostArtifact?: { id: string; sha256?: string }) {
    const rows = getSqliteDatabase().prepare(`SELECT outcome_json FROM task_run_outcomes
      WHERE task_run_id = ? AND assignment_epoch = ? ORDER BY created_at DESC, rowid DESC LIMIT 100`)
      .all(runId, epoch) as Array<{ outcome_json: string }>;
    const outcomes = rows.map(row => TurnOutcomeSchema.parse(JSON.parse(row.outcome_json)))
      .filter(outcome => outcome.status !== 'failed');
    const latest = outcomes[0];
    const manifest = outcomes.find(outcome => outcome.research?.finalArtifactIds !== undefined)?.research;
    const ids = hostArtifact ? [hostArtifact.id] : manifest?.finalArtifactIds;
    const files = new Map<string, TurnOutcomeDeliverable>();
    // Without an explicit manifest, use the final publication turn.
    const candidates = selected && !ids
      ? outcomes.filter(outcome => outcome.deliverables.length).slice(0, 1)
      : outcomes;
    const published = (ids ? candidates : candidates.toReversed()).flatMap(outcome => outcome.deliverables);
    const requested = ids ? ids.map(id => published.find(item => item.artifactId === id)) : published;
    let incomplete = false;
    for (const item of requested) {
      if (!item || (hostArtifact?.sha256 && item.sha256 !== hostArtifact.sha256)
        || ((selected || ids) && (item.availability !== 'available'
          || (item.location !== 'artifact_store' && item.location !== 'external_host')))) {
        incomplete = true;
        continue;
      }
      const key = item.sourceFileId ?? item.artifactId;
      if (!ids || !files.has(key)) files.set(key, item);
    }
    const deliverables = [...files.values()].slice(0, 50);
    return { latest, deliverables, incomplete: incomplete || files.size > 50
      || deliverables.some(item => item.availability !== 'available'),
      finalText: (manifest ?? latest?.research)?.finalText?.trim() };
  }

  /** Called inside the run completion transaction, after stale receipts are rejected. */
  enqueue(runId: string, summary: string, status: 'succeeded' | 'failed', resultText?: string,
    hostArtifact?: { id: string; sha256?: string }, incompleteRun = false): boolean {
    const db = getSqliteDatabase();
    const run = new TaskRunRepository().get(runId);
    if (!run || run.parentRunId) return false;
    const state = new TaskConversationRepository().getState(run.taskId);
    if (!state || state.activeConversationId !== run.conversationId) return false;
    const origin = db.prepare(`SELECT origin.*, task.title FROM task_origin_links origin
      JOIN tasks task ON task.task_id = origin.task_id
      WHERE origin.task_id = ?`).get(run.taskId) as {
        conversation_id: string; origin_transcript_id: string; request_input_id: string | null; title: string;
      } | undefined;
    if (!origin?.origin_transcript_id) return false;
    const task = new TaskRepository().require(run.taskId);
    const selection = this.selection(runId, state.assignmentEpoch, task.contract?.resultPolicy === 'selected', hostArtifact);
    const { deliverables } = selection;
    const rawText = resultText?.trim() && resultText.trim() !== 'NO_REPLY' ? resultText.trim() : undefined;
    const latest = selection.latest ?? (rawText && status === 'succeeded'
      ? TurnOutcomeSchema.parse({
          version: 1,
          outcomeId: `inline:${runId}`,
          runId,
          turnId: runId,
          status: 'succeeded',
          summary,
          deliverables: [],
          evidence: [],
          createdAt: new Date().toISOString(),
        })
      : undefined);
    if (!latest) return false;

    const unpublishedFile = Boolean(rawText && hasTaskResultFileLinks(rawText)
      && !deliverables.some(item => item.availability === 'available'));
    const candidate = rawText ? sanitizeTaskResultFileLinks(rawText) : undefined;
    const text = candidate || (unpublishedFile ? 'The file has not been published for download.' : undefined);
    if (!deliverables.length && (!text || status !== 'succeeded')) return false;

    const outcome: TurnOutcome = {
      ...latest,
      deliverables,
      evidence: [],
      changeSet: undefined,
      summary,
      status: incompleteRun || selection.incomplete || status === 'failed' || latest.status === 'partial' || unpublishedFile
        ? 'partial' : 'succeeded',
    };

    const now = Date.now();
    const previous = db.prepare(`SELECT delivery_id, payload_json FROM task_result_deliveries WHERE task_run_id IN
      (SELECT run_id FROM task_runs WHERE task_id = ?) ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(task.id) as { delivery_id: string; payload_json: string } | undefined;
    const delivery = TaskResultDeliverySchema.parse({
      version: 1,
      deliveryId: randomUUID(),
      taskId: run.taskId,
      taskRunId: runId,
      taskResultId: finalizedTaskResultId(runId),
      taskTitle: origin.title,
      conversationId: origin.conversation_id,
      originTranscriptId: origin.origin_transcript_id,
      ...(origin.request_input_id ? { requestInputId: origin.request_input_id } : {}),
      assignmentEpoch: state.assignmentEpoch,
      contractVersion: task.latestContractVersion,
      instructionSequence: taskInstructionSequence(task.id),
      resultRevision: previous ? (JSON.parse(previous.payload_json).resultRevision ?? 1) + 1 : 1,
      ...(previous ? { previousResultId: previous.delivery_id } : {}),
      outcome,
      ...(text ? { text } : {}),
      createdAt: now,
    });
    db.prepare(`INSERT INTO task_result_deliveries
      (delivery_id, task_run_id, conversation_id, payload_json, status, next_attempt_at, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT(task_run_id, conversation_id) DO NOTHING`)
      .run(delivery.deliveryId, runId, origin.conversation_id, JSON.stringify(delivery), now, now);
    // A final artifact delivery replaces result-only model notifications for this run.
    db.prepare(`UPDATE task_main_update_deliveries SET status = 'delivered', decision = 'silent',
      decision_reason = 'Structured task result delivery', updated_at = ?
      WHERE entry_id IN (SELECT entry_id FROM task_collaboration_entries
        WHERE task_run_id = ? AND kind IN ('result', 'progress'))`)
      .run(now, runId);
    afterSqliteCommit(() => {
      for (const listener of queuedListeners) {
        try { listener(); } catch (err) { log.warn({ err, runId }, 'Task result wake failed; polling will recover'); }
      }
    });
    return true;
  }

  hasForRun(runId: string): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM task_result_deliveries
      WHERE task_run_id = ? AND status IN ('pending', 'delivered')`).get(runId));
  }

  hasCapturedOutcome(runId: string): boolean {
    return Boolean(getSqliteDatabase().prepare('SELECT 1 FROM task_run_outcomes WHERE task_run_id = ? LIMIT 1').get(runId));
  }

  pending(limit = 20): TaskResultDeliveryRow[] {
    return getSqliteDatabase().prepare(`SELECT * FROM task_result_deliveries
      WHERE status IN ('pending', 'delivered') AND next_attempt_at <= ? AND notified_at IS NULL
      ORDER BY created_at LIMIT ?`).all(Date.now(), limit) as unknown as TaskResultDeliveryRow[];
  }

  retry(id: string, error: string): void {
    runSqliteWriteTransaction(db => {
      db.prepare(`UPDATE task_result_deliveries SET attempts = attempts + 1,
        status = CASE WHEN status = 'pending' AND attempts >= 7 THEN 'failed' ELSE status END,
        notified_at = CASE WHEN status = 'delivered' AND attempts >= 7 THEN -1 ELSE notified_at END,
        next_attempt_at = ? + MIN(60000, 1000 * (1 << MIN(attempts, 6))), last_error = ?
        WHERE delivery_id = ? AND status IN ('pending', 'delivered')`).run(Date.now(), error.slice(0, 500), id);
      const row = db.prepare("SELECT task_run_id FROM task_result_deliveries WHERE delivery_id = ? AND status = 'failed'")
        .get(id) as { task_run_id: string } | undefined;
      const run = row ? new TaskRunRepository().get(row.task_run_id) : undefined;
      if (run) new TaskCollaborationRepository().append({ taskId: run.taskId, taskRunId: run.id,
        authorKind: 'system', authorId: 'task-result-delivery', kind: 'failure',
        body: 'The task produced results, but delivery to the main chat failed. Inspect the published artifacts and retry delivery; do not regenerate paid outputs just to send them.',
        idempotencyKey: `task-result-delivery-failed:${id}` });
    });
  }

  getLatestForTask(
    taskId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): { deliveryId: string; payloadJson: string } | undefined {
    const row = db.prepare(
      `SELECT delivery_id, payload_json FROM task_result_deliveries
       WHERE task_run_id IN (SELECT run_id FROM task_runs WHERE task_id = ?)
         AND status IN ('pending', 'delivered', 'stale')
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ).get(taskId) as { delivery_id: string; payload_json: string } | undefined;
    return row ? { deliveryId: row.delivery_id, payloadJson: row.payload_json } : undefined;
  }

  markTaskRepliesStale(
    taskId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      `UPDATE task_result_deliveries SET reply_status = 'stale'
       WHERE task_run_id IN (SELECT run_id FROM task_runs WHERE task_id = ?)
         AND reply_status IN ('pending', 'generating', 'ready')`,
    ).run(taskId);
  }

  getStatus(
    deliveryId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): TaskResultDeliveryRow['status'] | undefined {
    const row = db.prepare(
      'SELECT status FROM task_result_deliveries WHERE delivery_id = ?',
    ).get(deliveryId) as { status: TaskResultDeliveryRow['status'] } | undefined;
    return row?.status;
  }

  markStale(
    deliveryId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      "UPDATE task_result_deliveries SET status = 'stale' WHERE delivery_id = ?",
    ).run(deliveryId);
  }

  markDelivered(
    deliveryId: string,
    payloadJson: string,
    messageEntryId: string | null,
    deliveredAt = Date.now(),
    db: DatabaseSync = getSqliteDatabase(),
    replyText?: string,
  ): void {
    if (replyText !== undefined) {
      db.prepare(
        `UPDATE task_result_deliveries SET status = 'delivered', payload_json = ?,
           message_entry_id = ?, delivered_at = ?, reply_status = 'delivered',
           reply_text = ?, reply_message_entry_id = ?
         WHERE delivery_id = ?`,
      ).run(payloadJson, messageEntryId, deliveredAt, replyText, messageEntryId, deliveryId);
      return;
    }
    db.prepare(
      `UPDATE task_result_deliveries SET status = 'delivered', payload_json = ?,
         message_entry_id = ?, delivered_at = ? WHERE delivery_id = ?`,
    ).run(payloadJson, messageEntryId, deliveredAt, deliveryId);
  }

  getDeliveredRecord(
    deliveryId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): { messageEntryId: string | null; deliveredAt: number | null } | undefined {
    const row = db.prepare(
      'SELECT message_entry_id, delivered_at FROM task_result_deliveries WHERE delivery_id = ?',
    ).get(deliveryId) as { message_entry_id: string | null; delivered_at: number | null } | undefined;
    return row ? { messageEntryId: row.message_entry_id, deliveredAt: row.delivered_at } : undefined;
  }

  markNotified(
    deliveryId: string,
    notifiedAt = Date.now(),
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      'UPDATE task_result_deliveries SET notified_at = ?, reply_notified_at = COALESCE(reply_notified_at, ?) WHERE delivery_id = ?',
    ).run(notifiedAt, notifiedAt, deliveryId);
  }
}
