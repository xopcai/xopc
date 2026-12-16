import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { SessionManager } from '@/features/chat/session/session-manager';
import { getSessionDetail } from '@/features/sessions/session-api';
import { useGatewayStore } from '@/stores/gateway-store';

const HOVER_PREFETCH_DELAY_MS = 65;
const PREFETCH_COOLDOWN_MS = 12_000;
const MAX_CONCURRENT_PREFETCHES = 2;

const sharedSessionManager = new SessionManager();
const hoverTimers = new Map<string, number>();
const recentPrefetches = new Map<string, number>();
let activePrefetches = 0;

function trimRecentPrefetches(now: number): void {
  if (recentPrefetches.size <= 32) return;
  for (const [key, timestamp] of recentPrefetches) {
    if (now - timestamp > PREFETCH_COOLDOWN_MS) {
      recentPrefetches.delete(key);
    }
  }
}

/**
 * Warm the initial history page, agent config, and metadata-only detail into memory
 * before a click completes. Reuses existing inflight deduplication maps so clicking
 * mid-flight attaches directly to the pending request.
 */
export function prefetchChatSession(conversationId: string): void {
  const key = conversationId.trim();
  if (!key) return;
  const gateway = useGatewayStore.getState();
  const identity = gateway.conversationId;
  if (!identity) return;

  const store = useChatSessionStore.getState();
  if (store.focusedConversationId === key) return;
  const existing = store.sessions[key];
  if (existing?.localDraft || isSessionSliceLive(existing)) return;

  const now = Date.now();
  const scopeKey = `${identity}\0${key}`;
  const lastPrefetch = recentPrefetches.get(scopeKey);
  if (existing?.historyStatus === 'ready' && existing.configVersion !== undefined) return;
  if (lastPrefetch !== undefined && now - lastPrefetch < PREFETCH_COOLDOWN_MS) return;
  if (activePrefetches >= MAX_CONCURRENT_PREFETCHES) return;

  recentPrefetches.set(scopeKey, now);
  trimRecentPrefetches(now);
  activePrefetches++;

  const stillSameIdentity = () => useGatewayStore.getState().conversationId === identity;

  const tasks: Promise<unknown>[] = [];

  if (existing?.historyStatus !== 'ready') {
    tasks.push(
      sharedSessionManager
        .loadSession(key, 0, undefined, undefined, existing?.messages)
        .then((loaded) => {
          if (!stillSameIdentity()) return;
          const state = useChatSessionStore.getState();
          const current = state.sessions[key];
          if (current?.historyStatus === 'ready' || isSessionSliceLive(current)) return;
          state.mergeCommittedFromServer(
            key,
            loaded.messages,
            loaded.hasMore,
            undefined,
            undefined,
            loaded.nextBeforeCursor,
          );
          if (loaded.name !== undefined) {
            state.patchSessionMeta(key, { name: loaded.name || null });
          }
        })
        .catch(() => {
          recentPrefetches.delete(scopeKey);
        }),
    );
  }

  if (existing?.configVersion === undefined) {
    tasks.push(
      sharedSessionManager
        .loadSessionAgentConfig(key)
        .then((cfg) => {
          if (!stillSameIdentity()) return;
          patchSessionAgentConfigView(key, cfg);
        })
        .catch(() => undefined),
    );
  }

  tasks.push(getSessionDetail(key, { limit: 0 }).catch(() => undefined));

  void Promise.allSettled(tasks).finally(() => {
    activePrefetches = Math.max(0, activePrefetches - 1);
  });
}

export function scheduleSessionPrefetch(conversationId: string): void {
  const key = conversationId.trim();
  if (!key || hoverTimers.has(key)) return;
  const timer = window.setTimeout(() => {
    hoverTimers.delete(key);
    prefetchChatSession(key);
  }, HOVER_PREFETCH_DELAY_MS);
  hoverTimers.set(key, timer);
}

export function cancelSessionPrefetch(conversationId: string): void {
  const key = conversationId.trim();
  const timer = hoverTimers.get(key);
  if (timer === undefined) return;
  window.clearTimeout(timer);
  hoverTimers.delete(key);
}

export function resetSessionPrefetchState(): void {
  for (const timer of hoverTimers.values()) window.clearTimeout(timer);
  hoverTimers.clear();
  recentPrefetches.clear();
  activePrefetches = 0;
}
