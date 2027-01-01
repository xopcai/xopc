import {
  CHAT_VIRTUAL_ANCHOR_ADJUSTED_EVENT,
  CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT,
  chatVirtualScroll,
} from './chat-virtual-scroll';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

import {
  CHAT_SCROLL_NEAR_BOTTOM_PX,
  chatScrollDistanceFromBottom,
  isNearChatBottom,
  scrollChatToBottomWithMomentum,
  scrollChatToEnd,
} from '@/features/chat/scroll/chat-scroll-geometry';
import type { Message } from '@/features/chat/messages/messages.types';
import { readChatScrollAnchor, restoreChatScrollAnchor, takeLinkedChatPosition, type ChatScrollAnchor } from './chat-scroll-anchor';

/** Window after a tail shrink or virtualizer mount during which layout clamps cannot pause following. */
const TAIL_COLLAPSE_SETTLE_MS = 160;

/**
 * Returns true while an inner disclosure (`ChatHeightMotion`) is actively owning
 * frame-by-frame height transitions inside the viewport.
 */
function hasActiveLocalHeightMotion(el: HTMLElement): boolean {
  return el.querySelector('[data-local-height-motion="true"]') !== null;
}

/** Standard WheelEvent deltaY is already OS-adjusted (including macOS Natural Scrolling). */
function wheelDeltaImpliesTowardOlderMessages(e: WheelEvent): boolean {
  return e.deltaY < 0;
}

function sameMessageRow(a: Message | undefined, b: Message | undefined): boolean {
  if (!a || !b || a.role !== b.role) return false;
  if (a === b) return true;
  if (a.renderKey && b.renderKey) return a.renderKey === b.renderKey;
  if (a.clientSubmissionId && b.clientSubmissionId) return a.clientSubmissionId === b.clientSubmissionId;
  return a.timestamp != null && a.timestamp === b.timestamp && a.turnId === b.turnId;
}

export interface UseChatScrollViewportArgs {
  hasToken: boolean;
  linkedOriginPath?: string;
  showSessionLoading: boolean;
  conversationId: string | null;
  chatMessages: Message[];
  streaming: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreMessages: () => void | Promise<void>;
}

export interface UseChatScrollViewportResult {
  scrollRef: RefObject<HTMLDivElement | null>;
  composerDockRef: RefObject<HTMLDivElement | null>;
  /** True when the viewport is within the near-bottom threshold, including non-overflowing content. */
  atBottom: boolean;
  /** True while the viewport is actively auto-following new tail content. */
  following: boolean;
  showScrollToBottom: boolean;
  registerListContentRef: (el: HTMLDivElement | null) => void;
  scrollToBottom: (smooth?: boolean) => void;
  onScroll: () => void;
  replySpaceRef: RefObject<HTMLDivElement | null>;
  reserveReplySpace: (messageRenderKey: string) => void;
}

/**
 * Cursor-style chat scroll: one container, one “following tail” flag, one scrollToEnd path.
 *
 * - **Following**: content growth (streaming, new rows) keeps the tail in view.
 * - **Not following**: user scrolled up — never programmatic scroll until they return.
 * - **Force to end**: session open/switch, scroll-to-bottom button.
 *
 * The virtual history adapter shares this controller and owns prepend measurements.
 */
