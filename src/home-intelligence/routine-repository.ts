import type { DatabaseSync } from 'node:sqlite';

import type { Routine } from '@xopcai/gateway-contract';

import type { HomePrincipal } from './repository.js';

export type RoutineRow = {
  id: string;
  topic_id: string;
  owner_id: string;
  workspace_id: string;
  source_conversation_id: string;
  project_id: string | null;
  agent_id: string;
  title: string;
  status: Routine['status'];
  revision: number;
  adopted_version: number;
  automation_id: string;
  trial_task_id: string;
  contract_json: string;
  context_json: string;
  valid_until: number;
  created_at: number;
};

export type RoutineMethodRow = {
  routine_id: string;
  version: number;
  base_version: number | null;
  additions_json: string;
  feedback_ids_json: string;
  content_hash: string;
  status: Routine['methods'][number]['status'];
  validation_task_id: string | null;
  validation_contract_hash: string | null;
  created_at: number;
};

export class ObservationRoutineRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly principal: HomePrincipal,
  ) {}

  findById(id: string): RoutineRow | undefined {
    return this.db.prepare(
      'SELECT * FROM observation_routines WHERE id=? AND owner_id=? AND workspace_id=?',
    ).get(id, this.principal.ownerId, this.principal.workspaceId) as RoutineRow | undefined;
  }

  findMethod(routineId: string, version: number): RoutineMethodRow | undefined {
    return this.db.prepare(
      'SELECT * FROM observation_methods WHERE routine_id=? AND version=?',
    ).get(routineId, version) as RoutineMethodRow | undefined;
  }

  listMethods(routineId: string): RoutineMethodRow[] {
    return this.db.prepare(
      'SELECT * FROM observation_methods WHERE routine_id=? ORDER BY version DESC',
    ).all(routineId) as RoutineMethodRow[];
  }

  hasMethodContentHash(routineId: string, contentHash: string): boolean {
    return Boolean(
      this.db.prepare(
        'SELECT 1 FROM observation_methods WHERE routine_id=? AND content_hash=?',
      ).get(routineId, contentHash),
    );
  }

  getNextMethodVersion(routineId: string): number {
    const row = this.db.prepare(
      'SELECT MAX(version) AS n FROM observation_methods WHERE routine_id=?',
    ).get(routineId) as { n: number };
    return row.n + 1;
  }

  insertApprovedBaselineMethod(
    routineId: string,
    baselineFeedbackIds: readonly string[],
    contentHash: string,
    createdAt: number,
  ): void {
    this.db.prepare(
      "INSERT INTO observation_methods VALUES (?,1,NULL,'[]',?,?,'approved',NULL,NULL,?)",
    ).run(routineId, JSON.stringify(baselineFeedbackIds), contentHash, createdAt);
  }

  insertCandidateMethod(input: {
    routineId: string;
    version: number;
    baseVersion: number;
    additions: readonly string[];
    feedbackIds: readonly string[];
    contentHash: string;
    createdAt: number;
  }): void {
    this.db.prepare(
      "INSERT INTO observation_methods VALUES (?,?,?,?,?,?,'candidate',NULL,NULL,?)",
    ).run(
      input.routineId,
      input.version,
      input.baseVersion,
      JSON.stringify(input.additions),
      JSON.stringify(input.feedbackIds),
      input.contentHash,
      input.createdAt,
    );
  }

  setMethodValidating(
    routineId: string,
    version: number,
    validationTaskId: string,
    validationContractHash: string,
  ): void {
    this.db.prepare(
      "UPDATE observation_methods SET status='validating',validation_task_id=?,validation_contract_hash=? WHERE routine_id=? AND version=?",
    ).run(validationTaskId, validationContractHash, routineId, version);
  }

  setMethodStatus(
    routineId: string,
    version: number,
    status: 'rejected' | 'approved',
  ): void {
    this.db.prepare(
      'UPDATE observation_methods SET status=? WHERE routine_id=? AND version=?',
    ).run(status, routineId, version);
  }

  findOperation(operationId: string): { request_hash: string; result_id: string } | undefined {
    return this.db.prepare(
      'SELECT * FROM observation_routine_operations WHERE owner_id=? AND workspace_id=? AND operation_id=?',
    ).get(this.principal.ownerId, this.principal.workspaceId, operationId) as
      | { request_hash: string; result_id: string }
      | undefined;
  }

  insertOperation(operationId: string, requestHash: string, resultId: string): void {
    this.db.prepare(
      'INSERT INTO observation_routine_operations VALUES (?,?,?,?,?)',
    ).run(this.principal.ownerId, this.principal.workspaceId, operationId, requestHash, resultId);
  }

  getProjectStatus(projectId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT status FROM projects WHERE project_id=?',
    ).get(projectId) as { status?: string } | undefined;
    return row?.status !== undefined ? String(row.status) : undefined;
  }

  findAdoptableTopic(
    topicId: string,
  ): { title: string; source_key: string; project_id: string | null } | undefined {
    return this.db.prepare(
      `SELECT t.* FROM home_observation_topics t JOIN home_observation_sessions s ON s.id=t.session_id
       WHERE t.id=? AND s.owner_id=? AND s.workspace_id=? AND t.excluded=0`,
    ).get(topicId, this.principal.ownerId, this.principal.workspaceId) as
      | { title: string; source_key: string; project_id: string | null }
      | undefined;
  }

  hasTrialLink(topicId: string, taskId: string): boolean {
    return Boolean(
      this.db.prepare(
        'SELECT 1 FROM home_observation_trials WHERE topic_id=? AND task_id=?',
      ).get(topicId, taskId),
    );
  }

  hasRoutineForTopic(topicId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM observation_routines WHERE topic_id=?').get(topicId),
    );
  }

  insertRoutine(input: {
    id: string;
    topicId: string;
    sourceConversationId: string;
    projectId: string | null;
    agentId: string;
    title: string;
    automationId: string;
    trialTaskId: string;
    contractJson: string;
    contextJson: string;
    validUntil: number;
    createdAt: number;
  }): void {
    this.db.prepare(
      `INSERT INTO observation_routines
       (id,topic_id,owner_id,workspace_id,source_conversation_id,project_id,agent_id,title,status,adopted_version,automation_id,trial_task_id,contract_json,context_json,valid_until,created_at)
       VALUES (?,?,?,?,?,?,?,?,'active',1,?,?,?,?,?,?)`,
    ).run(
      input.id,
      input.topicId,
      this.principal.ownerId,
      this.principal.workspaceId,
      input.sourceConversationId,
      input.projectId,
      input.agentId,
      input.title,
      input.automationId,
      input.trialTaskId,
      input.contractJson,
      input.contextJson,
      input.validUntil,
      input.createdAt,
    );
  }

  listBaselineFeedbackIds(topicId: string, projectId: string | null): string[] {
    const rows = this.db.prepare(
      `SELECT f.id FROM home_observation_feedback f JOIN home_observation_topics t ON t.id=f.topic_id
       WHERE f.status='active' AND f.scope!='once' AND (t.id=? OR (f.scope='project' AND t.project_id=?))`,
    ).all(topicId, projectId) as Array<{ id: string }>;
    return rows.map((f) => f.id);
  }

  listActiveScopedFeedbackSince(input: {
    ownerId: string;
    workspaceId: string;
    createdAt: number;
    topicId: string;
    projectId: string | null;
  }): Array<{ id: string; text: string }> {
    return this.db.prepare(
      `SELECT f.id,f.text FROM home_observation_feedback f
       JOIN home_observation_topics t ON t.id=f.topic_id JOIN home_observation_sessions s ON s.id=t.session_id
       WHERE s.owner_id=? AND s.workspace_id=? AND s.status='active' AND t.excluded=0 AND f.status='active'
       AND f.scope!='once' AND f.created_at>=? AND (t.id=? OR (f.scope='project' AND t.project_id=?)) ORDER BY f.created_at,f.id`,
    ).all(input.ownerId, input.workspaceId, input.createdAt, input.topicId, input.projectId) as Array<{
      id: string;
      text: string;
    }>;
  }

  isFeedbackActive(feedbackId: string): boolean {
    return Boolean(
      this.db.prepare(
        "SELECT 1 FROM home_observation_feedback WHERE id=? AND status='active'",
      ).get(feedbackId),
    );
  }

  listExecutions(routineId: string): Routine['executions'] {
    return this.db.prepare(
      `SELECT e.task_id AS taskId,e.automation_run_id AS runId,e.version,a.status,
       (SELECT r.completion_verdict FROM task_runs tr JOIN task_run_receipts r ON r.run_id=tr.run_id WHERE tr.task_id=e.task_id ORDER BY r.finalized_at DESC LIMIT 1) AS verdict
       FROM observation_routine_executions e JOIN automation_runs a ON a.run_id=e.automation_run_id WHERE e.routine_id=? ORDER BY e.created_at DESC LIMIT 20`,
    ).all(routineId) as Routine['executions'];
  }

  listRoutineIds(limit = 100): string[] {
    const rows = this.db.prepare(
      'SELECT id FROM observation_routines WHERE owner_id=? AND workspace_id=? ORDER BY created_at DESC LIMIT ?',
    ).all(this.principal.ownerId, this.principal.workspaceId, limit) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  listActiveRoutines(): RoutineRow[] {
    return this.db.prepare(
      "SELECT * FROM observation_routines WHERE owner_id=? AND workspace_id=? AND status!='ended'",
    ).all(this.principal.ownerId, this.principal.workspaceId) as RoutineRow[];
  }

  bumpRevision(routineId: string): void {
    this.db.prepare('UPDATE observation_routines SET revision=revision+1 WHERE id=?').run(routineId);
  }

  setValidUntil(routineId: string, validUntil: number): void {
    this.db.prepare('UPDATE observation_routines SET valid_until=? WHERE id=?').run(validUntil, routineId);
  }

  setStatus(routineId: string, status: Routine['status']): void {
    this.db.prepare('UPDATE observation_routines SET status=? WHERE id=?').run(status, routineId);
  }

  setAdoptedVersion(routineId: string, adoptedVersion: number): void {
    this.db.prepare('UPDATE observation_routines SET adopted_version=? WHERE id=?').run(adoptedVersion, routineId);
  }

  findExecutionTaskId(automationRunId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT task_id FROM observation_routine_executions WHERE automation_run_id=?',
    ).get(automationRunId) as { task_id: string } | undefined;
    return row?.task_id;
  }

  findExecutionContractHash(automationRunId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT contract_hash FROM observation_routine_executions WHERE automation_run_id=?',
    ).get(automationRunId) as { contract_hash: string } | undefined;
    return row?.contract_hash;
  }

  insertExecutionIgnore(input: {
    automationRunId: string;
    routineId: string;
    version: number;
    taskId: string;
    contractHash: string;
    createdAt: number;
  }): void {
    this.db.prepare(
      'INSERT OR IGNORE INTO observation_routine_executions VALUES (?,?,?,?,?,?)',
    ).run(
      input.automationRunId,
      input.routineId,
      input.version,
      input.taskId,
      input.contractHash,
      input.createdAt,
    );
  }

  findLatestContractRootRunId(taskId: string, contractVersion: number): string | undefined {
    const row = this.db.prepare(
      `SELECT run_id FROM task_runs WHERE task_id=? AND contract_version=? AND parent_run_id IS NULL
       ORDER BY queued_at DESC,rowid DESC LIMIT 1`,
    ).get(taskId, contractVersion) as { run_id: string } | undefined;
    return row?.run_id;
  }

  hasTerminalRun(taskId: string): boolean {
    return Boolean(
      this.db.prepare(
        "SELECT 1 FROM task_runs WHERE task_id=? AND status IN ('failed','cancelled','succeeded')",
      ).get(taskId),
    );
  }

  findLatestRootRunSummary(
    taskId: string,
  ): { run_id: string; status: string; conversation_id: string | null } | undefined {
    return this.db.prepare(
      'SELECT run_id,status,conversation_id FROM task_runs WHERE task_id=? AND parent_run_id IS NULL ORDER BY queued_at DESC,rowid DESC LIMIT 1',
    ).get(taskId) as { run_id: string; status: string; conversation_id: string | null } | undefined;
  }
}
