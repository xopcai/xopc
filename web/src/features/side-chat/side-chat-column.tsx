import { ChevronRight, MessageSquarePlus, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useWorkspaceTabDrag } from '@/features/right-workspace/use-workspace-tab-drag';
import { messages as getMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import {
  SIDE_CHAT_WIDTH_MAX,
  SIDE_CHAT_WIDTH_MIN,
  useSideChatStore,
} from '@/stores/side-chat-store';

import { createSideChat, deleteSideChat } from './side-chat-api';
import { SideChatConversation } from './side-chat-conversation';
import {
  disableSideChatCloseConfirm,
  isConfirmedSideChatExpired,
  isConfirmedSideChatNotFound,
  isSideChatCloseConfirmDisabled,
  sideChatErrorMessage,
} from './side-chat-helpers';

export { SideChatConversation };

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
        const code = typeof (error as { body?: { code?: unknown } } | null)?.body?.code === 'string'
          ? (error as { body: { code: string } }).body.code
          : undefined;
        const message = sideChatErrorMessage(error, m);
        setCreateError(message);
        if (embedded) useRightWorkspaceStore.getState().setNotice(parentConversationId, message, code);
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
      <div ref={headerRef} data-side-chat-header className={cn('h-11 shrink-0 items-center gap-1 overflow-x-auto px-2', embedded ? 'hidden' : 'flex')}>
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
