import { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface AsyncHandleView {
  id: string;
  kind: 'command' | 'subagent';
  label: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'interrupted';
  createdAtMs: number;
  updatedAtMs: number;
  completedAtMs?: number;
  durationMs: number;
  summary?: string;
  error?: string;
  mode?: string;
  goal?: string;
  resumeId?: string;
  resumable?: boolean;
  environmentId?: string;
  workspace?: string;
  exitCode?: number | null;
  timedOut?: boolean;
}

export interface SessionAsyncHandlesPayload {
  conversationId: string;
  activeCount: number;
  running: AsyncHandleView[];
  interrupted: AsyncHandleView[];
  recentSettled: AsyncHandleView[];
}

export function useAsyncHandles(conversationId: string) {
  const path = `/api/sessions/${encodeURIComponent(conversationId)}/async-handles`;
  const localDraft = useChatSessionStore((s) => s.sessions[conversationId]?.localDraft);
  const { data, mutate } = useSWR(
    localDraft ? null : [path, localDraft === false ? 'persisted' : 'unknown'],
    async () => {
      if (await readLocalSessionDraft(conversationId)) return null;
      const response = await fetchJson<{ payload: SessionAsyncHandlesPayload }>(apiUrl(path));
      return response.payload;
    },
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );

  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string>();
  const running = data?.running ?? [];
  const interrupted = data?.interrupted ?? [];
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (running.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running.length]);

  useEffect(() => {
    let timer: number | undefined;
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (!detail?.conversationId || detail.conversationId === conversationId) {
        timer ??= window.setTimeout(() => { timer = undefined; void mutate(); }, 80);
      }
    };
    const onReconnect = () => {
      void mutate();
    };
    window.addEventListener('session-async-handles-changed', onChanged);
    window.addEventListener('gateway-realtime-connected', onReconnect);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('session-async-handles-changed', onChanged);
      window.removeEventListener('gateway-realtime-connected', onReconnect);
    };
  }, [conversationId, mutate]);

  const mutateHandle = useCallback(
    async (handleId: string, action: 'cancel' | 'dismiss'): Promise<boolean> => {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.add(handleId);
        return next;
      });
      setError(undefined);
      try {
        const response = await fetchJson<{ payload: SessionAsyncHandlesPayload }>(
          apiUrl(`${path}/${encodeURIComponent(handleId)}/${action}`),
          { method: 'POST' },
        );
        await mutate(response.payload, false);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        await mutate();
        return false;
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(handleId);
          return next;
        });
      }
    },
    [mutate, path],
  );

  const cancelHandle = useCallback(
    (handleId: string) => mutateHandle(handleId, 'cancel'),
    [mutateHandle],
  );
  const dismissHandle = useCallback(
    (handleId: string) => mutateHandle(handleId, 'dismiss'),
    [mutateHandle],
  );

  return {
    running,
    interrupted,
    activeCount: running.length,
    nowMs,
    busyIds,
    error,
    dismissError: () => setError(undefined),
    cancelHandle,
    dismissHandle,
  };
}
