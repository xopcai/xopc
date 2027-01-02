import { XopcSessionItem } from '../model/chat';

export type XopcSidebarGroupBy = 'projects' | 'recent';
export type XopcSidebarSortBy = 'manual' | 'recent';
export type XopcSidebarSessionFilter = 'all' | 'chat' | 'automation' | 'channel';
export type XopcSidebarRecentPeriod = 'today' | 'yesterday' | 'older';
export type XopcSidebarIndicatorStatus = 'none' | 'running' | 'completed';

export const DEFAULT_EXPANDED_PROJECT_COUNT = 2;
export const DEFAULT_PROJECT_PREVIEW_LIMIT = 3;
export const ACTIVE_PROJECT_PREVIEW_LIMIT = 5;
export const DEFAULT_PINNED_PREVIEW_LIMIT = 5;

export interface XopcSidebarPinnedVisibility<T> {
  visibleItems: T[];
  remainingCount: number;
  canToggle: boolean;
  showLess: boolean;
}

export interface XopcSidebarProjectVisibility {
  unpinnedSessions: XopcSessionItem[];
  visibleSessions: XopcSessionItem[];
  totalUnpinned: number;
  remainingCount: number;
  canToggle: boolean;
  showLess: boolean;
  hasActiveSession: boolean;
}

export interface XopcSidebarCollapseState {
  collapsed: string[];
  expanded: string[];
}

export interface XopcSidebarProjectInfo {
  id: string;
  name: string;
  status: string;
  updatedAt: number;
  pinnedAt?: number;
}

export interface XopcSidebarProjectGroup {
  project: XopcSidebarProjectInfo;
  sessions: XopcSessionItem[];
  sessionTotal: number;
  sessionHasMore: boolean;
}

export interface XopcSidebarChatListPayload {
  projects: XopcSidebarProjectGroup[];
  inbox: XopcSessionItem[];
  pinned: XopcSessionItem[];
  layouts: Record<string, string[]>;
}

export interface XopcSidebarRecentBucket {
  period: XopcSidebarRecentPeriod;
  items: XopcSessionItem[];
}

interface RawCollapseJson {
  collapsed?: string[];
  expanded?: string[];
}

interface IndexedItem<T> {
  item: T;
  index: number;
  rank: number;
}

export function parseSidebarGroupBy(raw: string | undefined): XopcSidebarGroupBy {
  return raw === 'projects' ? 'projects' : 'recent';
}

export function parseSidebarSortBy(raw: string | undefined): XopcSidebarSortBy {
  return raw === 'recent' ? 'recent' : 'manual';
}

export function parseSidebarFilter(raw: string | undefined): XopcSidebarSessionFilter {
  if (raw === 'chat' || raw === 'automation' || raw === 'channel') return raw;
  return 'all';
}

export function resolveSidebarIndicatorStatus(isRunning: boolean, unreadCount: number): XopcSidebarIndicatorStatus {
  if (isRunning) return 'running';
  if (unreadCount > 0) return 'completed';
  return 'none';
}

export function resolveSidebarGroupIndicatorStatus(
  hasRunning: boolean,
  hasUnread: boolean,
): XopcSidebarIndicatorStatus {
  if (hasRunning) return 'running';
  if (hasUnread) return 'completed';
  return 'none';
}

export function isAutomationRunSession(item: XopcSessionItem): boolean {
  const ch = (item.sourceChannel ?? '').trim().toLowerCase();
  return ch === 'automation'
    || ch === 'cron'
    || item.customData?.origin === 'automation'
    || item.customData?.triggerSource === 'automation';
}

export function isAutomationSetupSession(item: XopcSessionItem): boolean {
  return item.customData?.automationSetup !== undefined && item.customData?.automationSetup !== null;
}

export function hasActiveScheduleSession(item: XopcSessionItem): boolean {
  return item.activeSchedule !== undefined && item.activeSchedule !== null;
}

export function sidebarChannelIconPath(item: XopcSessionItem): string {
  if (isAutomationRunSession(item) || isAutomationSetupSession(item) || item.sessionType === 'cron'
    || item.sessionType === 'heartbeat' || item.sessionType === 'subagent' || item.customData?.createdSurface === 'browser_extension') return '';
  const channel: string = (item.sourceChannel ?? '').trim().toLowerCase();
  switch (channel) {
    case 'feishu': case 'lark': case 'telegram': case 'wechat': case 'weixin': return '/channel-icons/' + channel + '.svg';
    case 'discord': case 'slack': case 'wecom': return '/connector-icons/' + channel + '.svg';
    case 'dingtalk': return '/connector-icons/dingtalk-mark.svg';
    default: return '';
  }
}

