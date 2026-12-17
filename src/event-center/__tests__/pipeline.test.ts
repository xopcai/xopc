import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AgentService } from '../../agent/service.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { claimAutomationEventsForProjection, ingestAutomationEvent, listAutomationEvents } from '../../automations/events/event-repository.js';
import { DomainOutboxDispatcher } from '../../infra/domain-outbox-dispatcher.js';
import { ProjectStore } from '../../projects/project-store.js';
import { onSessionTranscriptUpdate } from '../../session/transcript-events.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { readConversationUnreadSnapshot } from '../../storage/sqlite/conversation-unread-repository.js';
import { openXopcDatabase, closeXopcDatabase, getSqliteDatabase as db } from '../../storage/sqlite/index.js';
import { resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry, loadLlmMessagesForSession } from '../../storage/sqlite/transcript-repository.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { onSubscriptionsChanged } from '../changes.js';
import { validate } from '../decision.js';
import { classifyBatchError, EventCenter } from '../delivery.js';
import { eventCenterEnabled, registerEventSource, shadowMode, sources } from '../registry.js';
import { admitPage, SourceCoordinator } from '../sources.js';
import { change, history, propose, view } from '../subscriptions.js';
import { subscriptionTools } from '../tools.js';

let dir: string;
let key: string;
const task = { source: 'tasks', type: 'task.changed.v2' };
const spec = { resource: 'T42', purpose: 'Notify only when blocked', selectors: [task], mode: 'immediate' };
function session() {
  return createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
}
function reopen() {
  openXopcDatabase({ path: join(dir, 'xopc.db') });
}
beforeEach(() => {
  vi.stubEnv('XOPC_EVENT_CENTER', undefined);
  dir = mkdtempSync(join(tmpdir(), 'event-center-'));
  reopen();
  seedTestAgentCatalog({ agents: [{ id: 'main', workspace: dir, enabled: true }] });
  key = session();
  db().exec(`INSERT INTO tasks(task_id,title,phase,priority,source,created_at,updated_at)
    VALUES ('T42','Test','active','normal','user',1,1)`);
});
afterEach(() => {
  sources.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
});

function subscribe(overrides: object = {}, target = key) {
  propose(target, { ...spec, ...overrides });
  const { id, revision } = view(target).subscriptions.find((s) => s.state === 'draft')!;
  change(target, { action: 'activate', id, revision });
  return { id, revision: revision + 1 };
}
function send(id: string) {
  db()
    .prepare(
      `INSERT INTO domain_outbox(event_id,event_type,subject_kind,subject_id,correlation_id,payload_json,created_at)
    VALUES (?,'task.changed.v2','task','T42',?,'{"taskId":"T42","changedFields":["phase"]}',?)`,
    )
    .run(id, id, Date.now());
  expect(new DomainOutboxDispatcher().drain()).toBe(1);
}
function response(eventId: string, kind = 'silent') {
  return JSON.stringify({
    items: [{ eventId, decision: kind === 'question' ? 'ask_user' : 'observe', evidenceRefs: [] }],
    presentation: kind === 'silent' ? { kind, reason: 'observed' } : { kind, text: 'Review T42?' },
  });
}
const deps = () => ({
  run: vi.fn<ConstructorParameters<typeof EventCenter>[0]['run']>(),
  busy: vi.fn(() => false),
  notify: vi.fn(),
});
const snapshot = () => ({
  session: db().prepare('SELECT * FROM sessions WHERE conversation_id=?').get(key),
  entries: db().prepare('SELECT * FROM transcript_entries').all(),
  transcripts: db().prepare('SELECT * FROM transcripts').all(),
  memoryEntries: db().prepare('SELECT * FROM memory_entries').all(),
  checkpoints: db().prepare('SELECT * FROM run_stream_checkpoints').all(),
  fts: db().prepare('SELECT rowid FROM transcript_fts').all(),
  memory: db().prepare('SELECT * FROM memory_docs').all(),
  learning: db().prepare('SELECT * FROM memory_learning_jobs').all(),
  inputs: db().prepare('SELECT * FROM session_inputs').all(),
  unread: readConversationUnreadSnapshot(key),
});

