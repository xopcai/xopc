import { ResourceUnavailable } from '@/components/ui/resource-unavailable';
/**
 * ExtensionPage — renders a full-page extension UI via ExtensionIframeHost.
 *
 * Mounted at /extensions/:extensionId (or /extensions/:extensionId/:pageId for multi-page extensions).
 */

import { ExternalLink, Sparkles } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { listLocalApps } from '@/features/local-apps/api';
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
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);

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
          <Button asChild variant="ghost" className="h-9 px-3 text-xs">
            <Link to={`/apps/${encodeURIComponent(matchingLocalApp.id)}`}>
              <Sparkles className="size-3.5 text-accent" />
              {zh ? '在应用工坊微调' : 'Edit in App Studio'}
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
    </div>
  );
}
