// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import {
  formatCompactSessionTime,
  isProjectCollapsed,
  readProjectCollapseState,
  readSessionView,
  readSessionViewOrder,
  SESSION_VIEW_ORDER_STORAGE_KEY,
  SESSION_VIEW_STORAGE_KEY,
  SESSION_VIEWS,
  writeProjectCollapseState,
} from '@/components/shell/sidebar-task-list/sidebar-task-list-shared';

afterEach(() => {
  localStorage.clear();
});

describe('sidebar session view preferences', () => {
  it('exposes only recent and projects views', () => {
    expect(SESSION_VIEWS).toEqual(['recent', 'projects']);
  });

  it('falls back to recent when legacy experts view was persisted', () => {
    localStorage.setItem(SESSION_VIEW_STORAGE_KEY, 'experts');
    expect(readSessionView()).toBe('recent');

    localStorage.setItem(SESSION_VIEW_STORAGE_KEY, 'projects');
    expect(readSessionView()).toBe('projects');
  });

  it('strips legacy experts from persisted view order while preserving user preference', () => {
    localStorage.setItem(SESSION_VIEW_ORDER_STORAGE_KEY, JSON.stringify(['experts', 'projects', 'recent']));
    expect(readSessionViewOrder()).toEqual(['projects', 'recent']);
  });

  it('persists explicit project collapse/expand preferences per gateway and defaults to top 2 + active', () => {
    const empty = readProjectCollapseState('http://gw-1');
    expect(isProjectCollapsed('p1', 0, undefined, empty)).toBe(false);
    expect(isProjectCollapsed('p2', 1, undefined, empty)).toBe(false);
    expect(isProjectCollapsed('p3', 2, undefined, empty)).toBe(true);
    expect(isProjectCollapsed('p3', 2, 'p3', empty)).toBe(false);

    writeProjectCollapseState('http://gw-1', {
      collapsed: new Set(['p1']),
      expanded: new Set(['p3']),
    });
    const restored = readProjectCollapseState('http://gw-1');
    expect(isProjectCollapsed('p1', 0, 'p1', restored)).toBe(true);
    expect(isProjectCollapsed('p3', 2, undefined, restored)).toBe(false);
    expect(readProjectCollapseState('http://gw-2').collapsed.size).toBe(0);
  });

  it('formats compact relative timestamps for en and zh locales', () => {
    const now = new Date('2026-12-07T15:00:00Z').getTime();
    const enLabels = { justNow: 'now', yesterday: '1d' };
    const zhLabels = { justNow: '刚刚', yesterday: '昨天' };

    expect(formatCompactSessionTime(new Date(now - 15_000).toISOString(), enLabels, 'en', now)).toBe('now');
    expect(formatCompactSessionTime(new Date(now - 15_000).toISOString(), zhLabels, 'zh', now)).toBe('刚刚');
    expect(formatCompactSessionTime(new Date(now - 12 * 60_000).toISOString(), enLabels, 'en', now)).toBe('12m');
    expect(formatCompactSessionTime(new Date(now - 3 * 3_600_000).toISOString(), enLabels, 'en', now)).toBe('3h');
    expect(formatCompactSessionTime(new Date(now - 24 * 3_600_000).toISOString(), zhLabels, 'zh', now)).toBe('昨天');
    expect(formatCompactSessionTime(new Date(now - 4 * 24 * 3_600_000).toISOString(), zhLabels, 'zh', now)).toBe('4天');
    expect(formatCompactSessionTime(new Date(now - 4 * 24 * 3_600_000).toISOString(), enLabels, 'en', now)).toBe('4d');
  });
});
