import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { TaskExecutorSelectionSchema, taskCheckId, verifiedTaskCheckIds, resultReferenceId, resultReferenceVersion } from '@xopcai/gateway-contract';

import type {
  ActorRef,
  TaskCommand,
  TaskChangeSource,
  TaskChangedField,
  TaskCreateRequest,
  TaskExecutorSelection,
  TaskResultPolicy,
  TaskRunReceipt,
} from '@xopcai/gateway-contract';

import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { isAssistantDelegatedTask } from '../assistant/repository.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { TaskContextRepository } from './task-context-repository.js';
import { delegatedRunText } from './delegated-run-result.js';
import { enqueueTaskAttentionRequiredEvent, enqueueTaskChangedEvent } from './task-change-events.js';
import { TaskDependencyService } from './task-dependency-service.js';
import { TaskReadModelProjector, type TaskReadModel } from './task-read-model-projector.js';
import { resolveDelegatedAgentId, type WorkerCapabilities } from './task-agent-resolution.js';
import { resolveTaskResultReference } from './result-reader/result-reader.js';
import { TaskOriginRepository } from './task-origin-repository.js';
import type { TurnContextRef } from '../agent/source-context/types.js';
import { appendTaskHandoffReferences, captureTaskHandoff, captureWorkspaceFileHandoff, type WorkspaceFileInput } from './task-handoff.js';
import { TaskRepository } from './task-repository.js';
import { bindTaskVerification, mcpDelegatedRunPrincipal, TaskRunRepository } from './task-run-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { TaskCommandRepository } from './task-command-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskCriterionReviewRepository } from './task-criterion-review-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { isReadOnlyRetryDecision, isReadOnlyTaskRetry } from './task-retry-policy.js';
import { isLightweightDefaultContract } from './task-contract-definition.js';
import { verifyTaskWorkspace } from './task-workspace-verification.js';
import { resolveTaskLocale } from './task-language.js';
import { promoteEphemeralTaskToDurable } from './task-visibility.js';
import {
  enqueueTaskProactiveReport,
  isRecurringTask,
  isTaskDelegated,
  setRecurringAttentionStatus,
} from '../proactive-hub/recurring-task-repository.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, findUnconfirmedToolEffect, RECOVERY_READ_TOOLS, type UnconfirmedToolEffect } from '../agent/orchestration/turn-recovery.js';

export type TaskApplicationResult =
  | { ok: true; model: TaskReadModel; runId?: string }
  | { ok: false; reason: 'not_found' | 'conflict' | 'invalid_transition' | 'blocked'; model?: TaskReadModel };

export type TaskRevisionApplicationResult = TaskApplicationResult | { ok: false; reason: 'invalid_reference'; model: TaskReadModel };

export type TaskFollowUpAction =
  | 'updated_allocation'
  | 'steered_running'
  | 'unblocked_and_resumed'
  | 'continued_warm_session'
  | 'reallocated_continuation'
  | 'saved_while_waiting_authorization';

export type TaskFollowUpResult =
  | { ok: true; action: TaskFollowUpAction; model: TaskReadModel; runId?: string; conversationId?: string }
  | { ok: false; reason: 'not_found' | 'cancelled' | 'invalid_transition'; model?: TaskReadModel };

type TaskRunRetry = { runId: string; readOnly: boolean; originalRequestAt?: number; decisionWaitIds: string[] };

function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function executorRef(executor: TaskExecutorSelection): Record<string, unknown> {
  switch (executor.kind) {
    case 'agent': return { agentId: executor.agentId };
    case 'human': return { actorId: executor.actorId };
    case 'external': return { provider: executor.provider, config: executor.config };
  }
}

function commandChangedFields(command: TaskCommand): TaskChangedField[] {
  switch (command.type) {
    case 'move':
    case 'mark_ready':
    case 'request_review':
    case 'close':
    case 'signoff':
    case 'reopen':
      return ['phase', 'resolution', 'attention'];
    case 'retry_allocation':
    case 'start':
      return ['phase', 'runs', 'attention'];
    case 'add_wait':
    case 'resolve_wait':
      return ['runs', 'attention'];
    case 'revise_contract':
      return ['contract'];
  }
}

export class TaskApplicationService {
  readonly #tasks = new TaskRepository();
  readonly #runs = new TaskRunRepository();
  readonly #context = new TaskContextRepository();
  readonly #commands = new TaskCommandRepository();
  readonly #conversations = new TaskConversationRepository();
  readonly #origins = new TaskOriginRepository();
  readonly #deliveries = new TaskResultDeliveryRepository();
  readonly #dependencies = new TaskDependencyService();
  readonly #projector = new TaskReadModelProjector();

