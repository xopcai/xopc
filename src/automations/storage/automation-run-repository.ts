import type { Automation, AutomationProductEventRun, AutomationRun, AutomationRunEvent } from '../domain/types.js';
import { AutomationSchema } from '../domain/validation.js';
import { afterSqliteCommit, getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { notifyAutomationRun } from '../run-changes.js';
import type { LocalAppResourceScope } from '@xopcai/gateway-contract';

const MAX_RUNS_PER_AUTOMATION = 2000;
const TRIM_TO_RUNS = 1500;

type AutomationRunRow = {
  run_id: string;
  automation_id: string;
  automation_name: string;
  status: string;
  trigger_snapshot_json: string;
  action_snapshot_json: string;
  manual: number;
  created_at_ms: number;
  started_at_ms: number | null;
  ended_at_ms: number | null;
  duration_ms: number | null;
  summary: string | null;
  error: string | null;
  conversation_id: string | null;
  model: string | null;
  deadline_at_ms: number | null;
  current_phase: string | null;
  cancel_requested_at_ms: number | null;
  cancel_confirmed_at_ms: number | null;
  termination_json: string | null;
  heartbeat_at_ms: number | null;
  lease_owner: string | null;
  lease_expires_at_ms: number | null;
  attempt_number: number;
  root_run_id: string | null;
  read_at_ms: number | null;
};

type AutomationRunEventRow = {
  event_id: string;
  run_id: string;
  automation_id: string;
  type: string;
  message: string;
  data_json: string | null;
  created_at_ms: number;
};

function rowToRun(row: AutomationRunRow): AutomationRun {
  return {
    id: row.run_id,
    automationId: row.automation_id,
    automationName: row.automation_name,
    status: row.status as AutomationRun['status'],
    triggerSnapshot: JSON.parse(row.trigger_snapshot_json),
    actionSnapshot: JSON.parse(row.action_snapshot_json),
    manual: row.manual !== 0,
    createdAtMs: row.created_at_ms,
    startedAtMs: row.started_at_ms ?? undefined,
    endedAtMs: row.ended_at_ms ?? undefined,
    durationMs: row.duration_ms ?? undefined,
    summary: row.summary ?? undefined,
    error: row.error ?? undefined,
    conversationId: row.conversation_id ?? undefined,
    model: row.model ?? undefined,
    deadlineAtMs: row.deadline_at_ms ?? undefined,
    currentPhase: (row.current_phase as AutomationRun['currentPhase']) ?? undefined,
    cancelRequestedAtMs: row.cancel_requested_at_ms ?? undefined,
    cancelConfirmedAtMs: row.cancel_confirmed_at_ms ?? undefined,
    termination: row.termination_json ? JSON.parse(row.termination_json) : undefined,
    heartbeatAtMs: row.heartbeat_at_ms ?? undefined,
    leaseOwner: row.lease_owner ?? undefined,
    leaseExpiresAtMs: row.lease_expires_at_ms ?? undefined,
    attemptNumber: row.attempt_number,
    rootRunId: row.root_run_id ?? undefined,
    readAtMs: row.read_at_ms ?? undefined,
  };
}

function rowToEvent(row: AutomationRunEventRow): AutomationRunEvent {
  return {
    id: row.event_id,
    runId: row.run_id,
    automationId: row.automation_id,
    type: row.type as AutomationRunEvent['type'],
    message: row.message,
    data: row.data_json ? JSON.parse(row.data_json) : undefined,
    createdAtMs: row.created_at_ms,
  };
}

function trimRuns(db: ReturnType<typeof getSqliteDatabase>, automationId: string): void {
  const countRow = db
    .prepare(`SELECT COUNT(*) AS count FROM automation_runs WHERE automation_id = ?`)
    .get(automationId) as { count: number };
  if (countRow.count <= MAX_RUNS_PER_AUTOMATION) return;
  const staleRunIds = db
    .prepare(
      `SELECT run_id FROM automation_runs WHERE automation_id = ? AND status NOT IN ('queued', 'running', 'cancelling')
       AND NOT EXISTS (
         SELECT 1 FROM automation_result_deliveries d
         WHERE d.run_id = automation_runs.run_id AND d.status <> 'delivered'
       )
       ORDER BY created_at_ms ASC LIMIT ?`,
    )
    .all(automationId, countRow.count - TRIM_TO_RUNS) as { run_id: string }[];
  for (const { run_id: runId } of staleRunIds) {
    db.prepare('DELETE FROM automation_event_deliveries WHERE run_id = ?').run(runId);
    db.prepare('DELETE FROM automation_result_deliveries WHERE run_id = ?').run(runId);
    db.prepare('DELETE FROM automation_results WHERE run_id = ?').run(runId);
    db.prepare('DELETE FROM automation_run_requests WHERE run_id = ?').run(runId);
    db.prepare(`DELETE FROM automation_run_events WHERE run_id = ?`).run(runId);
    db.prepare(`DELETE FROM automation_runs WHERE run_id = ?`).run(runId);
  }
}

export function saveAutomationRunRequest(runId: string, automation: Automation): void {
  getSqliteDatabase().prepare('INSERT INTO automation_run_requests (run_id, automation_json) VALUES (?, ?)')
    .run(runId, JSON.stringify(automation));
}

export function getAutomationRunRequest(runId: string): Automation | null {
  const row = getSqliteDatabase().prepare('SELECT automation_json FROM automation_run_requests WHERE run_id = ?').get(runId);
  return row ? AutomationSchema.parse(JSON.parse(String(row.automation_json))) as Automation : null;
}

export function listUnfinishedAutomationRuns(): AutomationRun[] {
  return (getSqliteDatabase().prepare("SELECT * FROM automation_runs WHERE status IN ('queued', 'running', 'cancelling') ORDER BY created_at_ms ASC").all() as AutomationRunRow[]).map(rowToRun);
}

export function appendAutomationRunEvent(event: AutomationRunEvent): void {
  runSqliteWriteTransaction((db) => {
    afterSqliteCommit(() => notifyAutomationRun(event.runId));
    db.prepare(
      `INSERT INTO automation_run_events (
        event_id, run_id, automation_id, type, message, data_json, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.id,
      event.runId,
      event.automationId,
      event.type,
      event.message,
      event.data === undefined ? null : JSON.stringify(event.data),
      event.createdAtMs,
    );
  });
}

export function saveAutomationRun(run: AutomationRun): void {
  runSqliteWriteTransaction((db) => {
    afterSqliteCommit(() => notifyAutomationRun(run.id));
    db.prepare(
      `INSERT OR REPLACE INTO automation_runs (
        run_id, automation_id, automation_name, status, trigger_snapshot_json,
        action_snapshot_json, manual, created_at_ms, started_at_ms, ended_at_ms,
        duration_ms, summary, error, conversation_id, model,
        deadline_at_ms, current_phase, cancel_requested_at_ms, cancel_confirmed_at_ms,
        termination_json, heartbeat_at_ms, lease_owner, lease_expires_at_ms,
        attempt_number, root_run_id, read_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.automationId,
      run.automationName,
      run.status,
      JSON.stringify(run.triggerSnapshot),
      JSON.stringify(run.actionSnapshot),
      run.manual ? 1 : 0,
      run.createdAtMs,
      run.startedAtMs ?? null,
      run.endedAtMs ?? null,
      run.durationMs ?? null,
      run.summary ?? null,
      run.error ?? null,
      run.conversationId ?? null,
      run.model ?? null,
      run.deadlineAtMs ?? null,
      run.currentPhase ?? null,
      run.cancelRequestedAtMs ?? null,
      run.cancelConfirmedAtMs ?? null,
      run.termination ? JSON.stringify(run.termination) : null,
      run.heartbeatAtMs ?? null,
      run.leaseOwner ?? null,
      run.leaseExpiresAtMs ?? null,
      run.attemptNumber ?? 1,
      run.rootRunId ?? run.id,
      run.readAtMs ?? null,
    );
    trimRuns(db, run.automationId);
  });
}

export function touchAutomationRunLease(
  runId: string,
  leaseOwner: string,
  heartbeatAtMs: number,
  leaseExpiresAtMs: number,
): void {
  getSqliteDatabase()
    .prepare(
      `UPDATE automation_runs
       SET heartbeat_at_ms = ?, lease_owner = ?, lease_expires_at_ms = ?
       WHERE run_id = ? AND status IN ('queued', 'running', 'cancelling')`,
    )
    .run(heartbeatAtMs, leaseOwner, leaseExpiresAtMs, runId);
}

export function listAutomationRunEvents(runId: string): AutomationRunEvent[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT event_id, run_id, automation_id, type, message, data_json, created_at_ms
       FROM automation_run_events
       WHERE run_id = ?
       ORDER BY created_at_ms ASC`,
    )
    .all(runId) as AutomationRunEventRow[];
  return rows.map(rowToEvent);
}

export function getAutomationRun(runId: string): AutomationRun | null {
  const row = getSqliteDatabase()
    .prepare(
      `SELECT run_id, automation_id, automation_name, status, trigger_snapshot_json,
              action_snapshot_json, manual, created_at_ms, started_at_ms, ended_at_ms,
              duration_ms, summary, error, conversation_id, model,
              deadline_at_ms, current_phase, cancel_requested_at_ms, cancel_confirmed_at_ms,
              termination_json, heartbeat_at_ms, lease_owner, lease_expires_at_ms,
              attempt_number, root_run_id, read_at_ms
       FROM automation_runs
       WHERE run_id = ?`,
    )
    .get(runId) as AutomationRunRow | undefined;
  return row ? rowToRun(row) : null;
}

export interface AutomationRunListOptions {
  localAppRestriction?: { extensionId: string; scope: LocalAppResourceScope };
  automationId?: string;
  projectId?: string;
  limit?: number;
  before?: { createdAtMs: number; id: string };
}

export function listAutomationRuns(options?: AutomationRunListOptions): AutomationRun[] {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 500);
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options?.localAppRestriction) {
    const { extensionId, scope } = options.localAppRestriction;
    clauses.push("EXISTS (SELECT 1 FROM durable_state d WHERE d.namespace = 'local-app-automation-runs' AND d.scope = ? AND d.key = automation_runs.run_id)");
    params.push(extensionId);
    if (scope.mode === 'none') clauses.push('0');
    if (scope.mode === 'selected') {
      clauses.push(`EXISTS (SELECT 1 FROM automations a WHERE a.automation_id = automation_runs.automation_id
        AND (a.automation_id IN (SELECT value FROM json_each(?)) OR a.project_id IN (SELECT value FROM json_each(?))))`);
      params.push(JSON.stringify(scope.ids), JSON.stringify(scope.projectIds));
    }
  }
  if (options?.automationId) { clauses.push('automation_id = ?'); params.push(options.automationId); }
  if (options?.projectId) {
    clauses.push('EXISTS (SELECT 1 FROM automations a WHERE a.automation_id = automation_runs.automation_id AND a.project_id = ?)');
    params.push(options.projectId);
  }
  if (options?.before) {
    clauses.push('(created_at_ms < ? OR (created_at_ms = ? AND run_id < ?))');
    params.push(options.before.createdAtMs, options.before.createdAtMs, options.before.id);
  }
  const rows = getSqliteDatabase().prepare(`SELECT * FROM automation_runs
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY created_at_ms DESC, run_id DESC LIMIT ?`).all(...params, limit) as AutomationRunRow[];
  return rows.map(rowToRun);
}

export function isAutomationConversationShared(automationId: string, conversationId: string, runId: string): boolean {
  return Boolean(getSqliteDatabase().prepare('SELECT 1 FROM automation_runs WHERE automation_id = ? AND conversation_id = ? AND run_id != ? LIMIT 1').get(automationId, conversationId, runId));
}

export function getAutomationExecutionSummaries(projectId?: string): Record<string, { unreadCount: number }> {
  const rows = getSqliteDatabase().prepare(`SELECT r.automation_id,
    SUM(CASE WHEN r.ended_at_ms IS NOT NULL AND r.read_at_ms IS NULL THEN 1 ELSE 0 END) AS unread_count
    FROM automation_runs r JOIN automations a ON a.automation_id = r.automation_id
    ${projectId ? 'WHERE a.project_id = ?' : ''} GROUP BY r.automation_id`).all(...(projectId ? [projectId] : [])) as Array<{ automation_id: string; unread_count: number }>;
  return Object.fromEntries(rows.map(row => [row.automation_id, { unreadCount: row.unread_count }]));
}

export function listAutomationRunsForProductEvent(options: {
  eventType: string;
  source?: string;
  payloadKey?: string;
  payloadValue?: string;
  limit?: number;
}): AutomationProductEventRun[] {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 100);
  const clauses = [
    `e.type = 'run.queued'`,
    `json_extract(e.data_json, '$.event.type') = ?`,
  ];
  const params: Array<string | number> = [options.eventType, limit];

  if (options.source) {
    clauses.push(`json_extract(e.data_json, '$.event.source') = ?`);
    params.splice(params.length - 1, 0, options.source);
  }
  if (options.payloadKey && options.payloadValue !== undefined) {
    clauses.push(`json_extract(e.data_json, '$.event.payload.' || ?) = ?`);
    params.splice(params.length - 1, 0, options.payloadKey, options.payloadValue);
  }

  const rows = getSqliteDatabase()
    .prepare(
      `SELECT r.run_id, r.automation_id, r.automation_name, r.status, r.trigger_snapshot_json,
              r.action_snapshot_json, r.manual, r.created_at_ms, r.started_at_ms, r.ended_at_ms,
              r.duration_ms, r.summary, r.error, r.conversation_id, r.model,
              r.deadline_at_ms, r.current_phase, r.cancel_requested_at_ms, r.cancel_confirmed_at_ms,
              r.termination_json, r.heartbeat_at_ms, r.lease_owner, r.lease_expires_at_ms,
              r.attempt_number, r.root_run_id, r.read_at_ms,
              e.event_id, e.run_id AS event_run_id, e.automation_id AS event_automation_id,
              e.type AS event_type, e.message AS event_message, e.data_json AS event_data_json,
              e.created_at_ms AS event_created_at_ms
       FROM automation_run_events e
       JOIN automation_runs r ON r.run_id = e.run_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.created_at_ms DESC
       LIMIT ?`,
    )
    .all(...params) as Array<AutomationRunRow & {
      event_id: string;
      event_run_id: string;
      event_automation_id: string;
      event_type: string;
      event_message: string;
      event_data_json: string | null;
      event_created_at_ms: number;
    }>;

  return rows.map((row) => ({
    run: rowToRun(row),
    triggerEvent: rowToEvent({
      event_id: row.event_id,
      run_id: row.event_run_id,
      automation_id: row.event_automation_id,
      type: row.event_type,
      message: row.event_message,
      data_json: row.event_data_json,
      created_at_ms: row.event_created_at_ms,
    }),
  }));
}

export function deleteAutomationRunsForAutomation(automationId: string): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`DELETE FROM automation_event_deliveries
      WHERE run_id IN (SELECT run_id FROM automation_runs WHERE automation_id = ?)`).run(automationId);
    db.prepare(`DELETE FROM automation_result_deliveries
      WHERE run_id IN (SELECT run_id FROM automation_runs WHERE automation_id = ?)`).run(automationId);
    db.prepare(`DELETE FROM automation_results
      WHERE run_id IN (SELECT run_id FROM automation_runs WHERE automation_id = ?)`).run(automationId);
    db.prepare('DELETE FROM automation_run_requests WHERE run_id IN (SELECT run_id FROM automation_runs WHERE automation_id = ?)').run(automationId);
    db.prepare(`DELETE FROM automation_run_events WHERE automation_id = ?`).run(automationId);
    db.prepare(`DELETE FROM automation_runs WHERE automation_id = ?`).run(automationId);
  });
}

export function pruneAutomationHistory(cutoffMs = Date.now() - 30 * 24 * 60 * 60_000): number {
  return runSqliteWriteTransaction((db) => {
    const result = db.prepare(`DELETE FROM automation_events
      WHERE projection_status = 'projected' AND projected_at_ms < ?
        AND NOT EXISTS (
          SELECT 1 FROM subscription_deliveries d JOIN subscription_batches b ON b.id=d.batch_id OR b.original_batch=d.batch_id
          WHERE d.event_id=automation_events.event_id AND b.state IN ('open','running','failed','retry','waiting_task')
        )
        AND NOT EXISTS (
          SELECT 1 FROM subscription_choices WHERE event_id=automation_events.event_id AND state='pending'
        )
        AND NOT EXISTS (
          SELECT 1 FROM automation_event_deliveries d
          WHERE d.event_id = automation_events.event_id
            AND d.status IN ('pending', 'retrying', 'queued', 'dead_letter')
        )`).run(cutoffMs);
    return Number(result.changes);
  });
}

export function markAutomationRunRead(runId: string, readAtMs = Date.now()): boolean {
  const result = getSqliteDatabase()
    .prepare(`UPDATE automation_runs SET read_at_ms = COALESCE(read_at_ms, ?) WHERE run_id = ? AND ended_at_ms IS NOT NULL`)
    .run(readAtMs, runId);
  return result.changes > 0;
}

export function markAllAutomationRunsRead(options?: { projectId?: string; readAtMs?: number }): number {
  const projectId = options?.projectId?.trim();
  const result = getSqliteDatabase()
    .prepare(projectId
      ? `UPDATE automation_runs
         SET read_at_ms = ?
         WHERE read_at_ms IS NULL
           AND ended_at_ms IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM automations a
             WHERE a.automation_id = automation_runs.automation_id AND a.project_id = ?
           )`
      : `UPDATE automation_runs SET read_at_ms = ? WHERE read_at_ms IS NULL AND ended_at_ms IS NOT NULL`)
    .run(options?.readAtMs ?? Date.now(), ...(projectId ? [projectId] : []));
  return Number(result.changes);
}
