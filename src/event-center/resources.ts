import { validSelectors } from './subscriptions.js';
import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';
import type { Config } from '../config/schema.js';
import { forgottenHistoryEntries } from '../memory-learning/forgotten-history.js';
import { extractExternalLinksFromMessages, parseExternalLink } from '../projects/context-link-parser.js';
import { canRecallConversation, canRecallHistoryEntry } from '../session/history-recall-policy.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';

export function locator(url: string) {
  const parsed = parseExternalLink(url);
  if (!parsed) return;
  const u = new URL(parsed.normalizedUrl);
  if (u.protocol !== 'https:' || u.username || u.password) return;
  const pr = u.host === 'github.com' && u.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/|$)/i);
  return pr ? `https://github.com/${pr[1].toLowerCase()}/${pr[2].toLowerCase()}/pull/${pr[3]}` : parsed.normalizedUrl;
}
export function links(text: string) {
  const clean = stripUserMessageForDisplay(text).replace(
    /```[\s\S]*?(?:```|$)|`[^`\n]*`|^\s*>.*$|^[- ]*Forwarded message[\s\S]*/gim,
    '',
  );
  return [
    ...new Set(
      extractExternalLinksFromMessages(
        [{ role: 'user', id: 'link', createdAt: 0, text: clean }],
        Number.MAX_SAFE_INTEGER,
      ).flatMap((x) => locator(x.target) ?? []),
    ),
  ];
}
const scopeSql = `SELECT s.conversation_id AS id,s.active_transcript_id AS transcript,s.agent_id AS agent,t.cwd
  FROM sessions s JOIN transcripts t ON t.transcript_id=s.active_transcript_id
  WHERE s.source_channel='webchat' AND s.project_id IS NULL AND s.status IN ('active','pinned')
  AND s.hidden_from_session_list=0 AND s.parent_conversation_id IS NULL`;
interface Scope {
  id: string;
  transcript: string;
  agent: string;
  cwd: string;
}
export function eligible(config: Config, origin: string) {
  const owner = db()
    .prepare(scopeSql + ' AND s.conversation_id=?')
    .get(origin) as unknown as Scope | undefined;
  if (!owner) throw new Error('Unavailable origin');
  const context = { conversationId: origin, agentId: owner.agent, workspaceId: owner.cwd };
  if (!canRecallConversation(config, context, origin)) throw new Error('History unavailable');
  const all = db()
    .prepare(scopeSql + ' AND s.agent_id=? AND t.cwd=?')
    .all(owner.agent, owner.cwd) as unknown as Scope[];
  return { context, all: all.filter((x) => canRecallConversation(config, context, x.id)) };
}
function textOf(payload: string) {
  const msg = JSON.parse(payload);
  if (msg.metadata?.hiddenFromClient || msg.metadata?.voiceDelegation || msg.metadata?.automationId) return '';
  return typeof msg.content === 'string'
    ? msg.content
    : Array.isArray(msg.content)
      ? msg.content.map((b: { text?: string }) => b.text ?? '').join('\n')
      : '';
}

export function indexPage(config: Config, origin: string, limit = 100, rebuild = false) {
  return write((conn) => {
    const { all, context } = eligible(config, origin);
    const hidden = forgottenHistoryEntries(context);
    for (const s of all) {
      if (rebuild) conn.prepare('DELETE FROM resource_index_jobs WHERE transcript_id=?').run(s.transcript);
      conn.prepare('INSERT OR IGNORE INTO resource_index_jobs(transcript_id) VALUES(?)').run(s.transcript);
    }
    let remaining = limit;
    for (const s of all) {
      const job = conn.prepare('SELECT * FROM resource_index_jobs WHERE transcript_id=?').get(s.transcript)!;
      if (!job.dirty && job.version === 1) continue;
      if (remaining <= 0) return false;
      const cursor = job.version === 1 ? Number(job.cursor) : -1;
      const max = Number(
        conn
          .prepare('SELECT coalesce(max(seq),-1) AS n FROM transcript_entries WHERE transcript_id=?')
          .get(s.transcript)!.n,
      );
      const upper = cursor >= 0 && Number(job.upper_seq) > cursor ? Number(job.upper_seq) : max;
      if (cursor === -1) conn.prepare('DELETE FROM conversation_resource_refs WHERE transcript_id=?').run(s.transcript);
      const put = conn.prepare('INSERT OR IGNORE INTO conversation_resource_refs VALUES(?,?,?,?)');
      const rows = conn
        .prepare(
          `SELECT seq,entry_id,role,payload_json FROM transcript_entries
       WHERE transcript_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?`,
        )
        .all(s.transcript, cursor, upper, remaining);
      for (const r of rows) {
        if (r.role !== 'user' || hidden.has(s.id + ':*') || hidden.has(s.id + ':' + r.entry_id)) continue;
        const text = textOf(String(r.payload_json));
        if (text && canRecallHistoryEntry(context, s.id, String(r.entry_id), text))
          for (const url of links(text)) put.run(s.transcript, url, r.entry_id, 'mentioned');
      }
      remaining -= rows.length;
      const end = Number(rows.at(-1)?.seq ?? upper);
      const dirty = end < max;
      if (!dirty) {
        conn
          .prepare("DELETE FROM conversation_resource_refs WHERE transcript_id=? AND relation='pinned'")
          .run(s.transcript);
        const data = JSON.parse(
          String(
            conn.prepare('SELECT custom_data_json FROM sessions WHERE conversation_id=?').get(s.id)?.custom_data_json ??
              '{}',
          ),
        );
        for (const item of Array.isArray(data?.contextItems) ? data.contextItems : []) {
          if (item?.origin !== 'pinned' || item.indexTranscript !== s.transcript || typeof item.target !== 'string')
            continue;
          const url = locator(item.url ?? item.target);
          if (url) put.run(s.transcript, url, item.id, 'pinned');
        }
      }
      conn
        .prepare('UPDATE resource_index_jobs SET cursor=?,upper_seq=?,dirty=?,version=1 WHERE transcript_id=?')
        .run(end, upper, Number(dirty), s.transcript);
      if (dirty) return false;
    }
    return true;
  });
}

// Only host tools call this after verifying resource identity and coverage.
export function recordEvidence(input: {
  id: string;
  transcript: string;
  resource: string;
  purpose: string;
  revision: string;
  relation: 'read' | 'processed';
  anchor?: string;
}) {
  if (!input.revision || !input.resource || !input.purpose) throw new Error('Missing evidence');
  if (
    input.anchor &&
    !db()
      .prepare('SELECT 1 FROM transcript_entries WHERE transcript_id=? AND entry_id=?')
      .get(input.transcript, input.anchor)
  )
    throw new Error('Missing anchor');
  db()
    .prepare('INSERT INTO event_resource_receipts VALUES(?,?,?,?,?,?,?,?)')
    .run(
      input.id,
      input.transcript,
      input.resource,
      input.purpose,
      input.revision,
      input.relation,
      input.anchor ?? null,
      Date.now(),
    );
}
export interface Candidate {
  id: string;
  transcript: string;
  relation: 'processed' | 'read' | 'mentioned' | 'pinned';
  evidence: string;
  revision?: string;
}
export function candidates(config: Config, origin: string, resource: string, purpose: string, aliases: string[]) {
  const { context, all } = eligible(config, origin);
  const hidden = forgottenHistoryEntries(context);
  const results: Candidate[] = [];
  let complete = true;
  for (const s of all) {
    if (
      !db()
        .prepare('SELECT 1 FROM resource_index_jobs WHERE transcript_id=? AND dirty=0 AND version=1')
        .get(s.transcript)
    )
      complete = false;
    const local = forgottenHistoryEntries({ ...context, conversationId: s.id });
    const blocked = (id: string) => [hidden, local].some((set) => set.has(s.id + ':*') || set.has(s.id + ':' + id));
    const receipt = db()
      .prepare(
        `SELECT e.*,b.subscription_id AS origin_rule,t.payload_json AS anchor_json FROM event_resource_receipts e
        LEFT JOIN transcript_entries t ON t.entry_id=e.anchor AND t.transcript_id=e.transcript_id
        LEFT JOIN subscription_reviews r ON r.id=e.id AND r.head=e.revision
        LEFT JOIN subscription_batches b ON b.id=r.batch_id
        LEFT JOIN conversation_subscriptions s ON s.id=b.subscription_id AND s.revision=b.revision AND s.state='active'
        WHERE e.transcript_id=? AND e.resource=? AND e.purpose=?
        AND (t.entry_id IS NOT NULL OR (s.id IS NOT NULL AND b.state IN ('silent','recorded','published','answered','waiting_user','inbox')
          AND json_extract(r.result,'$.coverage')='complete'))
      ORDER BY e.relation='processed' DESC,e.created DESC LIMIT 1`,
      )
      .get(s.transcript, resource, purpose);
    if (
      receipt &&
      (!receipt.origin_rule || validSelectors(String(receipt.origin_rule), resource)) &&
      !blocked(String(receipt.anchor ?? receipt.id)) &&
      canRecallHistoryEntry(
        context,
        s.id,
        String(receipt.anchor ?? receipt.id),
        receipt.anchor_json ? textOf(String(receipt.anchor_json)) : '',
      )
    ) {
      results.push({
        id: s.id,
        transcript: s.transcript,
        relation: receipt.relation === 'processed' ? 'processed' : 'read',
        evidence: String(receipt.id),
        revision: String(receipt.revision),
      });
      continue;
    }
    const refs = db()
      .prepare(
        `SELECT r.*,e.payload_json FROM conversation_resource_refs r LEFT JOIN transcript_entries e
       ON e.entry_id=r.evidence AND e.transcript_id=r.transcript_id WHERE r.transcript_id=? AND r.locator IN (SELECT value FROM json_each(?))
       ORDER BY r.relation='pinned' DESC,r.evidence`,
      )
      .all(s.transcript, JSON.stringify(aliases));
    for (const ref of refs) {
      const evidence = String(ref.evidence);
      if (blocked(evidence)) continue;
      const text = ref.payload_json ? textOf(String(ref.payload_json)) : '';
      if (ref.relation !== 'pinned' && !links(text).includes(String(ref.locator))) continue;
      if (!canRecallHistoryEntry(context, s.id, evidence, text)) continue;
      results.push({
        id: s.id,
        transcript: s.transcript,
        relation: ref.relation === 'pinned' ? 'pinned' : 'mentioned',
        evidence,
      });
      break;
    }
  }
  return {
    complete,
    results: results.sort((a, b) => {
      const rank = { processed: 3, read: 2, pinned: 1, mentioned: 0 };
      return rank[b.relation] - rank[a.relation] || a.id.localeCompare(b.id);
    }),
  };
}
