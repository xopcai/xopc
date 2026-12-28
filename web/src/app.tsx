import { MotionConfig } from 'motion/react';
import { lazy, Suspense, use, useEffect, useState } from 'react';
import { createHashRouter, Link, Navigate, RouterProvider, useLocation, useParams } from 'react-router-dom';

import { AppShell } from '@/components/shell/app-shell';
import { RouteErrorFallback } from '@/components/errors/app-error-boundary';
import { SecondaryRouteFallback } from '@/components/shell/route-fallbacks';
import { SettingsPageLayout } from '@/components/shell/settings-page-layout';
import { SettingsSheet } from '@/components/shell/settings-sheet';
import { pendingChatHistory } from '@/features/chat/session/session-prefetch';
import { ChatRouteLayout } from '@/features/chat/chat-route-layout';
import { CHAT_SESSION_ROUTE_PATH } from '@/features/chat/chat-session-route';
import { ExtensionProvider } from '@/features/extensions/extension-provider';
import { TASK_DETAIL_MODAL_PARAM } from '@/features/tasks/task-detail-route';
import {
  loadAgentBrowserSettingsPage,
  loadAutomationsPage,
  loadCalendarPage,
  loadTasksPage,
  loadTaskDetailPage,
  loadProjectDetailPage,
  loadProjectsPage,
  loadExtensionPage,
  loadExtensionSettingsPage,
  loadLogsPage,
  loadNotesPage,
  loadSettingsPage,
  loadSharePreviewPage,
  loadSpacePage,
  loadUsagePage,
  loadUserModelPage,
  loadLocalAppsPage,
  loadLocalAppWorkbenchPage,
  loadProductOpenPage,
  loadCapabilitiesSettingsPanel,
} from '@/lib/route-preload';
import { isAppPathBlockedByCloudMode } from '@/navigation/settings-nav-visibility';
import { SwrProvider } from '@/providers/swr-provider';
import { syncFontScaleAfterHydration, useFontScaleStore } from '@/stores/font-scale-store';
import { syncElectronLocaleAfterHydration, useLocaleStore } from '@/stores/locale-store';
import { subscribeSystemTheme, syncThemeAfterHydration, useThemeStore } from '@/stores/theme-store';