it('notifies the affected conversation only after subscription changes commit', () => {
  const listener = vi.fn();
  const stop = onSubscriptionsChanged(listener);
  try {
    propose(key, spec, true);
    expect(() =>
      runSqliteWriteTransaction(() => {
        propose(key, spec);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(listener).not.toHaveBeenCalled();
    subscribe();
    expect(listener.mock.calls).toEqual([[key], [key]]);
    send('queued');
    expect(listener.mock.calls).toEqual([[key], [key], [key]]);
  } finally {
    stop();
  }
  send('after-stop');
  expect(listener).toHaveBeenCalledTimes(3);
});

it('exposes subscription tools by default without creating subscriptions or starting evaluation', async () => {
  expect(eventCenterEnabled()).toBe(true);
  expect(shadowMode()).toBe(false);
  expect(subscriptionTools(() => key).map(tool => tool.name)).toContain('event_subscribe');
  expect(view(key).subscriptions).toEqual([]);
  send('unsubscribed');
  const d = deps();
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
  expect(view(key).recent).toEqual([]);
});

it.each(['0', 'invalid'])('keeps event tools and pending work disabled for %s', async value => {
  subscribe();
  send('before-disable');
  vi.stubEnv('XOPC_EVENT_CENTER', value);
  expect(subscriptionTools(() => key)).toEqual([]);
  expect(() => view(key)).toThrow('Disabled');
  const d = deps();
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
});

it('persists silence across restart, publishes one question and accepts the user response', async () => {
  const ref = subscribe();
  const before = snapshot();
  const d = deps();
  send('first');
  d.run.mockResolvedValueOnce(response('first'));
  await new EventCenter(d).tick();
  expect(history(key)).toMatchObject([{ eventId: 'first', reason: 'observed' }]);
  expect(snapshot()).toEqual(before);
  expect(d.notify).not.toHaveBeenCalled();
  closeXopcDatabase();
  reopen();
  send('second');
  const worker = new EventCenter(d);
  d.run.mockImplementationOnce(async (input) => {
    expect(JSON.parse(input.content).history).toMatchObject([{ eventId: 'first' }]);
    expect(input.read()).toMatchObject([{ eventId: 'first' }]);
    return response('second', 'question');
  });
  d.notify.mockImplementationOnce(() => {
    throw new Error('offline');
  });
  await expect(worker.tick()).rejects.toThrow('offline');
  await worker.tick();
  expect(d.run).toHaveBeenCalledTimes(2);
  expect(readConversationUnreadSnapshot(key)?.unreadCount).toBe(1);
  expect(loadLlmMessagesForSession(key)).toMatchObject([{ role: 'assistant' }]);
  expect(view(key).recent[0].state).toBe('waiting_user');
  const hidden = {
    role: 'user' as const,
    content: 'internal',
    timestamp: Date.now(),
    metadata: { hiddenFromClient: true },
  };
  appendTranscriptEntry(key, hidden);
  await worker.tick();
  expect(view(key).recent[0].state).toBe('waiting_user');
  appendTranscriptEntry(key, { role: 'user', content: 'Yes', timestamp: Date.now() });
  await worker.tick();
  expect(view(key).recent[0].state).toBe('answered');
  change(key, { ...ref, action: 'cancel' });
  change(key, { ...ref, action: 'cancel' });
  send('third');
  await worker.tick();
  expect(d.run).toHaveBeenCalledTimes(2);
  expect(history(key)).toEqual([]);
});

it('filters private targets, blocks stale revisions and keeps drafts inert', () => {
  propose(key, spec, true);
  expect(view(key).subscriptions).toEqual([]);
  const ref = subscribe();
  expect(() => change(session(), { ...ref, action: 'cancel' })).toThrow();
  expect(() => change(key, { ...ref, revision: 1, action: 'pause' })).toThrow();
  ingestAutomationEvent(
    { ...task, id: 'private', subject: { kind: 'task', id: 'T42' }, payload: {} },
    { targetAutomationIds: [] },
  );
  expect(view(key).recent).toEqual([]);
  vi.stubEnv('XOPC_EVENT_CENTER', '0');
  send('disabled');
  expect(db().prepare('SELECT * FROM subscription_batches').all()).toEqual([]);
});

it('shares watches, rolls back conflicting pages, collapses native replay and preserves both sources', async () => {
  const watch = vi.fn();
  const registration = { id: 'ci', type: 'build.finished', version: 1, schema: z.object({ ok: z.boolean() }), watch };
  const off = registerEventSource('example', registration);
  expect(() => registerEventSource('example', registration)).toThrow();
  const source = 'extension:example:ci';
  const grant = sources.get(source)!.grant;
  const selector = { source, type: 'build.finished' };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const ref = subscribe({ mode: 'collect', selectors: [task, selector] });
  const other = session();
  const ref2 = subscribe({ selectors: [selector] }, other);
  const coordinator = new SourceCoordinator();
  coordinator.sync();
  expect(watch).toHaveBeenCalledTimes(1);
  const [push, signal] = watch.mock.calls[0];
  change(other, { ...ref2, action: 'cancel' });
  coordinator.sync();
  expect(signal.aborted).toBe(false);
  const item = { nativeId: 'a', resource: 'T42', payload: { ok: true } };
  push(item);
  clock.mockReturnValue(103000);
  admitPage(source, grant, [item], 'page1');
  expect(() =>
    admitPage(
      source,
      grant,
      [
        { ...item, nativeId: 'b' },
        { ...item, payload: { ok: false } },
      ],
      'page2',
    ),
  ).toThrow();
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(1);
  expect(db().prepare('SELECT cursor FROM event_source_cursors').get()?.cursor).toBe('page1');
  expect(listAutomationEvents({ source })).toEqual([]);
  expect(claimAutomationEventsForProjection('proactive')).toEqual([]);
  clock.mockReturnValue(106000);
  send('task');
  expect(db().prepare('SELECT due FROM subscription_batches').all()).toEqual([{ due: 121000 }]);
  expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(2);
  clock.mockReturnValue(121000);
  send('boundary');
  expect(view(key).recent).toHaveLength(2);
  change(key, { ...ref, action: 'remove', selector });
  coordinator.sync();
  expect(signal.aborted).toBe(true);
  expect(view(key).subscriptions[0].selectors).toEqual([task]);
  off();
  const close = registerEventSource('example', registration);
  expect(() => admitPage(source, grant, [item])).toThrow();
  close();
});

it('closes a continually extended window after 90 seconds', () => {
  subscribe({ mode: 'collect' });
  const clock = vi.spyOn(Date, 'now');
  for (let i = 0; i <= 9; i++) {
    clock.mockReturnValue(100000 + i * 10000);
    send(String(i));
  }
  expect(db().prepare('SELECT due FROM subscription_batches ORDER BY opened').all()).toEqual([
    { due: 190000 },
    { due: 205000 },
  ]);
});

it.each(['cancel', 'reset', 'race'])('rejects a late result after %s', async (action) => {
  const ref = subscribe();
  send('busy');
  const d = deps();
  d.busy.mockReturnValueOnce(true);
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
  d.run.mockImplementationOnce(async () => {
    await new EventCenter(d).tick();
    if (action === 'cancel') change(key, { ...ref, action });
    if (action === 'reset') resetSessionRecord(key, dir);
    if (action === 'race') appendTranscriptEntry(key, { role: 'user', content: 'Stop', timestamp: Date.now() });
    return response('busy', 'message');
  });
  await new EventCenter(d).tick();
  expect(d.run).toHaveBeenCalledTimes(1);
  expect(d.notify).not.toHaveBeenCalled();
  expect(history(key)).toEqual([]);
});

it('rejects empty outcomes, bad evidence, missing members and unauthorized silence', () => {
  for (const raw of [
    '',
    'NO_REPLY',
    response('wrong'),
    response('e').replace('[]', '["fake"]'),
    response('e').replace('observed', 'already_handled'),
  ])
    expect(() => validate(raw, ['e'], [], 'on_change')).toThrow();
  expect(() => validate(response('e'), ['e'], [], 'always')).toThrow();
});

it('keeps history-only output outside messages', async () => {
  subscribe({ notification: 'history_only' });
  send('e');
  const d = deps();
  d.run.mockResolvedValue(response('e', 'message'));
  await new EventCenter(d).tick();
  expect(view(key).recent[0]).toMatchObject({ state: 'recorded', text: 'Review T42?' });
  expect(loadLlmMessagesForSession(key)).toEqual([]);
  expect(d.notify).not.toHaveBeenCalled();
  expect(db().prepare('SELECT * FROM proactive_items').all()).toHaveLength(0);
  send('ask');
  d.run.mockResolvedValue(response('ask', 'question'));
  await new EventCenter(d).tick();
  expect(db().prepare("SELECT state FROM proactive_items WHERE owner_id='local-owner'").get()?.state).toBe('ready');
  const { id, revision } = view(key).subscriptions[0];
  change(key, { action: 'cancel', id, revision });
  expect(db().prepare('SELECT state FROM proactive_items').get()?.state).toBe('stale');
});

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../../agent/embedded/xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../../agent/embedded/model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      await runtime.setRuntimeApiKey('openai', 'test');
      return runtime;
    },
  };
});

