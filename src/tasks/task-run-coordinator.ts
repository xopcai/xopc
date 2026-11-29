import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { TaskEvidence, TaskRunReceipt, ToolActivity, TurnOutcome } from '@xopcai/gateway-contract';
import { taskCheckId } from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';

import type { ExecutionContext } from './execution-context.js';
import { personalRequestReviewSnapshot } from '../personal-agent/request-verification.js';
import { TaskAllocationRepository } from './task-allocation-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskApplicationService } from './task-application-service.js';
import { TaskContextRepository } from './task-context-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { isLightweightDefaultContract } from './task-contract-definition.js';
import {
  clearTaskLiveActivity,
  recordTaskLiveResponding,
  recordTaskLiveStart,
  recordTaskLiveToolEnd,
  recordTaskLiveToolStart,
} from './task-live-activity.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { currentTaskResearchResult, taskInstructionSequence, verifiesTaskInstructions } from './task-research-result.js';
import { buildResearchRepair, inspectTaskPublications } from './task-research-repair.js';
import { getTaskHandoff } from './task-handoff.js';
import { currentTaskJsonAcceptance, verifyTaskJsonPublication } from './task-json-acceptance.js';
import { isChatReplyOutput } from './task-final-reply.js';
import { savedExecutionRequirements } from './task-execution-capabilities.js';
import { isPersonalDelegatedTask } from '../personal-agent/repository.js';
import { resolveTaskLocale } from './task-language.js';
import { isEphemeralTask } from './task-visibility.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/index.js';
import { ACCEPTANCE_REPAIR_READ_TOOLS, RECOVERY_READ_TOOLS, findUnconfirmedToolEffect, type UnconfirmedToolEffect } from '../agent/orchestration/turn-recovery.js';
import { isTransientProviderErrorMessage } from '../providers/model-response.js';

/** A single usable file can be delivered with explicit unverified status after execution. */
function unreviewedLocalPublication(task: ReturnType<TaskRepository['require']>, run: ReturnType<TaskRunRepository['require']>,
  publications: ReturnType<typeof inspectTaskPublications>) {
  const contract = task.contract;
  if (contract?.acceptancePolicy !== 'verified_auto' || contract.risks.length || contract.approvalRequired.length
    || contract.expectedOutputs.some(isChatReplyOutput) || task.priority === 'critical'
    || publications.missing.length || publications.artifactIds.length !== 1 || publications.latestPublishedArtifacts.length !== 1) return;
  if (!isPersonalDelegatedTask(task.id) || new TaskContextRepository().listActiveGrants(task.id).length) return;
  const plan = savedExecutionRequirements(task.id);
  if (plan?.contractVersion !== run.contractVersion || plan.requirements.connector
    || !plan.needs.some(need => need.capability === 'publish_files' || need.capability === 'generate_image')
    || plan.needs.some(need => !['read_input', 'publish_files', 'generate_image'].includes(need.capability))) return;
  return publications.latestPublishedArtifacts[0];
}

export class TaskRunCoordinator {
  readonly #evidence: TaskEvidence[] = [];
  readonly #application = new TaskApplicationService();
  readonly #runs = new TaskRunRepository();
  #hasDeliverables = false;

  readonly #taskId: string;
  readonly #zh: boolean;

  private constructor(readonly runId: string) {
    const run = this.#runs.require(runId);
    this.#taskId = run.taskId;
    this.#zh = resolveTaskLocale(new TaskRepository().require(run.taskId)) === 'zh';
  }

