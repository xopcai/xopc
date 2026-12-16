import { useEffect } from 'react';

import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';

export function useAutomationRefresh(automationId: string | undefined, mutate: () => Promise<unknown>, history = false) {
  useEffect(() => {
    if (!automationId) return;
    const refresh = () => { void mutate(); };
    const unsubscribe = subscribeRealtimeTopic('resources:automations', {
      onEvent: event => {
        const id = (event.data as { automationId?: string } | null)?.automationId;
        if (event.event === 'automation.changed' && id === automationId) refresh();
        if (history && event.event === 'automation.runs.read' && (!id || id === automationId)) refresh();
      },
      onGap: refresh,
    });
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      unsubscribe();
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [automationId, history, mutate]);
}
