import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ComposioSessionsAdapter } from '../../connectors/composio-sessions.js';
import { connectorIdentityKey } from '../../connectors/connector-identity.js';
import { definitions } from '../../connectors/eventSources/index.js';
import { reconcileConnectorAccount } from '../../storage/sqlite/connector-account-repository.js';
import { connectionBindings } from '../../storage/sqlite/connection-wait-repository.js';
import { upsertConnectorConnection, upsertConnectorInstallation } from '../../storage/sqlite/connector-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { openXopcDatabase, closeXopcDatabase, getSqliteDatabase as db } from '../../storage/sqlite/index.js';
import { EventCenter } from '../delivery.js';
import { SourceCoordinator } from '../sources.js';
import { availableSources, sources as registry } from '../registry.js';
import { change, history, propose, proposeChecked, view } from '../subscriptions.js';
import { ConfigSchema } from '../../config/schema.js';
import { addComposioBackend } from '../../connectors/composio-backends.js';
import { privateSignal } from '../../connectors/privateSignal.js';
import { ManagedComposioClient } from '../../connectors/composio-managed-client.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { resolveAssociation } from '../associations.js';
import { choose, discover, ownerView } from '../discovery.js';
import { installFollowups } from '../followups.js';
import { proposeMigration, rollbackMigration } from '../migration.js';
import { ManagedWatchSupervisor } from '../managed.js';
import { WatchCoordinator } from '../watchCoordinator.js';

let dir: string, key: string;
const session = () => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
const open = () => openXopcDatabase({ path: join(dir, 'xopc.db') });
const execute = vi.fn();
const search = vi.fn();
function install(toolkit: string, number = 1) {
  const connectorId = 'composio-' + toolkit;
  const principalId = 'local-owner';
  const installation = upsertConnectorInstallation({
    id: connectorId + '-' + principalId,
    connectorId,
    principalId,
    enabled: true,
    maxScope: 'read',
    confirmationPolicy: 'writes',
    allowedAgentIds: [],
    selectedAccountIds: null,
  });
  const identity = {
    email: 'user' + number + '@example.org',
    username: 'user' + number,
    workspaceId: 'T123',
    userId: 'U' + number,
  };
  const connection = upsertConnectorConnection({
    id: toolkit + number,
    installationId: installation.id,
    connectorId,
    principalId,
    identity,
    alias: 'Team',
    provider: 'composio',
    providerConnectionId: 'upstream-' + (toolkit === 'github' ? 'gh-' : toolkit === 'slack' ? 'sl-' : '') + number,
    status: 'active',
    isDefault: true,
    metadata: { providerPrincipalId: 'remote-user' },
  });
  reconcileConnectorAccount({
    connectionId: connection.id,
    backendId: 'test',
    identityKey: connectorIdentityKey(toolkit, identity)!,
    identity,
  });
  return connection;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'watch-'));
  open();
  seedTestAgentCatalog({ agents: [{ id: 'main', workspace: dir, enabled: true }] });
  addComposioBackend({ id: 'test', mode: 'managed', label: 'Cloud' });
  key = session();
  execute.mockReset();
  search.mockReset().mockImplementation(async ({ query }) => {
    const actions = [...definitions.values()].flatMap((d) => d.actions(d.example));
    actions.push({ id: 'GITHUB_GET_A_REPOSITORY', fields: ['owner', 'repo'] });
    const action = actions.find((a) => a.id === query)!;
    return {
      toolSchemas: {
        [query]: { inputSchema: { type: 'object', properties: Object.fromEntries(action.fields.map((k) => [k, {}])) } },
      },
    };
  });
  vi.spyOn(ComposioSessionsAdapter.prototype, 'createSession').mockResolvedValue({
    execute,
    search,
  } as unknown as Awaited<ReturnType<ComposioSessionsAdapter['createSession']>>);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
});
function spec(id: string, accountRef?: string) {
  const def = definitions.get(id)!;
  return {
    version: 2,
    purpose: 'Notify',
    mode: 'immediate',
    selectors: [{ definition: id, type: def.type, scope: def.example, accountRef }],
  };
}
async function start(id: string, conversation = key) {
  const draft = await proposeChecked(conversation, spec(id));
  const ref = { id: draft.id, revision: 1, action: 'activate', planDigest: draft.planDigest };
  expect(() => change(conversation, { ...ref, planDigest: 'stale' })).toThrow();
  change(conversation, ref);
  change(conversation, ref);
  return { source: draft.selectors[0].source, id: draft.id, revision: 2 };
}
const poll = async (source: string) => {
  db().exec('UPDATE event_watches SET due=0');
  await new WatchCoordinator().poll(source, new AbortController().signal);
};
const threadId = '18fa02cae121215d';
const mail = (...ids: string[]) => ({
  data: { id: threadId, messages: ids.map((id) => ({ id, threadId, snippet: 'private' })) },
});

