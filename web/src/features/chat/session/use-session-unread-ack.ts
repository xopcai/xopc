import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

type ConversationUnreadItem = {
  conversationId: string;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
  hasActiveRun: boolean;
};

type UnreadSummaryPayload = {
  ada: ConversationUnreadItem | null;
  conversations: {
    totalUnreadCount: number;
    unreadConversationCount: number;
    activeRunCount: number;
    byConversation: ConversationUnreadItem[];
  };
};

type UnreadSummaryResponse = { ok: boolean; payload: UnreadSummaryPayload | null };
type SessionReadResponse = {
  ok: boolean;
  payload: { conversationId: string; transcriptId: string; lastSeq: number; unreadCount: number } | null;
};

/**
 * Acknowledges server-side unread state when the user views an ordinary conversation
 * in a visible, focused Web/Desktop window so mobile clients clear their unread badges too.
 */
export function useSessionUnreadAck(viewedConversationId?: string | null, enabled = true): void {
  const identity = useGatewayStore((state) => state.conversationId);
  const { data, mutate } = useSWR(
    identity && enabled && viewedConversationId ? ['sessions-unread-summary', identity] : null,
    () => fetchJson<UnreadSummaryResponse>(apiUrl('/api/sessions/unread-summary')),
    { refreshInterval: 30_000 },
  );
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible' && document.hasFocus());
  const inFlightKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !identity || !viewedConversationId) return;
    const refresh = () => {
      void mutate();
    };
    const onUnreadEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ domain?: string }>).detail;
      if (!detail?.domain || detail.domain === 'conversations') {
        refresh();
      }
    };
    const visibility = () => {
      const focused = document.visibilityState === 'visible' && document.hasFocus();
      setVisible(focused);
      if (focused) refresh();
    };
    const events = [
      'session-transcript-updated',
      'session-task-result',
      'agent-run-ended',
      'gateway-realtime-connected',
      'realtime-gap',
    ];
    events.forEach((name) => window.addEventListener(name, refresh));
    window.addEventListener('session-unread-updated', onUnreadEvent);
    window.addEventListener('focus', visibility);
    window.addEventListener('blur', visibility);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      events.forEach((name) => window.removeEventListener(name, refresh));
      window.removeEventListener('session-unread-updated', onUnreadEvent);
      window.removeEventListener('focus', visibility);
      window.removeEventListener('blur', visibility);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [mutate, enabled, identity, viewedConversationId]);

  const target = viewedConversationId
    ? data?.payload?.conversations.byConversation.find((item) => item.conversationId === viewedConversationId)
    : undefined;

  useEffect(() => {
    if (!enabled || !visible || !viewedConversationId || !target?.unreadCount || !target.transcriptId) return;
    const ackKey = `${viewedConversationId}:${target.transcriptId}:${target.lastSeq}`;
    if (inFlightKeyRef.current === ackKey) return;
    inFlightKeyRef.current = ackKey;
    let active = true;
    void apiFetch(`/api/sessions/${encodeURIComponent(viewedConversationId)}/read`, {
      method: 'POST',
      body: JSON.stringify({ transcriptId: target.transcriptId, lastSeq: target.lastSeq }),
    })
      .then(async (response) => {
        if (!response.ok) return;
        const result = (await response.json()) as SessionReadResponse;
        if (!active || !result.ok || !result.payload) return;
        const confirmed = result.payload;
        await mutate(
          (current) => {
            if (!current?.payload) return current;
            const nextByConversation = current.payload.conversations.byConversation
              .map((item) =>
                item.conversationId === confirmed.conversationId
                  ? {
                      ...item,
                      transcriptId: confirmed.transcriptId,
                      lastSeq: confirmed.lastSeq,
                      unreadCount: confirmed.unreadCount,
                    }
                  : item,
              )
              .filter((item) => item.unreadCount > 0 || item.hasActiveRun);
            const totalUnreadCount = nextByConversation.reduce((sum, item) => sum + item.unreadCount, 0);
            const unreadConversationCount = nextByConversation.filter((item) => item.unreadCount > 0).length;
            return {
              ...current,
              payload: {
                ...current.payload,
                conversations: {
                  ...current.payload.conversations,
                  totalUnreadCount,
                  unreadConversationCount,
                  byConversation: nextByConversation,
                },
              },
            };
          },
          { revalidate: false },
        );
      })
      .catch(() => {
        /* Keep unread state until acknowledgement succeeds. */
      })
      .finally(() => {
        if (inFlightKeyRef.current === ackKey) {
          inFlightKeyRef.current = null;
        }
      });
    return () => {
      active = false;
    };
  }, [enabled, visible, viewedConversationId, target, mutate]);
}
