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

export type NavGridSlot = NavRect & {
  id: string;
  relLeft: number;
  relTop: number;
  centerX: number;
  centerY: number;
};

export type NavDragSourceKind = 'visible' | 'overflow';

export type NavDragSource = {
  kind: NavDragSourceKind;
  id: string;
  label: string;
  Icon: LucideIcon;
  isCustomApp?: boolean;
  iconUrl?: string;
  monogram?: string;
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
  isMoreFiltered: () => boolean;
};

export type NavDragStoreState = {
  phase: 'idle' | 'dragging' | 'settling';
  source: NavDragSource | null;
  activeZone: NavDropZone;
  /** Target insertion index within the active list or 2D overflow grid. */
  previewIndex: number | null;
  /** Index of the dragged item within the visible list when source.kind === 'visible'. */
  sourceIndex: number | null;
  /** Index of the dragged item within the overflow grid when source.kind === 'overflow'. */
  sourceOverflowIndex: number | null;
  /** Measured row pitch (height + gap) in px for GPU sibling displacement. */
  rowPitch: number;
  /** Measured row width in px for the floating overlay. */
  sidebarRowWidth: number;
  /** Measured 2D grid slots in the More popover for live sibling displacement. */
  overflowSlots: NavGridSlot[];
  /** Virtual append slot after the last overflow tile when demoting from the visible sidebar. */
  overflowAppendSlot: NavGridSlot | null;
  /** Number of columns measured in the More grid. */
  overflowColumns: number;
  /** Real DOM item kept at opacity: 0 during the settle flight for zero-flicker handoff. */
  settlingHiddenId: string | null;
  /** Which zone owns the currently settling hidden element. */
  settlingHiddenZone: NavDragSourceKind | null;
  /** Live region text for screen readers. */
  announcement: string;

  setDragView: (patch: Partial<Pick<
    NavDragStoreState,
    | 'phase'
    | 'source'
    | 'activeZone'
    | 'previewIndex'
    | 'sourceIndex'
    | 'sourceOverflowIndex'
    | 'rowPitch'
    | 'sidebarRowWidth'
    | 'overflowSlots'
    | 'overflowAppendSlot'
    | 'overflowColumns'
    | 'settlingHiddenId'
    | 'settlingHiddenZone'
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
  sourceOverflowIndex: null,
  rowPitch: 38,
  sidebarRowWidth: 208,
  overflowSlots: [],
  overflowAppendSlot: null,
  overflowColumns: 3,
  settlingHiddenId: null,
  settlingHiddenZone: null,
  announcement: '',

  setDragView: (patch) => set(patch),
  resetDragView: () =>
    set({
      phase: 'idle',
      source: null,
      activeZone: null,
      previewIndex: null,
      sourceIndex: null,
      sourceOverflowIndex: null,
      overflowSlots: [],
      overflowAppendSlot: null,
      settlingHiddenId: null,
      settlingHiddenZone: null,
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
  sidebarPopoverGridEl: HTMLElement | null;
  overlayEl: HTMLElement | null;
  overlayCardEl: HTMLElement | null;
  sidebarBridge: NavSidebarBridge | null;
} = {
  sidebarVisibleEl: null,
  sidebarMoreTriggerEl: null,
  sidebarPopoverEl: null,
  sidebarPopoverGridEl: null,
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
