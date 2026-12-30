import { appendProductDeliveryText } from '@xopcai/gateway-contract';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';

import { selectionRequestHash } from '../../tasks/task-agent-resolution.js';
import { getSessionInputById, getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
export { getAvailableAssistantTools, assistantModelAvailability } from '../../assistant/specialist-capabilities.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { parseTaskHandoffReferences, pinTaskHandoffReference } from '../../tasks/task-handoff.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { cancelAssistantTask } from '../../assistant/task-cancel.js';
import { taskConversationSummary } from '../../tasks/task-conversation-summary.js';
import {
  isTaskNotificationPreference,
  setTaskNotificationPreference,
  TASK_NOTIFICATION_PREFERENCES,
} from '../../tasks/task-notification-preference.js';
import { resolvePersonalSubmitVisibility } from '../../tasks/task-visibility.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { getTaskLiveActivityWithTelemetry } from '../../tasks/task-live-activity.js';
import { TaskOriginRepository } from '../../tasks/task-origin-repository.js';
import { TaskResultDeliveryRepository } from '../../tasks/task-result-delivery-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { readTaskWorkerHistory } from '../../tasks/task-worker-history.js';
import {
  formatParkedPromptResumeMessage,
  readExternalPromptCondition,
  settleDelegatedExternalTaskWait,
} from '../external/delegated-hitl.js';
import { readTaskResult, retryTaskResultDelivery, type TaskResultInput } from '../../tasks/result-reader/result-reader.js';
import { buildHostPowerGuidance } from '../../gateway/desktop-power-state.js';
import { LOCAL_READ_MAX_CHARS } from './local-read-budget.js';
import { createXopcUseTool, type XopcUseToolDeps } from './xopc-use-tool.js';
import type { ToolAvailabilityCheck } from './xopc-use-shared.js';

export const DELEGATE_TASK_COMMANDS = [
  'submit',
  'follow_up',
  'get',
  'list',
  'cancel',
  'read_result',
] as const;

const RESULT_ACTIONS = ['list', 'get', 'read', 'search', 'retry_delivery'] as const;
const TASK_VIEWS = ['summary', 'activity', 'history'] as const;
const SOURCE_REF_KINDS = ['result', 'note', 'task', 'file'] as const;

const DelegateTaskSchema = Type.Object({
  command: Type.String({ enum: [...DELEGATE_TASK_COMMANDS] }),
  goal: Type.Optional(Type.String({ minLength: 1, description: 'Clear goal for the durable background task.' })),
  title: Type.Optional(Type.String()),
  context: Type.Optional(Type.String({ minLength: 1, description: 'Optional background context, constraints, or user preferences.' })),
  files: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 20, description: 'Optional workspace-relative output file paths expected to be produced.' })),
  agentId: Type.Optional(Type.String({ minLength: 1, description: 'Optional specific agent or external coding agent ID (defaults to primary agent).' })),
  projectId: Type.Optional(Type.String({ minLength: 1, description: 'Optional project ID to associate with this task.' })),
  taskId: Type.Optional(Type.String()),
  instruction: Type.Optional(Type.String({ description: 'Follow-up instruction, answer, or course correction.' })),
  retry: Type.Optional(Type.Boolean({ description: 'Resume or retry a failed/interrupted task from its checkpoint.' })),
  view: Type.Optional(Type.Unsafe<(typeof TASK_VIEWS)[number]>(Type.String({ enum: [...TASK_VIEWS] }))),
  notificationPreference: Type.Optional(Type.Unsafe<(typeof TASK_NOTIFICATION_PREFERENCES)[number]>(Type.String({ enum: [...TASK_NOTIFICATION_PREFERENCES] }))),
  dueAt: Type.Optional(Type.Integer({ minimum: 0 })),
  ephemeral: Type.Optional(Type.Boolean()),
  sourceRefs: Type.Optional(Type.Array(Type.Object({
    kind: Type.Unsafe<(typeof SOURCE_REF_KINDS)[number]>(Type.String({ enum: [...SOURCE_REF_KINDS] })),
    sourceId: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    resultId: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    expectedVersion: Type.Optional(Type.String({ maxLength: 500 })),
  }, { additionalProperties: false }), { maxItems: 5 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 4000 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  resultAction: Type.Optional(Type.Unsafe<(typeof RESULT_ACTIONS)[number]>(Type.String({ enum: [...RESULT_ACTIONS] }))),
  resultId: Type.Optional(Type.String({ minLength: 1 })),
  sourceId: Type.Optional(Type.String({ description: '"body" or artifact sourceId.' })),
  revision: Type.Optional(Type.String()),
  sectionId: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String({ maxLength: 1024 })),
  idempotencyKey: Type.Optional(Type.String()),
}, {
  additionalProperties: false,
  anyOf: [
    { properties: { command: { enum: ['list', 'read_result'] } } },
    { properties: { command: { enum: ['get', 'cancel'] } }, required: ['taskId'] },
    { properties: { command: { const: 'submit' } }, required: ['goal'] },
    {
      properties: { command: { const: 'follow_up' } },
      anyOf: [
        { required: ['instruction'] },
        { required: ['notificationPreference'] },
        { required: ['sourceRefs'] },
        { properties: { retry: { const: true } }, required: ['retry'] },
      ],
    },
  ],
});

