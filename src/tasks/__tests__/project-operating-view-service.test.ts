import type { ProjectTaskCard } from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { summarizeProjectOperatingView } from '../project-operating-view-service.js';

describe('project operating summary', () => {
  it('counts 6-state task lanes without requiring clients to fetch each task', () => {
    const tasks = [
      card('waiting', 'waiting_user', [{ kind: 'input_required', summary: 'Approve' }]),
      card('moving', 'running'),
      card('done', 'completed'),
      card('err', 'failed'),
    ];
    const summary = summarizeProjectOperatingView({
      project: { id: 'p', name: 'Project', status: 'active', updatedAt: 10 },
      tasks,
      blockers: [],
      recentResults: [],
      digest: { health: 'attention', summary: 'Needs attention', recommendedAction: 'Approve' },
    });

    expect(summary.counts).toEqual({ queued: 0, running: 1, waitingUser: 1, completed: 1, failed: 1 });
    expect(summary.recommendedAction).toBe('Approve');
  });
});

function card(
  id: string,
  status: ProjectTaskCard['status'],
  attention: ProjectTaskCard['attention'] = [],
): ProjectTaskCard {
  return {
    id,
    title: id,
    status,
    priority: 'normal',
    attention,
    allowedCommands: [],
    updatedAt: 20,
  };
}
