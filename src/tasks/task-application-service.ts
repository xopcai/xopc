import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import {
  isTerminalTaskStatus,
  resultReferenceId,
  resultReferenceVersion,
  TaskExecutorSelectionSchema,
  type ActorRef,
  type TaskChangedField,
  type TaskChangeSource,
  type TaskCommand,
  type TaskCreateRequest,
  type TaskExecutorSelection,
  type TaskResultPolicy,
  type TaskRunReceipt,
  type TaskStatus,
} from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import {
  ACCEPTANCE_REPAIR_READ_TOOLS,
  findUnconfirmedToolEffect,
  RECOVERY_READ_TOOLS,
  type UnconfirmedToolEffect,
} from '../agent/orchestration/turn-recovery.js';
import type { TurnContextRef } from '../agent/source-context/types.js';
import { isAssistantDelegatedTask } from '../assistant/repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { delegatedRunText } from './delegated-run-result.js';
import { resolveDelegatedAgentId, type WorkerCapabilities } from './task-agent-resolution.js';
import { enqueueTaskAttentionRequiredEvent, enqueueTaskChangedEvent } from './task-change-events.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { TaskCommandRepository } from './task-command-repository.js';
import { TaskContextRepository } from './task-context-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import {
  appendTaskHandoffReferences,
  captureTaskHandoff,
  captureWorkspaceFileHandoff,
  type WorkspaceFileInput,
} from './task-handoff.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { resolveTaskLocale } from './task-language.js';
import { TaskOriginRepository } from './task-origin-repository.js';
import {
  enqueueTaskProactiveReport,
  isRecurringTask,
  isTaskDelegated,
  setRecurringAttentionStatus,
} from './task-proactive-state-repository.js';
import { TaskReadModelProjector, type TaskReadModel } from './task-read-model-projector.js';
import { TaskRepository } from './task-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { isReadOnlyRetryDecision, isReadOnlyTaskRetry } from './task-retry-policy.js';
import { mcpDelegatedRunPrincipal, TaskRunRepository } from './task-run-repository.js';
import { promoteEphemeralTaskToDurable } from './task-visibility.js';
import { verifyTaskWorkspace } from './task-workspace-verification.js';

export type TaskApplicationResult =
  | { ok: true; model: TaskReadModel; runId?: string }
  | { ok: false; reason: 'not_found' | 'conflict' | 'invalid_transition' | 'blocked'; model?: TaskReadModel };

