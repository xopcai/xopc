import type { ChatSchedule, SessionActiveScheduleSummary } from '@xopcai/gateway-contract';
import { create } from 'zustand';

type ChatSchedulePresenceState = {
  /**
   * Live overrides received via realtime events or client mutations.
   * - `undefined`: no live override yet; fall back to server-provided `session.activeSchedule`.
   * - `null`: confirmed no active schedule.
   * - `SessionActiveScheduleSummary`: confirmed at least one active schedule.
   */
  byConversationId: Record<string, SessionActiveScheduleSummary | null>;
  applySchedules: (conversationId: string, schedules: readonly ChatSchedule[] | null | undefined) => void;
  clearAll: () => void;
};

export function toActiveScheduleSummaryFromList(
  schedules: readonly ChatSchedule[] | null | undefined,
): SessionActiveScheduleSummary | null {
  if (!schedules || schedules.length === 0) return null;
  let chosen: ChatSchedule | null = null;
  for (const item of schedules) {
    if (item.status !== 'active') continue;
    if (!chosen) {
      chosen = item;
      continue;
    }
    if (chosen.mode !== 'watch' && item.mode === 'watch') {
      chosen = item;
      continue;
    }
    if (chosen.mode === item.mode) {
      const chosenNext = chosen.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      const itemNext = item.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      if (itemNext < chosenNext) chosen = item;
    }
  }
  if (!chosen) return null;
  return {
    id: chosen.id,
    mode: chosen.mode,
    nextRunAtMs: chosen.nextRunAtMs ?? null,
  };
}

function sameSummary(
  a: SessionActiveScheduleSummary | null | undefined,
  b: SessionActiveScheduleSummary | null,
): boolean {
  if (a === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.id === b.id && a.mode === b.mode && (a.nextRunAtMs ?? null) === (b.nextRunAtMs ?? null);
}

export const useChatSchedulePresenceStore = create<ChatSchedulePresenceState>((set) => ({
  byConversationId: {},
  applySchedules: (conversationId, schedules) => {
    const key = conversationId.trim();
    if (!key) return;
    const summary = toActiveScheduleSummaryFromList(schedules);
    set((state) => {
      if (sameSummary(state.byConversationId[key], summary)) return state;
      return {
        byConversationId: {
          ...state.byConversationId,
          [key]: summary,
        },
      };
    });
  },
  clearAll: () => {
    set((state) => (Object.keys(state.byConversationId).length === 0 ? state : { byConversationId: {} }));
  },
}));

export function applyChatScheduleListPresence(
  conversationId: string,
  schedules: readonly ChatSchedule[] | null | undefined,
): void {
  useChatSchedulePresenceStore.getState().applySchedules(conversationId, schedules);
}

export function applyChatSchedulePresence(
  conversationId: string,
  schedule: ChatSchedule | null | undefined,
): void {
  useChatSchedulePresenceStore.getState().applySchedules(conversationId, schedule ? [schedule] : []);
}

export function clearChatSchedulePresence(): void {
  useChatSchedulePresenceStore.getState().clearAll();
}

export function useSessionActiveSchedule(
  conversationId: string,
  serverSummary?: SessionActiveScheduleSummary,
): SessionActiveScheduleSummary | null {
  const liveOverride = useChatSchedulePresenceStore((state) => state.byConversationId[conversationId]);
  if (liveOverride !== undefined) return liveOverride;
  return serverSummary ?? null;
}
