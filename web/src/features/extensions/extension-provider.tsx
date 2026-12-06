import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import useSWR from 'swr';

import { useGatewayStore } from '@/stores/gateway-store';
import { AGENT_STREAM_EVENT } from '@/features/gateway/agent-run-stream-event-bridge';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import { ExtensionMessageRouter, registerBuiltinMethods } from './extension-message-router';
import { extensionExposesGatewayShellUi } from './extension-ui-guards';
import type { ExtensionApiRow, ExtensionsListResponse } from './types';
import { observeExtensionTheme } from './theme-bridge';

type Ctx = {
  router: ExtensionMessageRouter;
  extensions: ExtensionApiRow[];
  loading: boolean;
  refreshExtensions: () => Promise<unknown>;
};

const ExtensionContext = createContext<Ctx | null>(null);

export function ExtensionProvider({ children }: { children: React.ReactNode }) {
  const routerRef = useRef<ExtensionMessageRouter | null>(null);
  if (!routerRef.current) {
    const newRouter = new ExtensionMessageRouter();
    registerBuiltinMethods(newRouter);
    routerRef.current = newRouter;
  }
  const router = routerRef.current;
  const hasToken = useGatewayStore((s) => Boolean(s.conversationId));
  const { data, isLoading, mutate } = useSWR(
    hasToken ? 'gateway-extensions-list' : null,
    () => fetchJson<ExtensionsListResponse>(apiUrl('/api/extensions')),
    { revalidateOnFocus: false },
  );

  const extensions = data?.extensions ?? [];

  useEffect(() => {
    const refetch = () => {
      void mutate();
    };
    const events = [
      'config-reload',
      'registry-updated',
      'local-app-created',
      'local-app-installed',
      'local-app-updated',
      'local-app-removed',
      'local-app-deleted',
    ];
    for (const ev of events) window.addEventListener(ev, refetch);
    return () => {
      for (const ev of events) window.removeEventListener(ev, refetch);
    };
  }, [mutate]);

  const handleAgentStreamEvent = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string; event?: unknown }>).detail;
      if (!detail?.conversationId) return;
      router.forwardAgentStreamEvent(detail.conversationId, detail.event ?? detail);
    },
    [router],
  );

  const handleAgentStreamEventRef = useRef(handleAgentStreamEvent);
  handleAgentStreamEventRef.current = handleAgentStreamEvent;

  useEffect(() => {
    const onAgentStreamEvent = (event: Event) => {
      handleAgentStreamEventRef.current(event);
    };
    window.addEventListener(AGENT_STREAM_EVENT, onAgentStreamEvent);
    return () => {
      window.removeEventListener(AGENT_STREAM_EVENT, onAgentStreamEvent);
    };
  }, []);

  useEffect(() => {
    const onLocalAppRecordsDelta = (event: Event) => {
      const detail = (event as CustomEvent<{
        extensionId?: unknown;
        collection?: unknown;
        records?: unknown;
      }>).detail;
      if (
        typeof detail?.extensionId !== 'string'
        || typeof detail?.collection !== 'string'
        || !Array.isArray(detail?.records)
        || detail.records.length === 0
      ) {
        return;
      }
      router.forwardRecordsDelta(detail.extensionId, detail.collection, detail.records);
    };
    window.addEventListener('local-app-records-delta', onLocalAppRecordsDelta);
    return () => {
      window.removeEventListener('local-app-records-delta', onLocalAppRecordsDelta);
    };
  }, [router]);

  useEffect(() => observeExtensionTheme((theme) => {
    router.broadcastEvent('theme.changed', theme);
  }), [router]);

  const routerForCleanupRef = useRef(router);
  routerForCleanupRef.current = router;
  useEffect(
    () => () => {
      routerForCleanupRef.current.dispose();
      // React StrictMode (dev) invokes this cleanup, then remounts. `useRef` survives,
      // so we must clear the ref or the next render would reuse a disposed router
      // (no `window` message listener — extension requests time out).
      routerRef.current = null;
    },
    [],
  );

  const refreshExtensions = useCallback(() => mutate(), [mutate]);

  const value = useMemo(
    () => ({ router, extensions, loading: isLoading, refreshExtensions }),
    [router, extensions, isLoading, refreshExtensions],
  );

  return <ExtensionContext.Provider value={value}>{children}</ExtensionContext.Provider>;
}

export function useRefreshExtensions(): () => Promise<unknown> {
  const ctx = useContext(ExtensionContext);
  if (!ctx) {
    throw new Error('useRefreshExtensions must be used within ExtensionProvider');
  }
  return ctx.refreshExtensions;
}

export function useExtensionRouter(): ExtensionMessageRouter {
  const ctx = useContext(ExtensionContext);
  if (!ctx) {
    throw new Error('useExtensionRouter must be used within ExtensionProvider');
  }
  return ctx.router;
}

export function useExtensions(): ExtensionApiRow[] {
  const ctx = useContext(ExtensionContext);
  if (!ctx) {
    throw new Error('useExtensions must be used within ExtensionProvider');
  }
  return ctx.extensions;
}

export function useUiExtensions(): ExtensionApiRow[] {
  const list = useExtensions();
  return useMemo(() => list.filter(extensionExposesGatewayShellUi), [list]);
}

export function useExtensionsLoading(): boolean {
  const ctx = useContext(ExtensionContext);
  if (!ctx) {
    throw new Error('useExtensionsLoading must be used within ExtensionProvider');
  }
  return ctx.loading;
}
