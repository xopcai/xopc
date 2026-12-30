import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export class TaskCommandRepository {
  hasProcessedCommand(
    idempotencyKey: string,
    expectedHash: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): boolean {
    const row = db.prepare(
      'SELECT request_hash FROM command_deduplication WHERE idempotency_key = ?',
    ).get(idempotencyKey) as { request_hash: string } | undefined;
    if (!row) return false;
    if (row.request_hash !== expectedHash) {
      throw new Error('Idempotency key was reused with different input');
    }
    return true;
  }

  findProcessedCommand<T>(
    idempotencyKey: string,
    expectedHash: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): T | undefined {
    const row = db.prepare(
      'SELECT request_hash, result_json FROM command_deduplication WHERE idempotency_key = ?',
    ).get(idempotencyKey) as { request_hash: string; result_json: string } | undefined;
    if (!row) return undefined;
    if (row.request_hash !== expectedHash) {
      throw new Error('Idempotency key was reused with different input');
    }
    return JSON.parse(row.result_json) as T;
  }

  findRawCommand(
    idempotencyKey: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): { subjectId: string; resultJson: string } | undefined {
    const row = db.prepare(
      'SELECT subject_id, result_json FROM command_deduplication WHERE idempotency_key = ?',
    ).get(idempotencyKey) as { subject_id: string; result_json: string } | undefined;
    return row ? { subjectId: row.subject_id, resultJson: row.result_json } : undefined;
  }

  recordCommand(
    input: {
      key: string;
      type: string;
      subjectId: string;
      hash: string;
      result: unknown;
      createdAt?: number;
    },
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      `INSERT INTO command_deduplication (
        idempotency_key, command_type, subject_kind, subject_id,
        request_hash, result_json, created_at
      ) VALUES (?, ?, 'task', ?, ?, ?, ?)`,
    ).run(
      input.key,
      input.type,
      input.subjectId,
      input.hash,
      JSON.stringify(input.result),
      input.createdAt ?? Date.now(),
    );
  }

  patchCommandResultField(
    idempotencyKey: string,
    jsonPath: string,
    value: string | null,
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      `UPDATE command_deduplication SET result_json = json_set(result_json, ?, ?)
       WHERE idempotency_key = ?`,
    ).run(jsonPath, value, idempotencyKey);
  }

  enqueueOutboxEvent(
    input: {
      eventType: string;
      subjectId: string;
      correlationId: string;
      payload: unknown;
      createdAt?: number;
    },
    db: DatabaseSync = getSqliteDatabase(),
  ): void {
    db.prepare(
      `INSERT INTO domain_outbox (
        event_id, event_type, subject_kind, subject_id, correlation_id,
        payload_json, created_at
      ) VALUES (?, ?, 'task', ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      input.eventType,
      input.subjectId,
      input.correlationId,
      JSON.stringify(input.payload),
      input.createdAt ?? Date.now(),
    );
  }
}
