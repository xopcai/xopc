import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

import { TASK_RESULT_DELIVERY_TYPE, TaskResultDeliverySchema, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { archiveSpaceTaskDelivery } from '../space/ingest.js';
import { MEDIA_ARTIFACT_MAX_BYTES, resolveMediaBufferPath } from '../media/store.js';
import { tryParseMediaUri } from '../media/uri.js';
import { appendTranscriptEntry } from '../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { emitSessionTranscriptUpdate } from '../session/transcript-events.js';
import { createLogger } from '../utils/logger.js';
import { getPersonalAgentByConversation } from '../personal-agent/repository.js';
import { enqueuePersonalReply } from '../personal-agent/reply-composer.js';
import { warmPersonalResult } from '../personal-agent/result-reader.js';
import { recordPersonalPerformance } from '../personal-agent/performance.js';
import { personalRequestForTask } from '../personal-agent/request-repository.js';
import { drainPersonalRequestContinuations, drainPersonalRequestResults } from '../personal-agent/request-delivery.js';
import { taskInstructionSequence } from './task-research-result.js';
import { TaskRepository } from './task-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { resolveTaskLocale } from './task-language.js';
import { enqueueTaskChangedEvent } from './task-change-events.js';

const log = createLogger('TaskResultDelivery');

async function materializedArtifact(item: TurnOutcomeDeliverable): Promise<TurnOutcomeDeliverable> {
  // Only immutable published media can cross an Agent workspace boundary.
  const { workspaceRelativePath: _path, thumbnailUrl: _thumbnail, ...artifact } = item;
  if (item.availability !== 'available') return { ...artifact, uri: undefined, shareUrl: undefined, capabilities: [] };
  const media = item.uri ? tryParseMediaUri(item.uri) : null;
  if (media?.bucket === 'outbound' && item.location === 'artifact_store') {
    const file = await lstat(resolveMediaBufferPath(media.id, media.bucket)).catch(() => null);
    if (file?.isFile() && file.size <= MEDIA_ARTIFACT_MAX_BYTES) {
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(resolveMediaBufferPath(media.id, media.bucket))) digest.update(chunk);
      const sha256 = digest.digest('hex');
      if (item.sha256 && item.sha256 !== sha256) return { ...artifact, availability: 'failed', uri: undefined, shareUrl: undefined, capabilities: [] };
      return { ...artifact, sha256, sizeBytes: file.size, shareUrl: undefined,
        capabilities: item.capabilities.filter(capability => capability === 'preview' || capability === 'download') };
    }
    return { ...artifact, availability: 'missing', uri: undefined, shareUrl: undefined, capabilities: [] };
  }
  if (item.kind === 'site' && item.location === 'external_host') {
    try {
      const url = new URL(item.shareUrl ?? item.uri ?? '');
      if (url.protocol === 'https:' && !url.username && !url.password) {
        return { ...artifact, uri: url.href, shareUrl: url.href, capabilities: ['open'] };
      }
    } catch { /* An invalid remote reference is not a published result. */ }
  }
  return { ...artifact, availability: 'failed', uri: undefined, shareUrl: undefined, capabilities: [] };
}

export class TaskResultDeliveryService {
  readonly #repository = new TaskResultDeliveryRepository();

