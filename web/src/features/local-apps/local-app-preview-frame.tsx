import { LocalAppPreviewSessionSchema, type LocalAppPreviewMode, type LocalAppPreviewSession } from '@xopcai/gateway-contract';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { ExtensionMessageRouter, registerBuiltinMethods } from '@/features/extensions/extension-message-router';
import { buildThemeInfo, observeExtensionTheme } from '@/features/extensions/theme-bridge';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useThemeStore } from '@/stores/theme-store';

import { attachLocalAppPreviewChannel } from './preview-channel';

const WEB_PREVIEW_ENV = {
  platform: 'web' as const,
  surface: 'preview' as const,
  safeArea: { top: 0, bottom: 0 },
  tabBarInset: 0,
  connectivity: 'online' as const,
};

export function LocalAppPreviewFrame({ appId, sourceHash, mode, runKey, title, onMessage }: {
  appId: string;
  sourceHash: string;
  mode: LocalAppPreviewMode;
  runKey: number;
  title: string;
  onMessage: (message: unknown) => void;
}) {
  const gatewayUrl = useGatewayStore((state) => state.baseUrl);
  const namespace = useGatewayStore((state) => state.conversationId);
  const [bound, setSession] = useState<(LocalAppPreviewSession & {
    hostBaseUrl: string;
    hostNamespace: string | undefined;
    hostRunKey: number;
  }) | null>(null);
  const session = bound?.hostBaseUrl === gatewayUrl
    && bound?.hostNamespace === namespace
    && bound.appId === appId
    && bound.sourceHash === sourceHash
    && bound.mode === mode
    && bound.hostRunKey === runKey
    ? bound
    : null;
  const [error, setError] = useState('');
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const callback = useRef(onMessage);
  callback.current = onMessage;
  const routerRef = useRef<ExtensionMessageRouter | null>(null);
  const language = useLocaleStore((state) => state.language);

  const fail = (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    setError(message);
    callback.current({
      source: 'xopc-local-app-preview',
      version: 1,
      type: 'error',
      detail: { kind: 'runner_error', message: message.slice(0, 500) },
    });
  };
  const failure = useRef(fail);
  failure.current = fail;

  useEffect(() => {
    let active = true;
    let created: LocalAppPreviewSession | undefined;
    const controller = new AbortController();
    const remove = (id: string) => (useGatewayStore.getState().baseUrl === gatewayUrl
      ? fetchJson(apiUrl(`/api/local-app-previews/sessions/${encodeURIComponent(id)}`), {
        method: 'DELETE',
        keepalive: true,
      }).catch(() => {})
      : Promise.resolve());
    const dispose = () => {
      active = false;
      controller.abort();
      if (created) void remove(created.id);
    };
    window.addEventListener('pagehide', dispose);
    setSession(null);
    setError('');
    const create = async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fetchJson<{ session: LocalAppPreviewSession }>(
            apiUrl(`/api/local-app-previews/${encodeURIComponent(appId)}/sessions`),
            {
              method: 'POST',
              signal: controller.signal,
              body: JSON.stringify({ sourceHash, mode }),
            },
          );
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          if (!active || attempt >= 2 || !/Too many isolated preview workers|Close another preview/.test(message)) {
            throw cause;
          }
          // Give revoked workers time to exit before asking the host to reclaim an idle slot again.
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              controller.signal.removeEventListener('abort', done);
              resolve();
            };
            const timer = setTimeout(done, 1000);
            controller.signal.addEventListener('abort', done, { once: true });
          });
          if (!active) throw cause;
        }
      }
    };
    void create().then((result) => {
      created = LocalAppPreviewSessionSchema.parse(result.session);
      if (created.appId !== appId || created.sourceHash !== sourceHash || created.mode !== mode) {
        throw new Error('Preview authorization does not match the requested draft');
      }
      if (!active) {
        void remove(created.id);
        return;
      }
      setSession({ ...created, hostBaseUrl: gatewayUrl, hostNamespace: namespace, hostRunKey: runKey });
    }).catch((cause) => {
      if (active) failure.current(cause);
    });
    return () => {
      window.removeEventListener('pagehide', dispose);
      dispose();
    };
  }, [appId, sourceHash, mode, runKey, gatewayUrl, namespace]);

  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (!session || !iframe) return;
    const router = new ExtensionMessageRouter();
    registerBuiltinMethods(router);
    routerRef.current = router;
    router.registerIframe(session.extensionId, iframe, session.permissions, session.sourceHash, session.id, true, session.id);
    const detach = attachLocalAppPreviewChannel(iframe, (value) => {
      if (!value || typeof value !== 'object') return;
      if ('runId' in value && value.runId !== session.id) return;
      callback.current({ ...value, sourceHash: session.sourceHash });
    }, {
      runId: session.id,
      beforeRun: async () => {
        router.sendInit(session.extensionId, buildThemeInfo(useThemeStore.getState().resolved), useLocaleStore.getState().language, WEB_PREVIEW_ENV);
        await router.whenIdle(session.extensionId);
      },
      onError: (cause) => failure.current(cause),
    });
    return () => {
      detach();
      router.dispose();
      routerRef.current = null;
    };
  }, [session]);

  useEffect(() => {
    if (!session) return;
    return observeExtensionTheme((theme) => {
      routerRef.current?.sendEvent(session.extensionId, 'theme.changed', theme);
    });
  }, [session]);

  const src = session
    ? `${apiUrl(session.previewUrl)}${session.previewUrl.includes('?') ? '&' : '?'}xopcHostRun=1&xopcPreviewMode=${session.mode}`
    : '';
  if (error) return <p role="alert" className="p-4 text-sm text-danger">{error}</p>;
  if (!session) return <Skeleton className="min-h-0 w-full flex-1" />;

  return (
    <iframe
      ref={iframeRef}
      key={session.id}
      title={title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      lang={language}
      className="min-h-0 w-full flex-1 bg-white"
      onError={() => failure.current(new Error('Preview document failed to load'))}
      onLoad={() => routerRef.current?.sendInit(session.extensionId, buildThemeInfo(useThemeStore.getState().resolved), language, WEB_PREVIEW_ENV)}
    />
  );
}
