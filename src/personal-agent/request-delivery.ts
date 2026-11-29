import { TASK_RESULT_DELIVERY_TYPE, TaskResultDeliverySchema } from '@xopcai/gateway-contract';

import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { appendTranscriptEntry, loadLlmMessagesForSession } from '../storage/sqlite/transcript-repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { emitSessionTranscriptUpdate } from '../session/transcript-events.js';
import { taskInstructionSequence } from '../tasks/task-instruction-sequence.js';
import { finalizedTaskResultId } from '../tasks/task-result-versions.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { TaskConversationRepository } from '../tasks/task-conversation-repository.js';
import { createLogger } from '../utils/logger.js';
import { getPersonalRequest, updatePersonalRequest } from './request-repository.js';
import {
  findLatestWorkerRequestPublicationSequence,
  getConnectionWaitResumeEntryId,
  getPersonalRequestDeliverySnapshot,
  getPersonalRequestNotificationState,
  hasFinalizedTaskResultAtSequence,
  listDeliverablePersonalRequests,
  listPendingContinuationWaits,
  markConnectionWaitResumeNotified,
  markPersonalRequestNotified,
  recordConnectionWaitResumeError,
  recordPersonalRequestDeliveryFailure,
  setConnectionWaitResumeEntryId,
  setPersonalRequestDeliveryEntryId,
  silenceRedundantMainUpdatesForPersonalRequest,
} from './request-delivery-repository.js';
import { PersonalRequestResultSchema, renderPersonalRequestResult } from './request-result.js';
import { getPersonalAgentByConversation } from './repository.js';
import { enqueuePersonalReply } from './reply-composer.js';
import { warmPersonalResult } from './result-reader.js';

const log = createLogger('PersonalRequestDelivery');

/** Closed authorization waits retain their feedback marker for restart-safe delivery. */
export function drainPersonalRequestContinuations(notify?: (conversationId: string, requestId: string) => void): void {
  const rows = listPendingContinuationWaits();
  for (const row of rows) {
    try {
      const request = getPersonalRequest(row.request_id)!;
      const entryId = runSqliteWriteTransaction((db) => {
        if (readCurrentTranscriptId(db, request.conversationId) !== request.transcriptId || request.state === 'cancelled') {
          markConnectionWaitResumeNotified(row.id, Date.now(), db);
          return undefined;
        }
        const storedEntryId = getConnectionWaitResumeEntryId(row.id, db);
        if (storedEntryId) return storedEntryId;
        const content = /[\u3400-\u9fff]/u.test(request.objective)
          ? '连接成功，正在继续处理你的请求。结果会直接发到这里。'
          : 'Connected. Continuing your request; the result will appear here.';
        const entry = appendTranscriptEntry(request.conversationId, {
          role: 'custom',
          customType: 'personal_request_status',
          content,
          details: { requestId: request.requestId, waitId: row.id, taskId: request.taskId },
          display: true,
          timestamp: Date.now(),
        });
        setConnectionWaitResumeEntryId(row.id, entry.entry_id, db);
        return entry.entry_id;
      });
      if (!entryId) continue;
      emitSessionTranscriptUpdate({ conversationId: request.conversationId });
      notify?.(request.conversationId, request.requestId);
      markConnectionWaitResumeNotified(row.id);
    } catch (err) {
      const errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (recordConnectionWaitResumeError(row.id, errorMessage)) {
        log.warn({ err, requestId: row.request_id, waitId: row.id }, 'Connection continuation feedback will retry');
      }
    }
  }
}

