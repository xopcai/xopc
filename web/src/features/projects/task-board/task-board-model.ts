import type { ProjectTaskCard, TaskStatus } from '@xopcai/gateway-contract';

export type TaskBoardAction =
  | 'run'
  | 'resume'
  | 'pause'
  | 'complete'
  | 'cancel'
  | 'reopen';

export type TaskBoardPrimaryAction = TaskBoardAction;

export const PROJECT_TASK_STATUSES: TaskStatus[] = [
  'running',
  'waiting_user',
  'queued',
  'failed',
  'completed',
  'cancelled',
];

export function groupProjectTasks(
  tasks: ProjectTaskCard[],
): Record<TaskStatus, ProjectTaskCard[]> {
  return {
    queued: tasks.filter((task) => task.status === 'queued'),
    running: tasks.filter((task) => task.status === 'running'),
    waiting_user: tasks.filter((task) => task.status === 'waiting_user'),
    failed: tasks.filter((task) => task.status === 'failed'),
    completed: tasks.filter((task) => task.status === 'completed'),
    cancelled: tasks.filter((task) => task.status === 'cancelled'),
  };
}

export function primaryTaskAction(task: ProjectTaskCard): TaskBoardPrimaryAction | undefined {
  if (task.status === 'failed' || task.allowedCommands.includes('resume')) return 'resume';
  if (task.allowedCommands.includes('resolve_wait')) return 'resume';
  if (task.allowedCommands.includes('start')) return 'run';
  if (task.allowedCommands.includes('reopen')) return 'reopen';
  if (task.allowedCommands.includes('add_wait')) return 'pause';
  return undefined;
}
