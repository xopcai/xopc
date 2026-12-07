import type { ReactNode } from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import {
  UiSurfaceActionDescriptorSchema,
  UiSurfaceCloseReasonSchema,
  UiSurfaceStatusSchema,
  UiSurfaceSubmissionReceiptSchema,
  type AgentStreamUiSurfacePayload,
  type UiSurfaceActionDescriptor,
  type UiSurfaceCloseReason,
  type UiSurfaceDisplayMode,
  type UiSurfaceStatus,
  type UiSurfaceSubmissionReceipt,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { UiSurfaceTab } from '@/stores/right-workspace-store';

export type UiSurfaceHostKind = UiSurfaceTab['surfaceKind'];

export interface ModalSurfaceState {
  surfaceId: string;
  surfaceKind: UiSurfaceHostKind;
  title: string;
  conversationId?: string;
}

export interface UiSurfaceServerSnapshot {
  surfaceId: string;
  title?: string;
  status: UiSurfaceStatus;
  closeReason?: UiSurfaceCloseReason | null;
  revision: number;
  spec?: unknown[];
  dataPatches?: unknown[];
  lastSubmission?: UiSurfaceSubmissionReceipt | null;
  actionDescriptors?: Record<string, UiSurfaceActionDescriptor>;
  hydrated?: boolean;
}

export interface UiSurfaceRuntimeSnapshot {
  title?: string;
  status: UiSurfaceStatus;
  closeReason: UiSurfaceCloseReason | null;
  revision: number;
  spec?: unknown[];
  dataPatches: unknown[];
  lastSubmission: UiSurfaceSubmissionReceipt | null;
  actionDescriptors?: Record<string, UiSurfaceActionDescriptor>;
  hydrated: boolean;
}

export type UiSurfaceSidepaneRenderer = (props: {
  tab: UiSurfaceTab;
  zh: boolean;
  onReturnInline: () => void;
  onClose: () => void;
}) => ReactNode;

const sidepaneRenderers = new Map<UiSurfaceHostKind, UiSurfaceSidepaneRenderer>();
const inflightConversationHydrations = new Map<string, Promise<void>>();

const BatchSurfaceItemSchema = z.object({
  surfaceId: z.string().min(1),
  title: z.string().min(1).optional(),
  status: UiSurfaceStatusSchema,
  closeReason: UiSurfaceCloseReasonSchema.nullable().optional(),
  revision: z.number().int().nonnegative().optional(),
  spec: z.unknown().optional(),
  dataPatches: z.array(z.unknown()).optional(),
  lastSubmission: UiSurfaceSubmissionReceiptSchema.nullable().optional(),
  actionDescriptors: z.record(z.string(), UiSurfaceActionDescriptorSchema).optional(),
});

const BatchUiSurfacesResponseSchema = z.object({
  ok: z.literal(true),
  surfaces: z.array(BatchSurfaceItemSchema),
});

function mergeSnapshot(
  existing: UiSurfaceRuntimeSnapshot | undefined,
  incoming: UiSurfaceServerSnapshot,
): UiSurfaceRuntimeSnapshot {
  const incomingRevision = incoming.revision;
  if (existing && existing.hydrated && incomingRevision < existing.revision) {
    return existing;
  }

  return {
    title: incoming.title ?? existing?.title,
    status: incoming.status,
    closeReason: incoming.closeReason !== undefined
      ? incoming.closeReason
      : (existing?.closeReason ?? null),
    revision: Math.max(existing?.revision ?? 0, incomingRevision),
    spec: incoming.spec !== undefined ? incoming.spec : existing?.spec,
    dataPatches: incoming.dataPatches !== undefined ? incoming.dataPatches : (existing?.dataPatches ?? []),
    lastSubmission: incoming.lastSubmission !== undefined
      ? incoming.lastSubmission
      : (existing?.lastSubmission ?? null),
    actionDescriptors: incoming.actionDescriptors !== undefined
      ? incoming.actionDescriptors
      : existing?.actionDescriptors,
    hydrated: incoming.hydrated ?? existing?.hydrated ?? true,
  };
}

interface UiSurfaceRuntimeState {
  displayModes: Record<string, UiSurfaceDisplayMode>;
  modalSurface: ModalSurfaceState | null;
  streamUpdates: Record<string, AgentStreamUiSurfacePayload[]>;
  surfaceSnapshots: Record<string, UiSurfaceRuntimeSnapshot>;
  sidepaneRendererVersion: number;
  setDisplayMode: (surfaceId: string, mode: UiSurfaceDisplayMode) => void;
  openModalSurface: (surface: ModalSurfaceState) => void;
  closeModalSurface: (surfaceId?: string) => void;
  pushStreamUpdate: (payload: AgentStreamUiSurfacePayload) => void;
  applyServerSnapshot: (snapshot: UiSurfaceServerSnapshot) => void;
  applyBatchSnapshots: (snapshots: readonly UiSurfaceServerSnapshot[]) => void;
  clearSurface: (surfaceId: string) => void;
  reset: () => void;
}

const MAX_STREAM_UPDATES_PER_SURFACE = 200;

export const useUiSurfaceStore = create<UiSurfaceRuntimeState>((set) => ({
  displayModes: {},
  modalSurface: null,
  streamUpdates: {},
  surfaceSnapshots: {},
  sidepaneRendererVersion: 0,
  setDisplayMode: (surfaceId, mode) =>
    set((state) => ({
      displayModes: { ...state.displayModes, [surfaceId]: mode },
    })),
  openModalSurface: (surface) =>
    set((state) => ({
      modalSurface: surface,
      displayModes: { ...state.displayModes, [surface.surfaceId]: 'modal' },
    })),
  closeModalSurface: (surfaceId) =>
    set((state) => {
      if (!state.modalSurface) return state;
      if (surfaceId && state.modalSurface.surfaceId !== surfaceId) return state;
      const closedId = state.modalSurface.surfaceId;
      return {
        modalSurface: null,
        displayModes: { ...state.displayModes, [closedId]: 'inline' },
      };
    }),
  pushStreamUpdate: (payload) =>
    set((state) => {
      const existing = state.streamUpdates[payload.surfaceId] ?? [];
      const next = [...existing, payload].slice(-MAX_STREAM_UPDATES_PER_SURFACE);
      return {
        streamUpdates: { ...state.streamUpdates, [payload.surfaceId]: next },
      };
    }),
  applyServerSnapshot: (snapshot) =>
    set((state) => {
      const prev = state.surfaceSnapshots[snapshot.surfaceId];
      const merged = mergeSnapshot(prev, snapshot);
      if (merged === prev) return state;
      return {
        surfaceSnapshots: {
          ...state.surfaceSnapshots,
          [snapshot.surfaceId]: merged,
        },
      };
    }),
  applyBatchSnapshots: (snapshots) => {
    if (snapshots.length === 0) return;
    set((state) => {
      let changed = false;
      const nextSnapshots = { ...state.surfaceSnapshots };
      for (const snapshot of snapshots) {
        const prev = nextSnapshots[snapshot.surfaceId];
        const merged = mergeSnapshot(prev, snapshot);
        if (merged !== prev) {
          nextSnapshots[snapshot.surfaceId] = merged;
          changed = true;
        }
      }
      return changed ? { surfaceSnapshots: nextSnapshots } : state;
    });
  },
  clearSurface: (surfaceId) =>
    set((state) => {
      const displayModes = { ...state.displayModes };
      const streamUpdates = { ...state.streamUpdates };
      const surfaceSnapshots = { ...state.surfaceSnapshots };
      delete displayModes[surfaceId];
      delete streamUpdates[surfaceId];
      delete surfaceSnapshots[surfaceId];
      return {
        displayModes,
        streamUpdates,
        surfaceSnapshots,
        modalSurface: state.modalSurface?.surfaceId === surfaceId ? null : state.modalSurface,
      };
    }),
  reset: () => {
    inflightConversationHydrations.clear();
    set({ displayModes: {}, modalSurface: null, streamUpdates: {}, surfaceSnapshots: {} });
  },
}));

/**
 * Batch-hydrates all persisted UI surface states for a conversation (or transcript) into
 * `useUiSurfaceStore`, eliminating per-card N+1 hydration requests and first-paint flicker.
 */
export function hydrateConversationUiSurfaces(
  conversationId: string,
  transcriptId?: string,
): Promise<void> {
  const trimmedConv = conversationId.trim();
  if (!trimmedConv) return Promise.resolve();
  const key = `${trimmedConv}:${transcriptId?.trim() ?? ''}`;
  const existing = inflightConversationHydrations.get(key);
  if (existing) return existing;

  const query = transcriptId?.trim()
    ? `?transcriptId=${encodeURIComponent(transcriptId.trim())}`
    : '?limit=200';
  const url = apiUrl(`/api/conversations/${encodeURIComponent(trimmedConv)}/ui-surfaces${query}`);

  const promise = fetchJson<unknown>(url)
    .then((raw) => {
      const parsed = BatchUiSurfacesResponseSchema.safeParse(raw);
      if (!parsed.success) return;
      const snapshots: UiSurfaceServerSnapshot[] = parsed.data.surfaces.map((item) => ({
        surfaceId: item.surfaceId,
        title: item.title,
        status: item.status,
        closeReason: item.closeReason ?? null,
        revision: item.revision ?? 1,
        spec: Array.isArray(item.spec) ? item.spec : undefined,
        dataPatches: item.dataPatches ?? [],
        lastSubmission: item.lastSubmission ?? null,
        actionDescriptors: item.actionDescriptors,
        hydrated: true,
      }));
      useUiSurfaceStore.getState().applyBatchSnapshots(snapshots);
    })
    .catch(() => {
      // Best-effort pre-hydration; individual panels still hydrate on demand if needed.
    })
    .finally(() => {
      if (inflightConversationHydrations.get(key) === promise) {
        inflightConversationHydrations.delete(key);
      }
    });

  inflightConversationHydrations.set(key, promise);
  return promise;
}

export function registerUiSurfaceSidepaneRenderer(
  kind: UiSurfaceHostKind,
  renderer: UiSurfaceSidepaneRenderer,
): () => void {
  sidepaneRenderers.set(kind, renderer);
  useUiSurfaceStore.setState((state) => ({
    sidepaneRendererVersion: state.sidepaneRendererVersion + 1,
  }));
  return () => {
    if (sidepaneRenderers.get(kind) === renderer) {
      sidepaneRenderers.delete(kind);
      useUiSurfaceStore.setState((state) => ({
        sidepaneRendererVersion: state.sidepaneRendererVersion + 1,
      }));
    }
  };
}

export function getUiSurfaceSidepaneRenderer(kind: UiSurfaceHostKind): UiSurfaceSidepaneRenderer | undefined {
  return sidepaneRenderers.get(kind);
}
