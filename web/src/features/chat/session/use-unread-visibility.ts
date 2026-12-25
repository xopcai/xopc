import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';

import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

type Domain = 'assistant' | 'conversations';
type Snapshot = { conversationId: string; transcriptId: string; lastSeq: number; unreadCount: number };
type UnreadEvent = Partial<Snapshot> & { domain?: Domain; reason?: string };

type Summary = { assistant: Snapshot | null; conversations: Snapshot[] };

async function loadUnread(): Promise<Summary> {
  const { payload } = await fetchJson<{
    payload: { assistant: Snapshot | null; conversations: { byConversation: Snapshot[] } } | null;
  }>(apiUrl('/api/sessions/unread-summary'));
  return { assistant: payload?.assistant ?? null, conversations: payload?.conversations.byConversation ?? [] };
}

function findSnapshot(data: Summary | undefined, domain: Domain, conversationId: string) {
  if (domain === 'assistant') return data?.assistant?.conversationId === conversationId ? data.assistant : undefined;
  return data?.conversations.find(item => item.conversationId === conversationId);
}

function applySnapshot(data: Summary, next: Snapshot, domain: Domain): Summary {
  const current = findSnapshot(data, domain, next.conversationId);
  if (current?.transcriptId === next.transcriptId && current.lastSeq > next.lastSeq) return data;
  if (domain === 'assistant') return { ...data, assistant: next };
  const conversations = data.conversations.filter(item => item.conversationId !== next.conversationId);
  if (next.unreadCount) conversations.push(next);
  return { ...data, conversations };
}

function isVisible() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export function useUnreadVisibility(domain: Domain, viewedConversationId: string | null | undefined, enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const key = useMemo(() => identity && enabled ? ['sessions-unread-summary', identity] as const : null,
    [identity, enabled]);
  const { mutate: updateCache } = useSWRConfig();
  const { data } = useSWR(key, loadUnread, {
    revalidateOnFocus: false, revalidateOnReconnect: false,
  });
  const [visible, setVisible] = useState(isVisible);

  // The sidebar and chat share one snapshot and one event subscription per gateway.
  useSWRSubscription(key, () => {
    const refresh = () => { void updateCache(key); };
    const onUnread = (event: Event) => {
      const change = (event as CustomEvent<UnreadEvent>).detail;
      const changedDomain = change?.domain;
      if (changedDomain !== 'assistant' && changedDomain !== 'conversations') return refresh();
      if (changedDomain === 'conversations' && change.conversationId === '' && change.reason === 'marked_read' && change.unreadCount === 0) {
        void updateCache<Summary>(key, current => current && { ...current, conversations: [] },
          { revalidate: items => !items });
        return;
      }
      if (!change?.conversationId || !change.transcriptId || typeof change.lastSeq !== 'number'
        || typeof change.unreadCount !== 'number') return refresh();
      const { conversationId, transcriptId, lastSeq, unreadCount } = change;
      // Keep the initial summary intact if an update races first load.
      void updateCache<Summary>(key, current => current && applySnapshot(current, {
        conversationId, transcriptId, lastSeq, unreadCount,
      }, changedDomain), { revalidate: items => !items });
    };
    const onReset = (event: Event) => {
      // Gateway read confirmations also produce a full session-unread-updated event.
      if (!(event as CustomEvent<UnreadEvent>).detail?.conversationId) refresh();
    };
    window.addEventListener('session-unread-updated', onUnread);
    window.addEventListener('assistant-unread-updated', onReset);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('session-unread-updated', onUnread);
      window.removeEventListener('assistant-unread-updated', onReset);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  });

  useEffect(() => {
    const update = () => setVisible(isVisible());
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const viewed = viewedConversationId ? findSnapshot(data, domain, viewedConversationId) : undefined;
  const inFlight = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !viewed?.unreadCount || !viewed.transcriptId) return;
    const { conversationId, transcriptId, lastSeq } = viewed;
    const id = JSON.stringify([identity, conversationId, transcriptId, lastSeq]);
    if (inFlight.current === id) return;
    inFlight.current = id;
    const path = domain === 'assistant' ? '/api/assistant/read' : `/api/sessions/${encodeURIComponent(conversationId)}/read`;
    void apiFetch(path, { method: 'POST', body: JSON.stringify({ transcriptId, lastSeq }) })
      .then(async response => {
        if (!response.ok) return;
        const { payload } = await response.json() as { payload: Snapshot | null };
        if (!payload || inFlight.current !== id) return;
        await updateCache<Summary>(key, current => {
          const latest = findSnapshot(current, domain, conversationId);
          if (!current || latest?.transcriptId !== transcriptId || latest.lastSeq !== lastSeq) return current;
          return applySnapshot(current, payload, domain);
        }, false);
      })
      .catch(() => { /* Leave unread state intact until acknowledgement succeeds. */ })
      .finally(() => { if (inFlight.current === id) inFlight.current = null; });
  }, [visible, viewed, identity, domain, updateCache, key]);

  return domain === 'assistant' ? data?.assistant?.unreadCount ?? 0 : viewed?.unreadCount ?? 0;
}
