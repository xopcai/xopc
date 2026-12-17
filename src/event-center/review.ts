import { TaskCreateRequestSchema } from '@xopcai/gateway-contract';
import { z } from 'zod';
import type { ReviewOutput } from '../review/review-types.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { TaskApplicationService } from '../tasks/task-application-service.js';
import { taskVisibilityContext } from '../tasks/task-visibility.js';
import { wakeDeliveryAfterCommit } from './changes.js';
import { fingerprint, readers, type Snapshot } from './followups.js';
import { hasReviewAccess } from './followupCapabilities.js';
import { recordEvidence } from './resources.js';

interface Target {
  id: string;
  transcript_id: string;
  conversation_id: string;
  purpose: string;
  resource: string;
  subscription_id: string;
}
const request = z.strictObject({ review: z.strictObject({ scope: z.string().trim().min(1).max(200) }) });
const output = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  covered: z.array(z.string()),
  findings: z
    .array(
      z.strictObject({
        title: z.string(),
        body: z.string(),
        priority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
        filePath: z.string(),
      }),
    )
    .max(20),
});
export function reviewReader(row: Target) {
  const reader = readers.get(row.resource);
  if (!reader || !hasReviewAccess(row.subscription_id, row.resource)) return;
  return reader;
}
export function invalidateDrafts(resource: string, state: Snapshot) {
  const current = state.threads
    .filter((t) => state.open && !t.answered && !t.resolved)
    .map((t) => [t.id, draftTarget(state, t.id)]);
  db()
    .prepare(
      `UPDATE subscription_drafts SET state='stale' WHERE resource=? AND state='active' AND NOT EXISTS(
 SELECT 1 FROM json_each(?) x WHERE json_extract(x.value,'$[0]')=target AND json_extract(x.value,'$[1]')=version)`,
    )
    .run(resource, JSON.stringify(current));
}
export function draftTarget(state: Snapshot, thread: string) {
  const target = state.threads.find((t) => t.id === thread);
  if (!target || target.resolved || target.answered || !state.open) throw new Error('Unavailable discussion');
  return fingerprint([state.head, state.base, target.root, target.version, target.contentHash]);
}
export function reviewJob(row: Target) {
  return db().prepare('SELECT * FROM subscription_reviews WHERE batch_id=?').get(row.id);
}
function prior(row: Target) {
  return db()
    .prepare(
      `SELECT r.head,r.base,r.scope,r.result FROM subscription_reviews r
 JOIN event_resource_receipts e ON e.id=r.id AND e.relation='processed' AND e.revision=r.head
 JOIN subscription_batches b ON b.id=r.batch_id
 JOIN conversation_subscriptions s ON s.id=b.subscription_id AND s.revision=b.revision AND s.state='active'
 WHERE e.transcript_id=? AND e.resource=? AND e.purpose=? AND s.id=? AND b.partition_id=(SELECT partition_id FROM subscription_batches WHERE id=?)
 AND b.state IN ('silent','recorded','published','answered','waiting_user','inbox')
 AND json_extract(r.result,'$.coverage')='complete' ORDER BY e.created DESC LIMIT 1`,
    )
    .get(row.transcript_id, row.resource, row.purpose, row.subscription_id, row.id);
}
export function reviewContext(row: Target, snapshot: Snapshot) {
  const previous = prior(row),
    job = reviewJob(row);
  if (job && (job.head !== snapshot.head || job.base !== snapshot.base || !snapshot.open))
    throw new Error('Review obsolete');
  return {
    snapshot: { ...snapshot, threads: snapshot.threads.map(({ replies: _replies, ...item }) => item) },
    previous: previous
      ? { head: previous.head, base: previous.base, scope: previous.scope, result: JSON.parse(String(previous.result)) }
      : undefined,
    reviewResult: job?.result ? JSON.parse(String(job.result)) : undefined,
    mayRequestReview: !job && snapshot.open,
  };
}
export function requestReview(row: Target, state: Snapshot, raw: string, assertCurrent: () => void) {
  const req = request.safeParse(JSON.parse(raw));
  if (!req.success) return false;
  if (!state.open || reviewJob(row)) throw new Error('Review unavailable');
  const scope = req.data.review.scope;
  const id = fingerprint([row.id, state.head, state.base, scope]);
  write((conn) => {
    assertCurrent();
    const taskId = captureReviewTask(
      row.conversation_id,
      'event-review:' + id,
      'Read-only review ' + state.head.slice(0, 10),
    );
    conn
      .prepare('INSERT INTO subscription_reviews(id,batch_id,task_id,head,base,scope) VALUES(?,?,?,?,?,?)')
      .run(id, row.id, taskId, state.head, state.base, scope);
    conn.prepare("UPDATE subscription_batches SET state='waiting_task',lease=NULL,attempt=0 WHERE id=?").run(row.id);
    wakeDeliveryAfterCommit();
  });
  return true;
}

