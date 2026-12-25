import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const DesktopLidAwakeReasonSchema = z.enum([
  'inactive',
  'active',
  'paused-on-battery',
  'helper-not-installed',
  'auth-cancelled',
  'access-denied',
  'helper-missing',
  'unsupported',
  'error',
]);

export type DesktopLidAwakeReason = z.infer<typeof DesktopLidAwakeReasonSchema>;

export const DesktopLidAwakeStateSchema = z.strictObject({
  supported: z.boolean(),
  preferred: z.boolean(),
  active: z.boolean(),
  onBattery: z.boolean(),
  helperInstalled: z.boolean(),
  reason: DesktopLidAwakeReasonSchema,
  errorMessage: z.string().max(1000).optional(),
});

export type DesktopLidAwakeState = z.infer<typeof DesktopLidAwakeStateSchema>;

export const DesktopPowerReportSchema = z.strictObject({
  platform: z.enum(['darwin', 'win32', 'linux']),
  keepAwakeEnabled: z.boolean(),
  keepAwakePreferred: z.boolean(),
  lidAwake: DesktopLidAwakeStateSchema,
});

export type DesktopPowerReport = z.infer<typeof DesktopPowerReportSchema>;

export interface DesktopPowerSnapshot extends DesktopPowerReport {
  connected: boolean;
  updatedAt: number;
}

export const DesktopPowerPatchSchema = z.strictObject({
  keepAwakePreferred: z.boolean().optional(),
  keepAwakeWhenLidClosedPreferred: z.boolean().optional(),
}).refine(
  (value) => value.keepAwakePreferred !== undefined || value.keepAwakeWhenLidClosedPreferred !== undefined,
  'Provide at least one desktop power field.',
);

export type DesktopPowerPatch = z.infer<typeof DesktopPowerPatchSchema>;

export const DesktopPowerCommandResultSchema = z.strictObject({
  ok: z.boolean(),
  requiresUserAuthorization: z.boolean().optional(),
  snapshot: DesktopPowerReportSchema.optional(),
  error: z.string().max(1000).optional(),
});

export interface DesktopPowerCommandResult {
  ok: boolean;
  requiresUserAuthorization?: boolean;
  snapshot?: DesktopPowerSnapshot;
  error?: string;
}

export interface DesktopPowerCommand {
  requestId: string;
  patch: DesktopPowerPatch;
}

