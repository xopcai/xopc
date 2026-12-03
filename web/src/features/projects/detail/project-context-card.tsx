import type { SessionContextItem } from '@xopcai/gateway-contract';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';
import { ContextItemsSection } from '@/features/chat/context/context-item-list';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { StoredLanguage } from '@/lib/storage';
import { useGatewayStore } from '@/stores/gateway-store';

interface ProjectContextResponse {
  ok: true;
  items: Array<Omit<SessionContextItem, 'scope'> & { projectId: string }>;
}

export function ProjectContextCard({ projectId, language }: { projectId: string; language: StoredLanguage }) {
  const token = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const { data, isLoading, mutate } = useSWR(
    ['project-context', baseUrl, token, projectId],
    async () => {
      const response = await fetchJson<ProjectContextResponse>(
        apiUrl(`/api/projects/${encodeURIComponent(projectId)}/context`),
      );
      return response.items.map((item): SessionContextItem => ({
        ...item,
        scope: 'project',
      }));
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  return (
    <div className="min-w-0 rounded-xl bg-surface-panel p-3">
      {isLoading && !data ? (
        <div className="space-y-2 p-1" aria-busy="true">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <ContextItemsSection
          items={data ?? []}
          language={language}
          projectId={projectId}
          returnTo={`/projects/${encodeURIComponent(projectId)}`}
          onMutate={() => void mutate()}
          maxVisible={6}
          showEmptyHint
        />
      )}
    </div>
  );
}