it('pins account refs to the transcript, checks schemas and never binds during preview', async () => {
  const one = install('gmail');
  install('gmail', 2);
  const source = view(key).sources.find((s) => s.source === 'gmail.thread')!;
  expect(source.accounts).toHaveLength(2);
  expect(JSON.stringify(source)).not.toContain('upstream-');
  expect(availableSources().find((s) => s.source === 'gmail.thread')).toBeUndefined();
  expect(() => propose(key, spec('gmail.thread'))).toThrow();
  const input = spec('gmail.thread', source.accounts![0].accountRef);
  expect(() => propose(session(), input)).toThrow();
  await proposeChecked(key, input, true);
  expect(execute).not.toHaveBeenCalled();
  expect(connectionBindings(key)).toHaveLength(0);
  expect(db().prepare('SELECT * FROM event_watches').all()).toEqual([]);
  search.mockResolvedValueOnce({ toolSchemas: {} });
  await expect(proposeChecked(key, input)).rejects.toThrow('Missing verified');
  upsertConnectorConnection({ ...one, status: 'revoked' });
  expect(view(key).sources.find((s) => s.source === 'gmail.thread')?.accounts).toHaveLength(1);
});

it('shares a baseline, survives restart and commits a silent receipt without appending a message', async () => {
  install('gmail');
  const a = await start('gmail.thread');
  execute.mockResolvedValueOnce(mail('a'));
  await poll(a.source);
  expect(view(key).subscriptions[0].watch?.status).toBe('live');
  expect(execute).toHaveBeenCalledWith(
    'GMAIL_FETCH_MESSAGE_BY_THREAD_ID',
    { thread_id: threadId },
    { account: 'upstream-1' },
  );
  const other = session();
  const b = await start('gmail.thread', other);
  expect(b.source).toBe(a.source);
  closeXopcDatabase();
  open();
  execute.mockResolvedValueOnce(mail('a', 'b'));
  await poll(a.source);
  expect(db().prepare('SELECT subscription_id FROM subscription_deliveries').all()).toEqual([
    { subscription_id: a.id },
  ]);
  const run = vi.fn<ConstructorParameters<typeof EventCenter>[0]['run']>(async (input) => {
    const { events } = JSON.parse(input.content);
    return JSON.stringify({
      items: [{ eventId: events[0].eventId, decision: 'observe', evidenceRefs: [] }],
      presentation: { kind: 'silent', reason: 'observed' },
    });
  });
  await new EventCenter({ run, busy: () => false, notify: vi.fn() }).tick();
  expect(history(key)).toHaveLength(1);
  expect(db().prepare('SELECT projection_status FROM automation_events WHERE source=?').all(a.source)).toEqual([
    { projection_status: 'projected' },
  ]);
  expect(db().prepare('SELECT * FROM automation_event_deliveries').all()).toHaveLength(0);
  expect(db().prepare('SELECT * FROM memory_learning_jobs').all()).toHaveLength(0);
  expect(db().prepare('SELECT * FROM transcript_entries').all()).toHaveLength(0);
  change(key, { action: 'cancel', id: a.id, revision: 2 });
  execute.mockResolvedValueOnce(mail('a', 'b', 'c'));
  await poll(a.source);
  expect(
    db().prepare('SELECT subscription_id FROM subscription_deliveries WHERE subscription_id=?').all(b.id!),
  ).toHaveLength(1);
  change(other, { action: 'cancel', id: b.id, revision: 2 });
  await poll(a.source);
  expect(execute).toHaveBeenCalledTimes(3);
});

it('rejects an in-flight result after revocation and allows local cancellation', async () => {
  const conn = install('gmail');
  const a = await start('gmail.thread');
  execute.mockResolvedValueOnce(mail('a'));
  await poll(a.source);
  execute.mockImplementationOnce(() => {
    upsertConnectorConnection({ ...conn, status: 'revoked' });
    return mail('a', 'b');
  });
  await poll(a.source);
  expect(view(key).subscriptions[0].unavailable).toBe(true);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(0);
  change(key, { action: 'cancel', id: a.id, revision: 2 });
});

it('paginates Slack without admitting partial reads or replaying prior messages', async () => {
  install('slack');
  const a = await start('slack.channel');
  const messages = [{ ts: '1700000000.123456', text: 'baseline' }];
  execute.mockResolvedValueOnce({ messages });
  await poll(a.source);
  execute.mockResolvedValueOnce({ messages, has_more: true });
  await poll(a.source);
  expect(view(key).subscriptions[0].watch?.status).toBe('degraded');
  execute
    .mockResolvedValueOnce({ messages: [{ ts: '1700000002.000001' }], response_metadata: { next_cursor: 'next' } })
    .mockResolvedValueOnce({ messages: [{ ts: '1700000001.000001' }] });
  await poll(a.source);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(2);
  expect(execute.mock.lastCall?.[1]).toMatchObject({
    channel: 'C12345678',
    oldest: '1700000000.123456',
    cursor: 'next',
  });
});

