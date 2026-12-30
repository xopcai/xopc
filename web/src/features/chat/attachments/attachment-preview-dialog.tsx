import { parseFileResourceArtifactUri } from '@xopcai/gateway-contract';
import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useWorkspaceOwner } from '@/features/right-workspace/workspace-context';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { ShareLinkDialog } from '@/features/shares/share-link-dialog';
import { useShareLink } from '@/features/shares/use-share-link';
import { FilePreview } from '@/features/preview-runtime/file-preview';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import {
  useAttachmentPreviewResolved,
} from '@/features/preview-runtime';
import { FilePreviewSurface } from '@/features/preview-runtime/file-preview-surface';
import { useFilePreviewExpanded } from '@/features/preview-runtime/use-file-preview-expanded';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { electronPreviewViewportClass } from '@/lib/electron-window-chrome';
import { interaction } from '@/lib/interaction';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

function isBlockingDialog(dialog: Element, container: HTMLElement): boolean {
  if (dialog.contains(container)) return false;
  if (dialog.getAttribute('data-state') === 'closed') return false;
  if (dialog.hasAttribute('hidden') || dialog.getAttribute('aria-hidden') === 'true') return false;
  if (dialog instanceof HTMLElement && (dialog.style.display === 'none' || window.getComputedStyle(dialog).display === 'none')) {
    return false;
  }
  return true;
}

export function AttachmentPreviewDialog(props: Parameters<typeof AttachmentPreviewContent>[0]) {
  const owner = useWorkspaceOwner();
  useEffect(() => {
    if (!owner || props.embedded || !props.open || !props.attachment) return;
    useRightWorkspaceStore.getState().openFile({ attachment: props.attachment, images: props.images, conversationId: props.conversationId || undefined, resultRevision: props.resultRevision }, owner);
    props.onClose();
  }, [owner, props]);
  if (owner && !props.embedded) return null;
  return <AttachmentPreviewContent {...props} />;
}

