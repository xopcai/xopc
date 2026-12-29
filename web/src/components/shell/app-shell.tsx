import { ExternalIntakeHost } from '@/features/chat/external-intake-host';
import { GlobalScreenshotHost } from '@/features/screenshot/global-screenshot-host';
import { MobilePrimaryNav } from '@/components/shell/mobile-primary-nav';
import { MobileRouteTransition } from '@/components/shell/mobile-route-transition';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { matchPath, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { VoiceCallProvider } from '@/features/voice/realtime/voice-call-provider';

import { GatewayConnectLanding } from '@/components/shell/gateway-connect-landing';
import { CloudPasskeyNudgeBanner } from '@/components/shell/cloud-passkey-nudge-banner';
import { CloudWakingBanner } from '@/components/shell/cloud-waking-banner';
import { WebUpdateBanner } from '@/components/shell/web-update-banner';
import { PrimaryAppHeader } from '@/components/shell/primary-app-header';
import { SecondaryRouteFallback } from '@/components/shell/route-fallbacks';
import { SidebarColumn } from '@/components/shell/sidebar-column';
import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import { WorkspaceOwnerContext } from '@/features/right-workspace/workspace-context';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { SideChatSelectionLauncher } from '@/features/side-chat/side-chat-selection-launcher';
import { useChatRouteConversationId } from '@/features/chat/use-chat-route-conversation-id';
import { TokenDialog } from '@/components/shell/token-dialog';
import { WindowsTitlebar } from '@/components/shell/windows-titlebar';
import { ElectronGatewayExitBanner } from '@/features/electron/electron-gateway-exit-banner';
import { EndpointToolBridge } from '@/features/endpoint-tools/endpoint-tool-bridge';
import { ElectronMenuListener } from '@/features/electron/electron-menu-listener';
import { GatewayRestartBanner } from '@/features/gateway/gateway-restart-banner';
import { UpdateReminderBar } from '@/features/updater/update-reminder-bar';
import { ExternalRuntimeHotDetectBanner } from '@/features/agents/external-runtime-hot-detect-banner';
import { useUpdateReminder } from '@/features/updater/use-update-reminder';
import { GlobalCommandPaletteHost } from '@/features/search/global-command-palette/global-command-palette-host';
import { closeNotePreviewModalHref, NOTE_PREVIEW_MODAL_PARAM } from '@/features/notes/note-detail-route';
import { closeProductPreviewHref, PRODUCT_PREVIEW_PARAM, resolveProductPreviewTarget } from '@/features/chat/product-preview/product-preview-route';
import { GlobalQuickCaptureHost } from '@/features/notes/global-quick-capture';
import { GlobalNoteRecorderHost } from '@/features/notes/recordings/global-note-recorder-host';
import { resetNoteRecorderSession } from '@/features/notes/recordings/note-recorder-store';
import { GatewayRealtimeBridge } from '@/features/gateway/gateway-realtime-bridge';
import { ProductNotificationCoordinator } from '@/features/notifications/product-notification-coordinator';
import { ReadAloudDockProvider } from '@/features/voice/read-aloud-dock';
import { GlobalReadAloudPlayer } from '@/features/voice/global-read-aloud-player';
import { clearReadAloudSession } from '@/features/voice/read-aloud-store';
import { GlobalMediaPlayer } from '@/features/media-playback/global-media-player';
import { GlobalVoiceInputShortcutHost } from '@/features/voice/global-voice-input-shortcut-host';
import { closeTaskDetailModalHref, TASK_DETAIL_MODAL_PARAM } from '@/features/tasks/task-detail-route';
import { useTaskDetailQuery } from '@/features/tasks/use-task-detail';
import { OnboardingDialog } from '@/components/shell/onboarding-dialog';
import { UiSurfaceHostEffectsLayer } from '@/features/chat/ui-surface/ui-surface-host-effects-layer';
import { ActionFeedbackToast } from '@/components/shell/action-feedback-toast';
import { DesktopHabitToast } from '@/features/onboarding/desktop-habit-toast';
import { NavDragHost } from '@/features/navigation/nav-drag-overlay';
import { TopBannerStack } from '@/components/shell/top-banner-stack';
import { subscribeAppEvent } from '@/lib/app-events';
import { ensureDesktopWindowBoundsLockstep } from '@/lib/electron-window-lockstep';
import {
  APP_CLOSE_ACTIVE_EVENT,
  installActiveRegionTracker,
  isRightWorkspaceInteractionActive,
  type CloseActiveRequestDetail,
} from '@/lib/close-active-shortcut';
import { isChatPreviewPath } from '@/lib/chat-preview-origin';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useNavRouteMemory } from '@/stores/nav-route-memory-store';
import { useSettingsNavigationOrigin } from '@/features/settings/use-settings-navigation-origin';

