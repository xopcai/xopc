/**
 * Named rate-limit buckets used across the gateway. Each is a thin wrapper
 * over a primitive limiter ({@link RateLimiter} or {@link FailureLimiter})
 * that hard-codes its config and exposes a small surface.
 *
 * All buckets are owned by a process-level singleton {@link BucketRegistry}
 * so that:
 *   - lifecycle (cleanup timers) is centralized — `destroyAll()` on shutdown,
 *   - tests get one obvious reset entry point (`resetAllForTests`),
 *   - new buckets are added in exactly one place.
 *
 * Tuning policy:
 *   - `auth_failure` is read from runtime config because users tune it per
 *     deployment. Other buckets keep static defaults until a real need
 *     emerges to expose them. (YAGNI > premature configurability.)
 */

import { FailureLimiter, RateLimiter } from '../../infra/rate-limit/index.js';

import type { GatewayAuthRateLimitConfig } from '../../config/schema.js';
import type { AuthRateLimitPolicyConfig } from './auth-policy.js';

/**
 * Auth-failure config validated/normalized into the shape both the limiter
 * primitive and the policy layer need.
 */
export type ResolvedAuthRateLimitConfig = {
  enabled: boolean;
  maxFailures: number;
  windowMs: number;
  blockDurationMs: number;
  burstCoalesceMs: number;
  exemptLoopback: boolean;
};

const DEFAULT_AUTH_RATE_LIMIT: ResolvedAuthRateLimitConfig = {
  enabled: true,
  maxFailures: 5,
  windowMs: 15 * 60 * 1000,
  blockDurationMs: 5 * 60 * 1000,
  burstCoalesceMs: 1000,
  exemptLoopback: true,
};

export function resolveAuthRateLimit(
  input: GatewayAuthRateLimitConfig | undefined,
): ResolvedAuthRateLimitConfig {
  if (!input) return { ...DEFAULT_AUTH_RATE_LIMIT };
  const blockDurationMs =
    input.blockDurationMs ?? input.lockoutMs ?? DEFAULT_AUTH_RATE_LIMIT.blockDurationMs;
  return {
    enabled: input.enabled ?? DEFAULT_AUTH_RATE_LIMIT.enabled,
    maxFailures: Math.max(1, Math.floor(input.maxAttempts ?? DEFAULT_AUTH_RATE_LIMIT.maxFailures)),
    windowMs: Math.max(1000, Math.floor(input.windowMs ?? DEFAULT_AUTH_RATE_LIMIT.windowMs)),
    blockDurationMs: Math.max(1000, Math.floor(blockDurationMs)),
    burstCoalesceMs: Math.max(
      0,
      Math.floor(input.burstCoalesceMs ?? DEFAULT_AUTH_RATE_LIMIT.burstCoalesceMs),
    ),
    exemptLoopback: input.exemptLoopback ?? DEFAULT_AUTH_RATE_LIMIT.exemptLoopback,
  };
}

export function authPolicyConfig(
  cfg: ResolvedAuthRateLimitConfig,
): AuthRateLimitPolicyConfig {
  return { enabled: cfg.enabled, exemptLoopback: cfg.exemptLoopback };
}

class BucketRegistry {
  private authFailureLimiter?: FailureLimiter;
  private authFailureSignature?: string;

  private identityChallengeLimiter?: RateLimiter;
  private publicDeviceGlobalLimiter?: RateLimiter;
  private publicDeviceSourceLimiter?: RateLimiter;
  private deviceRefreshLimiter?: RateLimiter;
  private strictApiLimiter?: RateLimiter;
  private chatApiLimiter?: RateLimiter;
  private mediaApiLimiter?: RateLimiter;
  private taskApiLimiter?: RateLimiter;
  private xopcCloudPollLimiter?: RateLimiter;
  private channelApiLimiter?: RateLimiter;
  private tunnelMutateLimiter?: RateLimiter;
  private p2pMutateLimiter?: RateLimiter;
  private pairingExchangeLimiter?: FailureLimiter;
  private sharePublicShortLimiter?: RateLimiter;
  private sharePublicLongLimiter?: RateLimiter;

