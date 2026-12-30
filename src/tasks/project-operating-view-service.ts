import type {
  ProjectOperatingSummary,
  ProjectOperatingView,
  ProjectTaskCard,
} from '@xopcai/gateway-contract';

import type { ProjectService } from '../projects/index.js';
import { TaskReadModelProjector } from './task-read-model-projector.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';

export function summarizeProjectOperatingView(view: ProjectOperatingView): ProjectOperatingSummary {
  const counts = {
    queued: 0,
    running: 0,
    waitingUser: 0,
    completed: 0,
    failed: 0,
  };
  for (const task of view.tasks) {
    if (task.status === 'waiting_user') counts.waitingUser += 1;
    else if (task.status === 'running') counts.running += 1;
    else if (task.status === 'completed') counts.completed += 1;
    else if (task.status === 'failed') counts.failed += 1;
    else if (task.status === 'queued') counts.queued += 1;
  }
  return {
    ...view.digest,
    counts,
    updatedAt: Math.max(view.project.updatedAt, ...view.tasks.map((task) => task.updatedAt)),
  };
}

export class ProjectOperatingViewService {
  readonly #tasks = new TaskRepository();
  readonly #runs = new TaskRunRepository();
  readonly #projector = new TaskReadModelProjector();

  constructor(private readonly projects: ProjectService) {}

  get(projectId: string): ProjectOperatingView | undefined {
    const project = this.projects.getWithDetails(projectId);
    if (!project) return undefined;
    const projectTasks = this.#tasks.listByProject(project.id, 200);
    const cards = projectTasks.map((task): ProjectTaskCard => {
      const model = this.#projector.project(task);
      const nextCheckAt = this.#runs.listActiveWaits(task.id)
        .filter((wait) => wait.kind !== 'paused' && wait.resumeAt !== undefined)
        .map((wait) => wait.resumeAt!).sort((a, b) => a - b)[0];
      return {
        id: task.id,
        title: task.title,
        status: model.status,
        priority: task.priority,
        ...(task.dueAt === undefined ? {} : { dueAt: task.dueAt }),
        ...(task.delegateAgentId ? { delegateAgentId: task.delegateAgentId } : {}),
        attention: model.attention,
        allowedCommands: model.allowedCommands,
        ...(nextCheckAt !== undefined && model.allowedCommands.includes('add_wait') ? { nextCheckAt } : {}),
        updatedAt: task.updatedAt,
      };
    });

    const recentResults = projectTasks
      .flatMap((task) => this.#runs.listReceipts(task.id, 10).map((receipt) => ({
        taskId: task.id,
        taskTitle: task.title,
        receipt,
      })))
      .sort((a, b) => b.receipt.finalizedAt - a.receipt.finalizedAt)
      .slice(0, 10);

    const needsUser = (card: ProjectTaskCard) => card.status === 'waiting_user';
    const running = (card: ProjectTaskCard) => card.status === 'running' || card.status === 'queued';
    const attentionCount = cards.filter((card) => card.status === 'waiting_user' || card.status === 'failed' || card.attention.length > 0).length;

    return {
      project,
      tasks: cards,
      blockers: cards.flatMap((card) => card.attention.map((item) => ({
        id: item.sourceId ?? `${card.id}:${item.kind}`,
        taskId: card.id,
        kind: item.kind,
        title: card.title,
        detail: item.summary,
        href: `/tasks/${encodeURIComponent(card.id)}`,
        updatedAt: card.updatedAt,
      }))),
      recentResults,
      digest: {
        health: cards.length === 0 ? 'empty' : attentionCount > 0 ? 'attention' : 'healthy',
        summary: cards.length === 0
          ? 'No tasks yet'
          : `${cards.filter(running).length} active, ${attentionCount} need attention`,
        recommendedAction: cards.find(needsUser)?.attention[0]?.summary
          ?? cards.find((card) => card.status === 'failed')?.title
          ?? cards.find(running)?.title
          ?? cards.find((card) => card.status === 'queued')?.title,
      },
    };
  }
}
