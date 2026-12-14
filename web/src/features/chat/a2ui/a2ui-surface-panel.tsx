import {
  A2UI_PROTOCOL_V1,
  A2UI_PROTOCOL_V09,
  A2UI_V1_BASIC_CATALOG_ID,
  A2uiV1ServerMessageSchema,
  HostEffectSpecSchema,
  UI_SURFACE_ACTION_ROUTE_PREFIX,
  UiSurfaceActionDescriptorSchema,
  UiSurfaceActionResponseSchema,
  UiSurfaceCloseReasonSchema,
  UiSurfaceStateSnapshotSchema,
  UiSurfaceStatusSchema,
  UiSurfaceSubmissionReceiptSchema,
  uiSurfaceActionPath,
  type A2uiClientActionEnvelope,
  type A2uiServerMessage,
  type A2uiSurfacePresentation,
  type HostEffectSpec,
  type UiSurfaceActionDescriptor,
  type UiSurfaceCloseReason,
  type UiSurfaceStatus,
  type UiSurfaceSubmissionReceipt,
} from '@xopcai/gateway-contract';
import { ArrowDownLeft, CheckCircle2, PanelRightOpen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  dispatchHostEffect,
  dispatchHostEffects,
} from '@/features/chat/ui-surface/host-effects';
import {
  inlineSurfaceHeaderClassName,
  inlineSurfacePlaceholderClassName,
  inlineSurfaceShellClassName,
} from '@/features/chat/ui-surface/inline-surface-shell';
import {
  registerUiSurfaceSidepaneRenderer,
  useUiSurfaceStore,
} from '@/features/chat/ui-surface/ui-surface-store';
import { cn } from '@/lib/cn';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { UiSurfaceTab } from '@/stores/right-workspace-store';

import { A2uiCatalogRenderer, type A2uiActionEvent } from './basic-catalog';
import {
  applyA2uiMessages,
  createA2uiSurfaceState,
  setA2uiDataPointer,
  validateA2uiTree,
  type A2uiJsonValue,
  type A2uiSurfaceState,
} from './processor';

export interface A2uiSurfacePanelProps {
  presentation: A2uiSurfacePresentation;
  conversationId?: string;
  language: 'en' | 'zh';
  mode?: 'inline' | 'sidepane';
}

interface RegisteredA2uiPresentation {
  presentation: A2uiSurfacePresentation;
  conversationId?: string;
}

interface CachedSurfaceRuntime {
  state: A2uiSurfaceState;
  status: UiSurfaceStatus;
  serverRevision: number;
}

const MAX_REGISTRY_ENTRIES = 100;
const presentationRegistry = new Map<string, RegisteredA2uiPresentation>();
const surfaceRuntimeCache = new Map<string, CachedSurfaceRuntime>();
const continuationLabels = {
  en: { queued: 'Queued for the assistant.', started: 'The assistant started processing this action.' },
  zh: { queued: '已加入助手队列。', started: '助手已开始处理。' },
};

const HydratedUiSurfaceResponseSchema = z.object({
  ok: z.literal(true),
  surface: z.object({
    surfaceId: z.string(),
    status: UiSurfaceStatusSchema,
    closeReason: UiSurfaceCloseReasonSchema.nullable().optional(),
    title: z.string().optional(),
    catalogOrServer: z.string().optional(),
    spec: z.unknown().optional(),
    dataPatches: z.array(z.unknown()).optional(),
    lastSubmission: UiSurfaceSubmissionReceiptSchema.nullable().optional(),
    actionDescriptors: z.record(z.string(), UiSurfaceActionDescriptorSchema).optional(),
    fallbackMarkdown: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
  }),
});

const UiSurfaceActionErrorResponseSchema = z.object({
  ok: z.literal(false).optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  status: UiSurfaceStatusSchema.optional(),
  surfaceSnapshot: UiSurfaceStateSnapshotSchema.optional(),
  effects: z.array(HostEffectSpecSchema).optional(),
});