it('separates head transitions from comments and rejects a repository identity change', async () => {
  install('github');
  const a = await start('github.pull');
  const pr = (version: string, id = 81) => ({
    number: 418,
    head: { sha: version.repeat(40) },
    base: { repo: { id, full_name: 'acme/payments' } },
  });
  const comments = [
    { id: 23, updated_at: '2026-12-17', pull_request_url: 'https://api.github.com/repos/acme/payments/pulls/418' },
  ];
  for (const [head, rows] of [
    [pr('a'), []],
    [pr('b'), comments],
    [pr('a'), comments],
    [pr('b', 82), comments],
  ]) {
    execute.mockResolvedValueOnce(head).mockResolvedValueOnce(rows);
    await poll(a.source);
  }
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(3);
  expect(view(key).subscriptions[0].watch?.status).toBe('degraded');
});

it('only lets MCP propose and prevents stale drafts from activating', async () => {
  const { CapabilityDispatcher } = await import('../../capabilities/runtime/dispatcher.js');
  const { registerEventTools, mcpEventTools } = await import('../../mcp/event-subscription-tools.js');
  const dispatcher = new CapabilityDispatcher();
  registerEventTools(dispatcher);
  for (const [id, entry] of Object.entries(mcpEventTools)) dispatcher.exposeToMcp(id, entry);
  const ctx = {
    principalId: 'local-owner',
    conversationId: key,
    scopes: ['gateway.admin'],
    surface: 'mcp',
    authorize: () => true,
  } as const;
  install('gmail');
  const result = (await dispatcher.call('xopc.events.inspect', {}, ctx)) as ReturnType<typeof view>;
  const input = spec('gmail.thread', result.sources.find((s) => s.source === 'gmail.thread')!.accounts![0].accountRef);
  const capability = 'xopc.events.propose';
  const expected = { ...dispatcher.describe(capability, ctx), idempotencyKey: 'watch-1' };
  await dispatcher.call(capability, input, ctx, expected);
  await dispatcher.call(capability, input, ctx, expected);
  expect(search).toHaveBeenCalledTimes(1);
  const draft = view(key).subscriptions[0];
  expect(draft.state).toBe('draft');
  const confirm = { id: draft.id, action: 'activate', revision: 1, planDigest: draft.planDigest };
  await expect(dispatcher.call(capability, confirm, ctx, expected)).rejects.toThrow();
  db().exec('UPDATE conversation_subscriptions SET created_at=0');
  expect(() => change(key, confirm)).toThrow('Expired');
  expect(execute).not.toHaveBeenCalled();
});

it('checks Slack thread membership and keeps the cursor on a scope violation', async () => {
  install('slack');
  const ref = await start('slack.thread');
  const thread_ts = '1700000000.123456',
    ts = '1700000001.222222';
  execute.mockResolvedValueOnce({ messages: [{ ts: thread_ts }] });
  await poll(ref.source);
  const before = db().prepare('SELECT cursor FROM event_watches').get();
  execute.mockResolvedValueOnce({ messages: [{ ts, thread_ts: '1700000000.111111' }] });
  await poll(ref.source);
  expect(db().prepare('SELECT cursor FROM event_watches').get()).toEqual(before);
  execute.mockResolvedValueOnce({ messages: [{ ts, thread_ts }] });
  await poll(ref.source);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(1);
});

it('blocks policy bypass, stale refs and raw internal selectors, then stops after session reset', async () => {
  const { resetSessionRecord } = await import('../../storage/sqlite/session-repository.js');
  install('gmail');
  const ref = await start('gmail.thread');
  expect(() =>
    propose(key, {
      purpose: 'bypass',
      resource: 'gmail:' + threadId,
      selectors: [{ source: ref.source, type: 'message.received' }],
    }),
  ).toThrow();
  db().exec("UPDATE connector_installations SET confirmation_policy='always'");
  await poll(ref.source);
  expect(execute).not.toHaveBeenCalled();
  expect(view(key).subscriptions[0].unavailable).toBe(true);
  db().exec("UPDATE connector_installations SET confirmation_policy='writes'");
  const old = view(key).sources.find((s) => s.source === 'gmail.thread')!.accounts![0].accountRef;
  resetSessionRecord(key, dir);
  expect(() => propose(key, spec('gmail.thread', old))).toThrow();
  await poll(ref.source);
  expect(execute).not.toHaveBeenCalled();
});

it('keeps connector-free device subscriptions on the SDK path', async () => {
  const { registerEventSource, sources } = await import('../registry.js');
  const { admitPage } = await import('../sources.js');
  const { z } = await import('zod');
  const off = registerEventSource('device', {
    id: 'desk',
    type: 'device.offline',
    version: 1,
    schema: z.strictObject({ online: z.boolean() }),
    watch: () => {},
  });
  try {
    const source = 'extension:device:desk';
    const draft = propose(key, {
      resource: 'desk',
      purpose: 'Monitor',
      selectors: [{ source, type: 'device.offline' }],
    });
    change(key, { action: 'activate', id: draft.id, revision: 1 });
    const send = () =>
      admitPage(source, sources.get(source)!.grant, [
        { resource: 'desk', nativeId: 'offline', payload: { online: false } },
      ]);
    send();
    expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(1);
    change(key, { action: 'cancel', id: draft.id, revision: 2 });
    expect(view(key).subscriptions).toHaveLength(0);
  } finally {
    off();
  }
});

