import type { Note, NoteIndexEntry, NoteProjectSummary, NotesListQuery } from '../../notes/types.js';
import { buildNoteIndexMeta, extractAttachmentFileNames, notePlainText } from '../../notes/note-index-meta.js';
import { buildGlobalSearchFtsQuery, buildTrigramSearchQuery, escapeFts5Query } from './fts.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
import { resourceScopePredicate } from './resource-scope.js';

type NoteRow = {
  note_id: string;
  title: string | null;
  kind: string;
  status: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
  pinned: number;
  tags_json: string;
  snippet: string | null;
  cover_attachment_id: string | null;
  voice_attachment_id: string | null;
  voice_duration_sec: number | null;
  attachment_names_json: string | null;
  group_id: string | null;
  last_opened_at: number | null;
  task_done: number | null;
  task_due_at: number | null;
  heading_count: number | null;
  task_count: number | null;
  unchecked_task_count: number | null;
  link_count: number | null;
  projects_json?: string;
  last_edit_trigger?: Note['lastEditTrigger'];
};

function parseTags(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function parseAttachmentNames(json: string | null): string[] | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === 'string') : undefined;
  } catch {
    return undefined;
  }
}

type NoteRecordingsProjection = {
  snippet?: string;
  searchText?: string;
  voiceAttachmentId?: string;
  voiceDurationSec?: number;
};

function summarizeRecordingRows(
  rows: Array<{
    audio_attachment_id: string | null;
    duration_ms: number | null;
    transcript_text: string | null;
  }>,
): NoteRecordingsProjection | undefined {
  if (!rows.length) return undefined;

  const transcripts = rows.map((r) => r.transcript_text?.trim() ?? '').filter(Boolean);
  const combinedTranscript = transcripts.join('\n').trim();
  const normalizedSnippet = combinedTranscript.replace(/\s+/g, ' ').trim();
  const snippet = normalizedSnippet
    ? normalizedSnippet.length > 100
      ? `${normalizedSnippet.slice(0, 100)}…`
      : normalizedSnippet
    : undefined;
  const searchText = combinedTranscript || undefined;
  const latestAudio = [...rows].reverse().find((r) => r.audio_attachment_id)?.audio_attachment_id ?? undefined;
  const totalDurationMs = rows.reduce(
    (sum, r) => sum + (r.duration_ms != null && Number.isFinite(r.duration_ms) && r.duration_ms > 0 ? r.duration_ms : 0),
    0,
  );
  const voiceDurationSec = totalDurationMs > 0 ? Math.max(1, Math.round(totalDurationMs / 1000)) : undefined;

  return { snippet, searchText, voiceAttachmentId: latestAudio, voiceDurationSec };
}

function readNoteRecordingsProjection(
  db: ReturnType<typeof getSqliteDatabase>,
  noteId: string,
): NoteRecordingsProjection | undefined {
  let rows: Array<{
    audio_attachment_id: string | null;
    duration_ms: number | null;
    transcript_text: string | null;
  }>;
  try {
    rows = db
      .prepare(
        `SELECT audio_attachment_id, duration_ms, transcript_text
         FROM note_recordings
         WHERE note_id = ?
         ORDER BY clip_index ASC`,
      )
      .all(noteId) as typeof rows;
  } catch {
    return undefined;
  }
  return summarizeRecordingRows(rows);
}

