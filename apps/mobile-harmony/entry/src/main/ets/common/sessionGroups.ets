import { XopcSessionGroup, XopcSessionItem } from '../model/chat';

export interface XopcSessionAge { unit: string; count: number; }

export function sessionAge(updatedAt: string, now: number = Date.now()): XopcSessionAge {
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return { unit: 'invalid', count: 0 };
  const minutes = Math.floor((now - timestamp) / 60000);
  if (minutes < 1) return { unit: 'now', count: 0 };
  if (minutes < 60) return { unit: 'minute', count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: 'hour', count: hours };
  const days = Math.floor(hours / 24);
  if (days < 7) return { unit: 'day', count: days };
  const weeks = Math.floor(days / 7);
  return { unit: weeks < 5 ? 'week' : 'date', count: weeks };
}

export function groupChatSessions(items: XopcSessionItem[], now: Date = new Date()): XopcSessionGroup[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const week = new Date(today); week.setDate(week.getDate() - (week.getDay() + 6) % 7);
  const previousWeek = new Date(week); previousWeek.setDate(previousWeek.getDate() - 7);
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const groups: XopcSessionGroup[] = [];
  const pinned = items.filter((item: XopcSessionItem): boolean => item.status === 'pinned');
  if (pinned.length > 0) groups.push({ id: 'pinned', label: 'pinned', items: pinned });
  const date = new Date();
  items.filter((item: XopcSessionItem): boolean => item.status !== 'pinned').forEach((item: XopcSessionItem): void => {
    const time = Date.parse(item.updatedAt); date.setTime(time);
    const label = !Number.isFinite(time) ? 'earlier' : time >= today.getTime() ? 'today'
      : time >= yesterday.getTime() ? 'yesterday' : time >= week.getTime() ? 'this_week'
      : time >= previousWeek.getTime() ? 'last_week' : time >= month.getTime() ? 'this_month'
      : date.getFullYear().toString() + '-' + (date.getMonth() + 1).toString().padStart(2, '0');
    const group = groups.find((value: XopcSessionGroup): boolean => value.id === label);
    if (group) group.items.push(item); else groups.push({ id: label, label, items: [item] });
  });
  return groups;
}

export function secondarySessionAgentName(agentId: string | undefined, defaultAgentId: string, displayName: string): string {
  const normalizedAgent = (agentId ?? '').trim().toLowerCase();
  if (!normalizedAgent) return '';
  const normalizedDefault = defaultAgentId.trim().toLowerCase() || 'main';
  if (normalizedAgent === normalizedDefault || normalizedAgent === 'main') return '';
  return displayName.trim();
}

function padTwo(value: number): string {
  return value < 10 ? '0' + value.toString() : value.toString();
}

function formatClock(date: Date): string {
  return padTwo(date.getHours()) + ':' + padTwo(date.getMinutes());
}

const ZH_WEEKDAYS: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const EN_WEEKDAYS: string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EN_MONTHS: string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatSessionTimestamp(
  updatedAt: string,
  language: string,
  groupId: string = '',
  now: Date = new Date(),
): string {
  const stamp = Date.parse(updatedAt);
  if (!Number.isFinite(stamp)) return '';
  const date = new Date(stamp);
  const isZh = language === 'zh';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));

  if (stamp >= today.getTime()) {
    const diffMinutes = Math.floor((now.getTime() - stamp) / 60000);
    if (diffMinutes < 1) return isZh ? '刚刚' : 'Now';
    if (diffMinutes < 60) return isZh ? diffMinutes.toString() + '分钟前' : diffMinutes.toString() + 'm';
    return formatClock(date);
  }
  if (stamp >= yesterday.getTime()) {
    if (groupId === 'yesterday') return formatClock(date);
    return isZh ? '昨天 ' + formatClock(date) : 'Yesterday';
  }
  if (stamp >= weekStart.getTime()) {
    return isZh ? ZH_WEEKDAYS[date.getDay()] : EN_WEEKDAYS[date.getDay()];
  }
  if (date.getFullYear() === now.getFullYear()) {
    return isZh
      ? (date.getMonth() + 1).toString() + '/' + date.getDate().toString()
      : EN_MONTHS[date.getMonth()] + ' ' + date.getDate().toString();
  }
  return date.getFullYear().toString() + '/' + (date.getMonth() + 1).toString() + '/' + date.getDate().toString();
}
