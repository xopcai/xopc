import type { Message, ToolUseContent } from '@/features/chat/messages/messages.types';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';

function extractIdFromPayload(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.id === 'string' && record.id) return record.id;
  if (record.structuredContent && typeof record.structuredContent === 'object' && !Array.isArray(record.structuredContent)) {
    const inner = record.structuredContent as Record<string, unknown>;
    if (typeof inner.id === 'string' && inner.id) return inner.id;
  }
  return undefined;
}

function generationId(block: ToolUseContent): string | undefined {
  const { details, text } = parseToolResult(block.result);
  const fromParsedDetails = extractIdFromPayload(details);
  if (fromParsedDetails) return fromParsedDetails;
  const fromStoredDetails = extractIdFromPayload(block.details);
  if (fromStoredDetails) return fromStoredDetails;
  if (text.trimStart().startsWith('{')) {
    try {
      const receipt = JSON.parse(text);
      return extractIdFromPayload(receipt);
    } catch {
      // A stored tool result may be truncated.
    }
  }
}

export type MediaGenerationToolName = 'music_generation' | 'video_draft';

function resolvedToolNameForBlock(block: ToolUseContent): string {
  const details = block.details && typeof block.details === 'object' && !Array.isArray(block.details)
    ? (block.details as Record<string, unknown>)
    : undefined;
  if (typeof details?.resolvedCapability === 'string' && details.resolvedCapability) {
    return details.resolvedCapability;
  }
  const input = block.input && typeof block.input === 'object' && !Array.isArray(block.input)
    ? (block.input as Record<string, unknown>)
    : undefined;
  const tail = block.name.trim().toLowerCase().split('__').at(-1) ?? '';
  if (tail === 'xopc_call' && typeof input?.capability === 'string' && input.capability.trim()) {
    return input.capability.trim();
  }
  return block.name;
}

function matchesMediaGenerationTool(block: ToolUseContent, expected: MediaGenerationToolName): boolean {
  const name = resolvedToolNameForBlock(block);
  if (name === expected) return true;
  const normalized = name.trim().toLowerCase().replace(/-/g, '_');
  const tail = normalized.split('__').at(-1) ?? normalized;
  if (expected === 'music_generation') {
    return tail === 'music_generation' || tail === 'xopc_media_music_generation' || tail === 'xopc.media.music_generation';
  }
  return tail === 'video_draft' || tail === 'xopc_media_video_draft' || tail === 'xopc.media.video_draft';
}

export function findMediaGenerationReplyIndexes(messages: readonly Message[], toolName: MediaGenerationToolName) {
  const indexes = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    for (const block of message.content) {
      if (block.type !== 'tool_use' || !matchesMediaGenerationTool(block, toolName) || block.status === 'error') continue;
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

export function mediaTimelineId(kind: 'music' | 'video', jobId: string): string {
  return `${kind}-generation:${jobId}`;
}

export function isMediaTimelineId(value: string | null | undefined): value is string {
  return value != null && /^(music|video)-generation:[a-z0-9-]+$/i.test(value)
    && value !== previousVideoTranscriptsId;
}
