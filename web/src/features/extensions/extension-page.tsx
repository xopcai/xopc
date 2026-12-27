import { ResourceUnavailable } from '@/components/ui/resource-unavailable';
/**
 * ExtensionPage — renders a full-page extension UI via ExtensionIframeHost.
 *
 * Mounted at /extensions/:extensionId (or /extensions/:extensionId/:pageId for multi-page extensions).
 */

import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, Share2, Sparkles, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { listLocalApps } from '@/features/local-apps/api';
import { SpaceShareRemixPanel } from '@/features/local-apps/space-share-remix-panel';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import { ExtensionIframeHost } from './extension-iframe-host';
import { useExtensions, useExtensionsLoading, useRefreshExtensions } from './extension-provider';
import { extensionShellUiReachable } from './extension-ui-guards';

export function ExtensionPage() {
  const { extensionId, pageId } = useParams<{ extensionId: string; pageId?: string }>();
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const extensions = useExtensions();
  const extensionsLoading = useExtensionsLoading();
  const refreshExtensions = useRefreshExtensions();
  const retriedIdRef = useRef<string | null>(null);
  const [revalidating, setRevalidating] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);

  useEffect(() => {
    setShareOpen(false);
  }, [extensionId]);

  const isLocalApp = Boolean(extensionId?.startsWith('local-'));
  const { data: localApps } = useSWR(isLocalApp ? 'local-apps-list' : null, listLocalApps);
  const matchingLocalApp = isLocalApp
    ? localApps?.find((item) => item.extensionId === extensionId)
    : undefined;

  const extension = extensionId
    ? extensions.find((ext) => ext.id === extensionId && extensionShellUiReachable(ext))
    : undefined;

  useEffect(() => {
    if (!extensionId || extension || extensionsLoading) return;
    if (retriedIdRef.current === extensionId) return;
    retriedIdRef.current = extensionId;
    let active = true;
    setRevalidating(true);
    void refreshExtensions().finally(() => {
      if (active) setRevalidating(false);
    });
    return () => { active = false; };
  }, [extensionId, extension, extensionsLoading, refreshExtensions]);
  const pages = extension?.ui?.contributions?.pages;
  const page =
    extensionId && pages?.length
      ? pageId
        ? pages.find((p) => p.id === pageId || p.id === `${extensionId}.${pageId}`)
        : pages[0]
      : undefined;

  useLayoutEffect(() => {
    if (!extensionId || !extension || !page) {
      clearPageHeader();
      return () => clearPageHeader();
    }
    const headline = page.title?.trim() || extension.name || extensionId;
    setPageHeader({
      startExtra: null,
      main: (
        <h1
          className="min-w-0 truncate text-base font-semibold tracking-tight text-fg"
          title={headline}
        >
          {headline}
        </h1>
      ),
      end: matchingLocalApp ? (
        <div className="flex items-center gap-1.5">
          {typeof window !== 'undefined' && window.electronAPI?.spacePopout?.open ? (
            <Button
              variant="ghost"
              className="h-9 px-2.5 text-xs"
              onClick={() => {
                void window.electronAPI?.spacePopout?.open({
                  extensionId,
                  title: headline,
                  alwaysOnTop: false,
                });
              }}
            >
              <ExternalLink className="size-3.5 text-fg-muted" />
              {zh ? '独立窗口' : 'Pop out'}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            className="h-9 px-2.5 text-xs"
            onClick={() => setShareOpen(true)}
          >
            <Share2 className="size-3.5 text-fg-muted" />
            {zh ? '分享' : 'Share'}
          </Button>
          <Button asChild variant="ghost" className="h-9 px-3 text-xs">
            <Link to={`/apps/${encodeURIComponent(matchingLocalApp.id)}`}>
              <Sparkles className="size-3.5 text-accent" />
              {zh ? '在应用中微调' : 'Edit in Apps'}
            </Link>
          </Button>
        </div>
      ) : null,
    });
    return () => clearPageHeader();
  }, [clearPageHeader, extension, extensionId, matchingLocalApp, page, setPageHeader, zh]);

  const unavailableBackTo = isLocalApp ? '/apps' : '/capabilities/extensions';

  if (!extensionId) {
    return <ResourceUnavailable kind="plugin" backTo={unavailableBackTo} />;
  }

  if (!extension) {
    if (extensionsLoading || revalidating) {
      return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="min-h-0 flex-1 rounded-xl" />
        </div>
      );
    }
    return (
      <ResourceUnavailable kind={extensions.some(ext => ext.id === extensionId) ? "plugin-page" : "plugin"} backTo={unavailableBackTo} />
    );
  }

  if (!pages?.length) {
    return (
      <ResourceUnavailable kind="plugin-page" backTo={unavailableBackTo} />
    );
  }

  if (!page) {
    return (
      <ResourceUnavailable kind="plugin" backTo="/capabilities/extensions" />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ExtensionIframeHost
        extensionId={extensionId}
        extensionName={extension.name}
        entrypoint={page.entrypoint}
        permissions={extension.ui?.permissions}
        title={page.title}
        className="min-h-0 flex-1"
        fillHeight
        fixedHeight={undefined}
        maxHeight={99999}
      />
      {matchingLocalApp ? (
        <Dialog.Root open={shareOpen} onOpenChange={setShareOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]" />
            <Dialog.Content
              className="fixed left-1/2 top-1/2 z-50 flex h-[min(680px,86dvh)] w-[min(640px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-base shadow-xl focus:outline-none"
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-5 py-3.5">
                <div className="min-w-0">
                  <Dialog.Title className="truncate text-sm font-semibold text-fg">
                    {zh ? `分享「${matchingLocalApp.name}」` : `Share "${matchingLocalApp.name}"`}
                  </Dialog.Title>
                  <Dialog.Description className="truncate text-xs text-fg-muted">
                    {zh
                      ? '发布到独立隔离域名 *.xopc.space，或导出离线蓝图'
                      : 'Publish to an isolated *.xopc.space subdomain or export an offline blueprint'}
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label={zh ? '关闭' : 'Close'}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                  >
                    <X className="size-4" />
                  </button>
                </Dialog.Close>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <SpaceShareRemixPanel appId={matchingLocalApp.id} zh={zh} bare />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}
