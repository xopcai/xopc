import { clarificationChoiceReceipt, normalizeClarificationQuestion, normalizeClarificationSubmission, type ClarificationPresentation, type ClarificationSubmission } from '@xopcai/gateway-contract';
import { randomUUID } from 'node:crypto';

import type {
  ClarificationKind,
  ClarificationResolution,
  ClarificationResponseAction,
  ClarificationWait,
  ClarificationWaitSnapshot,
  DeviceGrantRequestCheckpoint,
  DeviceInteractionCheckpoint,
} from '@xopcai/gateway-contract';
import type { GatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import {
  canInheritExecutionInputOrigin,
  deviceExecutionPrincipalId,
  recordDeviceExecutionActor,
} from '../../endpoint-tools/execution-actor.js';

import { appendTranscriptEntry } from './transcript-repository.js';
import { rememberSessionApproval } from '../../agent/authorization/approval-memory.js';
import { estimateTextTokens } from '../../agent/compaction/context-budget.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { isXopcDatabaseOpen } from './connection.js';
import { readCurrentTranscriptId } from './session-instance-repository.js';
import {
  bumpSessionInputRevision,
  getSessionInputById,
  getSessionInputState,
  insertSessionInput,
  type SessionInput,
} from './session-input-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

const APPROVAL_TTL_MS = 10 * 60_000;
const STALE_CONTEXT_MS = 24 * 60 * 60_000;

type ClarificationRow = {
  id: string;
  conversation_id: string;
  transcript_id: string;
  status: ClarificationWait['status'];
  version: number;
  data_json: string;
};

export type CreateClarificationInput = ClarificationPresentation & {
  conversationId: string;
  runId: string;
  toolCallId: string;
  kind: ClarificationKind;
  question: string;

  approvalKey?: string;
  deviceInteraction?: DeviceInteractionCheckpoint;
  deviceGrantRequest?: DeviceGrantRequestCheckpoint;
  now?: number;
};

export type ResolveClarificationInput = ClarificationSubmission & {
  id: string;
  expectedVersion: number;
  idempotencyKey: string;
  action: ClarificationResponseAction;
  responseActor?: GatewayPrincipal;
  /** Resolve the wait without queueing a clarification_resume input (used when transitioning to a follow-up wait). */
  skipResume?: boolean;
  now?: number;
};

export type ResolveClarificationResult =
  | { ok: true; clarification: ClarificationWait; idempotent: boolean; queued: boolean }
  | { ok: false; code: 'NOT_FOUND' | 'CONFLICT' | 'EXPIRED' | 'INVALID'; clarification?: ClarificationWait };

function rowToWait(row: ClarificationRow): ClarificationWait {
  const wait = JSON.parse(row.data_json) as ClarificationWait;
  return wait.schemaVersion === 2 ? normalizeClarificationQuestion(wait) : wait;
}

function getRow(id: string): ClarificationRow | undefined {
  return getSqliteDatabase().prepare(
    `SELECT id, conversation_id, transcript_id, status, version, data_json
     FROM session_clarification_waits WHERE id = ?`,
  ).get(id) as ClarificationRow | undefined;
}

function writeWait(wait: ClarificationWait, expectedVersion: number): ClarificationWait | undefined {
  const next = { ...wait, version: expectedVersion + 1, updatedAt: wait.updatedAt || Date.now() };
  const changed = getSqliteDatabase().prepare(
    `UPDATE session_clarification_waits
     SET status = ?, version = ?, data_json = ?
     WHERE id = ? AND version = ?`,
  ).run(next.status, next.version, JSON.stringify(next), next.id, expectedVersion).changes;
  return changed ? next : undefined;
}

function taskWaitsForClarification(taskId: string, clarificationId: string) {
  const runs = new TaskRunRepository();
  return runs.listActiveWaits(taskId).filter(
    (wait) => wait.condition.clarificationId === clarificationId,
  );
}

function resolveTaskWait(wait: ClarificationWait, resolution: unknown): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (!run) return;
  for (const taskWait of taskWaitsForClarification(run.taskId, wait.id)) {
    runs.resolveWait({ waitId: taskWait.id, actor: { kind: 'user', id: wait.principalId }, resolution });
  }
}

