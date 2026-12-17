import { z } from 'zod';

import { fingerprint, observeReplies } from './replyReceipts.js';
import { runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { registerEventSource, sources, eventCenterEnabled, type SourceChange } from './registry.js';
import { admitPage, watched } from './sources.js';
import { followupScopes, type LegacyScope } from './followupCapabilities.js';
import { links } from './resources.js';

export { fingerprint } from './replyReceipts.js';

const id = z.string().regex(/^[a-zA-Z0-9_.-]+$/);
const tokenName = z.string().regex(/^XOPC_EVENT_[A-Z0-9_]+_TOKEN$/);
const slack = z.strictObject({ account: id, team: id, channel: id, owner: id });
const mail = z.strictObject({ account: id, thread: id, address: z.email(), token: tokenName });
const settings = z.strictObject({
  id,
  github: z
    .strictObject({
      account: id,
      owner: id,
      repo: id,
      repositoryId: z.number().int().positive(),
      number: z.number().int().positive(),
      token: tokenName,
      watch: z.boolean(),
    })
    .optional(),
  slack: slack.optional(),
  gmail: mail.optional(),
});
type Spec = z.infer<typeof settings>;
export type Github = NonNullable<Spec['github']>;
export interface Discussion {
  id: string;
  version: string;
  text: string;
  resolved: boolean;
  answered: boolean;
  root?: string;
  contentHash?: string;
  replies?: { id: string; hash: string }[];
}
export interface Snapshot {
  head: string;
  base: string;
  open: boolean;
  threads: Discussion[];
}
export interface Changes {
  mergeBase: string;
  previousIsAncestor: boolean;
  changed: string[];
  files: { path: string; patch: string }[];
  complete: boolean;
}
export interface Reader {
  snapshot: (signal: AbortSignal) => Promise<Snapshot>;
  changes: (state: Snapshot, prior: string | undefined, signal: AbortSignal) => Promise<Changes>;
}
export const readers = new Map<string, Reader>();
const privateWatches = new Map<string, { spec: Spec; resource: string; url: string }>();
export const githubAccounts = new Map<string, { id: string; g: Github }>();
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const comment = z.object({
  id: z.string(),
  body: z.string(),
  updatedAt: z.string(),
  fullDatabaseId: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).nullish(),
  viewerDidAuthor: z.boolean(),
  replyTo: z.object({ id: z.string() }).nullable(),
});
const page = z.object({ hasNextPage: z.literal(false) });
const query = `query Follow($owner:String!,$repo:String!,$number:Int!){
 viewer{login} repository(owner:$owner,name:$repo){databaseId nameWithOwner pullRequest(number:$number){
 headRefOid baseRefOid state reviewThreads(first:50){pageInfo{hasNextPage} nodes{id isResolved comments(first:50){
 pageInfo{hasNextPage} nodes{id fullDatabaseId body updatedAt viewerDidAuthor replyTo{id}}}}}}}}`;
