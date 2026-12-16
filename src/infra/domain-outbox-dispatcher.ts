import { automationEventPublisher } from '../automations/events/event-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

const domainSources = new Map([
  ['note', 'notes'], ['project', 'projects'], ['local_app', 'local_apps'], ['task', 'tasks'],
]);

type OutboxRow = {
  event_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
  subject_kind: string;
  subject_id: string;
  operation_id: string | null;
};

export class DomainOutboxDispatcher {
  drain(limit = 100, subjectKind?: string): number {
    const rows = getSqliteDatabase().prepare(
      `SELECT event_id, event_type, payload_json, created_at, subject_kind, subject_id, operation_id
       FROM domain_outbox WHERE published_at IS NULL AND (? IS NULL OR subject_kind = ?)
       AND subject_kind IN (SELECT value FROM json_each(?))
       ORDER BY created_at, rowid LIMIT ?`,
    ).all(subjectKind ?? null, subjectKind ?? null, JSON.stringify([...domainSources.keys()]), Math.max(1, Math.min(500, Math.floor(limit)))) as OutboxRow[];
    let published = 0;
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        const source = domainSources.get(row.subject_kind);
        if (!source) throw new Error('Unregistered domain event subject');
        automationEventPublisher.publish({
          id: row.event_id,
          type: row.event_type,
          source,
          schemaVersion: 1,
          subject: { kind: row.subject_kind, id: row.subject_id },
          payload: { ...payload, sourceEventId: row.event_id, ...(row.operation_id ? { operationId: row.operation_id } : {}) },
          occurredAtMs: row.created_at,
          correlationId: typeof payload.correlationId === 'string' ? payload.correlationId : row.event_id,
          causationId: typeof payload.causationId === 'string' ? payload.causationId : undefined,
          dedupeKey: row.event_id,
          trust: 'system',
        }, { subscriptionPartition: '' });
        runSqliteWriteTransaction((db) => {
          db.prepare(
            `UPDATE domain_outbox SET published_at = ?, attempts = attempts + 1
             WHERE event_id = ? AND published_at IS NULL`,
          ).run(Date.now(), row.event_id);
        });
        published += 1;
      } catch {
        getSqliteDatabase().prepare(
          'UPDATE domain_outbox SET attempts = attempts + 1 WHERE event_id = ?',
        ).run(row.event_id);
      }
    }
    return published;
  }
}
