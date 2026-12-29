const ANCHOR_ROW_SELECTOR = '[data-chat-message-row], [data-chat-timeline-entry]';
const PREPEND_SETTLE_MAX_FRAMES = 8;
const PREPEND_SETTLE_QUIET_FRAMES = 2;

export interface VirtualReadingAnchorState {
  key: string;
  row: HTMLElement;
  /** Document-space Y offset of the anchor row's content top inside the scroll container. */
  docOffset: number;
}

export interface VirtualReadingAnchorController {
  setFollowing: (following: boolean) => void;
  onViewportScroll: () => void;
  lockRow: (row: HTMLElement | null) => void;
  resetAnchor: () => void;
  onPrepend: () => void;
  reconcile: () => void;
  dispose: () => void;
}

function rowAnchorKey(row: HTMLElement): string | null {
  return row.dataset.messageRenderKey
    ?? row.dataset.clientSubmissionId
    ?? row.dataset.chatTimelineEntry
    ?? null;
}

/**
 * Measure the content top of a chat row, skipping a leading time separator so
 * prepending older messages that remove the separator never shifts the bubble.
 */
export function chatRowContentTop(row: HTMLElement): number {
  const content = row.querySelector('[data-chat-time-separator]')?.nextElementSibling ?? row;
  return content.getBoundingClientRect().top;
}

function findVisibleAnchorRow(parent: HTMLElement): HTMLElement | null {
  const rows = parent.querySelectorAll<HTMLElement>(ANCHOR_ROW_SELECTOR);
  if (!rows.length) return null;

  const bounds = parent.getBoundingClientRect();
  const viewportTop = bounds.top;
  const viewportBottom = bounds.height > 0 ? bounds.bottom : bounds.top + parent.clientHeight;

  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].getBoundingClientRect().bottom <= viewportTop) low = mid + 1;
    else high = mid;
  }

  const viewportHeight = Math.max(0, viewportBottom - viewportTop);
  const preferNextCutoff = viewportTop + Math.min(120, viewportHeight * 0.25);

  let candidate: HTMLElement | null = null;
  let candidateBottom = 0;
  for (let i = low; i < rows.length; i++) {
    const row = rows[i];
    const rect = row.getBoundingClientRect();
    if (rect.top >= viewportBottom) break;
    if (rect.bottom <= viewportTop) continue;
    if (!rowAnchorKey(row)) continue;
    if (rect.top >= viewportTop - 1) {
      if (!candidate || candidateBottom <= preferNextCutoff) return row;
      return candidate;
    }
    if (!candidate) {
      candidate = row;
      candidateBottom = rect.bottom;
    }
  }
  return candidate;
}

function captureAnchorForRow(parent: HTMLElement, row: HTMLElement | null): VirtualReadingAnchorState | null {
  if (!row || !parent.contains(row)) return null;
  const key = rowAnchorKey(row);
  if (!key) return null;
  const parentTop = parent.getBoundingClientRect().top;
  return {
    key,
    row,
    docOffset: chatRowContentTop(row) - parentTop + parent.scrollTop,
  };
}

/**
 * Owns reading-mode scroll anchoring for virtualized chat lists.
 *
 * Virtuoso's built-in upward scrolling compensation (`sr`) has several gaps in
 * custom-scroll-parent chat viewports:
 * 1. Bottom dock padding keeps Virtuoso's internal `isAtBottom` true for the
 *    first ~180–300px of upward scrolling, suppressing all upward compensation.
 * 2. Once item `0` enters the top overscan, Virtuoso explicitly skips
 *    compensation (`p[0].originalIndex === 0 && x[0].originalIndex === 0`).
 * 3. Virtuoso resets `scrollDirection` to `"none"` after 50ms (dropping slow
 *    renders and async image/code/diagram resizes) and flips it to `"down"` on
 *    any external `scrollTop` write.
 * 4. Virtuoso compensates on total list height change (`O - B`), so a shrink
 *    *below* the viewport while scrolling up wrongly calls `scrollBy(-N)`.
 * 5. History prepends disable Virtuoso's upward compensation during
 *    `recalcInProgress` while estimating prepended rows from `sizes.lastSize`.
 *
 * By tracking a visible anchor row's document-space offset (`docOffset`) and
 * subtracting any actual `scrollBy` delta Virtuoso already applied, we absorb
 * every uncompensated layout shift above the reading line and undo any wrongful
 * `scrollBy` — while preserving 100% of concurrent user wheel/touch scrolling
 * and never double-compensating.
 */
