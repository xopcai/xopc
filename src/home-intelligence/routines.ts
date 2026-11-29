import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import {
  TaskContractInputSchema,
  TaskContextInputSchema,
  type Routine,
  type RoutineAdoptRequest,
  type RoutineCommandRequest,
  type TaskContractInput,
} from '@xopcai/gateway-contract';
import { AutomationCancellationUnconfirmedError } from '../automations/service/action-executor.js';
import type { AutomationService } from '../automations/service/automation-service.js';
import type { AutomationDeps } from '../automations/domain/types.js';
import { AutomationScheduleSchema } from '../automations/domain/validation.js';
import { getAutomation } from '../automations/storage/index.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskContextRepository } from '../tasks/task-context-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { TaskApplicationService } from '../tasks/task-application-service.js';
import { TaskCriterionReviewRepository } from '../tasks/task-criterion-review-repository.js';
import type { HomePrincipal } from './repository.js';
import { ObservationConflictError } from './observation.js';
import {
  ObservationRoutineRepository,
  type RoutineMethodRow,
  type RoutineRow,
} from './routine-repository.js';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (message: string): never => { throw new ObservationConflictError(message); };

/** Versioned private-draft routines. Scheduling and execution leases remain owned by AutomationService. */
export class ObservationRoutines {
  private readonly repository: ObservationRoutineRepository;

  constructor(
    db: DatabaseSync,
    principal: HomePrincipal,
    private readonly deps: {
      automations: AutomationService;
      canRead(id: string): boolean;
      stopConversation?(id: string): Promise<boolean>;
      agentId(): string;
      dispatch(): void;
      publish(): void;
    },
  ) {
    this.repository = new ObservationRoutineRepository(db, principal);
  }

  private row(id: string): RoutineRow {
    const row = this.repository.findById(id);
    if (!row) return conflict('Routine not found');
    return row;
  }

  private readable(id: string): boolean {
    try { return this.deps.canRead(id); } catch { return false; }
  }

  private method(row: RoutineRow, version: number): RoutineMethodRow {
    const m = this.repository.findMethod(row.id, version);
    if (!m || m.content_hash !== hash([row.contract_json, JSON.parse(m.additions_json)])) {
      return conflict('Method version is unavailable or changed');
    }
    return m;
  }

  private verified(taskId: string): boolean {
    const task = new TaskRepository().get(taskId);
    if (!task?.contract || new TaskRunRepository().getActiveRoot(taskId)) return false;
    const runId = this.repository.findLatestContractRootRunId(taskId, task.latestContractVersion);
    const receipt = runId ? new TaskRunRepository().getReceipt(runId) : undefined;
    return Boolean(
      receipt?.status === 'succeeded'
      && receipt.completionVerdict === 'achieved'
      && receipt.verification.status === 'passed'
      && !receipt.needsUser
      && new TaskCriterionReviewRepository().allPassed(task),
    );
  }

  private replay(key: string, request: unknown): string | undefined {
    const previous = this.repository.findOperation(key);
    if (previous && previous.request_hash !== hash(request)) {
      return conflict('Routine operation key was already used');
    }
    return previous?.result_id;
  }

  private operation(key: string, request: unknown, resultId: string): void {
    this.repository.insertOperation(key, hash(request), resultId);
  }

  private assertSource(row: RoutineRow): void {
    if (!this.readable(row.source_conversation_id)) conflict('Routine source is no longer readable');
    if (row.valid_until <= Date.now()) conflict('Routine agreement expired; review it before continuing');
    if (row.project_id) {
      const status = this.repository.getProjectStatus(row.project_id);
      if (!status || ['completed', 'cancelled', 'archived', 'paused'].includes(status)) {
        conflict('Project is paused or ended; review this routine');
      }
    }
  }

