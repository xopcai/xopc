import { randomUUID } from 'node:crypto';

import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import {
  TaskCommandSchema,
  TaskContextInputSchema,
  TaskRunCancelInputSchema,
  TaskRunCancelOutputSchema,
  TaskRunFeedbackInputSchema,
  TaskRunFeedbackOutputSchema,
  TaskWorkspaceDestinationSchema,
  type TaskCommand,
  type TaskPriority,
} from '@xopcai/gateway-contract';

import { normalizeSpecialistRequirements } from '../../agent-matching/schema.js';
import type { CapabilityContext, CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { isPersonalConversation } from '../../personal-agent/repository.js';
import { resolveProjectAgentId } from '../../projects/index.js';
import { getDefaultAgentId } from '../../routing/resolve-route.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { TaskDeleteOutputSchema } from '../../tasks/capabilities/management.js';
import { TaskMutationOutputSchema } from '../../tasks/capabilities/write.js';
import {
  defineTaskContract,
  mcpDelegatedRunPrincipal,
  TaskRepository,
  TaskRunRepository,
} from '../../tasks/index.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskCollaborationRepository, type TaskCollaborationKind } from '../../tasks/task-collaboration-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskDeletionService } from '../../tasks/task-deletion-service.js';
import { parseTaskConversationExcerpts, parseTaskHandoffReferences } from '../../tasks/task-handoff.js';
import { hasUnlocalizedTaskText, resolveTaskLocale } from '../../tasks/task-language.js';
import { isTaskNotificationPreference, taskNotificationContext } from '../../tasks/task-notification-preference.js';
import { isTaskVisibility, taskVisibilityContext } from '../../tasks/task-visibility.js';
import { TaskOriginRepository } from '../../tasks/task-origin-repository.js';
import { TaskReadModelProjector } from '../../tasks/task-read-model-projector.js';
import { resolveResponseLanguageForSession } from '../prompt/response-language.js';

import { deliveryForXopcResult } from './xopc-use-delivery.js';
import {
  currentProjectId,
  enumValue,
  finiteNumber,
  okText,
  record,
  stringArray,
  taskTextList,
  trimString,
  type XopcUseDetails,
  type XopcUseToolDeps,
} from './xopc-use-shared.js';

const TASK_PRIORITIES = new Set<TaskPriority>(['low', 'normal', 'high', 'critical']);
const TASK_COMMANDS = new Set<TaskCommand['type']>([
  'retry_allocation', 'mark_ready', 'start', 'request_review', 'close', 'reopen',
  'add_wait', 'resolve_wait', 'revise_contract',
]);
const TASK_CREATE_MODES = new Set(['capture', 'start', 'allocate'] as const);

export async function handleDirectTaskRead(
  details: XopcUseDetails,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  capabilities: CapabilityDispatcher,
  signal?: AbortSignal,
): Promise<AgentToolResult<XopcUseDetails> | null> {
  const { mode, command, dryRun } = details;
  if (mode === 'task' && command === 'metrics') {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    return okText({ ...details, result: await capabilities.call('xopc.tasks.metrics', {}, caller) });
  }

  if ((mode === 'task' || mode === 'task_run') && (command === 'get' || command === 'list')) {
    const id = mode === 'task_run' ? (args.runId ?? args.id) : (args.taskId ?? args.id);
    const projectId = mode === 'task_run' ? undefined : currentProjectId(args, deps);
    const capabilityId = `xopc.${mode === 'task_run' ? 'task_runs' : 'tasks'}.${command}`;
    const context: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.read', 'tasks.read'],
      allowedCapabilities: ['xopc.tasks.get', 'xopc.tasks.list', 'xopc.task_runs.get', 'xopc.task_runs.list'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const input = command === 'get' ? { id } : {
      ...Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'conversationId')),
      ...(projectId ? { projectId } : {}),
      limit: args.limit ?? 20,
    };
    const result = (await capabilities.call(capabilityId, input, context)) as Record<string, unknown>;
    const projected = mode === 'task' && command === 'list'
      ? { ...result, items: (result.items as Array<{ task: unknown }>).map(item => item.task) }
      : mode === 'task' && command === 'get'
        ? {
            ...result,
            model: {
              task: result.task,
              operationalState: result.operationalState,
              attention: result.attention,
              allowedCommands: result.allowedCommands,
            },
          }
        : result;
    return okText({
      ...details,
      result: { ok: true, ...projected, ...(command === 'list' && projectId ? { projectId } : {}) },
      delivery: deliveryForXopcResult(mode, command, projected, dryRun),
    });
  }

  return null;
}

