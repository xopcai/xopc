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
  sourceIndex: number | null;
  activeZone: NavDropZone;
  previewIndex: number | null;
  moreAutoOpened: boolean;
  moreOpenTimer: ReturnType<typeof setTimeout> | null;
  moreCloseTimer: ReturnType<typeof setTimeout> | null;
  rafId: number;
  prevCursor: string;
  prevUserSelect: string;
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
  const targetWidth = Math.max(session.sidebarRowWidth, session.source.originRect.width, 140);
  const clampedOffsetX = Math.max(18, Math.min(session.offsetX, targetWidth - 20));
  const clampedOffsetY = Math.max(12, Math.min(session.offsetY, Math.max(session.source.originRect.height, 36) - 10));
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

function evaluatePointerTarget(session: ActiveDragSession): void {
  const { x, y, source } = session;
  const bridge = navDragRegistry.sidebarBridge;
  const popoverOpen = Boolean(bridge?.isMoreOpen());
  const popoverRect = popoverOpen && navDragRegistry.sidebarPopoverEl
    ? toNavRect(navDragRegistry.sidebarPopoverEl.getBoundingClientRect())
    : null;
  const moreRect = navDragRegistry.sidebarMoreTriggerEl
    ? toNavRect(navDragRegistry.sidebarMoreTriggerEl.getBoundingClientRect())
    : null;
  const sidebarRect = navDragRegistry.sidebarVisibleEl
    ? toNavRect(navDragRegistry.sidebarVisibleEl.getBoundingClientRect())
    : null;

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
  // 2. Open "More" popover (accepts visible items to demote into More).
  else if (
    source.kind === 'visible'
    && canDemoteFromVisible()
    && popoverRect
    && pointInRect(x, y, popoverRect, 12, 12)
  ) {
    if (session.moreCloseTimer) {
      clearTimeout(session.moreCloseTimer);
      session.moreCloseTimer = null;
    }
    nextZone = 'sidebar-popover';
    nextIndex = null;
  }
  // 3. Visible sidebar list (generous top/side hit padding; tight bottom edge when More sits right below).
  else if (
    sidebarRect
    && sidebarRect.width > 0
    && x >= sidebarRect.left - SIDEBAR_HIT_PAD_X
    && x <= sidebarRect.right + SIDEBAR_HIT_PAD_X
    && y >= sidebarRect.top - SIDEBAR_HIT_PAD_Y
    && y <= sidebarRect.bottom + (moreRect ? 2 : SIDEBAR_HIT_PAD_Y)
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
  if (session.activated) {
    document.body.style.cursor = session.prevCursor;
    document.body.style.userSelect = session.prevUserSelect;
    if (closeMore || session.moreAutoOpened) {
      navDragRegistry.sidebarBridge?.setMoreOpen(false);
    }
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

  // Case 2: Drop a visible item onto "More" trigger or open "More" popover.
  if (
    commit
    && bridge
    && source.kind === 'visible'
    && (activeZone === 'sidebar-more-trigger' || activeZone === 'sidebar-popover')
    && canDemoteFromVisible()
  ) {
    const orderedIds = bridge.getOrderedIds();
    const visibleLimit = bridge.getVisibleLimit();

    cleanupSession(session, true);
    navStore.moveToOverflow(source.id, orderedIds, {
      fromVisible: true,
      visibleLimit,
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
    window.getSelection?.()?.removeAllRanges?.();
    session.prevCursor = document.body.style.cursor;
    session.prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    session.visibleSlots = measureVisibleSlots(navDragRegistry.sidebarVisibleEl);
    session.rowPitch = computeRowPitch(session.visibleSlots);
    const sidebarRect = navDragRegistry.sidebarVisibleEl?.getBoundingClientRect();
    session.sidebarRowWidth = sidebarRect && sidebarRect.width > 80
      ? sidebarRect.width
      : Math.max(session.source.originRect.width, 208);

    const visibleIdx = session.visibleSlots.findIndex((slot) => slot.id === session.source.id);
    session.sourceIndex = session.source.kind === 'visible' && visibleIdx >= 0 ? visibleIdx : null;

    useNavDragStore.getState().setDragView({
      phase: 'dragging',
      source: session.source,
      sourceIndex: session.sourceIndex,
      rowPitch: session.rowPitch,
      sidebarRowWidth: session.sidebarRowWidth,
      settlingHiddenId: null,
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

function ensureWindowListeners(): void {
  if (windowListenersAttached || typeof window === 'undefined') return;
  windowListenersAttached = true;
  window.addEventListener('pointermove', handleWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', handleWindowPointerUp);
  window.addEventListener('pointercancel', handleWindowPointerCancel);
  window.addEventListener('keydown', handleWindowKeyDown);
  window.addEventListener('blur', handleWindowBlur);
  window.addEventListener('click', handleWindowClickCapture, true);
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
    sourceIndex: null,
    activeZone: null,
    previewIndex: null,
    moreAutoOpened: false,
    moreOpenTimer: null,
    moreCloseTimer: null,
    rafId: 0,
    prevCursor: '',
    prevUserSelect: '',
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
    rowPitch: 38,
    sidebarRowWidth: 208,
    settlingHiddenId: null,
    announcement: '',
  });
}