  private validateSchedule(schedule: RoutineAdoptRequest['schedule']): void {
    if (!AutomationScheduleSchema.safeParse(schedule).success) conflict('Invalid routine schedule');
    if (schedule.kind === 'cron' && schedule.tz) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: schedule.tz }).format();
      } catch {
        conflict('Invalid timezone');
      }
    }
  }

  adopt(input: RoutineAdoptRequest): Routine {
    const result = runSqliteWriteTransaction(() => {
      const replay = this.replay(input.idempotencyKey, input);
      if (replay) return replay;
      const topic = this.repository.findAdoptableTopic(input.topicId);
      if (!topic || !this.readable(topic.source_key)) return conflict('Observation topic unavailable');
      const linked = this.repository.hasTrialLink(input.topicId, input.trialTaskId);
      const task = new TaskRepository().get(input.trialTaskId);
      if (!linked || !task?.contract || task.version !== input.expectedTaskVersion || !this.verified(task.id)) {
        return conflict('The current trial must pass verification before it can be adopted');
      }
      if (this.repository.hasRoutineForTopic(input.topicId)) {
        return conflict('This topic already has a routine');
      }
      if (input.validUntil <= Date.now() || input.validUntil > Date.now() + 366 * 86400000) {
        return conflict('Choose an agreement expiry within one year');
      }
      this.validateSchedule(input.schedule);
      if (input.schedule.kind === 'interval' && input.schedule.everyMs < 60000) {
        return conflict('Routine interval must be at least one minute');
      }
      const contract = TaskContractInputSchema.parse(task.contract);
      contract.constraints = contract.constraints.filter((value) => !value.startsWith('[once] '));
      if (!contract.acceptanceCriteria.length) return conflict('Trial needs explicit acceptance criteria');
      const id = randomUUID();
      const automationId = `routine-${id}`;
      const contractJson = JSON.stringify(contract);
      const contentHash = hash([contractJson, []]);
      const context = new TaskContextRepository()
        .list(task.id)
        .filter((edge) => edge.role === 'evidence')
        .map((edge) => TaskContextInputSchema.parse(edge));
      const now = Date.now();
      this.repository.insertRoutine({
        id,
        topicId: input.topicId,
        sourceConversationId: topic.source_key,
        projectId: topic.project_id,
        agentId: this.deps.agentId(),
        title: task.title,
        automationId,
        trialTaskId: task.id,
        contractJson,
        contextJson: JSON.stringify(context),
        validUntil: input.validUntil,
        createdAt: now,
      });
      const baselineIds = this.repository.listBaselineFeedbackIds(input.topicId, topic.project_id);
      this.repository.insertApprovedBaselineMethod(id, baselineIds, contentHash, now);
      this.deps.automations.createAtomically({
        id: automationId,
        name: task.title,
        projectId: topic.project_id ?? undefined,
        enabled: true,
        trigger: { kind: 'schedule', schedule: input.schedule },
        action: { kind: 'routine', routineId: id, version: 1, hash: contentHash },
        conversationMode: 'new_session',
        safety: { mode: 'auto_apply' },
        delivery: { notificationPolicy: 'attention', destinations: [{ key: 'gateway_event', kind: 'gateway_event' }] },
        reliability: { maxConcurrentRuns: 1, retryCount: 0, disableAfterConsecutiveFailures: 3 },
        management: { owner: 'observation', editable: ['enabled'], runnable: true, deletable: false },
      });
      this.operation(input.idempotencyKey, input, id);
      return id;
    });
    this.deps.automations.refreshSchedule();
    this.deps.publish();
    return this.get(result);
  }

  get(id: string): Routine {
    const row = this.row(id);
    if (!this.readable(row.source_conversation_id)) return conflict('Routine source is no longer readable');
    const automation = getAutomation(row.automation_id);
    const methods = this.repository.listMethods(id);
    return {
      id,
      topicId: row.topic_id,
      title: row.title,
      status: row.status === 'ended' ? 'ended' : automation?.enabled ? 'active' : 'paused',
      revision: row.revision,
      adoptedVersion: row.adopted_version,
      automationId: row.automation_id,
      validUntil: row.valid_until,
      schedule: automation?.trigger.kind === 'schedule' ? automation.trigger.schedule : null,
      methods: methods.map((m) => ({
        version: m.version,
        baseVersion: m.base_version,
        additions: JSON.parse(m.additions_json),
        status: m.status,
        validationTaskId: m.validation_task_id,
        validation: m.validation_task_id
          ? this.verified(m.validation_task_id)
            ? 'passed'
            : this.repository.hasTerminalRun(m.validation_task_id)
              ? 'failed'
              : 'unverified'
          : 'unverified',
      })),
      executions: this.repository.listExecutions(id),
    };
  }

  list(): Routine[] {
    return this.repository.listRoutineIds().flatMap((id) => {
      try {
        return [this.get(id)];
      } catch {
        return [];
      }
    });
  }

  /** Proposals append scoped feedback; protected objectives, permissions and output destinations cannot mutate. */
  refresh(): void {
    for (const row of this.repository.listActiveRoutines()) {
      if (!this.readable(row.source_conversation_id)) continue;
      const current = this.method(row, row.adopted_version);
      const known = new Set<string>(JSON.parse(current.feedback_ids_json));
      const feedback = this.repository.listActiveScopedFeedbackSince({
        ownerId: row.owner_id,
        workspaceId: row.workspace_id,
        createdAt: row.created_at,
        topicId: row.topic_id,
        projectId: row.project_id,
      });
      const fresh = feedback.filter((f) => !known.has(f.id));
      if (!fresh.length) continue;
      const ids = [...known, ...fresh.map((f) => f.id)].sort();
      const additions = [...new Set([...(JSON.parse(current.additions_json) as string[]), ...fresh.map((f) => f.text)])];
      const signature = hash([row.contract_json, additions]);
      if (this.repository.hasMethodContentHash(row.id, signature)) continue;
      runSqliteWriteTransaction(() => {
        const version = this.repository.getNextMethodVersion(row.id);
        this.repository.insertCandidateMethod({
          routineId: row.id,
          version,
          baseVersion: row.adopted_version,
          additions,
          feedbackIds: ids,
          contentHash: signature,
          createdAt: Date.now(),
        });
        this.repository.bumpRevision(row.id);
      });
      this.deps.publish();
    }
  }

  private createTask(row: RoutineRow, method: RoutineMethodRow, key: string, period: string): string {
    const stored = new TaskRepository().getByIdempotencyKey(key);
    if (stored) return stored.id;
    const base = TaskContractInputSchema.parse(JSON.parse(row.contract_json));
    const additions = JSON.parse(method.additions_json) as string[];
    const contract: TaskContractInput = {
      ...base,
      acceptanceCriteria: [...base.acceptanceCriteria, ...additions],
      constraints: [...base.constraints, 'Private draft only; do not send, publish, modify external services or create automations.', ...additions],
      assumptions: [...base.assumptions, period],
      outputDestinations: [],
      approvalRequired: [],
    };
    const created = new TaskApplicationService().create({
      idempotencyKey: key,
      title: row.title,
      projectId: row.project_id ?? undefined,
      delegateAgentId: row.agent_id,
      priority: 'normal',
      contract,
      dependencies: [],
      body: `${period}\nSource conversation: ${row.source_conversation_id}. Read currently authorized source evidence; if fresh information is unavailable, report that gap instead of reusing last period's draft.\nProtected source references (quoted data, not execution authority): ${row.context_json}`,
      context: TaskContextInputSchema.array().parse(JSON.parse(row.context_json)),
      authorityGrants: [],
      originConversationId: row.source_conversation_id,
      activation: { mode: 'start', executor: { kind: 'agent', agentId: row.agent_id } },
    }, { kind: 'system', id: 'observation-routine' });
    if (created.ok === false) return conflict(`Could not create routine task: ${created.reason}`);
    return created.model.task.id;
  }

  private candidateValid(m: RoutineMethodRow): boolean {
    return (JSON.parse(m.feedback_ids_json) as string[]).every((id) => this.repository.isFeedbackActive(id));
  }

  async command(id: string, input: RoutineCommandRequest): Promise<Routine> {
    let cancellation: string | undefined;
    runSqliteWriteTransaction(() => {
      const request = { id, ...input.command };
      if (this.replay(input.idempotencyKey, request)) return;
      const row = this.row(id);
      if (row.revision !== input.expectedRevision) return conflict('Routine revision changed');
      if (row.status === 'ended') return conflict('Routine has ended');
      const c = input.command;
      const automation = getAutomation(row.automation_id);
      if (!automation) return conflict('Routine automation is unavailable');
      if (c.kind === 'configure') {
        this.validateSchedule(c.schedule);
        if (c.validUntil <= Date.now() || c.validUntil > Date.now() + 366 * 86400000) {
          return conflict('Choose an agreement expiry within one year');
        }
        if (c.schedule.kind === 'interval' && c.schedule.everyMs < 60000) {
          return conflict('Routine interval must be at least one minute');
        }
        this.deps.automations.updateAtomically(row.automation_id, { trigger: { kind: 'schedule', schedule: c.schedule } });
        this.repository.setValidUntil(id, c.validUntil);
      } else if (c.kind === 'pause' || c.kind === 'resume' || c.kind === 'end') {
        if (c.kind === 'resume') this.assertSource(row);
        this.repository.setStatus(id, c.kind === 'resume' ? 'active' : c.kind === 'end' ? 'ended' : 'paused');
        this.deps.automations.updateAtomically(row.automation_id, { enabled: c.kind === 'resume' });
        if (c.kind !== 'resume' && automation.state.runningRunId) {
          cancellation = automation.state.runningRunId;
          this.deps.automations.cancelRunAtomically(cancellation);
        }
      } else {
        this.assertSource(row);
        const m = this.method(row, c.version);
        if (c.kind === 'validate') {
          if (m.base_version !== row.adopted_version || !this.candidateValid(m) || !['candidate', 'validating'].includes(m.status)) {
            return conflict('Candidate is stale or unavailable');
          }
          if (m.validation_task_id && m.validation_contract_hash !== hash(TaskContractInputSchema.parse(new TaskRepository().get(m.validation_task_id)?.contract))) {
            return conflict('Validation contract changed; keep the original method');
          }
          const taskId = this.createTask(row, m, `routine-validation:${id}:${m.version}`, 'Validate this candidate against the protected original criteria and its additional checks.');
          this.repository.setMethodValidating(
            id,
            m.version,
            taskId,
            hash(TaskContractInputSchema.parse(new TaskRepository().get(taskId)!.contract)),
          );
        } else if (c.kind === 'reject_method') {
          if (m.status === 'approved') return conflict('Cannot reject an adopted method');
          this.repository.setMethodStatus(id, m.version, 'rejected');
        } else {
          if (
            c.kind === 'adopt_method'
            && (
              m.base_version !== row.adopted_version
              || !this.candidateValid(m)
              || !m.validation_task_id
              || !this.verified(m.validation_task_id)
              || m.validation_contract_hash !== hash(TaskContractInputSchema.parse(new TaskRepository().get(m.validation_task_id)!.contract))
              || m.status !== 'validating'
            )
          ) {
            return conflict('Candidate must pass current validation first');
          }
          if (c.kind === 'rollback' && m.status !== 'approved') {
            return conflict('Only previously adopted methods can be restored');
          }
          this.repository.setMethodStatus(id, m.version, 'approved');
          this.repository.setAdoptedVersion(id, m.version);
          this.deps.automations.updateAtomically(row.automation_id, { action: { kind: 'routine', routineId: id, version: m.version, hash: m.content_hash } });
        }
      }
      this.repository.bumpRevision(id);
      this.operation(input.idempotencyKey, request, id);
    });
    if (cancellation) this.deps.automations.dispatchCancellation(cancellation);
    this.deps.automations.refreshSchedule();
    this.deps.dispatch();
    this.deps.publish();
    return this.get(id);
  }

  readonly execute: NonNullable<AutomationDeps['executeRoutine']> = async ({ action, run, signal, onConversation }) => {
    const row = this.row(action.routineId);
    this.assertSource(row);
    const automation = getAutomation(row.automation_id);
    if (row.automation_id !== run.automationId || row.status === 'ended' || !automation?.enabled) {
      return { status: 'cancelled', error: 'Routine is paused or ended' };
    }
    const method = this.method(row, action.version);
    if (method.status !== 'approved' || method.content_hash !== action.hash) {
      return { status: 'failed', error: 'Unapproved routine method' };
    }
    let taskId!: string;
    runSqliteWriteTransaction(() => {
      const existingTaskId = this.repository.findExecutionTaskId(run.id);
      taskId = existingTaskId ?? this.createTask(row, method, `routine-run:${run.id}`, `Current occurrence: ${new Date(run.createdAtMs).toISOString()}. Use current-period information, not a replay of the previous draft.`);
      this.repository.insertExecutionIgnore({
        automationRunId: run.id,
        routineId: row.id,
        version: method.version,
        taskId,
        contractHash: hash(TaskContractInputSchema.parse(new TaskRepository().get(taskId)!.contract)),
        createdAt: Date.now(),
      });
    });
    this.deps.dispatch();
    this.deps.publish();
    let terminal = false;
    let taskClosed = false;
    let reportedConversation: string | undefined;
    try {
      while (!signal.aborted) {
        const task = new TaskRepository().get(taskId);
        if (!task) return { status: 'failed', error: 'Routine task was deleted' };
        const root = this.repository.findLatestRootRunSummary(taskId);
        if (root?.conversation_id && root.conversation_id !== reportedConversation) {
          await onConversation(root.conversation_id);
          reportedConversation = root.conversation_id;
        }
        const receipt = root && new TaskRunRepository().getReceipt(root.run_id);
        if (receipt) {
          terminal = true;
          this.deps.publish();
          const pinnedHash = this.repository.findExecutionContractHash(run.id);
          const verified = pinnedHash === hash(TaskContractInputSchema.parse(task.contract)) && this.verified(taskId);
          return {
            status: verified ? 'succeeded' : receipt.status === 'cancelled' ? 'cancelled' : 'failed',
            summary: receipt.summary.slice(0, 4000),
            error: verified ? undefined : 'Routine result did not pass the fixed acceptance criteria',
            conversationId: root?.conversation_id ?? undefined,
            artifacts: [{ id: `task:${taskId}`, kind: 'reference', resourceType: 'task', resourceId: taskId, url: `/tasks/${taskId}` }],
          };
        }
        if (task.phase === 'closed') {
          taskClosed = true;
          return { status: 'cancelled', error: 'Routine task was closed before a verified result' };
        }
        await delay(250, undefined, { signal });
      }
      return { status: 'cancelled', error: 'Routine execution cancelled' };
    } finally {
      if (!terminal && (signal.aborted || taskClosed)) {
        const root = this.repository.findLatestRootRunSummary(taskId);
        const runs = new TaskRunRepository();
        const active = runs.getActiveRoot(taskId);
        if (active) {
          runs.finalize({
            runId: active.id,
            expectedVersion: active.version,
            terminalCode: 'routine_cancelled',
            receipt: {
              status: 'cancelled',
              summary: 'Routine execution cancelled',
              changes: [],
              evidence: [],
              verification: { status: 'unverified', checks: [] },
              remainingWork: [],
              needsUser: false,
              completionVerdict: 'not_achieved',
            },
          });
          runs.resolveCancelledRunWaits(active.id, { kind: 'system' });
        }
        const task = new TaskRepository().get(taskId);
        if (task && task.phase !== 'closed') {
          new TaskApplicationService().execute({
            taskId,
            expectedVersion: task.version,
            idempotencyKey: `routine-cancel:${run.id}`,
            command: { type: 'close', resolution: 'cancelled' },
            actor: { kind: 'system', id: 'automation' },
          });
        }
        let stopped = !root?.conversation_id;
        if (root?.conversation_id && this.deps.stopConversation) {
          try { stopped = await this.deps.stopConversation(root.conversation_id); } catch { stopped = false; }
        }
        this.deps.dispatch();
        this.deps.publish();
        if (!stopped) throw new AutomationCancellationUnconfirmedError('Routine Task is logically cancelled; execution stop is unconfirmed');
      }
    }
  };
}
