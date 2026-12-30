import { createLogger } from '../../utils/logger.js';

export interface PollingJobWorkerOptions {
  loggerName: string;
  failureMessage: string;
  intervalMs?: number;
  runNext: () => Promise<void>;
}

/** Single-flight interval worker shared by async media generation pipelines. */
export class PollingJobWorker {
  private readonly log;
  private readonly intervalMs: number;
  private readonly failureMessage: string;
  private readonly runNext: () => Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private work?: Promise<void>;

  constructor(options: PollingJobWorkerOptions) {
    this.log = createLogger(options.loggerName);
    this.intervalMs = options.intervalMs ?? 1_000;
    this.failureMessage = options.failureMessage;
    this.runNext = options.runNext;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref();
    this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.work;
  }

  private tick(): void {
    if (this.work) return;
    this.work = this.runNext()
      .catch((err) => this.log.error({ err }, this.failureMessage))
      .finally(() => {
        this.work = undefined;
      });
  }
}
