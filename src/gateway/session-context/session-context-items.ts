import { randomUUID } from 'node:crypto';

import type {
  ActorRef,
  ExternalLinkProvider,
  SessionContextItem,
  SessionContextItemCategory,
  SessionContextItemKind,
} from '@xopcai/gateway-contract';

import { normalizeContextItemInput, type SaveProjectContextInput } from '../../projects/project-context-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';

const MAX_SESSION_CONTEXT_ITEMS = 30;
const MAX_DISMISSED_TARGETS = 100;
const MAX_CURATOR_DROPPED_URLS = 60;
const ALLOWED_KINDS = new Set<SessionContextItemKind>(['link', 'file', 'note', 'fact']);
const ALLOWED_CATEGORIES = new Set<SessionContextItemCategory>([
  'pr', 'pr_review', 'issue', 'repo', 'discussion', 'doc', 'design', 'alert', 'env', 'decision', 'code', 'other',
]);
const ALLOWED_PROVIDERS = new Set<ExternalLinkProvider>([
  'github', 'gitlab', 'slack', 'linear', 'jira', 'notion', 'figma', 'feishu', 'dingtalk', 'google_docs', 'confluence', 'sentry', 'web',
]);

export interface SessionContextCuratorState {
  transcriptId: string;
  lastSeq: number;
  updatedAt: number;
  droppedUrls: string[];
}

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

function parseStringList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed.slice(0, 2080));
    if (result.length >= max) break;
  }
  return result;
}

export function sessionContextItemKey(kind: SessionContextItemKind, target: string): string {
  return `${kind}:${target}`;
}

export function listDismissedSessionContextTargets(conversationId: string): Set<string> {
  const row = getSqliteDatabase().prepare(
    `SELECT CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.dismissedContextTargets') END AS raw
     FROM sessions WHERE conversation_id = ?`,
  ).get(conversationId) as { raw: string | null } | undefined;
  if (!row?.raw) return new Set();
  try {
    return new Set(parseStringList(JSON.parse(row.raw), MAX_DISMISSED_TARGETS));
  } catch {
    return new Set();
  }
}

export function readSessionContextCuratorState(conversationId: string): SessionContextCuratorState | null {
  const row = getSqliteDatabase().prepare(
    `SELECT CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextCurator') END AS raw
     FROM sessions WHERE conversation_id = ?`,
  ).get(conversationId) as { raw: string | null } | undefined;
  if (!row?.raw) return null;
  try {
    const parsed = JSON.parse(row.raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.transcriptId !== 'string' || !parsed.transcriptId) return null;
    const lastSeq = typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) ? parsed.lastSeq : 0;
    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
    const droppedUrls = parseStringList(parsed.droppedUrls, MAX_CURATOR_DROPPED_URLS);
    return { transcriptId: parsed.transcriptId, lastSeq, updatedAt, droppedUrls };
  } catch {
    return null;
  }
}

export function dismissSessionContextTarget(
  conversationId: string,
  kind: SessionContextItemKind,
  target: string,
  itemId?: string,
): boolean {
  const trimmedTarget = target.trim();
  if (!ALLOWED_KINDS.has(kind) || !trimmedTarget) return false;
  let normalizedTarget = trimmedTarget;
  try {
    normalizedTarget = normalizeContextItemInput({ kind, target: trimmedTarget }).target;
  } catch {
    // Keep raw target when dismissing a malformed extracted URL or legacy item.
  }
  const key = sessionContextItemKey(kind, normalizedTarget);

  return runSqliteWriteTransaction((db) => {
    const existingRow = db.prepare(
      `SELECT
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS items_raw,
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.dismissedContextTargets') END AS dismissed_raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { items_raw: string | null; dismissed_raw: string | null } | undefined;
    if (!existingRow) return false;

    let currentItems: StoredSessionContextItem[] = [];
    if (existingRow.items_raw) {
      try {
        currentItems = parseStoredItems(JSON.parse(existingRow.items_raw));
      } catch {
        currentItems = [];
      }
    }
    const nextItems = currentItems.filter((item) => {
      if (itemId && item.id === itemId) return false;
      return !(item.kind === kind && (item.target === normalizedTarget || item.target === trimmedTarget));
    });

    let currentDismissed: string[] = [];
    if (existingRow.dismissed_raw) {
      try {
        currentDismissed = parseStringList(JSON.parse(existingRow.dismissed_raw), MAX_DISMISSED_TARGETS);
      } catch {
        currentDismissed = [];
      }
    }
    const nextDismissed = [key, ...currentDismissed.filter((entry) => entry !== key)].slice(0, MAX_DISMISSED_TARGETS);

    db.prepare(
      `UPDATE sessions
       SET custom_data_json = json_set(
         CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END,
         '$.contextItems', json(?),
         '$.dismissedContextTargets', json(?)
       )
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(nextItems), JSON.stringify(nextDismissed), conversationId);
    return true;
  });
}

