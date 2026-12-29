import { loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { TaskConversationRepository } from './task-conversation-repository.js';

export interface TaskWorkerHistoryItem {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  toolsUsed?: string[];
  timestamp?: number;
}

export interface TaskWorkerHistoryPage {
  taskId: string;
  workerConversationId?: string;
  items: TaskWorkerHistoryItem[];
  total: number;
  nextCursor?: string;
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        && typeof (part as { text?: unknown }).text === 'string'))
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractToolNames(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const part of content) {
    if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'toolCall'
      && typeof (part as { name?: unknown }).name === 'string') {
      names.push((part as { name: string }).name);
    }
  }
  return names;
}

/**
 * Cursor-paged reader over a Task's active worker conversation transcript.
 * Returns concise, bounded turn summaries (never huge raw tool outputs) for Ada or UI drill-down.
 */
export function readTaskWorkerHistory(
  taskId: string,
  options: { cursor?: string; limit?: number } = {},
): TaskWorkerHistoryPage {
  const active = new TaskConversationRepository().getActiveSession(taskId);
  if (!active?.conversationId) {
    return { taskId, items: [], total: 0 };
  }
  const rows = loadTranscriptRowsForSession(active.conversationId);
  const allItems: TaskWorkerHistoryItem[] = [];
  for (const row of rows) {
    if (!('role' in row) || (row.role !== 'user' && row.role !== 'assistant')) continue;
    const role: 'user' | 'assistant' = row.role;
    const text = extractText((row as { content?: unknown }).content);
    const toolsUsed = role === 'assistant' ? extractToolNames((row as { content?: unknown }).content) : [];
    if (!text && toolsUsed.length === 0) continue;
    const clipped = text.length > 600 ? `${text.slice(0, 599)}…` : text;
    allItems.push({
      index: allItems.length,
      role,
      text: clipped,
      ...(toolsUsed.length > 0 ? { toolsUsed: [...new Set(toolsUsed)].slice(0, 8) } : {}),
      ...(typeof (row as { timestamp?: unknown }).timestamp === 'number'
        ? { timestamp: (row as { timestamp: number }).timestamp }
        : {}),
    });
  }

  const limit = Math.max(1, Math.min(20, options.limit ?? 8));
  const total = allItems.length;
  // Reverse-chronological cursor: default starts at the most recent items.
  const endIndex = options.cursor && /^\d+$/.test(options.cursor)
    ? Math.max(0, Math.min(total, Number(options.cursor)))
    : total;
  const startIndex = Math.max(0, endIndex - limit);
  const page = allItems.slice(startIndex, endIndex);
  return {
    taskId,
    workerConversationId: active.conversationId,
    items: page,
    total,
    ...(startIndex > 0 ? { nextCursor: String(startIndex) } : {}),
  };
}