export interface HostPowerGuidance {
  status: 'lid_awake_active' | 'paused_on_battery' | 'authorization_required' | 'access_denied' | 'lid_awake_disabled';
  summary: string;
  settingsPath: '/settings/system';
  canToggleInChat?: boolean;
  onBattery: boolean;
  lidAwakeActive: boolean;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_TIMEOUT_MS = 25_000;
const POLL_TURNAROUND_GRACE_MS = 10_000;
const MAX_QUEUED_COMMANDS = 16;

function disconnectedSnapshot(platform: 'darwin' | 'win32' | 'linux' = 'linux'): DesktopPowerSnapshot {
  return {
    connected: false,
    platform,
    keepAwakeEnabled: false,
    keepAwakePreferred: false,
    lidAwake: {
      supported: false,
      preferred: false,
      active: false,
      onBattery: false,
      helperInstalled: false,
      reason: 'unsupported',
    },
    updatedAt: 0,
  };
}

export function buildHostPowerGuidance(snapshot: DesktopPowerSnapshot | undefined): HostPowerGuidance | undefined {
  if (!snapshot || !snapshot.connected || !snapshot.lidAwake.supported) {
    return undefined;
  }
  const { lidAwake, platform } = snapshot;
  if (lidAwake.active) {
    return {
      status: 'lid_awake_active',
      summary: 'AC power is connected and lid-closed keep-awake is active. Note: closing the laptop lid turns off the internal screen, which can affect GUI screen capture.',
      settingsPath: '/settings/system',
      onBattery: lidAwake.onBattery,
      lidAwakeActive: true,
    };
  }
  if (lidAwake.preferred && lidAwake.reason === 'paused-on-battery') {
    return {
      status: 'paused_on_battery',
      summary: 'Lid-closed keep-awake is enabled but paused on battery power. Plug in AC power so the laptop stays awake if the lid is closed.',
      settingsPath: '/settings/system',
      onBattery: true,
      lidAwakeActive: false,
    };
  }
  if (lidAwake.preferred && lidAwake.reason === 'helper-not-installed') {
    return {
      status: 'authorization_required',
      summary: 'Lid-closed keep-awake requires one-time macOS administrator authorization in System Settings (/settings/system) before it can activate.',
      settingsPath: '/settings/system',
      canToggleInChat: false,
      onBattery: lidAwake.onBattery,
      lidAwakeActive: false,
    };
  }
  if (lidAwake.reason === 'access-denied') {
    return {
      status: 'access_denied',
      summary: 'Lid-closed keep-awake is blocked by Windows power policy. Adjust "When I close the lid" in Windows Power Options or review System Settings (/settings/system).',
      settingsPath: '/settings/system',
      canToggleInChat: false,
      onBattery: lidAwake.onBattery,
      lidAwakeActive: false,
    };
  }
  const canToggleInChat = platform === 'win32' || lidAwake.helperInstalled;
  return {
    status: 'lid_awake_disabled',
    summary: canToggleInChat
      ? 'Lid-closed keep-awake is currently off. If you plan to close the laptop lid while this runs, you can ask to turn it on here or enable it in System Settings (/settings/system).'
      : 'Lid-closed keep-awake is currently off. If you plan to close the laptop lid while this runs, open System Settings (/settings/system) to enable it (one-time macOS administrator approval required).',
    settingsPath: '/settings/system',
    canToggleInChat,
    onBattery: lidAwake.onBattery,
    lidAwakeActive: false,
  };
}

interface PendingCommandWaiter {
  resolve: (result: DesktopPowerCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PollWaiter {
  resolve: (command: DesktopPowerCommand | null) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

/**
 * In-memory Gateway bridge tracking live Electron desktop power state and
 * mediating synchronous Agent-initiated power preference toggles.
 */
export class DesktopPowerBridgeStore {
  private snapshot: DesktopPowerSnapshot = disconnectedSnapshot();
  private readonly queuedCommands: DesktopPowerCommand[] = [];
  private readonly pollWaiters = new Set<PollWaiter>();
  private readonly pendingResults = new Map<string, PendingCommandWaiter>();
  private activePollCount = 0;
  private lastPollActivityAt = 0;

  getSnapshot(): DesktopPowerSnapshot {
    return {
      ...this.snapshot,
      lidAwake: { ...this.snapshot.lidAwake },
    };
  }

  hasActiveHost(): boolean {
    if (!this.snapshot.connected) return false;
    if (this.activePollCount > 0) return true;
    return this.lastPollActivityAt > 0 && Date.now() - this.lastPollActivityAt < POLL_TURNAROUND_GRACE_MS;
  }

  reportSnapshot(report: DesktopPowerReport): DesktopPowerSnapshot {
    this.snapshot = {
      connected: true,
      platform: report.platform,
      keepAwakeEnabled: report.keepAwakeEnabled,
      keepAwakePreferred: report.keepAwakePreferred,
      lidAwake: { ...report.lidAwake },
      updatedAt: Date.now(),
    };
    return this.getSnapshot();
  }

  markDisconnected(): void {
    this.snapshot = {
      ...this.snapshot,
      connected: false,
      keepAwakeEnabled: false,
      lidAwake: {
        ...this.snapshot.lidAwake,
        active: false,
      },
      updatedAt: Date.now(),
    };
    this.lastPollActivityAt = 0;
    this.queuedCommands.length = 0;
    this.failAllPending('DESKTOP_HOST_DISCONNECTED');
  }

  waitForCommand(signal?: AbortSignal, timeoutMs = DEFAULT_POLL_TIMEOUT_MS): Promise<DesktopPowerCommand | null> {
    this.lastPollActivityAt = Date.now();
    if (this.queuedCommands.length > 0) {
      return Promise.resolve(this.queuedCommands.shift() ?? null);
    }
    if (signal?.aborted) {
      return Promise.resolve(null);
    }

    this.activePollCount += 1;
    return new Promise<DesktopPowerCommand | null>((resolve) => {
      let settled = false;
      const finish = (command: DesktopPowerCommand | null) => {
        if (settled) return;
        settled = true;
        this.activePollCount = Math.max(0, this.activePollCount - 1);
        this.lastPollActivityAt = Date.now();
        this.pollWaiters.delete(waiter);
        clearTimeout(waiter.timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(command);
      };
      const onAbort = () => finish(null);
      const waiter: PollWaiter = {
        resolve: finish,
        timer: setTimeout(() => finish(null), timeoutMs),
        cleanup: () => finish(null),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pollWaiters.add(waiter);
    });
  }

  requestPatch(patch: DesktopPowerPatch, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<DesktopPowerCommandResult> {
    if (!this.snapshot.connected) {
      return Promise.resolve({ ok: false, error: 'DESKTOP_HOST_NOT_CONNECTED' });
    }
    if (!this.hasActiveHost()) {
      return Promise.resolve({ ok: false, error: 'DESKTOP_COMMAND_CHANNEL_UNAVAILABLE' });
    }
    if (this.queuedCommands.length >= MAX_QUEUED_COMMANDS) {
      return Promise.resolve({ ok: false, error: 'DESKTOP_COMMAND_QUEUE_FULL' });
    }

    const command: DesktopPowerCommand = {
      requestId: randomUUID(),
      patch,
    };

    return new Promise<DesktopPowerCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingResults.delete(command.requestId);
        const queuedIndex = this.queuedCommands.findIndex((item) => item.requestId === command.requestId);
        if (queuedIndex >= 0) {
          this.queuedCommands.splice(queuedIndex, 1);
        }
        resolve({ ok: false, error: 'DESKTOP_COMMAND_TIMEOUT' });
      }, timeoutMs);

      this.pendingResults.set(command.requestId, { resolve, timer });

      const waiter = this.pollWaiters.values().next().value as PollWaiter | undefined;
      if (waiter) {
        waiter.resolve(command);
      } else {
        this.queuedCommands.push(command);
      }
    });
  }

  completeCommand(
    requestId: string,
    payload: {
      ok: boolean;
      requiresUserAuthorization?: boolean;
      snapshot?: DesktopPowerReport;
      error?: string;
    },
  ): boolean {
    const updatedSnapshot = payload.snapshot ? this.reportSnapshot(payload.snapshot) : undefined;
    const pending = this.pendingResults.get(requestId);
    if (!pending) return false;
    this.pendingResults.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve({
      ok: payload.ok,
      ...(payload.requiresUserAuthorization ? { requiresUserAuthorization: true } : {}),
      ...(updatedSnapshot ? { snapshot: updatedSnapshot } : {}),
      ...(payload.error ? { error: payload.error } : {}),
    });
    return true;
  }

  dispose(): void {
    for (const waiter of [...this.pollWaiters]) {
      waiter.cleanup();
    }
    this.queuedCommands.length = 0;
    this.failAllPending('GATEWAY_SHUTTING_DOWN');
  }

  private failAllPending(error: string): void {
    for (const [id, pending] of this.pendingResults) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error });
      this.pendingResults.delete(id);
    }
  }
}