function trimMap<K, V>(map: Map<K, V>): void {
  while (map.size > MAX_REGISTRY_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function registerA2uiSurfacePresentation(
  presentation: A2uiSurfacePresentation,
  conversationId?: string,
): void {
  presentationRegistry.delete(presentation.surfaceId);
  presentationRegistry.set(presentation.surfaceId, { presentation, conversationId });
  trimMap(presentationRegistry);
}

export function getRegisteredA2uiSurfacePresentation(
  surfaceId: string,
): RegisteredA2uiPresentation | undefined {
  return presentationRegistry.get(surfaceId);
}

/** Test-only helper to clear cached surface presentations and runtime states between test runs. */
export function __resetA2uiSurfaceRegistryForTests(): void {
  presentationRegistry.clear();
  surfaceRuntimeCache.clear();
}

function cacheSurfaceRuntime(
  surfaceId: string,
  state: A2uiSurfaceState,
  status: UiSurfaceStatus,
  serverRevision: number,
): void {
  if ((surfaceRuntimeCache.get(surfaceId)?.serverRevision ?? -1) > serverRevision) return;
  surfaceRuntimeCache.delete(surfaceId);
  surfaceRuntimeCache.set(surfaceId, { state, status, serverRevision });
  trimMap(surfaceRuntimeCache);
}

function initialMessagesForPresentation(presentation: A2uiSurfacePresentation): readonly A2uiServerMessage[] {
  if (presentation.messagesV1.length > 0) {
    return presentation.messagesV1;
  }
  return presentation.messagesV09 ?? [];
}

function buildInitialSurfaceState(presentation: A2uiSurfacePresentation): A2uiSurfaceState {
  const cached = surfaceRuntimeCache.get(presentation.surfaceId);
  if (cached) {
    return cached.state;
  }
  return createA2uiSurfaceState({
    surfaceId: presentation.surfaceId,
    protocolVersion: presentation.protocolVersion,
    catalogId: presentation.catalogId,
    messages: initialMessagesForPresentation(presentation),
  });
}

function statusBadgeLabel(
  status: UiSurfaceStatus,
  closeReason: UiSurfaceCloseReason | null,
  language: 'en' | 'zh',
): string | null {
  if (status === 'submitted') {
    return language === 'zh' ? '已提交' : 'Submitted';
  }
  if (status === 'closed' && closeReason === 'superseded') {
    return language === 'zh' ? '已跳过' : 'Superseded';
  }
  if (status === 'closed') {
    return language === 'zh' ? '已关闭' : 'Closed';
  }
  return null;
}

function StatusBadge({
  status,
  closeReason,
  language,
}: {
  status: UiSurfaceStatus;
  closeReason: UiSurfaceCloseReason | null;
  language: 'en' | 'zh';
}) {
  const label = statusBadgeLabel(status, closeReason, language);
  if (!label) return null;
  return (
    <span
      data-a2ui-status={status}
      data-a2ui-close-reason={closeReason ?? undefined}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
        status === 'submitted'
          ? 'border-edge-subtle bg-surface-grouped text-fg-muted'
          : 'border-edge-subtle bg-surface-grouped text-fg-subtle',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 rounded-full',
          status === 'submitted' ? 'bg-success-solid' : 'bg-fg-disabled',
        )}
      />
      {label}
    </span>
  );
}

function formatReceiptTime(timestampMs: number, language: 'en' | 'zh'): string {
  try {
    return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(timestampMs));
  } catch {
    return '';
  }
}

function createClientActionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function SurfaceLoadingSkeleton() {
  return (
    <div
      data-a2ui-loading="true"
      aria-busy="true"
      className={cn(inlineSurfaceShellClassName, 'gap-2.5 p-4')}
    >
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-9 w-full rounded-xl" />
      <Skeleton className="h-9 w-2/3 rounded-xl" />
    </div>
  );
}

export function A2uiSurfacePanel(props: A2uiSurfacePanelProps) {
  return <A2uiSurfacePanelInner key={props.presentation.surfaceId} {...props} />;
}

