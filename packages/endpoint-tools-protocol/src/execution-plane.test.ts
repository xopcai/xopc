import { describe, expect, it } from 'vitest';

import {
  canTransitionExecutionJobStatus,
  desktopCodingDescriptors,
  endpointTaskTargetRequestSchema,
  executionApprovalSchema,
  executionDeviceSchema,
  executionJobSchema,
  isTerminalExecutionJobStatus,
} from './index.js';

describe('execution-plane protocol v1', () => {
  it('validates unified device, workspace, job, and approval schemas', () => {
    const device = executionDeviceSchema.parse({
      deviceId: 'mac-1',
      endpointId: 'mac-1:ep',
      principalId: 'mac-1',
      kind: 'desktop',
      displayName: 'MacBook Pro',
      platform: 'darwin',
      lifecycle: 'online',
      attached: true,
      codingAgents: ['claude', 'codex'],
      capabilities: ['read', 'edit', 'exec', 'coding_agent'],
      workspaces: [
        {
          workspaceId: '11111111-1111-4111-8111-111111111111',
          deviceId: 'mac-1',
          label: 'xopc',
          tier: 'dev_exec',
          allowCodingAgent: true,
          isolateWorktree: true,
          gitBranch: 'main',
        },
      ],
    });
    expect(device.workspaces[0]?.label).toBe('xopc');

    const approval = executionApprovalSchema.parse({
      approvalId: 'apr-1',
      jobId: 'job-1',
      deviceId: 'mac-1',
      workspaceId: '11111111-1111-4111-8111-111111111111',
      action: 'coding_agent_tool',
      toolName: 'Bash',
      summary: 'Run pnpm test',
      decision: 'pending',
      requestedAt: 1_700_000_000_000,
    });

    const job = executionJobSchema.parse({
      jobId: 'job-1',
      conversationId: 'conv-1',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Fix failing unit tests',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      workspaceId: '11111111-1111-4111-8111-111111111111',
      workspaceLabel: 'xopc',
      status: 'awaiting_approval',
      nextSeq: 1,
      events: [{ seq: 0, ts: 1_700_000_000_000, kind: 'status', text: 'Started' }],
      pendingApproval: approval,
      delivery: { state: 'none' },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    });
    expect(job.status).toBe('awaiting_approval');
  });

  it('enforces job state transitions including cancelling receipt and unknown recovery', () => {
    expect(canTransitionExecutionJobStatus('created', 'running')).toBe(true);
    expect(canTransitionExecutionJobStatus('running', 'awaiting_approval')).toBe(true);
    expect(canTransitionExecutionJobStatus('awaiting_approval', 'running')).toBe(true);
    // Running must transition through cancelling before cancelled
    expect(canTransitionExecutionJobStatus('running', 'cancelled')).toBe(false);
    expect(canTransitionExecutionJobStatus('running', 'cancelling')).toBe(true);
    expect(canTransitionExecutionJobStatus('cancelling', 'cancelled')).toBe(true);
    expect(canTransitionExecutionJobStatus('cancelling', 'unknown')).toBe(true);
    // Unknown can reconcile to terminal or active states
    expect(canTransitionExecutionJobStatus('unknown', 'cancelled')).toBe(true);
    expect(canTransitionExecutionJobStatus('unknown', 'succeeded')).toBe(true);
    // Terminal states cannot reopen
    expect(isTerminalExecutionJobStatus('succeeded')).toBe(true);
    expect(isTerminalExecutionJobStatus('cancelled')).toBe(true);
    expect(isTerminalExecutionJobStatus('unknown')).toBe(false);
    expect(canTransitionExecutionJobStatus('succeeded', 'running')).toBe(false);
  });

  it('supports optional workspace binding in endpointTaskTargetRequestSchema and exposes desktop.coding.list', () => {
    const parsed = endpointTaskTargetRequestSchema.parse({
      endpointId: 'mac-1:ep',
      workspaceId: '11111111-1111-4111-8111-111111111111',
      workspaceLabel: 'xopc',
    });
    expect(parsed.workspaceId).toBe('11111111-1111-4111-8111-111111111111');
    expect(desktopCodingDescriptors().map((d) => d.name)).toContain('desktop.coding.list');
  });
});