it('splits large windows and refuses out-of-scope mail without moving the cursor', async () => {
  install('gmail');
  const draft = await proposeChecked(key, { ...spec('gmail.thread'), mode: 'collect' });
  change(key, { id: draft.id, action: 'activate', revision: 1, planDigest: draft.planDigest });
  const source = draft.selectors[0].source;
  execute.mockResolvedValueOnce(mail('a'));
  await poll(source);
  const before = db().prepare('SELECT cursor FROM event_watches').get();
  execute.mockResolvedValueOnce({ data: { id: threadId, messages: [{ id: 'other', threadId: 'outside' }] } });
  await poll(source);
  expect(db().prepare('SELECT cursor FROM event_watches').get()).toEqual(before);
  execute.mockResolvedValueOnce(mail('a', ...Array.from({ length: 25 }, (_, i) => String(i))));
  await poll(source);
  expect(db().prepare('SELECT count(*) n FROM subscription_deliveries GROUP BY batch_id ORDER BY n').all()).toEqual([
    { n: 1 },
    { n: 12 },
    { n: 12 },
  ]);
});

it('releases a stalled watch on shutdown and rejects work arriving after cancellation', async () => {
  install('gmail');
  const ref = await start('gmail.thread');
  const signal = new AbortController();
  let done!: () => void;
  const wait = new Promise<void>((resolve) => {
    done = resolve;
  });
  search.mockReturnValueOnce(wait);
  const pending = new WatchCoordinator().poll(ref.source, signal.signal);
  await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  change(key, { id: ref.id, revision: ref.revision, action: 'cancel' });
  signal.abort();
  await pending;
  done();
  expect(execute).not.toHaveBeenCalled();
  expect(db().prepare('SELECT * FROM event_watches').all()).toHaveLength(0);
});

it('checks the action contract again at confirmation before any read', async () => {
  const { changeChecked } = await import('../subscriptions.js');
  install('gmail');
  const draft = await proposeChecked(key, spec('gmail.thread'));
  search.mockResolvedValueOnce({ toolSchemas: {} });
  await expect(
    changeChecked(key, { id: draft.id, action: 'activate', planDigest: draft.planDigest, revision: 1 }),
  ).rejects.toThrow('Missing verified');
  expect(view(key).subscriptions[0].state).toBe('draft');
  expect(execute).not.toHaveBeenCalled();
});

async function activate(input: unknown) {
  const draft = await proposeChecked(key, input);
  change(key, { action: 'activate', id: draft.id, revision: 1, planDigest: draft.planDigest });
  return draft;
}
it('persists private wakeups before replay, validates the stream, compensates gaps and releases after cancellation', async () => {
  install('slack');
  let response: Record<string, unknown> = {};
  const api = vi.spyOn(ManagedComposioClient.prototype, 'privateTrigger').mockImplementation(async (cmd) => ({
    ...cmd,
    version: 1,
    slug: 'SLACK_CHANNEL_MESSAGE_RECEIVED',
    triggerId: 'tr1',
    expires: Date.now() + 900000,
    items: [],
    nextCursor: cmd.after ?? 0,
    gap: false,
    supported: true,
    released: true,
    ...response,
  }));
  const input = spec('slack.channel');
  const draft = await activate({ ...input, selectors: [{ ...input.selectors[0], transport: 'managed' }] });
  const source = draft.selectors[0].source;
  const step = async () => {
    db().exec('UPDATE event_trigger_leases SET due=0');
    await new ManagedWatchSupervisor().step(source);
  };
  const lease = () => db().prepare('SELECT * FROM event_trigger_leases').get();
  await step();
  expect(lease()).toBeUndefined();
  execute.mockResolvedValueOnce({ messages: [] });
  await poll(source);
  api.mockRejectedValueOnce(new Error('timeout'));
  await step();
  const first = lease()!;
  expect(first.state).toBe('degraded');
  await step();
  expect(lease()).toMatchObject({ state: 'live', watch_key: first.watch_key });
  response = { channel: 'WRONG', nextCursor: 1, items: [{ sequence: 1, delivery: 'a' }] };
  await step();
  expect(lease()).toMatchObject({ cursor: 0, state: 'degraded' });
  delete response.channel;
  await step();
  expect(lease()).toMatchObject({ cursor: 1, state: 'live' });
  execute.mockResolvedValue({ messages: [{ ts: '1700000001.000001', text: 'hello' }] });
  await poll(source);
  closeXopcDatabase();
  open();
  response = { gap: true, nextCursor: 5 };
  await step();
  expect(api.mock.lastCall![0]).toMatchObject({ action: 'read', after: 1, key: first.watch_key });
  expect(lease()).toMatchObject({ cursor: 5, gap: 1 });
  await poll(source);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(1);
  response = {};
  db().exec('UPDATE event_trigger_leases SET expires=expires-800000');
  await step();
  expect(api.mock.lastCall![0].action).toBe('renew');
  change(key, { id: draft.id, revision: 2, action: 'cancel' });
  await step();
  expect(api.mock.lastCall![0].action).toBe('release');
  expect(lease()).toBeUndefined();
  expect(privateSignal({ metadata: { trigger_id: 'tr1' } })).toBe(true);
  expect(privateSignal({ metadata: { trigger_id: 'unrelated' } })).toBe(false);
});

