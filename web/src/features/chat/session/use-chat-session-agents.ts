import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { NavigateFunction } from 'react-router-dom';
import useSWR from 'swr';

import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { prefetchAgentRuntimeModels } from '@/features/chat/api/registry-api';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import {
  readNewSessionPreferences,
  rememberLastChatScope,
  rememberSelectedAgent,
} from '@/features/chat/session/new-session-preferences';
import { useChatSessionAgentContext } from '@/features/chat/session/chat-session-agent-context';
import { isSkillsOnlyConfigReload } from '@/features/gateway/config-reload-event';
import { useGatewayStore } from '@/stores/gateway-store';

export function useChatSessionAgents(opts: {
  navigate: NavigateFunction;
  conversationIdRef: RefObject<string | null>;
  conversationId: string | null;
  isNewRoute: boolean;
  hasMessages?: boolean;
  locationState: unknown;
  locationSearch: string;
  personal?: boolean;
  onUpdateEmptySessionAgent?: (
    conversationId: string,
    agentId: string,
    nextExternalAgentId?: string | null,
  ) => Promise<boolean>;
}) {
  const {
    navigate,
    conversationIdRef,
    conversationId,
    isNewRoute,
    hasMessages = false,
    locationState,
    locationSearch,
    personal = false,
    onUpdateEmptySessionAgent,
  } = opts;
  const token = useGatewayStore((s) => s.conversationId);

  const { data: chatAgentsData, mutate: mutateChatAgents } = useSWR(
    token ? ['gateway-chat-agents', token] : null,
    fetchChatAgents,
    { revalidateOnFocus: false },
  );

  const { data: currentSessionContext } = useChatSessionAgentContext(conversationId);
  const currentSessionAgentId = currentSessionContext?.agentId ?? '';
  const selectableAgents = useMemo(
    () => chatAgentsData?.items ?? [],
    [chatAgentsData],
  );

  useEffect(() => {
    const onConfigReload = (event: Event) => {
      if (isSkillsOnlyConfigReload((event as CustomEvent<unknown>).detail)) return;
      void mutateChatAgents(() => fetchChatAgents({ forceRefresh: true }));
    };
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, [mutateChatAgents]);

  useEffect(() => {
    if (!token || selectableAgents.length === 0) return;
    const externalAgentIds = selectableAgents
      .filter((agent) => Boolean(agent.execution))
      .map((agent) => agent.id);
    if (externalAgentIds.length > 0) {
      prefetchAgentRuntimeModels(externalAgentIds);
    }
  }, [token, selectableAgents]);

  const [preferredAgentId, setPreferredAgentId] = useState<string | null>(
    () => readNewSessionPreferences().selectedAgentId ?? null,
  );
  const chatAgentsRef = useRef(chatAgentsData ?? null);
  const preferredAgentIdRef = useRef<string | null>(
    readNewSessionPreferences().selectedAgentId ?? null,
  );

  useEffect(() => {
    chatAgentsRef.current = chatAgentsData ?? null;
  }, [chatAgentsData]);

  useEffect(() => {
    preferredAgentIdRef.current = preferredAgentId;
  }, [preferredAgentId]);

  useEffect(() => {
    if (!chatAgentsData) return;
    const valid = new Set(chatAgentsData.items.map((i) => i.id));
    setPreferredAgentId((cur) => {
      if (cur == null || cur === '') return chatAgentsData.defaultId;
      if (!valid.has(cur)) return chatAgentsData.defaultId;
      return cur;
    });
  }, [chatAgentsData]);

  const resolveAgentIdForPost = useCallback((): string | undefined => {
    if (conversationIdRef.current && currentSessionAgentId) return currentSessionAgentId;

    const agents = chatAgentsRef.current;
    const pref = (preferredAgentIdRef.current ?? '').trim().toLowerCase();
    if (!agents) return pref || undefined;
    const valid = new Set(agents.items.map((i) => i.id));
    if (pref && valid.has(pref)) return pref;
    return agents.defaultId;
  }, [currentSessionAgentId, conversationIdRef]);

  const [pendingHandoffTargetAgentId, setPendingHandoffTargetAgentId] = useState<string | null>(null);

  useEffect(() => {
    setPendingHandoffTargetAgentId(null);
  }, [conversationId]);

  const cancelPendingHandoff = useCallback(() => {
    setPendingHandoffTargetAgentId(null);
  }, []);

  const startBlankChatWithAgent = useCallback((id: string) => {
    const next = id.trim().toLowerCase();
    if (!next) return;
    setPendingHandoffTargetAgentId(null);
    preferredAgentIdRef.current = next;
    setPreferredAgentId(next);
    rememberSelectedAgent(next);
    navigate(newChatHrefForProject(currentSessionContext?.projectId), {
      replace: false,
      state: {
        agentId: next,
        forceNewChat: true,
      },
    });
  }, [currentSessionContext?.projectId, navigate]);

  const startBlankChatWithPendingAgent = useCallback(() => {
    if (!pendingHandoffTargetAgentId) return;
    startBlankChatWithAgent(pendingHandoffTargetAgentId);
  }, [pendingHandoffTargetAgentId, startBlankChatWithAgent]);

  const completePendingHandoffNavigation = useCallback(
    (targetConversationId: string, targetAgentId: string) => {
      const normalized = targetAgentId.trim().toLowerCase();
      setPendingHandoffTargetAgentId(null);
      preferredAgentIdRef.current = normalized;
      setPreferredAgentId(normalized);
      rememberSelectedAgent(normalized);
      navigate(`/chat/${encodeURIComponent(targetConversationId)}`);
    },
    [navigate],
  );

  const onChatAgentChange = useCallback(
    (id: string) => {
      const next = id.trim().toLowerCase();
      if (!next) return;
      const curKey = conversationIdRef.current;
      const curAgent = curKey
        ? (currentSessionAgentId || preferredAgentIdRef.current)
        : preferredAgentIdRef.current;

      if (curKey && !isNewRoute && hasMessages && curAgent && curAgent !== next) {
        setPendingHandoffTargetAgentId(next);
        return;
      }

      preferredAgentIdRef.current = next;
      setPreferredAgentId(next);
      rememberSelectedAgent(next);
      if (curAgent !== next) {
        if (curKey && !isNewRoute && !hasMessages && onUpdateEmptySessionAgent) {
          const nextExternal = chatAgentsRef.current?.items.some((item) => item.id === next && Boolean(item.execution));
          void onUpdateEmptySessionAgent(curKey, next, nextExternal ? next : null).then((updated) => {
            if (updated || conversationIdRef.current !== curKey) return;
            navigate(newChatHrefForProject(currentSessionContext?.projectId), {
              replace: false,
              state: {
                agentId: next,
                forceNewChat: true,
              },
            });
          });
          return;
        }
        navigate(isNewRoute ? `/chat/new${locationSearch}` : newChatHrefForProject(currentSessionContext?.projectId), {
          replace: false,
          state: {
            ...(isNewRoute && locationState && typeof locationState === 'object' ? locationState : {}),
            agentId: next,
            forceNewChat: true,
          },
        });
      }
    },
    [
      currentSessionContext?.projectId,
      currentSessionAgentId,
      hasMessages,
      isNewRoute,
      locationSearch,
      locationState,
      navigate,
      conversationIdRef,
      onUpdateEmptySessionAgent,
    ],
  );

  useEffect(() => {
    const handler = (e: Event) => {
      const aid = (e as CustomEvent<{ agentId?: string }>).detail?.agentId;
      if (typeof aid !== 'string' || !aid.trim()) return;
      onChatAgentChange(aid);
    };
    window.addEventListener('xopc-set-chat-agent', handler);
    return () => window.removeEventListener('xopc-set-chat-agent', handler);
  }, [onChatAgentChange]);

  useLayoutEffect(() => {
    // Personal conversations keep their own agent without changing ordinary chat preferences.
    if (!conversationId || personal) return;
    const agentFromSession = currentSessionAgentId;
    if (!agentFromSession || preferredAgentIdRef.current === agentFromSession) return;
    preferredAgentIdRef.current = agentFromSession;
    setPreferredAgentId(agentFromSession);
    rememberSelectedAgent(agentFromSession);
  }, [currentSessionAgentId, conversationId, personal]);

  useLayoutEffect(() => {
    if (!conversationId || !currentSessionContext) return;
    rememberLastChatScope(currentSessionContext.projectId);
  }, [currentSessionContext, conversationId]);

  useLayoutEffect(() => {
    if (!isNewRoute) return;
    const st = locationState as { agentId?: string } | null | undefined;
    const aid = typeof st?.agentId === 'string' ? st.agentId.trim().toLowerCase() : '';
    if (!aid) return;
    preferredAgentIdRef.current = aid;
    setPreferredAgentId(aid);
    rememberSelectedAgent(aid);
  }, [isNewRoute, locationState]);

  const displayAgentId = useMemo(
    () =>
      currentSessionAgentId ||
      preferredAgentId ||
      chatAgentsData?.defaultId ||
      'main',
    [currentSessionAgentId, preferredAgentId, chatAgentsData],
  );

  const showChatAgentSelector = selectableAgents.length >= 1;

  return {
    token,
    chatAgentsData,
    resolveAgentIdForPost,
    onChatAgentChange,
    pendingHandoffTargetAgentId,
    cancelPendingHandoff,
    startBlankChatWithAgent,
    startBlankChatWithPendingAgent,
    completePendingHandoffNavigation,
    displayAgentId,
    showChatAgentSelector,
    selectableAgents,
    currentSessionProjectId: currentSessionContext?.projectId ?? null,
  };
}
