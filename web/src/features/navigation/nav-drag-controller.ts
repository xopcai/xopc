import type { PointerEvent as ReactPointerEvent } from 'react';

import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { MIN_VISIBLE_NAV_ITEMS, useNavOrderStore } from '@/stores/nav-order-store';

import {
  navDragRegistry,
  toNavRect,
  useNavDragStore,
  type NavDragSource,
  type NavDropZone,
  type NavGridSlot,
  type NavRect,
} from './nav-drag-store';

const ACTIVATION_DISTANCE_PX = 6;
const HYSTERESIS_PX = 4;
const SIDEBAR_HIT_PAD_X = 18;
const SIDEBAR_HIT_PAD_Y = 20;
const MORE_HOVER_OPEN_MS = 240;
const MORE_HOVER_CLOSE_MS = 300;
const SETTLE_DURATION_MS = 180;
const CLICK_SUPPRESS_MS = 260;
const DEFAULT_GRID_COLUMNS = 3;
const GRID_GAP_FALLBACK_PX = 6;

type SlotMetric = {
  id: string;
  top: number;
  height: number;
  centerY: number;
};

type ActiveDragSession = {
  pointerId: number;
  source: NavDragSource;
  startX: number;
  startY: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  activated: boolean;
  visibleSlots: SlotMetric[];
  rowPitch: number;
  sidebarRowWidth: number;
  sidebarRect: NavRect | null;
  moreRect: NavRect | null;
  popoverEl: HTMLElement | null;
  popoverRect: NavRect | null;
  geometryDirty: boolean;
  sourceIndex: number | null;
  overflowSlots: NavGridSlot[];
  overflowAppendSlot: NavGridSlot | null;
  overflowColumns: number;
  sourceOverflowIndex: number | null;
  activeZone: NavDropZone;
  previewIndex: number | null;
  moreAutoOpened: boolean;
  moreOpenTimer: ReturnType<typeof setTimeout> | null;
  moreCloseTimer: ReturnType<typeof setTimeout> | null;
  morePopoverMeasureRafId: number;
  rafId: number;
};

let activeSession: ActiveDragSession | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let suppressClickUntil = 0;
let windowListenersAttached = false;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function pointInRect(x: number, y: number, rect: NavRect, padX = 0, padY = 0): boolean {
  if (rect.width <= 0 && rect.height <= 0) return false;
  return (
    x >= rect.left - padX
    && x <= rect.right + padX
    && y >= rect.top - padY
    && y <= rect.bottom + padY
  );
}

function measureVisibleSlots(container: HTMLElement | null): SlotMetric[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>('[data-nav-slot-id]'))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      const height = rect.height || 36;
      return {
        id: el.dataset.navSlotId!,
        top: rect.top,
        height,
        centerY: rect.top + height / 2,
      };
    });
}

function computeRowPitch(slots: SlotMetric[]): number {
  if (slots.length >= 2) {
    const pitch = slots[1].top - slots[0].top;
    if (pitch > 20 && pitch < 80) return pitch;
  }
  if (slots.length === 1 && slots[0].height > 20) {
    return slots[0].height + 2;
  }
  return 38;
}