/** Stage Task-backed personal results in the shared delivery outbox. */
export function drainPersonalRequestResults(notify?: (conversationId: string, requestId: string, deliveryId?: string) => void): void {
  const rows = listDeliverablePersonalRequests();
  for (const row of rows) {
    try {
      const request = getPersonalRequest(row.request_id)!;
      const run = new TaskRunRepository().getLatestRoot(request.taskId!);
      if (!run || !['succeeded', 'failed', 'cancelled'].includes(run.status)) continue;
      const deliveryId = `personal-request:${request.requestId}${run.retryOfRunId ? `:${run.id}` : ''}`;
      const state = new TaskConversationRepository().getState(request.taskId!);
      const receipt = new TaskRunRepository().getReceipt(run.id);
      runSqliteWriteTransaction((db) => {
        const stored = getPersonalRequestDeliverySnapshot(request.requestId, db);
        if (stored.delivery_entry_id) return;
        if (readCurrentTranscriptId(db, request.conversationId) !== request.transcriptId) {
          updatePersonalRequest(request, { state: run.status === 'succeeded' ? 'completed' : 'failed' });
          markPersonalRequestNotified(request.requestId, Date.now(), db);
          return;
        }
        if (state?.activeConversationId !== run.conversationId) throw new Error('Task execution changed');
        const latestDirection = taskInstructionSequence(run.taskId);
        const publicationSequence = findLatestWorkerRequestPublicationSequence(request.taskId!, run.id, request.requestId, db);
        const outdated = latestDirection > (publicationSequence ?? 0);
        const parsed = !outdated && stored.result_json && stored.result_run_id === run.id
          ? PersonalRequestResultSchema.safeParse(JSON.parse(stored.result_json))
          : undefined;
        const unverifiedDirections = latestDirection > 0
          && !parsed?.success
          && !hasFinalizedTaskResultAtSequence(run.id, state?.assignmentEpoch ?? 0, latestDirection, db);
        const messages = run.conversationId ? loadLlmMessagesForSession(run.conversationId) : [];
        const assistant = messages.filter((message) => message.role === 'assistant').at(-1);
        const fallback = assistant?.role === 'assistant'
          ? assistant.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim()
          : '';
        const adoptionWarning = outdated
          ? 'Supplemental requirements arrived after the saved connected-app result. Their completion is unverified.'
          : unverifiedDirections
            ? 'Adoption of supplemental requirements in this connected-app result is unverified.'
            : '';
        const content = outdated
          ? adoptionWarning
          : parsed?.success
            ? renderPersonalRequestResult(parsed.data)
            : fallback && fallback !== 'NO_REPLY'
              ? fallback
              : receipt?.summary?.trim() || 'Request finished without a readable result.';
        const failed = run.status !== 'succeeded';
        const report = [outdated ? '' : adoptionWarning, content].filter(Boolean).join('\n\n');
        const display = failed ? `查询未完成。\n\n${report}` : report;
        const now = Date.now();
        const delivery = TaskResultDeliverySchema.parse({
          version: 1,
          deliveryId,
          taskId: request.taskId,
          taskRunId: run.id,
          taskResultId: !outdated && !unverifiedDirections ? finalizedTaskResultId(run.id) : undefined,
          taskTitle: request.objective.slice(0, 300),
          conversationId: request.conversationId,
          originTranscriptId: request.transcriptId,
          requestInputId: request.inputId,
          assignmentEpoch: state?.assignmentEpoch ?? 0,
          contractVersion: run.contractVersion,
          instructionSequence: latestDirection,
          outcome: {
            version: 1,
            outcomeId: deliveryId,
            runId: run.id,
            turnId: deliveryId,
            status: failed
              ? 'failed'
              : outdated || unverifiedDirections || (parsed?.success && parsed.data.coverage?.partial)
                ? 'partial'
                : 'succeeded',
            summary: content.slice(0, 2000),
            deliverables: [],
            evidence: [],
            createdAt: new Date(now).toISOString(),
          },
          createdAt: now,
        });
        const personal = getPersonalAgentByConversation(request.conversationId);
        if (personal) warmPersonalResult(request.conversationId, delivery.deliveryId);
        if (personal) enqueuePersonalReply({ delivery, objective: request.objective, requestId: request.requestId, report });
        const entry = personal ? undefined : appendTranscriptEntry(request.conversationId, {
          role: 'custom',
          customType: TASK_RESULT_DELIVERY_TYPE,
          content: display,
          details: delivery,
          display: true,
          timestamp: now,
        });
        updatePersonalRequest(request, { state: run.status === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'completed' });
        if (entry) setPersonalRequestDeliveryEntryId(request.requestId, entry.entry_id, db);
        // The result/composition outbox owns the final reply instead of a second main Agent turn.
        silenceRedundantMainUpdatesForPersonalRequest(run.id, Boolean(receipt?.needsUser), now, db);
      });
      const delivered = getPersonalRequestNotificationState(request.requestId);
      if (delivered.delivery_entry_id && !delivered.notified_at) {
        emitSessionTranscriptUpdate({ conversationId: request.conversationId });
        notify?.(request.conversationId, request.requestId, deliveryId);
        markPersonalRequestNotified(request.requestId);
      }
    } catch (err) {
      recordPersonalRequestDeliveryFailure(
        row.request_id,
        Date.now() + Math.min(60_000, 1000 * 2 ** row.delivery_attempts),
        (err instanceof Error ? err.message : String(err)).slice(0, 500),
      );
      if (row.delivery_attempts === 0 || row.delivery_attempts === 7) {
        log.warn(
          { err, requestId: row.request_id, attempts: row.delivery_attempts + 1 },
          row.delivery_attempts === 7 ? 'Personal request delivery exhausted retries' : 'Personal request delivery will retry',
        );
      }
    }
  }
}
