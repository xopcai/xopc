import type { ReactNode } from 'react';
import { create } from 'zustand';
import type { AgentStreamUiSurfacePayload, UiSurfaceDisplayMode } from '@xopcai/gateway-contract';

import type { UiSurfaceTab } from '@/stores/right-workspace-store';

export type UiSurfaceHostKind = UiSurfaceTab['surfaceKind'];

export interface ModalSurfaceState {
  surfaceId: string;
  surfaceKind: UiSurfaceHostKind;
  title: string;
  conversationId?: string;
}

export type UiSurfaceSidepaneRenderer = (props: {
  tab: UiSurfaceTab;
  zh: boolean;
  onReturnInline: () => void;
  onClose: () => void;
}) => ReactNode;

const sidepaneRenderers = new Map<UiSurfaceHostKind, UiSurfaceSidepaneRenderer>();

interface UiSurfaceRuntimeState {
  displayModes: Record<string, UiSurfaceDisplayMode>;
  modalSurface: ModalSurfaceState | null;
  streamUpdates: Record<string, AgentStreamUiSurfacePayload[]>;
  sidepaneRendererVersion: number;
  setDisplayMode: (surfaceId: string, mode: UiSurfaceDisplayMode) => void;
  openModalSurface: (surface: ModalSurfaceState) => void;
  closeModalSurface: (surfaceId?: string) => void;
  pushStreamUpdate: (payload: AgentStreamUiSurfacePayload) => void;
  clearSurface: (surfaceId: string) => void;
  reset: () => void;
}

const MAX_STREAM_UPDATES_PER_SURFACE = 200;

export const useUiSurfaceStore = create<UiSurfaceRuntimeState>((set) => ({
  displayModes: {},
  modalSurface: null,
  streamUpdates: {},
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
  clearSurface: (surfaceId) =>
    set((state) => {
      const displayModes = { ...state.displayModes };
      const streamUpdates = { ...state.streamUpdates };
      delete displayModes[surfaceId];
      delete streamUpdates[surfaceId];
      return {
        displayModes,
        streamUpdates,
        modalSurface: state.modalSurface?.surfaceId === surfaceId ? null : state.modalSurface,
      };
    }),
  reset: () => set({ displayModes: {}, modalSurface: null, streamUpdates: {} }),
}));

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
