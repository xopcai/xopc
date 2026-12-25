import { ImageOff } from 'lucide-react';
import { useCallback } from 'react';

import { ImageStack } from '@/components/ui/image-stack';
import { Skeleton } from '@/components/ui/skeleton';
import { getAttachmentBinaryPayload } from '@/features/chat/attachments/attachment-utils-core';
import { useAttachmentImageSrc } from '@/features/chat/attachments/use-attachment-image-src';
import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

function AttachmentStackCard({
  attachment,
  authToken,
  conversationId,
}: {
  attachment: MessageAttachment;
  authToken?: string;
  conversationId?: string | null;
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const imageSource = useAttachmentImageSrc(attachment, { authToken, conversationId });

  const needsGatewayBinary = Boolean(attachment.uri) && !getAttachmentBinaryPayload(attachment);
  const showMissingAuthHint = needsGatewayBinary && !String(authToken ?? '').trim();
  const displayName = attachment.name ?? 'image';

  if (imageSource.src) {
    return (
      <img
        src={imageSource.src}
        alt={displayName}
        draggable={false}
        decoding="async"
        className="size-full object-cover object-top"
      />
    );
  }

  if (imageSource.error || showMissingAuthHint) {
    const label = showMissingAuthHint
      ? m.chat.attachmentPreviewMissingAuth
      : m.chat.attachmentPreviewLoadError;
    return (
      <span
        className="flex size-full flex-col items-center justify-center gap-1.5 bg-surface-hover px-3 text-center text-xs text-fg-muted"
        title={label}
      >
        <ImageOff className="size-5 shrink-0" strokeWidth={1.5} aria-hidden />
        <span className="line-clamp-2">{label}</span>
      </span>
    );
  }

  return <Skeleton as="span" className="block size-full rounded-none" />;
}

export function AttachmentImageStack({
  images,
  authToken,
  conversationId,
  compact = false,
  onOpen,
}: {
  images: MessageAttachment[];
  authToken?: string;
  conversationId?: string | null;
  compact?: boolean;
  onOpen: (att: MessageAttachment) => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);

  const getKey = useCallback(
    (att: MessageAttachment, index: number) => att.id ?? `${att.uri ?? att.name ?? 'image'}-${index}`,
    [],
  );

  const getLabel = useCallback(
    (att: MessageAttachment) => {
      const displayName = att.name ?? m.chat.attachmentPreviewImage;
      const needsGatewayBinary = Boolean(att.uri) && !getAttachmentBinaryPayload(att);
      const showMissingAuthHint = needsGatewayBinary && !String(authToken ?? '').trim();
      return showMissingAuthHint ? `${displayName} — ${m.chat.attachmentPreviewMissingAuth}` : displayName;
    },
    [authToken, m.chat.attachmentPreviewImage, m.chat.attachmentPreviewMissingAuth],
  );

  const renderCard = useCallback(
    (att: MessageAttachment) => (
      <AttachmentStackCard
        attachment={att}
        authToken={authToken}
        conversationId={conversationId}
      />
    ),
    [authToken, conversationId],
  );

  const handleOpen = useCallback(
    (att: MessageAttachment) => {
      onOpen(att);
    },
    [onOpen],
  );

  return (
    <ImageStack
      items={images}
      getKey={getKey}
      getLabel={getLabel}
      renderCard={renderCard}
      onOpen={handleOpen}
      compact={compact}
    />
  );
}