function reply(content: AssistantMessage['content']) {
  const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop';
  const message: AssistantMessage = {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'openai',
    model: 'gpt-4.1',
    timestamp: Date.now(),
    content,
    stopReason,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'done', reason: stopReason, message });
  return stream;
}

it('executes two real ephemeral turns with read-only history and no streamed parent writes', async () => {
  const expand = vi.fn();
  const service = Object.assign(Object.create(AgentService.prototype), {
    effectiveAppConfig: () => undefined,
    getResolvedWorkspaceForSession: () => dir,
    getModelForSession: () => 'openai/gpt-4.1',
    sessionStore: { loadMessages: async () => loadLlmMessagesForSession(key) },
    agentManager: {
      createAgentTurnPolicy: () => undefined,
      expandSkillTextForSession: expand,
      isProjectWorkspaceTrusted: () => false,
      getSecretRefConsumer: () => undefined,
    },
  }) as AgentService;
  subscribe({ purpose: '@file:private.md /skill:test' });
  appendTranscriptEntry(key, { role: 'user', content: 'My preferences', timestamp: Date.now() });
  const before = snapshot();
  const notify = vi.fn();
  const updated = vi.fn();
  const off = onSessionTranscriptUpdate(updated);
  const run = vi.fn((input: Parameters<AgentService['runEventTurn']>[0]) => service.runEventTurn(input));
  const worker = () => new EventCenter({ busy: () => false, notify, run });
  try {
    scripted.stream.mockImplementationOnce(() => reply([{ type: 'text', text: response('first') }]));
    send('first');
    await worker().tick();
    expect(view(key).recent[0].state).toBe('silent');
    expect(snapshot()).toEqual(before);
    expect(updated).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    closeXopcDatabase();
    reopen();
    scripted.stream.mockImplementationOnce(() =>
      reply([{ type: 'toolCall', id: 'history', name: 'event_history', arguments: {} }]),
    );
    scripted.stream.mockImplementationOnce(() => reply([{ type: 'text', text: response('second') }]));
    send('second');
    await worker().tick();
    expect(expand).not.toHaveBeenCalled();
    expect(scripted.stream).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(scripted.stream.mock.calls[1][1].messages)).toContain('observed');
    expect(JSON.stringify(scripted.stream.mock.calls[2][1].messages)).toContain('event_history');
    expect(history(key)).toHaveLength(2);
    expect(snapshot()).toEqual(before);
    expect(updated).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    scripted.stream.mockImplementationOnce(() => reply([{ type: 'text', text: response('third', 'message') }]));
    send('third');
    await worker().tick();
    const visible = history(key).find((r) => r.eventId === 'third');
    expect(visible).toMatchObject({
      source: 'tasks',
      type: 'task.changed.v2',
      evidenceRefs: [],
      resultId: expect.any(String),
    });
    expect(view(key).recent[0].state).toBe('published');
    expect(notify).toHaveBeenCalledOnce();
    const messages = loadLlmMessagesForSession(key);
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages)).not.toContain('private.md');
    vi.stubEnv('XOPC_EVENT_BUDGET_MICROUSD', '0');
    send('over-budget');
    await worker().tick();
    expect(view(key).recent[0].state).toBe('retry');
    expect(view(key).recent[0].error).toBe('budget_exhausted');
    expect(scripted.stream).toHaveBeenCalledTimes(4);
    expect(history(key).some((r) => r.eventId === 'over-budget')).toBe(false);
  } finally {
    off();
  }
}, 20000);

it('makes shadow batches permanently non-executable and does not revive them on restart', async () => {
  vi.stubEnv('XOPC_EVENT_CENTER', 'shadow');
  subscribe();
  send('shadow');
  const d = deps();
  await new EventCenter(d).tick();
  expect(view(key).recent[0].state).toBe('shadow');
  vi.stubEnv('XOPC_EVENT_CENTER', '1');
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
});

