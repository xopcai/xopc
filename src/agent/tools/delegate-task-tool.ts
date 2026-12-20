import { appendProductDeliveryText } from '@xopcai/gateway-contract';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';

import type { MatchingContext } from '../../agent-matching/service.js';
import { normalizeSpecialistRequirements } from '../../agent-matching/schema.js';
import { selectionRequestHash } from '../../agent-matching/selection-repository.js';
import { getSessionInputById, getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
export { getAvailableAssistantTools, assistantModelAvailability } from '../../assistant/specialist-capabilities.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { parseTaskHandoffReferences, pinTaskHandoffReference } from '../../tasks/task-handoff.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskAllocationRepository } from '../../tasks/task-allocation-repository.js';
import { cancelAssistantTask } from '../../assistant/task-cancel.js';
import { taskConversationSummary } from '../../tasks/task-conversation-summary.js';
import {
  isTaskNotificationPreference,
  setTaskNotificationPreference,
  TASK_NOTIFICATION_PREFERENCES,
} from '../../tasks/task-notification-preference.js';
import { resolvePersonalSubmitVisibility } from '../../tasks/task-visibility.js';
import { TaskReadModelProjector } from '../../tasks/task-read-model-projector.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { TaskOriginRepository } from '../../tasks/task-origin-repository.js';
import { TaskResultDeliveryRepository } from '../../tasks/task-result-delivery-repository.js';
import { readTaskResult, retryTaskResultDelivery, type TaskResultInput } from '../../tasks/result-reader/result-reader.js';
import { waitForTaskResult } from '../../tasks/result-reader/result-read-continuations.js';
import { buildHostPowerGuidance } from '../../gateway/desktop-power-state.js';
import { LOCAL_READ_MAX_CHARS } from './local-read-budget.js';
import { createXopcUseTool, type XopcUseToolDeps } from './xopc-use-tool.js';

export const DELEGATE_TASK_COMMANDS = [
  'submit',
  'follow_up',
  'get',
  'list',
  'cancel',
  'read_result',
] as const;

const RESULT_ACTIONS = ['list', 'get', 'read', 'search', 'retry_delivery'] as const;

const TASK_SECTIONS = [
  'status', 'revision', 'task', 'waits', 'runs', 'receipts', 'context',
  'conversation', 'sessions', 'authorityGrants', 'dependencies', 'dependents', 'criterionReviews',
] as const;
const SOURCE_REF_KINDS = ['result', 'note', 'task', 'file'] as const;

