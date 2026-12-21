import { useEffect } from 'react';
import useSWR from 'swr';

import { fetchAssistant, type AssistantRecord } from '@/features/assistant/assistant-api';
import { useGatewayStore } from '@/stores/gateway-store';

export function useAssistantProfile(enabled = true) {
  const browserSession = useGatewayStore(state => state.conversationId);
  const { data, mutate } = useSWR(
    enabled && browserSession ? ['assistant-nav', browserSession] : null,
    () => fetchAssistant(),
    { revalidateOnFocus: false },
  );

  useEffect(() => {
    if (!enabled) return;
    const onProfileUpdated = (event: Event) => {
      const profile = (event as CustomEvent<AssistantRecord | null>).detail;
      if (profile === undefined) {
        void mutate();
      } else {
        void mutate({ ok: true, payload: profile }, { revalidate: false });
      }
    };
    window.addEventListener('assistant-updated', onProfileUpdated);
    return () => window.removeEventListener('assistant-updated', onProfileUpdated);
  }, [enabled, mutate]);

  return { profile: data?.payload, displayName: data?.payload?.displayName?.trim() || 'Ada' };
}
