import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';

import { TaskResultDeliverySchema, type TaskResultDelivery } from '@xopcai/gateway-contract';

import { resolveMediaReference } from '../../media/media-reference.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { getCurrentAssistantTranscriptId, isAssistantConversation } from '../../assistant/repository.js';
import { extractResult, type ResultExtractionInput, type ResultSection } from './result-extraction.js';
import { startResultExtraction, type Extraction } from './extraction-worker.js';

export interface TaskResultInput {
  signal?: AbortSignal;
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

// Keep one recent document for paging. Every request rechecks ownership and file identity.
let recent: { key: string; value: Extraction } | undefined;
const pending = new Map<string, Promise<Extraction>>();

export async function readPublishedDocument(input: ResultExtractionInput & { file: string }, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const identity = async () => {
    const info = await lstat(input.file, { bigint: true });
    if (!info.isFile()) throw new Error('Result is not a regular file');
    return { key: [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':'), size: info.size };
  };
  const before = await identity();
  const key = JSON.stringify([input.file, before.key, input.title, input.mimeType, input.expectedSha256]);
  signal?.throwIfAborted();
  if (recent?.key === key) return recent.value;
  let work = pending.get(key);
  if (!work) {
    if (pending.size >= 4) throw new Error('Document parsers are busy. Retry the read shortly.');
    const parse = /\.(?:xlsx?|pdf|docx|pptx)$/i.test(input.title) || input.mimeType === 'application/pdf'
      || before.size > 512n * 1024n;
    work = (parse ? startResultExtraction(input).result : extractResult(input)).then(async value => {
      if (before.key !== (await identity()).key) throw new Error('Result changed during preparation');
      if (!value.unsupported && value.sections.length <= 10_000) {
        recent = { key, value };
        setTimeout(() => { if (recent?.key === key) recent = undefined; }, 30_000).unref();
      }
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
  }
  if (!signal) return work;
  return new Promise<Extraction>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function advance(text: string, index: number, chars: number) {
  while (chars-- > 0 && index < text.length) index += text.codePointAt(index)! > 0xffff ? 2 : 1;
  return index;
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
  input.signal?.throwIfAborted();
  let cursor: { scope: string; binding: string; offset: number; index?: number } | undefined;
  if (input.cursor) {
    if (input.cursor.length > 1024) throw new Error('Invalid result cursor');
    cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'));
    if (cursor?.scope !== scope) throw new Error('Cursor belongs to a different result, query or revision');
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
      extracted = await readPublishedDocument({ file, expectedSha256: artifact.sha256, title: artifact.title, mimeType: artifact.mimeType }, input.signal);
    } catch (err) {
      input.signal?.throwIfAborted();
      return { ...base, status: 'unavailable', reason: err instanceof Error ? err.message : String(err), complete: false };
    }
  }

  input.signal?.throwIfAborted();
  assertAccess(conversationId, delivery);
  if (extracted.unsupported) {
    return { ...base, status: 'unsupported', reason: extracted.reason, complete: false };
  }
  if (input.revision && input.revision !== extracted.revision) {
    throw new Error('Result content revision changed');
  }

  const { text: source, totalChars } = extracted;
  let offset = Math.max(0, input.offset ?? 0);
  const binding = hash(JSON.stringify([input.resultId, sourceId, extracted.revision, input.command, input.query, input.sectionId]));
  if (cursor) {
    if (cursor.index !== undefined && (!Number.isSafeInteger(cursor.index) || cursor.index < 0 || cursor.index > source.length)) {
      throw new Error('Invalid result cursor');
    }
    if (cursor.binding !== binding || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
      throw new Error('Cursor belongs to a different result, query or revision');
    }
    offset = cursor.offset;
  }
  const cursorAt = (next: number, index?: number) => Buffer.from(JSON.stringify({ binding, scope, offset: next, index })).toString('base64url');
  const metadata = {
    ...base,
    revision: extracted.revision,
    status: 'ready',
    representation: 'extracted_text',
    limitations: extracted.limitations,
    totalChars,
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
    if (!query || query.length > 500 || [...query].length < 3) {
      throw new Error('Search requires 3–500 characters; use read for shorter terms');
    }
    const limit = Math.min(5, Math.max(1, input.limit ?? 5));
    const pattern = new RegExp(query.replace(/[.*+?^{}()|[\]\\]/g, '\\$&'), 'giu');
    let index = cursor?.index ?? 0;
    let position = cursor?.index === undefined ? 0 : offset;
    let skip = cursor?.index === undefined ? offset : 0;
    pattern.lastIndex = index;
    const items: Array<{ offset: number; text: string; section?: ResultSection }> = [];
    let nextCursor: string | undefined;
    for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
      if (skip > 0) { skip--; continue; }
      if (items.length === limit) {
        nextCursor = cursorAt(position, index);
        break;
      }
      for (; index < match.index; position++) index += source.codePointAt(index)! > 0xffff ? 2 : 1;
      let start = Math.max(0, index - 120);
      if (start && /[\uDC00-\uDFFF]/.test(source[start]!)) start--;
      items.push({ offset: position, text: source.slice(start, advance(source, start, 800)),
        section: findSectionContainingOffset(extracted.sections, position) });
      index = pattern.lastIndex;
      position += [...match[0]].length;
    }
    return { ...metadata, query, items, complete: !nextCursor, ...(nextCursor ? { nextCursor } : {}) };
  }

  const section = input.sectionId ? extracted.sections.find((s) => s.id === input.sectionId) : undefined;
  if (input.sectionId && !section) throw new Error('Section is unavailable');
  const start = section?.offset ?? 0;
  const length = section?.length ?? totalChars;
  if (offset > length) throw new Error('Offset exceeds source range');
  const count = Math.min(4000, Math.max(1, input.limit ?? 4000), length - offset);
  const index = section ? advance(source, 0, start + offset) : cursor?.index ?? advance(source, 0, offset);
  const end = advance(source, index, count);
  const text = source.slice(index, end);
  const next = offset + count;
  return {
    ...metadata,
    section,
    offset,
    text,
    rangeComplete: next >= length,
    complete: !section && next >= length,
    ...(next < length ? { nextCursor: cursorAt(next, end) } : {}),
  };
}
