import { ArrowDownLeft, X } from 'lucide-react';
import { useEffect } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { UiSurfaceTab } from '@/stores/right-workspace-store';

import { dispatchHostEffect } from './host-effects';
import { getUiSurfaceSidepaneRenderer, useUiSurfaceStore } from './ui-surface-store';

export function UiSurfaceSidepaneHost({
  tab,
  scope,
  zh,
  onClose,
}: {
  tab: UiSurfaceTab;
  scope: string;
  zh: boolean;
  onClose: () => void;
}) {
  // Subscribe to renderer registrations so lazily loaded surface chunks render immediately.
  useUiSurfaceStore((s) => s.sidepaneRendererVersion);
  const renderer = getUiSurfaceSidepaneRenderer(tab.surfaceKind);

  useEffect(() => {
    if (renderer) return;
    let cancelled = false;

    if (tab.surfaceKind === 'a2ui_surface') {
      void import('@/features/chat/a2ui/a2ui-surface-panel')
        .then((mod) => {
          if (!cancelled) {
            mod.ensureA2uiSidepaneRendererRegistered();
          }
        })
        .catch(() => {
          // Leave fallback intact if lazy chunk fails to load.
        });
    } else if (tab.surfaceKind === 'mcp_app') {
      void import('@/features/chat/mcp-apps/inline-mcp-app')
        .then((mod) => {
          if (!cancelled) {
            mod.ensureMcpAppSidepaneRendererRegistered();
          }
        })
        .catch(() => {
          // Leave fallback intact if lazy chunk fails to load.
        });
    } else if (tab.surfaceKind === 'chat_preview') {
      void import('@/features/chat/product-delivery/inline-chat-preview')
        .then((mod) => {
          if (!cancelled) {
            mod.ensureChatPreviewSidepaneRendererRegistered();
          }
        })
        .catch(() => {
          // Leave fallback intact if lazy chunk fails to load.
        });
    }

    return () => {
      cancelled = true;
    };
  }, [renderer, tab.surfaceKind]);

  const handleReturnInline = () => {
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId: tab.surfaceId,
        mode: 'inline',
        surfaceKind: tab.surfaceKind,
        title: tab.title,
      },
      { scope, conversationId: tab.conversationId },
    );
  };

  const isLazyLoadableKind = tab.surfaceKind === 'a2ui_surface' || tab.surfaceKind === 'mcp_app' || tab.surfaceKind === 'chat_preview';

  return (
    <section
      data-ui-surface-sidepane={tab.surfaceId}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-base"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-4 py-2.5">
        <h2 className="min-w-0 truncate text-sm font-semibold text-fg" title={tab.title}>
          {tab.title}
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            className="size-8 px-0"
            onClick={handleReturnInline}
            title={zh ? '收回到对话流' : 'Return inline'}
            aria-label={zh ? '收回到对话流' : 'Return inline'}
          >
            <ArrowDownLeft className="size-4" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            className="size-8 px-0"
            onClick={onClose}
            title={zh ? '关闭面板' : 'Close panel'}
            aria-label={zh ? '关闭面板' : 'Close panel'}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {renderer ? (
          renderer({
            tab,
            zh,
            onReturnInline: handleReturnInline,
            onClose,
          })
        ) : isLazyLoadableKind ? (
          <div
            aria-busy="true"
            className="flex flex-col gap-3 rounded-xl border border-edge bg-surface-panel p-4"
          >
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-12 w-2/3" />
          </div>
        ) : (
          <div className="rounded-xl border border-edge bg-surface-panel p-4 text-sm text-fg-muted">
            {zh ? '该交互面板正在准备中。' : 'This interactive panel is loading.'}
          </div>
        )}
      </div>
    </section>
  );
}