const DelegateTaskSchema = Type.Object({
  command: Type.String({
    enum: [...DELEGATE_TASK_COMMANDS],
    description: 'submit|follow_up|get|list|cancel|read_result.',
  }),
  requirements: Type.Optional(Type.Object({
    version: Type.Optional(Type.Literal(1)),
    summary: Type.Optional(Type.String({ maxLength: 300 })),
    domain: Type.Optional(Type.String({ description: 'Declared Specialist domain.' })),
    taskType: Type.Optional(Type.String()),
    inputKinds: Type.Optional(Type.Array(Type.String())),
    outputKinds: Type.Optional(Type.Array(Type.String())),
    requestedAgentId: Type.Optional(Type.String({ minLength: 1, description: 'Best-fit specialist ID from the Specialists snapshot.' })),
  }, { additionalProperties: false })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 4000 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  resultAction: Type.Optional(Type.Unsafe<(typeof RESULT_ACTIONS)[number]>(Type.String({
    enum: [...RESULT_ACTIONS],
    description: 'read_result action: list|get|read|search|retry_delivery.',
  }))),
  resultId: Type.Optional(Type.String({ minLength: 1 })),
  sourceId: Type.Optional(Type.String({ description: 'read_result source: "body" or artifact sourceId.' })),
  revision: Type.Optional(Type.String()),
  sectionId: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String({ maxLength: 1024 })),
  title: Type.Optional(Type.String({ description: 'Short task title (<60 chars).' })),
  objective: Type.Optional(Type.String({ minLength: 1, description: 'One-sentence task outcome.' })),
  useOriginalRequest: Type.Optional(Type.Boolean({ description: 'true copies the active user message verbatim into the Task brief.' })),
  description: Type.Optional(Type.String({ minLength: 1, description: 'Brief 1–3 sentence context if useOriginalRequest is not self-contained.' })),
  taskId: Type.Optional(Type.String()),
  notificationPreference: Type.Optional(Type.Unsafe<(typeof TASK_NOTIFICATION_PREFERENCES)[number]>(Type.String({
    enum: [...TASK_NOTIFICATION_PREFERENCES],
    description: 'Explicit user preference: final_only, updates, or default.',
  }))),
  dueAt: Type.Optional(Type.Integer({ minimum: 0, description: 'Explicit user deadline in epoch ms.' })),
  ephemeral: Type.Optional(Type.Boolean({
    description: 'Submit only: true for brief background work without a task card. Leave unset for tracked work, deadlines, or files.',
  })),
  instruction: Type.Optional(Type.String({ description: 'Follow-up direction, answer, or revision.' })),
  retry: Type.Optional(Type.Boolean({ description: 'Set true on follow_up to retry a failed run or blocked allocation.' })),
  taskReference: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Quote from user message disambiguating target task when several are open.' })),
  section: Type.Optional(Type.Unsafe<(typeof TASK_SECTIONS)[number]>(Type.String({
    enum: [...TASK_SECTIONS],
  }))),
  expectedOutputs: Type.Optional(Type.Array(Type.String())),
  workspaceOutputs: Type.Optional(Type.Array(Type.String({ description: 'Explicit output path relative to workspace.' }), { maxItems: 20 })),
  acceptancePolicy: Type.Optional(Type.Unsafe<'verified_auto' | 'manual'>(Type.String({
    enum: ['verified_auto', 'manual'],
    description: 'Defaults to verified_auto; manual only when explicitly requested.',
  }))),
  constraints: Type.Optional(Type.Array(Type.String())),
  requiredSkills: Type.Optional(Type.Array(Type.String({ minLength: 1, description: 'Explicitly requested Skill names.' }))),
  sourceRefs: Type.Optional(Type.Array(Type.Object({
    kind: Type.Unsafe<(typeof SOURCE_REF_KINDS)[number]>(Type.String({ enum: [...SOURCE_REF_KINDS] })),
    sourceId: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    resultId: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    expectedVersion: Type.Optional(Type.String({ maxLength: 500 })),
  }, { additionalProperties: false, anyOf: [
    { properties: { kind: { const: 'result' } }, required: ['resultId'] },
    { required: ['sourceId'] },
  ] }), { maxItems: 5 })),
  conversationExcerpts: Type.Optional(Type.Array(Type.Object({
    entryId: Type.String({ minLength: 1, maxLength: 100 }),
    quote: Type.String({ minLength: 1, maxLength: 800 }),
  }, { additionalProperties: false }), { maxItems: 3, description: 'Exact quotes and entry IDs from session_search(scope="current") needed by submit.' })),
  idempotencyKey: Type.Optional(Type.String()),
}, { additionalProperties: false, anyOf: [
  { properties: { command: { const: 'follow_up' } }, required: ['command', 'instruction'] },
  { properties: { command: { const: 'follow_up' } }, required: ['command', 'notificationPreference'] },
  { properties: { command: { const: 'follow_up' } }, required: ['command', 'sourceRefs'] },
  { properties: { command: { const: 'follow_up' }, retry: { const: true } }, required: ['command', 'retry'] },
  { properties: { command: { const: 'submit' } }, required: ['command', 'objective', 'description'] },
  { properties: { command: { const: 'submit' }, useOriginalRequest: { const: true } }, required: ['command', 'objective', 'useOriginalRequest'] },
  { properties: { command: { const: 'list' } } },
  { properties: { command: { enum: ['get', 'cancel'] } }, required: ['taskId'] },
  { properties: { command: { const: 'read_result' } } },
] });

export interface DelegateTaskToolDeps extends XopcUseToolDeps {
  getAgentToolAvailability?: MatchingContext['getAgentToolAvailability'];
  getAgentSkillAvailability?: (agentId: string) => {
    skills: Array<{ name: string; availableForCurrentAgent: boolean; unavailableReason?: string | null }>;
  };
}

