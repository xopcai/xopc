import * as Tooltip from '@radix-ui/react-tooltip';
import type { ClarificationPresentation, ClarificationSubmission } from '@xopcai/gateway-contract';
import { parseUserTurnDocument, readClarificationPresentation } from '@xopcai/gateway-contract';
import { ChevronRight, Loader2, MessageSquarePlus, MessageSquareText, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import useSWR from 'swr';

import { noteDetailHref } from '@/features/notes/note-detail-route';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatFloatingBrowserBar } from '@/features/browser-preview/chat-floating-browser-bar';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { ChatComposerInput, type ComposerKbdContext } from '@/features/chat/composer/chat-composer-input';
import { ComposerAttachmentChips } from '@/features/chat/composer/composer-attachment-chips';
import { SIDE_CHAT_COMPOSER_CAPABILITIES } from '@/features/chat/composer/composer-capabilities';
import { ComposerFrame } from '@/features/chat/composer/composer-frame';
import { ComposerAttachButton, ComposerRunControl, ComposerToolbarRow } from '@/features/chat/composer/composer-toolbar';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import {
  interpolate,
  type ComposerContextRef,
  type ComposerSendHandler,
} from '@/features/chat/composer/composer.types';
import { COMPOSER_INPUT_HISTORY_MAX } from '@/features/chat/composer/composer-input-history';
import { useComposerAttachments } from '@/features/chat/composer/use-composer-attachments';
import { useComposerEditor } from '@/features/chat/composer/use-composer-editor';
import { useInputHistoryWalk } from '@/features/chat/composer/use-composer-input-history-walk';
import { useComposerPickers } from '@/features/chat/composer/use-composer-pickers';
import { ComposerModelConfigControl } from '@/features/chat/model/composer-model-config-control';
import type { AtMentionItemKind } from '@/features/chat/palette/at-mention-api';
import { AtMentionPicker } from '@/features/chat/palette/at-mention-picker';
import { CommandPalette } from '@/features/chat/palette/command-palette';
import { addSkillToAgentAllowlist } from '@/features/chat/palette/command-palette-api';
import type { SkillPaletteItem } from '@/features/chat/palette/command-palette.types';
import { MAX_CHAT_ATTACHMENTS, type Attachment } from '@/features/chat/attachments/attachment-utils';
import { MessageList } from '@/features/chat/messages/message-list';
import { AgentRunErrorBanner } from '@/features/chat/messages/agent-run-error-banner';
import { parseAgentRunError, parseStructuredAgentRunError } from '@/features/chat/messages/agent-run-error-parser';
import { useChatReadAloud } from '@/features/chat/messages/chat-read-aloud';
import { normalizeAgentMessages } from '@/features/chat/messages/agent-messages';
import { userMessageFromStreamPayload } from '@/features/chat/messages/user-message-from-stream';
import type { Message } from '@/features/chat/messages/messages.types';
import { ScrollToBottomDock } from '@/features/chat/scroll/scroll-to-bottom-button';
import { useChatScrollViewport } from '@/features/chat/scroll/use-chat-scroll-viewport';
import {
  appendTextDelta,
  appendThinkingDelta,
  appendToolStart,
  completeTool,
  finalizeStreamingThinking,
} from '@/features/chat/messages/streaming';
import { isSkillsOnlyConfigReload } from '@/features/gateway/config-reload-event';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { messages as getMessages, type SideChatMessages } from '@/i18n/messages';
import {
  SIDE_CHAT_WIDTH_MAX,
  SIDE_CHAT_WIDTH_MIN,
  useSideChatStore,
} from '@/stores/side-chat-store';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { APP_PORTALED_POPOVER_Z } from '@/lib/settings-shell-dialog-layer';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useWorkspaceTabDrag } from '@/features/right-workspace/use-workspace-tab-drag';
import { quickCapture } from '@/features/notes/notes-api';
import {
  abortSideChat,
  answerSideChatClarification,
  createSideChat,
  deleteSideChat,
  getSideChat,
  getSideChatMessages,
  heartbeatSideChat,
  promoteSideChat,
  extendSideChat,
  getSideChatClientInstanceId,
  sendSideChatInput,
  updateSideChatConfig,
} from './side-chat-api';
import type { SideChatTab, SideChatView } from './side-chat.types';
import { buildSideChatReading, limitSideChatDraft, SIDE_CHAT_DRAFT_BYTES, textBytes } from './side-chat-reading';

type SideChatClarifyPrompt = ClarificationPresentation & {
  requestId: string;
  kind: 'input' | 'approval';
  question: string;

  expiresAt?: number;
};
const SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY = 'xopc:side-chat-close-confirm-disabled:v1';
const loadNoOlderSideChatMessages = () => {};
const EMPTY_SIDE_CHAT_ATTACHMENTS: Attachment[] = [];
const EMPTY_SIDE_CHAT_CONTEXT_REFS: ComposerContextRef[] = [];
const SIDE_CHAT_AT_MENTION_KINDS: ReadonlySet<AtMentionItemKind> = new Set(['file', 'skill']);
const ignoreSideChatSend: ComposerSendHandler = () => undefined;
const ignoreSideChatContextRef = () => null;
const noop = () => {};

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