function readNoteRecordingsProjectionsBatch(
  db: ReturnType<typeof getSqliteDatabase>,
  noteIds: readonly string[],
): Map<string, NoteRecordingsProjection> {
  const result = new Map<string, NoteRecordingsProjection>();
  if (noteIds.length === 0) return result;
  const uniqueIds = [...new Set(noteIds)];
  const chunkSize = 400;
  try {
    for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
      const chunk = uniqueIds.slice(offset, offset + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT note_id, audio_attachment_id, duration_ms, transcript_text
           FROM note_recordings
           WHERE note_id IN (${placeholders})
           ORDER BY note_id ASC, clip_index ASC`,
        )
        .all(...chunk) as Array<{
          note_id: string;
          audio_attachment_id: string | null;
          duration_ms: number | null;
          transcript_text: string | null;
        }>;
      const grouped = new Map<string, typeof rows>();
      for (const row of rows) {
        const list = grouped.get(row.note_id);
        if (list) list.push(row);
        else grouped.set(row.note_id, [row]);
      }
      for (const [id, group] of grouped) {
        const summary = summarizeRecordingRows(group);
        if (summary) result.set(id, summary);
      }
    }
  } catch {
    // Graceful fallback if note_recordings table is absent in legacy fixtures.
  }
  return result;
}

function rowToIndexEntry(
  row: NoteRow,
  recordings?: NoteRecordingsProjection,
): NoteIndexEntry {
  return {
    id: row.note_id,
    title: row.title ?? undefined,
    kind: row.kind as NoteIndexEntry['kind'],
    status: row.status as NoteIndexEntry['status'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    pinned: row.pinned ? true : undefined,
    tags: parseTags(row.tags_json),
    snippet: row.snippet ?? recordings?.snippet ?? undefined,
    coverAttachmentId: row.cover_attachment_id ?? undefined,
    voiceAttachmentId: row.voice_attachment_id ?? recordings?.voiceAttachmentId ?? undefined,
    voiceDurationSec: row.voice_duration_sec ?? recordings?.voiceDurationSec ?? undefined,
    attachmentNames: parseAttachmentNames(row.attachment_names_json),
    groupId: row.group_id ?? undefined,
    lastOpenedAt: row.last_opened_at ?? undefined,
    taskDone: row.task_done != null ? Boolean(row.task_done) : undefined,
    taskDueAt: row.task_due_at ?? undefined,
    headingCount: row.heading_count ?? undefined,
    taskCount: row.task_count ?? undefined,
    uncheckedTaskCount: row.unchecked_task_count ?? undefined,
    linkCount: row.link_count ?? undefined,
    projects: row.projects_json ? JSON.parse(row.projects_json) : [],
    lastEditTrigger: row.last_edit_trigger ?? undefined,
  };
}

function noteSearchContent(note: Note, recordingsSearchText?: string): string {
  const plain = notePlainText(note);
  const attachmentText = note.attachments?.map((a) => a.transcript).filter(Boolean).join(' ') ?? '';
  const attachmentNames = extractAttachmentFileNames(note)?.join(' ') ?? '';
  return [note.title, plain, note.ai?.summary, attachmentText, attachmentNames, recordingsSearchText, ...(note.tags ?? [])]
    .filter(Boolean)
    .join('\n');
}

function rowMatchesPlainSearch(
  row: NoteRow,
  search: string,
  recordings?: NoteRecordingsProjection,
): boolean {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) {
    return true;
  }

  const chunks: string[] = [];
  if (row.title) chunks.push(row.title);
  if (row.snippet) chunks.push(row.snippet);
  if (row.tags_json) chunks.push(row.tags_json);
  if (row.attachment_names_json) chunks.push(row.attachment_names_json);

  try {
    chunks.push(noteSearchContent(JSON.parse(row.payload_json) as Note));
  } catch {
    // Keep search usable even if a row has malformed payload JSON.
  }

  if (recordings?.searchText) {
    chunks.push(recordings.searchText);
  }

  return chunks.join('\n').toLocaleLowerCase().includes(needle);
}

function noteToRow(
  note: Note,
  recordings?: NoteRecordingsProjection,
): Omit<NoteRow, 'payload_json'> & { payload_json: string } {
  const meta = buildNoteIndexMeta(note);
  const fallbackSummary = note.ai?.summary?.replace(/\s+/g, ' ').trim();
  const aiSnippet = fallbackSummary
    ? fallbackSummary.length > 100
      ? `${fallbackSummary.slice(0, 100)}…`
      : fallbackSummary
    : undefined;
  return {
    note_id: note.id,
    title: note.title ?? null,
    kind: note.kind,
    status: note.status,
    payload_json: JSON.stringify(note),
    created_at: note.createdAt,
    updated_at: note.updatedAt,
    pinned: note.pinned ? 1 : 0,
    tags_json: JSON.stringify(note.tags ?? []),
    snippet: meta.snippet ?? recordings?.snippet ?? aiSnippet ?? null,
    cover_attachment_id: meta.coverAttachmentId ?? null,
    voice_attachment_id: meta.voiceAttachmentId ?? recordings?.voiceAttachmentId ?? null,
    voice_duration_sec: meta.voiceDurationSec ?? recordings?.voiceDurationSec ?? null,
    attachment_names_json: meta.attachmentNames ? JSON.stringify(meta.attachmentNames) : null,
    group_id: note.groupId ?? null,
    last_opened_at: note.lastOpenedAt ?? null,
    task_done: note.taskMeta?.done != null ? (note.taskMeta.done ? 1 : 0) : null,
    task_due_at: note.taskMeta?.dueAt ?? null,
    heading_count: meta.headingCount ?? null,
    task_count: meta.taskCount ?? null,
    unchecked_task_count: meta.uncheckedTaskCount ?? null,
    link_count: meta.linkCount ?? null,
  };
}

function upsertNoteFts(
  db: ReturnType<typeof getSqliteDatabase>,
  note: Note,
  recordingsSearchText?: string,
): void {
  db.prepare(`DELETE FROM notes_fts WHERE note_id = ?`).run(note.id);
  const content = noteSearchContent(note, recordingsSearchText);
  const title = note.title?.trim() ?? '';
  db.prepare(
    `INSERT INTO global_search_docs(kind, entity_id, title, content, search_title, search_content)
     VALUES ('note', ?, ?, ?, xopc_memory_search_text(?), xopc_memory_search_text(?))
     ON CONFLICT(kind, entity_id) DO UPDATE SET
       title = excluded.title,
       content = excluded.content,
       search_title = excluded.search_title,
       search_content = excluded.search_content`,
  ).run(note.id, title, content, title, content);
  if (!content.trim()) {
    return;
  }
  db.prepare(`INSERT INTO notes_fts (content, note_id) VALUES (?, ?)`).run(content, note.id);
}

export function upsertNoteRecord(note: Note): void {
  runSqliteWriteTransaction((db) => {
    const recordings = readNoteRecordingsProjection(db, note.id);
    const row = noteToRow(note, recordings);
    db.prepare(
      `INSERT INTO notes (
        note_id, title, kind, status, payload_json, created_at, updated_at,
        pinned, tags_json, snippet, cover_attachment_id, voice_attachment_id,
        voice_duration_sec, attachment_names_json, group_id, last_opened_at,
        task_done, task_due_at, heading_count, task_count, unchecked_task_count, link_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(note_id) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        status = excluded.status,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at,
        pinned = excluded.pinned,
        tags_json = excluded.tags_json,
        snippet = excluded.snippet,
        cover_attachment_id = excluded.cover_attachment_id,
        voice_attachment_id = excluded.voice_attachment_id,
        voice_duration_sec = excluded.voice_duration_sec,
        attachment_names_json = excluded.attachment_names_json,
        group_id = excluded.group_id,
        last_opened_at = excluded.last_opened_at,
        task_done = excluded.task_done,
        task_due_at = excluded.task_due_at,
        heading_count = excluded.heading_count,
        task_count = excluded.task_count,
        unchecked_task_count = excluded.unchecked_task_count,
        link_count = excluded.link_count`,
    ).run(
      row.note_id,
      row.title,
      row.kind,
      row.status,
      row.payload_json,
      row.created_at,
      row.updated_at,
      row.pinned,
      row.tags_json,
      row.snippet,
      row.cover_attachment_id,
      row.voice_attachment_id,
      row.voice_duration_sec,
      row.attachment_names_json,
      row.group_id,
      row.last_opened_at,
      row.task_done,
      row.task_due_at,
      row.heading_count,
      row.task_count,
      row.unchecked_task_count,
      row.link_count,
    );
    upsertNoteFts(db, note, recordings?.searchText);
  });
}

/** Refresh derived note index metadata and FTS entries after recording transcript changes without bumping note revision. */
export function syncNoteRecordingsIndex(noteId: string): void {
  const existing = getNoteRecord(noteId);
  if (!existing) return;
  upsertNoteRecord(existing);
}

export function getNoteRecord(noteId: string): Note | null {
  const db = getSqliteDatabase();
  const row = db.prepare(`SELECT payload_json FROM notes WHERE note_id = ?`).get(noteId) as
    | { payload_json: string }
    | undefined;
  if (!row?.payload_json) {
    return null;
  }
  try {
    return JSON.parse(row.payload_json) as Note;
  } catch {
    return null;
  }
}

export function deleteNoteRecord(noteId: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const existing = db.prepare(`SELECT note_id FROM notes WHERE note_id = ?`).get(noteId);
    if (!existing) {
      return false;
    }
    db.prepare(`DELETE FROM notes_fts WHERE note_id = ?`).run(noteId);
    db.prepare(`DELETE FROM notes WHERE note_id = ?`).run(noteId);
    return true;
  });
}

export function listNoteRecords(
  query: NotesListQuery = {},
): { items: NoteIndexEntry[]; total: number; limit: number; offset: number; hasMore: boolean } {
  const db = getSqliteDatabase();
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (query.resourceRestriction) {
    const restriction = resourceScopePredicate('note', query.resourceRestriction);
    conditions.push(restriction.sql);
    params.push(...restriction.params);
  }

  if (query.status) {
    conditions.push(`status = ?`);
    params.push(query.status);
  } else {
    conditions.push(`status NOT IN (?, ?)`);
    params.push('trashed', 'archived');
  }
  if (query.kind) {
    if (query.kind === 'voice') {
      conditions.push(`(kind = ? OR voice_attachment_id IS NOT NULL)`);
      params.push('voice');
    } else {
      conditions.push(`kind = ?`);
      params.push(query.kind);
    }
  }
  if (query.pinned !== undefined) {
    conditions.push(`pinned = ?`);
    params.push(query.pinned ? 1 : 0);
  }
  if (query.groupId !== undefined) {
    if (query.groupId === 'ungrouped') {
      conditions.push(`(group_id IS NULL OR group_id = '')`);
    } else {
      conditions.push(`group_id = ?`);
      params.push(query.groupId);
    }
  }
  if (query.pendingTasksOnly) {
    conditions.push(`kind = 'task' AND (task_done IS NULL OR task_done = 0)`);
  }
  if (query.projectId) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM object_links
        WHERE relation = 'belongs_to'
          AND from_kind = 'note' AND from_id = notes.note_id
          AND to_kind = 'project' AND to_id = ?
      )`,
    );
    params.push(query.projectId);
  }
  if (query.unassigned) {
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM object_links l JOIN projects p ON p.project_id = l.to_id
      WHERE l.relation = 'belongs_to' AND l.from_kind = 'note'
        AND l.from_id = notes.note_id AND l.to_kind = 'project'
    )`);
  }
  if (query.agentEdited) {
    conditions.push(`json_extract(payload_json, '$.lastEditTrigger') = 'ai_edit'`);
  }

  const trimmedSearch = query.search?.trim() ?? '';
  const canPreFilterWithFts = Boolean(
    trimmedSearch && (/\p{Script=Han}/u.test(trimmedSearch) || Array.from(trimmedSearch).length >= 3),
  );
  const searchFtsQuery = canPreFilterWithFts ? buildGlobalSearchFtsQuery(trimmedSearch, 'and') : '';
  const searchTrigramQuery = canPreFilterWithFts ? buildTrigramSearchQuery(trimmedSearch) : '';
  if (canPreFilterWithFts && (searchFtsQuery || searchTrigramQuery)) {
    const matchClauses: string[] = [];
    if (searchFtsQuery) {
      matchClauses.push(
        `notes.note_id IN (SELECT d.entity_id FROM global_search_fts JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid WHERE global_search_fts MATCH ? AND d.kind = 'note')`,
      );
      params.push(searchFtsQuery);
    }
    if (searchTrigramQuery) {
      matchClauses.push(
        `notes.note_id IN (SELECT d.entity_id FROM global_search_trigram JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid WHERE global_search_trigram MATCH ? AND d.kind = 'note')`,
      );
      params.push(searchTrigramQuery);
    }
    conditions.push(`(${matchClauses.join(' OR ')})`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const select = `SELECT note_id, title, kind, status, payload_json, created_at, updated_at,
              pinned, tags_json, snippet, cover_attachment_id, voice_attachment_id,
              voice_duration_sec, attachment_names_json, group_id, last_opened_at,
              task_done, task_due_at, heading_count, task_count, unchecked_task_count, link_count,
              json_extract(payload_json, '$.lastEditTrigger') AS last_edit_trigger,
              (SELECT json_group_array(json_object('id', project_id, 'name', name)) FROM (
                SELECT DISTINCT p.project_id, p.name FROM object_links l
                JOIN projects p ON p.project_id = l.to_id
                WHERE l.from_kind = 'note' AND l.from_id = notes.note_id
                  AND l.to_kind = 'project' AND l.relation = 'belongs_to'
                ORDER BY p.name, p.project_id
              )) AS projects_json
       FROM notes ${where}`;
  const offset = query.offset || 0;
  const limit = Math.min(query.limit || 50, 200);

  if (!query.tag && !query.search?.trim()) {
    const sortColumn = query.sortBy === 'updatedAt' ? 'updated_at'
      : query.sortBy === 'lastOpenedAt' ? 'last_opened_at' : 'created_at';
    const sortExpression = sortColumn === 'last_opened_at' ? 'COALESCE(last_opened_at, 0)' : sortColumn;
    const sortDirection = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const pinnedOrder = query.pinned === undefined ? 'pinned DESC, ' : '';
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM notes ${where}`).get(...params) as { total: number }).total;
    const rows = db.prepare(`${select} ORDER BY ${pinnedOrder}${sortExpression} ${sortDirection}, note_id LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as NoteRow[];
    const missingProjectionIds = rows
      .filter((row) => !row.snippet || row.voice_duration_sec == null || !row.voice_attachment_id)
      .map((row) => row.note_id);
    const projections = readNoteRecordingsProjectionsBatch(db, missingProjectionIds);
    const items = rows.map((row) => rowToIndexEntry(row, projections.get(row.note_id)));
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  const rows = db.prepare(select).all(...params) as NoteRow[];
  const projections = readNoteRecordingsProjectionsBatch(
    db,
    query.search?.trim()
      ? rows.map((row) => row.note_id)
      : rows
          .filter((row) => !row.snippet || row.voice_duration_sec == null || !row.voice_attachment_id)
          .map((row) => row.note_id),
  );

  let entries = rows.map((row) => rowToIndexEntry(row, projections.get(row.note_id)));

  if (query.tag) {
    entries = entries.filter((entry) => entry.tags?.includes(query.tag!));
  }

  if (trimmedSearch && (!canPreFilterWithFts || (!searchFtsQuery && !searchTrigramQuery))) {
    const ftsQuery = escapeFts5Query(trimmedSearch);
    const ftsIds = new Set<string>();
    if (ftsQuery) {
      const ftsRows = db
        .prepare(
          `SELECT note_id FROM notes_fts WHERE notes_fts MATCH ? ORDER BY rank`,
        )
        .all(ftsQuery) as Array<{ note_id: string }>;
      for (const row of ftsRows) {
        ftsIds.add(row.note_id);
      }
    }
    const plainIds = new Set(
      rows
        .filter((row) => rowMatchesPlainSearch(row, trimmedSearch, projections.get(row.note_id)))
        .map((row) => row.note_id),
    );
    entries = entries.filter((entry) => ftsIds.has(entry.id) || plainIds.has(entry.id));
  }

  const sortField = query.sortBy || 'createdAt';
  const sortDir = query.sortOrder === 'asc' ? 1 : -1;
  entries = [...entries].sort((a, b) => {
    if (query.pinned === undefined && Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    const aVal = (a[sortField] as number | undefined) ?? 0;
    const bVal = (b[sortField] as number | undefined) ?? 0;
    return (aVal - bVal) * sortDir;
  });

  const total = entries.length;
  const items = entries.slice(offset, offset + limit);
  const hasMore = offset + items.length < total;

  return { items, total, limit, offset, hasMore };
}

export function listNoteProjectSummaries(): NoteProjectSummary[] {
  const rows = getSqliteDatabase().prepare(`
    SELECT p.project_id, p.name, p.description,
      COUNT(DISTINCT n.note_id) AS note_count, MAX(n.updated_at) AS note_updated_at
    FROM projects p
    LEFT JOIN object_links l ON l.to_kind = 'project' AND l.to_id = p.project_id
      AND l.from_kind = 'note' AND l.relation = 'belongs_to'
    LEFT JOIN notes n ON n.note_id = l.from_id AND n.status NOT IN ('trashed', 'archived')
    GROUP BY p.project_id
    ORDER BY (p.pinned_at IS NOT NULL) DESC, MAX(n.updated_at) DESC, p.updated_at DESC, p.project_id
  `).all() as Array<{
    project_id: string; name: string; description: string | null;
    note_count: number; note_updated_at: number | null;
  }>;
  return rows.map((row) => ({
    id: row.project_id, name: row.name, description: row.description ?? undefined,
    noteCount: row.note_count, updatedAt: row.note_updated_at ?? undefined,
  }));
}

export interface NoteTagSummary {
  tag: string;
  noteCount: number;
  updatedAt: number;
}

export function listNoteTagSummaries(): NoteTagSummary[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT tags_json, updated_at FROM notes
       WHERE status NOT IN ('trashed', 'archived')
         AND tags_json IS NOT NULL AND tags_json != '[]'`,
    )
    .all() as Array<{ tags_json: string; updated_at: number }>;

  const stats = new Map<string, { noteCount: number; updatedAt: number }>();
  for (const row of rows) {
    const tags = parseTags(row.tags_json) ?? [];
    for (const raw of tags) {
      const tag = raw.trim();
      if (!tag) continue;
      const existing = stats.get(tag);
      if (existing) {
        existing.noteCount += 1;
        if (row.updated_at > existing.updatedAt) existing.updatedAt = row.updated_at;
      } else {
        stats.set(tag, { noteCount: 1, updatedAt: row.updated_at });
      }
    }
  }

  return Array.from(stats.entries())
    .map(([tag, value]) => ({ tag, noteCount: value.noteCount, updatedAt: value.updatedAt }))
    .sort((a, b) => b.noteCount - a.noteCount || b.updatedAt - a.updatedAt || a.tag.localeCompare(b.tag));
}

