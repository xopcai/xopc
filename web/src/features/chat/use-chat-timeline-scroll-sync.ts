import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

import type { Message } from '@/features/chat/messages/messages.types';
import { chatScrollBehavior, chatTimelineAnchorIndex } from '@/features/chat/scroll/chat-scroll-geometry';
import { chatVirtualScroll, pauseChatTailFollowing } from '@/features/chat/scroll/chat-virtual-scroll';
import { useInitialTurnNavigation } from '@/features/chat/session/use-initial-turn-navigation';
import type { ChatMessages } from '@/i18n/messages';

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
  mediaSource,
  mediaSourceIndex,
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
  mediaSource: boolean;
  mediaSourceIndex: number;
  mediaSourceNavigationKey: string;
  personalSourceTurnId?: string;
  initialTurnId?: string;
  onInitialTurnLocated?: (found: boolean) => void;
  chatLabels: ChatMessages;
}) {
  const [activeMessageIndex, setActiveMessageIndex] = useState(0);
  const timelineRafRef = useRef<number | null>(null);
  const pendingTimelineDisplayIndexRef = useRef<number | null>(null);

  const timelineDisplayOffset = useMemo(() => {
    let maxDisplayIndex = -1;
    for (const item of timelineItems) {
      if (typeof item.displayIndex === 'number' && Number.isFinite(item.displayIndex)) {
        maxDisplayIndex = Math.max(maxDisplayIndex, item.displayIndex);
      }
    }
    if (maxDisplayIndex < 0) return 0;
    return Math.max(0, maxDisplayIndex + 1 - messages.length);
  }, [messages.length, timelineItems]);

  const scrollToLocalMessageIndex = useCallback(
    (localMessageIndex: number) => {
      const root = scrollRef.current;
      if (!root) return false;
      const target = root.querySelector<HTMLElement>(
        `[data-chat-message-index="${localMessageIndex}"], [data-chat-timeline-index="${localMessageIndex}"]`,
      );
      if (!target) {
        const revealed = chatVirtualScroll(root)?.reveal(localMessageIndex) ?? false;
        if (revealed && localMessageIndex < messages.length) setActiveMessageIndex(localMessageIndex);
        return revealed;
      }
      pauseChatTailFollowing(root);
      if (localMessageIndex < messages.length) setActiveMessageIndex(localMessageIndex);
      const rootRect = root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const scrollTop = root.scrollTop + targetRect.top - rootRect.top - 16;
      root.scrollTo({ top: Math.max(0, scrollTop), behavior: chatScrollBehavior() });
      return true;
    },
    [messages.length, scrollRef],
  );

  const updateActiveMessageIndex = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    const next = chatTimelineAnchorIndex(root);
    setActiveMessageIndex((prev) => (prev === next ? prev : next));
  }, [scrollRef]);

  const scheduleTimelineActiveUpdate = useCallback(() => {
    if (timelineRafRef.current != null) return;
    timelineRafRef.current = requestAnimationFrame(() => {
      timelineRafRef.current = null;
      updateActiveMessageIndex();
    });
  }, [updateActiveMessageIndex]);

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
    turnId: mediaSource ? undefined : personalSourceTurnId ?? initialTurnId,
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

  const locatedMediaSource = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!readableHistoryReady || mediaSourceIndex < 0 || locatedMediaSource.current === mediaSourceNavigationKey) return;
    const frame = requestAnimationFrame(() => {
      if (scrollToLocalMessageIndex(messages.length + mediaSourceIndex)) {
        locatedMediaSource.current = mediaSourceNavigationKey;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [mediaSourceIndex, mediaSourceNavigationKey, messages.length, readableHistoryReady, scrollToLocalMessageIndex]);

  useEffect(() => {
    const pending = pendingTimelineDisplayIndexRef.current;
    if (pending == null) return;
    const localMessageIndex = pending - timelineDisplayOffset;
    if (localMessageIndex >= 0 && localMessageIndex < messages.length) {
      pendingTimelineDisplayIndexRef.current = null;
      requestAnimationFrame(() => scrollToLocalMessageIndex(localMessageIndex));
      return;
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
      if (timelineRafRef.current != null) {
        cancelAnimationFrame(timelineRafRef.current);
      }
    };
  }, []);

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
    activeMessageIndex,
    timelineDisplayOffset,
    timelineLabels,
    handleChatScroll,
    handleTimelineSelect,
  };
}
