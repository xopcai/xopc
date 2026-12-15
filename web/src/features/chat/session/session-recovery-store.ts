import { create } from 'zustand';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type RecoverySideEffectLevel = 'read_only' | 'idempotent' | 'reconcilable' | 'irreversible';

export type SessionRecoveryAction = 'mark_completed_and_resume' | 'retry_and_resume' | 'abort';

export type PendingSessionRecoverySummary = {
  conversationId: string;
  title: string;
  projectId?: string;
  pausedForReview: boolean;
  hasUnconfirmedSideEffects: boolean;
  unresolvedTools: Array<{
    toolCallId: string;
    toolName: string;
    sideEffectLevel: RecoverySideEffectLevel;
  }>;
  unconfirmedEffect?: {
    cause: 'aborted_turn' | 'failed_tool' | 'missing_tool_result';
    toolCallId?: string;
    toolName?: string;
  };
  interruptedInputId?: string;
  interruptedInputPreview?: string;
  reason: string;
  updatedAtMs: number;
};

type SessionRecoveryState = {
  recoveries: PendingSessionRecoverySummary[];
  byConversationId: Record<string, PendingSessionRecoverySummary>;
  resolvingAll: boolean;
  resolvingIds: Record<string, boolean>;
  refresh: () => Promise<void>;
  resolveOne: (conversationId: string, action: SessionRecoveryAction, note?: string) => Promise<boolean>;
  resolveBatch: (action: SessionRecoveryAction, conversationIds?: string[], note?: string) => Promise<boolean>;
  reset: () => void;
};

function indexRecoveries(
  recoveries: PendingSessionRecoverySummary[],
): Record<string, PendingSessionRecoverySummary> {
  const indexed: Record<string, PendingSessionRecoverySummary> = {};
  for (const item of recoveries) {
    indexed[item.conversationId] = item;
  }
  return indexed;
}

let inFlightRefresh: Promise<void> | undefined;

export const useSessionRecoveryStore = create<SessionRecoveryState>((set, get) => ({
  recoveries: [],
  byConversationId: {},
  resolvingAll: false,
  resolvingIds: {},
  refresh: async () => {
    if (inFlightRefresh) return inFlightRefresh;
    inFlightRefresh = (async () => {
      try {
        const res = await apiFetch(apiUrl('/api/session-recoveries'));
        if (!res.ok) return;
        const body = (await res.json()) as {
          ok?: boolean;
          payload?: { recoveries?: PendingSessionRecoverySummary[] };
        };
        if (body.ok && Array.isArray(body.payload?.recoveries)) {
          const recoveries = body.payload.recoveries;
          set({ recoveries, byConversationId: indexRecoveries(recoveries) });
        }
      } catch {
        /* non-fatal when gateway is reconnecting */
      }
    })();
    try {
      await inFlightRefresh;
    } finally {
      inFlightRefresh = undefined;
    }
  },
  resolveOne: async (conversationId, action, note) => {
    const key = conversationId.trim();
    if (!key || get().resolvingIds[key]) return false;
    set((state) => ({ resolvingIds: { ...state.resolvingIds, [key]: true } }));
    try {
      const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(key)}/recovery/resolve`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(note ? { note } : {}) }),
      });
      if (res.ok) {
        set((state) => {
          const next = state.recoveries.filter((item) => item.conversationId !== key);
          return { recoveries: next, byConversationId: indexRecoveries(next) };
        });
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      set((state) => {
        const { [key]: _removed, ...rest } = state.resolvingIds;
        return { resolvingIds: rest };
      });
    }
  },
  resolveBatch: async (action, conversationIds, note) => {
    if (get().resolvingAll) return false;
    set({ resolvingAll: true });
    try {
      const res = await apiFetch(apiUrl('/api/session-recoveries/resolve'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(conversationIds && conversationIds.length > 0 ? { conversationIds } : {}),
          ...(note ? { note } : {}),
        }),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          ok?: boolean;
          payload?: { recoveries?: PendingSessionRecoverySummary[] };
        };
        if (body.ok && Array.isArray(body.payload?.recoveries)) {
          const recoveries = body.payload.recoveries;
          set({ recoveries, byConversationId: indexRecoveries(recoveries) });
        } else {
          await get().refresh();
        }
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      set({ resolvingAll: false });
    }
  },
  reset: () => {
    set({ recoveries: [], byConversationId: {}, resolvingAll: false, resolvingIds: {} });
  },
}));

/**
 * Synchronizes global pending session recoveries with Gateway realtime events
 * without polling during normal idle turns.
 */
export function startSessionRecoverySync(): () => void {
  let disposed = false;
  let debounceTimer: number | undefined;

  const scheduleRefresh = () => {
    if (disposed || debounceTimer !== undefined) return;
    debounceTimer = window.setTimeout(() => {
      debounceTimer = undefined;
      if (!disposed) void useSessionRecoveryStore.getState().refresh();
    }, 150);
  };

  const onRecoveryChanged = () => scheduleRefresh();
  const onConnected = () => scheduleRefresh();
  const onInputState = (event: Event) => {
    const detail = (event as CustomEvent<{
      conversationId?: string;
      control?: { reviewRequired?: boolean };
      inputs?: Array<{ status?: string }>;
    }>).detail;
    const cid = detail?.conversationId;
    const tracked = Boolean(cid && useSessionRecoveryStore.getState().byConversationId[cid]);
    const hasInterrupted = Array.isArray(detail?.inputs)
      && detail.inputs.some((row) => row?.status === 'interrupted');
    if (tracked || hasInterrupted || detail?.control?.reviewRequired) {
      scheduleRefresh();
    }
  };

  window.addEventListener('session-recovery-changed', onRecoveryChanged);
  window.addEventListener('gateway-realtime-connected', onConnected);
  window.addEventListener('session-input-state', onInputState);
  void useSessionRecoveryStore.getState().refresh();

  return () => {
    disposed = true;
    if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
    window.removeEventListener('session-recovery-changed', onRecoveryChanged);
    window.removeEventListener('gateway-realtime-connected', onConnected);
    window.removeEventListener('session-input-state', onInputState);
  };
}
