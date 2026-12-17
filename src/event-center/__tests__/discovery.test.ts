import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { openXopcDatabase, closeXopcDatabase, getSqliteDatabase as db } from '../../storage/sqlite/index.js';
import { resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { choose, discover, ownerView } from '../discovery.js';
import { registerEventSource, sources } from '../registry.js';
import { candidates, indexPage, recordEvidence } from '../resources.js';
import { admitPage } from '../sources.js';
import { propose, change, view, target } from '../subscriptions.js';

let dir: string, origin: string, stop: () => void;
const config = ConfigSchema.parse({});
const url = 'https://github.com/test/repo/pull/418',
  resource = 'github:demo:81:418',
  purpose = 'review';
const source = 'extension:demo:review',
  type = 'review.request';
const make = (cwd = dir) => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, cwd).key;
const note = (key: string, text = url) =>
  appendTranscriptEntry(key, { role: 'user', content: text, timestamp: Date.now() });
function follow(key = origin, discovery: object | null = {}) {
  propose(key, { resource, purpose, selectors: [{ source, type }], ...(discovery ? { discovery } : {}) });
  const { id, revision } = view(key).subscriptions.find((x) => x.state === 'draft')!;
  change(key, { id, revision, action: 'activate' });
  return { id, revision: 2 };
}
const receive = (nativeId: string) =>
  admitPage(source, sources.get(source)!.grant, [{ resource, nativeId, payload: {} }]);
const choices = () => ownerView(origin, config).choices!;
const evidence = (key: string) =>
  recordEvidence({
    id: 'review-' + key,
    resource,
    purpose,
    transcript: target(key).transcript,
    revision: 'commitA',
    relation: 'processed',
    anchor: note(key).entry_id,
  });
