import type { TaskPresentation, TaskStatus } from '@xopcai/gateway-contract';

import { taskCopy } from './task-copy';

export type TaskStatusInput =
  | TaskStatus
  | TaskPresentation['status']
  | 'succeeded'
  | 'verifying'
  | 'waiting'
  | 'timeout'
  | (string & {});

const STATUS_LABELS: Record<'zh' | 'en', Record<TaskStatus, string>> = {
  zh: {
    queued: '排队中',
    running: '执行中',
    waiting_user: '需你处理',
    completed: '已完成',
    failed: '已失败',
    cancelled: '已取消',
  },
  en: {
    queued: 'Queued',
    running: 'Running',
    waiting_user: 'Waiting for you',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
  },
};

export function formatTaskStatus(status: TaskStatus, language: 'zh' | 'en'): string {
  return STATUS_LABELS[language][status];
}

export function formatTaskPresentationStatus(
  status: TaskPresentation['status'],
  language: 'zh' | 'en',
): string {
  return taskCopy(language).detailStatuses[status];
}

/**
 * Normalize any task or run status string into a localized label.
 * Never leaks raw backend enum identifiers to the UI.
 */
export function formatTaskRawStatus(
  raw: TaskStatusInput | undefined,
  language: 'zh' | 'en',
): string {
  const labels = STATUS_LABELS[language];
  if (!raw) return labels.queued;
  if (raw in labels) return labels[raw as TaskStatus];
  if (raw === 'succeeded' || raw === 'done') return labels.completed;
  if (raw === 'waiting' || raw === 'needsUser' || raw === 'paused' || raw === 'blocked') return labels.waiting_user;
  if (raw === 'verifying' || raw === 'active') return labels.running;
  if (raw === 'timeout') return language === 'zh' ? '执行超时' : 'Timed out';
  return labels.queued;
}

export function taskStatusBadgeTone(status: TaskStatusInput | undefined): string {
  if (status === 'failed' || status === 'timeout') return 'bg-danger-soft text-danger-fg';
  if (status === 'waiting_user' || status === 'waiting' || status === 'paused' || status === 'needsUser') {
    return 'bg-warning-soft text-warning-fg';
  }
  if (status === 'completed' || status === 'succeeded') return 'bg-success-soft text-success-fg';
  if (status === 'running' || status === 'queued' || status === 'verifying') {
    return 'bg-accent-soft text-accent-fg';
  }
  return 'bg-surface-inset text-fg-muted';
}

export function taskStatusDotTone(status: TaskStatusInput | undefined): string {
  if (status === 'failed' || status === 'timeout') return 'bg-danger';
  if (status === 'waiting_user' || status === 'waiting' || status === 'paused' || status === 'needsUser') {
    return 'bg-warning';
  }
  if (status === 'completed' || status === 'succeeded') return 'bg-success';
  if (status === 'running' || status === 'queued' || status === 'verifying') {
    return 'bg-accent';
  }
  return 'bg-fg-subtle';
}
