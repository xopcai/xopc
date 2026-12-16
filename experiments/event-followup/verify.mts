// Offline proof of selected invariants. No model, external connector or background worker is started.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';
import { stripUserMessageForDisplay, TaskCreateRequestSchema } from '@xopcai/gateway-contract';

import { initializeTestAgentCatalog } from '../../src/agent-catalog/test-support.js';
import { ingestAutomationEvent } from '../../src/automations/events/event-repository.js';
import { registerBusinessEvent } from '../../src/automations/events/event-catalog.js';
import { ConfigSchema } from '../../src/config/schema.js';
import { DomainOutboxDispatcher } from '../../src/infra/domain-outbox-dispatcher.js';
import { CalendarTemporalSignalProducer } from '../../src/proactive-hub/calendar-signals.js';
import { forgottenHistoryEntries } from '../../src/memory-learning/forgotten-history.js';
import { extractExternalLinksFromMessages } from '../../src/projects/context-link-parser.js';
import { canRecallConversation, canRecallHistoryEntry } from '../../src/session/history-recall-policy.js';
import { closeXopcDatabase, getSqliteDatabase, runSqliteWriteTransaction } from '../../src/storage/sqlite/index.js';
import { setSessionConfig } from '../../src/storage/sqlite/config-repository.js';
import { createConversation } from '../../src/storage/sqlite/conversation-repository.js';
import { readConversationLastMessagePreviewMap, readConversationUnreadSnapshot } from '../../src/storage/sqlite/conversation-unread-repository.js';
import { insertSessionInput } from '../../src/storage/sqlite/session-input-repository.js';
import { getCurrentTranscriptId, resetSessionRecord } from '../../src/storage/sqlite/session-repository.js';
import { appendTranscriptEntry, searchSessionTranscript } from '../../src/storage/sqlite/transcript-repository.js';
import { TaskApplicationService } from '../../src/tasks/task-application-service.js';

import { collect, partitionKey, validateDecision } from './aggregate.mjs';
import { chooseDestination, resourceKey, type ResourceRef } from './route.mjs';

