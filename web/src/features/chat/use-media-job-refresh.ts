import { useEffect, useRef } from 'react';

import { createSessionRefresh } from './session/session-refresh';

/** SWR loads each new key. Revalidate on completion and coalesce repeated transcript notifications. */
export function useMediaJobRefresh(conversationId: string | null, busy: boolean, mutate: () => Promise<unknown>) {
  const busyConversation = useRef<string | null>(null);
  useEffect(() => {
    if (!busy && conversationId && busyConversation.current === conversationId) void mutate();
    busyConversation.current = busy ? conversationId : null;
  }, [conversationId, busy, mutate]);

  useEffect(() => {
    if (!conversationId) return;
    const refresh = createSessionRefresh(() => { void mutate(); });
    const onUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string; key?: string }>).detail;
      if ((detail?.conversationId ?? detail?.key) === conversationId) refresh.schedule();
    };
    window.addEventListener('session-updated', onUpdate);
    window.addEventListener('session-transcript-updated', onUpdate);
    return () => {
      refresh.cancel();
      window.removeEventListener('session-updated', onUpdate);
      window.removeEventListener('session-transcript-updated', onUpdate);
    };
  }, [conversationId, mutate]);
}