const url = 'https://github.com/acme/payments/pull/';
const repo = { id: 81, full_name: 'acme/payments' };
const pr = (number: number, head = 'a') => ({ number, base: { repo }, head: { sha: head.repeat(40) } });
it('verifies two targets separately, keeps exclusions and bounds derived subscriptions by their origin', async () => {
  install('slack');
  install('github');
  const old = session();
  appendTranscriptEntry(old, { role: 'user', content: url + '418', timestamp: Date.now() });
  const config = ConfigSchema.parse({});
  let messages: object[] = [],
    head = 'a';
  execute.mockImplementation(async (slug, args) => {
    if (slug === 'GITHUB_GET_A_REPOSITORY') return repo;
    if (slug === 'GITHUB_GET_A_PULL_REQUEST') return pr(Number(args.pull_number), head);
    return { messages };
  });
  const root = await activate({
    ...spec('slack.channel'),
    discovery: {},
    follow: { repository: repo.full_name, maxTargets: 2, expires: Date.now() + 3600000, changes: ['head'] },
  });
  const source = root.selectors[0].source;
  await poll(source);
  const read = async (ts: string, text: string) => {
    messages = [{ ts, text }];
    await poll(source);
    for (let i = 0; i < 3; i++) await resolveAssociation(new AbortController().signal);
    discover(config);
  };
  const request = '<@U1> see ' + url + '418 and <' + url + '419|other>';
  await read('1700000000.000001', '`<@U1>` ' + url + '420');
  expect(view(key).subscriptions).toHaveLength(1);
  await read('1700000001.000001', request.replace('U1', 'U2'));
  expect(view(key).subscriptions).toHaveLength(1);
  await read('1700000002.000001', request);
  const choices = () => ownerView(key, config).choices!;
  expect(choices()).toHaveLength(2);
  const candidate = view(key).subscriptions.find((s) => s.resource === url + '418')!;
  execute.mockClear();
  await poll(candidate.selectors.find((x) => x.source !== source)!.source);
  expect(execute).not.toHaveBeenCalled();
  for (const q of choices()) {
    const dest = q.candidates[0];
    if (dest) expect(dest.id).toBe(old);
    choose(config, key, {
      action: 'choose',
      choice: q.id,
      stamp: q.stamp,
      mode: dest ? 'bind' : 'exclude',
      destination: dest?.id,
      transcript: dest?.transcript,
    });
  }
  expect(view(old).recent).toHaveLength(1);
  const bound = view(old).subscriptions[0];
  const gh = bound.selectors.find((s) => s.source !== source)!.source;
  await poll(gh);
  head = 'b';
  await poll(gh);
  expect(view(old).recent).toHaveLength(2);
  await read('1700000003.000001', request);
  expect(choices()).toHaveLength(0);
  expect(view(old).recent).toHaveLength(3);
  change(old, { id: bound.id, revision: bound.revision, action: 'cancel' });
  change(key, { id: root.id, revision: 2, action: 'pause' });
  change(key, { id: root.id, revision: 3, action: 'resume', planDigest: root.planDigest });
  await poll(source);
  await read('1700000003.000002', request);
  expect(choices()).toHaveLength(0);
  await read('1700000003.000003', '<@U1> ' + url + '420');
  expect(choices()).toHaveLength(1);
  change(key, { id: root.id, revision: 4, action: 'cancel' });
  await read('1700000004.000001', '<@U1> ' + url + '420');
  expect(view(old).subscriptions).toHaveLength(0);
  expect(view(key).subscriptions).toHaveLength(0);
});

