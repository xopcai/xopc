import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  canTransitionExecutionJobStatus,
  isTerminalExecutionJobStatus,
  type DesktopCodingDriver,
  type ExecutionApproval,
  type ExecutionJob,
  type ExecutionJobCancelReceipt,
  type ExecutionJobDelivery,
  type ExecutionJobEvent,
  type ExecutionJobKind,
  type ExecutionJobStatus,
} from '@xopcai/endpoint-tools-protocol';

const MAX_STORED_EVENTS = 400;
const MAX_RETAINED_JOBS = 200;

export interface ExecutionJobStore {
  get(key: string): ExecutionJob | undefined;
  set(key: string, value: ExecutionJob): unknown;
  delete(key: string): boolean;
  entries(): Iterable<[string, ExecutionJob]>;
}

export interface CreateExecutionJobInput {
  jobId?: string;
  conversationId?: string;
  runId?: string;
  kind: ExecutionJobKind;
  driver?: DesktopCodingDriver;
  title: string;
  deviceId: string;
  deviceName: string;
  endpointId?: string;
  workspaceId?: string;
  workspaceLabel?: string;
  initialStatus?: Extract<ExecutionJobStatus, 'created' | 'running'>;
  worktreeBranch?: string;
  gitBaselineSha?: string;
  now?: number;
}

export interface RemoteCodingSnapshot {
  status: 'running' | 'waiting_permission' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  nextSeq?: number;
  latestSeq?: number;
  hasMore?: boolean;
  events?: Array<{
    seq: number;
    ts: number;
    kind: 'status' | 'text' | 'tool_start' | 'tool_result' | 'permission_request' | 'error';
    text: string;
    toolName?: string;
  }>;
  pendingPermission?: {
    requestId: string;
    argsHash: string;
    expiresAt: number;
    toolName: string;
    summary: string;
  };
  externalSessionId?: string;
  worktreeBranch?: string;
  summary?: string;
  gitDiffStat?: string;
  changedFiles?: string[];
  error?: string;
  finishedAt?: number;
  cancelReceipt?: ExecutionJobCancelReceipt;
}

export type ExecutionJobChangeReason =
  | 'created'
  | 'status'
  | 'events'
  | 'approval_requested'
  | 'approval_resolved'
  | 'cancel_requested'
  | 'cancel_confirmed'
  | 'delivery'
  | 'reconciled';

export type ExecutionJobChangeListener = (job: ExecutionJob, reason: ExecutionJobChangeReason) => void;

function mapRemoteEventKind(
  kind: NonNullable<RemoteCodingSnapshot['events']>[number]['kind'],
): ExecutionJobEvent['kind'] {
  if (kind === 'permission_request') return 'approval_requested';
  return kind;
}

function mapRemoteStatus(
  remoteStatus: RemoteCodingSnapshot['status'],
  hasConfirmedCancel: boolean,
): ExecutionJobStatus {
  if (remoteStatus === 'waiting_permission') return 'awaiting_approval';
  if (remoteStatus === 'completed') return 'succeeded';
  if (remoteStatus === 'cancelled') return hasConfirmedCancel ? 'cancelled' : 'cancelling';
  return remoteStatus;
}

/**
 * Durable control-plane Execution Job ledger (ADR 0005).
 *
 * Persists job state independent of chat WebSocket turns so mobile/web/desktop clients can
 * observe, cancel, approve, and reconcile long-running executions across reconnects.
 */
export class ExecutionJobService {
  private readonly listeners = new Set<ExecutionJobChangeListener>();

  constructor(private readonly store: ExecutionJobStore = new Map<string, ExecutionJob>()) {}

