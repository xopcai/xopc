import { Globe } from 'lucide-react';
import { useEffect, useRef } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

type PreviewAvailability = {
  available: boolean;
  mode?: 'extension' | 'managed';
  status?: 'running' | 'needs_user' | 'human' | 'ended';
};

export function BrowserPreviewButton({ conversationId }: { conversationId: string }) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const identity = useGatewayStore(state => state.conversationId);
  const live = useChatSessionStore(state => isSessionSliceLive(state.sessions[conversationId]));
  const nativeManagedTab = useEmbeddedBrowserStore(state => state.tabs[`managed-browser:${conversationId}`]);
  const autoOpenedKeyRef = useRef<string | null>(null);
  const { data } = useSWR(
    conversationId ? [`/api/browser/preview/${encodeURIComponent(conversationId)}`, identity] : null,
    ([path]) => fetchJson<PreviewAvailability>(apiUrl(path)),
    { refreshInterval: live ? 1800 : 4000, shouldRetryOnError: false },
  );
  const managed = data?.mode === 'managed';
  const needsUser = Boolean(data?.available && managed && data.status === 'needs_user');
  const hasNativeDesktopTab = Boolean(window.electronAPI?.browser && nativeManagedTab);

  // Auto-open the built-in managed browser pane once when an agent starts browsing or requests takeover.
  // In Electron when the native WebContentsView tab is active, focus the crisp native tab instead of JPEG preview.
  useEffect(() => {
    if (!conversationId || !data?.available || !managed) {
      if (!data?.available) autoOpenedKeyRef.current = null;
      return;
    }
    const triggerKey = needsUser ? `${conversationId}:needs_user` : live ? `${conversationId}:live` : null;
    if (!triggerKey || autoOpenedKeyRef.current === triggerKey) return;
    autoOpenedKeyRef.current = triggerKey;
    if (hasNativeDesktopTab && nativeManagedTab) {
      useRightWorkspaceStore.getState().openManagedBrowserTab(
        nativeManagedTab.workspaceTabId,
        conversationId,
        nativeManagedTab.title,
        nativeManagedTab.url,
      );
    } else {
      useRightWorkspaceStore.getState().openBrowserPreview(conversationId, 'managed');
    }
  }, [conversationId, data?.available, hasNativeDesktopTab, live, managed, nativeManagedTab, needsUser]);

  if (!data?.available || (!managed && (!live || typeof RTCPeerConnection === 'undefined'))) return null;
  const label = needsUser
    ? (zh ? '接管浏览器' : 'Take over browser')
    : (zh ? '查看浏览器' : 'View browser');
  const openPane = () => {
    if (hasNativeDesktopTab && nativeManagedTab) {
      useRightWorkspaceStore.getState().openManagedBrowserTab(
        nativeManagedTab.workspaceTabId,
        conversationId,
        nativeManagedTab.title,
        nativeManagedTab.url,
      );
      return;
    }
    useRightWorkspaceStore.getState().openBrowserPreview(conversationId, data.mode);
  };
  return <Button variant={needsUser ? 'primary' : 'ghost'} className="size-8 shrink-0 gap-1.5 rounded-lg p-0 xl:w-auto xl:px-2"
    aria-label={label} title={label} onClick={openPane}>
    <Globe className="size-4 shrink-0" aria-hidden />
    <span className="hidden whitespace-nowrap text-xs xl:inline">{label}</span>
  </Button>;
}