const MAX_PERSONAL_TASK_TITLE = 60;
export function buildDelegateTaskBrief(input: { title?: string; objective: string; description?: string }): {
  title: string; objective: string; body?: string;
} {
  const fullObjective = input.objective.trim();
  const titleSource = (input.title?.trim() || fullObjective).replace(/\s+/g, ' ');
  const firstClause = titleSource.split(/[。！？\n]|(?<=[.!?])\s/)[0]?.trim() || titleSource;
  const title = firstClause.length > MAX_PERSONAL_TASK_TITLE
    ? `${firstClause.slice(0, MAX_PERSONAL_TASK_TITLE - 1).trimEnd()}…`
    : firstClause;
  const objective = fullObjective.length > 120 ? title : fullObjective;
  const description = input.description?.trim();
  const body = fullObjective !== objective
    ? [fullObjective, description].filter(Boolean).join('\n\n')
    : description;
  return { title, objective, body: body || undefined };
}

function validateExplicitTaskReference(
  conversationId: string,
  taskId: string,
  taskReference: string | undefined,
): void {
  const activeInputId = getSessionInputState(conversationId).activeInputId;
  const activeInput = activeInputId ? getSessionInputById(conversationId, activeInputId) : undefined;
  const workerUpdate = activeInput?.origin.type === 'system' && activeInput.origin.source === 'task_update';
  if (!activeInput || activeInput.kind !== 'message' || workerUpdate) return;
  const directory = new TaskOriginRepository();
  const reference = taskReference?.trim();
  const anchored = directory.recentResultTask(conversationId, activeInput.id, activeInput.createdAtMs) === taskId;
  if (!reference) {
    if (!anchored && directory.list(conversationId, 1, { excludeClosed: true }).total > 1) {
      throw new Error('Several tasks are still open. Provide taskReference quoted from the latest user message, or ask which task they mean.');
    }
    return;
  }
  if (!activeInput.content.toLowerCase().includes(reference.toLowerCase())) {
    throw new Error('Provide taskReference quoted from the latest user message, or omit it for an implicit follow-up to the only open task.');
  }
  let matches = directory.list(conversationId, 1, { query: reference });
  const shortReference = reference.replace(/(?:[这那][份个项条](?:任务)?|(?:的)?任务|\s+task)$/iu, '').trimEnd();
  if (!matches.total && shortReference && shortReference !== reference) {
    matches = directory.list(conversationId, 1, { query: shortReference });
  }
  if (matches.total > 1) {
    throw new Error('The taskReference does not identify this task uniquely. Ask which task the user means without retrying this reference.');
  }
  if (matches.items[0]?.id !== taskId && !(anchored && matches.total === 0)) {
    throw new Error('The taskReference does not identify the selected task. Use a distinctive quote from the user’s message that matches its title or objective, or ask which task they mean.');
  }
}