export type TaskFollowUpAction =
  | 'started_queued'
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
    case 'complete':
    case 'cancel':
    case 'reopen':
      return ['status', 'attention'];
    case 'start':
    case 'resume':
      return ['status', 'runs', 'attention'];
    case 'add_wait':
    case 'resolve_wait':
      return ['status', 'runs', 'attention'];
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
      const activeRoot = this.#runs.getActiveRoot(existing.id);
      return { ok: true, model, ...(activeRoot ? { runId: activeRoot.id } : {}) };
    }

    return runSqliteWriteTransaction((db) => {
      const activation = input.activation ?? { mode: 'start' as const };
      const resolvedAgentId = input.delegateAgentId
        ?? (activation.mode === 'start' && activation.executor?.kind === 'agent'
          ? activation.executor.agentId
          : activation.mode === 'start' && !activation.executor
            ? resolveDelegatedAgentId(undefined, input.projectId, undefined, options?.workerCapabilities)
            : undefined);

      const task = this.#tasks.create({
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        body: input.body,
        status: 'queued',
        projectId: input.projectId,
        parentTaskId: input.parentTaskId,
        priority: input.priority ?? 'normal',
        dueAt: input.dueAt,
        ownerId: input.ownerId,
        delegateAgentId: resolvedAgentId,
        source: 'api',
        locale: resolveTaskLocale({ locale: input.locale, title: input.title, contract: input.contract }),
        objective: input.contract.objective,
        expectedOutputs: input.contract.expectedOutputs,
        constraints: input.contract.constraints,
        outputDestinations: input.contract.outputDestinations,
        delegationPolicy: input.contract.delegationPolicy,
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

      for (const edge of input.context ?? []) {
        this.#context.add({ taskId: task.id, ...edge, createdBy: actor });
      }

      if (input.originConversationId && activation.mode === 'start') {
        captureTaskHandoff(task.id, input.originConversationId, input.body ?? input.contract.objective);
      } else if (options?.workspaceHandoff?.files.length) {
        captureWorkspaceFileHandoff(task.id, options.workspaceHandoff.prompt, options.workspaceHandoff.files);
      }

      this.recordCommand(db, {
        key: input.idempotencyKey,
        type: 'task.create',
        subjectId: task.id,
        hash: requestHash(input),
        result: { taskId: task.id },
      });

      if (options?.subscriptionReview) {
        if (activation.mode !== 'capture' || options.linkRunningOriginInput !== false || actor.kind !== 'system') {
          throw new Error('Invalid private review');
        }
        return { ok: true, model: this.#projector.project(task) };
      }

      this.enqueueEvent(db, 'task.created.v2', task.id, input.idempotencyKey, {
        taskId: task.id,
        status: task.status,
        projectId: task.projectId,
      });
      enqueueTaskChangedEvent(db, {
        taskId: task.id,
        projectId: task.projectId,
        version: task.version,
        changedFields: ['title', 'body', 'status', 'priority', 'contract', 'context'],
        actor,
      });

      if (activation.mode === 'capture') {
        return { ok: true, model: this.#projector.project(task) };
      }

      const executor: TaskExecutorSelection = activation.executor
        ?? { kind: 'agent', agentId: resolvedAgentId ?? resolveDelegatedAgentId(undefined, input.projectId) };

      const started = this.startRun(task.id, task.version, executor, {
        idempotencyKey: `${input.idempotencyKey}:start`,
        scheduleAt: activation.scheduleAt,
        actor,
        correlationId: input.idempotencyKey,
      });

      if (started.ok) {
        enqueueTaskChangedEvent(db, {
          taskId: started.model.task.id,
          projectId: started.model.task.projectId,
          version: started.model.task.version,
          changedFields: ['status', 'runs', 'attention'],
          actor,
        });
      } else if (started.reason === 'blocked') {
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
      return started;
    });
  }

  /**
   * Unified state-adaptive follow-up on an existing Task:
   * - queued / unstarted: merges new direction into brief and starts worker
   * - running: steers active worker
   * - waiting_user: auto-resolves question / user_input / paused waits and resumes
   * - completed / failed: resumes warm worker session (or reallocates if unavailable)
   */
  followUp(input: {
    taskId: string;
    conversationId?: string;
    instruction?: string;
    idempotencyKey: string;
    sourceRefs?: TurnContextRef[];
    requestedAgentId?: string;
    timeRange?: { from: string; to: string; timezone: string; expression: string };
  }): TaskFollowUpResult {
    const task = this.#tasks.get(input.taskId);
    if (!task) return { ok: false, reason: 'not_found' };
    if (input.conversationId && !this.#origins.owns(task.id, input.conversationId)) {
      return { ok: false, reason: 'not_found' };
    }
    const instruction = input.instruction?.trim()
      || (input.sourceRefs?.length ? 'Read the additional selected task inputs in the current handoff.' : '');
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

    if (task.status === 'cancelled') {
      return { ok: false, reason: 'cancelled', model: this.#projector.project(task) };
    }

    const authorId = input.conversationId ?? 'user';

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
      if (activeRun && input.conversationId && input.sourceRefs?.length) {
        appendTaskHandoffReferences(task.id, input.conversationId, input.sourceRefs);
      }

      // 1. Active waits: respect non-bypassable approval/connection gates; unblock questions/input/paused/decision waits.
      let appendedBoardEntry = false;
      if (waits.length > 0 && instruction) {
        const gateWaits = waits.filter(
          (w) => w.condition.type === 'connection' || w.kind === 'approval'
            || (!input.instruction?.trim() && w.condition.type === 'run_decision'),
        );
        const resolvableWaits = waits.filter((w) => !gateWaits.includes(w));
        if (gateWaits.length > 0 && resolvableWaits.length === 0) {
          board.append({
            taskId: task.id,
            authorKind: input.conversationId ? 'main_agent' : 'user',
            authorId,
            kind: 'instruction',
            body: instruction,
            deliverToWorker: true,
            idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
          });
          return recordOutcome('saved_while_waiting_authorization', activeRun?.id, activeRun?.conversationId);
        }

        const questionWait = resolvableWaits.find((w) => typeof w.condition.collaborationEntryId === 'string');
        const activeSession = conversations.getActiveSession(task.id);
        const savedEntry = board.append({
          taskId: task.id,
          authorKind: input.conversationId ? 'main_agent' : 'user',
          authorId,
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
            (w) => w.kind === 'approval' || w.kind === 'user_input' || w.condition.type === 'run_decision',
          );
          if (!remainingAttention) setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
        }
        if (activeRun) {
          this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'running' });
          enqueueTaskChangedEvent(db, {
            taskId: task.id,
            projectId: task.projectId,
            version: this.#tasks.require(task.id).version,
            changedFields: ['status', 'runs', 'attention'],
            actor,
          });
          return recordOutcome('unblocked_and_resumed', activeRun.id, activeRun.conversationId);
        }
      }

      // 2. Running / Queued: steer the live worker directly.
      if (activeRun) {
        board.append({
          taskId: task.id,
          authorKind: input.conversationId ? 'main_agent' : 'user',
          authorId,
          kind: 'instruction',
          body: instruction,
          deliverToWorker: true,
          idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
        });
        return recordOutcome('steered_running', activeRun.id, activeRun.conversationId);
      }

      // 3. Unstarted: merge into brief and start immediately.
      if (!latestRun) {
        let updated = this.#tasks.require(task.id);
        if (!appendedBoardEntry) {
          board.append({
            taskId: task.id,
            authorKind: input.conversationId ? 'main_agent' : 'user',
            authorId,
            kind: 'instruction',
            body: instruction,
            deliverToWorker: false,
            idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
          });
        }
        const nextBody = [updated.body ?? updated.contract?.objective ?? updated.title, `## Follow-up instruction\n${instruction}`]
          .filter(Boolean)
          .join('\n\n');
        updated = this.#tasks.update(task.id, { expectedVersion: updated.version, body: nextBody }) ?? updated;
        if (input.conversationId && input.sourceRefs?.length) {
          captureTaskHandoff(task.id, input.conversationId, updated.body ?? updated.title, input.sourceRefs);
        }
        const resolvedAgentId = resolveDelegatedAgentId(input.requestedAgentId ?? updated.delegateAgentId, updated.projectId);
        const started = this.startRun(task.id, updated.version, { kind: 'agent', agentId: resolvedAgentId }, {
          idempotencyKey: `follow-up-start:${input.idempotencyKey}`,
          actor,
          correlationId: input.idempotencyKey,
        });
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: started.ok ? started.model.task.version : updated.version,
          changedFields: ['body', 'contract', 'status', 'runs', 'attention'],
          actor,
        });
        return recordOutcome('started_queued', started.ok ? started.runId : undefined);
      }

      // 4. Completed / Failed: Warm Session Continuation (preserve worker session & context).
      if (!appendedBoardEntry) {
        board.append({
          taskId: task.id,
          authorKind: input.conversationId ? 'main_agent' : 'user',
          authorId,
          kind: 'instruction',
          body: instruction,
          deliverToWorker: false,
          idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
        });
      }
      let current = this.#tasks.require(task.id);
      if (current.status !== 'running') {
        current = this.#tasks.setStatus({
          taskId: task.id,
          expectedVersion: current.version,
          status: 'running',
        }) ?? current;
      }

      const contract = current.contract!;
      const baseObjective = this.#tasks.getInitialObjective(task.id, db)
        ?? contract.objective.split(/\nFollow-up:/)[0]!.trim();
      const baseBrief = task.body ?? baseObjective;
      const nextBrief = `${baseBrief}\n\n## Follow-up\n${instruction}`;
      current = this.#tasks.update(task.id, { expectedVersion: current.version, body: nextBrief }) ?? current;
      current = this.#tasks.reviseContract({
        taskId: task.id,
        expectedVersion: current.version,
        objective: `${baseObjective}\nFollow-up: ${instruction}`,
        expectedOutputs: contract.expectedOutputs,
        constraints: contract.constraints,
        outputDestinations: contract.outputDestinations,
        delegationPolicy: contract.delegationPolicy,
        createdBy: actor,
      })!;

      if (input.conversationId) {
        this.#origins.refreshOriginContext({
          taskId: task.id,
          conversationId: input.conversationId,
          preserveExistingInputId: true,
        }, db);
      }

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
          ...parsedDelivery.outcome.deliverables.filter((item) => item.availability === 'available').map((item) => item.artifactId),
        ]) {
          const ref: TurnContextRef = {
            kind: 'result',
            sourceId: resultReferenceId(parsedDelivery.deliveryId, sourceId),
            expectedVersion: expectedVer,
          };
          if (!refs.some((item) => item.kind === ref.kind && item.sourceId === ref.sourceId)) refs.push(ref);
        }
      }
      if (refs.length > 56) throw new Error('Too many task sources');
      if (input.conversationId) {
        captureTaskHandoff(task.id, input.conversationId, nextBrief, refs.length ? refs : undefined);
      }

      const priorSession = conversations.getActiveSession(task.id)
        ?? conversations.listSessions(task.id).find((session) => session.role === 'execution');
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
          changedFields: ['contract', 'body', 'status', 'runs', 'context'],
          actor,
        });
        return recordOutcome('continued_warm_session', newRun.id, priorSession!.conversationId);
      }

      const now = Date.now();
      conversations.supersedeExecutionSessionAndResetState(task.id, now, db);
      const nextAgentId = resolveDelegatedAgentId(input.requestedAgentId ?? current.delegateAgentId, current.projectId);
      const started = this.startRun(task.id, current.version, { kind: 'agent', agentId: nextAgentId }, {
        idempotencyKey: `follow-up-realloc:${input.idempotencyKey}`,
        actor,
        correlationId: input.idempotencyKey,
      });
      enqueueTaskChangedEvent(db, {
        taskId: task.id,
        projectId: current.projectId,
        version: started.ok ? started.model.task.version : current.version,
        changedFields: ['contract', 'body', 'status', 'runs', 'context'],
        actor,
      });
      return recordOutcome('reallocated_continuation', started.ok ? started.runId : undefined);
    });
  }

  /** One-click resume from checkpoint for failed, paused, or queued tasks. */
  resumeFromCheckpoint(input: {
    taskId: string;
    idempotencyKey: string;
    reason?: string;
    actor?: ActorRef;
  }): TaskApplicationResult {
    const task = this.#tasks.get(input.taskId);
    if (!task) return { ok: false, reason: 'not_found' };
    return this.execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: input.idempotencyKey,
      command: { type: 'resume', ...(input.reason ? { reason: input.reason } : {}) },
      actor: input.actor ?? { kind: 'user' },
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
  }): TaskApplicationResult {
    const actor = input.actor ?? { kind: 'user' };
    const task = this.#tasks.get(input.taskId);
    if (!task) return { ok: false, reason: 'not_found' };
    const model = this.#projector.project(task);
    if (task.version !== input.expectedVersion) return { ok: false, reason: 'conflict', model };
    const commandHash = requestHash(input.command);
    if (this.readCommand(input.idempotencyKey, commandHash)) return { ok: true, model };

    return runSqliteWriteTransaction((db) => {
      let result: TaskApplicationResult;
      switch (input.command.type) {
        case 'start': {
          const executor: TaskExecutorSelection = input.command.executor
            ?? { kind: 'agent', agentId: resolveDelegatedAgentId(task.delegateAgentId, task.projectId) };
          result = this.startRun(task.id, task.version, executor, {
            idempotencyKey: input.idempotencyKey,
            scheduleAt: input.command.scheduleAt,
            actor,
            correlationId: input.idempotencyKey,
            triggerContext: input.triggerContext,
            retry: input.retry,
          });
          break;
        }
        case 'resume': {
          if (task.status === 'cancelled' || task.status === 'completed') {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          const waits = this.#runs.listActiveWaits(task.id);
          const pausedWaits = waits.filter((w) => w.kind === 'paused' || w.condition.type === 'run_decision');
          for (const wait of pausedWaits) {
            this.#runs.resolveWait({
              waitId: wait.id,
              actor,
              resolution: { kind: 'resume', ...(input.command.reason ? { reason: input.command.reason } : {}) },
            });
          }
          const activeRun = this.#runs.getActiveRoot(task.id);
          if (activeRun) {
            const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'running' });
            result = updated
              ? { ok: true, model: this.#projector.project(updated), runId: activeRun.id }
              : { ok: false, reason: 'conflict', model };
            break;
          }
          const latestRun = this.#runs.getLatestRoot(task.id);
          const priorSession = this.#conversations.getActiveSession(task.id)
            ?? this.#conversations.listSessions(task.id).find((s) => s.role === 'execution');
          const agentId = priorSession?.agentId
            ?? task.delegateAgentId
            ?? (latestRun && typeof latestRun.executorRef.agentId === 'string' ? latestRun.executorRef.agentId : undefined)
            ?? resolveDelegatedAgentId(undefined, task.projectId);
          const canReuseWarmSession = Boolean(
            priorSession?.conversationId && this.#conversations.sessionExists(priorSession.conversationId, db),
          );
          if (canReuseWarmSession && latestRun) {
            const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'running' });
            if (!updated) {
              result = { ok: false, reason: 'conflict', model };
              break;
            }
            const newRun = this.#runs.create({
              taskId: task.id,
              executorKind: 'agent',
              executorRef: { agentId },
              trigger: {
                kind: 'resume',
                actor,
                previousRunId: latestRun.id,
                ...(input.command.reason ? { reason: input.command.reason } : {}),
              },
              correlationId: input.idempotencyKey,
              idempotencyKey: `${input.idempotencyKey}:resume`,
              contractVersion: updated.latestContractVersion,
              conversationId: priorSession!.conversationId,
              retryPolicy: { maxAttempts: 3 },
              retryOfRunId: latestRun.id,
            });
            this.#conversations.activateExecutionSession({
              taskId: task.id,
              conversationId: priorSession!.conversationId,
              agentId,
              runId: newRun.id,
            });
            result = { ok: true, model: this.#projector.project(updated), runId: newRun.id };
          } else {
            result = this.startRun(task.id, task.version, { kind: 'agent', agentId }, {
              idempotencyKey: `${input.idempotencyKey}:resume`,
              actor,
              correlationId: input.idempotencyKey,
              ...(latestRun ? { retry: { runId: latestRun.id, readOnly: false, decisionWaitIds: [] } } : {}),
            });
          }
          break;
        }
        case 'complete': {
          const waits = this.#runs.listActiveWaits(task.id);
          if (actor.kind !== 'user' && waits.length > 0) {
            result = { ok: false, reason: 'blocked', model };
            break;
          }
          const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'completed' });
          if (updated) {
            if (!this.#runs.getActiveRoot(task.id)) {
              this.#conversations.markIdle(task.id, Date.now(), db);
            }
            result = { ok: true, model: this.#projector.project(updated) };
          } else {
            result = { ok: false, reason: 'conflict', model };
          }
          break;
        }
        case 'cancel': {
          const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'cancelled' });
          if (!updated) {
            result = { ok: false, reason: 'conflict', model };
            break;
          }
          const now = Date.now();
          const activeRun = this.#runs.getActiveRoot(task.id);
          if (activeRun && (activeRun.status === 'queued' || (activeRun.status === 'waiting' && activeRun.startedAt === undefined))) {
            const reason = input.command.reason ?? (resolveTaskLocale(task) === 'zh' ? '任务已取消' : 'Task cancelled');
            this.#runs.finalize({
              runId: activeRun.id,
              expectedVersion: activeRun.version,
              actor,
              terminalCode: 'task_cancelled',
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
          if (!this.#runs.getActiveRoot(task.id)) {
            this.#conversations.markIdle(task.id, now, db);
          }
          result = { ok: true, model: this.#projector.get(task.id)! };
          break;
        }
        case 'reopen': {
          if (!isTerminalTaskStatus(task.status)) {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'queued' });
          result = updated
            ? { ok: true, model: this.#projector.project(updated) }
            : { ok: false, reason: 'conflict', model };
          break;
        }
        case 'add_wait': {
          if (isTerminalTaskStatus(task.status) || input.command.wait.condition.type === 'run_decision') {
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
          if (activeRun && (activeRun.status === 'queued' || activeRun.status === 'running' || activeRun.status === 'verifying')) {
            this.#runs.setStatus({
              runId: activeRun.id,
              expectedVersion: activeRun.version,
              from: [activeRun.status],
              to: 'waiting',
              actor,
            });
          }
          if (input.command.wait.kind === 'approval' || input.command.wait.kind === 'user_input' || input.command.wait.kind === 'paused') {
            this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'waiting_user' });
          }
          result = { ok: true, model: this.#projector.get(task.id)! };
          break;
        }
        case 'resolve_wait': {
          const wait = this.#runs.getWait(input.command.waitId);
          if (!wait || wait.taskId !== task.id) {
            result = { ok: false, reason: 'not_found', model };
          } else if (wait.status !== 'active' || task.status === 'cancelled'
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
                if (!this.#runs.listActiveWaits(task.id).some((item) => item.kind === 'paused')) {
                  this.#runs.createWait({
                    taskId: task.id,
                    kind: 'paused',
                    reason: resolveTaskLocale(task) === 'zh' ? '用户已拒绝授权' : 'Approval declined by user',
                    condition: { approvalWaitId: wait.id },
                  });
                }
                const active = this.#runs.getActiveRoot(task.id);
                if (active && ['queued', 'running', 'verifying'].includes(active.status)) {
                  this.#runs.setStatus({ runId: active.id, expectedVersion: active.version, from: [active.status], to: 'waiting', actor });
                }
                this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'waiting_user' });
                result = { ok: true, model: this.#projector.get(task.id)! };
                break;
              }
            }
            if (response?.kind === 'user_answer') {
              if (actor.kind !== 'user' || wait.kind !== 'user_input' || typeof response.answer !== 'string'
                || !response.answer.trim() || response.answer.length > 12000) {
                result = { ok: false, reason: 'invalid_transition', model };
                break;
              }
              this.#context.add({
                taskId: task.id,
                targetKind: 'source',
                targetId: wait.id,
                role: 'input',
                title: wait.reason,
                pinned: true,
                metadata: { userAnswer: response.answer.trim() },
                createdBy: actor,
              });
            }
            this.#runs.resolveWait({
              waitId: wait.id,
              actor,
              resolution: input.command.resolution,
            });
            if (isRecurringTask(task.id, db)) {
              const remainingAttention = this.#runs.listActiveWaits(task.id).some(
                (w) => w.kind === 'approval' || w.kind === 'user_input' || w.condition.type === 'run_decision',
              );
              if (!remainingAttention) setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
            }
            const executor = TaskExecutorSelectionSchema.safeParse(wait.condition.executor);
            const activeRun = this.#runs.getActiveRoot(task.id);
            const remainingWaits = this.#runs.listActiveWaits(task.id);
            if (!isTerminalTaskStatus(task.status) && response?.kind === 'task_approval' && executor.success && !activeRun && remainingWaits.length === 0) {
              result = this.startRun(task.id, task.version, executor.data, {
                idempotencyKey: input.idempotencyKey,
                actor,
                correlationId: input.idempotencyKey,
              });
            } else {
              if (activeRun && remainingWaits.length === 0 && task.status === 'waiting_user') {
                this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'running' });
              }
              result = { ok: true, model: this.#projector.get(task.id)! };
            }
            if (result.ok === false && result.reason === 'blocked') {
              result = { ok: true, model: this.#projector.get(task.id)! };
            }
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
        default: {
          result = { ok: false, reason: 'invalid_transition', model: this.#projector.project(task) };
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
        status: result.model.status,
        projectId: result.model.task.projectId,
        runId: result.runId,
      });
      if (result.model.status !== task.status) {
        this.enqueueEvent(db, 'task.status_changed.v2', task.id, input.idempotencyKey, {
          task: { id: result.model.task.id, title: result.model.task.title },
          taskId: task.id,
          actor,
          source: input.source ?? (actor.kind === 'user' ? 'api' : 'runtime'),
          from: task.status,
          to: result.model.status,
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
      const latestInstructionSequence = taskInstructionSequence(task.id);
      const currentInstructions = latestInstructionSequence === (run.instructionSequenceAtStart ?? 0)
        || latestInstructionSequence === input.reviewedInstructionSequence;
      const instructionGap = zh ? '尚未核验运行期间补充的指令。'
        : 'Directions added during execution still need verification.';

      const workspaceFiles = !run.parentRunId && input.receipt.status === 'succeeded'
        ? verifyTaskWorkspace(task, run.policySnapshot?.workspaceBaseline) : [];
      const missingWorkspaceFiles = workspaceFiles.filter((file) => !file.verified);
      const workspaceGaps = missingWorkspaceFiles.map((file) => zh
        ? `目标位置待核验：${file.relativePath || '工作区文件'}` : `Workspace target needs verification: ${file.relativePath || 'workspace file'}`);

      let receipt = !currentInstructions && input.receipt.status === 'succeeded'
        ? {
            ...input.receipt,
            completionVerdict: 'partial' as const,
            verification: { status: 'unverified' as const, checks: [] },
            remainingWork: [...input.receipt.remainingWork, instructionGap, ...workspaceGaps],
          }
        : workspaceGaps.length
          ? {
              ...input.receipt,
              completionVerdict: 'partial' as const,
              remainingWork: [...input.receipt.remainingWork, ...workspaceGaps],
            }
          : input.receipt;

      let unconfirmedEffect = input.unconfirmedEffect;
      if (current && !isTerminalTaskStatus(task.status) && !alreadyWaiting
        && receipt.status === 'succeeded' && !receipt.needsUser) {
        if (run.conversationId) {
          unconfirmedEffect ??= findUnconfirmedToolEffect(loadTranscriptRowsForSession(run.conversationId), {
            allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS,
            allowMissingReadTools: RECOVERY_READ_TOOLS,
            allowSupersededAbortedTurns: true,
          });
        }
        if (unconfirmedEffect) {
          const nextAction = zh ? '请先确认上一次操作是否已生效。' : 'Confirm whether the previous operation took effect.';
          receipt = {
            ...receipt,
            status: 'failed',
            completionVerdict: 'partial',
            needsUser: true,
            nextAction,
            verification: { ...receipt.verification, status: 'unverified' },
            failure: { code: 'tool_outcome_unconfirmed', phase: 'execution', recoveryAction: nextAction },
          };
        } else if (personal && currentInstructions
          && !input.hostArtifact && !run.policySnapshot?.repairFingerprint && missingWorkspaceFiles.length
          && missingWorkspaceFiles.every((file) => file.status === 'missing')
          && this.#runs.scheduleContinuation({
            runId: run.id,
            expectedVersion: run.version,
            reason: 'acceptance_repair',
            repairFingerprint: requestHash({ workspaceGaps }),
            message: [
              'Restore only these missing requested workspace files from recorded work.',
              'Do not repeat external operations.',
              ...workspaceGaps,
            ].join('\n'),
          })) {
          return { ok: true, model: this.#projector.project(task) };
        }
      }

      if (personal && current && receipt.status === 'failed' && receipt.needsUser && unconfirmedEffect) {
        const reasonCode = receipt.failure?.code ?? 'tool_outcome_unconfirmed';
        if (isReadOnlyRetryDecision({ type: 'run_decision', reasonCode, operation: unconfirmedEffect }, false)
          && isReadOnlyTaskRetry(task, run)) {
          receipt = {
            ...receipt,
            needsUser: false,
            nextAction: undefined,
            failure: {
              code: reasonCode,
              phase: receipt.failure?.phase ?? 'execution',
              recoveryAction: zh ? '可从原任务重试只读操作。' : 'Read-only execution can be retried from the original task.',
            },
          };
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
      const decisionWait = current && decisionReason && !isTerminalTaskStatus(task.status)
        ? this.#runs.createWait({
            taskId: task.id,
            taskRunId: run.id,
            kind: 'external_event',
            reason: decisionReason,
            condition: {
              type: 'run_decision',
              contractVersion: run.contractVersion,
              ...(reasonCode ? { reasonCode } : {}),
              ...(unconfirmedEffect ? { operation: unconfirmedEffect } : {}),
            },
          })
        : undefined;

      if (!current || alreadyWaiting || task.status === 'cancelled') {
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

      new TaskCollaborationRepository().append({
        taskId: run.taskId,
        taskRunId: run.id,
        authorKind: 'system',
        authorId: 'task-run',
        kind: receipt.status === 'succeeded' && !receipt.needsUser && currentInstructions ? 'result' : 'failure',
        body: (decisionReason ?? (!currentInstructions ? instructionGap : receipt.summary)).slice(0, 8000) || (zh
          ? receipt.status === 'succeeded' ? '任务执行完成' : '任务执行失败'
          : receipt.status === 'succeeded' ? 'TaskRun completed' : 'TaskRun failed'),
        idempotencyKey: `task-run-receipt:${run.id}`,
      });

      const delegated = isTaskDelegated(task.id, db);
      const recurring = isRecurringTask(task.id, db);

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
        new TaskResultDeliveryRepository().enqueue(
          run.id,
          receipt.summary,
          receipt.status,
          input.resultText,
          input.hostArtifact,
          missingWorkspaceFiles.length > 0 || receipt.completionVerdict === 'partial',
        );
      }

      if (isTerminalTaskStatus(task.status)) {
        enqueueTaskChangedEvent(db, {
          taskId: task.id,
          projectId: task.projectId,
          version: task.version,
          changedFields: ['runs', 'receipts'],
          source: 'runtime',
        });
        return { ok: true, model: this.#projector.project(task) };
      }

      if (receipt.status !== 'succeeded' || (personal && decisionReason)) {
        const nextStatus: TaskStatus = decisionWait
          ? 'waiting_user'
          : receipt.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
        const updated = recurring
          ? task
          : (this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: nextStatus }) ?? task);
        if (delegated) {
          promoteEphemeralTaskToDurable(task.id, receipt.status !== 'succeeded' ? 'run_failed' : 'needs_user_review', db);
          if (recurring && decisionWait) {
            setRecurringAttentionStatus(task.id, 'needs_user', Date.now(), db);
          }
        }
        const model = this.#projector.project(updated);
        const notify = delegated && (!personal || (receipt.status !== 'cancelled' && (decisionReason || receipt.failure?.phase === 'preflight')));
        if (!input.suppressAttention && notify) {
          enqueueTaskAttentionRequiredEvent(db, {
            taskId: task.id,
            taskTitle: task.title,
            ...(task.projectId ? { projectId: task.projectId } : {}),
            ...(personal && decisionWait ? { waitId: decisionWait.id } : {}),
            reason: personal && decisionReason ? 'user_input' : 'failed',
            detail: decisionReason ?? input.terminalMessage ?? receipt.summary,
            correlationId: run.id,
          });
        }
        enqueueTaskChangedEvent(db, {
          taskId: updated.id,
          projectId: updated.projectId,
          version: updated.version,
          changedFields: ['status', 'runs', 'receipts', 'attention'],
          actor: input.actor,
          source: input.actor ? undefined : 'runtime',
        });
        return { ok: true, model };
      }

      // Recurring tasks stay queued/armed across triggered runs until explicitly ended.
      if (recurring) {
        if (delegated && !decisionWait && this.#runs.listActiveWaits(task.id).every(
          (w) => w.kind !== 'approval' && w.kind !== 'user_input' && w.condition.type !== 'run_decision',
        )) {
          setRecurringAttentionStatus(task.id, 'none', Date.now(), db);
        }
        const updated = this.#tasks.setStatus({ taskId: task.id, expectedVersion: task.version, status: 'queued' }) ?? task;
        enqueueTaskChangedEvent(db, {
          taskId: updated.id,
          projectId: updated.projectId,
          version: updated.version,
          changedFields: ['status', 'runs', 'receipts'],
          actor: input.actor,
          source: input.actor ? undefined : 'runtime',
        });
        return { ok: true, model: this.#projector.project(updated) };
      }

      // Physical-fact guardrails: non-empty output, no active waits, no unconfirmed effects,
      // requested workspace files exist, no explicit verification failure.
      const hasWaits = this.#runs.listActiveWaits(task.id).length > 0;
      const deliveredOutput = Boolean(
        input.delivered
        || input.hostArtifact
        || (input.resultText?.trim() && input.resultText.trim() !== 'NO_REPLY')
        || receipt.summary.trim(),
      );
      const physicalFactsPassed = !hasWaits
        && currentInstructions
        && !unconfirmedEffect
        && missingWorkspaceFiles.length === 0
        && deliveredOutput
        && receipt.verification.status !== 'failed'
        && receipt.completionVerdict !== 'not_achieved'
        && !receipt.needsUser;

      const nextStatus: TaskStatus = hasWaits
        ? 'waiting_user'
        : physicalFactsPassed
          ? 'completed'
          : 'failed';

      if (delegated && input.hostArtifact) {
        promoteEphemeralTaskToDurable(task.id, 'deliverables_produced', db);
      }

      const updated = this.#tasks.setStatus({
        taskId: task.id,
        expectedVersion: task.version,
        status: nextStatus,
      });
      if (!updated) throw new Error('Task changed while its run was being finalized');

      this.enqueueEvent(db, 'task.status_changed.v2', updated.id, run.id, {
        task: { id: updated.id, title: updated.title },
        taskId: updated.id,
        actor: input.actor ?? { kind: 'system' },
        source: 'runtime',
        from: task.status,
        to: updated.status,
        projectId: updated.projectId,
      });
      enqueueTaskChangedEvent(db, {
        taskId: updated.id,
        projectId: updated.projectId,
        version: updated.version,
        changedFields: ['status', 'runs', 'receipts', 'attention'],
        actor: input.actor,
        source: input.actor ? undefined : 'runtime',
      });
      return { ok: true, model: this.#projector.project(updated) };
    });
  }

  private startRun(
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
    if (task.status === 'cancelled' || task.status === 'completed' || this.#runs.getActiveRoot(taskId)) {
      return { ok: false, reason: 'invalid_transition', model: this.#projector.project(task) };
    }

    const waits = this.#runs.listActiveWaits(taskId);
    const retryDecisions = waits.filter((wait) => wait.taskRunId === options.retry?.runId
      && wait.condition.type === 'run_decision' && options.retry?.decisionWaitIds.includes(wait.id));
    if (waits.length !== retryDecisions.length) {
      return { ok: false, reason: 'blocked', model: this.#projector.project(task) };
    }

    for (const wait of retryDecisions) {
      this.#runs.resolveWait({ waitId: wait.id, actor: options.actor, resolution: { reason: 'read_only_retry' } });
    }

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

    const nextStatus: TaskStatus = options.scheduleAt && options.scheduleAt > Date.now() ? 'queued' : 'running';
    const updated = task.status === nextStatus
      ? task
      : this.#tasks.setStatus({ taskId, expectedVersion: task.version, status: nextStatus });
    if (!updated) throw new Error('Task changed while its run was being created');
    return { ok: true, model: this.#projector.project(updated), runId: run.id };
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
