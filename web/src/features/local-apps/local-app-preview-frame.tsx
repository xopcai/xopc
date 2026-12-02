import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LocalAppPreviewSessionSchema, type LocalAppPreviewSession, type LocalAppPreviewMode, type LocalAppResourceScopes } from '@xopcai/gateway-contract';

import { Skeleton } from '@/components/ui/skeleton';
import { ExtensionMessageRouter, registerBuiltinMethods } from '@/features/extensions/extension-message-router';
import { buildThemeInfo, observeExtensionTheme } from '@/features/extensions/theme-bridge';
import { useThemeStore } from '@/stores/theme-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useGatewayStore } from '@/stores/gateway-store';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { attachLocalAppPreviewChannel } from './preview-channel';

export interface LocalAppPickedElement {
  selector: string;
  tag: string;
  testId?: string;
  textPreview: string;
  rect: { top: number; left: number; width: number; height: number };
}

export function LocalAppPreviewFrame({ appId, sourceHash, mode, resourceScopes, scenarioId, runKey, title, hidden = false, viewport = 'desktop', simulateOffline = false, annotateMode = false, onElementPicked, onMessage }: {
  appId: string; sourceHash: string; mode: LocalAppPreviewMode; resourceScopes?: LocalAppResourceScopes;
  scenarioId?: string; runKey: number; title: string; hidden?: boolean; viewport?: 'desktop' | 'mobile'; simulateOffline?: boolean;
  annotateMode?: boolean; onElementPicked?: (element: LocalAppPickedElement) => void;
  onMessage: (message: unknown) => void;
}) {
  const gatewayUrl = useGatewayStore(state => state.baseUrl);
  const namespace = useGatewayStore(state => state.conversationId);
  const [bound, setSession] = useState<(LocalAppPreviewSession & { hostBaseUrl: string; hostNamespace: string | undefined;
    hostRunKey: number; hostScopes?: LocalAppResourceScopes; hostScenario?: string }) | null>(null);
  const session = bound?.hostBaseUrl === gatewayUrl && bound?.hostNamespace === namespace
    && bound.appId === appId && bound.sourceHash === sourceHash && bound.mode === mode && bound.hostRunKey === runKey
    && bound.hostScopes === resourceScopes && bound.hostScenario === scenarioId ? bound : null;
  const [error, setError] = useState('');
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const callback = useRef(onMessage); callback.current = onMessage;
  const elementPickedRef = useRef(onElementPicked); elementPickedRef.current = onElementPicked;
  const annotateModeRef = useRef(annotateMode); annotateModeRef.current = annotateMode;
  const channelPostRef = useRef<((message: unknown) => void) | null>(null);
  const routerRef = useRef<ExtensionMessageRouter | null>(null);
  const language = useLocaleStore(state => state.language);
  const fail = (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    setError(message);
    callback.current({ source: 'xopc-local-app-preview', version: 1, type: 'error', detail: { kind: 'runner_error', message: message.slice(0, 500) } });
  };
  const failure = useRef(fail); failure.current = fail;

  useEffect(() => {
    let active = true;
    let created: LocalAppPreviewSession | undefined;
    const controller = new AbortController();
    const remove = (id: string) => useGatewayStore.getState().baseUrl === gatewayUrl
      ? fetchJson(apiUrl(`/api/local-app-previews/sessions/${encodeURIComponent(id)}`), { method: 'DELETE', keepalive: true }).catch(() => {})
      : Promise.resolve();
    const dispose = () => { active = false; controller.abort(); if (created) void remove(created.id); };
    window.addEventListener('pagehide', dispose);
    setSession(null); setError('');
    const create = async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fetchJson<{ session: LocalAppPreviewSession }>(apiUrl(`/api/local-app-previews/${encodeURIComponent(appId)}/sessions`), {
            method: 'POST', signal: controller.signal, body: JSON.stringify({ sourceHash, mode, resourceScopes, scenarioId }),
          });
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          if (!active || attempt >= 2 || !/Too many isolated preview workers|Close another preview/.test(message)) throw cause;
          // Give revoked workers time to exit before asking the host to reclaim an idle slot again.
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', done); resolve(); };
            const timer = setTimeout(done, 1000);
            controller.signal.addEventListener('abort', done, { once: true });
          });
          if (!active) throw cause;
        }
      }
    };
    void create().then(result => {
      created = LocalAppPreviewSessionSchema.parse(result.session);
      if (created.appId !== appId || created.sourceHash !== sourceHash || created.mode !== mode) throw new Error('Preview authorization does not match the requested draft');
      if (!active) { void remove(created.id); return; }
      setSession({ ...created, hostBaseUrl: gatewayUrl, hostNamespace: namespace, hostRunKey: runKey, hostScopes: resourceScopes, hostScenario: scenarioId });
    }).catch(cause => { if (active) failure.current(cause); });
    return () => { window.removeEventListener('pagehide', dispose); dispose(); };
  }, [appId, sourceHash, mode, resourceScopes, scenarioId, runKey, gatewayUrl, namespace]);

  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (!session || !iframe) return;
    const router = new ExtensionMessageRouter(); registerBuiltinMethods(router); routerRef.current = router;
    router.registerIframe(session.extensionId, iframe, session.permissions, session.sourceHash, session.id, true, session.id);
    const detach = attachLocalAppPreviewChannel(iframe, value => {
      if (!value || typeof value !== 'object') return;
      if ('runId' in value && value.runId !== session.id) return;
      if ('type' in value && value.type === 'element_picked' && 'detail' in value && value.detail && typeof value.detail === 'object') {
        elementPickedRef.current?.(value.detail as LocalAppPickedElement);
        return;
      }
      callback.current({ ...value, sourceHash: session.sourceHash });
    }, { runId: session.id,
      beforeRun: async () => {
        router.sendInit(session.extensionId, buildThemeInfo(useThemeStore.getState().resolved), useLocaleStore.getState().language);
        await router.whenIdle(session.extensionId);
      },
      onError: cause => failure.current(cause),
      onPortReady: post => {
        channelPostRef.current = post;
        if (annotateModeRef.current) post({ type: 'inspect_mode', enabled: true });
      },
    });
    return () => { detach(); channelPostRef.current = null; router.dispose(); routerRef.current = null; };
  }, [session]);

  useEffect(() => {
    channelPostRef.current?.({ type: 'inspect_mode', enabled: annotateMode });
  }, [annotateMode, session]);

  const buildEnv = () => ({
    platform: viewport === 'mobile' ? ('ios' as const) : ('web' as const),
    surface: viewport === 'mobile' ? ('tab' as const) : ('preview' as const),
    safeArea: viewport === 'mobile' ? { top: 12, bottom: 16 } : { top: 0, bottom: 0 },
    tabBarInset: viewport === 'mobile' ? 76 : 0,
    connectivity: simulateOffline ? ('offline' as const) : ('online' as const),
  });

  useEffect(() => {
    if (!session) return;
    return observeExtensionTheme((theme) => {
      routerRef.current?.sendEvent(session.extensionId, 'theme.changed', theme);
    });
  }, [session]);

  useEffect(() => {
    if (!session) return;
    routerRef.current?.sendEvent(session.extensionId, 'environment.changed', buildEnv());
    routerRef.current?.sendEvent(session.extensionId, 'connectivity.changed', {
      state: simulateOffline ? 'offline' : 'online',
      pendingMutations: 0,
    });
  }, [session, viewport, simulateOffline]);

  const src = session ? `${apiUrl(session.previewUrl)}${session.previewUrl.includes('?') ? '&' : '?'}xopcHostRun=1&xopcPreviewMode=${session.mode}${viewport === 'mobile' ? '&xopcMobileCheck=1' : ''}${scenarioId ? `&xopcAcceptance=1&xopcScenario=${encodeURIComponent(scenarioId)}` : ''}` : '';
  if (error && !hidden) return <p role="alert" className="p-4 text-sm text-danger">{error}</p>;
  if (!session) return hidden ? null : <Skeleton className="min-h-0 w-full flex-1" />;
  const iframe = (
    <iframe ref={iframeRef} key={session.id} title={title} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer"
      aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined} lang={language}
      className={hidden
        ? 'pointer-events-none fixed left-[-200vw] top-0 h-[720px] w-[1024px] opacity-0'
        : viewport === 'mobile'
          ? 'h-[760px] w-[390px] max-w-full rounded-[32px] border border-edge bg-white shadow-surface'
          : 'min-h-0 w-full flex-1 bg-white'}
      onError={() => failure.current(new Error('Preview document failed to load'))}
      onLoad={() => routerRef.current?.sendInit(session.extensionId, buildThemeInfo(useThemeStore.getState().resolved), language, buildEnv())} />
  );
  if (!hidden && viewport === 'mobile') {
    return (
      <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-surface-inset p-4">
        <div className="relative flex flex-col items-center">
          {iframe}
          <div aria-hidden className="pointer-events-none absolute bottom-4 left-1/2 flex h-11 w-[340px] max-w-[calc(100%-32px)] -translate-x-1/2 items-center justify-around rounded-full border border-edge bg-surface-panel/95 px-3 text-[10px] font-medium text-fg-muted shadow-surface">
            <span>Ada</span>
            <span>{language === 'zh' ? '对话' : 'Chat'}</span>
            <span>{language === 'zh' ? '工作台' : 'Work'}</span>
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-accent-fg">{language === 'zh' ? '当前应用' : 'App'}</span>
          </div>
        </div>
      </div>
    );
  }
  return iframe;
}
