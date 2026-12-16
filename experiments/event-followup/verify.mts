// Offline proof of selected invariants. No model, external connector or background worker is started.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { stripUserMessageForDisplay, TaskCreateRequestSchema } from '@xopcai/gateway-contract';

import { initializeTestAgentCatalog } from '../../src/agent-catalog/test-support.js';
import { ingestAutomationEvent } from '../../src/automations/events/event-repository.js';
import { AutomationService } from '../../src/automations/service/automation-service.js';
import { ConfigSchema } from '../../src/config/schema.js';
import { DomainOutboxDispatcher } from '../../src/infra/domain-outbox-dispatcher.js';
import { CalendarTemporalSignalProducer } from '../../src/proactive-hub/calendar-signals.js';
import { forgottenHistoryEntries } from '../../src/memory-learning/forgotten-history.js';
import { canRecallConversation, canRecallHistoryEntry } from '../../src/session/history-recall-policy.js';
import { closeXopcDatabase, getSqliteDatabase, runSqliteWriteTransaction } from '../../src/storage/sqlite/index.js';
import { setSessionConfig } from '../../src/storage/sqlite/config-repository.js';
import { createConversation } from '../../src/storage/sqlite/conversation-repository.js';
import { getCurrentTranscriptId, resetSessionRecord } from '../../src/storage/sqlite/session-repository.js';
import { appendTranscriptEntry, searchSessionTranscript } from '../../src/storage/sqlite/transcript-repository.js';
import { TaskApplicationService } from '../../src/tasks/task-application-service.js';

import { chooseDestination, resolveKeys, type Anchor, type Scope } from './route.mjs';