/** Async background Task escalation surface for the Personal Agent conversation. */
export function createDelegateTaskTool(deps: DelegateTaskToolDeps): AgentTool<typeof DelegateTaskSchema, Record<string, never>> {
  const productTool = createXopcUseTool({
    ...deps,
    createTask: (input, actor) => deps.createTask
      ? deps.createTask(input, actor, { resultPolicy: 'selected' })
      : new TaskApplicationService().create(input, actor, { resultPolicy: 'selected' }),
  });
  return {
    name: 'delegate_task',
    label: 'Personal Task',
    description: 'Delegate long-running, specialist, or tracked work to background Tasks, and read retained Task results. Keep short interactive workflows in the current conversation.\n- submit: Prefer useOriginalRequest=true + short objective; pass sourceRefs for pinned inputs and requirements.requestedAgentId for the best-fit specialist from your Specialists snapshot.\n- follow_up: Steer running workers, answer questions, retry failed/blocked runs, update notificationPreference, or continue completed work.\n- get / list / cancel: Inspect status (section="status"), search tasks, or stop work.\n- read_result: Read/search retained results & artifacts (resultAction=list|get|read|search|retry_delivery) without creating a new Task.',
    parameters: DelegateTaskSchema,
    mutatesWorkspace: true,
    mutationScope: 'external',
    requiresExclusiveWorkspaceLock: false,
    finalGuardRelevant: true,
    execute: async function executeTask(
      toolCallId: string,
      input: Static<typeof DelegateTaskSchema>,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<Record<string, never>>> {
      if (!(DELEGATE_TASK_COMMANDS as readonly string[]).includes(input.command)) {
        throw new Error(`Unsupported delegate_task command "${input.command}". Valid commands: ${DELEGATE_TASK_COMMANDS.join(', ')}`);
      }
      if (input.conversationExcerpts?.length && input.command !== 'submit') {
        throw new Error('conversationExcerpts are supported only by submit');
      }
      if (input.notificationPreference !== undefined && (!isTaskNotificationPreference(input.notificationPreference)
        || !['submit', 'follow_up'].includes(input.command))) {
        throw new Error('Invalid Task notification preference');
      }
      if (input.dueAt !== undefined && input.command !== 'submit') {
        throw new Error('dueAt is supported only by submit');
      }
      if (input.ephemeral !== undefined && input.command !== 'submit') {
        throw new Error('ephemeral is supported only by submit');
      }
      if (input.taskReference !== undefined && input.command !== 'follow_up') {
        throw new Error('taskReference is supported only by follow_up');
      }
      if (input.sourceRefs?.length && !['submit', 'follow_up'].includes(input.command)) {
        throw new Error('sourceRefs requires submit or follow_up');
      }
      const conversationId = deps.getCurrentConversationId?.();
      const ownAgentId = deps.getCurrentAgentId?.();
      if (!conversationId || !ownAgentId || !isAssistantConversation(conversationId)) {
        throw new Error('Personal conversation context is unavailable');
      }

      if (input.command === 'read_result') {
        signal?.throwIfAborted();
        const action = input.resultAction ?? (input.resultId ? (input.query ? 'search' : 'read') : 'list');
        if (action === 'retry_delivery') {
          if (!input.resultId) throw new Error('resultId is required');
          return { content: [{ type: 'text', text: JSON.stringify(retryTaskResultDelivery(conversationId, input.resultId)) }], details: {} };
        }
        const request: TaskResultInput = {
          command: action === 'list' && input.resultId ? 'get' : action,
          resultId: input.resultId,
          taskId: input.taskId,
          sourceId: input.sourceId,
          revision: input.revision,
          sectionId: input.sectionId,
          query: input.query,
          cursor: input.cursor,
          offset: input.offset,
          limit: input.limit,
        };
        let result = await readTaskResult(conversationId, request);
        if (result.status === 'preparing') {
          result.continuationScheduled = waitForTaskResult(conversationId, request);
          result.guidance = result.continuationScheduled
            ? 'This question will continue automatically here after preparation; finish this turn without polling or creating a Task.'
            : 'Preparation continues in the background; retry this same result read later.';
        }
        signal?.throwIfAborted();
        for (let limit = Math.min(request.limit ?? 4000, 4000); JSON.stringify(result).length > LOCAL_READ_MAX_CHARS && limit > 1;) {
          limit = Math.max(1, Math.floor(limit / 2));
          result = await readTaskResult(conversationId, { ...request, limit });
        }
        if (JSON.stringify(result).length > LOCAL_READ_MAX_CHARS) throw new Error('Result metadata exceeds the read budget');
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
      }

      if (input.command === 'follow_up') {
        const parsedFollowUpRefs = parseTaskHandoffReferences(input.sourceRefs);
        if (!parsedFollowUpRefs) throw new Error('Invalid Task sourceRefs');
        const followUpRefs = input.sourceRefs && parsedFollowUpRefs.map(ref => pinTaskHandoffReference(conversationId, ref));
        const directory = new TaskOriginRepository();
        let targetTaskId = input.taskId?.trim();
        if (!targetTaskId) {
          const activeInputId = getSessionInputState(conversationId).activeInputId;
          const activeInput = activeInputId ? getSessionInputById(conversationId, activeInputId) : undefined;
          const refQuery = input.taskReference?.trim();
          if (refQuery) {
            const matched = directory.list(conversationId, 2, { query: refQuery });
            if (matched.total === 1) targetTaskId = matched.items[0]!.id;
          }
          if (!targetTaskId && activeInput?.kind === 'message') {
            targetTaskId = directory.recentResultTask(conversationId, activeInput.id, activeInput.createdAtMs);
          }
          if (!targetTaskId) {
            const openTasks = directory.listCurrent(conversationId);
            if (openTasks.length === 1) {
              targetTaskId = openTasks[0]!.id;
            } else if (openTasks.length === 0) {
              const allTasks = directory.list(conversationId, 2, { order: 'recent' });
              if (allTasks.total === 1) targetTaskId = allTasks.items[0]!.id;
            }
          }
          if (!targetTaskId) {
            const candidates = directory.list(conversationId, 5, { order: 'recent' }).items.map(t => ({
              id: t.id, title: t.title, state: t.operationalState,
            }));
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  reason: 'ambiguous_target',
                  candidates,
                  guidance: 'Multiple tasks exist in this conversation. Pass the exact taskId or ask the user which task they mean.',
                }),
              }],
              details: {},
            };
          }
        }
        if (!directory.owns(targetTaskId, conversationId)) {
          throw new Error('Task does not belong to this personal conversation');
        }

        if (input.retry) {
          const allocation = new TaskAllocationRepository().get(targetTaskId);
          if (allocation?.status === 'blocked' && !new TaskRepository().require(targetTaskId).delegateAgentId) {
            const outcome = new TaskApplicationService().followUp({
              taskId: targetTaskId,
              conversationId,
              instruction: input.instruction?.trim() || 'Retry blocked allocation',
              idempotencyKey: input.idempotencyKey?.trim() || `personal-retry-alloc:${targetTaskId}:${toolCallId}`,
              sourceRefs: followUpRefs,
              requestedAgentId: input.requirements?.requestedAgentId?.trim() || undefined,
            });
            if (outcome.ok) deps.dispatchTaskRuns?.();
            return {
              content: [{
                type: 'text',
                text: JSON.stringify(outcome.ok ? { ok: true, taskId: targetTaskId, allocation: outcome.model.allocation } : { ok: false, reason: 'reason' in outcome ? outcome.reason : 'invalid_transition' }),
              }],
              details: {},
            };
          }
          if (!deps.retryTask) throw new Error('Task recovery is unavailable');
          const activeId = getSessionInputState(conversationId).activeInputId;
          const active = activeId ? getSessionInputById(conversationId, activeId) : undefined;
          if (!active || active.kind !== 'message' || (active.origin.type === 'system' && active.origin.source !== 'cli')) {
            throw new Error('Retry requires a user message in the active Personal conversation');
          }
          const result = await deps.retryTask({
            taskId: targetTaskId,
            conversationId,
            idempotencyKey: active.id,
          });
          return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
        }

        if (input.taskId?.trim() && (input.taskReference !== undefined || directory.list(conversationId, 1, { excludeClosed: true }).total > 1)) {
          validateExplicitTaskReference(conversationId, targetTaskId, input.taskReference);
        }

        const rawInstruction = input.instruction?.trim();
        if (!rawInstruction && !followUpRefs?.length) {
          if (!input.notificationPreference) throw new Error('instruction is required');
          setTaskNotificationPreference(targetTaskId, conversationId, input.notificationPreference);
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: true,
                taskId: targetTaskId,
                notificationPreference: input.notificationPreference,
              }),
            }],
            details: {},
          };
        }

        if (input.notificationPreference) {
          setTaskNotificationPreference(targetTaskId, conversationId, input.notificationPreference);
        }
        const activeInputId = getSessionInputState(conversationId).activeInputId ?? toolCallId;
        const requestedAgentId = input.requirements?.requestedAgentId?.trim() || undefined;
        const followUpKey = input.idempotencyKey?.trim()
          || `personal-follow-up:${conversationId}:${selectionRequestHash({ activeInputId, taskId: targetTaskId, instruction: rawInstruction, sourceRefs: followUpRefs, requestedAgentId })}`;
        const outcome = new TaskApplicationService().followUp({
          taskId: targetTaskId,
          conversationId,
          instruction: rawInstruction,
          idempotencyKey: followUpKey,
          sourceRefs: followUpRefs,
          requestedAgentId,
        });
        if (outcome.ok) deps.dispatchTaskRuns?.();
        const responsePayload = outcome.ok
          ? {
              ok: true,
              taskId: targetTaskId,
              action: outcome.action,
              ...(outcome.runId ? { runId: outcome.runId } : {}),
              operationalState: outcome.model.operationalState,
              allocation: outcome.model.allocation,
            }
          : { ok: false, taskId: targetTaskId, reason: 'reason' in outcome ? outcome.reason : 'invalid_transition' };
        return { content: [{ type: 'text', text: JSON.stringify(responsePayload) }], details: {} };
      }

      if (input.query !== undefined && input.command !== 'list') throw new Error('query is supported only by list');

      if (input.command === 'list') {
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 10;
        const query = input.query?.trim();
        const tasks = new TaskOriginRepository().list(conversationId, limit, { offset, query });
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, items: tasks.items, total: tasks.total, offset }) }], details: {} };
      }

      if (input.command === 'submit') {
        const parsedRefs = parseTaskHandoffReferences(input.sourceRefs);
        if (!parsedRefs) throw new Error('Invalid Task sourceRefs');
        const sourceRefs = input.sourceRefs && parsedRefs.map(ref => pinTaskHandoffReference(conversationId, ref));
        const objective = input.objective?.trim();
        if (!objective) throw new Error('objective is required');
        const inputId = getSessionInputState(conversationId).activeInputId;
        const activeInput = inputId ? getSessionInputById(conversationId, inputId) : undefined;
        const original = input.useOriginalRequest
          ? activeInput?.kind === 'message'
            && activeInput.content.trim()
            && !(activeInput.origin.type === 'system' && activeInput.origin.source !== 'cli')
            ? activeInput.content.trim()
            : undefined
          : undefined;
        if (input.useOriginalRequest && !original) {
          throw new Error('The active original user request is unavailable; pass a complete description instead');
        }
        const description = original
          ? [original, input.description?.trim()].filter(Boolean).join('\n\n')
          : input.description?.trim();
        if (!description) throw new Error('Provide description or useOriginalRequest=true for a self-contained current request');
        const requirements = normalizeSpecialistRequirements({
          ...input.requirements,
          requestedAgentId: input.requirements?.requestedAgentId?.trim() || undefined,
          version: 1,
          summary: input.requirements?.summary ?? objective.slice(0, 300),
          requiredSkills: input.requiredSkills,
        });

        const visibility = resolvePersonalSubmitVisibility({
          ephemeral: input.ephemeral,
          dueAt: input.dueAt,
          workspaceOutputs: input.workspaceOutputs,
          expectedOutputs: input.expectedOutputs,
          acceptancePolicy: input.acceptancePolicy,
          requiredSkills: input.requiredSkills,
          requestedAgentId: requirements.requestedAgentId,
        });

        const brief = buildDelegateTaskBrief({ title: input.title, objective, description });
        const submissionKey = input.idempotencyKey?.trim() || selectionRequestHash({
          sourceInput: inputId ?? toolCallId, brief, requirements, sourceRefs, conversationExcerpts: input.conversationExcerpts,
          expectedOutputs: input.expectedOutputs, acceptancePolicy: input.acceptancePolicy,
          notificationPreference: input.notificationPreference, dueAt: input.dueAt, constraints: input.constraints, workspaceOutputs: input.workspaceOutputs,
        });
        const args: Record<string, unknown> = {
          ...brief,
          body: [brief.body, requirements.requiredSkills?.length
            ? `## Required Skills\n\n${requirements.requiredSkills.map(name => `- ${name}`).join('\n')}\n\nRead and follow these Skills before performing the task. Report any availability failure; do not claim a Skill was used without actually following it.`
            : undefined].filter(Boolean).join('\n\n'),
          createMode: 'allocate',
          requirements,
          dueAt: input.dueAt,
          notificationPreference: input.notificationPreference,
          visibility,
          sourceRefs,
          conversationExcerpts: input.conversationExcerpts,
          includeConversationContext: false,
          expectedOutputs: input.expectedOutputs,
          acceptancePolicy: input.acceptancePolicy,
          constraints: input.constraints,
          workspaceOutputs: input.workspaceOutputs,
          idempotencyKey: `personal-submit:${conversationId}:${selectionRequestHash(submissionKey)}`,
        };

        const result = await productTool.execute(toolCallId, { mode: 'task', command: 'create', args }, signal, undefined as never);
        const payload = result.details.result as Record<string, unknown> | undefined;
        if (payload?.ok === true) {
          const task = payload.task as Record<string, unknown>;
          const hostPower = buildHostPowerGuidance(deps.getSelfConfigService?.()?.getDesktopPowerSnapshot());
          const confirmation = {
            ok: true,
            task: { id: task.id, title: task.title, phase: task.phase, version: task.version },
            ...(visibility === 'ephemeral' ? { visibility } : {}),
            operationalState: payload.operationalState,
            allocation: payload.allocation,
            runId: payload.runId,
            ...(hostPower ? { hostPower } : {}),
            notificationPreference: input.notificationPreference,
            coordination: visibility === 'ephemeral'
              ? 'Quiet ephemeral background run accepted (no task card shown unless it needs input, produces files, or runs long). Acknowledge briefly and finish.'
              : 'Use follow_up on this taskId to steer while running, unblock worker questions, or continue work in the warm worker session after completion. Confirm submission briefly and finish.',
          };
          const delivery = visibility === 'ephemeral' ? undefined : result.details.delivery;
          return { content: [{ type: 'text', text: appendProductDeliveryText(JSON.stringify(confirmation, null, 2), delivery) }], details: {} };
        }
        return { content: result.content, details: {} };
      }

      // Remaining commands: get | cancel
      const taskId = input.taskId?.trim();
      if (!taskId) throw new Error('taskId is required');
      if (!new TaskOriginRepository().owns(taskId, conversationId)) {
        throw new Error('Task does not belong to this personal conversation');
      }

      if (input.command === 'cancel') {
        const result = await cancelAssistantTask(taskId, conversationId, input.idempotencyKey ?? toolCallId);
        deps.dispatchTaskRuns?.();
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
      }

      if (input.section === 'status') {
        const summary = taskConversationSummary(taskId, conversationId);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: Boolean(summary), summary }) }], details: {} };
      }
      if (input.section === 'revision') {
        const model = new TaskReadModelProjector().get(taskId)!;
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              taskId,
              phase: model.task.phase,
              expectedVersion: model.task.version,
              revisionBaseline: model.revisionBaseline,
              allowedCommands: model.allowedCommands,
              allocation: model.allocation,
              coordination: 'Use follow_up(taskId, instruction) to steer running work or continue completed work in its warm worker session.',
            }),
          }],
          details: {},
        };
      }

      const result = await productTool.execute(toolCallId, { mode: 'task', command: 'get', args: { taskId } }, signal, undefined as never);
      const payload = result.details.result as Record<string, unknown> | undefined;
      if (payload) {
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 10;
        const read: Record<string, unknown> = input.section ? { ok: payload.ok, [input.section]: payload[input.section] } : { ...payload };
        read.revisionBaseline = new TaskReadModelProjector().get(taskId)?.revisionBaseline;
        read.fileDelivery = new TaskResultDeliveryRepository().fileDeliveryState(taskId, conversationId);
        const pagination: Record<string, unknown> = {};
        for (const key of ['waits', 'runs', 'receipts', 'context', 'sessions', 'authorityGrants', 'dependencies', 'dependents', 'criterionReviews']) {
          const value = read[key];
          if (!Array.isArray(value)) continue;
          read[key] = value.slice(offset, offset + limit);
          pagination[key] = { total: value.length, offset, ...(offset + limit < value.length ? { nextOffset: offset + limit } : {}) };
        }
        if (!input.section) {
          const board = new TaskCollaborationRepository();
          read.collaboration = board.recent(taskId, undefined, 10).map(entry => ({
            ...entry,
            body: entry.body.slice(0, 600),
            bodyLength: entry.body.length,
            ...(entry.body.length > 600 ? { excerpt: true, readEntryId: entry.id } : {}),
          }));
          read.allocation = new TaskAllocationRepository().summary(taskId);
          read.guidance = 'Use follow_up to steer or answer questions; get(section, offset) pages state details.';
        }
        return { content: [{ type: 'text', text: JSON.stringify({ revisionBaseline: read.revisionBaseline, ...read, pagination }) }], details: {} };
      }
      return { content: result.content, details: {} };
    },
  } as AgentTool<typeof DelegateTaskSchema, Record<string, never>>;
}
