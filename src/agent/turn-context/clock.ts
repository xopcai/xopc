/**
 * Deterministic local clock and 14-day calendar formatters for `<turn_context>`.
 */

export function resolveSafeTimezone(timezone?: string): string {
  const candidate = timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function formatUtcOffset(timezone: string, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'longOffset',
    }).formatToParts(now);
    const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
    if (raw === 'GMT' || raw === 'UTC') return 'UTC+00:00';
    const match = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
    if (match) {
      const sign = match[1]!;
      const hours = match[2]!.padStart(2, '0');
      const minutes = (match[3] ?? '00').padStart(2, '0');
      return `UTC${sign}${hours}:${minutes}`;
    }
  } catch {
    // Fall through to UTC fallback.
  }
  return 'UTC+00:00';
}

/** Human-friendly city/zone label (e.g. `Asia/Shanghai` -> `Shanghai time`, `UTC` -> `UTC`). */
export function formatShortTimezoneLabel(timezone: string): string {
  if (!timezone || timezone === 'UTC' || timezone === 'Etc/UTC') return 'UTC';
  const segments = timezone.split('/');
  const leaf = segments[segments.length - 1] ?? timezone;
  return `${leaf.replaceAll('_', ' ')} time`;
}

/**
 * Format exact local timestamp line:
 * `It is Sunday, November 29, 2026 at 10:36:00 (Asia/Shanghai, UTC+08:00).`
 */
export function formatLocalClockLine(nowMs: number, timezone?: string): string {
  const tz = resolveSafeTimezone(timezone);
  const now = new Date(nowMs);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }

  const weekday = map.weekday ?? 'Unknown';
  const month = map.month ?? 'Unknown';
  const day = map.day ?? '1';
  const year = map.year ?? String(now.getUTCFullYear());
  const hour = (map.hour ?? '00').padStart(2, '0');
  const minute = (map.minute ?? '00').padStart(2, '0');
  const second = (map.second ?? '00').padStart(2, '0');
  const offset = formatUtcOffset(tz, now);

  return `It is ${weekday}, ${month} ${day}, ${year} at ${hour}:${minute}:${second} (${tz}, ${offset}).`;
}

/**
 * Format upcoming 14 calendar days starting today in the resolved timezone:
 * `Starting today, the next 14 days are Sun Nov 29, Mon Nov 30, ..., and Sat Dec 12.`
 */
export function formatNext14DaysLine(nowMs: number, timezone?: string): string {
  const tz = resolveSafeTimezone(timezone);
  const now = new Date(nowMs);
  const ymdParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const ymd: Record<string, number> = {};
  for (const part of ymdParts) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      ymd[part.type] = Number.parseInt(part.value, 10);
    }
  }

  const baseYear = ymd.year ?? now.getUTCFullYear();
  const baseMonth = (ymd.month ?? (now.getUTCMonth() + 1)) - 1;
  const baseDay = ymd.day ?? now.getUTCDate();

  // Anchor each day at 12:00 UTC on the calendar date so DST transitions never skip or duplicate a day.
  const dayFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const labels: string[] = [];
  for (let offset = 0; offset < 14; offset += 1) {
    const date = new Date(Date.UTC(baseYear, baseMonth, baseDay + offset, 12, 0, 0));
    const parts = dayFormatter.formatToParts(date);
    const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
    const month = parts.find((part) => part.type === 'month')?.value ?? '';
    const day = parts.find((part) => part.type === 'day')?.value ?? '';
    labels.push(`${weekday} ${month} ${day}`);
  }

  const head = labels.slice(0, -1).join(', ');
  const tail = labels[labels.length - 1] ?? '';
  return `Starting today, the next 14 days are ${head}, and ${tail}.`;
}

/** Format `10:15 Shanghai time` for recent same-day timestamps, or `Nov 29 at 10:15 Shanghai time` otherwise. */
export function formatShortLocalTime(timestampMs: number, timezone?: string, referenceNowMs = Date.now()): string {
  const tz = resolveSafeTimezone(timezone);
  const target = new Date(timestampMs);
  const ref = new Date(referenceNowMs);
  const dayFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const sameDay = dayFmt.format(target) === dayFmt.format(ref);
  const timeParts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(target);

  const map: Record<string, string> = {};
  for (const part of timeParts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }

  const hhmm = `${(map.hour ?? '00').padStart(2, '0')}:${(map.minute ?? '00').padStart(2, '0')}`;
  const tzLabel = formatShortTimezoneLabel(tz);
  if (sameDay) {
    return `${hhmm} ${tzLabel}`;
  }
  return `${map.month ?? ''} ${map.day ?? ''} at ${hhmm} ${tzLabel}`.trim();
}

/** Format `Friday, December 4, 2026 at 17:00 Shanghai time` for upcoming scheduled runs. */
export function formatScheduledLocalTime(timestampMs: number, timezone?: string): string {
  const tz = resolveSafeTimezone(timezone);
  const target = new Date(timestampMs);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(target);

  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }

  const hhmm = `${(map.hour ?? '00').padStart(2, '0')}:${(map.minute ?? '00').padStart(2, '0')}`;
  return `${map.weekday ?? ''}, ${map.month ?? ''} ${map.day ?? ''}, ${map.year ?? ''} at ${hhmm} ${formatShortTimezoneLabel(tz)}`.trim();
}
