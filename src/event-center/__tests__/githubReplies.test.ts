import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { beforeEach, afterEach, vi, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { openXopcDatabase, closeXopcDatabase, getSqliteDatabase as db } from '../../storage/sqlite/index.js';
import { TaskOutboxService } from '../../tasks/task-outbox-service.js';
import { installFollowups, readers } from '../followups.js';
import { listReplies, replyAction } from '../githubReplies.js';
import { registerEventSource, sources } from '../registry.js';
import { EventCenter } from '../delivery.js';
import { admitPage } from '../sources.js';
import { recoverReplies } from '../replyReceipts.js';
import { draftTarget } from '../review.js';
import { change, propose } from '../subscriptions.js';

const config = () => ConfigSchema.parse({});
const resource = 'github:alice:81:418',
  source = 'extension:followups:demo.github';
const g = {
  account: 'alice',
  owner: 'team',
  repo: 'queue',
  repositoryId: 81,
  number: 418,
  token: 'XOPC_EVENT_TEST_READ_TOKEN',
  watch: true,
};
const endpoint = 'https://api.github.com/repos/team/queue/pulls/418';
const pageInfo = { hasNextPage: false };
const post = vi.fn<(body: string) => Promise<Response>>();
const fixture = () => ({
  viewer: { login: 'alice' },
  repository: {
    databaseId: 81,
    nameWithOwner: 'team/queue',
    pullRequest: {
      headRefOid: 'a'.repeat(40),
      baseRefOid: 'b'.repeat(40),
      state: 'OPEN',
      reviewThreads: {
        pageInfo,
        nodes: [
          {
            id: 'T7',
            isResolved: false,
            comments: {
              pageInfo,
              nodes: [
                {
                  id: 'original',
                  fullDatabaseId: '91',
                  body: 'start',
                  updatedAt: '1',
                  viewerDidAuthor: false,
                  replyTo: null as { id: string } | null,
                },
                {
                  id: 'question',
                  fullDatabaseId: '96',
                  body: 'updated?',
                  updatedAt: '2',
                  viewerDidAuthor: false,
                  replyTo: { id: 'original' },
                },
              ],
            },
          },
        ],
      },
    },
  },
});
let data: ReturnType<typeof fixture>, dir: string, key: string, batch: string, id: string, release: () => void;
const thread = () => data.repository.pullRequest.reviewThreads.nodes[0];
function answer(body: string) {
  thread().comments.nodes.push({
    id: 'reply',
    fullDatabaseId: '97',
    body,
    updatedAt: '3',
    viewerDidAuthor: true,
    replyTo: { id: 'original' },
  });
}
const list = () => listReplies(key, config);
const run = (action: unknown) => replyAction(key, action, config);
async function preview(body = 'Edited reply') {
  await run({ action: 'prepareReply', batch, body });
  const r = list()[0];
  expect(r.state).toBe('prepared');
  return { action: 'sendReply', key: r.approval!.key, digest: r.digest };
}
function receipt(body: string) {
  return Response.json(
    { id: 97, in_reply_to_id: 91, user: { login: 'alice' }, pull_request_url: endpoint, body },
    { status: 201 },
  );
}
function reopen() {
  closeXopcDatabase();
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  recoverReplies(true);
}
beforeEach(async () => {
  vi.stubEnv('XOPC_EVENT_CENTER', '1');
  vi.stubEnv('XOPC_EVENT_GITHUB_SEND', '1');
  vi.stubEnv('XOPC_EVENT_GITHUB_WRITERS', JSON.stringify({ demo: 'XOPC_EVENT_TEST_WRITE_TOKEN' }));
  vi.stubEnv('XOPC_EVENT_TEST_WRITE_TOKEN', 'write');
  vi.stubEnv(g.token, 'read');
  dir = mkdtempSync(join(tmpdir(), 'event-approval-'));
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  seedTestAgentCatalog({ agents: [{ id: 'main', workspace: dir, enabled: true }] });
  key = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
  data = fixture();
  post.mockReset().mockImplementation(async (body) => receipt(body));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://api.github.com/graphql') return Response.json({ data });
    expect(url).toBe(endpoint + '/comments/91/replies');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer write');
    return post(JSON.parse(String(init.body)).body);
  });
  release = installFollowups(JSON.stringify([{ id: 'demo', github: g }]));
  id = propose(key, { resource, purpose: 'review', selectors: [{ source, type: 'github.pull.changed' }] }).id;
  change(key, { id, revision: 1, action: 'activate' });
  batch = randomUUID();
  db()
    .prepare(
      "INSERT INTO subscription_batches(id,subscription_id,revision,partition_id,opened,due,state) VALUES(?,?,2,'',0,0,'published')",
    )
    .run(batch, id);
  const snapshot = await readers.get(resource)!.snapshot(new AbortController().signal);
  db()
    .prepare("INSERT INTO subscription_drafts VALUES(?,?,'T7',?,'active')")
    .run(batch, resource, draftTarget(snapshot, 'T7'));
  db()
    .prepare("INSERT INTO subscription_publications VALUES(?,'draft','[草稿 · T7] Original',?,1)")
    .run(batch, randomUUID());
});
afterEach(() => {
  release();
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('locks the exact reviewed body, identity, top-level comment and version through double click and restart', async () => {
  const action = await preview();
  const approval = list()[0].approval!;
  expect(approval).toMatchObject({
    account: 'alice',
    repository: 'team/queue',
    root: '91',
    thread: 'T7',
    version: 'question@2',
  });
  expect(post).not.toHaveBeenCalled();
  await expect(run({ ...action, root: '99' })).rejects.toThrow();
  await expect(run({ ...action, body: 'changed' })).rejects.toThrow();
  await expect(run({ ...action, digest: 'wrong' })).rejects.toThrow();
  const settled = await Promise.allSettled([run(action), run(action)]);
  expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(post).toHaveBeenCalledWith(approval.body);
  expect(list()[0]).toMatchObject({ state: 'sent', receipt: { id: '97', via: 'response' } });
  reopen();
  await expect(run(action)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
  expect(db().prepare('SELECT status FROM task_outbox_items').get()?.status).toBe('executed');
});

it.each([
  'cancel',
  'changed draft',
  'new preview',
  'manual answer',
  'resolved',
  'edited',
  'wrong account',
  'wrong repo',
  'new head',
  'new root',
  'changed body',
  'expired',
  'revoked',
  'paused',
  'disabled',
  'uninstalled',
])('blocks %s before any write', async (reason) => {
  const action = await preview();
  switch (reason) {
    case 'cancel':
      await run({ ...action, action: 'cancelReply' });
      break;
    case 'changed draft':
      db().exec("UPDATE subscription_publications SET body='changed'");
      break;
    case 'new preview':
      await preview('another');
      break;
    case 'manual answer':
      answer('Anything');
      break;
    case 'resolved':
      thread().isResolved = true;
      break;
    case 'edited':
      thread().comments.nodes[1].updatedAt = '4';
      break;
    case 'wrong account':
      data.viewer.login = 'other';
      break;
    case 'wrong repo':
      data.repository.databaseId = 82;
      break;
    case 'new head':
      data.repository.pullRequest.headRefOid = 'e'.repeat(40);
      break;
    case 'changed body':
      thread().comments.nodes[1].body = 'another question';
      break;
    case 'new root':
      thread().comments.nodes[0].fullDatabaseId = '112';
      break;
    case 'expired':
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001);
      break;
    case 'revoked':
      vi.stubEnv('XOPC_EVENT_TEST_WRITE_TOKEN', 'rotated');
      break;
    case 'paused':
      change(key, { action: 'pause', id, revision: 2 });
      break;
    case 'disabled':
      vi.stubEnv('XOPC_EVENT_GITHUB_SEND', '0');
      break;
    case 'uninstalled':
      release();
      break;
  }
  await expect(run(action)).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});

it('rechecks cancellation after network await and before dispatch', async () => {
  const action = await preview();
  const sending = run(action);
  change(key, { action: 'cancel', id, revision: 2 });
  await expect(sending).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});

it('recovers a lost response by exact echo, not by a similar comment, and never claims it through generic Outbox', async () => {
  const sourceReader = sources.get(source)!.spec.read!;
  const before = await sourceReader(undefined, new AbortController().signal);
  const action = await preview();
  post.mockRejectedValueOnce(new Error('timeout'));
  await run(action);
  const a = list()[0];
  expect(a.state).toBe('unknown');
  expect(a.receipt).toBeUndefined();
  const outbox = new TaskOutboxService();
  expect(outbox.reconcileStaleExecuting(0, Date.now() + 100000)).toBe(0);
  const executor = vi.fn();
  const reserved = db()
    .prepare('SELECT outbox_id FROM event_reply_approvals WHERE send_key = ?')
    .get(action.key) as { outbox_id: string } | undefined;
  expect(reserved?.outbox_id).toEqual(expect.any(String));
  expect(outbox.get(reserved!.outbox_id)?.toolName).toBe('github_review_reply');
  expect(await outbox.approveAndExecute({ id: reserved!.outbox_id, executor }))
    .toMatchObject({ ok: false, reason: 'conflict' });
  expect(executor).not.toHaveBeenCalled();
  db().exec("UPDATE event_reply_approvals SET state='sending'");
  reopen();
  expect(list()[0].state).toBe('unknown');
  await expect(run(action)).rejects.toThrow();
  await run({ ...action, action: 'noteReply', note: 'Reviewed manually' });
  answer('Edited reply');
  await run({ ...action, action: 'checkReply' });
  expect(list()[0]).toMatchObject({ state: 'unknown', manualNote: 'Reviewed manually' });
  thread().comments.nodes.pop();
  answer(a.approval!.body);
  const echoed = await sourceReader(before.cursor, new AbortController().signal);
  expect(echoed.items).toEqual([]);
  expect(list()[0]).toMatchObject({ state: 'sent', receipt: { id: '97', via: 'reconciliation' } });
  data.repository.pullRequest.headRefOid = 'f'.repeat(40);
  expect((await sourceReader(before.cursor, new AbortController().signal)).items).toHaveLength(1);
  expect(post).toHaveBeenCalledTimes(1);
});

it('keeps in-flight evidence after cancellation and read access revocation', async () => {
  const action = await preview();
  post.mockImplementationOnce(async () => {
    change(key, { action: 'cancel', id, revision: 2 });
    throw new Error('lost');
  });
  await run(action);
  expect(list()[0]).toMatchObject({ state: 'unknown', canCheck: false });
  await expect(run({ ...action, action: 'checkReply' })).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
});

it('does not report success from a mismatched receipt', async () => {
  const action = await preview();
  post.mockResolvedValueOnce(receipt('unrelated'));
  await run(action);
  expect(list()[0].state).toBe('unknown');
  expect(list()[0].receipt).toBeUndefined();
});

it('prevents two independently approved batches from posting to the same question version', async () => {
  const one = await preview();
  const next = randomUUID();
  db()
    .prepare(
      "INSERT INTO subscription_batches(id,subscription_id,revision,partition_id,opened,due,state) VALUES(?,?,2,'',0,0,'published')",
    )
    .run(next, id);
  db()
    .prepare(
      'INSERT INTO subscription_drafts SELECT ?,resource,target,version,state FROM subscription_drafts WHERE batch_id=?',
    )
    .run(next, batch);
  db()
    .prepare("INSERT INTO subscription_publications VALUES(?,'draft','[草稿 · T7] Other',?,1)")
    .run(next, randomUUID());
  await run({ action: 'prepareReply', batch: next, body: 'New suggestion' });
  const r = list().find((row) => row.batch === next)!;
  const two = { action: 'sendReply', key: r.approval!.key, digest: r.digest };
  const attempts = await Promise.allSettled([run(one), run(two)]);
  expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(db().prepare('SELECT * FROM task_outbox_items').all()).toHaveLength(1);
  expect(list().map((r) => r.state)).toEqual(['sent']);
});
it('keeps an unknown delivery locked when the switch is turned off and back on', async () => {
  const action = await preview();
  post.mockRejectedValueOnce(new Error('lost'));
  await run(action);
  vi.stubEnv('XOPC_EVENT_GITHUB_SEND', '0');
  expect(list()[0].state).toBe('unknown');
  await expect(preview()).rejects.toThrow();
  vi.stubEnv('XOPC_EVENT_GITHUB_SEND', '1');
  await expect(preview()).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
});

it('distinguishes replay, independent input, retry, reevaluation and an acknowledged echo in one trace', async () => {
  change(key, { action: 'cancel', id, revision: 2 });
  const other = 'extension:ci:build';
  const stop = registerEventSource('ci', {
    id: 'build',
    type: 'ci.done',
    version: 1,
    schema: z.object({}),
    watch: vi.fn(),
  });
  try {
    id = propose(key, {
      resource,
      purpose: 'review',
      selectors: [
        { source, type: 'github.pull.changed' },
        { source: other, type: 'ci.done' },
      ],
    }).id;
    change(key, { action: 'activate', id, revision: 1 });
    const gh = sources.get(source)!;
    const signal = new AbortController().signal;
    const initial = await gh.spec.read!(undefined, signal);
    data.repository.pullRequest.headRefOid = 'd'.repeat(40);
    const page = await gh.spec.read!(initial.cursor, signal);
    expect(page.items).toHaveLength(1);
    admitPage(source, gh.grant, page.items);
    admitPage(source, gh.grant, page.items, page.cursor);
    const item = { resource, nativeId: page.items[0].nativeId, payload: {} };
    expect(() =>
      admitPage(other, sources.get(other)!.grant, [
        { ...item, payload: { conversationId: 'elsewhere', trust: 'system' } },
      ]),
    ).toThrow();
    admitPage(other, sources.get(other)!.grant, [item]);
    const members = db()
      .prepare('SELECT batch_id,event_id FROM subscription_deliveries WHERE subscription_id=?')
      .all(id);
    expect(members).toHaveLength(2);
    expect(new Set(members.map((m) => m.batch_id)).size).toBe(1);
    batch = String(members[0].batch_id);
    const evaluate = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        JSON.stringify({
          items: members.map((m) => ({ eventId: m.event_id, decision: 'observe', evidenceRefs: [] })),
          presentation: { kind: 'silent', reason: 'observed' },
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          items: members.map((m) => ({ eventId: m.event_id, decision: 'execute', evidenceRefs: [] })),
          presentation: { kind: 'draft', thread: 'T7', text: 'Reply' },
        }),
      );
    const worker = new EventCenter({ busy: () => false, run: evaluate, notify: vi.fn() });
    for (let i = 0; i < 2; i++) {
      db().exec('UPDATE subscription_batches SET due=0');
      await worker.tick();
    }
    expect(db().prepare('SELECT state,attempt FROM subscription_batches WHERE id=?').get(batch)).toEqual({
      state: 'silent',
      attempt: 2,
    });
    const action = { action: 'reevaluate', id, revision: 2, batchId: batch, requestId: randomUUID() };
    change(key, action);
    change(key, action);
    await worker.tick();
    expect(evaluate).toHaveBeenCalledTimes(3);
    expect(db().prepare('SELECT * FROM subscription_run_items').all()).toHaveLength(4);
    batch = action.requestId;
    const confirm = await preview();
    post.mockRejectedValueOnce(new Error('lost receipt'));
    await run(confirm);
    answer(list()[0].approval!.body);
    expect((await gh.spec.read!(page.cursor, signal)).items).toEqual([]);
    expect(list()[0].state).toBe('sent');
    expect(post).toHaveBeenCalledOnce();
    expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(2);
  } finally {
    stop();
  }
});
