import { CronExpressionParser } from 'cron-parser';

export type ScheduleRule =
  | { kind: 'once'; at: string }
  | { kind: 'interval'; everyMs: number; anchorMs?: number }
  | { kind: 'cron'; expr: string; tz?: string };

export type ScheduleValidationErrorCode =
  | 'INVALID_ONCE_TIME'
  | 'INVALID_INTERVAL'
  | 'INVALID_TIMEZONE'
  | 'INVALID_CRON';

export class ScheduleValidationError extends Error {
  constructor(
    readonly code: ScheduleValidationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ScheduleValidationError';
  }
}

function parseAtMs(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function resolveDefaultTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function computeNextScheduleRunAtMs(
  schedule: ScheduleRule,
  fromMs = Date.now(),
): number | undefined {
  if (schedule.kind === 'once') {
    const atMs = parseAtMs(schedule.at);
    return atMs != null && atMs > fromMs ? atMs : undefined;
  }
  if (schedule.kind === 'interval') {
    if (!Number.isFinite(schedule.everyMs) || schedule.everyMs <= 0) return undefined;
    const anchor = schedule.anchorMs ?? fromMs;
    if (anchor > fromMs) return anchor;
    const elapsed = fromMs - anchor;
    return anchor + (Math.floor(elapsed / schedule.everyMs) + 1) * schedule.everyMs;
  }
  try {
    return CronExpressionParser.parse(schedule.expr, {
      currentDate: new Date(fromMs),
      tz: schedule.tz,
    }).next().getTime();
  } catch {
    return undefined;
  }
}

/**
 * Normalizes and validates a `once`, `interval`, or `cron` schedule rule so
 * AutomationService and ChatScheduleService share identical timezone, anchor,
 * and next-run invariants.
 */
export function normalizeAndValidateScheduleRule<T extends ScheduleRule>(
  rule: T,
  nowMs = Date.now(),
  options?: { defaultAnchorMs?: number },
): T {
  if (rule.kind === 'once') {
    const atMs = parseAtMs(rule.at);
    if (atMs === undefined || atMs <= nowMs) {
      throw new ScheduleValidationError('INVALID_ONCE_TIME', 'Choose a future run date and time.');
    }
    return rule;
  }
  if (rule.kind === 'interval') {
    if (!Number.isFinite(rule.everyMs) || rule.everyMs <= 0) {
      throw new ScheduleValidationError('INVALID_INTERVAL', 'Interval must be a positive duration.');
    }
    return {
      ...rule,
      anchorMs: rule.anchorMs ?? options?.defaultAnchorMs ?? nowMs,
    };
  }
  const tz = rule.tz?.trim() || resolveDefaultTimeZone();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new ScheduleValidationError('INVALID_TIMEZONE', `Invalid timezone: ${tz}`);
  }
  const normalized = { ...rule, expr: rule.expr.trim(), tz };
  if (computeNextScheduleRunAtMs(normalized, nowMs) === undefined) {
    throw new ScheduleValidationError('INVALID_CRON', 'Invalid cron expression or no upcoming run');
  }
  return normalized;
}

export function timerDelayUntil(targetMs: number, nowMs = Date.now()): number {
  return Math.max(0, Math.min(targetMs - nowMs, 2 ** 31 - 1));
}
