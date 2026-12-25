import {
  commandRegistry,
  type CommandRegistry,
  type CommandResult,
  type CommandStatus,
} from '../commands/command-registry.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { resolveGlobalSingleton } from '../../utils/global-singleton.js';

export type AsyncHandleKind = 'command' | 'subagent';
export type AsyncHandleStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'interrupted';

export interface AsyncHandleSnapshot {
  id: string;
  owner: string;
  kind: AsyncHandleKind;
  label: string;
  status: AsyncHandleStatus;
  createdAtMs: number;
  updatedAtMs: number;
  completedAtMs?: number;
  durationMs: number;
  detached: boolean;
  acknowledged: boolean;
  dismissed?: boolean;
  summary?: string;
  error?: string;
  details?: Record<string, unknown>;
}

export interface SessionAsyncHandlesSnapshot {
  conversationId: string;
  activeCount: number;
  running: AsyncHandleSnapshot[];
  interrupted: AsyncHandleSnapshot[];
  recentSettled: AsyncHandleSnapshot[];
}

export interface AsyncHandleRegistryOptions {
  persist?: boolean;
}

export interface RegisterAsyncHandleInput {
  id: string;
  owner: string;
  kind: AsyncHandleKind;
  label: string;
  createdAtMs?: number;
  detached?: boolean;
  details?: Record<string, unknown>;
  getSnapshot?: () => Partial<AsyncHandleSnapshot> | undefined;
  cancel?: () => Promise<AsyncHandleSnapshot | undefined>;
}

export interface WaitAsyncOptions {
  handleIds?: string[];
  wakeOn?: 'any' | 'all';
  timeoutMs?: number;
  signal?: AbortSignal;
  yieldSignal?: AbortSignal;
}

export type WaitAsyncWakeReason =
  | 'completed'
  | 'all_completed'
  | 'timeout'
  | 'steered'
  | 'no_running_handles';

export interface WaitAsyncResult {
  wakeReason: WaitAsyncWakeReason;
  elapsedMs: number;
  settled: AsyncHandleSnapshot[];
  running: AsyncHandleSnapshot[];
  missing?: string[];
}

export type AsyncHandleChangeListener = (owner: string, handle: AsyncHandleSnapshot) => void;
export type AsyncHandleWakeupListener = (owner: string, handle: AsyncHandleSnapshot) => void;

const MAX_SETTLED_PER_OWNER = 50;
const MAX_PERSISTED_SETTLED_PER_OWNER = 500;
const PERSISTED_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_WAIT_TIMEOUT_MS = 120_000;
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const SUMMARY_TAIL_CHARS = 1_500;

interface HandleEntry {
  snapshot: AsyncHandleSnapshot;
  getSnapshot?: () => Partial<AsyncHandleSnapshot> | undefined;
  cancel?: () => Promise<AsyncHandleSnapshot | undefined>;
  waiters: Set<() => void>;
}

interface OwnerWaiter {
  targetIds?: ReadonlySet<string>;
  onUpdate: () => void;
}

export function isTerminalAsyncStatus(
  status: AsyncHandleStatus,
): status is Exclude<AsyncHandleStatus, 'running'> {
  return status !== 'running';
}

export function mapCommandStatusToAsyncStatus(status: CommandStatus): AsyncHandleStatus {
  return status === 'success' ? 'completed' : status;
}

function summarizeCommandResult(result: CommandResult): string {
  const parts: string[] = [];
  if (result.status === 'running') {
    parts.push(`Command running: ${result.command}`);
  } else if (result.timedOut || result.status === 'timed_out') {
    parts.push(`Command timed out after ${Math.round(result.durationMs / 1000)}s: ${result.command}`);
  } else if (result.status === 'cancelled') {
    parts.push(`Command cancelled: ${result.command}`);
  } else if (result.status === 'interrupted') {
    parts.push(`Command interrupted: ${result.command}`);
  } else {
    parts.push(`Command exited with code ${result.exitCode ?? 'unknown'}: ${result.command}`);
  }
  const output = result.aggregatedOutput.trim();
  if (output) {
    const tail = output.length > SUMMARY_TAIL_CHARS
      ? `…${output.slice(-SUMMARY_TAIL_CHARS)}`
      : output;
    parts.push(tail);
  }
  if (result.logPath) {
    parts.push(`Log: ${result.logPath}${result.logTruncated ? ' (truncated)' : ''}`);
  }
  return parts.join('\n');
}