const WORKBENCH_CANVAS_PATHS = new Set([
  '/projects',
  '/tasks',
  '/tasks/automations',
  '/tasks/calendar',
  '/space',
  '/apps',
  '/local-apps',
  '/automations',
  '/calendar',
  '/user-model',
]);

function resolvePageTransitionKey(routeKey: string): string {
  if (routeKey === 'tasks' || routeKey === 'projects' || routeKey === 'automations' || routeKey === 'calendar') {
    return 'work';
  }
  if (routeKey === 'notes' || routeKey === 'space') {
    return 'library';
  }
  return routeKey;
}

const ProductPreviewModal = lazy(() =>
  import('@/features/chat/product-preview/product-preview-modal').then((m) => ({ default: m.ProductPreviewModal })),
);
const NotePreviewModal = lazy(() =>
  import('@/features/notes/note-preview-modal').then((m) => ({ default: m.NotePreviewModal })),
);
const TaskDetailModal = lazy(() =>
  import('@/features/tasks/task-detail-modal').then((m) => ({ default: m.TaskDetailModal })),
);
const CapabilitySettingsSheet = lazy(() =>
  import('@/features/settings/models-hub/capability-settings-sheet').then((m) => ({ default: m.CapabilitySettingsSheet })),
);
const SupportReportHost = lazy(() =>
  import('@/features/support/support-report-host').then((m) => ({ default: m.SupportReportHost })),
);

/** Align with `ui` `navigate-to-chat` custom event from session manager. */
function NavigateToChatListener() {
  const navigate = useNavigate();
  useEffect(() => {
    return subscribeAppEvent('navigate-to-chat', (detail) => {
      if (detail?.conversationId) {
        navigate(`/chat/${encodeURIComponent(detail.conversationId)}`);
      }
    });
  }, [navigate]);
  return null;
}

/** Extension iframe `ui.navigate` — navigate within hash router. */
function ExtensionNavigateListener() {
  const navigate = useNavigate();
  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ path?: string }>).detail;
      const path = typeof d?.path === 'string' ? d.path.trim() : '';
      if (path) {
        navigate(path.startsWith('/') ? path : `/${path}`);
      }
    };
    window.addEventListener('extension-navigate', handler);
    return () => window.removeEventListener('extension-navigate', handler);
  }, [navigate]);
  return null;
}

export function AppShell() {
  const token = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  useLayoutEffect(() => clearReadAloudSession, [baseUrl, token]);
  useLayoutEffect(() => resetNoteRecorderSession, [baseUrl, token]);
  return <VoiceCallProvider key={`${baseUrl}:${token ?? ''}`}><ReadAloudDockProvider>
    <AppShellContent />
    {token ? <GlobalMediaPlayer /> : null}
  </ReadAloudDockProvider></VoiceCallProvider>;
}

