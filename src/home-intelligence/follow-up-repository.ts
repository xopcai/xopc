import type { DatabaseSync } from 'node:sqlite';

import type { FollowUp } from '@xopcai/gateway-contract';

import type { HomePrincipal } from './repository.js';

export type FollowUpRow = {
  id: string;
  owner_id: string;
  workspace_id: string;
  root_task_id: string;
  root_contract_hash: string;
  topic_ids_json: string;
  goal: string;
  criteria_json: string;
  locale: 'zh' | 'en';
  agent_id: string;
  status: FollowUp['status'];
  revision: number;
  next_step: string;
  waiting_for: string;
  summary: string;
  auto_continue: number;
  remaining_steps: number;
  next_sequence: number;
  stop_pending: number;
  created_at: number;
  updated_at: number;
};

export type FollowUpStepRow = {
  followup_id: string;
  sequence: number;
  task_id: string;
  action: string;
  contract_hash: string;
  source_hash: string;
  processed_run_id: string | null;
  created_at: number;
};

export class HomeFollowUpRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly principal: HomePrincipal,
  ) {}

  findById(id: string): FollowUpRow | undefined {
    return this.db.prepare(
      'SELECT * FROM home_followups WHERE id=? AND owner_id=? AND workspace_id=?',
    ).get(id, this.principal.ownerId, this.principal.workspaceId) as FollowUpRow | undefined;
  }

  listSteps(followupId: string): FollowUpStepRow[] {
    return this.db.prepare(
      'SELECT * FROM home_followup_steps WHERE followup_id=? ORDER BY sequence',
    ).all(followupId) as FollowUpStepRow[];
  }

  update(
    id: string,
    patch: Partial<Pick<FollowUpRow, 'status' | 'next_step' | 'waiting_for' | 'summary' | 'remaining_steps' | 'next_sequence' | 'stop_pending'>>,
    now = Date.now(),
  ): void {
    const entries = Object.entries(patch);
    this.db.prepare(
      `UPDATE home_followups SET ${
        entries.length ? `${entries.map(([key]) => `${key}=?`).join(',')},` : ''
      }revision=revision+1,updated_at=? WHERE id=?`,
    ).run(...entries.map(([, value]) => value!), now, id);
  }

  findOperation(operationId: string): { request_hash: string; result_id: string } | undefined {
    return this.db.prepare(
      'SELECT request_hash,result_id FROM home_followup_operations WHERE owner_id=? AND workspace_id=? AND operation_id=?',
    ).get(this.principal.ownerId, this.principal.workspaceId, operationId) as
      | { request_hash: string; result_id: string }
      | undefined;
  }

  insertOperation(operationId: string, requestHash: string, resultId: string): void {
    this.db.prepare(
      'INSERT INTO home_followup_operations VALUES (?,?,?,?,?)',
    ).run(this.principal.ownerId, this.principal.workspaceId, operationId, requestHash, resultId);
  }

  insertFollowUp(input: {
    id: string;
    rootTaskId: string;
    rootContractHash: string;
    topicIds: readonly string[];
    goal: string;
    criteria: readonly string[];
    locale: 'zh' | 'en';
    agentId: string;
    firstStep: string;
    autoContinue: boolean;
    stepBudget: number;
    now: number;
  }): void {
    this.db.prepare(
      `INSERT INTO home_followups(
        id,owner_id,workspace_id,root_task_id,root_contract_hash,topic_ids_json,goal,criteria_json,locale,agent_id,status,next_step,auto_continue,remaining_steps,created_at,updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,'review',?,?,?,?,?)`,
    ).run(
      input.id,
      this.principal.ownerId,
      this.principal.workspaceId,
      input.rootTaskId,
      input.rootContractHash,
      JSON.stringify(input.topicIds),
      input.goal,
      JSON.stringify(input.criteria),
      input.locale,
      input.agentId,
      input.firstStep,
      input.autoContinue ? 1 : 0,
      input.stepBudget,
      input.now,
      input.now,
    );
  }

  insertStep(input: {
    followupId: string;
    sequence: number;
    taskId: string;
    action: string;
    contractHash: string;
    sourceHash: string;
    createdAt: number;
  }): void {
    this.db.prepare(
      'INSERT INTO home_followup_steps VALUES (?,?,?,?,?,?,NULL,?)',
    ).run(
      input.followupId,
      input.sequence,
      input.taskId,
      input.action,
      input.contractHash,
      input.sourceHash,
      input.createdAt,
    );
  }

  markStepProcessedRun(followupId: string, sequence: number, runId: string): void {
    this.db.prepare(
      'UPDATE home_followup_steps SET processed_run_id=? WHERE followup_id=? AND sequence=?',
    ).run(runId, followupId, sequence);
  }

  listRecentIds(limit = 20): string[] {
    const rows = this.db.prepare(
      'SELECT id FROM home_followups WHERE owner_id=? AND workspace_id=? ORDER BY updated_at DESC LIMIT ?',
    ).all(this.principal.ownerId, this.principal.workspaceId, limit) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  listRefreshable(): FollowUpRow[] {
    return this.db.prepare(
      "SELECT * FROM home_followups WHERE owner_id=? AND workspace_id=? AND (status NOT IN ('done','ended') OR stop_pending=1)",
    ).all(this.principal.ownerId, this.principal.workspaceId) as FollowUpRow[];
  }

  getTopicSourceKey(topicId: string): string {
    const row = this.db.prepare(
      'SELECT source_key FROM home_observation_topics WHERE id=?',
    ).get(topicId) as { source_key: string } | undefined;
    return row!.source_key;
  }

  findLatestRootRunId(taskId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT run_id FROM task_runs WHERE task_id=? AND parent_run_id IS NULL ORDER BY queued_at DESC,rowid DESC LIMIT 1',
    ).get(taskId) as { run_id: string } | undefined;
    return row?.run_id;
  }

  findLatestTaskConversationId(taskId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT conversation_id FROM task_runs WHERE task_id=? ORDER BY queued_at DESC,rowid DESC LIMIT 1',
    ).get(taskId) as { conversation_id: string | null } | undefined;
    return row?.conversation_id ?? undefined;
  }
}
