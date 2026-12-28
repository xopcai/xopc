import { useCallback, useEffect, useState } from 'react';
import { nextTurnSuggestionResponseSchema, type NextTurnSuggestion } from '@xopcai/gateway-contract';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { readLocalSessionDraft, readSessionTranscript } from '@/features/chat/session/local-session-drafts';
import { useGatewayStore } from '@/stores/gateway-store';

export function useNextTurnSuggestion(options: {
  conversationId: string | null; agentId?: string; modelKey?: string; locale: 'zh' | 'en'; enabled: boolean;
  draftText: string;
  canShow: boolean;
}) {
  const { conversationId, agentId, modelKey, locale, enabled, draftText, canShow } = options;
  const gatewayIdentity = useGatewayStore(state => state.conversationId);

  const [result, setResult] = useState<NextTurnSuggestion | null>(null);
  const [dismissed, setDismissed] = useState<string>();
  useEffect(() => {
    setResult(null);
    if (!enabled || !conversationId) return;
    let generation = 0;
    let revision = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async (event?: Event) => {
      const detail = (event as CustomEvent | undefined)?.detail;
      if (event?.type.startsWith('session-') && (detail?.conversationId ?? detail?.key) !== conversationId) return;
      if (typeof detail?.revision === 'number') revision = Math.max(revision, detail.revision);
      const request = ++generation;
      clearTimeout(expiry);
      setResult(null);
      if (document.hidden || event?.type === 'session-input-state') return;
      try {
        if (await readLocalSessionDraft(conversationId) || request !== generation) return;
        const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/next-turn-suggestion?locale=${locale}`));
        if (!res.ok || request !== generation) return;
        const data = nextTurnSuggestionResponseSchema.parse(await res.json());
        const item = data.suggestion;
        if (data.status !== 'ready' || !item || item.conversationId !== conversationId ||
          item.locale !== locale || (agentId && item.agentId !== agentId) || item.inputRevision < revision ||
          item.transcriptId !== await readSessionTranscript(conversationId) ||
          request !== generation || item.expiresAt <= Date.now()) return;
        setResult(item);
        expiry = setTimeout(() => setResult(null), item.expiresAt - Date.now());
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
      clearTimeout(expiry);
      events.forEach(name => window.removeEventListener(name, refresh));
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [conversationId, agentId, modelKey, locale, gatewayIdentity, enabled]);

  const suggestion = enabled && canShow && !draftText && result?.conversationId === conversationId &&
    result?.locale === locale && result.id !== dismissed ? result : null;
  const dismiss = useCallback(() => setDismissed(suggestion?.id), [suggestion]);
  const accept = useCallback(() => {
    if (!suggestion || suggestion.expiresAt <= Date.now()) return null;
    dismiss();
    return suggestion.prompt;
  }, [suggestion, dismiss]);
  return { suggestion, accept, dismiss };
}