export async function handleTask(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
  capabilities: CapabilityDispatcher,
): Promise<unknown> {
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();
  const deletion = new TaskDeletionService(tasks, runs);
  if (command === 'delegated_tasks') {
    const conversationId = deps.getCurrentConversationId?.();
    if (!conversationId) return { ok: false, error: 'Current conversation is required' };
    return { ok: true, ...new TaskOriginRepository().list(conversationId, finiteNumber(args.limit) ?? 20, { offset: finiteNumber(args.offset) ?? 0 }) };
  }
  if (command === 'collaboration' || command === 'collaboration_post') {
    const taskId = trimString(args.taskId) ?? trimString(args.id);
    const conversationId = deps.getCurrentConversationId?.();
    if (!taskId || !conversationId) return { ok: false, error: 'Task and current conversation are required' };
    const main = new TaskOriginRepository().owns(taskId, conversationId);
    const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
    const worker = active?.taskId === taskId && active.agentId === deps.getCurrentAgentId?.();
    if (!main && !worker) return { ok: false, error: 'Current Agent conversation is not attached to this Task' };
    const collaboration = new TaskCollaborationRepository();
    if (command === 'collaboration') {
      return { ok: true, entries: collaboration.list(taskId, finiteNumber(args.afterSequence) ?? 0, finiteNumber(args.limit) ?? 50) };
    }
    const kind = trimString(args.kind) as TaskCollaborationKind | undefined;
    const body = trimString(args.body);
    if (!kind || !body || !['progress', 'question', 'answer', 'instruction', 'ack'].includes(kind)) {
      return { ok: false, error: 'kind and body are required' };
    }
    if ((worker && !['progress', 'question', 'ack'].includes(kind))
      || (main && !['question', 'answer', 'instruction'].includes(kind))) {
      return { ok: false, error: 'Message kind is not allowed for this Agent role' };
    }
    if (main && tasks.get(taskId)?.phase === 'closed') return { ok: false, error: 'Task is closed' };
    if (worker && kind === 'question') {
      const workerRun = active?.runId ? runs.get(active.runId) : runs.getActiveRoot(taskId);
      if (mcpDelegatedRunPrincipal(workerRun)) {
        return { ok: false, error: 'Use clarify to ask the MCP requester and pause this run.' };
      }
      if (!['running', 'verifying'].includes(runs.getActiveRoot(taskId)?.status ?? '')) {
        return { ok: false, error: 'An active TaskRun is required before asking the owner' };
      }
    }
    const causationId = trimString(args.causationId);
    if ((kind === 'ack' || kind === 'answer') && !causationId) {
      return { ok: false, error: 'causationId is required' };
    }
    if (causationId && (kind === 'ack' || kind === 'answer')) {
      const cited = collaboration.get(causationId);
      if (cited?.taskId !== taskId || (kind === 'answer' && cited?.kind !== 'question')
        || (kind === 'ack' && (!active || !collaboration.canConfirm(causationId, conversationId, active.assignmentEpoch)))) {
        return { ok: false, error: 'causationId must reference a relevant Task message' };
      }
    }
    if (dryRun) return { ok: true, dryRun: true, action: 'collaboration_post', taskId, kind, body };
    const entry = runSqliteWriteTransaction(() => {
      const posted = collaboration.append({
        taskId,
        authorKind: worker ? 'worker_agent' : 'main_agent',
        authorId: deps.getCurrentAgentId?.() ?? 'main',
        kind,
        body,
        ...(active?.runId ? { taskRunId: active.runId } : {}),
        ...(causationId ? { causationId } : {}),
        idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
        deliverToWorker: main && ['question', 'answer', 'instruction'].includes(kind),
      });
      if (kind === 'ack' && causationId) collaboration.markConfirmed(causationId);
      if (worker && kind === 'question') {
        const task = tasks.require(taskId);
        const result = new TaskApplicationService().execute({
          taskId,
          expectedVersion: task.version,
          idempotencyKey: `collaboration-wait:${posted.id}`,
          command: {
            type: 'add_wait',
            wait: { kind: 'external_event', reason: body, condition: { collaborationEntryId: posted.id } },
          },
          actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
        });
        if (!result.ok) throw new Error('Could not pause TaskRun for collaboration question');
      }
      return posted;
    });
    deps.dispatchTaskRuns?.();
    return { ok: true, entry, ...(worker && kind === 'question' ? { guidance: 'Pause this execution turn until the answer arrives.' } : {}) };
  }

  const invokeRelation = (operation: string, input: unknown) => {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    return capabilities.call(operation, input, caller, {
      ...capabilities.describe(operation, caller),
      idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
    });
  };

  if (command === 'delete') {
    const id = trimString(args.taskId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'taskId is required' };
    const result = dryRun
      ? deletion.inspect(id)
      : TaskDeleteOutputSchema.parse(await invokeRelation('xopc.tasks.delete', { taskId: id, expectedVersion: args.expectedVersion }));
    if (result.ok === true) {
      return dryRun
        ? { ok: true, dryRun: true, action: 'delete_task', taskId: id, task: result.task }
        : { ok: true, removed: true, taskId: id };
    }
    return result.reason === 'active_run'
      ? { ok: false, error: 'Cancel the active TaskRun before deleting the Task', runId: result.run.id }
      : { ok: false, error: `Task not found: ${id}` };
  }

  if (command === 'create') {
    const objective = trimString(args.objective) ?? trimString(args.title);
    if (!objective) return { ok: false, error: 'objective is required' };
    const createMode = args.createMode === undefined
      ? 'capture'
      : enumValue(args.createMode, TASK_CREATE_MODES);
    if (!createMode) return { ok: false, error: 'Invalid createMode' };
    if (createMode !== 'capture' && !deps.dispatchTaskRuns) {
      return { ok: false, error: 'Task execution service is unavailable' };
    }
    const projectId = currentProjectId(args, deps);
    if (projectId) {
      const projects = deps.getProjectService?.();
      if (!projects) return { ok: false, error: 'Project service is unavailable' };
      if (!projects.get(projectId)) return { ok: false, error: `Project not found: ${projectId}` };
    }
    const priority = args.priority === undefined ? undefined : enumValue(args.priority, TASK_PRIORITIES);
    if (args.priority !== undefined && !priority) return { ok: false, error: 'Invalid task priority' };
    const dueAt = args.dueAt === undefined ? undefined : finiteNumber(args.dueAt);
    if (args.dueAt !== undefined && (dueAt === undefined || dueAt < 0)) {
      return { ok: false, error: 'Invalid dueAt' };
    }
    const locale = args.locale === undefined ? undefined : enumValue(args.locale, new Set(['en', 'zh'] as const));
    if (args.locale !== undefined && !locale) return { ok: false, error: 'Invalid locale' };
    const dependsOnTaskIds = args.dependsOnTaskIds === undefined ? [] : stringArray(args.dependsOnTaskIds);
    if (!dependsOnTaskIds) return { ok: false, error: 'Invalid dependsOnTaskIds' };
    const responseLanguage = resolveResponseLanguageForSession(deps.getConfig?.(), deps.getCurrentConversationId?.());
    const taskLocale = locale ?? (responseLanguage === 'auto'
      ? resolveTaskLocale({ title: objective }) : responseLanguage === 'zh-CN' ? 'zh' : 'en');
    const baseContract = defineTaskContract(objective, taskLocale);
    const contractFields = [
      'expectedOutputs',
      'workspaceOutputs',
      'acceptanceCriteria',
      'constraints',
      'approvalRequired',
      'assumptions',
      'risks',
    ] as const;
    const contract: typeof baseContract & { workspaceOutputs?: string[] } = { ...baseContract };
    for (const field of contractFields) {
      if (args[field] === undefined) continue;
      const value = taskTextList(args[field]);
      if (!value) return { ok: false, error: `Invalid ${field}: pass a flat list of strings or omit this optional field` };
      if (hasUnlocalizedTaskText(value, taskLocale)) {
        return {
          ok: false,
          error: `Write ${field} in Simplified Chinese to match the task language. Preserve all requirements, paths, URLs and proper nouns; translate only explanatory prose.`,
        };
      }
      contract[field] = value;
    }
    const acceptancePolicy = args.acceptancePolicy ?? 'verified_auto';
    if (!['verified_auto', 'verified_then_review', 'manual'].includes(String(acceptancePolicy))) {
      return { ok: false, error: 'Invalid acceptancePolicy' };
    }
    const originConversationId = deps.getCurrentConversationId?.();
    const workspaceAgentId = originConversationId ? deps.getCurrentAgentId?.() : undefined;
    const workspaceId = projectId ? `project:${projectId}` : workspaceAgentId ? `agent:${workspaceAgentId}` : '';
    const workspaceOutputs = args.workspaceOutputs === undefined ? [] : args.workspaceOutputs;
    if (!Array.isArray(workspaceOutputs) || workspaceOutputs.length > 20) return { ok: false, error: 'Invalid workspaceOutputs' };
    const outputDestinations = workspaceOutputs.map(relativePath =>
      TaskWorkspaceDestinationSchema.safeParse({ kind: 'workspace_file', workspaceId, relativePath }),
    );
    if (outputDestinations.some(target => !target.success)) return { ok: false, error: 'Use explicit paths relative to the task workspace' };
    const conversationId = trimString(args.conversationId) ?? originConversationId;
    const config = deps.getConfig?.();
    const projectService = deps.getProjectService?.();
    const executor = record(args.executor);
    if (args.executor !== undefined && (!executor || executor.kind !== 'agent' || !trimString(executor.agentId))) {
      return { ok: false, error: 'executor must be {kind:"agent",agentId:"..."}' };
    }
    if ((args.agentId !== undefined && !trimString(args.agentId))
      || (args.delegateAgentId !== undefined && !trimString(args.delegateAgentId))) {
      return { ok: false, error: 'agentId and delegateAgentId must be non-empty strings' };
    }
    const requestedAgentIds = [args.agentId, args.delegateAgentId, executor?.agentId]
      .map(trimString).filter((value): value is string => Boolean(value));
    if (new Set(requestedAgentIds.map(value => value.toLowerCase())).size > 1) {
      return { ok: false, error: 'agentId, delegateAgentId and executor.agentId must match when supplied together' };
    }
    const explicitAgentId = requestedAgentIds[0];
    const agentId = config && projectService
      ? resolveProjectAgentId({ config, projects: projectService, explicitAgentId, projectId })
      : explicitAgentId ?? (config ? getDefaultAgentId() : deps.getCurrentAgentId?.() ?? 'main');
    const sourceRefs = parseTaskHandoffReferences(args.sourceRefs);
    if (!sourceRefs || sourceRefs.some(ref => !['result', 'note', 'task', 'file'].includes(ref.kind))) {
      return { ok: false, error: 'Invalid selected task sourceRefs' };
    }
    if (args.conversationExcerpts !== undefined && (createMode !== 'allocate' || !originConversationId || !isPersonalConversation(originConversationId))) {
      return { ok: false, error: 'Selected conversation excerpts require a Personal Task submission' };
    }
    const notificationPreference = args.notificationPreference;
    if (notificationPreference !== undefined && (!isTaskNotificationPreference(notificationPreference)
      || createMode !== 'allocate' || !originConversationId || !isPersonalConversation(originConversationId))) {
      return { ok: false, error: 'Notification preferences require a Personal Task submission' };
    }
    const visibility = args.visibility;
    if (visibility !== undefined && (!isTaskVisibility(visibility)
      || createMode !== 'allocate' || !originConversationId || !isPersonalConversation(originConversationId))) {
      return { ok: false, error: 'Task visibility requires a Personal Task submission' };
    }
    const conversationExcerpts = parseTaskConversationExcerpts(originConversationId, args.conversationExcerpts, config);
    if (!conversationExcerpts) return { ok: false, error: 'Use exact visible passages and entry IDs from this conversation for selected excerpts' };
    const input = {
      idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
      title: trimString(args.title) ?? objective,
      ...(trimString(args.body) ? { body: trimString(args.body) } : {}),
      priority: priority ?? ('normal' as const),
      ...(dueAt === undefined ? {} : { dueAt }),
      ...(projectId ? { projectId } : {}),
      ...(createMode !== 'allocate' ? { delegateAgentId: agentId } : {}),
      ...(originConversationId ? { originConversationId } : {}),
      locale: taskLocale,
      contract: {
        ...contract,
        acceptancePolicy: acceptancePolicy as 'verified_auto' | 'verified_then_review' | 'manual',
        outputDestinations: outputDestinations.flatMap(target => (target.success ? [target.data] : [])),
      },
      dependencies: dependsOnTaskIds,
      context: [
        ...(args.includeConversationContext === false ? [] : conversationId ? [{
          targetKind: 'session' as const,
          targetId: conversationId,
          role: 'input' as const,
          pinned: false,
          retrievalPolicy: {},
          metadata: {},
        }] : []),
        ...sourceRefs.map(ref => ({
          targetKind: 'source' as const,
          targetId: `${ref.kind}:${ref.sourceId}`,
          role: 'input' as const,
          pinned: true,
          retrievalPolicy: { currentAuthorizationRequired: true },
          metadata: { kind: 'task_reference_request', ref },
        })),
        ...(originConversationId && isTaskNotificationPreference(notificationPreference)
          ? [taskNotificationContext(originConversationId, notificationPreference)] : []),
        ...(originConversationId && visibility === 'ephemeral'
          ? [taskVisibilityContext('ephemeral')] : []),
        ...conversationExcerpts.map(excerpt => ({
          targetKind: 'source' as const,
          targetId: `conversation-excerpt:${excerpt.entryId}`,
          role: 'input' as const,
          pinned: true,
          retrievalPolicy: { currentAuthorizationRequired: true },
          metadata: { kind: 'task_conversation_excerpt', excerpt },
        })),
      ],
      authorityGrants: [],
      activation: createMode === 'allocate'
        ? { mode: 'allocate' as const, requirements: normalizeSpecialistRequirements(args.requirements) }
        : createMode === 'capture'
          ? { mode: 'capture' as const, phase: 'backlog' as const }
          : { mode: 'start' as const, executor: { kind: 'agent' as const, agentId } },
    };
    if (dryRun) {
      return { ok: true, dryRun: true, action: 'create_task', createMode, input, dependsOnTaskIds };
    }
    const capabilityContext: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.write'],
      conversationId: deps.getCurrentConversationId?.(),
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const { idempotencyKey, ...capabilityInput } = input;
    const created = TaskMutationOutputSchema.parse(await capabilities.call(
      'xopc.tasks.create',
      capabilityInput,
      capabilityContext,
      { ...capabilities.describe('xopc.tasks.create', capabilityContext), idempotencyKey },
    ));
    if (created.ok === false) {
      const { ok, ...createdRest } = created;
      return { ok, error: created.reason, ...createdRest };
    }
    const currentModel = createMode === 'allocate' ? new TaskReadModelProjector().get(created.model.task.id) ?? created.model : created.model;
    return {
      ok: true,
      task: currentModel.task,
      operationalState: currentModel.operationalState,
      createMode,
      allocation: currentModel.allocation,
      ...(created.runId ? { runId: created.runId } : {}),
    };
  }

  if (command === 'update_dependencies') {
    const id = trimString(args.taskId) ?? trimString(args.id);
    const expectedVersion = finiteNumber(args.expectedVersion);
    const dependsOnTaskIds = stringArray(args.dependsOnTaskIds);
    if (!id) return { ok: false, error: 'taskId is required' };
    if (expectedVersion === undefined || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return { ok: false, error: 'expectedVersion is required' };
    }
    if (!dependsOnTaskIds) return { ok: false, error: 'dependsOnTaskIds is required' };
    if (dryRun) {
      return { ok: true, dryRun: true, action: 'update_task_dependencies', taskId: id, expectedVersion, dependsOnTaskIds };
    }
    return invokeRelation('xopc.tasks.update_dependencies', { taskId: id, dependsOnTaskIds, expectedVersion });
  }

  if (command === 'add_context') {
    const id = trimString(args.taskId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'taskId is required' };
    if (!tasks.get(id)) return { ok: false, error: `Task not found: ${id}` };
    const parsed = TaskContextInputSchema.safeParse({
      targetKind: args.targetKind,
      targetId: args.targetId,
      role: args.role,
      title: args.title,
      pinned: args.pinned === true,
      retrievalPolicy: record(args.retrievalPolicy) ?? {},
      metadata: record(args.metadata) ?? {},
    });
    if (!parsed.success) return { ok: false, error: 'Invalid task context edge' };
    const input = {
      taskId: id,
      ...parsed.data,
      createdBy: { kind: 'agent' as const, id: deps.getCurrentAgentId?.() },
    };
    if (dryRun) return { ok: true, dryRun: true, action: 'add_task_context', input };
    return invokeRelation('xopc.tasks.add_context', { taskId: id, edge: parsed.data, expectedVersion: args.expectedVersion });
  }

  if (command === 'remove_context') {
    const id = trimString(args.taskId) ?? trimString(args.id);
    const edgeId = trimString(args.edgeId);
    if (!id) return { ok: false, error: 'taskId is required' };
    if (!edgeId) return { ok: false, error: 'edgeId is required' };
    if (dryRun) return { ok: true, dryRun: true, action: 'remove_task_context', taskId: id, edgeId };
    return invokeRelation('xopc.tasks.remove_context', { taskId: id, edgeId, expectedVersion: args.expectedVersion });
  }

  if (command === 'command') {
    const id = trimString(args.taskId) ?? trimString(args.id);
    const commandType = enumValue(args.type, TASK_COMMANDS);
    const expectedVersion = finiteNumber(args.expectedVersion);
    if (!id) return { ok: false, error: 'taskId is required' };
    if (!commandType) {
      return {
        ok: false,
        error: 'Invalid task command type. To start a Task, use mode task, command command, args {taskId, type:"start", expectedVersion, commandArgs:{executor:{kind:"agent",agentId:"main"}}}.',
      };
    }
    if (expectedVersion === undefined || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return { ok: false, error: 'expectedVersion is required' };
    }
    if (commandType === 'start' && !deps.dispatchTaskRuns) {
      return { ok: false, error: 'Task execution service is unavailable' };
    }
    const commandArgs = record(args.commandArgs) ?? {};
    const parsedCommand = TaskCommandSchema.safeParse({ type: commandType, ...commandArgs });
    if (!parsedCommand.success) return { ok: false, error: 'Invalid task command payload' };
    if (dryRun) {
      return { ok: true, dryRun: true, action: 'execute_task_command', taskId: id, command: parsedCommand.data, expectedVersion };
    }
    const capabilityContext: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const result = TaskMutationOutputSchema.parse(await capabilities.call(
      'xopc.tasks.command',
      { taskId: id, expectedVersion, command: parsedCommand.data },
      capabilityContext,
      { ...capabilities.describe('xopc.tasks.command', capabilityContext), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
    if (result.ok === false) {
      const { ok, ...resultRest } = result;
      return { ok, error: result.reason, command: parsedCommand.data, ...resultRest };
    }
    return {
      ok: true,
      task: result.model.task,
      operationalState: result.model.operationalState,
      command: parsedCommand.data,
      ...(result.runId ? { runId: result.runId } : {}),
    };
  }

  return { ok: false, error: `Unsupported task command: ${command}` };
}

export async function handleTaskRun(
  command: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  deps: XopcUseToolDeps,
  capabilities: CapabilityDispatcher,
): Promise<unknown> {
  if (command === 'feedback') {
    const input = TaskRunFeedbackInputSchema.parse({ id: args.runId ?? args.id, rating: args.rating, reason: args.reason });
    if (dryRun) return { ok: true, dryRun: true, action: 'task_run_feedback', input };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = 'xopc.task_runs.feedback';
    return TaskRunFeedbackOutputSchema.parse(await capabilities.call(
      operation,
      input,
      caller,
      { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
  }
  if (command === 'cancel') {
    const input = TaskRunCancelInputSchema.parse({ id: args.runId ?? args.id, expectedVersion: args.expectedVersion, reason: args.reason });
    if (dryRun) {
      const run = new TaskRunRepository().get(input.id);
      if (!run) return { ok: false, error: 'TaskRun not found' };
      if (run.version !== input.expectedVersion) return { ok: false, error: 'TaskRun changed', reason: 'conflict', run };
      return { ok: true, dryRun: true, action: 'cancel_task_run', runId: input.id, expectedVersion: input.expectedVersion, reason: input.reason };
    }
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['tasks.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = 'xopc.task_runs.cancel';
    return TaskRunCancelOutputSchema.parse(await capabilities.call(
      operation,
      input,
      caller,
      { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
  }

  return {
    ok: false,
    error: `Unsupported task_run command: ${command}. To start an existing Task, use mode task, command command, args {taskId, type:"start", expectedVersion, commandArgs:{executor:{kind:"agent",agentId:"main"}}}.`,
  };
}
