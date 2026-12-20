import { randomUUID } from 'node:crypto';
import {
  secretRequestPageUrl,
  type SecretRequestDelivery,
  type SecretRequestField,
  type SecretRequestStatus,
  type SecretRequestView,
} from '@xopcai/gateway-contract';

import { SECRET_REF_TTL_MS } from '../../secrets/secret-ref.js';
import { isXopcDatabaseOpen } from './connection.js';
import { readCurrentTranscriptId } from './session-instance-repository.js';
import {
  bumpSessionInputRevision,
  getSessionInputById,
  getSessionInputState,
  insertSessionInput,
  type SessionInput,
} from './session-input-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

type SecretRequestRow = {
  id: string;
  principal_id: string;
  conversation_id: string;
  transcript_id: string;
  origin_run_id: string;
  origin_tool_call_id: string;
  status: SecretRequestStatus;
  label: string;
  reason: string;
  url: string | null;
  placeholder: string | null;
  delivery: SecretRequestDelivery;
  fields_json: string | null;
  supports_reference: number;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
};

export type SecretRequestRecord = {
  view: SecretRequestView;
  principalId: string;
  transcriptId: string;
};

export type CreateSecretRequestInput = {
  conversationId: string;
  runId: string;
  toolCallId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: SecretRequestDelivery;
  fields?: SecretRequestField[];
  supportsReference: boolean;
  principalId?: string;
  expiresAt?: number;
  now?: number;
};

export type ResolveSecretRequestInput = {
  requestId: string;
  status: 'saved' | 'declined';
  deliveryResult?: {
    ref?: string;
    refs?: Record<string, string>;
    file?: string;
    files?: Record<string, string>;
  };
  now?: number;
};

export type ResolveSecretRequestResult =
  | { ok: true; request: SecretRequestView; resumeInputId: string }
  | { ok: false; reason: 'not_found' | 'already_answered' | 'agent_stopped' };

function rowToRecord(row: SecretRequestRow): SecretRequestRecord {
  const fields = row.fields_json ? (JSON.parse(row.fields_json) as SecretRequestField[]) : undefined;
  const safeUrl = row.url ? secretRequestPageUrl(row.url)?.toString() : undefined;
  const view: SecretRequestView = {
    requestId: row.id,
    conversationId: row.conversation_id,
    runId: row.origin_run_id,
    toolCallId: row.origin_tool_call_id,
    label: row.label,
    reason: row.reason,
    ...(safeUrl ? { url: safeUrl } : {}),
    ...(row.placeholder ? { placeholder: row.placeholder } : {}),
    delivery: row.delivery,
    ...(fields && fields.length > 0 ? { fields } : {}),
    status: row.status,
    supportsReference: row.supports_reference === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.expires_at !== null ? { expiresAt: row.expires_at } : {}),
  };
  return {
    view,
    principalId: row.principal_id,
    transcriptId: row.transcript_id,
  };
}

const SELECT_COLUMNS = `
  id, principal_id, conversation_id, transcript_id, origin_run_id, origin_tool_call_id,
  status, label, reason, url, placeholder, delivery, fields_json, supports_reference,
  created_at, updated_at, expires_at
`;

export function getSecretRequest(requestId: string): SecretRequestRecord | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase()
    .prepare(`SELECT ${SELECT_COLUMNS} FROM session_secret_requests WHERE id = ?`)
    .get(requestId) as SecretRequestRow | undefined;
  return row ? rowToRecord(row) : undefined;
}

export function listSecretRequests(conversationId: string): SecretRequestView[] {
  if (!isXopcDatabaseOpen()) return [];
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId);
  if (!transcriptId) return [];
  const rows = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM session_secret_requests
       WHERE conversation_id = ? AND transcript_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .all(conversationId, transcriptId) as SecretRequestRow[];
  return rows.map((row) => rowToRecord(row).view);
}

export function isSecretRequestSuspended(conversationId: string, runId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId);
  if (!transcriptId) return false;
  const row = db
    .prepare(
      `SELECT 1 FROM session_secret_requests
       WHERE conversation_id = ? AND transcript_id = ? AND origin_run_id = ? AND status = 'pending'
       LIMIT 1`,
    )
    .get(conversationId, transcriptId, runId);
  return Boolean(row);
}

