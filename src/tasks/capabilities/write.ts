import { TaskCommandRequestSchema, TaskCreateRequestSchema, TaskDetailResponseSchema } from '@xopcai/gateway-contract';
import { z } from 'zod';

import { resolveResponseLanguageForSession } from '../../agent/prompt/response-language.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { CapabilityError, defineAtomicCapability, type CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import type { Config } from '../../config/schema.js';
import { LocalAppTaskMutationSchema } from '../../local-apps/capabilities/projections.js';
import type { ProjectService } from '../../projects/index.js';
import { resolveProjectAgentId } from '../../projects/project-agent.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { TaskApplicationService } from '../task-application-service.js';
import { resolveTaskLocale } from '../task-language.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';

const modelSchema = TaskDetailResponseSchema.pick({
  task: true,
  status: true,
  presentation: true,
  attention: true,
  allowedCommands: true,
});

export const TaskMutationOutputSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), model: modelSchema, runId: z.string().optional() }),
  z.object({ ok: z.literal(false), reason: z.enum(['not_found', 'conflict', 'invalid_transition', 'blocked']), model: modelSchema.optional() }),
]);

export interface TaskWriteCapabilityDeps {
  createTask?: TaskApplicationService['create'];
  getConfig?: () => Config | undefined;
  getProjects?: () => ProjectService | undefined;
  wake?: (runs: boolean) => void;
  abortConversation?: (conversationId: string) => void | Promise<void>;
}

export function registerTaskWriteCapabilities(dispatcher: CapabilityDispatcher, deps: TaskWriteCapabilityDeps): void {
  dispatcher.register(defineAtomicCapability({
    id: 'xopc.tasks.create',
    majorVersion: 1,
    description: 'Create a task and atomically persist its operation receipt.',
    effect: 'local-write',
    surfaces: ['http', 'agent', 'extension'],
    scopes: ['tasks.write'],
    extensionOutput: LocalAppTaskMutationSchema,
    input: TaskCreateRequestSchema.omit({ idempotencyKey: true }),
    output: TaskMutationOutputSchema,
    execute(input, context) {
      const activation = input.activation ?? { mode: 'start' as const };
      if (activation.mode !== 'capture' && !deps.wake) {
        throw new CapabilityError('UNAVAILABLE', 'Task execution service is unavailable');
      }
      const config = deps.getConfig?.();
      const projects = deps.getProjects?.();
      const requestedAgentId = input.delegateAgentId
        ?? (activation.mode === 'start' && activation.executor?.kind === 'agent' ? activation.executor.agentId : undefined);
      const agentId = config && projects
        ? resolveProjectAgentId({ config, projects, explicitAgentId: requestedAgentId, projectId: input.projectId })
        : requestedAgentId;
      const resolvedActivation = activation.mode === 'start' && (!activation.executor || activation.executor.kind === 'agent')
        ? { ...activation, executor: { kind: 'agent' as const, agentId: agentId ?? 'main' } }
        : activation;

      if (context.surface === 'agent' && input.originConversationId && input.originConversationId !== context.conversationId) {
        throw new CapabilityError('FORBIDDEN', 'Task origin must be the active conversation');
      }
      const originConversationId = context.surface === 'agent' ? context.conversationId : input.originConversationId;
      if (input.context.some((edge) => ['task_conversation_excerpt', 'task_notification_preference'].includes(String(edge.metadata.kind)))
        && (context.surface !== 'agent' || !originConversationId || !isAssistantConversation(originConversationId))) {
        throw new CapabilityError('FORBIDDEN', 'Personal Task preferences and conversation excerpts require an active Personal Task submission');
      }
      const language = resolveResponseLanguageForSession(config, originConversationId);
      const locale = input.locale ?? (language === 'auto'
        ? resolveTaskLocale({ title: input.title, contract: input.contract })
        : language === 'zh-CN' ? 'zh' : 'en');

      const request = {
        ...input,
        locale,
        originConversationId,
        delegateAgentId: agentId,
        activation: resolvedActivation,
        idempotencyKey: context.idempotencyKey,
      };
      const result = deps.createTask ? deps.createTask(request, context.actor) : new TaskApplicationService().create(request, context.actor);
      if (result.ok && context.localApp) {
        new DurableState('local-app-owned-tasks', context.localApp.extensionId).set(result.model.task.id, { createdAt: Date.now() });
      }
      return result;
    },
    afterCommit(result) {
      if (result.ok) deps.wake?.(Boolean(result.runId));
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.tasks.command',
    majorVersion: 1,
    description: 'Apply a versioned task lifecycle command with a durable receipt.',
    effect: 'local-write',
    surfaces: ['http', 'agent'],
    scopes: ['tasks.write'],
    input: TaskCommandRequestSchema.omit({ idempotencyKey: true }).extend({ taskId: z.string().min(1) }),
    output: TaskMutationOutputSchema,
    execute(input, context) {
      if ((input.command.type === 'start' || input.command.type === 'resume') && !deps.wake) {
        throw new CapabilityError('UNAVAILABLE', 'Task execution service is unavailable');
      }
      return new TaskApplicationService().execute({
        ...input,
        command: input.command!,
        idempotencyKey: context.idempotencyKey,
        actor: context.actor,
      });
    },
    async afterCommit(result, input) {
      if (!result.ok) return;
      const command = input.command;
      const denied = command.type === 'resolve_wait'
        && (command.resolution as { kind?: string; decision?: string } | undefined)?.kind === 'task_approval'
        && (command.resolution as { decision?: string }).decision === 'deny';
      if ((command.type === 'add_wait' && command.wait.kind === 'paused') || command.type === 'cancel' || denied) {
        const runs = new TaskRunRepository();
        const targetRun = runs.getActiveRoot(input.taskId)
          ?? (command.type === 'cancel' ? runs.getLatestRoot(input.taskId) : undefined);
        if (targetRun?.conversationId && new TaskRepository().get(input.taskId)?.version === result.model.task.version) {
          await deps.abortConversation?.(targetRun.conversationId);
        }
      }
      deps.wake?.(Boolean(result.runId) || command.type === 'resolve_wait' || command.type === 'resume' || command.type === 'cancel');
    },
  }));
}
