import { describe, expect, it } from 'vitest';

import {
  formatTaskPresentationStatus,
  formatTaskRawStatus,
  formatTaskStatus,
  taskStatusBadgeTone,
  taskStatusDotTone,
} from '@/features/tasks/task-status';

describe('task-status unified 6-state mapping', () => {
  it('formats all 6 canonical task statuses cleanly in zh and en', () => {
    expect(formatTaskStatus('queued', 'zh')).toBe('排队中');
    expect(formatTaskStatus('running', 'zh')).toBe('执行中');
    expect(formatTaskStatus('waiting_user', 'zh')).toBe('需你处理');
    expect(formatTaskStatus('completed', 'zh')).toBe('已完成');
    expect(formatTaskStatus('failed', 'zh')).toBe('已失败');
    expect(formatTaskStatus('cancelled', 'zh')).toBe('已取消');

    expect(formatTaskStatus('queued', 'en')).toBe('Queued');
    expect(formatTaskStatus('running', 'en')).toBe('Running');
    expect(formatTaskStatus('waiting_user', 'en')).toBe('Waiting for you');
    expect(formatTaskStatus('completed', 'en')).toBe('Completed');
    expect(formatTaskStatus('failed', 'en')).toBe('Failed');
    expect(formatTaskStatus('cancelled', 'en')).toBe('Cancelled');
  });

  it('never leaks raw backend enums in localized labels', () => {
    expect(formatTaskRawStatus('running', 'zh')).toBe('执行中');
    expect(formatTaskRawStatus('waiting_user', 'zh')).toBe('需你处理');
    expect(formatTaskRawStatus('cancelled', 'zh')).toBe('已取消');
    expect(formatTaskRawStatus('succeeded', 'en')).toBe('Completed');
    expect(formatTaskRawStatus('timeout', 'en')).toBe('Timed out');
    expect(formatTaskPresentationStatus('running', 'en')).toBe('Running');
  });

  it('keeps badge and dot tones semantically aligned across statuses', () => {
    expect(taskStatusBadgeTone('completed')).toContain('success');
    expect(taskStatusDotTone('completed')).toBe('bg-success');
    expect(taskStatusBadgeTone('running')).toContain('accent');
    expect(taskStatusDotTone('running')).toBe('bg-accent');
    expect(taskStatusBadgeTone('waiting_user')).toContain('warning');
    expect(taskStatusDotTone('waiting_user')).toBe('bg-warning');
    expect(taskStatusBadgeTone('failed')).toContain('danger');
    expect(taskStatusDotTone('failed')).toBe('bg-danger');
  });
});
