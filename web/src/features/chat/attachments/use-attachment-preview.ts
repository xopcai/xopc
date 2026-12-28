import { useCallback, useState } from 'react';

import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

export function useAttachmentPreview({
  layout,
  conversationId,
  workspaceConversationId,
  projectId,
}: {
  layout: 'user' | 'assistant';
  conversationId?: string | null;
  workspaceConversationId?: string | null;
  projectId?: string | null;
}) {
  const [active, setActive] = useState<MessageAttachment | null>(null);
  const setPreviewPath = useRightWorkspaceStore((state) => state.setPreviewPath);

  const openAttachment = useCallback((attachment: MessageAttachment, resultRevision?: number) => {
    const fileConversationId = workspaceConversationId ?? conversationId;
    if (
      layout === 'assistant'
      && attachment.type !== 'image'
      && !attachment.mimeType?.startsWith('image/')
      && attachment.workspaceRelativePath?.trim()
      && (projectId?.trim() || fileConversationId?.trim())
    ) {
      setPreviewPath(attachment.workspaceRelativePath.trim(), null, projectId, fileConversationId, resultRevision);
      return;
    }
    setActive(attachment);
  }, [conversationId, layout, projectId, setPreviewPath, workspaceConversationId]);

  const closePreview = useCallback(() => setActive(null), []);

  return {
    active,
    open: active !== null,
    openAttachment,
    closePreview,
    selectAttachment: setActive,
  };
}
