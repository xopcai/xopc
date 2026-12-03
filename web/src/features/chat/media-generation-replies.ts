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

export function resolveMediaGenerationReplyIndex(
  messages: readonly Message[],
  toolName: MediaGenerationToolName,
  replyIndexes: ReadonlyMap<string, number>,
  jobId: string,
  jobCreatedAt: number,
): number | undefined {
  const exact = replyIndexes.get(jobId);
  if (exact !== undefined) return exact;

  // Fallback when a newly enqueued job is fetched before `tool_end` arrives, or when a
  // transcript row carries the matching media tool call without an inline receipt ID.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant') continue;
    const toolBlocks = message.content.filter(
      (block): block is ToolUseContent => block.type === 'tool_use' && block.name === toolName && block.status !== 'error',
    );
    if (!toolBlocks.length) continue;

    if (toolBlocks.some((block) => block.status === 'running')) {
      return index;
    }

    const start = message.startedAt ?? toolBlocks[0]?.startedAt ?? messages[index - 1]?.timestamp;
    const end = message.completedAt ?? message.timestamp;
    if (start != null && end != null && jobCreatedAt >= start && jobCreatedAt <= end) {
      return index;
    }
  }
  return undefined;
}
