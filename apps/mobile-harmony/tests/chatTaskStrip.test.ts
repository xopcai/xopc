import { describe, expect, it } from 'vitest';
import { resolveChatTaskStrip } from '../entry/src/main/ets/common/chatTaskStrip.ets';

describe('resolveChatTaskStrip', () => {
  it('maps task status and fallback operation to consistent Scheme C tones and labels', () => {
    const created = resolveChatTaskStrip(
      {
        version: 2,
        operation: 'created',
        primary: { kind: 'task', id: 't1', title: '端侧模型最新进展｜调研与对比笔记' },
      },
      true,
    );
    expect(created.tone).toBe('accent');
    expect(created.iconKind).toBe('clock');
    expect(created.statusText).toBe('进行中');
    expect(created.detailText).toBe('任务');

    const completed = resolveChatTaskStrip(
      {
        version: 2,
        operation: 'updated',
        primary: { kind: 'task', id: 't2', title: '调研', status: 'completed', projectTitle: 'AI 调研' },
      },
      true,
    );
    expect(completed.tone).toBe('success');
    expect(completed.iconKind).toBe('check');
    expect(completed.statusText).toBe('已完成');
    expect(completed.detailText).toBe('AI 调研');

    const waitingUser = resolveChatTaskStrip(
      {
        version: 2,
        operation: 'updated',
        primary: { kind: 'task', id: 't3', title: '调研', status: 'waiting_user', summary: '需确认 3 个维度' },
      },
      false,
    );
    expect(waitingUser.tone).toBe('warning');
    expect(waitingUser.iconKind).toBe('info');
    expect(waitingUser.statusText).toBe('Needs you');
    expect(waitingUser.detailText).toBe('需确认 3 个维度');

    const failed = resolveChatTaskStrip(
      {
        version: 2,
        operation: 'failed',
        primary: { kind: 'task', id: 't4', title: '调研', status: 'failed' },
      },
      true,
    );
    expect(failed.tone).toBe('danger');
    expect(failed.iconKind).toBe('alert');
    expect(failed.statusText).toBe('执行失败');
  });
});
