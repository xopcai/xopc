import {
  HostEffectSpecSchema,
  MCP_APPS_PROTOCOL_V1,
  UI_SURFACE_ACTION_ROUTE_PREFIX,
  UiSurfaceStatusSchema,
  mcpAppContextPath,
  mcpAppResourcePath,
  mcpAppToolCallPath,
  type HostEffectSpec,
  type McpAppPresentation,
} from '@xopcai/gateway-contract';
import { ArrowDownLeft, PanelRightOpen } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { dispatchHostEffect } from '@/features/chat/ui-surface/host-effects';
import {
  registerUiSurfaceSidepaneRenderer,
  useUiSurfaceStore,
} from '@/features/chat/ui-surface/ui-surface-store';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { UiSurfaceTab } from '@/stores/right-workspace-store';
import { useThemeStore } from '@/stores/theme-store';

import {
  attachMcpAppBridge,
  clampMcpAppHeight,
  readHostThemeTokens,
  type McpAppBridgeHandle,
  type McpAppContextSyncOutcome,
  type McpAppToolCallOutcome,
  type McpAppToolCallResultPayload,
} from './mcp-app-bridge';
import { SandboxedFrameHost } from './sandboxed-frame-host';

export interface InlineMcpAppProps {
  presentation: McpAppPresentation;
  conversationId?: string;
  language: 'en' | 'zh';
  mode?: 'inline' | 'sidepane';
}

interface RegisteredMcpAppPresentation {
  presentation: McpAppPresentation;
  conversationId?: string;
}

interface HydratedMcpAppMeta {
  toolInput?: Record<string, unknown>;
  toolResult?: Record<string, unknown>;
  widgetState?: Record<string, unknown>;
}

const MAX_REGISTRY_ENTRIES = 100;
const presentationRegistry = new Map<string, RegisteredMcpAppPresentation>();

const HydratedUiSurfaceSchema = z.object({
  ok: z.literal(true),
  surface: z.object({
    surfaceId: z.string(),
    status: UiSurfaceStatusSchema,
    title: z.string().optional(),
    catalogOrServer: z.string().optional(),
    spec: z.unknown().optional(),
    uiMeta: z.record(z.string(), z.unknown()).nullable().optional(),
    fallbackMarkdown: z.string().optional(),
  }),
});

