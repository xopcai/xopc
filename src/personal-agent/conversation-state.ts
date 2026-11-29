import { readPersonalConversationRuntimeState } from './repository.js';

/** A conversation revision also changes when foreground work finishes, invalidating old-context drafts. */
export function personalConversationState(conversationId: string): { revision: number; idle: boolean } {
  return readPersonalConversationRuntimeState(conversationId);
}
