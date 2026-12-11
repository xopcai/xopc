import * as Dialog from '@radix-ui/react-dialog';
import { FileText } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import { appendNoteContent, createTaskNote, getNote, quickCapture } from '@/features/notes/notes-api';
import type { ChatMessages, MessageBundle } from '@/i18n/messages';
import { dispatchAppEvent } from '@/lib/app-events';
import type { StoredLanguage } from '@/lib/storage';
import { showActivity } from '@/stores/activity-store';

type PendingSourceNoteSave = {
  sourceNoteId: string;
  resolve: () => void;
  reject: () => void;
};

export type SourceNoteSaveDraft = {
  heading: string;
  content: string;
};

export function useChatSourceNoteActions({
  sourceNoteId,
  fallbackSourceNoteTitle,
  chatConversationId,
  currentPath,
  language,
  m,
  beforeSend,
  sendScopeRef,
  streaming,
  sending,
  addPendingFollowUp,
  sendMessage,
}: {
  sourceNoteId: string | null;
  fallbackSourceNoteTitle?: string | null;
  chatConversationId: string | null;
  currentPath: string;
  language: StoredLanguage;
  m: MessageBundle;
  beforeSend?: () => Promise<boolean>;
  sendScopeRef: MutableRefObject<number>;
  streaming: boolean;
  sending: boolean;
  addPendingFollowUp: (prompt: string) => Promise<unknown>;
  sendMessage: (prompt: string) => unknown;
}) {
  const pendingSourceNoteSaveRef = useRef<PendingSourceNoteSave | null>(null);
  const [sourceNoteLoadedTitle, setSourceNoteLoadedTitle] = useState<string | null>(null);
  const [sourceNoteSaveDraft, setSourceNoteSaveDraft] = useState<SourceNoteSaveDraft | null>(null);
  const [sourceNoteSaveSubmitting, setSourceNoteSaveSubmitting] = useState(false);
  const [sourceNoteSaveError, setSourceNoteSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSourceNoteLoadedTitle(null);
    if (!sourceNoteId) return undefined;
    void getNote(sourceNoteId)
      .then((note) => {
        if (cancelled) return;
        setSourceNoteLoadedTitle(note?.title?.trim() || null);
      })
      .catch(() => {
        if (!cancelled) setSourceNoteLoadedTitle(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceNoteId]);

  const sourceNoteTitle =
    sourceNoteLoadedTitle || fallbackSourceNoteTitle || m.chat.sourceNoteFallbackTitle;

  const closeSourceNoteSaveDialog = useCallback(() => {
    pendingSourceNoteSaveRef.current?.reject();
    pendingSourceNoteSaveRef.current = null;
    setSourceNoteSaveDraft(null);
    setSourceNoteSaveSubmitting(false);
  }, []);

  useEffect(() => {
    closeSourceNoteSaveDialog();
  }, [closeSourceNoteSaveDialog, sourceNoteId]);

  const handleSaveAssistantToSourceNote = useCallback(
    async (content: string) => {
      if (!sourceNoteId) return;
      pendingSourceNoteSaveRef.current?.reject();
      setSourceNoteSaveSubmitting(false);
      const sourceLine = m.chat.sourceNoteAppendSourceLine.replace(
        '{{time}}',
        new Date().toLocaleString(language),
      );
      setSourceNoteSaveDraft({
        heading: m.chat.sourceNoteAppendHeading,
        content: `${sourceLine}\n\n${content.trim()}`,
      });
      return new Promise<void>((resolve, reject) => {
        pendingSourceNoteSaveRef.current = {
          sourceNoteId,
          resolve,
          reject,
        };
      });
    },
    [language, m.chat.sourceNoteAppendHeading, m.chat.sourceNoteAppendSourceLine, sourceNoteId],
  );

  const handleSaveAssistantAsNote = useCallback(async (content: string) => {
    try {
      const note = await quickCapture(content.trim(), 'web');
      const href = noteDetailHref(currentPath, note.id);
      showComposerNotification('success', m.chat.messageSavedToNote, undefined, {
        href,
        actionLabel: language === 'zh' ? '打开笔记' : 'Open note',
      });
      return { id: note.id, href };
    } catch (err) {
      showComposerNotification('error', err instanceof Error ? err.message : m.notes.quickCaptureFailed);
      throw err;
    }
  }, [currentPath, language, m.chat.messageSavedToNote, m.notes.quickCaptureFailed]);

  const handleConfirmSourceNoteSave = useCallback(async () => {
    const pending = pendingSourceNoteSaveRef.current;
    if (!pending || !sourceNoteSaveDraft) return;
    const heading = sourceNoteSaveDraft.heading.trim() || m.chat.sourceNoteAppendHeading;
    const content = sourceNoteSaveDraft.content.trim();
    if (!content) return;

    setSourceNoteSaveSubmitting(true);
    setSourceNoteSaveError(null);
    try {
      await appendNoteContent(pending.sourceNoteId, content, heading);
      dispatchAppEvent('note-updated', {
        noteId: pending.sourceNoteId,
        source: 'chat',
        conversationId: chatConversationId,
      });
      pending.resolve();
      pendingSourceNoteSaveRef.current = null;
      setSourceNoteSaveDraft(null);
    } catch (err) {
      setSourceNoteSaveError(err instanceof Error ? err.message : m.chat.sourceNoteSaveFailed);
    } finally {
      setSourceNoteSaveSubmitting(false);
    }
  }, [
    chatConversationId,
    m.chat.sourceNoteAppendHeading,
    m.chat.sourceNoteSaveFailed,
    sourceNoteSaveDraft,
  ]);

  const handleExtractAssistantTask = useCallback(
    async (content: string) => {
      if (!sourceNoteId) return;
      const title = content.trim().split(/\n+/)[0]?.replace(/^[-#*>\s]+/, '').trim() || m.chat.sourceNoteTaskFallbackTitle;
      try {
        await createTaskNote(title.slice(0, 120), {
          sourceNoteId,
          sourceConversationId: chatConversationId ?? undefined,
        });
      } catch (err) {
        showComposerNotification('error', err instanceof Error ? err.message : m.chat.sourceNoteTaskFailed);
        throw err;
      }
    },
    [
      chatConversationId,
      m.chat.sourceNoteTaskFailed,
      m.chat.sourceNoteTaskFallbackTitle,
      sourceNoteId,
    ],
  );

  const handleDraftSourceNoteDigest = useCallback(async () => {
    if (!sourceNoteId) return;
    const scope = sendScopeRef.current;
    if (beforeSend && (!(await beforeSend()) || scope !== sendScopeRef.current)) return;
    const prompt = m.chat.sourceNoteDigestPrompt.replace('{{title}}', sourceNoteTitle);
    if (streaming || sending) {
      void addPendingFollowUp(prompt);
      showActivity({
        tone: 'info',
        status: 'done',
        title: m.chat.sourceNoteDigestQueued,
        source: language === 'zh' ? '笔记整理' : 'Note digest',
        dedupeKey: `note-digest:${sourceNoteId}`,
      });
      return;
    }
    void sendMessage(prompt);
  }, [
    addPendingFollowUp,
    beforeSend,
    language,
    m.chat.sourceNoteDigestPrompt,
    m.chat.sourceNoteDigestQueued,
    sendMessage,
    sendScopeRef,
    sending,
    sourceNoteId,
    sourceNoteTitle,
    streaming,
  ]);

  return {
    sourceNoteTitle,
    sourceNoteSaveDraft,
    setSourceNoteSaveDraft,
    sourceNoteSaveSubmitting,
    sourceNoteSaveError,
    closeSourceNoteSaveDialog,
    handleSaveAssistantToSourceNote,
    handleSaveAssistantAsNote,
    handleConfirmSourceNoteSave,
    handleExtractAssistantTask,
    handleDraftSourceNoteDigest,
  };
}

export function SourceNoteEmbeddedBanner({
  sourceNoteId,
  sourceNoteTitle,
  currentPath,
  chatLabels,
  onDraftDigest,
}: {
  sourceNoteId: string;
  sourceNoteTitle: string;
  currentPath: string;
  chatLabels: ChatMessages;
  onDraftDigest: () => void;
}) {
  return (
    <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-1.5 sm:px-5 xl:px-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="min-w-0 truncate">
          {chatLabels.sourceNoteBanner.replace('{{title}}', sourceNoteTitle)}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-edge-subtle px-2 font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            onClick={onDraftDigest}
          >
            <FileText className="size-3.5" strokeWidth={1.75} aria-hidden />
            <span>{chatLabels.sourceNoteDigestAction}</span>
          </button>
          <Link
            to={noteDetailHref(currentPath, sourceNoteId)}
            className="font-medium text-accent transition-colors hover:text-accent-fg"
          >
            {chatLabels.sourceNoteOpen}
          </Link>
        </div>
      </div>
    </div>
  );
}

export function SourceNoteSaveDialog({
  draft,
  sourceNoteTitle,
  submitting,
  error,
  chatLabels,
  onChangeDraft,
  onClose,
  onConfirm,
}: {
  draft: SourceNoteSaveDraft | null;
  sourceNoteTitle: string;
  submitting: boolean;
  error: string | null;
  chatLabels: ChatMessages;
  onChangeDraft: (updater: (current: SourceNoteSaveDraft | null) => SourceNoteSaveDraft | null) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog.Root
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(82vh,42rem)] w-[min(100%-2rem,44rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-popover outline-none">
          <div className="shrink-0 border-b border-edge-subtle px-5 py-4">
            <Dialog.Title className="text-base font-semibold text-fg">
              {chatLabels.sourceNoteSaveDialogTitle}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-fg-muted">
              {chatLabels.sourceNoteSaveDialogDescription.replace('{{title}}', sourceNoteTitle)}
            </Dialog.Description>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
            {error ? (
              <p className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
                {chatLabels.sourceNoteSaveFailed}: {error}
              </p>
            ) : null}
            <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
              <span>{chatLabels.sourceNoteSaveDialogHeadingLabel}</span>
              <input
                value={draft?.heading ?? ''}
                onChange={(event) =>
                  onChangeDraft((current) =>
                    current ? { ...current, heading: event.target.value } : current,
                  )
                }
                className="h-10 rounded-lg border border-edge bg-surface-base px-3 text-sm font-normal text-fg outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
                disabled={submitting}
              />
            </label>
            <label className="flex min-h-0 flex-1 flex-col gap-1.5 text-sm font-medium text-fg">
              <span>{chatLabels.sourceNoteSaveDialogContentLabel}</span>
              <textarea
                value={draft?.content ?? ''}
                onChange={(event) =>
                  onChangeDraft((current) =>
                    current ? { ...current, content: event.target.value } : current,
                  )
                }
                className="min-h-[18rem] flex-1 resize-none rounded-lg border border-edge bg-surface-base px-3 py-2 font-mono text-xs leading-relaxed text-fg outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
                disabled={submitting}
              />
            </label>
          </div>
          <div className="flex shrink-0 justify-end gap-2 border-t border-edge-subtle px-5 py-4">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={submitting}
            >
              {chatLabels.sourceNoteSaveDialogCancel}
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={onConfirm}
              disabled={submitting || !draft?.content.trim()}
            >
              {submitting
                ? chatLabels.sourceNoteSaveDialogSaving
                : chatLabels.sourceNoteSaveDialogConfirm}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
