import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { currentOperationId } from '../infra/operation-context.js';

import type {
  ActorRef,
  Task,
  TaskAcceptancePolicy,
  TaskContract,
  TaskDelegationPolicy,
  TaskPhase,
  TaskPriority,
  TaskResolution,
  TaskResultPolicy,
  TaskPhaseChange,
  TaskChangeSource,
} from '@xopcai/gateway-contract';

import { buildGlobalSearchFtsQuery, buildTrigramSearchQuery } from '../storage/sqlite/fts.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { resourceScopePredicate, type ResourceRestriction } from '../storage/sqlite/resource-scope.js';
import { delegatedRunText } from './delegated-run-result.js';
import { durableTaskSqlClause } from './task-visibility.js';

export type TaskExecutionSource = 'chat' | 'cli' | 'cron' | 'channel' | 'api';
export type TaskUiLocale = 'en' | 'zh';
export type TaskAggregate = Task;

type TaskListQuery = { resourceRestriction?: ResourceRestriction; search?: string; phase?: TaskPhase; excludeClosed?: boolean; excludeEphemeral?: boolean; includeUndelegated?: boolean; priority?: TaskPriority; projectId?: string; limit?: number; offset?: number; order?: 'recent' | 'board' };

function taskListFilter(input: TaskListQuery): { where: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (!input.includeUndelegated) {
    clauses.push('tasks.delegated = 1');
  }
  if (input.resourceRestriction) {
    const restriction = resourceScopePredicate('task', input.resourceRestriction);
    clauses.push(restriction.sql);
    params.push(...restriction.params);
  }
  if (input.excludeClosed) clauses.push("phase != 'closed'");
  if (input.excludeEphemeral) clauses.push(durableTaskSqlClause('tasks'));
  for (const [column, value] of [['phase', input.phase], ['priority', input.priority], ['project_id', input.projectId]]) {
    if (value) { clauses.push(`${column} = ?`); params.push(value); }
  }
  if (input.search?.trim()) {
    const rawSearch = input.search.trim();
    const ftsQuery = buildGlobalSearchFtsQuery(rawSearch, 'and');
    const trigramQuery = buildTrigramSearchQuery(rawSearch);
    const matchClauses: string[] = [];
    if (ftsQuery) {
      matchClauses.push(
        `tasks.task_id IN (SELECT d.entity_id FROM global_search_fts JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid WHERE global_search_fts MATCH ? AND d.kind = 'task')`,
      );
      params.push(ftsQuery);
    }
    if (trigramQuery) {
      matchClauses.push(
        `tasks.task_id IN (SELECT d.entity_id FROM global_search_trigram JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid WHERE global_search_trigram MATCH ? AND d.kind = 'task')`,
      );
      params.push(trigramQuery);
    }
    if (matchClauses.length > 0) {
      clauses.push(`(${matchClauses.join(' OR ')})`);
    } else {
      clauses.push(`(instr(lower(title), lower(?)) > 0
        OR EXISTS (SELECT 1 FROM task_contracts c WHERE c.task_id = tasks.task_id
          AND c.version = tasks.latest_contract_version
          AND (instr(lower(c.objective), lower(?)) > 0 OR instr(lower(coalesce(c.brief, '')), lower(?)) > 0)))`);
      params.push(rawSearch, rawSearch, rawSearch);
    }
  }
  return { where: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

type TaskRow = {
  task_id: string;
  creation_idempotency_key: string | null;
  project_id: string | null;
  milestone_id: string | null;
  parent_task_id: string | null;
  title: string;
  phase: TaskPhase;
  resolution: TaskResolution | null;
  priority: TaskPriority;
  due_at: number | null;
  owner_id: string | null;
  delegate_agent_id: string | null;
  source: string;
  locale: TaskUiLocale | null;
  latest_contract_version: number;
  board_rank: number;
  version: number;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
};

type TaskContractRow = {
  task_id: string;
  version: number;
  objective: string;
  brief: string | null;
  result_policy: TaskResultPolicy;
  expected_outputs_json: string;
  acceptance_criteria_json: string;
  constraints_json: string;
  approval_required_json: string;
  assumptions_json: string;
  risks_json: string;
  acceptance_policy: TaskAcceptancePolicy;
  output_destinations_json: string;
  delegation_policy_json: string | null;
  created_by_json: string;
  created_at: number;
};

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function contractFromRow(row: TaskContractRow): TaskContract {
  return {
    taskId: row.task_id,
    version: row.version,
    objective: row.objective,
    ...(row.brief ? { brief: row.brief } : {}),
    resultPolicy: row.result_policy,
    expectedOutputs: parseJson<string[]>(row.expected_outputs_json),
    acceptanceCriteria: parseJson<string[]>(row.acceptance_criteria_json),
    constraints: parseJson<string[]>(row.constraints_json),
    approvalRequired: parseJson<string[]>(row.approval_required_json),
    assumptions: parseJson<string[]>(row.assumptions_json),
    risks: parseJson<string[]>(row.risks_json),
    acceptancePolicy: row.acceptance_policy,
    outputDestinations: parseJson<Array<Record<string, unknown>>>(row.output_destinations_json),
    ...(row.delegation_policy_json
      ? { delegationPolicy: parseJson<TaskDelegationPolicy>(row.delegation_policy_json) }
      : {}),
    createdBy: parseJson<ActorRef>(row.created_by_json),
    createdAt: row.created_at,
  };
}

function taskFromRow(row: TaskRow, contract?: TaskContract): TaskAggregate {
  return {
    id: row.task_id,
    title: row.title,
    ...(contract?.brief ? { body: contract.brief } : {}),
    phase: row.phase,
    ...(row.resolution ? { resolution: row.resolution } : {}),
    priority: row.priority,
    ...(row.due_at === null ? {} : { dueAt: row.due_at }),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.milestone_id ? { milestoneId: row.milestone_id } : {}),
    ...(row.parent_task_id ? { parentTaskId: row.parent_task_id } : {}),
    ...(row.owner_id ? { ownerId: row.owner_id } : {}),
    ...(row.delegate_agent_id ? { delegateAgentId: row.delegate_agent_id } : {}),
    source: row.source,
    ...(row.locale ? { locale: row.locale } : {}),
    latestContractVersion: row.latest_contract_version,
    boardRank: row.board_rank,
    version: row.version,
    ...(contract ? { contract } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.closed_at === null ? {} : { closedAt: row.closed_at }),
  };
}

export interface TaskCreateInput {
  id?: string;
  idempotencyKey?: string;
  title: string;
  body?: string;
  phase?: Extract<TaskPhase, 'backlog' | 'ready'>;
  projectId?: string;
  milestoneId?: string;
  parentTaskId?: string;
  priority?: TaskPriority;
  dueAt?: number;
  ownerId?: string;
  delegateAgentId?: string;
  source?: TaskExecutionSource;
  locale?: TaskUiLocale;
  objective: string;
  resultPolicy?: TaskResultPolicy;
  expectedOutputs?: string[];
  acceptanceCriteria?: string[];
  constraints?: string[];
  approvalRequired?: string[];
  assumptions?: string[];
  risks?: string[];
  acceptancePolicy?: TaskAcceptancePolicy;
  outputDestinations?: Array<Record<string, unknown>>;
  delegationPolicy?: TaskDelegationPolicy;
  createdBy?: ActorRef;
  now?: number;
}

export class TaskRepository {
  create(input: TaskCreateInput): TaskAggregate {
    const title = input.title.trim();
    const objective = input.objective.trim();
    if (!title) throw new Error('Task title is required');
    if (!objective) throw new Error('Task objective is required');
    const id = input.id ?? randomUUID();
    const now = input.now ?? Date.now();
    runSqliteWriteTransaction((db) => {
      const phase = input.phase ?? 'backlog';
      const boardRank = Number((db.prepare(
        'SELECT COALESCE(MAX(board_rank), 0) + 1024 AS board_rank FROM tasks WHERE project_id IS ? AND phase = ?',
      ).get(input.projectId ?? null, phase) as { board_rank: number }).board_rank);
      db.prepare(
        `INSERT INTO tasks (
          task_id, creation_idempotency_key, project_id, milestone_id, parent_task_id,
          title, phase, priority, due_at, owner_id, delegate_agent_id,
          source, locale, latest_contract_version, board_rank, version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`,
      ).run(
        id,
        input.idempotencyKey ?? null,
        input.projectId ?? null,
        input.milestoneId ?? null,
        input.parentTaskId ?? null,
        title,
        phase,
        input.priority ?? 'normal',
        input.dueAt ?? null,
        input.ownerId ?? null,
        input.delegateAgentId ?? null,
        input.source ?? 'api',
        input.locale ?? null,
        boardRank,
        now,
        now,
      );
      this.insertContract(db, {
        taskId: id,
        version: 1,
        objective,
        brief: input.body?.trim() || undefined,
        resultPolicy: input.resultPolicy ?? 'standard',
        expectedOutputs: input.expectedOutputs ?? [],
        acceptanceCriteria: input.acceptanceCriteria ?? [],
        constraints: input.constraints ?? [],
        approvalRequired: input.approvalRequired ?? [],
        assumptions: input.assumptions ?? [],
        risks: input.risks ?? [],
        acceptancePolicy: input.acceptancePolicy ?? 'verified_auto',
        outputDestinations: input.outputDestinations ?? [],
        ...(input.delegationPolicy ? { delegationPolicy: input.delegationPolicy } : {}),
        createdBy: input.createdBy ?? { kind: 'system' },
        createdAt: now,
      });
    });
    return this.require(id);
  }

  get(id: string): TaskAggregate | undefined {
    const row = getSqliteDatabase().prepare(
      'SELECT * FROM tasks WHERE task_id = ?',
    ).get(id) as TaskRow | undefined;
    return row ? taskFromRow(row, this.getContract(id, row.latest_contract_version)) : undefined;
  }

  require(id: string): TaskAggregate {
    const task = this.get(id);
    if (!task) throw new Error(`Task not found: ${id}`);
    return task;
  }

  getByIdempotencyKey(key: string): TaskAggregate | undefined {
    const row = getSqliteDatabase().prepare(
      'SELECT * FROM tasks WHERE creation_idempotency_key = ?',
    ).get(key) as TaskRow | undefined;
    return row ? taskFromRow(row, this.getContract(row.task_id, row.latest_contract_version)) : undefined;
  }

  list(input: TaskListQuery = {}): TaskAggregate[] {
    const { where, params } = taskListFilter(input);
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    params.push(limit, Math.max(0, Math.floor(input.offset ?? 0)));
    const rows = getSqliteDatabase().prepare(
      `SELECT * FROM tasks${where}
       ORDER BY ${input.order === 'board'
        ? 'board_rank ASC, created_at ASC, task_id ASC'
        : 'updated_at DESC, task_id ASC'} LIMIT ? OFFSET ?`,
    ).all(...params) as TaskRow[];
    return rows.map((row) => taskFromRow(
      row,
      this.getContract(row.task_id, row.latest_contract_version),
    ));
  }

  count(input: TaskListQuery = {}): number {
    const { where, params } = taskListFilter(input);
    return (getSqliteDatabase().prepare(`SELECT count(*) AS total FROM tasks${where}`).get(...params) as { total: number }).total;
  }

  listByProject(projectId: string, limit = 50): TaskAggregate[] {
    return this.list({ projectId, limit, order: 'board' });
  }

  listChildren(parentTaskId: string, limit = 50): TaskAggregate[] {
    const rows = getSqliteDatabase().prepare(
      `SELECT * FROM tasks WHERE parent_task_id = ? AND delegated = 1
       ORDER BY CASE WHEN phase = 'closed' THEN 1 ELSE 0 END ASC, board_rank ASC, created_at ASC, task_id ASC
       LIMIT ?`,
    ).all(parentTaskId, Math.max(1, Math.min(200, Math.floor(limit)))) as TaskRow[];
    return rows.map((row) => taskFromRow(
      row,
      this.getContract(row.task_id, row.latest_contract_version),
    ));
  }

  getContract(taskId: string, version?: number): TaskContract | undefined {
    const row = (version === undefined
      ? getSqliteDatabase().prepare(
        'SELECT * FROM task_contracts WHERE task_id = ? ORDER BY version DESC LIMIT 1',
      ).get(taskId)
      : getSqliteDatabase().prepare(
        'SELECT * FROM task_contracts WHERE task_id = ? AND version = ?',
      ).get(taskId, version)) as TaskContractRow | undefined;
    return row ? contractFromRow(row) : undefined;
  }

  getInitialObjective(taskId: string, db: DatabaseSync = getSqliteDatabase()): string | undefined {
    const row = db.prepare(
      'SELECT objective FROM task_contracts WHERE task_id = ? ORDER BY version LIMIT 1',
    ).get(taskId) as { objective: string } | undefined;
    return row?.objective;
  }

  getResolutionAndContractState(
    taskId: string,
    db: DatabaseSync = getSqliteDatabase(),
  ): { version: number; resolution: TaskResolution | null; latestContractVersion: number } | undefined {
    const row = db.prepare(
      'SELECT version, resolution, latest_contract_version FROM tasks WHERE task_id = ?',
    ).get(taskId) as { version: number; resolution: TaskResolution | null; latest_contract_version: number } | undefined;
    if (!row) return undefined;
    return {
      version: row.version,
      resolution: row.resolution,
      latestContractVersion: row.latest_contract_version,
    };
  }

  assignDelegateAgent(
    taskId: string,
    expectedVersion: number,
    delegateAgentId: string,
    now = Date.now(),
    db: DatabaseSync = getSqliteDatabase(),
  ): boolean {
    const result = db.prepare(
      'UPDATE tasks SET delegate_agent_id = ?, version = version + 1, updated_at = ? WHERE task_id = ? AND version = ?',
    ).run(delegateAgentId, now, taskId, expectedVersion);
    return result.changes > 0;
  }

  update(taskId: string, patch: {
    expectedVersion: number;
    title?: string;
    body?: string | null;
    projectId?: string | null;
    milestoneId?: string | null;
    parentTaskId?: string | null;
    priority?: TaskPriority;
    dueAt?: number | null;
    ownerId?: string | null;
    now?: number;
    actor?: ActorRef;
  }): TaskAggregate | undefined {
    const current = this.get(taskId);
    if (!current || current.version !== patch.expectedVersion) return undefined;
    const title = patch.title === undefined ? current.title : patch.title.trim();
    if (!title) throw new Error('Task title is required');
    const now = Math.max(patch.now ?? Date.now(), current.updatedAt + 1);
    const spec = current.contract;
    const brief = patch.body === undefined ? spec?.brief : patch.body?.trim() || undefined;
    const changedBrief = spec && brief !== spec.brief;
    const specVersion = current.latestContractVersion + Number(Boolean(changedBrief));
    return runSqliteWriteTransaction((db) => {
      if (changedBrief && db.prepare(`SELECT 1 FROM task_runs WHERE task_id = ? AND started_at IS NOT NULL
        AND status IN ('running', 'waiting', 'verifying') LIMIT 1`).get(taskId)) return undefined;
      const result = db.prepare(
        `UPDATE tasks SET title = ?, project_id = ?, milestone_id = ?,
         parent_task_id = ?, priority = ?, due_at = ?, owner_id = ?,
         latest_contract_version = ?, version = version + 1, updated_at = ?
         WHERE task_id = ? AND version = ?`,
      ).run(
        title,
        patch.projectId === undefined ? current.projectId ?? null : patch.projectId,
        patch.milestoneId === undefined ? current.milestoneId ?? null : patch.milestoneId,
        patch.parentTaskId === undefined ? current.parentTaskId ?? null : patch.parentTaskId,
        patch.priority ?? current.priority,
        patch.dueAt === undefined ? current.dueAt ?? null : patch.dueAt,
        patch.ownerId === undefined ? current.ownerId ?? null : patch.ownerId,
        specVersion,
        now,
        taskId,
        patch.expectedVersion,
      );
      if (result.changes === 0) return undefined;
      if (changedBrief) this.insertContract(db, { ...spec, version: specVersion, brief, createdBy: patch.actor ?? { kind: 'user' }, createdAt: now });
      return this.get(taskId);
    });
  }

  setLifecycle(input: {
    taskId: string;
    expectedVersion: number;
    phase: TaskPhase;
    resolution?: TaskResolution;
    now?: number;
    actor?: ActorRef;
    source?: TaskChangeSource;
    operationId?: string;
    runId?: string;
    manual?: boolean;
  }): TaskAggregate | undefined {
    if ((input.phase === 'closed') !== Boolean(input.resolution)) {
      throw new Error('Closed tasks require a resolution and open tasks cannot have one');
    }
    return runSqliteWriteTransaction((db) => {
      const current = this.get(input.taskId);
      if (!current || current.version !== input.expectedVersion) return undefined;
      if (current.phase === input.phase && current.resolution === input.resolution) return current;
      const now = Math.max(input.now ?? Date.now(), current.updatedAt + 1);
      const boardRank = current.phase === input.phase
        ? current.boardRank
        : Number((db.prepare(
          'SELECT COALESCE(MAX(board_rank), 0) + 1024 AS board_rank FROM tasks WHERE project_id IS ? AND phase = ?',
        ).get(current.projectId ?? null, input.phase) as { board_rank: number }).board_rank);
      const result = db.prepare(
        `UPDATE tasks SET phase = ?, resolution = ?, closed_at = ?, board_rank = ?,
         version = version + 1, updated_at = ?, manual_phase_revision = manual_phase_revision + ?
         WHERE task_id = ? AND version = ?`,
      ).run(input.phase, input.resolution ?? null, input.phase === 'closed' ? now : null,
        boardRank, now, input.manual ? 1 : 0, input.taskId, input.expectedVersion);
      if (result.changes === 0) return undefined;
      db.prepare(`INSERT INTO task_phase_changes (id, task_id, from_phase, to_phase,
        from_resolution, to_resolution, actor_json, source, operation_id, run_id, task_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), current.id, current.phase, input.phase, current.resolution ?? null,
          input.resolution ?? null, JSON.stringify(input.actor ?? { kind: 'system' }), input.source ?? 'runtime',
          input.operationId ?? currentOperationId() ?? null, input.runId ?? null, current.version + 1, now);
      return this.get(input.taskId);
    });
  }

  phaseChanges(taskId: string): TaskPhaseChange[] {
    return getSqliteDatabase().prepare(`SELECT * FROM task_phase_changes WHERE task_id = ? ORDER BY task_version`)
      .all(taskId).map(row => ({
        id: String(row.id), taskId: String(row.task_id), fromPhase: row.from_phase as TaskPhase,
        toPhase: row.to_phase as TaskPhase,
        ...(row.from_resolution ? { fromResolution: row.from_resolution as TaskResolution } : {}),
        ...(row.to_resolution ? { toResolution: row.to_resolution as TaskResolution } : {}),
        actor: JSON.parse(String(row.actor_json)) as ActorRef, source: row.source as TaskChangeSource,
        ...(row.operation_id ? { operationId: String(row.operation_id) } : {}),
        ...(row.run_id ? { runId: String(row.run_id) } : {}),
        taskVersion: Number(row.task_version), createdAt: Number(row.created_at),
      }));
  }

  /** A new explicit execution authorizes automation for the current manual revision. */
  authorizeAutomaticPhase(taskId: string, db: DatabaseSync = getSqliteDatabase()): void {
    db.prepare('UPDATE tasks SET automatic_phase_revision = manual_phase_revision WHERE task_id = ?').run(taskId);
  }

  automaticStartAllowed(taskId: string): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM tasks
      WHERE task_id = ? AND manual_phase_revision = automatic_phase_revision`).get(taskId));
  }

  runPhaseUnchanged(taskId: string, runId: string): boolean {
    return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM tasks t JOIN task_runs r ON r.task_id = t.task_id
      WHERE t.task_id = ? AND r.run_id = ? AND t.manual_phase_revision = r.manual_phase_revision`).get(taskId, runId));
  }

  reorder(input: {
    taskId: string;
    expectedVersion: number;
    beforeTaskId?: string | null;
    now?: number;
  }): TaskAggregate | undefined {
    const current = this.get(input.taskId);
    if (!current || current.version !== input.expectedVersion) return undefined;
    const before = input.beforeTaskId
      ? this.get(input.beforeTaskId)
      : undefined;
    if (input.beforeTaskId && (!before
      || before.id === current.id
      || before.projectId !== current.projectId
      || before.phase !== current.phase)) {
      throw new Error('Board position target must be another task in the same project phase');
    }
    const now = Math.max(input.now ?? Date.now(), current.updatedAt + 1);
    return runSqliteWriteTransaction((db) => {
      const rows = db.prepare(
        `SELECT task_id FROM tasks
         WHERE project_id IS ? AND phase = ? AND task_id <> ?
         ORDER BY board_rank ASC, created_at ASC, task_id ASC`,
      ).all(current.projectId ?? null, current.phase, current.id) as Array<{ task_id: string }>;
      const ids = rows.map((row) => row.task_id);
      const insertAt = before ? ids.indexOf(before.id) : ids.length;
      ids.splice(insertAt, 0, current.id);
      const updateRank = db.prepare('UPDATE tasks SET board_rank = ? WHERE task_id = ?');
      ids.forEach((id, index) => updateRank.run((index + 1) * 1024, id));
      const result = db.prepare(
        `UPDATE tasks SET version = version + 1, updated_at = ?
         WHERE task_id = ? AND version = ?`,
      ).run(now, current.id, current.version);
      return result.changes === 0 ? undefined : this.get(current.id);
    });
  }

  reviseContract(input: {
    taskId: string;
    objective: string;
    brief?: string | null;
    expectedOutputs: string[];
    acceptanceCriteria: string[];
    constraints: string[];
    approvalRequired: string[];
    assumptions: string[];
    risks: string[];
    acceptancePolicy: TaskAcceptancePolicy;
    outputDestinations: Array<Record<string, unknown>>;
    delegationPolicy?: TaskDelegationPolicy | null;
    createdBy: ActorRef;
    expectedVersion: number;
    now?: number;
  }): TaskAggregate | undefined {
    const current = this.get(input.taskId);
    if (!current || current.version !== input.expectedVersion) return undefined;
    const objective = input.objective.trim();
    if (!objective) throw new Error('Task objective is required');
    const now = Math.max(input.now ?? Date.now(), current.updatedAt + 1);
    const contractVersion = current.latestContractVersion + 1;
    const delegationPolicy = input.delegationPolicy === undefined
      ? current.contract?.delegationPolicy
      : input.delegationPolicy ?? undefined;
    return runSqliteWriteTransaction((db) => {
      this.insertContract(db, {
        taskId: input.taskId,
        version: contractVersion,
        objective,
        brief: input.brief === undefined ? current.contract?.brief : input.brief?.trim() || undefined,
        resultPolicy: current.contract?.resultPolicy ?? 'standard',
        expectedOutputs: input.expectedOutputs,
        acceptanceCriteria: input.acceptanceCriteria,
        constraints: input.constraints,
        approvalRequired: input.approvalRequired,
        assumptions: input.assumptions,
        risks: input.risks,
        acceptancePolicy: input.acceptancePolicy,
        outputDestinations: input.outputDestinations,
        ...(delegationPolicy ? { delegationPolicy } : {}),
        createdBy: input.createdBy,
        createdAt: now,
      });
      const result = db.prepare(
        `UPDATE tasks SET latest_contract_version = ?, version = version + 1, updated_at = ?
         WHERE task_id = ? AND version = ?`,
      ).run(contractVersion, now, input.taskId, input.expectedVersion);
      return result.changes === 0 ? undefined : this.get(input.taskId);
    });
  }

  delete(taskId: string): boolean {
    return runSqliteWriteTransaction((db) => {
      const task = db.prepare(
        'SELECT project_id, version FROM tasks WHERE task_id = ?',
      ).get(taskId) as { project_id: string | null; version: number } | undefined;
      if (!task) return false;
      const runIds = (db.prepare(
        'SELECT run_id FROM task_runs WHERE task_id = ?',
      ).all(taskId) as Array<{ run_id: string }>).map((row) => row.run_id);
      db.prepare(
        `DELETE FROM context_edges WHERE owner_kind = 'task' AND owner_id = ?`,
      ).run(taskId);
      db.prepare(
        `DELETE FROM command_deduplication WHERE subject_kind = 'task' AND subject_id = ?`,
      ).run(taskId);
      db.prepare(
        `DELETE FROM domain_outbox WHERE subject_kind = 'task' AND subject_id = ?`,
      ).run(taskId);
      const deleted = db.prepare('DELETE FROM tasks WHERE task_id = ?').run(taskId).changes > 0;
      db.prepare(
        `DELETE FROM context_snapshots WHERE owner_kind = 'task' AND owner_id = ?`,
      ).run(taskId);
      for (const runId of runIds) delegatedRunText.delete(runId);
      if (runIds.length > 0) {
        db.prepare(
          `DELETE FROM context_snapshots
           WHERE owner_kind = 'task_run' AND owner_id IN (SELECT value FROM json_each(?))`,
        ).run(JSON.stringify(runIds));
      }
      const deletedAt = Date.now();
      db.prepare(
        `INSERT INTO domain_outbox (
          event_id, event_type, subject_kind, subject_id, correlation_id,
          payload_json, created_at, operation_id
        ) VALUES (?, 'task.deleted.v1', 'task', ?, ?, ?, ?, ?)`,
      ).run(
        randomUUID(),
        taskId,
        randomUUID(),
        JSON.stringify({
          taskId,
          ...(task.project_id ? { projectId: task.project_id } : {}),
          deletedAt,
          version: task.version + 1,
        }),
        deletedAt,
        currentOperationId() ?? null,
      );
      return deleted;
    });
  }

  private insertContract(db: ReturnType<typeof getSqliteDatabase>, contract: TaskContract): void {
    db.prepare(
      `INSERT INTO task_contracts (
        task_id, version, objective, brief, result_policy, expected_outputs_json, acceptance_criteria_json,
        constraints_json, approval_required_json, assumptions_json, risks_json,
        acceptance_policy, output_destinations_json, delegation_policy_json, created_by_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      contract.taskId,
      contract.version,
      contract.objective,
      contract.brief ?? null,
      contract.resultPolicy,
      JSON.stringify(contract.expectedOutputs),
      JSON.stringify(contract.acceptanceCriteria),
      JSON.stringify(contract.constraints),
      JSON.stringify(contract.approvalRequired),
      JSON.stringify(contract.assumptions),
      JSON.stringify(contract.risks),
      contract.acceptancePolicy,
      JSON.stringify(contract.outputDestinations),
      contract.delegationPolicy ? JSON.stringify(contract.delegationPolicy) : null,
      JSON.stringify(contract.createdBy),
      contract.createdAt,
    );
  }
}