function measureOverflowGrid(container: HTMLElement | null): {
  slots: NavGridSlot[];
  appendSlot: NavGridSlot | null;
  columns: number;
} {
  if (!container) {
    return { slots: [], appendSlot: null, columns: DEFAULT_GRID_COLUMNS };
  }
  const gridRect = container.getBoundingClientRect();
  const slots: NavGridSlot[] = Array.from(container.querySelectorAll<HTMLElement>('[data-nav-slot-id]'))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      const width = rect.width || 84;
      const height = rect.height || 64;
      const left = rect.left;
      const top = rect.top;
      return {
        id: el.dataset.navSlotId!,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        relLeft: left - gridRect.left,
        relTop: top - gridRect.top,
        centerX: left + width / 2,
        centerY: top + height / 2,
      };
    });

  if (slots.length === 0) {
    return { slots: [], appendSlot: null, columns: DEFAULT_GRID_COLUMNS };
  }

  const firstRowTop = slots[0].relTop;
  let firstRowCount = 0;
  for (const slot of slots) {
    if (Math.abs(slot.relTop - firstRowTop) <= 4) {
      firstRowCount += 1;
    } else {
      break;
    }
  }
  const columns = slots.length > firstRowCount
    ? Math.max(1, firstRowCount)
    : DEFAULT_GRID_COLUMNS;

  const baseWidth = slots[0].width;
  const baseHeight = slots[0].height;
  const colPitch = slots.length >= 2 && Math.abs(slots[1].relTop - firstRowTop) <= 4
    ? Math.max(baseWidth, slots[1].relLeft - slots[0].relLeft)
    : baseWidth + GRID_GAP_FALLBACK_PX;
  const rowPitch = slots.length > columns
    ? Math.max(baseHeight, slots[columns].relTop - slots[0].relTop)
    : baseHeight + GRID_GAP_FALLBACK_PX;

  const appendIndex = slots.length;
  const appendRow = Math.floor(appendIndex / columns);
  const appendCol = appendIndex % columns;
  const relLeft = slots[0].relLeft + appendCol * colPitch;
  const relTop = slots[0].relTop + appendRow * rowPitch;
  const left = gridRect.left + relLeft;
  const top = gridRect.top + relTop;

  const appendSlot: NavGridSlot = {
    id: '__append__',
    left,
    top,
    width: baseWidth,
    height: baseHeight,
    right: left + baseWidth,
    bottom: top + baseHeight,
    relLeft,
    relTop,
    centerX: left + baseWidth / 2,
    centerY: top + baseHeight / 2,
  };

  return { slots, appendSlot, columns };
}

function ensureOverflowGridMeasured(session: ActiveDragSession): void {
  if (session.overflowSlots.length > 0) return;
  const measured = measureOverflowGrid(navDragRegistry.sidebarPopoverGridEl);
  if (measured.slots.length === 0) return;
  session.overflowSlots = measured.slots;
  session.overflowAppendSlot = measured.appendSlot;
  session.overflowColumns = measured.columns;
  useNavDragStore.getState().setDragView({
    overflowSlots: measured.slots,
    overflowAppendSlot: measured.appendSlot,
    overflowColumns: measured.columns,
  });
}

/**
 * Compute target slot index inside a 2D grid with border hysteresis
 * so hovering near cell gaps never oscillates between adjacent tiles.
 */
function computeGridIndexWithHysteresis(
  pointerX: number,
  pointerY: number,
  slots: NavGridSlot[],
  currentIndex: number | null,
): number {
  if (slots.length === 0) return 0;

  let bestIdx = -1;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (
      pointerX >= slot.left
      && pointerX <= slot.right
      && pointerY >= slot.top
      && pointerY <= slot.bottom
    ) {
      bestIdx = i;
      break;
    }
    const dx = pointerX - slot.centerX;
    const dy = pointerY - slot.centerY;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return 0;
  if (currentIndex === null || currentIndex === bestIdx || currentIndex < 0 || currentIndex >= slots.length) {
    return bestIdx;
  }

  const candidate = slots[bestIdx];
  const current = slots[currentIndex];
  const insideCandidateInner =
    pointerX >= candidate.left + HYSTERESIS_PX
    && pointerX <= candidate.right - HYSTERESIS_PX
    && pointerY >= candidate.top + HYSTERESIS_PX
    && pointerY <= candidate.bottom - HYSTERESIS_PX;
  if (insideCandidateInner) {
    return bestIdx;
  }

  const candDist = Math.hypot(pointerX - candidate.centerX, pointerY - candidate.centerY);
  const currDist = Math.hypot(pointerX - current.centerX, pointerY - current.centerY);
  return candDist + HYSTERESIS_PX < currDist ? bestIdx : currentIndex;
}

/**
 * Compute target slot index with a ±4px hysteresis deadzone around slot midpoints
 * so hovering near a row boundary never flickers between adjacent positions.
 */
