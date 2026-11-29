import { readPersonalUnreadSnapshotRow, updatePersonalReadCursor } from './repository.js';

export interface PersonalUnreadSnapshot {
  conversationId: string;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
}

/** Count delivered replies, excluding worker/tool output and separate artifact cards. */
export function personalUnreadSnapshot(conversationId: string): PersonalUnreadSnapshot | null {
  const row = readPersonalUnreadSnapshotRow(conversationId);
  return row ? { conversationId, ...row } : null;
}

/** Acknowledge only the snapshot the client saw; newer arrivals remain unread. */
export function markPersonalRead(conversationId: string, transcriptId: string, lastSeq: number): void {
  updatePersonalReadCursor(conversationId, transcriptId, lastSeq);
}