  /**
   * Reconfigured on the fly when `gateway.auth.rateLimit` is reloaded —
   * compares a stable signature to avoid swapping out a hot bucket on every
   * config read.
   */
  authFailure(cfg: ResolvedAuthRateLimitConfig): FailureLimiter {
    const sig = `${cfg.maxFailures}|${cfg.windowMs}|${cfg.blockDurationMs}|${cfg.burstCoalesceMs}`;
    if (!this.authFailureLimiter || this.authFailureSignature !== sig) {
      this.authFailureLimiter?.destroy();
      this.authFailureLimiter = new FailureLimiter({
        maxFailures: cfg.maxFailures,
        windowMs: cfg.windowMs,
        blockDurationMs: cfg.blockDurationMs,
        burstCoalesceMs: cfg.burstCoalesceMs,
      });
      this.authFailureSignature = sig;
    }
    return this.authFailureLimiter;
  }

  publicDeviceGlobal(): RateLimiter {
    return this.publicDeviceGlobalLimiter ??= new RateLimiter({ maxRequests: 1200, windowMs: 60_000 });
  }

  publicDeviceSource(): RateLimiter {
    return this.publicDeviceSourceLimiter ??= new RateLimiter({ maxRequests: 300, windowMs: 60_000 });
  }

  deviceRefresh(): RateLimiter {
    return this.deviceRefreshLimiter ??= new RateLimiter({ maxRequests: 30, windowMs: 60_000 });
  }

  /** Global pre-authentication signing budget; independent of authenticated traffic. */
  identityChallenge(): RateLimiter {
    return this.identityChallengeLimiter ??= new RateLimiter({ maxRequests: 300, windowMs: 60_000 });
  }

  /** Authenticated admin / mutation endpoints — 600 req / 60 s per client IP. */
  strictApi(): RateLimiter {
    if (!this.strictApiLimiter) {
      // The web console shares this bucket across many independent settings and
      // user-context actions. Keep a runaway-client brake without penalizing a
      // normal burst of authenticated UI mutations from multiple devices
      // sharing one client IP.
      this.strictApiLimiter = new RateLimiter({ maxRequests: 600, windowMs: 60_000 });
    }
    return this.strictApiLimiter;
  }

  /** Interactive chat actions — 180 req / 60 s per client IP. */
  chatApi(): RateLimiter {
    if (!this.chatApiLimiter) {
      this.chatApiLimiter = new RateLimiter({ maxRequests: 180, windowMs: 60_000 });
    }
    return this.chatApiLimiter;
  }

  /** Durable media chunk uploads — 300 req / 60 s per client IP. */
  mediaApi(): RateLimiter {
    if (!this.mediaApiLimiter) {
      this.mediaApiLimiter = new RateLimiter({ maxRequests: 300, windowMs: 60_000 });
    }
    return this.mediaApiLimiter;
  }

  /** Interactive task and board mutations — 300 req / 60 s per client IP. */
  taskApi(): RateLimiter {
    if (!this.taskApiLimiter) {
      this.taskApiLimiter = new RateLimiter({ maxRequests: 300, windowMs: 60_000 });
    }
    return this.taskApiLimiter;
  }

  /** XOPC Cloud authorization polling — 60 req / 60 s per client IP. */
  xopcCloudPoll(): RateLimiter {
    if (!this.xopcCloudPollLimiter) {
      this.xopcCloudPollLimiter = new RateLimiter({ maxRequests: 60, windowMs: 60_000 });
    }
    return this.xopcCloudPollLimiter;
  }

  /** Channel mutation/action endpoints — 20 req / 60 s per client IP. */
  channelApi(): RateLimiter {
    if (!this.channelApiLimiter) {
      this.channelApiLimiter = new RateLimiter({ maxRequests: 20, windowMs: 60_000 });
    }
    return this.channelApiLimiter;
  }

  /** Tunnel mutation calls — 12 req / 5 min per gateway-token fingerprint. */
  tunnelMutate(): RateLimiter {
    if (!this.tunnelMutateLimiter) {
      this.tunnelMutateLimiter = new RateLimiter({
        maxRequests: 12,
        windowMs: 5 * 60_000,
      });
    }
    return this.tunnelMutateLimiter;
  }

