import {
  UiSurfaceActionBindingsMapSchema,
  UiSurfaceCloseReasonSchema,
  UiSurfaceSubmissionReceiptSchema,
  type UiSurfaceActionBindingsMap,
  type UiSurfaceCloseReason,
  type UiSurfaceDisplayMode,
  type UiSurfaceKind,
  type UiSurfaceStatus,
  type UiSurfaceSubmissionPolicy,
  type UiSurfaceSubmissionReceipt,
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
  closeReason: UiSurfaceCloseReason | null;
  spec: unknown;
  dataPatches: unknown[];
  uiMeta: Record<string, unknown> | null;
  actionBindings: UiSurfaceActionBindingsMap;
  fallbackMarkdown: string;
  lastSubmission: UiSurfaceSubmissionReceipt | null;
  revision: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PersistedUiSurfaceActionExecution {
  actionId: string;
  surfaceId: string;
  conversationId: string;
  actionName: string;
  sourceComponentId: string;
  submissionPolicy: UiSurfaceSubmissionPolicy;
  context: Record<string, unknown>;
  response: unknown;
  createdAtMs: number;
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
  close_reason: UiSurfaceCloseReason | null;
  last_submission_json: string | null;
  revision: number;
  created_at_ms: number;
  updated_at_ms: number;
};

type ActionExecutionRow = {
  action_id: string;
  surface_id: string;
  conversation_id: string;
  action_name: string;
  source_component_id: string;
  submission_policy: UiSurfaceSubmissionPolicy;
  context_json: string;
  response_json: string;
  created_at_ms: number;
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
  const parsedReceipt = row.last_submission_json
    ? UiSurfaceSubmissionReceiptSchema.safeParse(parseJsonSafe<unknown>(row.last_submission_json, null))
    : null;
  const parsedCloseReason = row.close_reason
    ? UiSurfaceCloseReasonSchema.safeParse(row.close_reason)
    : null;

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
    closeReason: parsedCloseReason?.success ? parsedCloseReason.data : null,
    spec: parseJsonSafe<unknown>(row.spec_json, null),
    dataPatches: Array.isArray(parsedPatches) ? parsedPatches : [],
    uiMeta: parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)
      ? (parsedMeta as Record<string, unknown>)
      : null,
    actionBindings: parsedBindings.success ? parsedBindings.data : {},
    fallbackMarkdown: row.fallback_markdown,
    lastSubmission: parsedReceipt?.success ? parsedReceipt.data : null,
    revision: row.revision,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function fromActionRow(row: ActionExecutionRow): PersistedUiSurfaceActionExecution {
  const parsedContext = parseJsonSafe<unknown>(row.context_json, {});
  return {
    actionId: row.action_id,
    surfaceId: row.surface_id,
    conversationId: row.conversation_id,
    actionName: row.action_name,
    sourceComponentId: row.source_component_id,
    submissionPolicy: row.submission_policy,
    context: parsedContext && typeof parsedContext === 'object' && !Array.isArray(parsedContext)
      ? (parsedContext as Record<string, unknown>)
      : {},
    response: parseJsonSafe<unknown>(row.response_json, null),
    createdAtMs: row.created_at_ms,
  };
}

const SELECT_COLUMNS = `
  surface_id, conversation_id, transcript_id, message_id, kind, protocol_version,
  catalog_or_server, title, preferred_display_mode, status, spec_json,
  data_patches_json, ui_meta_json, action_bindings_json, fallback_markdown,
  close_reason, last_submission_json, revision, created_at_ms, updated_at_ms
`;

const SELECT_ACTION_COLUMNS = `
  action_id, surface_id, conversation_id, action_name, source_component_id,
  submission_policy, context_json, response_json, created_at_ms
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
  requireStatus?: UiSurfaceStatus;
  uiMeta?: Record<string, unknown> | null;
  lastSubmission?: UiSurfaceSubmissionReceipt | null;
  now?: number;
}): PersistedUiSurface | undefined {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(input.surfaceId) as SurfaceRow | undefined;
    if (!row) return undefined;
    if (input.requireStatus && row.status !== input.requireStatus) return undefined;

    const current = fromRow(row);
    const nextPatches = [...current.dataPatches, ...input.patches].slice(-MAX_STORED_PATCHES);
    const nextStatus = input.status ?? current.status;
    const nextCloseReason =
      nextStatus === 'closed'
        ? (current.closeReason ?? 'agent_closed')
        : null;
    const nextMeta = input.uiMeta !== undefined ? input.uiMeta : current.uiMeta;
    const nextLastSubmission = input.lastSubmission !== undefined
      ? (input.lastSubmission ? UiSurfaceSubmissionReceiptSchema.parse(input.lastSubmission) : null)
      : current.lastSubmission;

    const whereClause = input.requireStatus ? 'WHERE surface_id = ? AND status = ?' : 'WHERE surface_id = ?';
    const params = [
      JSON.stringify(nextPatches),
      nextStatus,
      nextCloseReason,
      nextMeta ? JSON.stringify(nextMeta) : null,
      nextLastSubmission ? JSON.stringify(nextLastSubmission) : null,
      now,
      input.surfaceId,
      ...(input.requireStatus ? [input.requireStatus] : []),
    ];

    const result = db.prepare(
      `UPDATE conversation_ui_surfaces
       SET data_patches_json = ?,
           status = ?,
           close_reason = ?,
           ui_meta_json = ?,
           last_submission_json = ?,
           revision = revision + 1,
           updated_at_ms = ?
       ${whereClause}`,
    ).run(...params);

    if (Number(result.changes) === 0) return undefined;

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
  closeReason?: UiSurfaceCloseReason | null;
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
    const nextStatus = input.status ?? current.status;
    const nextCloseReason = input.closeReason !== undefined
      ? input.closeReason
      : nextStatus === 'closed'
        ? (current.closeReason ?? 'agent_closed')
        : null;

    db.prepare(
      `UPDATE conversation_ui_surfaces
       SET title = ?,
           status = ?,
           close_reason = ?,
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
      nextStatus,
      nextCloseReason,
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

export function getUiSurfaceActionExecution(
  surfaceId: string,
  actionId: string,
): PersistedUiSurfaceActionExecution | undefined {
  const row = getSqliteDatabase()
    .prepare(
      `SELECT ${SELECT_ACTION_COLUMNS}
       FROM conversation_ui_surface_actions
       WHERE surface_id = ? AND action_id = ?`,
    )
    .get(surfaceId, actionId) as ActionExecutionRow | undefined;
  return row ? fromActionRow(row) : undefined;
}

export function hasCompletedUiSurfaceComponentAction(
  surfaceId: string,
  actionName: string,
  sourceComponentId: string,
): boolean {
  const row = getSqliteDatabase()
    .prepare(
      `SELECT 1 AS found
       FROM conversation_ui_surface_actions
       WHERE surface_id = ? AND action_name = ? AND source_component_id = ?
       LIMIT 1`,
    )
    .get(surfaceId, actionName, sourceComponentId) as { found: number } | undefined;
  return Boolean(row);
}

export function listCompletedUiSurfaceComponentIds(surfaceId: string): string[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT DISTINCT source_component_id
       FROM conversation_ui_surface_actions
       WHERE surface_id = ? AND submission_policy IN ('once_per_surface', 'once_per_action')
       ORDER BY created_at_ms ASC
       LIMIT 128`,
    )
    .all(surfaceId) as Array<{ source_component_id: string }>;
  return rows.map((row) => row.source_component_id);
}

export function recordUiSurfaceActionExecution(input: {
  actionId: string;
  surfaceId: string;
  conversationId: string;
  actionName: string;
  sourceComponentId: string;
  submissionPolicy: UiSurfaceSubmissionPolicy;
  context: Record<string, unknown>;
  response: unknown;
  now?: number;
}): boolean {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction((db) => {
    const result = db
      .prepare(
        `INSERT OR IGNORE INTO conversation_ui_surface_actions (
          action_id, surface_id, conversation_id, action_name, source_component_id,
          submission_policy, context_json, response_json, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.actionId,
        input.surfaceId,
        input.conversationId,
        input.actionName,
        input.sourceComponentId,
        input.submissionPolicy,
        JSON.stringify(input.context ?? {}),
        JSON.stringify(input.response),
        now,
      );
    return Number(result.changes) > 0;
  });
}

