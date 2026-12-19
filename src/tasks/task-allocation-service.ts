import { normalizeSpecialistRequirements } from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { type MatchingContext, type SpecialistAssessment } from '../agent-matching/service.js';
import { AgentSelectionRepository, selectionRequestHash } from '../agent-matching/selection-repository.js';
import { isAssistantConversation } from '../assistant/repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { TaskApplicationService } from './task-application-service.js';
import { TaskAllocationRepository, type AllocationRow } from './task-allocation-repository.js';
import { TaskCommandRepository } from './task-command-repository.js';
import { TaskOriginRepository } from './task-origin-repository.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { resolveTaskLocale } from './task-language.js';
import { defineTaskContract, inferFastTaskCapabilities } from './task-contract-definition.js';
import { DeterministicTaskContractPlanner, type TaskContractPlanner } from './task-contract-planner.js';

import { taskJsonAcceptance } from './task-json-acceptance.js';
import { getTaskHandoff, resolveTaskHandoffReferences } from './task-handoff.js';
import { supersededTaskInstructionIds } from './task-research-result.js';
import { assessTaskExecutor, taskExecutionRequirements, captureExecutionRequirements, type ExecutionCapability } from './task-execution-capabilities.js';

const log = createLogger('TaskAllocation');
export const TASK_ALLOCATOR_ACTOR_ID = 'task-allocator';

const CAPABILITY_PREFERRED_DOMAINS: Partial<Record<ExecutionCapability, readonly string[]>> = {
  execute_code: ['software', 'code', 'engineering', 'data'],
  web_research: ['research'],
  generate_image: ['creative', 'design', 'visual'],
};

function matchesDeclaredDomainOrType(
  candidate: SpecialistAssessment,
  requirements: ReturnType<typeof normalizeSpecialistRequirements>,
): boolean {
  const profile = candidate.specialistProfile;
  if (!profile) return false;
  const domain = requirements.domain?.trim().toLowerCase();
  const taskType = requirements.taskType?.trim().toLowerCase();
  const domainMatch = Boolean(
    domain && domain !== 'general' && domain !== 'coordination'
    && profile.domains.some(value => value.trim().toLowerCase() === domain),
  );
  const typeMatch = Boolean(
    taskType && profile.taskTypes.some(value => value.trim().toLowerCase() === taskType),
  );
  return domainMatch || typeMatch;
}

function rankCandidates(candidates: readonly SpecialistAssessment[]): SpecialistAssessment[] {
  return [...candidates].sort((a, b) =>
    a.missing.length - b.missing.length
    || b.matched.length - a.matched.length
    || Number(a.profileSource !== 'declared') - Number(b.profileSource !== 'declared')
    || a.id.localeCompare(b.id));
}

/**
 * Deterministic executor selection (0 LLM calls).
 *
 * Personal Agent already sees the live Specialists catalog in its context and selects
 * `requirements.requestedAgentId` directly when a specialist is clearly best suited;
 * the host verifies eligibility and otherwise picks the best deterministic match or `main`.
 */
