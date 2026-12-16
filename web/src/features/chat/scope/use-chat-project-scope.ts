import { useEffect } from 'react';
import useSWR from 'swr';

import { fetchProject, type Project } from '@/features/projects/api';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { getSessionDetail } from '@/features/sessions/session-api';
import { useGatewayStore } from '@/stores/gateway-store';

export function useChatProjectScope(conversationId?: string | null, draftProjectId?: string | null): Project | null {
  const token = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const localDraft = useChatSessionStore((state) => conversationId ? state.sessions[conversationId]?.localDraft : undefined);
  const { data, error, mutate } = useSWR<Project | null>(
    conversationId || draftProjectId ? ['chat-project-scope', baseUrl, token, conversationId, draftProjectId, localDraft === true ? 'draft' : 'persisted'] : null,
    async () => {
      const draft = conversationId ? await readLocalSessionDraft(conversationId) : undefined;
      const projectId = draft
        ? draft.creation.projectId
        : conversationId ? (await getSessionDetail(conversationId, { limit: 0 })).projectId : draftProjectId;
      return projectId ? fetchProject(projectId) : null;
    },
    { revalidateOnFocus: false, keepPreviousData: false, shouldRetryOnError: false },
  );
  useEffect(() => {
    if (!conversationId) return;
    const onSessionUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{
        key?: string;
        projectId?: string | null;
        project?: Project | null;
      }>).detail;
      if (detail?.key !== conversationId || !('projectId' in detail)) return;
      if ('project' in detail) {
        void mutate(detail.project ?? null, { revalidate: false });
        return;
      }
      void mutate();
    };
    window.addEventListener('session-updated', onSessionUpdated);
    return () => window.removeEventListener('session-updated', onSessionUpdated);
  }, [conversationId, mutate]);
  return error ? null : data ?? null;
}