function cancelTaskRun(wait: ClarificationWait, reason: string, now: number): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (!run || !['queued', 'running', 'waiting', 'verifying'].includes(run.status)) return;
  runs.finalize({
    runId: run.id,
    expectedVersion: run.version,
    actor: { kind: 'user', id: wait.principalId },
    terminalCode: 'clarification_cancelled',
    terminalMessage: reason,
    now,
    receipt: {
      status: 'cancelled',
      summary: reason,
      changes: [],
      evidence: [],
      verification: { status: 'unverified', checks: [] },
      remainingWork: [wait.checkpoint.objectiveSummary],
      needsUser: false,
      completionVerdict: 'not_achieved',
    },
  });
}

function markTaskWaiting(wait: ClarificationWait): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (!run || run.status !== 'running') return;
  runs.createWait({
    taskId: run.taskId,
    taskRunId: run.id,
    kind: wait.kind === 'approval' ? 'approval' : 'user_input',
    reason: wait.question,
    condition: { type: 'clarification', clarificationId: wait.id },
  });
  runs.setStatus({
    runId: run.id,
    expectedVersion: run.version,
    from: ['running'],
    to: 'waiting',
    actor: { kind: 'system' },
  });
}

export function getClarification(id: string): ClarificationWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getRow(id);
  return row ? rowToWait(row) : undefined;
}

export function getActiveClarification(conversationId: string): ClarificationWait | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return undefined;
  const row = getSqliteDatabase().prepare(
    `SELECT id, conversation_id, transcript_id, status, version, data_json
     FROM session_clarification_waits
     WHERE conversation_id = ? AND transcript_id = ? AND status IN ('open', 'queued')
     ORDER BY version DESC LIMIT 1`,
  ).get(conversationId, transcriptId) as ClarificationRow | undefined;
  return row ? rowToWait(row) : undefined;
}

export function listOpenClarifications(limit = 5): ClarificationWait[] {
  if (!isXopcDatabaseOpen()) return [];
  const bounded = Math.max(1, Math.min(20, Math.floor(limit)));
  const rows = getSqliteDatabase().prepare(
    `SELECT id, conversation_id, transcript_id, status, version, data_json
     FROM session_clarification_waits
     WHERE status = 'open'
     ORDER BY rowid DESC LIMIT ?`,
  ).all(bounded) as ClarificationRow[];
  const now = Date.now();
  return rows
    .map(rowToWait)
    .filter((wait) => !(wait.kind === 'approval' && wait.expiresAt !== undefined && wait.expiresAt <= now));
}

export function getClarificationSnapshot(conversationId: string): ClarificationWaitSnapshot | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
  if (!transcriptId) return undefined;
  const state = getSessionInputState(conversationId);
  const now = Date.now();
  const active = getActiveClarification(conversationId);
  const clarification = active?.kind === 'approval'
    && active.expiresAt !== undefined
    && active.expiresAt <= now
    ? expireApproval(active, now)
    : active;
  return {
    transcriptId,
    revision: state.revision,
    serverTime: now,
    clarification: clarification?.status === 'open' || clarification?.status === 'queued'
      ? clarification
      : null,
  };
}

