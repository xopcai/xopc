import { useCallback, useEffect, useState } from 'react';
import { nextTurnSuggestionResponseSchema, type NextTurnSuggestion } from '@xopcai/gateway-contract';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { readLocalSessionDraft, readSessionTranscript } from '@/features/chat/session/local-session-drafts';
import { useGatewayStore } from '@/stores/gateway-store';

export function useNextTurnSuggestion(options: {
  conversationId: string | null; agentId?: string; locale: 'zh' | 'en'; enabled: boolean;
  draftText: string;
  canShow: boolean;
}) {
  const { conversationId, agentId, locale, enabled, draftText, canShow } = options;
  const gatewayIdentity = useGatewayStore(state => state.conversationId);

  const [result, setResult] = useState<NextTurnSuggestion | null>(null);
  useEffect(() => {
    setResult(null);
    if (!enabled || !conversationId) return;
    let generation = 0;
    let revision = 0;
    let currentResult: NextTurnSuggestion | null = null;
    const clearResult = () => {
      currentResult = null;
      setResult(null);
    };
    const refresh = async (event?: Event) => {
      const detail = (event as CustomEvent | undefined)?.detail;
      if (event?.type.startsWith('session-') && (detail?.conversationId ?? detail?.key) !== conversationId) return;
      if (typeof detail?.revision === 'number') revision = Math.max(revision, detail.revision);
      if (event?.type === 'session-input-state') {
        const hasActiveWork = Boolean(detail?.activeRunId)
          || (Array.isArray(detail?.inputs) && detail.inputs.some((input: { status?: string }) =>
            input?.status === 'queued' || input?.status === 'running' || input?.status === 'injecting'));
        const advancesRevision = typeof detail?.revision !== 'number'
          || (currentResult !== null && detail.revision > currentResult.inputRevision);
        if (!hasActiveWork && !advancesRevision) return;
        generation++;
        clearResult();
        return;
      }
      const request = ++generation;
      clearResult();
      if (document.hidden) return;
      try {
        if (await readLocalSessionDraft(conversationId) || request !== generation) return;
        const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/next-turn-suggestion?locale=${locale}`));
        if (!res.ok || request !== generation) return;
        const data = nextTurnSuggestionResponseSchema.parse(await res.json());
        const item = data.suggestion;
        const knownTranscript = await readSessionTranscript(conversationId);
        if (data.status !== 'ready' || !item || item.conversationId !== conversationId ||
          item.locale !== locale || (agentId && item.agentId !== agentId) || item.inputRevision < revision ||
          (knownTranscript && item.transcriptId !== knownTranscript) ||
          request !== generation) return;
        currentResult = item;
        setResult(item);
      } catch {
        // A missed prediction must not interrupt composition.
      }
    };
    const events = ['session-next-turn-suggestion-changed', 'session-input-state', 'gateway-realtime-connected', 'realtime-gap', 'config-reload'];
    events.forEach(name => window.addEventListener(name, refresh));
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      generation++;
      events.forEach(name => window.removeEventListener(name, refresh));
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [conversationId, agentId, locale, gatewayIdentity, enabled]);

  const suggestion = enabled && canShow && !draftText && result?.conversationId === conversationId &&
    result?.locale === locale ? result : null;
  const accept = useCallback(() => suggestion?.prompt ?? null, [suggestion]);
  return { suggestion, accept };
}
