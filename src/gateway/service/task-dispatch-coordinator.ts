import crypto from 'node:crypto';

import type { AgentService } from '../../agent/service.js';
import type { Config } from '../../config/schema.js';
import { createBackgroundTask } from '../../infra/background-task.js';
import type { NotesService } from '../../notes/index.js';
import { assistantReplyNotification } from '../../assistant/notifications.js';
import {
  AssistantResultRelayService,
  createDefaultAssistantRelayExecutor,
} from '../../assistant/result-relay-service.js';
import { shouldSuppressTaskMainUpdate } from '../../proactive-hub/delivery-policy.js';
import { ProjectService, resolveProjectAgentId } from '../../projects/index.js';
import type { RealtimeRuntime } from '../../realtime/runtime.js';
import { resolveConversationId, sanitizeSegment } from '../../routing/session-key.js';
import type { SessionIndex } from '../../session/index.js';
import {
  findSessionInput,
  getSessionInputState,
  hasVisibleAssistantReplyForRun,
  insertSessionInput,
} from '../../storage/sqlite/session-input-repository.js';
import { getSessionMetadata, patchSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { effectiveWorkspacePathForSession } from '../../session/session-workspace.js';
import { updateSessionConfig } from '../../storage/sqlite/config-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { resolveAssistantOrchestrationConfig } from '../../config/schema/assistant.js';
import { maybeProvisionTaskWorktree } from '../../tasks/task-worktree-isolation.js';
import { TaskRepository } from '../../tasks/index.js';
import { TaskCollaborationDelivery } from '../../tasks/task-collaboration-delivery.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { enqueueTaskDelayNotices } from '../../tasks/task-delay-notice.js';
import { TaskMainUpdateDecisionService } from '../../tasks/task-main-update-decision-service.js';
import { TaskMainUpdateDelivery } from '../../tasks/task-main-update-delivery.js';
import { submitAndConfirmTaskMainUpdate } from '../../tasks/task-main-update-input.js';
import { TaskResultDeliveryService } from '../../tasks/task-result-delivery-service.js';
import { resolveTaskHandoffReferences, assertTaskHandoffExecutorAccess } from '../../tasks/task-handoff.js';
import { validateTaskWorker } from '../../tasks/task-agent-resolution.js';
import { TaskRunDispatcher } from '../../tasks/task-run-dispatcher.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { TaskSignalService } from '../../tasks/task-signal-service.js';
import { createLogger } from '../../utils/logger.js';
import type { VoiceRealtimeRuntime } from '../../voice/realtime/runtime.js';
import type { GatewayAgentRunner } from './agent-runner.js';

const log = createLogger('Gateway:TaskDispatch');

export async function ensureGatewayTaskConversation(
  host: { config: Config; projects?: ProjectService },
  taskId: string,
  options: { runId?: string; requestedAgentId?: string } = {},
): Promise<{
  conversationId: string;
  agentId: string;
  created: boolean;
  conversation: ReturnType<TaskConversationRepository['requireState']>;
}> {
  const ensured = runSqliteWriteTransaction(() => {
    const task = new TaskRepository().require(taskId);
    const conversations = new TaskConversationRepository();
    const active = conversations.getActiveSession(task.id);
    const runs = new TaskRunRepository();
    const run = runs.getActiveRoot(taskId);
    const runAgentId = run?.executorKind === 'agent' && typeof run.executorRef.agentId === 'string'
      ? run.executorRef.agentId
      : undefined;
    if (options.runId && (run?.id !== options.runId || !runAgentId)) {
      throw new Error('Task run is no longer active');
    }
    const activeAgentId = active ? getSessionMetadata(active.conversationId)?.agentId : undefined;
    if (active && activeAgentId && !runAgentId && !options.requestedAgentId) {
      // Opening a task between runs should preserve its existing conversation and executor binding.
      return {
        conversationId: active.conversationId,
        agentId: activeAgentId,
        created: false,
        conversation: conversations.requireState(taskId),
      };
    }
    const agentId = resolveProjectAgentId({
      config: host.config,
      projects: host.projects ?? new ProjectService(),
      explicitAgentId: runAgentId ?? options.requestedAgentId ?? task.delegateAgentId,
      projectId: task.projectId,
    });
    const runId = runAgentId ? run?.id : undefined;
    const boundConversationId = runAgentId ? run?.conversationId : undefined;
    if (
      active
      && (!boundConversationId || boundConversationId === active.conversationId)
      && activeAgentId === agentId
      && (!active.agentId || active.agentId === agentId)
    ) {
      const conversation = conversations.activateExecutionSession({
        taskId,
        conversationId: active.conversationId,
        agentId,
        runId,
      });
      return { conversationId: active.conversationId, agentId, created: false, conversation };
    }
    if (boundConversationId) throw new Error('Task run differs from its bound execution conversation');
    if (active) {
      // Keep an old executor's transcript while giving a newly queued run its own session.
      const previousRun = active.runId ? runs.get(active.runId) : undefined;
      const inputState = getSessionInputState(active.conversationId);
      if (
        !runAgentId
        || run?.status !== 'queued'
        || (previousRun && !['succeeded', 'failed', 'cancelled'].includes(previousRun.status))
        || inputState.activeRunId
        || inputState.inputs.length
      ) {
        throw new Error('Task executor differs from the active conversation');
      }
    }

    const peerId = `task-${sanitizeSegment(task.id) || Date.now()}${runId ? `-${sanitizeSegment(runId)}` : ''}`;
    const conversationId = resolveConversationId({
      agentId,
      source: 'webchat',
      accountId: 'default',
      peerKind: 'direct',
      peerId,
    });
    patchSessionMetadata(conversationId, {
      sourceChannel: 'webchat',
      sourceChatId: `default:direct:${peerId}`,
      sessionType: 'chat',
      routing: {
        agentId,
        source: 'webchat',
        accountId: 'default',
        peerKind: 'direct',
        peerId,
      },
      projectId: task.projectId,
      customData: {
        origin: 'task',
        triggerKind: 'user',
        ...(runId ? { taskRunId: runId } : {}),
      },
    });
    if (task.projectId && host.projects) host.projects.attachSession(conversationId, task.projectId);
    const conversation = conversations.activateExecutionSession({ taskId, conversationId, agentId, runId });
    return { conversationId, agentId, created: true, conversation };
  });

  // P1: Provision isolated Git worktree for concurrent/overnight external coding runs when needed.
  if (options.runId) {
    const task = new TaskRepository().get(taskId);
    const run = new TaskRunRepository().get(options.runId);
    if (task && run && typeof run.executorRef.worktreeEnvironmentId !== 'string') {
      const orchestrationCfg = resolveAssistantOrchestrationConfig(host.config);
      const project = task.projectId ? (host.projects ?? new ProjectService()).get(task.projectId) : undefined;
      const repoPath = project?.workspaceRoot
        ?? effectiveWorkspacePathForSession(host.config, ensured.conversationId, undefined);
      const worktree = await maybeProvisionTaskWorktree({
        taskId,
        runId: options.runId,
        agentId: ensured.agentId,
        projectId: task.projectId,
        repositoryPath: repoPath,
        policy: task.contract?.delegationPolicy?.worktreeIsolation ?? orchestrationCfg.worktreeIsolation,
        executionMode: task.contract?.delegationPolicy?.executionMode,
      });
      if (worktree) {
        updateSessionConfig(
          ensured.conversationId,
          { workingDirectoryOverride: worktree.rootPath },
          worktree.rootPath,
        );
        const nextRef = {
          ...run.executorRef,
          worktreeEnvironmentId: worktree.environmentId,
          worktreeRoot: worktree.rootPath,
          worktreeBranchRef: worktree.branchRef,
          gitCommonDir: worktree.repositoryRoot,
        };
        getSqliteDatabase().prepare(
          'UPDATE task_runs SET executor_ref_json = ? WHERE run_id = ?',
        ).run(JSON.stringify(nextRef), options.runId);
      }
    }
  }

  return ensured;
}

export interface GatewayTaskRunDispatcherDeps {
  ensureTaskConversation: (
    taskId: string,
    options?: { runId?: string; requestedAgentId?: string },
  ) => Promise<{ conversationId: string }>;
  getConfig: () => Config;
  getAgentService: () => AgentService;
  sessionIndex: SessionIndex;
  agentRunner: GatewayAgentRunner;
}

export function createGatewayTaskRunDispatcher(deps: GatewayTaskRunDispatcherDeps): TaskRunDispatcher {
  return new TaskRunDispatcher({
    workerId: 'gateway-agent',
    ensureSession: async (taskId, runId, requestedAgentId) =>
      (await deps.ensureTaskConversation(taskId, { runId, requestedAgentId })).conversationId,
    preflightModel: (conversationId) => deps.getAgentService().preflightTaskModel(conversationId),
    validateExecutor: async (taskId, agentId) => {
      if (!agentId) throw new Error('No task worker selected');
      await resolveTaskHandoffReferences(taskId, deps.getConfig());
      validateTaskWorker(taskId, agentId, new TaskRepository().require(taskId).projectId, deps.getAgentService());
      assertTaskHandoffExecutorAccess(taskId, agentId);
    },
    runAgent: async (runId, conversationId, message) => {
      const clientMessageId = new TaskRunRepository().nextAgentInputClientMessageId(runId);
      const session = await deps.sessionIndex.getSessionMetadata(conversationId);
      if (!session) throw new Error('Task session is unavailable');
      insertSessionInput({
        id: crypto.randomUUID(),
        conversationId,
        clientMessageId,
        expectedTranscriptId: session.transcriptId,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: message,
        origin: { type: 'system', source: 'task' },
        taskRunId: runId,
      });
      void deps.agentRunner.inputs.drain(conversationId);
      await deps.agentRunner.inputs.waitForCompletion(conversationId, clientMessageId);
    },
  });
}

export interface TaskRunBackgroundDeps {
  resumePendingMcpSetup: () => Promise<void>;
  notesService: NotesService;
  projects: ProjectService;
  dispatchTaskEvents: () => void;
  agentRunner: GatewayAgentRunner;
  isStopping: () => boolean;
  getTaskRunDispatcher: () => TaskRunDispatcher;
}

export function createTaskRunDispatchTask(deps: TaskRunBackgroundDeps): () => void {
  return createBackgroundTask(async () => {
    await deps.resumePendingMcpSetup();
    new TaskSignalService().tick();
    deps.notesService.flushCommittedEffects();
    deps.projects.flushCommittedEffects();
    deps.dispatchTaskEvents();
    await new TaskCollaborationDelivery().drain(async (input) => {
      const state = deps.agentRunner.inputs.snapshot(input.conversationId);
      const result = await deps.agentRunner.submitSessionInput({
        conversationId: input.conversationId,
        clientMessageId: input.clientMessageId,
        delivery: state.activeRunId ? 'steer' : 'next',
        content: input.content,
        origin: { type: 'system', source: 'task' },
      });
      return result.ok;
    });
    if (deps.isStopping()) return;
    deps.getTaskRunDispatcher().dispatch();
  }, (err) => {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.error({ err, errorMessage, phase: 'task_run_dispatch' }, `Task dispatch failed: ${errorMessage}`);
  });
}

export interface TaskMainUpdateBackgroundDeps {
  agentRunner: GatewayAgentRunner;
  voiceRealtime: VoiceRealtimeRuntime;
  getConfig?: () => Config;
}

export function createTaskMainUpdateDispatchTask(deps: TaskMainUpdateBackgroundDeps): () => void {
  let nextTaskDelayScanAt = 0;
  return createBackgroundTask(async () => {
    const now = Date.now();
    if (now >= nextTaskDelayScanAt) {
      const orchestrationCfg = resolveAssistantOrchestrationConfig(deps.getConfig?.());
      enqueueTaskDelayNotices(now, orchestrationCfg.stallProgressIdleMs);
      nextTaskDelayScanAt = now + 30_000;
    }
    await new TaskMainUpdateDelivery().drain({
      hasCoveringFollowUp: (conversationId, taskId) => shouldSuppressTaskMainUpdate(conversationId, taskId),
      isAvailable: (conversationId) => {
        const state = deps.agentRunner.inputs.snapshot(conversationId);
        return !deps.agentRunner.inputs.isAcceptingInput(conversationId)
          && !state.activeRunId
          && state.inputs.every((item) => item.status === 'interrupted')
          && !deps.voiceRealtime.hasConversation(conversationId);
      },
      decide: (input) => new TaskMainUpdateDecisionService().decide(input),
      submitAndConfirm: (input) => submitAndConfirmTaskMainUpdate(input, {
        findInput: findSessionInput,
        hasVisibleReply: hasVisibleAssistantReplyForRun,
        submit: async (message) => {
          const result = await deps.agentRunner.submitSessionInput({
            ...message,
            delivery: 'next',
            origin: { type: 'system', source: 'task_update' },
          });
          return result.ok;
        },
        waitForCompletion: (conversationId, clientMessageId) =>
          deps.agentRunner.inputs.waitForCompletion(conversationId, clientMessageId),
      }),
    });
  }, (err) => {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.error({ err, errorMessage, phase: 'task_main_update_dispatch' }, `Main Agent update dispatch failed: ${errorMessage}`);
  });
}

export interface TaskResultBackgroundDeps {
  realtime: RealtimeRuntime;
  emit: (type: string, payload: unknown) => void;
  isStopping: () => boolean;
  agentRunner: GatewayAgentRunner;
  voiceRealtime: VoiceRealtimeRuntime;
  getConfig?: () => Config;
}

export function createTaskResultDispatchTask(deps: TaskResultBackgroundDeps): () => void {
  const defaultRelayExecutor = createDefaultAssistantRelayExecutor();
  return createBackgroundTask(async () => {
    const notify = async (conversationId: string, deliveryId: string) => {
      deps.realtime.broker.publish('sessions', 'session.task-result', { conversationId, deliveryId });
      deps.emit('session.transcript_updated', { key: conversationId, deliveryId });
      const reply = assistantReplyNotification(conversationId, deliveryId);
      if (reply) {
        deps.emit('assistant.reply.delivered', reply);
        if (typeof reply.text === 'string' && reply.text.trim() && deps.voiceRealtime.hasConversation(conversationId)) {
          await deps.voiceRealtime.offerReply({ conversationId, deliveryId, text: reply.text }).catch((err) => {
            log.warn({ err, conversationId, deliveryId }, 'Personal voice reply offer failed');
          });
        }
      }
    };
    const orchestration = resolveAssistantOrchestrationConfig(deps.getConfig?.());
    const relay = orchestration.resultVoiceRelayEnabled
      ? new AssistantResultRelayService(defaultRelayExecutor, {
          enabled: true,
          timeoutMs: orchestration.resultVoiceRelayTimeoutMs,
        })
      : undefined;
    await new TaskResultDeliveryService(undefined, { relay }).drain(notify);
  }, (err) => {
    log.error({ err, phase: 'task_result_dispatch' }, 'Task result dispatch failed');
  });
}
