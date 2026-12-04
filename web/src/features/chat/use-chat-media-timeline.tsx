import { useMemo, type ComponentProps } from 'react';
import type { SecretRequestView } from '@xopcai/gateway-contract';

import { useChatImageGeneration } from '@/features/chat/image/chat-image-generation';
import { previousVideoTranscriptsId } from '@/features/chat/media-generation-replies';
import type { ChatTimelineEntry } from '@/features/chat/messages/message-list';
import type { Message } from '@/features/chat/messages/messages.types';
import { useChatMusicGeneration } from '@/features/chat/music/chat-music-generation';
import { SecretRequestCard } from '@/features/chat/secrets/secret-request-card';
import { useChatVideoGeneration } from '@/features/chat/video/chat-video-generation';
import type { StoredLanguage } from '@/lib/storage';

export function useChatMediaTimeline({
  videoConversationId,
  language,
  messages,
  chatBusy,
  readOnly,
  onAdjustVideoDraft,
  automationTimelineEntries,
  answeredSecretRequests,
  secretRequestLabels,
  mediaSourceId,
  historyReady,
  hasMoreHistory,
}: {
  videoConversationId: string | null;
  language: StoredLanguage;
  messages: Message[];
  chatBusy: boolean;
  readOnly: boolean;
  onAdjustVideoDraft: () => void;
  automationTimelineEntries?: ChatTimelineEntry[];
  answeredSecretRequests: SecretRequestView[];
  secretRequestLabels: ComponentProps<typeof SecretRequestCard>['labels'];
  mediaSourceId?: string;
  historyReady: boolean;
  hasMoreHistory: boolean;
}) {
  const videoGeneration = useChatVideoGeneration(videoConversationId, language, messages, {
    chatBusy,
    readOnly,
    onAdjust: onAdjustVideoDraft,
    sourceId: mediaSourceId,
  });
  const sourceMusicJobId = mediaSourceId?.startsWith('music-generation:')
    ? mediaSourceId.slice('music-generation:'.length) : undefined;
  const musicTimeline = useChatMusicGeneration(videoConversationId, language, chatBusy, messages, sourceMusicJobId);
  const imageTimeline = useChatImageGeneration(videoConversationId, language, chatBusy, messages);

  const secretTimelineEntries = useMemo<ChatTimelineEntry[]>(() => {
    if (!answeredSecretRequests.length) return [];
    const respondNoop = async () => ({ ok: true as const });
    return answeredSecretRequests.map((request) => {
      const afterMessageIndex = messages.findLastIndex(
        (message) => message.role === 'assistant' && message.turnId === request.runId,
      );
      return {
        id: `secret-request:${request.requestId}`,
        timestamp: request.updatedAt || request.createdAt,
        ...(afterMessageIndex >= 0 ? { afterMessageIndex } : {}),
        content: (
          <SecretRequestCard
            request={request}
            labels={secretRequestLabels}
            onSubmit={respondNoop}
          />
        ),
      };
    });
  }, [answeredSecretRequests, messages, secretRequestLabels]);

  const { chatTimelineEntries, mediaSourceIndex, mediaSourceKnown } = useMemo(() => {
    const mediaEntries = [...videoGeneration.timelineEntries, ...musicTimeline, ...imageTimeline];
    const liveTurnStart = chatBusy
      ? messages.findLast(message => message.role === 'user' && !message.pendingSteer)?.timestamp ?? 0
      : Infinity;
    const visibleMedia = mediaEntries.filter(entry =>
      entry.afterMessageIndex !== undefined
      || entry.id === previousVideoTranscriptsId
      || entry.id === videoGeneration.archivedSourceId
      // Legacy jobs can lack a receipt. Give history and the live tool result a chance to supply it.
      || (historyReady && !hasMoreHistory && entry.timestamp < liveTurnStart));
    const chatTimelineEntries = [
      ...(automationTimelineEntries ?? []),
      ...visibleMedia,
      ...secretTimelineEntries,
    ];
    return {
      chatTimelineEntries,
      mediaSourceIndex: mediaSourceId ? chatTimelineEntries.findIndex(entry => entry.id === mediaSourceId) : -1,
      mediaSourceKnown: Boolean(mediaSourceId && mediaEntries.some(entry => entry.id === mediaSourceId)),
    };
  }, [
    automationTimelineEntries, chatBusy, hasMoreHistory, historyReady, imageTimeline, mediaSourceId, messages,
    musicTimeline, secretTimelineEntries, videoGeneration.archivedSourceId, videoGeneration.timelineEntries,
  ]);

  return { videoGeneration, musicTimeline, chatTimelineEntries, mediaSourceIndex, mediaSourceKnown };
}
