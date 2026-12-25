import type { Message, ToolUseContent } from '@/features/chat/messages/messages.types';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';

function generationId(block: ToolUseContent): string | undefined {
  const { details, text } = parseToolResult(block.result);
  if (typeof details?.id === 'string') return details.id;
  const storedDetails = block.details as { id?: unknown } | undefined;
  if (typeof storedDetails?.id === 'string') return storedDetails.id;
  if (text.trimStart().startsWith('{')) {
    try {
      const receipt = JSON.parse(text);
      if (typeof receipt?.id === 'string') return receipt.id;
    } catch {
      // A stored tool result may be truncated.
    }
  }
}

export type MediaGenerationToolName = 'music_generation' | 'video_draft' | 'image_generation';

export function findMediaGenerationReplyIndexes(messages: readonly Message[], toolName: MediaGenerationToolName) {
  const indexes = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    for (const block of message.content) {
      if (block.type !== 'tool_use' || block.name !== toolName || block.status === 'error') continue;
      const id = generationId(block);
      // Video draft updates reuse the ID and move the card to the reply that updated it.
      if (id && (toolName === 'video_draft' || !indexes.has(id))) indexes.set(id, index);
    }
    for (const id of message.generatedMediaIds ?? []) {
      if (id && (toolName === 'video_draft' || !indexes.has(id))) indexes.set(id, index);
    }
  });
  return indexes;
}

export const previousVideoTranscriptsId = 'video-generation:previous-transcripts';

export function mediaTimelineId(kind: 'music' | 'video' | 'image', jobId: string): string {
  return `${kind}-generation:${jobId}`;
}

export function isMediaTimelineId(value: string | null | undefined): value is string {
  return value != null && /^(music|video|image)-generation:[a-z0-9-]+$/i.test(value)
    && value !== previousVideoTranscriptsId;
}