export function commandResultToAsyncHandleSnapshot(
  owner: string,
  result: CommandResult,
  options?: { detached?: boolean; acknowledged?: boolean },
): AsyncHandleSnapshot {
  const status = mapCommandStatusToAsyncStatus(result.status);
  const terminal = isTerminalAsyncStatus(status);
  const now = Date.now();
  return {
    id: result.id,
    owner,
    kind: 'command',
    label: result.command.length > 120 ? `${result.command.slice(0, 117)}...` : result.command,
    status,
    createdAtMs: result.createdAtMs,
    updatedAtMs: now,
    ...(terminal ? { completedAtMs: result.createdAtMs + result.durationMs } : {}),
    durationMs: result.durationMs,
    detached: options?.detached ?? true,
    acknowledged: options?.acknowledged ?? false,
    summary: summarizeCommandResult(result),
    ...(status === 'failed' || status === 'timed_out' || status === 'interrupted'
      ? { error: result.stderr.trim().slice(-500) || `Command ${status} (exit ${result.exitCode ?? 'unknown'})` }
      : {}),
    details: {
      id: result.id,
      command: result.command,
      cwd: result.cwd,
      status: result.status,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      logPath: result.logPath,
      logTruncated: result.logTruncated,
      stdout: result.stdout,
      stderr: result.stderr,
      aggregatedOutput: result.aggregatedOutput,
    },
  };
}

/**
 * Unified process-local registry for asynchronous execution handles (shell commands,
 * background subagents, and future async tools). Provides event-driven waiting,
 * cancellation, acknowledgement deduplication, and completion wakeup hooks.
 */
export class AsyncHandleRegistry {
  private readonly entries = new Map<string, HandleEntry>();
  private readonly activeConsumers = new Map<string, number>();
  private readonly ownerWaiters = new Map<string, Set<OwnerWaiter>>();
  private readonly changeListeners = new Set<AsyncHandleChangeListener>();
  private readonly wakeupListeners = new Set<AsyncHandleWakeupListener>();
  private readonly persistedPrunedAt = new Map<string, number>();
  private readonly dismissedMemory = new Map<string, Set<string>>();
  private readonly unsubscribeCommands?: () => void;
  private readonly persist: boolean;

  constructor(private readonly commands?: CommandRegistry, options?: AsyncHandleRegistryOptions) {
    this.persist = options?.persist ?? true;
    if (commands) {
      this.unsubscribeCommands = commands.onComplete((owner, result) => {
        this.handleCommandCompleted(owner, result);
      });
    }
  }

