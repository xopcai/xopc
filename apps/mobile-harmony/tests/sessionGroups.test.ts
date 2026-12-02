import { describe, expect, it } from 'vitest';

import {
  formatSessionTimestamp,
  groupChatSessions,
  secondarySessionAgentName,
  sessionAge,
} from '../entry/src/main/ets/common/sessionGroups.ets';

const item = (key: string, updatedAt = '2026-09-17T10:00:00', status = 'active') => ({ key, updatedAt, messageCount: 1, status });

describe('conversation grouping', () => {
  it('uses mobile relative-time boundaries and tolerates invalid or future timestamps', () => {
    const now = Date.parse('2026-09-17T12:00:00Z');
    for (const [minutes, unit, count] of [[-1, 'now', 0], [0, 'now', 0], [59, 'minute', 59], [60, 'hour', 1],
      [1440, 'day', 1], [10080, 'week', 1], [50400, 'date', 5]] as const) {
      expect(sessionAge(new Date(now - minutes * 60000).toISOString(), now)).toEqual({ unit, count });
    }
    expect(sessionAge('bad', now).unit).toBe('invalid');
  });

  it('matches mobile calendar groups, including Monday boundaries and invalid dates', () => {
    const rows = [item('today'), item('yesterday', '2026-09-16'), item('week', '2026-09-14'),
      item('last', '2026-09-07'), item('month', '2026-09-01'), item('old', '2026-08-01'), item('bad', 'bad')];
    expect(groupChatSessions(rows, new Date('2026-09-17T12:00:00')).map(group => group.id))
      .toEqual(['today', 'yesterday', 'this_week', 'last_week', 'this_month', '2026-08', 'earlier']);
  });

  it('places pinned conversations in a top pinned group ahead of date groups', () => {
    const rows = [
      item('today', '2026-09-17T10:00:00'),
      item('old-pinned', '2026-08-01T10:00:00', 'pinned'),
      item('yesterday', '2026-09-16T10:00:00'),
    ];
    const groups = groupChatSessions(rows, new Date('2026-09-17T12:00:00'));
    expect(groups.map(group => group.id)).toEqual(['pinned', 'today', 'yesterday']);
    expect(groups[0].items.map(row => row.key)).toEqual(['old-pinned']);
  });

  it('shows secondary agent name only for non-default agents', () => {
    expect(secondarySessionAgentName('main', 'main', 'Main')).toBe('');
    expect(secondarySessionAgentName('architect', 'architect', '架构专家')).toBe('');
    expect(secondarySessionAgentName('architect', 'main', '架构专家')).toBe('架构专家');
    expect(secondarySessionAgentName('', 'main', 'Main')).toBe('');
    expect(secondarySessionAgentName(undefined, 'main', 'Main')).toBe('');
  });

  it('formats semantic timestamps that complement section headers', () => {
    // Wednesday, 2026-12-02 11:00 local time
    const now = new Date(2026, 11, 2, 11, 0, 0);
    const sameMinute = new Date(2026, 11, 2, 10, 59, 40).toISOString();
    const tenMinAgo = new Date(2026, 11, 2, 10, 50, 0).toISOString();
    const threeHoursAgo = new Date(2026, 11, 2, 8, 5, 0).toISOString();
    const yesterday = new Date(2026, 11, 1, 19, 30, 0).toISOString();
    const mondayThisWeek = new Date(2026, 10, 30, 14, 0, 0).toISOString();
    const sundayLastWeek = new Date(2026, 10, 29, 14, 0, 0).toISOString();
    const previousYear = new Date(2025, 4, 3, 9, 0, 0).toISOString();

    expect(formatSessionTimestamp(sameMinute, 'zh', 'today', now)).toBe('刚刚');
    expect(formatSessionTimestamp(tenMinAgo, 'zh', 'today', now)).toBe('10分钟前');
    expect(formatSessionTimestamp(threeHoursAgo, 'zh', 'today', now)).toBe('08:05');
    expect(formatSessionTimestamp(yesterday, 'zh', 'yesterday', now)).toBe('19:30');
    expect(formatSessionTimestamp(yesterday, 'zh', 'pinned', now)).toBe('昨天 19:30');
    expect(formatSessionTimestamp(mondayThisWeek, 'zh', 'this_week', now)).toBe('周一');
    expect(formatSessionTimestamp(sundayLastWeek, 'zh', 'last_week', now)).toBe('11/29');
    expect(formatSessionTimestamp(previousYear, 'zh', '2025-05', now)).toBe('2025/5/3');

    expect(formatSessionTimestamp(sameMinute, 'en', 'today', now)).toBe('Now');
    expect(formatSessionTimestamp(tenMinAgo, 'en', 'today', now)).toBe('10m');
    expect(formatSessionTimestamp(mondayThisWeek, 'en', 'this_week', now)).toBe('Mon');
    expect(formatSessionTimestamp(sundayLastWeek, 'en', 'last_week', now)).toBe('Nov 29');
    expect(formatSessionTimestamp('invalid', 'zh', 'today', now)).toBe('');
  });
});
