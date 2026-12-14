import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { navigateToNewChat } from '@/features/chat/session/new-chat-navigation';
import { createNoteAndStartRecording } from '@/features/notes/recordings/start-voice-note';
import {
  classifyChatRouteForClose,
  dispatchCloseActiveShortcut,
  focusPrimaryChatComposer,
  hasBlockingAlertDialog,
} from '@/lib/close-active-shortcut';
import { isElectron } from '@/lib/electron-env';
import { useSidebarStore } from '@/stores/sidebar-store';

export function ElectronMenuListener() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    if (!isElectron()) return;
    const api = window.electronAPI;
    if (!api?.menu) return;

    const openFreshChat = () => {
      navigateToNewChat(navigate, '/chat/new', { state: { forceNewChat: true } });
    };

    const offNav = api.menu.onNavigate((path: string) => {
      if (path === '/chat/new') {
        const routeKind = classifyChatRouteForClose(
          pathnameRef.current,
          useChatSessionStore.getState().sessions,
        );
        if (routeKind === 'new-chat') {
          focusPrimaryChatComposer();
          return;
        }
        openFreshChat();
        return;
      }
      navigate(path);
    });

    const offPalette = api.menu.onTogglePalette(() => {
      window.dispatchEvent(new CustomEvent('toggle-command-palette'));
    });

    const offQuickCapture = api.menu.onQuickCapture(() => {
      void createNoteAndStartRecording(navigate).catch((err) => {
        console.error('[ElectronMenu] Failed to create note and start recording:', err);
      });
    });

    const offSidebar = api.menu.onToggleSidebar(() => {
      useSidebarStore.getState().toggleCollapsed();
    });

    const offHistory = api.menu.onHistoryNavigate((delta) => {
      navigate(delta);
    });

    const offCloseActive = api.menu.onCloseActive?.((payload) => {
      if (hasBlockingAlertDialog()) return;
      if (dispatchCloseActiveShortcut(payload)) return;

      const routeKind = classifyChatRouteForClose(
        pathnameRef.current,
        useChatSessionStore.getState().sessions,
      );
      if (routeKind === 'active-chat') {
        openFreshChat();
        return;
      }

      void api.menu?.invoke('window.close');
    });

    return () => {
      offNav();
      offPalette();
      offQuickCapture();
      offSidebar();
      offHistory();
      offCloseActive?.();
    };
  }, [navigate]);

  return null;
}