export async function runReview(
  row: Target,
  state: Snapshot,
  run: (content: string) => Promise<string>,
  signal: AbortSignal,
  assertCurrent: () => void,
) {
  const job = reviewJob(row),
    reader = reviewReader(row);
  if (!job || job.result || !reader) return false;
  if (state.head !== job.head || state.base !== job.base || !state.open) throw new Error('Revision changed');
  const previous = prior(row);
  const old = previous?.base === state.base && previous.scope === job.scope ? String(previous.head) : undefined;
  const delta = await reader.changes(state, old, signal);
  const incremental =
    !!old && delta.previousIsAncestor && JSON.parse(String(previous!.result)).mergeBase === delta.mergeBase;
  const changes = incremental ? delta.changed : delta.files.map((f) => f.path);
  const content = JSON.stringify({
    reviewTask: {
      scope: job.scope,
      head: state.head,
      base: state.base,
      mergeBase: delta.mergeBase,
      from: incremental ? old : null,
      changed: changes,
      previous: incremental ? JSON.parse(String(previous!.result)) : undefined,
      files: delta.files,
    },
  });
  if (content.length > 60000 || !delta.files.length) throw new Error('Snapshot unsupported');
  assertCurrent();
  const response = output.parse(JSON.parse(await run(content)));
  const paths = new Set(delta.files.map((f) => f.path));
  if ([...response.covered, ...response.findings.map((f) => f.filePath)].some((f) => !paths.has(f)))
    throw new Error('Unknown path');
  const complete = delta.complete && Array.from(paths).every((p) => response.covered.includes(p));
  const review: ReviewOutput = {
    type: 'review',
    target: row.resource + '@' + state.head,
    summary: response.summary,
    findings: response.findings,
    overallCorrectness: 'unknown',
    overallExplanation: response.summary,
    generatedAt: Date.now(),
    source: 'model',
  };
  const result = JSON.stringify({
    review,
    coverage: complete ? 'complete' : 'partial',
    covered: response.covered,
    mergeBase: delta.mergeBase,
    from: incremental ? old : null,
  });
  const current = await reader.snapshot(signal);
  if (!current.open || current.head !== state.head || current.base !== state.base) throw new Error('Review obsolete');
  write((conn) => {
    assertCurrent();
    conn
      .prepare('UPDATE subscription_reviews SET ancestor=?,result=?,completed=? WHERE id=?')
      .run(incremental ? old : null, result, Date.now(), job.id);
    if (
      !conn
        .prepare(
          "UPDATE tasks SET phase='closed',resolution='done',closed_at=?,updated_at=?,version=version+1 WHERE task_id=? AND phase='backlog'",
        )
        .run(Date.now(), Date.now(), job.task_id).changes
    )
      throw new Error('Task cancelled');
    if (complete)
      recordEvidence({
        id: String(job.id),
        transcript: row.transcript_id,
        resource: row.resource,
        purpose: row.purpose,
        revision: state.head,
        relation: 'processed',
      });
    conn.prepare("UPDATE subscription_batches SET state='open',lease=NULL,attempt=0 WHERE id=?").run(row.id);
    wakeDeliveryAfterCommit();
  });
  return true;
}

export function captureReviewTask(conversationId: string, key: string, title: string) {
  const task = new TaskApplicationService().create(
    TaskCreateRequestSchema.parse({
      idempotencyKey: key,
      title: title,
      originConversationId: conversationId,
      contract: {
        objective: 'Review the frozen diff without external actions.',
        expectedOutputs: ['Findings'],
        acceptanceCriteria: ['Verified file coverage'],
        constraints: ['Read only'],
        approvalRequired: [],
        assumptions: [],
        risks: [],
        outputDestinations: [],
      },
      context: [taskVisibilityContext('ephemeral')],
      activation: { mode: 'capture', phase: 'backlog' },
    }),
    { kind: 'system', id: 'event-review' },
    { linkRunningOriginInput: false, subscriptionReview: true },
  );
  if (!task.ok) throw new Error('Task unavailable');
  return task.model.task.id;
}
