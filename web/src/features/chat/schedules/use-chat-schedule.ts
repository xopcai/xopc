import type { ChatScheduleStatePayload, ChatScheduleUpdatedEvent } from '@xopcai/gateway-contract';
import { useEffect } from 'react';
import useSWR from 'swr';

import { fetchChatScheduleState } from './chat-schedule-api';

export function chatScheduleSwrKey(conversationId: string | null | undefined) {
  return conversationId ? (['chat-schedule', conversationId] as const) : null;
}

export function useChatSchedule(conversationId: string | null | undefined, enabled = true) {
  const key = enabled ? chatScheduleSwrKey(conversationId) : null;
  const swr = useSWR<ChatScheduleStatePayload>(
    key,
    ([, id]: readonly [string, string]) => fetchChatScheduleState(id),
    {
      revalidateOnFocus: false,
      dedupingInterval: 2_000,
    },
  );

  useEffect(() => {
    if (!conversationId || !enabled || typeof window === 'undefined') return;
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ChatScheduleUpdatedEvent>).detail;
      if (!detail || detail.conversationId !== conversationId) return;
      void swr.mutate(
        (current) => {
          const runs = current?.runs ? [...current.runs] : [];
          if (detail.latestRun) {
            const idx = runs.findIndex((item) => item.id === detail.latestRun!.id);
            if (idx >= 0) runs[idx] = detail.latestRun;
            else runs.unshift(detail.latestRun);
          }
          const schedules = detail.schedules ?? (detail.schedule ? [detail.schedule] : []);
          const drafts = detail.drafts ?? (detail.draft ? [detail.draft] : []);
          return {
            conversationId,
            schedule: schedules[0] ?? detail.schedule,
            draft: drafts[0] ?? detail.draft,
            schedules,
            drafts,
            runs: runs.slice(0, 50),
          };
        },
        { revalidate: false },
      );
    };
    window.addEventListener('session-schedule-updated', onUpdated);
    return () => window.removeEventListener('session-schedule-updated', onUpdated);
  }, [conversationId, enabled, swr.mutate]);

  return swr;
}
