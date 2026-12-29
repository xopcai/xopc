import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

import { TASK_RESULT_DELIVERY_TYPE, TaskResultDeliverySchema, type TaskResultDelivery, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { archiveSpaceTaskDelivery } from '../space/ingest.js';
import { MEDIA_ARTIFACT_MAX_BYTES, resolveMediaBufferPath } from '../media/store.js';
import { tryParseMediaUri } from '../media/uri.js';
import { appendTranscriptEntry } from '../storage/sqlite/transcript-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { emitSessionTranscriptUpdate } from '../session/transcript-events.js';
import { createLogger } from '../utils/logger.js';
import {
  defaultTaskAssistantPresentationBridge,
  type AssistantReplyResult,
  type TaskAssistantPresentationBridge,
} from './assistant-presentation-bridge.js';
import { sanitizeTaskResultFileLinks } from './result-reader/result-file-links.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { TaskRepository } from './task-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { resolveTaskLocale } from './task-language.js';
import { enqueueTaskChangedEvent } from './task-change-events.js';
import { promoteEphemeralTaskToDurable } from './task-visibility.js';
import { enqueueTaskProactiveReport, isTaskDelegated } from '../proactive-hub/recurring-task-repository.js';
import type { AssistantResultRelayService } from '../assistant/result-relay-service.js';
import { getExternalAgent } from '../agent/external/session-binding.js';

const log = createLogger('TaskResultDelivery');

const COMPACT_BUBBLE_MAX_CHARS = 100;
const CONCLUSION_PREFIX_RE = /^(?:#{1,6}\s+)?(?:\*\*)?(?:结论|核心结论|摘要|总结|Conclusion|Key\s+finding|Finding|Summary|TL;DR)\s*[:：]\s*(?:\*\*)?/iu;
const GENERIC_RECEIPT_SUMMARY_RE = /^(?:消息已处理|任务执行完成|结果已返回|成果已生成|已完成|Message processed(?: successfully)?|TaskRun completed|Report ready|Done|Completed)[.。!！]?$/iu;

function shouldPreserveInlineText(objective: string, report: string, hasDeliverables: boolean): boolean {
  if (/逐字|原样|全文|完整(?:正文|列表|报告|代码)|列出全部|完整清单|(?:聊天|对话)(?:里|内|中)(?:直接)?(?:贴|发|输出|写|列)|verbatim|exact text|full (?:text|report|list|code)|list all|翻译|translate/iu.test(objective)) {
    return true;
  }
  return /^(?:```|~~~)/mu.test(report)
    && !hasDeliverables
    && (/^(?:```|~~~)/u.test(report.trimStart()) || /代码|脚本|\b(?:code|script|sql)\b/iu.test(objective));
}

function clipCompactBubble(
  raw: string | undefined,
  bridge: TaskAssistantPresentationBridge,
  maxChars = COMPACT_BUBBLE_MAX_CHARS,
): string | undefined {
  if (!raw) return undefined;
  const cleaned = bridge.stripInlineMarkdown(
    sanitizeTaskResultFileLinks(raw)
      .replace(/^#{1,6}\s+/gmu, '')
      .replace(CONCLUSION_PREFIX_RE, ''),
  ).replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) return cleaned;
  const sliced = chars.slice(0, Math.max(1, maxChars - 1)).join('');
  const cut = Math.max(sliced.lastIndexOf('。'), sliced.lastIndexOf('；'), sliced.lastIndexOf('，'), sliced.lastIndexOf('. '), sliced.lastIndexOf('; '));
  if (cut >= Math.floor(maxChars * 0.35)) {
    const ch = sliced[cut];
    return (ch === '。' || ch === '.' ? sliced.slice(0, cut + 1) : `${sliced.slice(0, cut).trimEnd()}…`).trim();
  }
  return `${sliced.trimEnd()}…`;
}

function buildPersonalReplyText(
  delivery: TaskResultDelivery,
  reportText: string,
  objective: string,
  result: AssistantReplyResult | undefined,
  zh: boolean,
  bridge: TaskAssistantPresentationBridge,
): string {
  const cleanReport = sanitizeTaskResultFileLinks(reportText);
  const preserveInline = shouldPreserveInlineText(
    objective,
    cleanReport,
    delivery.outcome.deliverables.some((item) => item.availability === 'available'),
  );
  const hasArtifactCard = !preserveInline && (Boolean(result) || bridge.hasAvailableReportDeliverable(delivery.outcome.deliverables));
  let body: string;
  if (!hasArtifactCard) {
    body = cleanReport || (zh ? '暂时没有可读的结果。' : 'No readable result is available yet.');
  } else {
    const finding = cleanReport.split('\n').find((line) => CONCLUSION_PREFIX_RE.test(line.trim()));
    const summary = delivery.outcome.summary?.trim();
    const usableSummary = summary && !GENERIC_RECEIPT_SUMMARY_RE.test(summary) ? summary : undefined;
    const firstParagraph = cleanReport.replace(/\r\n/g, '\n').split('\n')
      .map((line) => line.trim())
      .find((line) => line && !/^#{1,6}\s+/.test(line) && !/^(?:```|~~~)/.test(line) && !/^\|.+\|$/.test(line));
    const title = result?.displayTitle || delivery.taskTitle;
    body = clipCompactBubble(finding, bridge)
      ?? clipCompactBubble(usableSummary, bridge)
      ?? clipCompactBubble(firstParagraph, bridge)
      ?? (zh ? `已完成《${title}》。` : `Completed "${title}".`);
  }
  if (delivery.outcome.status === 'partial' || delivery.outcome.status === 'failed') {
    const prefix = delivery.outcome.status === 'partial'
      ? (zh ? '这次只完成了部分内容。' : 'Only part of the request was completed. ')
      : (zh ? '这次未能完成请求。' : 'The request could not be completed. ');
    return `${prefix}${body}`;
  }
  return body;
}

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
      return {
        ...artifact,
        sha256,
        sizeBytes: file.size,
        shareUrl: undefined,
        capabilities: item.capabilities.filter((capability) => capability === 'preview' || capability === 'download'),
      };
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
  readonly #assistant: TaskAssistantPresentationBridge;
  readonly #relay?: AssistantResultRelayService;

  constructor(
    assistant: TaskAssistantPresentationBridge = defaultTaskAssistantPresentationBridge,
    options?: { relay?: AssistantResultRelayService },
  ) {
    this.#assistant = assistant;
    this.#relay = options?.relay;
  }

  async drain(notify: (conversationId: string, deliveryId: string) => void | Promise<void>, limit = 20): Promise<number> {
    let delivered = 0;
    for (const row of this.#repository.pending(limit)) {
      let stagedReport: AssistantReplyResult | undefined;
      try {
        const delivery = TaskResultDeliverySchema.parse(JSON.parse(row.payload_json));
        if (row.status === 'pending') {
          // Short-circuit Report Mode BEFORE expensive artifact materialization, report staging, or relay LLM calls.
          if (!isTaskDelegated(delivery.taskId)) {
            runSqliteWriteTransaction((db) => {
              const currentStatus = this.#repository.getStatus(row.delivery_id, db);
              if (currentStatus !== 'pending') return;
              const task = new TaskRepository().get(delivery.taskId);
              const run = new TaskRunRepository().get(delivery.taskRunId);
              const summaryText = delivery.text?.trim() || delivery.outcome.summary?.trim() || delivery.taskTitle;
              enqueueTaskProactiveReport({
                taskId: delivery.taskId,
                taskRunId: delivery.taskRunId,
                ownerId: task?.ownerId ?? 'local-owner',
                kind: run?.status === 'failed' || delivery.outcome.status === 'failed' ? 'failure' : 'result',
                summary: summaryText.slice(0, 4_000),
                payload: {
                  taskTitle: delivery.taskTitle,
                  objective: task?.contract?.objective,
                  outcomeStatus: delivery.outcome.status,
                },
                now: Date.now(),
                db,
              });
              this.#repository.markStale(row.delivery_id, db);
            });
            continue;
          }
          const deliverables = await Promise.all(delivery.outcome.deliverables.map(materializedArtifact));
          const personal = this.#assistant.isAssistantConversation(delivery.conversationId);
          const taskSnapshot = new TaskRepository().get(delivery.taskId);
          const objective = taskSnapshot?.contract?.objective ?? delivery.taskTitle;
          const reportText = delivery.text?.trim() || delivery.outcome.summary?.trim() || '';
          const preserveInline = shouldPreserveInlineText(
            objective,
            reportText,
            deliverables.some((d) => d.availability === 'available'),
          );
          if (personal && reportText && !preserveInline) {
            stagedReport = await this.#assistant.prepareReplyResult({
              delivery: { ...delivery, outcome: { ...delivery.outcome, deliverables } },
              report: reportText,
              objective,
              taskVersion: taskSnapshot?.version ?? 0,
            });
          }

          let voiceRelayText: string | undefined;
          let suppressedByRelay = false;
          if (personal && this.#relay && reportText && !preserveInline) {
            const zh = taskSnapshot ? resolveTaskLocale(taskSnapshot) === 'zh' : /[\u3400-\u9fff]/u.test(reportText);
            const extAgent = taskSnapshot?.delegateAgentId ? getExternalAgent(taskSnapshot.delegateAgentId) : undefined;
            const executorKind = extAgent ? `external:${extAgent.execution.kind}` : 'internal';
            const receipt = new TaskRunRepository().getReceipt(delivery.taskRunId);
            const codeChangesSummary = receipt?.changes?.length
              ? receipt.changes.map((c) => `${c.title}: ${c.summary}`).join('; ').slice(0, 800)
              : undefined;
            const hasArtifactCard = Boolean(stagedReport)
              || this.#assistant.hasAvailableReportDeliverable(deliverables);
            const relayOutcome = await this.#relay.compose({
              delivery: { ...delivery, outcome: { ...delivery.outcome, deliverables } },
              reportText,
              objective,
              originalUserRequest: taskSnapshot?.body?.slice(0, 1_500),
              executorKind,
              hasArtifactCard,
              codeChangesSummary,
              zh,
            });
            if (relayOutcome.mode === 'suppressed') {
              suppressedByRelay = true;
            } else if (relayOutcome.mode === 'voice_relay') {
              voiceRelayText = relayOutcome.text;
            }
          }

          const persisted = runSqliteWriteTransaction((db) => {
            const currentStatus = this.#repository.getStatus(row.delivery_id, db);
            if (currentStatus !== 'pending') return currentStatus === 'delivered';
            const runs = new TaskRunRepository();
            const conversations = new TaskConversationRepository();
            const tasks = new TaskRepository();
            const run = runs.get(delivery.taskRunId);
            const state = conversations.getState(delivery.taskId);
            const hasSession = conversations.hasSessionRow(delivery.conversationId, db);
            const task = tasks.getResolutionAndContractState(delivery.taskId, db);
            if (
              (delivery.instructionSequence !== undefined && delivery.instructionSequence !== taskInstructionSequence(delivery.taskId))
              || !hasSession
              || !task
              || !run
              || !['succeeded', 'failed'].includes(run.status)
              || (delivery.contractVersion !== undefined && delivery.contractVersion !== task.latestContractVersion)
              || (task.resolution && task.resolution !== 'done')
              || runs.getLatestRoot(delivery.taskId)?.id !== run.id
              || state?.assignmentEpoch !== delivery.assignmentEpoch
              || state.activeConversationId !== run.conversationId
            ) {
              this.#repository.markStale(row.delivery_id, db);
              return false;
            }
            const currentTask = tasks.require(delivery.taskId);
            // Secondary atomic Report Mode guard inside the commit transaction in case delegation changed concurrently.
            if (!isTaskDelegated(delivery.taskId, db)) {
              enqueueTaskProactiveReport({
                taskId: delivery.taskId,
                taskRunId: delivery.taskRunId,
                ownerId: currentTask.ownerId ?? 'local-owner',
                kind: run.status === 'failed' ? 'failure' : 'result',
                summary: (reportText || delivery.outcome.summary || delivery.taskTitle).slice(0, 4_000),
                payload: {
                  taskTitle: delivery.taskTitle,
                  objective: currentTask.contract?.objective,
                  outcomeStatus: delivery.outcome.status,
                },
                now: Date.now(),
                db,
              });
              this.#repository.markStale(row.delivery_id, db);
              return false;
            }
            const zh = resolveTaskLocale(currentTask) === 'zh';
            const combinedDeliverables = stagedReport?.attachment
              ? [...deliverables, stagedReport.attachment]
              : deliverables;
            const normalizedDeliverables = personal ? combinedDeliverables.map((item) => {
              const isHtml = item.kind === 'site'
                || item.mimeType?.split(';', 1)[0]?.trim().toLowerCase() === 'text/html'
                || /\.html?$/i.test(item.title);
              if (!isHtml || item.availability !== 'available') return item;
              const title = this.#assistant.isGenericReportFileName(item.title)
                ? this.#assistant.resolveReportTitle({
                  report: reportText,
                  taskTitle: delivery.taskTitle,
                  objective: currentTask.contract?.objective ?? delivery.taskTitle,
                  zh,
                }).fileName
                : item.title;
              return {
                ...item,
                title,
                kind: 'site' as const,
                mimeType: 'text/html',
                sourceFileId: item.sourceFileId ?? `personal-report:${delivery.taskId}`,
              };
            }) : combinedDeliverables;
            const available = normalizedDeliverables.filter((item) => item.availability === 'available').length;
            const outcome = {
              ...delivery.outcome,
              deliverables: normalizedDeliverables,
              status: normalizedDeliverables.length > 0 && available === 0
                ? 'failed' as const
                : available < normalizedDeliverables.length
                  ? 'partial' as const
                  : delivery.outcome.status,
            };
            const statusText = zh
              ? `${delivery.taskTitle}：${outcome.status === 'failed' ? '请求未完成' : outcome.status === 'partial' ? '部分内容已完成'
                : normalizedDeliverables.length ? '成果已生成' : '结果已返回'}。`
              : `${delivery.taskTitle}: ${outcome.status === 'failed' ? 'Request incomplete' : outcome.status === 'partial' ? 'Partial results ready'
                : normalizedDeliverables.length ? 'Results ready' : 'Result returned'}.`;

            if (suppressedByRelay) {
              this.#repository.markStale(row.delivery_id, db);
              return false;
            }
            const updatedDelivery: TaskResultDelivery = { ...delivery, outcome };
            const personalReplyText = personal
              ? (voiceRelayText ?? buildPersonalReplyText(updatedDelivery, reportText || statusText, objective, stagedReport, zh, this.#assistant))
              : undefined;
            const nonPersonalBody = delivery.text?.trim() || outcome.summary?.trim();
            const content = personal
              ? personalReplyText!
              : (!nonPersonalBody ? statusText : `${statusText}\n\n${nonPersonalBody}`);
            const persistedDelivery: TaskResultDelivery = personal
              ? { ...updatedDelivery, text: reportText || personalReplyText }
              : updatedDelivery;
            const details: TaskResultDelivery = personal
              ? { ...updatedDelivery, text: personalReplyText }
              : updatedDelivery;

            const entry = appendTranscriptEntry(delivery.conversationId, {
              role: 'custom',
              customType: TASK_RESULT_DELIVERY_TYPE,
              content,
              display: true,
              details,
              timestamp: Date.now(),
            });
            this.#repository.markDelivered(
              row.delivery_id,
              JSON.stringify(persistedDelivery),
              entry?.entry_id ?? null,
              Date.now(),
              db,
              personalReplyText,
            );
            archiveSpaceTaskDelivery(db, persistedDelivery, entry?.entry_id);
            if (normalizedDeliverables.length > 0) {
              promoteEphemeralTaskToDurable(currentTask.id, 'deliverables_produced', db);
            }
            if (normalizedDeliverables.length && currentTask.phase === 'review') {
              enqueueTaskChangedEvent(db, {
                taskId: currentTask.id,
                projectId: currentTask.projectId,
                version: currentTask.version,
                changedFields: ['acceptance', 'receipts'],
                source: 'runtime',
              });
            }
            return true;
          });
          if (!persisted) {
            await this.#assistant.releaseReplyResult(stagedReport);
            continue;
          }
          const saved = this.#repository.getDeliveredRecord(row.delivery_id);
          if (saved?.messageEntryId && personal) {
            this.#assistant.recordDeliveryPerformance({
              phase: 'result_to_chat',
              conversationId: delivery.conversationId,
              taskId: delivery.taskId,
              runId: delivery.taskRunId,
              deliveryId: delivery.deliveryId,
              resultRevision: delivery.resultRevision,
              contractVersion: delivery.contractVersion,
              instructionSequence: delivery.instructionSequence,
              assignmentEpoch: delivery.assignmentEpoch,
              durationMs: Math.max(0, Number(saved.deliveredAt) - delivery.createdAt),
              status: 'success',
            });
          }
        }
        // Persist first. An interrupted publish is retried without another transcript append.
        emitSessionTranscriptUpdate({ conversationId: delivery.conversationId });
        await notify(delivery.conversationId, delivery.deliveryId);
        this.#repository.markNotified(row.delivery_id, Date.now());
        delivered += 1;
        log.info(
          { conversationId: delivery.conversationId, taskId: delivery.taskId, deliveryId: delivery.deliveryId, durationMs: Date.now() - delivery.createdAt },
          'Task result delivered to main Chat',
        );
      } catch (error) {
        await this.#assistant.releaseReplyResult(stagedReport);
        this.#repository.retry(row.delivery_id, error instanceof Error ? error.message : String(error));
        if (row.attempts === 0 || row.attempts === 7) {
          log.warn({ err: error, deliveryId: row.delivery_id }, 'Task result delivery failed');
        }
      }
    }
    return delivered;
  }
}