  async drain(notify: (conversationId: string, deliveryId: string) => void, limit = 20): Promise<number> {
    // Stage any completed connected-app Task results into the unified task_result_deliveries outbox first.
    drainPersonalRequestContinuations((conversationId, requestId) => notify(conversationId, requestId));
    drainPersonalRequestResults((conversationId, requestId, deliveryId) => notify(conversationId, deliveryId ?? requestId));
    let delivered = 0;
    for (const row of this.#repository.pending(limit)) {
      try {
        const delivery = TaskResultDeliverySchema.parse(JSON.parse(row.payload_json));
        if (row.status === 'pending') {
          const deliverables = await Promise.all(delivery.outcome.deliverables.map(materializedArtifact));
          const persisted = runSqliteWriteTransaction(db => {
            const current = db.prepare('SELECT status FROM task_result_deliveries WHERE delivery_id = ?')
              .get(row.delivery_id) as { status: string } | undefined;
            if (current?.status !== 'pending') return current?.status === 'delivered';
            const run = new TaskRunRepository().get(delivery.taskRunId);
            const state = new TaskConversationRepository().getState(delivery.taskId);
            const session = db.prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id = ?')
              .get(delivery.conversationId);
            const task = db.prepare('SELECT resolution, latest_contract_version FROM tasks WHERE task_id = ?')
              .get(delivery.taskId) as { resolution: string | null; latest_contract_version: number };
            if (delivery.instructionSequence !== undefined && delivery.instructionSequence !== taskInstructionSequence(delivery.taskId) || !session || !run || !['succeeded', 'failed'].includes(run.status)
              || (delivery.contractVersion !== undefined && delivery.contractVersion !== task.latest_contract_version)
              || (task.resolution && task.resolution !== 'done')
              || new TaskRunRepository().getLatestRoot(delivery.taskId)?.id !== run.id
              || state?.assignmentEpoch !== delivery.assignmentEpoch
              || state.activeConversationId !== run.conversationId) {
              db.prepare("UPDATE task_result_deliveries SET status = 'stale' WHERE delivery_id = ?").run(row.delivery_id);
              return false;
            }
            const available = deliverables.filter(item => item.availability === 'available').length;
            const outcome = { ...delivery.outcome, deliverables,
              status: deliverables.length > 0 && available === 0 ? 'failed' as const : available < deliverables.length
                ? 'partial' as const : delivery.outcome.status };
            const currentTask = new TaskRepository().require(delivery.taskId);
            const zh = resolveTaskLocale(currentTask) === 'zh';
            const statusText = zh
              ? `${delivery.taskTitle}：${outcome.status === 'failed' ? '请求未完成' : outcome.status === 'partial' ? '部分内容已完成'
                : deliverables.length ? '成果已生成' : '结果已返回'}。`
              : `${delivery.taskTitle}: ${outcome.status === 'failed' ? 'Request incomplete' : outcome.status === 'partial' ? 'Partial results ready'
                : deliverables.length ? 'Results ready' : 'Result returned'}.`;
            const personal = getPersonalAgentByConversation(delivery.conversationId);
            if (personal) warmPersonalResult(delivery.conversationId, delivery.deliveryId);
            if (personal && (delivery.text || !outcome.research?.finalText) && !personalRequestForTask(delivery.taskId)) enqueuePersonalReply({ delivery: { ...delivery, outcome },
              report: delivery.text?.trim() || delivery.outcome.summary?.trim() || statusText,
              objective: currentTask.contract?.objective ?? delivery.taskTitle });
            const nonPersonalBody = delivery.text?.trim() || outcome.summary?.trim();
            const content = personal || !nonPersonalBody ? statusText
              : delivery.text === outcome.research?.finalText ? delivery.text : `${statusText}\n\n${nonPersonalBody}`;
            const details = { ...delivery, outcome };
            if (personal) delete details.text;
            const entry = !personal || deliverables.length ? appendTranscriptEntry(delivery.conversationId, {
              role: 'custom', customType: TASK_RESULT_DELIVERY_TYPE, content, display: true,
              details, timestamp: Date.now(),
            }) : undefined;
            db.prepare(`UPDATE task_result_deliveries SET status = 'delivered', payload_json = ?,
              message_entry_id = ?, delivered_at = ? WHERE delivery_id = ?`)
              .run(JSON.stringify({ ...delivery, outcome }), entry?.entry_id ?? null, Date.now(), row.delivery_id);
            archiveSpaceTaskDelivery(db, { ...delivery, outcome }, entry?.entry_id);
            if (deliverables.length && currentTask.phase === 'review') enqueueTaskChangedEvent(db, {
              taskId: currentTask.id, projectId: currentTask.projectId, version: currentTask.version,
              changedFields: ['acceptance', 'receipts'], source: 'runtime',
            });
            return true;
          });
          if (!persisted) continue;
          const saved = getSqliteDatabase().prepare('SELECT message_entry_id, delivered_at FROM task_result_deliveries WHERE delivery_id = ?').get(row.delivery_id);
          if (saved?.message_entry_id && getPersonalAgentByConversation(delivery.conversationId)) {
            recordPersonalPerformance({ phase: 'result_to_chat', conversationId: delivery.conversationId,
              taskId: delivery.taskId, runId: delivery.taskRunId, deliveryId: delivery.deliveryId,
              resultRevision: delivery.resultRevision, contractVersion: delivery.contractVersion,
              instructionSequence: delivery.instructionSequence, assignmentEpoch: delivery.assignmentEpoch,
              durationMs: Math.max(0, Number(saved.delivered_at) - delivery.createdAt), status: 'success' });
          }
        }
        // Persist first. An interrupted publish is retried without another transcript append.
        emitSessionTranscriptUpdate({ conversationId: delivery.conversationId });
        notify(delivery.conversationId, delivery.deliveryId);
        getSqliteDatabase().prepare('UPDATE task_result_deliveries SET notified_at = ? WHERE delivery_id = ?')
          .run(Date.now(), row.delivery_id);
        delivered += 1;
        log.info({ conversationId: delivery.conversationId, taskId: delivery.taskId,
          deliveryId: delivery.deliveryId, durationMs: Date.now() - delivery.createdAt }, 'Task result delivered to main Chat');
      } catch (error) {
        this.#repository.retry(row.delivery_id, error instanceof Error ? error.message : String(error));
        if (row.attempts === 0 || row.attempts === 7) {
          log.warn({ err: error, deliveryId: row.delivery_id }, 'Task result delivery failed');
        }
      }
    }
    return delivered;
  }
}