it('switches an unchanged legacy rule only on confirmation and rolls back without dual delivery', async () => {
  vi.stubEnv('XOPC_EVENT_DEMO_TOKEN', 'fixture');
  const dispose = installFollowups(
    JSON.stringify([
      {
        id: 'demo',
        gmail: { account: 'demo', thread: threadId, address: 'user1@example.org', token: 'XOPC_EVENT_DEMO_TOKEN' },
      },
    ]),
  );
  try {
    const old = propose(key, {
      purpose: 'mail',
      resource: 'gmail:demo:' + threadId,
      selectors: [{ source: 'extension:followups:demo.gmail', type: 'gmail.thread.message' }],
    });
    change(key, { id: old.id, revision: 1, action: 'activate' });
    const request = { id: old.id, revision: 2, action: 'migrate' };
    install('gmail', 2);
    await expect(proposeMigration(key, request)).rejects.toThrow('Account mismatch');
    install('gmail');
    const accounts = {
      gmail: view(key)
        .sources.find((x) => x.source === 'gmail.thread')!
        .accounts!.find((a) => a.label.includes('user1'))!.accountRef,
    };
    const draft = await proposeMigration(key, { ...request, accounts });
    expect((await proposeMigration(key, { ...request, accounts })).id).toBe(draft.id);
    expect(view(key).subscriptions).toHaveLength(2);
    const active = () =>
      view(key)
        .subscriptions.filter((s) => s.state === 'active')
        .map((s) => s.id);
    expect(active()).toEqual([old.id]);
    expect(execute).not.toHaveBeenCalled();
    const activate = { id: draft.id, revision: 1, action: 'activate', planDigest: draft.planDigest };
    change(key, activate);
    expect(active()).toEqual([draft.id]);
    expect(() => change(key, { action: 'resume', id: old.id, revision: 3 })).toThrow();
    execute.mockResolvedValueOnce(mail('a'));
    await poll(draft.selectors[0].source);
    expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(0);
    const rollback = { id: draft.id, revision: 2, action: 'rollbackMigration' };
    expect(() => rollbackMigration(key, { ...rollback, revision: 1 })).toThrow();
    expect(active()).toEqual([draft.id]);
    rollbackMigration(key, rollback);
    expect(active()).toEqual([old.id]);
    const another = session();
    const selector = { source: 'extension:followups:demo.gmail', type: 'gmail.thread.message' };
    const other = propose(another, { purpose: 'separate', resource: 'gmail:demo:' + threadId, selectors: [selector] });
    change(another, { id: other.id, revision: 1, action: 'activate' });
    const instance = registry.get(selector.source)!;
    let version = 0;
    registry.set(selector.source, {
      ...instance,
      spec: {
        ...instance.spec,
        read: async () => ({
          cursor: String(++version),
          items: [
            {
              nativeId: String(version),
              resource: 'gmail:demo:' + threadId,
              payload: { text: 'message', thread: threadId },
            },
          ],
        }),
      },
    });
    try {
      for (let v = 1; v <= 2; v++) {
        const coordinator = new SourceCoordinator();
        coordinator.sync();
        await vi.waitFor(() =>
          expect(
            db()
              .prepare('SELECT cursor FROM event_source_cursors WHERE source=?')
              .get(selector.source + ':' + instance.grant)?.cursor,
          ).toBe(String(v)),
        );
        coordinator.stop();
        expect(db().prepare('SELECT * FROM subscription_deliveries WHERE subscription_id=?').all(old.id!)).toHaveLength(
          v - 1,
        );
        expect(
          db().prepare('SELECT * FROM subscription_deliveries WHERE subscription_id=?').all(other.id!),
        ).toHaveLength(v);
      }
    } finally {
      registry.set(selector.source, instance);
    }
    const stale = await proposeMigration(key, { ...request, revision: 4, accounts });
    change(key, { action: 'pause', id: old.id, revision: 4 });
    expect(() => change(key, { ...activate, id: stale.id, planDigest: stale.planDigest })).toThrow();
    expect(active()).toEqual([]);
  } finally {
    dispose();
  }
});

it('batches by verified PR, preserves late mail, cites receipts silently and produces only local drafts', async () => {
  install('slack');
  install('github');
  const gmail = install('gmail');
  let head = 'a',
    ids = ['a'],
    messages: object[] = [],
    comments: object[] = [];
  execute.mockImplementation(async (slug) => {
    if (slug === 'GITHUB_GET_A_PULL_REQUEST') return pr(418, head);
    if (slug === 'GITHUB_LIST_REVIEW_COMMENTS_ON_A_PULL_REQUEST') return comments;
    if (slug === 'GMAIL_FETCH_MESSAGE_BY_THREAD_ID') return mail(...ids);
    return { messages };
  });
  const input = {
    ...spec('slack.channel'),
    mode: 'collect',
    selectors: ['slack.channel', 'github.pull', 'gmail.thread'].flatMap((id) => spec(id).selectors),
  };
  await expect(proposeChecked(key, input)).rejects.toThrow();
  const rule = await activate({ ...input, target: { kind: 'pull_request', url: url + '418' } });
  const [slack, gh, mailSource] = rule.selectors.map((s) => s.source);
  for (const s of [slack, gh, mailSource]) await poll(s);
  messages = [{ ts: '1700000001.000001', text: 'private unmatched' }];
  await poll(slack);
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(0);
  messages = [{ ts: '1700000002.000001', text: '<@U1> review ' + url + '418' }];
  await poll(slack);
  head = 'b';
  comments = [
    {
      id: 31,
      updated_at: 'version1',
      body: 'why?',
      pull_request_url: 'https://api.github.com/repos/acme/payments/pulls/418',
    },
  ];
  await poll(gh);
  expect(view(key).recent).toHaveLength(1);
  let late = false;
  const run = vi.fn<ConstructorParameters<typeof EventCenter>[0]['run']>(async (input) => {
    const { events, history, connectedPull } = JSON.parse(input.content);
    if (connectedPull.head !== 'b'.repeat(40)) throw new Error('Wrong target');
    return JSON.stringify({
      items: events.map((e: { eventId: string }) => ({
        eventId: e.eventId,
        decision: late ? 'ignore' : 'execute',
        evidenceRefs: late ? [history[0].eventId] : [],
      })),
      presentation: late
        ? { kind: 'silent', reason: 'already_handled' }
        : { kind: 'local_draft', text: 'Please check the boundary.' },
    });
  });
  const tick = async () => {
    db().exec('UPDATE subscription_batches SET due=0');
    await new EventCenter({ run, busy: () => false, notify: vi.fn() }).tick();
  };
  await tick();
  expect(history(key)).toHaveLength(3);
  expect(view(key).recent[0].text).toContain('站内草稿');
  const entries = () => db().prepare('SELECT entry_id FROM transcript_entries').all();
  const before = entries();
  expect(before.length).toBeGreaterThan(0);
  late = true;
  db().exec('UPDATE subscription_run_items SET completed=completed-1800000');
  ids.push('b');
  await poll(mailSource);
  await tick();
  expect(view(key).recent[0].state).toBe('silent');
  expect(entries()).toEqual(before);
  expect(history(key)).toHaveLength(4);
  late = false;
  ids.push('c');
  await poll(mailSource);
  await tick();
  expect(entries().length).toBe(before.length + 1);
  expect(db().prepare('SELECT * FROM event_reply_approvals').all()).toHaveLength(0);
  expect(db().prepare('SELECT * FROM subscription_drafts').all()).toHaveLength(0);
  expect(run).toHaveBeenCalledTimes(3);
  upsertConnectorConnection({ ...gmail, status: 'revoked' });
  execute.mockClear();
  await poll(gh);
  expect(execute).not.toHaveBeenCalled();
  expect(history(key)).toHaveLength(0);
});

