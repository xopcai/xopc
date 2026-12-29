import {
  ProductReadContracts,
  taskCheckId,
  type OneShotFollowUpDto,
} from '@xopcai/gateway-contract';

import { CapabilityError, defineReadCapability, type CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskReadModelProjector } from '../task-read-model-projector.js';
import { TaskContextRepository } from '../task-context-repository.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { TaskDependencyService } from '../task-dependency-service.js';
import { TaskCriterionReviewRepository } from '../task-criterion-review-repository.js';
import { TaskValueMetricsService } from '../task-value-metrics-service.js';
import { listDeliverables } from '../task-deliverables.js';
import { listTaskResultVersions } from '../task-result-versions.js';
import { LocalAppTaskOutputSchema, LocalAppTaskListSchema } from '../../local-apps/capabilities/projections.js';
import { isTaskDelegated } from '../../proactive-hub/recurring-task-repository.js';

export function registerTaskReadCapabilities(
  dispatcher: CapabilityDispatcher,
  listFollowUps: (taskId: string) => OneShotFollowUpDto[] = () => [],
): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.tasks.metrics', majorVersion: 1, description: 'Read task outcome metrics for this personal workspace.',
    effect: 'read', surfaces: ['http', 'agent', 'cli'], scopes: ['tasks.read'],
    ...ProductReadContracts['xopc.tasks.metrics'],
    execute: () => ({ ok: true as const, metrics: new TaskValueMetricsService().get() }),
  }));
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();
  const projector = new TaskReadModelProjector();
  const context = new TaskContextRepository();
  const conversations = new TaskConversationRepository();
  const dependencies = new TaskDependencyService();
  const criterionReviews = new TaskCriterionReviewRepository();
  dispatcher.register(defineReadCapability({
    id: 'xopc.task_runs.get', majorVersion: 1, description: 'Read a task run, receipt, events and active waits.',
    effect: 'read', surfaces: ['http', 'agent', 'cli'], scopes: ['tasks.read'],
    ...ProductReadContracts['xopc.task_runs.get'],
    execute({ id }) {
      const run = runs.get(id);
      if (!run || !isTaskDelegated(run.taskId)) throw new CapabilityError('NOT_FOUND', `TaskRun not found: ${id}`);
      return { ok: true as const, run, receipt: runs.getReceipt(id), events: runs.listEvents(id), activeWaits: runs.listActiveWaits(run.taskId) };
    },
  }));
  dispatcher.register(defineReadCapability({
    id: 'xopc.task_runs.list', majorVersion: 1, description: 'List executions and receipts for a task.',
    effect: 'read', surfaces: ['http', 'agent', 'cli'], scopes: ['tasks.read'],
    ...ProductReadContracts['xopc.task_runs.list'],
    execute({ taskId, limit }) {
      if (!tasks.get(taskId) || !isTaskDelegated(taskId)) throw new CapabilityError('NOT_FOUND', `Task not found: ${taskId}`);
      return { ok: true as const, taskId, items: runs.listByTask(taskId, limit),
        receipts: runs.listReceipts(taskId, limit), activeWaits: runs.listActiveWaits(taskId) };
    },
  }));
  dispatcher.register(defineReadCapability({
    id: 'xopc.tasks.get', majorVersion: 1, description: 'Read a task, its current execution, context and dependencies.',
    effect: 'read', surfaces: ['http', 'agent', 'cli', 'extension'], scopes: ['tasks.read'],
    ...ProductReadContracts['xopc.tasks.get'],
    extensionOutput: LocalAppTaskOutputSchema,
    extensionExecute({ id }) {
      const task = tasks.get(id);
      if (!task || !isTaskDelegated(id)) throw new CapabilityError('NOT_FOUND', 'Task not found');
      const model = projector.project(task);
      return { ok: true, ...model };
    },
    execute({ id }) {
      const task = tasks.get(id);
      if (!task || !isTaskDelegated(id)) throw new CapabilityError('NOT_FOUND', `Task not found: ${id}`);
      const model = projector.project(task);
      return {
        ok: true as const, ...model, phaseChanges: tasks.phaseChanges(id),
        waits: runs.listActiveWaits(id), runs: runs.listByTask(id), receipts: runs.listReceipts(id),
        deliverables: listDeliverables({ taskId: id }, 100).items,
        criterionReviews: criterionReviews.list(id, task.latestContractVersion),
        acceptanceChecks: (task.contract?.acceptanceCriteria ?? []).map((criterion, index) =>
          ({ id: taskCheckId(id, task.latestContractVersion, index), criterion })),
        results: listTaskResultVersions(id),
        criterionReviewHistory: criterionReviews.history(id, task.latestContractVersion, model.acceptanceTarget?.id),
        context: context.list(id), conversation: conversations.requireState(id), sessions: conversations.listSessions(id),
        authorityGrants: context.listActiveGrants(id),
        dependencies: dependencies.listDependencies(id), dependents: dependencies.listDependents(id),
        ...(task.parentTaskId ? { parentTask: projector.summary(task.parentTaskId) } : {}),
        children: tasks.listChildren(id).map(child => {
          const childModel = projector.project(child);
          return {
            id: child.id,
            title: child.title,
            phase: child.phase,
            ...(child.resolution ? { resolution: child.resolution } : {}),
            ...(childModel.allocation ? { allocation: childModel.allocation } : {}),
            operationalState: childModel.operationalState,
          };
        }),
        oneShotFollowUps: listFollowUps(id),
      };
    },
  }));
  dispatcher.register(defineReadCapability({
    id: 'xopc.tasks.list', majorVersion: 1, description: 'List tasks with filters and pagination.',
    effect: 'read', surfaces: ['http', 'agent', 'cli', 'extension'], scopes: ['tasks.read'],
    ...ProductReadContracts['xopc.tasks.list'],
    extensionOutput: LocalAppTaskListSchema,
    execute(input, caller) {
      const query = { ...input, excludeEphemeral: true, ...(caller.localApp ? {
        resourceRestriction: { extensionId: caller.localApp.extensionId, scope: caller.localApp.resourceScopes.tasksRead },
      } : {}) };
      return { ok: true as const, items: tasks.list(query).map(task => projector.project(task)), total: tasks.count(query) };
    },
  }));
}
