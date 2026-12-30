import type { ProjectTaskCard } from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { selectOverviewTasks } from '@/features/projects/project-overview-model';

function task(overrides: Partial<ProjectTaskCard> & Pick<ProjectTaskCard, 'id'>): ProjectTaskCard {
  const { id, ...rest } = overrides;
  return {
    id,
    title: id,
    status: 'queued',
    priority: 'normal',
    attention: [],
    allowedCommands: [],
    updatedAt: 1,
    ...rest,
  };
}

describe('selectOverviewTasks', () => {
  it('prioritizes attention and active work, excludes completed and cancelled tasks, and limits the result', () => {
    const selected = selectOverviewTasks([
      task({ id: 'queued-new', status: 'queued', updatedAt: 20 }),
      task({ id: 'cancelled', status: 'cancelled', updatedAt: 100 }),
      task({ id: 'completed', status: 'completed', updatedAt: 100 }),
      task({ id: 'running', status: 'running' }),
      task({ id: 'waiting', status: 'waiting_user', attention: [{ kind: 'input_required', summary: 'Need input' }] }),
      task({ id: 'queued-high', status: 'queued', priority: 'high' }),
      task({ id: 'queued-old', status: 'queued', updatedAt: 2 }),
    ], 4);

    expect(selected.map((item) => item.id)).toEqual(['waiting', 'running', 'queued-high', 'queued-new']);
  });
});
