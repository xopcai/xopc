import { describe, expect, it, vi } from 'vitest';

import { ExecutionJobService } from '../execution-jobs.js';
import { ExecutionMonitor } from '../execution-monitor.js';
import type { EndpointToolRuntime } from '../runtime.js';

describe('ExecutionMonitor', () => {
  it('records offline cancellation, follows the same principal and retains a confirmed exit on a dropped status read', async () => {
    const jobs = new ExecutionJobService();
    const { jobId } = jobs.create({ kind: 'coding_agent', deviceId: 'mac', deviceName: 'Mac',
      endpointId: 'old', title: 'review', initialStatus: 'running' });
    const endpoints: Array<{ endpointId: string; principalId: string; kind: string }> = [];
    const invoke = vi.fn(async ({ endpointId, toolName }) => {
      expect(endpointId).toBe('new');
      if (toolName === 'desktop.coding.status') throw new Error('Disconnected');
      return { content: [{ type: 'json', value: { ok: true, result: {
        jobId, status: 'cancelled', cancelReceipt: { confirmed: true, requestedAt: 1, confirmedAt: 2 },
      } } }] };
    });
    const monitor = new ExecutionMonitor({
      jobs, registry: { onChange: () => () => {}, list: () => endpoints, getTool: () => ({ revision: 'r1' }) },
      invocations: { invoke },
    } as unknown as EndpointToolRuntime);
    try {
      expect(await monitor.cancel(jobId)).toMatchObject({ status: 'unknown', cancelPending: true });
      expect(invoke).not.toHaveBeenCalled();
      endpoints.push({ endpointId: 'new', principalId: 'mac', kind: 'desktop' });
      await Promise.all([monitor.cancel(jobId), monitor.refresh(jobId)]);
      expect(invoke.mock.calls.map(([req]) => req.toolName)).toEqual(['desktop.coding.control', 'desktop.coding.status']);
      expect(jobs.get(jobId)).toMatchObject({ status: 'cancelled', cancelReceipt: { confirmed: true } });
      expect(jobs.get(jobId)?.events.filter(e => e.kind === 'cancel_requested')).toHaveLength(1);
    } finally {
      monitor.close();
    }
  });

  it('resumes a durable job on the same principal and drains every event page exactly once', async () => {
    const jobs = new ExecutionJobService();
    const { jobId } = jobs.create({ kind: 'coding_agent', deviceId: 'desktop', deviceName: 'Mac',
      endpointId: 'reused', title: 'review', initialStatus: 'running' });
    jobs.markEndpointDisconnected('reused');
    const endpoints = [{ endpointId: 'reused', principalId: 'other', kind: 'desktop' },
      { endpointId: 'new', principalId: 'desktop', kind: 'desktop' }];
    const invoke = vi.fn(async ({ endpointId, arguments: args }) => {
      expect(endpointId).toBe('new');
      const start = args.sinceSeq;
      const events = Array.from({ length: Math.min(100, 120 - start) }, (_, i) => ({
        seq: start + i, text: String(start + i), ts: Date.now(), kind: 'text',
      }));
      return { content: [{ type: 'json', value: { ok: true, result: {
        jobId, status: 'completed', events, nextSeq: 120, latestSeq: 120, hasMore: start === 0,
      } } }] };
    });
    const monitor = new ExecutionMonitor({
      jobs, registry: { onChange: () => () => {}, list: () => endpoints, getTool: () => ({ revision: 'r1' }) },
      invocations: { invoke },
    } as unknown as EndpointToolRuntime);
    try {
      await Promise.all([monitor.refresh(jobId), monitor.refresh(jobId)]);
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(jobs.get(jobId)).toMatchObject({ status: 'succeeded', remoteNextSeq: 120, endpointId: 'new' });
      expect(jobs.get(jobId)?.events.filter(e => e.kind === 'text')).toHaveLength(120);
    } finally {
      monitor.close();
    }
  });
});
