import { useEffect } from 'react';
import useSWR from 'swr';

import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { getSessionDetail } from '@/features/sessions/session-api';
import { useGatewayStore } from '@/stores/gateway-store';

export type ChatSessionAgentContext = {
  agentId: string;
  projectId: string | null;
};

export function chatSessionAgentContextKey(gatewaySession: string | undefined, conversationId: string) {
  return ['gateway-chat-session-agent', gatewaySession, conversationId] as const;
}

export function useChatSessionAgentContext(conversationId?: string | null) {
  const gatewaySession = useGatewayStore(state => state.conversationId);
  const key = conversationId?.trim();
  const result = useSWR(
    gatewaySession && key ? chatSessionAgentContextKey(gatewaySession, key) : null,
    ([, , sessionId]) => resolveChatSessionAgentContext(sessionId),
    { revalidateOnFocus: false },
  );
  const { mutate } = result;
  useEffect(() => {
    if (!key) return;
    const onSessionUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{
        key?: string;
        projectId?: string | null;
        agentId?: string;
        handoffUpdated?: boolean;
      }>).detail;
      if (detail?.key !== key) return;
      if ('projectId' in detail || typeof detail.agentId === 'string') {
        const nextAgentId = typeof detail.agentId === 'string' && detail.agentId.trim()
          ? detail.agentId.trim().toLowerCase()
          : undefined;
        const hasProject = 'projectId' in detail;
        const nextProjectId = hasProject ? (detail.projectId?.trim() || null) : undefined;
        void mutate(
          (current) => (current
            ? {
                agentId: nextAgentId ?? current.agentId,
                projectId: hasProject ? (nextProjectId ?? null) : current.projectId,
              }
            : undefined),
          { revalidate: (current) => !current || Boolean(detail.handoffUpdated) },
        );
        return;
      }
      if (detail.handoffUpdated) {
        void mutate();
      }
    };
    window.addEventListener('session-updated', onSessionUpdated);
    return () => window.removeEventListener('session-updated', onSessionUpdated);
  }, [key, mutate]);
  return result;
}

/** Local drafts do not exist in the Gateway yet, so their creation identity is authoritative. */
export async function resolveChatSessionAgentContext(
  conversationId: string,
): Promise<ChatSessionAgentContext> {
  const draft = await readLocalSessionDraft(conversationId);
  if (draft) {
    return {
      agentId: draft.creation.agentId.trim().toLowerCase(),
      projectId: draft.creation.projectId?.trim() || null,
    };
  }

  const session = await getSessionDetail(conversationId, { limit: 0 });
  return {
    agentId: (session.routing?.agentId ?? session.agentId).trim().toLowerCase(),
    projectId: session.projectId?.trim() || null,
  };
}
