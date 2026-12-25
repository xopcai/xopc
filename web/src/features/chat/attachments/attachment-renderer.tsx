import { AttachmentImageStack } from '@/features/chat/attachments/attachment-image-stack';
import { AttachmentPreviewDialog } from '@/features/chat/attachments/attachment-preview-dialog';
import { AttachmentTile } from '@/features/chat/attachments/attachment-tile';
import { useAttachmentPreview } from '@/features/chat/attachments/use-attachment-preview';
import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import { VoiceMessageBar } from '@/features/chat/composer/voice-message-bar';
import { cn } from '@/lib/cn';

function isAudioAttachment(att: MessageAttachment): boolean {
  return (
    att.type === 'voice' ||
    att.type === 'audio' ||
    att.mimeType?.startsWith('audio/') === true
  );
}

export function AttachmentRenderer({
  attachments,
  authToken,
  conversationId,
  workspaceConversationId,
  projectId,
  layout = 'assistant',
  centerUserVoiceRow = false,
}: {
  attachments: MessageAttachment[];
  authToken?: string;
  conversationId?: string | null;
  workspaceConversationId?: string | null;
  projectId?: string | null;
  /** User bubbles align voice messages to the right (WeChat-style). */
  layout?: 'user' | 'assistant';
  /** When text is empty (attachment-only bubble), center audio so horizontal padding reads even. */
  centerUserVoiceRow?: boolean;
}) {
  const preview = useAttachmentPreview({
    layout,
    conversationId,
    workspaceConversationId,
    projectId,
  });

  if (!attachments?.length) return null;

  const images = attachments.filter(
    (att) => att.type === 'image' || att.mimeType?.startsWith('image/'),
  );
  const audioItems = attachments.filter(isAudioAttachment);
  const documents = attachments.filter(
    (att) =>
      att.type !== 'image' &&
      !att.mimeType?.startsWith('image/') &&
      !isAudioAttachment(att),
  );

  return (
    <>
      <div className="flex flex-col gap-2">
        {images.length === 1 ? (
          <div className={cn('w-full min-w-0', layout === 'user' ? 'max-w-[11rem]' : 'max-w-52')}>
            <AttachmentTile
              key={images[0].id ?? `${images[0].name}-0`}
              attachment={images[0]}
              authToken={authToken}
              conversationId={conversationId}
              imageSize="single"
              compact={layout === 'user'}
              onOpen={preview.openAttachment}
            />
          </div>
        ) : images.length > 1 ? (
          <AttachmentImageStack
            images={images}
            authToken={authToken}
            conversationId={conversationId}
            compact={layout === 'user'}
            onOpen={preview.openAttachment}
          />
        ) : null}
        {audioItems.length > 0 ? (
          <div
            className={cn(
              'flex flex-col gap-2',
              layout === 'user' &&
                (centerUserVoiceRow ? 'items-center' : 'items-end'),
            )}
          >
            {audioItems.map((a, i) => (
              <VoiceMessageBar
                key={a.id ?? `${a.name}-${i}`}
                att={a}
                conversationId={conversationId}
                align={
                  layout === 'user'
                    ? centerUserVoiceRow
                      ? 'center'
                      : 'end'
                    : 'start'
                }
                embedded={layout === 'user'}
              />
            ))}
          </div>
        ) : null}
        {documents.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {documents.map((doc, i) => (
              <AttachmentTile
                key={doc.id ?? `${doc.name}-${i}`}
                attachment={doc}
                authToken={authToken}
                conversationId={conversationId}
                onOpen={preview.openAttachment}
              />
            ))}
          </div>
        ) : null}
      </div>

      <AttachmentPreviewDialog
        open={preview.open}
        attachment={preview.active}
        images={images}
        onAttachmentChange={preview.selectAttachment}
        authToken={authToken}
        conversationId={conversationId}
        onClose={preview.closePreview}
      />
    </>
  );
}
