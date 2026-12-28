import type {
  EndpointToolDescriptor,
  EndpointWorkspaceSummary,
} from '@xopcai/endpoint-tools-protocol';

import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { createLogger } from '../utils/logger.js';
import { PACKAGE_VERSION } from '../package-version.js';
import type { EndpointRegistry } from './registry.js';
import type {
  EndpointWakeProvider,
  EndpointWakeRuntimeBinding,
  WakeableEndpointSummary,
} from './wake-provider.js';

const log = createLogger('SandboxWakeCoordinator');

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_WAKE_TIMEOUT_MS = 30_000;

export interface ManagedSandboxRecord {
  principalId: string;
  endpointId: string;
  displayName: string;
  platform: string;
  appVersion: string;
  lifecycle: 'online' | 'wakeable' | 'waking' | 'hibernating';
  tools: EndpointToolDescriptor[];
  workspaceSummary?: EndpointWorkspaceSummary;
  driverMetadata?: Record<string, unknown>;
  lastActiveAt: number;
  onlineSince?: number;
}

export interface SandboxInstanceStore {
  get(key: string): ManagedSandboxRecord | undefined;
  set(key: string, value: ManagedSandboxRecord): unknown;
  delete(key: string): boolean;
  entries(): Iterable<[string, ManagedSandboxRecord]>;
}

export interface SandboxWakeDriver {
  startInstance(record: ManagedSandboxRecord, signal?: AbortSignal): Promise<void>;
  stopInstance(record: ManagedSandboxRecord, signal?: AbortSignal): Promise<void>;
}

export interface SandboxUsageWindowEvent {
  principalId: string;
  endpointId: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
}

export interface ManagedSandboxWakeCoordinatorOptions {
  driver: SandboxWakeDriver;
  store?: SandboxInstanceStore;
  idleTimeoutMs?: number;
  wakeTimeoutMs?: number;
  now?: () => number;
  onUsageWindow?: (event: SandboxUsageWindowEvent) => void;
}