function computeSlotIndexWithHysteresis(
  pointerY: number,
  slots: SlotMetric[],
  currentIndex: number | null,
  excludeId: string | null,
): number {
  const effectiveSlots = excludeId ? slots.filter((slot) => slot.id !== excludeId) : slots;
  if (effectiveSlots.length === 0) return 0;

  let index = 0;
  for (let i = 0; i < effectiveSlots.length; i++) {
    const mid = effectiveSlots[i].centerY;
    let threshold = mid;
    if (currentIndex !== null) {
      threshold = i >= currentIndex ? mid + HYSTERESIS_PX : mid - HYSTERESIS_PX;
    }
    if (pointerY > threshold) {
      index = i + 1;
    } else {
      break;
    }
  }
  return index;
}

function formatCopy(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? ''));
}

function applyOverlayTransform(session: ActiveDragSession): void {
  const overlay = navDragRegistry.overlayEl;
  if (!overlay) return;
  const isTileVisual =
    (session.source.kind === 'overflow' && session.activeZone !== 'sidebar-visible')
    || (session.source.kind === 'visible' && session.activeZone === 'sidebar-popover');

  let clampedOffsetX: number;
  let clampedOffsetY: number;

  if (isTileVisual) {
    const tileWidth = session.overflowSlots[0]?.width ?? session.source.originRect.width ?? 84;
    const tileHeight = session.overflowSlots[0]?.height ?? session.source.originRect.height ?? 64;
    if (session.source.kind === 'overflow') {
      clampedOffsetX = Math.max(12, Math.min(session.offsetX, tileWidth - 12));
      clampedOffsetY = Math.max(12, Math.min(session.offsetY, tileHeight - 12));
    } else {
      clampedOffsetX = tileWidth / 2;
      clampedOffsetY = tileHeight / 2;
    }
  } else {
    const targetWidth = Math.max(session.sidebarRowWidth, 140);
    const targetHeight = Math.max(session.rowPitch - 2, 36);
    if (session.source.kind === 'visible') {
      clampedOffsetX = Math.max(18, Math.min(session.offsetX, targetWidth - 20));
      clampedOffsetY = Math.max(12, Math.min(session.offsetY, targetHeight - 10));
    } else {
      clampedOffsetX = Math.max(24, Math.min(session.offsetX, targetWidth - 24));
      clampedOffsetY = targetHeight / 2;
    }
  }

  const x = session.x - clampedOffsetX;
  const y = session.y - clampedOffsetY;
  overlay.style.transition = 'none';
  overlay.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

function clearMoreTimers(session: ActiveDragSession): void {
  if (session.moreOpenTimer) {
    clearTimeout(session.moreOpenTimer);
    session.moreOpenTimer = null;
  }
  if (session.moreCloseTimer) {
    clearTimeout(session.moreCloseTimer);
    session.moreCloseTimer = null;
  }
  if (session.morePopoverMeasureRafId !== 0) {
    cancelAnimationFrame(session.morePopoverMeasureRafId);
    session.morePopoverMeasureRafId = 0;
  }
}

function scheduleMoreOpen(session: ActiveDragSession): void {
  if (session.moreCloseTimer) {
    clearTimeout(session.moreCloseTimer);
    session.moreCloseTimer = null;
  }
  const bridge = navDragRegistry.sidebarBridge;
  if (!bridge || bridge.isMoreOpen() || session.moreOpenTimer) return;
  session.moreOpenTimer = setTimeout(() => {
    session.moreOpenTimer = null;
    if (activeSession !== session || !session.activated) return;
    bridge.setMoreOpen(true);
    session.moreAutoOpened = true;
    // Radix Popper positions asynchronously; refresh the cached popover rect once settled.
    session.morePopoverMeasureRafId = requestAnimationFrame(() => {
      session.morePopoverMeasureRafId = 0;
      if (activeSession !== session || !session.activated) return;
      session.popoverEl = null;
      session.popoverRect = null;
      session.overflowSlots = [];
      session.overflowAppendSlot = null;
    });
  }, MORE_HOVER_OPEN_MS);
}

function scheduleMoreAutoClose(session: ActiveDragSession): void {
  if (session.moreOpenTimer) {
    clearTimeout(session.moreOpenTimer);
    session.moreOpenTimer = null;
  }
  if (!session.moreAutoOpened || session.moreCloseTimer) return;
  const bridge = navDragRegistry.sidebarBridge;
  if (!bridge || !bridge.isMoreOpen()) return;
  session.moreCloseTimer = setTimeout(() => {
    session.moreCloseTimer = null;
    if (activeSession !== session || !session.activated) return;
    bridge.setMoreOpen(false);
    session.moreAutoOpened = false;
  }, MORE_HOVER_CLOSE_MS);
}

function canDemoteFromVisible(): boolean {
  const bridge = navDragRegistry.sidebarBridge;
  if (!bridge) return false;
  return bridge.getVisibleIds().length > MIN_VISIBLE_NAV_ITEMS;
}

function refreshSessionGeometry(session: ActiveDragSession): void {
  session.visibleSlots = measureVisibleSlots(navDragRegistry.sidebarVisibleEl);
  session.rowPitch = computeRowPitch(session.visibleSlots);
  session.sidebarRect = navDragRegistry.sidebarVisibleEl
    ? toNavRect(navDragRegistry.sidebarVisibleEl.getBoundingClientRect())
    : null;
  session.sidebarRowWidth = session.sidebarRect && session.sidebarRect.width > 80
    ? session.sidebarRect.width
    : Math.max(session.source.originRect.width, 208);
  session.moreRect = navDragRegistry.sidebarMoreTriggerEl
    ? toNavRect(navDragRegistry.sidebarMoreTriggerEl.getBoundingClientRect())
    : null;

  const visibleIdx = session.visibleSlots.findIndex((slot) => slot.id === session.source.id);
  session.sourceIndex = session.source.kind === 'visible' && visibleIdx >= 0 ? visibleIdx : null;

  const popoverEl = navDragRegistry.sidebarPopoverEl;
  session.popoverEl = popoverEl;
  session.popoverRect = popoverEl ? toNavRect(popoverEl.getBoundingClientRect()) : null;

  const overflowMeasured = measureOverflowGrid(navDragRegistry.sidebarPopoverGridEl);
  session.overflowSlots = overflowMeasured.slots;
  session.overflowAppendSlot = overflowMeasured.appendSlot;
  session.overflowColumns = overflowMeasured.columns;
  const overflowIdx = overflowMeasured.slots.findIndex((slot) => slot.id === session.source.id);
  session.sourceOverflowIndex = session.source.kind === 'overflow' && overflowIdx >= 0 ? overflowIdx : null;
  session.geometryDirty = false;
}

function evaluatePointerTarget(session: ActiveDragSession): void {
  if (session.geometryDirty) {
    refreshSessionGeometry(session);
    useNavDragStore.getState().setDragView({
      rowPitch: session.rowPitch,
      sidebarRowWidth: session.sidebarRowWidth,
      overflowSlots: session.overflowSlots,
      overflowAppendSlot: session.overflowAppendSlot,
      overflowColumns: session.overflowColumns,
    });
  }

  const { x, y, source } = session;
  const bridge = navDragRegistry.sidebarBridge;
  const popoverOpen = Boolean(bridge?.isMoreOpen());
  let popoverRect: NavRect | null = null;
  if (popoverOpen && navDragRegistry.sidebarPopoverEl) {
    const cachedEmpty = !session.popoverRect || (session.popoverRect.width <= 0 && session.popoverRect.height <= 0);
    if (session.popoverEl !== navDragRegistry.sidebarPopoverEl || cachedEmpty) {
      session.popoverEl = navDragRegistry.sidebarPopoverEl;
      session.popoverRect = toNavRect(navDragRegistry.sidebarPopoverEl.getBoundingClientRect());
      session.overflowSlots = [];
      session.overflowAppendSlot = null;
    }
    popoverRect = session.popoverRect;
  } else if (session.popoverEl || session.popoverRect) {
    session.popoverEl = null;
    session.popoverRect = null;
    session.overflowSlots = [];
    session.overflowAppendSlot = null;
  }
  const moreRect = session.moreRect;
  const sidebarRect = session.sidebarRect;
  const effectiveSidebarBottom = sidebarRect
    ? sidebarRect.bottom + (source.kind === 'overflow' && session.activeZone === 'sidebar-visible' ? session.rowPitch : 0)
    : 0;

  let nextZone: NavDropZone = null;
  let nextIndex: number | null = null;

  // 1. "More" trigger button (checked before visible list bottom edge so dragging onto More never gets swallowed).
  if (
    source.kind === 'visible'
    && canDemoteFromVisible()
    && moreRect
    && pointInRect(x, y, moreRect, SIDEBAR_HIT_PAD_X, 4)
  ) {
    nextZone = 'sidebar-more-trigger';
    nextIndex = null;
    scheduleMoreOpen(session);
  }
  // 2. Open "More" popover (supports 2D grid reordering for overflow items and targeted demotion from visible sidebar).
  else if (
    popoverRect
    && pointInRect(x, y, popoverRect, 12, 12)
    && (source.kind === 'overflow' || (source.kind === 'visible' && canDemoteFromVisible()))
  ) {
    if (session.moreCloseTimer) {
      clearTimeout(session.moreCloseTimer);
      session.moreCloseTimer = null;
    }
    ensureOverflowGridMeasured(session);
    const filtered = Boolean(bridge?.isMoreFiltered());

    if (source.kind === 'overflow') {
      if (!filtered && session.overflowSlots.length > 0) {
        nextZone = 'sidebar-popover';
        const prevIdx =
          session.activeZone === 'sidebar-popover'
            ? session.previewIndex
            : session.sourceOverflowIndex;
        nextIndex = computeGridIndexWithHysteresis(x, y, session.overflowSlots, prevIdx);
      } else {
        nextZone = null;
        nextIndex = null;
      }
    } else {
      nextZone = 'sidebar-popover';
      if (!filtered && session.overflowSlots.length > 0) {
        const candidates = session.overflowAppendSlot
          ? [...session.overflowSlots, session.overflowAppendSlot]
          : session.overflowSlots;
        const prevIdx = session.activeZone === 'sidebar-popover' ? session.previewIndex : null;
        nextIndex = computeGridIndexWithHysteresis(x, y, candidates, prevIdx);
      } else {
        nextIndex = null;
      }
    }
  }
  // 3. Visible sidebar list (generous top/side hit padding; tight bottom edge when More sits right below).
  else if (
    sidebarRect
    && sidebarRect.width > 0
    && x >= sidebarRect.left - SIDEBAR_HIT_PAD_X
    && x <= sidebarRect.right + SIDEBAR_HIT_PAD_X
    && y >= sidebarRect.top - SIDEBAR_HIT_PAD_Y
    && y <= effectiveSidebarBottom + (moreRect ? 2 : SIDEBAR_HIT_PAD_Y)
  ) {
    nextZone = 'sidebar-visible';
    const excludeId = source.kind === 'visible' ? source.id : null;
    const prevIdx = session.activeZone === 'sidebar-visible' ? session.previewIndex : null;
    nextIndex = computeSlotIndexWithHysteresis(y, session.visibleSlots, prevIdx, excludeId);
    scheduleMoreAutoClose(session);
  } else {
    nextZone = null;
    nextIndex = null;
    scheduleMoreAutoClose(session);
  }

  if (nextZone !== session.activeZone || nextIndex !== session.previewIndex) {
    session.activeZone = nextZone;
    session.previewIndex = nextIndex;
    useNavDragStore.getState().setDragView({
      activeZone: nextZone,
      previewIndex: nextIndex,
    });
  }
}

function cleanupSession(session: ActiveDragSession, closeMore = false): void {
  cancelAnimationFrame(session.rafId);
  clearMoreTimers(session);
  if (session.activated && (closeMore || session.moreAutoOpened)) {
    navDragRegistry.sidebarBridge?.setMoreOpen(false);
  }
  if (activeSession === session) {
    activeSession = null;
  }
}

export function finalizeSettleImmediately(): void {
  if (settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
  if (useNavDragStore.getState().phase !== 'idle') {
    useNavDragStore.getState().resetDragView();
  }
}

function animateOverlayToRect(
  targetRect: NavRect,
  durationMs: number,
  options?: { fadeOut?: boolean; scale?: number },
): void {
  const overlay = navDragRegistry.overlayEl;
  const card = navDragRegistry.overlayCardEl;
  if (!overlay) return;
  const scale = options?.scale ?? 1;
  const fadeOut = options?.fadeOut ?? false;

  if (durationMs <= 0) {
    overlay.style.transition = 'none';
    overlay.style.transform = `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`;
    if (card) {
      card.style.transition = 'none';
      if (targetRect.width > 0) card.style.width = `${targetRect.width}px`;
      card.style.transform = `scale(${scale})`;
      card.style.opacity = fadeOut ? '0' : '1';
    }
    return;
  }

  overlay.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
  overlay.style.transform = `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`;
  if (card) {
    card.style.transition =
      `width ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), `
      + `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), `
      + `opacity ${durationMs}ms ease-out`;
    if (targetRect.width > 0) {
      card.style.width = `${targetRect.width}px`;
    }
    card.style.transform = `scale(${scale})`;
    if (fadeOut) {
      card.style.opacity = '0';
    }
  }
}

function settleOntoSlot(itemId: string, tuckIntoMore: boolean, settleMs: number): void {
  const dragStore = useNavDragStore.getState();
  if (settleMs === 0) {
    dragStore.resetDragView();
    return;
  }
  dragStore.setDragView({
    phase: 'settling',
    activeZone: null,
    previewIndex: null,
    settlingHiddenId: tuckIntoMore ? null : itemId,
    settlingHiddenZone: tuckIntoMore ? null : 'visible',
  });

  requestAnimationFrame(() => {
    const slotEl = !tuckIntoMore
      ? Array.from(navDragRegistry.sidebarVisibleEl?.querySelectorAll<HTMLElement>('[data-nav-slot-id]') ?? [])
          .find((el) => el.dataset.navSlotId === itemId) ?? null
      : null;
    const targetEl = tuckIntoMore ? navDragRegistry.sidebarMoreTriggerEl : slotEl;
    if (targetEl) {
      const targetRect = toNavRect(targetEl.getBoundingClientRect());
      animateOverlayToRect(targetRect, settleMs, {
        fadeOut: tuckIntoMore,
        scale: tuckIntoMore ? 0.92 : 1,
      });
    }
  });

  settleTimer = setTimeout(() => {
    settleTimer = null;
    useNavDragStore.getState().resetDragView();
  }, settleMs + 15);
}

function settleOntoOverflowSlot(itemId: string, settleMs: number): void {
  const dragStore = useNavDragStore.getState();
  if (settleMs === 0) {
    dragStore.resetDragView();
    return;
  }
  dragStore.setDragView({
    phase: 'settling',
    activeZone: 'sidebar-popover',
    previewIndex: null,
    settlingHiddenId: itemId,
    settlingHiddenZone: 'overflow',
  });

  requestAnimationFrame(() => {
    const slotEl =
      Array.from(navDragRegistry.sidebarPopoverGridEl?.querySelectorAll<HTMLElement>('[data-nav-slot-id]') ?? [])
        .find((el) => el.dataset.navSlotId === itemId) ?? null;
    if (slotEl) {
      const targetRect = toNavRect(slotEl.getBoundingClientRect());
      animateOverlayToRect(targetRect, settleMs, { scale: 1 });
    }
  });

  settleTimer = setTimeout(() => {
    settleTimer = null;
    useNavDragStore.getState().resetDragView();
  }, settleMs + 15);
}

function finishDrag(commit: boolean): void {
  const session = activeSession;
  if (!session) return;

  if (!session.activated) {
    cleanupSession(session, false);
    return;
  }

  suppressClickUntil = performance.now() + CLICK_SUPPRESS_MS;
  const { source, activeZone, previewIndex } = session;
  const bridge = navDragRegistry.sidebarBridge;
  const reduced = prefersReducedMotion();
  const settleMs = reduced ? 0 : SETTLE_DURATION_MS;
  const language = useLocaleStore.getState().language;
  const copy = messages(language).productNavigation;

  const navStore = useNavOrderStore.getState();
  const dragStore = useNavDragStore.getState();

  // Case 1: Drop into visible left sidebar (reorder visible or promote from More).
  if (commit && bridge && activeZone === 'sidebar-visible') {
    const orderedIds = bridge.getOrderedIds();
    const visibleLimit = bridge.getVisibleLimit();
    const insertIndex = previewIndex ?? bridge.getVisibleIds().length;

    cleanupSession(session, source.kind === 'overflow');
    navStore.moveToVisibleAt(source.id, insertIndex, orderedIds, {
      fromOverflow: source.kind === 'overflow',
      visibleLimit,
    });
    dragStore.announce(formatCopy(copy.navReorderedAria, {
      label: source.label,
      position: insertIndex + 1,
    }));
    settleOntoSlot(source.id, false, settleMs);
    return;
  }

  // Case 2a: Reorder an overflow tile inside the open "More" 2D grid (live persistence, keep popover open).
  if (
    commit
    && bridge
    && source.kind === 'overflow'
    && activeZone === 'sidebar-popover'
    && previewIndex !== null
    && previewIndex !== session.sourceOverflowIndex
  ) {
    const orderedIds = bridge.getOrderedIds();
    const visibleLimit = bridge.getVisibleLimit();

    cleanupSession(session, false);
    navStore.moveToOverflow(source.id, orderedIds, {
      fromVisible: false,
      visibleLimit,
      overflowInsertIndex: previewIndex,
    });
    dragStore.announce(formatCopy(copy.navReorderedAria, {
      label: source.label,
      position: previewIndex + 1,
    }));
    settleOntoOverflowSlot(source.id, settleMs);
    return;
  }

  // Case 2b: Drop a visible item onto "More" trigger or open "More" grid.
  if (
    commit
    && bridge
    && source.kind === 'visible'
    && (activeZone === 'sidebar-more-trigger' || activeZone === 'sidebar-popover')
    && canDemoteFromVisible()
  ) {
    const orderedIds = bridge.getOrderedIds();
    const visibleLimit = bridge.getVisibleLimit();
    const targetOverflowIndex =
      activeZone === 'sidebar-popover' && previewIndex !== null
        ? previewIndex
        : undefined;

    cleanupSession(session, true);
    navStore.moveToOverflow(source.id, orderedIds, {
      fromVisible: true,
      visibleLimit,
      overflowInsertIndex: targetOverflowIndex,
    });
    dragStore.announce(formatCopy(copy.navMovedToMoreAria, { label: source.label }));
    settleOntoSlot(source.id, true, settleMs);
    return;
  }

  // Case 3: Cancelled or dropped outside valid zones — spring smoothly back to origin.
  cleanupSession(session, false);
  dragStore.setDragView({
    phase: 'settling',
    activeZone: null,
    previewIndex: null,
    settlingHiddenId: null,
    settlingHiddenZone: null,
  });
  if (settleMs === 0) {
    dragStore.resetDragView();
    return;
  }
  requestAnimationFrame(() => {
    animateOverlayToRect(source.originRect, settleMs, { scale: 1 });
  });
  settleTimer = setTimeout(() => {
    settleTimer = null;
    useNavDragStore.getState().resetDragView();
  }, settleMs + 15);
}

function handleWindowPointerMove(event: PointerEvent): void {
  const session = activeSession;
  if (!session || event.pointerId !== session.pointerId) return;

  session.x = event.clientX;
  session.y = event.clientY;

  if (!session.activated) {
    const dist = Math.hypot(session.x - session.startX, session.y - session.startY);
    if (dist < ACTIVATION_DISTANCE_PX) return;

    session.activated = true;
    event.preventDefault();
    // Measure all DOM geometry in one read pass before any store updates or DOM writes.
    refreshSessionGeometry(session);
    window.getSelection?.()?.removeAllRanges?.();

    useNavDragStore.getState().setDragView({
      phase: 'dragging',
      source: session.source,
      sourceIndex: session.sourceIndex,
      sourceOverflowIndex: session.sourceOverflowIndex,
      rowPitch: session.rowPitch,
      sidebarRowWidth: session.sidebarRowWidth,
      overflowSlots: session.overflowSlots,
      overflowAppendSlot: session.overflowAppendSlot,
      overflowColumns: session.overflowColumns,
      settlingHiddenId: null,
      settlingHiddenZone: null,
    });

    evaluatePointerTarget(session);
    session.rafId = requestAnimationFrame(() => {
      session.rafId = 0;
      if (activeSession === session) {
        applyOverlayTransform(session);
      }
    });
    return;
  }

  event.preventDefault();
  evaluatePointerTarget(session);
  if (session.rafId === 0) {
    session.rafId = requestAnimationFrame(() => {
      session.rafId = 0;
      if (activeSession === session) {
        applyOverlayTransform(session);
      }
    });
  }
}

function handleWindowPointerUp(event: PointerEvent): void {
  const session = activeSession;
  if (!session || event.pointerId !== session.pointerId) return;
  finishDrag(true);
}

function handleWindowPointerCancel(event: PointerEvent): void {
  const session = activeSession;
  if (!session || event.pointerId !== session.pointerId) return;
  finishDrag(false);
}

function handleWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && activeSession) {
    event.preventDefault();
    finishDrag(false);
  }
}