export function selectDeterministicExecutor(
  candidates: readonly SpecialistAssessment[],
  requirements: ReturnType<typeof normalizeSpecialistRequirements>,
  needs: ReadonlyArray<{ capability: ExecutionCapability }>,
  zh: boolean,
): { agent: SpecialistAssessment; reason: string } | undefined {
  if (!candidates.length) return undefined;

  if (requirements.requestedAgentId) {
    return {
      agent: candidates[0]!,
      reason: zh ? '指定的执行者已通过能力检查。' : 'The selected executor passed availability checks.',
    };
  }

  if (candidates.length === 1) {
    return {
      agent: candidates[0]!,
      reason: zh ? '已选择唯一通过能力检查的候选执行者。' : 'Selected the sole eligible executor.',
    };
  }

  const domainOrType = (requirements.domain && requirements.domain !== 'general' && requirements.domain !== 'coordination')
    || Boolean(requirements.taskType);
  if (domainOrType) {
    const matched = rankCandidates(candidates.filter(candidate => matchesDeclaredDomainOrType(candidate, requirements)));
    if (matched.length > 0) {
      return {
        agent: matched[0]!,
        reason: zh ? '已按声明领域与能力检查匹配最佳专家。' : 'Matched the best eligible specialist for the declared domain.',
      };
    }
  }

  for (const need of needs) {
    const preferredDomains = CAPABILITY_PREFERRED_DOMAINS[need.capability];
    if (!preferredDomains) continue;
    const specialistMatches = rankCandidates(candidates.filter(candidate =>
      candidate.profileSource === 'declared'
      && candidate.specialistProfile?.domains.some(domain => preferredDomains.includes(domain.trim().toLowerCase())),
    ));
    if (specialistMatches.length > 0) {
      return {
        agent: specialistMatches[0]!,
        reason: zh ? '已按任务能力需求匹配专家执行者。' : 'Matched an eligible specialist for the required execution capability.',
      };
    }
  }

  const generalPool = candidates.filter(candidate =>
    !candidate.specialistProfile?.domains?.length
    || candidate.specialistProfile.domains.includes('general'),
  );
  const mainExecutor = generalPool.find(candidate => candidate.id === 'main')
    ?? candidates.find(candidate => candidate.id === 'main');
  if (mainExecutor) {
    return {
      agent: mainExecutor,
      reason: zh ? '已分配给通用执行助手处理。' : 'Assigned to the general-purpose executor.',
    };
  }

  const fallback = rankCandidates(generalPool.length ? generalPool : candidates)[0]!;
  return {
    agent: fallback,
    reason: zh ? '已选择通过能力检查的可用执行者。' : 'Selected an eligible executor that passed capability checks.',
  };
}

export class TaskAllocationDispatcher {
  readonly #allocations = new TaskAllocationRepository();
  readonly #controllers = new Set<AbortController>();
  #running = false;
  #stopped = false;

  constructor(private readonly deps: {
    context: (conversationId: string, projectId?: string) => MatchingContext & { getAgentRegisteredToolNames?: (agentId: string) => string[] };
    planner?: TaskContractPlanner;
    wake: () => void;
  }) {}

