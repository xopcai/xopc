import { useUnreadVisibility } from './use-unread-visibility';

export function useSessionUnreadAck(viewedConversationId?: string | null, enabled = true): void {
  useUnreadVisibility('conversations', viewedConversationId, enabled && Boolean(viewedConversationId));
}