it('uses SDK ownership and strict versions for push/pull, stops stale producers on unload', async () => {
  const { ExtensionApiImpl, createExtensionLogger } = await import('../../extensions/api.js');
  const { ExtensionRegistryImpl } = await import('../../extensions/extension-registry-impl.js');
  const api = new ExtensionApiImpl(
    'build',
    'Build',
    '1',
    dir,
    { agents: {} } as never,
    {},
    createExtensionLogger('build'),
    (p) => p,
    new ExtensionRegistryImpl(),
    { eventSources: ['private'] },
  );
  const item = { nativeId: 'test-1', resource: 'T42', payload: { ok: true } };
  const watch = vi.fn();
  const read = vi.fn(async () => ({ cursor: '1', items: [item] }));
  const spec = {
    id: 'private',
    version: 1,
    type: 'build.finished',
    schema: z.object({ ok: z.boolean() }),
    watch,
    read,
  };
  expect(() => api.registerEventSource({ ...spec, id: 'other' })).toThrow();
  api.registerEventSource(spec);
  const source = 'extension:build:private';
  subscribe({ selectors: [{ source, type: spec.type }] });
  const coordinator = new SourceCoordinator();
  try {
    coordinator.sync();
    const [push, signal] = watch.mock.calls[0];
    expect(() => push({ ...item, version: 2 })).toThrow();
    expect(() => push({ ...item, type: 'another' })).toThrow();
    expect(() => push({ ...item, payload: { ok: true, owner: 'forged' } })).toThrow();
    push(item);
    await vi.waitFor(() => expect(db().prepare('SELECT cursor FROM event_source_cursors').get()?.cursor).toBe('1'));
    expect(view(key).recent).toHaveLength(1);
    api._cleanup();
    coordinator.sync();
    expect(signal.aborted).toBe(true);
    expect(view(key).subscriptions[0].unavailable).toBe(true);
    api.registerEventSource(spec);
    coordinator.sync();
    expect(watch).toHaveBeenCalledTimes(1);
    subscribe({ selectors: [{ source, type: spec.type }] });
    coordinator.sync();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read).toHaveBeenLastCalledWith(undefined, expect.any(AbortSignal));
  } finally {
    coordinator.stop();
    api._cleanup();
  }
});

it('requires explicit confirmation of chat actions and cancels a revision-bound snapshot', async () => {
  const { subscriptionTools } = await import('../tools.js');
  const tools = subscriptionTools(() => key);
  const call = (name: string, input: unknown) => tools.find((t) => t.name === name)!.execute('t', input);
  await call('event_subscribe', spec);
  const draft = view(key).subscriptions[0];
  expect(draft.state).toBe('draft');
  const ref = { id: draft.id, revision: 2 };
  change(key, { id: ref.id, revision: 1, action: 'activate' });
  await call('event_unsubscribe', ref);
  expect(view(key).subscriptions[0]).toMatchObject({ state: 'active', pendingAction: 'cancel' });
  const later = subscribe({ purpose: 'Separate purpose' });
  change(key, { action: 'cancelMany', targets: [ref] });
  expect(view(key).subscriptions.map((s) => s.id)).toEqual([later.id]);
  expect(JSON.stringify(await call('event_subscriptions', {}))).not.toContain(ref.id);
  expect(() => propose(key, { ...spec, requiresDelivery: true, notification: 'history_only' })).toThrow();
});

it('reclaims expired leases and rejects a stale worker even after completion', async () => {
  subscribe();
  send('pending');
  const first = deps(),
    second = deps();
  second.run.mockResolvedValueOnce(response('pending'));
  first.run.mockImplementationOnce(async () => {
    db().exec('UPDATE subscription_batches SET lease_until=0');
    await new EventCenter(second).tick();
    return response('pending', 'message');
  });
  await new EventCenter(first).tick();
  expect(second.run).toHaveBeenCalledOnce();
  expect(history(key)).toHaveLength(1);
  expect(view(key).recent[0].state).toBe('silent');
  expect(loadLlmMessagesForSession(key)).toHaveLength(0);
});

it('separates retry from manual reevaluation and requires a message for always', async () => {
  const ref = subscribe({ notification: 'always' });
  send('must');
  const d = deps();
  d.run.mockResolvedValueOnce(response('must')).mockResolvedValue(response('must', 'message'));
  const worker = new EventCenter(d);
  await worker.tick();
  const batchId = view(key).recent[0].id;
  expect(view(key).recent[0].state).toBe('retry');
  db().exec('UPDATE subscription_batches SET due=0');
  await worker.tick();
  const input = { ...ref, batchId, action: 'reevaluate', requestId: crypto.randomUUID() };
  change(key, input);
  change(key, input);
  await worker.tick();
  expect(d.run).toHaveBeenCalledTimes(3);
  expect(history(key)).toHaveLength(2);
  expect(loadLlmMessagesForSession(key)).toHaveLength(2);
});

it('recovers ready publications without another evaluation', async () => {
  subscribe();
  send('e');
  const d = deps();
  d.run.mockResolvedValueOnce(response('e', 'message'));
  db().exec(
    `CREATE TEMP TRIGGER interrupt BEFORE INSERT ON transcript_entries BEGIN SELECT RAISE(ABORT,'crash'); END;`,
  );
  await expect(new EventCenter(d).tick()).rejects.toThrow('crash');
  expect(view(key).recent[0].state).toBe('ready');
  closeXopcDatabase();
  reopen();
  await new EventCenter(d).tick();
  await new EventCenter(d).tick();
  expect(d.run).toHaveBeenCalledOnce();
  expect(view(key).recent).toHaveLength(1);
  expect(loadLlmMessagesForSession(key)).toHaveLength(1);
});

it('rejects stale replies before publication and preserves the real user turn', async () => {
  subscribe();
  const d = deps();
  send('question');
  d.run.mockResolvedValue(response('question', 'question'));
  db().exec(`CREATE TEMP TRIGGER hold BEFORE INSERT ON transcript_entries BEGIN SELECT RAISE(ABORT,'hold'); END;`);
  const worker = new EventCenter(d);
  await expect(worker.tick()).rejects.toThrow('hold');
  db().exec('DROP TRIGGER hold');
  appendTranscriptEntry(key, { role: 'user', content: 'I already handled it', timestamp: Date.now() });
  await worker.tick();
  expect(view(key).recent[0].state).toBe('stale');
  expect(d.notify).not.toHaveBeenCalled();
  expect(loadLlmMessagesForSession(key)).toMatchObject([{ role: 'user' }]);
});

