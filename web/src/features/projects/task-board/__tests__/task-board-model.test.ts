import type { ProjectTaskCard, TaskStatus } from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { groupProjectTasks, primaryTaskAction } from '../task-board-model';

function card(id: string, status: TaskStatus): ProjectTaskCard {
  return {
    id,
    title: id,
    status,
    priority: 'normal',
    attention: [],
    allowedCommands: [],
    updatedAt: 1,
  };
}

describe('project task board model', () => {
  it('groups every task into exactly one of the 6 canonical statuses', () => {
    const grouped = groupProjectTasks([
      card('one', 'queued'),
      card('two', 'running'),
      card('three', 'waiting_user'),
      card('four', 'completed'),
      card('five', 'failed'),
      card('six', 'cancelled'),
    ]);
    expect(grouped.queued.map((t) => t.id)).toEqual(['one']);
    expect(grouped.running.map((t) => t.id)).toEqual(['two']);
    expect(grouped.waiting_user.map((t) => t.id)).toEqual(['three']);
    expect(grouped.completed.map((t) => t.id)).toEqual(['four']);
    expect(grouped.failed.map((t) => t.id)).toEqual(['five']);
    expect(grouped.cancelled.map((t) => t.id)).toEqual(['six']);
  });

  it('picks the primary quick action for each status', () => {
    expect(primaryTaskAction({ ...card('queued', 'queued'), allowedCommands: ['start', 'cancel'] })).toBe('run');
    expect(primaryTaskAction({ ...card('running', 'running'), allowedCommands: ['add_wait', 'cancel'] })).toBe('pause');
    expect(primaryTaskAction({ ...card('waiting', 'waiting_user'), allowedCommands: ['resolve_wait'] })).toBe('resume');
    expect(primaryTaskAction({ ...card('failed', 'failed'), allowedCommands: ['resume'] })).toBe('resume');
    expect(primaryTaskAction({ ...card('completed', 'completed'), allowedCommands: ['reopen'] })).toBe('reopen');
  });
});
