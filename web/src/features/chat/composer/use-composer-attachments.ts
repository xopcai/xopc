import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

import { registerComposerFileReceiver } from './composer-file-reference';
import { appendAttachmentsToComposerDraft } from './use-persisted-composer';
import type { Attachment } from '@/features/chat/attachments/attachment-utils';
import { formatFileSize, MAX_CHAT_ATTACHMENTS } from '@/features/chat/attachments/attachment-utils';
import type { WireAttachment } from '@/features/chat/composer/composer.types';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { PastedTextAttachment } from '@xopcai/composer-core/pasted-text';
import { MAX_WEBCHAT_ATTACHMENT_FILE_BYTES } from '@/features/chat/constants';
import {
  CLIENT_IMAGE_SOURCE_MAX_BYTES,
  isOptimizableRasterImage,
  optimizeImageForUpload,
} from '@/lib/image-upload-optimizer';
import type { ChatMessages } from '@/i18n/messages';

export interface UseComposerAttachmentsOptions {
  conversationId?: string | null;
  chat: ChatMessages;
  initialAttachments?: Attachment[];
  onAttachmentsChange?: (attachments: Attachment[]) => void;
}

export interface UseComposerAttachmentsReturn {
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  isDragging: boolean;
  setIsDragging: (v: boolean) => void;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  processFiles: (files: File[]) => Promise<void>;
  processPastedText: (paste: PastedTextAttachment) => Promise<void>;
  removeAttachment: (index: number) => void;
  clearAttachments: () => void;
  /** Builds wire payload from current attachments ref (stable — no deps on attachments state). */
  wireAttachmentsPayload: () => WireAttachment[];
}

export function useComposerAttachments(options: UseComposerAttachmentsOptions): UseComposerAttachmentsReturn {
  const { chat: m, initialAttachments = [], onAttachmentsChange } = options;
  const [attachments, setAttachmentsState] = useState<Attachment[]>(initialAttachments);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentsRef = useRef(attachments);
  const onAttachmentsChangeRef = useRef(onAttachmentsChange);
  const conversationIdRef = useRef(options.conversationId);
  attachmentsRef.current = attachments;
  onAttachmentsChangeRef.current = onAttachmentsChange;
  conversationIdRef.current = options.conversationId;

  const setAttachments = useCallback<React.Dispatch<React.SetStateAction<Attachment[]>>>((update) => {
    const next = typeof update === 'function' ? update(attachmentsRef.current) : update;
    attachmentsRef.current = next;
    setAttachmentsState(next);
    onAttachmentsChangeRef.current?.(next);
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachments([]);
  }, []);

  const removeAttachment = useCallback((index: number) => {
    setAttachments((a) => a.filter((_, i) => i !== index));
  }, []);

  const wireAttachmentsPayload = useCallback((): WireAttachment[] => {
    return attachmentsRef.current.map((a) => ({
      ...(a.id ? { id: a.id } : {}),
      type: a.type === 'voice' ? 'voice' : a.type || 'file',
      mimeType: a.mimeType,
      data: a.content,
      name: a.name,
      size: a.size,
      ...(a.uri ? { uri: a.uri } : {}),
      ...(typeof a.durationSeconds === 'number' &&
      Number.isFinite(a.durationSeconds) &&
      a.durationSeconds > 0
        ? { durationSeconds: a.durationSeconds }
        : {}),
    }));
  }, []);

  const appendFiles = useCallback(
    async (files: File[], typeOverride?: Attachment['type']) => {
      if (files.length === 0) return;
      const startedConversationId = conversationIdRef.current;
      const remaining = MAX_CHAT_ATTACHMENTS - attachmentsRef.current.length;
      if (remaining <= 0) {
        showComposerNotification('warning', m.maxAttachmentsReached, { max: MAX_CHAT_ATTACHMENTS });
        return;
      }
      const slice = files.slice(0, remaining);
      if (files.length > slice.length) {
        showComposerNotification('warning', m.maxAttachmentsTruncated, {
          max: MAX_CHAT_ATTACHMENTS,
          dropped: files.length - slice.length,
        });
      }
      const { loadAttachment } = await import('@/features/chat/attachments/attachment-load');
      const loaded = await Promise.all(
        slice.map(async (file) => {
          const canOptimizeImage = isOptimizableRasterImage(file.type, file.name);
          const preCheckLimit = canOptimizeImage ? CLIENT_IMAGE_SOURCE_MAX_BYTES : MAX_WEBCHAT_ATTACHMENT_FILE_BYTES;
          if (file.size > preCheckLimit) {
            showComposerNotification('warning', m.attachmentFileTooLarge, {
              name: file.name,
              maxSize: formatFileSize(MAX_WEBCHAT_ATTACHMENT_FILE_BYTES),
            });
            return null;
          }
          try {
            const prepared = canOptimizeImage
              ? (await optimizeImageForUpload(file, { hardMaxBytes: MAX_WEBCHAT_ATTACHMENT_FILE_BYTES })).file
              : file;
            if (prepared.size > MAX_WEBCHAT_ATTACHMENT_FILE_BYTES) {
              showComposerNotification('warning', m.attachmentFileTooLarge, {
                name: file.name,
                maxSize: formatFileSize(MAX_WEBCHAT_ATTACHMENT_FILE_BYTES),
              });
              return null;
            }
            return await loadAttachment(prepared, prepared.name);
          } catch {
            showComposerNotification('error', m.attachmentLoadFailed, { name: file.name });
            return null;
          }
        }),
      );
      const next = loaded
        .filter((a): a is Attachment => a !== null)
        .map((attachment) => (typeOverride ? { ...attachment, type: typeOverride } : attachment));
      if (next.length === 0) return;
      if (conversationIdRef.current !== startedConversationId) {
        if (startedConversationId && startedConversationId !== 'new') {
          await appendAttachmentsToComposerDraft(startedConversationId, next);
        }
        return;
      }
      setAttachments((a) => [...a, ...next]);
    },
    [m.attachmentFileTooLarge, m.attachmentLoadFailed, m.maxAttachmentsReached, m.maxAttachmentsTruncated],
  );

  const processFiles = useCallback((files: File[]) => appendFiles(files), [appendFiles]);

  useEffect(() => {
    if (!options.conversationId) return;
    return registerComposerFileReceiver(options.conversationId, async (file) => {
      const before = attachmentsRef.current.length;
      await appendFiles([file]);
      return attachmentsRef.current.length > before;
    });
  }, [appendFiles, options.conversationId]);

  const processPastedText = useCallback(
    (paste: PastedTextAttachment) =>
      appendFiles([new File([paste.text], paste.name, { type: paste.mimeType })], 'pasted_text'),
    [appendFiles],
  );

  return {
    attachments,
    setAttachments,
    attachmentsRef,
    isDragging,
    setIsDragging,
    fileInputRef,
    processFiles,
    processPastedText,
    removeAttachment,
    clearAttachments,
    wireAttachmentsPayload,
  };
}