function createDefaultStore(): SandboxInstanceStore {
  if (isXopcDatabaseOpen()) {
    return new DurableState<ManagedSandboxRecord>('sandbox.wakeable-instances');
  }
  return new Map<string, ManagedSandboxRecord>();
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Wake aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Wake aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Virtualization-agnostic wake & idle-hibernation coordinator for `kind: 'sandbox'` endpoints.
 * Shared across OSS `LocalDockerSandboxDriver` and `xopc-cloud` MicroVM / container pool drivers.
 */
export class ManagedSandboxWakeCoordinator implements EndpointWakeProvider {
  private readonly driver: SandboxWakeDriver;
  private readonly store: SandboxInstanceStore;
  private readonly idleTimeoutMs: number;
  private readonly wakeTimeoutMs: number;
  private readonly now: () => number;
  private readonly onUsageWindow?: (event: SandboxUsageWindowEvent) => void;

  private registry?: EndpointRegistry;
  private hasActiveLease?: (endpointId: string) => boolean;
  private unsubscribeRegistry?: () => void;

  private readonly inflightWake = new Map<string, Promise<void>>();
  private readonly inflightHibernate = new Map<string, Promise<void>>();
  private readonly inFlightInvocations = new Map<string, number>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly readyWaiters = new Map<string, Set<() => void>>();
  private closed = false;

  constructor(options: ManagedSandboxWakeCoordinatorOptions) {
    this.driver = options.driver;
    this.store = options.store ?? createDefaultStore();
    this.idleTimeoutMs = Math.max(0, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    this.wakeTimeoutMs = Math.max(1_000, options.wakeTimeoutMs ?? DEFAULT_WAKE_TIMEOUT_MS);
    this.now = options.now ?? Date.now;
    this.onUsageWindow = options.onUsageWindow;
  }

  attachRuntime(binding: EndpointWakeRuntimeBinding): void {
    this.unsubscribeRegistry?.();
    this.registry = binding.registry;
    this.hasActiveLease = binding.hasActiveLease;

    // Reconcile persisted records on startup: unless currently connected in registry, mark wakeable.
    for (const [endpointId, record] of this.store.entries()) {
      const live = this.registry.get(endpointId);
      if (live) {
        this.syncLiveConnection(endpointId);
      } else if (record.lifecycle !== 'wakeable') {
        this.store.set(endpointId, {
          ...record,
          lifecycle: 'wakeable',
          onlineSince: undefined,
        });
      }
    }

    this.unsubscribeRegistry = this.registry.onChange((endpointId) => {
      const existing = this.store.get(endpointId);
      if (!existing) return;
      const live = this.registry?.get(endpointId);
      if (live) {
        this.syncLiveConnection(endpointId);
      } else if (!this.inflightWake.has(endpointId) && !this.inflightHibernate.has(endpointId)) {
        this.clearIdleTimer(endpointId);
        this.emitUsageIfOnline(existing);
        this.store.set(endpointId, {
          ...existing,
          lifecycle: 'wakeable',
          onlineSince: undefined,
        });
      }
    });
  }

  registerSandbox(input: {
    principalId: string;
    endpointId: string;
    displayName: string;
    platform?: string;
    appVersion?: string;
    tools?: EndpointToolDescriptor[];
    workspaceSummary?: EndpointWorkspaceSummary;
    driverMetadata?: Record<string, unknown>;
  }): ManagedSandboxRecord {
    const current = this.store.get(input.endpointId);
    const live = this.registry?.get(input.endpointId);
    const now = this.now();
    const next: ManagedSandboxRecord = {
      principalId: input.principalId,
      endpointId: input.endpointId,
      displayName: input.displayName,
      platform: input.platform ?? current?.platform ?? 'linux',
      appVersion: input.appVersion ?? current?.appVersion ?? PACKAGE_VERSION,
      lifecycle: live ? 'online' : (current?.lifecycle ?? 'wakeable'),
      tools: live ? live.tools.map((t) => t.descriptor) : (input.tools ?? current?.tools ?? []),
      workspaceSummary: live?.workspaceSummary ?? input.workspaceSummary ?? current?.workspaceSummary,
      driverMetadata: input.driverMetadata ?? current?.driverMetadata,
      lastActiveAt: current?.lastActiveAt ?? now,
      ...(live ? { onlineSince: current?.onlineSince ?? now } : {}),
    };
    this.store.set(input.endpointId, next);
    if (live) this.scheduleIdleCheck(input.endpointId);
    return next;
  }

  unregisterSandbox(endpointId: string): boolean {
    this.clearIdleTimer(endpointId);
    const existing = this.store.get(endpointId);
    if (existing) this.emitUsageIfOnline(existing);
    return this.store.delete(endpointId);
  }

  listWakeable(principalScope?: string): WakeableEndpointSummary[] {
    const items: WakeableEndpointSummary[] = [];
    for (const [endpointId, record] of this.store.entries()) {
      if (principalScope && record.principalId !== principalScope) continue;
      if (this.registry?.get(endpointId)) continue;
      items.push(this.toWakeableSummary(record));
    }
    return items;
  }

  getWakeable(endpointId: string): WakeableEndpointSummary | undefined {
    const record = this.store.get(endpointId);
    if (!record) return undefined;
    if (this.inflightHibernate.has(endpointId) || record.lifecycle === 'hibernating') {
      return this.toWakeableSummary(record);
    }
    if (this.registry?.get(endpointId)) return undefined;
    return this.toWakeableSummary(record);
  }

  recordActivity(endpointId: string, phase: 'start' | 'end'): void {
    const record = this.store.get(endpointId);
    if (!record) return;
    const now = this.now();
    if (phase === 'start') {
      const nextCount = (this.inFlightInvocations.get(endpointId) ?? 0) + 1;
      this.inFlightInvocations.set(endpointId, nextCount);
      this.clearIdleTimer(endpointId);
      this.store.set(endpointId, { ...record, lastActiveAt: now });
      return;
    }
    const remaining = Math.max(0, (this.inFlightInvocations.get(endpointId) ?? 1) - 1);
    if (remaining === 0) {
      this.inFlightInvocations.delete(endpointId);
    } else {
      this.inFlightInvocations.set(endpointId, remaining);
    }
    const fresh = this.store.get(endpointId);
    if (fresh) {
      this.store.set(endpointId, { ...fresh, lastActiveAt: now });
      if (remaining === 0 && this.registry?.get(endpointId)) {
        this.scheduleIdleCheck(endpointId);
      }
    }
  }

  async ensureAwake(endpointId: string, signal?: AbortSignal): Promise<void> {
    if (this.closed) throw new Error('Sandbox wake coordinator is closed');
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('Wake cancelled');
    }
    if (!this.store.get(endpointId)) {
      throw new Error(`Unknown wakeable sandbox endpoint: ${endpointId}`);
    }

    let shared = this.inflightWake.get(endpointId);
    if (!shared) {
      shared = this.performWake(endpointId).finally(() => {
        this.inflightWake.delete(endpointId);
      });
      this.inflightWake.set(endpointId, shared);
    }
    return raceWithAbort(shared, signal);
  }

  async hibernateNow(endpointId: string): Promise<boolean> {
    return this.maybeHibernate(endpointId, true);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeRegistry?.();
    this.unsubscribeRegistry = undefined;
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    await Promise.allSettled([...this.inflightWake.values(), ...this.inflightHibernate.values()]);
  }

  private toWakeableSummary(record: ManagedSandboxRecord): WakeableEndpointSummary {
    const lifecycle: WakeableEndpointSummary['lifecycle'] =
      record.lifecycle === 'waking' || record.lifecycle === 'hibernating'
        ? record.lifecycle
        : 'wakeable';
    return {
      principalId: record.principalId,
      endpointId: record.endpointId,
      displayName: record.displayName,
      kind: 'sandbox',
      platform: record.platform,
      appVersion: record.appVersion,
      lifecycle,
      tools: record.tools,
      ...(record.workspaceSummary ? { workspaceSummary: record.workspaceSummary } : {}),
    };
  }

  private syncLiveConnection(endpointId: string): void {
    const live = this.registry?.get(endpointId);
    const existing = this.store.get(endpointId);
    if (!live || !existing) return;
    const now = this.now();
    this.store.set(endpointId, {
      ...existing,
      displayName: live.displayName || existing.displayName,
      platform: live.platform || existing.platform,
      appVersion: live.appVersion || existing.appVersion,
      lifecycle: 'online',
      tools: live.tools.map((t) => t.descriptor),
      workspaceSummary: live.workspaceSummary ?? existing.workspaceSummary,
      lastActiveAt: now,
      onlineSince: existing.onlineSince ?? now,
    });
    const waiters = this.readyWaiters.get(endpointId);
    if (waiters) {
      this.readyWaiters.delete(endpointId);
      for (const resolve of waiters) resolve();
    }
    if ((this.inFlightInvocations.get(endpointId) ?? 0) === 0) {
      this.scheduleIdleCheck(endpointId);
    }
  }

  private async performWake(endpointId: string): Promise<void> {
    // Serialize behind any in-flight hibernation so stop/start never overlap on the container runtime.
    const pendingStop = this.inflightHibernate.get(endpointId);
    if (pendingStop) {
      await pendingStop.catch(() => {});
    }
    if (this.closed) throw new Error('Sandbox wake coordinator is closed');

    if (this.registry?.get(endpointId)) {
      this.syncLiveConnection(endpointId);
      return;
    }

    const record = this.store.get(endpointId);
    if (!record) throw new Error(`Unknown wakeable sandbox endpoint: ${endpointId}`);

    this.clearIdleTimer(endpointId);
    this.store.set(endpointId, { ...record, lifecycle: 'waking' });
    log.info({ endpointId, principalId: record.principalId, phase: 'sandbox_wake_start' }, 'Waking hibernated sandbox');

    const readyBarrier = this.waitForRegistryConnection(endpointId, this.wakeTimeoutMs);
    // Prevent unhandled rejection if startInstance throws before awaiting readyBarrier.
    readyBarrier.catch(() => {});

    try {
      await this.driver.startInstance(this.store.get(endpointId) ?? record);
      await readyBarrier;
      this.syncLiveConnection(endpointId);
      log.info({ endpointId, principalId: record.principalId, phase: 'sandbox_wake_ready' }, 'Hibernated sandbox reconnected');
    } catch (error) {
      const latest = this.store.get(endpointId);
      if (latest && !this.registry?.get(endpointId)) {
        this.store.set(endpointId, { ...latest, lifecycle: 'wakeable', onlineSince: undefined });
      }
      log.error(
        { err: error, endpointId, phase: 'sandbox_wake_failed' },
        `Sandbox failed to wake: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  private waitForRegistryConnection(endpointId: string, timeoutMs: number): Promise<void> {
    if (this.registry?.get(endpointId)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const set = this.readyWaiters.get(endpointId) ?? new Set<() => void>();
      const onReady = () => {
        clearTimeout(timer);
        set.delete(onReady);
        resolve();
      };
      const timer = setTimeout(() => {
        set.delete(onReady);
        if (set.size === 0) this.readyWaiters.delete(endpointId);
        reject(new Error(`Timed out waiting ${timeoutMs}ms for sandbox ${endpointId} to connect`));
      }, timeoutMs);
      set.add(onReady);
      this.readyWaiters.set(endpointId, set);
    });
  }

  private clearIdleTimer(endpointId: string): void {
    const timer = this.idleTimers.get(endpointId);
    if (timer) {
      clearTimeout(timer);
      this.idleTimers.delete(endpointId);
    }
  }

  private scheduleIdleCheck(endpointId: string): void {
    this.clearIdleTimer(endpointId);
    if (this.closed || this.idleTimeoutMs <= 0) return;
    const record = this.store.get(endpointId);
    if (!record) return;
    const elapsed = Math.max(0, this.now() - record.lastActiveAt);
    const delay = Math.max(10, this.idleTimeoutMs - elapsed);
    const timer = setTimeout(() => {
      this.idleTimers.delete(endpointId);
      void this.maybeHibernate(endpointId, false);
    }, delay);
    timer.unref?.();
    this.idleTimers.set(endpointId, timer);
  }

  private async maybeHibernate(endpointId: string, force: boolean): Promise<boolean> {
    if (this.closed || this.inflightWake.has(endpointId) || this.inflightHibernate.has(endpointId)) {
      return false;
    }
    const record = this.store.get(endpointId);
    if (!record) return false;

    const inFlight = this.inFlightInvocations.get(endpointId) ?? 0;
    const leaseHeld = this.hasActiveLease?.(endpointId) === true;
    if (inFlight > 0 || leaseHeld) {
      if (!force) this.scheduleIdleCheck(endpointId);
      return false;
    }

    if (!force && this.idleTimeoutMs > 0) {
      const idleFor = this.now() - record.lastActiveAt;
      if (idleFor < this.idleTimeoutMs) {
        this.scheduleIdleCheck(endpointId);
        return false;
      }
    }

    this.clearIdleTimer(endpointId);
    const live = this.registry?.get(endpointId);
    const latestTools = live ? live.tools.map((t) => t.descriptor) : record.tools;
    const latestSummary = live?.workspaceSummary ?? record.workspaceSummary;

    this.store.set(endpointId, {
      ...record,
      tools: latestTools,
      workspaceSummary: latestSummary,
      lifecycle: 'hibernating',
    });

    const task = (async () => {
      try {
        // Close Brain-side routing immediately so no new tool call dispatches onto a stopping container.
        if (this.registry?.get(endpointId)) {
          this.registry.disconnect(endpointId, 1001, 'Sandbox hibernating due to inactivity');
        }
        await this.driver.stopInstance(this.store.get(endpointId) ?? record);
        if (this.registry?.get(endpointId)) {
          this.registry.disconnect(endpointId, 1001, 'Sandbox hibernated due to inactivity');
        }
      } finally {
        const current = this.store.get(endpointId);
        if (current) {
          this.emitUsageIfOnline(current);
          this.store.set(endpointId, {
            ...current,
            tools: latestTools,
            workspaceSummary: latestSummary,
            lifecycle: 'wakeable',
            onlineSince: undefined,
          });
        }
      }
    })();

    this.inflightHibernate.set(endpointId, task);
    try {
      await task;
      log.info({ endpointId, principalId: record.principalId, phase: 'sandbox_hibernated' }, 'Sandbox hibernated');
      return true;
    } catch (error) {
      log.warn(
        { err: error, endpointId, phase: 'sandbox_hibernate_failed' },
        `Sandbox hibernate failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    } finally {
      this.inflightHibernate.delete(endpointId);
    }
  }

  private emitUsageIfOnline(record: ManagedSandboxRecord): void {
    if (!this.onUsageWindow || record.onlineSince === undefined) return;
    const endedAt = Math.max(record.onlineSince, this.now());
    this.onUsageWindow({
      principalId: record.principalId,
      endpointId: record.endpointId,
      startedAt: record.onlineSince,
      endedAt,
      durationMs: endedAt - record.onlineSince,
    });
  }
}