async function readJson(url: string, token: string, signal: AbortSignal, body?: object) {
  const res = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    redirect: 'error',
    headers: { authorization: 'Bearer ' + token, accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error('Source read unavailable');
  return res.json();
}
export function githubReader(g: Github, token: string): Reader {
  const endpoint = `https://api.github.com/repos/${g.owner}/${g.repo}`;
  const compare = async (a: string, b: string, signal: AbortSignal) =>
    z
      .object({
        status: z.string(),
        merge_base_commit: z.object({ sha }),
        files: z.array(z.object({ filename: z.string() })),
      })
      .parse(await readJson(`${endpoint}/compare/${sha.parse(a)}...${sha.parse(b)}`, token, signal));
  return {
    async snapshot(signal) {
      const response = await readJson('https://api.github.com/graphql', token, signal, {
        query,
        variables: { owner: g.owner, repo: g.repo, number: g.number },
      });
      const {
        data: { viewer, repository: r },
      } = z
        .object({
          errors: z.never().optional(),
          data: z.object({
            viewer: z.object({ login: z.string() }),
            repository: z.object({
              databaseId: z.literal(g.repositoryId),
              nameWithOwner: z.string(),
              pullRequest: z.object({
                headRefOid: sha,
                baseRefOid: sha,
                state: z.string(),
                reviewThreads: z.object({
                  pageInfo: page,
                  nodes: z.array(
                    z.object({
                      id: z.string(),
                      isResolved: z.boolean(),
                      comments: z.object({ pageInfo: page, nodes: z.array(comment) }),
                    }),
                  ),
                }),
              }),
            }),
          }),
        })
        .parse(response);
      if (
        viewer.login.toLowerCase() !== g.account.toLowerCase() ||
        r.nameWithOwner.toLowerCase() !== (g.owner + '/' + g.repo).toLowerCase()
      )
        throw new Error('Repository identity changed');
      const pr = r.pullRequest;
      const threads = pr.reviewThreads.nodes.flatMap((t) => {
        const comments = t.comments.nodes;
        const last = comments.findLast((c) => !c.viewerDidAuthor);
        if (!last) return [];
        const root = comments[0];
        const answered = comments
          .slice(comments.indexOf(last) + 1)
          .some(
            (c) =>
              c.viewerDidAuthor &&
              (c.replyTo?.id === last.id || c.replyTo?.id === root.id) &&
              c.updatedAt >= last.updatedAt,
          );
        return [
          {
            id: t.id,
            contentHash: fingerprint([root.updatedAt, root.body, last.body]),
            root: root.fullDatabaseId && !root.replyTo ? String(root.fullDatabaseId) : undefined,
            replies: comments
              .filter((c) => c.viewerDidAuthor && c.fullDatabaseId && c.replyTo?.id === root.id)
              .map((c) => ({ id: String(c.fullDatabaseId), hash: fingerprint(c.body) })),
            version: last.id + '@' + last.updatedAt,
            text: last.body.slice(0, 3000),
            resolved: t.isResolved,
            answered,
          },
        ];
      });
      return { head: pr.headRefOid, base: pr.baseRefOid, open: pr.state === 'OPEN', threads };
    },
    async changes(state, prior, signal) {
      const full = await compare(state.base, state.head, signal);
      const delta =
        prior && prior !== state.head ? await compare(prior, state.head, signal).catch(() => undefined) : undefined;
      const previousIsAncestor =
        !!delta && delta.status === 'ahead' && delta.merge_base_commit.sha === prior && delta.files.length < 300;
      const meta = z
        .object({ changed_files: z.number(), head: z.object({ sha }), base: z.object({ sha }) })
        .parse(await readJson(endpoint + '/pulls/' + g.number, token, signal));
      if (meta.head.sha !== state.head || meta.base.sha !== state.base) throw new Error('Revision changed');
      const files = z
        .array(
          z.object({
            filename: z.string(),
            status: z.string(),
            additions: z.number(),
            deletions: z.number(),
            patch: z.string().optional(),
          }),
        )
        .parse(await readJson(endpoint + '/pulls/' + g.number + '/files?per_page=100', token, signal));
      const complete =
        files.length === meta.changed_files &&
        files.length > 0 &&
        full.files.length === files.length &&
        files.every(
          (f) =>
            full.files.some((p) => p.filename === f.filename) &&
            f.status !== 'renamed' &&
            f.patch &&
            f.patch.split('\n').filter((s) => s.startsWith('+')).length === f.additions &&
            f.patch.split('\n').filter((s) => s.startsWith('-')).length === f.deletions,
        );
      return {
        mergeBase: full.merge_base_commit.sha,
        previousIsAncestor,
        changed: (previousIsAncestor ? delta! : full).files.map((f) => f.filename),
        files: files.map((f) => ({ path: f.filename, patch: f.patch ?? '' })),
        complete,
      };
    },
  };
}

export interface SlackMessage {
  account: string;
  team: string;
  channel: string;
  user: string;
  bot: string;
  ts: string;
  version: string;
  text: string;
  previous: string;
  action: 'created' | 'edited' | 'deleted';
}
export function slackAdmission(input: SlackMessage) {
  if (
    !eventCenterEnabled() ||
    !privateWatches.size ||
    input.user === input.bot ||
    input.text.includes('<@' + input.bot + '>')
  )
    return false;
  return write((conn) => {
    let accepted = false;
    for (const [source, { spec, resource, url }] of privateWatches) {
      const s = spec.slack!;
      const grant = sources.get(source)?.grant;
      if (
        !grant ||
        s.account !== input.account ||
        s.team !== input.team ||
        s.channel !== input.channel ||
        s.owner === input.bot ||
        s.owner === input.user ||
        !watched(source, grant, resource)
      )
        continue;
      const mention = (text: string) => text.includes('<@' + s.owner + '>') && links(text).includes(url);
      const matches = mention(input.text);
      const key = JSON.stringify([grant, input.team, input.channel, input.ts, resource]);
      const old = conn.prepare('SELECT * FROM event_slack_messages WHERE source=? AND message_key=?').get(source, key);
      if (!matches && !old && !mention(input.previous)) continue;
      accepted = true;
      if (old && String(old.version) >= input.version) continue;
      const action = input.action === 'deleted' || !matches ? 'withdrawn' : input.action;
      const nativeId = JSON.stringify([key, action, input.version]);
      if (old) {
        conn
          .prepare("UPDATE subscription_choices SET state='withdrawn' WHERE event_id=? AND state='pending'")
          .run(old.event_id);
        conn
          .prepare(
            `UPDATE subscription_deliveries SET superseded_by=? WHERE event_id=? AND batch_id IN
    (SELECT id FROM subscription_batches WHERE state IN ('running','open','retry','waiting_task','ready'))`,
          )
          .run(nativeId, old.event_id);
        conn
          .prepare(
            `UPDATE subscription_batches SET state=CASE WHEN state IN ('running','open','retry') AND EXISTS
    (SELECT 1 FROM subscription_deliveries d WHERE d.batch_id=subscription_batches.id AND d.superseded_by IS NULL)
    THEN 'open' ELSE 'stale' END,lease=NULL WHERE state IN ('ready','running','open','retry','waiting_task')
    AND id IN (SELECT batch_id FROM subscription_deliveries WHERE event_id=?)`,
          )
          .run(old.event_id);
      }
      admitPage(source, grant, [
        { resource, nativeId, payload: { action, text: action === 'withdrawn' ? '' : input.text.slice(0, 4000) } },
      ]);
      conn
        .prepare(
          `INSERT OR REPLACE INTO event_slack_messages SELECT ?,?,?,event_id FROM event_receipts WHERE source=? AND grant_id=? AND partition_id='' AND native_id=?`,
        )
        .run(source, key, input.version, source, grant, nativeId);
    }
    return accepted;
  });
}

const mailPart = z.object({
  mimeType: z.string(),
  filename: z.string().optional(),
  body: z.object({ data: z.string().optional() }).optional(),
  parts: z.array(z.unknown()).optional(),
});
function mailText(payload: unknown, snippet: string) {
  const parts: string[] = [];
  function visit(raw: unknown, depth: number) {
    if (depth > 8) return;
    const result = mailPart.safeParse(raw);
    if (!result.success || result.data.filename) return;
    const { mimeType, body, parts: children } = result.data;
    if (mimeType === 'text/plain' && body?.data) parts.push(Buffer.from(body.data, 'base64url').toString('utf8'));
    if (mimeType.startsWith('multipart/')) for (const child of children ?? []) visit(child, depth + 1);
  }
  visit(payload, 0);
  const text = parts.join('\n').trim();
  return { text: (text || snippet).slice(0, 4000), incomplete: !text || text.length > 4000 || text.includes('\uFFFD') };
}

export function installFollowups(raw = process.env.XOPC_EVENT_FOLLOWUPS, makeReader = githubReader) {
  const releases: Array<() => void> = [];
  const release = () => releases.reverse().forEach((fn) => fn());
  if (!eventCenterEnabled() || !raw) return release;
  try {
    for (const spec of z.array(settings).parse(JSON.parse(raw))) {
      const g = spec.github,
        m = spec.gmail;
      if ((!g && !m) || (spec.slack && !g)) throw new Error('Missing resource');
      const resource = g ? `github:${g.account}:${g.repositoryId}:${g.number}` : `gmail:${m!.account}:${m!.thread}`;
      const url = g ? `https://github.com/${g.owner}/${g.repo}/pull/${g.number}`.toLowerCase() : '';
      const register = (
        kind: LegacyScope['kind'],
        type: string,
        schema: z.ZodObject,
        read?: Parameters<typeof registerEventSource>[1]['read'],
      ) => {
        const key = spec.id + '.' + kind;
        const source = 'extension:followups:' + key;
        releases.push(
          registerEventSource(
            'followups',
            {
              id: key,
              type,
              version: 1,
              schema,
              resource,
              aliases: url ? [url] : [],
              ...(read ? { read } : { watch: () => {} }),
            },
            fingerprint([spec, kind]),
          ),
        );
        followupScopes.set(source, {
          kind,
          resource,
          url,
          repositoryId: g?.repositoryId,
          login: g?.account,
          slack: spec.slack && { team: spec.slack.team, owner: spec.slack.owner, channel: spec.slack.channel },
          mail: m && { address: m.address, thread: m.thread },
        });
        releases.push(() => followupScopes.delete(source));
        return source;
      };
      if (g) {
        const token = process.env[g.token];
        if (!token || readers.has(resource)) throw new Error('Missing account or duplicate watch');
        const reader = makeReader(g, token);
        githubAccounts.set(resource, { id: spec.id, g });
        releases.push(() => githubAccounts.delete(resource));
        readers.set(resource, reader);
        releases.push(() => readers.delete(resource));
        if (g.watch)
          register(
            'github',
            'github.pull.changed',
            z.object({
              head: sha,
              base: sha,
              open: z.boolean(),
              threads: z.array(
                z.object({ id: z.string(), version: z.string(), answered: z.boolean(), resolved: z.boolean() }),
              ),
            }),
            async (cursor, signal) => {
              const state = await reader.snapshot(signal);
              const echoes = observeReplies(resource, state);
              const payload = {
                ...state,
                threads: state.threads.map(({ id, version, answered, resolved }) => ({
                  id,
                  version,
                  answered,
                  resolved,
                })),
              };
              const hash = fingerprint(payload);
              const before = cursor ? JSON.parse(cursor) : undefined;
              const withoutEcho = fingerprint({
                ...payload,
                threads: payload.threads.map((t) =>
                  echoes.has(t.id) && !before?.answered?.includes(t.id) ? { ...t, answered: false } : t,
                ),
              });
              const next = JSON.stringify({
                hash,
                seq: (before?.seq ?? 0) + Number(before?.hash !== hash),
                answered: payload.threads.filter((t) => t.answered).map((t) => t.id),
              });
              return {
                cursor: next,
                items:
                  before && before.hash !== hash && before.hash !== withoutEcho
                    ? [{ nativeId: fingerprint([resource, next]), resource, payload }]
                    : [],
              };
            },
          );
        if (spec.slack) {
          const source = register(
            'slack',
            'slack.review.request',
            z.object({ action: z.enum(['created', 'edited', 'withdrawn']), text: z.string() }),
          );
          privateWatches.set(source, { spec, resource, url });
          releases.push(() => privateWatches.delete(source));
        }
      }
      if (m) {
        const token = process.env[m.token];
        if (!token) throw new Error('Missing mail account');
        register(
          'gmail',
          'gmail.thread.message',
          z.object({ text: z.string(), thread: z.string(), incomplete: z.boolean().optional() }),
          async (cursor, signal) => {
            const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
            const profile = z
              .object({ emailAddress: z.string() })
              .parse(await readJson(base + 'profile', token, signal));
            if (profile.emailAddress.toLowerCase() !== m.address.toLowerCase()) throw new Error('Wrong account');
            const data = z
              .object({
                id: z.literal(m.thread),
                messages: z.array(
                  z.object({
                    id: z.string(),
                    snippet: z.string().default(''),
                    payload: z.unknown().optional(),
                    labelIds: z.array(z.string()).optional(),
                  }),
                ),
              })
              .parse(await readJson(base + 'threads/' + encodeURIComponent(m.thread) + '?format=full', token, signal));
            const known = new Set<string>(cursor ? JSON.parse(cursor) : []);
            const items: SourceChange[] = [];
            for (const msg of data.messages) {
              if (
                cursor &&
                !known.has(msg.id) &&
                !msg.labelIds?.some((s) => ['SENT', 'DRAFT', 'TRASH', 'SPAM'].includes(s))
              )
                items.push({
                  nativeId: fingerprint([m.account, m.address, m.thread, msg.id, resource]),
                  resource,
                  payload: { ...mailText(msg.payload, msg.snippet), thread: m.thread },
                });
              known.add(msg.id);
            }
            return { cursor: JSON.stringify([...known]), items };
          },
        );
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