it('does not re-enable authorization after archiving, or revive a cancelled queued batch', async () => {
  const ref = subscribe();
  propose(key, { ...spec, purpose: 'Still unconfirmed' });
  send('queued');
  db().prepare("UPDATE sessions SET status='archived' WHERE conversation_id=?").run(key);
  db().prepare("UPDATE sessions SET status='active' WHERE conversation_id=?").run(key);
  expect(view(key).subscriptions).toHaveLength(1);
  expect(view(key).subscriptions[0]).toMatchObject({ state: 'paused', revision: ref.revision + 1 });
  change(key, { id: ref.id, revision: ref.revision + 1, action: 'resume' });
  send('later');
  change(key, { id: ref.id, revision: ref.revision + 2, action: 'cancel' });
  const d = deps();
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
});

it('does not promote failures to silent, and retries only by owner request after exhaustion', async () => {
  const ref = subscribe();
  send('f');
  const d = deps();
  d.run
    .mockRejectedValueOnce(new Error('tool failed'))
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce('NO_REPLY')
    .mockResolvedValueOnce(response('f'));
  const worker = new EventCenter(d);
  for (let i = 0; i < 4; i++) {
    db().exec('UPDATE subscription_batches SET due=0');
    await worker.tick();
  }
  const batch = view(key).recent[0];
  expect(batch.state).toBe('failed');
  expect(history(key)).toEqual([]);
  change(key, { ...ref, action: 'retry', batchId: batch.id });
  await worker.tick();
  expect(history(key)).toHaveLength(1);
  expect(d.run).toHaveBeenCalledTimes(4);
});

it('keeps account instances, partitions and purposes distinct', () => {
  const source = (id: string) => 'extension:fixture:' + id;
  const type = 'build.finished';
  const remove = ['a', 'b'].map((id) =>
    registerEventSource('fixture', { id, type, version: 1, schema: z.object({ value: z.string() }), watch: vi.fn() }),
  );
  try {
    for (const purpose of ['first', 'second'])
      subscribe({ mode: 'collect', purpose, selectors: ['a', 'b'].map((id) => ({ source: source(id), type })) });
    for (const id of ['a', 'b']) {
      for (const partition of [id + '-1', id + '-2'])
        admitPage(source(id), sources.get(source(id))!.grant, [
          { nativeId: 'same', partition, resource: 'T42', payload: { value: 'same' } },
        ]);
    }
    expect(db().prepare('SELECT * FROM subscription_batches').all()).toHaveLength(8);
    expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(4);
  } finally {
    remove.forEach((stop) => stop());
  }
});

