import {
  ChatScheduleRunSchema,
  ChatScheduleSchema,
  type ChatSchedule,
  type ChatScheduleRun,
  type SessionActiveScheduleSummary,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

const MAX_RUNS_PER_SCHEDULE = 100;

type ChatScheduleRow = {
  schedule_id: string;
  conversation_id: string;
  transcript_id: string;
  mode: ChatSchedule['mode'];
  status: ChatSchedule['status'];
  prompt: string;
  watch_prompt: string | null;
  watcher_state: string | null;
  watcher_agent_id: string | null;
  watcher_model: string | null;
  schedule_json: string;
  stop_condition: string | null;
  busy_policy: ChatSchedule['busyPolicy'];
  max_runs: number | null;
  run_count: number;
  skip_count: number;
  consecutive_failures: number;
  max_consecutive_failures: number;
  expires_at_ms: number | null;
  next_run_at_ms: number | null;
  last_run_at_ms: number | null;
  last_run_status: ChatSchedule['lastRunStatus'];
  stopped_reason: string | null;
  stopped_evidence: string | null;
  stopped_by: ChatSchedule['stoppedBy'] | null;
  stopped_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
  delegated: number;
  respect_quiet_hours: number;
  last_tick_at_ms: number | null;
};

type ChatScheduleRunRow = {
  run_id: string;
  schedule_id: string;
  conversation_id: string;
  round_number: number;
  status: ChatScheduleRun['status'];
  decision: ChatScheduleRun['decision'] | null;
  skip_reason: ChatScheduleRun['skipReason'] | null;
  session_input_id: string | null;
  agent_run_id: string | null;
  stopped_schedule: number;
  stop_reason: string | null;
  stop_evidence: string | null;
  watcher_summary: string | null;
  summary: string | null;
  error: string | null;
  triggered_at_ms: number;
  finished_at_ms: number | null;
  governance_reason: ChatScheduleRun['governanceReason'] | null;
};

function rowToSchedule(row: ChatScheduleRow): ChatSchedule {
  return ChatScheduleSchema.parse({
    id: row.schedule_id,
    conversationId: row.conversation_id,
    transcriptId: row.transcript_id,
    mode: row.mode ?? 'watch',
    status: row.status,
    prompt: row.prompt,
    watchPrompt: row.watch_prompt ?? undefined,
    watcherState: row.watcher_state ?? undefined,
    watcherAgentId: row.watcher_agent_id ?? undefined,
    watcherModel: row.watcher_model ?? undefined,
    schedule: JSON.parse(row.schedule_json),
    stopCondition: row.stop_condition ?? undefined,
    busyPolicy: row.busy_policy,
    maxRuns: row.max_runs,
    runCount: row.run_count,
    skipCount: row.skip_count,
    consecutiveFailures: row.consecutive_failures,
    maxConsecutiveFailures: row.max_consecutive_failures,
    expiresAtMs: row.expires_at_ms,
    nextRunAtMs: row.next_run_at_ms,
    lastRunAtMs: row.last_run_at_ms,
    lastRunStatus: row.last_run_status,
    stoppedReason: row.stopped_reason ?? undefined,
    stoppedEvidence: row.stopped_evidence ?? undefined,
    stoppedBy: row.stopped_by ?? undefined,
    stoppedAtMs: row.stopped_at_ms ?? undefined,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    delegated: row.delegated !== 0,
    respectQuietHours: row.respect_quiet_hours !== 0,
    lastTickAtMs: row.last_tick_at_ms,
  });
}

function rowToRun(row: ChatScheduleRunRow): ChatScheduleRun {
  return ChatScheduleRunSchema.parse({
    id: row.run_id,
    scheduleId: row.schedule_id,
    conversationId: row.conversation_id,
    roundNumber: row.round_number,
    status: row.status,
    decision: row.decision ?? undefined,
    skipReason: row.skip_reason ?? undefined,
    sessionInputId: row.session_input_id ?? undefined,
    agentRunId: row.agent_run_id ?? undefined,
    stoppedSchedule: row.stopped_schedule !== 0,
    stopReason: row.stop_reason ?? undefined,
    stopEvidence: row.stop_evidence ?? undefined,
    watcherSummary: row.watcher_summary ?? undefined,
    summary: row.summary ?? undefined,
    error: row.error ?? undefined,
    triggeredAtMs: row.triggered_at_ms,
    finishedAtMs: row.finished_at_ms ?? undefined,
    governanceReason: row.governance_reason ?? undefined,
  });
}

const SCHEDULE_SELECT = `
  SELECT schedule_id, conversation_id, transcript_id, mode, status, prompt, watch_prompt, watcher_state,
         watcher_agent_id, watcher_model,
         schedule_json, stop_condition, busy_policy, max_runs, run_count, skip_count,
         consecutive_failures, max_consecutive_failures, expires_at_ms, next_run_at_ms,
         last_run_at_ms, last_run_status, stopped_reason, stopped_evidence, stopped_by,
         stopped_at_ms, created_at_ms, updated_at_ms, delegated, respect_quiet_hours, last_tick_at_ms
  FROM chat_schedules
`;

const RUN_SELECT = `
  SELECT run_id, schedule_id, conversation_id, round_number, status, decision, skip_reason,
         session_input_id, agent_run_id, stopped_schedule, stop_reason, stop_evidence,
         watcher_summary, summary, error, triggered_at_ms, finished_at_ms, governance_reason
  FROM chat_schedule_runs
`;

export function getChatSchedule(scheduleId: string): ChatSchedule | null {
  const row = getSqliteDatabase()
    .prepare(`${SCHEDULE_SELECT} WHERE schedule_id = ?`)
    .get(scheduleId) as ChatScheduleRow | undefined;
  return row ? rowToSchedule(row) : null;
}

export function listChatSchedulesForConversation(conversationId: string): ChatSchedule[] {
  const rows = getSqliteDatabase()
    .prepare(`${SCHEDULE_SELECT} WHERE conversation_id = ? ORDER BY updated_at_ms DESC`)
    .all(conversationId) as ChatScheduleRow[];
  return rows.map(rowToSchedule);
}

export type ChatScheduleOverviewItem = ChatSchedule & {
  conversationName?: string;
  projectId?: string;
  agentId?: string;
};

type ChatScheduleOverviewRow = ChatScheduleRow & {
  session_name: string | null;
  session_project_id: string | null;
  session_agent_id: string | null;
};

export function listChatSchedulesOverview(options?: { projectId?: string; includeUndelegated?: boolean }): ChatScheduleOverviewItem[] {
  const projectId = options?.projectId?.trim() || undefined;
  const whereClauses = [`cs.status != 'cancelled'`];
  if (!options?.includeUndelegated) {
    whereClauses.push('cs.delegated = 1');
  }
  const params: string[] = [];
  if (projectId) {
    whereClauses.push('s.project_id = ?');
    params.push(projectId);
  }
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT cs.schedule_id, cs.conversation_id, cs.transcript_id, cs.mode, cs.status, cs.prompt,
              cs.watch_prompt, cs.watcher_state, cs.watcher_agent_id, cs.watcher_model,
              cs.schedule_json, cs.stop_condition, cs.busy_policy, cs.max_runs, cs.run_count,
              cs.skip_count, cs.consecutive_failures, cs.max_consecutive_failures, cs.expires_at_ms,
              cs.next_run_at_ms, cs.last_run_at_ms, cs.last_run_status, cs.stopped_reason,
              cs.stopped_evidence, cs.stopped_by, cs.stopped_at_ms, cs.created_at_ms, cs.updated_at_ms,
              cs.delegated, cs.respect_quiet_hours, cs.last_tick_at_ms,
              s.name AS session_name, s.project_id AS session_project_id, s.agent_id AS session_agent_id
       FROM chat_schedules cs
       LEFT JOIN sessions s ON s.conversation_id = cs.conversation_id
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY CASE cs.status
                  WHEN 'active' THEN 0
                  WHEN 'draft' THEN 1
                  WHEN 'paused' THEN 2
                  ELSE 3
                END,
                COALESCE(cs.next_run_at_ms, 9223372036854775807) ASC,
                cs.updated_at_ms DESC
       LIMIT 200`,
    )
    .all(...params) as ChatScheduleOverviewRow[];
  return rows.map((row) => ({
    ...rowToSchedule(row),
    ...(row.session_name?.trim() ? { conversationName: row.session_name.trim() } : {}),
    ...(row.session_project_id?.trim() ? { projectId: row.session_project_id.trim() } : {}),
    ...(row.session_agent_id?.trim() ? { agentId: row.session_agent_id.trim() } : {}),
  }));
}

export function listActiveChatSchedules(): ChatSchedule[] {
  const rows = getSqliteDatabase()
    .prepare(`${SCHEDULE_SELECT} WHERE status = 'active' ORDER BY next_run_at_ms ASC`)
    .all() as ChatScheduleRow[];
  return rows.map(rowToSchedule);
}

/** Batch-load active schedule summaries for a page of conversations without N+1 queries. */
export function listActiveChatSchedulesByConversation(
  conversationIds: readonly string[],
): Map<string, SessionActiveScheduleSummary> {
  const ids = [...new Set(conversationIds.filter(Boolean))];
  const summaries = new Map<string, SessionActiveScheduleSummary>();
  if (ids.length === 0) return summaries;
  const db = getSqliteDatabase();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const rows = db.prepare(
      `SELECT schedule_id, conversation_id, mode, next_run_at_ms
       FROM chat_schedules
       WHERE status = 'active' AND delegated = 1 AND conversation_id IN (${batch.map(() => '?').join(', ')})
       ORDER BY CASE WHEN mode = 'watch' THEN 0 ELSE 1 END,
                COALESCE(next_run_at_ms, 9223372036854775807) ASC,
                updated_at_ms DESC`,
    ).all(...batch) as Array<{
      schedule_id: string;
      conversation_id: string;
      mode: ChatSchedule['mode'] | null;
      next_run_at_ms: number | null;
    }>;
    for (const row of rows) {
      if (summaries.has(row.conversation_id)) continue;
      summaries.set(row.conversation_id, {
        id: row.schedule_id,
        mode: row.mode === 'direct' ? 'direct' : 'watch',
        nextRunAtMs: row.next_run_at_ms,
      });
    }
  }
  return summaries;
}

export function listDueChatSchedules(nowMs: number): ChatSchedule[] {
  const rows = getSqliteDatabase()
    .prepare(`${SCHEDULE_SELECT} WHERE status = 'active' AND next_run_at_ms IS NOT NULL AND next_run_at_ms <= ? ORDER BY next_run_at_ms ASC`)
    .all(nowMs) as ChatScheduleRow[];
  return rows.map(rowToSchedule);
}

export function saveChatSchedule(schedule: ChatSchedule): void {
  const db = getSqliteDatabase();
  db.prepare(
    `INSERT INTO chat_schedules (
      schedule_id, conversation_id, transcript_id, mode, status, prompt, watch_prompt, watcher_state,
      watcher_agent_id, watcher_model,
      schedule_json, stop_condition, busy_policy, max_runs, run_count, skip_count,
      consecutive_failures, max_consecutive_failures, expires_at_ms, next_run_at_ms,
      last_run_at_ms, last_run_status, stopped_reason, stopped_evidence, stopped_by,
      stopped_at_ms, created_at_ms, updated_at_ms, delegated, respect_quiet_hours, last_tick_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(schedule_id) DO UPDATE SET
      conversation_id = excluded.conversation_id,
      transcript_id = excluded.transcript_id,
      mode = excluded.mode,
      status = excluded.status,
      prompt = excluded.prompt,
      watch_prompt = excluded.watch_prompt,
      watcher_state = excluded.watcher_state,
      watcher_agent_id = excluded.watcher_agent_id,
      watcher_model = excluded.watcher_model,
      schedule_json = excluded.schedule_json,
      stop_condition = excluded.stop_condition,
      busy_policy = excluded.busy_policy,
      max_runs = excluded.max_runs,
      run_count = excluded.run_count,
      skip_count = excluded.skip_count,
      consecutive_failures = excluded.consecutive_failures,
      max_consecutive_failures = excluded.max_consecutive_failures,
      expires_at_ms = excluded.expires_at_ms,
      next_run_at_ms = excluded.next_run_at_ms,
      last_run_at_ms = excluded.last_run_at_ms,
      last_run_status = excluded.last_run_status,
      stopped_reason = excluded.stopped_reason,
      stopped_evidence = excluded.stopped_evidence,
      stopped_by = excluded.stopped_by,
      stopped_at_ms = excluded.stopped_at_ms,
      updated_at_ms = excluded.updated_at_ms,
      delegated = excluded.delegated,
      respect_quiet_hours = excluded.respect_quiet_hours,
      last_tick_at_ms = excluded.last_tick_at_ms`,
  ).run(
    schedule.id,
    schedule.conversationId,
    schedule.transcriptId,
    schedule.mode,
    schedule.status,
    schedule.prompt,
    schedule.watchPrompt ?? null,
    schedule.watcherState ?? null,
    schedule.watcherAgentId ?? null,
    schedule.watcherModel ?? null,
    JSON.stringify(schedule.schedule),
    schedule.stopCondition ?? null,
    schedule.busyPolicy,
    schedule.maxRuns ?? null,
    schedule.runCount,
    schedule.skipCount,
    schedule.consecutiveFailures,
    schedule.maxConsecutiveFailures,
    schedule.expiresAtMs ?? null,
    schedule.nextRunAtMs ?? null,
    schedule.lastRunAtMs ?? null,
    schedule.lastRunStatus ?? null,
    schedule.stoppedReason ?? null,
    schedule.stoppedEvidence ?? null,
    schedule.stoppedBy ?? null,
    schedule.stoppedAtMs ?? null,
    schedule.createdAtMs,
    schedule.updatedAtMs,
    schedule.delegated === false ? 0 : 1,
    schedule.respectQuietHours ? 1 : 0,
    schedule.lastTickAtMs ?? null,
  );
}

export function deleteChatScheduleRecord(scheduleId: string): boolean {
  const result = getSqliteDatabase()
    .prepare('DELETE FROM chat_schedules WHERE schedule_id = ?')
    .run(scheduleId);
  return Number(result.changes) > 0;
}

export function saveChatScheduleRun(run: ChatScheduleRun): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(
      `INSERT OR REPLACE INTO chat_schedule_runs (
        run_id, schedule_id, conversation_id, round_number, status, decision, skip_reason,
        session_input_id, agent_run_id, stopped_schedule, stop_reason, stop_evidence,
        watcher_summary, summary, error, triggered_at_ms, finished_at_ms, governance_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.scheduleId,
      run.conversationId,
      run.roundNumber,
      run.status,
      run.decision ?? null,
      run.skipReason ?? null,
      run.sessionInputId ?? null,
      run.agentRunId ?? null,
      run.stoppedSchedule ? 1 : 0,
      run.stopReason ?? null,
      run.stopEvidence ?? null,
      run.watcherSummary ?? null,
      run.summary ?? null,
      run.error ?? null,
      run.triggeredAtMs,
      run.finishedAtMs ?? null,
      run.governanceReason ?? null,
    );
    db.prepare(
      `DELETE FROM chat_schedule_runs
       WHERE schedule_id = ?
         AND run_id NOT IN (
           SELECT run_id FROM chat_schedule_runs
           WHERE schedule_id = ?
           ORDER BY triggered_at_ms DESC
           LIMIT ?
         )`,
    ).run(run.scheduleId, run.scheduleId, MAX_RUNS_PER_SCHEDULE);
  });
}