  onChanged(listener: AsyncHandleChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /**
   * Fires asynchronously (on a microtask) when a detached handle settles and has NOT
   * already been consumed/acknowledged by an active `wait()` call or explicit poll.
   */
  onUnacknowledgedSettled(listener: AsyncHandleWakeupListener): () => void {
    this.wakeupListeners.add(listener);
    return () => {
      this.wakeupListeners.delete(listener);
    };
  }

  register(input: RegisterAsyncHandleInput): AsyncHandleSnapshot {
    const now = Date.now();
    const snapshot: AsyncHandleSnapshot = {
      id: input.id,
      owner: input.owner,
      kind: input.kind,
      label: input.label,
      status: 'running',
      createdAtMs: input.createdAtMs ?? now,
      updatedAtMs: now,
      durationMs: 0,
      detached: input.detached ?? true,
      acknowledged: false,
      ...(input.details ? { details: input.details } : {}),
    };
    const entry: HandleEntry = {
      snapshot,
      getSnapshot: input.getSnapshot,
      cancel: input.cancel,
      waiters: new Set(),
    };
    this.entries.set(input.id, entry);
    this.persistSubagentSnapshot(snapshot);
    this.prunePersistedSubagents(input.owner);
    this.emitChanged(input.owner, this.materialize(entry));
    return this.materialize(entry);
  }

  trackCommand(
    owner: string,
    result: CommandResult,
    options?: { detached?: boolean; acknowledged?: boolean },
  ): AsyncHandleSnapshot {
    const existing = this.entries.get(result.id);
    const live = this.commands?.get(owner, result.id) ?? result;
    const snap = commandResultToAsyncHandleSnapshot(owner, live, {
      detached: options?.detached ?? existing?.snapshot.detached ?? true,
      acknowledged: options?.acknowledged ?? existing?.snapshot.acknowledged ?? false,
    });
    if (existing && existing.snapshot.owner === owner) {
      const wasRunning = existing.snapshot.status === 'running';
      existing.snapshot = { ...existing.snapshot, ...snap };
      if (wasRunning && isTerminalAsyncStatus(existing.snapshot.status)) {
        this.notifySettlement(existing);
      } else {
        this.emitChanged(owner, this.materialize(existing));
      }
      return this.materialize(existing);
    }
    const entry: HandleEntry = {
      snapshot: snap,
      getSnapshot: () => {
        const current = this.commands?.get(owner, result.id);
        return current
          ? commandResultToAsyncHandleSnapshot(owner, current, {
              detached: entry.snapshot.detached,
              acknowledged: entry.snapshot.acknowledged,
            })
          : undefined;
      },
      cancel: async () => {
        const cancelled = await this.commands?.cancel(owner, result.id);
        if (!cancelled) return undefined;
        const cancelledSnap = commandResultToAsyncHandleSnapshot(owner, cancelled, {
          detached: entry.snapshot.detached,
          acknowledged: true,
        });
        return this.settle(owner, result.id, {
          status: isTerminalAsyncStatus(cancelledSnap.status) ? cancelledSnap.status : 'cancelled',
          summary: cancelledSnap.summary,
          error: cancelledSnap.error,
          details: cancelledSnap.details,
          durationMs: cancelled.durationMs,
          acknowledged: true,
        });
      },
      waiters: new Set(),
    };
    this.entries.set(result.id, entry);
    this.pruneSettled(owner);
    if (isTerminalAsyncStatus(snap.status)) {
      this.notifySettlement(entry);
    } else {
      this.emitChanged(owner, this.materialize(entry));
    }
    return this.materialize(entry);
  }

  markDetached(owner: string, id: string, detached = true): AsyncHandleSnapshot | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.snapshot.owner !== owner) return undefined;
    entry.snapshot = { ...entry.snapshot, detached, updatedAtMs: Date.now() };
    this.persistSubagentSnapshot(entry.snapshot);
    const materialized = this.materialize(entry);
    this.emitChanged(owner, materialized);
    return materialized;
  }

  updateProgress(
    owner: string,
    id: string,
    patch: { summary?: string; details?: Record<string, unknown> },
  ): AsyncHandleSnapshot | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.snapshot.owner !== owner || entry.snapshot.status !== 'running') return undefined;
    const now = Date.now();
    entry.snapshot = {
      ...entry.snapshot,
      updatedAtMs: now,
      durationMs: Math.max(0, now - entry.snapshot.createdAtMs),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.details !== undefined ? { details: { ...entry.snapshot.details, ...patch.details } } : {}),
    };
    this.persistSubagentSnapshot(entry.snapshot);
    const materialized = this.materialize(entry);
    this.emitChanged(owner, materialized);
    return materialized;
  }

  settle(
    owner: string,
    id: string,
    update: {
      status: Exclude<AsyncHandleStatus, 'running'>;
      summary?: string;
      error?: string;
      details?: Record<string, unknown>;
      durationMs?: number;
      acknowledged?: boolean;
    },
  ): AsyncHandleSnapshot | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.snapshot.owner !== owner) return undefined;
    if (isTerminalAsyncStatus(entry.snapshot.status)) {
      if (update.acknowledged) {
        entry.snapshot.acknowledged = true;
        this.persistSubagentSnapshot(entry.snapshot);
      }
      return this.materialize(entry);
    }
    const now = Date.now();
    entry.snapshot = {
      ...entry.snapshot,
      status: update.status,
      updatedAtMs: now,
      completedAtMs: now,
      durationMs: update.durationMs ?? Math.max(0, now - entry.snapshot.createdAtMs),
      acknowledged: update.acknowledged ?? entry.snapshot.acknowledged,
      ...(update.summary !== undefined ? { summary: update.summary } : {}),
      ...(update.error !== undefined ? { error: update.error } : {}),
      ...(update.details !== undefined ? { details: update.details } : {}),
    };
    this.persistSubagentSnapshot(entry.snapshot);
    this.pruneSettled(owner);
    this.prunePersistedSubagents(owner);
    this.notifySettlement(entry);
    return this.materialize(entry);
  }

  acknowledge(owner: string, ids: readonly string[]): void {
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (entry && entry.snapshot.owner === owner) {
        entry.snapshot = { ...entry.snapshot, acknowledged: true };
        this.persistSubagentSnapshot(entry.snapshot);
      }
    }
  }

  /**
   * Mark handle(s) as actively awaited by an external consumer (such as `exec_command` `action="wait"`)
   * so completion wakeup is suppressed while the consumer receives the result directly.
   * If a handle settles while held and is released without acknowledgement, wakeup flushes.
   */
  beginConsuming(owner: string, ids: readonly string[]): () => void {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      this.activeConsumers.set(id, (this.activeConsumers.get(id) ?? 0) + 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const id of unique) {
        const next = (this.activeConsumers.get(id) ?? 0) - 1;
        if (next <= 0) this.activeConsumers.delete(id);
        else this.activeConsumers.set(id, next);
        if (next <= 0) {
          const entry = this.entries.get(id);
          if (
            entry
            && entry.snapshot.owner === owner
            && entry.snapshot.detached
            && !entry.snapshot.acknowledged
            && isTerminalAsyncStatus(entry.snapshot.status)
          ) {
            this.scheduleWakeup(entry);
          }
        }
      }
    };
  }

  get(owner: string, id: string): AsyncHandleSnapshot | undefined {
    const entry = this.entries.get(id);
    if (entry) {
      return entry.snapshot.owner === owner ? this.withDismissed(owner, this.materialize(entry)) : undefined;
    }
    const persisted = this.readPersistedSubagent(owner, id);
    if (persisted) {
      return this.withDismissed(owner, persisted);
    }
    const cmd = this.commands?.get(owner, id);
    return cmd
      ? this.withDismissed(owner, commandResultToAsyncHandleSnapshot(owner, cmd, { detached: true, acknowledged: true }))
      : undefined;
  }

  list(owner: string, options?: { status?: 'running' | 'settled' | 'all' }): AsyncHandleSnapshot[] {
    const filter = options?.status ?? 'all';
    const byId = new Map<string, AsyncHandleSnapshot>();
    for (const entry of this.entries.values()) {
      if (entry.snapshot.owner !== owner) continue;
      byId.set(entry.snapshot.id, this.withDismissed(owner, this.materialize(entry)));
    }
    for (const persisted of this.listPersistedSubagents(owner)) {
      if (!byId.has(persisted.id)) {
        byId.set(persisted.id, this.withDismissed(owner, persisted));
      }
    }
    if (this.commands) {
      for (const cmd of this.commands.list(owner)) {
        if (!byId.has(cmd.id)) {
          byId.set(
            cmd.id,
            this.withDismissed(owner, commandResultToAsyncHandleSnapshot(owner, cmd, { detached: true, acknowledged: true })),
          );
        }
      }
    }
    return [...byId.values()]
      .filter((item) => {
        if (filter === 'running') return item.status === 'running';
        if (filter === 'settled') return isTerminalAsyncStatus(item.status);
        return true;
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 50);
  }

  listRunning(owner: string): AsyncHandleSnapshot[] {
    return this.list(owner, { status: 'running' });
  }

  listInterrupted(owner: string): AsyncHandleSnapshot[] {
    return this.list(owner, { status: 'settled' })
      .filter((item) => item.status === 'interrupted' && !item.dismissed);
  }

  snapshotForSession(conversationId: string): SessionAsyncHandlesSnapshot {
    const all = this.list(conversationId);
    const running = all.filter((item) => item.status === 'running');
    const interrupted = all.filter((item) => item.status === 'interrupted' && !item.dismissed);
    const recentSettled = all
      .filter((item) => isTerminalAsyncStatus(item.status) && item.status !== 'interrupted')
      .slice(0, 5);
    return {
      conversationId,
      activeCount: running.length,
      running,
      interrupted,
      recentSettled,
    };
  }

  dismiss(owner: string, id: string): AsyncHandleSnapshot | undefined {
    const existing = this.get(owner, id);
    if (!existing || existing.status === 'running') return existing;
    const entry = this.entries.get(id);
    if (entry && entry.snapshot.owner === owner) {
      entry.snapshot = { ...entry.snapshot, dismissed: true, acknowledged: true };
      this.persistSubagentSnapshot(entry.snapshot);
    } else if (existing.kind === 'subagent') {
      this.persistSubagentSnapshot({ ...existing, dismissed: true, acknowledged: true });
    }
    this.recordDismissed(owner, id);
    const next = { ...existing, dismissed: true, acknowledged: true };
    this.emitChanged(owner, next);
    return next;
  }

  listUnacknowledgedSettled(owner: string): AsyncHandleSnapshot[] {
    const result: AsyncHandleSnapshot[] = [];
    for (const entry of this.entries.values()) {
      if (
        entry.snapshot.owner === owner
        && entry.snapshot.detached
        && !entry.snapshot.acknowledged
        && isTerminalAsyncStatus(entry.snapshot.status)
      ) {
        result.push(this.materialize(entry));
      }
    }
    return result.sort((a, b) => (a.completedAtMs ?? a.updatedAtMs) - (b.completedAtMs ?? b.updatedAtMs));
  }

  async cancel(owner: string, id: string): Promise<AsyncHandleSnapshot | undefined> {
    const entry = this.entries.get(id);
    if (entry && entry.snapshot.owner === owner) {
      if (isTerminalAsyncStatus(entry.snapshot.status)) {
        entry.snapshot.acknowledged = true;
        return this.materialize(entry);
      }
      if (entry.cancel) {
        const cancelled = await entry.cancel();
        if (cancelled) {
          this.acknowledge(owner, [id]);
          return cancelled;
        }
      }
      return this.settle(owner, id, { status: 'cancelled', acknowledged: true });
    }
    const cmd = await this.commands?.cancel(owner, id);
    return cmd ? commandResultToAsyncHandleSnapshot(owner, cmd, { detached: true, acknowledged: true }) : undefined;
  }

  /**
   * Event-driven wait for one, several, or all running async handles owned by `owner`.
   * Resolves immediately on completion, user steer (`yieldSignal`), or timeout.
   * Rejects on hard run abort (`signal`).
   */
  async wait(owner: string, options: WaitAsyncOptions = {}): Promise<WaitAsyncResult> {
    const startedAt = Date.now();
    options.signal?.throwIfAborted();
    const wakeOn = options.wakeOn ?? 'any';
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(0, Number.isFinite(options.timeoutMs) ? Math.floor(options.timeoutMs!) : DEFAULT_WAIT_TIMEOUT_MS),
    );
    const requestedIds = options.handleIds?.length
      ? [...new Set(options.handleIds.map((id) => id.trim()).filter(Boolean))]
      : undefined;

    const inspectTargets = (): {
      settled: AsyncHandleSnapshot[];
      running: AsyncHandleSnapshot[];
      missing: string[];
    } => {
      const settled: AsyncHandleSnapshot[] = [];
      const running: AsyncHandleSnapshot[] = [];
      const missing: string[] = [];
      if (requestedIds) {
        for (const id of requestedIds) {
          const snap = this.get(owner, id);
          if (!snap) {
            missing.push(id);
          } else if (snap.status === 'running') {
            running.push(snap);
          } else {
            settled.push(snap);
          }
        }
      } else {
        for (const snap of this.list(owner)) {
          if (snap.status === 'running') {
            running.push(snap);
          } else if (snap.detached && !snap.acknowledged) {
            settled.push(snap);
          }
        }
      }
      return { settled, running, missing };
    };

    const buildResult = (wakeReason: WaitAsyncWakeReason): WaitAsyncResult => {
      const state = inspectTargets();
      if (state.settled.length > 0) {
        this.acknowledge(owner, state.settled.map((item) => item.id));
      }
      return {
        wakeReason,
        elapsedMs: Date.now() - startedAt,
        settled: state.settled.map((item) => ({ ...item, acknowledged: true })),
        running: state.running,
        ...(state.missing.length > 0 ? { missing: state.missing } : {}),
      };
    };

    const initial = inspectTargets();
    if (wakeOn === 'any' && initial.settled.length > 0) {
      return buildResult(initial.running.length === 0 ? 'all_completed' : 'completed');
    }
    if (initial.running.length === 0) {
      return buildResult(initial.settled.length > 0 ? 'all_completed' : 'no_running_handles');
    }
    if (options.yieldSignal?.aborted) {
      return buildResult('steered');
    }
    if (timeoutMs === 0) {
      return buildResult('timeout');
    }

    // Snapshot the running target IDs so `wakeOn: 'all'` knows the exact set we're waiting on.
    const trackedIds = new Set(requestedIds ?? initial.running.map((item) => item.id));
    const isSatisfied = (): WaitAsyncWakeReason | undefined => {
      let runningCount = 0;
      let settledCount = 0;
      for (const id of trackedIds) {
        const snap = this.get(owner, id);
        if (!snap) continue;
        if (snap.status === 'running') runningCount += 1;
        else settledCount += 1;
      }
      if (runningCount === 0) return settledCount > 0 ? 'all_completed' : 'no_running_handles';
      if (wakeOn === 'any' && settledCount > 0) return 'completed';
      return undefined;
    };

    return await new Promise<WaitAsyncResult>((resolve, reject) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const waiter: OwnerWaiter = {
        targetIds: trackedIds,
        onUpdate: () => {
          const reason = isSatisfied();
          if (reason) finish(() => resolve(buildResult(reason)));
        },
      };

      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        options.yieldSignal?.removeEventListener('abort', onYield);
        const set = this.ownerWaiters.get(owner);
        set?.delete(waiter);
        if (set && set.size === 0) this.ownerWaiters.delete(owner);
        for (const id of trackedIds) {
          this.entries.get(id)?.waiters.delete(waiter.onUpdate);
        }
      };

      const finish = (cb: () => void) => {
        if (finished) return;
        finished = true;
        cleanup();
        cb();
      };

      const onAbort = () => finish(() => reject(options.signal?.reason ?? new Error('Aborted')));
      const onYield = () => {
        if (options.signal?.aborted) {
          onAbort();
          return;
        }
        finish(() => resolve(buildResult('steered')));
      };

      let set = this.ownerWaiters.get(owner);
      if (!set) {
        set = new Set();
        this.ownerWaiters.set(owner, set);
      }
      set.add(waiter);
      for (const id of trackedIds) {
        this.entries.get(id)?.waiters.add(waiter.onUpdate);
      }

      options.signal?.addEventListener('abort', onAbort, { once: true });
      options.yieldSignal?.addEventListener('abort', onYield, { once: true });
      timer = setTimeout(() => finish(() => resolve(buildResult('timeout'))), timeoutMs);
      timer.unref?.();

      // Re-check immediately after registering listeners to close any registration race.
      const readyNow = isSatisfied();
      if (readyNow) {
        finish(() => resolve(buildResult(readyNow)));
      }
    });
  }

  async shutdown(): Promise<void> {
    this.unsubscribeCommands?.();
    const running = [...this.entries.values()].filter((entry) => entry.snapshot.status === 'running');
    await Promise.allSettled(running.map((entry) => this.cancel(entry.snapshot.owner, entry.snapshot.id)));
  }

  private handleCommandCompleted(owner: string, result: CommandResult): void {
    const existing = this.entries.get(result.id);
    if (!existing || existing.snapshot.owner !== owner) {
      return;
    }
    const snap = commandResultToAsyncHandleSnapshot(owner, result, {
      detached: existing.snapshot.detached,
      acknowledged: existing.snapshot.acknowledged,
    });
    this.settle(owner, result.id, {
      status: isTerminalAsyncStatus(snap.status) ? snap.status : 'completed',
      summary: snap.summary,
      error: snap.error,
      details: snap.details,
      durationMs: result.durationMs,
      acknowledged: existing.snapshot.acknowledged,
    });
  }

  private materialize(entry: HandleEntry): AsyncHandleSnapshot {
    if (entry.snapshot.status === 'running' && entry.getSnapshot) {
      try {
        const dynamic = entry.getSnapshot();
        if (dynamic) {
          const merged: AsyncHandleSnapshot = {
            ...entry.snapshot,
            ...dynamic,
            detached: entry.snapshot.detached,
            acknowledged: entry.snapshot.acknowledged,
          };
          if (merged.status === 'running') {
            merged.durationMs = Math.max(0, Date.now() - merged.createdAtMs);
          }
          return merged;
        }
      } catch {
        // Fall back to last cached snapshot.
      }
    }
    const now = Date.now();
    return {
      ...entry.snapshot,
      ...(entry.snapshot.status === 'running'
        ? { durationMs: Math.max(0, now - entry.snapshot.createdAtMs) }
        : {}),
    };
  }

  private notifySettlement(entry: HandleEntry): void {
    const owner = entry.snapshot.owner;
    // Notify active wait() listeners synchronously first so they can consume and acknowledge.
    for (const notify of [...entry.waiters]) {
      try {
        notify();
      } catch {
        // Ignore waiter callback errors.
      }
    }
    const waiters = this.ownerWaiters.get(owner);
    if (waiters) {
      for (const waiter of [...waiters]) {
        if (!waiter.targetIds || waiter.targetIds.has(entry.snapshot.id)) {
          try {
            waiter.onUpdate();
          } catch {
            // Ignore waiter callback errors.
          }
        }
      }
    }
    this.emitChanged(owner, this.materialize(entry));
    this.scheduleWakeup(entry);
  }

  private scheduleWakeup(entry: HandleEntry): void {
    const owner = entry.snapshot.owner;
    // Defer external wakeup listeners to a microtask so any waiter/consumer that
    // received this settlement has already marked it acknowledged.
    queueMicrotask(() => {
      if (this.activeConsumers.has(entry.snapshot.id)) return;
      if (!entry.snapshot.detached || entry.snapshot.acknowledged) return;
      const latest = this.materialize(entry);
      if (!latest.detached || latest.acknowledged) return;
      for (const listener of this.wakeupListeners) {
        try {
          listener(owner, latest);
        } catch {
          // Wakeup listeners must not break settlement.
        }
      }
    });
  }

  private emitChanged(owner: string, snapshot: AsyncHandleSnapshot): void {
    for (const listener of this.changeListeners) {
      try {
        listener(owner, snapshot);
      } catch {
        // Change listeners must not break handle lifecycle.
      }
    }
  }

  private pruneSettled(owner: string): void {
    const settled = [...this.entries.values()]
      .filter((entry) => entry.snapshot.owner === owner && isTerminalAsyncStatus(entry.snapshot.status))
      .sort((a, b) => (b.snapshot.completedAtMs ?? b.snapshot.updatedAtMs) - (a.snapshot.completedAtMs ?? a.snapshot.updatedAtMs));
    for (const entry of settled.slice(MAX_SETTLED_PER_OWNER)) {
      this.entries.delete(entry.snapshot.id);
    }
  }

  private subagentStore(owner: string): DurableState<AsyncHandleSnapshot> | undefined {
    if (!this.persist || !isXopcDatabaseOpen()) return undefined;
    return new DurableState<AsyncHandleSnapshot>('async-subagent-handles', owner);
  }

  private dismissedStore(owner: string): DurableState<boolean> | undefined {
    if (!this.persist || !isXopcDatabaseOpen()) return undefined;
    return new DurableState<boolean>('async-handle-dismissed', owner);
  }

  private isDismissed(owner: string, id: string): boolean {
    if (this.dismissedMemory.get(owner)?.has(id)) return true;
    try {
      return this.dismissedStore(owner)?.get(id) === true;
    } catch {
      return false;
    }
  }

  private recordDismissed(owner: string, id: string): void {
    let set = this.dismissedMemory.get(owner);
    if (!set) {
      set = new Set();
      this.dismissedMemory.set(owner, set);
    }
    set.add(id);
    try {
      this.dismissedStore(owner)?.set(id, true);
    } catch {
      // Ignore persistence failures on dismiss.
    }
  }

  private withDismissed(owner: string, snapshot: AsyncHandleSnapshot): AsyncHandleSnapshot {
    if (snapshot.dismissed || !this.isDismissed(owner, snapshot.id)) return snapshot;
    return { ...snapshot, dismissed: true };
  }

  private persistSubagentSnapshot(snapshot: AsyncHandleSnapshot): void {
    if (snapshot.kind !== 'subagent') return;
    try {
      this.subagentStore(snapshot.owner)?.set(snapshot.id, snapshot);
    } catch {
      // Durable persistence is best-effort and must not break in-memory execution.
    }
  }

  private recoverPersistedSubagent(owner: string, stored: AsyncHandleSnapshot): AsyncHandleSnapshot {
    if (stored.status !== 'running') {
      return { ...stored, acknowledged: true };
    }
    const now = Date.now();
    const details = { ...(stored.details ?? {}) };
    const mode = typeof details.mode === 'string' ? details.mode : undefined;
    const resumeId = typeof details.resumeId === 'string' ? details.resumeId : undefined;
    const goal = typeof details.goal === 'string' ? details.goal : undefined;
    const environmentId = typeof details.environmentId === 'string' ? details.environmentId : undefined;
    const workspace = typeof details.workspace === 'string' ? details.workspace : undefined;

    let summary: string;
    if (mode === 'research' && resumeId) {
      details.resumable = true;
      summary = `Sub-agent interrupted after restart. Research checkpoint ${resumeId} is saved; resume with delegate_subagent({ mode: "research", resumeId: "${resumeId}"${goal ? `, goal: ${JSON.stringify(goal)}` : ''} }).`;
    } else if (mode === 'implement' && environmentId && workspace) {
      details.resumable = false;
      summary = `Sub-agent interrupted after restart. Partial changes may remain in worktree ${workspace} (${environmentId}); inspect before retrying.`;
    } else {
      details.resumable = false;
      summary = 'Sub-agent interrupted after restart. Runtime ownership was lost; inspect before retrying.';
    }

    const recovered: AsyncHandleSnapshot = {
      ...stored,
      status: 'interrupted',
      updatedAtMs: now,
      completedAtMs: now,
      durationMs: Math.max(stored.durationMs, now - stored.createdAtMs),
      acknowledged: true,
      summary,
      details,
    };
    this.persistSubagentSnapshot(recovered);
    return recovered;
  }

  private readPersistedSubagent(owner: string, id: string): AsyncHandleSnapshot | undefined {
    try {
      const stored = this.subagentStore(owner)?.get(id);
      if (!stored) return undefined;
      return this.recoverPersistedSubagent(owner, stored);
    } catch {
      return undefined;
    }
  }

  private listPersistedSubagents(owner: string): AsyncHandleSnapshot[] {
    try {
      const store = this.subagentStore(owner);
      if (!store) return [];
      return store.values().map((stored) => this.recoverPersistedSubagent(owner, stored));
    } catch {
      return [];
    }
  }

  private prunePersistedSubagents(owner: string): void {
    if (Date.now() - (this.persistedPrunedAt.get(owner) ?? 0) < 60_000) return;
    this.persistedPrunedAt.set(owner, Date.now());
    try {
      const store = this.subagentStore(owner);
      if (!store) return;
      const now = Date.now();
      const settled = store.values()
        .filter((item) => !this.entries.has(item.id) && item.status !== 'running')
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      for (const [index, item] of settled.entries()) {
        if (index < MAX_PERSISTED_SETTLED_PER_OWNER && now - item.createdAtMs < PERSISTED_RETENTION_MS) continue;
        store.delete(item.id);
        this.dismissedStore(owner)?.delete(item.id);
      }
    } catch {
      // Ignore background pruning errors.
    }
  }
}

export function asyncHandleRegistry(): AsyncHandleRegistry {
  return resolveGlobalSingleton(Symbol.for('xopc.asyncHandleRegistry'), () => {
    const registry = new AsyncHandleRegistry(commandRegistry());
    process.once('exit', () => {
      void registry.shutdown();
    });
    return registry;
  });
}
