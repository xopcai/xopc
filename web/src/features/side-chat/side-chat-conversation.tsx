import * as Tooltip from '@radix-ui/react-tooltip';
import { Loader2, MessageSquarePlus, MessageSquareText } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import useSWR from 'swr';

import { ChatComplianceNotice } from '@/features/compliance/aigc-disclosure';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatFloatingBrowserBar } from '@/features/browser/chat-floating-browser-bar';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { MAX_CHAT_ATTACHMENTS, type Attachment } from '@/features/chat/attachments/attachment-utils';
import { ChatComposerInput, type ComposerKbdContext } from '@/features/chat/composer/chat-composer-input';
import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { ComposerAttachmentChips } from '@/features/chat/composer/composer-attachment-chips';
import { SIDE_CHAT_COMPOSER_CAPABILITIES } from '@/features/chat/composer/composer-capabilities';
import { ComposerFrame } from '@/features/chat/composer/composer-frame';
import { wireFollowUpAttachmentsToComposer } from '@/features/chat/composer/follow-up-attachments-wire';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { ComposerAttachButton, ComposerRunControl, ComposerToolbarRow } from '@/features/chat/composer/composer-toolbar';
import { interpolate } from '@/features/chat/composer/composer.types';
import { useComposerAttachments } from '@/features/chat/composer/use-composer-attachments';
import { useComposerEditor } from '@/features/chat/composer/use-composer-editor';
import { useInputHistoryWalk } from '@/features/chat/composer/use-composer-input-history-walk';
import { useComposerPickers } from '@/features/chat/composer/use-composer-pickers';
import { ChatPendingFollowUpStack } from '@/features/chat/follow-up/chat-pending-follow-up-stack';
import { MAX_PENDING_FOLLOW_UPS } from '@/features/chat/follow-up/pending-follow-up.types';
import { AgentRunErrorBanner } from '@/features/chat/messages/agent-run-error-banner';
import { parseAgentRunError, parseStructuredAgentRunError } from '@/features/chat/messages/agent-run-error-parser';
import { useChatReadAloud } from '@/features/chat/messages/chat-read-aloud';
import { MessageList } from '@/features/chat/messages/message-list';
import { ComposerModelConfigControl } from '@/features/chat/model/composer-model-config-control';
import { AtMentionPicker } from '@/features/chat/palette/at-mention-picker';
import { CommandPalette } from '@/features/chat/palette/command-palette';
import { addSkillToAgentAllowlist } from '@/features/chat/palette/command-palette-api';
import type { SkillPaletteItem } from '@/features/chat/palette/command-palette.types';
import { ScrollToBottomDock } from '@/features/chat/scroll/scroll-to-bottom-button';
import { useChatScrollViewport } from '@/features/chat/scroll/use-chat-scroll-viewport';
import { isSkillsOnlyConfigReload } from '@/features/gateway/config-reload-event';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import { quickCapture } from '@/features/notes/notes-api';
import { messages as getMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { APP_PORTALED_POPOVER_Z } from '@/lib/settings-shell-dialog-layer';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useSideChatStore } from '@/stores/side-chat-store';

import {
  buildSideChatInputHistory,
  EMPTY_SIDE_CHAT_ATTACHMENTS,
  EMPTY_SIDE_CHAT_CONTEXT_REFS,
  ignoreSideChatContextRef,
  ignoreSideChatSend,
  loadNoOlderSideChatMessages,
  noop,
  sameStringList,
  SIDE_CHAT_AT_MENTION_KINDS,
  userMessageText,
} from './side-chat-helpers';
import { limitSideChatDraft, SIDE_CHAT_DRAFT_BYTES, textBytes } from './side-chat-reading';
import { useSideChatSession } from './use-side-chat-session';

function PromoteToChatIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M12 13.5V6.5" />
      <path d="m9 9.5 3-3 3 3" />
    </svg>
  );
}