const TracingSettingsPage = lazy(() => import('@/features/tracing/tracing-settings-page').then(m => ({ default: m.TracingSettingsPage })));
const WorkbenchPage = lazy(() => import('@/features/debug-workbench/workbench-page').then(m => ({ default: m.WorkbenchPage })));
const UsageSettingsPage = lazy(() => loadUsagePage().then((m) => ({ default: m.UsageSettingsPage })));
const AutomationsPage = lazy(() => loadAutomationsPage().then((m) => ({ default: m.AutomationsPage })));
const CalendarPage = lazy(() => loadCalendarPage().then((m) => ({ default: m.CalendarPage })));
const SetupInteractionPage = lazy(() => import('@/features/settings/setup-interaction-page').then(m => ({ default: m.SetupInteractionPage })));
const McpConversationSetupPage = lazy(() => import('@/features/connectors/mcp/mcp-conversation-setup-page').then(m => ({ default: m.McpConversationSetupPage })));
const TasksPage = lazy(() => loadTasksPage().then((m) => ({ default: m.TasksPage })));
const TaskDetailPage = lazy(() => loadTaskDetailPage().then((m) => ({ default: m.TaskDetailPage })));
const ProjectsPage = lazy(() => loadProjectsPage().then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => loadProjectDetailPage().then((m) => ({ default: m.ProjectDetailPage })));
const SpacePage = lazy(() => loadSpacePage().then((m) => ({ default: m.SpacePage })));
const NotesPage = lazy(() => loadNotesPage().then((m) => ({ default: m.NotesPage })));
const ImportsPage = lazy(() => import('@/features/imports/imports-page').then(m => ({ default: m.ImportsPage })));
const CapabilitiesPage = lazy(() => import('@/features/capabilities/capabilities-page').then((m) => ({ default: m.CapabilitiesPage })));
const UserModelPage = lazy(() => loadUserModelPage().then((m) => ({ default: m.MemoryCenterPage })));
const LogsPage = lazy(() => loadLogsPage().then((m) => ({ default: m.LogsPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((m) => ({ default: m.SettingsPage })));
const CapabilitiesSettingsPanel = lazy(() =>
  loadCapabilitiesSettingsPanel().then((m) => ({ default: m.CapabilitiesSettingsPanel })),
);
const AgentBrowserSettingsPage = lazy(() =>
  loadAgentBrowserSettingsPage().then((m) => ({ default: m.AgentBrowserSettingsPage })),
);
const ExtensionPage = lazy(() => loadExtensionPage().then((m) => ({ default: m.ExtensionPage })));
const ExtensionSettingsPage = lazy(() =>
  loadExtensionSettingsPage().then((m) => ({ default: m.ExtensionSettingsPage })),
);
const SharePreviewPage = lazy(() => loadSharePreviewPage().then((m) => ({ default: m.SharePreviewPage })));
const LocalAppsPage = lazy(() => loadLocalAppsPage().then((m) => ({ default: m.LocalAppsPage })));
const LocalAppWorkbenchPage = lazy(() => loadLocalAppWorkbenchPage().then((m) => ({ default: m.LocalAppWorkbenchPage })));
const SpaceRemixImportPage = lazy(() => import('@/pages/space-remix-import-page').then((m) => ({ default: m.SpaceRemixImportPage })));
const ProductOpenPage = lazy(() => loadProductOpenPage().then((m) => ({ default: m.ProductOpenPage })));
const LazyChatPage = lazy(() => import('@/features/chat/chat-page').then((m) => ({ default: m.ChatPage })));
let initialChatPage: typeof import('@/features/chat/chat-page').ChatPage | undefined;

/** Prepare direct chat links before shell effects start unrelated Gateway requests. */
export async function prepareInitialChatPage() {
  const route = await import('@/features/chat/chat-page');
  initialChatPage = route.ChatPage;
}

function ChatPage() {
  const [Page] = useState(() => initialChatPage ?? LazyChatPage);
  return <Page />;
}

// Suspend before reconciling the sidebar, header and workspace for a route
// whose pointer-down history request is still in flight (bounded to 48 ms).
function RoutedShell() {
  const { conversationId } = useParams();
  const pending = conversationId && pendingChatHistory(conversationId);
  if (pending) use(pending);
  return <AppShell />;
}
const TaskChatPage = lazy(() => import('@/features/chat/task/task-chat-page').then((m) => ({ default: m.TaskChatPage })));
const AssistantPage = lazy(() => import('@/features/assistant/assistant-page').then(m => ({ default: m.AssistantPage })));

function LegacyTasksSubrouteRedirect({ target }: { target: '/tasks/automations' | '/tasks/calendar' }) {
  const { search, hash, state } = useLocation();
  return <Navigate to={{ pathname: target, search, hash }} state={state} replace />;
}

function LegacyAppsRedirect() {
  const { appId } = useParams<{ appId?: string }>();
  const location = useLocation();
  const base = appId ? `/apps/${encodeURIComponent(appId)}` : '/apps';
  return <Navigate to={`${base}${location.search}`} state={location.state} replace />;
}

function HomeRedirect() {
  const { search, hash, state } = useLocation();
  const params = new URLSearchParams(search);
  const pathname = params.has(TASK_DETAIL_MODAL_PARAM) ? '/tasks' : '/assistant';
  return <Navigate to={{ pathname, search, hash }} state={state} replace />;
}

function CloudBlockedRoute({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  if (isAppPathBlockedByCloudMode(pathname)) {
    return <Navigate to="/assistant" replace />;
  }
  return <>{children}</>;
}

function NotFoundRoute() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-fg">
      <h1 className="text-xl font-semibold">{zh ? '页面不存在' : 'Page not found'}</h1>
      <Link to="/assistant" className="text-accent-fg hover:underline">{zh ? '返回首页' : 'Back to home'}</Link>
    </div>
  );
}

const router = createHashRouter([
  {
    // Public share preview — bypasses `AppShell`'s gateway-token gate so any
    // recipient of a share link can render it. Talks only to /s/:token/* APIs.
    path: '/share/:token',
    errorElement: <RouteErrorFallback />,
    element: (
      <Suspense fallback={<SecondaryRouteFallback className="bg-surface-panel" />}>
        <SharePreviewPage />
      </Suspense>
    ),
  },
  {
    path: '/',
    element: <HomeRedirect />,
    errorElement: <RouteErrorFallback />,
  },
  {
    element: <RoutedShell />,
    errorElement: <RouteErrorFallback />,
    children: [
      { path: 'configuration/:scene/:setupId', element: <CloudBlockedRoute><SetupInteractionPage /></CloudBlockedRoute> },
      { path: 'mcp-setup/:setupId', element: <McpConversationSetupPage /> },
      { path: 'assistant', element: <AssistantPage /> },
      { path: 'open', element: <ProductOpenPage /> },
      {
        path: 'chat',
        element: <ChatRouteLayout />,
        children: [
          { path: 'task/:taskId', element: <TaskChatPage /> },
          { path: CHAT_SESSION_ROUTE_PATH, element: <ChatPage /> },
        ],
      },
      { path: 'debug', element: <CloudBlockedRoute><WorkbenchPage /></CloudBlockedRoute> },
      {
        path: 'automations',
        element: <LegacyTasksSubrouteRedirect target="/tasks/automations" />,
      },
      {
        path: 'calendar',
        element: <LegacyTasksSubrouteRedirect target="/tasks/calendar" />,
      },
      { path: 'user-model', element: <UserModelPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'tasks/automations', element: <AutomationsPage /> },
      { path: 'tasks/calendar', element: <CalendarPage /> },
      { path: 'tasks/:taskId', element: <TaskDetailPage /> },
      { path: 'projects', element: <ProjectsPage /> },
      {
        // Keep a single route instance across project tabs and notes so switching tabs or
        // opening a note never unmounts ProjectDetailPage or drops pending actions.
        path: 'projects/:projectId/*',
        element: <ProjectDetailPage />,
      },
      { path: 'space', element: <SpacePage /> },
      {
        path: 'notes',
        children: [
          { index: true, element: <NotesPage /> },
          { path: ':noteId', element: <NotesPage /> },
        ],
      },
      { path: 'capabilities/:section?/:detailId?', element: <CapabilitiesPage /> },
      {
        path: 'apps',
        children: [
          { index: true, element: <LocalAppsPage /> },
          { path: 'run/:extensionId', element: <ExtensionPage /> },
          { path: 'run/:extensionId/:pageId', element: <ExtensionPage /> },
          { path: ':appId', element: <LocalAppWorkbenchPage /> },
        ],
      },
      {
        path: 'spaces',
        children: [
          { index: true, element: <LegacyAppsRedirect /> },
          { path: 'import', element: <SpaceRemixImportPage /> },
          { path: ':appId', element: <LegacyAppsRedirect /> },
        ],
      },
      {
        path: 'local-apps',
        children: [
          { index: true, element: <LegacyAppsRedirect /> },
          { path: ':appId', element: <LegacyAppsRedirect /> },
        ],
      },
      { path: 'extensions/:extensionId', element: <ExtensionPage /> },
      { path: 'extensions/:extensionId/:pageId', element: <ExtensionPage /> },
      {
        path: 'settings',
        element: (
          <SettingsSheet>
            <SettingsPageLayout />
          </SettingsSheet>
        ),
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          { path: 'imports', element: <ImportsPage /> },
          { path: 'tracing', element: <TracingSettingsPage /> },
          { path: 'usage', element: <UsageSettingsPage /> },
          { path: 'logs', element: <LogsPage /> },
          { path: 'agent-browser', element: <AgentBrowserSettingsPage /> },
          { path: 'capabilities/:capability', element: <CapabilitiesSettingsPanel /> },
          { path: 'ext/:extensionId', element: <ExtensionSettingsPage /> },
          { path: 'ext/:extensionId/:panelId', element: <ExtensionSettingsPage /> },
          { path: ':section', element: <SettingsPage /> },
        ],
      },
      { path: '*', element: <NotFoundRoute /> },
    ],
  },
]);

function ThemeEffects() {
  useEffect(() => {
    const offTheme = useThemeStore.persist.onFinishHydration(() => {
      syncThemeAfterHydration();
    });
    const offFont = useFontScaleStore.persist.onFinishHydration(() => {
      syncFontScaleAfterHydration();
    });
    const offLocale = syncElectronLocaleAfterHydration();
    const offSystem = subscribeSystemTheme();
    return () => {
      offTheme?.();
      offFont?.();
      offLocale();
      offSystem();
    };
  }, []);

  return null;
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <SwrProvider>
        <ExtensionProvider>
          <div className="flex min-h-0 flex-1 flex-col">
            <ThemeEffects />
            <div className="flex min-h-0 flex-1 flex-col *:min-h-0 *:flex-1">
              <RouterProvider router={router} />
            </div>
          </div>
        </ExtensionProvider>
      </SwrProvider>
    </MotionConfig>
  );
}
