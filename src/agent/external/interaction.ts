import { randomUUID } from 'node:crypto';
import {
  normalizeClarificationQuestion,
  normalizeClarificationSubmission,
  readClarificationPresentation,
  type ClarificationResponseAction,
  type ClarificationSubmission,
  type ClarificationWait,
  type ClarificationWaitSnapshot,
} from '@xopcai/gateway-contract';

import { currentDeviceExecutionActor, deviceExecutionPrincipalId } from '../../endpoint-tools/execution-actor.js';
import type { GatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import { hasGatewayScope } from '../../infra/gateway-scopes.js';
import type { ResolveClarificationResult } from '../../storage/sqlite/clarification-wait-repository.js';
import {
  buildExternalRememberScope,
  isDangerousExternalCommand,
  isExternalApprovalRemembered,
  isExternalOperationOutsideRoot,
  isExternalTaskApprovalRemembered,
  rememberExternalSessionApproval,
  rememberExternalTaskApproval,
} from './approval-memory.js';
import {
  createDelegatedExternalTaskWait,
  settleDelegatedExternalTaskWait,
} from './delegated-hitl.js';
import type {
  ExternalDelegatedTaskContext,
  ExternalInteractionRequest,
  ExternalInteractionResponse,
} from './types.js';

const APPROVAL_TTL_MS = 10 * 60_000;

export type ExternalClarifyStreamEvent = { type: string; [key: string]: unknown };

interface PendingExternalInteraction {
  id: string;
  conversationId: string;
  wait: ClarificationWait;
  actor?: GatewayPrincipal;
  delegatedTask?: ExternalDelegatedTaskContext;
  waitRecordId?: string;
  request: ExternalInteractionRequest;
  normalizedQuestion: ReturnType<typeof normalizeClarificationQuestion>;
  streamEvent: ExternalClarifyStreamEvent;
  emitClarifyEvent: (event: ExternalClarifyStreamEvent) => void;
  resolve: (response: ExternalInteractionResponse) => void;
  onAbort: () => void;
  onPark?: () => boolean;
  signal: AbortSignal;
  timer?: NodeJS.Timeout;
  softSuspendTimer?: NodeJS.Timeout;
  softSuspendMs?: number;
  activated: boolean;
  settled: boolean;
  parked: boolean;
}

const pendingById = new Map<string, PendingExternalInteraction>();
const queueByConversation = new Map<string, PendingExternalInteraction[]>();
const queueByOriginConversation = new Map<string, PendingExternalInteraction[]>();

function buildClarificationWait(input: {
  id: string;
  conversationId: string;
  transcriptId: string;
  runId: string;
  actor?: GatewayPrincipal;
  delegatedTask?: ExternalDelegatedTaskContext;
  request: ExternalInteractionRequest;
}): {
  wait: ClarificationWait;
  normalizedQuestion: ReturnType<typeof normalizeClarificationQuestion>;
  streamEvent: ExternalClarifyStreamEvent;
  riskTier?: 'tier2' | 'tier3';
  rememberScopeSignature?: string;
} {
  const now = Date.now();
  const req = input.request;
  const outsideRoot = input.delegatedTask?.worktreeRoot
    ? isExternalOperationOutsideRoot(req, input.delegatedTask.worktreeRoot)
    : false;
  const dangerousCommand = req.kind === 'approval' && req.actionKind === 'command'
    && (isDangerousExternalCommand(req.question)
      || (req.operation?.kind === 'command' && isDangerousExternalCommand(req.operation.command)));
  const highRisk = dangerousCommand || outsideRoot;
  const rememberScope = req.kind === 'approval' && !highRisk
    ? buildExternalRememberScope(req)
    : undefined;
  const approvalDetail = req.kind === 'approval'
    ? [
        dangerousCommand ? '⚠️ High-risk command — review carefully before approving' : '',
        outsideRoot ? '⚠️ Target path is outside the task worktree root — review carefully before approving' : '',
        req.detail ?? '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const riskTier: 'tier2' | 'tier3' | undefined = req.kind === 'approval'
    ? (highRisk ? 'tier3' : 'tier2')
    : undefined;
  const rawPayload = req.kind === 'approval'
    ? {
        kind: 'approval' as const,
        question: req.question,
        approval: {
          operation: req.title?.trim()
            || (req.actionKind === 'command'
              ? 'Run command'
              : req.actionKind === 'file_change'
                ? 'Modify files'
                : 'Approve action'),
          ...(approvalDetail ? { target: approvalDetail.slice(0, 2_000) } : {}),
          riskTier: riskTier!,
          allowedDecisions: rememberScope
            ? (['approve', 'approve_session', 'deny'] as Array<'approve' | 'approve_session' | 'deny'>)
            : (['approve', 'deny'] as Array<'approve' | 'approve_session' | 'deny'>),
          ...(rememberScope
            ? {
                rememberScope: input.delegatedTask
                  ? { ...rememberScope, label: rememberScope.label.replace(/this session$/i, 'this task') }
                  : rememberScope,
              }
            : {}),
        },
      }
    : req.questions?.length
      ? {
          kind: 'input' as const,
          schemaVersion: 2 as const,
          questions: req.questions,
          question: req.question.trim() || req.questions.map((q) => q.header).join(' / '),
        }
      : {
          kind: 'input' as const,
          question: req.title
            ? `${req.title}: ${req.question}`
            : req.question,
          ...(req.choices?.length
            ? (() => {
                const choiceDetails = req.choices.slice(0, 10).map((choice) => ({
                  id: choice.id,
                  label: choice.label,
                  ...(choice.description ? { description: choice.description } : {}),
                }));
                const recommendedChoiceId = req.recommendedChoiceId
                  && choiceDetails.some((choice) => choice.id === req.recommendedChoiceId)
                  ? req.recommendedChoiceId
                  : undefined;
                return {
                  choiceDetails,
                  ...(recommendedChoiceId ? { recommendedChoiceId } : {}),
                };
              })()
            : {}),
        };
  const normalizedQuestion = normalizeClarificationQuestion(rawPayload);
  const presentation = readClarificationPresentation(normalizedQuestion);
  const expiresAt = req.kind === 'approval' ? now + APPROVAL_TTL_MS : undefined;

  const wait: ClarificationWait = {
    id: input.id,
    principalId: input.delegatedTask?.principalId ?? input.actor?.principalId ?? 'external-runtime',
    conversationId: input.delegatedTask?.originConversationId ?? input.conversationId,
    transcriptId: input.transcriptId,
    objectiveId: input.delegatedTask?.taskId ?? input.runId,
    objectiveRevision: 1,
    originRunId: input.runId,
    originInputId: input.runId,
    originToolCallId: `external-prompt:${input.id}`,
    kind: req.kind === 'approval' ? 'approval' : 'input',
    question: normalizedQuestion.question,
    checkpoint: {
      objectiveSummary: normalizedQuestion.question,
      completedSteps: [],
      pendingSteps: [],
      originalRequestAt: now,
    },
    ...presentation,
    status: 'open',
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...(expiresAt ? { expiresAt } : {}),
  };

  const streamEvent: ExternalClarifyStreamEvent = {
    type: 'clarify_request',
    requestId: input.id,
    ...presentation,
    kind: wait.kind,
    question: wait.question,
    version: wait.version,
    createdAt: wait.createdAt,
    ...(expiresAt ? { expiresAt } : {}),
    ...(input.delegatedTask
      ? {
          delegatedTaskId: input.delegatedTask.taskId,
          delegatedTaskRunId: input.delegatedTask.taskRunId,
          originConversationId: input.delegatedTask.originConversationId,
          workerConversationId: input.conversationId,
        }
      : {}),
  };

  return { wait, normalizedQuestion, streamEvent, riskTier, rememberScopeSignature: rememberScope?.signature };
}

function defaultCancelledResponse(request: ExternalInteractionRequest): ExternalInteractionResponse {
  return request.kind === 'approval'
    ? { kind: 'approval', decision: 'deny' }
    : { kind: 'question', cancelled: true };
}

function activateHead(conversationId: string): void {
  const queue = queueByConversation.get(conversationId);
  if (!queue || queue.length === 0) {
    queueByConversation.delete(conversationId);
    return;
  }
  const head = queue[0];
  if (head.activated || head.settled) return;
  head.activated = true;
  if (head.softSuspendMs && head.softSuspendMs > 0 && head.onPark) {
    head.softSuspendTimer = setTimeout(() => {
      if (head.settled) return;
      head.parked = true;
      const parkedOk = head.onPark?.() === true;
      if (!parkedOk) {
        head.parked = false;
        return;
      }
      settleEntry(head, defaultCancelledResponse(head.request), { preserveTaskWait: true });
    }, head.softSuspendMs);
    head.softSuspendTimer.unref?.();
  }
  if (head.wait.expiresAt) {
    const remainingMs = Math.max(1, head.wait.expiresAt - Date.now());
    head.timer = setTimeout(() => {
      settleEntry(head, defaultCancelledResponse(head.request));
    }, remainingMs);
    head.timer.unref?.();
  }
  head.emitClarifyEvent(head.streamEvent);
}

function settleEntry(
  entry: PendingExternalInteraction,
  response: ExternalInteractionResponse,
  options?: { preserveTaskWait?: boolean; resolvedBy?: { kind: 'user' | 'agent' | 'system'; id?: string }; resolutionLabel?: string },
): void {
  if (entry.settled) return;
  entry.settled = true;
  if (entry.timer) clearTimeout(entry.timer);
  if (entry.softSuspendTimer) clearTimeout(entry.softSuspendTimer);
  entry.signal.removeEventListener('abort', entry.onAbort);
  pendingById.delete(entry.id);

  const queue = queueByConversation.get(entry.conversationId);
  if (queue) {
    const idx = queue.indexOf(entry);
    if (idx !== -1) queue.splice(idx, 1);
    if (queue.length === 0) {
      queueByConversation.delete(entry.conversationId);
    } else if (idx === 0) {
      activateHead(entry.conversationId);
    }
  }

  if (entry.delegatedTask) {
    const originQueue = queueByOriginConversation.get(entry.delegatedTask.originConversationId);
    if (originQueue) {
      const oidx = originQueue.indexOf(entry);
      if (oidx !== -1) originQueue.splice(oidx, 1);
      if (originQueue.length === 0) {
        queueByOriginConversation.delete(entry.delegatedTask.originConversationId);
      }
    }
    if (!options?.preserveTaskWait) {
      const isCancelled = response.kind === 'question' ? Boolean(response.cancelled) : false;
      const status = isCancelled ? 'cancelled' : 'resolved';
      settleDelegatedExternalTaskWait({
        promptId: entry.id,
        status,
        resolution: response.kind === 'approval'
          ? { kind: 'external_approval', decision: options?.resolutionLabel ?? response.decision }
          : {
              kind: 'external_question',
              text: response.text,
              choiceId: response.choiceId,
              ...(response.answers ? { answers: response.answers } : {}),
              ...(response.agentDecide ? { agentDecide: true } : {}),
              cancelled: response.cancelled,
            },
        resolvedBy: options?.resolvedBy,
      });
      entry.delegatedTask.onHitlResolved?.({
        waitId: entry.waitRecordId,
        promptId: entry.id,
        taskId: entry.delegatedTask.taskId,
        taskRunId: entry.delegatedTask.taskRunId,
        originConversationId: entry.delegatedTask.originConversationId,
        resolution: options?.resolutionLabel ?? (response.kind === 'approval' ? response.decision : isCancelled ? 'cancelled' : 'answered'),
      });
    }
  }

  entry.resolve(response);
}

/**
 * Pause an active external agent turn for a live approval or user-input prompt,
 * queuing concurrent prompts per conversation so each is presented cleanly via
 * xopc's standard `clarify_request` stream event.
 */
export function waitForExternalInteraction(input: {
  id?: string;
  conversationId: string;
  transcriptId: string;
  runId: string;
  actor?: GatewayPrincipal;
  delegatedTask?: ExternalDelegatedTaskContext;
  cwd?: string;
  softSuspendMs?: number;
  onPark?: (promptId: string) => boolean;
  request: ExternalInteractionRequest;
  signal: AbortSignal;
  emitClarifyEvent: (event: ExternalClarifyStreamEvent) => void;
}): Promise<ExternalInteractionResponse> {
  if (input.signal.aborted) {
    return Promise.resolve(defaultCancelledResponse(input.request));
  }
  const principalId = input.delegatedTask?.principalId ?? input.actor?.principalId;
  const outsideRoot = input.delegatedTask?.worktreeRoot
    ? isExternalOperationOutsideRoot(input.request, input.delegatedTask.worktreeRoot)
    : false;
  const dangerous = input.request.kind === 'approval' && input.request.actionKind === 'command'
    && (isDangerousExternalCommand(input.request.question)
      || (input.request.operation?.kind === 'command' && isDangerousExternalCommand(input.request.operation.command)));
  if (
    input.request.kind === 'approval'
    && !outsideRoot
    && !dangerous
    && (
      isExternalApprovalRemembered(input.conversationId, input.transcriptId, input.request, principalId)
      || (input.delegatedTask
        && isExternalTaskApprovalRemembered(
          input.conversationId,
          input.transcriptId,
          input.delegatedTask.taskId,
          input.request,
          principalId,
        ))
    )
  ) {
    return Promise.resolve({ kind: 'approval', decision: 'approve' });
  }

  const id = input.id ?? randomUUID();
  const { wait, normalizedQuestion, streamEvent, riskTier, rememberScopeSignature } = buildClarificationWait({
    id,
    conversationId: input.conversationId,
    transcriptId: input.transcriptId,
    runId: input.runId,
    actor: input.actor,
    delegatedTask: input.delegatedTask,
    request: input.request,
  });

  const persistedWait = input.delegatedTask
    ? createDelegatedExternalTaskWait({
        promptId: id,
        workerConversationId: input.conversationId,
        delegatedTask: input.delegatedTask,
        request: input.request,
        riskTier,
        rememberScope: rememberScopeSignature,
        expiresAt: wait.expiresAt,
        cwd: input.cwd,
      })
    : undefined;

  return new Promise<ExternalInteractionResponse>((resolve) => {
    const entry: PendingExternalInteraction = {
      id,
      conversationId: input.conversationId,
      wait,
      actor: input.actor,
      delegatedTask: input.delegatedTask,
      waitRecordId: persistedWait?.id,
      request: input.request,
      normalizedQuestion,
      streamEvent,
      emitClarifyEvent: input.emitClarifyEvent,
      resolve,
      onAbort: () => settleEntry(entry, defaultCancelledResponse(input.request), {
        preserveTaskWait: entry.parked,
        resolvedBy: { kind: 'system', id: 'abort' },
        resolutionLabel: 'aborted',
      }),
      onPark: input.onPark ? () => input.onPark!(id) : undefined,
      softSuspendMs: input.softSuspendMs,
      signal: input.signal,
      activated: false,
      settled: false,
      parked: false,
    };

    input.signal.addEventListener('abort', entry.onAbort, { once: true });
    pendingById.set(id, entry);

    const queue = queueByConversation.get(input.conversationId) ?? [];
    queue.push(entry);
    queueByConversation.set(input.conversationId, queue);
    if (input.delegatedTask) {
      const originQueue = queueByOriginConversation.get(input.delegatedTask.originConversationId) ?? [];
      originQueue.push(entry);
      queueByOriginConversation.set(input.delegatedTask.originConversationId, originQueue);
    }
    activateHead(input.conversationId);
  });
}

export function getActiveExternalInteractionSnapshot(conversationId: string): ClarificationWaitSnapshot | undefined {
  const head = queueByConversation.get(conversationId)?.[0]
    ?? queueByOriginConversation.get(conversationId)?.[0];
  if (!head || head.settled) return undefined;
  return {
    transcriptId: head.wait.transcriptId,
    revision: head.wait.version,
    serverTime: Date.now(),
    clarification: head.wait,
  };
}

export function hasExternalInteraction(id: string): boolean {
  return pendingById.has(id);
}

export function canAccessExternalInteraction(id: string, actor: GatewayPrincipal | undefined): boolean {
  const pending = pendingById.get(id);
  if (!pending || !actor || !hasGatewayScope(actor.scopes, 'workspace.write')) return false;
  if (pending.delegatedTask) {
    if (actor.kind === 'owner' && hasGatewayScope(actor.scopes, 'gateway.admin')) return true;
    return deviceExecutionPrincipalId(actor) === pending.delegatedTask.principalId;
  }
  if (!pending.actor) return false;
  const current = currentDeviceExecutionActor(pending.conversationId, pending.wait.originRunId);
  return current?.principalId === pending.actor.principalId
    && current.principalId === deviceExecutionPrincipalId(actor)
    && hasGatewayScope(current.scopes, 'workspace.write');
}

export function resolveExternalInteraction(
  input: ClarificationSubmission & {
    id: string;
    expectedVersion?: number;
    action: ClarificationResponseAction;
  },
): ResolveClarificationResult | undefined {
  const pending = pendingById.get(input.id);
  if (!pending) return undefined;

  if (input.expectedVersion !== undefined && pending.wait.version !== input.expectedVersion) {
    return { ok: false, code: 'CONFLICT', clarification: pending.wait };
  }
  if (pending.wait.expiresAt !== undefined && pending.wait.expiresAt <= Date.now()) {
    settleEntry(pending, defaultCancelledResponse(pending.request));
    return { ok: false, code: 'EXPIRED', clarification: { ...pending.wait, status: 'expired' } };
  }

  if (
    input.action !== 'answer'
    && (input.response !== undefined || input.decision !== undefined || input.answers !== undefined)
  ) {
    return { ok: false, code: 'INVALID', clarification: pending.wait };
  }

  if (input.action === 'cancel') {
    const cancelledWait: ClarificationWait = {
      ...pending.wait,
      status: 'cancelled',
      resolution: 'cancelled',
      version: pending.wait.version + 1,
      updatedAt: Date.now(),
      resolvedAt: Date.now(),
    };
    settleEntry(pending, defaultCancelledResponse(pending.request));
    return { ok: true, clarification: cancelledWait, idempotent: false, queued: false };
  }

  if (input.action === 'agent_decide') {
    if (pending.request.kind === 'approval') {
      return { ok: false, code: 'INVALID', clarification: pending.wait };
    }
    const agentDecideAnswer = 'Use your best judgment and continue without additional user input.';
    const decidedWait: ClarificationWait = {
      ...pending.wait,
      status: 'resolved',
      resolution: 'agent_decide',
      answer: agentDecideAnswer,
      version: pending.wait.version + 1,
      updatedAt: Date.now(),
      resolvedAt: Date.now(),
    };
    settleEntry(
      pending,
      {
        kind: 'question',
        text: agentDecideAnswer,
        agentDecide: true,
      },
      { resolutionLabel: 'agent_decide' },
    );
    return { ok: true, clarification: decidedWait, idempotent: false, queued: false };
  }

  if (pending.request.kind === 'approval') {
    const choice = input.response?.choiceId;
    const rawDecision = input.decision
      ?? (choice === 'deny'
        ? 'deny'
        : choice === 'approve_session'
          ? 'approve_session'
          : choice === 'approve'
            ? 'approve'
            : undefined);
    const rememberForSession = rawDecision === 'approve_session' || choice === 'approve_session';
    if (rawDecision !== 'approve' && rawDecision !== 'approve_session' && rawDecision !== 'deny') {
      return { ok: false, code: 'INVALID', clarification: pending.wait };
    }
    if (rememberForSession && (!pending.wait.approval?.rememberScope
      || pending.wait.approval.rememberScope.signature !== buildExternalRememberScope(pending.request)?.signature)) {
      return { ok: false, code: 'INVALID', clarification: pending.wait };
    }
    const driverDecision: 'approve' | 'deny' = rawDecision === 'deny' ? 'deny' : 'approve';
    let remembered = false;
    const principalId = pending.delegatedTask?.principalId ?? pending.actor?.principalId;
    if (driverDecision === 'approve' && rememberForSession) {
      remembered = pending.delegatedTask
        ? rememberExternalTaskApproval(
            pending.conversationId,
            pending.wait.transcriptId,
            pending.delegatedTask.taskId,
            pending.request,
            principalId,
          )
        : rememberExternalSessionApproval(
            pending.conversationId,
            pending.wait.transcriptId,
            pending.request,
            principalId,
          );
    }
    const recordedDecision: 'approve' | 'approve_session' | 'deny' =
      driverDecision === 'deny'
        ? 'deny'
        : remembered
          ? 'approve_session'
          : 'approve';
    const answeredWait: ClarificationWait = {
      ...pending.wait,
      status: 'resolved',
      resolution: 'answered',
      decision: recordedDecision,
      version: pending.wait.version + 1,
      updatedAt: Date.now(),
      resolvedAt: Date.now(),
    };
    settleEntry(
      pending,
      { kind: 'approval', decision: driverDecision },
      {
        resolvedBy: { kind: 'user', id: principalId },
        resolutionLabel: pending.delegatedTask && recordedDecision === 'approve_session' ? 'approve_task' : recordedDecision,
      },
    );
    return { ok: true, clarification: answeredWait, idempotent: false, queued: false };
  }

  let normalized: ReturnType<typeof normalizeClarificationSubmission>;
  try {
    const submission: ClarificationSubmission = {
      ...(input.schemaVersion !== undefined ? { schemaVersion: input.schemaVersion } : {}),
      ...(input.answers !== undefined ? { answers: input.answers } : {}),
      ...(input.response !== undefined ? { response: input.response } : {}),
      ...(input.decision !== undefined ? { decision: input.decision } : {}),
    };
    normalized = normalizeClarificationSubmission(pending.normalizedQuestion, submission);
  } catch {
    return { ok: false, code: 'INVALID', clarification: pending.wait };
  }
  const answeredWait: ClarificationWait = {
    ...pending.wait,
    status: 'resolved',
    resolution: 'answered',
    answer: normalized.answer,
    ...(normalized.answers ? { answers: normalized.answers } : {}),
    ...(normalized.response ? { response: normalized.response } : input.response ? { response: input.response } : {}),
    version: pending.wait.version + 1,
    updatedAt: Date.now(),
    resolvedAt: Date.now(),
  };
  settleEntry(pending, {
    kind: 'question',
    choiceId: normalized.response?.choiceId ?? input.response?.choiceId,
    ...(normalized.answers ? { answers: normalized.answers } : {}),
    text: normalized.answer,
  });
  return { ok: true, clarification: answeredWait, idempotent: false, queued: false };
}

export function cancelExternalInteractionsForConversation(
  conversationId: string,
  options?: { preserveParked?: boolean },
): void {
  const queue = queueByConversation.get(conversationId);
  if (!queue) return;
  for (const entry of [...queue]) {
    settleEntry(entry, defaultCancelledResponse(entry.request), {
      preserveTaskWait: Boolean(options?.preserveParked && entry.parked),
      resolvedBy: { kind: 'system', id: 'conversation_cleanup' },
      resolutionLabel: 'cancelled',
    });
  }
}
