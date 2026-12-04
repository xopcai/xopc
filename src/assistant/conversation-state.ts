import { readAssistantConversationRuntimeState } from './repository.js';

/** A conversation revision also changes when foreground work finishes, invalidating old-context drafts. */
export function assistantConversationState(conversationId: string): { revision: number; idle: boolean } {
  return readAssistantConversationRuntimeState(conversationId);
}
