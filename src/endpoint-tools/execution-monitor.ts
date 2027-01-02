import { randomUUID } from 'node:crypto';
import { isTerminalExecutionJobStatus, type ExecutionJob } from '@xopcai/endpoint-tools-protocol';

import { createLogger } from '../utils/logger.js';
import type { RemoteCodingSnapshot } from './execution-jobs.js';
import type { EndpointToolRuntime } from './runtime.js';

const log = createLogger('ExecutionMonitor');
type Runtime = Pick<EndpointToolRuntime, 'registry' | 'invocations' | 'jobs'>;

export function jobEndpoint(runtime: Runtime, job: ExecutionJob): string | undefined {
  const matches = runtime.registry.list().filter(ep => ep.kind === 'desktop' && ep.principalId === job.deviceId);
  return matches.find(ep => ep.endpointId === job.endpointId)?.endpointId
    ?? (matches.length === 1 ? matches[0]?.endpointId : undefined);
}

/** One reader per durable job. A reconnect never reissues the original write. */
export class ExecutionMonitor {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly active = new Map<string, Promise<void>>();
  private readonly abort = new AbortController();
  private readonly unsubscribe: Array<() => void>;

  constructor(private readonly runtime: Runtime) {
    this.unsubscribe = [
      runtime.jobs.onChange((job, reason) => {
        if (job.kind !== 'coding_agent') return;
        if (isTerminalExecutionJobStatus(job.status)) this.clear(job.jobId);
        else if (reason === 'status' || reason === 'approval_resolved') {
          this.schedule(job.jobId, 0);
        }
      }),
      runtime.registry.onChange(id => {
        const ep = runtime.registry.get(id);
        if (ep?.kind !== 'desktop' || !runtime.registry.getTool(id, 'desktop.coding.status')) return;
        for (const job of runtime.jobs.list({ deviceId: ep.principalId, activeOnly: true, limit: 200 })) {
          if (job.kind === 'coding_agent') this.schedule(job.jobId, 0);
        }
      }),
    ];
  }

  private clear(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private schedule(id: string, delay: number): void {
    if (this.abort.signal.aborted) return;
    this.clear(id);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.refresh(id);
    }, delay);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  async cancel(id: string, reason?: string): Promise<ExecutionJob> {
    const { jobs } = this.runtime;
    const job = jobs.requestCancel(id, reason);
    if (!job.cancelPending) return job;
    await this.refresh(id);
    return jobs.get(id) ?? job;
  }

  refresh(id: string): Promise<void> {
    const active = this.active.get(id);
    if (active) return active;
    this.clear(id);
    const work = this.read(id).catch(err => {
      if (this.abort.signal.aborted) return;
      const job = this.runtime.jobs.get(id);
      if (!job || isTerminalExecutionJobStatus(job.status)) return;
      if (job.status !== 'unknown') {
        log.warn({ err, jobId: id }, 'Desktop task status unavailable');
        this.runtime.jobs.transition(id, 'unknown');
      }
      if (jobEndpoint(this.runtime, job)) this.schedule(id, 10_000);
    }).finally(() => this.active.delete(id));
    this.active.set(id, work);
    return work;
  }

  private async read(id: string): Promise<void> {
    const { jobs, registry, invocations } = this.runtime;
    let stopped: RemoteCodingSnapshot | undefined;
    for (let page = 0; page < 10 && !this.abort.signal.aborted; page++) {
      const job = jobs.get(id);
      if (!job || job.kind !== 'coding_agent' || isTerminalExecutionJobStatus(job.status)) return;
      const endpointId = jobEndpoint(this.runtime, job);
      if (!endpointId) {
        if (job.status !== 'unknown') jobs.transition(id, 'unknown');
        return;
      }
      if (job.endpointId !== endpointId) jobs.transition(id, job.status, { endpointId, now: job.updatedAt });
      const invoke = async (toolName: string, args: Record<string, unknown>) => {
        const tool = registry.getTool(endpointId, toolName);
        if (!tool) throw new Error('DEVICE_OFFLINE');
        const res = await invocations.invoke({
          endpointId, toolCallId: 'monitor-' + randomUUID(), toolName, descriptorRevision: tool.revision,
          arguments: { jobId: id, ...args }, signal: this.abort.signal,
        });
        const first = res.content[0];
        const body = first?.type === 'json' ? first.value as { ok: boolean; result?: RemoteCodingSnapshot & { jobId: string } } : null;
        if (!body?.ok || body.result?.jobId !== id) throw new Error('CODING_SNAPSHOT_UNAVAILABLE');
        return body.result;
      };
      // Stop before draining the backlog. Desktop control is idempotent on a reconnect.
      if (job.cancelPending && !stopped && (job.status === 'unknown' || !job.cancelReceipt?.signal)) {
        stopped = await invoke('desktop.coding.control', { action: 'cancel' });
        if (stopped.status === 'unknown') {
          if (job.status !== 'unknown') jobs.transition(id, 'unknown');
          return;
        }
      }
      const remote = await invoke('desktop.coding.status', { sinceSeq: job.remoteNextSeq ?? 0 }).catch(err => {
        // Retain proof of exit even when the connection drops before the final journal read.
        if (stopped?.status === 'cancelled' && stopped.cancelReceipt?.confirmed) return stopped;
        throw err;
      });
      if (this.abort.signal.aborted) return;
      const current = jobs.get(id);
      if (!current || isTerminalExecutionJobStatus(current.status)) return;
      if (stopped?.cancelReceipt?.confirmed && remote === stopped) {
        jobs.reconcileRemoteSnapshot(id, stopped);
        return;
      }
      if (current.updatedAt !== job.updatedAt || current.status !== job.status || jobEndpoint(this.runtime, current) !== endpointId) {
        this.schedule(id, 250);
        return;
      }
      const updated = jobs.reconcileRemoteSnapshot(id, remote);
      if (remote.hasMore || (remote.latestSeq ?? 0) > (updated.remoteNextSeq ?? 0)) continue;
      if (!isTerminalExecutionJobStatus(updated.status) && remote.status !== 'unknown') {
        this.schedule(id, updated.status === 'awaiting_approval' ? 5000 : 1500);
      }
      return;
    }
    this.schedule(id, 100);
  }

  close(): void {
    this.abort.abort();
    for (const off of this.unsubscribe) off();
    for (const id of this.timers.keys()) this.clear(id);
  }
}