  create(input: TaskCreateRequest, actor: ActorRef = { kind: 'user' }, options?: {
    linkRunningOriginInput?: boolean;
    subscriptionReview?: boolean;
    resultPolicy?: TaskResultPolicy;
    workerCapabilities?: WorkerCapabilities;
    workspaceHandoff?: { prompt: string; files: readonly WorkspaceFileInput[] };
  }): TaskApplicationResult {
    const existing = this.#tasks.getByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      this.readCommand(input.idempotencyKey, requestHash(input));
      const model = this.#projector.project(existing);
      return { ok: true, model, ...(this.#runs.getActiveRoot(existing.id)
        ? { runId: this.#runs.getActiveRoot(existing.id)!.id }
        : {}) };
    }

    return runSqliteWriteTransaction((db) => {
      if (input.activation.mode === 'allocate' && (!input.originConversationId || input.delegateAgentId)) {
        throw new Error('Allocation requires an origin and no preselected executor');
      }
      const resolvedAllocateAgentId = input.activation.mode === 'allocate'
        ? resolveDelegatedAgentId(input.activation.requirements.requestedAgentId, input.projectId,
          input.activation.requirements, options?.workerCapabilities)
        : undefined;
      const task = this.#tasks.create({
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        body: input.body,
        phase: input.activation.mode === 'capture' ? input.activation.phase : 'ready',
        projectId: input.projectId,
        milestoneId: input.milestoneId,
        parentTaskId: input.parentTaskId,
        priority: input.priority,
        dueAt: input.dueAt,
        ownerId: input.ownerId,
        delegateAgentId: input.delegateAgentId ?? resolvedAllocateAgentId,
        source: 'api',
        locale: resolveTaskLocale({ locale: input.locale, title: input.title, contract: input.contract }),
        ...input.contract,
        resultPolicy: options?.resultPolicy ?? 'standard',
        createdBy: actor,
      });
      this.#conversations.initializeState({
        taskId: task.id,
        executorAgentId: task.delegateAgentId ?? task.ownerId ?? null,
        updatedAt: task.createdAt,
      }, db);
      if (input.originConversationId) {
        this.#origins.linkOrigin({
          taskId: task.id,
          conversationId: input.originConversationId,
          createdAt: task.createdAt,
          linkRunningOriginInput: options?.linkRunningOriginInput,
        }, db);
      }
      let current = task;
      if (input.dependencies.length > 0) {
        current = this.#dependencies.replace({
          taskId: task.id,
          dependsOnTaskIds: input.dependencies,
          expectedVersion: current.version,
        });
      }
      for (const edge of input.context) {
        this.#context.add({ taskId: task.id, ...edge, createdBy: actor });
      }
      if (input.originConversationId && input.activation.mode === 'allocate') {
        const { requiredTools, requiredSkills } = input.activation.requirements;
        if (requiredTools?.length || requiredSkills?.length) {
          this.#context.add({ taskId: task.id, targetKind: 'source', targetId: 'worker_requirements',
            role: 'constraint', pinned: true, metadata: { kind: 'worker_requirements', requiredSkills, requiredTools }, createdBy: actor });
        }
        captureTaskHandoff(task.id, input.originConversationId, input.body ?? input.contract.objective);
      } else if (options?.workspaceHandoff?.files.length) {
        captureWorkspaceFileHandoff(task.id, options.workspaceHandoff.prompt, options.workspaceHandoff.files);
      }
      for (const grant of input.authorityGrants) {
        this.#context.grant({ taskId: task.id, ...grant, grantedBy: actor });
      }
      this.recordCommand(db, {
        key: input.idempotencyKey,
        type: 'task.create',
        subjectId: task.id,
        hash: requestHash(input),
        result: { taskId: task.id },
      });
      if (options?.subscriptionReview) {
        if (input.activation.mode !== 'capture' || options.linkRunningOriginInput !== false || actor.kind !== 'system')
          throw new Error('Invalid private review');
        return { ok: true, model: this.#projector.project(current) };
      }
      this.enqueueEvent(db, 'task.created.v2', task.id, input.idempotencyKey, {
        taskId: task.id,
        phase: current.phase,
        projectId: current.projectId,
      });
      enqueueTaskChangedEvent(db, {
        taskId: current.id,
        projectId: current.projectId,
        version: current.version,
        changedFields: ['title', 'body', 'phase', 'priority', 'contract', 'dependencies', 'context'],
        actor,
      });

      if (input.activation.mode === 'allocate') {
        const resolvedAgentId = resolvedAllocateAgentId!;
        this.#tasks.authorizeAutomaticPhase(current.id, db);
        const started = this.start(current.id, current.version, { kind: 'agent', agentId: resolvedAgentId }, {
          idempotencyKey: `${input.idempotencyKey}:start`,
          actor,
          correlationId: input.idempotencyKey,
        });
        if (started.ok) {
          enqueueTaskChangedEvent(db, {
            taskId: started.model.task.id,
            projectId: started.model.task.projectId,
            version: started.model.task.version,
            changedFields: ['phase', 'runs', 'attention'],
            actor,
          });
        }
        return started;
      }
      if (input.activation.mode === 'capture') {
        return { ok: true, model: this.#projector.project(current) };
      }
      const executor = input.activation.executor
        ?? (current.delegateAgentId ? { kind: 'agent' as const, agentId: current.delegateAgentId } : undefined);
      if (!executor) throw new Error('Task start executor was not resolved');
      const started = this.start(current.id, current.version, executor, {
        idempotencyKey: `${input.idempotencyKey}:start`,
        scheduleAt: input.activation.scheduleAt,
        actor,
        correlationId: input.idempotencyKey,
      });
      if (started.ok) {
        enqueueTaskChangedEvent(db, {
          taskId: started.model.task.id,
          projectId: started.model.task.projectId,
          version: started.model.task.version,
          changedFields: ['phase', 'runs', 'attention'],
          actor,
        });
      } else if (started.ok === false && started.reason === 'blocked') {
        const waits = this.#runs.listActiveWaits(current.id);
        if (!isAssistantDelegatedTask(current.id) && !waits.some((wait) => wait.kind === 'approval' || wait.kind === 'user_input')) {
          enqueueTaskAttentionRequiredEvent(db, {
            taskId: current.id,
            taskTitle: current.title,
            ...(current.projectId ? { projectId: current.projectId } : {}),
            reason: 'blocked',
            correlationId: input.idempotencyKey,
          });
        }
      }
      return started;
    });
  }

  /** Atomically open a new work revision; allocation and source IO remain background work. */
  reviseCompleted(input: { taskId: string; conversationId: string; baselineResultId: string; baselineVersion: string;
    expectedVersion: number; instruction: string; idempotencyKey: string; sourceRefs?: TurnContextRef[]; supersedesEntryIds?: string[] }): TaskRevisionApplicationResult {
    const task = this.#tasks.get(input.taskId);
    if (!task || !this.#origins.owns(task.id, input.conversationId)) return { ok: false, reason: 'not_found' };
    const hash = requestHash(input);
    const duplicateHash = this.#commands.findRevisionRequestHash(input.idempotencyKey);
    if (duplicateHash) {
      if (duplicateHash !== hash) throw new Error('Revision idempotency key reused with different input');
      return { ok: true, model: this.#projector.project(task) };
    }
    if (task.version !== input.expectedVersion) return { ok: false, reason: 'conflict', model: this.#projector.project(task) };
    if (this.#runs.getActiveRoot(task.id) || this.#runs.listActiveWaits(task.id).length || !this.#runs.getLatestRoot(task.id)
      || !['closed', 'review'].includes(task.phase) || task.resolution && task.resolution !== 'done') return { ok: false, reason: 'invalid_transition', model: this.#projector.project(task) };
    const baseline = resolveTaskResultReference(input.conversationId, input.baselineResultId);
    const latest = this.#deliveries.getLatestForTask(task.id);
    if (baseline.taskId !== task.id || resultReferenceVersion(baseline) !== input.baselineVersion || latest?.deliveryId !== baseline.deliveryId) return { ok: false, reason: 'conflict', model: this.#projector.project(task) };
    const instruction = input.instruction.trim();
    if (!instruction || instruction.length > 8000 || !input.idempotencyKey.trim()) throw new Error('Revision requires a bounded instruction and idempotency key');
    const board = new TaskCollaborationRepository();
    for (const id of input.supersedesEntryIds ?? []) {
      const entry = board.get(id);
      if (!entry || entry.taskId !== task.id || !['instruction', 'answer'].includes(entry.kind) || !['main_agent', 'user'].includes(entry.authorKind)) return { ok: false, reason: 'invalid_reference', model: this.#projector.project(task) };
    }
    return runSqliteWriteTransaction((db) => {
      promoteEphemeralTaskToDurable(task.id, 'user_follow_up', db);
      const actor: ActorRef = { kind: 'user' };
      const entry = board.append({ taskId: task.id, authorKind: 'main_agent', authorId: input.conversationId,
        kind: 'instruction', body: instruction, deliverToWorker: true, idempotencyKey: `revision:${input.idempotencyKey}` });
      let current = task.phase === 'closed' ? this.#tasks.setLifecycle({ taskId: task.id, expectedVersion: task.version, phase: 'ready', actor, source: 'api', operationId: input.idempotencyKey })! : task;
      const contract = task.contract!;
      const originalBody = this.#commands.getFirstRevisionOriginalBody(task.id, db);
      const originalObjective = String(this.#tasks.getInitialObjective(task.id, db) ?? contract.objective);
      const brief = `${originalBody ?? contract.brief ?? contract.objective}\n\n## Work revision\nBaseline result: ${baseline.deliveryId} (${input.baselineVersion}).\n${instruction}\nRetain unaffected requirements. Publish only the selected final artifacts of this revision. Prior runs are historical.`;
      current = this.#tasks.reviseContract({ ...contract, taskId: task.id, expectedVersion: current.version,
        objective: `${originalObjective}\nCurrent revision: ${instruction}`, brief, createdBy: actor })!;
      this.#origins.refreshOriginContext({ taskId: task.id, conversationId: input.conversationId }, db);
      const refs = [...(input.sourceRefs ?? [])];
      for (const sourceId of ['body', ...baseline.outcome.deliverables.filter(item => item.availability === 'available').map(item => item.artifactId)]) {
        const ref = { kind: 'result' as const, sourceId: resultReferenceId(baseline.deliveryId, sourceId), expectedVersion: input.baselineVersion };
        if (!refs.some(item => item.kind === ref.kind && item.sourceId === ref.sourceId)) refs.push(ref);
      }
      if (refs.length > 51) throw new Error('Revision input manifest exceeds 51 sources');
      captureTaskHandoff(task.id, input.conversationId, brief, refs);
      this.#commands.insertWorkRevision({
        taskId: task.id,
        contractVersion: current.latestContractVersion,
        baselineDeliveryId: baseline.deliveryId,
        baselineVersion: input.baselineVersion,
        instructionEntryId: entry.id,
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
        supersedesEntryIds: input.supersedesEntryIds ?? [],
        originalBody: originalBody ? null : task.body ?? contract.objective,
      }, db);
      const now = Date.now();
      this.#conversations.supersedeExecutionSessionAndResetState(task.id, now, db);
      this.#tasks.authorizeAutomaticPhase(task.id, db);
      const agentId = resolveDelegatedAgentId(current.delegateAgentId, current.projectId);
      const started = this.start(task.id, current.version, { kind: 'agent', agentId }, {
        idempotencyKey: `revision-start:${input.idempotencyKey}`,
        actor,
        correlationId: input.idempotencyKey,
      });
      enqueueTaskChangedEvent(db, {
        taskId: task.id,
        version: started.ok ? started.model.task.version : current.version,
        changedFields: ['contract', 'body', 'phase', 'runs', 'context'],
        actor,
      });
      return started.ok ? started : { ok: true, model: this.#projector.get(task.id)! };
    });
  }

  /**
   * Unified state-adaptive follow-up on an existing Task:
   * - unstarted: merges new direction into the brief and validates the selected worker
   * - running / queued: posts steer instruction to active Worker
   * - waiting: auto-resolves collaboration / user_input / paused / run_decision waits and resumes
   * - completed / review / failed: wakes existing Worker session with full warm context (or reallocates if needed)
   */
  followUp(input: {
    taskId: string;
    conversationId: string;
    instruction?: string;
    idempotencyKey: string;
    sourceRefs?: TurnContextRef[];
    requestedAgentId?: string;
    timeRange?: { from: string; to: string; timezone: string; expression: string };
  }): TaskFollowUpResult {
    const task = this.#tasks.get(input.taskId);
    if (!task || !this.#origins.owns(task.id, input.conversationId)) {
      return { ok: false, reason: 'not_found' };
    }
    const instruction = input.instruction?.trim() || (input.sourceRefs?.length ? 'Read the additional selected task inputs in the current handoff.' : '');
    if (!instruction || instruction.length > 8000 || !input.idempotencyKey.trim()) {
      throw new Error('Follow-up requires a bounded instruction and idempotency key');
    }
    const hash = requestHash(input);
    const saved = this.#commands.findProcessedCommand<{
      action: TaskFollowUpAction;
      runId?: string;
      conversationId?: string;
    }>(input.idempotencyKey, hash);
    if (saved) {
      return {
        ok: true,
        action: saved.action,
        model: this.#projector.project(task),
        ...(saved.runId ? { runId: saved.runId } : {}),
        ...(saved.conversationId ? { conversationId: saved.conversationId } : {}),
      };
    }

    if (task.phase === 'closed' && task.resolution === 'cancelled') {
      return { ok: false, reason: 'cancelled', model: this.#projector.project(task) };
    }

    return runSqliteWriteTransaction((db) => {
      promoteEphemeralTaskToDurable(task.id, 'user_follow_up', db);
      const actor: ActorRef = { kind: 'user' };
      const board = new TaskCollaborationRepository();
      const conversations = this.#conversations;
      const activeRun = this.#runs.getActiveRoot(task.id);
      const latestRun = activeRun ?? this.#runs.getLatestRoot(task.id);
      const waits = this.#runs.listActiveWaits(task.id);
      const recordOutcome = (action: TaskFollowUpAction, runId?: string, execConversationId?: string): TaskFollowUpResult => {
        this.recordCommand(db, {
          key: input.idempotencyKey,
          type: 'task.follow_up',
          subjectId: task.id,
          hash,
          result: { taskId: task.id, action, runId, conversationId: execConversationId },
        });
        return {
          ok: true,
          action,
          model: this.#projector.get(task.id)!,
          ...(runId ? { runId } : {}),
          ...(execConversationId ? { conversationId: execConversationId } : {}),
        };
      };

      if (activeRun && input.requestedAgentId && resolveDelegatedAgentId(input.requestedAgentId) !== activeRun.executorRef.agentId) {
        throw new Error('A running task cannot switch workers');
      }
      if (activeRun && input.sourceRefs?.length) appendTaskHandoffReferences(task.id, input.conversationId, input.sourceRefs);
      // 1. Active waits: respect non-bypassable host gates; auto-unblock collaboration/input/paused/decision waits.
      let appendedBoardEntry = false;
      if (waits.length > 0 && instruction) {
        const gateWaits = waits.filter(
          w => w.condition.type === 'connection' || w.kind === 'approval' || w.kind === 'dependency'
            || (!input.instruction?.trim() && ['run_decision', 'allocation_review'].includes(String(w.condition.type))),
        );
        const resolvableWaits = waits.filter(w => !gateWaits.includes(w));
        if (gateWaits.length > 0 && resolvableWaits.length === 0) {
          board.append({
            taskId: task.id,
            authorKind: 'main_agent',
            authorId: input.conversationId,
            kind: 'instruction',
            body: instruction,
            deliverToWorker: true,
            idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
          });
          return recordOutcome('saved_while_waiting_authorization', activeRun?.id, activeRun?.conversationId);
        }

        const questionWait = resolvableWaits.find(w => typeof w.condition.collaborationEntryId === 'string');
        const activeSession = conversations.getActiveSession(task.id);
        const savedEntry = board.append({
          taskId: task.id,
          authorKind: 'main_agent',
          authorId: input.conversationId,
          kind: questionWait ? 'answer' : 'instruction',
          body: instruction,
          ...(questionWait ? { causationId: String(questionWait.condition.collaborationEntryId) } : {}),
          deliverToWorker: true,
          idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
        });
        if (activeSession && gateWaits.length === 0) {
          board.markDelivered(savedEntry.id, activeSession.conversationId, activeSession.assignmentEpoch);
        }
        appendedBoardEntry = true;

        for (const wait of resolvableWaits) {
          if (wait.kind === 'user_input') {
            this.#context.add({
              taskId: task.id,
              targetKind: 'source',
              targetId: wait.id,
              role: 'input',
              title: wait.reason,
              pinned: true,
              metadata: { userAnswer: instruction },
              createdBy: actor,
            });
          }
          this.#runs.resolveWait({
            waitId: wait.id,
            actor,
            resolution: questionWait && wait.id === questionWait.id
              ? { kind: 'collaboration_answer', answer: instruction }
              : { kind: 'follow_up', instruction },
          });
        }

        if (gateWaits.length > 0) {
          return recordOutcome('saved_while_waiting_authorization', activeRun?.id, activeRun?.conversationId);
        }
        if (isRecurringTask(task.id, db)) {
          const remainingAttention = this.#runs.listActiveWaits(task.id).some(
            w => w.kind === 'approval' || w.kind === 'user_input' || w.condition.type === 'run_decision',
          );
          if (!remainingAttention) setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
        }
        if (activeRun) {
          enqueueTaskChangedEvent(db, { taskId: task.id, projectId: task.projectId, version: task.version, changedFields: ['runs', 'attention'], actor });
          return recordOutcome('unblocked_and_resumed', activeRun.id, activeRun.conversationId);
        }
      }

      // 2. Running / Queued / Verifying: steer the live Worker directly.
      if (activeRun) {
        if (!instruction) throw new Error('Follow-up on a running Task requires an instruction');
        board.append({
          taskId: task.id,
          authorKind: 'main_agent',
          authorId: input.conversationId,
          kind: 'instruction',
          body: instruction,
          deliverToWorker: true,
          idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
        });
        return recordOutcome('steered_running', activeRun.id, activeRun.conversationId);
      }

      // 3. Unstarted: merge into brief and start immediately with resolved agent.
      if (!latestRun) {
        let updated = task;
        if (instruction) {
          if (!appendedBoardEntry) {
            board.append({
              taskId: task.id,
              authorKind: 'main_agent',
              authorId: input.conversationId,
              kind: 'instruction',
              body: instruction,
              deliverToWorker: false,
              idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
            });
          }
          const nextBody = [task.body ?? task.contract?.objective ?? task.title, `## Follow-up instruction\n${instruction}`]
            .filter(Boolean)
            .join('\n\n');
          updated = this.#tasks.update(task.id, { expectedVersion: task.version, body: nextBody }) ?? task;
        }
        if (input.sourceRefs?.length) {
          captureTaskHandoff(task.id, input.conversationId, updated.body ?? task.title, input.sourceRefs);
        }
        const resolvedAgentId = resolveDelegatedAgentId(input.requestedAgentId ?? updated.delegateAgentId, updated.projectId);
        this.#tasks.authorizeAutomaticPhase(task.id, db);
        const started = this.start(task.id, updated.version, { kind: 'agent', agentId: resolvedAgentId }, {
          idempotencyKey: `follow-up-start:${input.idempotencyKey}`,
          actor,
          correlationId: input.idempotencyKey,
        });
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: started.ok ? started.model.task.version : updated.version,
          changedFields: ['body', 'contract', 'phase', 'runs', 'attention'],
          actor,
        });
        return recordOutcome('updated_allocation', started.ok ? started.runId : undefined);
      }

      if (!instruction) throw new Error('Follow-up on a completed Task requires an instruction');

      // 4. Completed / Review / Ended: Warm Session Continuation (preserve existing Worker session & context).
      if (!appendedBoardEntry) {
        board.append({
          taskId: task.id,
          authorKind: 'main_agent',
          authorId: input.conversationId,
          kind: 'instruction',
          body: instruction,
          deliverToWorker: false,
          idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
        });
      }
      this.#tasks.authorizeAutomaticPhase(task.id, db);
      let current = task.phase !== 'active'
        ? this.#tasks.setLifecycle({
            taskId: task.id,
            expectedVersion: task.version,
            phase: 'active',
            actor,
            source: 'api',
            operationId: input.idempotencyKey,
          })!
        : task;

      const contract = current.contract!;
      const baseObjective = this.#tasks.getInitialObjective(task.id, db)
        ?? contract.objective.split(/\n(?:Current revision|Follow-up):/)[0]!.trim();
      const baseBrief = task.body ?? baseObjective;
      const nextBrief = `${baseBrief}\n\n## Follow-up\n${instruction}`;
      current = this.#tasks.update(task.id, { expectedVersion: current.version, body: nextBrief }) ?? current;
      current = this.#tasks.reviseContract({
        ...contract,
        taskId: task.id,
        expectedVersion: current.version,
        objective: `${baseObjective}\nFollow-up: ${instruction}`,
        createdBy: actor,
      })!;

      this.#origins.refreshOriginContext({
        taskId: task.id,
        conversationId: input.conversationId,
        preserveExistingInputId: true,
      }, db);

      const latestDeliveryRow = this.#deliveries.getLatestForTask(task.id, db);
      const refs: TurnContextRef[] = [...(input.sourceRefs ?? [])];
      if (latestDeliveryRow) {
        const parsedDelivery = JSON.parse(latestDeliveryRow.payloadJson) as {
          deliveryId: string;
          taskRunId: string;
          assignmentEpoch: number;
          outcome: { outcomeId: string; deliverables: Array<{ artifactId: string; availability: string }> };
        };
        const expectedVer = resultReferenceVersion(parsedDelivery as never);
        for (const sourceId of [
          'body',
          ...parsedDelivery.outcome.deliverables.filter(item => item.availability === 'available').map(item => item.artifactId),
        ]) {
          const ref: TurnContextRef = {
            kind: 'result',
            sourceId: resultReferenceId(parsedDelivery.deliveryId, sourceId),
            expectedVersion: expectedVer,
          };
          if (!refs.some(item => item.kind === ref.kind && item.sourceId === ref.sourceId)) refs.push(ref);
        }
      }
      if (refs.length > 56) throw new Error('Too many task sources');
      captureTaskHandoff(task.id, input.conversationId, nextBrief, refs.length ? refs : undefined);


      const priorSession = conversations.getActiveSession(task.id)
        ?? conversations.listSessions(task.id).find(session => session.role === 'execution');
      const priorAgentId = priorSession?.agentId
        ?? conversations.getState(task.id)?.currentExecutorAgentId
        ?? current.delegateAgentId
        ?? (typeof latestRun.executorRef.agentId === 'string' ? latestRun.executorRef.agentId : undefined);
      const catalogAgent = priorAgentId ? new AgentCatalogRepository().get(priorAgentId) : undefined;
      const warmSessionValid = Boolean(
        priorSession?.conversationId
          && priorAgentId
          && catalogAgent
          && catalogAgent.enabled !== false
          && catalogAgent.provisioningState === 'ready'
          && (!input.requestedAgentId || input.requestedAgentId === priorAgentId)
          && conversations.sessionExists(priorSession.conversationId, db),
      );

      if (warmSessionValid) {
        const newRun = this.#runs.create({
          taskId: task.id,
          executorKind: 'agent',
          executorRef: { agentId: priorAgentId! },
          trigger: {
            kind: 'follow_up',
            actor,
            instruction,
            previousRunId: latestRun.id,
          },
          correlationId: input.idempotencyKey,
          idempotencyKey: `follow-up-run:${input.idempotencyKey}`,
          contractVersion: current.latestContractVersion,
          conversationId: priorSession!.conversationId,
          retryPolicy: { maxAttempts: 3 },
        });
        conversations.activateExecutionSession({
          taskId: task.id,
          conversationId: priorSession!.conversationId,
          agentId: priorAgentId!,
          runId: newRun.id,
        });
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: current.projectId,
          version: current.version,
          changedFields: ['contract', 'body', 'phase', 'runs', 'context'],
          actor,
        });
        return recordOutcome('continued_warm_session', newRun.id, priorSession!.conversationId);
      }

      // Fallback when prior session was deleted or user requested switching to another Specialist.
      const now = Date.now();
      conversations.supersedeExecutionSessionAndResetState(task.id, now, db);
      const nextAgentId = resolveDelegatedAgentId(input.requestedAgentId ?? current.delegateAgentId, current.projectId);
      const started = this.start(task.id, current.version, { kind: 'agent', agentId: nextAgentId }, {
        idempotencyKey: `follow-up-realloc:${input.idempotencyKey}`,
        actor,
        correlationId: input.idempotencyKey,
      });
      enqueueTaskChangedEvent(db, {
        taskId: task.id,
        projectId: current.projectId,
        version: started.ok ? started.model.task.version : current.version,
        changedFields: ['contract', 'body', 'phase', 'runs', 'context'],
        actor,
      });
      return recordOutcome('reallocated_continuation', started.ok ? started.runId : undefined);
    });
  }

  execute(input: {
    taskId: string;
    idempotencyKey: string;
    expectedVersion: number;
    command: TaskCommand;
    actor?: ActorRef;
    triggerContext?: Record<string, unknown>;
    source?: TaskChangeSource;
    retry?: TaskRunRetry;
    allocationSources?: TurnContextRef[];
  }): TaskApplicationResult {
    const actor = input.actor ?? { kind: 'user' };
    const task = this.#tasks.get(input.taskId);
    if (!task) return { ok: false, reason: 'not_found' };
    const model = this.#projector.project(task);
    if (task.version !== input.expectedVersion) return { ok: false, reason: 'conflict', model };
    if (input.allocationSources && input.command.type !== 'retry_allocation') return { ok: false, reason: 'invalid_transition', model };
    const commandHash = requestHash(input.allocationSources ? { taskId: input.taskId, command: input.command, sources: input.allocationSources } : input.command);
    const duplicate = this.readCommand(input.idempotencyKey, commandHash);
    if (duplicate) return { ok: true, model };
    if (actor.kind !== 'user' && ['move', 'mark_ready', 'request_review', 'close', 'reopen'].includes(input.command.type)
      && !this.#tasks.automaticStartAllowed(task.id)) return { ok: false, reason: 'blocked', model };

    return runSqliteWriteTransaction((db) => {
      const lifecycle = (phase: Parameters<TaskRepository['setLifecycle']>[0]['phase'],
        resolution?: Parameters<TaskRepository['setLifecycle']>[0]['resolution']) =>
        this.lifecycle(task.id, task.version, phase, resolution, {
          actor, source: input.source ?? (actor.kind === 'user' ? 'api' : 'runtime'), operationId: input.idempotencyKey, manual: actor.kind === 'user',
          runId: this.#runs.getActiveRoot(task.id)?.id,
        });
      let result: TaskApplicationResult;
      switch (input.command.type) {
        case 'move': {
          const reviews = new TaskCriterionReviewRepository();
          if (actor.kind !== 'user' && input.command.phase === 'closed'
            && (input.command.resolution ?? 'done') === 'done'
            && (!reviews.allPassed(task) || !reviews.workspaceVerified(task)
              || this.#runs.getActiveRoot(task.id) || this.#runs.listActiveWaits(task.id).length)) {
            result = { ok: false, reason: 'blocked', model };
            break;
          }
          result = task.phase !== input.command.phase
            ? lifecycle(input.command.phase, input.command.phase === 'closed' ? input.command.resolution ?? 'done' : undefined)
            : { ok: false, reason: 'invalid_transition', model };
          break;
        }
        case 'mark_ready':
          result = task.phase === 'backlog'
            ? lifecycle('ready')
            : { ok: false, reason: 'invalid_transition', model };
          break;
        case 'retry_allocation': {
          if (task.phase === 'closed' || this.#runs.getActiveRoot(task.id) || this.#runs.listActiveWaits(task.id).length) {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          const agentId = resolveDelegatedAgentId(task.delegateAgentId, task.projectId);
          result = this.start(task.id, task.version, { kind: 'agent', agentId }, {
            idempotencyKey: input.idempotencyKey,
            actor,
            correlationId: input.idempotencyKey,
          });
          break;
        }
        case 'start':
          result = this.start(task.id, task.version, input.command.executor, {
            idempotencyKey: input.idempotencyKey,
            scheduleAt: input.command.scheduleAt,
            actor,
            correlationId: input.idempotencyKey,
            triggerContext: input.triggerContext,
            retry: input.retry,
          });
          break;
        case 'request_review':
          result = task.phase === 'active'
            && !this.#runs.getActiveRoot(task.id)
            && this.#runs.listActiveWaits(task.id).length === 0
            ? lifecycle('review')
            : { ok: false, reason: 'invalid_transition', model };
          break;
        case 'close': {
          const run = this.#runs.getLatestRoot(task.id);
          const reviews = new TaskCriterionReviewRepository();
          const waits = this.#runs.listActiveWaits(task.id);
          result = input.command.resolution === 'done'
            && ((run && (task.contract?.acceptancePolicy !== 'verified_auto' || !reviews.target(task)))
              || !reviews.workspaceVerified(task)
              || waits.some(wait => wait.condition.type === 'run_decision')
              || (actor.kind !== 'user' && (!reviews.allPassed(task) || waits.length > 0)))
            ? { ok: false, reason: 'blocked', model }
            : lifecycle('closed', input.command.resolution);
          if (result.ok) {
            const now = Date.now();
            if (input.command.resolution !== 'done') {
              const activeRun = this.#runs.getActiveRoot(task.id);
              if (activeRun && (activeRun.status === 'queued' || (activeRun.status === 'waiting' && activeRun.startedAt === undefined))) {
                const reason = resolveTaskLocale(task) === 'zh' ? '任务已关闭' : 'Task closed';
                this.#runs.finalize({
                  runId: activeRun.id,
                  expectedVersion: activeRun.version,
                  actor,
                  terminalCode: 'task_closed',
                  terminalMessage: reason,
                  receipt: {
                    status: 'cancelled',
                    summary: reason,
                    changes: [],
                    evidence: [],
                    verification: { status: 'unverified', checks: [] },
                    remainingWork: [],
                    needsUser: false,
                  },
                });
              }
            }
            if (!this.#runs.getActiveRoot(task.id)) {
              this.#conversations.markIdle(task.id, now, db);
            }
            result = { ok: true, model: this.#projector.get(task.id)! };
          }
          break;
        }
        case 'signoff': {
          const reviews = new TaskCriterionReviewRepository();
          const target = reviews.target(task);
          if (actor.kind !== 'user' || !target || target.id !== input.command.resultId || !reviews.canSignOff(task, target)) {
            result = { ok: false, reason: 'blocked', model };
            break;
          }
          result = lifecycle('closed', 'done');
          if (result.ok) {
            const now = Date.now();
            this.#commands.recordSignoff({ resultId: target.id, actor, signedAt: now }, db);
            if (!this.#runs.getActiveRoot(task.id)) {
              this.#conversations.markIdle(task.id, now, db);
            }
            result = { ok: true, model: this.#projector.get(task.id)! };
          }
          break;
        }
        case 'reopen': {
          if (task.phase !== 'closed') {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          if (input.command.phase === 'review' && !new TaskCriterionReviewRepository().target(task)) {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          result = lifecycle(input.command.phase);
          break;
        }
        case 'add_wait': {
          if (task.phase === 'closed' || input.command.wait.condition.type === 'run_decision') {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          const activeRun = this.#runs.getActiveRoot(task.id);
          this.#runs.createWait({
            taskId: task.id,
            ...(activeRun ? { taskRunId: activeRun.id } : {}),
            actor,
            ...input.command.wait,
          });
          if (isTaskDelegated(task.id, db)) {
            promoteEphemeralTaskToDurable(task.id, 'wait_required', db);
            if (isRecurringTask(task.id, db) && (input.command.wait.kind === 'approval' || input.command.wait.kind === 'user_input')) {
              setRecurringAttentionStatus(task.id, 'needs_user', Date.now(), db);
            }
          }
          if (activeRun && (
            activeRun.status === 'queued'
            || activeRun.status === 'running'
            || activeRun.status === 'verifying'
          )) {
            this.#runs.setStatus({
              runId: activeRun.id,
              expectedVersion: activeRun.version,
              from: [activeRun.status],
              to: 'waiting',
              actor,
            });
          }
          result = { ok: true, model: this.#projector.get(task.id)! };
          break;
        }
        case 'resolve_wait': {
          const wait = this.#runs.getWait(input.command.waitId);
          if (!wait || wait.taskId !== task.id) {
            result = { ok: false, reason: 'not_found', model };
          } else if (wait.status !== 'active' || (task.phase === 'closed' && task.resolution !== 'done')
            || wait.condition.type === 'connection' || wait.condition.type === 'run_decision') {
            result = { ok: false, reason: 'invalid_transition', model };
          } else {
            const response = input.command.resolution as { kind?: string; answer?: unknown; decision?: unknown } | undefined;
            if ((wait.kind === 'approval' && response?.kind !== 'task_approval')
              || (wait.kind === 'user_input' && response?.kind !== 'user_answer')) {
              result = { ok: false, reason: 'invalid_transition', model };
              break;
            }
            if (response?.kind === 'task_approval') {
              if (actor.kind !== 'user' || wait.kind !== 'approval' || typeof wait.condition.capability !== 'string'
                || (response.decision !== 'approve' && response.decision !== 'deny')) {
                result = { ok: false, reason: 'invalid_transition', model };
                break;
              }
              if (response.decision === 'deny') {
                if (!this.#runs.listActiveWaits(task.id).some(item => item.kind === 'paused')) {
                  this.#runs.createWait({ taskId: task.id, kind: 'paused', reason: resolveTaskLocale(task) === 'zh' ? '用户已拒绝授权' : 'Approval declined by user', condition: { approvalWaitId: wait.id } });
                }
                const active = this.#runs.getActiveRoot(task.id);
                if (active && ['queued', 'running', 'verifying'].includes(active.status)) {
                  this.#runs.setStatus({ runId: active.id, expectedVersion: active.version, from: [active.status], to: 'waiting', actor });
                }
                result = { ok: true, model: this.#projector.get(task.id)! };
                break;
              }
              this.#context.grant({ taskId: task.id, capability: wait.condition.capability,
                scope: { waitId: wait.id, contractVersion: task.latestContractVersion }, grantedBy: actor });
            }
            if (response?.kind === 'user_answer') {
              if (actor.kind !== 'user' || wait.kind !== 'user_input' || typeof response.answer !== 'string'
                || !response.answer.trim() || response.answer.length > 12000) {
                result = { ok: false, reason: 'invalid_transition', model };
                break;
              }
              this.#context.add({ taskId: task.id, targetKind: 'source', targetId: wait.id, role: 'input',
                title: wait.reason, pinned: true, metadata: { userAnswer: response.answer.trim() }, createdBy: actor });
            }
            this.#runs.resolveWait({
              waitId: wait.id,
              actor,
              resolution: input.command.resolution,
            });
            if (isRecurringTask(task.id, db)) {
              const remainingAttention = this.#runs.listActiveWaits(task.id).some(
                w => w.kind === 'approval' || w.kind === 'user_input' || w.condition.type === 'run_decision',
              );
              if (!remainingAttention) setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
            }
            const executor = TaskExecutorSelectionSchema.safeParse(wait.condition.executor);
            result = task.phase !== 'closed' && response?.kind === 'task_approval' && executor.success
              && !this.#runs.getActiveRoot(task.id) && this.#runs.listActiveWaits(task.id).length === 0
              ? this.start(task.id, task.version, executor.data, {
                idempotencyKey: input.idempotencyKey, actor, correlationId: input.idempotencyKey,
              })
              : { ok: true, model: this.#projector.get(task.id)! };
            if (result.ok === false && result.reason === 'blocked') result = { ok: true, model: this.#projector.get(task.id)! };
          }
          break;
        }
        case 'revise_contract': {
          const updated = this.#tasks.reviseContract({
            taskId: task.id,
            expectedVersion: task.version,
            ...input.command.contract,
            createdBy: actor,
          });
          result = updated
            ? { ok: true, model: this.#projector.project(updated) }
            : { ok: false, reason: 'conflict', model: this.#projector.get(task.id) };
          break;
        }
      }
      if (result.ok === false) {
        if (result.reason === 'blocked') {
          const waits = this.#runs.listActiveWaits(task.id);
          if (!isAssistantDelegatedTask(task.id) && !waits.some((wait) => wait.kind === 'approval' || wait.kind === 'user_input')) {
            enqueueTaskAttentionRequiredEvent(db, {
              taskId: task.id,
              taskTitle: task.title,
              ...(task.projectId ? { projectId: task.projectId } : {}),
              reason: 'blocked',
              correlationId: input.idempotencyKey,
            });
          }
        }
        return result;
      }
      this.recordCommand(db, {
        key: input.idempotencyKey,
        type: `task.${input.command.type}`,
        subjectId: task.id,
        hash: commandHash,
        result: { taskId: task.id, runId: result.runId },
      });
      this.enqueueEvent(db, 'task.commanded.v2', task.id, input.idempotencyKey, {
        taskId: task.id,
        command: input.command.type,
        phase: result.model.task.phase,
        operationalState: result.model.operationalState,
        projectId: result.model.task.projectId,
        runId: result.runId,
      });
      if (result.model.task.phase !== task.phase) {
        this.enqueueEvent(db, 'task.phase_changed.v2', task.id, input.idempotencyKey, {
          task: { id: result.model.task.id, title: result.model.task.title },
          taskId: task.id,
          actor, source: input.source ?? (actor.kind === 'user' ? 'api' : 'runtime'),
          from: task.phase,
          to: result.model.task.phase,
          resolution: result.model.task.resolution,
          projectId: result.model.task.projectId,
        });
      }
      enqueueTaskChangedEvent(db, {
        taskId: result.model.task.id,
        projectId: result.model.task.projectId,
        version: result.model.task.version,
        changedFields: commandChangedFields(input.command),
        ...(input.command.type === 'resolve_wait' ? { waitId: input.command.waitId } : {}),
        actor,
      });
      return result;
    });
  }

  completeRun(input: {
    runId: string;
    expectedRunVersion: number;
    receipt: Omit<TaskRunReceipt, 'runId' | 'finalizedAt'>;
    actor?: ActorRef;
    terminalCode?: string;
    terminalMessage?: string;
    suppressAttention?: boolean;
    resultText?: string;
    delivered?: boolean;
    hostArtifact?: { id: string; sha256?: string };
    reviewedInstructionSequence?: number;
    unconfirmedEffect?: UnconfirmedToolEffect;
  }): TaskApplicationResult {
    return runSqliteWriteTransaction((db) => {
      const run = this.#runs.get(input.runId);
      if (!run) return { ok: false, reason: 'not_found' };
      if (run.version !== input.expectedRunVersion) {
        return { ok: false, reason: 'conflict', model: this.#projector.get(run.taskId) };
      }
      const task = this.#tasks.require(run.taskId);
      const zh = resolveTaskLocale(task) === 'zh';
      const personal = isAssistantDelegatedTask(task.id);
      const activeConversationId = new TaskConversationRepository().getState(task.id)?.activeConversationId;
      const alreadyWaiting = this.#runs.listActiveWaits(task.id).length > 0;
      const current = !run.parentRunId && run.contractVersion === task.latestContractVersion
        && (!run.conversationId || !activeConversationId || run.conversationId === activeConversationId);
      const phaseUnchanged = this.#tasks.runPhaseUnchanged(task.id, run.id);
      const latestInstructionSequence = taskInstructionSequence(task.id);
      const currentInstructions = latestInstructionSequence === (run.instructionSequenceAtStart ?? 0)
        || latestInstructionSequence === input.reviewedInstructionSequence;
      const instructionGap = zh ? '尚未核验运行期间补充的指令。'
        : 'Directions added during execution still need verification.';
      const workspaceFiles = !run.parentRunId && input.receipt.status === 'succeeded'
        ? verifyTaskWorkspace(task, run.policySnapshot?.workspaceBaseline) : [];
      const missingWorkspaceFiles = workspaceFiles.filter(file => !file.verified);
      const workspaceGaps = missingWorkspaceFiles.map(file => zh
        ? `目标位置待核验：${file.relativePath || '工作区文件'}` : `Workspace target needs verification: ${file.relativePath || 'workspace file'}`);
      let receipt = !currentInstructions && input.receipt.status === 'succeeded'
        ? { ...input.receipt, completionVerdict: 'partial' as const, verification: { status: 'unverified' as const, checks: [] },
          remainingWork: [...input.receipt.remainingWork, instructionGap, ...workspaceGaps] }
        : workspaceGaps.length ? { ...input.receipt, completionVerdict: 'partial' as const,
          remainingWork: [...input.receipt.remainingWork, ...workspaceGaps] } : input.receipt;
      let unconfirmedEffect = input.unconfirmedEffect;
      const criteria = task.contract?.acceptanceCriteria ?? [];
      const allCriteriaVerified = (verified: Set<string>) => criteria.length > 0
        && criteria.every((_, index) => verified.has(taskCheckId(task.id, run.contractVersion, index)));
      const lightweightDelivery = isLightweightDefaultContract(task.contract)
        && Boolean(input.delivered || input.hostArtifact || (input.resultText?.trim() && input.resultText.trim() !== 'NO_REPLY'));
      if (current && phaseUnchanged && task.phase !== 'closed' && !alreadyWaiting
        && receipt.status === 'succeeded' && !receipt.needsUser) {
        if (run.conversationId) {
          unconfirmedEffect ??= findUnconfirmedToolEffect(loadTranscriptRowsForSession(run.conversationId), {
            allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS, allowMissingReadTools: RECOVERY_READ_TOOLS,
            allowSupersededAbortedTurns: true,
          });
        }
        if (unconfirmedEffect) {
          const nextAction = zh ? '请先确认上一次操作是否已生效。' : 'Confirm whether the previous operation took effect.';
          receipt = { ...receipt, status: 'failed', completionVerdict: 'partial', needsUser: true, nextAction,
            verification: { ...receipt.verification, status: 'unverified' },
            failure: { code: 'tool_outcome_unconfirmed', phase: 'execution', recoveryAction: nextAction } };
        } else if (personal && currentInstructions && task.contract?.acceptancePolicy === 'verified_auto'
          && !input.hostArtifact && !run.policySnapshot?.repairFingerprint && missingWorkspaceFiles.length
          && missingWorkspaceFiles.every(file => file.status === 'missing')
          && this.#runs.scheduleContinuation({ runId: run.id, expectedVersion: run.version,
            reason: 'acceptance_repair', repairFingerprint: requestHash({ workspaceGaps }),
            message: ['Restore only these missing requested workspace files from recorded work.',
              'Do not repeat external operations.', ...workspaceGaps].join('\n') })) {
          return { ok: true, model: this.#projector.project(task) };
        } else if (!lightweightDelivery && currentInstructions && (criteria.length || task.contract?.acceptancePolicy === 'verified_auto')) {
          const verification = bindTaskVerification(run, receipt.verification, criteria);
          const verified = verifiedTaskCheckIds({ ...receipt, verification });
          if (verification.status !== 'passed' || !allCriteriaVerified(verified)) {
            const gaps = criteria.filter((_, index) => !verified.has(taskCheckId(task.id, run.contractVersion, index)));
            receipt = { ...receipt, completionVerdict: 'partial',
              verification: { ...verification, status: verification.status === 'failed' ? 'failed' : 'unverified' },
              remainingWork: [...new Set([...receipt.remainingWork, ...gaps])] };
          }
        }
      }
      if (personal && current && receipt.status === 'failed' && receipt.needsUser && unconfirmedEffect) {
        const reasonCode = receipt.failure?.code ?? 'tool_outcome_unconfirmed';
        if (isReadOnlyRetryDecision({ type: 'run_decision', reasonCode, operation: unconfirmedEffect }, false)
          && isReadOnlyTaskRetry(task, run)) {
          receipt = { ...receipt, needsUser: false, nextAction: undefined, failure: {
            code: reasonCode, phase: receipt.failure?.phase ?? 'execution',
            recoveryAction: zh ? '可从原任务重试只读操作。' : 'Read-only execution can be retried from the original task.',
          } };
        }
      }
      const finalized = this.#runs.finalize({
        runId: run.id,
        expectedVersion: run.version,
        receipt,
        reviewedInstructionSequence: input.reviewedInstructionSequence,
        workspaceFiles,
        actor: input.actor,
        terminalCode: input.terminalCode,
        terminalMessage: input.terminalMessage,
      });
      if (!finalized) {
        return { ok: false, reason: 'conflict', model: this.#projector.get(run.taskId) };
      }
      if (mcpDelegatedRunPrincipal(run) && input.resultText?.trim() && input.resultText.trim() !== 'NO_REPLY') {
        delegatedRunText.set(run.id, input.resultText);
      }
      const decisionReason = receipt.needsUser
        ? receipt.nextAction?.trim() || receipt.failure?.recoveryAction?.trim() || receipt.summary.trim()
          || (zh ? '请核对上次执行结果' : 'Check the previous run result')
        : undefined;
      const reasonCode = receipt.failure?.code ?? (unconfirmedEffect ? 'tool_outcome_unconfirmed' : undefined);
      const decisionWait = current && decisionReason && task.phase !== 'closed'
        ? this.#runs.createWait({ taskId: task.id, taskRunId: run.id, kind: 'external_event', reason: decisionReason,
          condition: { type: 'run_decision', contractVersion: run.contractVersion, ...(reasonCode ? { reasonCode } : {}),
            ...(unconfirmedEffect ? { operation: unconfirmedEffect } : {}) } }) : undefined;
      // Late and child receipts cannot override a user's pause/close decision
      // or certify a newer contract.
      if (!current || alreadyWaiting || (task.phase === 'closed' && task.resolution !== 'done')) {
        enqueueTaskChangedEvent(db, {
          taskId: task.id, projectId: task.projectId, version: task.version,
          changedFields: ['runs', 'receipts'], actor: input.actor,
          source: input.actor ? undefined : 'runtime',
        });
        return { ok: true, model: this.#projector.project(task) };
      }
      new TaskCollaborationRepository().append({
        taskId: run.taskId, taskRunId: run.id, authorKind: 'system', authorId: 'task-run',
        kind: receipt.status === 'succeeded' && !receipt.needsUser && currentInstructions ? 'result' : 'failure',
        body: (decisionReason ?? (!currentInstructions ? instructionGap : receipt.summary)).slice(0, 8000) || (zh
          ? receipt.status === 'succeeded' ? '任务执行完成' : '任务执行失败'
          : receipt.status === 'succeeded' ? 'TaskRun completed' : 'TaskRun failed'),
        idempotencyKey: `task-run-receipt:${run.id}`,
      });
      const delegated = isTaskDelegated(task.id, db);
      const recurring = isRecurringTask(task.id, db);

      // Report Mode intercept: undelegated system-discovered tasks never push directly to Main Chat
      // or surface as durable user tasks; enqueue both result & failure directly into `task_proactive_reports`.
      if (!delegated && (receipt.status === 'succeeded' || receipt.status === 'failed')) {
        enqueueTaskProactiveReport({
          taskId: task.id,
          taskRunId: run.id,
          ownerId: task.ownerId ?? 'local-owner',
          kind: receipt.status === 'failed' ? 'failure' : 'result',
          summary: (input.resultText?.trim() || receipt.summary || task.title).slice(0, 4_000),
          payload: {
            taskTitle: task.title,
            objective: task.contract?.objective,
            outcomeStatus: receipt.status,
            completionVerdict: receipt.completionVerdict,
          },
          now: Date.now(),
          db,
        });
      } else if (currentInstructions && (receipt.status === 'succeeded' || receipt.status === 'failed')) {
        new TaskResultDeliveryRepository().enqueue(run.id, receipt.summary, receipt.status, input.resultText, input.hostArtifact,
          missingWorkspaceFiles.length > 0 || receipt.completionVerdict === 'partial');
      }
      if (!phaseUnchanged || task.phase === 'closed') {
        enqueueTaskChangedEvent(db, { taskId: task.id, projectId: task.projectId, version: task.version,
          changedFields: ['runs', 'receipts'], source: 'runtime' });
        return { ok: true, model: this.#projector.project(task) };
      }
      if (receipt.status !== 'succeeded' || (personal && decisionReason)) {
        if (delegated) {
          promoteEphemeralTaskToDurable(task.id, receipt.status !== 'succeeded' ? 'run_failed' : 'needs_user_review', db);
          if (recurring && decisionWait) {
            setRecurringAttentionStatus(task.id, 'needs_user', Date.now(), db);
          }
        }
        const model = this.#projector.project(task);
        const notify = delegated && (!personal || (receipt.status !== 'cancelled' && (decisionReason || receipt.failure?.phase === 'preflight')));
        if (!input.suppressAttention && notify) enqueueTaskAttentionRequiredEvent(db, {
          taskId: task.id,
          taskTitle: task.title,
          ...(task.projectId ? { projectId: task.projectId } : {}),
          ...(personal && decisionWait ? { waitId: decisionWait.id } : {}),
          reason: personal && decisionReason ? 'user_input' : 'failed',
          detail: decisionReason ?? input.terminalMessage ?? receipt.summary,
          correlationId: run.id,
        });
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: task.version,
          changedFields: ['runs', 'receipts', 'attention'],
          actor: input.actor,
          source: input.actor ? undefined : 'runtime',
        });
        return { ok: true, model };
      }
      // Recurring tasks stay active across recurring triggered runs until explicitly ended.
      if (recurring) {
        if (delegated && !decisionWait && this.#runs.listActiveWaits(task.id).every(
          w => w.kind !== 'approval' && w.kind !== 'user_input' && w.condition.type !== 'run_decision',
        )) {
          setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
        }
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: task.version,
          changedFields: ['runs', 'receipts'],
          actor: input.actor,
          source: input.actor ? undefined : 'runtime',
        });
        return { ok: true, model: this.#projector.project(task) };
      }
      const criteriaVerified = allCriteriaVerified(verifiedTaskCheckIds(this.#runs.getReceipt(run.id)));
      const humanReviewBlocksCompletion = new TaskCriterionReviewRepository().list(task.id, task.latestContractVersion)
        .some(review => review.status !== 'passed');
      const hasWaits = this.#runs.listActiveWaits(task.id).length > 0;
      const verified = !humanReviewBlocksCompletion && !hasWaits && currentInstructions && !unconfirmedEffect
        && ((criteriaVerified && receipt.verification.status === 'passed')
          || (lightweightDelivery && receipt.verification.status !== 'failed'))
        && receipt.completionVerdict === 'achieved'
        && receipt.remainingWork.length === 0
        && !receipt.needsUser;
      const phase = task.contract?.acceptancePolicy === 'verified_auto' && verified
        ? 'closed'
        : 'review';
      if (delegated) {
        if (input.hostArtifact) {
          promoteEphemeralTaskToDurable(task.id, 'deliverables_produced', db);
        } else if (phase === 'review') {
          promoteEphemeralTaskToDurable(task.id, 'needs_user_review', db);
        }
      }
      const updated = this.#tasks.setLifecycle({
        taskId: task.id,
        expectedVersion: task.version,
        actor: input.actor ?? { kind: 'system' }, source: 'runtime', runId: run.id,
        phase,
        ...(phase === 'closed' ? { resolution: 'done' as const } : {}),
      });
      if (!updated) throw new Error('Task changed while its run was being finalized');
      this.enqueueEvent(db, 'task.phase_changed.v2', updated.id, run.id, {
        task: { id: updated.id, title: updated.title },
        taskId: updated.id,
        actor: input.actor ?? { kind: 'system' }, source: 'runtime',
        from: task.phase,
        to: updated.phase,
        resolution: updated.resolution,
        projectId: updated.projectId,
      });
      enqueueTaskChangedEvent(db, {
        taskId: updated.id,
        projectId: updated.projectId,
        version: updated.version,
        changedFields: ['phase', 'resolution', 'runs', 'receipts', 'attention'],
        actor: input.actor,
        source: input.actor ? undefined : 'runtime',
      });
      return { ok: true, model: this.#projector.project(updated) };
    });
  }

  private start(
    taskId: string,
    expectedVersion: number,
    executor: TaskExecutorSelection,
    options: {
      idempotencyKey: string;
      scheduleAt?: number;
      actor: ActorRef;
      correlationId: string;
      triggerContext?: Record<string, unknown>;
      retry?: TaskRunRetry;
    },
  ): TaskApplicationResult {
    const task = this.#tasks.get(taskId);
    if (!task || task.version !== expectedVersion) {
      return task
        ? { ok: false, reason: 'conflict', model: this.#projector.project(task) }
        : { ok: false, reason: 'not_found' };
    }
    if (options.actor.kind !== 'user' && !this.#tasks.automaticStartAllowed(taskId)) {
      return { ok: false, reason: 'blocked', model: this.#projector.project(task) };
    }
    if (task.phase === 'closed' || this.#runs.getActiveRoot(taskId)) {
      return { ok: false, reason: 'invalid_transition', model: this.#projector.project(task) };
    }

    const waits = this.#runs.listActiveWaits(taskId);
    const retryDecisions = waits.filter(wait => wait.taskRunId === options.retry?.runId
      && wait.condition.type === 'run_decision' && options.retry?.decisionWaitIds.includes(wait.id));
    if (waits.length !== retryDecisions.length) {
      return { ok: false, reason: 'blocked', model: this.#projector.project(task) };
    }

    const blocking = this.#dependencies.listBlocking(taskId);
    if (blocking.length > 0) {
      const existingWaits = this.#runs.listActiveWaits(taskId);
      for (const dependency of blocking) {
        if (existingWaits.some((wait) =>
          wait.kind === 'dependency' && wait.condition.dependsOnTaskId === dependency.id)) continue;
        this.#runs.createWait({
          taskId,
          kind: 'dependency',
          reason: resolveTaskLocale(task) === 'zh' ? `等待：${dependency.title}` : `Waiting for ${dependency.title}`,
          condition: { dependsOnTaskId: dependency.id, executor },
        });
      }
      return { ok: false, reason: 'blocked', model: this.#projector.get(taskId)! };
    }

    const granted = new Set(this.#context.listActiveGrants(taskId).map((grant) => grant.capability));
    const missing = (task.contract?.approvalRequired ?? []).filter((boundary) => !granted.has(boundary));
    if (missing.length > 0) {
      for (const capability of missing) {
        this.#runs.createWait({
          taskId,
          kind: 'approval',
          reason: resolveTaskLocale(task) === 'zh' ? `需要授权：${capability}` : `Approval required: ${capability}`,
          condition: { capability, executor },
        });
      }
      return { ok: false, reason: 'blocked', model: this.#projector.get(taskId)! };
    }

    for (const wait of retryDecisions) {
      this.#runs.resolveWait({ waitId: wait.id, actor: options.actor, resolution: { reason: 'read_only_retry' } });
    }
    if (options.actor.kind === 'user') this.#tasks.authorizeAutomaticPhase(taskId);
    const run = this.#runs.create({
      taskId,
      executorKind: executor.kind,
      executorRef: executorRef(executor),
      trigger: {
        kind: options.actor.kind === 'user'
          ? 'user'
          : options.actor.id === 'task-signal'
            ? 'signal'
            : options.actor.kind,
        actor: options.actor,
        ...(options.triggerContext ? { context: options.triggerContext } : {}),
        ...(options.retry?.readOnly ? { readOnlyRetry: true } : {}),
        ...(options.retry?.originalRequestAt !== undefined ? { originalRequestAt: options.retry.originalRequestAt } : {}),
      },
      correlationId: options.correlationId,
      idempotencyKey: options.idempotencyKey,
      contractVersion: task.latestContractVersion,
      scheduledAt: options.scheduleAt,
      retryPolicy: { maxAttempts: 3 },
      retryOfRunId: options.retry?.runId,
    });
    const active = task.phase === 'active'
      ? task
      : this.#tasks.setLifecycle({
        taskId,
        expectedVersion: task.version,
        phase: 'active', actor: options.actor, source: 'runtime', runId: run.id,
      });
    if (!active) throw new Error('Task changed while its run was being created');
    return { ok: true, model: this.#projector.project(active), runId: run.id };
  }

  private lifecycle(
    taskId: string,
    expectedVersion: number,
    phase: Parameters<TaskRepository['setLifecycle']>[0]['phase'],
    resolution?: Parameters<TaskRepository['setLifecycle']>[0]['resolution'],
    metadata: Partial<Parameters<TaskRepository['setLifecycle']>[0]> = {},
  ): TaskApplicationResult {
    const updated = this.#tasks.setLifecycle({ ...metadata, taskId, expectedVersion, phase, resolution });
    return updated
      ? { ok: true, model: this.#projector.project(updated) }
      : { ok: false, reason: 'conflict', model: this.#projector.get(taskId) };
  }

  private recordCommand(
    db: DatabaseSync,
    input: { key: string; type: string; subjectId: string; hash: string; result: unknown },
  ): void {
    this.#commands.recordCommand(input, db);
  }

  private readCommand(key: string, hash: string): boolean {
    return this.#commands.hasProcessedCommand(key, hash);
  }

  private enqueueEvent(
    db: DatabaseSync,
    eventType: string,
    subjectId: string,
    correlationId: string,
    payload: unknown,
  ): void {
    this.#commands.enqueueOutboxEvent({ eventType, subjectId, correlationId, payload }, db);
  }
}
