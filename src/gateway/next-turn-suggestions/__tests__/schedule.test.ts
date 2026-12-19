import { describe, expect, it } from 'vitest';

import { parseSuggestionPlan } from '../generator.js';
import {
  compileSuggestionSchedule,
  findLatestServedPhase,
  findPhaseBySuggestionId,
  formatLocalDateTime,
  MAX_SCHEDULE_HORIZON_MS,
  MAX_SINGLE_PHASE_MS,
  MIN_PHASE_DURATION_MS,
  normalizeTimeZone,
  parseLocalTimeToEpoch,
  resolveScheduleAt,
} from '../schedule.js';

describe('next turn suggestion temporal schedule', () => {
  it('validates IANA timezones and converts wall-clock local timestamps accurately', () => {
    expect(normalizeTimeZone('Asia/Shanghai')).toBe('Asia/Shanghai');
    expect(normalizeTimeZone('UTC')).toBe('UTC');
    expect(normalizeTimeZone('Mars/Olympus')).toBeNull();
    expect(normalizeTimeZone('')).toBeNull();

    const epoch = parseLocalTimeToEpoch('2026-12-19T15:30', 'Asia/Shanghai');
    expect(epoch).toBe(Date.parse('2026-12-19T15:30:00+08:00'));

    const formatted = formatLocalDateTime(epoch!, 'Asia/Shanghai');
    expect(formatted.localDate).toBe('2026-12-19');
    expect(formatted.localTime).toBe('15:30');
    expect(formatted.offset).toBe('+08:00');

    // Reject impossible calendar dates.
    expect(parseLocalTimeToEpoch('2026-02-30T10:00', 'Asia/Shanghai')).toBeNull();
  });

  it('parses LLM-generated temporal plans and tolerates individual malformed future phases', () => {
    const raw = JSON.stringify({
      current: {
        validUntil: { atLocal: '2026-12-19T14:55' },
        candidates: [
          { prompt: '再模拟两个客户可能会问的尖锐问题', intent: 'challenge', kind: 'action', style: 'direct' },
          { prompt: '把提纲压缩成三句话', intent: 'refine', kind: 'action', style: 'terse' },
        ],
      },
      futurePhases: [
        {
          start: { atLocal: '2026-12-19T16:00' },
          end: { atLocal: '2026-12-19T22:00' },
          reason: 'post_meeting_recap',
          prompt: '帮我整理刚才会议的纪要和待办',
          intent: 'plan',
          kind: 'action',
          style: 'direct',
        },
        {
          start: { afterMinutes: -5 }, // invalid negative offset: dropped individually
          end: { afterMinutes: 10 },
          prompt: '无效阶段',
        },
      ],
      afterSchedule: 'expire',
    });

    const plan = parseSuggestionPlan(raw);
    expect(plan).toBeDefined();
    expect(plan?.currentCandidates).toHaveLength(2);
    expect(plan?.currentValidUntil).toEqual({ atLocal: '2026-12-19T14:55' });
    expect(plan?.futurePhases).toHaveLength(1);
    expect(plan?.futurePhases[0]).toMatchObject({
      reason: 'post_meeting_recap',
      prompt: '帮我整理刚才会议的纪要和待办',
      intent: 'plan',
    });
    expect(plan?.afterSchedule).toBe('expire');
  });

  it('compiles non-overlapping phases with quiet gaps, enforces guardrails, and always resolves at most one phase', () => {
    const now = Date.parse('2026-12-19T13:30:00+08:00');
    const schedule = compileSuggestionSchedule({
      now,
      timeZone: 'Asia/Shanghai',
      selectedCurrent: {
        prompt: '再模拟两个客户可能会问的尖锐问题',
        intent: 'challenge',
        kind: 'action',
        style: 'direct',
      },
      currentValidUntil: { atLocal: '2026-12-19T14:55' },
      futurePhases: [
        {
          start: { atLocal: '2026-12-19T16:00' },
          end: { atLocal: '2026-12-19T22:00' },
          reason: 'post_meeting_recap',
          prompt: '帮我整理刚才会议的纪要和待办',
          intent: 'plan',
          kind: 'action',
          style: 'direct',
        },
        {
          start: { atLocal: '2026-12-20T09:00' },
          end: { atLocal: '2026-12-20T18:00' },
          reason: 'next_day_follow_up',
          prompt: '昨天客户会后的跟进邮件要发了吗？',
          intent: 'verify',
          kind: 'question',
          style: 'conversational',
        },
      ],
      afterSchedule: 'expire',
    });

    expect(schedule.phases).toHaveLength(3);
    expect(schedule.phases.map(p => p.phaseIndex)).toEqual([0, 1, 2]);

    // 14:00 -> Phase 0 active
    const at1400 = resolveScheduleAt(schedule, Date.parse('2026-12-19T14:00:00+08:00'));
    expect(at1400).toMatchObject({ kind: 'active', phase: { phaseIndex: 0, prompt: '再模拟两个客户可能会问的尖锐问题' } });

    // 15:15 -> quiet gap during meeting, nextRefreshAt points to 16:00
    const at1515 = resolveScheduleAt(schedule, Date.parse('2026-12-19T15:15:00+08:00'));
    expect(at1515).toEqual({ kind: 'gap', nextRefreshAt: Date.parse('2026-12-19T16:00:00+08:00') });

    // 16:30 -> Phase 1 active
    const at1630 = resolveScheduleAt(schedule, Date.parse('2026-12-19T16:30:00+08:00'));
    expect(at1630).toMatchObject({ kind: 'active', phase: { phaseIndex: 1, phaseReason: 'post_meeting_recap' } });

    // 23:00 -> overnight gap, nextRefreshAt points to 09:00 next day
    const at2300 = resolveScheduleAt(schedule, Date.parse('2026-12-19T23:00:00+08:00'));
    expect(at2300).toEqual({ kind: 'gap', nextRefreshAt: Date.parse('2026-12-20T09:00:00+08:00') });

    // Next day 10:00 -> Phase 2 active
    const atNextDay = resolveScheduleAt(schedule, Date.parse('2026-12-20T10:00:00+08:00'));
    expect(atNextDay).toMatchObject({ kind: 'active', phase: { phaseIndex: 2, phaseReason: 'next_day_follow_up' } });

    // After 18:00 next day -> expired
    const afterAll = resolveScheduleAt(schedule, Date.parse('2026-12-20T18:05:00+08:00'));
    expect(afterAll).toEqual({ kind: 'expired', afterSchedule: 'expire' });

    // Lookup helpers work across all phases
    const phase1Id = schedule.phases[1]!.suggestionId;
    expect(findPhaseBySuggestionId(schedule, phase1Id)?.phaseIndex).toBe(1);
    expect(findLatestServedPhase(schedule, Date.parse('2026-12-19T23:00:00+08:00'))?.phaseIndex).toBe(1);
  });

  it('clamps ultra-short and ultra-long LLM durations to safe guardrails', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    const schedule = compileSuggestionSchedule({
      now,
      timeZone: 'UTC',
      selectedCurrent: { prompt: '先跑一次单测验证', intent: 'verify', kind: 'action', style: 'direct' },
      currentValidUntil: { afterMinutes: 1 }, // below 5m minimum
      futurePhases: [
        {
          start: { afterMinutes: 2 }, // overlaps Phase 0 -> clamped to Phase 0 end
          end: { afterMinutes: 30 * 24 * 60 }, // exceeds 7d single phase cap
          reason: 'long_follow_up',
          prompt: '确认线上指标是否恢复正常',
          intent: 'verify',
          kind: 'action',
          style: 'direct',
        },
      ],
      afterSchedule: 'replan',
    });

    expect(schedule.phases).toHaveLength(2);
    expect(schedule.phases[0]!.endAt - schedule.phases[0]!.startAt).toBe(MIN_PHASE_DURATION_MS);
    expect(schedule.phases[1]!.startAt).toBe(schedule.phases[0]!.endAt);
    expect(schedule.phases[1]!.endAt - schedule.phases[1]!.startAt).toBe(MAX_SINGLE_PHASE_MS);
    expect(schedule.phases[1]!.endAt).toBeLessThanOrEqual(now + MAX_SCHEDULE_HORIZON_MS);
  });

  it('supports 24:00 midnight timestamps, caps fallback current duration before an earlier future phase, and drops near-duplicate phases', () => {
    expect(parseLocalTimeToEpoch('2026-12-19T24:00', 'Asia/Shanghai')).toBe(Date.parse('2026-12-20T00:00:00+08:00'));

    const now = Date.parse('2026-12-19T14:00:00+08:00');
    const schedule = compileSuggestionSchedule({
      now,
      timeZone: 'Asia/Shanghai',
      selectedCurrent: { prompt: '先把排查 SQL 跑一下看看结果', intent: 'execute', kind: 'action', style: 'direct' },
      // No currentValidUntil provided -> default 2h fallback must not overrun futurePhase starting in 30m.
      futurePhases: [
        {
          start: { afterMinutes: 30 },
          end: { afterMinutes: 120 },
          reason: 'after_sql_check',
          prompt: '排查跑完了，根据慢查询日志继续优化索引',
          intent: 'verify',
          kind: 'action',
          style: 'direct',
        },
        {
          start: { afterMinutes: 150 },
          end: { afterMinutes: 240 },
          reason: 'near_dup',
          prompt: '排查跑完了，根据慢查询日志优化索引',
          intent: 'verify',
          kind: 'action',
          style: 'direct',
        },
      ],
      afterSchedule: 'expire',
    });

    expect(schedule.phases).toHaveLength(2);
    expect(schedule.phases[0]!.endAt).toBe(now + 30 * 60_000);
    expect(schedule.phases[1]!.startAt).toBe(now + 30 * 60_000);
    expect(schedule.phases[1]!.phaseReason).toBe('after_sql_check');
  });
});