export function listChatScheduleRuns(scheduleId: string, limit = 25): ChatScheduleRun[] {
  const rows = getSqliteDatabase()
    .prepare(`${RUN_SELECT} WHERE schedule_id = ? ORDER BY triggered_at_ms DESC LIMIT ?`)
    .all(scheduleId, Math.max(1, Math.min(limit, MAX_RUNS_PER_SCHEDULE))) as ChatScheduleRunRow[];
  return rows.map(rowToRun);
}

export function listChatScheduleRunsForConversation(conversationId: string, limit = 50): ChatScheduleRun[] {
  const rows = getSqliteDatabase()
    .prepare(`${RUN_SELECT} WHERE conversation_id = ? ORDER BY triggered_at_ms DESC LIMIT ?`)
    .all(conversationId, Math.max(1, Math.min(limit, MAX_RUNS_PER_SCHEDULE))) as ChatScheduleRunRow[];
  return rows.map(rowToRun);
}

export function listRunningChatScheduleRuns(): ChatScheduleRun[] {
  const rows = getSqliteDatabase()
    .prepare(`${RUN_SELECT} WHERE status = 'running' ORDER BY triggered_at_ms ASC`)
    .all() as ChatScheduleRunRow[];
  return rows.map(rowToRun);
}

export function findChatScheduleRunBySessionInput(
  conversationId: string,
  sessionInputId?: string,
  agentRunId?: string,
): ChatScheduleRun | null {
  const db = getSqliteDatabase();
  let row: ChatScheduleRunRow | undefined;
  if (sessionInputId) {
    row = db
      .prepare(`${RUN_SELECT} WHERE conversation_id = ? AND session_input_id = ? AND status = 'running' ORDER BY triggered_at_ms DESC LIMIT 1`)
      .get(conversationId, sessionInputId) as ChatScheduleRunRow | undefined;
  }
  if (!row && agentRunId) {
    row = db
      .prepare(`${RUN_SELECT} WHERE conversation_id = ? AND agent_run_id = ? AND status = 'running' ORDER BY triggered_at_ms DESC LIMIT 1`)
      .get(conversationId, agentRunId) as ChatScheduleRunRow | undefined;
  }
  return row ? rowToRun(row) : null;
}

export function findRunningChatScheduleRunForSchedule(scheduleId: string): ChatScheduleRun | null {
  const row = getSqliteDatabase()
    .prepare(`${RUN_SELECT} WHERE schedule_id = ? AND status = 'running' ORDER BY triggered_at_ms DESC LIMIT 1`)
    .get(scheduleId) as ChatScheduleRunRow | undefined;
  return row ? rowToRun(row) : null;
}