it('uses local daily digest boundaries and never slides its scheduled deadline', () => {
  const now = Date.parse('2026-12-16T00:59:43Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  subscribe({ mode: 'digest', digestAt: '09:00', timezone: 'Asia/Shanghai' });
  send('a');
  clock.mockReturnValue(now + 15000);
  send('b');
  clock.mockReturnValue(now + 17000);
  send('c');
  expect(db().prepare('SELECT due FROM subscription_batches ORDER BY opened').all()).toEqual([
    { due: now + 17000 },
    { due: now + 17000 + 86400000 },
  ]);
});

it('permits latest only on ordered snapshots and retains the superseded pointers', async () => {
  expect(() => subscribe({ mode: 'latest' })).toThrow();
  const source = 'extension:fixture:snapshot',
    type = 'state.changed';
  const off = registerEventSource('fixture', {
    id: 'snapshot',
    version: 1,
    type,
    schema: z.object({ seq: z.number() }),
    snapshotOrderField: 'seq',
    watch: vi.fn(),
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    subscribe({ mode: 'latest', selectors: [{ source, type }] });
    const grant = sources.get(source)!.grant;
    const admit = (seq: number) =>
      admitPage(source, grant, [{ resource: 'T42', nativeId: String(seq), payload: { seq } }]);
    admit(1);
    admit(4);
    admit(2);
    const d = deps();
    d.run.mockImplementationOnce(async (input) => {
      const events = JSON.parse(input.content).events;
      expect(events).toHaveLength(1);
      expect(events[0].payload.seq).toBe(4);
      return response(events[0].eventId);
    });
    clock.mockReturnValue(now + 16000);
    await new EventCenter(d).tick();
    expect(history(key)).toHaveLength(1);
    admit(3);
    expect(db().prepare('SELECT * FROM subscription_deliveries WHERE superseded_by IS NOT NULL').all()).toHaveLength(3);
  } finally {
    off();
  }
});

it('does not let a future digest hold up an immediate subscription', async () => {
  subscribe({ mode: 'digest', digestAt: '13:00', timezone: 'UTC' });
  subscribe({ purpose: 'Urgent', mode: 'immediate' });
  send('urgent');
  const d = deps();
  d.run.mockResolvedValue(response('urgent'));
  await new EventCenter(d).tick();
  expect(d.run).toHaveBeenCalledOnce();
  expect(JSON.parse(d.run.mock.calls[0][0].content)).toMatchObject({
    purpose: 'Urgent',
    currentTask: { title: 'Test', phase: 'active' },
  });
});

it('keeps the folder cursor on a failed removal and marks bounded samples', async () => {
  const { writeFileSync, mkdirSync, unlinkSync } = await import('node:fs');
  const { LocalEnvironmentSignalProducer } = await import('../../proactive-hub/local-signals.js');
  const path = join(dir, 'watch');
  mkdirSync(path);
  writeFileSync(join(path, 'a'), '1');
  const ingest = vi.fn().mockImplementationOnce(() => {
    throw new Error('failed');
  });
  const producer = new LocalEnvironmentSignalProducer({
    ingestEvent: ingest,
    extraFolders: () => [{ id: 'watch', path, label: 'test' }],
  });
  expect(producer.scanOnce()).toBe(0);
  unlinkSync(join(path, 'a'));
  expect(producer.scanOnce()).toBe(0);
  expect(producer.scanOnce()).toBe(1);
  expect(ingest.mock.calls[1][0].payload.removedFiles).toEqual(['a']);
  for (let i = 0; i < 201; i++) writeFileSync(join(path, String(i)), '');
  expect(producer.scanOnce()).toBe(1);
  expect(ingest.mock.calls[2][0].payload.sampled).toBe(true);
  expect(producer.scanOnce()).toBe(0);
});

it('preserves distinct comments and lets the Agent judge a late second source from scoped receipts', async () => {
  const type = 'review.comment';
  const ids = ['review', 'mail'];
  const stop = ids.map((id) =>
    registerEventSource('demo', { id, type, version: 1, schema: z.object({ text: z.string() }), watch: vi.fn() }),
  );
  const selectors = ids.map((id) => ({ source: 'extension:demo:' + id, type }));
  const push = (index: number, nativeId: string) => {
    const { source } = selectors[index];
    admitPage(source, sources.get(source)!.grant, [{ nativeId, resource: 'PR-12', payload: { text: 'same text' } }]);
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const d = deps();
  const worker = new EventCenter(d);
  try {
    const ref = subscribe({ selectors, resource: 'PR-12', mode: 'collect' });
    push(0, 'c1');
    push(0, 'c2');
    push(0, 'c1');
    clock.mockReturnValue(115000);
    d.run.mockImplementationOnce(async (input) => {
      const { events } = JSON.parse(input.content);
      expect(events).toHaveLength(2);
      return JSON.stringify({
        items: events.map(({ eventId }: { eventId: string }) => ({ eventId, decision: 'execute', evidenceRefs: [] })),
        presentation: { kind: 'message', text: 'Review complete' },
      });
    });
    await worker.tick();
    const prior = history(key, ref.id);
    expect(prior).toHaveLength(2);
    expect(history(session())).toEqual([]);
    expect(history(key, ref.id, 'other-account')).toEqual([]);
    expect(history(key, 'other-subscription')).toEqual([]);
    clock.mockReturnValue(1915000);
    push(1, 'c1');
    clock.mockReturnValue(1930000);
    d.run.mockImplementationOnce(async (input) => {
      const { events, history: receipts } = JSON.parse(input.content);
      expect(events).toHaveLength(1);
      expect(receipts).toHaveLength(2);
      expect(JSON.stringify(receipts)).not.toContain('same text');
      return JSON.stringify({
        items: [{ eventId: events[0].eventId, decision: 'ignore', evidenceRefs: [receipts[0].eventId] }],
        presentation: { kind: 'silent', reason: 'already_handled' },
      });
    });
    await worker.tick();
    expect(d.run).toHaveBeenCalledTimes(2);
    expect(d.notify).toHaveBeenCalledOnce();
    const { subscriptionTools } = await import('../tools.js');
    const read = subscriptionTools(() => key).find((t) => t.name === 'event_history')!;
    expect(JSON.stringify(await read.execute('t', {}))).toContain('already_handled');
    resetSessionRecord(key, dir);
    expect(history(key)).toEqual([]);
  } finally {
    stop.forEach((fn) => fn());
  }
});

it('scopes native receipts to their installation and rejects an abandoned callback even after the same grant returns', () => {
  const source = 'extension:ci:build';
  const watch = vi.fn();
  const s = { id: 'build', type: 'ci.update', version: 1, schema: z.object({ result: z.string() }), watch };
  const item = { resource: 'T42', nativeId: '1', payload: { result: 'ok' } };
  const coordinator = new SourceCoordinator();
  const first = registerEventSource('ci', s, 'installation-a');
  subscribe({ selectors: [{ source, type: s.type }] });
  coordinator.sync();
  const [old] = watch.mock.calls[0];
  old(item);
  first();
  const second = registerEventSource('ci', s, 'installation-a');
  coordinator.sync();
  old({ ...item, nativeId: 'late' });
  expect(watch).toHaveBeenCalledTimes(2);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(1);
  second();
  const third = registerEventSource('ci', s, 'installation-b');
  subscribe({ selectors: [{ source, type: s.type }] });
  coordinator.sync();
  watch.mock.calls.at(-1)![0]({ ...item, payload: { result: 'changed' } });
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(2);
  coordinator.stop();
  third();
});
it('stops on temporary mode and does not restore queued work on return', async () => {
  const { setSessionConfig } = await import('../../storage/sqlite/config-repository.js');
  const watch = vi.fn();
  const release = registerEventSource('temp', {
    id: 'sample',
    type: 'sample',
    version: 1,
    schema: z.object({}),
    watch,
  });
  subscribe({ selectors: [{ source: 'extension:temp:sample', type: 'sample' }] });
  const coordinator = new SourceCoordinator();
  coordinator.sync();
  const [push, signal] = watch.mock.calls[0];
  push({ resource: 'T42', nativeId: '1', payload: {} });
  setSessionConfig(key, { userContextMode: 'temporary' }, dir);
  coordinator.sync();
  expect(signal.aborted).toBe(true);
  setSessionConfig(key, {}, dir);
  expect(view(key).subscriptions[0].state).toBe('paused');
  const d = deps();
  await new EventCenter(d).tick();
  expect(d.run).not.toHaveBeenCalled();
  coordinator.stop();
  release();
});
it('rejects a stale silent result if the user edits the last message in place', async () => {
  subscribe();
  const entry = appendTranscriptEntry(key, { role: 'user', content: 'before', timestamp: Date.now() });
  const d = deps();
  d.run.mockImplementationOnce(async () => {
    db()
      .prepare("UPDATE transcript_entries SET payload_json=json_set(payload_json,'$.content','after') WHERE entry_id=?")
      .run(entry.entry_id);
    return response('edit');
  });
  send('edit');
  await new EventCenter(d).tick();
  expect(history(key)).toEqual([]);
  expect(d.notify).not.toHaveBeenCalled();
});
it('does not accept a receipt from the same event as proof of prior completion on manual reevaluation', () => {
  expect(() =>
    validate(
      JSON.stringify({
        items: [{ eventId: 'same', decision: 'ignore', evidenceRefs: ['same'] }],
        presentation: { kind: 'silent', reason: 'already_handled' },
      }),
      ['same'],
      [{ eventId: 'same', decision: 'execute' }],
      'on_change',
    ),
  ).toThrow();
});

it('rejects forged envelope authority before committing a page or its cursor', () => {
  const source = 'extension:ci:runs';
  const type = 'ci.completed';
  const stop = registerEventSource('ci', { id: 'runs', type, version: 1, schema: z.object({}), watch: vi.fn() });
  try {
    subscribe({ selectors: [{ source, type }] });
    const item = { nativeId: 'a', resource: spec.resource, payload: {} };
    for (const extra of [
      { conversationId: key },
      { trust: 'system' },
      { payload: { agentId: 'main' } },
      { occurredAtMs: -1 },
    ]) {
      expect(() =>
        admitPage(source, sources.get(source)!.grant, [item, { ...item, nativeId: 'b', ...extra }], 'next'),
      ).toThrow();
    }
    for (const table of ['subscription_batches', 'event_receipts', 'event_source_cursors'])
      expect(
        db()
          .prepare('SELECT * FROM ' + table)
          .all(),
      ).toHaveLength(0);
  } finally {
    stop();
  }
});

it('copies bounded whole parent turns without dangling tool results or mutable shared state', async () => {
  const { eventParentHistory } = await import('../parentHistory.js');
  const user = (content: string) => ({ role: 'user' as const, content, timestamp: 1 });
  const messages = [user('a'.repeat(65536)), user('keep')];
  const clone = eventParentHistory(messages);
  expect(clone).toEqual([messages[1]]);
  clone[0].timestamp = 2;
  expect(messages[1].timestamp).toBe(1);
  expect(eventParentHistory(Array.from({ length: 50 }, () => user('b')))).toHaveLength(48);
  expect(
    eventParentHistory([
      { role: 'toolResult', toolCallId: '1', toolName: 'test', content: [], isError: false, timestamp: 1 },
    ]),
  ).toEqual([]);
});

it('does not project an unrelated domain subject as a task or block real tasks behind it', () => {
  subscribe();
  db()
    .exec(`INSERT INTO domain_outbox(event_id,event_type,subject_kind,subject_id,correlation_id,payload_json,created_at)
    VALUES ('unknown','task.changed.v2','unregistered','T42','unknown','{}',0)`);
  send('actual');
  expect(db().prepare('SELECT event_id FROM subscription_deliveries').all()).toEqual([{ event_id: 'actual' }]);
  expect(
    db().prepare("SELECT published_at FROM domain_outbox WHERE event_id='unknown'").get()?.published_at,
  ).toBeNull();
});

it('runs batches concurrently across conversations, serializes same conversation, and wakes immediately after commit', async () => {
  const secondKey = session();
  subscribe();
  const draft = propose(secondKey, spec) as { id: string; revision: number };
  change(secondKey, { id: draft.id, revision: draft.revision, action: 'activate' });

  let releaseFirst!: () => void;
  const firstBlocked = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let firstStarted!: () => void;
  const firstRunning = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  let secondDone!: () => void;
  const secondFinished = new Promise<void>((resolve) => {
    secondDone = resolve;
  });
  let firstSecondEventDone!: () => void;
  const firstSecondEventFinished = new Promise<void>((resolve) => {
    firstSecondEventDone = resolve;
  });

  const activeBySession = new Map<string, number>();
  let overlapSameSession = false;
  let secondCompletedWhileFirstBlocked = false;
  let firstReleased = false;

  const center = new EventCenter({
    busy: () => false,
    notify: vi.fn(),
    maxConcurrency: 4,
    run: async ({ key: sessionKey, content }) => {
      const count = (activeBySession.get(sessionKey) ?? 0) + 1;
      activeBySession.set(sessionKey, count);
      if (count > 1) overlapSameSession = true;
      try {
        const parsed = JSON.parse(content) as { events: Array<{ eventId: string }> };
        const eventId = parsed.events[0].eventId;
        if (sessionKey === key && eventId === 'evt-1') {
          firstStarted();
          await firstBlocked;
        }
        if (sessionKey === secondKey && eventId === 'evt-1') {
          if (!firstReleased) secondCompletedWhileFirstBlocked = true;
          setTimeout(() => secondDone(), 0);
        }
        if (sessionKey === key && eventId === 'evt-2') {
          setTimeout(() => firstSecondEventDone(), 0);
        }
        return response(eventId);
      } finally {
        activeBySession.set(sessionKey, (activeBySession.get(sessionKey) ?? 1) - 1);
      }
    },
  });

  center.start();
  try {
    send('evt-1');
    await firstRunning;
    // Wait for secondKey to finish via immediate post-commit wake-up while key is still blocked.
    await Promise.race([
      secondFinished,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Second conversation blocked by first')), 800)),
    ]);
    expect(secondCompletedWhileFirstBlocked).toBe(true);

    // Queue a second event for the still-blocked first conversation; it must wait and then run sequentially.
    send('evt-2');
    firstReleased = true;
    releaseFirst();
    await Promise.race([
      firstSecondEventFinished,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Queued same-session batch did not drain')), 800)),
    ]);
    expect(overlapSameSession).toBe(false);
  } finally {
    releaseFirst();
    await center.stop();
  }
});

it('keeps preview proposals transactionally pure via savepoint rollback', () => {
  const changed = vi.fn();
  const off = onSubscriptionsChanged(changed);
  try {
    const result = propose(key, spec, true) as { preview?: boolean; resource: string };
    expect(result.preview).toBe(true);
    expect(result.resource).toBe('T42');
    expect(db().prepare('SELECT * FROM conversation_subscriptions').all()).toHaveLength(0);
    expect(db().prepare('SELECT * FROM subscription_selectors').all()).toHaveLength(0);
    expect(db().prepare('SELECT * FROM event_watches').all()).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  } finally {
    off();
  }
});

it('classifies batch evaluation failures into granular safe error codes', async () => {
  expect(classifyBatchError(new Error('Event cost budget exhausted'))).toBe('budget_exhausted');
  expect(classifyBatchError(new Error('Event evaluation budget exhausted'))).toBe('budget_exhausted');
  expect(classifyBatchError(new Error('Unknown event model price'))).toBe('budget_exhausted');
  expect(classifyBatchError(new Error('Stale evaluation'))).toBe('stale_evaluation');
  expect(classifyBatchError(new Error('Batch too large'))).toBe('batch_too_large');
  expect(classifyBatchError(new Error('Incomplete mail content'))).toBe('incomplete_batch');
  expect(classifyBatchError(new SyntaxError('Unexpected token'))).toBe('invalid_decision');
  expect(classifyBatchError(new Error('Invalid evidence or member'))).toBe('invalid_decision');
  const abortErr = new Error('The operation was aborted');
  abortErr.name = 'TimeoutError';
  expect(classifyBatchError(abortErr)).toBe('timeout');
  expect(classifyBatchError(new Error('Unexpected provider failure'))).toBe('evaluation_failed');

  subscribe();
  send('bad-json');
  await new EventCenter({
    busy: () => false,
    notify: vi.fn(),
    run: async () => 'not-json',
  }).tick();
  expect(view(key).recent[0]).toMatchObject({ state: 'retry', error: 'invalid_decision' });
});

it('supports project conversations with strict same-project task isolation and project-move invalidation', async () => {
  db().exec(`
    INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES
      ('proj-a','Project A','proj-a',1,1),
      ('proj-b','Project B','proj-b',1,1);
    INSERT INTO tasks(task_id,project_id,title,phase,priority,source,created_at,updated_at) VALUES
      ('TP1','proj-a','Project A task','active','normal','user',1,1),
      ('TP2','proj-b','Project B task','active','normal','user',1,1);
  `);
  const projKey = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-a' }, dir).key;

  // Cross-scope task subscriptions are rejected.
  expect(() => propose(projKey, { ...spec, resource: 'T42' })).toThrow('Resource unavailable');
  expect(() => propose(projKey, { ...spec, resource: 'TP2' })).toThrow('Resource unavailable');
  expect(() => propose(key, { ...spec, resource: 'TP1' })).toThrow('Resource unavailable');

  // Same-project task subscription succeeds and receives matching events with currentTask.
  const sub = subscribe({ resource: 'TP1' }, projKey);
  db()
    .prepare(
      `INSERT INTO domain_outbox(event_id,event_type,subject_kind,subject_id,correlation_id,payload_json,created_at)
    VALUES (?,'task.changed.v2','task','TP1',?,'{"taskId":"TP1","projectId":"proj-a","changedFields":["phase"]}',?)`,
    )
    .run('tp1-evt', 'tp1-evt', Date.now());
  expect(new DomainOutboxDispatcher().drain()).toBe(1);

  const d = deps();
  d.run.mockResolvedValueOnce(response('tp1-evt', 'question'));
  await new EventCenter(d).tick();
  expect(d.run).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(d.run.mock.calls[0][0].content) as { currentTask?: { title?: string } };
  expect(payload.currentTask?.title).toBe('Project A task');

  // Create a draft as well, then move the conversation to another project.
  propose(projKey, { ...spec, resource: 'TP1', purpose: 'Second draft' });
  db().prepare("UPDATE sessions SET project_id='proj-b' WHERE conversation_id=?").run(projKey);

  // Trigger pauses active subscription, cancels draft, and hides old project subscriptions from the new project view.
  expect(db().prepare('SELECT state,revision,project_id FROM conversation_subscriptions WHERE id=?').get(sub.id)).toEqual(
    { state: 'paused', revision: 3, project_id: 'proj-a' },
  );
  expect(
    db().prepare("SELECT state FROM conversation_subscriptions WHERE purpose='Second draft'").get()?.state,
  ).toBe('cancelled');
  expect(view(projKey).subscriptions).toHaveLength(0);
  expect(() => change(projKey, { id: sub.id, revision: 3, action: 'resume' })).toThrow('Unavailable subscription');

  // Moving into project B allows creating new subscriptions scoped to project B.
  const subB = subscribe({ resource: 'TP2' }, projKey);
  expect(view(projKey).subscriptions.map((s) => s.id)).toEqual([subB.id]);

  // Moving the subscribed task out of project B marks the subscription unavailable and blocks routing.
  db().exec("UPDATE tasks SET project_id='proj-a' WHERE task_id='TP2'");
  expect(view(projKey).subscriptions[0]?.unavailable).toBe(true);
  db()
    .prepare(
      `INSERT INTO domain_outbox(event_id,event_type,subject_kind,subject_id,correlation_id,payload_json,created_at)
    VALUES (?,'task.changed.v2','task','TP2',?,'{"taskId":"TP2","projectId":"proj-b","changedFields":["phase"]}',?)`,
    )
    .run('tp2-stale', 'tp2-stale', Date.now());
  expect(new DomainOutboxDispatcher().drain()).toBe(1);
  expect(db().prepare('SELECT 1 FROM subscription_deliveries WHERE subscription_id=?').get(subB.id)).toBeUndefined();

  // Deleting a project via ProjectStore detaches the session, pauses active subscriptions, and cancels drafts.
  db().exec("UPDATE tasks SET project_id='proj-b' WHERE task_id='TP2'");
  propose(projKey, { ...spec, resource: 'TP2', purpose: 'Draft before project delete' });
  new ProjectStore().delete('proj-b');
  expect(db().prepare('SELECT project_id FROM sessions WHERE conversation_id=?').get(projKey)?.project_id).toBeNull();
  expect(db().prepare('SELECT state,revision FROM conversation_subscriptions WHERE id=?').get(subB.id)).toEqual({
    state: 'paused',
    revision: 3,
  });
  expect(
    db().prepare("SELECT state FROM conversation_subscriptions WHERE purpose='Draft before project delete'").get()?.state,
  ).toBe('cancelled');
  expect(view(projKey).subscriptions).toHaveLength(0);
});
