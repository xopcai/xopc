import type { Message } from '@/features/chat/messages/messages.types';

function triggerDedupeKey(message: Message): string | null {
  if (message.role !== 'task') return null;
  if (message.taskTrigger) return `task:${message.taskTrigger.entryId}`;
  if (message.asyncHandleTrigger) return `async:${message.asyncHandleTrigger.handleId}`;
  return null;
}

/** A notification keeps one visible marker across delivery attempts and history reloads. */
export function dedupeTaskTriggerMessages(messages: Message[]): Message[] {
  const latest = new Map<string, number>();
  messages.forEach((message, index) => {
    const key = triggerDedupeKey(message);
    if (key) latest.set(key, index);
  });
  return messages.filter((message, index) => {
    const key = triggerDedupeKey(message);
    if (!key) return true;
    return latest.get(key) === index;
  });
}