export function createSecretRequest(input: CreateSecretRequestInput): SecretRequestView {
  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, input.conversationId);
    if (!transcriptId) {
      throw new Error('Secret request requires a persisted session.');
    }

    const existing = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM session_secret_requests
         WHERE transcript_id = ? AND origin_run_id = ? AND origin_tool_call_id = ?`,
      )
      .get(transcriptId, input.runId, input.toolCallId) as SecretRequestRow | undefined;
    if (existing) {
      return rowToRecord(existing).view;
    }

    const now = input.now ?? Date.now();
    const requestId = randomUUID();
    const expiresAt = input.expiresAt ?? now + SECRET_REF_TTL_MS;
    const fieldsJson = input.fields && input.fields.length > 0 ? JSON.stringify(input.fields) : null;

    let normalizedUrl: string | null = null;
    if (input.url !== undefined) {
      const parsed = secretRequestPageUrl(input.url);
      if (!parsed || parsed.toString().length > 2048) {
        throw new Error('Secret request url must be a valid http(s) URL with a non-empty host.');
      }
      normalizedUrl = parsed.toString();
    }

    db.prepare(
      `INSERT INTO session_secret_requests (
        id, principal_id, conversation_id, transcript_id, origin_run_id, origin_tool_call_id,
        status, label, reason, url, placeholder, delivery, fields_json, supports_reference,
        created_at, updated_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      requestId,
      input.principalId ?? 'local-owner',
      input.conversationId,
      transcriptId,
      input.runId,
      input.toolCallId,
      input.label.trim(),
      input.reason.trim(),
      normalizedUrl,
      input.placeholder ?? null,
      input.delivery,
      fieldsJson,
      input.supportsReference ? 1 : 0,
      now,
      now,
      expiresAt,
    );

    bumpSessionInputRevision(db, input.conversationId);
    const created = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM session_secret_requests WHERE id = ?`)
      .get(requestId) as SecretRequestRow;
    return rowToRecord(created).view;
  });
}

function buildSecretResumeContent(
  row: SecretRequestRow,
  status: 'saved' | 'declined',
  deliveryResult?: ResolveSecretRequestInput['deliveryResult'],
): string {
  if (status === 'declined') {
    return [
      'Resume the objective that was waiting for a secret.',
      `Request: ${row.label} (${row.id})`,
      'Status: declined',
      'The user declined to provide the requested secret. Proceed without it or explain what cannot be completed.',
    ].join('\n');
  }

  if (row.delivery === 'file') {
    if (deliveryResult?.files) {
      return [
        'Resume the objective that was waiting for secrets.',
        `Request: ${row.label} (${row.id})`,
        'Status: saved',
        `Private files (0600, expire in 24h): ${JSON.stringify(deliveryResult.files)}`,
        'Use the file paths directly (for example via exec_command). Do not ask for or echo secret values in chat.',
      ].join('\n');
    }
    return [
      'Resume the objective that was waiting for a secret.',
      `Request: ${row.label} (${row.id})`,
      'Status: saved',
      `Private file (0600, expires in 24h): ${deliveryResult?.file ?? ''}`,
      'Use this file path directly (for example via exec_command). Do not ask for or echo the secret value in chat.',
    ].join('\n');
  }

  if (deliveryResult?.refs) {
    return [
      'Resume the objective that was waiting for secrets.',
      `Request: ${row.label} (${row.id})`,
      'Status: saved',
      `One-use secret handles: ${JSON.stringify(deliveryResult.refs)}`,
      'Pass each one-use handle directly to the target tool (for example browser_use fill/sequence, or via delegate_subagent(mode="browser") context). A handle can be referenced in multiple fields within a single tool call. Do not ask for or echo secret values in chat.',
    ].join('\n');
  }

  return [
    'Resume the objective that was waiting for a secret.',
    `Request: ${row.label} (${row.id})`,
    'Status: saved',
    `One-use secret handle: ${deliveryResult?.ref ?? ''}`,
    'Pass this one-use handle to the requesting tool. Do not ask for the secret value in chat.',
  ].join('\n');
}

export function resolveSecretRequest(input: ResolveSecretRequestInput): ResolveSecretRequestResult {
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM session_secret_requests WHERE id = ?`)
      .get(input.requestId) as SecretRequestRow | undefined;
    if (!row || readCurrentTranscriptId(db, row.conversation_id) !== row.transcript_id) {
      return { ok: false, reason: 'not_found' };
    }
    if (row.status !== 'pending') {
      return {
        ok: false,
        reason: row.status === 'cancelled' ? 'agent_stopped' : 'already_answered',
      };
    }

    const now = input.now ?? Date.now();
    const changed = db
      .prepare(
        `UPDATE session_secret_requests
         SET status = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(input.status, now, row.id).changes;
    if (!changed) {
      return { ok: false, reason: 'already_answered' };
    }

    const resumeInputId = randomUUID();
    const content = buildSecretResumeContent(row, input.status, input.deliveryResult);
    insertSessionInput({
      id: resumeInputId,
      conversationId: row.conversation_id,
      expectedTranscriptId: row.transcript_id,
      clientMessageId: `secret-resume:${row.id}`,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content,
      kind: 'secret_resume',
      payload: {
        waitId: row.id,
        objectiveRevision: 1,
        resolution: (input.status === 'saved' ? 'answered' : 'cancelled') as 'answered' | 'cancelled',
      },
      origin: { type: 'system', source: 'internal' },
    });

    const updated = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM session_secret_requests WHERE id = ?`)
      .get(row.id) as SecretRequestRow;
    return {
      ok: true,
      request: rowToRecord(updated).view,
      resumeInputId,
    };
  });
}