export function SideChatConversation({
  sideChatId,
  token,
  initialRunId,
  onRunIdChange,
  parentConversationId,
  visible = true,
}: {
  visible?: boolean;
  sideChatId: string;
  token?: string;
  initialRunId?: string;
  onRunIdChange: (id: string, runId?: string) => void;
  parentConversationId?: string;
}) {
  const location = useLocation();
  const draftText = useSideChatStore((state) => state.drafts[sideChatId]?.text ?? '');
  const draftAttachments = useSideChatStore((state) => state.drafts[sideChatId]?.attachments ?? EMPTY_SIDE_CHAT_ATTACHMENTS);
  const setDraftText = useCallback((text: string) => useSideChatStore.getState().setDraftText(sideChatId, text), [sideChatId]);
  const setDraftAttachments = useCallback((next: Attachment[]) => {
    useSideChatStore.getState().setDraftAttachments(sideChatId, next);
  }, [sideChatId]);
  const fresh = useSideChatStore((state) => state.tabs.find((tab) => tab.id === sideChatId)?.fresh);
  const truncated = useSideChatStore((state) => state.readings[sideChatId]?.truncated ?? false);
  const [promotionConfirmOpen, setPromotionConfirmOpen] = useState(false);
  const [editingFollowUpId, setEditingFollowUpId] = useState<string | null>(null);
  const stashedComposeDraftRef = useRef<{ text: string; attachments: Attachment[] } | null>(null);
  const autoPausedForEditRef = useRef(false);

  const language = useLocaleStore((state) => state.language);
  const m = getMessages(language);
  const sideChatMessages = m.sideChat;
  const gatewayToken = useGatewayStore((state) => state.conversationId);
  const effectiveToken = token ?? gatewayToken;

  const session = useSideChatSession({
    sideChatId,
    initialRunId,
    onRunIdChange,
    parentConversationId,
    visible,
    chatMessages: m.chat,
    sideChatMessages,
    setDraftText,
    setDraftAttachments,
  });

  useChatReadAloud(visible ? sideChatId : null, session.messages, session.running);

  const { data: chatAgentsData, mutate: mutateChatAgents } = useSWR(
    effectiveToken ? ['gateway-chat-agents', effectiveToken] : null,
    fetchChatAgents,
    { revalidateOnFocus: false },
  );
  useEffect(() => {
    if (!effectiveToken) return;
    const onConfigReload = (event: Event) => {
      if (isSkillsOnlyConfigReload((event as CustomEvent<unknown>).detail)) return;
      void mutateChatAgents(() => fetchChatAgents({ forceRefresh: true }));
    };
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, [effectiveToken, mutateChatAgents]);

  const selectableAgents = useMemo(() => chatAgentsData?.items ?? [], [chatAgentsData]);
  const currentAgentId = session.view?.config.agentId || chatAgentsData?.defaultId || 'main';
  const selectedAgent = useMemo(
    () => selectableAgents.find((agent) => agent.id.toLowerCase() === currentAgentId.trim().toLowerCase()),
    [selectableAgents, currentAgentId],
  );
  const externalAgentId = selectedAgent?.execution ? selectedAgent.id : undefined;
  const workspaceConversationId = parentConversationId ?? session.view?.context.parentConversationId ?? null;
  const commandPalettePanelRef = useRef<HTMLDivElement | null>(null);
  const shouldSyncSelectionRef = useRef(false);

  const attachments = useComposerAttachments({
    conversationId: sideChatId,
    chat: m.chat,
    initialAttachments: draftAttachments,
    onAttachmentsChange: setDraftAttachments,
  });
  const editor = useComposerEditor({
    receiveExternalFill: false,
    capabilities: SIDE_CHAT_COMPOSER_CAPABILITIES,
    agentId: currentAgentId,
    externalAgentId,
    conversationId: workspaceConversationId,
    disabled: !visible || Boolean(session.ended) || session.connectionUnavailable,
    initialValue: draftText,
    onValueChange: setDraftText,
    autoFocusKey: visible ? sideChatId : null,
    shouldSyncSelectionRef,
  });
  const onUnavailableSkill = useCallback(
    (item: SkillPaletteItem) => {
      const reason = item.availability.status === 'agent-denied'
        ? m.chat.commandPalette.skillAgentDeniedReason
        : m.chat.commandPalette.skillDisabledReason;
      const message = interpolate(m.chat.commandPalette.skillUnavailableMessage, {
        name: item.name,
        agent: currentAgentId || 'main',
        reason,
      });
      if (item.availability.status === 'agent-denied' && window.confirm(`${message}\n\n${m.chat.commandPalette.skillAddToAllowlistConfirm}`)) {
        void addSkillToAgentAllowlist(currentAgentId, item.canonicalName, workspaceConversationId).catch((err) => {
          window.alert(err instanceof Error ? err.message : String(err));
        });
        return;
      }
      window.alert(message);
    },
    [currentAgentId, m.chat.commandPalette, workspaceConversationId],
  );
  const pickers = useComposerPickers({
    capabilities: SIDE_CHAT_COMPOSER_CAPABILITIES,
    atMentionAllowedKinds: SIDE_CHAT_AT_MENTION_KINDS,
    fileReferenceMode: 'inline-wire',
    conversationId: workspaceConversationId,
    editorValue: editor.value,
    editorCursor: editor.cursor,
    isComposing: editor.isComposing || !visible || Boolean(session.ended) || session.connectionUnavailable,
    runBusy: session.running,
    thinkingLevel: session.view?.config.thinkingLevel ?? 'medium',
    editorRef: editor.editorRef,
    valueRef: editor.valueRef,
    resetEditor: editor.resetEditor,
    clearAttachments: attachments.clearAttachments,
    onSend: ignoreSideChatSend,
    currentAgentId,
    contextRefs: EMPTY_SIDE_CHAT_CONTEXT_REFS,
    onAddContextRef: ignoreSideChatContextRef,
    onUnavailableSkill,
    pendingFollowUpsCount: session.pendingFollowUps.length,
    maxPendingFollowUps: MAX_PENDING_FOLLOW_UPS,
    clearContextRefs: noop,
    commandPalettePanelRef,
  });
  shouldSyncSelectionRef.current = pickers.shouldSyncSelection;

  const { setError: setSessionError, saveAsChat: promoteSessionAsChat } = session;
  const inputHistory = useMemo(() => buildSideChatInputHistory(session.messages), [session.messages]);
  const inputHistoryRef = useRef<string[]>(inputHistory);
  inputHistoryRef.current = inputHistory;
  const getInputHistory = useCallback(() => inputHistoryRef.current, []);
  const onSideChatWireInput = useCallback((wire: string, caret: number) => {
    const next = limitSideChatDraft(wire);
    if (textBytes(wire) > SIDE_CHAT_DRAFT_BYTES) setSessionError(sideChatMessages.draftTooLong);
    editor.onWireInput(next, Math.min(caret, next.length));
  }, [editor.onWireInput, setSessionError, sideChatMessages.draftTooLong]);
  const {
    clearWalk: clearInputHistoryWalk,
    onWireInputClearWalk,
    tryInputHistoryArrow,
  } = useInputHistoryWalk({
    scopeKey: sideChatId,
    getHistory: getInputHistory,
    editorRef: editor.editorRef,
    valueRef: editor.valueRef,
    resetEditor: editor.resetEditor,
    onWireInput: onSideChatWireInput,
  });
  const prevInputHistoryRef = useRef<string[]>(inputHistory);
  useEffect(() => {
    if (!sameStringList(prevInputHistoryRef.current, inputHistory)) {
      prevInputHistoryRef.current = inputHistory;
      clearInputHistoryWalk();
    }
  }, [inputHistory, clearInputHistoryWalk]);

  const kbdRef = useRef({} as ComposerKbdContext);
  const {
    scrollRef,
    composerDockRef,
    showScrollToBottom,
    registerListContentRef,
    scrollToBottom,
    onScroll,
  } = useChatScrollViewport({
    hasToken: true,
    showSessionLoading: false,
    conversationId: sideChatId,
    chatMessages: session.messages,
    streaming: session.running,
    hasMore: false,
    loadingMore: false,
    loadMoreMessages: loadNoOlderSideChatMessages,
  });

  const submitDraft = () => {
    session.submitTurn({
      currentText: editor.valueRef.current,
      sentAttachments: attachments.attachmentsRef.current,
      wireAttachments: attachments.wireAttachmentsPayload(),
      onClearComposer: () => {
        clearInputHistoryWalk();
        editor.resetEditor();
        attachments.clearAttachments();
      },
      onRestoreComposer: (restored) => {
        clearInputHistoryWalk();
        editor.resetEditor({ nextText: restored.text });
        attachments.setAttachments(restored.attachments);
      },
    });
  };

  const queueDraft = () => {
    session.queueFollowUp({
      currentText: editor.valueRef.current,
      sentAttachments: attachments.attachmentsRef.current,
      wireAttachments: attachments.wireAttachmentsPayload(),
      onClearComposer: () => {
        clearInputHistoryWalk();
        editor.resetEditor();
        attachments.clearAttachments();
      },
      onRestoreComposer: (restored) => {
        clearInputHistoryWalk();
        editor.resetEditor({ nextText: restored.text });
        attachments.setAttachments(restored.attachments);
      },
    });
  };

  const releaseAutoPauseForEdit = useCallback(() => {
    if (!autoPausedForEditRef.current) return;
    autoPausedForEditRef.current = false;
    void session.resumeQueue();
  }, [session.resumeQueue]);

  const restoreStashedComposeDraft = useCallback(() => {
    const stashed = stashedComposeDraftRef.current;
    stashedComposeDraftRef.current = null;
    clearInputHistoryWalk();
    if (stashed) {
      editor.resetEditor({ nextText: stashed.text, focus: true });
      attachments.setAttachments(stashed.attachments);
    } else {
      editor.resetEditor({ nextText: '', focus: true });
      attachments.clearAttachments();
    }
  }, [attachments.clearAttachments, attachments.setAttachments, clearInputHistoryWalk, editor.resetEditor]);

  const beginEditFollowUp = useCallback((id: string) => {
    const row = session.pendingFollowUps.find((item) => item.id === id);
    if (!row) return;
    if (!editingFollowUpId) {
      stashedComposeDraftRef.current = {
        text: editor.valueRef.current,
        attachments: [...attachments.attachmentsRef.current],
      };
      if (!session.queuePaused) {
        autoPausedForEditRef.current = true;
        void session.pauseQueue();
      }
    }
    setEditingFollowUpId(id);
    clearInputHistoryWalk();
    attachments.setAttachments(wireFollowUpAttachmentsToComposer(row.attachments ?? []));
    editor.resetEditor({ nextText: row.text, focus: true });
  }, [
    attachments.attachmentsRef,
    attachments.setAttachments,
    clearInputHistoryWalk,
    editingFollowUpId,
    editor.resetEditor,
    editor.valueRef,
    session.pauseQueue,
    session.pendingFollowUps,
    session.queuePaused,
  ]);

  const cancelEditFollowUp = useCallback(() => {
    if (!editingFollowUpId) return;
    setEditingFollowUpId(null);
    restoreStashedComposeDraft();
    releaseAutoPauseForEdit();
  }, [editingFollowUpId, releaseAutoPauseForEdit, restoreStashedComposeDraft]);

  const editFollowUpAsNew = useCallback(() => {
    if (!editingFollowUpId) return;
    setEditingFollowUpId(null);
    stashedComposeDraftRef.current = null;
    releaseAutoPauseForEdit();
  }, [editingFollowUpId, releaseAutoPauseForEdit]);

  const saveEditFollowUp = useCallback(() => {
    if (!editingFollowUpId) return;
    const targetId = editingFollowUpId;
    void session.commitEditFollowUp(targetId, {
      text: editor.valueRef.current,
      wireAttachments: attachments.wireAttachmentsPayload(),
    }).then((saved) => {
      if (!saved) return;
      setEditingFollowUpId((current) => (current === targetId ? null : current));
      restoreStashedComposeDraft();
      releaseAutoPauseForEdit();
    });
  }, [
    attachments.wireAttachmentsPayload,
    editingFollowUpId,
    editor.valueRef,
    releaseAutoPauseForEdit,
    restoreStashedComposeDraft,
    session.commitEditFollowUp,
  ]);

  useEffect(() => {
    if (!editingFollowUpId) return;
    if (session.ended || !session.pendingFollowUps.some((item) => item.id === editingFollowUpId)) {
      setEditingFollowUpId(null);
      stashedComposeDraftRef.current = null;
      autoPausedForEditRef.current = false;
    }
  }, [editingFollowUpId, session.ended, session.pendingFollowUps]);

  const editUserMessage = useCallback((text: string) => {
    clearInputHistoryWalk();
    editor.resetEditor({ nextText: text, focus: true });
  }, [clearInputHistoryWalk, editor.resetEditor]);

  const currentPath = `${location.pathname}${location.search}`;
  const saveAssistantAsNote = useCallback(async (content: string) => {
    try {
      const note = await quickCapture(content.trim(), 'web');
      const href = noteDetailHref(currentPath, note.id);
      showComposerNotification('success', m.chat.messageSavedToNote, undefined, {
        href,
        actionLabel: language === 'zh' ? '打开笔记' : 'Open note',
      });
      return { id: note.id, href };
    } catch (cause) {
      showComposerNotification('error', cause instanceof Error ? cause.message : m.notes.quickCaptureFailed);
      throw cause;
    }
  }, [currentPath, language, m.chat.messageSavedToNote, m.notes.quickCaptureFailed]);

  const confirmAndSaveAsChat = useCallback(() => {
    setPromotionConfirmOpen(false);
    void promoteSessionAsChat();
  }, [promoteSessionAsChat]);

  const requestSaveAsChat = useCallback(() => {
    if (draftText.trim() || draftAttachments.length) {
      setPromotionConfirmOpen(true);
      return;
    }
    void promoteSessionAsChat();
  }, [draftAttachments.length, draftText, promoteSessionAsChat]);

  kbdRef.current = {
    adapters: pickers.adapters,
    send: editingFollowUpId ? saveEditFollowUp : submitDraft,
    runBusy: session.running,
    pendingFollowUpsCount: session.pendingFollowUps.length,
    submitFollowUp: queueDraft,
    editingFollowUpId,
    onCancelEditFollowUp: cancelEditFollowUp,
    attachmentsLen: attachments.attachments.length,
    contextRefsLen: 0,
    isComposing: editor.isComposing,
    valueRef: editor.valueRef,
    adjustHeight: editor.adjustHeight,
    editorRef: editor.editorRef,
    tryInputHistoryArrow,
  };
  const draftTooLong = textBytes(draftText) > SIDE_CHAT_DRAFT_BYTES;
  const hasDraft = Boolean(draftText.trim()) || attachments.attachments.length > 0;
  const editingFollowUpIndex = editingFollowUpId
    ? session.pendingFollowUps.findIndex((item) => item.id === editingFollowUpId)
    : -1;
  const runBusyState = session.running && !editingFollowUpId;
  const actionChat = {
    ...m.chat,
    sendMessage: editingFollowUpId
      ? m.chat.followUpSaveEdit
      : session.queuePaused
        ? m.chat.sendThisMessage
        : m.chat.sendMessage,
  };
  const showSavePill = !session.ended && session.messages.length > 0;
  const saveDisabled = session.promoting || session.running || session.connectionUnavailable || session.messages.length === 0;

  return (
    <div
      hidden={!visible}
      data-side-chat-shell=""
      className={cn(
        'relative min-h-0 flex-1 flex-col overflow-hidden',
        visible ? 'flex' : 'hidden',
        '[--chat-composer-bottom-radius:1rem]',
        '[--chat-composer-bottom-space:max(0.5rem,env(safe-area-inset-bottom))] sm:[--chat-composer-bottom-space:max(1rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div aria-hidden className="side-chat-top-fade pointer-events-none absolute inset-x-0 top-0 z-10" />
      {showSavePill ? (
        <div
          data-side-chat-toolbar=""
          className="pointer-events-none absolute right-3 top-2.5 z-30 flex items-center justify-end sm:right-4"
        >
          <Tooltip.Provider delayDuration={150}>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className="pointer-events-auto inline-flex">
                  <button
                    type="button"
                    data-side-chat-save=""
                    aria-label={sideChatMessages.saveAsChat}
                    aria-busy={session.promoting || undefined}
                    disabled={saveDisabled}
                    onClick={requestSaveAsChat}
                    className={cn(
                      'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-overlay/90 px-3 text-xs font-medium text-fg-muted shadow-surface backdrop-blur-md transition-[background-color,border-color,color,opacity,transform] duration-150 ease-out active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100',
                      'hover:border-edge hover:bg-surface-overlay hover:text-fg',
                      'disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 disabled:hover:border-edge-subtle disabled:hover:bg-surface-overlay/90 disabled:hover:text-fg-muted',
                      interaction.focusRingBase,
                    )}
                  >
                    {session.promoting ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                    ) : (
                      <PromoteToChatIcon className="size-3.5 shrink-0" />
                    )}
                    <span>{session.promoting ? sideChatMessages.savingChat : sideChatMessages.saveAsChat}</span>
                  </button>
                </span>
              </Tooltip.Trigger>
              {session.running ? (
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="bottom"
                    align="end"
                    sideOffset={8}
                    collisionPadding={12}
                    data-side-chat-save-tooltip=""
                    className={cn(
                      APP_PORTALED_POPOVER_Z,
                      'rounded-full border border-edge bg-surface-overlay px-3.5 py-1.5 text-xs font-medium text-fg shadow-popover select-none',
                    )}
                  >
                    {sideChatMessages.saveBusy}
                  </Tooltip.Content>
                </Tooltip.Portal>
              ) : null}
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      ) : null}
      <ChatFloatingBrowserBar
        conversationId={sideChatId}
        scrollRef={scrollRef}
        enabled={visible && !session.loading && !session.ended}
        live={session.running}
        usesHeaderOverlay={showSavePill}
        containerClassName="px-5"
        frameClassName="max-w-[var(--max-width-chat-frame)]"
      />
      <div
        ref={scrollRef}
        data-side-chat-scroll-viewport
        onScroll={onScroll}
        tabIndex={0}
        className="chat-messages chat-messages--wide-viewport relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-4 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]"
      >
        <div className="px-5">
          <div
            data-side-chat-message-frame
            className="mx-auto w-full min-w-0 max-w-[var(--max-width-chat-frame)]"
          >
            {session.loading && !session.messages.length ? (
              <div className="space-y-5" aria-busy="true" aria-label={sideChatMessages.creating}>
                <Skeleton className="ml-auto h-12 w-3/4" />
                <Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-4/5" />
              </div>
            ) : session.messages.length && visible ? (
              <MessageList
                messages={session.messages}
                authToken={token}
                conversationId={sideChatId}
                externalAgentId={externalAgentId}
                managesReadAloud={false}
                workspaceConversationId={parentConversationId}
                streaming={session.running}
                progress={null}
                reasoningLevel="on"
                registerListContentRef={registerListContentRef}
                deleteRoundDisabled={session.running || Boolean(session.ended)}
                onSaveAssistantAsNote={saveAssistantAsNote}
                allowSaveToSpace={false}
                onEditUserMessage={session.ended ? undefined : (message) => editUserMessage(userMessageText(message))}
                responseFeedbackEnabled={false}
              />
            ) : !session.ended ? (
              <div className="flex min-h-64 flex-col items-center justify-center text-center">
                <MessageSquarePlus className="mb-4 size-9 text-fg-muted" strokeWidth={1.5} />
                <h2 className="text-lg font-semibold text-fg">{sideChatMessages.title}</h2>
                <p className="mt-2 text-sm text-fg-muted">{fresh ? sideChatMessages.freshContext : sideChatMessages.emptyDescription}</p>
                <p className="mt-2 max-w-sm text-xs leading-5 text-fg-muted">{sideChatMessages.temporaryDescription}</p>
              </div>
            ) : null}
            {truncated && session.ended ? <p className="mt-3 text-xs text-fg-muted">{sideChatMessages.partialReading}</p> : null}
          </div>
        </div>
      </div>
      <div aria-hidden className="chat-composer-bottom-fade pointer-events-none absolute inset-x-0 bottom-0 z-[5]" />
      <div
        ref={composerDockRef}
        data-side-chat-composer-dock=""
        className="pointer-events-none absolute inset-x-0 bottom-0 z-10"
      >
        <div className="px-3">
          <div
            data-side-chat-composer-frame
            className="pointer-events-auto relative mx-auto w-full min-w-0 max-w-[calc(var(--max-width-chat-frame)+14px)] pt-2 pb-[var(--chat-composer-bottom-space)] sm:pt-4"
          >
            <ScrollToBottomDock
              visible={showScrollToBottom}
              onClick={() => scrollToBottom(true)}
              running={session.running}
            />
            {session.connectionLost && !session.ended ? (
              <div className="mb-2 rounded-xl border border-edge-subtle bg-surface-panel/95 px-3 py-2 shadow-surface backdrop-blur-sm">
                <p role="status" className="text-xs text-fg-muted">{sideChatMessages.connectionLost}</p>
              </div>
            ) : null}
            {session.notice ? (
              <div className="mb-2 rounded-xl border border-edge-subtle bg-surface-panel/95 px-3 py-2 shadow-surface backdrop-blur-sm">
                <p role="status" className="text-xs text-fg-muted">{session.notice}</p>
              </div>
            ) : null}
            {session.warning ? (
              <div className="mb-2 rounded-xl border border-edge-subtle bg-surface-panel/95 px-3 py-2 text-xs text-fg-muted shadow-surface backdrop-blur-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{session.remainingMs <= 0 ? sideChatMessages.verifying : sideChatMessages.expiring.replace('{{minutes}}', String(Math.max(1, Math.ceil(session.remainingMs / 60_000))))}</span>
                  <Button type="button" variant="ghost" className="ml-auto h-8 text-xs" disabled={session.extending || session.remainingMs <= 0} onClick={() => void session.extend()}>{sideChatMessages.keepAlive}</Button>
                </div>
              </div>
            ) : null}
            {session.clarify && !session.ended ? (
              <ClarifyPrompt
                prompt={{ ...session.clarify, durable: false }}
                submitting={session.clarifySubmitting}
                submitError={session.clarifyError}
                labels={m.chat}
                onSubmit={session.answerClarify}
                onAgentDecide={() => session.answerClarify({ response: { text: 'Use your best judgment and continue without additional user input.' } })}
                onCancel={session.stopRun}
              />
            ) : null}
            {session.connectionError ? (
              <div className="mb-2 rounded-xl border border-edge-subtle bg-surface-panel/95 px-3 py-2 shadow-surface backdrop-blur-sm">
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">{session.connectionError}</p>
              </div>
            ) : session.error ? (
              parseStructuredAgentRunError(session.error) || (parseAgentRunError(session.error)?.kind ?? 'unknown') !== 'unknown' ? (
                <div className="mb-2">
                  <AgentRunErrorBanner errorText={session.error} />
                </div>
              ) : (
                <div className="mb-2 rounded-xl border border-edge-subtle bg-surface-panel/95 px-3 py-2 shadow-surface backdrop-blur-sm">
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400">{session.error}</p>
                </div>
              )
            ) : null}
            {session.ended === 'promoted' && session.promotedConversationId ? (
              <div className="rounded-xl border border-edge bg-surface-panel p-4 shadow-elevated">
                <h2 className="text-base font-semibold" aria-live="polite">{sideChatMessages.savedTitle}</h2>
                <p className="mt-2 text-sm text-fg-muted">{sideChatMessages.savedDescription}</p>
                <Button type="button" variant="primary" className="mt-4" onClick={() => {
                  window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId: session.promotedConversationId } }));
                }}>{sideChatMessages.openSavedChat}</Button>
              </div>
            ) : session.ended ? (
              <div className="rounded-xl border border-edge bg-surface-panel p-4 shadow-elevated">
                <h2 className="text-base font-semibold" aria-live="polite">{session.ended === 'unavailable' ? sideChatMessages.unavailableTitle : sideChatMessages.expiredTitle}</h2>
                <p className="mt-2 text-sm text-fg-muted">{session.parentMissing ? sideChatMessages.parentMissing : session.ended === 'waiting' ? sideChatMessages.waitExpired : session.ended === 'unavailable' ? sideChatMessages.unavailableDescription : session.messages.length ? sideChatMessages.expiredDescription : sideChatMessages.unavailableDescription}</p>
                {draftText || draftAttachments.length ? <div className="mt-3"><label htmlFor={`side-chat-draft-${sideChatId}`} className="text-xs text-fg-muted">{sideChatMessages.unsentDraft}</label><ComposerAttachmentChips attachments={draftAttachments} topPadded={false} onRemove={attachments.removeAttachment} className="mt-1 rounded-t-lg" />{draftText ? <textarea id={`side-chat-draft-${sideChatId}`} value={draftText} onChange={(event) => setDraftText(limitSideChatDraft(event.target.value))} rows={3} className="mt-1 w-full resize-y rounded-lg border border-edge bg-surface-base p-2 text-sm" /> : null}</div> : null}
                <Button type="button" variant="primary" className="mt-4" disabled={session.recreating} onClick={() => {
                  if (session.parentMissing) { if (parentConversationId) useSideChatStore.getState().setOpen(parentConversationId, false); }
                  else void session.recreate();
                }}>{session.parentMissing ? sideChatMessages.closePaneAria : session.recreating ? sideChatMessages.creating : draftText.trim() || draftAttachments.length ? sideChatMessages.newWithDraft : sideChatMessages.newAria}</Button>
                {session.messages.length && !session.parentMissing ? <p className="mt-2 text-xs text-fg-muted">{sideChatMessages.replaceHint}</p> : null}
              </div>
            ) : (
              <form
                data-side-chat-composer
                onSubmit={(event) => {
                  event.preventDefault();
                  if (editingFollowUpId) saveEditFollowUp();
                  else submitDraft();
                }}
                className={cn(
                  session.clarify && 'opacity-55 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100',
                )}
              >
                <ComposerFrame
                    dragging={attachments.isDragging}
                    onDragOver={(event) => {
                      if (!event.dataTransfer?.types.includes('Files')) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'copy';
                      attachments.setIsDragging(true);
                    }}
                    onDragLeave={(event) => {
                      if (event.relatedTarget === null) attachments.setIsDragging(false);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      attachments.setIsDragging(false);
                      const files = event.dataTransfer?.files;
                      if (files?.length) void attachments.processFiles(Array.from(files));
                    }}
                  >
                    <input
                      ref={attachments.fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(event) => {
                        const files = event.target.files;
                        if (files) void attachments.processFiles(Array.from(files));
                        event.target.value = '';
                      }}
                    />
                    {session.queuePaused && !editingFollowUpId && session.pendingFollowUps.length > 0 ? (
                      <div className="flex items-center justify-between gap-3 border-b border-edge-subtle px-4 py-2 text-xs text-fg-muted">
                        <span>
                          {m.chat.queuePausedCount.replace('{count}', String(session.pendingFollowUps.length))}
                        </span>
                        <button
                          type="button"
                          disabled={session.connectionUnavailable || session.running}
                          className="shrink-0 font-medium text-accent-fg hover:underline disabled:opacity-40"
                          onClick={() => void session.resumeQueue()}
                        >
                          {m.chat.queueResume}
                        </button>
                      </div>
                    ) : null}
                    {session.pendingFollowUps.length > 0 ? (
                      <div className="max-h-[min(30vh,11rem)] shrink-0 overflow-y-auto overflow-x-hidden border-b border-edge-subtle/80 [scrollbar-gutter:stable] dark:border-edge-subtle/70">
                        <ChatPendingFollowUpStack
                          items={session.pendingFollowUps}
                          disabled={session.connectionUnavailable || session.agentSwitching || Boolean(editingFollowUpId)}
                          editingFollowUpId={editingFollowUpId}
                          onEditInComposer={beginEditFollowUp}
                          onRemove={session.removeFollowUp}
                          onMove={session.moveFollowUp}
                          onReorder={session.reorderFollowUp}
                          onSteer={session.steerFollowUp}
                          onSendSingle={session.sendFollowUp}
                          queuePaused={session.queuePaused}
                          queueIdle={!session.running}
                          steeringBusyId={session.steeringFollowUpId}
                        />
                      </div>
                    ) : null}
                    {editingFollowUpId ? (
                      <div
                        data-composer-edit-banner="followUp"
                        className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle bg-accent-soft/40 px-4 py-2 text-xs text-fg-muted"
                      >
                        <span className="min-w-0 truncate">
                          {editingFollowUpIndex >= 0
                            ? interpolate(m.chat.followUpEditingRow, { index: editingFollowUpIndex + 1 })
                            : m.chat.inputPlaceholderSteeringEdit}
                        </span>
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            disabled={session.connectionUnavailable}
                            className="text-fg-muted hover:text-fg hover:underline disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            onClick={editFollowUpAsNew}
                          >
                            {m.chat.editAsNewMessage}
                          </button>
                          <button
                            type="button"
                            className="font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            onClick={cancelEditFollowUp}
                          >
                            {m.chat.userMessageEditCancel}
                          </button>
                        </div>
                      </div>
                    ) : null}
                    <ComposerAttachmentChips
                      attachments={attachments.attachments}
                      topPadded={session.pendingFollowUps.length > 0}
                      onRemove={attachments.removeAttachment}
                    />
                    {session.view?.context.selections.length ? (
                      <div
                        className="mx-3 mt-3 inline-flex h-8 max-w-[calc(100%-1.5rem)] self-start items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-2.5 text-xs font-medium text-fg-muted sm:mx-4"
                        title={session.view.context.selections.map((selection) => selection.label || selection.text).join('\n')}
                      >
                        <MessageSquareText className="size-3.5 shrink-0" />
                        <span className="truncate">
                          {(session.view.context.selections.length === 1
                            ? sideChatMessages.selectionCount_one
                            : sideChatMessages.selectionCount_other
                          ).replace('{{count}}', String(session.view.context.selections.length))}
                        </span>
                      </div>
                    ) : null}
                    <div className={cn('relative px-4 @max-[30rem]/composer:px-3', !session.view?.context.selections.length && 'pt-1')}>
                      <AtMentionPicker
                        open={pickers.atPicker.open}
                        anchorRef={editor.editorRef}
                        items={pickers.atPicker.items}
                        selectedIndex={pickers.atPicker.selectedIndex}
                        loading={pickers.atPicker.loading}
                        query={pickers.atPicker.query}
                        noResults={pickers.atPicker.error ?? m.chat.atMention.noResults}
                        conversationId={workspaceConversationId}
                        recentLabel={m.chat.atMention.recentBadge}
                        sectionLabels={{
                          file: m.chat.atMention.files,
                          endpoint: m.chat.atMention.endpoints,
                          note: m.chat.atMention.notes,
                          session: m.chat.atMention.chats,
                          skill: m.chat.atMention.skills,
                          agent: m.chat.atMention.agents,
                          browser_tab: m.chat.atMention.browserTabs,
                        }}
                        ariaLabel={m.chat.atMention.placeholder}
                        onSelectItem={pickers.applyAtMention}
                      />
                      <CommandPalette
                        open={pickers.palette.open}
                        anchorRef={editor.editorRef}
                        panelRef={commandPalettePanelRef}
                        sections={pickers.palette.loadError ? [] : pickers.palette.sections}
                        flatItems={pickers.palette.loadError ? [] : pickers.palette.flatItems}
                        loading={pickers.palette.loading}
                        failedKinds={pickers.palette.failedKinds}
                        selectedIndex={pickers.palette.selectedIndex}
                        noResults={pickers.palette.loadError ?? m.chat.commandPalette.noResults}
                        sectionLoadFailedLabel={m.chat.commandPalette.sectionLoadFailed}
                        query={pickers.palette.query}
                        skillsLabel={m.chat.commandPalette.skillsSection}
                        commandsLabel={m.chat.commandPalette.commandsSection}
                        agentsLabel={m.chat.commandPalette.agentsSection}
                        currentAgentId={currentAgentId}
                        currentBadgeLabel={m.chat.commandPalette.currentBadge}
                        runBusy={session.running}
                        pendingFollowUpsCount={session.pendingFollowUps.length}
                        maxPendingFollowUps={MAX_PENDING_FOLLOW_UPS}
                        queueBadgeLabel={m.chat.commandPalette.queueBadge}
                        queueFullBadgeLabel={m.chat.commandPalette.queueFullBadge}
                        queueFullTooltip={m.chat.commandPalette.queueFullTooltip}
                        skillUnavailableLabel={m.chat.commandPalette.skillUnavailableBadge}
                        skillAgentDeniedLabel={m.chat.commandPalette.skillAgentDeniedBadge}
                        skillSourceLabels={{
                          builtin: m.chat.commandPalette.sourceBuiltin,
                          workspace: m.chat.commandPalette.sourceWorkspace,
                          global: m.chat.commandPalette.sourceGlobal,
                          extra: m.chat.commandPalette.sourceExtra,
                        }}
                        onSelectItem={pickers.applyPalette}
                      />
                      <ChatComposerInput
                        editorRef={editor.editorRef}
                        disabled={session.connectionUnavailable}
                        placeholder={
                          session.stopping
                            ? m.chat.inputStopping
                            : editingFollowUpId
                              ? m.chat.inputPlaceholderSteeringEdit
                              : session.running
                                ? m.chat.inputPlaceholderSteering
                                : m.chat.typeMessage
                        }
                        onWireInput={onWireInputClearWalk}
                        adjustHeight={editor.adjustHeight}
                        processFiles={attachments.processFiles}
                        processPastedText={attachments.processPastedText}
                        setIsComposing={editor.setIsComposing}
                        kbdRef={kbdRef}
                        chatMessages={m.chat}
                      />
                    </div>
                    <ComposerToolbarRow>
                      <ComposerAttachButton
                        disabled={session.connectionUnavailable || session.stopping}
                        attachmentCount={attachments.attachments.length}
                        maxAttachments={MAX_CHAT_ATTACHMENTS}
                        chat={m.chat}
                        onPickFiles={() => attachments.fileInputRef.current?.click()}
                      />
                      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 @max-[30rem]/composer:gap-1 @max-[26rem]/composer:[&:has([data-chat-agent-selector-trigger])_[data-composer-effort]]:hidden">
                        {session.view && selectableAgents.length > 1 ? (
                          <ChatAgentSelector
                            items={selectableAgents}
                            value={currentAgentId}
                            disabled={session.connectionUnavailable || session.running || session.agentSwitching}
                            placeholder={m.chat.agentPlaceholder}
                            searchPlaceholder={m.chat.agentSearchPlaceholder}
                            noMatches={m.chat.agentNoMatches}
                            variant="composer"
                            contentSide="top"
                            contentAlign="end"
                            onChange={(agentId) => void session.handleAgentChange(agentId)}
                          />
                        ) : null}
                        {session.view ? (
                          <ComposerModelConfigControl
                            chat={m.chat}
                            sessionModel={session.view.config.modelRef}
                            modelDisabled={session.connectionUnavailable || session.agentSwitching}
                            onModelChange={(modelRef, thinkingLevel) => session.saveModelConfig({ modelRef, thinkingLevel })}
                            thinkingLevel={session.view.config.thinkingLevel}
                            thinkingDisabled={session.connectionUnavailable || session.agentSwitching}
                            onThinkingChange={(thinkingLevel) => session.saveModelConfig({ thinkingLevel })}
                            externalAgentId={externalAgentId}
                            serviceTier={session.view.config.serviceTier}
                            onServiceTierChange={externalAgentId ? (serviceTier) => session.saveModelConfig({ serviceTier }) : undefined}
                          />
                        ) : null}
                      </div>
                      <ComposerRunControl
                        disabled={session.connectionUnavailable || session.agentSwitching || draftTooLong}
                        voiceActive={false}
                        runBusy={runBusyState}
                        stopping={session.stopping}
                        hasDraft={hasDraft}
                        canSteer={hasDraft && !session.connectionUnavailable && !session.agentSwitching && !draftTooLong}
                        canQueueFollowUp={hasDraft && !session.connectionUnavailable && !session.agentSwitching && !draftTooLong}
                        editingMode={editingFollowUpId ? 'followUp' : null}
                        chat={actionChat}
                        onSend={editingFollowUpId ? saveEditFollowUp : submitDraft}
                        onAbort={() => void session.stopRun()}
                        onSteer={submitDraft}
                        onQueueFollowUp={queueDraft}
                      />
                    </ComposerToolbarRow>
                  </ComposerFrame>
              </form>
            )}
            <ChatComplianceNotice compact />
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={promotionConfirmOpen}
        title={sideChatMessages.saveDraftTitle}
        description={sideChatMessages.saveDraftDescription}
        confirmLabel={sideChatMessages.saveDraftAction}
        cancelLabel={sideChatMessages.closeConfirmCancel}
        onConfirm={confirmAndSaveAsChat}
        onCancel={() => setPromotionConfirmOpen(false)}
      />
    </div>
  );
}