function A2uiSurfacePanelInner({
  presentation,
  conversationId,
  language,
  mode = 'inline',
}: A2uiSurfacePanelProps) {
  const surfaceId = presentation.surfaceId;
  const initialMessages = initialMessagesForPresentation(presentation);
  const hasInitialMessages = initialMessages.length > 0;

  const storeSnapshot = useUiSurfaceStore((s) => s.surfaceSnapshots[surfaceId]);

  const [surfaceState, setSurfaceState] = useState<A2uiSurfaceState>(() =>
    buildInitialSurfaceState(presentation),
  );
  const [title, setTitle] = useState<string>(
    () => storeSnapshot?.title ?? presentation.title,
  );
  const [status, setStatus] = useState<UiSurfaceStatus>(
    () => storeSnapshot?.status ?? surfaceRuntimeCache.get(surfaceId)?.status ?? presentation.status,
  );
  const [closeReason, setCloseReason] = useState<UiSurfaceCloseReason | null>(
    () => storeSnapshot?.closeReason ?? null,
  );
  const [serverRevision, setServerRevision] = useState<number>(
    () => storeSnapshot?.revision ?? surfaceRuntimeCache.get(surfaceId)?.serverRevision ?? -1,
  );
  const [lastSubmission, setLastSubmission] = useState<UiSurfaceSubmissionReceipt | null>(
    () => storeSnapshot?.lastSubmission ?? null,
  );
  const [actionDescriptors, setActionDescriptors] = useState<
    Record<string, UiSurfaceActionDescriptor> | undefined
  >(() => storeSnapshot?.actionDescriptors);
  const [hydrating, setHydrating] = useState<boolean>(() => !hasInitialMessages && !storeSnapshot?.hydrated);
  const [syncRevision, setSyncRevision] = useState(0);
  const [pendingComponentId, setPendingComponentId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [continuation, setContinuation] = useState<'queued' | 'started'>();

  const pending = pendingComponentId !== null;
  const activeDisplayMode = useUiSurfaceStore((s) => s.displayModes[surfaceId] ?? 'inline');
  const streamUpdates = useUiSurfaceStore((s) => s.streamUpdates[surfaceId]);

  const actionControllerRef = useRef<AbortController | null>(null);
  const retryActionRef = useRef<{ signature: string; clientActionId: string } | null>(null);
  const hydrationEditsRef = useRef<Map<string, A2uiJsonValue> | null>(null);
  const serverRevisionRef = useRef<number>(serverRevision);
  const appliedStoreRevisionRef = useRef<number>(-1);
  const presentationRef = useRef<A2uiSurfacePresentation>(presentation);

  const validation = useMemo(
    () => validateA2uiTree(surfaceState.components),
    [surfaceState.components],
  );

  useEffect(() => {
    presentationRef.current = presentation;
    registerA2uiSurfacePresentation(presentation, conversationId);
  }, [presentation, conversationId]);

  useEffect(() => {
    serverRevisionRef.current = serverRevision;
    cacheSurfaceRuntime(surfaceId, surfaceState, status, serverRevision);
  }, [surfaceId, surfaceState, status, serverRevision]);

  useEffect(() => {
    return () => {
      actionControllerRef.current?.abort();
    };
  }, []);

  // Reconcile reactive server snapshots (batch pre-hydration, realtime broadcasts, 409 self-healing,
  // and cross-view Inline/Sidepane/Modal updates) from `useUiSurfaceStore`.
  useEffect(() => {
    if (!storeSnapshot) return;
    if (storeSnapshot.actionDescriptors) {
      setActionDescriptors(storeSnapshot.actionDescriptors);
    }
    if (storeSnapshot.lastSubmission !== undefined) {
      setLastSubmission(storeSnapshot.lastSubmission);
    }
    if (storeSnapshot.title) {
      setTitle(storeSnapshot.title);
    }
    if (storeSnapshot.closeReason !== undefined) {
      setCloseReason(storeSnapshot.closeReason);
    }
    if (storeSnapshot.hydrated) {
      setHydrating(false);
    }

    const isInitialHydratedAdopt =
      appliedStoreRevisionRef.current < 0 && storeSnapshot.hydrated && storeSnapshot.revision >= serverRevisionRef.current;
    if (!isInitialHydratedAdopt && storeSnapshot.revision <= serverRevisionRef.current) {
      return;
    }

    const specMessages = Array.isArray(storeSnapshot.spec) ? storeSnapshot.spec : [];
    const patchMessages = storeSnapshot.dataPatches ?? [];

    if (specMessages.length > 0 || patchMessages.length > 0) {
      const currentPresentation = presentationRef.current;
      const baseMessages =
        specMessages.length > 0
          ? specMessages
          : initialMessagesForPresentation(currentPresentation);
      const rebuilt = createA2uiSurfaceState({
        surfaceId,
        protocolVersion: currentPresentation.protocolVersion,
        catalogId: currentPresentation.catalogId,
        messages: [...baseMessages, ...patchMessages],
      });
      if (storeSnapshot.status === 'active' && hydrationEditsRef.current) {
        for (const [pointer, value] of hydrationEditsRef.current) {
          rebuilt.dataModel = setA2uiDataPointer(rebuilt.dataModel, pointer, value);
        }
      }
      setSurfaceState(rebuilt);
    }

    if (storeSnapshot.revision > serverRevisionRef.current) {
      serverRevisionRef.current = storeSnapshot.revision;
      setServerRevision(storeSnapshot.revision);
    }
    appliedStoreRevisionRef.current = Math.max(appliedStoreRevisionRef.current, storeSnapshot.revision);
    setStatus(storeSnapshot.status);
  }, [storeSnapshot, surfaceId]);

  // Hydrate persisted patches & status from GET /api/ui-surfaces/:surfaceId on mount when not already pre-hydrated.
  useEffect(() => {
    if (useUiSurfaceStore.getState().surfaceSnapshots[surfaceId]?.hydrated && syncRevision === 0) {
      setHydrating(false);
      return;
    }

    const controller = new AbortController();
    const url = apiUrl(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}`);
    const edits = new Map<string, A2uiJsonValue>();
    hydrationEditsRef.current = edits;

    void (async () => {
      try {
        const raw = await fetchJson<unknown>(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = HydratedUiSurfaceResponseSchema.safeParse(raw);
        if (!parsed.success) return;

        const hydrated = parsed.data.surface;
        const hydratedRevision = hydrated.revision ?? 0;

        useUiSurfaceStore.getState().applyServerSnapshot({
          surfaceId,
          title: hydrated.title,
          status: hydrated.status,
          closeReason: hydrated.closeReason ?? null,
          revision: hydratedRevision,
          spec: Array.isArray(hydrated.spec) ? hydrated.spec : undefined,
          dataPatches: hydrated.dataPatches ?? [],
          lastSubmission: hydrated.lastSubmission ?? null,
          actionDescriptors: hydrated.actionDescriptors,
          hydrated: true,
        });

        if (hydrated.title) {
          setTitle(hydrated.title);
        }
        if (hydrated.actionDescriptors) {
          setActionDescriptors(hydrated.actionDescriptors);
        }
        if (hydrated.lastSubmission !== undefined) {
          setLastSubmission(hydrated.lastSubmission ?? null);
        }
        if (hydrated.closeReason !== undefined) {
          setCloseReason(hydrated.closeReason ?? null);
        }

        if (hydratedRevision > serverRevisionRef.current) {
          const specMessages = Array.isArray(hydrated.spec) ? hydrated.spec : [];
          const patchMessages = hydrated.dataPatches ?? [];

          if (specMessages.length > 0 || patchMessages.length > 0) {
            const currentPresentation = presentationRef.current;
            const baseMessages =
              specMessages.length > 0
                ? specMessages
                : initialMessagesForPresentation(currentPresentation);
            const rebuilt = createA2uiSurfaceState({
              surfaceId,
              protocolVersion: currentPresentation.protocolVersion,
              catalogId: currentPresentation.catalogId,
              messages: [...baseMessages, ...patchMessages],
            });
            if (hydrated.status === 'active') {
              for (const [pointer, value] of edits) {
                rebuilt.dataModel = setA2uiDataPointer(rebuilt.dataModel, pointer, value);
              }
            }
            setSurfaceState(rebuilt);
          }

          serverRevisionRef.current = hydratedRevision;
          appliedStoreRevisionRef.current = Math.max(appliedStoreRevisionRef.current, hydratedRevision);
          setServerRevision(hydratedRevision);
          setStatus(hydrated.status);
        }
      } catch {
        // Initial messages remain usable if hydration endpoint is unavailable or 404.
      } finally {
        if (hydrationEditsRef.current === edits) hydrationEditsRef.current = null;
        if (!controller.signal.aborted) {
          setHydrating(false);
        }
      }
    })();

    return () => controller.abort();
  }, [surfaceId, syncRevision]);

  // Apply live agent-stream updates pushed into useUiSurfaceStore.
  useEffect(() => {
    if (!streamUpdates) return;
    const incoming = [...streamUpdates].sort((a, b) => a.revision - b.revision);

    const patchBatch: A2uiServerMessage[] = [];
    let nextTitle: string | undefined;
    let nextStatus: UiSurfaceStatus | undefined;
    let nextCloseReason: UiSurfaceCloseReason | null | undefined;
    let maxRevision = serverRevisionRef.current;

    for (const payload of incoming) {
      if (payload.revision <= maxRevision) continue;
      if (payload.revision > Math.max(maxRevision, 1) + 1) {
        setSyncRevision(incoming[incoming.length - 1].revision);
        break;
      }
      maxRevision = payload.revision;
      const msgs = payload.messagesV1?.length ? payload.messagesV1 : payload.messagesV09;
      if (msgs && msgs.length > 0) {
        patchBatch.push(...msgs);
      }
      if (payload.title) {
        nextTitle = payload.title;
      }
      if (payload.status) {
        nextStatus = payload.status;
      }
      if (payload.closeReason !== undefined) {
        nextCloseReason = payload.closeReason;
      }
      if (payload.operation === 'close') nextStatus = 'closed';
    }

    const shouldClose = nextStatus === 'closed';
    if (patchBatch.length > 0 || shouldClose) {
      setSurfaceState((prev) => {
        let next = patchBatch.length > 0 ? applyA2uiMessages(prev, patchBatch) : prev;
        if (shouldClose && !next.closed) {
          next = { ...next, closed: true };
        }
        return next;
      });
    }

    if (maxRevision > serverRevisionRef.current) {
      serverRevisionRef.current = maxRevision;
      appliedStoreRevisionRef.current = Math.max(appliedStoreRevisionRef.current, maxRevision);
      setServerRevision(maxRevision);
    }

    if (nextTitle) {
      setTitle(nextTitle);
    }

    if (nextCloseReason !== undefined) {
      setCloseReason(nextCloseReason);
    }

    if (nextStatus) {
      setStatus(nextStatus);
    }
  }, [serverRevision, streamUpdates]);

  const handleHostEffect = (effect: HostEffectSpec) => {
    dispatchHostEffect(effect, {
      conversationId,
      defaultSurfaceKind: 'a2ui_surface',
      defaultTitle: title,
    });
  };

  const handleOpenSidepane = () => {
    handleHostEffect({
      kind: 'set_display_mode',
      surfaceId,
      mode: 'sidepane',
      title,
      surfaceKind: 'a2ui_surface',
    });
  };

  const handleReturnInline = () => {
    handleHostEffect({
      kind: 'set_display_mode',
      surfaceId,
      mode: 'inline',
      title,
      surfaceKind: 'a2ui_surface',
    });
  };

  const handleDataChange = (pointer: string, value: A2uiJsonValue) => {
    if (status !== 'active' || surfaceState.closed || pending) return;
    hydrationEditsRef.current?.set(pointer, value);
    setSurfaceState((prev) => ({
      ...prev,
      dataModel: setA2uiDataPointer(prev.dataModel, pointer, value),
    }));
  };

  const handleAction = async (event: A2uiActionEvent) => {
    const descriptor = actionDescriptors?.[event.name];
    const isHostEffect = descriptor?.kind === 'host_effect';
    const allowedWhileFrozen =
      isHostEffect && (status === 'submitted' || (status === 'closed' && closeReason === 'superseded'));
    if (actionControllerRef.current || surfaceState.closed || (status !== 'active' && !allowedWhileFrozen)) {
      return;
    }

    const controller = new AbortController();
    actionControllerRef.current = controller;
    setPendingComponentId(event.sourceComponentId);
    setErrorMessage(null);
    setContinuation(undefined);

    const actionSignature = JSON.stringify({
      name: event.name,
      sourceComponentId: event.sourceComponentId,
      context: event.context,
    });
    const clientActionId =
      retryActionRef.current && retryActionRef.current.signature === actionSignature
        ? retryActionRef.current.clientActionId
        : createClientActionId();
    retryActionRef.current = { signature: actionSignature, clientActionId };

    const envelope: A2uiClientActionEnvelope = {
      version: surfaceState.protocolVersion,
      clientActionId,
      action: {
        name: event.name,
        surfaceId,
        sourceComponentId: event.sourceComponentId,
        timestamp: new Date().toISOString(),
        context: event.context,
      },
    };

    try {
      const res = await apiFetch(apiUrl(uiSurfaceActionPath(surfaceId)), {
        method: 'POST',
        body: JSON.stringify(envelope),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const raw: unknown = await res.json().catch(() => null);
      if (controller.signal.aborted) return;

      if (!res.ok) {
        if (res.status >= 400 && res.status < 500) {
          retryActionRef.current = null;
        }
        const parsedError = UiSurfaceActionErrorResponseSchema.safeParse(raw);
        const errorEffects = parsedError.success ? (parsedError.data.effects ?? []) : [];
        if (errorEffects.length > 0) {
          dispatchHostEffects(errorEffects, {
            conversationId,
            defaultSurfaceKind: 'a2ui_surface',
            defaultTitle: presentation.title,
          });
        }
        if (parsedError.success && parsedError.data.surfaceSnapshot) {
          const snap = parsedError.data.surfaceSnapshot;
          useUiSurfaceStore.getState().applyServerSnapshot({
            surfaceId,
            status: snap.status,
            closeReason: snap.closeReason ?? null,
            revision: snap.revision,
            dataPatches: snap.dataPatches,
            lastSubmission: snap.lastSubmission,
            hydrated: true,
          });
        } else if (parsedError.success && parsedError.data.status) {
          setStatus(parsedError.data.status);
        }

        if (res.status === 409 && parsedError.success && parsedError.data.code === 'SURFACE_LOCKED') {
          const nextCloseReason = parsedError.data.surfaceSnapshot?.closeReason ?? null;
          dispatchHostEffect(
            {
              kind: 'toast',
              level: 'info',
              title:
                nextCloseReason === 'superseded'
                  ? language === 'zh'
                    ? '此面板已跳过'
                    : 'This panel was superseded'
                  : language === 'zh'
                    ? '该操作已提交'
                    : 'Already submitted',
            },
            { conversationId, defaultSurfaceKind: 'a2ui_surface', defaultTitle: presentation.title },
          );
          return;
        }

        setErrorMessage(
          parsedError.success && parsedError.data.error && (parsedError.data.code !== 'TURN_NOT_ACCEPTED' || language !== 'zh')
            ? parsedError.data.error
            : language === 'zh'
              ? '操作提交失败，请稍后重试。'
              : 'Could not submit action. Please try again.',
        );
        return;
      }

      retryActionRef.current = null;
      const response = UiSurfaceActionResponseSchema.parse(raw);
      setContinuation(response.continuation);

      if (response.lastSubmission) {
        setLastSubmission(response.lastSubmission);
      }
      if (response.closeReason !== undefined) {
        setCloseReason(response.closeReason ?? null);
      }

      if (response.messages.length > 0 || response.status !== status || response.lastSubmission) {
        const existingPatches = useUiSurfaceStore.getState().surfaceSnapshots[surfaceId]?.dataPatches ?? [];
        useUiSurfaceStore.getState().applyServerSnapshot({
          surfaceId,
          status: response.status,
          closeReason: response.closeReason ?? null,
          revision: response.revision,
          dataPatches: response.messages.length > 0 ? [...existingPatches, ...response.messages] : existingPatches,
          ...(response.lastSubmission ? { lastSubmission: response.lastSubmission } : {}),
          hydrated: true,
        });
      }

      if (response.messages.length > 0 || response.status !== status) {
        useUiSurfaceStore.getState().pushStreamUpdate({
          surfaceId,
          kind: 'a2ui_surface',
          operation: response.messages.length > 0 ? 'patch_data' : 'status',
          revision: response.revision,
          status: response.status,
          messagesV1: response.messages.filter(message => message.version === A2UI_PROTOCOL_V1),
          messagesV09: response.messages.filter(message => message.version === A2UI_PROTOCOL_V09),
        });
      }

      if (response.effects.length > 0) {
        dispatchHostEffects(response.effects, {
          conversationId,
          defaultSurfaceKind: 'a2ui_surface',
          defaultTitle: presentation.title,
        });
      }
    } catch {
      if (!controller.signal.aborted) {
        setErrorMessage(
          language === 'zh'
            ? '操作提交失败，请稍后重试。'
            : 'Could not submit action. Please try again.',
        );
      }
    } finally {
      if (actionControllerRef.current === controller) {
        actionControllerRef.current = null;
      }
      if (!controller.signal.aborted) {
        setPendingComponentId(null);
      }
    }
  };

  // Compact placeholder bar when opened in the side workspace or modal dialog and rendered inline.
  if (mode === 'inline' && (activeDisplayMode === 'sidepane' || activeDisplayMode === 'modal')) {
    const isModal = activeDisplayMode === 'modal';
    const handleFocusExpanded = () => {
      if (isModal) {
        handleHostEffect({
          kind: 'set_display_mode',
          surfaceId,
          mode: 'modal',
          title: presentation.title,
          surfaceKind: 'a2ui_surface',
        });
      } else {
        handleOpenSidepane();
      }
    };
    return (
      <section
        data-a2ui-surface={surfaceId}
        data-a2ui-sidepane-placeholder={surfaceId}
        className={cn(inlineSurfacePlaceholderClassName, 'mt-3')}
      >
        <div className="flex min-w-0 items-center gap-2">
          <PanelRightOpen className="size-4 shrink-0 text-accent-fg" aria-hidden="true" />
          <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-fg">{title}</span>
              <StatusBadge status={status} closeReason={closeReason} language={language} />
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

  if (hydrating && !hasInitialMessages) {
    return <SurfaceLoadingSkeleton />;
  }

  const effectiveStatus: UiSurfaceStatus = surfaceState.closed ? 'closed' : status;
  const locked = effectiveStatus !== 'active';

  return (
    <section
      data-a2ui-surface={surfaceId}
      data-a2ui-mode={mode}
      data-a2ui-status={effectiveStatus}
      aria-busy={pending}
      className={cn(
        inlineSurfaceShellClassName,
        mode === 'inline' ? 'mt-3 w-full max-w-2xl' : 'w-full',
      )}
    >
      {mode === 'inline' ? (
        <header className={inlineSurfaceHeaderClassName}>
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="min-w-0 truncate text-sm font-semibold tracking-tight text-fg" title={title}>
              {title}
            </h3>
            <StatusBadge status={effectiveStatus} closeReason={closeReason} language={language} />
          </div>
          <Button
            variant="ghost"
            className="size-8 shrink-0 px-0 text-fg-subtle hover:text-fg"
            onClick={handleOpenSidepane}
            title={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
            aria-label={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
          >
            <PanelRightOpen className="size-4" aria-hidden="true" />
          </Button>
        </header>
      ) : effectiveStatus !== 'active' ? (
        <div className="flex items-center justify-between gap-2 border-b border-edge-subtle px-4 py-2">
          <span className="text-xs text-fg-muted">
            {effectiveStatus === 'submitted'
              ? language === 'zh'
                ? '此面板已完成提交'
                : 'This panel has been submitted'
              : effectiveStatus === 'closed' && closeReason === 'superseded'
                ? language === 'zh'
                  ? '已在新消息中跳过此面板'
                  : 'This panel was superseded by a newer message'
                : language === 'zh'
                  ? '此面板已关闭'
                  : 'This panel is closed'}
          </span>
          <StatusBadge status={effectiveStatus} closeReason={closeReason} language={language} />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-3.5 p-4">
        {validation.valid && validation.rootId ? (
          <A2uiCatalogRenderer
            state={surfaceState}
            rootId={validation.rootId}
            language={language}
            disabled={pending || locked}
            surfaceStatus={effectiveStatus}
            closeReason={closeReason}
            pendingComponentId={pendingComponentId}
            selectedComponentId={effectiveStatus === 'submitted' ? lastSubmission?.sourceComponentId ?? null : null}
            actionDescriptors={actionDescriptors}
            onDataChange={handleDataChange}
            onAction={(event) => {
              void handleAction(event);
            }}
            onHostEffect={handleHostEffect}
          />
        ) : (
          <div
            data-a2ui-fallback="true"
            className="whitespace-pre-wrap rounded-xl border border-edge-subtle bg-surface-grouped px-3.5 py-2.5 text-sm text-fg-muted"
          >
            {presentation.fallbackMarkdown ||
              (language === 'zh' ? '无法渲染此交互面板。' : 'Unable to render this interactive panel.')}
          </div>
        )}

        {effectiveStatus === 'submitted' && lastSubmission ? (
          <div
            data-a2ui-receipt={lastSubmission.actionId}
            className="flex items-center gap-2 rounded-xl border border-edge-subtle bg-surface-grouped px-3 py-2 text-xs text-fg-muted"
          >
            <CheckCircle2 className="size-3.5 shrink-0 text-success-fg" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">
              {lastSubmission.summaryText
                ? lastSubmission.summaryText
                : language === 'zh'
                  ? '已提交'
                  : 'Submitted'}
            </span>
            {formatReceiptTime(lastSubmission.submittedAtMs, language) ? (
              <span className="shrink-0 tabular-nums text-fg-subtle">
                {formatReceiptTime(lastSubmission.submittedAtMs, language)}
              </span>
            ) : null}
          </div>
        ) : null}

        {errorMessage ? (
          <p role="status" className="text-xs font-medium text-danger-fg">
            {errorMessage}
          </p>
        ) : null}
        {continuation ? (
          <p role="status" className="text-xs text-fg-muted">
            {continuationLabels[language][continuation]}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function A2uiSidepaneSurface({
  tab,
  language,
}: {
  tab: UiSurfaceTab;
  language: 'en' | 'zh';
}) {
  const registered = getRegisteredA2uiSurfacePresentation(tab.surfaceId);
  const [hydratedPresentation, setHydratedPresentation] = useState<A2uiSurfacePresentation | null>(
    () => registered?.presentation ?? null,
  );
  const [loading, setLoading] = useState<boolean>(() => !registered);

  useEffect(() => {
    if (registered) {
      setHydratedPresentation(registered.presentation);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const url = apiUrl(`${UI_SURFACE_ACTION_ROUTE_PREFIX}/${encodeURIComponent(tab.surfaceId)}`);

    void (async () => {
      try {
        const raw = await fetchJson<unknown>(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = HydratedUiSurfaceResponseSchema.safeParse(raw);
        if (!parsed.success) return;

        const { surface } = parsed.data;
        const rawSpec = Array.isArray(surface.spec) ? surface.spec : [];
        const messagesV1 = rawSpec
          .map((item) => A2uiV1ServerMessageSchema.safeParse(item))
          .filter((res): res is { success: true; data: z.infer<typeof A2uiV1ServerMessageSchema> } => res.success)
          .map((res) => res.data);

        if (messagesV1.length === 0) return;

        const rebuilt: A2uiSurfacePresentation = {
          kind: 'a2ui_surface',
          surfaceId: surface.surfaceId,
          protocolVersion: A2UI_PROTOCOL_V1,
          catalogId: surface.catalogOrServer || A2UI_V1_BASIC_CATALOG_ID,
          title: surface.title || tab.title,
          preferredDisplayMode: 'sidepane',
          status: surface.status,
          messagesV1,
          fallbackMarkdown: surface.fallbackMarkdown || tab.title,
        };
        registerA2uiSurfacePresentation(rebuilt, tab.conversationId);
        setHydratedPresentation(rebuilt);
      } catch {
        // Fall through to unavailable card.
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [registered, tab.conversationId, tab.surfaceId, tab.title]);

  if (loading) {
    return <SurfaceLoadingSkeleton />;
  }

  if (!hydratedPresentation) {
    return (
      <div className="rounded-xl border border-edge bg-surface-panel p-4 text-sm text-fg-muted">
        {language === 'zh' ? '无法加载此交互面板。' : 'Could not load this interactive panel.'}
      </div>
    );
  }

  return (
    <A2uiSurfacePanel
      presentation={hydratedPresentation}
      conversationId={registered?.conversationId ?? tab.conversationId}
      language={language}
      mode="sidepane"
    />
  );
}

/** Registers the A2UI sidepane renderer with `UiSurfaceSidepaneHost`. */
export function ensureA2uiSidepaneRendererRegistered(): () => void {
  return registerUiSurfaceSidepaneRenderer('a2ui_surface', ({ tab, zh }) => (
    <A2uiSidepaneSurface tab={tab} language={zh ? 'zh' : 'en'} />
  ));
}

ensureA2uiSidepaneRendererRegistered();
