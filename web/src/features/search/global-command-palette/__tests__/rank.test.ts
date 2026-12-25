import { describe, expect, it } from 'vitest';

import { computeMatchIndices, hitRank, sortHits, textMatchRank } from '@/features/search/global-command-palette/rank';

describe('textMatchRank', () => {
  it('prefers exact over prefix over includes', () => {
    expect(textMatchRank('settings', 'settings')).toBe(0);
    expect(textMatchRank('settings', 'set')).toBe(1);
    expect(textMatchRank('open settings panel', 'settings')).toBeGreaterThan(1);
  });

  it('supports multi-token AND, Pinyin, and acronym subsequence matches', () => {
    const multi = textMatchRank('HTTP gateway listen port', 'gateway port');
    expect(multi).not.toBeNull();
    expect(multi!).toBeGreaterThan(2);

    const acronym = textMatchRank('Gateway Port', 'gp');
    expect(acronym).not.toBeNull();

    const pinyin = textMatchRank('浏览器自动化', 'llq');
    expect(pinyin).not.toBeNull();
  });

  it('computes matched character indices for substring, fuzzy, and pinyin queries', () => {
    expect(computeMatchIndices('Gateway Port', 'port')).toEqual([8, 9, 10, 11]);
    expect(computeMatchIndices('Gateway Port', 'gp')).toEqual([0, 8]);
    expect(computeMatchIndices('浏览器自动化', 'llq')).toEqual([0, 1, 2]);
  });

  it('returns null when no match', () => {
    expect(textMatchRank('settings', 'xyz')).toBeNull();
  });
});

describe('hitRank', () => {
  it('matches against title/subtitle/keywords', () => {
    const seed = {
      kind: 'route' as const,
      id: 'route:settings',
      title: 'Settings',
      subtitle: 'Open settings',
      groupLabel: 'Navigate',
      keywords: ['config', 'appearance'],
      run: () => {},
    };

    expect(hitRank(seed, 'settings')).not.toBeNull();
    expect(hitRank(seed, 'config')).not.toBeNull();
    expect(hitRank(seed, 'missing')).toBeNull();
  });

  it('does not crash in sortHits if a hit ever has an empty or missing groupLabel', () => {
    const hits = [
      { kind: 'calendar_event' as const, id: 'cal:1', title: 'Standup', rank: 0, groupLabel: undefined as unknown as string, run: () => {} },
      { kind: 'route' as const, id: 'route:1', title: 'Standup', rank: 0, groupLabel: 'Navigate', run: () => {} },
    ];
    expect(() => sortHits(hits)).not.toThrow();
  });
});

