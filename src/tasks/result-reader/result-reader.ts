import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { TaskResultDeliverySchema, type TaskResultDelivery } from '@xopcai/gateway-contract';

import { resolveMediaReference } from '../../media/media-reference.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { getCurrentAssistantTranscriptId, isAssistantConversation } from '../../assistant/repository.js';
import { extractResult, type ResultSection } from './result-extraction.js';

export interface TaskResultInput {
  command: 'list' | 'get' | 'read' | 'search';
  resultId?: string;
  taskId?: string;
  sourceId?: string;
  revision?: string;
  sectionId?: string;
  offset?: number;
  limit?: number;
  query?: string;
  cursor?: string;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function assertAccess(conversationId: string, delivery: Pick<TaskResultDelivery, 'taskId' | 'conversationId'>): void {
  const activeTranscriptId = getCurrentAssistantTranscriptId(conversationId);
  const owned = Boolean(getSqliteDatabase().prepare(
    'SELECT 1 FROM task_origin_links WHERE task_id = ? AND conversation_id = ?',
  ).get(delivery.taskId, conversationId));
  if (!isAssistantConversation(conversationId) || delivery.conversationId !== conversationId || !activeTranscriptId || !owned) {
    throw new Error('Result is unavailable in this conversation');
  }
}

function findDeliveryRow(resultId: string, conversationId: string, db: DatabaseSync = getSqliteDatabase()) {
  return db.prepare(`
    SELECT delivery_id, payload_json, reply_payload_json, status
    FROM task_result_deliveries
    WHERE delivery_id = ? AND conversation_id = ?
  `).get(resultId, conversationId) as {
    delivery_id: string;
    payload_json: string;
    reply_payload_json: string | null;
    status: string;
  } | undefined;
}

function resolve(conversationId: string, resultId: string) {
  const row = findDeliveryRow(resultId, conversationId);
  if (!row) throw new Error('Result is unavailable in this conversation');
  const delivery = TaskResultDeliverySchema.parse(JSON.parse(row.payload_json));
  assertAccess(conversationId, delivery);
  return { row, delivery };
}

function getMaxOwnerInstructionSequence(taskId: string, db: DatabaseSync = getSqliteDatabase()): number {
  const row = db.prepare(`
    SELECT COALESCE(MAX(sequence), 0) AS seq
    FROM task_collaboration_entries
    WHERE task_id = ? AND author_kind IN ('main_agent', 'user') AND kind IN ('answer', 'instruction')
  `).get(taskId) as { seq: number } | undefined;
  return Number(row?.seq ?? 0);
}

export function assertTaskResultDelegateAccess(conversationId: string, delivery: TaskResultDelivery, _agentId: string): void {
  assertAccess(conversationId, delivery);
}

export function resolveTaskResultReference(conversationId: string, resultId: string): TaskResultDelivery {
  return resolve(conversationId, resultId).delivery;
}

/** Resolve an exact result, or the sole delivered result for an owned Task in this transcript. */
export function resolveTaskHandoffResult(conversationId: string, reference: string): TaskResultDelivery {
  const exact = findDeliveryRow(reference, conversationId);
  if (exact) {
    if (exact.status === 'stale') throw new Error('Selected result is stale');
    return resolveTaskResultReference(conversationId, reference);
  }
  const activeTranscriptId = getCurrentAssistantTranscriptId(conversationId) ?? '';
  const rows = getSqliteDatabase().prepare(`
    SELECT delivery_id, status
    FROM task_result_deliveries
    WHERE conversation_id = ?
      AND json_extract(payload_json, '$.taskId') = ?
      AND json_extract(payload_json, '$.originTranscriptId') = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(conversationId, reference, activeTranscriptId) as Array<{ delivery_id: string; status: string }>;
  if (rows.length === 1 && rows[0]?.status === 'delivered') {
    return resolveTaskResultReference(conversationId, rows[0].delivery_id);
  }
  throw new Error('Select a result from delegate_task(command="read_result", resultAction="list", taskId) and use its exact resultId. The source is unavailable or has multiple delivered versions.');
}

/** Retry only an exhausted delivery outbox; never reopen execution or a historical revision. */
export function retryTaskResultDelivery(conversationId: string, resultId: string): Record<string, unknown> {
  const { delivery } = resolve(conversationId, resultId);
  return runSqliteWriteTransaction((db) => {
    const task = db.prepare('SELECT latest_contract_version, resolution FROM tasks WHERE task_id = ?')
      .get(delivery.taskId) as { latest_contract_version: number; resolution: string | null } | undefined;
    const latest = db.prepare(
      'SELECT run_id, status FROM task_runs WHERE task_id = ? AND parent_run_id IS NULL ORDER BY queued_at DESC, rowid DESC LIMIT 1',
    ).get(delivery.taskId) as { run_id: string; status: string } | undefined;
    if (
      !task
      || !latest
      || latest.run_id !== delivery.taskRunId
      || !['succeeded', 'failed'].includes(latest.status)
      || (task.resolution && task.resolution !== 'done')
      || (delivery.contractVersion !== undefined && delivery.contractVersion !== task.latest_contract_version)
      || (delivery.instructionSequence !== undefined && delivery.instructionSequence !== getMaxOwnerInstructionSequence(delivery.taskId, db))
    ) {
      return {
        retryQueued: false,
        resultId,
        reason: 'historical_or_changed_requirements',
        guidance: 'Read this historical result. Do not resend it as the completion of newer or cancelled work.',
      };
    }
    const row = db.prepare(
      'SELECT status, notified_at, reply_attempts, reply_notified_at FROM task_result_deliveries WHERE delivery_id = ?',
    ).get(resultId) as { status: string; notified_at: number | null; reply_attempts: number; reply_notified_at: number | null };
    if (row.status !== 'failed' && row.notified_at !== -1 && row.reply_attempts < 8 && row.reply_notified_at !== -1) {
      return { retryQueued: false, resultId, reason: 'already_pending_or_delivered' };
    }
    const now = Date.now();
    db.prepare(`
      UPDATE task_result_deliveries
      SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
          attempts = 0,
          notified_at = CASE WHEN notified_at = -1 THEN NULL ELSE notified_at END,
          next_attempt_at = ?,
          reply_attempts = 0,
          reply_notified_at = CASE WHEN reply_notified_at = -1 THEN NULL ELSE reply_notified_at END
      WHERE delivery_id = ?
    `).run(now, resultId);
    return { retryQueued: true, resultId, taskId: delivery.taskId, scope: 'delivery_only', executionRestarted: false };
  });
}

/** Metadata-only directory; no extraction, model calls, or file IO on the prompt path. */
export function listTaskResults(conversationId: string, options: { taskId?: string; limit?: number; offset?: number } = {}) {
  const limit = Math.min(10, Math.max(1, options.limit ?? 5));
  const offset = Math.max(0, options.offset ?? 0);
  const db = getSqliteDatabase();
  const rows = (options.taskId
    ? db.prepare(`
      SELECT delivery_id, status AS deliveryState,
             json_extract(payload_json, '$.taskId') AS taskId,
             json_extract(payload_json, '$.taskTitle') AS title,
             json_extract(payload_json, '$.taskRunId') AS runId,
             json_extract(payload_json, '$.assignmentEpoch') AS assignmentEpoch,
             json_extract(payload_json, '$.outcome.outcomeId') AS outcomeId,
             json_extract(payload_json, '$.outcome.status') AS status,
             json_extract(payload_json, '$.resultRevision') AS resultRevision,
             json_extract(payload_json, '$.previousResultId') AS previousResultId,
             created_at AS createdAt
      FROM task_result_deliveries
      WHERE conversation_id = ? AND json_extract(payload_json, '$.taskId') = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?
    `).all(conversationId, options.taskId, limit + 1, offset)
    : db.prepare(`
      SELECT delivery_id, status AS deliveryState,
             json_extract(payload_json, '$.taskId') AS taskId,
             json_extract(payload_json, '$.taskTitle') AS title,
             json_extract(payload_json, '$.taskRunId') AS runId,
             json_extract(payload_json, '$.assignmentEpoch') AS assignmentEpoch,
             json_extract(payload_json, '$.outcome.outcomeId') AS outcomeId,
             json_extract(payload_json, '$.outcome.status') AS status,
             json_extract(payload_json, '$.resultRevision') AS resultRevision,
             json_extract(payload_json, '$.previousResultId') AS previousResultId,
             created_at AS createdAt
      FROM task_result_deliveries
      WHERE conversation_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?
    `).all(conversationId, limit + 1, offset)) as Array<Record<string, unknown>>;

  const visible = rows.slice(0, limit).flatMap((row) => {
    try {
      assertAccess(conversationId, { taskId: String(row.taskId), conversationId });
      return [{
        resultId: String(row.delivery_id),
        taskId: row.taskId,
        title: String(row.title ?? '').slice(0, 200),
        runId: row.runId,
        status: row.status,
        deliveryState: row.deliveryState,
        baselineVersion: `${row.runId}:${row.assignmentEpoch}:${row.outcomeId}`,
        resultRevision: row.resultRevision ?? 1,
        previousResultId: row.previousResultId,
        createdAt: row.createdAt,
      }];
    } catch {
      return [];
    }
  });
  return { items: visible, ...(rows.length > limit ? { nextOffset: offset + limit } : {}), offset };
}

function findSectionContainingOffset(sections: readonly ResultSection[], offset: number): ResultSection | undefined {
  return sections.find((section) => offset >= section.offset && offset < section.offset + section.length) ?? sections[0];
}

export async function readTaskResult(conversationId: string, raw: TaskResultInput): Promise<Record<string, unknown>> {
  if (raw.command === 'list') return listTaskResults(conversationId, raw);
  const input = { ...raw };
  if (!input.resultId) throw new Error('resultId is required; use list to discover results');
  const { delivery, row } = resolve(conversationId, input.resultId);
  const sourceId = input.sourceId ?? 'body';
  const scope = hash(JSON.stringify([input.resultId, sourceId, input.command, input.query, input.sectionId]));
  if (input.cursor) {
    if (input.cursor.length > 1024) throw new Error('Invalid result cursor');
    const cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as { scope: string };
    if (cursor.scope !== scope) throw new Error('Cursor belongs to a different result, query or revision');
  }
  const current = getSqliteDatabase().prepare('SELECT latest_contract_version FROM tasks WHERE task_id = ?')
    .get(delivery.taskId) as { latest_contract_version: number } | undefined;
  const base = {
    ...(delivery.contractVersion === undefined || !current
      ? {}
      : {
          currentRequirementsSatisfied:
            delivery.contractVersion === current.latest_contract_version
            && delivery.outcome.status === 'succeeded'
            && delivery.instructionSequence === getMaxOwnerInstructionSequence(delivery.taskId),
        }),
    deliveryState: row.status,
    resultId: input.resultId,
    taskId: delivery.taskId,
    runId: delivery.taskRunId,
    sourceId,
  };

  if (input.command === 'get' && !input.sourceId) {
    const offset = input.offset ?? 0;
    const limit = Math.min(10, input.limit ?? 10);
    return {
      ...base,
      status: delivery.outcome.status,
      baselineVersion: `${delivery.taskRunId}:${delivery.assignmentEpoch}:${delivery.outcome.outcomeId}`,
      resultRevision: delivery.resultRevision ?? 1,
      previousResultId: delivery.previousResultId,
      contractVersion: delivery.contractVersion,
      instructionSequence: delivery.instructionSequence,
      adoption: delivery.adoption?.slice(offset, offset + limit),
      ...(delivery.adoption && offset + limit < delivery.adoption.length ? { nextAdoptionOffset: offset + limit } : {}),
      body: { sourceId: 'body', description: 'Retained execution result' },
      sources: delivery.outcome.deliverables.slice(offset, offset + limit).map((item) => ({
        sourceId: item.artifactId,
        title: item.title.slice(0, 200),
        kind: item.kind,
        availability: item.availability,
        mimeType: item.mimeType,
      })),
      ...(offset + limit < delivery.outcome.deliverables.length ? { nextOffset: offset + limit } : {}),
      guidance: 'Use read/search with sourceId=body or an exact artifact sourceId.',
    };
  }

  let extracted: Awaited<ReturnType<typeof extractResult>>;
  if (sourceId === 'body') {
    let packet: { report?: string; preservedText?: string } | undefined;
    if (row.reply_payload_json) {
      try {
        packet = JSON.parse(row.reply_payload_json) as { report?: string; preservedText?: string };
      } catch {
        packet = undefined;
      }
    }
    const bodyText = delivery.text?.trim()
      ? delivery.text
      : (packet ? [packet.report, packet.preservedText].filter(Boolean).join('\n\n') : undefined);
    if (!bodyText) {
      return { ...base, status: 'unavailable', reason: 'No complete result body was retained. Read an artifact instead.', complete: false };
    }
    extracted = await extractResult({ title: `${delivery.taskTitle || 'result'}.md`, mimeType: 'text/markdown', text: bodyText });
  } else {
    const artifact = delivery.outcome.deliverables.find((item) => item.artifactId === sourceId);
    if (!artifact || artifact.availability !== 'available' || !artifact.uri?.startsWith('media://')) {
      return { ...base, status: 'unavailable', reason: 'No readable published artifact for this source ID', complete: false };
    }
    const { path: file } = await resolveMediaReference(artifact.uri);
    try {
      extracted = await extractResult({ file, expectedSha256: artifact.sha256, title: artifact.title, mimeType: artifact.mimeType });
    } catch (err) {
      return { ...base, status: 'unavailable', reason: err instanceof Error ? err.message : String(err), complete: false };
    }
  }

  if (extracted.unsupported) {
    return { ...base, status: 'unsupported', reason: extracted.reason, complete: false };
  }
  if (input.revision && input.revision !== extracted.revision) {
    throw new Error('Result content revision changed');
  }

  const chars = Array.from(extracted.text);
  let offset = Math.max(0, input.offset ?? 0);
  const binding = hash(JSON.stringify([input.resultId, sourceId, extracted.revision, input.command, input.query, input.sectionId]));
  if (input.cursor) {
    const cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as { binding: string; offset: number };
    if (cursor.binding !== binding || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
      throw new Error('Cursor belongs to a different result, query or revision');
    }
    offset = cursor.offset;
  }
  const cursorAt = (next: number) => Buffer.from(JSON.stringify({ binding, scope, offset: next })).toString('base64url');
  const metadata = {
    ...base,
    revision: extracted.revision,
    status: 'ready',
    representation: 'extracted_text',
    limitations: extracted.limitations,
    totalChars: chars.length,
  };

  if (input.command === 'get') {
    const limit = Math.min(10, input.limit ?? 10);
    const slice = extracted.sections.slice(offset, offset + limit);
    return {
      ...metadata,
      sections: slice,
      ...(offset + limit < extracted.sections.length ? { nextCursor: cursorAt(offset + limit) } : {}),
      complete: offset + limit >= extracted.sections.length,
    };
  }

  if (input.command === 'search') {
    const query = input.query?.trim();
    if (!query || [...query].length < 3 || query.length > 500) {
      throw new Error('Search requires 3–500 characters; use read for shorter terms');
    }
    const limit = Math.min(5, Math.max(1, input.limit ?? 5));
    const lowerText = extracted.text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const matches: Array<{ offset: number; text: string; section?: ResultSection }> = [];
    let searchFrom = 0;
    while (searchFrom < lowerText.length) {
      const idx = lowerText.indexOf(lowerQuery, searchFrom);
      if (idx === -1) break;
      const start = Math.max(0, idx - 120);
      const hitOffset = Array.from(extracted.text.slice(0, idx)).length;
      matches.push({
        offset: hitOffset,
        text: extracted.text.slice(start, start + 800),
        section: findSectionContainingOffset(extracted.sections, hitOffset),
      });
      searchFrom = idx + lowerQuery.length;
    }
    const page = matches.slice(offset, offset + limit);
    return {
      ...metadata,
      query,
      items: page,
      complete: offset + limit >= matches.length,
      ...(offset + limit < matches.length ? { nextCursor: cursorAt(offset + page.length) } : {}),
    };
  }

  const section = input.sectionId ? extracted.sections.find((s) => s.id === input.sectionId) : undefined;
  if (input.sectionId && !section) throw new Error('Section is unavailable');
  const start = section?.offset ?? 0;
  const length = section?.length ?? chars.length;
  if (offset > length) throw new Error('Offset exceeds source range');
  const count = Math.min(4000, Math.max(1, input.limit ?? 4000), length - offset);
  const text = chars.slice(start + offset, start + offset + count).join('');
  const next = offset + count;
  return {
    ...metadata,
    section,
    offset,
    text,
    rangeComplete: next >= length,
    complete: !section && next >= length,
    ...(next < length ? { nextCursor: cursorAt(next) } : {}),
  };
}
