import type { CalendarOccurrence } from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import {
  getMonthGridDays,
  layoutDayOccurrences,
  snapMinutes,
  startOfLocalDay,
  startOfWeekMonday,
} from '../calendar-utils';

function makeOcc(id: string, day: Date, startHour: number, startMin: number, endHour: number, endMin: number): CalendarOccurrence {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour, startMin, 0, 0).getTime();
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour, endMin, 0, 0).getTime();
  return {
    id,
    eventId: id,
    occurrenceId: id,
    occurrenceDate: '2026-12-03',
    isRecurringInstance: false,
    title: id,
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    startAtMs: start,
    endAtMs: end,
    allDay: false,
    timezone: 'Asia/Shanghai',
    status: 'confirmed',
    category: 'meeting',
    source: 'manual',
    createdBy: 'user',
    revision: 1,
    createdAtMs: start,
    updatedAtMs: start,
  };
}

describe('calendar-utils', () => {
  it('snaps minutes to 15-minute intervals within day bounds', () => {
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(53)).toBe(60);
    expect(snapMinutes(25 * 60)).toBe(24 * 60);
  });

  it('computes Monday-start weeks and 42-cell month grids', () => {
    const thursday = new Date(2026, 11, 3); // Dec 3, 2026 is Thursday
    const monday = startOfWeekMonday(thursday);
    expect(monday.getDay()).toBe(1);
    expect(monday.getDate()).toBe(30); // Nov 30, 2026

    const grid = getMonthGridDays(thursday);
    expect(grid).toHaveLength(42);
    expect(grid[0]?.getDay()).toBe(1);
  });

  it('packs overlapping events into non-overlapping side-by-side columns', () => {
    const day = startOfLocalDay(new Date(2026, 11, 3));
    const a = makeOcc('a', day, 10, 0, 11, 0);
    const b = makeOcc('b', day, 10, 30, 11, 30);
    const c = makeOcc('c', day, 11, 0, 12, 0); // fits into column 0 after a ends!
    const d = makeOcc('d', day, 14, 0, 15, 0); // isolated afternoon event -> 1 column

    const positioned = layoutDayOccurrences([a, b, c, d], day, 60);
    const byId = new Map(positioned.map((p) => [p.occurrence.id, p]));

    expect(byId.get('a')?.totalColumns).toBe(2);
    expect(byId.get('a')?.column).toBe(0);
    expect(byId.get('b')?.totalColumns).toBe(2);
    expect(byId.get('b')?.column).toBe(1);
    expect(byId.get('c')?.totalColumns).toBe(2);
    expect(byId.get('c')?.column).toBe(0);
    expect(byId.get('d')?.totalColumns).toBe(1);
    expect(byId.get('d')?.column).toBe(0);
  });
});
