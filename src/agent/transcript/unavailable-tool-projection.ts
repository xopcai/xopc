import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { formatReceivedArgumentsPreview } from '../tools/tool-loop-breaker.js';

const MAX_TOOL_ARGS_NOTE_CHARS = 200;
const MAX_TOOL_OUTPUT_NOTE_CHARS = 500;

interface RawToolCallBlock {
  type: 'toolCall' | 'toolUse' | 'functionCall';
  id?: string;
  name?: string;
  arguments?: unknown;
  input?: unknown;
}

function isToolCallBlock(block: unknown): block is RawToolCallBlock {
  if (!block || typeof block !== 'object') return false;
  const type = (block as { type?: unknown }).type;
  return type === 'toolCall' || type === 'toolUse' || type === 'functionCall';
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: string; text: string } =>
      Boolean(block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'))
    .map((block) => block.text)
    .join('\n');
}

function truncateCleanly(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1)}…`;
}

function hasProjectionCandidate(
  messages: readonly AgentMessage[],
  historicalBoundary: number,
  availableToolNames: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < historicalBoundary; i += 1) {
    const message = messages[i] as unknown as Record<string, unknown> | undefined;
    if (!message) continue;
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (isToolCallBlock(block) && typeof block.name === 'string' && !availableToolNames.has(block.name)) {
          return true;
        }
      }
    } else if (
      message.role === 'toolResult'
      && typeof message.toolName === 'string'
      && message.toolName.length > 0
      && !availableToolNames.has(message.toolName)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Read-time projection that downgrades historical tool calls and results belonging to tools
 * absent from the current session's frozen capability set into compact plain-text notes.
 *
 * Key invariants:
 * - Zero-allocation fast path: returns the original array reference when all historical tools are available.
 * - Preserves the active turn (at and after the last user message) natively so in-turn repair hints stay intact.
 * - Uses a per-callId FIFO queue so duplicate or renamed tool call IDs pair 1:1 with their outputs.
 * - Never mutates persisted transcript storage.
 */
export function projectUnavailableHistoricalTools(
  messages: AgentMessage[],
  availableToolNames: ReadonlySet<string>,
): AgentMessage[] {
  if (messages.length === 0) return messages;

  let historicalBoundary = messages.length;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      historicalBoundary = i;
      break;
    }
  }
  if (historicalBoundary <= 0) return messages;

  if (!hasProjectionCandidate(messages, historicalBoundary, availableToolNames)) {
    return messages;
  }

  const downgradedQueues = new Map<string, string[]>();
  const projected: AgentMessage[] = [];
  let pendingDowngradedNotes: { texts: string[]; timestamp: number } | null = null;

  const prependNotesToUserMessage = (userMessage: AgentMessage, notes: readonly string[]): AgentMessage => {
    const rec = userMessage as unknown as Record<string, unknown>;
    const prefixBlocks = notes.map((text) => ({ type: 'text', text }));
    const rawContent = rec.content;
    const existingBlocks = typeof rawContent === 'string'
      ? [{ type: 'text', text: rawContent }]
      : Array.isArray(rawContent)
        ? rawContent
        : [];
    return {
      ...rec,
      content: [...prefixBlocks, ...existingBlocks],
    } as unknown as AgentMessage;
  };

  const appendNotesToLastToolResult = (notes: readonly string[]): boolean => {
    const prev = projected.at(-1) as unknown as Record<string, unknown> | undefined;
    if (!prev || prev.role !== 'toolResult') return false;
    const suffixBlocks = notes.map((text) => ({ type: 'text', text }));
    const rawContent = prev.content;
    const existingBlocks = typeof rawContent === 'string'
      ? [{ type: 'text', text: rawContent }]
      : Array.isArray(rawContent)
        ? rawContent
        : [];
    projected[projected.length - 1] = {
      ...prev,
      content: [...existingBlocks, ...suffixBlocks],
    } as unknown as AgentMessage;
    return true;
  };

  /**
   * Flush downgraded tool outputs while strictly preserving user/assistant role alternation
   * for Anthropic, Bedrock, and Gemini:
   * - If the next message is `user`, merge notes into that `user` message (no consecutive `user` turns).
   * - Otherwise, if the previous emitted message is a native `toolResult`, append notes onto it
   *   (Anthropic/Bedrock emit `toolResult` inside a `user` turn, so a standalone `user` right after it would double-user).
   * - Otherwise emit a standalone `user` note (valid between two `assistant` turns).
   */
  const flushPendingDowngradedNotes = (nextMessage?: AgentMessage): AgentMessage | null => {
    if (!pendingDowngradedNotes || pendingDowngradedNotes.texts.length === 0) {
      return nextMessage ?? null;
    }
    const notes = pendingDowngradedNotes.texts;
    const timestamp = pendingDowngradedNotes.timestamp;
    pendingDowngradedNotes = null;

    if (nextMessage?.role === 'user') {
      return prependNotesToUserMessage(nextMessage, notes);
    }
    if (!appendNotesToLastToolResult(notes)) {
      const prev = projected.at(-1);
      if (prev?.role === 'user') {
        projected[projected.length - 1] = prependNotesToUserMessage(prev, notes);
      } else {
        projected.push({
          role: 'user',
          content: notes.map((text) => ({ type: 'text', text })),
          timestamp,
        } as unknown as AgentMessage);
      }
    }
    return nextMessage ?? null;
  };

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (i >= historicalBoundary) {
      const merged = flushPendingDowngradedNotes(message);
      if (merged) projected.push(merged);
      continue;
    }

    const rec = message as unknown as Record<string, unknown>;
    if (message.role === 'assistant' && Array.isArray(rec.content)) {
      flushPendingDowngradedNotes();
      let modified = false;
      const nextBlocks: unknown[] = [];

      for (const block of rec.content) {
        if (isToolCallBlock(block) && typeof block.name === 'string' && !availableToolNames.has(block.name)) {
          modified = true;
          const callId = typeof block.id === 'string' ? block.id : '';
          if (callId) {
            const queue = downgradedQueues.get(callId) ?? [];
            queue.push(block.name);
            downgradedQueues.set(callId, queue);
          }
          const rawArgs = block.arguments ?? block.input;
          const argsPreview = rawArgs !== undefined
            ? truncateCleanly(formatReceivedArgumentsPreview(rawArgs), MAX_TOOL_ARGS_NOTE_CHARS)
            : '';
          const noteText = argsPreview && argsPreview !== '{}'
            ? `[Earlier session action (unavailable tool: ${block.name})] ${argsPreview}`
            : `[Earlier session action (unavailable tool: ${block.name})]`;
          nextBlocks.push({ type: 'text', text: noteText });
        } else {
          nextBlocks.push(block);
        }
      }

      projected.push(modified ? ({ ...rec, content: nextBlocks } as unknown as AgentMessage) : message);
      continue;
    }

    if (message.role === 'toolResult') {
      const callId = typeof rec.toolCallId === 'string' ? rec.toolCallId : '';
      const queue = callId ? downgradedQueues.get(callId) : undefined;
      const matchedName = queue && queue.length > 0 ? queue.shift() : undefined;
      if (queue && queue.length === 0) downgradedQueues.delete(callId);

      const fallbackUnavailableName = !matchedName
        && typeof rec.toolName === 'string'
        && rec.toolName.length > 0
        && !availableToolNames.has(rec.toolName)
        ? rec.toolName
        : undefined;

      const unavailableName = matchedName ?? fallbackUnavailableName;
      if (unavailableName) {
        const excerpt = truncateCleanly(extractText(rec.content), MAX_TOOL_OUTPUT_NOTE_CHARS);
        const statusPrefix = rec.isError === true ? 'error: ' : '';
        const noteText = excerpt
          ? `[Earlier session action output (${unavailableName})] ${statusPrefix}${excerpt}`
          : `[Earlier session action output (${unavailableName})] ${statusPrefix}(empty output)`;

        const ts = typeof rec.timestamp === 'number' ? rec.timestamp : Date.now();
        if (pendingDowngradedNotes) {
          pendingDowngradedNotes.texts.push(noteText);
        } else {
          pendingDowngradedNotes = { texts: [noteText], timestamp: ts };
        }
        continue;
      }

      // Native toolResult stays immediately adjacent to its assistant turn.
      projected.push(message);
      continue;
    }

    const merged = flushPendingDowngradedNotes(message);
    if (merged) projected.push(merged);
  }

  flushPendingDowngradedNotes();
  return projected;
}

/** Returns true when loaded transcript messages already contain a persisted conversation compaction summary. */
export function hasCompactedHistorySummary(messages: readonly AgentMessage[]): boolean {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text = extractText((message as unknown as { content?: unknown }).content);
    if (text.includes('<conversation_summary>')) return true;
  }
  return false;
}
