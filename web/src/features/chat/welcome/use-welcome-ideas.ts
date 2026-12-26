import { useCallback, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';

import {
  DEFAULT_WELCOME_READINESS,
  extractWelcomeReadinessResponse,
  loadDismissedWelcomeIdeaKeys,
  MAX_CLOUD_WELCOME_IDEAS,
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
  canPickWorkspace?: boolean;
  useSkillToken?: boolean;
  resetKey?: string | null;
}

export function useWelcomeIdeas({
  enabled = true,
  language,
  surface,
  recommendation,
  projectName,
  workspaceName,
  canPickWorkspace,
  useSkillToken,
  resetKey,
}: UseWelcomeIdeasOptions): {
  items: WelcomeIdeaItem[];
  dismiss: (item: WelcomeIdeaItem) => void;
} {
  const sessionNamespace = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const cloudMode = useGatewayStore((state) => state.cloudMode);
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

  const { data: readinessPayload, mutate: mutateReadiness } = useSWR(
    enabled && hasSession ? ['welcome-ideas-readiness', baseUrl, sessionNamespace] : null,
    () => fetchJson<unknown>(apiUrl('/api/chat/welcome-readiness')),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 60_000,
    },
  );

  useEffect(() => {
    if (!enabled || !hasSession || typeof window === 'undefined') return;
    const refreshReadiness = () => {
      void mutateReadiness();
    };
    window.addEventListener('config-reload', refreshReadiness);
    window.addEventListener('project-updated', refreshReadiness);
    return () => {
      window.removeEventListener('config-reload', refreshReadiness);
      window.removeEventListener('project-updated', refreshReadiness);
    };
  }, [enabled, hasSession, mutateReadiness]);

  const readiness = useMemo(
    () => (readinessPayload ? extractWelcomeReadinessResponse(readinessPayload) : DEFAULT_WELCOME_READINESS),
    [readinessPayload],
  );

  const dismissedKeySet = useMemo(() => new Set(dismissedKeys), [dismissedKeys]);
  const sessionDismissedSet = useMemo(() => new Set(sessionDismissedIds), [sessionDismissedIds]);

  const items = useMemo(() => {
    if (!enabled) return [];
    const maxCount = cloudMode ? MAX_CLOUD_WELCOME_IDEAS : MAX_WELCOME_IDEAS;
    const remainingCapacity = Math.max(0, maxCount - sessionDismissedIds.length);
    if (remainingCapacity === 0) return [];
    return selectWelcomeIdeas({
      language,
      surface,
      recommendation,
      projectName,
      workspaceName,
      canPickWorkspace: cloudMode ? false : canPickWorkspace,
      cloudMode,
      useSkillToken,
      readiness,
      dismissedKeys: dismissedKeySet,
      dismissedSessionIds: sessionDismissedSet,
      limit: remainingCapacity,
    });
  }, [
    canPickWorkspace,
    cloudMode,
    dismissedKeySet,
    enabled,
    language,
    projectName,
    readiness,
    recommendation,
    sessionDismissedIds.length,
    sessionDismissedSet,
    surface,
    useSkillToken,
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
