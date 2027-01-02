import { describe, expect, it, vi } from 'vitest';

import { ExecutionJobService } from '../execution-jobs.js';

describe('ExecutionJobService (durable job lifecycle & safety invariants)', () => {
  it('recovers a completed job before start acknowledgement and ignores late stop receipts', () => {
    const jobs = new ExecutionJobService();
    const { jobId } = jobs.create({ deviceId: 'mac', deviceName: 'Mac', kind: 'coding_agent', title: 'Test' });
    const completed = jobs.reconcileRemoteSnapshot(jobId, { status: 'completed' });
    expect(completed.status).toBe('succeeded');
    expect(jobs.reconcileRemoteSnapshot(jobId, { status: 'cancelled', cancelReceipt: { confirmed: true, requestedAt: 1 } })).toEqual(completed);
  });

  it('enforces cancelling -> confirmed receipt -> cancelled and handles disconnect reconciliation', () => {
    const events: string[] = [];
    const service = new ExecutionJobService();
    service.onChange((job, reason) => events.push(`${reason}:${job.status}`));

    const created = service.create({
      jobId: 'job-1',
      conversationId: 'conv-1',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Fix failing tests',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      workspaceId: 'ws-1',
      workspaceLabel: 'xopc',
      initialStatus: 'running',
      worktreeBranch: 'xopc/coding-12345678',
    });
    expect(created.status).toBe('running');

    // Requesting stop MUST enter cancelling, NOT cancelled
    const cancelling = service.requestCancel('job-1', 'User clicked Stop', 2_000);
    expect(cancelling.status).toBe('cancelling');
    expect(cancelling.cancelReceipt?.confirmed).toBe(false);
    expect(cancelling.cancelPending).toBe(true);

    // If desktop disconnects before confirming stop, job enters unknown with cancelPending=true
    const affected = service.markEndpointDisconnected('mac-1:ep', 3_000);
    expect(affected).toHaveLength(1);
    expect(affected[0]?.status).toBe('unknown');
    expect(affected[0]?.cancelPending).toBe(true);

    // Reconnect reconciles with confirmed cancelReceipt -> transitions cleanly to cancelled
    const reconciled = service.reconcileRemoteSnapshot(
      'job-1',
      {
        status: 'cancelled',
        nextSeq: 5,
        finishedAt: 3_500,
        cancelReceipt: {
          confirmed: true,
          requestedAt: 2_000,
          confirmedAt: 3_500,
          signal: 'SIGTERM',
          exitCode: 143,
        },
      },
      4_000,
    );
    expect(reconciled.status).toBe('cancelled');
    expect(reconciled.cancelReceipt?.confirmed).toBe(true);
    expect(reconciled.cancelPending).toBeUndefined();
    expect(events).toContain('cancel_requested:cancelling');
    expect(events).toContain('cancel_confirmed:cancelled');
  });

  it('supports multiple running <-> awaiting_approval loops, seq dedup, and delivery sub-state', () => {
    const listener = vi.fn();
    const service = new ExecutionJobService();
    service.onChange(listener);

    service.create({
      jobId: 'job-2',
      conversationId: 'conv-2',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Refactor router',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      workspaceId: 'ws-1',
      workspaceLabel: 'xopc',
      initialStatus: 'running',
      worktreeBranch: 'xopc/coding-abcdef12',
    });

    // Approval loop 1
    const waiting1 = service.requestApproval('job-2', {
      approvalId: 'apr-1',
      deviceId: 'mac-1',
      workspaceId: 'ws-1',
      action: 'coding_agent_tool',
      toolName: 'Bash',
      summary: 'pnpm test',
      decision: 'pending',
      requestedAt: 1_000,
    });
    expect(waiting1.status).toBe('awaiting_approval');
    expect(waiting1.pendingApproval?.approvalId).toBe('apr-1');

    const { job: resumed1 } = service.resolveApproval('job-2', 'apr-1', 'approved');
    expect(resumed1.status).toBe('running');
    expect(resumed1.pendingApproval).toBeUndefined();

    expect(() => service.reconcileRemoteSnapshot('job-2', { status: 'running', events: [
      { seq: 0, ts: 2_000, kind: 'tool_start', text: 'Running tests' },
      { seq: 2, ts: 2_500, kind: 'text', text: 'Missing a page' },
    ] })).toThrow('CODING_EVENT_GAP');
    expect(service.get('job-2')).toEqual(resumed1);

    // Complete -> delivery automatically becomes ready_for_review when worktreeBranch/changedFiles exist
    const done = service.reconcileRemoteSnapshot('job-2', {
      status: 'completed',
      summary: 'Refactored router and verified tests.',
      gitDiffStat: ' 3 files changed, 42 insertions(+)',
      changedFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    });
    expect(done.status).toBe('succeeded');
    expect(done.delivery.state).toBe('ready_for_review');
    expect(done.delivery.changedFiles).toHaveLength(3);

    const merged = service.updateDelivery('job-2', { state: 'merged', finalizedAt: 5_000 });
    expect(merged.delivery.state).toBe('merged');
    expect(listener).toHaveBeenCalled();
  });

  it('keeps remote event sequences isolated from internal control-plane events during reconciliation', () => {
    const service = new ExecutionJobService();
    service.create({
      jobId: 'job-seq-1',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Seq isolation test',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      initialStatus: 'running',
    });

    // Control plane emits an internal event at seq=0 (e.g. disconnect notice) BEFORE desktop events arrive
    service.markEndpointDisconnected('mac-1:ep', 1_000);

    // Desktop reconnects and delivers remote events starting at seq=0, 1
    const first = service.reconcileRemoteSnapshot('job-seq-1', {
      status: 'running',
      nextSeq: 2,
      events: [
        { seq: 0, ts: 1_100, kind: 'status', text: 'Desktop started' },
        { seq: 1, ts: 1_200, kind: 'tool_start', text: 'Running tests', toolName: 'Bash' },
      ],
    });
    expect(first.events.map((e) => e.text)).toContain('Desktop started');
    expect(first.events.map((e) => e.text)).toContain('Running tests');
    expect(first.remoteNextSeq).toBe(2);

    // Re-delivering the exact same snapshot is idempotent (no duplicates)
    const second = service.reconcileRemoteSnapshot('job-seq-1', {
      status: 'running',
      nextSeq: 2,
      events: [
        { seq: 0, ts: 1_100, kind: 'status', text: 'Desktop started' },
        { seq: 1, ts: 1_200, kind: 'tool_start', text: 'Running tests', toolName: 'Bash' },
      ],
    });
    expect(second.events).toHaveLength(first.events.length);
  });
});
