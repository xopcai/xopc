import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { TaskResultDeliverySchema, type TaskResultDelivery } from '@xopcai/gateway-contract';

import { canAccessConnectorAccount } from '../connectors/account-access.js';
import { connectorPrincipalForSession } from '../connectors/principal.js';
import { resolveMediaReference } from '../media/media-reference.js';
import { getConnectorAccount } from '../storage/sqlite/connector-account-repository.js';
import { getConnectorConnection, getConnectorInstallation } from '../storage/sqlite/connector-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { personalRequestForTask } from './request-repository.js';
import { getCurrentPersonalTranscriptId, isPersonalConversation } from './repository.js';
import type { ResultPreparation, ResultSection } from './result-extraction.js';
import {
  claimResultDocumentPreparation,
  clearDeadOwnerDocumentLease,
  failPendingResultDocumentLease,
  findConversationResultDelivery,
  findPersonalResultDocument,
  findResultDocumentSection,
  findResultSectionContainingOffset,
  getLatestRootRunStatus,
  getMaxOwnerInstructionSequence,
  getResultDeliveryRetrySnapshot,
  getResultDocumentLeaseToken,
  getTaskContractAndResolution,
  hasExactConversationDelivery,
  hasTaskOriginConversationLink,
  listConversationResultMetadataRows,
  listResultDocumentSections,
  listTaskDeliveriesForTranscript,
  readMainSqliteDatabasePath,
  readResultDocumentSubstring,
  releasePendingProcessDocumentLeases,
  requeueExhaustedResultDelivery,
  searchResultDocumentText,
  type PersonalResultDocumentRow,
} from './result-reader-repository.js';

const PARSER_VERSION = 1;
const workers = new Map<string, Worker>();
const shuttingDownWorkers = new WeakSet<Worker>();
const log = createLogger('PersonalResultRead');
let preparationGeneration = 0;
const require = createRequire(import.meta.url);

export interface PersonalResultInput {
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
  const activeTranscriptId = getCurrentPersonalTranscriptId(conversationId);
  if (
    !isPersonalConversation(conversationId)
    || delivery.conversationId !== conversationId
    || !activeTranscriptId
    || !hasTaskOriginConversationLink(delivery.taskId, conversationId)
  ) {
    throw new Error('Result is unavailable in this conversation');
  }
  const request = personalRequestForTask(delivery.taskId);
  if (!request) return;
  const principal = connectorPrincipalForSession(conversationId);
  const account = request.accountId ? getConnectorAccount(request.accountId) : undefined;
  const connection = account?.currentConnectionId ? getConnectorConnection(account.currentConnectionId) : undefined;
  const installation = getConnectorInstallation(`${request.connectorId}-${principal.principalId}`);
  if (
    request.state === 'cancelled'
    || request.transcriptId !== activeTranscriptId
    || !principal.isLocalOwner
    || !installation
    || !connection
    || connection.status !== 'active'
    || account?.connectorId !== request.connectorId
    || !canAccessConnectorAccount(connection, installation, principal.agentId)
    || !canAccessConnectorAccount(connection, installation, request.executorAgentId)
  ) {
    throw new Error('Result account access is no longer available');
  }
}

function resolve(conversationId: string, resultId: string) {
  const row = findConversationResultDelivery(resultId, conversationId);
  if (!row) throw new Error('Result is unavailable in this conversation');
  const delivery = TaskResultDeliverySchema.parse(JSON.parse(row.payload_json));
  assertAccess(conversationId, delivery);
  return { row, delivery };
}

/** A delegated reader must retain the source account's current Agent access restrictions. */
export function assertPersonalResultDelegateAccess(conversationId: string, delivery: TaskResultDelivery, agentId: string): void {
  assertAccess(conversationId, delivery);
  const request = personalRequestForTask(delivery.taskId);
  if (!request) return;
  const principal = connectorPrincipalForSession(conversationId);
  const account = request.accountId ? getConnectorAccount(request.accountId) : undefined;
  const connection = account?.currentConnectionId ? getConnectorConnection(account.currentConnectionId) : undefined;
  const installation = getConnectorInstallation(`${request.connectorId}-${principal.principalId}`);
  if (!connection || !installation || !canAccessConnectorAccount(connection, installation, agentId)) {
    throw new Error('Result account access does not permit this Task executor');
  }
}

export function resolvePersonalResultReference(conversationId: string, resultId: string): TaskResultDelivery {
  return resolve(conversationId, resultId).delivery;
}