export function updateUiSurfaceActionExecutionResponse(input: {
  surfaceId: string;
  actionId: string;
  response: unknown;
  lastSubmission?: UiSurfaceSubmissionReceipt | null;
}): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(
      `UPDATE conversation_ui_surface_actions
       SET response_json = ?
       WHERE surface_id = ? AND action_id = ?`,
    ).run(JSON.stringify(input.response), input.surfaceId, input.actionId);
    if (input.lastSubmission !== undefined) {
      const normalized = input.lastSubmission
        ? UiSurfaceSubmissionReceiptSchema.parse(input.lastSubmission)
        : null;
      db.prepare(
        `UPDATE conversation_ui_surfaces
         SET last_submission_json = ?
         WHERE surface_id = ?`,
      ).run(normalized ? JSON.stringify(normalized) : null, input.surfaceId);
    }
  });
}

/**
 * Marks a specific active surface owned by the given conversation as `closed` with
 * `close_reason = 'superseded'` (e.g. when the Agent emits a replacement card).
 */
export function supersedeUiSurface(
  surfaceId: string,
  conversationId: string,
  now = Date.now(),
): PersistedUiSurface | undefined {
  return runSqliteWriteTransaction((db) => {
    const result = db
      .prepare(
        `UPDATE conversation_ui_surfaces
         SET status = 'closed',
             close_reason = 'superseded',
             revision = revision + 1,
             updated_at_ms = ?
         WHERE surface_id = ? AND conversation_id = ? AND status = 'active'`,
      )
      .run(now, surfaceId, conversationId);
    if (Number(result.changes) === 0) return undefined;
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`)
      .get(surfaceId) as SurfaceRow | undefined;
    return row ? fromRow(row) : undefined;
  });
}

/**
 * Marks active `a2ui_surface` records in the given transcript that explicitly opt into
 * `supersedeOnUserMessage: true` as `closed` with `close_reason = 'superseded'`.
 * Ordinary multi-field forms and option comparison cards remain active so users can ask
 * clarifying follow-up questions before returning to submit.
 */
export function supersedeOptInAgentTurnSurfacesForTranscript(
  conversationId: string,
  transcriptId: string,
  now = Date.now(),
): PersistedUiSurface[] {
  return runSqliteWriteTransaction((db) => {
    const rows = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM conversation_ui_surfaces
         WHERE conversation_id = ? AND transcript_id = ? AND kind = 'a2ui_surface' AND status = 'active'`,
      )
      .all(conversationId, transcriptId) as SurfaceRow[];

    const superseded: PersistedUiSurface[] = [];
    const updateStmt = db.prepare(
      `UPDATE conversation_ui_surfaces
       SET status = 'closed',
           close_reason = 'superseded',
           revision = revision + 1,
           updated_at_ms = ?
       WHERE surface_id = ? AND status = 'active'`,
    );
    const selectOneStmt = db.prepare(
      `SELECT ${SELECT_COLUMNS} FROM conversation_ui_surfaces WHERE surface_id = ?`,
    );

    for (const row of rows) {
      const parsed = fromRow(row);
      const shouldSupersede = Object.values(parsed.actionBindings).some(
        (binding) => binding.kind === 'agent_turn' && binding.supersedeOnUserMessage === true,
      );
      if (!shouldSupersede) continue;

      const result = updateStmt.run(now, parsed.surfaceId);
      if (Number(result.changes) > 0) {
        const updated = selectOneStmt.get(parsed.surfaceId) as SurfaceRow | undefined;
        if (updated) superseded.push(fromRow(updated));
      }
    }

    return superseded;
  });
}
