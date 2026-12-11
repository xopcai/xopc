import type { LucideIcon } from 'lucide-react';
import { create } from 'zustand';

export type NavRect = {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
};

export type NavDragSourceKind = 'visible' | 'overflow';

export type NavDragSource = {
  kind: NavDragSourceKind;
  id: string;
  label: string;
  Icon: LucideIcon;
  originRect: NavRect;
};

export type NavDropZone =
  | 'sidebar-visible'
  | 'sidebar-more-trigger'
  | 'sidebar-popover'
  | null;

export type NavSidebarBridge = {
  getOrderedIds: () => string[];
  getVisibleIds: () => string[];
  getVisibleLimit: () => number;
  isMoreOpen: () => boolean;
  setMoreOpen: (open: boolean) => void;
};

export type NavDragStoreState = {
  phase: 'idle' | 'dragging' | 'settling';
  source: NavDragSource | null;
  activeZone: NavDropZone;
  /** Target insertion index within the visible sidebar list. */
  previewIndex: number | null;
  /** Index of the dragged item within the visible list when source.kind === 'visible'. */
  sourceIndex: number | null;
  /** Measured row pitch (height + gap) in px for GPU sibling displacement. */
  rowPitch: number;
  /** Measured row width in px for the floating overlay. */
  sidebarRowWidth: number;
  /** Real DOM item kept at opacity: 0 during the settle flight for zero-flicker handoff. */
  settlingHiddenId: string | null;
  /** Live region text for screen readers. */
  announcement: string;

  setDragView: (patch: Partial<Pick<
    NavDragStoreState,
    | 'phase'
    | 'source'
    | 'activeZone'
    | 'previewIndex'
    | 'sourceIndex'
    | 'rowPitch'
    | 'sidebarRowWidth'
    | 'settlingHiddenId'
  >>) => void;
  resetDragView: () => void;
  announce: (text: string) => void;
};

export const useNavDragStore = create<NavDragStoreState>((set) => ({
  phase: 'idle',
  source: null,
  activeZone: null,
  previewIndex: null,
  sourceIndex: null,
  rowPitch: 38,
  sidebarRowWidth: 208,
  settlingHiddenId: null,
  announcement: '',

  setDragView: (patch) => set(patch),
  resetDragView: () =>
    set({
      phase: 'idle',
      source: null,
      activeZone: null,
      previewIndex: null,
      sourceIndex: null,
      settlingHiddenId: null,
    }),
  announce: (text) => set({ announcement: text }),
}));

/**
 * Imperative DOM registry kept outside Zustand so high-frequency pointermove
 * reads and direct GPU transform writes never trigger React re-renders.
 */
export const navDragRegistry: {
  sidebarVisibleEl: HTMLElement | null;
  sidebarMoreTriggerEl: HTMLElement | null;
  sidebarPopoverEl: HTMLElement | null;
  overlayEl: HTMLElement | null;
  overlayCardEl: HTMLElement | null;
  sidebarBridge: NavSidebarBridge | null;
} = {
  sidebarVisibleEl: null,
  sidebarMoreTriggerEl: null,
  sidebarPopoverEl: null,
  overlayEl: null,
  overlayCardEl: null,
  sidebarBridge: null,
};

export function toNavRect(rect: DOMRect | NavRect): NavRect {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right,
    bottom: rect.bottom,
  };
}