beforeEach(() => {
  vi.stubEnv('XOPC_EVENT_CENTER', '1');
  dir = mkdtempSync(join(tmpdir(), 'discovery-'));
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  seedTestAgentCatalog({ agents: [{ id: 'main', workspace: dir, enabled: true }] });
  origin = make();
  stop = registerEventSource('demo', {
    id: 'review',
    type,
    version: 1,
    schema: z.object({}),
    watch: vi.fn(),
    resource,
    aliases: [url],
  });
});
afterEach(() => {
  stop();
  closeXopcDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
it('resumes backfill across restart and catches concurrent appends without dispatch', () => {
  const c = make();
  note(c, url + ' ' + url + '0');
  note(c, '> ' + url);
  expect(indexPage(config, origin, 1)).toBe(false);
  note(c, url.replace('418', '912'));
  closeXopcDatabase();
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  expect(indexPage(config, origin)).toBe(false);
  expect(indexPage(config, origin)).toBe(true);
  const refs = () => db().prepare('SELECT * FROM conversation_resource_refs ORDER BY locator').all();
  const first = refs();
  expect(first).toHaveLength(3);
  indexPage(config, origin, 100, true);
  expect(refs()).toEqual(first);
  expect(db().prepare('SELECT * FROM subscription_batches').all()).toHaveLength(0);
});
it('ranks C17 above C90 and filters C56 and C82, confirms once and binds, blocks after reset', () => {
  const c17 = make(),
    c90 = make(),
    c56 = make(),
    c82 = make();
  db().exec("INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES('other','Other','other',1,1)");
  db().prepare("UPDATE sessions SET project_id='other' WHERE conversation_id=?").run(c82);
  note(make(dir + '/other'));
  evidence(c17);
  note(c90);
  note(c56, url.replace('repo', 'other'));
  note(c82);
  follow(origin, { autoResume: true });
  receive('a');
  discover(config);
  const q = choices()[0];
  expect(q.candidates.map((x) => x.id)).toEqual([c17, c90]);
  const select = (mode: string) => {
    const { id, stamp } = choices()[0];
    choose(config, origin, {
      action: 'choose',
      choice: id,
      stamp,
      mode,
      destination: c17,
      transcript: target(c17).transcript,
    });
  };
  select('once');
  receive('b');
  discover(config);
  expect(choices()).toHaveLength(1);
  select('bind');
  receive('c');
  expect(choices()).toEqual([]);
  expect(view(c17).recent).toHaveLength(2);
  expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(3);
  resetSessionRecord(c17, dir);
  receive('d');
  discover(config);
  expect(choices()).toEqual([]);
  expect(view(c90).recent).toHaveLength(0);
});
it('does not infer authority from mentions, outdated evidence, or one strong match without consent', () => {
  const c = make();
  evidence(c);
  follow();
  receive('a');
  discover(config);
  const q = choices()[0];
  expect(q.candidates[0].relation).toBe('processed');
  db().prepare('DELETE FROM transcript_entries WHERE transcript_id=?').run(target(c).transcript);
  expect(choices()[0].candidates).toEqual([]);
  expect(() =>
    choose(config, origin, {
      action: 'choose',
      choice: q.id,
      stamp: q.stamp,
      mode: 'bind',
      destination: c,
      transcript: target(c).transcript,
    }),
  ).toThrow();
  note(c);
  indexPage(config, origin);
  setSessionConfig(c, { userContextMode: 'temporary' }, dir);
  expect(candidates(config, origin, resource, purpose, [url]).results).toEqual([]);
});
it('creates one derived chat for concurrent arrivals, parent cancellation only stops dependents', () => {
  const rule = follow(origin, { allowCreate: true });
  receive('a');
  receive('b');
  discover(config);
  discover(config);
  const children = () =>
    db().prepare("SELECT * FROM conversation_subscriptions WHERE parent_id=? AND state='active'").all(rule.id);
  expect(children()).toHaveLength(1);
  expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(2);
  const independent = make();
  follow(independent, null);
  change(origin, { ...rule, action: 'cancel' });
  expect(children()).toHaveLength(0);
  expect(view(independent).subscriptions[0].state).toBe('active');
});
it('persists rejection and skips discovery when a direct rule exists', () => {
  const c = make();
  note(c);
  follow();
  receive('a');
  discover(config);
  const { id, stamp } = choices()[0];
  choose(config, origin, { action: 'choose', choice: id, stamp, mode: 'exclude' });
  receive('b');
  discover(config);
  expect(choices()).toHaveLength(0);
  follow(c, null);
  receive('c');
  expect(view(c).recent).toHaveLength(1);
});

it('invalidates pinned links on removal and prevents auto-create after forgetting pending matches', async () => {
  const { upsertSessionContextItem, removeSessionContextItem } = await import('../../gateway/session-context-items.js');
  const { createCollaborationRule } = await import('../../storage/sqlite/collaboration-rule-repository.js');
  const c = make();
  const item = upsertSessionContextItem(c, { target: url, kind: 'link' })!;
  indexPage(config, origin);
  const find = () => candidates(config, origin, resource, purpose, [url]).results;
  expect(find()[0].relation).toBe('pinned');
  removeSessionContextItem(c, item.id);
  expect(find()).toEqual([]);
  const anchor = note(c);
  follow(origin, { allowCreate: true, autoResume: true });
  receive('old');
  discover(config);
  expect(choices()[0].candidates[0].relation).toBe('mentioned');
  createCollaborationRule({
    category: 'boundary',
    priority: 1,
    scope: { type: 'global' },
    conditions: { forgottenHistoryEntries: [c + ':' + anchor.entry_id] },
    statement: 'Forget this link',
  });
  expect(find()).toEqual([]);
  discover(config);
  expect(db().prepare('SELECT count(*) AS n FROM subscription_deliveries').get()!.n).toBe(0);
});
it('requires explicit opt-in for automatic continuation, and prioritizes direct delivery without inspecting history', () => {
  const c = make();
  evidence(c);
  follow(origin, { autoResume: true });
  follow(c, null);
  receive('direct');
  discover(config);
  expect(db().prepare('SELECT * FROM resource_index_jobs').all()).toHaveLength(0);
  expect(view(c).recent).toHaveLength(1);
});
it('keeps independently confirmed targets after parent cancellation', () => {
  const c = make();
  note(c);
  const ref = follow();
  receive('x');
  discover(config);
  const { stamp, id } = choices()[0];
  choose(config, origin, {
    action: 'choose',
    choice: id,
    stamp,
    mode: 'independent',
    destination: c,
    transcript: target(c).transcript,
  });
  change(origin, { ...ref, action: 'cancel' });
  receive('y');
  expect(view(c).subscriptions[0].state).toBe('active');
  expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(2);
});

it('keeps later choices moving and lets the owner redirect to the current chat', () => {
  follow();
  for (let i = 0; i < 51; i++) receive('evt' + i);
  discover(config);
  discover(config);
  expect(db().prepare('SELECT * FROM subscription_choices WHERE observed IS NULL').all()).toHaveLength(0);
  const q = choices()[0];
  expect(q.candidates).toEqual([]);
  choose(config, origin, {
    action: 'choose',
    choice: q.id,
    stamp: q.stamp,
    mode: 'redirect',
    destination: origin,
    transcript: q.originTranscript,
  });
  discover(config);
  expect(db().prepare('SELECT * FROM subscription_deliveries').all()).toHaveLength(51);
});
it('never reassigns a deleted target to a different chat', async () => {
  const { deleteSessionRecord } = await import('../../storage/sqlite/session-repository.js');
  const c = make();
  evidence(c);
  follow(origin, { autoResume: true, allowCreate: true });
  receive('before');
  discover(config);
  expect(view(c).recent).toHaveLength(1);
  expect(deleteSessionRecord(c)).toBe(true);
  evidence(make());
  receive('after');
  discover(config);
  expect(
    db().prepare("SELECT * FROM conversation_subscriptions WHERE parent_id IS NOT NULL AND state='active'").all(),
  ).toHaveLength(0);
  expect(choices()).toHaveLength(0);
});

it('does not forward a pending choice to a new direct subscription in another workspace', () => {
  const c = make();
  note(c);
  follow();
  receive('first');
  discover(config);
  const foreign = make(dir + '/other');
  follow(foreign, null);
  discover(config);
  expect(view(foreign).recent).toHaveLength(0);
  expect(choices()).toHaveLength(1);
});
it('does not suppress authorized discovery in one workspace because another has a direct rule', () => {
  const c = make();
  evidence(c);
  follow(origin, { autoResume: true });
  follow(make(dir + '/other'), null);
  receive('scoped');
  discover(config);
  expect(view(c).recent).toHaveLength(1);
});

it('resolves per-resource aliases and rejects a revoked choice before binding', () => {
  stop();
  let enabled = true;
  stop = registerEventSource('demo', {
    id: 'review',
    type,
    version: 1,
    schema: z.object({}),
    watch: vi.fn(),
    canRead: (id) => id === resource && enabled,
    aliasesFor: (id) => (id === resource ? ['https://ci.example.com/build/42'] : []),
  });
  const destination = make();
  note(destination, 'https://ci.example.com/build/42');
  note(make(), 'https://ci.example.com/build/43');
  follow();
  receive('ci');
  discover(config);
  const choice = choices()[0];
  expect(choice.candidates.map((x) => x.id)).toEqual([destination]);
  enabled = false;
  expect(choices()).toHaveLength(0);
  expect(() =>
    choose(config, origin, {
      action: 'choose',
      choice: choice.id,
      stamp: choice.stamp,
      mode: 'bind',
      destination,
      transcript: target(destination).transcript,
    }),
  ).toThrow();
  expect(db().prepare('SELECT * FROM subscription_batches').all()).toHaveLength(0);
});

it('requires an explicit choice before sending an older pending event past a later independent rule', () => {
  const destination = make();
  note(destination);
  follow();
  receive('before');
  follow(destination, null);
  discover(config);
  expect(view(destination).recent).toHaveLength(0);
  const q = choices()[0];
  expect(q.complete).toBe(true);
  choose(config, origin, {
    action: 'choose',
    choice: q.id,
    stamp: q.stamp,
    mode: 'once',
    destination,
    transcript: target(destination).transcript,
  });
  expect(view(destination).recent).toHaveLength(1);
  receive('after');
  expect(view(destination).recent).toHaveLength(2);
});

it('isolates historical discovery and allowCreate strictly within the same project', () => {
  db().exec(`
    INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES
      ('proj-a','Project A','proj-a',1,1),
      ('proj-b','Project B','proj-b',1,1);
  `);
  const projOrigin = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-a' }, dir).key;
  const projCandidate = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-a' }, dir).key;
  const otherProjChat = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-b' }, dir).key;
  const standaloneChat = make();

  // Direct rule in another project must not suppress discovery inside proj-a.
  follow(otherProjChat, null);
  note(projCandidate);
  note(otherProjChat);
  note(standaloneChat);

  follow(projOrigin, { autoResume: false, allowCreate: false });
  receive('proj-ev-1');
  discover(config);

  const projChoices = ownerView(projOrigin, config).choices!;
  expect(projChoices).toHaveLength(1);
  expect(projChoices[0].candidates.map((x) => x.id)).toEqual([projCandidate]);

  // Choosing the same-project candidate binds and freezes project_id='proj-a'.
  choose(config, projOrigin, {
    action: 'choose',
    choice: projChoices[0].id,
    stamp: projChoices[0].stamp,
    mode: 'bind',
    destination: projCandidate,
    transcript: target(projCandidate).transcript,
  });
  expect(view(projCandidate).recent).toHaveLength(1);
  expect(
    db()
      .prepare('SELECT project_id FROM conversation_subscriptions WHERE conversation_id=?')
      .get(projCandidate)?.project_id,
  ).toBe('proj-a');

  // Same-project direct rule in proj-b suppresses discovery inside proj-b.
  const projBOrigin = createConversation(
    { agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-b' },
    dir,
  ).key;
  follow(projBOrigin, { autoResume: false, allowCreate: true });
  receive('proj-ev-2');
  discover(config);
  expect(ownerView(projBOrigin, config).choices ?? []).toHaveLength(0);

  // allowCreate in a project with no matching candidates or direct rules creates the new conversation inside the same project.
  db().exec("INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES('proj-c','Project C','proj-c',1,1)");
  const projCOrigin = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: 'proj-c' }, dir).key;
  follow(projCOrigin, { autoResume: false, allowCreate: true });
  receive('proj-ev-3');
  discover(config);
  const created = db()
    .prepare(
      `SELECT c.conversation_id,c.project_id FROM conversation_subscriptions s
       JOIN sessions c ON c.conversation_id=s.conversation_id
       WHERE s.parent_id IS NOT NULL AND s.project_id='proj-c'`,
    )
    .get() as { conversation_id: string; project_id: string | null } | undefined;
  expect(created?.project_id).toBe('proj-c');
});