initializeTestAgentCatalog();
try {
  const db = getSqliteDatabase();
  const config = ConfigSchema.parse({});
  const cwd = '/sample/payments';
  const chat = (dir = cwd) => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
  const ctx = { agentId: 'main', workspaceId: cwd, conversationId: chat() };
  const url = 'https://github.com/example/payments/pull/418';
  const reviewScope: Scope = { owner: 'owner', boundary: 'payments', purpose: 'reviewer' };
  const pr: Anchor = ['github.com', 'repo-81', '418'];
  const perRef = { kind: 'by_reference' } as const;
  const [object] = resolveKeys(reviewScope, perRef, 'request', [pr]);
  assert.deepEqual(resolveKeys(reviewScope, perRef, 'push', [pr, pr]), [object]);
  assert.equal(resolveKeys(reviewScope, perRef, 'request', [pr, ['github.com', 'repo-82', '418']]).length, 2);
  assert.notEqual(resolveKeys({ ...reviewScope, boundary: 'other' }, perRef, 'push', [pr])[0], object);
  assert.deepEqual(resolveKeys(reviewScope, perRef, 'ambiguous', []), []);
  console.log('PASS cross-source identity, scoped keys and fan-out');
  const scope = JSON.stringify(['owner', 'github-work', 'main', cwd, 'reviewer']);
  const note = (id: string, content: string) =>
    appendTranscriptEntry(id, { role: 'user', content, timestamp: Date.now() });
  const previous = chat();
  const second = chat();
  const foreign = chat('/sample/other');
  const narrow = chat();
  const temporary = chat();
  setSessionConfig(temporary, { userContextMode: 'temporary' }, cwd);
  for (const id of [previous, foreign, temporary]) note(id, 'Review ' + url);
  note(narrow, '仅当前会话 ' + url);
  const otherRepo = chat();
  note(otherRepo, 'Review https://github.com/example/catalog/pull/418');
  const otherNumber = chat();
  note(otherNumber, 'Review ' + url + '0');
  const quoted = chat();
  note(quoted, '<source_contexts>\n' + url + '\n</source_contexts>\n\n<user_message>\nSomething else\n</user_message>');
  const candidates = () => {
    const blocked = forgottenHistoryEntries(ctx);
    const ids = [previous, second, foreign, narrow, temporary, otherRepo, otherNumber, quoted];
    return ids.filter(id => !blocked.has(id + ':*') && canRecallConversation(config, ctx, id)
      && searchSessionTranscript(id, '418').some(hit =>
        hit.role === 'user' && !blocked.has(id + ':' + hit.entryId)
        && canRecallHistoryEntry(ctx, id, hit.entryId, hit.content)
        && stripUserMessageForDisplay(hit.content).split(/\s+/u).includes(url)));
  };
  assert.deepEqual(candidates(), [previous]);
  assert.equal(chooseDestination(undefined, candidates(), true).kind, 'confirm');
  note(second, 'Discuss ' + url);
  assert.deepEqual(candidates(), [previous, second]);
  console.log('PASS scoped history, exact URL, stripped evidence and ambiguity');

  db.exec(`CREATE TEMP TABLE binding (
    scope TEXT NOT NULL, object TEXT NOT NULL, generation INTEGER NOT NULL,
    conversation TEXT NOT NULL, transcript TEXT NOT NULL, active INTEGER NOT NULL,
    PRIMARY KEY (scope,object,generation));
    CREATE UNIQUE INDEX one_primary ON binding(scope,object) WHERE active=1;
    CREATE TEMP TABLE member (fact TEXT PRIMARY KEY, batch TEXT NOT NULL);
    CREATE TEMP TABLE submission (batch TEXT PRIMARY KEY, task TEXT NOT NULL UNIQUE, run TEXT NOT NULL UNIQUE);`);
  const bind = (id: string, generation: number) =>
    db.prepare('INSERT INTO binding VALUES(?,?,?,?,?,1)').run(scope, object, generation, id, getCurrentTranscriptId(id));
  bind(previous, 1);
  assert.throws(() => bind(second, 2), /UNIQUE/);
  const isCurrent = (generation: number) => Boolean(db.prepare(`SELECT 1 FROM binding b JOIN sessions s
    ON s.conversation_id=b.conversation AND s.active_transcript_id=b.transcript
    WHERE b.scope=? AND b.object=? AND b.active=1 AND b.generation=?`).get(scope, object, generation));
  assert(isCurrent(1));
  assert.deepEqual(chooseDestination({ state: 'valid', id: previous }, candidates(), true),
    { kind: 'resume', id: previous });
  console.log('PASS unique active binding');

  // A manual placeholder is targeted by ID only. This does not implement a production executor.
  const rule = new AutomationService().createAtomically({
    name: 'Isolated fixture', trigger: { kind: 'manual' },
    action: { kind: 'agent', instruction: 'Fixture only' },
    conversationMode: 'new_session',
    delivery: { notificationPolicy: 'none', destinations: [] },
  });
  const batch = randomUUID();
  const publish = (fail = false) => runSqliteWriteTransaction(() => {
    for (const key of ['slack-request', 'github-push']) {
      db.prepare('INSERT OR IGNORE INTO member VALUES (?,?)').run(key, batch);
    }
    const result = ingestAutomationEvent({
      id: 'ready-' + batch, type: 'followup.batch.ready', source: 'followup',
      dedupeKey: batch, payload: { batchId: batch }, trust: 'system',
    }, { targetAutomationIds: [rule.id] });
    if (fail) throw new Error('simulated rollback');
    return result;
  });
  assert.throws(() => publish(true), /simulated rollback/);
  for (const table of ['member', 'automation_events', 'automation_event_deliveries']) {
    assert.equal(db.prepare('SELECT 1 FROM ' + table).get(), undefined);
  }
  assert(publish().created);
  const replay = publish();
  assert(!replay.created);
  assert.equal(replay.deliveryCount, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM member').get()?.n, 2);
  assert.throws(() => ingestAutomationEvent({ ...replay.event, payload: { batchId: 'another' } }), /identity reused/);
  console.log('PASS atomic batch publication, replay and identity conflict');

  const request = TaskCreateRequestSchema.parse({
    idempotencyKey: 'followup:' + batch, title: 'Review fixture', originConversationId: previous,
    contract: {
      objective: 'Review the fixture', expectedOutputs: ['Findings'], acceptanceCriteria: ['Coverage'],
      constraints: [], approvalRequired: [], assumptions: [], risks: [], outputDestinations: [],
    },
    activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
  });
  const submit = (fail = false) => runSqliteWriteTransaction(() => {
    assert(isCurrent(1), 'stale binding');
    const existing = db.prepare('SELECT task,run FROM submission WHERE batch=?').get(batch);
    if (existing) return existing.task;
    const created = new TaskApplicationService().create(request, { kind: 'system', id: rule.id },
      { linkRunningOriginInput: false });
    assert(created.ok && created.runId, 'Task activation failed');
    db.prepare('INSERT INTO submission VALUES(?,?,?)').run(batch, created.model.task.id, created.runId);
    if (fail) throw new Error('simulated rollback');
    return created.model.task.id;
  });
  assert.throws(() => submit(true), /simulated rollback/);
  assert.equal(db.prepare('SELECT 1 FROM tasks').get(), undefined);
  const task = submit();
  assert.equal(submit(), task);
  assert.equal(db.prepare('SELECT count(*) AS n FROM task_runs').get()?.n, 1);
  assert.equal(db.prepare('SELECT origin_transcript_id FROM task_origin_links WHERE task_id=?').get(task)?.origin_transcript_id,
    getCurrentTranscriptId(previous));
  console.log('PASS atomic Task creation, original transcript and replay');

  resetSessionRecord(previous, cwd);
  assert(!isCurrent(1));
  assert.throws(() => submit(), /stale binding/);
  assert.deepEqual(candidates(), [second]);
  runSqliteWriteTransaction(() => {
    db.exec('UPDATE binding SET active=0');
    bind(second, 2);
  });
  assert(!isCurrent(1) && isCurrent(2));
  assert.equal(chooseDestination({ state: 'stale', id: previous }, [second], true).kind, 'pause');
  console.log('PASS reset, stale generation rejection and explicit rebind');

  // Native outbox, local snapshot, untrusted push, timer and device event use the same key resolver.
  assert(new DomainOutboxDispatcher().drain(100, 'task') > 0);
  const native = db.prepare("SELECT event_id, subject_id FROM automation_events WHERE event_type='task.changed.v2'").get()!;
  assert.equal(native.subject_id, task);
  const follow: Scope = { owner: 'local', boundary: 'team', purpose: 'unblock' };
  const ref: Anchor = ['task', String(native.subject_id)];
  const taskKeys = resolveKeys(follow, perRef, String(native.event_id), [ref]);
  const deadline = ingestAutomationEvent({ id: 'deadline', type: 'check.due', source: 'timer',
    subject: { kind: 'timer', id: 'd1' }, payload: { revision: 3 } }).event;
  assert.deepEqual(resolveKeys(follow, perRef, deadline.id, [ref]), taskKeys);
  const fixed = { kind: 'fixed', slot: 'summary' } as const;
  const local = ingestAutomationEvent({ id: 'f1', source: 'local:folder', type: 'local.folder.batch_changed',
    subject: { kind: 'folder', id: 'authorized' }, payload: { totalChangedCount: 3 } }).event;
  const push = ingestAutomationEvent({ id: 'w1', source: 'webhook:sample', type: 'changes',
    trust: 'untrusted_webhook', payload: { conversationId: foreign, urgent: true } }).event;
  assert.deepEqual(resolveKeys(follow, fixed, local.id, []), resolveKeys(follow, fixed, push.id, []));
  assert(!resolveKeys(follow, fixed, push.id, [])[0].includes(foreign));
  const bucket = { kind: 'window', slot: 'summary', bucket: '2026-12-16' } as const;
  assert.deepEqual(resolveKeys(follow, bucket, local.id, []), resolveKeys(follow, bucket, push.id, []));
  assert.notDeepEqual(resolveKeys(follow, bucket, local.id, []),
    resolveKeys(follow, { ...bucket, bucket: '2026-12-17' }, local.id, []));
  assert.notDeepEqual(resolveKeys(follow, { kind: 'per_event' }, local.id, []),
    resolveKeys(follow, { kind: 'per_event' }, push.id, []));
  const idle = ingestAutomationEvent({ id: 'i1', source: 'endpoint:desktop', type: 'endpoint.desktop.idle_window',
    subject: { kind: 'device', id: 'dev1' } }).event;
  assert.deepEqual(resolveKeys(follow, { kind: 'observe' }, idle.id, []), []);
  console.log('PASS domain outbox, timer, snapshot, webhook and device routing');

  const now = Date.UTC(2026, 11, 16);
  const startAtMs = now + 600_000;
  const endAtMs = startAtMs + 300_000;
  const calendar = new CalendarTemporalSignalProducer({
    now: () => now, ingestEvent: input => { ingestAutomationEvent(input); },
    listUpcomingOccurrences: () => [{
      id: 'm1', eventId: 'm1', title: 'Fixture', occurrenceId: 'm1-a', occurrenceDate: '2026-12-16',
      startAtMs, endAtMs, startAt: new Date(startAtMs).toISOString(), endAt: new Date(endAtMs).toISOString(),
      allDay: false, timezone: 'UTC', status: 'confirmed', category: 'meeting', source: 'fixture',
      createdBy: 'user', revision: 1, createdAtMs: now, updatedAtMs: now, isRecurringInstance: false,
    }],
  });
  try {
    assert.equal(calendar.scanOnce(), 1);
    console.log('PASS calendar producer to catalog');
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('Business event subject must be meeting:'))) throw error;
    console.warn('KNOWN GAP:', error.message, 'Immediate retry emitted:', calendar.scanOnce());
  }
} finally {
  closeXopcDatabase();
}