initializeTestAgentCatalog();
try {
  const db = getSqliteDatabase();
  const config = ConfigSchema.parse({});
  const cwd = '/sample/payments';
  const chat = (dir = cwd) => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
  const ctx = { agentId: 'main', workspaceId: cwd, conversationId: chat() };
  const url = 'https://github.com/example/payments/pull/418';
  const pr: ResourceRef = ['github.com', 'pull_request', 'repo-81', '418'];
  const scope = 'owner/install-1';
  const key = resourceKey(scope, pr);
  const policy = { complete: true, autoResume: false, allowCreate: false };
  const unexpected = (): never => assert.fail('history access is forbidden');
  assert.equal(chooseDestination([], undefined, unexpected).kind, 'ignore');
  assert.equal(chooseDestination([], { ...policy, complete: false }, unexpected).kind, 'wait');
  assert.equal(chooseDestination([], policy, () => []).kind, 'inbox');
  assert.equal(chooseDestination([], { ...policy, allowCreate: true }, () => []).kind, 'create');

  db.exec(`CREATE TEMP TABLE refs (
      resource TEXT, conversation TEXT, transcript TEXT, entry TEXT, processed INTEGER,
      PRIMARY KEY(resource,transcript,entry));
    CREATE TEMP TABLE sub (
      id TEXT PRIMARY KEY, resource TEXT, purpose TEXT, conversation TEXT, transcript TEXT, revision INTEGER, active INTEGER);
    CREATE TEMP TABLE member (
      fact TEXT, sub TEXT, resource TEXT, intent TEXT, batch TEXT, cancelled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(fact,sub,resource,intent));
    CREATE TEMP TABLE submission (batch TEXT PRIMARY KEY, task TEXT NOT NULL UNIQUE, run TEXT NOT NULL UNIQUE);`);

  // Simulate a local projection with one authorized, previously verified URL alias.
  const project = (id: string) => {
    const blocked = forgottenHistoryEntries(ctx);
    if (blocked.has(id + ':*') || !canRecallConversation(config, ctx, id)) return;
    for (const hit of searchSessionTranscript(id, '418')) {
      if (hit.role !== 'user' || blocked.has(id + ':' + hit.entryId)
        || !canRecallHistoryEntry(ctx, id, hit.entryId, hit.content)) continue;
      const links = extractExternalLinksFromMessages([{
        id: hit.entryId, role: 'user', text: stripUserMessageForDisplay(hit.content), createdAt: 1,
      }]);
      if (links.some(link => link.target === url)) {
        db.prepare('INSERT OR IGNORE INTO refs VALUES(?,?,?,?,0)').run(key, id, getCurrentTranscriptId(id), hit.entryId);
      }
    }
  };
  const candidates = (resource = key) => {
    const blocked = forgottenHistoryEntries(ctx);
    const rows = db.prepare(`SELECT r.conversation AS id, r.entry, r.processed, f.content FROM refs r
      JOIN sessions s ON s.conversation_id=r.conversation AND s.active_transcript_id=r.transcript
      JOIN transcript_fts f ON f.transcript_id=r.transcript AND f.entry_id=r.entry
      WHERE r.resource=?`).all(resource);
    const matches = new Map<string, boolean>();
    for (const row of rows) {
      const id = String(row.id);
      const entry = String(row.entry);
      if (blocked.has(id + ':*') || blocked.has(id + ':' + entry) || !canRecallConversation(config, ctx, id)
        || !canRecallHistoryEntry(ctx, id, entry, String(row.content))) continue;
      matches.set(id, Boolean(matches.get(id) || row.processed));
    }
    return Array.from(matches, ([id, processed]) => ({ id, processed }));
  };
  const note = (id: string, content: string) => {
    const entry = appendTranscriptEntry(id, { role: 'user', content, timestamp: Date.now() });
    project(id);
    return entry.entry_id;
  };
  const previous = chat();
  const second = chat();
  const foreign = chat('/sample/other');
  const temporary = chat();
  setSessionConfig(temporary, { userContextMode: 'temporary' }, cwd);
  const firstEntry = note(previous, 'Review ' + url);
  for (const id of [foreign, temporary]) note(id, 'Review ' + url);
  note(chat(), '仅当前会话 ' + url);
  note(chat(), 'Review https://github.com/example/catalog/pull/418');
  note(chat(), 'Review ' + url + '0');
  note(chat(), '<source_contexts>\n' + url + '\n</source_contexts>\n\n<user_message>\nSomething else\n</user_message>');
  project(previous);
  assert.equal(db.prepare('SELECT count(*) AS n FROM refs').get()?.n, 1);
  assert.deepEqual(candidates(resourceKey('owner/install-2', pr)), []);
  assert.deepEqual(candidates(), [{ id: previous, processed: false }]);
  const auto = { ...policy, autoResume: true };
  assert.equal(chooseDestination([], auto, candidates).kind, 'confirm');
  // Mock a separate host-verified completion receipt linked to this entry.
  db.prepare('UPDATE refs SET processed=1 WHERE entry=?').run(firstEntry);
  assert.equal(chooseDestination([], policy, candidates).kind, 'confirm');
  assert.deepEqual(chooseDestination([], auto, candidates), { kind: 'resume', id: previous });
  note(second, 'Discuss ' + url);
  assert.deepEqual(chooseDestination([], auto, candidates), { kind: 'confirm', candidates: [previous, second] });
  console.log('PASS opt-in discovery, index coverage, exact identity, privacy, evidence and ambiguity');

  const subscribe = (id: string, target: string, purpose = 'reviewer') =>
    db.prepare('INSERT INTO sub VALUES(?,?,?,?,?,1,1)').run(id, key, purpose, target, getCurrentTranscriptId(target));
  const direct = () => db.prepare(`SELECT sub.conversation AS id,
      (sub.active=1 AND sub.transcript=s.active_transcript_id) AS valid FROM sub
      LEFT JOIN sessions s ON s.conversation_id=sub.conversation WHERE resource=? AND purpose='reviewer'`)
    .all(key).map(row => ({ id: String(row.id), current: Boolean(row.valid) }));
  subscribe('s1', previous);
  subscribe('s2', second, 'author');
  assert.deepEqual(chooseDestination(direct(), policy, unexpected), { kind: 'resume', id: previous });
  assert.equal(chooseDestination([...direct(), { id: second, current: true }], auto, unexpected).kind, 'confirm');
  const isCurrent = (revision: number) => Boolean(db.prepare(`SELECT 1 FROM sub JOIN sessions s
    ON s.conversation_id=sub.conversation AND s.active_transcript_id=sub.transcript
    WHERE sub.id='s1' AND sub.active=1 AND sub.revision=?`).get(revision));
  console.log('PASS direct priority, purpose isolation and target conflict');

  const partition = { subscription: 's1', revision: 1, transcript: getCurrentTranscriptId(previous)!,
    resource: key, intent: 'review' };
  for (const change of [{ revision: 2 }, { transcript: 'new' }, { subscription: 's2' },
    { resource: 'repo-82' }, { intent: 'answer' }]) {
    assert.notEqual(partitionKey(partition), partitionKey({ ...partition, ...change }));
  }
  const github = { event: 'github-1', receivedMs: 0 };
  const gmail = { event: 'gmail-1', receivedMs: 6_000 };
  const late = { event: 'gmail-2', receivedMs: 1_800_000 };
  const window = collect([github, gmail, { ...github, receivedMs: 9_000 }, late]);
  assert.deepEqual(window.members, [github.event, gmail.event]);
  assert.equal(window.deadline, 21_000);
  const next = collect(window.remaining);
  assert.deepEqual(next.members, [late.event]);
  const burst = collect(Array.from({ length: 11 }, (_, i) => ({ event: String(i), receivedMs: i * 10_000 })));
  assert.equal(burst.deadline, 90_000);
  assert.equal(burst.remaining.length, 2);
  assert.equal(collect([github, { event: 'urgent', receivedMs: 400, urgent: true }]).deadline, 400);
  console.log('PASS technical replay, separate cross-source members, bounded window and late new batch');

  const context = {
    members: next.members, allowedRefs: new Set(['event:late', 'receipt:1']), resultRefs: new Set(['receipt:1']),
  };
  const ignore = { eventId: late.event, decision: 'ignore', evidenceRefs: ['receipt:1'] };
  const silent = { items: [ignore], presentation: { kind: 'silent', reason: 'already_handled' } };
  const ask = { ...ignore, decision: 'ask_user' };
  for (const invalid of [
    'NO_REPLY', '', null, { ...silent, presentation: { ...silent.presentation, text: 'leak' } },
    { ...silent, items: [ask] }, { ...silent, items: [ignore, ignore] },
    { ...silent, items: [{ ...ignore, evidenceRefs: ['unknown'] }] },
    { ...silent, items: [{ ...ignore, evidenceRefs: ['event:late'] }] },
  ]) assert.throws(() => validateDecision(context, invalid));
  assert.throws(() => validateDecision({ ...context, blocked: true }, silent), /Unsettled/);
  assert.throws(() => validateDecision({ ...context, mustReport: true }, silent), /Required delivery/);
  const mixed = { ...context, members: window.members };
  const items = [{ ...ignore, eventId: github.event }, { ...ask, eventId: gmail.event }];
  assert.throws(() => validateDecision(mixed, { ...silent, items: items.slice(0, 1) }), /Incomplete/);
  assert.throws(() => validateDecision(mixed, { ...silent, items }), /Question mismatch/);
  const question = { items, presentation: { kind: 'question', text: 'Which scope?' } };
  assert.equal(validateDecision(mixed, question).kind, 'question');

  // Simulated terminal commit against the real conversation and unread repositories.
  db.exec(`CREATE TEMP TABLE decisions (batch TEXT PRIMARY KEY, kind TEXT, reason TEXT);
    CREATE TEMP TABLE publications (batch TEXT PRIMARY KEY, body TEXT);`);
  const settle = (id: string, ctx: typeof context, output: unknown, fail = false) =>
    runSqliteWriteTransaction(() => {
      if (!isCurrent(1)) throw new Error('Stale target');
      if (db.prepare('SELECT 1 FROM decisions WHERE batch=?').get(id)) return;
      const decision = validateDecision(ctx, output);
      db.prepare('INSERT INTO decisions VALUES(?,?,?)')
        .run(id, decision.kind, decision.kind === 'silent' ? decision.reason : null);
      if (decision.kind !== 'silent') {
        db.prepare('INSERT INTO publications VALUES(?,?)').run(id, decision.text);
      }
      if (fail) throw new Error('rollback');
    });
  const visibleState = () => ({
    unread: readConversationUnreadSnapshot(previous),
    preview: readConversationLastMessagePreviewMap([previous]).get(previous),
    session: db.prepare('SELECT message_count,updated_at,last_interaction_at FROM sessions WHERE conversation_id=?').get(previous),
  });
  const before = visibleState();
  assert.throws(() => settle('late', context, silent, true), /rollback/);
  assert.equal(db.prepare('SELECT 1 FROM decisions').get(), undefined);
  settle('late', context, silent);
  settle('late', context, silent);
  assert.deepEqual(visibleState(), before);
  assert.equal(db.prepare("SELECT reason FROM decisions WHERE batch='late'").get()?.reason, 'already_handled');
  assert.equal(db.prepare('SELECT 1 FROM publications').get(), undefined);
  settle('mixed', mixed, question);
  settle('mixed', mixed, question);
  assert.equal(db.prepare('SELECT count(*) AS n FROM publications').get()?.n, 1);
  console.log('PASS simulated Agent silence, unchanged transcript/unread/preview, invalid output, rollback and publication dedupe');

  const batch = randomUUID();
  const publish = (fail = false) => runSqliteWriteTransaction(() => {
    for (const event of window.members) {
      const result = ingestAutomationEvent({
        id: event, type: 'fixture.changed', source: event === github.event ? 'github' : 'gmail',
        dedupeKey: event, payload: { resource: key },
      });
      if (result.created) db.prepare('INSERT INTO member VALUES(?,?,?,?,?,0)').run(result.event.id, 's1', key, 'review', batch);
    }
    if (fail) throw new Error('simulated rollback');
  });
  assert.throws(() => publish(true), /simulated rollback/);
  for (const table of ['member', 'automation_events']) assert.equal(db.prepare('SELECT 1 FROM ' + table).get(), undefined);
  publish();
  publish();
  assert.equal(db.prepare('SELECT count(*) AS n FROM member').get()?.n, 2);
  assert.equal(db.prepare('SELECT count(DISTINCT batch) AS n FROM member').get()?.n, 1);
  assert.throws(() => ingestAutomationEvent({
    id: github.event, type: 'fixture.changed', source: 'github', dedupeKey: github.event, payload: { version: 'C' },
  }), /identity reused/);
  console.log('PASS atomic fact membership, cross-source batch, replay and identity conflict');

  const request = TaskCreateRequestSchema.parse({
    idempotencyKey: 'followup:' + batch, title: 'Review fixture', originConversationId: previous,
    contract: {
      objective: 'Review the fixture', expectedOutputs: ['Findings'], acceptanceCriteria: ['Coverage'],
      constraints: [], approvalRequired: [], assumptions: [], risks: [], outputDestinations: [],
    },
    activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
  });
  const submit = (fail = false) => runSqliteWriteTransaction(() => {
    assert(isCurrent(1), 'stale subscription');
    const existing = db.prepare('SELECT task,run FROM submission WHERE batch=?').get(batch);
    if (existing) return existing.task;
    const created = new TaskApplicationService().create(request, { kind: 'system', id: 's1' },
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

  const secondTranscript = getCurrentTranscriptId(second)!;
  const addInput = () => insertSessionInput({
    id: randomUUID(), conversationId: second, expectedTranscriptId: secondTranscript, clientMessageId: 'event:separate-batch',
    requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'fixture',
    origin: { type: 'system', source: 'automation' },
  });
  assert.equal(addInput().id, addInput().id);
  // Revoke only the selected conversation's subscription and its pending deliveries.
  const revoke = (conversation: string, revision: number) => runSqliteWriteTransaction(() => {
    const row = db.prepare('SELECT active,revision FROM sub WHERE conversation=? AND id=?').get(conversation, 's2');
    assert(row, 'wrong conversation');
    if (!row.active) return false;
    assert.equal(row.revision, revision, 'revision conflict');
    db.exec("UPDATE sub SET active=0, revision=revision+1 WHERE id='s2'");
    db.exec("UPDATE member SET cancelled=1 WHERE sub='s2'");
    return true;
  });
  db.prepare('INSERT INTO member VALUES(?,?,?,?,?,0)').run(github.event, 's2', key, 'answer', 'second-batch');
  assert.throws(() => revoke(previous, 1), /wrong conversation/);
  assert.throws(() => revoke(second, 2), /revision conflict/);
  assert(revoke(second, 1));
  assert(!revoke(second, 1));
  assert.equal(db.prepare("SELECT count(*) AS n FROM member WHERE sub='s2' AND cancelled=0").get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM member WHERE sub='s1' AND cancelled=0").get()?.n, 2);
  assert.equal(chooseDestination([{ id: second, current: false }], auto, unexpected).kind, 'pause');
  console.log('PASS scoped cancellation, revision conflict, repeat cancel and pending delivery isolation');

  db.exec("UPDATE sub SET revision=2 WHERE id='s1'");
  assert(!isCurrent(1) && isCurrent(2));
  assert.throws(() => submit(), /stale subscription/);
  resetSessionRecord(previous, cwd);
  assert(!isCurrent(2));
  assert.throws(() => settle('after-reset', context, silent), /Stale target/);
  assert.deepEqual(candidates(), [{ id: second, processed: false }]);
  assert.equal(chooseDestination(direct(), auto, unexpected).kind, 'pause');
  console.log('PASS input dedupe, subscription revision and reset without rerouting');

  registerBusinessEvent({
    source: 'fixture:ci', type: 'build.finished', subjectKind: 'pipeline', schemaVersion: 1,
    description: 'Fixture build', defaultTrust: 'connector',
    payloadSchema: z.object({ executionId: z.string(), conclusion: z.string() }).strict(),
  });
  const build = {
    id: 'ci-1', source: 'fixture:ci', type: 'build.finished', subject: { kind: 'pipeline', id: 'main' },
    trust: 'connector' as const, payload: { executionId: 'run-1', conclusion: 'failed' },
  };
  assert.throws(() => ingestAutomationEvent({ ...build, payload: { ...build.payload, conversationId: foreign } }));
  assert(ingestAutomationEvent(build).created);
  assert(new DomainOutboxDispatcher().drain(100, 'task') > 0);
  const native = db.prepare("SELECT subject_id FROM automation_events WHERE event_type='task.changed.v2'").get()!;
  assert.equal(native.subject_id, task);
  console.log('PASS catalog extension, strict schema and native domain outbox');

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
  assert.equal(calendar.scanOnce(), 1);
  assert.equal(calendar.scanOnce(), 0);
  console.log('PASS calendar producer to catalog');
} finally {
  closeXopcDatabase();
}