export function createVirtualReadingAnchor(
  parent: HTMLElement,
  options?: {
    onScrollAdjusted?: (delta: number) => void;
  },
): VirtualReadingAnchorController {
  let following = true;
  let anchor: VirtualReadingAnchorState | null = null;
  let virtuosoScrollByDelta = 0;
  let reconciling = false;
  let microtaskScheduled = false;
  let prependFrame: number | null = null;
  let disposed = false;

  let observedScroller: HTMLElement | null = null;
  let observedItemList: HTMLElement | null = null;
  let observedBanners: HTMLElement | null = null;

  const resolveAnchorRow = (current: VirtualReadingAnchorState): HTMLElement | null => {
    if (parent.contains(current.row) && rowAnchorKey(current.row) === current.key) {
      return current.row;
    }
    for (const candidate of parent.querySelectorAll<HTMLElement>(ANCHOR_ROW_SELECTOR)) {
      if (rowAnchorKey(candidate) === current.key) return candidate;
    }
    return null;
  };

  const captureAnchor = (): VirtualReadingAnchorState | null => (
    captureAnchorForRow(parent, findVisibleAnchorRow(parent))
  );

  const cancelPrependSettle = () => {
    if (prependFrame !== null) {
      cancelAnimationFrame(prependFrame);
      prependFrame = null;
    }
  };

  const applyReconcile = (): boolean => {
    if (disposed || following || reconciling) return false;
    reconciling = true;
    try {
      syncObservedTargets();
      if (!anchor) {
        virtuosoScrollByDelta = 0;
        anchor = captureAnchor();
        return false;
      }
      const row = resolveAnchorRow(anchor);
      if (!row) {
        virtuosoScrollByDelta = 0;
        anchor = captureAnchor();
        return false;
      }
      anchor.row = row;
      const parentTop = parent.getBoundingClientRect().top;
      const currentDocOffset = chatRowContentTop(row) - parentTop + parent.scrollTop;
      const layoutShift = currentDocOffset - anchor.docOffset;
      const consumedVirtuosoDelta = virtuosoScrollByDelta;
      virtuosoScrollByDelta = 0;
      const correction = layoutShift - consumedVirtuosoDelta;

      if (Math.abs(correction) > 0.5) {
        const before = parent.scrollTop;
        parent.scrollTop = before + correction;
        const applied = parent.scrollTop - before;
        if (correction > 0 && applied < correction - 0.5) {
          // Temporarily clamped at maxScrollTop before Virtuoso commits the new
          // scroller height. Leave the unapplied residual in docOffset so the
          // immediately following height commit completes the adjustment.
          anchor.docOffset += applied + consumedVirtuosoDelta;
        } else {
          anchor.docOffset = currentDocOffset;
        }
        if (Math.abs(applied) > 0.5) {
          options?.onScrollAdjusted?.(applied);
          return true;
        }
      } else {
        anchor.docOffset = currentDocOffset;
      }
      return false;
    } finally {
      reconciling = false;
    }
  };

  const scheduleMicrotaskReconcile = () => {
    if (microtaskScheduled || disposed) return;
    microtaskScheduled = true;
    queueMicrotask(() => {
      microtaskScheduled = false;
      applyReconcile();
    });
  };

  const mutationObserver = typeof MutationObserver !== 'undefined'
    ? new MutationObserver(() => {
        applyReconcile();
      })
    : null;

  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        applyReconcile();
      })
    : null;

  const disconnectObservers = () => {
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    observedScroller = null;
    observedItemList = null;
    observedBanners = null;
  };

  const syncObservedTargets = () => {
    if (disposed || following) return;
    const scroller = parent.querySelector<HTMLElement>('[data-virtuoso-scroller]');
    const itemList = parent.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
    const banners = parent.querySelector<HTMLElement>(':scope > [data-chat-viewport-banners]');
    const fallbackList = scroller || itemList ? null : parent.querySelector<HTMLElement>('[data-chat-virtualized]');
    const nextItemList = itemList ?? fallbackList;

    if (
      scroller === observedScroller
      && nextItemList === observedItemList
      && banners === observedBanners
    ) {
      return;
    }

    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    observedScroller = scroller;
    observedItemList = nextItemList;
    observedBanners = banners;

    if (scroller) {
      mutationObserver?.observe(scroller, { attributes: true, attributeFilter: ['style'] });
    }
    if (nextItemList) {
      mutationObserver?.observe(nextItemList, {
        childList: true,
        attributes: true,
        attributeFilter: ['style'],
      });
      resizeObserver?.observe(nextItemList);
    }
    if (banners) {
      resizeObserver?.observe(banners);
    }
  };

  // Track Virtuoso's own `customScrollParent.scrollBy(...)` calls so we never
  // double-compensate when Virtuoso succeeds and immediately undo wrongful
  // `scrollBy` calls (e.g. shrinks below the viewport while scrolling up).
  const ownScrollByDescriptor = Object.getOwnPropertyDescriptor(parent, 'scrollBy');
  const originalScrollBy = typeof parent.scrollBy === 'function' ? parent.scrollBy : null;
  if (originalScrollBy) {
    Object.defineProperty(parent, 'scrollBy', {
      configurable: true,
      writable: true,
      value: function trackedScrollBy(this: HTMLElement, ...args: unknown[]) {
        const before = parent.scrollTop;
        const result = (originalScrollBy as (...a: unknown[]) => unknown).apply(this, args);
        if (!disposed && !following && !reconciling) {
          const actual = parent.scrollTop - before;
          if (Math.abs(actual) > 0.01) {
            virtuosoScrollByDelta += actual;
            scheduleMicrotaskReconcile();
          }
        }
        return result;
      },
    });
  }

  return {
    setFollowing(next: boolean) {
      if (disposed) return;
      if (following === next) {
        if (!next && !anchor) {
          syncObservedTargets();
          anchor = captureAnchor();
        }
        return;
      }
      following = next;
      virtuosoScrollByDelta = 0;
      cancelPrependSettle();
      if (next) {
        anchor = null;
        disconnectObservers();
      } else {
        syncObservedTargets();
        anchor = captureAnchor();
      }
    },

    onViewportScroll() {
      if (disposed || following) return;
      if (anchor) {
        applyReconcile();
      }
      syncObservedTargets();
      anchor = captureAnchor();
    },

    lockRow(row: HTMLElement | null) {
      if (disposed || following) return;
      virtuosoScrollByDelta = 0;
      syncObservedTargets();
      anchor = captureAnchorForRow(parent, row) ?? captureAnchor();
    },

    resetAnchor() {
      if (disposed) return;
      virtuosoScrollByDelta = 0;
      cancelPrependSettle();
      if (following) {
        anchor = null;
        return;
      }
      syncObservedTargets();
      anchor = captureAnchor();
    },

    onPrepend() {
      if (disposed || following) return;
      syncObservedTargets();
      if (!anchor) {
        anchor = captureAnchor();
        return;
      }
      applyReconcile();
      cancelPrependSettle();
      let remaining = PREPEND_SETTLE_MAX_FRAMES;
      let quiet = 0;
      const settle = () => {
        prependFrame = null;
        if (disposed || following) return;
        const adjusted = applyReconcile();
        quiet = adjusted ? 0 : quiet + 1;
        if (--remaining > 0 && quiet < PREPEND_SETTLE_QUIET_FRAMES) {
          prependFrame = requestAnimationFrame(settle);
        }
      };
      prependFrame = requestAnimationFrame(settle);
    },

    reconcile() {
      applyReconcile();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      cancelPrependSettle();
      disconnectObservers();
      if (originalScrollBy) {
        if (ownScrollByDescriptor) {
          Object.defineProperty(parent, 'scrollBy', ownScrollByDescriptor);
        } else {
          delete (parent as Partial<HTMLElement>).scrollBy;
        }
      }
    },
  };
}
