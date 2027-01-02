import type { MobileChatStarterCard, MobileChatStartersResponse } from '@xopcai/gateway-contract';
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
  type WelcomeIdeaIcon,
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
  projectId?: string | null;
  projectName?: string | null;
  workspaceName?: string | null;
  canPickWorkspace?: boolean;
  useSkillToken?: boolean;
  resetKey?: string | null;
}

function mapStarterIcon(kind: MobileChatStarterCard['iconKind']): WelcomeIdeaIcon {
  switch (kind) {
    case 'code_change': return 'externalAgent';
    case 'mail': return 'channel';
    case 'calendar': return 'calendar';
    case 'risk': return 'tasks';
    case 'research': return 'research';
    case 'digest': return 'schedule';
    case 'project': return 'project';
    case 'setup': return 'customize';
    case 'integration': return 'mcp';
  }
}

export function mapStarterCardToWelcomeIdea(card: MobileChatStarterCard): WelcomeIdeaItem {
  return {
    id: `starter:${card.id}`,
    serverCardId: card.id,
    category: card.source === 'welcome_readiness' ? 'capability' : 'context',
    icon: mapStarterIcon(card.iconKind),
    title: card.title,
    subtitle: card.citations[0]?.sourceLabel ?? card.teaser,
    prompt: card.prefillPrompt,
    submitMode: card.navigateHref ? 'navigate' : 'prefill',
    ...(card.navigateHref ? { navigateTo: card.navigateHref } : {}),
  };
}

function extractChatStartersPayload(raw: unknown): MobileChatStartersResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = 'payload' in raw ? (raw as { payload?: unknown }).payload : raw;
  if (!candidate || typeof candidate !== 'object' || !Array.isArray((candidate as { cards?: unknown }).cards)) {
    return null;
  }
  return candidate as MobileChatStartersResponse;
}