export function matchesSidebarFilter(item: XopcSessionItem, filter: XopcSidebarSessionFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'channel') return sidebarChannelIconPath(item).length > 0;
  if (filter === 'automation') {
    return isAutomationRunSession(item) || isAutomationSetupSession(item) || hasActiveScheduleSession(item);
  }
  return !isAutomationRunSession(item) && !isAutomationSetupSession(item);
}

export function parseSidebarCollapseState(raw: string | undefined): XopcSidebarCollapseState {
  if (!raw) return { collapsed: [], expanded: [] };
  try {
    const parsed = JSON.parse(raw) as RawCollapseJson;
    const collapsedSet = new Set<string>();
    const collapsed: string[] = [];
    if (Array.isArray(parsed.collapsed)) {
      for (const id of parsed.collapsed) {
        if (typeof id === 'string' && id.length > 0 && !collapsedSet.has(id)) {
          collapsedSet.add(id);
          collapsed.push(id);
        }
      }
    }
    const expandedSet = new Set<string>();
    const expanded: string[] = [];
    if (Array.isArray(parsed.expanded)) {
      for (const id of parsed.expanded) {
        if (typeof id === 'string' && id.length > 0 && !collapsedSet.has(id) && !expandedSet.has(id)) {
          expandedSet.add(id);
          expanded.push(id);
        }
      }
    }
    return { collapsed, expanded };
  } catch (_) {
    return { collapsed: [], expanded: [] };
  }
}

export function serializeSidebarCollapseState(state: XopcSidebarCollapseState): string {
  return JSON.stringify({ collapsed: state.collapsed, expanded: state.expanded });
}

export function isSidebarProjectCollapsed(
  projectId: string,
  index: number,
  activeProjectId: string,
  state: XopcSidebarCollapseState,
): boolean {
  if (state.collapsed.includes(projectId)) return true;
  if (state.expanded.includes(projectId)) return false;
  if (activeProjectId && activeProjectId === projectId) return false;
  return index >= DEFAULT_EXPANDED_PROJECT_COUNT;
}

export function resolveSidebarPinnedVisibility<T>(
  items: T[],
  activeId: string,
  isExpanded: boolean,
  idOf: (item: T) => string,
  defaultLimit: number = DEFAULT_PINNED_PREVIEW_LIMIT,
): XopcSidebarPinnedVisibility<T> {
  const activeIndex = activeId ? items.findIndex((item: T): boolean => idOf(item) === activeId) : -1;
  const previewLimit = activeIndex >= 0 ? Math.max(defaultLimit, activeIndex + 1) : defaultLimit;
  const visibleItems = isExpanded ? items.slice() : items.slice(0, previewLimit);
  const remainingCount = Math.max(0, items.length - visibleItems.length);
  const canToggle = items.length > previewLimit;
  const showLess = isExpanded && canToggle;
  return {
    visibleItems,
    remainingCount,
    canToggle,
    showLess,
  };
}

export function filterUnpinnedSidebarSessions(
  sessions: XopcSessionItem[],
  pinnedKeys: Set<string>,
): XopcSessionItem[] {
  return sessions.filter(
    (item: XopcSessionItem): boolean => item.status !== 'pinned' && !pinnedKeys.has(item.key),
  );
}

export function resolveSidebarProjectVisibility(
  group: XopcSidebarProjectGroup,
  pinnedKeys: Set<string>,
  selectedConversationId: string,
  isExpanded: boolean,
): XopcSidebarProjectVisibility {
  const unpinnedSessions = filterUnpinnedSidebarSessions(group.sessions, pinnedKeys);
  const activeIdx = selectedConversationId
    ? unpinnedSessions.findIndex((item: XopcSessionItem): boolean => item.key === selectedConversationId)
    : -1;
  const hasActiveSession = activeIdx >= 0;
  const baseLimit = hasActiveSession ? ACTIVE_PROJECT_PREVIEW_LIMIT : DEFAULT_PROJECT_PREVIEW_LIMIT;
  const previewLimit = activeIdx >= 0 ? Math.max(baseLimit, activeIdx + 1) : baseLimit;
  const visibleSessions = isExpanded ? unpinnedSessions.slice() : unpinnedSessions.slice(0, previewLimit);
  const pinnedInGroup = group.sessions.length - unpinnedSessions.length;
  const totalUnpinned = Math.max(unpinnedSessions.length, group.sessionTotal - pinnedInGroup);
  const remainingCount = Math.max(0, totalUnpinned - visibleSessions.length);
  const canToggle = group.sessionHasMore || unpinnedSessions.length > visibleSessions.length
    || (isExpanded && unpinnedSessions.length > previewLimit);
  const showLess = isExpanded && !group.sessionHasMore && unpinnedSessions.length > previewLimit;
  return {
    unpinnedSessions,
    visibleSessions,
    totalUnpinned,
    remainingCount,
    canToggle,
    showLess,
    hasActiveSession,
  };
}

