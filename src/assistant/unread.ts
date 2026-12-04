import { readAssistantUnreadSnapshotRow, updateAssistantReadCursor } from './repository.js';

export interface AssistantUnreadSnapshot {
  conversationId: string;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
}

/** Count delivered replies, excluding worker/tool output and separate artifact cards. */
export function assistantUnreadSnapshot(conversationId: string): AssistantUnreadSnapshot | null {
  const row = readAssistantUnreadSnapshotRow(conversationId);
  return row ? { conversationId, ...row } : null;
}

/** Acknowledge only the snapshot the client saw; newer arrivals remain unread. */
export function markAssistantRead(conversationId: string, transcriptId: string, lastSeq: number): void {
  updateAssistantReadCursor(conversationId, transcriptId, lastSeq);
}