it('preserves on-demand PR access when migrating a Slack-only pilot', async () => {
  vi.stubEnv('XOPC_EVENT_DEMO_TOKEN', 'fixture');
  const dispose = installFollowups(
    JSON.stringify([
      {
        id: 'demo',
        github: {
          account: 'user1',
          owner: 'acme',
          repo: 'payments',
          number: 418,
          repositoryId: 81,
          watch: false,
          token: 'XOPC_EVENT_DEMO_TOKEN',
        },
        slack: { team: 'T123', owner: 'U1', channel: 'C12345678', account: 'test' },
      },
    ]),
  );
  try {
    install('slack');
    install('github');
    const old = propose(key, {
      purpose: 'review',
      resource: 'github:user1:81:418',
      selectors: [{ source: 'extension:followups:demo.slack', type: 'slack.review.request' }],
    });
    change(key, { id: old.id, revision: 1, action: 'activate' });
    const request = { id: old.id, revision: 2, action: 'migrate' };
    execute.mockResolvedValueOnce({ ...pr(418), base: { repo: { ...repo, id: 83 } } });
    await expect(proposeMigration(key, request)).rejects.toThrow('Repository mismatch');
    execute.mockResolvedValueOnce(pr(418));
    const draft = await proposeMigration(key, request);
    const confirm = { id: draft.id, revision: 1, action: 'activate', planDigest: draft.planDigest };
    const destination = session();
    db()
      .prepare(
        `INSERT INTO conversation_subscriptions
        (id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at,parent_id)
        SELECT 'linked',conversation_id,active_transcript_id,agent_id,'review','github:user1:81:418',
          'collect','on_change','active',1,? FROM sessions WHERE conversation_id=?`,
      )
      .run(String(old.id), destination);
    db().exec(`
      INSERT INTO subscription_batches(id,subscription_id,revision,partition_id,opened,due,state)
        VALUES('review-batch','linked',1,'pr',1,1,'published');
      INSERT INTO event_reply_approvals(send_key,batch_id,conversation_id,transcript_id,resource,target_key,
        approval_json,digest,expires_at,state)
        SELECT 'approval','review-batch',conversation_id,transcript_id,resource,'thread','{}','hash',1,'unknown'
          FROM conversation_subscriptions WHERE id='linked';
    `);
    expect(() => change(key, confirm)).toThrow('Stale migration');
    expect(view(key).subscriptions.find((s) => s.id === old.id)?.state).toBe('active');
    db().exec("UPDATE event_reply_approvals SET state='sent' WHERE send_key='approval'");
    change(key, confirm);
    const migrated = view(key).subscriptions.find((s) => s.id === draft.id)!;
    expect(migrated.watches?.[1].verificationOnly).toBe(true);
    expect(migrated.watches?.[0].removable).toBe(false);
    expect(() => change(key, { id: draft.id, revision: 2, action: 'remove', selector: draft.selectors[0] })).toThrow();
    execute.mockClear();
    await poll(draft.selectors[1].source);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it('rejects the old grant if the same connection is re-enabled before a pending read returns', async () => {
  const connection = install('gmail');
  const sub = await start('gmail.thread');
  execute.mockResolvedValueOnce(mail('a'));
  await poll(sub.source);
  upsertConnectorConnection({ ...connection, alias: 'renamed' });
  expect(view(key).subscriptions[0].unavailable).toBe(false);
  execute.mockImplementationOnce(() => {
    upsertConnectorConnection({ ...connection, status: 'revoked' });
    upsertConnectorConnection({ ...connection, status: 'active' });
    return mail('a', 'b');
  });
  await poll(sub.source);
  closeXopcDatabase();
  open();
  expect(db().prepare('SELECT * FROM event_receipts').all()).toHaveLength(0);
  expect(view(key).subscriptions[0].unavailable).toBe(true);
  expect((await start('gmail.thread')).source).not.toBe(sub.source);
});

it('can remove an unavailable secondary scope only by pausing and reconfirming the narrower plan', async () => {
  install('github');
  const gmail = install('gmail');
  execute.mockResolvedValue(pr(418));
  const sub = await activate({
    ...spec('github.pull'),
    target: { kind: 'pull_request', url: url + '418' },
    selectors: [...spec('github.pull').selectors, ...spec('gmail.thread').selectors],
  });
  upsertConnectorConnection({ ...gmail, status: 'revoked' });
  const watches = view(key).subscriptions[0].watches!;
  expect(watches[0].status).not.toBe('needs_auth');
  expect(watches[1].status).toBe('needs_auth');
  const remove = { id: sub.id, revision: 2, action: 'remove' };
  expect(() => change(key, { ...remove, selector: sub.selectors[0] })).toThrow();
  change(key, { ...remove, selector: sub.selectors[1] });
  const next = view(key).subscriptions[0];
  expect(next.state).toBe('paused');
  expect(next.watches).toHaveLength(1);
  expect(next.planDigest).not.toBe(sub.planDigest);
  expect(() => change(key, { action: 'resume', id: sub.id, revision: 3, planDigest: sub.planDigest })).toThrow();
  change(key, { action: 'resume', id: sub.id, revision: 3, planDigest: next.planDigest });
  expect(view(key).subscriptions[0].unavailable).toBe(false);
});

it('releases a lease on disable and retires the ID of a trigger created after cancellation', async () => {
  install('slack');
  const calls = vi.spyOn(ManagedComposioClient.prototype, 'privateTrigger').mockImplementation(async (cmd) => ({
    ...cmd,
    version: 1,
    slug: 'SLACK_CHANNEL_MESSAGE_RECEIVED',
    triggerId: 'late',
    expires: Date.now() + 900000,
    items: [],
    nextCursor: 0,
    gap: false,
    supported: true,
    released: true,
  }));
  const spec1 = spec('slack.channel');
  const draft = await activate({ ...spec1, selectors: [{ ...spec1.selectors[0], transport: 'managed' }] });
  const source = draft.selectors[0].source;
  execute.mockResolvedValueOnce({ messages: [] });
  await poll(source);
  const supervisor = new ManagedWatchSupervisor();
  const pending = supervisor.step(source);
  change(key, { id: draft.id, revision: 2, action: 'cancel' });
  await pending;
  await supervisor.step(source);
  expect(privateSignal({ metadata: { trigger_id: 'late' } })).toBe(true);
  await activate({ ...spec1, selectors: [{ ...spec1.selectors[0], transport: 'managed' }] });
  execute.mockResolvedValueOnce({ messages: [] });
  await poll(source);
  await supervisor.step(source);
  // Simulate a committed ensure whose response never reached this host.
  db().exec('DELETE FROM event_trigger_retired; UPDATE event_trigger_leases SET trigger_id=NULL');
  vi.stubEnv('XOPC_EVENT_CENTER', '0');
  new WatchCoordinator().sync();
  await vi.waitFor(() => expect(calls.mock.lastCall![0].action).toBe('release'));
  await vi.waitFor(() => expect(privateSignal({ metadata: { trigger_id: 'late' } })).toBe(true));
});

it('supports connected GitHub PR subscriptions in project conversations and invalidates them on project change', async () => {
  db().exec(`
    INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES
      ('proj-a','Project A','proj-a',1,1),
      ('proj-b','Project B','proj-b',1,1);
  `);
  install('github');
  const projKey = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-a' }, dir).key;
  const oldRef = view(projKey).sources.find((s) => s.source === 'github.pull')!.accounts![0].accountRef;
  const draft = (await proposeChecked(projKey, spec('github.pull', oldRef))) as {
    id: string;
    revision: number;
    planDigest: string;
    selectors: { source: string }[];
  };
  change(projKey, { id: draft.id, revision: draft.revision, action: 'activate', planDigest: draft.planDigest });
  expect(db().prepare('SELECT project_id FROM conversation_subscriptions WHERE id=?').get(draft.id)?.project_id).toBe(
    'proj-a',
  );

  // Baseline poll, then second poll with a new commit SHA delivers one batch.
  execute.mockResolvedValueOnce(pr(418, 'a')).mockResolvedValueOnce([]);
  await poll(draft.selectors[0].source);
  execute.mockResolvedValueOnce(pr(418, 'b')).mockResolvedValueOnce([]);
  await poll(draft.selectors[0].source);
  expect(view(projKey).recent).toHaveLength(1);

  // Moving the conversation to another project invalidates the previous accountRef and pauses the subscription.
  db().prepare("UPDATE sessions SET project_id='proj-b' WHERE conversation_id=?").run(projKey);
  expect(db().prepare('SELECT state FROM conversation_subscriptions WHERE id=?').get(draft.id)?.state).toBe('paused');
  expect(view(projKey).subscriptions).toHaveLength(0);
  await expect(proposeChecked(projKey, spec('github.pull', oldRef))).rejects.toThrow();
});