const ContextSyncResponseSchema = z.object({
  ok: z.boolean().optional(),
  effect: HostEffectSpecSchema.optional(),
  effects: z.array(HostEffectSpecSchema).optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimMap<K, V>(map: Map<K, V>): void {
  while (map.size > MAX_REGISTRY_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function registerMcpAppPresentation(
  presentation: McpAppPresentation,
  conversationId?: string,
): void {
  presentationRegistry.delete(presentation.surfaceId);
  presentationRegistry.set(presentation.surfaceId, { presentation, conversationId });
  trimMap(presentationRegistry);
}

export function getRegisteredMcpAppPresentation(
  surfaceId: string,
): RegisteredMcpAppPresentation | undefined {
  return presentationRegistry.get(surfaceId);
}

/** Test-only helper to clear cached MCP App presentations between test runs. */
export function __resetMcpAppRegistryForTests(): void {
  presentationRegistry.clear();
}

function extractHydratedMeta(uiMeta: Record<string, unknown> | null | undefined): HydratedMcpAppMeta {
  if (!uiMeta) return {};

  const toolInput = isRecord(uiMeta.toolInput)
    ? uiMeta.toolInput
    : isRecord(uiMeta.initialToolInput)
      ? uiMeta.initialToolInput
      : undefined;

  const widgetState = isRecord(uiMeta.widgetState) ? uiMeta.widgetState : undefined;

  let toolResult: Record<string, unknown> | undefined;
  if (isRecord(uiMeta.toolResult)) {
    toolResult = uiMeta.toolResult;
  } else if (uiMeta.structuredContent !== undefined || widgetState !== undefined) {
    toolResult = {
      ...(uiMeta.structuredContent !== undefined
        ? { structuredContent: uiMeta.structuredContent }
        : {}),
      ...(widgetState !== undefined ? { _meta: { widgetState } } : {}),
    };
  }

  return {
    ...(toolInput ? { toolInput } : {}),
    ...(toolResult ? { toolResult } : {}),
    ...(widgetState ? { widgetState } : {}),
  };
}

function parseErrorPayload(raw: unknown): {
  error?: string;
  code?: string;
  requestId?: string;
  effect?: HostEffectSpec;
} {
  if (!isRecord(raw)) return {};
  const parsedEffect = raw.effect ? HostEffectSpecSchema.safeParse(raw.effect) : null;
  return {
    error: typeof raw.error === 'string' ? raw.error : undefined,
    code: typeof raw.code === 'string' ? raw.code : undefined,
    requestId: typeof raw.requestId === 'string' ? raw.requestId : undefined,
    effect: parsedEffect?.success ? parsedEffect.data : undefined,
  };
}

export function InlineMcpApp(props: InlineMcpAppProps) {
  return <InlineMcpAppInner key={`${props.presentation.surfaceId}:${props.mode ?? 'inline'}`} {...props} />;
}

function InlineMcpAppInner({
  presentation,
  conversationId,
  language,
  mode = 'inline',
}: InlineMcpAppProps) {
  const surfaceId = presentation.surfaceId;
  const sourceBadge = `MCP · ${presentation.serverName}`;

  const activeDisplayMode = useUiSurfaceStore((s) => s.displayModes[surfaceId] ?? 'inline');
  const streamUpdates = useUiSurfaceStore((s) => s.streamUpdates[surfaceId]);
  const resolvedTheme = useThemeStore((s) => s.resolved);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<McpAppBridgeHandle | null>(null);
  const initializedRef = useRef(false);
  const hydratedMetaRef = useRef<HydratedMcpAppMeta>({});
  const appliedStreamCountRef = useRef(0);
  const languageRef = useRef(language);
  const prevContextRef = useRef<{ theme: 'light' | 'dark'; locale: string; displayMode: string } | null>(
    null,
  );

  useLayoutEffect(() => {
    languageRef.current = language;
  }, [language]);

  const [leaseActive, setLeaseActive] = useState(mode !== 'inline');
  const [reloadKey, setReloadKey] = useState(0);
  const [html, setHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [booting, setBooting] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [frameHeight, setFrameHeight] = useState(() => clampMcpAppHeight(presentation.preferredHeight));

  const isInlinePlaceholder =
    mode === 'inline' && (activeDisplayMode === 'sidepane' || activeDisplayMode === 'modal');
  const effectiveDisplayMode = mode === 'sidepane' ? 'sidepane' : activeDisplayMode;

  useEffect(() => {
    registerMcpAppPresentation(presentation, conversationId);
  }, [presentation, conversationId]);

  const handleOpenSidepane = useCallback(() => {
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId,
        mode: 'sidepane',
        title: presentation.title,
        surfaceKind: 'mcp_app',
      },
      {
        conversationId,
        defaultSurfaceKind: 'mcp_app',
        defaultTitle: presentation.title,
      },
    );
  }, [conversationId, presentation.title, surfaceId]);

  const handleReturnInline = useCallback(() => {
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId,
        mode: 'inline',
        title: presentation.title,
        surfaceKind: 'mcp_app',
      },
      {
        conversationId,
        defaultSurfaceKind: 'mcp_app',
        defaultTitle: presentation.title,
      },
    );
  }, [conversationId, presentation.title, surfaceId]);

  const handleReload = useCallback(() => {
    initializedRef.current = false;
    setHtml(null);
    setFetchError(null);
    setLoading(true);
    setBooting(true);
    setReloadKey((current) => current + 1);
  }, []);

  const handleLeaseActiveChange = useCallback((active: boolean) => {
    setLeaseActive(active);
  }, []);

  // Fetch authenticated MCP App HTML resource and persisted uiMeta when active.
  useEffect(() => {
    if (isInlinePlaceholder || !leaseActive) return;

    const controller = new AbortController();
    const resourceUrl = apiUrl(mcpAppResourcePath(surfaceId));
    const surfaceUrl = apiUrl(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}`);

    void (async () => {
      try {
        const metaPromise = fetchJson<unknown>(surfaceUrl, { signal: controller.signal })
          .then((raw) => {
            if (controller.signal.aborted) return;
            const parsed = HydratedUiSurfaceSchema.safeParse(raw);
            if (!parsed.success) return;
            const meta = extractHydratedMeta(parsed.data.surface.uiMeta);
            hydratedMetaRef.current = meta;
            if (initializedRef.current && bridgeRef.current) {
              if (meta.toolInput) {
                bridgeRef.current.sendToolInput(meta.toolInput);
              }
              if (meta.toolResult) {
                bridgeRef.current.sendToolResult(meta.toolResult);
              }
            }
          })
          .catch(() => {
            // Persisted surface hydration is best-effort; HTML still renders cleanly.
          });

        const res = await apiFetch(resourceUrl, {
          method: 'GET',
          headers: { Accept: 'text/html' },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          const parsedErr = parseErrorPayload(errJson);
          const fallbackMsg =
            languageRef.current === 'zh' ? '无法加载 MCP 应用界面。' : 'Failed to load MCP App resource.';
          setFetchError(parsedErr.error || res.statusText || fallbackMsg);
          setHtml(null);
          setLoading(false);
          setBooting(false);
          return;
        }

        const nextHtml = await res.text();
        if (controller.signal.aborted) return;

        if (!nextHtml.trim()) {
          setFetchError(
            languageRef.current === 'zh' ? 'MCP 应用返回的 HTML 内容为空。' : 'MCP App returned empty HTML.',
          );
          setHtml(null);
          setLoading(false);
          setBooting(false);
          return;
        }

        await metaPromise;
        if (controller.signal.aborted) return;

        setHtml(nextHtml);
        setFetchError(null);
        setLoading(false);
        setBooting(true);
      } catch (err) {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : languageRef.current === 'zh'
              ? '加载 MCP 应用资源失败。'
              : 'Unable to fetch MCP App resource.';
        setFetchError(message);
        setHtml(null);
        setLoading(false);
        setBooting(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [isInlinePlaceholder, leaseActive, reloadKey, surfaceId]);

  const initialContextRef = useRef({
    theme: resolvedTheme,
    locale: language,
    displayMode: effectiveDisplayMode,
  });

  useLayoutEffect(() => {
    initialContextRef.current = {
      theme: resolvedTheme,
      locale: language,
      displayMode: effectiveDisplayMode,
    };
  }, [effectiveDisplayMode, language, resolvedTheme]);

  // Attach JSON-RPC 2.0 MCP Apps bridge once iframe is mounted with HTML.
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (isInlinePlaceholder || !leaseActive || !iframe || !html) return;

    const initialCtx = initialContextRef.current;
    initializedRef.current = false;
    prevContextRef.current = {
      theme: initialCtx.theme,
      locale: initialCtx.locale,
      displayMode: initialCtx.displayMode,
    };

    const bridge = attachMcpAppBridge({
      iframe,
      surfaceId,
      title: presentation.title,
      conversationId,
      hostContext: {
        theme: initialCtx.theme,
        locale: initialCtx.locale,
        displayMode: initialCtx.displayMode,
        availableDisplayModes: ['inline', 'sidepane', 'modal'],
        styles: { variables: readHostThemeTokens(initialCtx.theme) },
      },
      initialToolInput: hydratedMetaRef.current.toolInput,
      initialToolResult: hydratedMetaRef.current.toolResult,
      onInitialize: () => {
        initializedRef.current = true;
      },
      onReady: () => {
        initializedRef.current = true;
        setBooting(false);
      },
      onResize: (nextHeight) => {
        setFrameHeight(clampMcpAppHeight(nextHeight));
      },
      onCallTool: async (name, args): Promise<McpAppToolCallOutcome> => {
        const res = await apiFetch(apiUrl(mcpAppToolCallPath(surfaceId)), {
          method: 'POST',
          body: JSON.stringify({ name, arguments: args }),
        });
        const raw = await res.json().catch(() => null);
        if (res.ok && isRecord(raw) && raw.ok === true) {
          const result = isRecord(raw.result)
            ? (raw.result as McpAppToolCallResultPayload)
            : { content: [] };
          return { ok: true, result };
        }
        const parsedErr = parseErrorPayload(raw);
        return {
          ok: false,
          status: res.status,
          code: parsedErr.code,
          error: parsedErr.error || res.statusText || 'Tool call failed',
          requestId: parsedErr.requestId,
          effect: parsedErr.effect,
        };
      },
      onUpdateModelContext: async (
        summaryText,
        widgetState,
      ): Promise<McpAppContextSyncOutcome | void> => {
        const raw = await fetchJson<unknown>(apiUrl(mcpAppContextPath(surfaceId)), {
          method: 'POST',
          body: JSON.stringify({
            kind: 'update_model_context',
            summaryText,
            ...(widgetState !== undefined ? { widgetState } : {}),
          }),
        });
        const parsed = ContextSyncResponseSchema.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
      },
      onFollowUpMessage: async (text, widgetState): Promise<McpAppContextSyncOutcome | void> => {
        const raw = await fetchJson<unknown>(apiUrl(mcpAppContextPath(surfaceId)), {
          method: 'POST',
          body: JSON.stringify({
            kind: 'follow_up_message',
            text,
            ...(widgetState !== undefined ? { widgetState } : {}),
          }),
        });
        const parsed = ContextSyncResponseSchema.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
      },
    });

    bridgeRef.current = bridge;

    return () => {
      bridge.detach();
      if (bridgeRef.current === bridge) {
        bridgeRef.current = null;
      }
      initializedRef.current = false;
    };
  }, [conversationId, html, isInlinePlaceholder, leaseActive, presentation.title, reloadKey, surfaceId]);

  // Propagate theme, locale, and displayMode updates to the running iframe bridge.
  useEffect(() => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    const prev = prevContextRef.current;
    if (
      prev &&
      prev.theme === resolvedTheme &&
      prev.locale === language &&
      prev.displayMode === effectiveDisplayMode
    ) {
      return;
    }
    prevContextRef.current = {
      theme: resolvedTheme,
      locale: language,
      displayMode: effectiveDisplayMode,
    };
    bridge.sendHostContextChanged({
      theme: resolvedTheme,
      locale: language,
      displayMode: effectiveDisplayMode,
      styles: { variables: readHostThemeTokens(resolvedTheme) },
    });
  }, [effectiveDisplayMode, language, resolvedTheme]);

  // Forward live mcpAppState updates arriving over agent-stream into the iframe.
  useEffect(() => {
    if (!streamUpdates || streamUpdates.length <= appliedStreamCountRef.current) return;
    const incoming = streamUpdates.slice(appliedStreamCountRef.current);
    appliedStreamCountRef.current = streamUpdates.length;

    const bridge = bridgeRef.current;
    if (!bridge) return;
    for (const payload of incoming) {
      if (payload.mcpAppState) {
        bridge.sendToolResult({ structuredContent: payload.mcpAppState });
      }
    }
  }, [streamUpdates]);

  if (isInlinePlaceholder) {
    const isModal = activeDisplayMode === 'modal';
    const handleFocusExpanded = () => {
      if (isModal) {
        dispatchHostEffect(
          {
            kind: 'set_display_mode',
            surfaceId,
            mode: 'modal',
            title: presentation.title,
            surfaceKind: 'mcp_app',
          },
          {
            conversationId,
            defaultSurfaceKind: 'mcp_app',
            defaultTitle: presentation.title,
          },
        );
      } else {
        handleOpenSidepane();
      }
    };
    return (
      <section
        data-mcp-app-surface={surfaceId}
        data-mcp-app-sidepane-placeholder={surfaceId}
        className="mt-3 flex w-full max-w-2xl min-w-0 items-center justify-between gap-3 rounded-xl border border-edge bg-surface-panel px-3.5 py-2.5"
      >
        <div className="flex min-w-0 items-center gap-2">
          <PanelRightOpen className="size-4 shrink-0 text-accent-fg" aria-hidden="true" />
          <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-fg">{presentation.title}</span>
              <span className="inline-flex shrink-0 items-center rounded-full border border-edge bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                {sourceBadge}
              </span>
            </div>
            <span className="text-xs text-fg-muted">
              {isModal
                ? language === 'zh'
                  ? '已在弹窗中打开'
                  : 'Opened in modal dialog'
                : language === 'zh'
                  ? '已在侧边工作区打开'
                  : 'Opened in side workspace'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="secondary" className="min-h-8 px-2.5 py-1 text-xs" onClick={handleFocusExpanded}>
            {language === 'zh' ? '聚焦' : 'Focus'}
          </Button>
          <Button variant="ghost" className="min-h-8 px-2.5 py-1 text-xs" onClick={handleReturnInline}>
            <ArrowDownLeft className="size-3.5" aria-hidden="true" />
            {language === 'zh' ? '收回到对话' : 'Return inline'}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div data-mcp-app-surface={surfaceId} data-mcp-app-mode={mode}>
      <SandboxedFrameHost
        leaseId={`mcp-app:${surfaceId}`}
        surfaceId={surfaceId}
        title={presentation.title}
        sourceBadge={sourceBadge}
        mode={mode}
        language={language}
        html={html}
        loading={loading}
        booting={booting}
        error={fetchError}
        fallbackMarkdown={presentation.fallbackMarkdown}
        height={frameHeight}
        reloadKey={reloadKey}
        iframeRef={iframeRef}
        onReload={handleReload}
        onExpandSidepane={mode === 'inline' ? handleOpenSidepane : undefined}
        onLeaseActiveChange={handleLeaseActiveChange}
      />
    </div>
  );
}

function SidepaneHydrationSkeleton() {
  return (
    <div
      data-mcp-app-sidepane-loading="true"
      aria-busy="true"
      className="flex flex-col gap-3 rounded-xl border border-edge bg-surface-panel p-4"
    >
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-16 w-2/3" />
    </div>
  );
}

function McpAppSidepaneSurface({
  tab,
  language,
}: {
  tab: UiSurfaceTab;
  language: 'en' | 'zh';
}) {
  const registered = getRegisteredMcpAppPresentation(tab.surfaceId);
  const [hydratedPresentation, setHydratedPresentation] = useState<McpAppPresentation | null>(
    () => registered?.presentation ?? null,
  );
  const [loading, setLoading] = useState<boolean>(() => !registered);

  useEffect(() => {
    if (registered) return;

    const controller = new AbortController();
    const url = apiUrl(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/${encodeURIComponent(tab.surfaceId)}`);

    void (async () => {
      try {
        const raw = await fetchJson<unknown>(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = HydratedUiSurfaceSchema.safeParse(raw);
        if (!parsed.success) return;

        const { surface } = parsed.data;
        const spec = isRecord(surface.spec) ? surface.spec : {};
        const resourceUri = typeof spec.resourceUri === 'string' && spec.resourceUri.startsWith('ui://')
          ? spec.resourceUri
          : null;
        if (!resourceUri) return;

        const rebuilt: McpAppPresentation = {
          kind: 'mcp_app',
          surfaceId: surface.surfaceId,
          protocolVersion: MCP_APPS_PROTOCOL_V1,
          serverName: surface.catalogOrServer || (typeof spec.serverName === 'string' ? spec.serverName : 'mcp'),
          toolName: typeof spec.toolName === 'string' && spec.toolName ? spec.toolName : 'view',
          resourceUri,
          title: surface.title || tab.title,
          preferredDisplayMode: 'sidepane',
          preferredHeight:
            typeof spec.preferredHeight === 'number'
              ? clampMcpAppHeight(spec.preferredHeight)
              : 480,
          status: surface.status,
          fallbackMarkdown: surface.fallbackMarkdown || tab.title,
        };
        registerMcpAppPresentation(rebuilt, tab.conversationId);
        setHydratedPresentation(rebuilt);
      } catch {
        // Fall through to unavailable state.
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [registered, tab.conversationId, tab.surfaceId, tab.title]);

  const effectivePresentation = registered?.presentation ?? hydratedPresentation;

  if (!effectivePresentation && loading) {
    return <SidepaneHydrationSkeleton />;
  }

  if (!effectivePresentation) {
    return (
      <div className="rounded-xl border border-edge bg-surface-panel p-4 text-sm text-fg-muted">
        {language === 'zh' ? '无法加载此 MCP 应用面板。' : 'Could not load this MCP App panel.'}
      </div>
    );
  }

  return (
    <InlineMcpApp
      presentation={effectivePresentation}
      conversationId={registered?.conversationId ?? tab.conversationId}
      language={language}
      mode="sidepane"
    />
  );
}

/** Registers the MCP App sidepane renderer with `UiSurfaceSidepaneHost`. */
export function ensureMcpAppSidepaneRendererRegistered(): () => void {
  return registerUiSurfaceSidepaneRenderer('mcp_app', ({ tab, zh }) => (
    <McpAppSidepaneSurface tab={tab} language={zh ? 'zh' : 'en'} />
  ));
}

ensureMcpAppSidepaneRendererRegistered();
