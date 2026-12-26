import * as Dialog from '@radix-ui/react-dialog';
import type { SessionContextItem } from '@xopcai/gateway-contract';
import { lazy, Suspense, useState } from 'react';
import useSWR from 'swr';

import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { Skeleton } from '@/components/ui/skeleton';
import { ContextItemsSection } from '@/features/chat/context/context-item-list';
import { fetchJson } from '@/lib/fetch';
import type { StoredLanguage } from '@/lib/storage';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

const WorkspaceFilePreviewPanel = lazy(() =>
  import('@/features/workspace/workspace-file-preview-dialog').then((m) => ({
    default: m.WorkspaceFilePreviewPanel,
  })),
);

interface ProjectContextResponse {
  ok: true;
  items: Array<Omit<SessionContextItem, 'scope'> & { projectId: string }>;
}

export function ProjectContextCard({ projectId, language }: { projectId: string; language: StoredLanguage }) {
  const token = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const [previewFile, setPreviewFile] = useState<WorkspaceFileLinkTarget | null>(null);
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
    <>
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
            onOpenFile={(target) => setPreviewFile(target)}
            onMutate={() => void mutate()}
            maxVisible={6}
            showEmptyHint
          />
        )}
      </div>

      {previewFile ? (
        <Dialog.Root open onOpenChange={(open) => { if (!open) setPreviewFile(null); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/45" />
            <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[100] flex h-[min(52rem,calc(100dvh-2rem))] w-[min(64rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay focus:outline-none">
              <Dialog.Title className="sr-only">{previewFile.path}</Dialog.Title>
              <Dialog.Description className="sr-only">
                {language === 'zh' ? '预览项目文件' : 'Preview project file'}
              </Dialog.Description>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <Suspense
                  fallback={(
                    <div className="space-y-3 p-5" aria-busy="true">
                      <Skeleton className="h-6 w-48" />
                      <Skeleton className="h-64 w-full" />
                    </div>
                  )}
                >
                  <WorkspaceFilePreviewPanel
                    filePath={previewFile.path}
                    targetLine={previewFile.line}
                    projectId={projectId}
                    onClose={() => setPreviewFile(null)}
                  />
                </Suspense>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </>
  );
}
