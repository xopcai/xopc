import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { SlackPrivateDialog, slackPrivateAvailable } from './connections/slack-private-dialog';
import { MoreHorizontal } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { dispatchOpenChatScheduleDialog } from '@/features/chat/schedules/chat-schedule-api';
import {
  archiveSession,
  pinSession,
  unarchiveSession,
  unpinSession,
} from '@/features/sessions/session-api';
import { deleteSessionOptimistically } from '@/features/sessions/session-deletions';
import {
  SESSION_MENU_CONTENT_CLASS,
  SessionMenuItems,
} from '@/features/sessions/session-menu-content';
import { SessionRenameDialog } from '@/features/sessions/session-rename-dialog';
import { SessionShareButton } from '@/features/shares/session-share-button';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

export function ChatSessionMenu({
  title,
  conversationId,
  pinned,
  archived = false,
  projectId = null,
  hasMessages,
  agentRunActive = false,
  canMoveToProject = false,
  canHandoffBackToAssistant = false,
  onFindOpen,
}: {
  title: string;
  conversationId: string;
  pinned?: boolean;
  archived?: boolean;
  projectId?: string | null;
  hasMessages: boolean;
  agentRunActive?: boolean;
  canMoveToProject?: boolean;
  canHandoffBackToAssistant?: boolean;
  onFindOpen?: () => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const navigate = useNavigate();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const afterMenuClose = useRef<(() => void) | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState<boolean | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pinning, setPinning] = useState(false);
  const slackCheck = useRef(0);
  const [slackEnabled, setSlackEnabled] = useState(false);
  const [slackOpen, setSlackOpen] = useState(false);
  const canEdit = pinned !== undefined;
  const canSearch = canEdit && !archived && !projectId;

  const scheduleAfterClose = useCallback((action: () => void) => {
    afterMenuClose.current = action;
  }, []);

  const togglePin = useCallback(async () => {
    if (pinning) return;
    setPinning(true);
    try {
      await (pinned ? unpinSession : pinSession)(conversationId);
    } catch {
      showComposerNotification('warning', m.sessions.pinFailed);
    } finally {
      setPinning(false);
    }
  }, [conversationId, m.sessions.pinFailed, pinned, pinning]);

  const handleArchive = useCallback(async () => {
    try {
      await archiveSession(conversationId);
      window.dispatchEvent(new CustomEvent('session-updated', { detail: { key: conversationId, status: 'archived' } }));
      navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
      showComposerNotification('success', m.sidebar.taskArchivedSuccess, undefined, { duration: 2500 });
    } catch {
      showComposerNotification('warning', m.sidebar.taskArchiveFailed, undefined, { duration: 3500 });
    }
  }, [conversationId, m.sidebar.taskArchiveFailed, m.sidebar.taskArchivedSuccess, navigate]);

  const handleUnarchive = useCallback(async () => {
    try {
      await unarchiveSession(conversationId);
      window.dispatchEvent(new CustomEvent('session-updated', { detail: { key: conversationId, status: 'active' } }));
      showComposerNotification('success', m.sidebar.taskUnarchivedSuccess, undefined, { duration: 2500 });
    } catch {
      showComposerNotification('warning', m.sidebar.taskUnarchiveFailed, undefined, { duration: 3500 });
    }
  }, [conversationId, m.sidebar.taskUnarchiveFailed, m.sidebar.taskUnarchivedSuccess]);

  const handleConfirmDelete = useCallback(async () => {
    setDeleteOpen(false);
    try {
      await deleteSessionOptimistically(conversationId);
      navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
    } catch {
      showComposerNotification('warning', m.sessions.deleteError);
    }
  }, [conversationId, m.sessions.deleteError, navigate]);

  return (
    <>
      <DropdownMenu.Root modal={false} onOpenChange={open => {
        const check = ++slackCheck.current;
        setSlackEnabled(false);
        if (open && canSearch) void slackPrivateAvailable(conversationId).then(enabled => {
          if (enabled && check === slackCheck.current) setSlackEnabled(true);
        });
      }}>
        <DropdownMenu.Trigger asChild>
          <button
            ref={triggerRef}
            type="button"
            title={m.chat.conversationActions}
            aria-label={m.chat.conversationActions}
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors',
              'hover:bg-surface-hover hover:text-fg data-[state=open]:bg-surface-hover data-[state=open]:text-fg',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              APP_CHROME_NO_DRAG_CLASS,
            )}
          >
            <MoreHorizontal className="size-4" strokeWidth={2} aria-hidden />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            onCloseAutoFocus={(event) => {
              const action = afterMenuClose.current;
              if (!action) return;
              event.preventDefault();
              afterMenuClose.current = null;
              triggerRef.current?.focus();
              action();
            }}
            align="end"
            sideOffset={4}
            collisionPadding={8}
            className={SESSION_MENU_CONTENT_CLASS}
          >
            {canSearch && slackEnabled && <DropdownMenu.Item className="cursor-pointer rounded-lg px-3 py-2 text-sm text-fg outline-none focus:bg-surface-hover"
              onSelect={() => scheduleAfterClose(() => setSlackOpen(true))}>
              {language === 'zh' ? '搜索 Slack 公开频道' : 'Search public Slack channels'}
            </DropdownMenu.Item>}
            <SessionMenuItems
              surface="header"
              conversationId={conversationId}
              title={title}
              pinned={pinned}
              pinBusy={pinning}
              archived={archived}
              isActive
              isUnread={false}
              projectId={projectId}
              hasMessages={hasMessages}
              agentRunActive={agentRunActive}
              canEdit={canEdit}
              canMoveToProject={canEdit && canMoveToProject && !archived}
              canMarkUnread={canEdit && !archived}
              canHandoffBackToAssistant={canHandoffBackToAssistant}
              canFork={canEdit}
              canArchive={canEdit && !archived}
              canUnarchive={canEdit && archived}
              canDelete={canEdit}
              scheduleAfterClose={scheduleAfterClose}
              onRequestRename={() => setRenameOpen(true)}
              onTogglePin={() => void togglePin()}
              onRequestShare={() => setShareOpen(true)}
              onFindOpen={onFindOpen}
              onOpenSchedule={() => dispatchOpenChatScheduleDialog({ conversationId })}
              onRequestArchive={() => void handleArchive()}
              onRequestUnarchive={() => void handleUnarchive()}
              onRequestDelete={() => setDeleteOpen(true)}
            />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {canSearch && slackOpen && <SlackPrivateDialog key={conversationId} conversationId={conversationId} zh={language === 'zh'} onClose={() => setSlackOpen(false)} />}
      {canEdit && renameOpen ? (
        <SessionRenameDialog
          conversationId={conversationId}
          initialName={title}
          onClose={() => setRenameOpen(false)}
          returnFocusRef={triggerRef}
        />
      ) : null}
      {hasMessages && shareOpen !== null ? (
        <SessionShareButton
          conversationId={conversationId}
          hideTrigger
          dialogOpen={shareOpen}
          onDialogOpenChange={setShareOpen}
          returnFocusRef={triggerRef}
        />
      ) : null}
      {canEdit ? (
        <ConfirmDialog
          open={deleteOpen}
          title={m.sidebar.taskDeleteConfirmTitle}
          description={m.sidebar.taskDeleteConfirmDescription}
          confirmLabel={m.sidebar.taskDeleteTask}
          cancelLabel={m.sidebar.taskRenameCancel}
          destructive
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteOpen(false)}
        />
      ) : null}
    </>
  );
}