  dispatch(): void {
    if (this.#running || this.#stopped) return;
    this.#running = true;
    // Candidate discovery can be synchronous. Never run it inside the submit after-commit callback.
    setImmediate(() => {
      if (this.#stopped) { this.#running = false; return; }
      void this.drain().catch(err => log.error({ err }, 'Task allocation dispatch failed'))
        .finally(() => { this.#running = false; });
    });
  }

  stop(): void {
    this.#stopped = true;
    for (const controller of this.#controllers) controller.abort();
  }

  async drain(): Promise<void> {
    // Separate slots from the TaskRun pool keep allocation off the main conversation path.
    await Promise.all([this.drainSlot(), this.drainSlot()]);
  }

  private async drainSlot(): Promise<void> {
    while (!this.#stopped) {
      const row = this.#allocations.claim();
      if (!row) return;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('Task allocation timed out')), 40_000);
      this.#controllers.add(controller);
      try {
        await this.allocate(row, controller.signal);
      } catch (err) {
        if (!this.#stopped) this.finishFailure(row, err instanceof Error ? err.message : String(err), 'allocation_error', row.attempts < 3);
      } finally {
        clearTimeout(timer);
        this.#controllers.delete(controller);
      }
    }
  }

  private async allocate(row: AllocationRow, signal: AbortSignal): Promise<void> {
    const tasks = new TaskRepository();
    let task = tasks.require(row.task_id);
    const zh = resolveTaskLocale(task) === 'zh';
    if (task.version !== row.task_version) {
      runSqliteWriteTransaction(db => {
        if (this.#allocations.owns(row)) this.#allocations.requeueById(row.id, { taskVersion: task.version }, db);
      });
      return;
    }
    const requirements = normalizeSpecialistRequirements(JSON.parse(row.requirements_json));
    let inferred: ExecutionCapability[] = [];
    let handoff;
    try { handoff = await resolveTaskHandoffReferences(task.id, this.deps.context(row.origin_conversation_id, task.projectId).getConfig?.()); }
    catch (error) {
      this.finishFailure(row, error instanceof Error ? error.message : String(error), 'source_reference_unavailable');
      return;
    }
    const superseded = supersededTaskInstructionIds(task.id);
    const activeDirections = new TaskCollaborationRepository().coordination(task.id).filter(entry => ['main_agent', 'user'].includes(entry.authorKind) && ['answer', 'instruction'].includes(entry.kind) && !superseded.has(entry.id));
    const taskContext = [task.body, activeDirections.length ? `Applicable ordered owner directions: ${JSON.stringify(activeDirections.map(({ id, sequence, body }) => ({ id, sequence, body })))}` : '', handoff?.originalRequest ? `Host-captured original user request:\n${handoff.originalRequest}` : '',
      handoff ? `Selected input manifest: ${JSON.stringify(handoff.sources.map(({ text: _text, ...source }) => source))}\nCompleteness: ${JSON.stringify(handoff.completeness)}` : ''].filter(Boolean).join('\n\n');
    if (taskContext.length > 96000) {
      this.finishFailure(row, zh ? '任务交接超过当前完整规划预算，请拆分任务或缩小引用范围。' : 'Handoff exceeds the complete planning budget; split the task or narrow its inputs.', 'handoff_budget_exceeded');
      return;
    }
    const fallback = defineTaskContract(task.contract?.objective ?? task.title, resolveTaskLocale(task));
    const jsonAcceptance = !activeDirections.length && taskJsonAcceptance(task, handoff);
    const useJsonAcceptance = jsonAcceptance && JSON.stringify(task.contract?.acceptanceCriteria) === JSON.stringify(fallback.acceptanceCriteria)
      && JSON.stringify(task.contract?.expectedOutputs) === JSON.stringify(fallback.expectedOutputs);
    const useFastLightweightPlan = !useJsonAcceptance && !this.deps.planner;
    if (useFastLightweightPlan && task.contract) {
      inferred = inferFastTaskCapabilities({
        objective: task.contract.objective,
        body: taskContext || task.body,
        sourceIds: handoff?.sources.map(source => source.sourceId),
        expectedOutputs: task.contract.expectedOutputs,
      });
    } else if (task.contract && (useJsonAcceptance || this.deps.planner)) {
      const planned = useJsonAcceptance
        ? { ...fallback, expectedOutputs: [jsonAcceptance.file], acceptanceCriteria: jsonAcceptance.criteria, requiredCapabilities: ['publish_files' as const] }
        : await (this.deps.planner ?? new DeterministicTaskContractPlanner()).plan({
          objective: task.contract.objective, taskContext, locale: resolveTaskLocale(task), signal,
        });
      if (planned.capabilityPlanning === 'unavailable') {
        const retry = row.attempts < 3 && isAssistantConversation(row.origin_conversation_id);
        this.finishFailure(row, zh ? '后台未能完成任务能力检查，任务尚未开始。'
          : 'Background capability planning could not complete. Execution has not started.', 'capability_planning_unavailable', retry);
        return;
      }
      inferred = planned.requiredCapabilities ?? [];
      if (signal.aborted || this.#stopped) throw new Error('Task contract planning interrupted');
      const commands = new TaskCommandRepository();
      const expandCriteria = (JSON.stringify(task.contract.acceptanceCriteria) === JSON.stringify(fallback.acceptanceCriteria)
        || commands.hasWorkRevisionForContract(task.id, task.latestContractVersion))
        && JSON.stringify(planned.acceptanceCriteria) !== JSON.stringify(fallback.acceptanceCriteria);
      if (expandCriteria || (planned.acceptancePolicy === 'manual' && task.contract.acceptancePolicy !== 'manual')) {
        const updated = runSqliteWriteTransaction(db => {
          if (!this.#allocations.owns(row) || tasks.require(task.id).version !== task.version) return undefined;
          const result = new TaskApplicationService().execute({ taskId: task.id, expectedVersion: task.version,
            idempotencyKey: `allocation:${row.id}:criteria`, actor: { kind: 'system', id: TASK_ALLOCATOR_ACTOR_ID },
            command: { type: 'revise_contract', contract: { ...task.contract!, acceptanceCriteria: expandCriteria ? planned.acceptanceCriteria : task.contract!.acceptanceCriteria,
              acceptancePolicy: planned.acceptancePolicy === 'manual' ? 'manual' : task.contract!.acceptancePolicy,
              constraints: [...new Set([...task.contract!.constraints, ...planned.constraints])],
              expectedOutputs: commands.hasWorkRevisionForContract(task.id, task.latestContractVersion, db) || JSON.stringify(task.contract!.expectedOutputs) === JSON.stringify(fallback.expectedOutputs)
                ? planned.expectedOutputs : task.contract!.expectedOutputs } } });
          if (!result.ok) return undefined;
          this.#allocations.setTaskVersionById(row.id, result.model.task.version, db);
          return result.model.task;
        });
        if (!updated) return;
        task = updated;
        row.task_version = task.version;
      }
    }
    if (handoff) requirements.requiredTools = [...new Set([...(requirements.requiredTools ?? []), 'task_collaboration'])];
    const needs = taskExecutionRequirements(task, requirements, inferred);
    const context = this.deps.context(row.origin_conversation_id, task.projectId);
    const catalog = new AgentCatalogRepository();
    if (requirements.requestedAgentId && !catalog.get(requirements.requestedAgentId)) {
      const requested = requirements.requestedAgentId.toLowerCase();
      const named = catalog.list().filter(agent => agent.id.toLowerCase() === requested
        || agent.profile?.name.toLowerCase() === requested);
      if (named.length === 1) requirements.requestedAgentId = named[0]!.id;
    }
    captureExecutionRequirements(task, requirements, needs);
    const ids = requirements.requestedAgentId ? [requirements.requestedAgentId] : catalog.list({ readyOnly: true })
      .filter(agent => agent.enabled !== false
        && agent.id !== context.ownAgentId && !agent.id.startsWith('personal-')).map(agent => agent.id);
    const candidates = ids.map(id => assessTaskExecutor(id, requirements, needs, context, task.id)).filter(candidate => candidate.eligibility === 'eligible');
    if (!candidates.length) {
      const failures = ids.map(id => assessTaskExecutor(id, requirements, needs, context, task.id)).map(candidate => ({ id: candidate.id, checks: candidate.checks.filter(check => ['blocked', 'unknown'].includes(check.state)) }));
      log.warn({ taskId: task.id, failures }, 'No executor meets required operations');
      this.finishFailure(row, (zh ? '没有执行者通过模型、工具、输入输出处理或必需 Skill 检查。' : 'No executor passed model, tool, input/output or required Skill checks. ') + JSON.stringify(failures), 'no_eligible_candidate');
      return;
    }
    const snapshotHash = selectionRequestHash(candidates.map(candidate => ({ id: candidate.id, revision: candidate.revision })));
    const nonCoordination = candidates.filter(candidate => !candidate.specialistProfile?.domains?.includes('coordination'));
    const routingCandidates = !requirements.requestedAgentId && nonCoordination.length > 0 ? nonCoordination : candidates;
    const selected = selectDeterministicExecutor(routingCandidates, requirements, needs, zh);
    if (!selected) {
      this.finishFailure(row, zh ? '未找到合适的执行者。' : 'No suitable executor was found.', 'no_candidate');
      return;
    }
    if (signal.aborted || this.#stopped) throw new Error('Task allocation interrupted');
    runSqliteWriteTransaction(db => {
      if (!this.#allocations.owns(row)) return;
      const current = tasks.require(task.id);
      if (current.phase === 'closed') { this.cancel(row, db); return; }
      if (new TaskRunRepository().listActiveWaits(task.id).length || new TaskRunRepository().getActiveRoot(task.id)) return;
      if (current.version !== task.version || current.version !== row.task_version) {
        this.#allocations.requeueById(row.id, { taskVersion: current.version }, db);
        return;
      }
      const freshIds = requirements.requestedAgentId ? [requirements.requestedAgentId] : catalog.list({ readyOnly: true })
        .filter(agent => agent.enabled !== false
          && agent.id !== context.ownAgentId && !agent.id.startsWith('personal-')).map(agent => agent.id);
      const freshCandidates = freshIds.map(id => assessTaskExecutor(id, requirements, needs, context, task.id)).filter(candidate => candidate.eligibility === 'eligible');
      if (selectionRequestHash(freshCandidates.map(candidate => ({ id: candidate.id, revision: candidate.revision }))) !== snapshotHash) {
        this.#allocations.requeueById(row.id, undefined, db);
        return;
      }
      const assessment = freshCandidates.find(candidate => candidate.id === selected.agent.id);
      if (!assessment) throw new Error('Selected specialist is no longer eligible');
      tasks.assignDelegateAgent(task.id, current.version, assessment.id, Date.now(), db);
      const assigned = tasks.require(task.id);
      const result = new TaskApplicationService().execute({ taskId: task.id, expectedVersion: assigned.version,
        idempotencyKey: `allocation:${row.id}:start`, actor: { kind: 'system', id: TASK_ALLOCATOR_ACTOR_ID },
        command: { type: 'start', executor: { kind: 'agent', agentId: assessment.id } } });
      if (result.ok === false && result.reason !== 'blocked') throw new Error(`Task allocation start failed: ${result.reason}`);
      const selections = new AgentSelectionRepository();
      const record = selections.create({ conversationId: row.origin_conversation_id, key: `allocation:${row.id}`,
        requestHash: selectionRequestHash({ taskId: task.id, requirements }), requirements, assessment,
        candidates: freshCandidates, source: requirements.requestedAgentId ? 'explicit' : 'match',
        reason: selected.reason, reasonSource: 'system', status: result.ok ? 'task_linked' : 'start_blocked' });
      selections.link(record.id, { taskId: task.id, runId: result.ok ? result.runId : undefined,
        status: result.ok ? 'task_linked' : 'start_blocked' });
      new TaskOriginRepository().bindSelectionRecordOrigin(task.id, record.id, db);
      this.#allocations.markAssignedById(row.id, assessment.id, selected.reason, Date.now(), db);
      this.#allocations.publish(task.id, zh
        ? `任务「${task.title}」已分配给 ${assessment.name}。${selected.reason}${result.ok ? ' 已进入执行队列。' : ' 正在等待依赖或授权。'}`
        : `Task “${task.title}” assigned to ${assessment.name}. ${selected.reason}${result.ok ? ' Queued for execution.' : ' Waiting for dependencies or authorization.'}`);
    });
    this.deps.wake();
  }

  private cancel(row: AllocationRow, db?: Parameters<TaskAllocationRepository['cancelById']>[2]): void {
    this.#allocations.cancelById(row.id, Date.now(), db);
  }

  private finishFailure(row: AllocationRow, reason: string, code: string, retry = false): void {
    runSqliteWriteTransaction(db => {
      if (!this.#allocations.owns(row)) return;
      if (new TaskRepository().require(row.task_id).phase === 'closed') { this.cancel(row, db); return; }
      this.#allocations.recordFailureById(row.id, {
        status: retry ? 'pending' : code === 'allocation_error' ? 'failed' : 'blocked',
        reasonCode: code,
        selectionReason: reason,
        nextAttemptAt: Date.now() + 5_000 * row.attempts,
      }, db);
      if (!retry) {
        const zh = resolveTaskLocale(new TaskRepository().require(row.task_id)) === 'zh';
        this.#allocations.publish(row.task_id, zh ? `任务分配受阻：${reason}` : `Task allocation needs attention: ${reason}`);
        new TaskCollaborationRepository().append({ taskId: row.task_id, authorKind: 'system', authorId: TASK_ALLOCATOR_ACTOR_ID,
          kind: 'failure', body: reason.slice(0, 500), idempotencyKey: `allocation:${row.id}:failure:${row.updated_at}` });
      }
      log.warn({ taskId: row.task_id, reasonCode: code, attempts: row.attempts, retry }, 'Task allocation did not complete');
    });
    this.deps.wake();
  }
}