function AppShellContent() {
  useSettingsNavigationOrigin();
  useNavRouteMemory();
  const token = useGatewayStore((s) => s.conversationId);
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const [spacePreviewHost, setSpacePreviewHost] = useState<HTMLDivElement | null>(null);
  const isSettingsRoute = pathname.startsWith('/settings');
  const isCompactPopout =
    pathname.startsWith('/extensions/') && new URLSearchParams(search).get('chrome') === 'compact';
  const language = useLocaleStore((s) => s.language);
  const updateReminder = useUpdateReminder();
  const workspaceOverride = useRightWorkspaceStore((s) => s.conversationIdOverride);
  const [workspaceDockedWidth, setWorkspaceDockedWidth] = useState(0);
  const prevWorkspaceDockedWidthRef = useRef(0);
  const pendingWorkspaceExpandRef = useRef(false);

  // Two-frame pre-paint lockstep: when a docked side workspace opens on desktop,
  // let Chromium paint the expanded layout before requesting wider Electron bounds.
  useEffect(() => {
    const prev = prevWorkspaceDockedWidthRef.current;
    prevWorkspaceDockedWidthRef.current = workspaceDockedWidth;
    if (workspaceDockedWidth <= 0) {
      pendingWorkspaceExpandRef.current = false;
      return undefined;
    }
    if (prev === 0) {
      pendingWorkspaceExpandRef.current = true;
    }
    if (!pendingWorkspaceExpandRef.current) return undefined;
    const targetMinWidth = Math.min(1480, Math.round(820 + workspaceDockedWidth));
    return ensureDesktopWindowBoundsLockstep(
      { minWidth: targetMinWidth },
      () => { pendingWorkspaceExpandRef.current = false; },
    );
  }, [workspaceDockedWidth]);
  const parentConversationId = useChatRouteConversationId(pathname);
  const { profile: personalProfile } = useAssistantProfile(pathname === '/assistant');
  const isAutomationsPath = pathname === '/tasks/automations' || pathname === '/automations';
  const isTasksSubView = isAutomationsPath || pathname === '/tasks/calendar';
  const taskModalId = pathname.startsWith('/tasks/') && !isTasksSubView
    ? null
    : new URLSearchParams(search).get(TASK_DETAIL_MODAL_PARAM);
  const rawTaskDetailId = matchPath('/tasks/:taskId', pathname)?.params.taskId;
  const taskDetailId = rawTaskDetailId && rawTaskDetailId !== 'automations' && rawTaskDetailId !== 'calendar' ? rawTaskDetailId : undefined;
  const { data: workspaceTask } = useTaskDetailQuery(token ? (taskModalId ?? taskDetailId ?? '') : '', {
    keepPreviousData: false,
    revalidateOnMount: false,
  });
  const taskConversationId = workspaceTask?.conversation.activeConversationId;
  const taskPreview = (state as { taskPreview?: { id: string; title: string } } | null)?.taskPreview;
  const pageWorkspaceScope = taskDetailId ? taskConversationId ?? 'new'
    : pathname === '/assistant' ? personalProfile?.conversationId ?? 'new'
      : parentConversationId ?? (pathname.startsWith('/chat') ? 'new' : workspaceOverride ?? 'new');
  const workspaceScope = taskModalId ? taskConversationId ?? 'new' : pageWorkspaceScope;
  const assistantDetailsOverlay = useRightWorkspaceStore(s => {
    if (pathname !== '/assistant' || taskModalId) return false;
    const pane = s.panes[workspaceScope];
    const active = pane?.tabs.find(tab => tab.id === pane.activeId);
    return Boolean(pane?.open && pane.assistantDetailsOpen && (active?.kind === 'file' || active?.kind === 'browser' || active?.kind === 'browser-preview'));
  });
  const productPreviewRoute = isChatPreviewPath(pathname)
    ? new URLSearchParams(search).get(PRODUCT_PREVIEW_PARAM) : null;
  const productPreviewTarget = productPreviewRoute && !taskModalId ? resolveProductPreviewTarget(productPreviewRoute) : null;
  const productPreviewBackgroundPath = closeProductPreviewHref(pathname, search);
  const noteModalId = !taskModalId && !productPreviewTarget && isChatPreviewPath(pathname)
    ? new URLSearchParams(search).get(NOTE_PREVIEW_MODAL_PARAM)
    : null;
  const noteModalBackgroundPath = closeNotePreviewModalHref(pathname, search);
  const taskModalBackgroundPath = closeTaskDetailModalHref(pathname, search);

  useEffect(() => {
    return installActiveRegionTracker();
  }, []);

  const closeTaskDetailModal = useCallback(() => {
    navigate(taskModalBackgroundPath, { replace: true });
  }, [navigate, taskModalBackgroundPath]);

  useEffect(() => {
    if (!taskModalId && !noteModalId && !productPreviewTarget) return;
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      const detail = (event as CustomEvent<CloseActiveRequestDetail>).detail;
      if (taskModalId) {
        const panelEl = document.getElementById('app-workspace-panel');
        if (
          panelEl
          && panelEl.getAttribute('aria-hidden') !== 'true'
          && isRightWorkspaceInteractionActive({
            panelEl,
            embeddedBrowserFocused: detail?.embeddedBrowserFocused,
          })
        ) {
          return;
        }
        event.preventDefault();
        closeTaskDetailModal();
        return;
      }
      if (noteModalId) {
        event.preventDefault();
        navigate(noteModalBackgroundPath, { replace: true });
        return;
      }
      if (productPreviewTarget) {
        event.preventDefault();
        navigate(productPreviewBackgroundPath, { replace: true });
      }
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, [
    closeTaskDetailModal,
    navigate,
    noteModalBackgroundPath,
    noteModalId,
    productPreviewBackgroundPath,
    productPreviewTarget,
    taskModalId,
  ]);

  if (!token) {
    return (
      <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface-base">
        <a
          href="#app-main-content"
          className="sr-only z-[80] rounded-lg bg-surface-panel px-3 py-2 text-sm text-fg shadow-elevated focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {language === 'zh' ? '跳到主要内容' : 'Skip to main content'}
        </a>
        <WindowsTitlebar />
        <ElectronMenuListener />
        <ExternalIntakeHost />
        <div className="min-h-0 flex-1">
          <GatewayConnectLanding />
        </div>
      </div>
    );
  }

  // Key for the content area — changes only when moving across top-level domains so
  // sub-routes and sibling hub tabs (Work: tasks/projects/automations/calendar,
  // Library: notes/space) don't re-trigger the enter animation or unmount the shell outlet.
  const routeKey = pathname.split('/')[1] || 'root';
  const pageTransitionKey = resolvePageTransitionKey(routeKey);
  const usesWorkbenchCanvas = routeKey === 'capabilities' || routeKey === 'notes' || WORKBENCH_CANVAS_PATHS.has(pathname.replace(/\/+$/, '') || '/');
  /** Routes that scroll inside the page (not on this shell wrapper). */
  const routeUsesInternalScroll = routeKey === 'chat' || routeKey === 'notes' || routeKey === 'space' || routeKey === 'assistant' || routeKey === 'automations' || routeKey === 'calendar' || routeKey === 'tasks' || routeKey === 'user-model' || routeKey === 'debug' || pathname.startsWith('/projects/');
  const reservePageScrollGutters = !isSettingsRoute && (!routeUsesInternalScroll || usesWorkbenchCanvas);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface-base">
      <EndpointToolBridge />
      <a
        href="#app-main-content"
        className="sr-only z-[80] rounded-lg bg-surface-panel px-3 py-2 text-sm text-fg shadow-elevated focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {language === 'zh' ? '跳到主要内容' : 'Skip to main content'}
      </a>
      <GatewayRealtimeBridge />
      <ProductNotificationCoordinator />
      <ElectronMenuListener />
      <ExternalIntakeHost />
      <GlobalScreenshotHost />
      <NavigateToChatListener />
      <ExtensionNavigateListener />
      <GlobalCommandPaletteHost />
      <GlobalQuickCaptureHost />
      <GlobalNoteRecorderHost />
      <Suspense fallback={null}>
        <CapabilitySettingsSheet />
        <SupportReportHost />
      </Suspense>
      <GlobalVoiceInputShortcutHost />
      <SideChatSelectionLauncher conversationId={parentConversationId} />
      <TokenDialog />
      {!pathname.startsWith('/mcp-setup/') && !pathname.startsWith('/configuration/') ? <OnboardingDialog /> : null}
      <DesktopHabitToast />
      <ActionFeedbackToast />
      <NavDragHost />
      <UiSurfaceHostEffectsLayer />
      {productPreviewTarget ? (
        <Suspense fallback={null}>
          <ProductPreviewModal target={productPreviewTarget} backgroundPath={productPreviewBackgroundPath} onClose={() => navigate(productPreviewBackgroundPath, { replace: true })} />
        </Suspense>
      ) : null}
      {noteModalId ? (
        <Suspense fallback={null}>
          <NotePreviewModal noteId={noteModalId} backgroundPath={noteModalBackgroundPath} onClose={() => navigate(noteModalBackgroundPath, { replace: true })} />
        </Suspense>
      ) : null}
      {taskModalId ? (
        <WorkspaceOwnerContext.Provider value={taskConversationId ?? null}>
          <Suspense fallback={null}>
            <TaskDetailModal taskId={taskModalId} initialTitle={taskPreview?.id === taskModalId ? taskPreview.title : undefined}
              backgroundPath={taskModalBackgroundPath} workspacePanelWidth={taskConversationId ? workspaceDockedWidth : 0} onClose={closeTaskDetailModal} />
          </Suspense>
        </WorkspaceOwnerContext.Provider>
      ) : null}
      <WorkspaceOwnerContext.Provider value={pageWorkspaceScope}>
      <div className="app-chrome-shell flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WindowsTitlebar />
        <TopBannerStack>
          <WebUpdateBanner />
          <CloudWakingBanner />
          <CloudPasskeyNudgeBanner />
          <ElectronGatewayExitBanner />
          <UpdateReminderBar reminder={updateReminder} />
          <GatewayRestartBanner />
          <ExternalRuntimeHotDetectBanner />
        </TopBannerStack>
        <div className="flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
          {!isCompactPopout ? <SidebarColumn /> : null}

          {/* Main + workspace: workspace is a right rail sibling (not a dialog), like app-sidebar */}
          <div className="app-main-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-panel text-fg">
            <div className={cn('relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden', routeKey === 'space' && '@container/space')}>
              <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', usesWorkbenchCanvas && 'bg-surface-base', routeKey === 'assistant' && '@container/assistant-chat',
                routeKey === 'space' && '@container/space-list [&:has(+[data-space-preview-host]>[data-space-preview-expanded])]:invisible @max-[58rem]/space:[&:has(+[data-space-preview-host]>*)]:invisible')} inert={assistantDetailsOverlay} data-app-chat-shell={routeKey === 'chat' || routeKey === 'assistant' ? '' : undefined}>
                {!isSettingsRoute && !isCompactPopout ? <PrimaryAppHeader /> : null}
                <main id="app-main-content" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <Suspense fallback={<SecondaryRouteFallback />}>
                    <MobileRouteTransition
                      pathname={pathname}
                      transitionKey={pageTransitionKey}
                      className={cn(
                        'flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden',
                        routeKey !== 'settings' && routeKey !== 'chat' && 'page-enter',
                        reservePageScrollGutters && '[scrollbar-gutter:stable_both-edges]',
                        routeKey === 'settings'
                          ? 'overflow-hidden'
                          : routeUsesInternalScroll
                            ? 'overflow-hidden'
                            : 'overflow-y-auto overscroll-contain',
                      )}
                    >
                      <Outlet context={routeKey === 'space' ? spacePreviewHost : undefined} />
                    </MobileRouteTransition>
                  </Suspense>
                </main>
                <GlobalReadAloudPlayer />
                {!isSettingsRoute && !isCompactPopout && !pathname.startsWith('/chat') ? <MobilePrimaryNav /> : null}
              </div>
              {routeKey === 'space' ? <div ref={setSpacePreviewHost} data-space-preview-host className="contents" /> : null}
              <RightWorkspace scope={workspaceScope}
                onDockedWidthChange={setWorkspaceDockedWidth}
                enabled={taskModalId || taskDetailId ? Boolean(taskConversationId)
                  : !isSettingsRoute && (pathname.startsWith('/chat') || pathname === '/assistant' || (isAutomationsPath && Boolean(workspaceOverride)))}
                elevated={Boolean(taskModalId)} />
            </div>
          </div>
        </div>
      </div>
      </WorkspaceOwnerContext.Provider>
    </div>
  );
}
