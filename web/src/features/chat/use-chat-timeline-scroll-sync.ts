import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';

import type { Message } from '@/features/chat/messages/messages.types';
import { chatScrollTopInset, chatTimelineAnchorIndex, fastScrollChatTo } from '@/features/chat/scroll/chat-scroll-geometry';
import { chatVirtualScroll, pauseChatTailFollowing } from '@/features/chat/scroll/chat-virtual-scroll';
import { useInitialHistoryNavigation, useInitialTurnNavigation } from '@/features/chat/session/use-initial-turn-navigation';
import type { ChatMessages } from '@/i18n/messages';

export interface ActiveMessageIndexSource {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
}

export function useChatTimelineScrollSync({
  scrollRef,
  onChatViewportScroll,
  conversationId,
  messages,
  timelineItems,
  hasMore,
  loadingMore,
  loadMoreMessages,
  readableHistoryReady,
  mediaSourceId,
  mediaSourceIndex,
  mediaSourceKnown,
  mediaSourceNavigationKey,
  personalSourceTurnId,
  initialTurnId,
  onInitialTurnLocated,
  chatLabels,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  onChatViewportScroll: () => void;
  conversationId: string | null;
  messages: Message[];
  timelineItems: Array<{ displayIndex?: number }>;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreMessages: () => Promise<unknown>;
  readableHistoryReady: boolean;
  mediaSourceId?: string;
  mediaSourceIndex: number;
  mediaSourceKnown: boolean;
  mediaSourceNavigationKey: string;
  personalSourceTurnId?: string;
  initialTurnId?: string;
  onInitialTurnLocated?: (found: boolean) => void;
  chatLabels: ChatMessages;
}) {
  const activeStateRef = useRef<{ conversationId: string | null; index: number | null }>({
    conversationId,
    index: null,
  });
  const currentConversationIdRef = useRef(conversationId);
  currentConversationIdRef.current = conversationId;
  const latestMessageIndexRef = useRef(Math.max(0, messages.length - 1));
  latestMessageIndexRef.current = Math.max(0, messages.length - 1);
  const activeIndexListenersRef = useRef(new Set<() => void>());
  const getActiveMessageIndex = useCallback(() => {
    const state = activeStateRef.current;
    if (state.conversationId === currentConversationIdRef.current && state.index !== null) {
      return state.index;
    }
    return latestMessageIndexRef.current;
  }, []);
  const setActiveMessageIndex = useCallback((next: number) => {
    const prev = getActiveMessageIndex();
    const convId = currentConversationIdRef.current;
    if (
      activeStateRef.current.conversationId === convId &&
      activeStateRef.current.index === next
    ) {
      return;
    }
    activeStateRef.current = { conversationId: convId, index: next };
    if (prev === next) return;
    for (const listener of activeIndexListenersRef.current) listener();
  }, [getActiveMessageIndex]);
  const timelineRafRef = useRef<number | null>(null);
  const pendingTimelineDisplayIndexRef = useRef<number | null>(null);
  const jumpCancelRef = useRef<(() => void) | null>(null);
  const jumpingActiveRef = useRef(false);

  const cancelActiveJump = useCallback(() => {
    jumpCancelRef.current?.();
    jumpCancelRef.current = null;
    jumpingActiveRef.current = false;
  }, []);

  const timelineLength = useMemo(() => {
    let maxDisplayIndex = -1;
    for (const item of timelineItems) {
      if (typeof item.displayIndex === 'number' && Number.isFinite(item.displayIndex)) {
        maxDisplayIndex = Math.max(maxDisplayIndex, item.displayIndex);
      }
    }
    return maxDisplayIndex + 1;
  }, [timelineItems]);
  const timelineDisplayOffset = Math.max(0, timelineLength - messages.length);

  const scrollToLocalMessageIndex = useCallback(
    (localMessageIndex: number, onFinish?: () => void) => {
      const root = scrollRef.current;
      if (!root) return false;
      cancelActiveJump();
      const targetSelector = `[data-chat-message-index="${localMessageIndex}"], [data-chat-timeline-index="${localMessageIndex}"]`;
      const target = root.querySelector<HTMLElement>(targetSelector);
      const travelDirection: -1 | 1 = localMessageIndex < getActiveMessageIndex() ? -1 : 1;
      const topInset = chatScrollTopInset(root, 16);

      if (!target) {
        const revealed = chatVirtualScroll(root)?.reveal(localMessageIndex) ?? false;
        if (!revealed) return false;
        if (localMessageIndex < messages.length) setActiveMessageIndex(localMessageIndex);
        jumpingActiveRef.current = true;
        let attempts = 0;
        let settleFrame = 0;
        let glideCancel: (() => void) | null = null;
        let cancelled = false;
        const finish = () => {
          jumpingActiveRef.current = false;
          jumpCancelRef.current = null;
          onFinish?.();
        };
        const alignMountedTarget = () => {
          if (cancelled) return;
          const mounted = root.querySelector<HTMLElement>(targetSelector);
          if (!mounted) {
            if (++attempts < 4) {
              settleFrame = window.requestAnimationFrame(alignMountedTarget);
            } else {
              finish();
            }
            return;
          }
          const rootRect = root.getBoundingClientRect();
          const targetRect = mounted.getBoundingClientRect();
          const exactTop = Math.max(0, root.scrollTop + targetRect.top - rootRect.top - topInset);
          glideCancel = fastScrollChatTo(root, exactTop, {
            maxGlidePx: 96,
            entryDirection: travelDirection,
            onFinish: finish,
          });
        };
        settleFrame = window.requestAnimationFrame(alignMountedTarget);
        jumpCancelRef.current = () => {
          cancelled = true;
          if (settleFrame) window.cancelAnimationFrame(settleFrame);
          glideCancel?.();
          jumpingActiveRef.current = false;
        };
        return true;
      }

      pauseChatTailFollowing(root);
      if (localMessageIndex < messages.length) setActiveMessageIndex(localMessageIndex);
      const rootRect = root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const scrollTop = Math.max(0, root.scrollTop + targetRect.top - rootRect.top - topInset);
      jumpingActiveRef.current = true;
      jumpCancelRef.current = fastScrollChatTo(root, scrollTop, {
        onFinish: () => {
          jumpingActiveRef.current = false;
          jumpCancelRef.current = null;
          onFinish?.();
        },
      });
      return true;
    },
    [cancelActiveJump, getActiveMessageIndex, messages.length, scrollRef, setActiveMessageIndex],
  );

  const updateActiveMessageIndex = useCallback(() => {
    if (jumpingActiveRef.current) return;
    const root = scrollRef.current;
    if (!root) return;
    if (!root.querySelector('[data-chat-message-index]')) return;
    const next = chatTimelineAnchorIndex(root);
    setActiveMessageIndex(next);
  }, [scrollRef, setActiveMessageIndex]);

  const scheduleTimelineActiveUpdate = useCallback(() => {
    if (!activeIndexListenersRef.current.size || timelineRafRef.current != null) return;
    timelineRafRef.current = requestAnimationFrame(() => {
      timelineRafRef.current = null;
      updateActiveMessageIndex();
    });
  }, [updateActiveMessageIndex]);

  const activeMessageIndexSource = useMemo<ActiveMessageIndexSource>(() => ({
    getSnapshot: getActiveMessageIndex,
    subscribe: (listener) => {
      activeIndexListenersRef.current.add(listener);
      scheduleTimelineActiveUpdate();
      return () => {
        activeIndexListenersRef.current.delete(listener);
      };
    },
  }), [getActiveMessageIndex, scheduleTimelineActiveUpdate]);

  const handleChatScroll = useCallback(() => {
    onChatViewportScroll();
    scheduleTimelineActiveUpdate();
  }, [onChatViewportScroll, scheduleTimelineActiveUpdate]);

  const handleTimelineSelect = useCallback(
    (messageIndex: number) => {
      const localMessageIndex = messageIndex - timelineDisplayOffset;
      if (localMessageIndex < 0 || localMessageIndex >= messages.length) {
        if (localMessageIndex < 0 && hasMore && !loadingMore) {
          pendingTimelineDisplayIndexRef.current = messageIndex;
          void loadMoreMessages();
        }
        return;
      }
      pendingTimelineDisplayIndexRef.current = null;
      scrollToLocalMessageIndex(localMessageIndex);
    },
    [
      hasMore,
      loadMoreMessages,
      loadingMore,
      messages.length,
      scrollToLocalMessageIndex,
      timelineDisplayOffset,
    ],
  );

  useInitialTurnNavigation({
    conversationId,
    turnId: mediaSourceId ? undefined : personalSourceTurnId ?? initialTurnId,
    requestKey: personalSourceTurnId ? mediaSourceNavigationKey : undefined,
    assistantOnly: Boolean(personalSourceTurnId),
    messages,
    ready: readableHistoryReady,
    hasMore,
    loadingMore,
    loadMore: loadMoreMessages,
    reveal: scrollToLocalMessageIndex,
    onLocated: onInitialTurnLocated,
  });

  useInitialHistoryNavigation({
    conversationId,
    targetId: mediaSourceId,
    requestKey: mediaSourceNavigationKey,
    index: mediaSourceIndex < 0 ? -1 : messages.length + mediaSourceIndex,
    history: messages,
    ready: readableHistoryReady && (mediaSourceIndex >= 0 || (mediaSourceKnown && hasMore)),
    hasMore,
    loadingMore,
    loadMore: loadMoreMessages,
    reveal: scrollToLocalMessageIndex,
  });

  useEffect(() => {
    pendingTimelineDisplayIndexRef.current = null;
    activeStateRef.current = { conversationId, index: null };
    cancelActiveJump();
  }, [cancelActiveJump, conversationId]);

  useEffect(() => {
    const pending = pendingTimelineDisplayIndexRef.current;
    if (pending == null) return;
    const localMessageIndex = pending - timelineDisplayOffset;
    if (localMessageIndex >= 0 && localMessageIndex < messages.length) {
      const frame = requestAnimationFrame(() => {
        if (pendingTimelineDisplayIndexRef.current !== pending) return;
        pendingTimelineDisplayIndexRef.current = null;
        scrollToLocalMessageIndex(localMessageIndex);
      });
      return () => cancelAnimationFrame(frame);
    }
    if (localMessageIndex < 0 && hasMore && !loadingMore) {
      void loadMoreMessages();
      return;
    }
    if (localMessageIndex >= messages.length || !hasMore) {
      pendingTimelineDisplayIndexRef.current = null;
    }
  }, [
    hasMore,
    loadMoreMessages,
    loadingMore,
    messages.length,
    scrollToLocalMessageIndex,
    timelineDisplayOffset,
  ]);

  useEffect(() => {
    scheduleTimelineActiveUpdate();
  }, [conversationId, messages.length, scheduleTimelineActiveUpdate, timelineDisplayOffset]);

  useEffect(() => {
    return () => {
      cancelActiveJump();
      if (timelineRafRef.current != null) {
        cancelAnimationFrame(timelineRafRef.current);
        timelineRafRef.current = null;
      }
    };
  }, [cancelActiveJump]);

  const timelineLabels = useMemo(
    () => ({
      title: chatLabels.timelineTitle,
      turn: chatLabels.timelineTurn,
      messageFallback: chatLabels.timelineMessageFallback,
      toolCount_one: chatLabels.timelineToolCount_one,
      toolCount_other: chatLabels.timelineToolCount_other,
      searchedWeb: chatLabels.stepSearchedWeb,
      searchedMemory: chatLabels.stepSearchedMemory,
      searchedCode: chatLabels.stepSearchedCode,
      searched: chatLabels.stepSearched,
      readFile: chatLabels.stepReadFile,
      runCommand: chatLabels.stepRunCommand,
      listDirectory: chatLabels.stepListDirectory,
      writeFile: chatLabels.stepWriteFile,
      editFile: chatLabels.stepEditFile,
      openUrl: chatLabels.stepOpenUrl,
      fetchUrl: chatLabels.stepFetchUrl,
      unknownTool: chatLabels.stepUnknownTool,
    }),
    [
      chatLabels.timelineTitle,
      chatLabels.timelineTurn,
      chatLabels.timelineMessageFallback,
      chatLabels.timelineToolCount_one,
      chatLabels.timelineToolCount_other,
      chatLabels.stepSearchedWeb,
      chatLabels.stepSearchedMemory,
      chatLabels.stepSearchedCode,
      chatLabels.stepSearched,
      chatLabels.stepReadFile,
      chatLabels.stepRunCommand,
      chatLabels.stepListDirectory,
      chatLabels.stepWriteFile,
      chatLabels.stepEditFile,
      chatLabels.stepOpenUrl,
      chatLabels.stepFetchUrl,
      chatLabels.stepUnknownTool,
    ],
  );

  return {
    activeMessageIndexSource,
    timelineDisplayOffset,
    timelineLabels,
    handleChatScroll,
    handleTimelineSelect,
    scrollToLocalMessageIndex,
  };
}
