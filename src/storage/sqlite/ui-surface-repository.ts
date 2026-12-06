import {
  UiSurfaceActionBindingsMapSchema,
  type UiSurfaceActionBindingsMap,
  type UiSurfaceDisplayMode,
  type UiSurfaceKind,
  type UiSurfaceStatus,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export interface PersistedUiSurface {
  surfaceId: string;
  conversationId: string;
  transcriptId: string;
  messageId: string | null;
  kind: UiSurfaceKind;
  protocolVersion: string;
  catalogOrServer: string;
  title: string;
  preferredDisplayMode: UiSurfaceDisplayMode;
  status: UiSurfaceStatus;
  spec: unknown;
  dataPatches: unknown[];
  uiMeta: Record<string, unknown> | null;
  actionBindings: UiSurfaceActionBindingsMap;
  fallbackMarkdown: string;
  revision: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreateUiSurfaceInput {
  surfaceId: string;
  conversationId: string;
  transcriptId: string;
  messageId?: string | null;
  kind: UiSurfaceKind;
  protocolVersion: string;
  catalogOrServer: string;
  title: string;
  preferredDisplayMode?: UiSurfaceDisplayMode;
  status?: UiSurfaceStatus;
  spec: unknown;
  dataPatches?: unknown[];
  uiMeta?: Record<string, unknown> | null;
  actionBindings?: UiSurfaceActionBindingsMap;
  fallbackMarkdown: string;
  now?: number;
}

type SurfaceRow = {
  surface_id: string;
  conversation_id: string;
  transcript_id: string;
  message_id: string | null;
  kind: UiSurfaceKind;
  protocol_version: string;
  catalog_or_server: string;
  title: string;
  preferred_display_mode: UiSurfaceDisplayMode;
  status: UiSurfaceStatus;
  spec_json: string;
  data_patches_json: string;
  ui_meta_json: string | null;
  action_bindings_json: string;
  fallback_markdown: string;
  revision: number;
  created_at_ms: number;
  updated_at_ms: number;
};

const MAX_STORED_PATCHES = 500;

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function fromRow(row: SurfaceRow): PersistedUiSurface {
  const parsedPatches = parseJsonSafe<unknown>(row.data_patches_json, []);
  const parsedMeta = parseJsonSafe<unknown>(row.ui_meta_json, null);
  const parsedBindings = UiSurfaceActionBindingsMapSchema.safeParse(
    parseJsonSafe<unknown>(row.action_bindings_json, {}),
  );

  return {
    surfaceId: row.surface_id,
    conversationId: row.conversation_id,
    transcriptId: row.transcript_id,
    messageId: row.message_id,
    kind: row.kind,
    protocolVersion: row.protocol_version,
    catalogOrServer: row.catalog_or_server,
    title: row.title,
    preferredDisplayMode: row.preferred_display_mode,
    status: row.status,
    spec: parseJsonSafe<unknown>(row.spec_json, null),
    dataPatches: Array.isArray(parsedPatches) ? parsedPatches : [],
    uiMeta: parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)
      ? (parsedMeta as Record<string, unknown>)
      : null,
    actionBindings: parsedBindings.success ? parsedBindings.data : {},
    fallbackMarkdown: row.fallback_markdown,
    revision: row.revision,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

const SELECT_COLUMNS = `
  surface_id, conversation_id, transcript_id, message_id, kind, protocol_version,
  catalog_or_server, title, preferred_display_mode, status, spec_json,
  data_patches_json, ui_meta_json, action_bindings_json, fallback_markdown,
  revision, created_at_ms, updated_at_ms
`;

export function createUiSurface(input: CreateUiSurfaceInput): PersistedUiSurface {
  const now = input.now ?? Date.now();
  const bindings = UiSurfaceActionBindingsMapSchema.parse(input.actionBindings ?? {});
  const patches = (input.dataPatches ?? []).slice(-MAX_STORED_PATCHES);

  runSqliteWriteTransaction((db) => {
    db.prepare(
      `INSERT INTO conversation_ui_surfaces (
        surface_id, conversation_id, transcript_id, message_id, kind, protocol_version,
        catalog_or_server, title, preferred_display_mode, status, spec_json,
        data_patches_json, ui_meta_json, action_bindings_json, fallback_markdown,
        revision, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      input.surfaceId,
      input.conversationId,
      input.transcriptId,
      input.messageId ?? null,
      input.kind,
      input.protocolVersion,
      input.catalogOrServer,
      input.title,
      input.preferredDisplayMode ?? 'inline',
      input.status ?? 'active',
      JSON.stringify(input.spec),
      JSON.stringify(patches),
      input.uiMeta ? JSON.stringify(input.uiMeta) : null,
      JSON.stringify(bindings),
      input.fallbackMarkdown,
      now,
      now,
    );
  });

  return getUiSurface(input.surfaceId)!;
}

export function getUiSurface(surfaceId: string): PersistedUiSurface | undefined {
  const row = getSqliteDatabase()
    .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
    .get(surfaceId) as SurfaceRow | undefined;
  return row ? fromRow(row) : undefined;
}

export function listUiSurfacesForTranscript(
  conversationId: string,
  transcriptId: string,
): PersistedUiSurface[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM conversation_ui_surfaces
       WHERE conversation_id = ? AND transcript_id = ?
       ORDER BY created_at_ms ASC`,
    )
    .all(conversationId, transcriptId) as SurfaceRow[];
  return rows.map(fromRow);
}

export function listUiSurfacesForConversation(
  conversationId: string,
  limit = 100,
): PersistedUiSurface[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM conversation_ui_surfaces
       WHERE conversation_id = ?
       ORDER BY updated_at_ms DESC
       LIMIT ?`,
    )
    .all(conversationId, Math.max(1, Math.min(limit, 500))) as SurfaceRow[];
  return rows.map(fromRow);
}

export function appendUiSurfaceDataPatches(input: {
  surfaceId: string;
  patches: unknown[];
  status?: UiSurfaceStatus;
  uiMeta?: Record<string, unknown> | null;
  now?: number;
}): PersistedUiSurface | undefined {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow | undefined;
    if (!row) return undefined;

    const current = fromRow(row);
    const nextPatches = [...current.dataPatches, ...input.patches].slice(-MAX_STORED_PATCHES);
    const nextStatus = input.status ?? current.status;
    const nextMeta = input.uiMeta !== undefined ? input.uiMeta : current.uiMeta;

    db.prepare(
      `UPDATE conversation_ui_surfaces
       SET data_patches_json = ?,
           status = ?,
           ui_meta_json = ?,
           revision = revision + 1,
           updated_at_ms = ?
       WHERE surface_id = ?`,
    ).run(
      JSON.stringify(nextPatches),
      nextStatus,
      nextMeta ? JSON.stringify(nextMeta) : null,
      now,
      input.surfaceId,
    );

    const updated = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow;
    return fromRow(updated);
  });
}

export function updateUiSurfaceState(input: {
  surfaceId: string;
  title?: string;
  status?: UiSurfaceStatus;
  preferredDisplayMode?: UiSurfaceDisplayMode;
  spec?: unknown;
  actionBindings?: UiSurfaceActionBindingsMap;
  fallbackMarkdown?: string;
  uiMeta?: Record<string, unknown> | null;
  now?: number;
}): PersistedUiSurface | undefined {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow | undefined;
    if (!row) return undefined;

    const current = fromRow(row);
    const nextBindings = input.actionBindings !== undefined
      ? UiSurfaceActionBindingsMapSchema.parse(input.actionBindings)
      : current.actionBindings;
    const nextMeta = input.uiMeta !== undefined ? input.uiMeta : current.uiMeta;

    db.prepare(
      `UPDATE conversation_ui_surfaces
       SET title = ?,
           status = ?,
           preferred_display_mode = ?,
           spec_json = ?,
           action_bindings_json = ?,
           fallback_markdown = ?,
           ui_meta_json = ?,
           revision = revision + 1,
           updated_at_ms = ?
       WHERE surface_id = ?`,
    ).run(
      input.title ?? current.title,
      input.status ?? current.status,
      input.preferredDisplayMode ?? current.preferredDisplayMode,
      JSON.stringify(input.spec !== undefined ? input.spec : current.spec),
      JSON.stringify(nextBindings),
      input.fallbackMarkdown ?? current.fallbackMarkdown,
      nextMeta ? JSON.stringify(nextMeta) : null,
      now,
      input.surfaceId,
    );

    const updated = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow;
    return fromRow(updated);
  });
}

export function transitionUiSurfaceStatus(input: {
  surfaceId: string;
  fromStatus: UiSurfaceStatus;
  toStatus: UiSurfaceStatus;
  now?: number;
}): PersistedUiSurface | undefined {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const result = db
      .prepare(
        `UPDATE conversation_ui_surfaces
         SET status = ?,
             revision = revision + 1,
             updated_at_ms = ?
         WHERE surface_id = ? AND status = ?`,
      )
      .run(input.toStatus, now, input.surfaceId, input.fromStatus);
    if (Number(result.changes) === 0) return undefined;
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow | undefined;
    return row ? fromRow(row) : undefined;
  });
}

export function deleteUiSurface(surfaceId: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const result = db.prepare(`DELETE FROM conversation_ui_surfaces WHERE surface_id = ?`).run(surfaceId);
    return Number(result.changes) > 0;
  });
}
