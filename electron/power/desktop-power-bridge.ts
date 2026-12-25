import type { LidAwakeState } from '../ipc/system-settings-types.js';

export interface DesktopPowerReportPayload {
  platform: 'darwin' | 'win32' | 'linux';
  keepAwakeEnabled: boolean;
  keepAwakePreferred: boolean;
  lidAwake: LidAwakeState;
}

export interface DesktopPowerPatchPayload {
  keepAwakePreferred?: boolean;
  keepAwakeWhenLidClosedPreferred?: boolean;
}

export interface DesktopPowerPatchOutcome {
  ok: boolean;
  requiresUserAuthorization?: boolean;
  snapshot: DesktopPowerReportPayload;
  error?: string;
}

export interface DesktopPowerGatewayTarget {
  origin: string;
  token: string;
  scope: string;
}

export interface DesktopPowerBridgeDeps {
  getReport: () => DesktopPowerReportPayload;
  applyPatch: (patch: DesktopPowerPatchPayload) => Promise<DesktopPowerPatchOutcome>;
  fetchImpl?: typeof fetch;
  pollTimeoutMs?: number;
  retryDelayMs?: number;
}

const DEFAULT_POLL_TIMEOUT_MS = 25_000;
const DEFAULT_RETRY_DELAY_MS = 1_500;
const REQUEST_TIMEOUT_MS = 5_000;
const DISCONNECT_TIMEOUT_MS = 1_500;

export class DesktopPowerBridge {
  private readonly fetchFn: typeof fetch;
  private readonly pollTimeoutMs: number;
  private readonly retryDelayMs: number;
  private target: DesktopPowerGatewayTarget | null = null;
  private abortController: AbortController | null = null;
  private pollTask: Promise<void> | null = null;
  private publishInFlight: Promise<void> | null = null;
  private publishQueued = false;
  private needsRepublish = true;

  constructor(private readonly deps: DesktopPowerBridgeDeps) {
    this.fetchFn = deps.fetchImpl ?? fetch;
    this.pollTimeoutMs = deps.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    this.retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  attach(target: DesktopPowerGatewayTarget | undefined): void {
    // Only expose local laptop power state/controls to the local Gateway.
    const next = target && target.scope === 'local' ? target : null;
    if (
      this.target?.origin === next?.origin
      && this.target?.token === next?.token
      && this.target?.scope === next?.scope
    ) {
      if (next) void this.publishNow();
      return;
    }

    void this.detach({ notifyDisconnect: Boolean(this.target) });
    if (!next) return;

    this.target = next;
    this.needsRepublish = true;
    const controller = new AbortController();
    this.abortController = controller;
    void this.publishNow();
    this.pollTask = this.runPollLoop(next, controller.signal);
  }

  async publishNow(): Promise<void> {
    if (!this.target) return;
    if (this.publishInFlight) {
      this.publishQueued = true;
      return this.publishInFlight;
    }
    const target = this.target;
    const run = (async () => {
      do {
        this.publishQueued = false;
        if (this.target !== target) return;
        try {
          const res = await this.fetchFn(`${target.origin}/api/desktop/power-state`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${target.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(this.deps.getReport()),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          this.needsRepublish = !res.ok;
        } catch {
          this.needsRepublish = true;
        }
      } while (this.publishQueued && this.target === target);
    })().finally(() => {
      if (this.publishInFlight === run) this.publishInFlight = null;
    });

    this.publishInFlight = run;
    return run;
  }

  async detach(options?: { notifyDisconnect?: boolean }): Promise<void> {
    const prevTarget = this.target;
    const prevController = this.abortController;
    const prevPoll = this.pollTask;
    this.target = null;
    this.abortController = null;
    this.pollTask = null;
    this.publishQueued = false;

    prevController?.abort();
    if (prevPoll) {
      try {
        await prevPoll;
      } catch {
        /* ignore */
      }
    }

    if (options?.notifyDisconnect !== false && prevTarget) {
      try {
        await this.fetchFn(`${prevTarget.origin}/api/desktop/power-state`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${prevTarget.token}` },
          signal: AbortSignal.timeout(DISCONNECT_TIMEOUT_MS),
        });
      } catch {
        /* Best-effort disconnect notification. */
      }
    }
  }

  private async runPollLoop(target: DesktopPowerGatewayTarget, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.target === target) {
      try {
        const res = await this.fetchFn(
          `${target.origin}/api/desktop/power-commands/next?timeoutMs=${this.pollTimeoutMs}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${target.token}` },
            signal,
          },
        );
        if (!res.ok) {
          this.needsRepublish = true;
          await this.sleep(this.retryDelayMs, signal);
          continue;
        }
        if (this.needsRepublish && !signal.aborted && this.target === target) {
          void this.publishNow();
        }
        const data = (await res.json()) as {
          ok?: boolean;
          command?: { requestId?: string; patch?: DesktopPowerPatchPayload } | null;
        };
        const command = data?.command;
        if (command?.requestId && command.patch && !signal.aborted && this.target === target) {
          await this.handleCommand(target, command.requestId, command.patch);
        }
      } catch {
        if (signal.aborted) break;
        this.needsRepublish = true;
        await this.sleep(this.retryDelayMs, signal);
      }
    }
  }

  private async handleCommand(
    target: DesktopPowerGatewayTarget,
    requestId: string,
    patch: DesktopPowerPatchPayload,
  ): Promise<void> {
    let outcome: DesktopPowerPatchOutcome;
    try {
      outcome = await this.deps.applyPatch(patch);
    } catch (error) {
      outcome = {
        ok: false,
        snapshot: this.deps.getReport(),
        error: error instanceof Error ? error.message : String(error),
      };
    }

    try {
      await this.fetchFn(`${target.origin}/api/desktop/power-commands/${encodeURIComponent(requestId)}/result`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${target.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(outcome),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      /* ignore result reporting failure if Gateway restarted */
    }
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