export function createClarificationWait(input: CreateClarificationInput): ClarificationWait {
  input = normalizeClarificationQuestion(input);
  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, input.conversationId);
    if (!transcriptId) throw new Error('Clarification requires a persisted session.');

    const duplicate = db.prepare(
      `SELECT id, conversation_id, transcript_id, status, version, data_json
       FROM session_clarification_waits
       WHERE transcript_id = ? AND origin_run_id = ? AND origin_tool_call_id = ?`,
    ).get(transcriptId, input.runId, input.toolCallId) as ClarificationRow | undefined;
    if (duplicate) return rowToWait(duplicate);

    const now = input.now ?? Date.now();
    const runtime = getSessionInputState(input.conversationId);
    const origin = runtime.activeInputId
      ? getSessionInputById(input.conversationId, runtime.activeInputId)
      : undefined;
    const active = getActiveClarification(input.conversationId);
    if (active) {
      const superseded: ClarificationWait = {
        ...active,
        status: 'superseded',
        resolution: 'cancelled',
        resolvedAt: now,
        updatedAt: now,
      };
      writeWait(superseded, active.version);
      resolveTaskWait(active, { superseded: true });
      cancelTaskRun(active, 'Task superseded by a newer clarification request.', now);
    }

    const lastEntry = db.prepare(
      'SELECT entry_id FROM transcript_entries WHERE transcript_id = ? ORDER BY seq DESC LIMIT 1',
    ).get(transcriptId) as { entry_id: string } | undefined;
    const wait: ClarificationWait = {
      id: randomUUID(),
      principalId: 'local-owner',
      conversationId: input.conversationId,
      transcriptId,
      objectiveId: origin?.id ?? input.runId,
      objectiveRevision: (active?.objectiveRevision ?? 0) + 1,
      originRunId: input.runId,
      originInputId: origin?.id ?? input.runId,
      originToolCallId: input.toolCallId,
      taskRunId: origin?.taskRunId,
      kind: input.kind,
      status: 'open',
      question: input.question.trim(),
      schemaVersion: input.schemaVersion,
      questions: input.questions,
      interactionMode: input.interactionMode,
      choiceDetails: input.choiceDetails,
      recommendedChoiceId: input.recommendedChoiceId,
      approval: input.approval,
      checkpoint: {
        transcriptEntryId: lastEntry?.entry_id,
        objectiveSummary: origin?.content ?? input.question.trim(),
        completedSteps: [],
        pendingSteps: [input.question.trim()],
        originalRequestAt: origin?.createdAtMs ?? now,
      },
      expiresAt: input.kind === 'approval' ? now + APPROVAL_TTL_MS : undefined,
      approvalKey: input.approvalKey,
      deviceInteraction: input.deviceInteraction,
      deviceGrantRequest: input.deviceGrantRequest,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    db.prepare(
      `INSERT INTO session_clarification_waits (
        id, principal_id, conversation_id, transcript_id, status, version, data_json,
        origin_run_id, origin_tool_call_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      wait.id,
      wait.principalId,
      wait.conversationId,
      wait.transcriptId,
      wait.status,
      wait.version,
      JSON.stringify(wait),
      wait.originRunId,
      wait.originToolCallId,
    );
    db.prepare('INSERT INTO clarification_notification_outbox(wait_id, created_at) VALUES (?, ?)')
      .run(wait.id, wait.createdAt);
    markTaskWaiting(wait);
    bumpSessionInputRevision(db, input.conversationId);
    return wait;
  });
}

export function isClarificationSuspended(conversationId: string, runId: string): boolean {
  const wait = getActiveClarification(conversationId);
  return Boolean(wait?.status === 'open' && wait.originRunId === runId);
}

function expireApproval(wait: ClarificationWait, now: number): ClarificationWait {
  const expired: ClarificationWait = {
    ...wait,
    status: 'expired',
    resolution: 'cancelled',
    resolvedAt: now,
    updatedAt: now,
  };
  const updated = writeWait(expired, wait.version) ?? getClarification(wait.id) ?? expired;
  resolveTaskWait(updated, { expired: true });
  cancelTaskRun(updated, 'Approval expired before the task could continue.', now);
  bumpSessionInputRevision(getSqliteDatabase(), wait.conversationId);
  return updated;
}

export function resolveClarification(input: ResolveClarificationInput): ResolveClarificationResult {
  return runSqliteWriteTransaction((db) => {
    const wait = getClarification(input.id);
    if (!wait || readCurrentTranscriptId(db, wait.conversationId) !== wait.transcriptId) {
      return { ok: false, code: 'NOT_FOUND' };
    }
    const now = input.now ?? Date.now();
    if (wait.deviceInteraction && (!input.responseActor || deviceExecutionPrincipalId(input.responseActor) !== wait.deviceInteraction.actorPrincipalId)) {
      return { ok: false, code: 'NOT_FOUND' };
    }
    if (wait.deviceGrantRequest) {
      const isOwner = input.responseActor?.kind === 'owner' && input.responseActor.scopes.includes('gateway.admin');
      if (!isOwner || deviceExecutionPrincipalId(input.responseActor!) !== wait.deviceGrantRequest.actorPrincipalId) {
        return { ok: false, code: 'NOT_FOUND' };
      }
    }
    let normalized: ReturnType<typeof normalizeClarificationSubmission> | undefined;
    try {
      if (input.action === 'answer') normalized = normalizeClarificationSubmission(wait, { schemaVersion: input.schemaVersion, answers: input.answers, response: input.response, decision: input.decision });
      else if (input.response !== undefined || input.decision !== undefined || input.answers !== undefined) return { ok: false, code: 'INVALID' };
    } catch { return { ok: false, code: 'INVALID' }; }
    if ((wait.deviceInteraction || wait.deviceGrantRequest?.waitForForeground) && input.action !== 'cancel'
      && (input.action !== 'answer' || normalized?.response?.choiceId !== 'device_ready')) return { ok: false, code: 'INVALID' };
    if (wait.schemaVersion === 2 && normalized && estimateTextTokens(normalized.answer) > 2000) return { ok: false, code: 'INVALID' };
    if ((wait.schemaVersion === 2) !== (input.schemaVersion === 2)) return { ok: false, code: 'INVALID' };
    const responseIdentity = JSON.stringify({ schemaVersion: wait.schemaVersion ?? 1, action: input.action, answers: normalized?.answers, response: normalized?.response, decision: normalized?.decision });
    if (input.action === 'agent_decide' && wait.kind === 'approval') return { ok: false, code: 'INVALID' };
    const resolution: ClarificationResolution = input.action === 'answer'
      ? 'answered'
      : input.action === 'agent_decide'
        ? 'agent_decide'
        : 'cancelled';
    if (wait.responseIdempotencyKey === input.idempotencyKey) {
      if (wait.resolution !== resolution || (wait.schemaVersion === 2 ? wait.responseIdentity !== responseIdentity : normalized && wait.answer !== normalized.answer)) {
        return { ok: false, code: 'CONFLICT', clarification: wait };
      }
      return { ok: true, clarification: wait, idempotent: true, queued: wait.status === 'queued' };
    }
    if (wait.kind === 'approval' && wait.expiresAt !== undefined && wait.expiresAt <= now
      && (wait.status === 'open' || wait.status === 'queued')) {
      return { ok: false, code: 'EXPIRED', clarification: expireApproval(wait, now) };
    }
    const existingInput = db.prepare(
      'SELECT id FROM session_inputs WHERE conversation_id = ? AND client_message_id = ?',
    ).get(wait.conversationId, input.idempotencyKey) as { id: string } | undefined;
    if (existingInput || wait.version !== input.expectedVersion || wait.status !== 'open') {
      return { ok: false, code: 'CONFLICT', clarification: wait };
    }
    if (input.action === 'cancel') {
      const cancelled = writeWait({
        ...wait,
        status: 'cancelled',
        resolution,
        responseIdempotencyKey: input.idempotencyKey,
        responseIdentity,
        resolvedAt: now,
        updatedAt: now,
      }, wait.version);
      if (!cancelled) return { ok: false, code: 'CONFLICT', clarification: getClarification(wait.id) };
      resolveTaskWait(cancelled, { cancelled: true });
      cancelTaskRun(cancelled, 'Task cancelled while waiting for clarification.', now);
      bumpSessionInputRevision(db, wait.conversationId);
      return { ok: true, clarification: cancelled, idempotent: false, queued: false };
    }

    const answer = input.action === 'agent_decide'
      ? 'Use your best judgment and continue without additional user input.'
      : normalized!.answer;
    if (wait.kind === 'approval' && normalized?.decision === 'approve_session' && wait.approval?.rememberScope) {
      rememberSessionApproval({
        conversationId: wait.conversationId,
        transcriptId: wait.transcriptId,
        principalId: wait.principalId,
        signature: wait.approval.rememberScope.signature,
        label: wait.approval.rememberScope.label,
        toolName: wait.approval.operation,
      });
    }
    if (input.skipResume) {
      const resolved = writeWait({
        ...wait,
        status: 'resolved',
        response: normalized?.response,
        answers: normalized?.answers,
        responseIdentity,
        decision: normalized?.decision,
        answer,
        resolution,
        responseIdempotencyKey: input.idempotencyKey,
        resolvedAt: now,
        updatedAt: now,
      }, wait.version);
      if (!resolved) return { ok: false, code: 'CONFLICT', clarification: getClarification(wait.id) };
      bumpSessionInputRevision(db, wait.conversationId);
      return { ok: true, clarification: resolved, idempotent: false, queued: false };
    }
    const resumeInputId = randomUUID();
    const queued = writeWait({
      ...wait,
      status: 'queued',
      response: normalized?.response,
      answers: normalized?.answers,
      responseIdentity,
      resumeInputId,
      decision: normalized?.decision,
      answer,
      resolution,
      responseIdempotencyKey: input.idempotencyKey,
      updatedAt: now,
    }, wait.version);
    if (!queued) return { ok: false, code: 'CONFLICT', clarification: getClarification(wait.id) };

    const stale = now - wait.checkpoint.originalRequestAt >= STALE_CONTEXT_MS;
    const deviceGrantGuidance = wait.deviceGrantRequest
      ? wait.deviceGrantRequest.waitForForeground
        ? `The target device is now open in the foreground. Call ${wait.deviceGrantRequest.toolName} on endpoint ${wait.deviceGrantRequest.targetEndpointId} with exact arguments ${JSON.stringify(wait.deviceGrantRequest.arguments)} now.`
        : (normalized?.decision === 'approve' || normalized?.decision === 'approve_session')
          ? `The owner approved one-time access to ${wait.deviceGrantRequest.toolName} on endpoint ${wait.deviceGrantRequest.targetEndpointId} with exact arguments ${JSON.stringify(wait.deviceGrantRequest.arguments)}. Call that tool now with those exact arguments.`
          : 'The owner denied cross-device location access for this request. Inform the user briefly without retrying.'
      : '';
    const content = [
      'Resume the objective that was waiting for clarification.',
      `Original objective: ${wait.checkpoint.objectiveSummary}`,
      `Clarification question: ${wait.question}`,
      `User response: ${answer}`,
      stale ? 'The request is over 24 hours old. Re-check mutable state before acting.' : '',
      'Do not repeat completed side effects. Continue from the stored transcript and current state.',
      wait.deviceInteraction ? `The user confirmed readiness for ${wait.deviceInteraction.toolName} on the selected device. Discover this capability again before invoking it.` : '',
      deviceGrantGuidance,
    ].filter(Boolean).join('\n');
    const origin = getSessionInputById(wait.conversationId, wait.originInputId);
    if (input.responseActor) {
      recordDeviceExecutionActor(wait.conversationId, input.idempotencyKey, input.responseActor);
    }
    const resumeOrigin = origin?.origin.type === 'endpoint'
      && input.responseActor
      && canInheritExecutionInputOrigin(wait.conversationId, origin.clientMessageId, input.responseActor)
      ? origin.origin
      : { type: 'system' as const, source: 'internal' as const };
    insertSessionInput({
      id: resumeInputId,
      conversationId: wait.conversationId,
      expectedTranscriptId: wait.transcriptId,
      clientMessageId: input.idempotencyKey,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content,
      kind: 'clarification_resume',
      payload: { waitId: wait.id, objectiveRevision: wait.objectiveRevision, resolution },
      taskRunId: wait.taskRunId,
      contextRefs: origin?.contextRefs,
      contextSnapshots: origin?.contextSnapshots,
      thinking: origin?.thinking,
      origin: resumeOrigin,
    });
    const quickChoice = clarificationChoiceReceipt(wait, normalized);
    const choice = quickChoice && db.prepare("SELECT 1 FROM sessions WHERE conversation_id = ? AND json_extract(custom_data_json, '$.assistant') = 1").get(wait.conversationId)
      ? quickChoice : undefined;
    if (wait.schemaVersion === 2 || choice) appendTranscriptEntry(wait.conversationId, {
      role: 'custom', customType: 'clarification_answers', display: true,
      content: answer, details: { waitId: wait.id, schemaVersion: wait.schemaVersion, questions: wait.questions,
        answers: normalized?.answers, resolution, ...(choice ? { choice } : {}) }, timestamp: now,
    }, { transcriptId: wait.transcriptId });
    return { ok: true, clarification: queued, idempotent: false, queued: true };
  });
}

/** Only unconsumed device waits can reopen. Once execution starts, recovery requires effect evidence. */
export function reopenDeviceInteraction(input: SessionInput): ClarificationWait | undefined {
  if (input.kind !== 'clarification_resume' || !input.payload) return;
  return runSqliteWriteTransaction(db => {
    const wait = getClarification(input.payload!.waitId);
    if (!wait?.deviceInteraction || wait.status !== 'queued' || wait.resumeInputId !== input.id
      || readCurrentTranscriptId(db, input.conversationId) !== wait.transcriptId) return;
    const reopened = writeWait({ ...wait, status: 'open', answer: undefined, response: undefined, answers: undefined,
      resolution: undefined, responseIdempotencyKey: undefined, responseIdentity: undefined, resumeInputId: undefined,
      updatedAt: Date.now() }, wait.version);
    if (reopened) bumpSessionInputRevision(db, input.conversationId);
    return reopened;
  });
}

export function getClarificationResumeInput(conversationId: string, runId: string): SessionInput | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const state = getSessionInputState(conversationId);
  if (state.activeRunId !== runId || !state.activeInputId) return undefined;
  const input = getSessionInputById(conversationId, state.activeInputId);
  return input?.kind === 'clarification_resume' ? input : undefined;
}

export function getDeviceInteractionForRun(conversationId: string, runId?: string): DeviceInteractionCheckpoint | undefined {
  const input = runId ? getClarificationResumeInput(conversationId, runId) : undefined;
  return input?.payload ? getClarification(input.payload.waitId)?.deviceInteraction : undefined;
}

export function listOpenForegroundDeviceWaits(targetEndpointId: string): ClarificationWait[] {
  if (!isXopcDatabaseOpen()) return [];
  const db = getSqliteDatabase();
  const rows = db.prepare(
    `SELECT id, conversation_id, transcript_id, status, version, data_json
     FROM session_clarification_waits
     WHERE status = 'open'
       AND json_extract(data_json, '$.deviceGrantRequest.waitForForeground') = 1
       AND json_extract(data_json, '$.deviceGrantRequest.targetEndpointId') = ?`,
  ).all(targetEndpointId) as ClarificationRow[];
  return rows
    .filter(row => readCurrentTranscriptId(db, row.conversation_id) === row.transcript_id)
    .map(rowToWait);
}

export function consumeClarificationResume(input: SessionInput): boolean {
  if (input.kind !== 'clarification_resume') return true;
  return runSqliteWriteTransaction((db) => {
    const wait = input.payload ? getClarification(input.payload.waitId) : undefined;
    if (!wait || wait.status !== 'queued' || wait.objectiveRevision !== input.payload?.objectiveRevision) {
      return false;
    }
    if (readCurrentTranscriptId(db, input.conversationId) !== wait.transcriptId) return false;
    if (wait.taskRunId) {
      const runs = new TaskRunRepository();
      const run = runs.get(wait.taskRunId);
      if (!run || run.status !== 'waiting') return false;
      const activeWaits = runs.listActiveWaits(run.taskId).filter((item) => item.taskRunId === run.id);
      if (activeWaits.some((item) => item.condition.clarificationId !== wait.id)) return false;
      resolveTaskWait(wait, { clarificationId: wait.id, resolution: wait.resolution });
      runs.setStatus({
        runId: run.id,
        expectedVersion: run.version,
        from: ['waiting'],
        to: 'running',
        actor: { kind: 'system' },
      });
    } else {
      resolveTaskWait(wait, { clarificationId: wait.id, resolution: wait.resolution });
    }
    const resolved = writeWait({
      ...wait,
      status: 'resolved',
      resolvedAt: Date.now(),
      updatedAt: Date.now(),
    }, wait.version);
    if (!resolved) return false;
    bumpSessionInputRevision(db, wait.conversationId);
    return true;
  });
}

export function consumeClarificationApproval(
  conversationId: string,
  approvalKey: string,
): 'approved' | 'denied' | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  return runSqliteWriteTransaction(() => {
    const state = getSessionInputState(conversationId);
    if (!state.activeInputId) return undefined;
    const input = getSessionInputById(conversationId, state.activeInputId);
    if (input?.kind !== 'clarification_resume' || !input.payload) return undefined;
    const wait = getClarification(input.payload.waitId);
    if (!wait || wait.kind !== 'approval' || wait.approvalKey !== approvalKey || wait.approvalConsumedAt) {
      return undefined;
    }
    const approved = (wait.expiresAt === undefined || wait.expiresAt > Date.now())
      && (wait.decision === 'approve' || wait.decision === 'approve_session');
    writeWait({ ...wait, approvalConsumedAt: Date.now(), updatedAt: Date.now() }, wait.version);
    return approved ? 'approved' : 'denied';
  });
}

export function supersedeActiveClarification(conversationId: string, now = Date.now()): ClarificationWait | undefined {
  return runSqliteWriteTransaction((db) => {
    const wait = getActiveClarification(conversationId);
    if (!wait) return undefined;
    if (wait.status === 'queued') {
      const queued = db.prepare(
        `SELECT id FROM session_inputs
         WHERE conversation_id = ? AND kind = 'clarification_resume'
           AND status = 'queued' AND json_extract(payload_json, '$.waitId') = ?`,
      ).get(conversationId, wait.id) as { id: string } | undefined;
      if (queued) {
        db.prepare(
          `UPDATE session_inputs SET status = 'cancelled', version = version + 1, updated_at_ms = ?
           WHERE id = ? AND status = 'queued'`,
        ).run(now, queued.id);
      }
    }
    const updated = writeWait({
      ...wait,
      status: 'superseded',
      resolution: 'cancelled',
      resolvedAt: now,
      updatedAt: now,
    }, wait.version);
    if (!updated) return undefined;
    resolveTaskWait(updated, { superseded: true });
    cancelTaskRun(updated, 'Task superseded by a newer instruction.', now);
    bumpSessionInputRevision(db, conversationId);
    return updated;
  });
}
