import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { resolveBrowserRuntimeProfile, type BrowserRuntimeProfile } from '../runtime/browser-profile.js';

/** An idle callback must never collect a runtime while a first browser call is still being admitted. */
export class RemoteDeviceBrowserRuntime extends BrowserRuntime {
  override readonly supportsUserTakeover = false;
  private calls = 0;
  hasPendingCalls(): boolean { return this.calls > 0; }
  constructor(options: ConstructorParameters<typeof BrowserRuntime>[0], private readonly idle: () => void) { super({ ...options, retainSessionsUntilStopped: true }); }
  override describeProfile(): BrowserRuntimeProfile {
    return resolveBrowserRuntimeProfile({
      driverKind: 'desktop',
      activityDriver: 'device',
      supportsUserTakeover: false,
    });
  }
  override async execute(...args: Parameters<BrowserRuntime['execute']>): ReturnType<BrowserRuntime['execute']> {
    this.calls += 1;
    try { return await super.execute(...args); }
    finally { this.calls -= 1; if (!this.calls && !this.hasSessions()) this.idle(); }
  }
}