function AttachmentPreviewContent({
  open,
  embedded = false,
  showEmbeddedClose = false,
  embeddedExpand,
  embeddedHeaderLeading,
  tabId,
  attachment,
  images = [],
  resultRevision,
  onAttachmentChange,
  authToken,
  conversationId,
  layerClassName = 'z-[115]',
  onClose,
}: {
  open: boolean;
  embedded?: boolean;
  showEmbeddedClose?: boolean;
  embeddedExpand?: { expanded: boolean; onToggle: () => void };
  embeddedHeaderLeading?: ReactNode;
  tabId?: string;
  attachment: MessageAttachment | null;
  images?: MessageAttachment[];
  resultRevision?: number;
  onAttachmentChange?: (attachment: MessageAttachment) => void;
  authToken?: string;
  conversationId?: string | null;
  layerClassName?: string;
  onClose: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const labels = messages(language).chat;
  const resolved = useAttachmentPreviewResolved({ open, attachment, authToken, conversationId, language });
  const share = useShareLink();
  const { expanded, setExpanded } = useFilePreviewExpanded(open && !embeddedExpand, share.dialogOpen);
  const [openingLocalApp, setOpeningLocalApp] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const { preview, fileType, hasExtractedText } = resolved;
  const imageIndex = attachment ? images.findIndex((image) =>
    image === attachment || (image.id && image.id === attachment.id)
    || (image.uri && image.uri === attachment.uri)
    || (!image.id && !image.uri && image.name === attachment.name && Boolean(image.data) && image.data === attachment.data),
  ) : -1;
  const hasGallery = fileType === 'image' && images.length > 1 && imageIndex >= 0 && Boolean(onAttachmentChange);
  const navigateImage = useCallback((direction: 'previous' | 'next') => {
    if (!hasGallery || share.dialogOpen) return;
    const next = imageIndex + (direction === 'previous' ? -1 : 1);
    if (next >= 0 && next < images.length) onAttachmentChange?.(images[next]);
  }, [hasGallery, imageIndex, images, onAttachmentChange, share.dialogOpen]);

  useEffect(() => {
    if (!open || !hasGallery || share.dialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const container = containerRef.current;
      if (!container || container.closest('[inert], [aria-hidden="true"]')) return;
      if (document.querySelector('[data-file-preview-menu]')) return;
      if (Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some((dialog) => isBlockingDialog(dialog, container))) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.isContentEditable || target?.closest(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="slider"], [role="spinbutton"], [role="tablist"], [role="menu"], [role="menubar"], [role="listbox"], [role="separator"]',
      )) {
        return;
      }
      event.preventDefault();
      navigateImage(event.key === 'ArrowLeft' ? 'previous' : 'next');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, hasGallery, share.dialogOpen, navigateImage]);
  const showToggle =
    fileType !== 'image' && fileType !== 'text' && fileType !== 'pptx' && hasExtractedText;

  const fileId = preview?.uri ? parseFileResourceArtifactUri(preview.uri) : null;
  const canShare = Boolean(fileId || (preview?.uri?.startsWith('media://') && (conversationId || preview.taskId)));
  const handleShare = () => {
    if (!preview?.uri || !canShare) return;
    share.createShareLink(fileId
      ? { fileId, fileName: preview.name }
      : { uri: preview.uri, conversationId: conversationId ?? undefined, taskId: preview.taskId, fileName: preview.name });
  };

  const canExpandPreview = Boolean(preview && !resolved.loading && !resolved.loadError);

  const handleClose = () => {
    setExpanded(false);
    onClose();
  };

  const handleDownload = () => {
    if (!preview || !resolved.downloadBuffer) return;
    const blob = new Blob([resolved.downloadBuffer], { type: resolved.descriptor.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = preview.name ?? 'download';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const canDownload = Boolean(resolved.downloadBuffer);
  const canOpenWithLocalApp =
    isElectron()
    && fileType === 'spreadsheet'
    && /\.xlsx?$/i.test(resolved.fileName)
    && Boolean(resolved.downloadBuffer)
    && Boolean(window.electronAPI?.shell?.openTemporaryFile);

  const handleOpenWithLocalApp = async () => {
    const buffer = resolved.downloadBuffer;
    const openTemporaryFile = window.electronAPI?.shell?.openTemporaryFile;
    if (!buffer || !openTemporaryFile || openingLocalApp) return;
    setOpeningLocalApp(true);
    try {
      const result = await openTemporaryFile({
        fileName: resolved.fileName,
        data: new Uint8Array(buffer),
      });
      if (!result.ok) {
        showComposerNotification('warning', labels.attachmentPreviewOpenLocalFailed);
      }
    } catch {
      showComposerNotification('warning', labels.attachmentPreviewOpenLocalFailed);
    } finally {
      setOpeningLocalApp(false);
    }
  };

  const previewActions = {
    onDownload: handleDownload,
    canDownload,
  };

  const sideStripClass = cn(
    'min-h-0 min-w-0 flex-1 cursor-pointer border-0 p-0',
    'bg-surface-base transition-colors',
    'hover:bg-surface-hover/90 dark:bg-black/60 dark:hover:bg-black/70',
    interaction.focusRingBase,
  );

  const fileContent = <>
            <FilePreview
              header={{
                leading: embeddedHeaderLeading,
                expanded: embeddedExpand ? embeddedExpand.expanded : expanded,
                onToggleExpanded: embeddedExpand ? embeddedExpand.onToggle : (canExpandPreview ? () => setExpanded((value) => !value) : undefined),
                hideClose: embedded && !showEmbeddedClose,
                hideExpand: Boolean(tabId) && !embeddedExpand,
                onClose: handleClose,
                share: canShare ? { onClick: handleShare, loading: share.loading } : undefined,
                openWithSystemApp: canOpenWithLocalApp ? {
                  onClick: () => void handleOpenWithLocalApp(),
                  loading: openingLocalApp,
                } : undefined,
                textView: showToggle ? {
                  active: resolved.showExtractedText,
                  onChange: (active) => {
                    resolved.setShowExtractedText(active);
                    resolved.clearLoadError();
                  },
                } : undefined,
              }}
              chat={resolved.downloadBuffer ? {
                conversationId,
                createFile: async () => new File([resolved.downloadBuffer!], resolved.fileName, { type: resolved.descriptor.mimeType }),
              } : undefined}
              onImageSwipe={hasGallery ? navigateImage : undefined}
              language={language}
              descriptor={tabId ? { ...resolved.descriptor, id: tabId } : resolved.descriptor}
              loading={resolved.loading}
              loadError={resolved.loadError}
              textContent={resolved.textContent}
              binaryBuffer={resolved.binaryBuffer}
              showExtractedText={resolved.showExtractedText}
              extractedText={resolved.extractedText}
              extractedTextTruncated={resolved.extractedTextTruncated}
              actions={previewActions}
            />
            {resultRevision || preview?.sourceFileId?.startsWith('personal-report:') ? (
              <div className="flex shrink-0 items-center justify-between gap-3 border-t border-edge px-4 py-2 text-xs text-fg-muted" data-result-revision>
                <span>
                  {resultRevision
                    ? `${language === 'zh' ? '成果版本' : 'Result version'} ${resultRevision}`
                    : (language === 'zh' ? '报告网页' : 'Report page')}
                </span>
                {preview?.sourceFileId?.startsWith('personal-report:') ? (
                  <button
                    type="button"
                    className="rounded-md px-2 py-1 font-medium text-accent-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => {
                      const title = (preview.name ?? '').replace(/\.html?$/i, '') || (language === 'zh' ? '这份报告' : 'this report');
                      dispatchFillChatComposer(
                        language === 'zh'
                          ? `请修改《${title}》：`
                          : `Please revise "${title}": `,
                      );
                    }}
                  >
                    {language === 'zh' ? '继续修改' : 'Revise in chat'}
                  </button>
                ) : null}
              </div>
            ) : null}
            {hasGallery ? (
              <div className="flex shrink-0 items-center justify-center gap-4 border-t border-edge bg-surface-panel px-3 py-2">
                <button type="button" aria-label={labels.attachmentPreviewPreviousImage}
                  disabled={imageIndex === 0} onClick={() => navigateImage('previous')}
                  className={cn('flex size-11 touch-manipulation items-center justify-center rounded-lg hover:bg-surface-hover disabled:opacity-30', interaction.focusRingBase)}>
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
                <span role="status" className="min-w-16 text-center text-sm tabular-nums text-fg-muted">{imageIndex + 1} / {images.length}</span>
                <button type="button" aria-label={labels.attachmentPreviewNextImage}
                  disabled={imageIndex === images.length - 1} onClick={() => navigateImage('next')}
                  className={cn('flex size-11 touch-manipulation items-center justify-center rounded-lg hover:bg-surface-hover disabled:opacity-30', interaction.focusRingBase)}>
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              </div>
            ) : null}
  </>;
  if (embedded) {
    const panel = (
      <FilePreviewSurface expanded={embeddedExpand ? false : expanded}>
        <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {fileContent}
        </div>
      </FilePreviewSurface>
    );
    return <>{panel}
    <ShareLinkDialog
      open={share.dialogOpen}
      onOpenChange={share.handleOpenChange}
      loading={share.loading}
      error={share.error}
      result={share.result}
      pendingParams={share.pendingParams}
      onConfirm={(options) => void share.confirmShareLink(options)}
    />
    </>;
  }

  return (
    <>
    <Dialog.Root open={open} onOpenChange={(o) => !o && handleClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            'xopc-dialog-content-fullscreen fixed inset-0 flex h-[100dvh] w-full flex-row overflow-hidden',
            electronPreviewViewportClass(),
            layerClassName,
            'border-0 bg-transparent p-0 shadow-none outline-none',
          )}
        >
          <Dialog.Title className="sr-only">{preview?.name ?? ''}</Dialog.Title>
          <button
            type="button"
            className={sideStripClass}
            onClick={handleClose}
            aria-label={labels.attachmentPreviewClose}
          />

          <div
            ref={containerRef}
            className={cn(
              'flex h-full min-h-0 shrink-0 flex-col overflow-hidden',
              expanded ? 'w-full' : 'w-[min(100%,var(--max-width-app-main))]',
              'bg-surface-panel sm:border-x sm:border-edge dark:sm:border-edge',
              'shadow-float dark:shadow-elevated',
            )}
          >
            {fileContent}
          </div>

          <button
            type="button"
            className={sideStripClass}
            onClick={handleClose}
            aria-label={labels.attachmentPreviewClose}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    <ShareLinkDialog
      open={share.dialogOpen}
      onOpenChange={share.handleOpenChange}
      loading={share.loading}
      error={share.error}
      result={share.result}
      pendingParams={share.pendingParams}
      onConfirm={(options) => void share.confirmShareLink(options)}
    />
    </>
  );
}
