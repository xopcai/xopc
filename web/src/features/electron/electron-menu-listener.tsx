import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

import {
  canNavigateElectronHistory,
  syncElectronHistoryLocation,
} from '@/components/shell/electron-history-state';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { navigateToNewChat } from '@/features/chat/session/new-chat-navigation';
import {
  createElectronPointerNavigationController,
  type SwipeNavigationFeedback,
} from '@/features/electron/electron-pointer-navigation';
import { createNoteAndStartRecording } from '@/features/notes/recordings/start-voice-note';
import { APP_SHORTCUT_RECORDING_EVENT } from '@/features/voice/voice-input-shortcut-events';
import {
  classifyChatRouteForClose,
  dispatchCloseActiveShortcut,
  focusPrimaryChatComposer,
  hasBlockingAlertDialog,
} from '@/lib/close-active-shortcut';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { useSidebarStore } from '@/stores/sidebar-store';

function ElectronSwipeNavIndicator({ feedback }: { feedback: SwipeNavigationFeedback }) {
  const isBack = feedback.direction < 0;
  const offsetPx = Math.round((1 - feedback.progress) * 28);
  const translateX = isBack ? -offsetPx : offsetPx;

  return (
    <div
      aria-hidden="true"
      data-testid="electron-swipe-nav-indicator"
      data-direction={isBack ? 'back' : 'forward'}
      data-committed={feedback.committed ? 'true' : 'false'}
      className={cn(
        'pointer-events-none fixed top-1/2 z-[75] flex size-10 items-center justify-center rounded-full border shadow-elevated backdrop-blur-md transition-[opacity,background-color,border-color,color] duration-150 motion-reduce:transition-none',
        isBack ? 'left-3' : 'right-3',
        feedback.committed
          ? 'border-accent bg-accent text-on-accent opacity-0'
          : 'border-edge bg-surface-overlay/95 text-fg',
      )}
      style={{
        opacity: feedback.committed ? 0 : Math.min(1, 0.35 + feedback.progress * 0.65),
        transform: `translate3d(${translateX}px, -50%, 0) scale(${feedback.committed ? 1.06 : 0.92 + feedback.progress * 0.08})`,
      }}
    >
      {isBack ? (
        <ArrowLeft className="size-4" strokeWidth={1.75} />
      ) : (
        <ArrowRight className="size-4" strokeWidth={1.75} />
      )}
    </div>
  );
}

export function ElectronMenuListener() {
  const navigate = useNavigate();
  const { key: locationKey, pathname } = useLocation();
  const navigationType = useNavigationType();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const recordingShortcutRef = useRef(false);
  const [swipeFeedback, setSwipeFeedback] = useState<SwipeNavigationFeedback | null>(null);

  useLayoutEffect(() => {
    if (!isElectron()) return;
    syncElectronHistoryLocation(locationKey, navigationType);
  }, [locationKey, navigationType]);

  useEffect(() => {
    if (!isElectron()) return;
    const api = window.electronAPI;
    if (!api?.menu) return;

    const pointerNav = createElectronPointerNavigationController({
      platform: api.platform,
      canNavigate: canNavigateElectronHistory,
      onNavigate: (delta) => navigate(delta),
      onSwipeFeedback: setSwipeFeedback,
      isBlocked: () =>
        recordingShortcutRef.current ||
        hasBlockingAlertDialog() ||
        Boolean(document.fullscreenElement),
    });

    const onShortcutRecordingChange = (event: Event) => {
      recordingShortcutRef.current = Boolean(
        (event as CustomEvent<{ active?: boolean }>).detail?.active,
      );
    };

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
      void createNoteAndStartRecording(navigate, { floating: true }).catch((err) => {
        console.error('[ElectronMenu] Failed to create note and start recording:', err);
      });
    });

    const offSidebar = api.menu.onToggleSidebar(() => {
      useSidebarStore.getState().toggleCollapsed();
    });

    const offHistory = api.menu.onHistoryNavigate((delta) => {
      pointerNav.handleExternalNavigation(delta);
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

    window.addEventListener(APP_SHORTCUT_RECORDING_EVENT, onShortcutRecordingChange);
    window.addEventListener('quick-capture-shortcut-recording', onShortcutRecordingChange);
    window.addEventListener('keydown', pointerNav.handleKeyDown, true);
    window.addEventListener('mousedown', pointerNav.handleMouseDown);
    window.addEventListener('mouseup', pointerNav.handleMouseUp);
    window.addEventListener('wheel', pointerNav.handleWheel, { passive: true });

    return () => {
      recordingShortcutRef.current = false;
      window.removeEventListener(APP_SHORTCUT_RECORDING_EVENT, onShortcutRecordingChange);
      window.removeEventListener('quick-capture-shortcut-recording', onShortcutRecordingChange);
      window.removeEventListener('keydown', pointerNav.handleKeyDown, true);
      window.removeEventListener('mousedown', pointerNav.handleMouseDown);
      window.removeEventListener('mouseup', pointerNav.handleMouseUp);
      window.removeEventListener('wheel', pointerNav.handleWheel);
      pointerNav.dispose();
      offNav();
      offPalette();
      offQuickCapture();
      offSidebar();
      offHistory();
      offCloseActive?.();
    };
  }, [navigate]);

  return swipeFeedback ? <ElectronSwipeNavIndicator feedback={swipeFeedback} /> : null;
}