function handleWindowBlur(): void {
  if (activeSession) {
    finishDrag(false);
  }
}

function handleWindowClickCapture(event: MouseEvent): void {
  if (performance.now() >= suppressClickUntil) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('[data-nav-slot-id]')) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function handleWindowGeometryChange(event: Event): void {
  const session = activeSession;
  if (!session || !session.activated) return;
  if (event.type === 'scroll') {
    const target = event.target;
    if (
      target !== window
      && target !== document
      && (!(target instanceof Node)
        || (
          (!navDragRegistry.sidebarVisibleEl || !target.contains(navDragRegistry.sidebarVisibleEl))
          && (!navDragRegistry.sidebarPopoverEl || !target.contains(navDragRegistry.sidebarPopoverEl))
        ))
    ) {
      return;
    }
  }
  session.geometryDirty = true;
}

function ensureWindowListeners(): void {
  if (windowListenersAttached || typeof window === 'undefined') return;
  windowListenersAttached = true;
  window.addEventListener('pointermove', handleWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', handleWindowPointerUp);
  window.addEventListener('pointercancel', handleWindowPointerCancel);
  window.addEventListener('keydown', handleWindowKeyDown);
  window.addEventListener('blur', handleWindowBlur);
  window.addEventListener('click', handleWindowClickCapture, true);
  window.addEventListener('scroll', handleWindowGeometryChange, { capture: true, passive: true });
  window.addEventListener('resize', handleWindowGeometryChange, { passive: true });
}

/**
 * Start tracking a potential navigation pointer drag.
 * Releasing within the 6px threshold preserves normal click navigation.
 */
export function beginNavPointerDrag(
  event: ReactPointerEvent<HTMLElement>,
  source: Omit<NavDragSource, 'originRect'>,
): void {
  if (event.button !== 0) return;
  if (event.pointerType === 'touch') return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  finalizeSettleImmediately();
  if (activeSession) {
    cleanupSession(activeSession, false);
  }

  ensureWindowListeners();

  const originRect = toNavRect(event.currentTarget.getBoundingClientRect());
  activeSession = {
    pointerId: event.pointerId,
    source: { ...source, originRect },
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    offsetX: event.clientX - originRect.left,
    offsetY: event.clientY - originRect.top,
    activated: false,
    visibleSlots: [],
    rowPitch: 38,
    sidebarRowWidth: 208,
    sidebarRect: null,
    moreRect: null,
    popoverEl: null,
    popoverRect: null,
    geometryDirty: false,
    sourceIndex: null,
    overflowSlots: [],
    overflowAppendSlot: null,
    overflowColumns: DEFAULT_GRID_COLUMNS,
    sourceOverflowIndex: null,
    activeZone: null,
    previewIndex: null,
    moreAutoOpened: false,
    moreOpenTimer: null,
    moreCloseTimer: null,
    morePopoverMeasureRafId: 0,
    rafId: 0,
  };
}

export function isNavClickSuppressed(): boolean {
  return performance.now() < suppressClickUntil;
}

/** Test utility to reset global drag controller state cleanly between tests. */
export function resetNavDragForTests(): void {
  if (activeSession) {
    cleanupSession(activeSession, false);
  }
  finalizeSettleImmediately();
  suppressClickUntil = 0;
  useNavDragStore.setState({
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
    overflowColumns: DEFAULT_GRID_COLUMNS,
    settlingHiddenId: null,
    settlingHiddenZone: null,
    announcement: '',
  });
}
