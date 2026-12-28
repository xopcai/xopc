import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/index.js';
import { memorySearchQuery, memorySearchText } from './search-text.js';
import type {
  IndexedMemoryDoc,
  MemoryDocKind,
  MemoryEntryOrigin,
  MemoryRevision,
  MemoryRevisionAction,
  MemoryRevisionActor,
  MemoryScopeType,
  MemorySearchHit,
  ParsedMemoryDoc,
} from './types.js';

function halfLifeDaysForKind(kind: MemoryDocKind): number {
  switch (kind) {
    case 'profile': return 365;
    case 'topic': return 180;
    case 'project': return 60;
    case 'agent': return 90;
    case 'journal': return 21;
    case 'archive': return 30;
  }
}

function daysSinceEntry(entryDate: string | undefined, updatedAt: number, now: number): number {
  if (entryDate) {
    const parsed = Date.parse(`${entryDate}T00:00:00Z`);
    if (Number.isFinite(parsed)) {
      return Math.max(0, (now - parsed) / 86_400_000);
    }
  }
  return Math.max(0, (now - updatedAt) / 86_400_000);
}

export function upsertDocIndex(doc: ParsedMemoryDoc, now = Date.now()): void {
  if (!isXopcDatabaseOpen()) return;
  runSqliteWriteTransaction((db) => {
    // If a file's frontmatter `id:` changed, clean up the stale doc_id occupying this rel_path first
    // so the UNIQUE(rel_path) constraint does not fail.
    const staleByPath = db.prepare(
      'SELECT doc_id FROM memory_docs WHERE rel_path = ? AND doc_id != ?',
    ).all(doc.relPath, doc.docId) as Array<{ doc_id: string }>;
    for (const stale of staleByPath) {
      db.prepare('DELETE FROM memory_entries_fts WHERE doc_id = ?').run(stale.doc_id);
      db.prepare('DELETE FROM memory_entries WHERE doc_id = ?').run(stale.doc_id);
      db.prepare('DELETE FROM memory_recall_stats WHERE doc_id = ?').run(stale.doc_id);
      db.prepare('DELETE FROM memory_docs WHERE doc_id = ?').run(stale.doc_id);
    }

    db.prepare(`
      INSERT INTO memory_docs (
        doc_id, rel_path, kind, title, scope_type, scope_id, project_id,
        summary, content_hash, line_count, char_count, updated_at, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(doc_id) DO UPDATE SET
        rel_path = excluded.rel_path,
        kind = excluded.kind,
        title = excluded.title,
        scope_type = excluded.scope_type,
        scope_id = excluded.scope_id,
        project_id = excluded.project_id,
        summary = excluded.summary,
        content_hash = excluded.content_hash,
        line_count = excluded.line_count,
        char_count = excluded.char_count,
        updated_at = excluded.updated_at,
        indexed_at = excluded.indexed_at
    `).run(
      doc.docId,
      doc.relPath,
      doc.frontmatter.kind,
      doc.frontmatter.title,
      doc.frontmatter.scopeType,
      doc.frontmatter.scopeId,
      doc.frontmatter.projectId ?? null,
      doc.frontmatter.summary,
      doc.contentHash,
      doc.lineCount,
      doc.charCount,
      doc.updatedAt,
      now,
    );

    db.prepare('DELETE FROM memory_entries_fts WHERE doc_id = ?').run(doc.docId);
    db.prepare('DELETE FROM memory_entries WHERE doc_id = ?').run(doc.docId);

    const insertEntry = db.prepare(`
      INSERT INTO memory_entries (
        entry_key, doc_id, section_title, line_start, line_end, entry_date,
        pinned, is_hard_rule, checked, origin, source_ref, raw_text, clean_text,
        normalized_hash, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare(`
      INSERT INTO memory_entries_fts (search_text, entry_key, doc_id)
      VALUES (?, ?, ?)
    `);

    for (const entry of doc.entries) {
      insertEntry.run(
        entry.entryKey,
        doc.docId,
        entry.sectionTitle,
        entry.lineStart,
        entry.lineEnd,
        entry.entryDate ?? null,
        entry.pinned ? 1 : 0,
        entry.isHardRule ? 1 : 0,
        entry.checked === null ? null : (entry.checked ? 1 : 0),
        entry.origin,
        entry.sourceRef ?? null,
        entry.rawText,
        entry.cleanText,
        entry.normalizedHash,
        doc.updatedAt,
      );
      const searchCorpus = `${doc.frontmatter.title} ${doc.frontmatter.summary} ${entry.sectionTitle} ${entry.cleanText}`;
      insertFts.run(memorySearchText(searchCorpus), entry.entryKey, doc.docId);
    }

    // Also index narrative summary of PROFILE.md so queries about user bio match cleanly
    if (doc.narrativeSummary) {
      const bioKey = `${doc.docId}:narrative`;
      const bioSearch = `${doc.frontmatter.title} ${doc.narrativeSummary}`;
      insertEntry.run(
        bioKey,
        doc.docId,
        'AI 眼中的你',
        1,
        1,
        doc.frontmatter.updated,
        1,
        0,
        null,
        'learned',
        null,
        doc.narrativeSummary,
        doc.narrativeSummary,
        doc.contentHash.slice(0, 32),
        doc.updatedAt,
      );
      insertFts.run(memorySearchText(bioSearch), bioKey, doc.docId);
    }
  });
}

export function removeDocIndex(docId: string): void {
  if (!isXopcDatabaseOpen()) return;
  runSqliteWriteTransaction((db) => {
    db.prepare('DELETE FROM memory_entries_fts WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM memory_entries WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM memory_recall_stats WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM memory_docs WHERE doc_id = ?').run(docId);
  });
}

export function listIndexedDocs(options?: {
  kinds?: MemoryDocKind[];
  includeArchive?: boolean;
}): IndexedMemoryDoc[] {
  if (!isXopcDatabaseOpen()) return [];
  const db = getSqliteDatabase();
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options?.kinds?.length) {
    where.push(`d.kind IN (${options.kinds.map(() => '?').join(', ')})`);
    params.push(...options.kinds);
  } else if (!options?.includeArchive) {
    where.push(`d.kind != 'archive'`);
  }
  const sql = `
    SELECT d.*,
      (SELECT COUNT(*) FROM memory_entries e WHERE e.doc_id = d.doc_id AND e.entry_key != d.doc_id || ':narrative') AS entry_count
    FROM memory_docs d
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY
      CASE d.kind WHEN 'profile' THEN 0 WHEN 'project' THEN 1 WHEN 'topic' THEN 2 WHEN 'agent' THEN 3 WHEN 'journal' THEN 4 ELSE 5 END,
      d.updated_at DESC, d.title ASC
  `;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    docId: String(row.doc_id),
    relPath: String(row.rel_path),
    kind: row.kind as MemoryDocKind,
    title: String(row.title),
    scopeType: row.scope_type as MemoryScopeType,
    scopeId: String(row.scope_id ?? ''),
    ...(row.project_id ? { projectId: String(row.project_id) } : {}),
    summary: String(row.summary ?? ''),
    contentHash: String(row.content_hash),
    lineCount: Number(row.line_count ?? 0),
    charCount: Number(row.char_count ?? 0),
    entryCount: Number(row.entry_count ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    indexedAt: Number(row.indexed_at ?? 0),
  }));
}

export function getIndexedDoc(docId: string): IndexedMemoryDoc | undefined {
  return listIndexedDocs({ includeArchive: true }).find((doc) => doc.docId === docId);
}

export interface IndexedMemoryEntryRecord {
  entryKey: string;
  docId: string;
  docKind: MemoryDocKind;
  docTitle: string;
  relPath: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  projectId?: string;
  sectionTitle: string;
  origin: MemoryEntryOrigin;
  sourceRef?: string;
  cleanText: string;
  pinned: boolean;
  isHardRule: boolean;
  updatedAt: number;
}

export function listIndexedMemoryEntries(options?: {
  agentId?: string;
  projectId?: string;
  onlyMatchingProject?: boolean;
  kinds?: readonly MemoryDocKind[];
  pinnedOrHardRuleOnly?: boolean;
  includeArchive?: boolean;
  limit?: number;
}): IndexedMemoryEntryRecord[] {
  if (!isXopcDatabaseOpen()) return [];
  const db = getSqliteDatabase();
  const limit = Math.max(1, Math.min(options?.limit ?? 30, 100));
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (!options?.includeArchive) {
    where.push("d.kind != 'archive'");
  }
  if (options?.kinds?.length) {
    where.push(`d.kind IN (${options.kinds.map(() => '?').join(', ')})`);
    params.push(...options.kinds);
  }
  if (options?.pinnedOrHardRuleOnly) {
    where.push('(e.pinned = 1 OR e.is_hard_rule = 1)');
  }
  if (options?.agentId) {
    where.push("(d.scope_type != 'agent' OR d.scope_id = ?)");
    params.push(options.agentId);
  }
  if (options?.projectId) {
    if (options.onlyMatchingProject) {
      where.push("(d.scope_type = 'project' AND (d.project_id = ? OR d.scope_id = ?))");
    } else {
      where.push("(d.scope_type != 'project' OR d.project_id = ? OR d.scope_id = ?)");
    }
    params.push(options.projectId, options.projectId);
  }
  params.push(limit);

  const sql = `
    SELECT
      e.entry_key,
      e.doc_id,
      e.section_title,
      e.origin,
      e.source_ref,
      e.clean_text,
      e.pinned,
      e.is_hard_rule,
      e.updated_at,
      d.kind AS doc_kind,
      d.title AS doc_title,
      d.rel_path,
      d.scope_type,
      d.scope_id,
      d.project_id
    FROM memory_entries e
    JOIN memory_docs d ON d.doc_id = e.doc_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY e.is_hard_rule DESC, e.pinned DESC, e.updated_at DESC
    LIMIT ?
  `;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    entryKey: String(row.entry_key),
    docId: String(row.doc_id),
    docKind: row.doc_kind as MemoryDocKind,
    docTitle: String(row.doc_title ?? ''),
    relPath: String(row.rel_path ?? ''),
    scopeType: row.scope_type as MemoryScopeType,
    scopeId: String(row.scope_id ?? ''),
    ...(row.project_id ? { projectId: String(row.project_id) } : {}),
    sectionTitle: String(row.section_title ?? ''),
    origin: (row.origin as MemoryEntryOrigin) ?? 'explicit',
    ...(row.source_ref ? { sourceRef: String(row.source_ref) } : {}),
    cleanText: String(row.clean_text ?? ''),
    pinned: Number(row.pinned ?? 0) === 1,
    isHardRule: Number(row.is_hard_rule ?? 0) === 1,
    updatedAt: Number(row.updated_at ?? 0),
  }));
}

export function getIndexedMemoryEntryUpdatedAt(entryKey: string): number | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase()
    .prepare('SELECT updated_at FROM memory_entries WHERE entry_key = ?')
    .get(entryKey) as { updated_at?: number } | undefined;
  return typeof row?.updated_at === 'number' ? row.updated_at : undefined;
}

export function searchMemoryEntries(
  query: string,
  options?: {
    agentId?: string;
    projectId?: string;
    projectSlug?: string;
    onlyMatchingProject?: boolean;
    excludeProjects?: boolean;
    includeArchive?: boolean;
    excludeDocIds?: string[];
    limit?: number;
    now?: number;
  },
): MemorySearchHit[] {
  if (!isXopcDatabaseOpen()) return [];
  const ftsQuery = memorySearchQuery(query);
  if (!ftsQuery) return [];

  const db = getSqliteDatabase();
  const limit = Math.max(1, Math.min(options?.limit ?? 12, 50));
  const now = options?.now ?? Date.now();
  const excludeDocIds = [...new Set((options?.excludeDocIds ?? []).filter(Boolean))];

  const whereClauses: string[] = ['memory_entries_fts MATCH ?'];
  const sqlParams: Array<string | number> = [ftsQuery];
  if (!options?.includeArchive) {
    whereClauses.push("d.kind != 'archive'");
  }
  if (excludeDocIds.length > 0) {
    whereClauses.push(`e.doc_id NOT IN (${excludeDocIds.map(() => '?').join(', ')})`);
    sqlParams.push(...excludeDocIds);
  }
  if (options?.agentId) {
    whereClauses.push("(d.scope_type != 'agent' OR d.scope_id = ?)");
    sqlParams.push(options.agentId);
  }
  if (options?.projectId) {
    if (options.onlyMatchingProject) {
      if (options.projectSlug) {
        whereClauses.push("(d.scope_type = 'project' AND (d.project_id = ? OR d.scope_id = ?))");
        sqlParams.push(options.projectId, options.projectSlug);
      } else {
        whereClauses.push("(d.scope_type = 'project' AND (d.project_id = ? OR d.scope_id = ?))");
        sqlParams.push(options.projectId, options.projectId);
      }
    } else if (options.projectSlug) {
      whereClauses.push("(d.scope_type != 'project' OR d.project_id = ? OR d.scope_id = ?)");
      sqlParams.push(options.projectId, options.projectSlug);
    } else {
      whereClauses.push("(d.scope_type != 'project' OR d.project_id = ? OR d.scope_id = ?)");
      sqlParams.push(options.projectId, options.projectId);
    }
  } else if (options?.excludeProjects) {
    whereClauses.push("d.scope_type != 'project'");
  }
  sqlParams.push(limit * 5);

  const filtered = db.prepare(`
    SELECT
      e.entry_key,
      e.doc_id,
      e.section_title,
      e.entry_date,
      e.pinned,
      e.is_hard_rule,
      e.origin,
      e.source_ref,
      e.raw_text,
      e.clean_text,
      e.updated_at,
      d.title AS doc_title,
      d.kind AS doc_kind,
      d.rel_path,
      d.scope_type,
      d.scope_id,
      d.project_id,
      COALESCE(s.recall_count, 0) AS recall_count,
      s.last_recalled_at,
      COALESCE(s.helpful_count, 0) AS helpful_count,
      COALESCE(s.irrelevant_count, 0) AS irrelevant_count,
      bm25(memory_entries_fts) AS raw_bm25
    FROM memory_entries_fts
    JOIN memory_entries e ON e.entry_key = memory_entries_fts.entry_key
    JOIN memory_docs d ON d.doc_id = e.doc_id
    LEFT JOIN memory_recall_stats s ON s.entry_key = e.entry_key
    WHERE ${whereClauses.join(' AND ')}
    ORDER BY bm25(memory_entries_fts) ASC
    LIMIT ?
  `).all(...sqlParams) as Array<Record<string, unknown>>;

  if (filtered.length === 0) return [];

  // Normalize BM25 (SQLite bm25 returns more-negative = better match)
  const rawScores = filtered.map((r) => Math.abs(Number(r.raw_bm25 ?? 0)));
  const maxBm25 = Math.max(...rawScores, 0.001);

  const scored: MemorySearchHit[] = filtered.map((row, idx) => {
    const docKind = row.doc_kind as MemoryDocKind;
    const pinned = Number(row.pinned ?? 0) === 1;
    const isHardRule = Number(row.is_hard_rule ?? 0) === 1;
    const entryDate = row.entry_date ? String(row.entry_date) : undefined;
    const updatedAt = Number(row.updated_at ?? now);
    const recallCount = Number(row.recall_count ?? 0);
    const lastRecalledAt = row.last_recalled_at ? Number(row.last_recalled_at) : undefined;
    const helpful = Number(row.helpful_count ?? 0);
    const irrelevant = Number(row.irrelevant_count ?? 0);

    const bm25Score = Math.min(1, rawScores[idx] / maxBm25);
    const tau = halfLifeDaysForKind(docKind);
    const ageDays = daysSinceEntry(entryDate, lastRecalledAt ?? updatedAt, now);
    const recencyScore = pinned ? 1.0 : Math.exp(-ageDays / tau);
    const frequencyScore = Math.min(1, Math.log(1 + recallCount) / Math.log(20));
    const totalFb = helpful + irrelevant;
    const feedbackScore = totalFb > 0 ? (helpful - irrelevant) / totalFb : 0;
    const pinBonus = pinned ? 0.12 : (isHardRule ? 0.08 : 0);

    const finalScore = Math.max(
      0,
      0.55 * bm25Score + 0.20 * recencyScore + 0.15 * frequencyScore + 0.10 * feedbackScore + pinBonus,
    );

    return {
      entryKey: String(row.entry_key),
      docId: String(row.doc_id),
      docTitle: String(row.doc_title),
      docKind,
      relPath: String(row.rel_path),
      scopeType: row.scope_type as MemoryScopeType,
      scopeId: String(row.scope_id ?? ''),
      ...(row.project_id ? { projectId: String(row.project_id) } : {}),
      sectionTitle: String(row.section_title),
      entryDate,
      pinned,
      isHardRule,
      origin: (row.origin as MemoryEntryOrigin) ?? 'explicit',
      sourceRef: row.source_ref ? String(row.source_ref) : undefined,
      cleanText: String(row.clean_text),
      rawText: String(row.raw_text),
      updatedAt,
      bm25Score: Number(bm25Score.toFixed(4)),
      recencyScore: Number(recencyScore.toFixed(4)),
      frequencyScore: Number(frequencyScore.toFixed(4)),
      feedbackScore: Number(feedbackScore.toFixed(4)),
      finalScore: Number(finalScore.toFixed(4)),
      recallCount,
      lastRecalledAt,
    };
  });

  scored.sort((a, b) => b.finalScore - a.finalScore);
  return scored.slice(0, limit);
}

export function recordRecallUsage(items: Array<{ entryKey: string; docId: string }>, now = Date.now()): void {
  if (!isXopcDatabaseOpen() || items.length === 0) return;
  runSqliteWriteTransaction((db) => {
    const stmt = db.prepare(`
      INSERT INTO memory_recall_stats (entry_key, doc_id, recall_count, last_recalled_at, helpful_count, irrelevant_count, updated_at)
      VALUES (?, ?, 1, ?, 0, 0, ?)
      ON CONFLICT(entry_key) DO UPDATE SET
        recall_count = recall_count + 1,
        last_recalled_at = excluded.last_recalled_at,
        updated_at = excluded.updated_at
    `);
    for (const item of items) {
      stmt.run(item.entryKey, item.docId, now, now);
    }
  });
}

export function recordEntryFeedback(
  entryKey: string,
  docId: string,
  feedback: 'helpful' | 'irrelevant',
  now = Date.now(),
): void {
  if (!isXopcDatabaseOpen()) return;
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      INSERT INTO memory_recall_stats (entry_key, doc_id, recall_count, last_recalled_at, helpful_count, irrelevant_count, updated_at)
      VALUES (?, ?, 0, NULL, ?, ?, ?)
      ON CONFLICT(entry_key) DO UPDATE SET
        helpful_count = helpful_count + excluded.helpful_count,
        irrelevant_count = irrelevant_count + excluded.irrelevant_count,
        updated_at = excluded.updated_at
    `).run(entryKey, docId, feedback === 'helpful' ? 1 : 0, feedback === 'irrelevant' ? 1 : 0, now);
  });
}

