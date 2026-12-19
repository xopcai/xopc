import { randomUUID } from 'node:crypto';

import type { SuggestionIntent, SuggestionKind, SuggestionStyle } from '@xopcai/gateway-contract';

import { promptLexicalOverlap, type SuggestionCandidate } from './ranker.js';

export const MIN_PHASE_DURATION_MS = 5 * 60_000;
export const DEFAULT_CURRENT_DURATION_MS = 2 * 60 * 60_000;
export const MAX_SINGLE_PHASE_MS = 7 * 86_400_000;
export const MAX_SCHEDULE_HORIZON_MS = 14 * 86_400_000;
export const MAX_FUTURE_PHASES = 2;
export const MAX_REPLAN_COUNT = 2;

export type TimeBoundarySpec =
  | { afterMinutes: number }
  | { atLocal: string };

export type RawFuturePhase = {
  start: TimeBoundarySpec;
  end: TimeBoundarySpec;
  reason?: string;
  prompt: string;
  intent: SuggestionIntent;
  kind: SuggestionKind;
  style: SuggestionStyle;
};

export type GeneratedSuggestionPlan = {
  currentCandidates: SuggestionCandidate[];
  currentValidUntil?: TimeBoundarySpec;
  futurePhases: RawFuturePhase[];
  afterSchedule: 'expire' | 'replan';
  legacyNoSchedule?: boolean;
};

export type CompiledSchedulePhase = {
  suggestionId: string;
  phaseIndex: number;
  phaseReason: string;
  startAt: number;
  endAt: number;
  prompt: string;
  intent: SuggestionIntent;
  kind: SuggestionKind;
  style: SuggestionStyle;
};

export type CompiledSuggestionSchedule = {
  version: 1;
  generatedAt: number;
  timezone: string;
  afterSchedule: 'expire' | 'replan';
  phases: CompiledSchedulePhase[];
};

export type ScheduleResolution =
  | { kind: 'active'; phase: CompiledSchedulePhase }
  | { kind: 'gap'; nextRefreshAt: number }
  | { kind: 'expired'; afterSchedule: 'expire' | 'replan' };

export type PreviousPhaseSummary = {
  phaseIndex: number;
  phaseReason: string;
  prompt: string;
  intent: SuggestionIntent;
  startLocal: string;
  endLocal: string;
};

const SAFE_TZ_RE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,3}$/;
const WALL_CLOCK_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const EXPLICIT_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export function getDefaultTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.length <= 64 ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function normalizeTimeZone(tz?: string | null): string | null {
  if (typeof tz !== 'string') return null;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64 || !SAFE_TZ_RE.test(trimmed)) return null;
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone;
    return resolved || trimmed;
  } catch {
    return null;
  }
}

export function resolveTimeZone(tz?: string | null): string {
  return normalizeTimeZone(tz) ?? getDefaultTimeZone();
}

function extractLocalParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(epochMs));

  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const rawHour = Number(map.hour ?? 0);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute),
    second: Number(map.second ?? 0),
    weekday: map.weekday ?? '',
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatOffset(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'Z';
  const sign = offsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function formatLocalDateTime(epochMs: number, timeZone: string): {
  localDate: string;
  localTime: string;
  localDateTime: string;
  isoLocal: string;
  weekday: string;
  offset: string;
} {
  const p = extractLocalParts(epochMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const baseSec = Math.floor(epochMs / 1000) * 1000;
  const offsetMinutes = Math.round((asUtc - baseSec) / 60_000);
  const offset = formatOffset(offsetMinutes);
  const localDate = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  const localTime = `${pad2(p.hour)}:${pad2(p.minute)}`;
  const localDateTime = `${localDate}T${localTime}`;
  return {
    localDate,
    localTime,
    localDateTime,
    isoLocal: `${localDateTime}${offset}`,
    weekday: p.weekday,
    offset,
  };
}

export function parseLocalTimeToEpoch(raw: string, timeZone: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (EXPLICIT_OFFSET_RE.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const match = WALL_CLOCK_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? '0');
  const isEndOfDayMidnight = hour === 24 && minute === 0 && second === 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || (!isEndOfDayMidnight && hour > 23) || minute > 59 || second > 59) {
    return null;
  }
  // Reject calendar rollovers such as Feb 30 before rolling 24:00 to next day 00:00.
  const baseCheck = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  if (baseCheck.getUTCFullYear() !== year || baseCheck.getUTCMonth() !== month - 1 || baseCheck.getUTCDate() !== day) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day + (isEndOfDayMidnight ? 1 : 0), isEndOfDayMidnight ? 0 : hour, minute, second));

  const utcGuess = check.getTime();
  // Two-pass offset refinement handles DST boundaries deterministically without external deps.
  const parts1 = extractLocalParts(utcGuess, timeZone);
  const offset1 = Date.UTC(parts1.year, parts1.month - 1, parts1.day, parts1.hour, parts1.minute, parts1.second) - utcGuess;
  const epoch1 = utcGuess - offset1;

  const parts2 = extractLocalParts(epoch1, timeZone);
  const offset2 = Date.UTC(parts2.year, parts2.month - 1, parts2.day, parts2.hour, parts2.minute, parts2.second) - epoch1;
  const epoch2 = utcGuess - offset2;
  return Number.isFinite(epoch2) ? epoch2 : null;
}

export function resolveTimeBoundary(spec: TimeBoundarySpec, anchorMs: number, timeZone: string): number | null {
  if ('afterMinutes' in spec) {
    if (!Number.isFinite(spec.afterMinutes) || spec.afterMinutes <= 0) return null;
    return anchorMs + Math.round(spec.afterMinutes * 60_000);
  }
  return parseLocalTimeToEpoch(spec.atLocal, timeZone);
}

