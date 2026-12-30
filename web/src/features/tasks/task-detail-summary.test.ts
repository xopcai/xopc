import { describe, expect, it } from 'vitest';

import type { TaskDetail } from './home-api';
import { currentTaskReceipt, summarizeTaskResult } from './task-detail-summary';

function detail(): TaskDetail {
  return {
    task: { id: 'task-1', status: 'running', latestContractVersion: 2, contract: { objective: 'Verify outputs', expectedOutputs: [], constraints: [], outputDestinations: [] } },
    status: 'running',
    runs: [{ id: 'old', contractVersion: 1 }, { id: 'current', contractVersion: 2 }],
    receipts: [
      { runId: 'old', finalizedAt: 200, status: 'succeeded', summary: 'Old', evidence: [], remainingWork: [], needsUser: false, verification: { status: 'passed', checks: [] } },
      { runId: 'current', finalizedAt: 100, status: 'succeeded', summary: 'Current', evidence: [], remainingWork: [], needsUser: false, verification: { status: 'passed', checks: [] } },
    ],
    context: [],
  } as unknown as TaskDetail;
}

describe('task-detail-summary', () => {
  it('selects the newest receipt from the current contract version and counts deliverables', () => {
    const task = detail();
    task.receipts[0].status = 'succeeded';
    task.receipts[1].status = 'failed';
    expect(currentTaskReceipt(task)?.runId).toBe('current');
    expect(summarizeTaskResult(task)).toMatchObject({ receipt: { status: 'failed' }, deliverables: 0 });
    task.context = [{ role: 'deliverable' }] as TaskDetail['context'];
    expect(summarizeTaskResult(task).deliverables).toBe(1);
  });

  it('never borrows a previous contract result when the current one has not run', () => {
    const task = detail();
    task.task.latestContractVersion = 3;
    task.context = [];
    expect(currentTaskReceipt(task)).toBeUndefined();
    expect(summarizeTaskResult(task)).toMatchObject({ receipt: undefined, deliverables: 0 });
  });
});
