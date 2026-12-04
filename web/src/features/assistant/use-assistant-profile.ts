import { useEffect } from 'react';
import useSWR from 'swr';

import type { AssistantAppearance } from '@/features/assistant/assistant-avatar';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

type PersonalProfile = {
  agentId: string;
  conversationId: string;
  transcriptId?: string;
  state?: 'provisioning' | 'ready' | 'error';
  displayName: string;
  appearance: AssistantAppearance;
};

export function useAssistantProfile(enabled = true) {
  const browserSession = useGatewayStore(state => state.conversationId);
  const { data, mutate } = useSWR(
    enabled && browserSession ? ['assistant-nav', browserSession] : null,
    () => fetchJson<{ ok: boolean; payload: PersonalProfile | null }>(apiUrl('/api/assistant')),
    { revalidateOnFocus: false },
  );

  useEffect(() => {
    if (!enabled) return;
    const onProfileUpdated = (event: Event) => {
      const profile = (event as CustomEvent<PersonalProfile | null>).detail;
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