export function useChatScrollViewport({
  hasToken,
  linkedOriginPath,
  showSessionLoading,
  conversationId,
  chatMessages,
  streaming,
  hasMore,
  loadingMore,
  loadMoreMessages,
}: UseChatScrollViewportArgs): UseChatScrollViewportResult {
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const listContentRef = useRef<HTMLDivElement | null>(null);
  const followingRef = useRef(true);
  const replySpaceRef = useRef<HTMLDivElement>(null);
  const replyAnchorRef = useRef<string | null>(null);
  const replyAnchorElementRef = useRef<HTMLElement | null>(null);
  const pendingReplyAnchorRef = useRef<string | null>(null);
  const replyBudgetRef = useRef(0);
  const replyExtentRef = useRef(0);
  const virtualMeasurementObserverRef = useRef<MutationObserver | null>(null);
  const virtualTailClampRef = useRef<{
    scroller: HTMLElement;
    overriddenHeight: string;
    maxExtent: number | null;
    release: () => void;
  } | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const readingAnchorRef = useRef<ChatScrollAnchor | null>(null);
  const readingAnchorDirtyRef = useRef(false);
  const readingAnchorFrameRef = useRef<number | null>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const cancelMomentumScrollRef = useRef<(() => void) | null>(null);
  const tailCollapseSettlingUntilRef = useRef(0);
  const measuredScrollHeightRef = useRef(0);
  const measuredClientHeightRef = useRef(0);
  const lastScrollTopRef = useRef<number | null>(null);
  const lastDistanceFromBottomRef = useRef<number | null>(null);

  const [atBottom, setAtBottom] = useState(true);
  const [following, setFollowingState] = useState(true);
  const [towardLatest, setTowardLatest] = useState(false);
  const scrollbarTopRef = useRef<number | null>(null);

  const recordScrollPosition = useCallback((el: HTMLElement) => {
    lastScrollTopRef.current = el.scrollTop;
    lastDistanceFromBottomRef.current = chatScrollDistanceFromBottom(el);
  }, []);

  const updateAtBottom = useCallback((near: boolean) => {
    setAtBottom(near);
    if (near) setTowardLatest(false);
  }, []);

  const prevMessageCountRef = useRef(0);
  const wasStreamingRef = useRef(streaming);

  const listScrollMetricsRef = useRef<{
    first: Message | undefined;
    len: number;
    scrollHeight: number;
  }>({ first: undefined, len: 0, scrollHeight: 0 });

  const syncVirtualMeasurementObserver = useCallback((following: boolean) => {
    const observer = virtualMeasurementObserverRef.current;
    if (!observer) return;
    observer.disconnect();
    const el = listContentRef.current;
    if (following && el) {
      observer.observe(el, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['style'],
      });
    }
  }, []);

  const setFollowing = useCallback((next: boolean) => {
    const changed = followingRef.current !== next;
    followingRef.current = next;
    if (next) {
      readingAnchorRef.current = null;
      readingAnchorDirtyRef.current = false;
    } else {
      tailCollapseSettlingUntilRef.current = 0;
    }
    const el = scrollRef.current;
    if (el) chatVirtualScroll(el)?.setFollowing?.(next);
    if (changed) {
      setFollowingState(next);
      syncVirtualMeasurementObserver(next);
    }
  }, [syncVirtualMeasurementObserver]);

  const syncShrinkWhileFollowing = useCallback((el: HTMLElement) => {
    // A pure shrink clamp already sits at distFromBottom === 0 (no scrollTop write),
    // while a dip-then-regrowth net shrink still needs to snap back to the tail.
    scrollChatToEnd(el);
    measuredScrollHeightRef.current = el.scrollHeight;
    measuredClientHeightRef.current = el.clientHeight;
    recordScrollPosition(el);
    tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
  }, [recordScrollPosition]);

  const reserveReplySpace = useCallback((messageRenderKey: string) => {
    const el = scrollRef.current;
    if (!el) return;
    // Dispatch runs before the optimistic row mounts. Reconcile paused input
    // intent with the actual position, including scroll events still in flight.
    const near = isNearChatBottom(el);
    recordScrollPosition(el);
    setFollowing(near);
    updateAtBottom(near);
    pendingReplyAnchorRef.current = near ? messageRenderKey : null;
    if (!near) {
      readingAnchorRef.current = readChatScrollAnchor(el);
      readingAnchorDirtyRef.current = false;
    }
  }, [recordScrollPosition, setFollowing, updateAtBottom]);

  const updateReplySpace = useCallback(() => {
    const el = scrollRef.current;
    const spacer = replySpaceRef.current;
    if (!el || !spacer || !followingRef.current) return false;
    if (!pendingReplyAnchorRef.current && !replyAnchorRef.current) return false;
    const key = pendingReplyAnchorRef.current ?? replyAnchorRef.current;
    if (!key) return false;
    const row = !pendingReplyAnchorRef.current && replyAnchorElementRef.current?.isConnected
      ? replyAnchorElementRef.current
      : Array.from(el.querySelectorAll<HTMLElement>('[data-chat-message-row]'))
        .find((element) => element.dataset.messageRenderKey === key || element.dataset.clientSubmissionId === key);
    if (!row) return false;
    if (pendingReplyAnchorRef.current) {
      replyAnchorRef.current = key;
      replyAnchorElementRef.current = row;
      pendingReplyAnchorRef.current = null;
      replyBudgetRef.current = Math.min(64, Math.max(0, el.clientHeight) * 0.1);
      replyExtentRef.current = replyBudgetRef.current;
    }
    // Virtual row offsets can settle after the footer mounts; its fixed gap is already occupied.
    const footerGap = parseFloat(getComputedStyle(spacer.parentElement!).paddingTop) || 0;
    const replyHeight = Math.max(footerGap, spacer.getBoundingClientRect().top - row.getBoundingClientRect().bottom);
    // Absorb small contractions, including transient status UI, within the original budget.
    const extent = Math.max(replyExtentRef.current, replyHeight);
    const budget = Math.min(replyBudgetRef.current, Math.min(64, Math.max(0, el.clientHeight) * 0.1));
    const remaining = Math.max(0, Math.min(budget, extent - replyHeight));
    replyExtentRef.current = replyHeight + remaining;
    if (spacer.style.height === `${remaining}px`) return false;
    spacer.style.height = `${remaining}px`;
    return true;
  }, []);

  const scrollToEnd = useCallback(
    (opts?: { force?: boolean; smooth?: boolean }) => {
      const el = scrollRef.current;
      if (!el) return;
      if (!opts?.force && !followingRef.current) return;

      if (opts?.force) {
        setFollowing(true);
        setTowardLatest(false);
      }

      cancelMomentumScrollRef.current?.();
      cancelMomentumScrollRef.current = null;

      const virtual = chatVirtualScroll(el);
      if (virtual) {
        virtual.end(Boolean(opts?.smooth));
        measuredScrollHeightRef.current = el.scrollHeight;
        measuredClientHeightRef.current = el.clientHeight;
        recordScrollPosition(el);
        return;
      }
      if (opts?.smooth) {
        cancelMomentumScrollRef.current = scrollChatToBottomWithMomentum(el, {
          onFinish: () => {
            cancelMomentumScrollRef.current = null;
            measuredScrollHeightRef.current = el.scrollHeight;
            measuredClientHeightRef.current = el.clientHeight;
            recordScrollPosition(el);
            updateAtBottom(isNearChatBottom(el));
          },
        });
        return;
      }

      scrollChatToEnd(el);
      measuredScrollHeightRef.current = el.scrollHeight;
      measuredClientHeightRef.current = el.clientHeight;
      recordScrollPosition(el);
      updateAtBottom(isNearChatBottom(el));
    },
    [recordScrollPosition, setFollowing, updateAtBottom],
  );

  const stopFollowing = useCallback(() => {
    virtualTailClampRef.current?.release();
    cancelMomentumScrollRef.current?.();
    cancelMomentumScrollRef.current = null;
    const el = scrollRef.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    recordScrollPosition(el);
    if (!followingRef.current) return;
    // Input intent pauses auto-follow before scrolling, but does not imply a
    // change in position (the gesture may be consumed by a nested scroll area).
    setFollowing(false);
    updateAtBottom(isNearChatBottom(el));
  }, [recordScrollPosition, setFollowing, updateAtBottom]);

  const onResize = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!followingRef.current && !chatVirtualScroll(el)) {
      if (readingAnchorDirtyRef.current) {
        readingAnchorRef.current = readChatScrollAnchor(el);
        readingAnchorDirtyRef.current = false;
      } else {
        restoreChatScrollAnchor(el, readingAnchorRef.current);
      }
    }
    const replySpaceChanged = updateReplySpace();
    const shrank = el.scrollHeight < measuredScrollHeightRef.current - 0.5;
    const grew = el.scrollHeight > measuredScrollHeightRef.current;
    const viewportShrank = el.clientHeight < measuredClientHeightRef.current;
    const localHeightAnimating = hasActiveLocalHeightMotion(el);
    if (followingRef.current && (shrank || localHeightAnimating)) {
      tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
    }
    measuredScrollHeightRef.current = el.scrollHeight;
    measuredClientHeightRef.current = el.clientHeight;
    // While a child ChatHeightMotion owns frame-by-frame height delta, keep the tail
    // pinned directly without starting competing smooth/virtual index seeks.
    if (localHeightAnimating && followingRef.current) {
      if (chatScrollDistanceFromBottom(el) > 0.5) {
        scrollChatToEnd(el);
      }
      recordScrollPosition(el);
      updateAtBottom(isNearChatBottom(el));
      return;
    }
    // An unbuffered shrink is already clamped by the browser; only reassert the
    // tail when growth, viewport shrink, reply space, or a post-dip bounce left a gap.
    if (grew || viewportShrank || replySpaceChanged
      || (followingRef.current && shrank && chatScrollDistanceFromBottom(el) > 0.5)) {
      scrollToEnd();
    }
    recordScrollPosition(el);
    // Resizing the composer or keyboard must not re-enable following for history readers.
    updateAtBottom(isNearChatBottom(el));
  }, [recordScrollPosition, scrollToEnd, updateAtBottom, updateReplySpace]);

  const releaseStaleVirtualTailClamp = useCallback(() => {
    const clamp = virtualTailClampRef.current;
    if (!clamp) return;
    const footer = replySpaceRef.current;
    const heightSettled = clamp.scroller.style.height !== clamp.overriddenHeight;
    const contentExceededClamp = clamp.maxExtent !== null && footer !== null
      && (footer.getBoundingClientRect().bottom - clamp.scroller.getBoundingClientRect().top) > clamp.maxExtent + 0.5;
    if (!clamp.scroller.isConnected || heightSettled || contentExceededClamp) {
      clamp.release();
    }
  }, []);

  const reconcileVirtualTailExtent = useCallback(() => {
    const viewport = scrollRef.current;
    if (!viewport || !followingRef.current || !chatVirtualScroll(viewport)) return false;
    virtualTailClampRef.current?.release();
    const footer = replySpaceRef.current;
    const scroller = footer?.closest<HTMLElement>('[data-virtuoso-scroller]');
    if (!footer || !scroller) return false;
    updateReplySpace();
    const itemList = scroller.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
    const unmountedBelow = itemList ? (Number.parseFloat(itemList.style.paddingBottom) || 0) : 0;
    const bounds = scroller.getBoundingClientRect();
    const extent = footer.getBoundingClientRect().bottom - bounds.top;
    let maxExtent: number | null = null;
    if (extent > bounds.height + 0.5) {
      scroller.style.minHeight = `${extent}px`;
    } else if (unmountedBelow <= 0.5 && extent > 0 && bounds.height > 0 && extent < bounds.height - 0.5) {
      scroller.style.maxHeight = `${extent}px`;
      maxExtent = extent;
      tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
    } else {
      return false;
    }
    const overriddenHeight = scroller.style.height;
    scrollChatToEnd(viewport);
    measuredScrollHeightRef.current = viewport.scrollHeight;
    measuredClientHeightRef.current = viewport.clientHeight;
    recordScrollPosition(viewport);
    updateAtBottom(isNearChatBottom(viewport));
    let released = false;
    let frame = 0;
    const reset = () => {
      if (released) return;
      released = true;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      scroller.style.minHeight = '';
      scroller.style.maxHeight = '';
      if (virtualTailClampRef.current?.release === reset) {
        virtualTailClampRef.current = null;
      }
    };
    virtualTailClampRef.current = { scroller, overriddenHeight, maxExtent, release: reset };
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(reset); });
    return true;
  }, [recordScrollPosition, updateAtBottom, updateReplySpace]);

  const scheduleResize = useCallback(() => {
    releaseStaleVirtualTailClamp();
    const el = scrollRef.current;
    if (el && followingRef.current) {
      if (hasActiveLocalHeightMotion(el)) {
        tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
        scrollChatToEnd(el);
        measuredScrollHeightRef.current = el.scrollHeight;
        measuredClientHeightRef.current = el.clientHeight;
        recordScrollPosition(el);
      } else if (el.scrollHeight < measuredScrollHeightRef.current - 0.5) {
        syncShrinkWhileFollowing(el);
      } else if (chatVirtualScroll(el)) {
        scrollChatToEnd(el);
        measuredScrollHeightRef.current = el.scrollHeight;
        measuredClientHeightRef.current = el.clientHeight;
        recordScrollPosition(el);
      } else if (el.scrollHeight > measuredScrollHeightRef.current) scrollToEnd();
    }
    if (resizeFrameRef.current !== null) return;
    // Updating an observed column's spacer inside ResizeObserver causes a feedback warning.
    resizeFrameRef.current = requestAnimationFrame(() => {
      resizeFrameRef.current = null;
      onResize();
    });
  }, [onResize, recordScrollPosition, releaseStaleVirtualTailClamp, scrollToEnd, syncShrinkWhileFollowing]);

  const registerListContentRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (listContentRef.current === el) return;

      resizeObserverRef.current?.disconnect();
      virtualMeasurementObserverRef.current?.disconnect();
      virtualMeasurementObserverRef.current = null;
      resizeObserverRef.current = null;
      listContentRef.current = el;

      if (!el) return;

      // Correct the tail before paint and remeasure after rows grow or collapse.
      const ro = new ResizeObserver(scheduleResize);
      ro.observe(el);
      resizeObserverRef.current = ro;
      // Consume reply space on text commits before Virtuoso measures the combined extent.
      // Follow its resulting height commit before paint without starting another index seek.
      const measurements = new MutationObserver(records => {
        releaseStaleVirtualTailClamp();
        if (!followingRef.current) return;
        const viewport = scrollRef.current;
        if (!viewport || !chatVirtualScroll(viewport)) return;
        const replySpaceChanged = updateReplySpace();
        const itemListMutated = records.some(record => record.target instanceof HTMLElement
          && record.target.dataset.testid === 'virtuoso-item-list'
          && (record.type === 'childList' || record.type === 'attributes'));
        if (itemListMutated && reconcileVirtualTailExtent()) {
          return;
        }
        if (replySpaceChanged || records.some(record => record.target instanceof HTMLElement
          && record.target.hasAttribute('data-virtuoso-scroller'))) {
          if (viewport.scrollHeight < measuredScrollHeightRef.current - 0.5) {
            syncShrinkWhileFollowing(viewport);
          } else {
            scrollChatToEnd(viewport);
            measuredScrollHeightRef.current = viewport.scrollHeight;
            measuredClientHeightRef.current = viewport.clientHeight;
            recordScrollPosition(viewport);
          }
        }
      });
      virtualMeasurementObserverRef.current = measurements;
      syncVirtualMeasurementObserver(followingRef.current);
    },
    [reconcileVirtualTailExtent, recordScrollPosition, releaseStaleVirtualTailClamp, scheduleResize, syncShrinkWhileFollowing, syncVirtualMeasurementObserver, updateReplySpace],
  );

  useEffect(() => {
    return () => {
      virtualTailClampRef.current?.release();
      resizeObserverRef.current?.disconnect();
      virtualMeasurementObserverRef.current?.disconnect();
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
      if (readingAnchorFrameRef.current !== null) {
        cancelAnimationFrame(readingAnchorFrameRef.current);
        readingAnchorFrameRef.current = null;
      }
    };
  }, []);

  // A page of collapsed tool runs can be shorter than the viewport. In that
  // case there is no scroll event far enough from the tail to request history.
  const requestOlderIfShort = useEffectEvent((el: HTMLElement) => {
    if (hasMore && !loadingMore && el.scrollHeight - el.clientHeight <= CHAT_SCROLL_NEAR_BOTTOM_PX) {
      void loadMoreMessages();
    }
  });

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (cancelMomentumScrollRef.current !== null) {
      recordScrollPosition(el);
      updateAtBottom(chatScrollDistanceFromBottom(el) <= CHAT_SCROLL_NEAR_BOTTOM_PX);
      return;
    }
    if (!followingRef.current) {
      chatVirtualScroll(el)?.onViewportScroll?.();
    }
    const distFromBottom = chatScrollDistanceFromBottom(el);
    const near = distFromBottom <= CHAT_SCROLL_NEAR_BOTTOM_PX;
    const prevScrollTop = lastScrollTopRef.current;
    const prevDistFromBottom = lastDistanceFromBottomRef.current;
    // Upward user scroll moves scrollTop up while increasing distance from the tail
    // (excluding shrink clamps where distance stays near zero).
    const scrolledUp = prevScrollTop !== null
      && el.scrollTop < prevScrollTop - 0.5
      && distFromBottom > (prevDistFromBottom ?? 0) + 0.5;
    // Downward user scroll moves scrollTop down while actually closing distance to the tail
    // (excluding virtual upward-compensation scrollBy where scrollHeight grows by the same delta).
    const scrolledDown = prevScrollTop !== null
      && el.scrollTop > prevScrollTop + 0.5
      && distFromBottom < (prevDistFromBottom ?? distFromBottom) - 0.5;

    const layoutChanged = measuredClientHeightRef.current > 0
      && (el.scrollHeight !== measuredScrollHeightRef.current
        || el.clientHeight !== measuredClientHeightRef.current);
    if (scrollbarTopRef.current !== null) {
      const delta = el.scrollTop - scrollbarTopRef.current;
      scrollbarTopRef.current = el.scrollTop;
      if (!near && !layoutChanged && delta !== 0) setTowardLatest(delta > 0);
    }
    const settlingTailCollapse = followingRef.current
      && (performance.now() < tailCollapseSettlingUntilRef.current || hasActiveLocalHeightMotion(el));
    // A queued layout scroll can arrive before ResizeObserver's frame, or a
    // tool-log collapse / virtualization switch can clamp scrollTop right before
    // content grows back. Keep following unless the user actively scrolled away.
    if (!near && followingRef.current && layoutChanged && (settlingTailCollapse || !scrolledUp)) {
      updateAtBottom(false);
      scheduleResize();
      return;
    }
    if (near && settlingTailCollapse && layoutChanged && scrolledUp) {
      recordScrollPosition(el);
      updateAtBottom(true);
      scheduleResize();
      return;
    }
    recordScrollPosition(el);
    // Never re-enable tail-following while scrolling upward inside the near-bottom threshold;
    // otherwise virtual row measurements yank scrollTop back to the tail.
    const nextFollowing = near
      ? (followingRef.current ? !scrolledUp : scrolledDown)
      : false;
    setFollowing(nextFollowing);
    // In virtualized mode, Virtuoso + PrependAnchor own scroll anchoring; avoid
    // scanning every DOM row with getBoundingClientRect() on every scroll tick.
    if (!nextFollowing && !chatVirtualScroll(el)) {
      readingAnchorDirtyRef.current = true;
      if (readingAnchorFrameRef.current === null) {
        readingAnchorFrameRef.current = requestAnimationFrame(() => {
          readingAnchorFrameRef.current = null;
          const viewport = scrollRef.current;
          if (viewport && !followingRef.current && !chatVirtualScroll(viewport)) {
            readingAnchorRef.current = readChatScrollAnchor(viewport);
            readingAnchorDirtyRef.current = false;
          }
        });
      }
    }
    updateAtBottom(near);
    if (near && nextFollowing) updateReplySpace();

    // Prefetch older history smoothly before the user slams into scrollTop === 0.
    if (el.scrollTop < 1000 && !near && hasMore && !loadingMore) {
      void loadMoreMessages();
    }
  }, [setFollowing, hasMore, loadingMore, loadMoreMessages, recordScrollPosition, updateAtBottom, updateReplySpace, scheduleResize]);

  const scrollToBottom = useCallback(
    (smooth = true) => {
      scrollToEnd({ force: true, smooth });
    },
    [scrollToEnd],
  );

  useLayoutEffect(() => {
    if (!hasToken || showSessionLoading) return;
    virtualTailClampRef.current?.release();
    listScrollMetricsRef.current = { first: undefined, len: 0, scrollHeight: 0 };
    prevMessageCountRef.current = chatMessages.length;
    measuredScrollHeightRef.current = 0;
    measuredClientHeightRef.current = 0;
    lastScrollTopRef.current = null;
    lastDistanceFromBottomRef.current = null;
    tailCollapseSettlingUntilRef.current = 0;
    readingAnchorDirtyRef.current = false;
    replyAnchorRef.current = null;
    replyAnchorElementRef.current = null;
    replyExtentRef.current = 0;
    if (pendingReplyAnchorRef.current && !Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-chat-message-row]') ?? [])
      .some((element) => element.dataset.messageRenderKey === pendingReplyAnchorRef.current
        || element.dataset.clientSubmissionId === pendingReplyAnchorRef.current)) {
      pendingReplyAnchorRef.current = null;
    }
    if (replySpaceRef.current && replySpaceRef.current.style.height !== '0px') replySpaceRef.current.style.height = '0px';
    const viewport = scrollRef.current;
    const position = viewport && takeLinkedChatPosition(linkedOriginPath);
    if (viewport && position) {
      setFollowing(false);
      setTowardLatest(false);
      scrollbarTopRef.current = null;
      if (!restoreChatScrollAnchor(viewport, position.anchor)) viewport.scrollTop = position.top;
      chatVirtualScroll(viewport)?.resetReadingAnchor?.();
      recordScrollPosition(viewport);
      readingAnchorRef.current = readChatScrollAnchor(viewport);
      readingAnchorDirtyRef.current = false;
      updateAtBottom(isNearChatBottom(viewport));
    } else {
      setFollowing(true);
      scrollToEnd({ force: true });
      reconcileVirtualTailExtent();
    }
  }, [conversationId, hasToken, showSessionLoading, reconcileVirtualTailExtent, recordScrollPosition, setFollowing, scrollToEnd, updateAtBottom, linkedOriginPath]);

  useLayoutEffect(() => {
    if (showSessionLoading) return;

    // Text part subscriptions can keep the message shell array stable at completion.
    const streamCompleted = wasStreamingRef.current && !streaming;
    wasStreamingRef.current = streaming;
    const sendingQuestion = Boolean(pendingReplyAnchorRef.current);
    const replySpaceChanged = updateReplySpace();

    const count = chatMessages.length;
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = count;

    if (!followingRef.current) return;
    const viewport = scrollRef.current;
    if (viewport && viewport.scrollHeight < measuredScrollHeightRef.current - 0.5) {
      syncShrinkWhileFollowing(viewport);
    } else if (streamCompleted) {
      tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
    }
    const contentGrew = (viewport?.scrollHeight ?? 0) > measuredScrollHeightRef.current;
    if (count > prevCount || contentGrew || replySpaceChanged || streamCompleted) {
      scrollToEnd();
    }
    if (!streamCompleted && !sendingQuestion && count <= prevCount) return;
    // Newly appended rows and final wrapped lines can differ from Virtuoso's
    // defaultItemHeight estimate until ResizeObserver runs on a later frame.
    // Reconcile the scroller extent in both directions before the first paint.
    if (!viewport || !chatVirtualScroll(viewport)) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      reconcileVirtualTailExtent();
    });
    return () => { cancelled = true; };
  }, [chatMessages, streaming, showSessionLoading, reconcileVirtualTailExtent, scrollToEnd, syncShrinkWhileFollowing, updateReplySpace]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || showSessionLoading) return;

    if (chatVirtualScroll(el)) return;
    const prev = listScrollMetricsRef.current;
    const first = chatMessages[0];
    const len = chatMessages.length;
    const newHeight = el.scrollHeight;
    const added = len - prev.len;
    const prepended = added > 0 && prev.len > 0
      && !sameMessageRow(first, prev.first)
      && sameMessageRow(chatMessages[added], prev.first);

    const anchor = readingAnchorDirtyRef.current ? null : readingAnchorRef.current;
    if (prepended && prev.scrollHeight > 0 && !restoreChatScrollAnchor(el, anchor)) {
      el.scrollTop += newHeight - prev.scrollHeight;
    }
    if (prepended) recordScrollPosition(el);

    listScrollMetricsRef.current = { first, len, scrollHeight: newHeight };
  }, [chatMessages, showSessionLoading, recordScrollPosition]);

  useLayoutEffect(() => {
    if (!hasToken || showSessionLoading) return;
    const root = scrollRef.current;
    if (!root) return;

    // Connection and fork banners sit above the list inside the scrollport.
    // Their height can change without resizing the list or the scrollport.
    const banners = root.querySelector<HTMLElement>(':scope > [data-chat-viewport-banners]');
    let previousBannerHeight = 0;
    let previousBounds: DOMRect | undefined;
    const viewportObserver = new ResizeObserver(() => {
      const bounds = root.getBoundingClientRect();
      const bannerHeight = banners?.getBoundingClientRect().height ?? 0;
      if (previousBounds && !followingRef.current && chatVirtualScroll(root)) {
        const virtual = chatVirtualScroll(root);
        const shellShift = bounds.width === previousBounds.width && Math.abs(bounds.bottom - previousBounds.bottom) < 1
          ? bounds.top - previousBounds.top : 0;
        if (virtual?.reconcileReadingAnchor) {
          // VirtualReadingAnchor handles banner height shifts via document offsets,
          // so only apply outer viewport shell shifts here to avoid double-shifting.
          if (Math.abs(shellShift) > 0.5) {
            root.scrollTop += shellShift;
            virtual.resetReadingAnchor?.();
            recordScrollPosition(root);
          } else if (Math.abs(bannerHeight - previousBannerHeight) > 0.5) {
            virtual.reconcileReadingAnchor();
          }
        } else {
          const shift = shellShift + bannerHeight - previousBannerHeight;
          if (Math.abs(shift) > 0.5) {
            root.scrollTop += shift;
            recordScrollPosition(root);
          }
        }
      }
      previousBannerHeight = bannerHeight;
      previousBounds = bounds;
      scheduleResize();
    });
    viewportObserver.observe(root);
    if (banners) viewportObserver.observe(banners);

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.shiftKey) return;
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      if (Math.abs(e.deltaY) < 0.25) return;
      if (wheelDeltaImpliesTowardOlderMessages(e)) {
        requestOlderIfShort(root);
        stopFollowing();
      }
      setTowardLatest(e.deltaY > 0 && !isNearChatBottom(root));
    };

    let lastTouch: Touch | null = null;
    const onTouchStart = (e: TouchEvent) => {
      lastTouch = e.touches.length === 1 ? e.touches[0] : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        lastTouch = null;
        return;
      }
      const current = e.touches[0];
      if (!lastTouch) {
        lastTouch = current;
        return;
      }
      const dy = current.clientY - lastTouch.clientY;
      const dx = current.clientX - lastTouch.clientX;
      if (Math.abs(dy) <= 2 && Math.abs(dx) <= 2) return;
      lastTouch = current;
      if (Math.abs(dy) <= 2 || Math.abs(dy) < Math.abs(dx)) return;
      if (dy > 2) {
        requestOlderIfShort(root);
        stopFollowing();
      }
      setTowardLatest(dy < 0 && !isNearChatBottom(root));
    };
    const onTouchEnd = () => { lastTouch = null; };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target !== root || e.altKey || e.ctrlKey || e.metaKey) return;
      const towardOlder = ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey);
      const towardNewer = ['ArrowDown', 'PageDown', 'End'].includes(e.key) || (e.key === ' ' && !e.shiftKey);
      if (towardOlder) {
        requestOlderIfShort(root);
        stopFollowing();
      }
      if (towardOlder || towardNewer) setTowardLatest(towardNewer && !isNearChatBottom(root));
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === 'touch' || e.target !== root) return;
      const clientRight = root.getBoundingClientRect().left + root.clientLeft + root.clientWidth;
      if (e.clientX >= clientRight) {
        scrollbarTopRef.current = root.scrollTop;
        stopFollowing();
      }
    };
    const endScrollbarDrag = () => { scrollbarTopRef.current = null; };

    const pauseForSelection = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode)) return;
      stopFollowing();
      readingAnchorRef.current = readChatScrollAnchor(root);
      readingAnchorDirtyRef.current = false;
    };
    const pauseForDisclosure = (event: MouseEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      if (!element?.closest('button[aria-expanded="false"]:not([aria-haspopup]), summary')) return;
      stopFollowing();
      const row = element.closest<HTMLElement>('[data-chat-message-row], [data-chat-timeline-entry]');
      chatVirtualScroll(root)?.lockReadingAnchorRow?.(row);
      readingAnchorRef.current = readChatScrollAnchor(root);
      readingAnchorDirtyRef.current = false;
    };

    const pauseForReading = () => {
      stopFollowing();
      setTowardLatest(false);
    };

    const onVirtualScrollMounted = () => {
      chatVirtualScroll(root)?.setFollowing?.(followingRef.current);
      if (!followingRef.current) return;
      if (!reconcileVirtualTailExtent()) {
        scrollChatToEnd(root);
        measuredScrollHeightRef.current = root.scrollHeight;
        measuredClientHeightRef.current = root.clientHeight;
        recordScrollPosition(root);
      }
      tailCollapseSettlingUntilRef.current = performance.now() + TAIL_COLLAPSE_SETTLE_MS;
      scheduleResize();
    };

    const onVirtualAnchorAdjusted = (event: Event) => {
      const delta = (event as CustomEvent<{ delta?: number }>).detail?.delta ?? 0;
      if (scrollbarTopRef.current !== null) {
        scrollbarTopRef.current += delta;
      }
      measuredScrollHeightRef.current = root.scrollHeight;
      measuredClientHeightRef.current = root.clientHeight;
      recordScrollPosition(root);
      updateAtBottom(isNearChatBottom(root));
    };

    root.addEventListener('chat-scroll-reading', pauseForReading);
    root.addEventListener(CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT, onVirtualScrollMounted);
    root.addEventListener(CHAT_VIRTUAL_ANCHOR_ADJUSTED_EVENT, onVirtualAnchorAdjusted);
    root.addEventListener('wheel', onWheel, { passive: true });
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('touchstart', onTouchStart, { passive: true });
    root.addEventListener('touchmove', onTouchMove, { passive: true });
    root.addEventListener('touchend', onTouchEnd, { passive: true });
    root.addEventListener('touchcancel', onTouchEnd, { passive: true });
    root.addEventListener('click', pauseForDisclosure, true);
    document.addEventListener('selectionchange', pauseForSelection);
    window.addEventListener('pointerup', endScrollbarDrag, true);
    window.addEventListener('pointercancel', endScrollbarDrag, true);
    return () => {
      cancelMomentumScrollRef.current?.();
      cancelMomentumScrollRef.current = null;
      endScrollbarDrag();
      viewportObserver.disconnect();
      root.removeEventListener('chat-scroll-reading', pauseForReading);
      root.removeEventListener(CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT, onVirtualScrollMounted);
      root.removeEventListener(CHAT_VIRTUAL_ANCHOR_ADJUSTED_EVENT, onVirtualAnchorAdjusted);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchEnd);
      root.removeEventListener('click', pauseForDisclosure, true);
      document.removeEventListener('selectionchange', pauseForSelection);
      window.removeEventListener('pointerup', endScrollbarDrag, true);
      window.removeEventListener('pointercancel', endScrollbarDrag, true);
    };
  }, [hasToken, showSessionLoading, reconcileVirtualTailExtent, recordScrollPosition, stopFollowing, scheduleResize, updateAtBottom]);

  useLayoutEffect(() => {
    if (!hasToken) return;
    const viewport = scrollRef.current;
    const dock = composerDockRef.current;
    if (!viewport || !dock) return;

    // Reserve the full dock height, including attachments, plans and safe-area spacing.
    const measure = () => {
      const inset = `${dock.getBoundingClientRect().height + 16}px`;
      viewport.style.paddingBottom = inset;
      viewport.style.scrollPaddingBottom = inset;
      scheduleResize();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => {
      observer.disconnect();
      viewport.style.removeProperty('padding-bottom');
      viewport.style.removeProperty('scroll-padding-bottom');
    };
  }, [hasToken, showSessionLoading, scheduleResize]);

  return {
    scrollRef,
    composerDockRef,
    atBottom,
    following,
    showScrollToBottom: !atBottom && towardLatest,
    registerListContentRef,
    scrollToBottom,
    onScroll,
    replySpaceRef,
    reserveReplySpace,
  };
}
