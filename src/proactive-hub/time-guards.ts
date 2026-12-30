import type { ProactiveCategory } from './types.js';

/** Skip due scheduled ticks that arrive more than 5 minutes late (e.g. laptop wake from sleep). */
export const LATE_ARRIVAL_SKIP_MS = 5 * 60_000;

/** Hard ceiling on how many times a deferred candidate may be re-evaluated before expiring. */
export const MAX_ROUTER_JUDGEMENTS = 20;

/** Hard 24h lifetime ceiling for periodic exploration / informational items. */
export const EXPLORATION_MAX_LIFETIME_MS = 24 * 3_600_000;

const EXPLORATION_CATEGORIES: ReadonlySet<ProactiveCategory> = new Set([
  'info',
  'folder_insight',
]);

/**
 * Returns true when a scheduled tick arrived past the late-arrival skip tolerance,
 * preventing burst notifications after laptop sleep or offline gaps.
 */
export function isScheduledTickTooLate(
  scheduledForMs: number,
  now = Date.now(),
  toleranceMs = LATE_ARRIVAL_SKIP_MS,
): boolean {
  if (!Number.isFinite(scheduledForMs) || scheduledForMs <= 0) return false;
  return now - scheduledForMs > toleranceMs;
}

/**
 * Detects a process sleep/offline gap between consecutive scheduler ticks.
 */
export function detectSleepWakeGap(
  lastTickAtMs: number | undefined,
  now: number,
  toleranceMs = LATE_ARRIVAL_SKIP_MS,
): boolean {
  return toleranceMs > 0 && lastTickAtMs !== undefined && now - lastTickAtMs > toleranceMs;
}

/**
 * Validates an IANA timezone string, rejecting `Etc/*` device offsets and invalid names.
 */
export function resolveSafeIanaTimezone(timezone?: string): string {
  const candidate = timezone?.trim();
  if (candidate && !candidate.startsWith('Etc/')) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate });
      return candidate;
    } catch {
      // fall through
    }
  }
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local && !local.startsWith('Etc/')) return local;
  } catch {
    // fall through
  }
  return 'UTC';
}

/**
 * Formats a UTC epoch timestamp in the user's local IANA timezone before entering an LLM prompt
 * so lightweight models never confuse UTC clocks with local wall-clock time.
 */
export function formatLocalPromptTime(timestampMs: number, timezone?: string): string {
  const tz = resolveSafeIanaTimezone(timezone);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(timestampMs));
    const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} (${tz})`;
  } catch {
    return `${new Date(timestampMs).toISOString()} (UTC)`;
  }
}

/**
 * Enforces server-owned lifetime ceilings (24h hard cap for exploration/info categories).
 */
export function clampProactiveItemValidUntil(
  category: ProactiveCategory,
  proposedValidUntil: number,
  now = Date.now(),
): number {
  const safeProposed = Math.max(now + 60_000, proposedValidUntil);
  if (EXPLORATION_CATEGORIES.has(category)) {
    return Math.min(safeProposed, now + EXPLORATION_MAX_LIFETIME_MS);
  }
  return safeProposed;
}
