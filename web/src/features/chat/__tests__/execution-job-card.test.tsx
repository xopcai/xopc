// @vitest-environment jsdom
import type { ExecutionJob } from '@xopcai/endpoint-tools-protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import * as http from '@/lib/fetch';
import { ExecutionJobCard } from '../messages/execution-job-card';
import * as api from '@/features/endpoint-tools/execution-plane-api';

vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (selector: (s: { language: string }) => unknown) => selector({ language: 'zh' }),
}));

describe('ExecutionJobCard', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const baseJob: ExecutionJob = {
    jobId: 'job-ui-1',
    conversationId: 'conv-1',
    kind: 'coding_agent',
    driver: 'claude',
    title: 'Fix failing tests',
    deviceId: 'mac-1',
    deviceName: 'MacBook Pro',
    endpointId: 'mac-1:ep',
    workspaceId: 'ws-1',
    workspaceLabel: 'xopc',
    status: 'running',
    nextSeq: 3,
    events: [
      { seq: 0, ts: 1000, kind: 'status', text: '创建独立工作目录' },
      { seq: 1, ts: 2000, kind: 'step', text: '分析代码结构' },
      { seq: 2, ts: 3000, kind: 'tool_start', text: '运行测试', toolName: 'Bash' },
    ],
    delivery: { state: 'none', worktreeBranch: 'xopc/coding-12345678' },
    createdAt: 1000,
    updatedAt: 3000,
    startedAt: 1000,
  };

  it('refreshes by authenticated read after an empty invalidation, ignoring event contents', async () => {
    let job = baseJob;
    const read = vi.spyOn(http, 'apiFetch').mockImplementation(async url => {
      if (String(url).endsWith('/compatibility')) {
        return Response.json({ ok: true, payload: { executionPlane: {
          version: 1, minVersion: 1, capabilities: ['execution.plane.v1'], control: true,
        } } });
      }
      return Response.json({ ok: true, payload: { job } });
    });
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}>
      <ExecutionJobCard jobId={baseJob.jobId} />
    </SWRConfig>));
    expect(container.querySelector('[data-execution-job-status="running"]')).toBeTruthy();
    job = { ...baseJob, status: 'succeeded', finishedAt: Date.now(), summary: 'Verified result' };
    await act(async () => dispatchGatewayRealtimeEvent('execution.job.updated', {}));
    expect(container.textContent).toContain('Verified result');
    expect(read.mock.calls.filter(([url]) => String(url).endsWith('/compatibility'))).toHaveLength(1);
    expect(read.mock.calls.filter(([url]) => String(url).endsWith('/jobs/' + job.jobId))).toHaveLength(2);
    await act(async () => dispatchGatewayRealtimeEvent('execution.job.updated', { job: { ...job, summary: 'Untrusted' } }));
    expect(container.textContent).not.toContain('Untrusted');
  });

  function findButtonByText(text: string): HTMLButtonElement {
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    if (!btn) throw new Error(`Button "${text}" not found`);
    return btn;
  }

  it('renders a single structured progress card with stop and details controls', async () => {
    const cancelSpy = vi.spyOn(api, 'cancelExecutionJob').mockResolvedValue({
      ...baseJob,
      status: 'cancelling',
      cancelReceipt: { confirmed: false, requestedAt: 4000 },
    });

    act(() => {
      root.render(<ExecutionJobCard jobId={baseJob.jobId} initialJob={baseJob} />);
    });

    expect(container.textContent).toContain('MacBook Pro');
    expect(container.textContent).toContain('Claude Code');
    expect(container.textContent).toContain('执行中');
    expect(container.textContent).toContain('运行测试');

    await act(async () => {
      findButtonByText('停止').click();
    });
    expect(cancelSpy).toHaveBeenCalledWith('job-ui-1', 'Stopped by user');
  });

  it('shows inline approval buttons when awaiting_approval and delivery actions when ready_for_review', async () => {
    const approveSpy = vi.spyOn(api, 'decideExecutionApproval').mockResolvedValue({
      ...baseJob,
      status: 'running',
    });

    const waitingJob: ExecutionJob = {
      ...baseJob,
      status: 'awaiting_approval',
      pendingApproval: {
        approvalId: 'apr-1',
        jobId: baseJob.jobId,
        deviceId: 'mac-1',
        workspaceId: 'ws-1',
        action: 'coding_agent_tool',
        toolName: 'Bash',
        summary: 'pnpm test',
        decision: 'pending',
        requestedAt: 3500, expiresAt: Date.now() + 60_000,
      },
    };

    act(() => {
      root.render(<ExecutionJobCard jobId={waitingJob.jobId} initialJob={waitingJob} />);
    });
    expect(container.textContent).toContain('等待审批');
    await act(async () => {
      findButtonByText('允许执行').click();
    });
    expect(approveSpy).toHaveBeenCalledWith('job-ui-1', 'apr-1', 'approve');

    const finalizeSpy = vi.spyOn(api, 'finalizeExecutionJob').mockResolvedValue({
      ...baseJob,
      status: 'succeeded',
      delivery: { ...baseJob.delivery, state: 'merged', message: 'Merged.' },
    });
    const doneJob: ExecutionJob = {
      ...baseJob,
      status: 'succeeded',
      finishedAt: 5000,
      delivery: {
        state: 'ready_for_review',
        worktreeBranch: 'xopc/coding-12345678',
        changedFiles: ['src/a.ts', 'src/b.ts'],
      },
    };

    act(() => {
      root.render(<ExecutionJobCard jobId={doneJob.jobId} initialJob={doneJob} />);
    });
    expect(container.textContent).toContain('已完成');
    await act(async () => {
      findButtonByText('合并到当前分支').click();
    });
    expect(finalizeSpy).toHaveBeenCalledWith('job-ui-1', 'merge_to_current');
  });
});
