import type { XopcChatRow } from '../model/chat';

export const CHAT_TIME_SEPARATOR_GAP_MS: number = 30 * 60 * 1000;
const SECOND_TIMESTAMP_THRESHOLD: number = 1_000_000_000_000;
const scratchCurrentDate: Date = new Date(0);
const scratchPreviousDate: Date = new Date(0);
const scratchNowDate: Date = new Date(0);
const scratchYesterdayDate: Date = new Date(0);

function normalizeTimestampNumber(raw: number): number | undefined {
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  const scaled = raw < SECOND_TIMESTAMP_THRESHOLD ? raw * 1000 : raw;
  return Number.isFinite(scaled) && scaled > 0 ? Math.round(scaled) : undefined;
}

export function parseChatTimestamp(raw: number | string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === 'number') return normalizeTimestampNumber(raw);
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return normalizeTimestampNumber(Number(trimmed));
  const parsed = Date.parse(trimmed);
  return normalizeTimestampNumber(parsed);
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

export function shouldShowChatTimeSeparator(
  timestampMs: number | undefined,
  previousTimestampMs: number | undefined,
): boolean {
  if (timestampMs === undefined || !Number.isFinite(timestampMs) || timestampMs <= 0) return false;
  if (previousTimestampMs === undefined || !Number.isFinite(previousTimestampMs) || previousTimestampMs <= 0) return true;
  scratchCurrentDate.setTime(timestampMs);
  scratchPreviousDate.setTime(previousTimestampMs);
  if (!isSameLocalDay(scratchCurrentDate, scratchPreviousDate)) return true;
  return timestampMs - previousTimestampMs >= CHAT_TIME_SEPARATOR_GAP_MS;
}

export function formatChatTimeSeparator(
  timestampMs: number,
  nowMs: number,
  language: string,
): string {
  scratchCurrentDate.setTime(timestampMs);
  scratchNowDate.setTime(nowMs);
  scratchYesterdayDate.setTime(nowMs);
  scratchYesterdayDate.setDate(scratchNowDate.getDate() - 1);
  const isZh = language.toLowerCase().startsWith('zh');
  const locale = isZh ? 'zh-CN' : 'en-US';

  let day: string;
  if (isSameLocalDay(scratchCurrentDate, scratchNowDate)) {
    day = isZh ? '今天' : 'Today';
  } else if (isSameLocalDay(scratchCurrentDate, scratchYesterdayDate)) {
    day = isZh ? '昨天' : 'Yesterday';
  } else if (scratchCurrentDate.getFullYear() === scratchNowDate.getFullYear()) {
    day = scratchCurrentDate.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  } else {
    day = scratchCurrentDate.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  const time = scratchCurrentDate.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return day + ' ' + time;
}

export function chatTimeSeparatorLabel(
  rows: XopcChatRow[],
  index: number,
  nowMs: number,
  language: string,
): string {
  const current = rows[index]?.timestampMs;
  if (current === undefined || !Number.isFinite(current) || current <= 0) return '';
  let previous: number | undefined = undefined;
  for (let i = index - 1; i >= 0; i--) {
    const value = rows[i].timestampMs;
    if (value !== undefined && Number.isFinite(value) && value > 0) {
      previous = value;
      break;
    }
  }
  return shouldShowChatTimeSeparator(current, previous) ? formatChatTimeSeparator(current, nowMs, language) : '';
}
