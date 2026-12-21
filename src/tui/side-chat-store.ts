import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { DurableState } from '../storage/sqlite/durable-state.js';

export interface TuiSideChatMessage {
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
}

export interface TuiSideChatRecord {
  updatedAt: number;
  messages: TuiSideChatMessage[];
}

const NAMESPACE = 'tui-side-chat';
const RECORD_KEY = 'history';
const MAX_STORED_MESSAGES = 20;
const MAX_PROMPT_HISTORY_CHARS = 24_000;

function store(conversationId: string): DurableState<TuiSideChatRecord> {
  return new DurableState<TuiSideChatRecord>(NAMESPACE, conversationId);
}

/** Read persisted side-chat turns for a conversation (empty when DB is closed or unset). */
export function getTuiSideChatHistory(conversationId: string): TuiSideChatMessage[] {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return [];
  const record = store(conversationId).get(RECORD_KEY);
  if (!record || !Array.isArray(record.messages)) return [];
  return record.messages.filter(
    (item): item is TuiSideChatMessage =>
      Boolean(item)
      && (item.role === 'user' || item.role === 'assistant')
      && typeof item.text === 'string'
      && typeof item.createdAt === 'number',
  );
}

/** Append a completed user/assistant side-chat exchange to durable SQLite storage. */
export function appendTuiSideChatExchange(
  conversationId: string,
  question: string,
  answer: string,
  now = Date.now(),
): TuiSideChatMessage[] {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return [];
  const cleanQuestion = question.trim();
  const cleanAnswer = answer.trim();
  if (!cleanQuestion) return getTuiSideChatHistory(conversationId);
  return store(conversationId).update(RECORD_KEY, (existing) => {
    const previous = Array.isArray(existing?.messages) ? existing.messages : [];
    const nextMessages: TuiSideChatMessage[] = [
      ...previous,
      { role: 'user' as const, text: cleanQuestion, createdAt: now },
      { role: 'assistant' as const, text: cleanAnswer, createdAt: now + 1 },
    ].slice(-MAX_STORED_MESSAGES);
    return {
      value: { updatedAt: now, messages: nextMessages },
      result: nextMessages,
    };
  });
}

/** Clear all persisted side-chat turns for a conversation. */
export function clearTuiSideChatHistory(conversationId: string): boolean {
  if (!conversationId.trim() || !isXopcDatabaseOpen()) return false;
  return store(conversationId).delete(RECORD_KEY);
}

/** Combine persisted side-chat history with the new side question for the model prompt. */
export function buildTuiSidePromptWithHistory(
  history: readonly TuiSideChatMessage[],
  question: string,
): string {
  const trimmed = question.trim();
  if (!history.length) return trimmed;
  const transcript = history
    .map((item) => `[${item.role}] ${item.text}`)
    .join('\n\n')
    .slice(-MAX_PROMPT_HISTORY_CHARS);
  return `Previous side conversation:\n${transcript}\n\nCurrent side question:\n${trimmed}`;
}

/** Format persisted side-chat turns for TUI TextViewer inspection. */
export function formatTuiSideHistory(history: readonly TuiSideChatMessage[]): string {
  if (!history.length) return 'No saved side conversation for this session.';
  return history
    .map((item) => {
      const heading = item.role === 'user' ? 'You' : 'Assistant';
      return `## ${heading}\n${item.text}`;
    })
    .join('\n\n---\n\n');
}