export function applyCuratedSessionContext(
  conversationId: string,
  params: {
    transcriptId: string;
    lastSeq: number;
    items: readonly SaveProjectContextInput[];
    droppedUrls?: readonly string[];
    now?: number;
  },
): SessionContextItem[] {
  const now = params.now ?? Date.now();
  const normalizedInputs = params.items.flatMap((input) => {
    try {
      return [{ input, normalized: normalizeContextItemInput(input) }];
    } catch {
      return [];
    }
  });
  const droppedUrls = parseStringList(params.droppedUrls ?? [], MAX_CURATOR_DROPPED_URLS);

  return runSqliteWriteTransaction((db) => {
    const existingRow = db.prepare(
      `SELECT
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS items_raw,
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.dismissedContextTargets') END AS dismissed_raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { items_raw: string | null; dismissed_raw: string | null } | undefined;
    if (!existingRow) return [];

    let current: StoredSessionContextItem[] = [];
    if (existingRow.items_raw) {
      try {
        current = parseStoredItems(JSON.parse(existingRow.items_raw));
      } catch {
        current = [];
      }
    }
    let dismissed = new Set<string>();
    if (existingRow.dismissed_raw) {
      try {
        dismissed = new Set(parseStringList(JSON.parse(existingRow.dismissed_raw), MAX_DISMISSED_TARGETS));
      } catch {
        dismissed = new Set();
      }
    }

    const byKey = new Map<string, StoredSessionContextItem>();
    for (const item of current) {
      byKey.set(sessionContextItemKey(item.kind, item.target), item);
    }

    for (const { input, normalized } of normalizedInputs) {
      const key = sessionContextItemKey(normalized.kind, normalized.target);
      if (dismissed.has(key)) continue;
      const previous = byKey.get(key);
      // Never let background curation overwrite a user-pinned item's title/summary.
      if (previous?.origin === 'pinned') continue;
      byKey.set(key, {
        ...(previous?.indexTranscript ? { indexTranscript: previous.indexTranscript } : {}),
        id: previous?.id ?? `sess_${randomUUID().slice(0, 12)}`,
        kind: normalized.kind,
        category: input.category ?? normalized.category,
        origin: 'agent',
        title: normalized.title,
        ...(normalized.summary !== undefined ? { summary: normalized.summary } : previous?.summary ? { summary: previous.summary } : {}),
        ...(normalized.subtitle ? { subtitle: normalized.subtitle } : {}),
        target: normalized.target,
        ...(normalized.url ? { url: normalized.url } : {}),
        ...(normalized.provider ? { provider: normalized.provider } : {}),
        ...(previous?.pinned ? { pinned: true } : {}),
        updatedAt: now,
      });
    }

    const next = [...byKey.values()]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSION_CONTEXT_ITEMS);
    const curatorState: SessionContextCuratorState = {
      transcriptId: params.transcriptId,
      lastSeq: params.lastSeq,
      updatedAt: now,
      droppedUrls,
    };

    db.prepare(
      `UPDATE sessions
       SET custom_data_json = json_set(
         CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END,
         '$.contextItems', json(?),
         '$.contextCurator', json(?)
       )
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(next), JSON.stringify(curatorState), conversationId);

    return next.map(({ indexTranscript: _indexTranscript, ...item }) => ({ ...item, scope: 'session' as const }));
  });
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
      `SELECT
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS raw,
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.dismissedContextTargets') END AS dismissed_raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { raw: string | null; dismissed_raw: string | null } | undefined;
    if (!existingRow) return null;

    let current: StoredSessionContextItem[] = [];
    if (existingRow.raw) {
      try {
        current = parseStoredItems(JSON.parse(existingRow.raw));
      } catch {
        current = [];
      }
    }
    let currentDismissed: string[] = [];
    if (existingRow.dismissed_raw) {
      try {
        currentDismissed = parseStringList(JSON.parse(existingRow.dismissed_raw), MAX_DISMISSED_TARGETS);
      } catch {
        currentDismissed = [];
      }
    }
    const itemKey = sessionContextItemKey(normalized.kind, normalized.target);
    const nextDismissed = actor.kind === 'user'
      ? currentDismissed.filter((entry) => entry !== itemKey)
      : currentDismissed;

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
       SET custom_data_json = json_set(
         CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END,
         '$.contextItems', json(?),
         '$.dismissedContextTargets', json(?)
       )
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(next), JSON.stringify(nextDismissed), conversationId);

    const {indexTranscript:_indexTranscript,...item}=nextItem;
    return { ...item, scope: 'session' as const };
  });
}

export function removeSessionContextItem(conversationId: string, itemId: string): boolean {
  if (itemId.startsWith('extracted:file:')) {
    const rawTarget = itemId.slice('extracted:file:'.length);
    return dismissSessionContextTarget(conversationId, 'file', rawTarget);
  }
  if (itemId.startsWith('extracted:')) {
    const rawTarget = itemId.slice('extracted:'.length);
    return dismissSessionContextTarget(conversationId, 'link', rawTarget);
  }
  return runSqliteWriteTransaction((db) => {
    const existingRow = db.prepare(
      `SELECT
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.contextItems') END AS raw,
         CASE WHEN json_valid(custom_data_json) THEN json_extract(custom_data_json, '$.dismissedContextTargets') END AS dismissed_raw
       FROM sessions WHERE conversation_id = ?`,
    ).get(conversationId) as { raw: string | null; dismissed_raw: string | null } | undefined;
    if (!existingRow?.raw) return false;

    let current: StoredSessionContextItem[] = [];
    try {
      current = parseStoredItems(JSON.parse(existingRow.raw));
    } catch {
      return false;
    }

    const removed = current.find((item) => item.id === itemId);
    if (!removed) return false;
    const next = current.filter((item) => item.id !== itemId);

    let currentDismissed: string[] = [];
    if (existingRow.dismissed_raw) {
      try {
        currentDismissed = parseStringList(JSON.parse(existingRow.dismissed_raw), MAX_DISMISSED_TARGETS);
      } catch {
        currentDismissed = [];
      }
    }
    const removedKey = sessionContextItemKey(removed.kind, removed.target);
    const nextDismissed = removed.origin === 'agent'
      ? [removedKey, ...currentDismissed.filter((entry) => entry !== removedKey)].slice(0, MAX_DISMISSED_TARGETS)
      : currentDismissed;

    db.prepare(
      `UPDATE sessions
       SET custom_data_json = json_set(
         CASE WHEN json_valid(custom_data_json) THEN custom_data_json ELSE '{}' END,
         '$.contextItems', json(?),
         '$.dismissedContextTargets', json(?)
       )
       WHERE conversation_id = ?`,
    ).run(JSON.stringify(next), JSON.stringify(nextDismissed), conversationId);
    return true;
  });
}