  static start(input: {
    runId: string;
    context: ExecutionContext;
    inputOrigin?: TurnOrigin;
    fallbackObjective: string;
    timeoutMs?: number;
  }): TaskRunCoordinator | undefined {
    if (!input.context.taskId) return undefined;
    const tasks = new TaskRepository();
    const task = tasks.get(input.context.taskId);
    if (!task || (task.phase === 'closed' && task.resolution !== 'done')) return undefined;
    const runs = new TaskRunRepository();
    if (runs.listActiveWaits(task.id).length > 0) return undefined;
    let run = runs.get(input.runId);
    if (run && (run.taskId !== task.id || run.parentRunId
      || (run.conversationId && run.conversationId !== input.context.conversationId))) return undefined;
    if (!run) {
      if (task.phase === 'closed') return undefined;
      if (runs.getActiveRoot(task.id)) return undefined;
      const agentId = task.delegateAgentId ?? input.context.agentId;
      if (!agentId) return undefined;
      run = runSqliteWriteTransaction(() => {
        if (tasks.require(task.id).version !== task.version) return undefined;
        const userInitiated = input.inputOrigin?.type === 'endpoint' || input.inputOrigin?.type === 'channel'
          || (input.inputOrigin?.type === 'system' && input.inputOrigin.source === 'cli');
        if (userInitiated) tasks.authorizeAutomaticPhase(task.id);
        else if (!tasks.automaticStartAllowed(task.id)) return undefined;
        const created = runs.create({
          id: input.runId,
          taskId: task.id,
          executorKind: 'agent',
          executorRef: { agentId },
          trigger: { kind: input.context.triggerKind },
          correlationId: input.runId,
          idempotencyKey: input.runId,
          contractVersion: task.latestContractVersion,
          conversationId: input.context.conversationId,
          retryPolicy: { maxAttempts: 3 },
        });
        if (task.phase !== 'active') {
          tasks.setLifecycle({ taskId: task.id, expectedVersion: task.version, phase: 'active', runId: created.id });
        }
        return created;
      });
      if (!run) return undefined;
    }
    const startingQueuedRun = run.status === 'queued';
    if (startingQueuedRun) {
      const context = new TaskContextRepository();
      const snapshot = context.captureSnapshot({
        ownerKind: 'task_run',
        ownerId: run.id,
        conversationId: input.context.conversationId,
        query: task.contract?.objective ?? input.fallbackObjective,
        selectedItems: context.list(task.id),
        authorizationSnapshot: { grants: context.listActiveGrants(task.id) },
      });
      run = runs.start({
        runId: run.id,
        expectedVersion: run.version,
        contextSnapshotId: snapshot.id,
        policySnapshot: { executorKind: 'agent' },
        conversationId: input.context.conversationId,
        timeoutAt: Date.now() + (input.timeoutMs ?? 4 * 60 * 60 * 1000),
      }) ?? run;
    }
    if (startingQueuedRun && run.status === 'running' && new TaskAllocationRepository().get(task.id) && !isEphemeralTask(task.id)) {
      const executorAgentId = typeof run.executorRef.agentId === 'string'
        ? run.executorRef.agentId : task.delegateAgentId ?? input.context.agentId;
      const zh = resolveTaskLocale(task) === 'zh';
      const executorName = executorAgentId ? new AgentCatalogRepository().get(executorAgentId)?.profile?.name?.trim() : undefined;
      runSqliteWriteTransaction(() => new TaskAllocationRepository().publish(task.id,
        zh ? `任务「${task.title}」由 ${executorName || '执行者'} 开始执行。`
          : `Task “${task.title}” started by ${executorName || 'the assigned executor'}.`));
    }
    if (run.status === 'running') {
      recordTaskLiveStart(task.id, run.id, resolveTaskLocale(task) === 'zh');
      return new TaskRunCoordinator(run.id);
    }
    return undefined;
  }