/** Resolve an exact result, or the sole delivered result for an owned Task in this transcript. */
export function resolvePersonalHandoffResult(conversationId: string, reference: string): TaskResultDelivery {
  if (hasExactConversationDelivery(conversationId, reference)) {
    return resolvePersonalResultReference(conversationId, reference);
  }
  const rows = listTaskDeliveriesForTranscript(
    reference,
    conversationId,
    getCurrentPersonalTranscriptId(conversationId) ?? '',
  );
  if (rows.length === 1 && rows[0]?.status === 'delivered') {
    return resolvePersonalResultReference(conversationId, rows[0].delivery_id);
  }
  throw new Error('Select a result from personal_result(command="list", taskId) and use its exact resultId. The source is unavailable or has multiple delivered versions.');
}

/** Retry only an exhausted delivery outbox; never reopen execution, parsing, or a historical revision. */
export function retryPersonalResultDelivery(conversationId: string, resultId: string): Record<string, unknown> {
  const { delivery } = resolve(conversationId, resultId);
  return runSqliteWriteTransaction((db) => {
    const task = getTaskContractAndResolution(delivery.taskId, db);
    const latest = getLatestRootRunStatus(delivery.taskId, db);
    if (
      !latest
      || latest.run_id !== delivery.taskRunId
      || !['succeeded', 'failed'].includes(latest.status)
      || (task.resolution && task.resolution !== 'done')
      || (delivery.contractVersion !== undefined && delivery.contractVersion !== task.latest_contract_version)
      || (delivery.instructionSequence !== undefined && delivery.instructionSequence !== getMaxOwnerInstructionSequence(delivery.taskId, db))
    ) {
      return { retryQueued: false, resultId, reason: 'historical_or_changed_requirements', guidance: 'Read this historical result. Do not resend it as the completion of newer or cancelled work.' };
    }
    const row = getResultDeliveryRetrySnapshot(resultId, db);
    if (row.status !== 'failed' && row.notified_at !== -1 && row.reply_attempts < 8 && row.reply_notified_at !== -1) {
      return { retryQueued: false, resultId, reason: 'already_pending_or_delivered' };
    }
    requeueExhaustedResultDelivery(resultId, db);
    return { retryQueued: true, resultId, taskId: delivery.taskId, scope: 'delivery_only', executionRestarted: false };
  });
}

