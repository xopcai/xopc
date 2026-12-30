import { randomUUID } from 'node:crypto';

import type { MusicJobState, VideoGenerationState } from '@xopcai/gateway-contract';

import {
  mediaGenerationPhase,
  notifyMediaGenerationAfterCommit,
  type MediaGenerationKind,
} from '../generation-changes.js';
import { archiveSpaceGeneratedMedia } from '../../space/ingest.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';

export type MediaGenerationJobState = MusicJobState | VideoGenerationState;

export type MediaGenerationJobTable = 'video_generation_jobs' | 'music_generation_jobs';

export interface MediaGenerationJobRef {
  id: string;
  conversation_id: string;
  transcript_id: string;
}

export function countActiveMediaGenerationJobs(
  db: ReturnType<typeof getSqliteDatabase>,
  table: MediaGenerationJobTable,
): number {
  const row = db
    .prepare(
      `SELECT count(*) AS count FROM ${table}
       WHERE state IN ('queued', 'submitting', 'submitted', 'running', 'saving')`,
    )
    .get();
  return Number(row?.count ?? 0);
}

export interface ExpiredSubmittingRecoveryPolicy {
  /** Error message stored on expired `submitting` jobs (`null` clears `error`). */
  error: string | null;
  /** Clear `image_bytes` column (video jobs). */
  clearImageBytes?: boolean;
  /** Clear `error_code` column (music jobs). */
  clearErrorCode?: boolean;
}

export interface ClaimMediaGenerationJobOptions {
  kind: MediaGenerationKind;
  table: MediaGenerationJobTable;
  leaseDurationMs: number;
  now?: number;
  /** Typed column updates applied alongside `state = 'submission_unknown'` when recovering an expired submit lease. */
  expiredSubmitting: ExpiredSubmittingRecoveryPolicy;
}

/**
 * Recovers expired `submitting` leases as `submission_unknown` and claims the next due active job
 * with a fresh lease token.
 */
export function claimMediaGenerationJob<Row extends MediaGenerationJobRef>(
  options: ClaimMediaGenerationJobOptions,
): { row: Row; token: string } | null {
  const now = options.now ?? Date.now();
  const assignments = [
    "state = 'submission_unknown'",
    ...(options.expiredSubmitting.clearImageBytes ? ['image_bytes = NULL'] : []),
    'error = ?',
    ...(options.expiredSubmitting.clearErrorCode ? ['error_code = NULL'] : []),
    'lease_token = NULL',
    'lease_until = NULL',
  ];
  return runSqliteWriteTransaction((db) => {
    const expired = db
      .prepare(
        `UPDATE ${options.table}
         SET ${assignments.join(', ')}
         WHERE state = 'submitting' AND lease_until <= ?
         RETURNING id, conversation_id, transcript_id`,
      )
      .all(options.expiredSubmitting.error, now) as unknown as MediaGenerationJobRef[];

    for (const job of expired) {
      notifyMediaGenerationAfterCommit(job.conversation_id, job.transcript_id, {
        kind: options.kind,
        jobId: job.id,
        phase: 'submission_unknown',
      });
    }

    const row = db
      .prepare(
        `SELECT * FROM ${options.table}
         WHERE state IN ('queued', 'submitted', 'running', 'saving')
           AND next_attempt_at <= ?
           AND (lease_until IS NULL OR lease_until <= ?)
         ORDER BY next_attempt_at, rowid
         LIMIT 1`,
      )
      .get(now, now) as unknown as Row | undefined;

    if (!row) return null;

    const token = randomUUID();
    db.prepare(`UPDATE ${options.table} SET lease_token = ?, lease_until = ? WHERE id = ?`).run(
      token,
      now + options.leaseDurationMs,
      row.id,
    );
    return { row, token };
  });
}

/**
 * Runs a state transition update and, for terminal states, wraps space archival and
 * post-commit delivery notifications in the same SQLite write transaction.
 */
export function commitMediaGenerationTransition(
  kind: MediaGenerationKind,
  id: string,
  state: MediaGenerationJobState,
  runUpdate: (
    db: ReturnType<typeof getSqliteDatabase>,
  ) => Pick<MediaGenerationJobRef, 'conversation_id' | 'transcript_id'> | undefined,
): boolean {
  const phase = mediaGenerationPhase(state);
  if (phase === 'pending') return Boolean(runUpdate(getSqliteDatabase()));
  return runSqliteWriteTransaction((db) => {
    const updated = runUpdate(db);
    if (!updated) return false;
    if (state === 'completed') archiveSpaceGeneratedMedia(db, kind, id);
    notifyMediaGenerationAfterCommit(updated.conversation_id, updated.transcript_id, {
      kind,
      jobId: id,
      phase,
    });
    return true;
  });
}