  captureToolStart(toolName: string, activity?: ToolActivity): void {
    recordTaskLiveToolStart(this.#taskId, this.runId, toolName, activity, this.#zh);
  }

  captureToolEnd(toolName: string): void {
    recordTaskLiveToolEnd(this.#taskId, this.runId, toolName, this.#zh);
  }

  captureResponding(): void {
    recordTaskLiveResponding(this.#taskId, this.runId, this.#zh);
  }

  addEvidence(evidence: TaskEvidence): void {
    if (this.#evidence.some((item) => item.kind === evidence.kind && item.title === evidence.title)) return;
    this.#evidence.push(evidence);
  }

  capturePlan(items: Array<{ title: string; status: string }>): void {
    for (const item of items) {
      if (item.status !== 'completed') continue;
      this.addEvidence({ kind: 'state', title: this.#zh ? `计划项已完成：${item.title}` : `Plan item completed: ${item.title}`,
        summary: this.#zh ? '助手已完成此计划项。' : 'The agent completed this plan item.', provenance: 'tool', strength: 'observed', observedAt: Date.now() });
    }
  }

  captureOutcome(outcome: TurnOutcome): void {
    new TaskResultDeliveryRepository().capture(this.runId, outcome);
    this.#hasDeliverables ||= outcome.deliverables.some(item => item.availability === 'available');
    for (const item of outcome.evidence) {
      if (item.kind !== 'check') continue;
      this.addEvidence({ kind: 'test', title: item.label,
        summary: this.#zh ? `最终工作区检查：${({ passed: '通过', failed: '失败', warning: '警告' })[item.status]}` : `Final workspace check: ${item.status}`,
        provenance: 'tool', strength: item.status === 'passed' ? 'verified' : 'observed', observedAt: Date.now() });
    }
  }

  capturePatch(added: number, removed: number): void {
    this.addEvidence({ kind: 'state', title: this.#zh ? '已应用变更' : 'Changes applied', summary: this.#zh ? `新增 ${added} 处，删除 ${removed} 处` : `${added} additions and ${removed} removals`,
      provenance: 'tool', strength: 'observed', observedAt: Date.now() });
  }

  finalize(input: { status: TaskRunReceipt['status']; summary: string; assistantText?: string }): void {
    clearTaskLiveActivity(this.#taskId, this.runId);
    const run = this.#runs.get(this.runId);
    if (!run || !['running', 'waiting', 'verifying'].includes(run.status)) return;
    if (run.status === 'waiting' && run.policySnapshot?.continuation) return;
    if (run.status === 'waiting' && this.#runs.listActiveWaits(run.taskId).length > 0) return;
    const hasAssistantResult = Boolean(input.assistantText?.trim() && input.assistantText.trim() !== 'NO_REPLY');
    const collaborationBoard = new TaskCollaborationRepository();
    const hasBoardResult = collaborationBoard.recent(run.taskId, undefined, 20)
      .some((entry) => entry.taskRunId === run.id && entry.kind === 'result');
    const task = new TaskRepository().require(run.taskId);
    const research = currentTaskResearchResult(run.id);
    const personalSnapshot = personalRequestReviewSnapshot(task.id, run.id);
    const instructionSequence = taskInstructionSequence(task.id);
    const instructionsChanged = instructionSequence !== (run.instructionSequenceAtStart ?? 0);
    const currentResearch = research && (!personalSnapshot || (personalSnapshot.hash && personalSnapshot.hash === research.personalResultHash))
      && research.contractVersion === task.latestContractVersion
      && research.instructionSequence === instructionSequence ? research : undefined;
    const emptySuccess = input.status === 'succeeded' && !hasAssistantResult && !hasBoardResult
      && !currentResearch?.finalText && !this.#hasDeliverables && this.#evidence.length === 0;
    const zh = resolveTaskLocale(task) === 'zh';
    const status = emptySuccess ? 'failed' : input.status;
    const recoveryOptions = { allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS, allowMissingReadTools: RECOVERY_READ_TOOLS };
    let recoveryCheck: { effect: UnconfirmedToolEffect | undefined } | undefined;
    const unconfirmedEffect = () => (recoveryCheck ??= { effect: run.conversationId
      ? findUnconfirmedToolEffect(loadTranscriptRowsForSession(run.conversationId), recoveryOptions) : undefined }).effect;
    const unconfirmedEffects = status === 'failed' ? unconfirmedEffect() : undefined;
    const systemSummaries: Record<string, string> = { 'Message processed': '消息已处理', Interrupted: '执行已中断', 'Agent run ended unexpectedly': '助手执行意外结束' };
    const publishedFinalText = status === 'succeeded' ? currentResearch?.finalText : undefined;
    const resultSummary = publishedFinalText ?? (status === 'succeeded' && hasAssistantResult
      && /^Message processed(?: successfully)?$/.test(input.summary) ? input.assistantText!.trim() : input.summary);
    const summary = emptySuccess ? (zh ? '助手执行未返回结果或证据' : 'Agent run returned no result or evidence')
      : zh ? systemSummaries[resultSummary] ?? resultSummary : resultSummary;
    const publications = inspectTaskPublications(run.id, currentResearch);
    const directionsReviewed = instructionsChanged && currentResearch && verifiesTaskInstructions(task.id, currentResearch)
      && !publications.missing.length && !publications.unreviewed.length
      && (currentResearch.finalText || personalSnapshot?.content || currentResearch.finalArtifactIds?.length)
      && (currentResearch.finalArtifactIds ?? []).every(id => currentResearch.inspectedArtifactIds?.includes(id));
    const jsonSpec = status === 'succeeded' && !personalSnapshot && !instructionSequence && task.contract?.expectedOutputs.length === 1
      && /^[A-Za-z0-9_.-]+\.json$/i.test(task.contract.expectedOutputs[0] ?? '')
      ? currentTaskJsonAcceptance(task, getTaskHandoff(task.id)) : undefined;
    const publicationCandidate = status === 'succeeded' && (!research || jsonSpec) && !personalSnapshot && !instructionSequence
      ? unreviewedLocalPublication(task, run, publications) : undefined;
    const publication = publicationCandidate && run.conversationId
      && !unconfirmedEffect()
      ? publicationCandidate : undefined;
    const structuralCheck = publication && jsonSpec ? verifyTaskJsonPublication(jsonSpec, publication, zh) : undefined;
    const hostArtifact = publication && (!jsonSpec || structuralCheck)
      ? { id: publication.artifactId, sha256: structuralCheck?.sha256 } : undefined;
    const publicationText = structuralCheck?.summary ?? (zh ? '交付内容尚未逐项核验。'
      : 'The deliverable has not been verified against every requirement.');
    const activeDirectionsDelivered = !instructionsChanged || collaborationBoard.coordination(task.id)
      .filter(entry => ['main_agent', 'user'].includes(entry.authorKind) && ['answer', 'instruction'].includes(entry.kind))
      .every(entry => entry.sequence <= (run.instructionSequenceAtStart ?? 0)
        || entry.deliveryStatus === undefined || entry.deliveryStatus === 'delivered' || entry.deliveryStatus === 'confirmed');
    const connectedComplete = status === 'succeeded'
      && Boolean(personalSnapshot?.complete && personalSnapshot.content)
      && !research
      && !unconfirmedEffect()
      && activeDirectionsDelivered;
    const lightweightComplete = status === 'succeeded'
      && (connectedComplete || (
        !personalSnapshot
        && !jsonSpec
        && !research
        && !hostArtifact
        && isLightweightDefaultContract(task.contract)
        && (hasAssistantResult || hasBoardResult || this.#hasDeliverables)
        && !unconfirmedEffect()
        && publications.missing.length === 0
        && activeDirectionsDelivered
      ));
    const repair = (hostArtifact || lightweightComplete) ? undefined : buildResearchRepair({
      publicationStructureGap: jsonSpec ? zh ? `发布符合全部约定结构的 ${jsonSpec.file}。宿主会直接检查文件名、JSON 格式及约定的对象数量和字段。`
        : `Publish ${jsonSpec.file} with the agreed JSON structure. The host checks the actual file name, JSON syntax, and any required object count and fields.` : undefined,
      research: currentResearch, stale: Boolean(research && !currentResearch || instructionsChanged && !directionsReviewed && !lightweightComplete),
      instructionSequence, publications, criteria: task.contract?.acceptanceCriteria ?? [],
      resultFingerprint: personalSnapshot?.hash,
      requiresFinalText: !personalSnapshot && task.contract?.expectedOutputs.some(isChatReplyOutput),
      requiresReview: !jsonSpec && !isLightweightDefaultContract(task.contract) && (task.contract?.acceptancePolicy === 'verified_auto' || task.contract?.resultPolicy === 'selected') });
    const repairBlocked = repair ? unconfirmedEffect() : undefined;
    const safelyRetryable = isTransientProviderErrorMessage(input.summary)
      || (emptySuccess && task.contract?.acceptancePolicy === 'verified_auto' && isPersonalDelegatedTask(task.id));
    if (status === 'failed' && safelyRetryable && !unconfirmedEffects
      && this.#runs.scheduleContinuation({ runId: run.id, expectedVersion: run.version, reason: 'model_failure',
        message: [emptySuccess ? 'The previous turn did not produce a result.' : 'The previous model request failed transiently.',
          'Continue this same task from recorded completed operations. Do not replay external effects.',
          ...(repair ? [repair.message] : ['Finish only the remaining work.'])].join('\n') })) return;
    if (status === 'succeeded' && repair && !repairBlocked && this.#runs.scheduleContinuation({ runId: run.id,
      expectedVersion: run.version, reason: 'acceptance_repair', repairFingerprint: repair.fingerprint, message: repair.message })) return;
    const researchEvidence: TaskEvidence[] = structuralCheck ? [] : currentResearch?.claims.map(claim => ({ kind: 'source',
      title: `Research claim: ${claim.id}`, summary: claim.statement,
      uri: currentResearch.sources.find(source => claim.sourceIds.includes(source.id))?.url,
      provenance: 'judge', strength: claim.support === 'supported' ? 'verified' : 'observed', observedAt: Date.now(),
      verifies: currentResearch.checks.filter(check => check.status === 'passed' && check.claimIds.includes(claim.id)).map(check => check.criterion),
    })) ?? [];
    const deliveryEvidence: TaskEvidence[] = currentResearch?.checks.filter(check => check.status === 'passed' && check.method === 'tool_verified')
      .map((check): TaskEvidence => ({ kind: 'test', title: `Delivery check ${check.criterionIndex + 1}`, summary: check.note,
        verifies: [check.criterion], provenance: 'tool', strength: 'verified', observedAt: Date.now() })) ?? [];
    if (lightweightComplete) {
      deliveryEvidence.push({
        kind: 'test',
        title: 'Lightweight task delivery',
        summary: zh ? '轻量任务已完成执行与结果交付。' : 'Completed via lightweight task execution.',
        verifies: [...(task.contract?.acceptanceCriteria ?? [])],
        provenance: 'tool',
        strength: 'verified',
        observedAt: Date.now(),
      });
    }
    const lightweightChecks = lightweightComplete
      ? (task.contract?.acceptanceCriteria ?? []).map((criterion, criterionIndex) => ({
          criterion,
          status: 'passed' as const,
          checkId: taskCheckId(task.id, run.contractVersion, criterionIndex),
          evidenceTitles: ['Lightweight task delivery', ...this.#evidence.slice(0, 2).map(item => item.title)],
          method: 'tool_verified' as const,
          note: zh ? '轻量任务已完成执行与结果交付。' : 'Completed via lightweight task execution.',
        }))
      : undefined;
    const checks = structuralCheck?.checks ?? lightweightChecks ?? currentResearch?.checks.map(check => ({ criterion: check.criterion, status: check.status,
      checkId: taskCheckId(task.id, run.contractVersion, check.criterionIndex),
      evidenceTitles: check.method === 'tool_verified' && check.status === 'passed' ? [`Delivery check ${check.criterionIndex + 1}`]
        : check.claimIds.map(id => `Research claim: ${id}`), note: check.note,
      method: check.method ?? (currentResearch.review === 'model_reviewed' ? 'model_reviewed' as const : 'unverified' as const) }))
      ?? (task.contract?.acceptanceCriteria ?? []).map(criterion => ({ criterion, status: 'unverified' as const, evidenceTitles: [],
        method: 'unverified' as const, note: zh ? '未提交有证据关联的核验结果。' : 'No evidence-linked verification result was submitted.' }));
    const instructionChecks = (structuralCheck || lightweightComplete ? [] : currentResearch?.instructionChecks ?? []).map(check => ({ criterion: check.instruction,
      status: check.status, evidenceTitles: check.claimIds.map(id => `Research claim: ${id}`), note: check.note, method: 'model_reviewed' as const }));
    const achieved = Boolean(structuralCheck) || lightweightComplete || (status === 'succeeded' && checks.length > 0 && checks.length === task.contract?.acceptanceCriteria.length
      && (!personalSnapshot || personalSnapshot.complete)
      && [...checks, ...instructionChecks].every(check => check.status === 'passed') && !repair && currentResearch?.claims.every(claim => claim.support === 'supported') === true);
    const acceptanceFailed = status === 'succeeded' && Boolean(repair)
      && task.contract?.acceptancePolicy === 'verified_auto' && !repairBlocked && !unconfirmedEffects;
    const finalStatus = acceptanceFailed ? 'failed' : status;
    this.#application.completeRun({
      runId: run.id,
      expectedRunVersion: run.version,
      resultText: hostArtifact ? publicationText : directionsReviewed ? currentResearch?.finalText
        : publishedFinalText ?? input.assistantText,
      ...(directionsReviewed || (lightweightComplete && instructionsChanged) ? { reviewedInstructionSequence: instructionSequence } : {}),
      hostArtifact,
      ...(unconfirmedEffects || repairBlocked ? { unconfirmedEffect: unconfirmedEffects ?? repairBlocked } : {}),
      receipt: {
        status: finalStatus,
        summary: hostArtifact ? publicationText : summary,
        changes: this.#evidence.filter((item) => item.kind === 'state'),
        evidence: [...this.#evidence, ...researchEvidence, ...deliveryEvidence, ...(structuralCheck ? [structuralCheck.evidence] : [])],
        verification: { status: achieved ? 'passed' : publications.missing.length > 0
          || [...checks, ...instructionChecks].some(check => check.status === 'failed') ? 'failed' : 'unverified', checks: [...checks, ...instructionChecks] },
        remainingWork: repair ? repair.gaps : emptySuccess ? [task.contract?.objective ?? (zh ? '完成任务' : 'Complete the task')]
          : achieved ? [] : status === 'succeeded' ? currentResearch
            ? [...currentResearch.checks.filter(check => check.status !== 'passed').map(check => check.criterion),
              ...currentResearch.claims.filter(claim => claim.support !== 'supported').map(claim => claim.note ?? claim.statement)]
            : task.contract?.acceptanceCriteria ?? [] : [],
        needsUser: Boolean(unconfirmedEffects || repairBlocked),
        ...(repairBlocked ? { nextAction: zh ? '先确认上次未确认操作的实际影响，再继续补查。' : 'Confirm the effects of the unconfirmed operation before repair.' } : {}),
        completionVerdict: achieved ? 'achieved' : status === 'succeeded' ? 'partial' : 'not_achieved',
        ...(finalStatus === 'failed' ? { failure: { code: acceptanceFailed ? 'acceptance_incomplete' : unconfirmedEffects ? 'tool_outcome_unconfirmed' : emptySuccess ? 'empty_agent_run' : 'agent_run_failed', phase: acceptanceFailed ? 'verification' : 'execution',
          recoveryAction: acceptanceFailed ? (zh ? '自动补做后仍有未核验项；检查已记录的缺口后重试任务' : 'Automatic repair left unverified requirements; inspect the recorded gaps and retry')
            : unconfirmedEffects ? (zh ? '检查上次操作的实际影响后再恢复任务' : 'Confirm the previous operation effects before resuming')
            : zh ? '使用其他可用助手或模型重试任务' : 'Retry the task run with another available Agent or model' } } : {}),
      },
    });
  }
}
