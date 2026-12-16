import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { openXopcDatabase, closeXopcDatabase, getSqliteDatabase as db } from '../../storage/sqlite/index.js';
import { appendTranscriptEntry, loadLlmMessagesForSession } from '../../storage/sqlite/transcript-repository.js';
import { EventCenter } from '../delivery.js';
import { installFollowups, slackAdmission, type Snapshot } from '../followups.js';
import { sources, availableSources } from '../registry.js';
import { recordEvidence } from '../resources.js';
import { admitPage } from '../sources.js';
import { change, history, propose, target, view } from '../subscriptions.js';

let dir: string, owner: string, old: string, release: () => void, state: Snapshot;
const config = ConfigSchema.parse({});
const resource = 'github:demo:81:418',
  purpose = 'review',
  url = 'https://github.com/test/repo/pull/418';
const g = {
  account: 'demo',
  owner: 'test',
  repo: 'repo',
  repositoryId: 81,
  number: 418,
  token: 'XOPC_EVENT_TEST_TOKEN',
  watch: true,
};
const slack = { account: 'sl', team: 'T1', channel: 'C1', owner: 'U1' };
const gmail = { thread: 'thread1', address: 'demo@example.org', account: 'mail', token: g.token };
const selectors = () =>
  availableSources()
    .filter((x) => x.source.startsWith('extension:followups:'))
    .map(({ source, type }) => ({ source, type }));