export interface DelegateTaskToolDeps extends XopcUseToolDeps {
  getAgentToolAvailability?: (agentId: string, tool: string) => ToolAvailabilityCheck;
  getAgentSkillAvailability?: (agentId: string) => {
    skills: Array<{ name: string; availableForCurrentAgent: boolean; unavailableReason?: string | null }>;
  };
}

const MAX_PERSONAL_TASK_TITLE = 60;

export function buildDelegateTaskBrief(input: { title?: string; goal: string; context?: string }): {
  title: string; objective: string; body?: string;
} {
  const fullGoal = input.goal.trim();
  const titleSource = (input.title?.trim() || fullGoal).replace(/\s+/g, ' ');
  const firstClause = titleSource.split(/[。！？\n]|(?<=[.!?])\s/)[0]?.trim() || titleSource;
  const title = firstClause.length > MAX_PERSONAL_TASK_TITLE
    ? `${firstClause.slice(0, MAX_PERSONAL_TASK_TITLE - 1).trimEnd()}…`
    : firstClause;
  const objective = fullGoal.length > 160 ? title : fullGoal;
  const context = input.context?.trim();
  const body = fullGoal !== objective
    ? [fullGoal, context].filter(Boolean).join('\n\n')
    : context;
  return { title, objective, body: body || undefined };
}