  onChange(listener: ExecutionJobChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(job: ExecutionJob, reason: ExecutionJobChangeReason): void {
    const snapshot = structuredClone(job);
    for (const listener of this.listeners) {
      try {
        listener(snapshot, reason);
      } catch {
        /* isolate listener failures */
      }
    }
  }

  private save(job: ExecutionJob, reason: ExecutionJobChangeReason): ExecutionJob {
    this.store.set(job.jobId, job);
    if (reason === 'created') this.pruneOldTerminalJobs();
    this.emit(job, reason);
    return structuredClone(job);
  }

  private pruneOldTerminalJobs(): void {
    const all = [...this.store.entries()];
    if (all.length <= MAX_RETAINED_JOBS) return;
    const terminal = all
      .filter(([, j]) => isTerminalExecutionJobStatus(j.status) && (!j.delivery.worktreeBranch || j.delivery.finalizedAt))
      .sort((a, b) => (a[1].finishedAt ?? a[1].updatedAt) - (b[1].finishedAt ?? b[1].updatedAt));
    let excess = all.length - MAX_RETAINED_JOBS;
    while (excess > 0 && terminal.length > 0) {
      const oldest = terminal.shift();
      if (oldest) this.store.delete(oldest[0]);
      excess -= 1;
    }
  }

  private appendInternalEvent(
    job: ExecutionJob,
    kind: ExecutionJobEvent['kind'],
    text: string,
    extra?: { toolName?: string; approvalId?: string; ts?: number },
  ): void {
    const evt: ExecutionJobEvent = {
      seq: job.nextSeq,
      ts: extra?.ts ?? Date.now(),
      kind,
      text: text.slice(0, 4_096),
      ...(extra?.toolName ? { toolName: extra.toolName.slice(0, 120) } : {}),
      ...(extra?.approvalId ? { approvalId: extra.approvalId.slice(0, 160) } : {}),
    };
    job.nextSeq += 1;
    job.events.push(evt);
    if (job.events.length > MAX_STORED_EVENTS) {
      job.events.splice(0, job.events.length - MAX_STORED_EVENTS);
    }
  }

  create(input: CreateExecutionJobInput): ExecutionJob {
    const now = input.now ?? Date.now();
    const status = input.initialStatus ?? 'created';
    if (input.jobId && this.store.get(input.jobId)) throw new Error('EXECUTION_JOB_ALREADY_EXISTS');
    const job: ExecutionJob = {
      jobId: input.jobId?.trim() || randomUUID(),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      kind: input.kind,
      ...(input.driver ? { driver: input.driver } : {}),
      title: input.title.trim().slice(0, 240) || 'Execution Job',
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      ...(input.endpointId ? { endpointId: input.endpointId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.workspaceLabel ? { workspaceLabel: input.workspaceLabel } : {}),
      status,
      nextSeq: 0,
      remoteNextSeq: 0,
      events: [],
      delivery: {
        state: 'none',
        ...(input.worktreeBranch ? { worktreeBranch: input.worktreeBranch } : {}),
        ...(input.gitBaselineSha ? { gitBaselineSha: input.gitBaselineSha } : {}),
      },
      createdAt: now,
      updatedAt: now,
      ...(status === 'running' ? { startedAt: now } : {}),
    };
    return this.save(job, 'created');
  }

  get(jobId: string): ExecutionJob | undefined {
    const job = this.store.get(jobId);
    return job ? structuredClone(job) : undefined;
  }

  list(filter?: {
    conversationId?: string;
    status?: ExecutionJobStatus;
    deviceId?: string;
    activeOnly?: boolean;
    limit?: number;
  }): Omit<ExecutionJob, 'events'>[] {
    let items = [...this.store.entries()].map(([, job]) => job);
    if (filter?.conversationId) {
      items = items.filter((j) => j.conversationId === filter.conversationId);
    }
    if (filter?.status) {
      items = items.filter((j) => j.status === filter.status);
    }
    if (filter?.deviceId) {
      items = items.filter((j) => j.deviceId === filter.deviceId);
    }
    if (filter?.activeOnly) {
      items = items.filter((j) => !isTerminalExecutionJobStatus(j.status));
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    const limit = filter?.limit ? Math.max(1, Math.min(200, Math.trunc(filter.limit))) : 50;
    return structuredClone(items.slice(0, limit).map(({ events: _events, ...job }) => job));
  }

  transition(
    jobId: string,
    nextStatus: ExecutionJobStatus,
    patch?: {
      endpointId?: string;
      summary?: string;
      error?: string;
      worktreeBranch?: string;
      gitBaselineSha?: string;
      externalSessionId?: string;
      now?: number;
    },
  ): ExecutionJob {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');
    if (nextStatus === 'cancelled') throw new Error('CANCEL_RECEIPT_REQUIRED');
    if (!canTransitionExecutionJobStatus(job.status, nextStatus)) {
      throw new Error(`INVALID_JOB_TRANSITION:${job.status}->${nextStatus}`);
    }
    const now = patch?.now ?? Date.now();
    job.status = nextStatus;
    job.updatedAt = now;
    if (nextStatus === 'running' && job.startedAt === undefined) job.startedAt = now;
    if (isTerminalExecutionJobStatus(nextStatus) && job.finishedAt === undefined) {
      job.finishedAt = now;
      job.pendingApproval = undefined;
      job.cancelPending = undefined;
    }
    if (patch?.endpointId) job.endpointId = patch.endpointId;
    if (patch?.summary !== undefined) job.summary = patch.summary.slice(0, 16_384);
    if (patch?.error !== undefined) job.error = patch.error.slice(0, 2_000);
    if (patch?.externalSessionId) job.externalSessionId = patch.externalSessionId;
    if (patch?.worktreeBranch) job.delivery.worktreeBranch = patch.worktreeBranch;
    if (patch?.gitBaselineSha) job.delivery.gitBaselineSha = patch.gitBaselineSha;
    return this.save(job, 'status');
  }

  requestApproval(jobId: string, approval: ExecutionApproval, now = Date.now()): ExecutionJob {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');
    if (isTerminalExecutionJobStatus(job.status)) {
      return structuredClone(job);
    }
    if (canTransitionExecutionJobStatus(job.status, 'awaiting_approval')) {
      job.status = 'awaiting_approval';
    }
    job.pendingApproval = { ...approval, jobId, decision: 'pending' };
    job.updatedAt = now;
    this.appendInternalEvent(job, 'approval_requested', approval.summary, {
      toolName: approval.toolName,
      approvalId: approval.approvalId,
      ts: now,
    });
    return this.save(job, 'approval_requested');
  }

  resolveApproval(
    jobId: string,
    approvalId: string,
    decision: 'approved' | 'denied',
    now = Date.now(),
  ): { job: ExecutionJob; approval: ExecutionApproval } {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');
    const pending = job.pendingApproval;
    if (!pending || pending.approvalId !== approvalId) {
      throw new Error('APPROVAL_NOT_FOUND');
    }
    if (pending.expiresAt !== undefined && now >= pending.expiresAt) throw new Error('APPROVAL_EXPIRED');
    const resolved: ExecutionApproval = {
      ...pending,
      decision,
      resolvedAt: now,
    };
    job.pendingApproval = undefined;
    if (job.status === 'awaiting_approval') {
      job.status = 'running';
    }
    job.updatedAt = now;
    this.appendInternalEvent(
      job,
      'approval_resolved',
      `${decision === 'approved' ? 'Approved' : 'Denied'}: ${pending.summary}`,
      { toolName: pending.toolName, approvalId, ts: now },
    );
    const saved = this.save(job, 'approval_resolved');
    return { job: saved, approval: resolved };
  }

  /**
   * Safety Invariant #4: Stopping enters `cancelling` and records an unconfirmed receipt.
   * Only a desktop termination receipt can confirm cancellation.
   */
  requestCancel(jobId: string, reason?: string, now = Date.now()): ExecutionJob {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');
    if (isTerminalExecutionJobStatus(job.status)) {
      return structuredClone(job);
    }
    if (job.cancelPending) return structuredClone(job);
    if (job.status !== 'cancelling') {
      if (!canTransitionExecutionJobStatus(job.status, 'cancelling')) {
        throw new Error(`INVALID_JOB_TRANSITION:${job.status}->cancelling`);
      }
      job.status = 'cancelling';
    }
    job.pendingApproval = undefined;
    job.cancelPending = true;
    job.cancelReceipt = {
      confirmed: false,
      requestedAt: job.cancelReceipt?.requestedAt ?? now,
      ...(reason ? { reason: reason.slice(0, 500) } : {}),
    };
    job.updatedAt = now;
    this.appendInternalEvent(job, 'cancel_requested', reason || 'Stop requested; awaiting device confirmation', { ts: now });
    return this.save(job, 'cancel_requested');
  }

  /**
   * Marks in-flight jobs on a disconnected endpoint as `unknown` so clients never mistake
   * a dropped connection for a confirmed stop or completion.
   */
  markEndpointDisconnected(endpointId: string, now = Date.now()): ExecutionJob[] {
    const affected: ExecutionJob[] = [];
    for (const [, job] of this.store.entries()) {
      if (job.endpointId !== endpointId || (job.kind === 'command' && job.status === 'awaiting_approval')) continue;
      if (isTerminalExecutionJobStatus(job.status) || job.status === 'unknown') continue;
      const wasCancelling = job.status === 'cancelling';
      job.status = 'unknown';
      if (wasCancelling) job.cancelPending = true;
      job.updatedAt = now;
      this.appendInternalEvent(
        job,
        'status',
        wasCancelling
          ? 'Device disconnected before stop receipt was confirmed; awaiting reconnect'
          : 'Device disconnected; job outcome unknown until reconnect',
        { ts: now },
      );
      affected.push(this.save(job, 'reconciled'));
    }
    return affected;
  }

  reconcileRemoteSnapshot(
    jobId: string,
    snapshot: RemoteCodingSnapshot,
    now = Date.now(),
  ): ExecutionJob {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');

    if (isTerminalExecutionJobStatus(job.status)) return structuredClone(job);
    // Validate the entire page before mutating the stored job, including in-memory stores.
    const prevRemoteNextSeq = job.remoteNextSeq ?? 0;
    const incoming = snapshot.events?.filter(e => e.seq >= prevRemoteNextSeq) ?? [];
    const nextRemoteSeq = prevRemoteNextSeq + incoming.length;
    const more = snapshot.hasMore || (snapshot.latestSeq ?? nextRemoteSeq) > nextRemoteSeq;
    if ((more && !incoming.length) || incoming.some((e, i) => e.seq !== prevRemoteNextSeq + i)) {
      throw new Error('CODING_EVENT_GAP');
    }
    for (const e of incoming) this.appendInternalEvent(job, mapRemoteEventKind(e.kind), e.text, e);
    job.remoteNextSeq = nextRemoteSeq;
    if (more) {
      job.updatedAt = now;
      return this.save(job, 'events');
    }

    // Retain the events array by reference. Only new pages can change it.
    const previous = { ...job, delivery: { ...job.delivery } };
    if (snapshot.externalSessionId) job.externalSessionId = snapshot.externalSessionId;
    if (snapshot.summary) job.summary = snapshot.summary.slice(0, 16_384);
    if (snapshot.error) job.error = snapshot.error.slice(0, 2_000);
    if (snapshot.worktreeBranch) job.delivery.worktreeBranch = snapshot.worktreeBranch;
    if (snapshot.gitDiffStat) job.delivery.gitDiffStat = snapshot.gitDiffStat;
    if (snapshot.changedFiles) job.delivery.changedFiles = snapshot.changedFiles;
    if (snapshot.cancelReceipt) {
      job.cancelReceipt = {
        ...snapshot.cancelReceipt,
        requestedAt: job.cancelReceipt?.requestedAt ?? snapshot.cancelReceipt.requestedAt,
      };
    }

    const hasConfirmedCancel = snapshot.cancelReceipt?.confirmed === true;
    const mappedStatus = mapRemoteStatus(snapshot.status, hasConfirmedCancel);

    if (!job.cancelPending && mappedStatus === 'awaiting_approval' && snapshot.pendingPermission) {
      job.pendingApproval = {
        approvalId: snapshot.pendingPermission.requestId,
        argsHash: snapshot.pendingPermission.argsHash,
        expiresAt: snapshot.pendingPermission.expiresAt,
        jobId: job.jobId,
        deviceId: job.deviceId,
        ...(job.workspaceId ? { workspaceId: job.workspaceId } : {}),
        action: 'coding_agent_tool',
        toolName: snapshot.pendingPermission.toolName,
        summary: snapshot.pendingPermission.summary,
        decision: 'pending',
        requestedAt: job.pendingApproval?.approvalId === snapshot.pendingPermission.requestId
          ? job.pendingApproval.requestedAt
          : now,
      };
    } else {
      delete job.pendingApproval;
    }

    if (mappedStatus === 'cancelled') {
      job.status = 'cancelling';
      this.appendInternalEvent(job, 'cancel_confirmed', 'Stopped (confirmed by device)', { ts: now });
    }
    if (job.cancelPending && (mappedStatus === 'running' || mappedStatus === 'awaiting_approval')) {
      job.status = 'cancelling';
    } else if (canTransitionExecutionJobStatus(job.status, mappedStatus)) {
      job.status = mappedStatus;
    }

    if (isTerminalExecutionJobStatus(job.status)) {
      job.finishedAt = job.finishedAt ?? snapshot.finishedAt ?? now;
      job.cancelPending = undefined;
      if (
        job.status === 'succeeded'
        && job.delivery.state === 'none'
        && (job.delivery.worktreeBranch || (job.delivery.changedFiles && job.delivery.changedFiles.length > 0))
      ) {
        job.delivery.state = 'ready_for_review';
      }
    }

    if (!incoming.length && isDeepStrictEqual(previous, job)) return structuredClone(job);
    job.updatedAt = now;
    return this.save(job, mappedStatus === 'cancelled' ? 'cancel_confirmed' : 'reconciled');
  }

  updateDelivery(
    jobId: string,
    patch: Partial<ExecutionJobDelivery>,
    now = Date.now(),
  ): ExecutionJob {
    const job = this.store.get(jobId);
    if (!job) throw new Error('EXECUTION_JOB_NOT_FOUND');
    job.delivery = {
      ...job.delivery,
      ...patch,
    };
    job.updatedAt = now;
    return this.save(job, 'delivery');
  }
}