function sanitizePhaseReason(reason: string | undefined, fallback: string): string {
  if (!reason) return fallback;
  const cleaned = reason.replace(/[\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 48);
  return cleaned || fallback;
}

export function compileSuggestionSchedule(input: {
  now: number;
  timeZone: string;
  selectedCurrent: SuggestionCandidate | null;
  currentValidUntil?: TimeBoundarySpec;
  futurePhases: RawFuturePhase[];
  afterSchedule: 'expire' | 'replan';
  defaultCurrentDurationMs?: number;
  isFutureCandidateAllowed?: (candidate: SuggestionCandidate) => boolean;
}): CompiledSuggestionSchedule {
  const { now, timeZone, selectedCurrent, currentValidUntil, futurePhases, afterSchedule } = input;
  const defaultDuration = input.defaultCurrentDurationMs ?? DEFAULT_CURRENT_DURATION_MS;
  const phases: CompiledSchedulePhase[] = [];
  const seenPrompts: string[] = [];

  // If currentValidUntil is omitted/invalid, avoid letting the fallback duration overrun an explicit future phase start.
  let firstValidFutureStart: number | null = null;
  for (const raw of futurePhases.slice(0, MAX_FUTURE_PHASES)) {
    const startAt = resolveTimeBoundary(raw.start, now, timeZone);
    if (startAt !== null && startAt >= now + MIN_PHASE_DURATION_MS) {
      firstValidFutureStart = firstValidFutureStart === null ? startAt : Math.min(firstValidFutureStart, startAt);
    }
  }

  if (selectedCurrent) {
    const resolvedEnd = currentValidUntil ? resolveTimeBoundary(currentValidUntil, now, timeZone) : null;
    let rawEnd = resolvedEnd !== null && resolvedEnd > now ? resolvedEnd : now + defaultDuration;
    if ((resolvedEnd === null || resolvedEnd <= now) && firstValidFutureStart !== null) {
      rawEnd = Math.min(rawEnd, firstValidFutureStart);
    }
    const endAt = Math.min(
      now + MAX_SINGLE_PHASE_MS,
      Math.max(now + MIN_PHASE_DURATION_MS, rawEnd),
    );
    phases.push({
      suggestionId: randomUUID(),
      phaseIndex: 0,
      phaseReason: 'immediate',
      startAt: now,
      endAt,
      prompt: selectedCurrent.prompt,
      intent: selectedCurrent.intent,
      kind: selectedCurrent.kind,
      style: selectedCurrent.style,
    });
    seenPrompts.push(selectedCurrent.prompt);
  }

  let cursor = phases[0]?.endAt ?? now;
  const maxHorizon = now + MAX_SCHEDULE_HORIZON_MS;
  let nextFutureIndex = 1;

  for (const raw of futurePhases.slice(0, MAX_FUTURE_PHASES)) {
    if (seenPrompts.some(prev => prev === raw.prompt || promptLexicalOverlap(prev, raw.prompt) >= 0.75)) continue;
    if (input.isFutureCandidateAllowed && !input.isFutureCandidateAllowed(raw)) continue;

    let startAt = resolveTimeBoundary(raw.start, now, timeZone);
    let endAt = resolveTimeBoundary(raw.end, now, timeZone);
    if (startAt === null || endAt === null) continue;
    if (startAt >= maxHorizon) continue;

    if (startAt < cursor) {
      if (endAt >= cursor + MIN_PHASE_DURATION_MS) {
        startAt = cursor;
      } else {
        continue;
      }
    }
    endAt = Math.min(endAt, startAt + MAX_SINGLE_PHASE_MS, maxHorizon);
    if (endAt - startAt < MIN_PHASE_DURATION_MS) continue;

    phases.push({
      suggestionId: randomUUID(),
      phaseIndex: nextFutureIndex++,
      phaseReason: sanitizePhaseReason(raw.reason, 'scheduled_follow_up'),
      startAt,
      endAt,
      prompt: raw.prompt,
      intent: raw.intent,
      kind: raw.kind,
      style: raw.style,
    });
    seenPrompts.push(raw.prompt);
    cursor = endAt;
  }

  return {
    version: 1,
    generatedAt: now,
    timezone: timeZone,
    afterSchedule,
    phases,
  };
}

export function parseCompiledSchedule(scheduleJson: string | null | undefined): CompiledSuggestionSchedule | null {
  if (!scheduleJson) return null;
  try {
    const parsed = JSON.parse(scheduleJson) as CompiledSuggestionSchedule;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.phases)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveScheduleAt(schedule: CompiledSuggestionSchedule, now: number): ScheduleResolution {
  for (const phase of schedule.phases) {
    if (phase.startAt <= now && now < phase.endAt) {
      return { kind: 'active', phase };
    }
  }
  for (const phase of schedule.phases) {
    if (phase.startAt > now) {
      return { kind: 'gap', nextRefreshAt: phase.startAt };
    }
  }
  return { kind: 'expired', afterSchedule: schedule.afterSchedule };
}

export function findPhaseBySuggestionId(
  schedule: CompiledSuggestionSchedule,
  suggestionId: string,
): CompiledSchedulePhase | undefined {
  return schedule.phases.find(phase => phase.suggestionId === suggestionId);
}

export function findLatestServedPhase(
  schedule: CompiledSuggestionSchedule,
  now: number,
): CompiledSchedulePhase | undefined {
  const active = schedule.phases.find(phase => phase.startAt <= now && now < phase.endAt);
  if (active) return active;
  let latest: CompiledSchedulePhase | undefined;
  for (const phase of schedule.phases) {
    if (phase.startAt <= now) latest = phase;
  }
  return latest;
}

export function summarizeSchedulePhasesForPrompt(
  schedule: CompiledSuggestionSchedule,
  timeZone: string,
): PreviousPhaseSummary[] {
  return schedule.phases.map(phase => ({
    phaseIndex: phase.phaseIndex,
    phaseReason: phase.phaseReason,
    prompt: phase.prompt,
    intent: phase.intent,
    startLocal: formatLocalDateTime(phase.startAt, timeZone).localDateTime,
    endLocal: formatLocalDateTime(phase.endAt, timeZone).localDateTime,
  }));
}
