import { useUnreadVisibility } from '@/features/chat/session/use-unread-visibility';

export function assistantUnreadLabel(count: number) {
  return count > 99 ? '99+' : String(count);
}

export function useAssistantUnread(viewedConversationId?: string | null, enabled = true) {
  return useUnreadVisibility('assistant', viewedConversationId, enabled);
}