  /** P2P link mutation calls — 12 req / 5 min per principal, isolated from FRP tunnel mutations. */
  p2pMutate(): RateLimiter {
    if (!this.p2pMutateLimiter) {
      this.p2pMutateLimiter = new RateLimiter({
        maxRequests: 12,
        windowMs: 5 * 60_000,
      });
    }
    return this.p2pMutateLimiter;
  }

  /** Failed pairing-exchange attempts — 30 failures / 5 min per client IP. */
  pairingExchange(): FailureLimiter {
    if (!this.pairingExchangeLimiter) {
      this.pairingExchangeLimiter = new FailureLimiter({
        maxFailures: 30,
        windowMs: 5 * 60_000,
        blockDurationMs: 5 * 60_000,
        burstCoalesceMs: 0,
      });
    }
    return this.pairingExchangeLimiter;
  }

  /** Public share download short window — 60 req / min per client IP. */
  sharePublicShort(): RateLimiter {
    if (!this.sharePublicShortLimiter) {
      this.sharePublicShortLimiter = new RateLimiter({
        maxRequests: 60,
        windowMs: 60_000,
      });
    }
    return this.sharePublicShortLimiter;
  }

  /** Public share download long window — 300 req / 15 min per client IP. */
  sharePublicLong(): RateLimiter {
    if (!this.sharePublicLongLimiter) {
      this.sharePublicLongLimiter = new RateLimiter({
        maxRequests: 300,
        windowMs: 15 * 60_000,
      });
    }
    return this.sharePublicLongLimiter;
  }

  destroyAll(): void {
    this.authFailureLimiter?.destroy();
    this.identityChallengeLimiter?.destroy();
    this.publicDeviceGlobalLimiter?.destroy();
    this.publicDeviceSourceLimiter?.destroy();
    this.deviceRefreshLimiter?.destroy();
    this.strictApiLimiter?.destroy();
    this.chatApiLimiter?.destroy();
    this.mediaApiLimiter?.destroy();
    this.taskApiLimiter?.destroy();
    this.xopcCloudPollLimiter?.destroy();
    this.channelApiLimiter?.destroy();
    this.tunnelMutateLimiter?.destroy();
    this.p2pMutateLimiter?.destroy();
    this.pairingExchangeLimiter?.destroy();
    this.sharePublicShortLimiter?.destroy();
    this.sharePublicLongLimiter?.destroy();
    this.authFailureLimiter = undefined;
    this.identityChallengeLimiter = undefined;
    this.publicDeviceGlobalLimiter = undefined;
    this.publicDeviceSourceLimiter = undefined;
    this.deviceRefreshLimiter = undefined;
    this.strictApiLimiter = undefined;
    this.chatApiLimiter = undefined;
    this.mediaApiLimiter = undefined;
    this.taskApiLimiter = undefined;
    this.xopcCloudPollLimiter = undefined;
    this.channelApiLimiter = undefined;
    this.tunnelMutateLimiter = undefined;
    this.p2pMutateLimiter = undefined;
    this.pairingExchangeLimiter = undefined;
    this.sharePublicShortLimiter = undefined;
    this.sharePublicLongLimiter = undefined;
    this.authFailureSignature = undefined;
  }

  /** @internal */
  resetAllForTests(): void {
    this.authFailureLimiter?.resetForTests();
    this.identityChallengeLimiter?.resetForTests();
    this.publicDeviceGlobalLimiter?.resetForTests();
    this.publicDeviceSourceLimiter?.resetForTests();
    this.deviceRefreshLimiter?.resetForTests();
    this.strictApiLimiter?.resetForTests();
    this.chatApiLimiter?.resetForTests();
    this.mediaApiLimiter?.resetForTests();
    this.taskApiLimiter?.resetForTests();
    this.xopcCloudPollLimiter?.resetForTests();
    this.channelApiLimiter?.resetForTests();
    this.tunnelMutateLimiter?.resetForTests();
    this.p2pMutateLimiter?.resetForTests();
    this.pairingExchangeLimiter?.resetForTests();
    this.sharePublicShortLimiter?.resetForTests();
    this.sharePublicLongLimiter?.resetForTests();
  }
}

export const buckets = new BucketRegistry();
