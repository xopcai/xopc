import type { ChatSchedule } from '@xopcai/gateway-contract';

export const CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY = 'xopc.chatScheduleDock.dismissed.v1';

const DISMISSED_CHANGE_EVENT = 'chat-schedule-dock-dismissals-changed';
const MAX_DISMISSED_ENTRIES = 200;

export type DismissedTerminalScheduleMap = Record<string, number>;

/**
 * Watermark for a terminal schedule dismissal.
 * Uses `stoppedAtMs` when present so metadata edits on a dismissed terminal schedule
 * do not re-trigger the banner, while re-enabling and stopping again produces a new timestamp.
 */
export function getTerminalDismissVersion(
  schedule: Pick<ChatSchedule, 'stoppedAtMs' | 'updatedAtMs'>,
): number {
  return schedule.stoppedAtMs ?? schedule.updatedAtMs;
}

export function isTerminalScheduleDismissed(
  schedule: Pick<ChatSchedule, 'id' | 'stoppedAtMs' | 'updatedAtMs'>,
  dismissedById: DismissedTerminalScheduleMap,
): boolean {
  return dismissedById[schedule.id] === getTerminalDismissVersion(schedule);
}

function pruneDismissedMap(map: DismissedTerminalScheduleMap): DismissedTerminalScheduleMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_DISMISSED_ENTRIES) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_DISMISSED_ENTRIES));
}

export function readDismissedTerminalSchedules(): DismissedTerminalScheduleMap {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const validEntries = Object.entries(parsed).filter(
      (entry): entry is [string, number] =>
        typeof entry[0] === 'string'
        && entry[0].length > 0
        && typeof entry[1] === 'number'
        && Number.isFinite(entry[1]),
    );
    return Object.fromEntries(validEntries);
  } catch {
    return {};
  }
}

export function dismissTerminalSchedules(
  schedules: readonly Pick<ChatSchedule, 'id' | 'stoppedAtMs' | 'updatedAtMs'>[],
  current?: DismissedTerminalScheduleMap,
): DismissedTerminalScheduleMap {
  const base: DismissedTerminalScheduleMap = {
    ...(current ?? {}),
    ...readDismissedTerminalSchedules(),
  };
  if (schedules.length === 0) return base;
  const next: DismissedTerminalScheduleMap = { ...base };
  for (const schedule of schedules) {
    next[schedule.id] = getTerminalDismissVersion(schedule);
  }
  const pruned = pruneDismissedMap(next);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore storage quota / privacy mode errors; in-memory state still updates.
    }
    window.dispatchEvent(new CustomEvent<DismissedTerminalScheduleMap>(DISMISSED_CHANGE_EVENT, { detail: pruned }));
  }
  return pruned;
}

export function subscribeDismissedTerminalSchedules(
  onChange: (next: DismissedTerminalScheduleMap) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onLocalChange = (event: Event) => {
    const detail = (event as CustomEvent<DismissedTerminalScheduleMap | undefined>).detail;
    onChange(detail ?? readDismissedTerminalSchedules());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CHAT_SCHEDULE_DOCK_DISMISSED_STORAGE_KEY) {
      onChange(readDismissedTerminalSchedules());
    }
  };
  window.addEventListener(DISMISSED_CHANGE_EVENT, onLocalChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(DISMISSED_CHANGE_EVENT, onLocalChange);
    window.removeEventListener('storage', onStorage);
  };
}
