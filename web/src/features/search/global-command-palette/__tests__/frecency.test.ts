// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  __resetFrecencyForTests,
  getFrecencyBoost,
  getRecentHitIds,
  recordPaletteUsage,
} from '@/features/search/global-command-palette/frecency';

describe('command palette frecency', () => {
  beforeEach(() => {
    __resetFrecencyForTests();
  });

  it('boosts frequently used items and tracks recent order', () => {
    const base = 1_700_000_000_000;
    expect(getFrecencyBoost('route:notes', base)).toBe(0);

    recordPaletteUsage('route:notes', base);
    recordPaletteUsage('route:tasks', base + 1000);
    recordPaletteUsage('route:notes', base + 2000);

    const notesBoost = getFrecencyBoost('route:notes', base + 3000);
    const tasksBoost = getFrecencyBoost('route:tasks', base + 3000);
    expect(notesBoost).toBeGreaterThan(tasksBoost);
    expect(notesBoost).toBeLessThanOrEqual(0.55);
    expect(getRecentHitIds(5)).toEqual(['route:notes', 'route:tasks']);
  });

  it('decays frecency score over time', () => {
    const base = 1_700_000_000_000;
    recordPaletteUsage('route:calendar', base);
    const fresh = getFrecencyBoost('route:calendar', base);
    const afterTwoWeeks = getFrecencyBoost('route:calendar', base + 14 * 24 * 60 * 60 * 1000);
    expect(afterTwoWeeks).toBeLessThan(fresh);
  });
});
