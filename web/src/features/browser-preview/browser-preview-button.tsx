import { Globe } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { useLocaleStore } from '@/stores/locale-store';

import { isChromePreviewPaused, openBrowserActivity, useBrowserPreviewStatus } from './managed-browser-control';

export function BrowserPreviewButton({ conversationId }: { conversationId: string }) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const live = useChatSessionStore(state => isSessionSliceLive(state.sessions[conversationId]));
  const { data } = useBrowserPreviewStatus(conversationId, live ? 1200 : 3500);
  if (!data?.available || (data.mode === 'extension' && data.status !== 'needs_user' && !live)) return null;
  const needsUser = data.mode === 'managed' && data.status === 'needs_user';
  const label = needsUser ? (zh ? '我来操作' : 'Take over')
    : data.status === 'needs_user' ? (zh ? '查看接管方式' : 'View browser handoff')
      : isChromePreviewPaused(data) ? (zh ? '查看操作指引' : 'View instructions')
        : (zh ? '查看浏览器' : 'View browser');
  return (
    <Button variant={needsUser ? 'primary' : 'ghost'} className="size-8 shrink-0 gap-1.5 rounded-lg p-0 xl:w-auto xl:px-2"
      aria-label={label} title={label} onClick={() => openBrowserActivity(conversationId, data, needsUser)}>
      <Globe className="size-4 shrink-0" aria-hidden />
      <span className="hidden whitespace-nowrap text-xs xl:inline">{label}</span>
    </Button>
  );
}