export interface NoteBacklinkSummary {
  id: string;
  title?: string;
  kind: Note['kind'];
  updatedAt: number;
  snippet?: string;
}

export function listNoteBacklinks(noteId: string): NoteBacklinkSummary[] {
  const db = getSqliteDatabase();
  const target = getNoteRecord(noteId);
  if (!target) return [];
  const targetTitle = target.title?.trim();

  const rows = db
    .prepare(
      `SELECT note_id, title, kind, updated_at, snippet, payload_json
       FROM notes
       WHERE note_id != ? AND status != 'trashed'
       ORDER BY updated_at DESC`,
    )
    .all(noteId) as Array<{
    note_id: string;
    title: string | null;
    kind: Note['kind'];
    updated_at: number;
    snippet: string | null;
    payload_json: string;
  }>;

  const encodedId = encodeURIComponent(noteId);
  const directUriNeedle = `xopc://open?kind=note&id=${noteId}`;
  const encodedUriNeedle = `xopc://open?kind=note&id=${encodedId}`;
  const wikiIdNeedle = `[[${noteId}]]`;
  const wikiTitleNeedle = targetTitle && targetTitle.length >= 2 ? `[[${targetTitle}]]` : null;

  const items: NoteBacklinkSummary[] = [];
  for (const row of rows) {
    let markdown = '';
    try {
      markdown = (JSON.parse(row.payload_json) as Note).markdown ?? '';
    } catch {
      continue;
    }
    if (!markdown) continue;
    const matched =
      markdown.includes(directUriNeedle)
      || markdown.includes(encodedUriNeedle)
      || markdown.includes(wikiIdNeedle)
      || (wikiTitleNeedle !== null && markdown.includes(wikiTitleNeedle));
    if (!matched) continue;

    items.push({
      id: row.note_id,
      title: row.title ?? undefined,
      kind: row.kind,
      updatedAt: row.updated_at,
      snippet: row.snippet ?? undefined,
    });
    if (items.length >= 30) break;
  }

  return items;
}