export function insertMemoryRevision(input: {
  revisionId: string;
  batchId: string;
  docId: string;
  relPath: string;
  docTitle: string;
  actor: MemoryRevisionActor;
  action: MemoryRevisionAction;
  summary: string;
  diffUnified: string;
  beforeContent?: string;
  afterContent?: string;
  createdAt?: number;
}): MemoryRevision {
  const createdAt = input.createdAt ?? Date.now();
  if (isXopcDatabaseOpen()) {
    getSqliteDatabase().prepare(`
      INSERT INTO memory_revisions (
        revision_id, batch_id, doc_id, rel_path, doc_title, actor, action,
        summary, diff_unified, before_content, after_content, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.revisionId,
      input.batchId,
      input.docId,
      input.relPath,
      input.docTitle,
      input.actor,
      input.action,
      input.summary,
      input.diffUnified,
      input.beforeContent ?? null,
      input.afterContent ?? null,
      createdAt,
    );
  }
  return { ...input, createdAt };
}

function mapRevisionRow(row: Record<string, unknown>): MemoryRevision {
  return {
    revisionId: String(row.revision_id),
    batchId: String(row.batch_id),
    docId: String(row.doc_id),
    relPath: String(row.rel_path),
    docTitle: String(row.doc_title),
    actor: row.actor as MemoryRevisionActor,
    action: row.action as MemoryRevisionAction,
    summary: String(row.summary),
    diffUnified: String(row.diff_unified),
    beforeContent: row.before_content != null ? String(row.before_content) : undefined,
    afterContent: row.after_content != null ? String(row.after_content) : undefined,
    createdAt: Number(row.created_at),
    revertedAt: row.reverted_at != null ? Number(row.reverted_at) : undefined,
  };
}

export function listMemoryRevisions(options?: {
  docId?: string;
  batchId?: string;
  limit?: number;
  beforeCreatedAt?: number;
}): MemoryRevision[] {
  if (!isXopcDatabaseOpen()) return [];
  const db = getSqliteDatabase();
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (options?.docId) {
    where.push('doc_id = ?');
    params.push(options.docId);
  }
  if (options?.batchId) {
    where.push('batch_id = ?');
    params.push(options.batchId);
  }
  if (options?.beforeCreatedAt) {
    where.push('created_at < ?');
    params.push(options.beforeCreatedAt);
  }
  const limit = Math.max(1, Math.min(options?.limit ?? 40, 200));
  const rows = db.prepare(`
    SELECT * FROM memory_revisions
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC, revision_id DESC
    LIMIT ?
  `).all(...params, limit) as Array<Record<string, unknown>>;
  return rows.map(mapRevisionRow);
}

export function getMemoryRevision(revisionId: string): MemoryRevision | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM memory_revisions WHERE revision_id = ?')
    .get(revisionId) as Record<string, unknown> | undefined;
  return row ? mapRevisionRow(row) : undefined;
}

export function markRevisionReverted(revisionId: string, now = Date.now()): void {
  if (!isXopcDatabaseOpen()) return;
  getSqliteDatabase()
    .prepare('UPDATE memory_revisions SET reverted_at = ? WHERE revision_id = ?')
    .run(now, revisionId);
}

export function countRecentRevisions(sinceMs: number): number {
  if (!isXopcDatabaseOpen()) return 0;
  const row = getSqliteDatabase()
    .prepare('SELECT COUNT(*) AS n FROM memory_revisions WHERE created_at >= ? AND actor != ?')
    .get(sinceMs, 'migration') as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

export function getMemoryStoreMeta(key: string): string | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase()
    .prepare('SELECT value FROM memory_store_meta WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function setMemoryStoreMeta(key: string, value: string, now = Date.now()): void {
  if (!isXopcDatabaseOpen()) return;
  getSqliteDatabase().prepare(`
    INSERT INTO memory_store_meta (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value, now);
}
