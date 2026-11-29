import { useMemo, type ComponentProps } from 'react';
import type { SecretRequestView } from '@xopcai/gateway-contract';

import { useChatImageGeneration } from '@/features/chat/image/chat-image-generation';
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
  personalSourceTurnId,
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
  personalSourceTurnId?: string;
}) {
  const videoGeneration = useChatVideoGeneration(videoConversationId, language, messages, {
    chatBusy,
    readOnly,
    onAdjust: onAdjustVideoDraft,
  });
  const musicTimeline = useChatMusicGeneration(videoConversationId, language, chatBusy, messages);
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

  const chatTimelineEntries = useMemo(
    () => [
      ...(automationTimelineEntries ?? []),
      ...videoGeneration.timelineEntries,
      ...musicTimeline,
      ...imageTimeline,
      ...secretTimelineEntries,
    ],
    [
      automationTimelineEntries,
      videoGeneration.timelineEntries,
      musicTimeline,
      imageTimeline,
      secretTimelineEntries,
    ],
  );

  const mediaSource = Boolean(
    personalSourceTurnId?.startsWith('music-generation:')
    || personalSourceTurnId?.startsWith('video-generation:')
    || personalSourceTurnId?.startsWith('image-generation:'),
  );
  const mediaSourceIndex = mediaSource
    ? chatTimelineEntries.findIndex((entry) => entry.id === personalSourceTurnId)
    : -1;

  return {
    videoGeneration,
    musicTimeline,
    chatTimelineEntries,
    mediaSource,
    mediaSourceIndex,
  };
}