export function useWelcomeIdeas({
  enabled = true,
  language,
  surface,
  recommendation,
  projectId,
  projectName,
  workspaceName,
  canPickWorkspace,
  useSkillToken,
  resetKey,
}: UseWelcomeIdeasOptions): {
  items: WelcomeIdeaItem[];
  dismiss: (item: WelcomeIdeaItem) => void;
  refresh: () => Promise<void>;
  refreshing: boolean;
  canRefresh: boolean;
} {
  const sessionNamespace = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const cloudMode = useGatewayStore((state) => state.cloudMode);
  const hasSession = Boolean(sessionNamespace);

  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() => loadDismissedWelcomeIdeaKeys());
  const [sessionDismissedIds, setSessionDismissedIds] = useState<string[]>([]);
  const [dismissedServerIds, setDismissedServerIds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSessionDismissedIds([]);
    setDismissedServerIds([]);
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

  const startersQuery = useMemo(() => {
    const params = new URLSearchParams({
      locale: language,
      limit: String(cloudMode ? MAX_CLOUD_WELCOME_IDEAS : MAX_WELCOME_IDEAS),
    });
    if (projectId?.trim()) params.set('projectId', projectId.trim());
    return params.toString();
  }, [cloudMode, language, projectId]);

  const { data: readinessPayload, mutate: mutateReadiness } = useSWR(
    enabled && hasSession ? ['welcome-ideas-readiness', baseUrl, sessionNamespace] : null,
    () => fetchJson<unknown>(apiUrl('/api/chat/welcome-readiness')),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 60_000,
    },
  );

  const { data: startersPayload, mutate: mutateStarters } = useSWR(
    enabled && hasSession ? ['chat-starters', baseUrl, sessionNamespace, startersQuery] : null,
    () => fetchJson<unknown>(apiUrl(`/api/chat/starters?${startersQuery}`)).then(extractChatStartersPayload),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 30_000,
    },
  );

  useEffect(() => {
    if (!enabled || !hasSession || typeof window === 'undefined') return;
    const refreshAll = () => {
      void mutateReadiness();
      void mutateStarters();
    };
    window.addEventListener('config-reload', refreshAll);
    window.addEventListener('project-updated', refreshAll);
    return () => {
      window.removeEventListener('config-reload', refreshAll);
      window.removeEventListener('project-updated', refreshAll);
    };
  }, [enabled, hasSession, mutateReadiness, mutateStarters]);

  const readiness = useMemo(
    () => (readinessPayload ? extractWelcomeReadinessResponse(readinessPayload) : DEFAULT_WELCOME_READINESS),
    [readinessPayload],
  );

  const dismissedKeySet = useMemo(() => new Set(dismissedKeys), [dismissedKeys]);
  const sessionDismissedSet = useMemo(() => new Set(sessionDismissedIds), [sessionDismissedIds]);
  const dismissedServerSet = useMemo(() => new Set(dismissedServerIds), [dismissedServerIds]);

  const items = useMemo(() => {
    if (!enabled) return [];
    const maxCount = cloudMode ? MAX_CLOUD_WELCOME_IDEAS : MAX_WELCOME_IDEAS;
    const remainingCapacity = Math.max(0, maxCount - sessionDismissedIds.length);
    if (remainingCapacity === 0) return [];

    const localIdeas = selectWelcomeIdeas({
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

    const serverCards = startersPayload?.cards ?? [];
    if (serverCards.length === 0) {
      return localIdeas;
    }

    const mappedServer = serverCards
      .map(mapStarterCardToWelcomeIdea)
      .filter((item) => !sessionDismissedSet.has(item.id) && !dismissedServerSet.has(item.id));

    if (mappedServer.length === 0) {
      return localIdeas;
    }

    // Keep desktop workspace picker at slot 1 when applicable, then merge server-ranked Ada starters
    // (L1 proactive leads, L2 Dreaming personalized, L3 Store/builtin) and fill any spare slot with local ideas.
    const merged: WelcomeIdeaItem[] = [];
    const seenTitles = new Set<string>();
    const pushItem = (candidate: WelcomeIdeaItem) => {
      if (merged.length >= remainingCapacity) return;
      const key = candidate.title.trim().toLowerCase();
      if (seenTitles.has(key)) return;
      seenTitles.add(key);
      merged.push(candidate);
    };

    const workspacePicker = localIdeas.find((item) => item.submitMode === 'pick_workspace');
    if (workspacePicker) pushItem(workspacePicker);
    for (const serverItem of mappedServer) pushItem(serverItem);
    for (const localItem of localIdeas) pushItem(localItem);

    return merged;
  }, [
    canPickWorkspace,
    cloudMode,
    dismissedKeySet,
    dismissedServerSet,
    enabled,
    language,
    projectName,
    readiness,
    recommendation,
    sessionDismissedIds.length,
    sessionDismissedSet,
    startersPayload,
    surface,
    useSkillToken,
    workspaceName,
  ]);

  const dismiss = useCallback((item: WelcomeIdeaItem) => {
    if (item.dismissKey) {
      setDismissedKeys(persistDismissedWelcomeIdeaKey(item.dismissKey));
    }
    if (item.serverCardId) {
      setDismissedServerIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
      void fetchJson(apiUrl('/api/chat/starters/feedback'), {
        method: 'POST',
        body: JSON.stringify({
          cardId: item.serverCardId,
          action: 'less_like_this',
        }),
      }).then(() => mutateStarters()).catch(() => {});
      return;
    }
    setSessionDismissedIds((current) => (current.includes(item.id) ? current : [...current, item.id]));
  }, [mutateStarters]);

  const refresh = useCallback(async () => {
    if (!hasSession) return;
    setRefreshing(true);
    try {
      const fresh = await fetchJson<unknown>(apiUrl(`/api/chat/starters/refresh?${startersQuery}`), {
        method: 'POST',
      }).then(extractChatStartersPayload);
      setSessionDismissedIds([]);
      setDismissedServerIds([]);
      if (fresh) {
        await mutateStarters(fresh, false);
      } else {
        await mutateStarters();
      }
    } catch {
      await mutateStarters();
    } finally {
      setRefreshing(false);
    }
  }, [hasSession, mutateStarters, startersQuery]);

  const canRefresh = hasSession && (!projectId?.trim() || (startersPayload?.cards.length ?? 0) > 0);

  return { items, dismiss, refresh, refreshing, canRefresh };
}
