import { useEffect, useRef } from 'react';

/** Reveal a persisted turn by identity, loading older pages when necessary. */
export function useInitialTurnNavigation({ conversationId, turnId, requestKey, assistantOnly, messages, ready, hasMore, loadingMore, loadMore, reveal, onLocated }: {
  conversationId?: string | null; turnId?: string; requestKey?: string; assistantOnly?: boolean;
  messages: readonly { turnId?: string; role?: string }[]; ready: boolean;
  hasMore: boolean; loadingMore: boolean; loadMore: () => Promise<unknown>;
  reveal: (index: number) => boolean; onLocated?: (found: boolean) => void;
}) {
  const index = turnId ? messages.findIndex(message => message.turnId === turnId && (!assistantOnly || message.role === 'assistant')) : -1;
  useInitialHistoryNavigation({ conversationId, targetId: turnId, requestKey, index, history: messages,
    ready, hasMore, loadingMore, loadMore, reveal, onLocated });
}

/** Load history until the requested row can be revealed, or paging stops making progress. */
export function useInitialHistoryNavigation({
  conversationId, targetId, requestKey, index, history, ready, hasMore, loadingMore, loadMore, reveal, onLocated,
}: {
  conversationId?: string | null; targetId?: string; requestKey?: string; index: number; history: readonly unknown[];
  ready: boolean; hasMore: boolean; loadingMore: boolean; loadMore: () => Promise<unknown>;
  reveal: (index: number) => boolean; onLocated?: (found: boolean) => void;
}) {
  const progress = useRef({ key: '', finished: false, requestedLength: -1 });
  useEffect(() => {
    const key = JSON.stringify([conversationId, targetId, requestKey]);
    if (progress.current.key !== key) progress.current = { key, finished: false, requestedLength: -1 };
    if (!targetId || !ready || progress.current.finished) return;
    const search = progress.current;
    if (index >= 0) {
      let frame = 0;
      let cancelled = false;
      let attempts = 0;
      const locate = () => {
        if (cancelled) return;
        if (progress.current !== search) return;
        if (reveal(index)) { search.finished = true; onLocated?.(true); }
        else if (++attempts < 3) frame = requestAnimationFrame(locate);
        else { search.finished = true; onLocated?.(false); }
      };
      frame = requestAnimationFrame(locate);
      return () => { cancelled = true; cancelAnimationFrame(frame); };
    }
    if (loadingMore) return;
    if (!hasMore || progress.current.requestedLength === history.length) {
      progress.current.finished = true;
      onLocated?.(false);
      return;
    }
    // A failed/empty page must not cause an unbounded retry loop.
    progress.current.requestedLength = history.length;
    void loadMore().catch(() => {
      if (progress.current !== search) return;
      search.finished = true; onLocated?.(false);
    });
  }, [conversationId, targetId, requestKey, index, history, ready, hasMore, loadingMore, loadMore, reveal, onLocated]);
}
