import type { ChildProcess } from 'node:child_process';

import { spawnProcessWithoutStdio } from '../process/run-process.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('OvernightKeepAlive');

export interface HostSleepBlocker {
  start(): number | string;
  stop(handle: number | string): void;
}

export interface OvernightKeepAliveOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  disabled?: boolean;
  spawnProcess?: (command: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'unref' | 'on'>;
  hostBlocker?: HostSleepBlocker;
}

/**
 * Reference-counted sleep prevention for active local overnight TaskRuns.
 *
 * Uses a host blocker (e.g. Electron powerSaveBlocker) when registered, otherwise
 * falls back to `caffeinate -i -w <pid>` on macOS so assertions automatically clear
 * even if the Node process terminates unexpectedly.
 */
export class OvernightKeepAliveManager {
  readonly #leases = new Set<string>();
  #caffeinate: Pick<ChildProcess, 'kill' | 'unref' | 'on'> | undefined;
  #hostHandle: number | string | undefined;
  #hostBlocker: HostSleepBlocker | undefined;

  constructor(private readonly options: OvernightKeepAliveOptions = {}) {
    this.#hostBlocker = options.hostBlocker;
  }

  registerHostBlocker(blocker: HostSleepBlocker | undefined): void {
    const hadLeases = this.#leases.size > 0;
    if (hadLeases) this.stopAssertion();
    this.#hostBlocker = blocker;
    if (hadLeases) this.startAssertion();
  }

  activeCount(): number {
    return this.#leases.size;
  }

  acquire(leaseId: string): void {
    if (!leaseId || this.#leases.has(leaseId)) return;
    const wasEmpty = this.#leases.size === 0;
    this.#leases.add(leaseId);
    if (wasEmpty) {
      this.startAssertion();
    }
  }

  release(leaseId: string): void {
    if (!this.#leases.delete(leaseId)) return;
    if (this.#leases.size === 0) {
      this.stopAssertion();
    }
  }

  releaseAll(): void {
    if (this.#leases.size === 0 && !this.#caffeinate && this.#hostHandle === undefined) return;
    this.#leases.clear();
    this.stopAssertion();
  }

  private isDisabled(): boolean {
    if (this.options.disabled !== undefined) return this.options.disabled;
    return Boolean(
      process.env.VITEST
      || process.env.NODE_ENV === 'test'
      || process.env.XOPC_DISABLE_OVERNIGHT_KEEPALIVE === '1',
    );
  }

  private startAssertion(): void {
    if (this.isDisabled()) return;
    if (this.#hostBlocker) {
      try {
        this.#hostHandle = this.#hostBlocker.start();
        log.info({ activeRuns: this.#leases.size }, 'Started host sleep blocker for overnight task run');
      } catch (err) {
        log.warn({ err }, 'Failed to start host sleep blocker');
      }
      return;
    }

    const platform = this.options.platform ?? process.platform;
    if (platform !== 'darwin') return;

    const pid = this.options.pid ?? process.pid;
    const spawnFn = this.options.spawnProcess ?? spawnProcessWithoutStdio;
    try {
      const child = spawnFn('caffeinate', ['-i', '-w', String(pid)]);
      child.unref?.();
      child.on?.('error', (err: Error) => {
        log.warn({ err }, 'Overnight caffeinate keep-alive failed to start');
        if (this.#caffeinate === child) this.#caffeinate = undefined;
      });
      child.on?.('exit', () => {
        if (this.#caffeinate === child) this.#caffeinate = undefined;
      });
      this.#caffeinate = child;
      log.info({ pid, activeRuns: this.#leases.size }, 'Started macOS caffeinate keep-alive for overnight task run');
    } catch (err) {
      log.warn({ err }, 'Failed to spawn caffeinate keep-alive');
    }
  }

  private stopAssertion(): void {
    if (this.#hostHandle !== undefined && this.#hostBlocker) {
      const handle = this.#hostHandle;
      this.#hostHandle = undefined;
      try {
        this.#hostBlocker.stop(handle);
        log.info('Released host sleep blocker');
      } catch (err) {
        log.warn({ err }, 'Failed to release host sleep blocker');
      }
    }
    if (this.#caffeinate) {
      const child = this.#caffeinate;
      this.#caffeinate = undefined;
      try {
        child.kill('SIGTERM');
        log.info('Stopped macOS caffeinate keep-alive');
      } catch {
        // Ignore if already exited.
      }
    }
  }
}

const defaultManager = new OvernightKeepAliveManager();

export function registerOvernightHostSleepBlocker(blocker: HostSleepBlocker | undefined): void {
  defaultManager.registerHostBlocker(blocker);
}

export function acquireOvernightKeepAlive(runId: string): void {
  defaultManager.acquire(runId);
}

export function releaseOvernightKeepAlive(runId: string): void {
  defaultManager.release(runId);
}

export function releaseAllOvernightKeepAlives(): void {
  defaultManager.releaseAll();
}

export function activeOvernightKeepAliveCount(): number {
  return defaultManager.activeCount();
}
