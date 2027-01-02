import { describe, expect, it } from 'vitest';

import {
  filterUnpinnedSidebarSessions,
  formatCompactSidebarTime,
  groupSidebarRecentByPeriod,
  isSidebarProjectCollapsed,
  matchesSidebarFilter,
  orderSidebarProjectGroups,
  parseSidebarCollapseState,
  parseSidebarFilter,
  sidebarChannelIconPath,
  parseSidebarGroupBy,
  parseSidebarSortBy,
  resolveSidebarGroupIndicatorStatus,
  resolveSidebarIndicatorStatus,
  resolveSidebarPinnedVisibility,
  resolveSidebarProjectVisibility,
  serializeSidebarCollapseState,
  type XopcSidebarProjectGroup,
} from '../entry/src/main/ets/common/sidebarPreferences.ets';
import type { XopcSessionItem } from '../entry/src/main/ets/model/chat.ets';

function makeSession(key: string, updatedAt: string, projectId?: string): XopcSessionItem {
  return {
    key,
    name: key,
    messageCount: 2,
    updatedAt,
    status: 'active',
    projectId,
  };
}

function makeGroup(
  id: string,
  updatedAt: number,
  sessions: XopcSessionItem[],
  pinnedAt?: number,
): XopcSidebarProjectGroup {
  return {
    project: { id, name: id, status: 'active', updatedAt, pinnedAt },
    sessions,
    sessionTotal: sessions.length,
    sessionHasMore: false,
  };
}