/** Metadata-only directory; no extraction, model calls or file IO on the prompt path. */
export function listPersonalResults(conversationId: string, options: { taskId?: string; limit?: number; offset?: number } = {}) {
  const limit = Math.min(10, Math.max(1, options.limit ?? 5));
  const offset = Math.max(0, options.offset ?? 0);
  const rows = listConversationResultMetadataRows(conversationId, options.taskId, limit + 1, offset);
  const visible = rows.slice(0, limit).flatMap((row) => {
    try {
      assertAccess(conversationId, { taskId: String(row.taskId), conversationId });
      return [{
        resultId: String(row.delivery_id),
        taskId: row.taskId,
        title: String(row.title).slice(0, 200),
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

function launch(input: ResultPreparation): boolean {
  if (workers.size >= 2) return false;
  const entry = new URL('./result-extraction.js', import.meta.url);
  const source = existsSync(fileURLToPath(entry)) ? entry.href : new URL('./result-extraction.ts', import.meta.url).href;
  const worker = new Worker(`
    const { workerData, parentPort } = require('node:worker_threads');
    (async () => {
      const module = workerData.source.endsWith('.ts')
        ? await require(workerData.tsx).tsImport(workerData.source, workerData.source)
        : await import(workerData.source);
      await module.prepareResultDocument(workerData.input);
      parentPort.postMessage('complete');
    })().catch(error => { throw error; });
  `, {
    eval: true,
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256 },
    workerData: { source, ...(source.endsWith('.ts') ? { tsx: require.resolve('tsx/esm/api') } : {}), input },
  });
  const key = `${input.database}:${input.documentId}`;
  workers.set(key, worker);
  const fail = (err?: Error) => {
    if (shuttingDownWorkers.has(worker)) return;
    try {
      if (failPendingResultDocumentLease(input.documentId, input.lease, (err?.message ?? 'Background preparation stopped').slice(0, 500))) {
        log.warn({ err, documentId: input.documentId, phase: 'result_preparation' }, 'Background result preparation stopped');
      }
    } catch { /* A closed database recovers through its lease. */ }
  };
  const timer = setTimeout(() => { fail(); void worker.terminate(); }, 45_000);
  timer.unref();
  worker.once('error', fail);
  worker.once('exit', () => { clearTimeout(timer); workers.delete(key); fail(); });
  worker.unref();
  return true;
}

export async function stopPersonalResultPreparations(): Promise<void> {
  preparationGeneration++;
  for (const worker of workers.values()) shuttingDownWorkers.add(worker);
  try { releasePendingProcessDocumentLeases(process.pid); } catch { /* Startup can recover an expired lease. */ }
  await Promise.all([...workers.values()].map((worker) => worker.terminate()));
  workers.clear();
}

async function prepare(conversationId: string, resultId: string, sourceId: string) {
  const { row, delivery } = resolve(conversationId, resultId);
  const documentId = hash(`${resultId}:${sourceId}:parser:${PARSER_VERSION}`);
  let file: string | undefined;
  let expectedSha256: string | undefined;
  let text: string | undefined;
  let title = delivery.taskTitle;
  let mimeType: string | undefined;
  if (sourceId === 'body') {
    const packet = row.reply_payload_json ? JSON.parse(row.reply_payload_json) as { report?: string; preservedText?: string } : undefined;
    text = delivery.text ?? (packet ? [packet.report, packet.preservedText].filter(Boolean).join('\n\n') : undefined);
    if (!text) return { status: 'unavailable', reason: 'No complete result body was retained. Read an artifact; the summary is not the full result.' };
  } else {
    const artifact = delivery.outcome.deliverables.find((item) => item.artifactId === sourceId);
    if (!artifact || artifact.availability !== 'available' || !artifact.uri?.startsWith('media://')) {
      return { status: 'unavailable', reason: 'No readable published artifact for this source ID' };
    }
    ({ path: file } = await resolveMediaReference(artifact.uri));
    expectedSha256 = artifact.sha256;
    title = artifact.title;
    mimeType = artifact.mimeType;
  }
  const existing = findPersonalResultDocument(documentId);
  if (file) {
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile()) return { status: 'unavailable', reason: 'Published file is missing or is not a regular file' };
    const fingerprint = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    if (existing?.status === 'ready' && fingerprint !== existing.fingerprint) {
      return { status: 'changed', reason: 'Published bytes changed; the indexed version is not current' };
    }
  }
  // Permissions may change while resolving the file.
  resolve(conversationId, resultId);
  if (existing && existing.status !== 'pending') return { ...existing, documentId };
  let ownerAlive = true;
  const owner = getResultDocumentLeaseToken(documentId);
  if (typeof owner === 'string' && /^\d+:/.test(owner)) {
    try { process.kill(Number(owner.split(':')[0]), 0); } catch { ownerAlive = false; }
  }
  if (existing && existing.lease_until > Date.now() && ownerAlive) return { status: 'preparing', preparationId: documentId };
  if (existing && !ownerAlive && typeof owner === 'string') clearDeadOwnerDocumentLease(documentId, owner);
  if (workers.size >= 2) return { status: 'preparing', preparationId: documentId, reason: 'Preparation capacity is busy; retry this same read later' };
  const lease = `${process.pid}:${randomUUID()}`;
  const now = Date.now();
  const claimed = claimResultDocumentPreparation({
    documentId,
    deliveryId: resultId,
    sourceId,
    parserVersion: PARSER_VERSION,
    lease,
    leaseUntil: now + 50_000,
    now,
  });
  if (claimed) launch({ database: readMainSqliteDatabasePath(), documentId, lease, file, expectedSha256, title, mimeType, text });
  return { status: 'preparing', preparationId: documentId };
}

/** Warm only bounded source counts after delivery; never wait for a parser or hold a main conversation lock. */
export function warmPersonalResult(conversationId: string, resultId: string): void {
  const generation = preparationGeneration;
  setImmediate(() => {
    if (generation !== preparationGeneration) return;
    try {
      const { delivery } = resolve(conversationId, resultId);
      const sources = ['body', ...delivery.outcome.deliverables.slice(0, 50).map((item) => item.artifactId)];
      void (async () => {
        for (const sourceId of sources) {
          if (generation !== preparationGeneration) return;
          await prepare(conversationId, resultId, sourceId);
          // Wait outside the foreground path; the first two parsers may still be working.
          while (workers.size >= 2 && generation === preparationGeneration) {
            await new Promise((r) => { const timer = setTimeout(r, 100); timer.unref(); });
          }
        }
      })().catch(() => {});
    } catch { /* A removed/unauthorized target is not warmed. */ }
  });
}

export async function readPersonalResult(conversationId: string, raw: PersonalResultInput): Promise<Record<string, unknown>> {
  if (raw.command === 'list') return listPersonalResults(conversationId, raw);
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
  const current = getTaskContractAndResolution(delivery.taskId);
  const base = {
    ...(delivery.contractVersion === undefined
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
      body: { sourceId: 'body', description: 'Retained execution result, not the composed chat reply' },
      sources: delivery.outcome.deliverables.slice(offset, offset + limit).map((item) => ({
        sourceId: item.artifactId,
        title: item.title.slice(0, 200),
        kind: item.kind,
        availability: item.availability,
        mimeType: item.mimeType,
      })),
      ...(offset + limit < delivery.outcome.deliverables.length ? { nextOffset: offset + limit } : {}),
      guidance: 'Use read/search with sourceId=body or an exact artifact sourceId. Omitted chat text is available here when retained.',
    };
  }
  const prepared = await prepare(conversationId, input.resultId, sourceId);
  if (prepared.status !== 'ready') return { ...base, ...prepared, complete: false };
  const doc = prepared as PersonalResultDocumentRow & { documentId: string };
  if (input.revision && input.revision !== doc.content_revision) throw new Error('Result content revision changed');
  let offset = Math.max(0, input.offset ?? 0);
  const binding = hash(JSON.stringify([input.resultId, sourceId, doc.content_revision, input.command, input.query, input.sectionId]));
  if (input.cursor) {
    if (input.cursor.length > 1024) throw new Error('Invalid result cursor');
    const cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as { binding: string; offset: number };
    if (cursor.binding !== binding || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
      throw new Error('Cursor belongs to a different result, query or revision');
    }
    offset = cursor.offset;
  }
  const cursorAt = (next: number) => Buffer.from(JSON.stringify({ binding, scope, offset: next })).toString('base64url');
  const metadata = {
    ...base,
    revision: doc.content_revision,
    status: 'ready',
    representation: 'extracted_text',
    limitations: JSON.parse(doc.limitations_json) as string[],
    totalChars: doc.length,
  };
  const sectionFromRow = (rowRecord: Record<string, unknown>): ResultSection => ({
    id: String(rowRecord.section_id),
    title: String(rowRecord.title),
    offset: Number(rowRecord.start_offset),
    length: Number(rowRecord.char_length),
    locator: JSON.parse(String(rowRecord.locator_json)),
  });
  if (input.command === 'get') {
    const limit = Math.min(10, input.limit ?? 10);
    const rows = listResultDocumentSections(doc.documentId, limit + 1, offset);
    return {
      ...metadata,
      sections: rows.slice(0, limit).map(sectionFromRow),
      ...(rows.length > limit ? { nextCursor: cursorAt(offset + limit) } : {}),
      complete: rows.length <= limit,
    };
  }
  if (input.command === 'search') {
    const query = input.query?.trim();
    if (!query || [...query].length < 3 || query.length > 500) {
      throw new Error('Search requires 3–500 characters; use read for shorter terms');
    }
    const limit = Math.min(5, Math.max(1, input.limit ?? 5));
    const rows = searchResultDocumentText(doc.documentId, `"${query.replaceAll('"', '""')}"`, limit + 1, offset);
    const items = rows.slice(0, limit).map((searchRow) => {
      const start = Math.max(0, searchRow.text.toLowerCase().indexOf(query.toLowerCase()) - 120);
      const hitOffset = searchRow.offset + [...searchRow.text.slice(0, start)].length;
      return {
        offset: hitOffset,
        text: searchRow.text.slice(start, start + 800),
        section: findResultSectionContainingOffset(doc.documentId, hitOffset),
      };
    });
    return {
      ...metadata,
      query,
      items,
      complete: rows.length <= limit,
      ...(rows.length > limit ? { nextCursor: cursorAt(offset + items.length) } : {}),
    };
  }
  const sectionRow = input.sectionId ? findResultDocumentSection(doc.documentId, input.sectionId) : undefined;
  const section = sectionRow ? sectionFromRow(sectionRow) : undefined;
  if (input.sectionId && !section) throw new Error('Section is unavailable');
  const start = section?.offset ?? 0;
  const length = section?.length ?? doc.length;
  if (offset > length) throw new Error('Offset exceeds source range');
  const count = Math.min(4000, Math.max(1, input.limit ?? 4000), length - offset);
  const text = readResultDocumentSubstring(doc.documentId, start + offset + 1, count);
  const next = offset + [...text].length;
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
