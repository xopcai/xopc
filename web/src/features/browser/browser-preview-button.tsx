import { Globe, PanelRightClose } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { isRightBrowserPaneOpenForScope, useRightWorkspaceStore } from '@/stores/right-workspace-store';

import { useBrowserInteractionStore } from './interactions/browser-interaction-store';
import { isChromePreviewPaused, openBrowserActivity, useBrowserPreviewStatus } from './managed-browser-control';

function extractSiteHost(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}

export function BrowserPreviewButton({ conversationId }: { conversationId: string }) {
  const zh = useLocaleStore((state) => state.language === 'zh');
  const live = useChatSessionStore((state) => isSessionSliceLive(state.sessions[conversationId]));
  const paneOpen = useRightWorkspaceStore((state) => isRightBrowserPaneOpenForScope(state, conversationId));
  const activeTakeoverId = useBrowserInteractionStore((state) => state.activeTakeoverByConversation[conversationId]);
  const activeTakeover = useBrowserInteractionStore((state) => (activeTakeoverId ? state.takeoversById[activeTakeoverId] : undefined));
  const { data } = useBrowserPreviewStatus(conversationId, live ? 1200 : 3500);

  if (!data?.available || (data.mode === 'extension' && data.status !== 'needs_user' && !live)) return null;

  const site = extractSiteHost(data.url) ?? activeTakeover?.site;
  const needsUser = (data.mode === 'managed' && data.status === 'needs_user')
    || activeTakeover?.phase === 'pending'
    || activeTakeover?.phase === 'in_progress';
  const running = data.status === 'running' || live;

  const label = paneOpen
    ? (zh ? '收起工作台' : 'Hide browser')
    : needsUser
      ? (site ? (zh ? `等待操作 · ${site}` : `Action needed · ${site}`) : (zh ? '等待操作' : 'Action needed'))
      : isChromePreviewPaused(data)
        ? (zh ? '查看操作指引' : 'View instructions')
        : running
          ? (site ? (zh ? `浏览器运行中 · ${site}` : `Browser active · ${site}`) : (zh ? '浏览器运行中' : 'Browser active'))
          : (site ? (zh ? `浏览器 · ${site}` : `Browser · ${site}`) : (zh ? '查看浏览器' : 'View browser'));

  const handleClick = () => {
    if (paneOpen) {
      useRightWorkspaceStore.getState().setOpen(false, conversationId);
      return;
    }
    openBrowserActivity(conversationId, data, needsUser);
  };

  return (
    <Button
      variant={needsUser && !paneOpen ? 'primary' : 'ghost'}
      data-browser-preview-button
      data-pane-open={paneOpen ? 'true' : undefined}
      className={cn(
        'h-7 shrink-0 gap-1.5 rounded-full px-2.5 text-xs font-medium',
        !needsUser && !paneOpen && 'border border-edge bg-surface-panel/80 text-fg hover:bg-surface-hover',
      )}
      aria-label={label}
      title={label}
      onClick={handleClick}
    >
      {paneOpen ? (
        <PanelRightClose className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <span className="relative flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
          <Globe className="size-3.5 opacity-85" />
          <span
            className={cn(
              'absolute -right-0.5 -top-0.5 size-1.5 rounded-full',
              needsUser
                ? 'motion-safe:animate-pulse bg-amber-400'
                : running
                  ? 'motion-safe:animate-pulse bg-emerald-500'
                  : 'bg-fg-subtle',
            )}
          />
        </span>
      )}
      <span className="hidden max-w-[14rem] truncate whitespace-nowrap xl:inline">{label}</span>
    </Button>
  );
}
