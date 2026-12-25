import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { SessionManager } from '@/features/chat/session/session-manager';
import { useGatewayStore } from '@/stores/gateway-store';

const HOVER_PREFETCH_DELAY_MS = 40;
const SCROLL_QUIET_MS = 150;
let lastSidebarScroll = -Infinity;
const PREFETCH_COOLDOWN_MS = 12_000;
const MAX_CONCURRENT_PREFETCHES = 3;
const ROUTE_HISTORY_WAIT_MS = 48;

const sharedSessionManager = new SessionManager();
const hoverTimers = new Map<string, number>();
const recentPrefetches = new Map<string, number>();
let activePrefetches = 0;
const pendingHistory = new Map<string, Promise<void>>();

/** Let a route transition reuse a nearly complete pointer-down request before mounting a loading view. */
export function pendingChatHistory(conversationId: string) {
  const gateway = useGatewayStore.getState();
  return pendingHistory.get(JSON.stringify([gateway.baseUrl, gateway.conversationId, conversationId]));
}

function trimRecentPrefetches(now: number): void {
  if (recentPrefetches.size <= 32) return;
  for (const [key, timestamp] of recentPrefetches) {
    if (now - timestamp > PREFETCH_COOLDOWN_MS) {
      recentPrefetches.delete(key);
    }
  }
}

/**
 * Warm history and config. Metadata is only deduplicated in flight, so leave it to the page
 * to avoid a duplicate GET on every cold switch. Reuse in-flight loads so clicking
 * mid-flight attaches directly to the pending request.
 */
export function prefetchChatSession(conversationId: string): Promise<void> | undefined {
  const key = conversationId.trim();
  if (!key) return;
  const gateway = useGatewayStore.getState();
  const identity = gateway.conversationId;
  if (!identity) return;

  const store = useChatSessionStore.getState();
  if (store.focusedConversationId === key) return;
  const existing = store.sessions[key];
  if (existing?.historyStatus === 'loading' || existing?.localDraft || isSessionSliceLive(existing)) return;

  const now = Date.now();
  const scopeKey = JSON.stringify([gateway.baseUrl, identity, key]);
  const lastPrefetch = recentPrefetches.get(scopeKey);
  if (existing?.historyStatus === 'ready' && existing.configVersion !== undefined) return;
  if (lastPrefetch !== undefined && now - lastPrefetch < PREFETCH_COOLDOWN_MS) return;
  if (activePrefetches >= MAX_CONCURRENT_PREFETCHES) return;

  recentPrefetches.set(scopeKey, now);
  trimRecentPrefetches(now);
  activePrefetches++;

  const stillSameIdentity = () => {
    const current = useGatewayStore.getState();
    return current.conversationId === identity && current.baseUrl === gateway.baseUrl;
  };

  const tasks: Promise<unknown>[] = [];

  let history: Promise<void> | undefined;
  if (existing?.historyStatus !== 'ready') {
    history = sharedSessionManager
      .loadSession(key, 0, undefined, undefined, existing?.messages)
      .then((loaded) => {
        if (!stillSameIdentity()) return;
        const state = useChatSessionStore.getState();
        const current = state.sessions[key];
        // A click that joined the request owns the commit and config hydration.
        if ((current && current.historyStatus !== 'unknown') || current?.localDraft || isSessionSliceLive(current)) return;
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
      });
    tasks.push(history);
    let timer: number;
    const deadline = new Promise<void>(resolve => { timer = window.setTimeout(resolve, ROUTE_HISTORY_WAIT_MS); });
    const gate = Promise.race([history, deadline]);
    pendingHistory.set(scopeKey, gate);
    void gate.then(() => {
      window.clearTimeout(timer);
      if (pendingHistory.get(scopeKey) === gate) pendingHistory.delete(scopeKey);
    });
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

  void Promise.allSettled(tasks).finally(() => {
    activePrefetches = Math.max(0, activePrefetches - 1);
    // Hovering many rows without navigating must respect the same residency budget.
    if (stillSameIdentity()) useChatSessionStore.getState().trimPrefetchedHistory(key);
  });
  return history;
}

// Scrolling under a stationary cursor also fires pointerenter for each passing row.
export function noteSidebarScroll(): void {
  lastSidebarScroll = performance.now();
}

export function scheduleSessionPrefetch(conversationId: string, hoverTarget?: HTMLElement): void {
  const key = conversationId.trim();
  if (hoverTarget && performance.now() - lastSidebarScroll < SCROLL_QUIET_MS) return;
  if (!key || hoverTimers.has(key)) return;
  const timer = window.setTimeout(() => {
    hoverTimers.delete(key);
    if (hoverTarget && (!hoverTarget.isConnected || performance.now() - lastSidebarScroll < SCROLL_QUIET_MS)) return;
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
  lastSidebarScroll = -Infinity;
  recentPrefetches.clear();
  pendingHistory.clear();
  activePrefetches = 0;
}