function isSideChatCloseConfirmDisabled(): boolean {
  try {
    return localStorage.getItem(SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

function disableSideChatCloseConfirm(): void {
  try {
    localStorage.setItem(SIDE_CHAT_CLOSE_CONFIRM_DISABLED_KEY, 'true');
  } catch {
    // Closing the side chat should still work when preferences cannot be persisted.
  }
}

function userMessageText(message: Message): string {
  if (message.role !== 'user') return '';
  return message.content
    .filter((block): block is Extract<Message['content'][number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

function buildSideChatInputHistory(messages: readonly Message[]): string[] {
  const history: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const text = userMessageText(messages[i]);
    if (!text || parseUserTurnDocument(text)) continue;
    if (history[history.length - 1] === text) continue;
    history.push(text);
    if (history.length >= COMPOSER_INPUT_HISTORY_MAX) break;
  }
  return history;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function attachmentNames(message: Message): string {
  return (message.attachments ?? []).map((attachment) => attachment.name ?? '').filter(Boolean).join('\n');
}

type SideChatFailure = {
  status?: number;
  body?: { code?: unknown; reason?: unknown; error?: unknown };
};

function isConfirmedSideChatExpired(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  return failure?.body?.code === 'EXPIRED' || failure?.status === 410;
}

function isConfirmedSideChatNotFound(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  return failure?.body?.code === 'NOT_FOUND';
}

function isRetryableSideChatFailure(cause: unknown): boolean {
  const failure = cause as SideChatFailure | null;
  const status = failure?.status;
  if (status === undefined || status >= 500 || status === 408 || status === 429) return true;
  // Reverse proxies such as FRP (frps) return HTTP 404 without a Gateway error code
  // while the tunnel is momentarily disconnected or reconnecting.
  return status === 404 && !failure?.body?.code;
}

function sideChatErrorMessage(cause: unknown, m: SideChatMessages): string {
  const code = (cause as { body?: { code?: unknown } } | null)?.body?.code;
  if (code === 'INVALID_REQUEST') {
    const detail = (cause as { body?: { error?: unknown } })?.body?.error;
    if (detail === 'clientInstanceId is required') return m.errorClientIdentity;
    return typeof detail === 'string' && detail.trim() ? `${m.errorInvalidRequest} ${detail}` : m.errorInvalidRequest;
  }
  if (code === 'NOT_FOUND') return m.errorNotFound;
  if (code === 'CONFLICT') return m.errorConflict;
  if (code === 'LIMIT_REACHED') return m.errorLimitReached;
  if (code === 'CAPACITY_REACHED') return m.errorCapacity;
  if (code === 'PARENT_NOT_FOUND') return m.parentMissing;
  if (code === 'INTERNAL_ERROR') return m.failed;
  return cause instanceof Error ? cause.message : String(cause);
}

function reconcilePendingUserMessages(
  loaded: Message[],
  pending: Map<string, Message>,
  pendingSteerIds?: Set<string>,
): Message[] {
  const next = [...loaded];
  for (const [id, optimistic] of pending) {
    const text = userMessageText(optimistic);
    const names = attachmentNames(optimistic);
    const timestamp = optimistic.timestamp ?? 0;
    const confirmed = next.some((message) => (
      message.role === 'user'
      && (
        (Boolean(optimistic.clientMessageId) && message.clientMessageId === optimistic.clientMessageId)
        || (
          userMessageText(message) === text
          && attachmentNames(message) === names
          && Math.abs((message.timestamp ?? timestamp) - timestamp) < 60_000
        )
      )
    ));
    if (confirmed) {
      pending.delete(id);
      if (optimistic.clientMessageId) pendingSteerIds?.delete(optimistic.clientMessageId);
      continue;
    }
    const insertAt = next.findIndex((message) => (message.timestamp ?? Number.POSITIVE_INFINITY) > timestamp);
    if (insertAt < 0) next.push(optimistic);
    else next.splice(insertAt, 0, optimistic);
  }
  return next;
}

export function SideChatColumn({ parentConversationId, embedded = false, visible = true }: { parentConversationId: string; embedded?: boolean; visible?: boolean }) {
  const workspace = useRightWorkspaceStore((s) => s.panes[parentConversationId]);
  const language = useLocaleStore((state) => state.language);
  const m = getMessages(language).sideChat;
  const open = useSideChatStore((state) => state.panes[parentConversationId]?.open === true);
  const allTabs = useSideChatStore((state) => state.tabs);
  const readings = useSideChatStore((state) => state.readings);
  const tabs = useMemo(
    () => allTabs.filter((tab) => tab.parentConversationId === parentConversationId),
    [allTabs, parentConversationId],
  );
  const standaloneActiveId = useSideChatStore((state) => state.panes[parentConversationId]?.activeId ?? null);
  const activeId = embedded ? workspace?.activeId?.replace(/^side:/, '') : standaloneActiveId;
  const pendingCreate = useSideChatStore((state) => state.pendingCreate);
  const requestCreate = useSideChatStore((state) => state.requestCreate);
  const claimPendingCreate = useSideChatStore((state) => state.claimPendingCreate);
  const finishCreate = useSideChatStore((state) => state.finishCreate);
  const addTab = useSideChatStore((state) => state.addTab);
  const reorderTabs = useSideChatStore((state) => state.reorderTabs);
  const removeTab = useSideChatStore((state) => state.removeTab);
  const setActive = useSideChatStore((state) => state.setActive);
  const setOpen = useSideChatStore((state) => state.setOpen);
  const widthPx = useSideChatStore((state) => state.widthPx);
  const setWidthPx = useSideChatStore((state) => state.setWidthPx);
  const setTabRunId = useSideChatStore((state) => state.setTabRunId);
  const token = useGatewayStore((state) => state.conversationId);
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const creating = useSideChatStore((state) => Boolean(state.creatingRequests[parentConversationId]));
  const [createError, setCreateError] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);
  const [pendingCloseId, setPendingCloseId] = useState<string | null>(null);
  const [dontAskCloseAgain, setDontAskCloseAgain] = useState(false);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const headerTabDrag = useWorkspaceTabDrag({
    containerRef: headerRef,
    tabCount: tabs.length,
    onReorder: reorderTabs,
  });

  useEffect(() => {
    if (!pendingCreate || pendingCreate.parentConversationId !== parentConversationId) return;
    const request = claimPendingCreate(parentConversationId, pendingCreate.requestId);
    if (!request) return;
    setCreateError(null);
    const gateway = useGatewayStore.getState();
    useRightWorkspaceStore.getState().setNotice(parentConversationId, '');
    const before = useRightWorkspaceStore.getState().panes[parentConversationId];
    const beforeActive = before?.activeId;
    void createSideChat(request.parentConversationId, request.selections)
      .then((sideChat) => {
        if (useGatewayStore.getState().conversationId !== gateway.conversationId || useGatewayStore.getState().baseUrl !== gateway.baseUrl) return;
        const wasOpen = useSideChatStore.getState().panes[sideChat.parentConversationId]?.open === true;
        const after = useRightWorkspaceStore.getState();
        const activate = !embedded || (after.scope === parentConversationId && after.panes[parentConversationId]?.open === true && after.panes[parentConversationId]?.activeId === beforeActive);
        addTab({ id: sideChat.id, parentConversationId: sideChat.parentConversationId, title: 'Side chat' }, activate);
        if (!wasOpen) setOpen(sideChat.parentConversationId, false);
      })
      .catch((error) => {
        setCreateError(sideChatErrorMessage(error, m));
        if (embedded) useRightWorkspaceStore.getState().setNotice(parentConversationId, sideChatErrorMessage(error, m));
      })
      .finally(() => {
        finishCreate(request.parentConversationId, request.requestId);
      });
  }, [addTab, claimPendingCreate, embedded, finishCreate, m, parentConversationId, pendingCreate, setOpen]);

  const [closing, setClosing] = useState(false);
  const [closeFailedId, setCloseFailedId] = useState<string | null>(null);
  const removeClosedTab = useCallback((id: string) => {
    removeTab(id);
    setCloseFailedId(null);
    setCreateError(null);
    setPendingCloseId(null);
    useRightWorkspaceStore.getState().setNotice(parentConversationId, '');
  }, [parentConversationId, removeTab]);
  const closeTab = useCallback(async (id: string) => {
    const promoted = useSideChatStore.getState().tabs.find((tab) => tab.id === id)?.promotedConversationId;
    setClosing(true);
    try {
      if (!promoted) await deleteSideChat(id);
      removeClosedTab(id);
    } catch (error) {
      if (isConfirmedSideChatNotFound(error) || isConfirmedSideChatExpired(error)) removeClosedTab(id);
      else {
        setPendingCloseId(null);
        setCloseFailedId(id);
        setCreateError(sideChatErrorMessage(error, m));
        if (embedded) useRightWorkspaceStore.getState().setNotice(parentConversationId, sideChatErrorMessage(error, m));
      }
    } finally { setClosing(false); }
  }, [embedded, m, parentConversationId, removeClosedTab]);

  const requestCloseTab = useCallback((id: string) => {
    const state = useSideChatStore.getState();
    const tab = state.tabs.find((candidate) => candidate.id === id);
    const reading = state.readings[id];
    const sideDraft = state.drafts[id];
    if (tab?.promotedConversationId) {
      void closeTab(id);
      return;
    }
    const empty = reading && !reading.messages.length && !reading.truncated
      && !sideDraft?.text.trim() && !sideDraft?.attachments.length && !tab?.runId;
    if (empty || isSideChatCloseConfirmDisabled()) {
      void closeTab(id);
      return;
    }
    setDontAskCloseAgain(false);
    setPendingCloseId(id);
  }, [closeTab]);

  const onResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = useSideChatStore.getState().widthPx;
    const pointerId = event.pointerId;
    event.currentTarget.setPointerCapture(pointerId);
    setResizing(true);
    const onMove = (move: PointerEvent) => {
      const next = Math.min(SIDE_CHAT_WIDTH_MAX, Math.max(SIDE_CHAT_WIDTH_MIN, startWidth + startX - move.clientX));
      document.getElementById('app-side-chat-panel')?.style.setProperty('--side-chat-panel-px', `${next}px`);
    };
    const onDone = (done: PointerEvent) => {
      const next = Math.min(SIDE_CHAT_WIDTH_MAX, Math.max(SIDE_CHAT_WIDTH_MIN, startWidth + startX - done.clientX));
      setWidthPx(next);
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onDone);
      window.removeEventListener('pointercancel', onDone);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onDone);
    window.addEventListener('pointercancel', onDone);
  }, [setWidthPx]);

  useEffect(() => {
    if (!embedded) return;
    const close = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (tabs.some((tab) => tab.id === id) && !closing) requestCloseTab(id);
    };
    window.addEventListener('workspace-close-sidechat', close);
    return () => window.removeEventListener('workspace-close-sidechat', close);
  }, [closing, embedded, requestCloseTab, tabs]);

  if (!embedded && !open) return null;
  return (
    <aside
      id={!embedded || visible ? 'app-side-chat-panel' : undefined}
      aria-label={m.paneAria}
      className={cn(
        embedded ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : 'relative flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-edge bg-surface-base',
        !embedded && 'max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-50 max-md:w-[min(92vw,34rem)] max-md:shadow-popover',
        !embedded && 'app-side-chat-expanded-width app-side-chat-panel-enter',
        embedded && !visible && 'hidden',
        resizing && 'side-chat-panel-resizing',
      )}
      style={{ '--side-chat-panel-px': `${widthPx}px` } as CSSProperties}
    >
      {!embedded ? <div
        role="separator"
        aria-orientation="vertical"
        aria-label={m.resizeAria}
        onPointerDown={onResize}
        className="absolute left-0 top-0 z-20 hidden h-full w-2 cursor-col-resize touch-none md:block"
      />
      : null}
      <div ref={headerRef} data-side-chat-header className={cn("h-11 shrink-0 items-center gap-1 overflow-x-auto px-2", embedded ? "hidden" : "flex")}>
        {tabs.map((tab) => {
          const dragging = headerTabDrag.draggedId === tab.id;
          const dropBefore = headerTabDrag.dropTarget?.id === tab.id && headerTabDrag.dropTarget.position === 'before';
          const dropAfter = headerTabDrag.dropTarget?.id === tab.id && headerTabDrag.dropTarget.position === 'after';
          const canDrag = tabs.length > 1;
          return (
            <div
              key={tab.id}
              data-workspace-tab-id={tab.id}
              data-tab-dragging={dragging ? 'true' : undefined}
              draggable={false}
              onPointerDown={(event) => headerTabDrag.handleTabPointerDown(tab.id, event)}
              style={dragging ? { transform: `translate3d(${headerTabDrag.dragOffsetX}px, 0, 0)`, zIndex: 20 } : undefined}
              className={cn(
                'relative flex h-8 shrink-0 items-center rounded-lg pl-3 text-sm',
                tab.id === activeId ? 'bg-surface-hover text-fg' : 'text-fg-muted',
                canDrag && 'select-none cursor-grab',
                dragging && 'cursor-grabbing border border-edge bg-surface-panel text-fg opacity-95 shadow-popover',
              )}
            >
              {dropBefore ? <span data-tab-drop-indicator="before" aria-hidden className="pointer-events-none absolute -left-0.5 top-1/2 z-30 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent" /> : null}
              <button type="button" draggable={false} className={cn('max-w-40 truncate', canDrag && (dragging ? 'cursor-grabbing' : 'cursor-grab'))} onClick={() => setActive(tab.id)}>{tab.title === 'Side chat' ? m.title : tab.title}{tab.ended ? ` · ${tab.ended === 'promoted' ? m.savedLabel : m.endedLabel}` : ''}</button>
              <button type="button" data-tab-close draggable={false} className="flex size-8 items-center justify-center rounded-md hover:bg-surface-active" aria-label={m.closeAria} onClick={() => requestCloseTab(tab.id)}>
                <X className="size-3.5" />
              </button>
              {dropAfter ? <span data-tab-drop-indicator="after" aria-hidden className="pointer-events-none absolute -right-0.5 top-1/2 z-30 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent" /> : null}
            </div>
          );
        })}
        <Button
          type="button"
          variant="ghost"
          className="size-8 shrink-0 p-0"
          aria-label={m.newAria}
          title={m.newAria}
          disabled={creating}
          onClick={() => requestCreate(parentConversationId)}
        >
          <Plus className="size-4" />
        </Button>
        <Button type="button" variant="ghost" className="ml-auto size-8 shrink-0 p-0" aria-label={m.closePaneAria} onClick={() => setOpen(parentConversationId, false)}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
      {createError && (activeTab || embedded) ? <div className="shrink-0 border-b border-edge px-4 py-2 text-xs text-fg-muted" role="status">
        <div className="mx-auto w-full max-w-[var(--max-width-chat-frame)]">
          <p>{createError}</p>
          {closeFailedId ? <div className="mt-2">
            <p>{m.closeFailedDescription}</p>
            <Button type="button" variant="ghost" disabled={closing} onClick={() => void closeTab(closeFailedId)}>{m.retryClose}</Button>
            <Button type="button" variant="ghost" disabled={closing} onClick={() => {
              removeClosedTab(closeFailedId);
            }}>{m.closeLocalTab}</Button>
          </div> : null}
          {allTabs.filter((tab) => !tab.ended).map((tab) => <button key={tab.id} type="button" className="mr-2 mt-1 rounded border border-edge px-2 py-1" onClick={() => {
            setActive(tab.id);
            window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId: tab.parentConversationId } }));
          }}>{tab.title === 'Side chat' ? m.title : tab.title}</button>)}
        </div>
      </div> : null}
      {embedded ? tabs.filter((tab) => !tab.ended || readings[tab.id] || (visible && workspace?.activeId === `side:${tab.id}`)).map((tab) => (
        <SideChatConversation key={`${tab.id}:${token ?? ''}`} sideChatId={tab.id} token={token ?? undefined}
          initialRunId={tab.runId} onRunIdChange={setTabRunId} parentConversationId={parentConversationId}
          visible={visible && workspace?.activeId === `side:${tab.id}`} />
      )) : activeTab ? (
        <SideChatConversation
          key={`${activeTab.id}:${token ?? ''}`}
          sideChatId={activeTab.id}
          token={token ?? undefined}
          initialRunId={activeTab.runId}
          onRunIdChange={setTabRunId}
          parentConversationId={parentConversationId}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
          <MessageSquarePlus className="mb-4 size-10 text-fg-muted" strokeWidth={1.5} />
          <h2 className="text-lg font-semibold text-fg">{m.title}</h2>
          <p className="mt-2 max-w-sm text-sm leading-6 text-fg-muted">{m.temporaryDescription}</p>
          {creating ? <Skeleton className="mt-4 h-4 w-32" /> : null}
          {createError ? (
            <>
              <p className="mt-4 text-xs text-red-600 dark:text-red-400" role="alert">{createError}</p>
              <Button className="mt-3" disabled={creating} onClick={() => requestCreate(parentConversationId)}>{m.retryCreate}</Button>
            </>
          ) : null}
        </div>
      )}
      <ConfirmDialog
        open={pendingCloseId !== null}
        title={tabs.find((tab) => tab.id === pendingCloseId)?.runId ? m.stopCloseTitle : m.closeConfirmTitle}
        description={tabs.find((tab) => tab.id === pendingCloseId)?.runId ? m.stopCloseDescription : m.closeConfirmDescription}
        confirmLabel={tabs.find((tab) => tab.id === pendingCloseId)?.runId ? m.stopCloseAction : m.closeConfirmAction}
        cancelLabel={m.closeConfirmCancel}
        checkboxLabel={m.closeConfirmDontAskAgain}
        checkboxChecked={dontAskCloseAgain}
        onCheckboxCheckedChange={setDontAskCloseAgain}
        destructive
        onConfirm={() => {
          if (closing) return;
          const id = pendingCloseId;
          if (!id) return;
          if (dontAskCloseAgain) disableSideChatCloseConfirm();
          setDontAskCloseAgain(false);
          void closeTab(id);
        }}
        onCancel={() => {
          setPendingCloseId(null);
          setDontAskCloseAgain(false);
        }}
      />
    </aside>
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
  const [view, setView] = useState<SideChatView | null>(null);
  const [messages, setMessages] = useState<Message[]>(() => useSideChatStore.getState().readings[sideChatId]?.messages ?? []);
  const draftText = useSideChatStore((state) => state.drafts[sideChatId]?.text ?? '');
  const draftAttachments = useSideChatStore((state) => state.drafts[sideChatId]?.attachments ?? EMPTY_SIDE_CHAT_ATTACHMENTS);
  const setDraftText = useCallback((text: string) => useSideChatStore.getState().setDraftText(sideChatId, text), [sideChatId]);
  const setDraftAttachments = useCallback((next: Attachment[]) => {
    useSideChatStore.getState().setDraftAttachments(sideChatId, next);
  }, [sideChatId]);
  const [ended, setEnded] = useState<SideChatTab['ended']>(() => useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.ended);
  const [loading, setLoading] = useState(!ended);
  const [connectionLost, setConnectionLost] = useState(false);
  const connectionLostRef = useRef(connectionLost);
  connectionLostRef.current = connectionLost;
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const connectionUnavailable = connectionLost || connectionError !== null;
  const [extending, setExtending] = useState(false);
  const [recreating, setRecreating] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [promotionConfirmOpen, setPromotionConfirmOpen] = useState(false);
  const [promotedConversationId, setPromotedConversationId] = useState(() => (
    useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.promotedConversationId
  ));
  const [parentMissing, setParentMissing] = useState(false);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const [clockOffset, setClockOffset] = useState(0);
  const fresh = useSideChatStore((state) => state.tabs.find((tab) => tab.id === sideChatId)?.fresh);
  const truncated = useSideChatStore((state) => state.readings[sideChatId]?.truncated ?? false);
  const activeRef = useRef(true);
  const endedRef = useRef(ended);
  const gatewayIdentity = useRef(useGatewayStore.getState());
  const sameGateway = useCallback(() => gatewayIdentity.current.conversationId === useGatewayStore.getState().conversationId
    && gatewayIdentity.current.baseUrl === useGatewayStore.getState().baseUrl, []);
  const isCurrent = useCallback(() => activeRef.current && sameGateway(), [sameGateway]);
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; }; }, []);
  const [running, setRunning] = useState(Boolean(initialRunId));
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  useEffect(() => {
    if (!running) {
      stoppingRef.current = false;
      setStopping(false);
    }
  }, [running]);
  useChatReadAloud(visible ? sideChatId : null, messages, running);
  const [runId, setRunId] = useState<string | undefined>(initialRunId);
  const [error, setError] = useState<string | null>(null);
  const [clarify, setClarify] = useState<SideChatClarifyPrompt | null>(null);
  const [clarifySubmitting, setClarifySubmitting] = useState(false);
  const [clarifyError, setClarifyError] = useState<string | null>(null);
  const shouldSyncSelectionRef = useRef(false);
  const messageRevisionRef = useRef(0);
  const lastViewAt = useRef(0);
  const submittingRef = useRef(false);
  const promotingRef = useRef(false);
  const pendingUserMessagesRef = useRef(new Map<string, Message>());
  const pendingSteerIdsRef = useRef(new Set<string>());
  const language = useLocaleStore((state) => state.language);
  const m = getMessages(language);
  const sideChatMessages = m.sideChat;
  const gatewayToken = useGatewayStore((state) => state.conversationId);
  const effectiveToken = token ?? gatewayToken;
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
  const currentAgentId = view?.config.agentId || chatAgentsData?.defaultId || 'main';
  const selectedAgent = useMemo(
    () => selectableAgents.find((agent) => agent.id === currentAgentId),
    [selectableAgents, currentAgentId],
  );
  const externalAgentId = selectedAgent?.execution ? selectedAgent.id : undefined;
  const workspaceConversationId = parentConversationId ?? view?.context.parentConversationId ?? null;
  const commandPalettePanelRef = useRef<HTMLDivElement | null>(null);
  const [agentSwitching, setAgentSwitching] = useState(false);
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
    disabled: !visible || Boolean(ended) || connectionUnavailable,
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
    isComposing: editor.isComposing || !visible || Boolean(ended) || connectionUnavailable,
    runBusy: running,
    thinkingLevel: view?.config.thinkingLevel ?? 'medium',
    editorRef: editor.editorRef,
    valueRef: editor.valueRef,
    resetEditor: editor.resetEditor,
    clearAttachments: attachments.clearAttachments,
    onSend: ignoreSideChatSend,
    currentAgentId,
    contextRefs: EMPTY_SIDE_CHAT_CONTEXT_REFS,
    onAddContextRef: ignoreSideChatContextRef,
    onUnavailableSkill,
    pendingFollowUpsCount: 0,
    maxPendingFollowUps: 0,
    clearContextRefs: noop,
    commandPalettePanelRef,
  });
  shouldSyncSelectionRef.current = pickers.shouldSyncSelection;
  const inputHistory = useMemo(() => buildSideChatInputHistory(messages), [messages]);
  const inputHistoryRef = useRef<string[]>(inputHistory);
  inputHistoryRef.current = inputHistory;
  const getInputHistory = useCallback(() => inputHistoryRef.current, []);
  const onSideChatWireInput = useCallback((wire: string, caret: number) => {
    const next = limitSideChatDraft(wire);
    if (textBytes(wire) > SIDE_CHAT_DRAFT_BYTES) setError(sideChatMessages.draftTooLong);
    editor.onWireInput(next, Math.min(caret, next.length));
  }, [editor.onWireInput, sideChatMessages.draftTooLong]);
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
    showScrollToBottom,
    registerListContentRef,
    scrollToBottom,
    onScroll,
  } = useChatScrollViewport({
    hasToken: true,
    showSessionLoading: false,
    conversationId: sideChatId,
    chatMessages: messages,
    streaming: running,
    hasMore: false,
    loadingMore: false,
    loadMoreMessages: loadNoOlderSideChatMessages,
  });

  useEffect(() => {
    if (isCurrent() && (messages.length || !loading)) useSideChatStore.getState().rememberMessages(sideChatId, messages);
  }, [messages, loading, sideChatId, isCurrent]);

  const finish = useCallback((reason: NonNullable<SideChatTab['ended']>) => {
    if (!isCurrent() || endedRef.current) return;
    endedRef.current = reason;
    messageRevisionRef.current += 1;
    setEnded(reason);
    setRunning(false);
    setRunId(undefined);
    setClarify(null);
    setView(null);
    setNotice('');
    setError(null);
    setConnectionLost(false);
    setConnectionError(null);
    setLoading(false);
    pendingSteerIdsRef.current.clear();
    setMessages((current) => buildSideChatReading(current).messages);
    useSideChatStore.getState().markEnded(sideChatId, reason);
  }, [isCurrent, sideChatId]);

  const handleFailure = useCallback((cause: unknown) => {
    if (!isCurrent()) return;
    if (promotingRef.current) return;
    const failure = cause as SideChatFailure | null;
    if (isConfirmedSideChatExpired(cause)) {
      finish(failure?.body?.reason === 'waiting' ? 'waiting' : 'idle');
    } else if (isConfirmedSideChatNotFound(cause)) {
      finish('unavailable');
    } else {
      const retryable = isRetryableSideChatFailure(cause);
      setConnectionLost(retryable);
      setConnectionError(retryable ? null : sideChatErrorMessage(cause, sideChatMessages));
    }
    setLoading(false);
  }, [finish, isCurrent, sideChatMessages]);

  const applyView = useCallback((sideChat: SideChatView) => {
    if (!isCurrent() || endedRef.current) return;
    const receivedAt = sideChat.serverNow ? Date.parse(sideChat.serverNow) : 0;
    if (receivedAt && receivedAt < lastViewAt.current) return;
    lastViewAt.current = receivedAt;
    setView(sideChat);
    setConnectionLost(false);
    setConnectionError(null);
    if (sideChat.serverNow) setClockOffset(Date.parse(sideChat.serverNow) - Date.now());
    setNow(Date.now());
    setRunning(sideChat.status !== 'idle');
    setRunId(sideChat.runId);
    onRunIdChange(sideChatId, sideChat.runId);
    setClarify(sideChat.clarification ?? null);
  }, [isCurrent, onRunIdChange, sideChatId]);

  const reload = useCallback(async () => {
    const revision = messageRevisionRef.current;
    try {
      const [sideChat, wireMessages] = await Promise.all([getSideChat(sideChatId), getSideChatMessages(sideChatId)]);
      if (!isCurrent() || endedRef.current) return;
      if (messageRevisionRef.current === revision) {
        applyView(sideChat);
        setMessages(reconcilePendingUserMessages(
          normalizeAgentMessages(wireMessages),
          pendingUserMessagesRef.current,
          pendingSteerIdsRef.current,
        ));
      }
      setLoading(false);
    } catch (cause) { handleFailure(cause); }
  }, [applyView, handleFailure, isCurrent, sideChatId]);

  useEffect(() => {
    if (ended) return;
    void reload();
    let polling = false;
    const sync = async () => {
      if (polling || endedRef.current) return;
      polling = true;
      const revision = messageRevisionRef.current;
      try {
        if (connectionLostRef.current) {
          await reload();
        } else {
          const sideChat = await heartbeatSideChat(sideChatId);
          if (sideChat && revision === messageRevisionRef.current) applyView(sideChat);
        }
      } catch (cause) { handleFailure(cause); }
      finally { polling = false; }
    };
    const timer = window.setInterval(() => { setNow(Date.now()); void sync(); }, 30_000);
    const resume = () => { if (document.visibilityState !== 'hidden') void reload(); };
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('gateway-realtime-connected', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('gateway-realtime-connected', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [ended, reload, applyView, handleFailure, sideChatId]);

  useEffect(() => {
    if (ended || !connectionLost) return;
    let retrying = false;
    const timer = window.setInterval(() => {
      if (retrying || endedRef.current || document.visibilityState === 'hidden') return;
      retrying = true;
      void reload().finally(() => { retrying = false; });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [connectionLost, ended, reload]);

  useEffect(() => {
    if (ended) return;
    return subscribeRealtimeTopic(`side-chat:${getSideChatClientInstanceId()}:${sideChatId}`, {
      onEvent: (event) => { if (event.event === 'expired') finish((event.data as { reason?: string })?.reason === 'waiting' ? 'waiting' : 'idle'); },
      onGap: () => reload(),
    });
  }, [ended, finish, reload, sideChatId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const lastReadCount = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const receivedWhileHidden = useRef(false);
  useEffect(() => {
    if (visible) { lastReadCount.current = messages.length; receivedWhileHidden.current = false; }
    useSideChatStore.getState().setTabStatus(sideChatId, {
      waiting: Boolean(clarify), disconnected: connectionLost,
      unread: !visible && (receivedWhileHidden.current || messages.length > lastReadCount.current),
    });
  }, [clarify, connectionLost, messages, runId, sideChatId, visible]);

  const remainingMs = view?.expiresAt ? Date.parse(view.expiresAt) - (now + clockOffset) : Infinity;
  const warning = !ended && !connectionUnavailable && remainingMs <= 5 * 60_000;
  const extend = async () => {
    if (extending || endedRef.current) return;
    setExtending(true);
    try {
      const sideChat = await extendSideChat(sideChatId);
      if (!isCurrent() || endedRef.current) return;
      applyView(sideChat);
      setError(null);
      setNotice(sideChatMessages.extended);
    } catch (cause) {
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      if (!endedRef.current) setError(sideChatMessages.extendFailed);
    } finally { setExtending(false); }
  };

  const recreate = async () => {
    const parent = parentConversationId ?? useSideChatStore.getState().tabs.find((tab) => tab.id === sideChatId)?.parentConversationId;
    if (!parent || recreating) return;
    setRecreating(true);
    setError(null);
    try {
      const next = await createSideChat(parent, []);
      if (!sameGateway()) return;
      useSideChatStore.getState().replaceTab(sideChatId, { id: next.id, parentConversationId: parent, title: 'Side chat' });
    } catch (cause) {
      if (!isCurrent()) return;
      if ((cause as { body?: { code?: string } }).body?.code === 'PARENT_NOT_FOUND') setParentMissing(true);
      setError(sideChatErrorMessage(cause, sideChatMessages));
    } finally { setRecreating(false); }
  };

  const mutateAssistant = useCallback((change: (message: Message) => void) => {
    messageRevisionRef.current += 1;
    setMessages((current) => {
      const next = structuredClone(current);
      const pendingSteerIndex = next.findIndex((message) => (
        Boolean(message.clientMessageId && pendingSteerIdsRef.current.has(message.clientMessageId))
      ));
      const end = pendingSteerIndex >= 0 ? pendingSteerIndex : next.length;
      let assistant = end > 0 ? next[end - 1] : undefined;
      if (assistant?.role !== 'assistant') {
        assistant = { role: 'assistant', content: [], timestamp: Date.now() };
        next.splice(end, 0, assistant);
      }
      change(assistant);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!runId || ended) return;
    return subscribeRealtimeTopic(`run:${runId}`, {
      onEvent: (event) => {
        if (!isCurrent() || endedRef.current) return;
        if (!visibleRef.current) receivedWhileHidden.current = true;
        const envelope = event.data as { payload?: Record<string, unknown> } | undefined;
        const payload = envelope?.payload ?? {};
        if (event.event === 'user_message') {
          const rawMessage = payload.message && typeof payload.message === 'object'
            ? payload.message as Record<string, unknown>
            : {};
          const userMsg = userMessageFromStreamPayload({
            ...rawMessage,
            turnId: typeof rawMessage.turnId === 'string' ? rawMessage.turnId : runId,
          });
          if (userMsg) {
            messageRevisionRef.current += 1;
            if (userMsg.clientMessageId) {
              pendingSteerIdsRef.current.delete(userMsg.clientMessageId);
            }
            setMessages((current) => {
              const next = [...current];
              let matchIndex = userMsg.clientMessageId
                ? next.findIndex((msg) => msg.role === 'user' && msg.clientMessageId === userMsg.clientMessageId)
                : -1;
              if (matchIndex >= 0) {
                for (const [id, pending] of pendingUserMessagesRef.current) {
                  if (pending.clientMessageId === userMsg.clientMessageId) {
                    pendingUserMessagesRef.current.delete(id);
                    break;
                  }
                }
              } else {
                const text = userMessageText(userMsg);
                const names = attachmentNames(userMsg);
                const ts = userMsg.timestamp ?? Date.now();
                for (const [id, pending] of pendingUserMessagesRef.current) {
                  if (
                    userMessageText(pending) === text
                    && attachmentNames(pending) === names
                    && Math.abs((pending.timestamp ?? ts) - ts) < 60_000
                  ) {
                    matchIndex = next.findIndex((msg) => msg.renderKey === pending.renderKey);
                    pendingUserMessagesRef.current.delete(id);
                    if (pending.clientMessageId) pendingSteerIdsRef.current.delete(pending.clientMessageId);
                    break;
                  }
                }
              }
              if (matchIndex >= 0) {
                const existing = next[matchIndex];
                next[matchIndex] = {
                  ...userMsg,
                  renderKey: existing.renderKey,
                  attachments: userMsg.attachments?.length ? userMsg.attachments : existing.attachments,
                };
                return next;
              }
              const pendingSteerIndex = next.findIndex((msg) => (
                Boolean(msg.clientMessageId && pendingSteerIdsRef.current.has(msg.clientMessageId))
              ));
              if (pendingSteerIndex >= 0) next.splice(pendingSteerIndex, 0, userMsg);
              else next.push(userMsg);
              return next;
            });
          }
        }
        else if (event.event === 'assistant_message_start') mutateAssistant(() => {});
        else if (event.event === 'assistant_delta') mutateAssistant((message) => appendTextDelta(message.content, String(payload.delta ?? ''), String(payload.messageId ?? '')));
        else if (event.event === 'thinking_delta') mutateAssistant((message) => appendThinkingDelta(message.content, String(payload.delta ?? ''), true));
        else if (event.event === 'thinking_end') mutateAssistant((message) => finalizeStreamingThinking(message.content));
        else if (event.event === 'tool_start') mutateAssistant((message) => appendToolStart(message.content, String(payload.toolName ?? 'tool'), payload.args, String(payload.toolCallId ?? ''), Date.now(), payload.activity as never));
        else if (event.event === 'tool_end') mutateAssistant((message) => completeTool(message.content, String(payload.toolName ?? 'tool'), payload.status === 'error', payload.result, String(payload.toolCallId ?? ''), Date.now(), payload.activity as never));
        else if (event.event === 'clarify_request') {
          setClarify({
            ...readClarificationPresentation(payload),
            expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined,
            requestId: String(payload.requestId ?? ''),
            kind: payload.kind === 'approval' ? 'approval' : 'input',
            question: String(payload.question ?? ''),


          });
          setClarifyError(null);
          void reload();
        } else if (event.event === 'error') setError(String(payload.message ?? sideChatMessages.failed));
        else if (event.event === 'run_end') {
          pendingSteerIdsRef.current.clear();
          setRunning(false);
          setRunId(undefined);
          onRunIdChange(sideChatId, undefined);
          setClarify(null);
          void reload();
        }
      },
      onGap: () => reload(),
    });
  }, [ended, isCurrent, mutateAssistant, onRunIdChange, reload, runId, sideChatId, sideChatMessages.failed]);

  const submitDraft = () => {
    const currentText = editor.valueRef.current;
    const content = currentText.trim();
    const wireAttachments = attachments.wireAttachmentsPayload();
    if ((!content && wireAttachments.length === 0) || stoppingRef.current || submittingRef.current || endedRef.current || connectionUnavailable) return;
    if (textBytes(content) > SIDE_CHAT_DRAFT_BYTES) { setError(sideChatMessages.draftTooLong); return; }
    const isSteer = running;
    const sentDraft = {
      text: currentText,
      attachments: [...attachments.attachmentsRef.current],
    };
    submittingRef.current = true;
    clearInputHistoryWalk();
    editor.resetEditor();
    attachments.clearAttachments();
    setError(null);
    messageRevisionRef.current += 1;
    const optimisticId = crypto.randomUUID();
    const optimisticMessage: Message = {
      role: 'user',
      content: content ? [{ type: 'text', text: content }] : [],
      attachments: sentDraft.attachments,
      timestamp: Date.now(),
      renderKey: `side-chat-user:${optimisticId}`,
      ...(isSteer ? { clientMessageId: optimisticId } : {}),
    };
    pendingUserMessagesRef.current.set(optimisticId, optimisticMessage);
    if (isSteer) pendingSteerIdsRef.current.add(optimisticId);
    setMessages((current) => [...current, optimisticMessage]);
    if (!isSteer) setRunning(true);
    const request = isSteer
      ? sendSideChatInput(sideChatId, content, wireAttachments, {
          delivery: 'steer',
          clientMessageId: optimisticId,
        })
      : sendSideChatInput(sideChatId, content, wireAttachments);
    void request
      .then((result) => {
        const nextRunId = typeof result === 'string' ? result : result.runId;
        const effectiveDelivery = typeof result === 'string' ? 'next' : result.delivery;
        if (effectiveDelivery === 'next') {
          pendingSteerIdsRef.current.delete(optimisticId);
        }
        if (!sameGateway() || endedRef.current) return;
        useSideChatStore.getState().setTabRunId(sideChatId, nextRunId);
        if (!isCurrent()) return;
        if (isSteer) setClarify(null);
        setRunning(true);
        setRunId(nextRunId);
        onRunIdChange(sideChatId, nextRunId);
      })
      .catch((cause: unknown) => {
        pendingSteerIdsRef.current.delete(optimisticId);
        if (!sameGateway()) return;
        const state = useSideChatStore.getState();
        if (!isCurrent() && !state.tabs.some((tab) => tab.id === sideChatId)) return;
        const currentDraft = useSideChatStore.getState().drafts[sideChatId] ?? { text: '', attachments: [] };
        const restoredDraft = {
          text: currentDraft.text ? `${sentDraft.text}\n${currentDraft.text}` : sentDraft.text,
          attachments: [...sentDraft.attachments, ...currentDraft.attachments],
        };
        if (isCurrent()) {
          clearInputHistoryWalk();
          editor.resetEditor({ nextText: restoredDraft.text });
          attachments.setAttachments(restoredDraft.attachments);
        } else {
          setDraftText(restoredDraft.text);
          setDraftAttachments(restoredDraft.attachments);
        }
        pendingUserMessagesRef.current.delete(optimisticId);
        const reading = state.readings[sideChatId];
        if (reading) state.rememberMessages(sideChatId, reading.messages.filter((message) => message.renderKey !== optimisticMessage.renderKey));
        if (!isCurrent()) return;
        setMessages((current) => current.filter((message) => message.renderKey !== optimisticMessage.renderKey));
        if (!isSteer) setRunning(false);
        if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
        else setError(sideChatErrorMessage(cause, sideChatMessages));
      }).finally(() => { submittingRef.current = false; });
  };

  const answerClarify = async (submission: ClarificationSubmission) => {
    if (!clarify || endedRef.current) return;
    setClarifySubmitting(true);
    setClarifyError(null);
    try {
      await answerSideChatClarification(sideChatId, clarify.requestId, submission);
      setClarify(null);
      void reload();
    } catch (cause) {
      if (isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setClarifyError(sideChatErrorMessage(cause, sideChatMessages));
    } finally {
      setClarifySubmitting(false);
    }
  };

  const stopRun = async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    try {
      await abortSideChat(sideChatId, runId);
      if (isCurrent()) setClarify(null);
    } catch (cause) {
      if (!isCurrent()) return;
      stoppingRef.current = false;
      setStopping(false);
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
    }
  };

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

  const saveAsChat = useCallback(async () => {
    if (promotingRef.current || running || endedRef.current || messages.length === 0) return;
    promotingRef.current = true;
    setPromoting(true);
    setPromotionConfirmOpen(false);
    setError(null);
    try {
      const result = await promoteSideChat(sideChatId);
      if (!sameGateway()) return;
      endedRef.current = 'promoted';
      setEnded('promoted');
      setPromotedConversationId(result.conversationId);
      setRunning(false);
      setRunId(undefined);
      setClarify(null);
      setView(null);
      onRunIdChange(sideChatId, undefined);
      useSideChatStore.getState().markPromoted(sideChatId, result.conversationId);
      showComposerNotification('success', sideChatMessages.savedTitle, undefined, {
        href: `/chat/${encodeURIComponent(result.conversationId)}`,
      });
    } catch (cause) {
      if (!isCurrent()) return;
      setError(sideChatErrorMessage(cause, sideChatMessages) || sideChatMessages.saveFailed);
    } finally {
      promotingRef.current = false;
      if (isCurrent()) setPromoting(false);
    }
  }, [isCurrent, messages.length, onRunIdChange, running, sameGateway, sideChatId, sideChatMessages]);

  const requestSaveAsChat = useCallback(() => {
    if (draftText.trim() || draftAttachments.length) {
      setPromotionConfirmOpen(true);
      return;
    }
    void saveAsChat();
  }, [draftAttachments.length, draftText, saveAsChat]);

  const saveModelConfig = useCallback(async (patch: { modelRef?: string; thinkingLevel?: string; serviceTier?: string | null }) => {
    const next = await updateSideChatConfig(sideChatId, patch);
    if (isCurrent() && !endedRef.current) setView(next);
  }, [isCurrent, sideChatId]);

  const handleAgentChange = useCallback(async (nextAgentId: string) => {
    const normalized = nextAgentId.trim().toLowerCase();
    if (!normalized || normalized === view?.config.agentId || agentSwitching || running || endedRef.current) return;
    setAgentSwitching(true);
    setError(null);
    try {
      const next = await updateSideChatConfig(sideChatId, { agentId: normalized });
      if (isCurrent() && !endedRef.current) setView(next);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isConfirmedSideChatNotFound(cause) || isConfirmedSideChatExpired(cause)) handleFailure(cause);
      else setError(sideChatErrorMessage(cause, sideChatMessages));
    } finally {
      if (isCurrent()) setAgentSwitching(false);
    }
  }, [agentSwitching, handleFailure, isCurrent, running, sideChatId, sideChatMessages, view?.config.agentId]);

  kbdRef.current = {
    adapters: pickers.adapters,
    send: submitDraft,
    runBusy: running,
    pendingFollowUpsCount: 0,
    editingFollowUpId: null,
    onCancelEditFollowUp: () => {},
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
  const saveDisabled = promoting || running || connectionUnavailable || messages.length === 0;
  const saveTooltip = promoting
    ? sideChatMessages.savingChat
    : running
      ? sideChatMessages.saveBusy
      : sideChatMessages.saveAsChat;

  return (
    <div hidden={!visible} className={cn("relative min-h-0 flex-1 flex-col", visible ? "flex" : "hidden")}>
      {!ended ? (
        <div
          data-side-chat-toolbar=""
          data-workspace-toolbar=""
          className="flex h-11 shrink-0 items-center justify-end gap-1 border-b border-edge-subtle/70 bg-surface-base px-3 sm:px-4"
        >
          <Tooltip.Provider delayDuration={150}>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className="inline-flex">
                  <button
                    type="button"
                    data-side-chat-save=""
                    aria-label={sideChatMessages.saveAsChat}
                    aria-busy={promoting || undefined}
                    disabled={saveDisabled}
                    onClick={requestSaveAsChat}
                    className={cn(
                      'inline-flex size-9 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg-muted',
                      interaction.focusRingPanel,
                    )}
                  >
                    {promoting ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                      <PromoteToChatIcon className="size-[18px]" />
                    )}
                  </button>
                </span>
              </Tooltip.Trigger>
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
                  {saveTooltip}
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <ChatFloatingBrowserBar
          conversationId={sideChatId}
          scrollRef={scrollRef}
          enabled={visible && !loading && !ended}
          live={running}
          containerClassName="px-5"
          frameClassName="max-w-[var(--max-width-chat-frame)]"
        />
        <div
          ref={scrollRef}
          data-side-chat-scroll-viewport
          onScroll={onScroll}
          tabIndex={0}
          className="chat-messages chat-messages--wide-viewport h-full overflow-y-auto overflow-x-hidden py-4 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]"
        >
          <div className="px-5">
            <div
              data-side-chat-message-frame
              className="mx-auto w-full min-w-0 max-w-[var(--max-width-chat-frame)]"
            >
              {loading && !messages.length ? (
                <div className="space-y-5" aria-busy="true" aria-label={sideChatMessages.creating}>
                  <Skeleton className="ml-auto h-12 w-3/4" />
                  <Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-4/5" />
                </div>
              ) : messages.length && visible ? (
                <MessageList
                  messages={messages}
                  authToken={token}
                  conversationId={sideChatId}
                  managesReadAloud={false}
                  workspaceConversationId={parentConversationId}
                  streaming={running}
                  progress={null}
                  reasoningLevel="on"
                  registerListContentRef={registerListContentRef}
                  deleteRoundDisabled={running || Boolean(ended)}
                  onSaveAssistantAsNote={saveAssistantAsNote}
                  allowSaveToSpace={false}
                  onEditUserMessage={ended ? undefined : (message) => editUserMessage(userMessageText(message))}
                  responseFeedbackEnabled={false}
                />
              ) : !ended ? (
                <div className="flex min-h-64 flex-col items-center justify-center text-center">
                  <MessageSquarePlus className="mb-4 size-9 text-fg-muted" strokeWidth={1.5} />
                  <h2 className="text-lg font-semibold text-fg">{sideChatMessages.title}</h2>
                  <p className="mt-2 text-sm text-fg-muted">{fresh ? sideChatMessages.freshContext : sideChatMessages.emptyDescription}</p>
                  <p className="mt-2 max-w-sm text-xs leading-5 text-fg-muted">{sideChatMessages.temporaryDescription}</p>
                </div>
              ) : null}
              {truncated && ended ? <p className="mt-3 text-xs text-fg-muted">{sideChatMessages.partialReading}</p> : null}
            </div>
          </div>
        </div>
        <ScrollToBottomDock
          visible={showScrollToBottom}
          onClick={() => scrollToBottom(true)}
          edge="bottom"
          running={running}
        />
      </div>
      {connectionLost && !ended ? (
        <div className="shrink-0 px-4 py-2">
          <p role="status" className="mx-auto w-full max-w-[var(--max-width-chat-frame)] text-xs text-fg-muted">{sideChatMessages.connectionLost}</p>
        </div>
      ) : null}
      {notice ? (
        <div className="shrink-0 px-4 py-2">
          <p role="status" className="mx-auto w-full max-w-[var(--max-width-chat-frame)] text-xs text-fg-muted">{notice}</p>
        </div>
      ) : null}
      {warning ? (
        <div className="shrink-0 border-t border-edge px-4 py-2 text-xs text-fg-muted">
          <div className="mx-auto flex w-full max-w-[var(--max-width-chat-frame)] flex-wrap items-center gap-2">
            <span>{remainingMs <= 0 ? sideChatMessages.verifying : sideChatMessages.expiring.replace('{{minutes}}', String(Math.max(1, Math.ceil(remainingMs / 60_000))))}</span>
            <Button type="button" variant="ghost" className="ml-auto h-8 text-xs" disabled={extending || remainingMs <= 0} onClick={() => void extend()}>{sideChatMessages.keepAlive}</Button>
          </div>
        </div>
      ) : null}
      {clarify && !ended ? (
        <div className="shrink-0 border-t border-edge px-3 pt-3">
          <div className="mx-auto w-full max-w-[calc(var(--max-width-chat-frame)+14px)]">
            <ClarifyPrompt
              prompt={{ ...clarify, durable: false }}
              submitting={clarifySubmitting}
              submitError={clarifyError}
              labels={m.chat}
              onSubmit={answerClarify}
              onAgentDecide={() => answerClarify({ response: { text: 'Use your best judgment and continue without additional user input.' } })}
              onCancel={stopRun}
            />
          </div>
        </div>
      ) : null}
      {connectionError ? (
        <div className="shrink-0 border-t border-edge px-4 py-2">
          <p role="alert" className="mx-auto w-full max-w-[var(--max-width-chat-frame)] text-xs text-red-600 dark:text-red-400">{connectionError}</p>
        </div>
      ) : error ? (
        parseStructuredAgentRunError(error) || (parseAgentRunError(error)?.kind ?? 'unknown') !== 'unknown' ? (
          <div className="shrink-0 border-t border-edge px-3 pt-3">
            <div className="mx-auto w-full max-w-[calc(var(--max-width-chat-frame)+14px)]">
              <AgentRunErrorBanner errorText={error} />
            </div>
          </div>
        ) : (
          <div className="shrink-0 border-t border-edge px-4 py-2">
            <p role="alert" className="mx-auto w-full max-w-[var(--max-width-chat-frame)] text-xs text-red-600 dark:text-red-400">{error}</p>
          </div>
        )
      ) : null}
      {ended === 'promoted' && promotedConversationId ? (
        <div className="shrink-0 border-t border-edge p-3">
          <div className="mx-auto w-full max-w-[calc(var(--max-width-chat-frame)+14px)] rounded-xl border border-edge bg-surface-panel p-4">
            <h2 className="text-base font-semibold" aria-live="polite">{sideChatMessages.savedTitle}</h2>
            <p className="mt-2 text-sm text-fg-muted">{sideChatMessages.savedDescription}</p>
            <Button type="button" variant="primary" className="mt-4" onClick={() => {
              window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId: promotedConversationId } }));
            }}>{sideChatMessages.openSavedChat}</Button>
          </div>
        </div>
      ) : ended ? (
        <div className="shrink-0 border-t border-edge p-3">
          <div className="mx-auto w-full max-w-[calc(var(--max-width-chat-frame)+14px)] rounded-xl border border-edge bg-surface-panel p-4">
            <h2 className="text-base font-semibold" aria-live="polite">{ended === 'unavailable' ? sideChatMessages.unavailableTitle : sideChatMessages.expiredTitle}</h2>
            <p className="mt-2 text-sm text-fg-muted">{parentMissing ? sideChatMessages.parentMissing : ended === 'waiting' ? sideChatMessages.waitExpired : ended === 'unavailable' ? sideChatMessages.unavailableDescription : messages.length ? sideChatMessages.expiredDescription : sideChatMessages.unavailableDescription}</p>
            {draftText || draftAttachments.length ? <div className="mt-3"><label htmlFor={`side-chat-draft-${sideChatId}`} className="text-xs text-fg-muted">{sideChatMessages.unsentDraft}</label><ComposerAttachmentChips attachments={draftAttachments} topPadded={false} onRemove={attachments.removeAttachment} className="mt-1 rounded-t-lg" />{draftText ? <textarea id={`side-chat-draft-${sideChatId}`} value={draftText} onChange={(event) => setDraftText(limitSideChatDraft(event.target.value))} rows={3} className="mt-1 w-full resize-y rounded-lg border border-edge bg-surface-base p-2 text-sm" /> : null}</div> : null}
            <Button type="button" variant="primary" className="mt-4" disabled={recreating} onClick={() => {
              if (parentMissing) { if (parentConversationId) useSideChatStore.getState().setOpen(parentConversationId, false); }
              else void recreate();
            }}>{parentMissing ? sideChatMessages.closePaneAria : recreating ? sideChatMessages.creating : draftText.trim() || draftAttachments.length ? sideChatMessages.newWithDraft : sideChatMessages.newAria}</Button>
            {messages.length && !parentMissing ? <p className="mt-2 text-xs text-fg-muted">{sideChatMessages.replaceHint}</p> : null}
          </div>
        </div>
      ) : <form data-side-chat-composer onSubmit={(event) => { event.preventDefault(); submitDraft(); }} className="shrink-0 p-3">
        <div
          data-side-chat-composer-frame
          className="mx-auto w-full min-w-0 max-w-[calc(var(--max-width-chat-frame)+14px)]"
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
          <ComposerAttachmentChips
            attachments={attachments.attachments}
            topPadded={false}
            onRemove={attachments.removeAttachment}
          />
          {view?.context.selections.length ? (
            <div
              className="mx-3 mt-3 inline-flex h-8 max-w-[calc(100%-1.5rem)] self-start items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-2.5 text-xs font-medium text-fg-muted sm:mx-4"
              title={view.context.selections.map((selection) => selection.label || selection.text).join('\n')}
            >
              <MessageSquareText className="size-3.5 shrink-0" />
              <span className="truncate">
                {(view.context.selections.length === 1
                  ? sideChatMessages.selectionCount_one
                  : sideChatMessages.selectionCount_other
                ).replace('{{count}}', String(view.context.selections.length))}
              </span>
            </div>
          ) : null}
          <div className={cn('relative px-4 @max-[30rem]/composer:px-3', !view?.context.selections.length && 'pt-1')}>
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
              runBusy={running}
              pendingFollowUpsCount={0}
              maxPendingFollowUps={0}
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
              disabled={connectionUnavailable}
              placeholder={m.chat.typeMessage}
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
              disabled={connectionUnavailable || stopping}
              attachmentCount={attachments.attachments.length}
              maxAttachments={MAX_CHAT_ATTACHMENTS}
              chat={m.chat}
              onPickFiles={() => attachments.fileInputRef.current?.click()}
            />
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 @max-[30rem]/composer:gap-1 @max-[26rem]/composer:[&:has([data-chat-agent-selector-trigger])_[data-composer-effort]]:hidden">
              {view && selectableAgents.length > 1 ? (
                <ChatAgentSelector
                  items={selectableAgents}
                  value={currentAgentId}
                  disabled={connectionUnavailable || running || agentSwitching}
                  placeholder={m.chat.agentPlaceholder}
                  searchPlaceholder={m.chat.agentSearchPlaceholder}
                  noMatches={m.chat.agentNoMatches}
                  variant="composer"
                  contentSide="top"
                  contentAlign="end"
                  onChange={(agentId) => void handleAgentChange(agentId)}
                />
              ) : null}
              {view ? (
                <ComposerModelConfigControl
                  chat={m.chat}
                  sessionModel={view.config.modelRef}
                  modelDisabled={connectionUnavailable || agentSwitching}
                  onModelChange={(modelRef, thinkingLevel) => saveModelConfig({ modelRef, thinkingLevel })}
                  thinkingLevel={view.config.thinkingLevel}
                  thinkingDisabled={connectionUnavailable || agentSwitching}
                  onThinkingChange={(thinkingLevel) => saveModelConfig({ thinkingLevel })}
                  externalAgentId={externalAgentId}
                  serviceTier={view.config.serviceTier}
                  onServiceTierChange={externalAgentId ? (serviceTier) => saveModelConfig({ serviceTier }) : undefined}
                />
              ) : null}
            </div>
            <ComposerRunControl
              disabled={connectionUnavailable || agentSwitching || draftTooLong}
              voiceActive={false}
              runBusy={running}
              stopping={stopping}
              hasDraft={hasDraft}
              canSteer={hasDraft && !connectionUnavailable && !agentSwitching && !draftTooLong}
              chat={m.chat}
              onSend={submitDraft}
              onAbort={() => void stopRun()}
              onSteer={submitDraft}
            />
          </ComposerToolbarRow>
        </ComposerFrame>
        </div>
      </form>}
      <ConfirmDialog
        open={promotionConfirmOpen}
        title={sideChatMessages.saveDraftTitle}
        description={sideChatMessages.saveDraftDescription}
        confirmLabel={sideChatMessages.saveDraftAction}
        cancelLabel={sideChatMessages.closeConfirmCancel}
        onConfirm={() => void saveAsChat()}
        onCancel={() => setPromotionConfirmOpen(false)}
      />
    </div>
  );
}