const make = () => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, dir).key;
const input = {
  account: 'sl',
  team: 'T1',
  channel: 'C1',
  user: 'U2',
  bot: 'BOT',
  text: '<@U1> review <' + url + '>',
  previous: '',
  ts: '100.01',
  version: '100.01',
  action: 'created' as const,
};
const commit = (s: string) => s.repeat(40);
const changes = vi.fn(async () => ({
  mergeBase: commit('b'),
  previousIsAncestor: true,
  changed: ['one.ts'],
  files: [{ path: 'one.ts', patch: '+return true' }],
  complete: true,
}));
const reader = { snapshot: async () => state, changes };
const run = vi.fn<ConstructorParameters<typeof EventCenter>[0]['run']>();
const notify = vi.fn();
const worker = () => new EventCenter({ run, notify, busy: () => false, config: () => config });
const push = (name: string, nativeId: string, payload: object) => {
  const source = 'extension:followups:demo.' + name;
  admitPage(source, sources.get(source)!.grant, [{ resource, nativeId, payload: { ...payload } }]);
};
function subscribe(key = owner, settings: object = { discovery: { autoResume: true } }) {
  propose(key, { resource, purpose, selectors: selectors(), ...settings });
  const { id, revision } = view(key).subscriptions[0];
  change(key, { id, revision, action: 'activate' });
  return { id, revision: revision + 1 };
}
beforeEach(() => {
  vi.stubEnv('XOPC_EVENT_CENTER', '1');
  vi.stubEnv(g.token, 'fixture');
  dir = mkdtempSync(join(tmpdir(), 'private-review-'));
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  seedTestAgentCatalog({ agents: [{ id: 'main', workspace: dir, enabled: true }] });
  owner = make();
  old = make();
  state = { head: commit('a'), base: commit('b'), open: true, threads: [] };
  release = installFollowups(JSON.stringify([{ id: 'demo', github: g, gmail, slack }]), () => reader);
  run.mockReset();
  notify.mockReset();
});
afterEach(() => {
  release();
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function decision(content: string, kind: string, ref?: string) {
  const { events } = JSON.parse(content);
  return JSON.stringify({
    items: events.map(({ eventId }: { eventId: string }) => ({
      eventId,
      decision: kind === 'silent' ? 'ignore' : 'execute',
      evidenceRefs: ref ? [ref] : [],
    })),
    presentation:
      kind === 'silent'
        ? { kind, reason: 'already_handled' }
        : { kind, text: 'Proposed feedback', ...(kind === 'draft' ? { thread: 'T7' } : {}) },
  });
}
const request = JSON.stringify({ review: { scope: 'general' } });
const result = JSON.stringify({ summary: 'Reviewed', covered: ['one.ts'], findings: [] });
it('routes a Slack owner request to past review, inspects A..H, drafts T7, handles late mail and new scope', async () => {
  const time = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const anchor = appendTranscriptEntry(old, { role: 'user', content: url, timestamp: Date.now() });
  recordEvidence({
    id: 'previous',
    transcript: target(old).transcript,
    resource,
    purpose,
    revision: state.head,
    anchor: anchor.entry_id,
    relation: 'processed',
  });
  const ref = subscribe();
  expect(slackAdmission({ ...input, team: 'T2' })).toBe(false);
  expect(slackAdmission({ ...input, text: '<@BOT> ' + input.text })).toBe(false);
  expect(slackAdmission(input)).toBe(true);
  expect(slackAdmission(input)).toBe(true);
  const w = worker();
  await w.tick();
  expect(view(old).recent).toHaveLength(1);
  time.mockReturnValue(115000);
  run
    .mockResolvedValueOnce(request)
    .mockResolvedValueOnce(result)
    .mockImplementationOnce(async (x) => decision(x.content, 'message'));
  await w.tick();
  expect(view(old).recent[0].state).toBe('waiting_task');
  expect(loadLlmMessagesForSession(old)).toHaveLength(1);
  await w.tick();
  await w.tick();
  expect(view(old).recent[0].state).toBe('published');
  state = {
    ...state,
    head: commit('c'),
    threads: [{ id: 'T7', version: 'R9', resolved: false, answered: false, text: 'Why?' }],
  };
  const event = { ...state, threads: [{ id: 'T7', version: 'R9', resolved: false, answered: false }] };
  time.mockReturnValue(200000);
  push('github', 'R9', event);
  time.mockReturnValue(203000);
  push('github', 'R9', event);
  time.mockReturnValue(206000);
  push('gmail', 'G1', { thread: 'thread1', text: 'R9' });
  time.mockReturnValue(221000);
  run
    .mockResolvedValueOnce(request)
    .mockResolvedValueOnce(result)
    .mockImplementationOnce(async (x) => decision(x.content, 'draft'));
  await w.tick();
  await w.tick();
  await w.tick();
  const batch = JSON.parse(run.mock.calls[3][0].content);
  expect(batch.events).toHaveLength(2);
  expect(JSON.parse(run.mock.calls[4][0].content).reviewTask.from).toBe(commit('a'));
  expect(view(old).recent[0].state).toBe('published');
  expect(db().prepare('SELECT * FROM subscription_reviews').all()).toHaveLength(2);
  expect(db().prepare('SELECT * FROM domain_outbox').all()).toHaveLength(0);
  expect(JSON.stringify(loadLlmMessagesForSession(old))).toContain('草稿');
  time.mockReturnValue(2000000);
  push('gmail', 'G2', { thread: 'thread1', text: 'R9' });
  time.mockReturnValue(2015000);
  run.mockImplementationOnce(async (x) => decision(x.content, 'silent', batch.events[0].eventId));
  await w.tick();
  expect(view(old).recent[0].state).toBe('silent');
  expect(notify).toHaveBeenCalledTimes(2);
  time.mockReturnValue(2300000);
  push('gmail', 'G3', { thread: 'thread1', text: '再看一下并发' });
  state.threads[0].answered = true;
  time.mockReturnValue(2315000);
  run.mockResolvedValueOnce(JSON.stringify({ review: { scope: 'concurrency' } }));
  await w.tick();
  expect(db().prepare('SELECT state FROM subscription_drafts').get()?.state).toBe('stale');
  expect(view(old).recent[0].state).toBe('waiting_task');
  change(owner, { ...ref, action: 'cancel' });
  await w.tick();
  expect(run).toHaveBeenCalledTimes(8);
  expect(history(old)).toEqual([]);
});
it('keeps retries on one task, and a force push or incomplete coverage cannot advance the baseline', async () => {
  subscribe(old, { mode: 'immediate' });
  slackAdmission(input);
  run.mockResolvedValueOnce(request).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(result);
  const w = worker();
  await w.tick();
  await w.tick();
  expect(view(old).recent[0].state).toBe('retry');
  changes.mockResolvedValueOnce({
    mergeBase: commit('d'),
    previousIsAncestor: false,
    changed: ['one.ts'],
    files: [{ path: 'one.ts', patch: 'partial' }],
    complete: false,
  });
  db().exec('UPDATE subscription_batches SET due=0');
  await w.tick();
  expect(db().prepare('SELECT * FROM subscription_reviews').all()).toHaveLength(1);
  expect(db().prepare('SELECT * FROM event_resource_receipts').all()).toHaveLength(0);
  expect(JSON.parse(run.mock.calls[2][0].content).reviewTask.from).toBeNull();
  expect(notify).not.toHaveBeenCalled();
  expect(loadLlmMessagesForSession(old)).toHaveLength(0);
});
it('keeps Gmail independent and checks account and thread before ingesting changes', async () => {
  release();
  release = installFollowups(JSON.stringify([{ id: 'mail', gmail }]));
  const key = 'gmail:mail:thread1';
  const ref = subscribe(old, { resource: key, mode: 'immediate' });
  const source = selectors()[0].source;
  const provider = sources.get(source)!;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ emailAddress: 'other@example.org' }))
    .mockResolvedValueOnce(Response.json({ emailAddress: gmail.address }))
    .mockResolvedValueOnce(
      Response.json({
        id: gmail.thread,
        messages: [
          {
            id: '1',
            snippet: 'Follow up',
            payload: {
              mimeType: 'multipart/alternative',
              parts: [
                { mimeType: 'text/plain', body: { data: Buffer.from('Follow up 再看并发').toString('base64url') } },
              ],
            },
          },
          { id: '2', snippet: 'Preview' },
        ],
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const read = provider.spec.read!;
  await expect(read('[]', new AbortController().signal)).rejects.toThrow();
  const page = await read('[]', new AbortController().signal);
  expect(page.items.map((x) => x.payload)).toMatchObject([
    { text: 'Follow up 再看并发', incomplete: false },
    { text: 'Preview', incomplete: true },
  ]);
  admitPage(source, provider.grant, page.items.slice(0, 1));
  run.mockImplementationOnce(async (x) => decision(x.content, 'message'));
  await worker().tick();
  expect(history(old)).toHaveLength(1);
  expect(JSON.parse(run.mock.calls[0][0].content).pullRequest).toBeUndefined();
  change(old, { ...ref, action: 'cancel' });
  expect(history(old)).toHaveLength(0);
});

it('isolates two PRs, orders edits and retracts queued requests without channel activity', async () => {
  release();
  const first = { id: 'demo', github: g, slack };
  release = installFollowups(
    JSON.stringify([first, { id: 'second', github: { ...g, number: 419 }, slack }]),
    () => reader,
  );
  const subscribeOne = (name: string, number: number) => {
    const prop = propose(old, {
      resource: 'github:demo:81:' + number,
      purpose,
      selectors: [{ source: 'extension:followups:' + name + '.slack', type: 'slack.review.request' }],
    });
    change(old, { id: prop.id, revision: 1, action: 'activate' });
  };
  subscribeOne('demo', 418);
  subscribeOne('second', 419);
  const text = input.text + ' <' + url.replace('418', '419') + '>';
  expect(slackAdmission({ ...input, text })).toBe(true);
  expect(view(old).recent).toHaveLength(2);
  expect(slackAdmission({ ...input, action: 'edited', version: '101.00', previous: text })).toBe(true);
  expect(slackAdmission({ ...input, action: 'deleted', version: '102.00', text: '', previous: input.text })).toBe(true);
  slackAdmission({ ...input, text });
  expect(db().prepare("SELECT * FROM event_slack_messages WHERE version='102.00'").all()).toHaveLength(2);
  expect(db().prepare("SELECT * FROM subscription_batches WHERE state='stale'").all().length).toBeGreaterThan(1);
  expect(notify).not.toHaveBeenCalled();
});

it('falls back to full review after a rewritten head, and rejects drafts on resolved threads', async () => {
  subscribe(old, { mode: 'immediate' });
  slackAdmission(input);
  run
    .mockResolvedValueOnce(request)
    .mockResolvedValueOnce(result)
    .mockImplementationOnce(async (x) => decision(x.content, 'message'));
  const w = worker();
  for (let n = 0; n < 3; n++) await w.tick();
  state = {
    ...state,
    head: commit('f'),
    threads: [{ id: 'T7', version: 'new', text: 'changed', resolved: true, answered: false }],
  };
  push('github', 'force', state);
  changes.mockResolvedValueOnce({
    mergeBase: commit('b'),
    previousIsAncestor: false,
    changed: ['one.ts'],
    files: [{ path: 'one.ts', patch: '+return false' }],
    complete: true,
  });
  run
    .mockResolvedValueOnce(request)
    .mockResolvedValueOnce(result)
    .mockImplementationOnce(async (x) => decision(x.content, 'draft'));
  for (let n = 0; n < 3; n++) await w.tick();
  expect(changes.mock.calls.at(-1)).toContain(commit('a'));
  expect(JSON.parse(run.mock.calls[4][0].content).reviewTask.from).toBeNull();
  expect(db().prepare('SELECT * FROM subscription_drafts').all()).toHaveLength(0);
  expect(notify).toHaveBeenCalledTimes(1);
});
