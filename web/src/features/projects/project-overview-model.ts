import type { ProjectTaskCard } from '@xopcai/gateway-contract';

const STATUS_RANK: Record<ProjectTaskCard['status'], number> = {
  failed: 0,
  waiting_user: 1,
  running: 2,
  queued: 3,
  completed: 4,
  cancelled: 5,
};

const PRIORITY_RANK: Record<ProjectTaskCard['priority'], number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

/** Select the few tasks that are most useful for deciding what to do next. */
export function selectOverviewTasks(tasks: ProjectTaskCard[], limit = 4): ProjectTaskCard[] {
  return tasks
    .filter((task) => task.status !== 'completed' && task.status !== 'cancelled')
    .sort((left, right) => {
      const attentionDifference = Number(right.attention.length > 0) - Number(left.attention.length > 0);
      if (attentionDifference !== 0) return attentionDifference;
      const statusDifference = STATUS_RANK[left.status] - STATUS_RANK[right.status];
      if (statusDifference !== 0) return statusDifference;
      const priorityDifference = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
      if (priorityDifference !== 0) return priorityDifference;
      return right.updatedAt - left.updatedAt;
    })
    .slice(0, limit);
}
