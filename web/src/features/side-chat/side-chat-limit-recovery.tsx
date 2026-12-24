import { X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { useSideChatStore } from '@/stores/side-chat-store';

import { deleteSideChat, listSideChats } from './side-chat-api';
import { isConfirmedSideChatExpired, isConfirmedSideChatNotFound } from './side-chat-helpers';

type ActiveSideChatItem = {
  id: string;
  parentConversationId: string;
  parentTitle?: string;
  preview?: string;
};

function fallbackLocalSideChats(): ActiveSideChatItem[] {
  return useSideChatStore.getState().tabs
    .filter((tab) => !tab.ended && !tab.promotedConversationId)
    .map((tab) => ({
      id: tab.id,
      parentConversationId: tab.parentConversationId,
      parentTitle: tab.title === 'Side chat' ? undefined : tab.title,
    }));
}

export function SideChatLimitRecovery({
  currentScope,
  zh,
  onRetry,
}: {
  currentScope: string;
  zh: boolean;
  onRetry: () => void;
}) {
  const [items, setItems] = useState<ActiveSideChatItem[] | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closeError, setCloseError] = useState('');
  const [limit, setLimit] = useState(100);

  useEffect(() => {
    let cancelled = false;
    void listSideChats()
      .then((result) => {
        if (cancelled) return;
        setLimit(result.limit);
        setItems(result.sideChats.map((chat) => ({
          id: chat.id,
          parentConversationId: chat.parentConversationId,
          parentTitle: chat.parentTitle,
          preview: chat.preview,
        })));
      })
      .catch(() => {
        if (cancelled) return;
        setItems(fallbackLocalSideChats());
      });
    return () => { cancelled = true; };
  }, []);

  async function handleClose(item: ActiveSideChatItem) {
    if (closingId) return;
    setClosingId(item.id);
    setCloseError('');
    try {
      await deleteSideChat(item.id);
      useSideChatStore.getState().removeTab(item.id);
      setItems((prev) => (prev ?? []).filter((entry) => entry.id !== item.id));
    } catch (error) {
      if (isConfirmedSideChatNotFound(error) || isConfirmedSideChatExpired(error)) {
        useSideChatStore.getState().removeTab(item.id);
        setItems((prev) => (prev ?? []).filter((entry) => entry.id !== item.id));
      } else {
        setCloseError(zh ? '关闭失败，请稍后重试。' : 'Could not close side chat. Try again.');
      }
    } finally {
      setClosingId(null);
    }
  }

  function handleOpen(item: ActiveSideChatItem) {
    const store = useSideChatStore.getState();
    if (!store.tabs.some((tab) => tab.id === item.id)) {
      store.addTab({ id: item.id, parentConversationId: item.parentConversationId, title: 'Side chat' }, true);
    } else {
      store.setActive(item.id);
    }
    if (item.parentConversationId !== currentScope) {
      window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { conversationId: item.parentConversationId } }));
    }
  }

  if (items === null) {
    return (
      <div className="mt-2 space-y-1.5" aria-busy="true">
        <Skeleton className="h-7 w-full" />
        <Skeleton className="h-7 w-4/5" />
      </div>
    );
  }

  const slotFreed = items.length < limit;

  return (
    <div className="mt-2 space-y-1.5" data-side-chat-limit-recovery>
      {items.length > 0 ? (
        <ul className="max-h-60 space-y-1 overflow-y-auto">
          {items.map((item) => {
            const label = item.parentTitle || item.preview || (zh ? '临时对话' : 'Side chat');
            const detail = item.parentTitle && item.preview ? item.preview : undefined;
            const isCurrent = item.parentConversationId === currentScope;
            return (
              <li key={item.id} className="flex items-center justify-between gap-2 rounded-md border border-edge-subtle bg-surface-panel px-2.5 py-1.5 text-xs">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left text-fg hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  title={detail ? `${label} — ${detail}` : label}
                  onClick={() => handleOpen(item)}
                >
                  <span className="font-medium">{label}</span>
                  {isCurrent ? <span className="ml-1.5 text-fg-muted">{zh ? '（当前对话）' : '(current)'}</span> : null}
                  {detail ? <span className="ml-1.5 text-fg-muted">{detail}</span> : null}
                </button>
                <button
                  type="button"
                  disabled={closingId !== null}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                  aria-label={zh ? `关闭 ${label}` : `Close ${label}`}
                  onClick={() => void handleClose(item)}
                >
                  <X className="size-3" aria-hidden />
                  <span>{zh ? '关闭' : 'Close'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {closeError ? <p className="text-xs text-red-600 dark:text-red-400">{closeError}</p> : null}
      {slotFreed ? (
        <p className="text-xs text-fg-muted">
          {zh ? '已有空位，' : 'A slot is now free. '}
          <button type="button" className="text-accent hover:underline" onClick={onRetry}>
            {zh ? '立即新建侧聊' : 'Create side chat now'}
          </button>
        </p>
      ) : null}
    </div>
  );
}