export function getSecretResumeInput(conversationId: string, runId: string): SessionInput | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const state = getSessionInputState(conversationId);
  if (state.activeRunId !== runId || !state.activeInputId) return undefined;
  const input = getSessionInputById(conversationId, state.activeInputId);
  return input?.kind === 'secret_resume' ? input : undefined;
}

export function consumeSecretResume(input: SessionInput): boolean {
  if (input.kind !== 'secret_resume') return true;
  return runSqliteWriteTransaction((db) => {
    const requestId = input.payload?.waitId;
    if (!requestId) return false;
    const record = getSecretRequest(requestId);
    if (!record || (record.view.status !== 'saved' && record.view.status !== 'declined')) {
      return false;
    }
    if (readCurrentTranscriptId(db, input.conversationId) !== record.transcriptId) {
      return false;
    }
    bumpSessionInputRevision(db, input.conversationId);
    return true;
  });
}

export function cancelActiveSecretRequests(
  conversationId: string,
  runId?: string,
  now = Date.now(),
): SecretRequestView[] {
  if (!isXopcDatabaseOpen()) return [];
  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, conversationId);
    if (!transcriptId) return [];
    const pendingRows = (
      runId
        ? db
            .prepare(
              `SELECT ${SELECT_COLUMNS}
               FROM session_secret_requests
               WHERE conversation_id = ? AND transcript_id = ? AND origin_run_id = ? AND status = 'pending'`,
            )
            .all(conversationId, transcriptId, runId)
        : db
            .prepare(
              `SELECT ${SELECT_COLUMNS}
               FROM session_secret_requests
               WHERE conversation_id = ? AND transcript_id = ? AND status = 'pending'`,
            )
            .all(conversationId, transcriptId)
    ) as SecretRequestRow[];

    if (!runId) {
      db.prepare(
        `UPDATE session_inputs
         SET status = 'cancelled', version = version + 1, updated_at_ms = ?
         WHERE conversation_id = ? AND kind = 'secret_resume' AND status = 'queued'`,
      ).run(now, conversationId);
    } else if (pendingRows.length > 0) {
      for (const row of pendingRows) {
        db.prepare(
          `UPDATE session_inputs
           SET status = 'cancelled', version = version + 1, updated_at_ms = ?
           WHERE conversation_id = ? AND kind = 'secret_resume' AND status = 'queued'
             AND json_extract(payload_json, '$.waitId') = ?`,
        ).run(now, conversationId, row.id);
      }
    }

    if (pendingRows.length === 0) return [];

    if (runId) {
      db.prepare(
        `UPDATE session_secret_requests
         SET status = 'cancelled', updated_at = ?
         WHERE conversation_id = ? AND transcript_id = ? AND origin_run_id = ? AND status = 'pending'`,
      ).run(now, conversationId, transcriptId, runId);
    } else {
      db.prepare(
        `UPDATE session_secret_requests
         SET status = 'cancelled', updated_at = ?
         WHERE conversation_id = ? AND transcript_id = ? AND status = 'pending'`,
      ).run(now, conversationId, transcriptId);
    }

    bumpSessionInputRevision(db, conversationId);

    const ids = pendingRows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(', ');
    const updatedRows = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM session_secret_requests WHERE id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...ids) as SecretRequestRow[];
    return updatedRows.map((row) => rowToRecord(row).view);
  });
}