export function parseSidebarTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

export function orderSidebarList<T>(items: T[], order: string[] | undefined, idOf: (item: T) => string): T[] {
  if (!order || order.length === 0) return items.slice();
  const ranks = new Map<string, number>();
  for (let i = 0; i < order.length; i++) {
    if (!ranks.has(order[i])) ranks.set(order[i], i);
  }
  const indexed: IndexedItem<T>[] = items.map((item: T, index: number): IndexedItem<T> => {
    const found = ranks.get(idOf(item));
    return { item, index, rank: found !== undefined ? found : -1 };
  });
  indexed.sort((a: IndexedItem<T>, b: IndexedItem<T>): number => {
    if (a.rank >= 0 && b.rank >= 0) return a.rank - b.rank;
    if (a.rank >= 0) return 1;
    if (b.rank >= 0) return -1;
    return a.index - b.index;
  });
  return indexed.map((entry: IndexedItem<T>): T => entry.item);
}

export function orderSidebarProjectGroups(
  groups: XopcSidebarProjectGroup[],
  sortBy: XopcSidebarSortBy,
  layouts: Record<string, string[]>,
): XopcSidebarProjectGroup[] {
  const mapped: XopcSidebarProjectGroup[] = groups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => {
    const sessions = sortBy === 'recent'
      ? group.sessions.slice().sort((a: XopcSessionItem, b: XopcSessionItem): number =>
          parseSidebarTimestampMs(b.updatedAt) - parseSidebarTimestampMs(a.updatedAt))
      : orderSidebarList(group.sessions, layouts['project:' + group.project.id], (s: XopcSessionItem): string => s.key);
    return {
      project: group.project,
      sessions,
      sessionTotal: group.sessionTotal,
      sessionHasMore: group.sessionHasMore,
    };
  });
  if (sortBy === 'recent') {
    const latest = (group: XopcSidebarProjectGroup): number => {
      let best = group.project.updatedAt || 0;
      for (const s of group.sessions) {
        const ts = parseSidebarTimestampMs(s.updatedAt);
        if (ts > best) best = ts;
      }
      return best;
    };
    return mapped.slice().sort((a: XopcSidebarProjectGroup, b: XopcSidebarProjectGroup): number => {
      const aPinned = a.project.pinnedAt !== undefined && a.project.pinnedAt > 0;
      const bPinned = b.project.pinnedAt !== undefined && b.project.pinnedAt > 0;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      return latest(b) - latest(a);
    });
  }
  return orderSidebarList(mapped, layouts.projects, (g: XopcSidebarProjectGroup): string => g.project.id);
}

export function groupSidebarRecentByPeriod(
  items: XopcSessionItem[],
  nowMs: number = Date.now(),
): XopcSidebarRecentBucket[] {
  const todayDate = new Date(nowMs);
  const startOfToday = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const todayList: XopcSessionItem[] = [];
  const yesterdayList: XopcSessionItem[] = [];
  const olderList: XopcSessionItem[] = [];
  for (const item of items) {
    const ts = parseSidebarTimestampMs(item.updatedAt);
    if (ts >= startOfToday) todayList.push(item);
    else if (ts >= startOfYesterday) yesterdayList.push(item);
    else olderList.push(item);
  }
  const result: XopcSidebarRecentBucket[] = [];
  if (todayList.length > 0) result.push({ period: 'today', items: todayList });
  if (yesterdayList.length > 0) result.push({ period: 'yesterday', items: yesterdayList });
  if (olderList.length > 0) result.push({ period: 'older', items: olderList });
  return result;
}

export function formatCompactSidebarTime(
  iso: string | undefined,
  justNowLabel: string,
  yesterdayLabel: string,
  isZh: boolean,
  nowMs: number = Date.now(),
): string {
  const ts = parseSidebarTimestampMs(iso);
  if (ts <= 0) return '';
  const diffMs = Math.max(0, nowMs - ts);
  const diffMinutes = Math.floor(diffMs / 60_000);
  if (diffMinutes < 1) return justNowLabel;
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  if (ts >= startOfToday) return `${Math.max(1, Math.floor(diffMinutes / 60))}h`;
  if (ts >= startOfYesterday) return yesterdayLabel;
  const diffDays = Math.max(2, Math.floor((startOfToday - ts) / 86_400_000) + 1);
  if (diffDays < 7) return isZh ? `${diffDays}天` : `${diffDays}d`;
  const target = new Date(ts);
  const month = target.getMonth() + 1;
  const day = target.getDate();
  if (target.getFullYear() === nowDate.getFullYear()) return `${month}/${day}`;
  return `${target.getFullYear()}/${month}`;
}
