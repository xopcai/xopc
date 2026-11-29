import { createHash, randomUUID } from 'node:crypto';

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

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { emitCapabilityTaskRevision } from '../infra/capability-telemetry-hooks.js';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { isPersonalDelegatedTask } from '../personal-agent/repository.js';
import { getConnectorAccount } from '../storage/sqlite/connector-account-repository.js';
import { getConnectorConnection } from '../storage/sqlite/connector-repository.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { TaskContextRepository } from './task-context-repository.js';
import { delegatedRunText } from './delegated-run-result.js';
import { enqueueTaskAttentionRequiredEvent, enqueueTaskChangedEvent } from './task-change-events.js';
import { TaskDependencyService } from './task-dependency-service.js';
import { TaskReadModelProjector, type TaskReadModel } from './task-read-model-projector.js';
import { TaskAllocationRepository } from './task-allocation-repository.js';
import { captureExecutionRequirements, savedExecutionRequirements } from './task-execution-capabilities.js';
import { resolvePersonalResultReference } from '../personal-agent/result-reader.js';
import { personalRequestForTask, updatePersonalRequest } from '../personal-agent/request-repository.js';
import { waitForPersonalRequestConnection } from '../personal-agent/request-connection-wait.js';
import { TaskOriginRepository } from './task-origin-repository.js';
import type { TurnContextRef } from '../agent/source-context/types.js';
import { captureTaskHandoff, captureWorkspaceFileHandoff, replaceUnresolvedTaskHandoffReferences, type WorkspaceFileInput } from './task-handoff.js';
import { TaskRepository } from './task-repository.js';
import { bindTaskVerification, mcpDelegatedRunPrincipal, TaskRunRepository } from './task-run-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskCriterionReviewRepository } from './task-criterion-review-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { isReadOnlyRetryDecision, isReadOnlyTaskRetry } from './task-retry-policy.js';
import { verifyTaskWorkspace } from './task-workspace-verification.js';
import { resolveTaskLocale } from './task-language.js';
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
  readonly #dependencies = new TaskDependencyService();
  readonly #projector = new TaskReadModelProjector();

  create(input: TaskCreateRequest, actor: ActorRef = { kind: 'user' }, options?: {
    linkRunningOriginInput?: boolean;
    resultPolicy?: TaskResultPolicy;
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
        delegateAgentId: input.delegateAgentId,
        source: 'api',
        locale: resolveTaskLocale({ locale: input.locale, title: input.title, contract: input.contract }),
        ...input.contract,
        resultPolicy: options?.resultPolicy ?? 'standard',
        createdBy: actor,
      });
      db.prepare(
        `INSERT INTO task_conversation_state (
          task_id, active_conversation_id, current_executor_agent_id,
          assignment_epoch, status, updated_at
        ) VALUES (?, NULL, ?, 0, 'idle', ?)`,
      ).run(task.id, task.delegateAgentId ?? task.ownerId ?? null, task.createdAt);
      if (input.originConversationId) {
        const linked = db.prepare(`INSERT INTO task_origin_links (task_id, conversation_id, created_at)
          SELECT ?, conversation_id, ? FROM sessions WHERE conversation_id = ?`).run(
          task.id, task.createdAt, input.originConversationId,
        );
        if (linked.changes !== 1) throw new Error('Task origin conversation not found');
        db.prepare(`UPDATE task_origin_links SET
          origin_transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?),
          request_input_id = (SELECT id FROM session_inputs WHERE ? AND conversation_id = ?
            AND status = 'running' ORDER BY created_at_ms DESC LIMIT 1)
          WHERE task_id = ?`).run(input.originConversationId, options?.linkRunningOriginInput === false ? 0 : 1, input.originConversationId, task.id);
        db.prepare(`INSERT INTO task_main_agent_links (task_id, agent_id, origin_conversation_id, created_at)
          SELECT ?, agent_id, conversation_id, ? FROM sessions WHERE conversation_id = ?`)
          .run(task.id, task.createdAt, input.originConversationId);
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
        if (!input.originConversationId || input.delegateAgentId) throw new Error('Allocation requires an origin and no preselected executor');
        new TaskAllocationRepository().create(current.id, input.originConversationId, current.version, input.activation.requirements);
        return { ok: true, model: this.#projector.project(current) };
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
        if (!isPersonalDelegatedTask(current.id) && !waits.some((wait) => wait.kind === 'approval' || wait.kind === 'user_input')) {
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
    const db = getSqliteDatabase();
    const task = this.#tasks.get(input.taskId);
    if (!task || !new TaskOriginRepository().owns(task.id, input.conversationId)) return { ok: false, reason: 'not_found' };
    if (personalRequestForTask(task.id)) throw new Error('Connected requests require a new authorized Request; completed Task revision cannot repeat external account actions');
    const hash = requestHash(input);
    const duplicate = db.prepare('SELECT request_hash FROM task_work_revisions WHERE idempotency_key = ?').get(input.idempotencyKey) as { request_hash: string } | undefined;
    if (duplicate) {
      if (duplicate.request_hash !== hash) throw new Error('Revision idempotency key reused with different input');
      return { ok: true, model: this.#projector.project(task) };
    }
    if (task.version !== input.expectedVersion) return { ok: false, reason: 'conflict', model: this.#projector.project(task) };
    if (this.#runs.getActiveRoot(task.id) || this.#runs.listActiveWaits(task.id).length || !this.#runs.getLatestRoot(task.id)
      || !['closed', 'review'].includes(task.phase) || task.resolution && task.resolution !== 'done') return { ok: false, reason: 'invalid_transition', model: this.#projector.project(task) };
    const baseline = resolvePersonalResultReference(input.conversationId, input.baselineResultId);
    const latest = db.prepare(`SELECT delivery_id FROM task_result_deliveries WHERE task_run_id IN
      (SELECT run_id FROM task_runs WHERE task_id = ?) AND status IN ('pending','delivered','stale') ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(task.id) as { delivery_id: string } | undefined;
    if (baseline.taskId !== task.id || resultReferenceVersion(baseline) !== input.baselineVersion || latest?.delivery_id !== baseline.deliveryId) return { ok: false, reason: 'conflict', model: this.#projector.project(task) };
    const instruction = input.instruction.trim();
    if (!instruction || instruction.length > 8000 || !input.idempotencyKey.trim()) throw new Error('Revision requires a bounded instruction and idempotency key');
    const board = new TaskCollaborationRepository();
    for (const id of input.supersedesEntryIds ?? []) {
      const entry = board.get(id);
      if (!entry || entry.taskId !== task.id || !['instruction', 'answer'].includes(entry.kind) || !['main_agent', 'user'].includes(entry.authorKind)) return { ok: false, reason: 'invalid_reference', model: this.#projector.project(task) };
    }
    return runSqliteWriteTransaction(() => {
      const actor: ActorRef = { kind: 'user' };
      const entry = board.append({ taskId: task.id, authorKind: 'main_agent', authorId: input.conversationId,
        kind: 'instruction', body: instruction, deliverToWorker: true, idempotencyKey: `revision:${input.idempotencyKey}` });
      let current = task.phase === 'closed' ? this.#tasks.setLifecycle({ taskId: task.id, expectedVersion: task.version, phase: 'ready', actor, source: 'api', operationId: input.idempotencyKey })! : task;
      const contract = task.contract!;
      const originalBody = db.prepare('SELECT original_body FROM task_work_revisions WHERE task_id = ? AND original_body IS NOT NULL ORDER BY contract_version LIMIT 1').get(task.id) as { original_body: string } | undefined;
      const originalObjective = String(db.prepare('SELECT objective FROM task_contracts WHERE task_id = ? ORDER BY version LIMIT 1').get(task.id)?.objective ?? contract.objective);
      const brief = `${originalBody?.original_body ?? contract.brief ?? contract.objective}\n\n## Work revision\nBaseline result: ${baseline.deliveryId} (${input.baselineVersion}).\n${instruction}\nRetain unaffected requirements. Publish only the selected final artifacts of this revision. Prior runs are historical.`;
      current = this.#tasks.reviseContract({ ...contract, taskId: task.id, expectedVersion: current.version,
        objective: `${originalObjective}\nCurrent revision: ${instruction}`, brief, createdBy: actor })!;
      db.prepare(`UPDATE task_origin_links SET origin_transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?),
        request_input_id = (SELECT id FROM session_inputs WHERE conversation_id = ? AND status = 'running' ORDER BY created_at_ms DESC LIMIT 1) WHERE task_id = ?`)
        .run(input.conversationId, input.conversationId, task.id);
      const refs = [...(input.sourceRefs ?? [])];
      for (const sourceId of ['body', ...baseline.outcome.deliverables.filter(item => item.availability === 'available').map(item => item.artifactId)]) {
        const ref = { kind: 'result' as const, sourceId: resultReferenceId(baseline.deliveryId, sourceId), expectedVersion: input.baselineVersion };
        if (!refs.some(item => item.kind === ref.kind && item.sourceId === ref.sourceId)) refs.push(ref);
      }
      if (refs.length > 51) throw new Error('Revision input manifest exceeds 51 sources');
      captureTaskHandoff(task.id, input.conversationId, brief, refs);
      db.prepare(`INSERT INTO task_work_revisions (revision_id, task_id, contract_version, baseline_delivery_id, baseline_version,
        instruction_entry_id, input_id, idempotency_key, request_hash, supersedes_json, original_body, created_at)
        VALUES (?, ?, ?, ?, ?, ?, (SELECT request_input_id FROM task_origin_links WHERE task_id = ?), ?, ?, ?, ?, ?)`)
        .run(randomUUID(), task.id, current.latestContractVersion, baseline.deliveryId, input.baselineVersion, entry.id, task.id,
          input.idempotencyKey, hash, JSON.stringify(input.supersedesEntryIds ?? []), originalBody ? null : task.body ?? contract.objective, Date.now());
      db.prepare("UPDATE task_sessions SET status = 'superseded', ended_at = ? WHERE task_id = ? AND role = 'execution' AND status = 'active'").run(Date.now(), task.id);
      db.prepare("UPDATE task_conversation_state SET active_conversation_id = NULL, current_executor_agent_id = NULL, status = 'idle', updated_at = ? WHERE task_id = ?").run(Date.now(), task.id);
      this.#tasks.authorizeAutomaticPhase(task.id);
      const allocation = new TaskAllocationRepository();
      const previous = allocation.get(task.id);
      if (previous) db.prepare(`UPDATE task_allocations SET id = ?, status = 'pending', attempts = 0, selected_agent_id = NULL,
        lease_token = NULL, lease_expires_at = NULL, selection_reason = NULL, reason_code = NULL, task_version = ?, next_attempt_at = ?, updated_at = ? WHERE task_id = ?`)
        .run(randomUUID(), current.version, Date.now(), Date.now(), task.id);
      else allocation.create(task.id, input.conversationId, current.version, { version: 1, summary: instruction.slice(0, 300) });
      if (previous) allocation.publish(task.id, '修改要求已保存，正在为新修订分配执行者。');
      db.prepare(`UPDATE task_result_deliveries SET reply_status = 'stale' WHERE task_run_id IN
        (SELECT run_id FROM task_runs WHERE task_id = ?) AND reply_status IN ('pending','generating','ready')`).run(task.id);
      enqueueTaskChangedEvent(db, { taskId: task.id, version: current.version, changedFields: ['contract', 'body', 'phase', 'context'], actor });
      emitCapabilityTaskRevision(baseline.taskRunId);
      return { ok: true, model: this.#projector.project(current) };
    });
  }

  /**
   * Unified state-adaptive follow-up on an existing Task:
   * - allocating / unstarted: merges new direction into brief and resets pending/blocked allocation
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
    const db = getSqliteDatabase();
    const task = this.#tasks.get(input.taskId);
    if (!task || !new TaskOriginRepository().owns(task.id, input.conversationId)) {
      return { ok: false, reason: 'not_found' };
    }
    const instruction = input.instruction?.trim() ?? '';
    if ((!instruction && !input.sourceRefs?.length) || instruction.length > 8000 || !input.idempotencyKey.trim()) {
      throw new Error('Follow-up requires a bounded instruction and idempotency key');
    }
    const hash = requestHash(input);
    const dedupRow = db.prepare(
      'SELECT request_hash, result_json FROM command_deduplication WHERE idempotency_key = ?',
    ).get(input.idempotencyKey) as { request_hash: string; result_json: string } | undefined;
    if (dedupRow) {
      if (dedupRow.request_hash !== hash) throw new Error('Idempotency key was reused with different input');
      const saved = JSON.parse(dedupRow.result_json) as { action: TaskFollowUpAction; runId?: string; conversationId?: string };
      return {
        ok: true,
        action: saved.action,
        model: this.#projector.project(task),
        ...(saved.runId ? { runId: saved.runId } : {}),
        ...(saved.conversationId ? { conversationId: saved.conversationId } : {}),
      };
    }

    const request = personalRequestForTask(task.id);
    if ((task.phase === 'closed' && task.resolution === 'cancelled') || request?.state === 'cancelled') {
      return { ok: false, reason: 'cancelled', model: this.#projector.project(task) };
    }

    return runSqliteWriteTransaction(() => {
      const actor: ActorRef = { kind: 'user' };
      const board = new TaskCollaborationRepository();
      const conversations = new TaskConversationRepository();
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

      // 1. Active waits: respect non-bypassable host gates; auto-unblock collaboration/input/paused/decision waits.
      let appendedBoardEntry = false;
      if (waits.length > 0 && instruction) {
        const gateWaits = waits.filter(
          w => w.condition.type === 'connection' || w.kind === 'approval' || w.kind === 'dependency',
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
          if (request && input.timeRange) {
            updatePersonalRequest(request, { parameters: { ...request.parameters, timeRange: input.timeRange } });
          }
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

        if (request && input.timeRange) {
          updatePersonalRequest(request, { parameters: { ...request.parameters, timeRange: input.timeRange } });
        }
        if (gateWaits.length > 0) {
          return recordOutcome('saved_while_waiting_authorization', activeRun?.id, activeRun?.conversationId);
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
        if (request && input.timeRange) {
          updatePersonalRequest(request, { parameters: { ...request.parameters, timeRange: input.timeRange } });
        }
        return recordOutcome('steered_running', activeRun.id, activeRun.conversationId);
      }

      // 3. Unstarted / Allocating: merge into brief and reset allocation so router sees latest instruction & sources.
      if (!latestRun) {
        let updated = task;
        if (instruction) {
          if (!appendedBoardEntry) {
            const latestEntry = board.latest(task.id);
            const routerQuestion = latestEntry?.kind === 'question' && latestEntry.authorId === 'task-router' ? latestEntry : undefined;
            board.append({
              taskId: task.id,
              authorKind: 'main_agent',
              authorId: input.conversationId,
              kind: routerQuestion ? 'answer' : 'instruction',
              body: instruction,
              ...(routerQuestion ? { causationId: routerQuestion.id } : {}),
              deliverToWorker: false,
              idempotencyKey: `follow-up-board:${input.idempotencyKey}`,
            });
          }
          const nextBody = [task.body ?? task.contract?.objective ?? task.title, `## Follow-up instruction\n${instruction}`]
            .filter(Boolean)
            .join('\n\n');
          updated = this.#tasks.update(task.id, { expectedVersion: task.version, body: nextBody }) ?? task;
        }
        const allocation = new TaskAllocationRepository().get(task.id);
        if (input.sourceRefs?.length) {
          if (allocation?.reason_code === 'source_reference_unavailable') {
            replaceUnresolvedTaskHandoffReferences(task.id, input.sourceRefs);
          } else {
            captureTaskHandoff(task.id, input.conversationId, updated.body ?? task.title, input.sourceRefs);
          }
        }
        const missingReplacementSource = allocation?.status === 'blocked'
          && allocation.reason_code === 'source_reference_unavailable'
          && !input.sourceRefs?.length;
        if (allocation && !missingReplacementSource) {
          const existingReqs = JSON.parse(allocation.requirements_json) as Record<string, unknown>;
          const nextReqs = input.requestedAgentId
            ? { ...existingReqs, requestedAgentId: input.requestedAgentId }
            : existingReqs;
          db.prepare(
            `UPDATE task_allocations SET status = 'pending', attempts = 0, reason_code = NULL,
              requirements_json = ?, task_version = ?, lease_token = NULL, lease_expires_at = NULL,
              next_attempt_at = ?, updated_at = ? WHERE task_id = ?`,
          ).run(JSON.stringify(nextReqs), updated.version, Date.now(), Date.now(), task.id);
        }
        enqueueTaskChangedEvent(db, { taskId: task.id, projectId: task.projectId, version: updated.version, changedFields: ['body', 'contract', 'attention'], actor });
        return recordOutcome('updated_allocation');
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
      this.#tasks.authorizeAutomaticPhase(task.id);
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
      const baseObjective = (
        db.prepare('SELECT objective FROM task_contracts WHERE task_id = ? ORDER BY version LIMIT 1')
          .get(task.id) as { objective: string } | undefined
      )?.objective ?? contract.objective.split(/\n(?:Current revision|Follow-up):/)[0]!.trim();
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

      db.prepare(
        `UPDATE task_origin_links SET
          origin_transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?),
          request_input_id = COALESCE(
            (SELECT id FROM session_inputs WHERE conversation_id = ? AND status = 'running' ORDER BY created_at_ms DESC LIMIT 1),
            request_input_id
          )
         WHERE task_id = ?`,
      ).run(input.conversationId, input.conversationId, task.id);

      const latestDeliveryRow = db.prepare(
        `SELECT delivery_id, payload_json FROM task_result_deliveries
         WHERE task_run_id IN (SELECT run_id FROM task_runs WHERE task_id = ?)
           AND status IN ('pending','delivered','stale')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      ).get(task.id) as { delivery_id: string; payload_json: string } | undefined;
      const refs: TurnContextRef[] = [...(input.sourceRefs ?? [])];
      if (latestDeliveryRow) {
        const parsedDelivery = JSON.parse(latestDeliveryRow.payload_json) as {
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
      if (refs.length <= 51) {
        captureTaskHandoff(task.id, input.conversationId, nextBrief, refs.length ? refs : undefined);
      }

      db.prepare(
        `UPDATE task_result_deliveries SET reply_status = 'stale'
         WHERE task_run_id IN (SELECT run_id FROM task_runs WHERE task_id = ?)
           AND reply_status IN ('pending','generating','ready')`,
      ).run(task.id);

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
          && db.prepare('SELECT 1 FROM sessions WHERE conversation_id = ?').get(priorSession.conversationId),
      );

      if (warmSessionValid) {
        const savedReqs = savedExecutionRequirements(task.id);
        if (savedReqs) {
          captureExecutionRequirements(current, savedReqs.requirements, savedReqs.needs);
        }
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
        if (request) {
          const updatedReq = updatePersonalRequest(request, {
            objective: `${request.objective}\n\nFollow-up:\n${instruction}`,
            state: 'queued',
            connectionWaitId: undefined,
            parameters: {
              ...request.parameters,
              ...(input.timeRange ? { timeRange: input.timeRange } : {}),
              taskRunId: newRun.id,
            },
          });
          db.prepare(
            `UPDATE personal_requests SET result_json = NULL, result_run_id = NULL, delivery_entry_id = NULL,
              notified_at = NULL, delivery_attempts = 0, delivery_next_attempt_at = 0, delivery_error = NULL
             WHERE request_id = ?`,
          ).run(request.requestId);
          const account = updatedReq.accountId ? getConnectorAccount(updatedReq.accountId) : undefined;
          const conn = account?.currentConnectionId ? getConnectorConnection(account.currentConnectionId) : undefined;
          const activeConn = conn?.status === 'active' && (!conn.expiresAt || Date.parse(conn.expiresAt) > Date.now());
          if (!activeConn) {
            waitForPersonalRequestConnection(updatedReq, newRun);
          }
        }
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
      db.prepare("UPDATE task_sessions SET status = 'superseded', ended_at = ? WHERE task_id = ? AND role = 'execution' AND status = 'active'")
        .run(Date.now(), task.id);
      db.prepare("UPDATE task_conversation_state SET active_conversation_id = NULL, current_executor_agent_id = NULL, status = 'idle', updated_at = ? WHERE task_id = ?")
        .run(Date.now(), task.id);
      const allocation = new TaskAllocationRepository();
      const prevAlloc = allocation.get(task.id);
      const nextReqs = {
        version: 1 as const,
        summary: instruction.slice(0, 300),
        ...(input.requestedAgentId ? { requestedAgentId: input.requestedAgentId } : {}),
      };
      if (prevAlloc) {
        db.prepare(
          `UPDATE task_allocations SET id = ?, status = 'pending', attempts = 0, selected_agent_id = NULL,
            requirements_json = ?, lease_token = NULL, lease_expires_at = NULL, selection_reason = NULL,
            reason_code = NULL, task_version = ?, next_attempt_at = ?, updated_at = ? WHERE task_id = ?`,
        ).run(randomUUID(), JSON.stringify(nextReqs), current.version, Date.now(), Date.now(), task.id);
      } else {
        allocation.create(task.id, input.conversationId, current.version, nextReqs);
      }
      enqueueTaskChangedEvent(db, {
        taskId: task.id,
        projectId: current.projectId,
        version: current.version,
        changedFields: ['contract', 'body', 'phase', 'context'],
        actor,
      });
      return recordOutcome('reallocated_continuation');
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
          const allocation = new TaskAllocationRepository().get(task.id);
          if (!allocation || !['blocked', 'failed'].includes(allocation.status) || task.phase === 'closed'
            || this.#runs.getActiveRoot(task.id) || this.#runs.listActiveWaits(task.id).length
            || (input.allocationSources && (allocation.reason_code !== 'source_reference_unavailable' || this.#runs.getLatestRoot(task.id)))) {
            result = { ok: false, reason: 'invalid_transition', model };
            break;
          }
          const updated = this.#tasks.update(task.id, { expectedVersion: task.version });
          if (!updated) { result = { ok: false, reason: 'conflict', model }; break; }
          if (input.allocationSources) replaceUnresolvedTaskHandoffReferences(task.id, input.allocationSources);
          db.prepare("UPDATE task_allocations SET status = 'pending', attempts = 0, reason_code = NULL, task_version = ?, next_attempt_at = ?, updated_at = ? WHERE task_id = ?")
            .run(updated.version, Date.now(), Date.now(), task.id);
          new TaskAllocationRepository().publish(task.id, `任务「${task.title}」正在重新分配执行者。`);
          result = { ok: true, model: this.#projector.project(updated) };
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
            db.prepare(
              `UPDATE task_allocations SET status = 'cancelled', lease_token = NULL, lease_expires_at = NULL, updated_at = ?
               WHERE task_id = ? AND status NOT IN ('assigned', 'cancelled')`,
            ).run(now, task.id);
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
              db.prepare(`UPDATE task_conversation_state SET status = 'idle', updated_at = ? WHERE task_id = ?`).run(now, task.id);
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
            db.prepare('INSERT INTO task_signoffs (signoff_id, result_id, signed_by_json, signed_at) VALUES (?, ?, ?, ?)')
              .run(randomUUID(), target.id, JSON.stringify(actor), now);
            db.prepare(
              `UPDATE task_allocations SET status = 'cancelled', lease_token = NULL, lease_expires_at = NULL, updated_at = ?
               WHERE task_id = ? AND status NOT IN ('assigned', 'cancelled')`,
            ).run(now, task.id);
            if (!this.#runs.getActiveRoot(task.id)) {
              db.prepare(`UPDATE task_conversation_state SET status = 'idle', updated_at = ? WHERE task_id = ?`).run(now, task.id);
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
          if (!isPersonalDelegatedTask(task.id) && !waits.some((wait) => wait.kind === 'approval' || wait.kind === 'user_input')) {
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
      const personal = isPersonalDelegatedTask(task.id);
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
      if (personal && current && phaseUnchanged && task.phase !== 'closed' && !alreadyWaiting
        && task.contract?.acceptancePolicy === 'verified_auto' && receipt.status === 'succeeded' && !receipt.needsUser) {
        const verification = bindTaskVerification(run, receipt.verification, criteria);
        const verifiedChecks = verifiedTaskCheckIds({ ...receipt, verification });
        if (receipt.verification.status !== 'passed' || receipt.completionVerdict !== 'achieved'
          || receipt.remainingWork.length || !allCriteriaVerified(verifiedChecks)) {
          const gaps = [...new Set([...receipt.remainingWork,
            ...criteria.filter((_, index) => !verifiedChecks.has(taskCheckId(task.id, run.contractVersion, index)))])];
          if (!gaps.length) gaps.push(zh ? '确认交付是否满足当前任务要求。' : 'Verify that the result meets the current task requirements.');
          if (!input.hostArtifact && run.conversationId) {
            unconfirmedEffect ??= findUnconfirmedToolEffect(loadTranscriptRowsForSession(run.conversationId), {
              allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS, allowMissingReadTools: RECOVERY_READ_TOOLS,
            });
            if (!unconfirmedEffect && this.#runs.scheduleContinuation({ runId: run.id, expectedVersion: run.version,
              reason: 'acceptance_repair', repairFingerprint: requestHash({ gaps, latestInstructionSequence }),
              message: ['Complete and verify only the outstanding requirements using the current task and recorded work.',
                'Use authorized source reads, corrections to the explicitly requested workspace outputs, and artifact publication. Preserve already verified results.',
                'Do not repeat an external operation. If a specific fact or permission is required, ask for it.',
                'Outstanding checks:', JSON.stringify(gaps).slice(0, 16_000)].join('\n') })) {
              return { ok: true, model: this.#projector.project(task) };
            }
          }
          const nextAction = unconfirmedEffect
            ? (zh ? '请先确认上一次操作是否已生效。' : 'Confirm whether the previous operation took effect.') : undefined;
          receipt = { ...receipt,
            status: 'failed',
            verification: { ...receipt.verification, status: verification.status === 'failed' ? 'failed' : 'unverified' },
            remainingWork: gaps, completionVerdict: 'partial',
            needsUser: Boolean(nextAction),
            nextAction,
            failure: nextAction
              ? { code: 'tool_outcome_unconfirmed', phase: 'execution', recoveryAction: nextAction }
              : { code: 'acceptance_incomplete', phase: 'verification',
                recoveryAction: zh ? '可查看已保留的成果和未核验项。' : 'The retained results and verification gaps are available in the task record.' },
          };
        }
      }
      if (personal && current && receipt.status === 'failed' && receipt.needsUser && unconfirmedEffect) {
        const connected = Boolean(personalRequestForTask(task.id));
        const reasonCode = receipt.failure?.code ?? 'tool_outcome_unconfirmed';
        if (isReadOnlyRetryDecision({ type: 'run_decision', reasonCode, operation: unconfirmedEffect }, connected)
          && (connected || isReadOnlyTaskRetry(task, run))) {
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
      if (currentInstructions && (receipt.status === 'succeeded' || receipt.status === 'failed')) {
        new TaskResultDeliveryRepository().enqueue(run.id, receipt.summary, receipt.status, input.resultText, input.hostArtifact,
          missingWorkspaceFiles.length > 0);
      }
      if (!phaseUnchanged || task.phase === 'closed') {
        enqueueTaskChangedEvent(db, { taskId: task.id, projectId: task.projectId, version: task.version,
          changedFields: ['runs', 'receipts'], source: 'runtime' });
        return { ok: true, model: this.#projector.project(task) };
      }
      if (receipt.status !== 'succeeded' || (personal && decisionReason)) {
        const model = this.#projector.project(task);
        const notify = !personal || (receipt.status !== 'cancelled' && (decisionReason || receipt.failure?.phase === 'preflight'));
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
      const criteriaVerified = allCriteriaVerified(verifiedTaskCheckIds(this.#runs.getReceipt(run.id)));
      const humanReviewBlocksCompletion = new TaskCriterionReviewRepository().list(task.id, task.latestContractVersion)
        .some(review => review.status !== 'passed');
      const hasWaits = this.#runs.listActiveWaits(task.id).length > 0;
      const verified = !humanReviewBlocksCompletion && !hasWaits && criteriaVerified && receipt.verification.status === 'passed'
        && receipt.completionVerdict === 'achieved'
        && receipt.remainingWork.length === 0
        && !receipt.needsUser;
      const phase = task.contract?.acceptancePolicy === 'verified_auto' && verified
        ? 'closed'
        : 'review';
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
    if(getSqliteDatabase().prepare('SELECT 1 FROM home_followups WHERE root_task_id=?').get(taskId)) return {ok:false,reason:'invalid_transition',model:this.#projector.project(task)};
    if (options.actor.kind !== 'user' && !this.#tasks.automaticStartAllowed(taskId)) {
      return { ok: false, reason: 'blocked', model: this.#projector.project(task) };
    }
    const allocation = new TaskAllocationRepository().get(taskId);
    if (allocation && allocation.status !== 'assigned' && !(options.actor.kind === 'system' && options.actor.id === 'task-router')) {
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
    db: ReturnType<typeof getSqliteDatabase>,
    input: { key: string; type: string; subjectId: string; hash: string; result: unknown },
  ): void {
    db.prepare(
      `INSERT INTO command_deduplication (
        idempotency_key, command_type, subject_kind, subject_id,
        request_hash, result_json, created_at
      ) VALUES (?, ?, 'task', ?, ?, ?, ?)`,
    ).run(
      input.key,
      input.type,
      input.subjectId,
      input.hash,
      JSON.stringify(input.result),
      Date.now(),
    );
  }

  private readCommand(key: string, hash: string): boolean {
    const row = getSqliteDatabase().prepare(
      `SELECT request_hash FROM command_deduplication WHERE idempotency_key = ?`,
    ).get(key) as { request_hash: string } | undefined;
    if (!row) return false;
    if (row.request_hash !== hash) throw new Error('Idempotency key was reused with different input');
    return true;
  }

  private enqueueEvent(
    db: ReturnType<typeof getSqliteDatabase>,
    eventType: string,
    subjectId: string,
    correlationId: string,
    payload: unknown,
  ): void {
    db.prepare(
      `INSERT INTO domain_outbox (
        event_id, event_type, subject_kind, subject_id, correlation_id,
        payload_json, created_at
      ) VALUES (?, ?, 'task', ?, ?, ?, ?)`,
    ).run(randomUUID(), eventType, subjectId, correlationId, JSON.stringify(payload), Date.now());
  }
}
