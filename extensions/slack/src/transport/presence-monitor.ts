import { createLogger } from '@xopcai/xopc/utils/logger.js';

import type { ResolvedSlackAccount } from '../state/accounts.js';
import { scopeCacheKey, type SlackRuntimeCaches } from '../state/caches.js';
import { slackJsonCall } from '../transport/client.js';
import { emitSlackObservedEvent } from '../inbound/system-events.js';

const log = createLogger('SlackPresenceMonitor');

const MAX_POLLS_PER_MINUTE = 45;
const POLL_INTERVAL_MS = 60_000;
const COOLDOWN_MS = 8 * 60 * 60_000;
const ACTIVE_WINDOW_MS = 24 * 60 * 60_000;

export interface SlackPresenceTarget {
  userId: string;
  teamId?: string;
  channelId: string;
  threadTs?: string;
  lastActiveAt: number;
}

/**
 * Optional bounded `users.getPresence` poller (<= 45 req/min per account, 8h cooldown)
 * that emits `presence_active` events on observed `away -> active` transitions.
 */
export class SlackPresenceMonitor {
  private readonly targets = new Map<string, SlackPresenceTarget>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly getAccount: () => ResolvedSlackAccount,
    private readonly getToken: () => string | undefined,
    private readonly caches: SlackRuntimeCaches,
  ) {}

  observeParticipant(target: Omit<SlackPresenceTarget, 'lastActiveAt'>): void {
    const account = this.getAccount();
    if (account.presenceEvents.mode === 'off') return;
    const key = scopeCacheKey(account.accountId, target.teamId, target.userId);
    this.targets.set(key, { ...target, lastActiveAt: Date.now() });
  }

  start(): void {
    this.stop();
    const account = this.getAccount();
    if (account.presenceEvents.mode === 'off') return;
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async tick(): Promise<void> {
    const account = this.getAccount();
    if (account.presenceEvents.mode === 'off') return;
    const token = this.getToken();
    if (!token) return;

    const now = Date.now();
    const eligible: Array<[string, SlackPresenceTarget]> = [];
    for (const [key, target] of this.targets.entries()) {
      if (now - target.lastActiveAt > ACTIVE_WINDOW_MS) {
        this.targets.delete(key);
        continue;
      }
      eligible.push([key, target]);
    }

    const batch = eligible.slice(0, MAX_POLLS_PER_MINUTE);
    for (const [key, target] of batch) {
      try {
        const res = await slackJsonCall(
          'users.getPresence',
          token,
          { user: target.userId },
          { proxyUrl: account.proxy },
        );
        const state = res.presence === 'active' ? 'active' : 'away';
        const prev = this.caches.lastPresence.get(key);
        if (!prev) {
          // Seed initial state without triggering a wake
          this.caches.lastPresence.set(key, {
            state,
            awaySinceMs: state === 'away' ? now : undefined,
          });
          continue;
        }
        if (prev.state === 'away' && state === 'active') {
          const lastWake = this.caches.presenceCooldowns.get(key) ?? 0;
          if (now - lastWake >= COOLDOWN_MS) {
            this.caches.presenceCooldowns.set(key, now);
            emitSlackObservedEvent({
              type: 'presence_active',
              accountId: account.accountId,
              teamId: target.teamId,
              channelId: target.channelId,
              threadTs: target.threadTs,
              userId: target.userId,
              summary: `Slack user ${target.userId} became active after being away`,
              timestampMs: now,
              raw: {
                observed_away_at_ms: prev.awaySinceMs,
                observed_active_at_ms: now,
                observed_away_duration_ms: prev.awaySinceMs ? now - prev.awaySinceMs : undefined,
              },
            });
          }
          this.caches.lastPresence.set(key, { state: 'active' });
        } else if (state === 'away') {
          this.caches.lastPresence.set(key, {
            state: 'away',
            awaySinceMs: prev.awaySinceMs ?? now,
          });
        }
      } catch (err) {
        log.debug({ userId: target.userId, err }, 'Slack users.getPresence poll failed');
      }
    }
  }
}