describe('sidebarPreferences', () => {
  it('parses groupBy and sortBy with safe defaults', () => {
    expect(parseSidebarGroupBy(undefined)).toBe('recent');
    expect(parseSidebarGroupBy('projects')).toBe('projects');
    expect(parseSidebarGroupBy('other')).toBe('recent');

    expect(parseSidebarSortBy(undefined)).toBe('manual');
    expect(parseSidebarSortBy('recent')).toBe('recent');
    expect(parseSidebarSortBy('unknown')).toBe('manual');
  });

  it('shows channel chats together and resolves their brand paths', () => {
    const row = makeSession('chat', '2026-12-07T08:00:00Z');
    const feishu = { ...row, sourceChannel: ' Feishu ' };
    const dingtalk = { ...row, sourceChannel: 'dingtalk' };
    expect(sidebarChannelIconPath(feishu)).toBe('/channel-icons/feishu.svg');
    expect(sidebarChannelIconPath(dingtalk)).toBe('/connector-icons/dingtalk-mark.svg');
    expect([feishu, dingtalk, { ...row, sourceChannel: 'webchat' }, { ...dingtalk, customData: { origin: 'automation' } }]
      .filter((item) => matchesSidebarFilter(item, 'channel'))).toEqual([feishu, dingtalk]);
  });

  it('round-trips collapse state and deduplicates conflicting ids', () => {
    const raw = JSON.stringify({
      collapsed: ['p1', 'p1', 'p2'],
      expanded: ['p2', 'p3', 'p3'],
    });
    const parsed = parseSidebarCollapseState(raw);
    expect(parsed).toEqual({ collapsed: ['p1', 'p2'], expanded: ['p3'] });
    expect(parseSidebarCollapseState(serializeSidebarCollapseState(parsed))).toEqual(parsed);
    expect(parseSidebarCollapseState('not-json')).toEqual({ collapsed: [], expanded: [] });
  });

  it('expands top two projects and active project by default, honoring explicit overrides', () => {
    const empty = { collapsed: [], expanded: [] };
    expect(isSidebarProjectCollapsed('p0', 0, '', empty)).toBe(false);
    expect(isSidebarProjectCollapsed('p1', 1, '', empty)).toBe(false);
    expect(isSidebarProjectCollapsed('p2', 2, '', empty)).toBe(true);
    expect(isSidebarProjectCollapsed('p2', 2, 'p2', empty)).toBe(false);

    const overridden = { collapsed: ['p0'], expanded: ['p3'] };
    expect(isSidebarProjectCollapsed('p0', 0, 'p0', overridden)).toBe(true);
    expect(isSidebarProjectCollapsed('p3', 3, '', overridden)).toBe(false);
  });

  it('orders project groups by manual layout or recent activity with pinned projects first', () => {
    const g1 = makeGroup('p1', 100, [
      makeSession('s1', '2026-12-07T08:00:00Z', 'p1'),
      makeSession('s2', '2026-12-07T10:00:00Z', 'p1'),
    ]);
    const g2 = makeGroup('p2', 200, [
      makeSession('s3', '2026-12-07T09:00:00Z', 'p2'),
    ], 50);
    const g3 = makeGroup('p3', 50, [
      makeSession('s4', '2026-12-07T12:00:00Z', 'p3'),
    ]);

    const manual = orderSidebarProjectGroups([g1, g2, g3], 'manual', {
      projects: ['p3', 'p1'],
      'project:p1': ['s2', 's1'],
    });
    // Items not in manual layout appear first, followed by manual layout order.
    expect(manual.map((g) => g.project.id)).toEqual(['p2', 'p3', 'p1']);
    expect(manual[2].sessions.map((s) => s.key)).toEqual(['s2', 's1']);

    const recent = orderSidebarProjectGroups([g1, g2, g3], 'recent', {});
    // Pinned project p2 stays first, then p3 (12:00) ahead of p1 (10:00).
    expect(recent.map((g) => g.project.id)).toEqual(['p2', 'p3', 'p1']);
    expect(recent[2].sessions.map((s) => s.key)).toEqual(['s2', 's1']);
  });

  it('groups recent conversations into today, yesterday, and older buckets', () => {
    const now = new Date(2026, 11, 7, 15, 0, 0).getTime();
    const today = new Date(2026, 11, 7, 10, 0, 0).toISOString();
    const yesterday = new Date(2026, 11, 6, 18, 0, 0).toISOString();
    const older = new Date(2026, 11, 2, 12, 0, 0).toISOString();

    const buckets = groupSidebarRecentByPeriod([
      makeSession('a', today),
      makeSession('b', yesterday),
      makeSession('c', older),
    ], now);

    expect(buckets.map((b) => b.period)).toEqual(['today', 'yesterday', 'older']);
    expect(buckets[0].items.map((i) => i.key)).toEqual(['a']);
    expect(buckets[1].items.map((i) => i.key)).toEqual(['b']);
    expect(buckets[2].items.map((i) => i.key)).toEqual(['c']);
  });

  it('formats compact relative timestamps for zh and en', () => {
    const now = new Date(2026, 11, 7, 15, 0, 0).getTime();
    const justNowIso = new Date(now - 20_000).toISOString();
    const minsIso = new Date(now - 15 * 60_000).toISOString();
    const hoursIso = new Date(now - 3 * 3_600_000).toISOString();
    const yesterdayIso = new Date(2026, 11, 6, 18, 0, 0).toISOString();
    const fourDaysIso = new Date(2026, 11, 3, 12, 0, 0).toISOString();
    const sameYearIso = new Date(2026, 9, 5, 12, 0, 0).toISOString();
    const prevYearIso = new Date(2025, 4, 10, 12, 0, 0).toISOString();

    expect(formatCompactSidebarTime(justNowIso, '刚刚', '昨天', true, now)).toBe('刚刚');
    expect(formatCompactSidebarTime(minsIso, 'now', 'Yesterday', false, now)).toBe('15m');
    expect(formatCompactSidebarTime(hoursIso, 'now', 'Yesterday', false, now)).toBe('3h');
    expect(formatCompactSidebarTime(yesterdayIso, '刚刚', '昨天', true, now)).toBe('昨天');
    expect(formatCompactSidebarTime(fourDaysIso, '刚刚', '昨天', true, now)).toBe('4天');
    expect(formatCompactSidebarTime(fourDaysIso, 'now', 'Yesterday', false, now)).toBe('4d');
    expect(formatCompactSidebarTime(sameYearIso, 'now', 'Yesterday', false, now)).toBe('10/5');
    expect(formatCompactSidebarTime(prevYearIso, 'now', 'Yesterday', false, now)).toBe('2025/5');
  });

  it('caps pinned sessions at 5 by default, expands/collapses, and keeps active pinned session visible', () => {
    const items = Array.from({ length: 8 }, (_, idx) => makeSession(`pin-${idx + 1}`, '2026-12-07T10:00:00Z'));
    const five = items.slice(0, 5);

    const atLimit = resolveSidebarPinnedVisibility(five, '', false, (item) => item.key);
    expect(atLimit.visibleItems.map((i) => i.key)).toEqual(['pin-1', 'pin-2', 'pin-3', 'pin-4', 'pin-5']);
    expect(atLimit.remainingCount).toBe(0);
    expect(atLimit.canToggle).toBe(false);
    expect(atLimit.showLess).toBe(false);

    const collapsed = resolveSidebarPinnedVisibility(items, '', false, (item) => item.key);
    expect(collapsed.visibleItems.map((i) => i.key)).toEqual(['pin-1', 'pin-2', 'pin-3', 'pin-4', 'pin-5']);
    expect(collapsed.remainingCount).toBe(3);
    expect(collapsed.canToggle).toBe(true);
    expect(collapsed.showLess).toBe(false);

    const expanded = resolveSidebarPinnedVisibility(items, '', true, (item) => item.key);
    expect(expanded.visibleItems).toHaveLength(8);
    expect(expanded.remainingCount).toBe(0);
    expect(expanded.canToggle).toBe(true);
    expect(expanded.showLess).toBe(true);

    const activeBeyond = resolveSidebarPinnedVisibility(items, 'pin-6', false, (item) => item.key);
    expect(activeBeyond.visibleItems.map((i) => i.key)).toEqual(['pin-1', 'pin-2', 'pin-3', 'pin-4', 'pin-5', 'pin-6']);
    expect(activeBeyond.remainingCount).toBe(2);
    expect(activeBeyond.canToggle).toBe(true);
    expect(activeBeyond.showLess).toBe(false);

    const activeLast = resolveSidebarPinnedVisibility(items, 'pin-8', false, (item) => item.key);
    expect(activeLast.visibleItems).toHaveLength(8);
    expect(activeLast.remainingCount).toBe(0);
    expect(activeLast.canToggle).toBe(false);
    expect(activeLast.showLess).toBe(false);
  });

  it('excludes pinned sessions from project groups even when pinnedKeys is stale, keeping normal order', () => {
    const pinnedByStatus: XopcSessionItem = {
      ...makeSession('pin-status', '2026-12-07T12:00:00Z', 'p1'),
      status: 'pinned',
    };
    const pinnedBySet = makeSession('pin-set', '2026-12-07T11:30:00Z', 'p1');
    const reg1 = makeSession('reg-1', '2026-12-07T11:00:00Z', 'p1');
    const reg2 = makeSession('reg-2', '2026-12-07T10:00:00Z', 'p1');
    const reg3 = makeSession('reg-3', '2026-12-07T09:00:00Z', 'p1');
    const reg4 = makeSession('reg-4', '2026-12-07T08:00:00Z', 'p1');

    const group: XopcSidebarProjectGroup = {
      project: { id: 'p1', name: 'Alpha', status: 'active', updatedAt: 100 },
      sessions: [pinnedByStatus, pinnedBySet, reg1, reg2, reg3, reg4],
      sessionTotal: 6,
      sessionHasMore: false,
    };

    expect(
      filterUnpinnedSidebarSessions(group.sessions, new Set<string>(['pin-set'])).map((item) => item.key),
    ).toEqual(['reg-1', 'reg-2', 'reg-3', 'reg-4']);

    const collapsed = resolveSidebarProjectVisibility(group, new Set<string>(['pin-set']), '', false);
    expect(collapsed.unpinnedSessions.map((item) => item.key)).toEqual(['reg-1', 'reg-2', 'reg-3', 'reg-4']);
    expect(collapsed.visibleSessions.map((item) => item.key)).toEqual(['reg-1', 'reg-2', 'reg-3']);
    expect(collapsed.totalUnpinned).toBe(4);
    expect(collapsed.remainingCount).toBe(1);
    expect(collapsed.canToggle).toBe(true);
    expect(collapsed.showLess).toBe(false);
    expect(collapsed.hasActiveSession).toBe(false);

    const expanded = resolveSidebarProjectVisibility(group, new Set<string>(['pin-set']), '', true);
    expect(expanded.visibleSessions.map((item) => item.key)).toEqual(['reg-1', 'reg-2', 'reg-3', 'reg-4']);
    expect(expanded.remainingCount).toBe(0);
    expect(expanded.canToggle).toBe(true);
    expect(expanded.showLess).toBe(true);

    // Selecting a pinned session does not treat the project's unpinned rows as active.
    const activePinned = resolveSidebarProjectVisibility(group, new Set<string>(['pin-set']), 'pin-status', false);
    expect(activePinned.hasActiveSession).toBe(false);
    expect(activePinned.visibleSessions.map((item) => item.key)).toEqual(['reg-1', 'reg-2', 'reg-3']);

    // Selecting an unpinned session expands preview limit to cover it.
    const activeUnpinned = resolveSidebarProjectVisibility(group, new Set<string>(['pin-set']), 'reg-4', false);
    expect(activeUnpinned.hasActiveSession).toBe(true);
    expect(activeUnpinned.visibleSessions.map((item) => item.key)).toEqual(['reg-1', 'reg-2', 'reg-3', 'reg-4']);
  });

  it('parses sidebar filter and matches chats, automation runs, setup chats, and active schedules', () => {
    expect(parseSidebarFilter(undefined)).toBe('all');
    expect(parseSidebarFilter('bogus')).toBe('all');
    expect(parseSidebarFilter('chat')).toBe('chat');
    expect(parseSidebarFilter('automation')).toBe('automation');
    expect(parseSidebarFilter('channel')).toBe('channel');

    const ordinary: XopcSessionItem = { ...makeSession('ordinary', '2026-12-07T12:00:00Z'), sourceChannel: 'webchat' };
    const run: XopcSessionItem = { ...makeSession('run', '2026-12-07T12:00:00Z'), sourceChannel: 'automation', customData: { origin: 'automation' } };
    const setup: XopcSessionItem = { ...makeSession('setup', '2026-12-07T12:00:00Z'), sourceChannel: 'webchat', customData: { automationSetup: { automationId: 'a1' } } };
    const scheduled: XopcSessionItem = { ...makeSession('scheduled', '2026-12-07T12:00:00Z'), sourceChannel: 'webchat', activeSchedule: { id: 'cs_1', mode: 'watch' } };
    const all = [ordinary, run, setup, scheduled];

    expect(all.filter((s) => matchesSidebarFilter(s, 'all')).map((s) => s.key)).toEqual(['ordinary', 'run', 'setup', 'scheduled']);
    expect(all.filter((s) => matchesSidebarFilter(s, 'chat')).map((s) => s.key)).toEqual(['ordinary', 'scheduled']);
    expect(all.filter((s) => matchesSidebarFilter(s, 'automation')).map((s) => s.key)).toEqual(['run', 'setup', 'scheduled']);
  });

  it('distinguishes running and completed sidebar status indicators with running taking priority', () => {
    expect(resolveSidebarIndicatorStatus(false, 0)).toBe('none');
    expect(resolveSidebarIndicatorStatus(false, 2)).toBe('completed');
    expect(resolveSidebarIndicatorStatus(true, 0)).toBe('running');
    expect(resolveSidebarIndicatorStatus(true, 3)).toBe('running');

    expect(resolveSidebarGroupIndicatorStatus(false, false)).toBe('none');
    expect(resolveSidebarGroupIndicatorStatus(false, true)).toBe('completed');
    expect(resolveSidebarGroupIndicatorStatus(true, false)).toBe('running');
    expect(resolveSidebarGroupIndicatorStatus(true, true)).toBe('running');
  });
});