/** Durable background Task primitive for long-running, user-visible, resumable work. */
export function createDelegateTaskTool(deps: DelegateTaskToolDeps): AgentTool<typeof DelegateTaskSchema, Record<string, never>> {
  const productTool = createXopcUseTool({
    ...deps,
    // Do not reuse a shared dispatcher without the selected-result task policy override.
    getDispatcher: undefined,
    createTask: (input, actor) => deps.createTask
      ? deps.createTask(input, actor, { resultPolicy: 'selected', workerCapabilities: deps })
      : new TaskApplicationService().create(input, actor, { resultPolicy: 'selected', workerCapabilities: deps }),
  });

  return {
    name: 'delegate_task',
    label: 'Background Task',
    description: 'Manage durable background tasks (isolated session, user-visible, resumable): submit(goal, optional context/files/agentId/projectId), follow_up(taskId, instruction|retry), get(taskId), list, cancel(taskId), read_result.',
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
          signal,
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
          if (activeInput?.kind === 'message') {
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
              id: t.id, title: t.title, status: t.status,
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
        const requestedAgentId = input.agentId?.trim() || undefined;
        let effectiveInstruction = rawInstruction;
        if (rawInstruction) {
          const runsRepo = new TaskRunRepository();
          const parkedQuestionWait = runsRepo.listActiveWaits(targetTaskId).find((wait) => {
            const cond = readExternalPromptCondition(wait);
            return cond?.mode === 'parked' && cond.externalKind === 'question';
          });
          if (parkedQuestionWait) {
            const cond = readExternalPromptCondition(parkedQuestionWait)!;
            settleDelegatedExternalTaskWait({
              promptId: cond.promptId,
              status: 'resolved',
              resolution: { kind: 'superseded_by_follow_up', instruction: rawInstruction },
              resolvedBy: { kind: 'user', id: ownAgentId },
            });
            effectiveInstruction = formatParkedPromptResumeMessage({
              wait: parkedQuestionWait,
              supersededInstruction: rawInstruction,
            });
          }
        }
        const followUpKey = input.idempotencyKey?.trim()
          || `personal-follow-up:${conversationId}:${selectionRequestHash({ activeInputId, taskId: targetTaskId, instruction: rawInstruction, sourceRefs: followUpRefs, requestedAgentId })}`;
        const outcome = new TaskApplicationService().followUp({
          taskId: targetTaskId,
          conversationId,
          instruction: effectiveInstruction,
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
              status: outcome.model.status,
              presentation: outcome.model.presentation,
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
        const goal = input.goal?.trim();
        if (!goal) throw new Error('goal is required');
        const inputId = getSessionInputState(conversationId).activeInputId;
        const requestedAgentId = input.agentId?.trim() || undefined;

        const visibility = resolvePersonalSubmitVisibility({
          ephemeral: input.ephemeral,
          dueAt: input.dueAt,
          workspaceOutputs: input.files,
          requestedAgentId,
        });

        const brief = buildDelegateTaskBrief({ title: input.title, goal, context: input.context });
        const submissionKey = input.idempotencyKey?.trim() || selectionRequestHash({
          sourceInput: inputId ?? toolCallId,
          brief,
          requestedAgentId,
          projectId: input.projectId,
          sourceRefs,
          files: input.files,
          notificationPreference: input.notificationPreference,
          dueAt: input.dueAt,
        });
        const args: Record<string, unknown> = {
          ...brief,
          createMode: 'start',
          ...(requestedAgentId ? { agentId: requestedAgentId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          dueAt: input.dueAt,
          notificationPreference: input.notificationPreference,
          visibility,
          sourceRefs,
          includeConversationContext: false,
          workspaceOutputs: input.files,
          idempotencyKey: `personal-submit:${conversationId}:${selectionRequestHash(submissionKey)}`,
        };

        const result = await productTool.execute(toolCallId, { mode: 'task', command: 'create', args }, signal, undefined as never);
        const payload = result.details.result as Record<string, unknown> | undefined;
        if (payload?.ok === true) {
          const task = payload.task as Record<string, unknown>;
          const hostPower = buildHostPowerGuidance(deps.getSelfConfigService?.()?.getDesktopPowerSnapshot());
          const confirmation = {
            ok: true,
            task: { id: task.id, title: task.title, status: task.status, version: task.version },
            ...(visibility === 'ephemeral' ? { visibility } : {}),
            status: payload.status,
            presentation: payload.presentation,
            runId: payload.runId,
            ...(hostPower ? { hostPower } : {}),
            notificationPreference: input.notificationPreference,
            coordination: visibility === 'ephemeral'
              ? 'Quiet ephemeral background run accepted. Acknowledge briefly and finish.'
              : 'Use follow_up(taskId, instruction) to steer while running, answer questions, or continue work after completion. Confirm submission briefly and finish.',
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

      if (input.view === 'summary') {
        const summary = taskConversationSummary(taskId, conversationId);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: Boolean(summary), summary }) }], details: {} };
      }
      if (input.view === 'activity') {
        const latestRun = new TaskRunRepository().getLatestRoot(taskId);
        const activity = getTaskLiveActivityWithTelemetry(taskId, Date.now(), latestRun?.startedAt);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              taskId,
              runStatus: latestRun?.status,
              activity: activity ?? null,
            }),
          }],
          details: {},
        };
      }
      if (input.view === 'history') {
        const page = readTaskWorkerHistory(taskId, { cursor: input.cursor, limit: input.limit });
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...page }) }], details: {} };
      }

      const result = await productTool.execute(toolCallId, { mode: 'task', command: 'get', args: { taskId } }, signal, undefined as never);
      const payload = result.details.result as Record<string, unknown> | undefined;
      if (payload) {
        const read: Record<string, unknown> = {
          ...payload,
          fileDelivery: new TaskResultDeliveryRepository().fileDeliveryState(taskId, conversationId),
          collaboration: new TaskCollaborationRepository().recent(taskId, undefined, 10).map(entry => ({
            ...entry,
            body: entry.body.slice(0, 600),
            bodyLength: entry.body.length,
            ...(entry.body.length > 600 ? { excerpt: true, readEntryId: entry.id } : {}),
          })),
        };
        return { content: [{ type: 'text', text: JSON.stringify(read) }], details: {} };
      }
      return { content: result.content, details: {} };
    },
  } as AgentTool<typeof DelegateTaskSchema, Record<string, never>>;
}
