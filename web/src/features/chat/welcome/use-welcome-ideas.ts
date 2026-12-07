import { useCallback, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';

import {
  DEFAULT_WELCOME_READINESS,
  extractWelcomeConfigReadiness,
  loadDismissedWelcomeIdeaKeys,
  MAX_WELCOME_IDEAS,
  persistDismissedWelcomeIdeaKey,
  selectWelcomeIdeas,
  WELCOME_IDEAS_CHANGED_EVENT,
  type WelcomeIdeaItem,
  type WelcomeIdeaSurface,
} from '@/features/chat/welcome/welcome-ideas';
import type { WelcomeRecommendation } from '@/features/chat/welcome/welcome-suggestions';
import { fetchJson } from '@/lib/fetch';
import type { StoredLanguage } from '@/lib/storage';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export interface UseWelcomeIdeasOptions {
  enabled?: boolean;
  language: StoredLanguage;
  surface: WelcomeIdeaSurface;
  recommendation?: WelcomeRecommendation;
  projectName?: string | null;
  workspaceName?: string | null;
  resetKey?: string | null;
}

export function useWelcomeIdeas({
  enabled = true,
  language,
  surface,
  recommendation,
  projectName,
  workspaceName,
  resetKey,
}: UseWelcomeIdeasOptions): {
  items: WelcomeIdeaItem[];
  dismiss: (item: WelcomeIdeaItem) => void;
} {
  const sessionNamespace = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const hasSession = Boolean(sessionNamespace);

  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() => loadDismissedWelcomeIdeaKeys());
  const [sessionDismissedIds, setSessionDismissedIds] = useState<string[]>([]);

  useEffect(() => {
    setSessionDismissedIds([]);
  }, [resetKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setDismissedKeys(loadDismissedWelcomeIdeaKeys());
    window.addEventListener(WELCOME_IDEAS_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(WELCOME_IDEAS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const { data: configPayload } = useSWR(
    enabled && hasSession ? ['welcome-ideas-config', baseUrl, sessionNamespace] : null,
    () => fetchJson<unknown>(apiUrl('/api/config')),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 60_000,
    },
  );

  const readiness = useMemo(
    () => (configPayload ? extractWelcomeConfigReadiness(configPayload) : DEFAULT_WELCOME_READINESS),
    [configPayload],
  );

  const dismissedKeySet = useMemo(() => new Set(dismissedKeys), [dismissedKeys]);
  const sessionDismissedSet = useMemo(() => new Set(sessionDismissedIds), [sessionDismissedIds]);

  const items = useMemo(() => {
    if (!enabled) return [];
    const remainingCapacity = Math.max(0, MAX_WELCOME_IDEAS - sessionDismissedIds.length);
    if (remainingCapacity === 0) return [];
    return selectWelcomeIdeas({
      language,
      surface,
      recommendation,
      projectName,
      workspaceName,
      readiness,
      dismissedKeys: dismissedKeySet,
      dismissedSessionIds: sessionDismissedSet,
      limit: remainingCapacity,
    });
  }, [
    dismissedKeySet,
    enabled,
    language,
    projectName,
    readiness,
    recommendation,
    sessionDismissedIds.length,
    sessionDismissedSet,
    surface,
    workspaceName,
  ]);

  const dismiss = useCallback((item: WelcomeIdeaItem) => {
    if (item.dismissKey) {
      setDismissedKeys(persistDismissedWelcomeIdeaKey(item.dismissKey));
    }
    setSessionDismissedIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
  }, []);

  return { items, dismiss };
}
