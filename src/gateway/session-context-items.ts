import { randomUUID } from 'node:crypto';

import type {
  ActorRef,
  ExternalLinkProvider,
  SessionContextItem,
  SessionContextItemCategory,
  SessionContextItemKind,
} from '@xopcai/gateway-contract';

import { normalizeContextItemInput, type SaveProjectContextInput } from '../projects/project-context-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

const MAX_SESSION_CONTEXT_ITEMS = 30;
const ALLOWED_KINDS = new Set<SessionContextItemKind>(['link', 'file', 'note', 'fact']);
const ALLOWED_CATEGORIES = new Set<SessionContextItemCategory>([
  'pr', 'pr_review', 'issue', 'repo', 'discussion', 'doc', 'design', 'alert', 'env', 'decision', 'code', 'other',
]);
const ALLOWED_PROVIDERS = new Set<ExternalLinkProvider>([
  'github', 'gitlab', 'slack', 'linear', 'jira', 'notion', 'figma', 'feishu', 'dingtalk', 'google_docs', 'confluence', 'sentry', 'web',
]);

interface StoredSessionContextItem {
  indexTranscript?: string;
  id: string;
  kind: SessionContextItemKind;
  category: SessionContextItemCategory;
  origin: 'pinned' | 'agent';
  title: string;
  summary?: string;
  subtitle?: string;
  target: string;
  url?: string;
  provider?: ExternalLinkProvider;
  pinned?: boolean;
  updatedAt: number;
}

function parseStoredItems(raw: unknown): StoredSessionContextItem[] {
  if (!Array.isArray(raw)) return [];
  const items: StoredSessionContextItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const kind = row.kind as SessionContextItemKind;
    if (!ALLOWED_KINDS.has(kind)) continue;
    if (typeof row.id !== 'string' || !row.id || typeof row.target !== 'string' || !row.target) continue;
    const category = ALLOWED_CATEGORIES.has(row.category as SessionContextItemCategory)
      ? (row.category as SessionContextItemCategory)
      : 'other';
    const provider = ALLOWED_PROVIDERS.has(row.provider as ExternalLinkProvider)
      ? (row.provider as ExternalLinkProvider)
      : undefined;
    items.push({
      id: row.id,
      ...(typeof row.indexTranscript === 'string' ? { indexTranscript: row.indexTranscript } : {}),
      kind,
      category,
      origin: row.origin === 'agent' ? 'agent' : 'pinned',
      title: typeof row.title === 'string' && row.title.trim() ? row.title.slice(0, 200) : row.target.slice(0, 200),
      ...(typeof row.summary === 'string' && row.summary.trim() ? { summary: row.summary.slice(0, 400) } : {}),
      ...(typeof row.subtitle === 'string' && row.subtitle.trim() ? { subtitle: row.subtitle.slice(0, 200) } : {}),
      target: row.target.slice(0, 2048),
      ...(typeof row.url === 'string' && row.url.trim() ? { url: row.url.slice(0, 2048) } : {}),
      ...(provider ? { provider } : {}),
      ...(row.pinned === true ? { pinned: true } : {}),
      updatedAt: typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
    });
  }
  return items;
}

export function listSessionContextItems(conversationId: string): SessionContextItem[] {
  const row = getSqliteDatabase().prepare(
    `SELECT CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS raw
     FROM sessions WHERE conversation_id = ?`,
  ).get(conversationId) as { raw: string | null } | undefined;
  if (!row?.raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.raw);
  } catch {
    return [];
  }
  return parseStoredItems(parsed)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
    .map(({ indexTranscript: _indexTranscript, ...item }) => ({ ...item, scope: 'session' as const }));
}

export function upsertSessionContextItem(
  conversationId: string,
  input: SaveProjectContextInput,
  actor: ActorRef = { kind: 'user' },
  now = Date.now(),
): SessionContextItem | null {
  const normalized = normalizeContextItemInput(input);
  const origin: 'pinned' | 'agent' = actor.kind === 'agent' ? 'agent' : 'pinned';

  return runSqliteWriteTransaction((db) => {
    const existingRow = db.prepare(
      `SELECT CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { raw: string | null } | undefined;
    if (!existingRow) return null;

    let current: StoredSessionContextItem[] = [];
    if (existingRow.raw) {
      try {
        current = parseStoredItems(JSON.parse(existingRow.raw));
      } catch {
        current = [];
      }
    }

    const matchIndex = current.findIndex((item) => item.kind === normalized.kind && item.target === normalized.target);
    const previous = matchIndex >= 0 ? current[matchIndex] : undefined;
    const nextItem: StoredSessionContextItem = {
      indexTranscript: actor.kind === 'user'
        ? String(db.prepare('SELECT active_transcript_id FROM sessions WHERE conversation_id=?').get(conversationId)?.active_transcript_id)
        : previous?.indexTranscript,
      id: previous?.id ?? `sess_${randomUUID().slice(0, 12)}`,
      kind: normalized.kind,
      category: input.category ?? normalized.category,
      origin: previous?.origin === 'pinned' && origin === 'agent' ? 'pinned' : origin,
      title: normalized.title,
      ...(normalized.summary !== undefined ? { summary: normalized.summary } : previous?.summary ? { summary: previous.summary } : {}),
      ...(normalized.subtitle ? { subtitle: normalized.subtitle } : {}),
      target: normalized.target,
      ...(normalized.url ? { url: normalized.url } : {}),
      ...(normalized.provider ? { provider: normalized.provider } : {}),
      ...(input.pinned !== undefined ? (input.pinned ? { pinned: true } : {}) : previous?.pinned ? { pinned: true } : {}),
      updatedAt: now,
    };

    const remaining = current.filter((_, idx) => idx !== matchIndex);
    const next = [nextItem, ...remaining]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSION_CONTEXT_ITEMS);

    db.prepare(
      `UPDATE sessions
       SET custom_data_json = json_set(CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END, '$.contextItems', json(?))
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(next), conversationId);

    const {indexTranscript:_indexTranscript,...item}=nextItem;
    return { ...item, scope: 'session' as const };
  });
}

export function removeSessionContextItem(conversationId: string, itemId: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const existingRow = db.prepare(
      `SELECT CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { raw: string | null } | undefined;
    if (!existingRow?.raw) return false;

    let current: StoredSessionContextItem[] = [];
    try {
      current = parseStoredItems(JSON.parse(existingRow.raw));
    } catch {
      return false;
    }

    const next = current.filter((item) => item.id !== itemId);
    if (next.length === current.length) return false;

    db.prepare(
      `UPDATE sessions
       SET custom_data_json = json_set(CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END, '$.contextItems', json(?))
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(next), conversationId);
    return true;
  });
}
