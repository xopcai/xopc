import { randomUUID } from 'node:crypto';

import type {
  ActorRef,
  ExternalLinkProvider,
  SessionContextItemCategory,
  SessionContextItemKind,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { parseExternalLink } from './context-link-parser.js';

export interface ProjectContextItem {
  id: string;
  projectId: string;
  kind: SessionContextItemKind;
  category: SessionContextItemCategory;
  title: string;
  summary?: string;
  subtitle?: string;
  target: string;
  url?: string;
  provider?: ExternalLinkProvider;
  pinned: boolean;
  origin: 'pinned' | 'agent';
  conversationId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SaveProjectContextInput {
  kind?: SessionContextItemKind;
  target: string;
  title?: string;
  summary?: string;
  category?: SessionContextItemCategory;
  pinned?: boolean;
  conversationId?: string;
}

type ProjectContextEdgeRow = {
  edge_id: string;
  owner_id: string;
  target_kind: string;
  target_id: string;
  title: string | null;
  pinned: number;
  metadata_json: string;
  created_by_json: string;
  created_at: number;
  updated_at: number;
};

type EdgeMetadata = {
  summary?: string;
  subtitle?: string;
  category?: SessionContextItemCategory;
  provider?: ExternalLinkProvider;
  url?: string;
  conversationId?: string;
  origin?: 'pinned' | 'agent';
};

const ALLOWED_KINDS = new Set<SessionContextItemKind>(['link', 'file', 'note', 'fact']);
const ALLOWED_CATEGORIES = new Set<SessionContextItemCategory>([
  'pr', 'pr_review', 'issue', 'repo', 'discussion', 'doc', 'design', 'alert', 'env', 'decision', 'code', 'other',
]);
const ALLOWED_PROVIDERS = new Set<ExternalLinkProvider>([
  'github', 'gitlab', 'slack', 'linear', 'jira', 'notion', 'figma', 'feishu', 'dingtalk', 'google_docs', 'confluence', 'sentry', 'web',
]);

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function defaultCategoryForKind(kind: SessionContextItemKind): SessionContextItemCategory {
  if (kind === 'file') return 'code';
  if (kind === 'note') return 'doc';
  if (kind === 'fact') return 'decision';
  return 'other';
}

function rowToItem(row: ProjectContextEdgeRow): ProjectContextItem | null {
  if (!ALLOWED_KINDS.has(row.target_kind as SessionContextItemKind)) return null;
  const kind = row.target_kind as SessionContextItemKind;
  const meta = safeParseJson<EdgeMetadata>(row.metadata_json, {});
  const actor = safeParseJson<ActorRef>(row.created_by_json, { kind: 'system' });
  const category = meta.category && ALLOWED_CATEGORIES.has(meta.category)
    ? meta.category
    : defaultCategoryForKind(kind);
  const provider = meta.provider && ALLOWED_PROVIDERS.has(meta.provider) ? meta.provider : undefined;
  const origin: 'pinned' | 'agent' = meta.origin === 'agent' || meta.origin === 'pinned'
    ? meta.origin
    : actor.kind === 'agent'
      ? 'agent'
      : 'pinned';

  return {
    id: row.edge_id,
    projectId: row.owner_id,
    kind,
    category,
    title: (row.title || row.target_id).slice(0, 200),
    ...(meta.summary ? { summary: meta.summary.slice(0, 400) } : {}),
    ...(meta.subtitle ? { subtitle: meta.subtitle.slice(0, 200) } : {}),
    target: row.target_id,
    ...(meta.url ? { url: meta.url } : kind === 'link' ? { url: row.target_id } : {}),
    ...(provider ? { provider } : {}),
    pinned: row.pinned === 1,
    origin,
    ...(meta.conversationId ? { conversationId: meta.conversationId } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function normalizeContextItemInput(input: SaveProjectContextInput): {
  kind: SessionContextItemKind;
  target: string;
  title: string;
  summary?: string;
  subtitle?: string;
  category: SessionContextItemCategory;
  provider?: ExternalLinkProvider;
  url?: string;
} {
  const kind: SessionContextItemKind = input.kind ?? 'link';
  const rawTarget = input.target.trim();
  if (!rawTarget) {
    throw new Error('target is required');
  }

  const trimmedTitle = input.title?.trim().slice(0, 200);
  const trimmedSummary = input.summary?.trim().slice(0, 400) || undefined;

  if (kind === 'link') {
    const parsed = parseExternalLink(rawTarget, trimmedTitle);
    if (!parsed) {
      throw new Error('External link must be a valid http:// or https:// URL');
    }
    return {
      kind,
      target: parsed.normalizedUrl,
      url: parsed.url,
      provider: parsed.provider,
      category: input.category ?? parsed.category,
      title: trimmedTitle || parsed.title,
      subtitle: parsed.subtitle,
      ...(trimmedSummary ? { summary: trimmedSummary } : {}),
    };
  }

  if (kind === 'file') {
    const normalizedPath = rawTarget.slice(0, 2048);
    const basename = normalizedPath.split('/').filter(Boolean).pop() ?? normalizedPath;
    return {
      kind,
      target: normalizedPath,
      category: input.category ?? 'code',
      title: trimmedTitle || basename,
      subtitle: normalizedPath !== (trimmedTitle || basename) ? normalizedPath : undefined,
      ...(trimmedSummary ? { summary: trimmedSummary } : {}),
    };
  }

  if (kind === 'note') {
    return {
      kind,
      target: rawTarget.slice(0, 200),
      category: input.category ?? 'doc',
      title: trimmedTitle || rawTarget.slice(0, 200),
      ...(trimmedSummary ? { summary: trimmedSummary } : {}),
    };
  }

  // kind === 'fact'
  const normalizedKey = rawTarget.slice(0, 200);
  return {
    kind: 'fact',
    target: normalizedKey,
    category: input.category ?? 'decision',
    title: trimmedTitle || normalizedKey,
    ...(trimmedSummary ? { summary: trimmedSummary } : {}),
  };
}

export class ProjectContextRepository {
  list(projectId: string, limit = 30): ProjectContextItem[] {
    const boundedLimit = Math.max(1, Math.min(limit, 100));
    const rows = getSqliteDatabase().prepare(
      `SELECT edge_id, owner_id, target_kind, target_id, title, pinned, metadata_json, created_by_json, created_at, updated_at
       FROM context_edges
       WHERE owner_kind = 'project' AND owner_id = ? AND role = 'reference'
         AND target_kind IN ('link', 'file', 'note', 'fact')
       ORDER BY pinned DESC, updated_at DESC, created_at DESC
       LIMIT ?`,
    ).all(projectId, boundedLimit) as ProjectContextEdgeRow[];
    return rows.flatMap((row) => {
      const item = rowToItem(row);
      return item ? [item] : [];
    });
  }

  upsert(
    projectId: string,
    input: SaveProjectContextInput,
    actor: ActorRef = { kind: 'user' },
    now = Date.now(),
  ): ProjectContextItem {
    const normalized = normalizeContextItemInput(input);
    const pinned = input.pinned ?? (actor.kind !== 'agent');
    const origin: 'pinned' | 'agent' = actor.kind === 'agent' ? 'agent' : 'pinned';

    return runSqliteWriteTransaction((db) => {
      const existing = db.prepare(
        `SELECT edge_id, owner_id, target_kind, target_id, title, pinned, metadata_json, created_by_json, created_at, updated_at
         FROM context_edges
         WHERE owner_kind = 'project' AND owner_id = ? AND target_kind = ? AND target_id = ? AND role = 'reference'`,
      ).get(projectId, normalized.kind, normalized.target) as ProjectContextEdgeRow | undefined;

      const existingMeta = existing ? safeParseJson<EdgeMetadata>(existing.metadata_json, {}) : {};
      const nextPinned = input.pinned !== undefined
        ? (input.pinned ? 1 : 0)
        : existing
          ? existing.pinned
          : (pinned ? 1 : 0);

      const nextMeta: EdgeMetadata = {
        ...existingMeta,
        category: input.category ?? normalized.category,
        ...(normalized.provider ? { provider: normalized.provider } : {}),
        ...(normalized.url ? { url: normalized.url } : {}),
        ...(normalized.subtitle ? { subtitle: normalized.subtitle } : {}),
        ...(normalized.summary !== undefined ? { summary: normalized.summary } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        origin: existingMeta.origin === 'pinned' && origin === 'agent' ? 'pinned' : origin,
      };

      const edgeId = existing?.edge_id ?? randomUUID();
      if (existing) {
        db.prepare(
          `UPDATE context_edges
           SET title = ?, pinned = ?, metadata_json = ?, updated_at = ?
           WHERE edge_id = ?`,
        ).run(
          normalized.title,
          nextPinned,
          JSON.stringify(nextMeta),
          now,
          edgeId,
        );
      } else {
        db.prepare(
          `INSERT INTO context_edges (
             edge_id, owner_kind, owner_id, target_kind, target_id, role,
             title, pinned, retrieval_policy_json, metadata_json, created_by_json, created_at, updated_at
           ) VALUES (?, 'project', ?, ?, ?, 'reference', ?, ?, '{}', ?, ?, ?, ?)`,
        ).run(
          edgeId,
          projectId,
          normalized.kind,
          normalized.target,
          normalized.title,
          nextPinned,
          JSON.stringify(nextMeta),
          JSON.stringify(actor),
          now,
          now,
        );
      }

      const row = db.prepare(
        `SELECT edge_id, owner_id, target_kind, target_id, title, pinned, metadata_json, created_by_json, created_at, updated_at
         FROM context_edges WHERE edge_id = ?`,
      ).get(edgeId) as ProjectContextEdgeRow;

      return rowToItem(row)!;
    });
  }

  remove(projectId: string, id: string): boolean {
    return runSqliteWriteTransaction((db) => {
      const result = db.prepare(
        `DELETE FROM context_edges
         WHERE edge_id = ? AND owner_kind = 'project' AND owner_id = ? AND role = 'reference'`,
      ).run(id, projectId);
      return result.changes > 0;
    });
  }
}
