import { lazy, Suspense, use, useEffect, useState } from 'react';
import { createHashRouter, Link, Navigate, RouterProvider, useLocation, useParams } from 'react-router-dom';

import { AppShell } from '@/components/shell/app-shell';
import { RouteErrorFallback } from '@/components/errors/app-error-boundary';
import { SettingsPageLayout } from '@/components/shell/settings-page-layout';
import { SettingsSheet } from '@/components/shell/settings-sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { pendingChatHistory } from '@/features/chat/session/session-prefetch';
import { ChatRouteLayout } from '@/features/chat/chat-route-layout';
import { CHAT_SESSION_ROUTE_PATH } from '@/features/chat/chat-session-route';
import { DesktopPetEventBridge } from '@/features/desktop-pet/desktop-pet-event-bridge';
import { ExtensionProvider } from '@/features/extensions/extension-provider';
import { TASK_DETAIL_MODAL_PARAM, WORK_TASK_REVIEW_PARAM } from '@/features/tasks/task-detail-route';
import {
  loadAgentBrowserSettingsPage,
  loadAutomationsPage,
  loadCalendarPage,
  loadHomePage,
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
  loadSessionsPage,
  loadUsagePage,
  loadUserModelPage,
  loadLocalAppsPage,
  loadLocalAppWorkbenchPage,
  loadProductOpenPage,
  loadCapabilitiesSettingsPanel,
  loadDeepUnderstandingOnboarding,
} from '@/lib/route-preload';
import { WORK_PATH } from '@/navigation/product-navigation';
import { SwrProvider } from '@/providers/swr-provider';
import { syncFontScaleAfterHydration, useFontScaleStore } from '@/stores/font-scale-store';
import { syncElectronLocaleAfterHydration, useLocaleStore } from '@/stores/locale-store';
import { subscribeSystemTheme, syncThemeAfterHydration, useThemeStore } from '@/stores/theme-store';

const SessionsPage = lazy(() => loadSessionsPage().then((m) => ({ default: m.SessionsPage })));
const TracingSettingsPage = lazy(() => import('@/features/tracing/tracing-settings-page').then(m => ({ default: m.TracingSettingsPage })));
const WorkbenchPage = lazy(() => import('@/features/workbench/workbench-page').then(m => ({ default: m.WorkbenchPage })));
const UsageSettingsPage = lazy(() => loadUsagePage().then((m) => ({ default: m.UsageSettingsPage })));
const AutomationsPage = lazy(() => loadAutomationsPage().then((m) => ({ default: m.AutomationsPage })));
const CalendarPage = lazy(() => loadCalendarPage().then((m) => ({ default: m.CalendarPage })));
const SetupInteractionPage = lazy(() => import('@/features/settings/setup-interaction-page').then(m => ({ default: m.SetupInteractionPage })));
const McpConversationSetupPage = lazy(() => import('@/features/connectors/mcp/mcp-conversation-setup-page').then(m => ({ default: m.McpConversationSetupPage })));
const HomePage = lazy(() => loadHomePage().then((m) => ({ default: m.HomePage })));
const TasksPage = lazy(() => import('@/pages/tasks-page').then((m) => ({ default: m.TasksPage })));
const TaskDetailPage = lazy(() => loadTaskDetailPage().then((m) => ({ default: m.TaskDetailPage })));
const ProjectsPage = lazy(() => loadProjectsPage().then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => loadProjectDetailPage().then((m) => ({ default: m.ProjectDetailPage })));
const SpacePage = lazy(() => loadSpacePage().then((m) => ({ default: m.SpacePage })));
const NotesPage = lazy(() => loadNotesPage().then((m) => ({ default: m.NotesPage })));
const ImportsPage = lazy(() => import('@/features/imports/imports-page').then(m => ({ default: m.ImportsPage })));
const CapabilitiesPage = lazy(() => import('@/features/capabilities/capabilities-page').then((m) => ({ default: m.CapabilitiesPage })));
const UserModelPage = lazy(() => loadUserModelPage().then((m) => ({ default: m.UserModelPage })));
const ConnectorServicePage = lazy(() => import('./features/connectors/connector-service-page').then(m => ({ default: m.ConnectorServicePage })));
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
const SpaceSharePage = lazy(() => import('@/pages/space-share-page').then((m) => ({ default: m.SpaceSharePage })));
const DesktopPetPage = lazy(() => import('@/pages/desktop-pet').then((m) => ({ default: m.DesktopPetPage })));
const LocalAppsPage = lazy(() => loadLocalAppsPage().then((m) => ({ default: m.LocalAppsPage })));
const LocalAppWorkbenchPage = lazy(() => loadLocalAppWorkbenchPage().then((m) => ({ default: m.LocalAppWorkbenchPage })));
const ProductOpenPage = lazy(() => loadProductOpenPage().then((m) => ({ default: m.ProductOpenPage })));
const DeepUnderstandingOnboarding = lazy(() => loadDeepUnderstandingOnboarding().then((m) => ({ default: m.DeepUnderstandingOnboarding })));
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

function SecondaryRouteFallback({ className = '' }: { className?: string }) {
  return (
    <div className={`flex min-h-0 flex-1 flex-col ${className}`} aria-busy>
      <div className="flex w-full flex-col gap-5 px-3 py-6 sm:px-5 xl:px-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton className="h-9 w-24 shrink-0 rounded-lg" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-lg" />
          ))}
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-36 rounded-lg" />
          ))}
        </div>
      </div>
    </div>
  );
}



function SettingsRouteFallback() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy>
      <div className="w-full flex-1 px-3 py-8 sm:px-5 xl:px-6">
        <Skeleton className="h-8 w-48 max-w-full" />
        <Skeleton className="mt-6 h-36 rounded-xl" />
        <Skeleton className="mt-4 h-24 rounded-xl" />
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-20 rounded-xl" />
        </div>
      </div>
    </div>
  );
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
  const pathname = params.has(TASK_DETAIL_MODAL_PARAM) || params.has(WORK_TASK_REVIEW_PARAM)
    ? WORK_PATH
    : '/assistant';
  return <Navigate to={{ pathname, search, hash }} state={state} replace />;
}

function NotFoundRoute() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-fg">
      <h1 className="text-xl font-semibold">{zh ? '页面不存在' : 'Page not found'}</h1>
      <Link to={WORK_PATH} className="text-accent-fg hover:underline">{zh ? '返回工作台' : 'Back to work'}</Link>
    </div>
  );
}

const router = createHashRouter([
  {
    path: '/desktop-pet',
    errorElement: <RouteErrorFallback />,
    element: (
      <Suspense fallback={null}>
        <DesktopPetPage />
      </Suspense>
    ),
  },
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
    // Public Living Space guest view / scoped contribute — bypasses AppShell's
    // gateway-token gate and talks only to /api/public/space-shares/:token.
    path: '/space-share/:token',
    errorElement: <RouteErrorFallback />,
    element: (
      <Suspense fallback={<SecondaryRouteFallback className="bg-surface-base" />}>
        <SpaceSharePage />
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
      { path: 'configuration/:scene/:setupId', element: <Suspense fallback={<SecondaryRouteFallback />}><SetupInteractionPage /></Suspense> },
      { path: 'mcp-setup/:setupId', element: <Suspense fallback={<SecondaryRouteFallback />}><McpConversationSetupPage /></Suspense> },
      {
        path: 'assistant',
        element: <Suspense fallback={<SecondaryRouteFallback />}><AssistantPage /></Suspense>,
      },
      {
        path: WORK_PATH,
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <HomePage />
          </Suspense>
        ),
      },
      {
        path: 'open',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <ProductOpenPage />
          </Suspense>
        ),
      },
      {
        path: 'onboarding/workspace',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <DeepUnderstandingOnboarding />
          </Suspense>
        ),
      },
      {
        path: 'chat',
        element: <ChatRouteLayout />,
        children: [
          { path: 'task/:taskId', element: <Suspense fallback={<SecondaryRouteFallback />}><TaskChatPage /></Suspense> },
          { path: CHAT_SESSION_ROUTE_PATH, element: <Suspense fallback={<SecondaryRouteFallback />}><ChatPage /></Suspense> },
        ],
      },
      {
        path: 'debug',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <WorkbenchPage />
          </Suspense>
        ),
      },
      {
        path: 'automations',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <AutomationsPage />
          </Suspense>
        ),
      },
      {
        path: 'calendar',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <CalendarPage />
          </Suspense>
        ),
      },
      {
        path: 'user-model',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <UserModelPage />
          </Suspense>
        ),
      },
      {
        path: 'tasks',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <TasksPage />
          </Suspense>
        ),
      },
      {
        path: 'tasks/:taskId',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <TaskDetailPage />
          </Suspense>
        ),
      },
      {
        path: 'projects',
        children: [
          {
            index: true,
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ProjectsPage />
              </Suspense>
            ),
          },
          {
            path: ':projectId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ProjectDetailPage />
              </Suspense>
            ),
          },
          {
            path: ':projectId/:tabId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ProjectDetailPage />
              </Suspense>
            ),
          },
          {
            path: ':projectId/notes/:noteId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ProjectDetailPage />
              </Suspense>
            ),
          },
        ],
      },
      {
        path: 'space',
        element: <Suspense fallback={<SecondaryRouteFallback />}><SpacePage /></Suspense>,
      },
      {
        path: 'notes',
        children: [
          {
            index: true,
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <NotesPage />
              </Suspense>
            ),
          },
          {
            path: ':noteId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <NotesPage />
              </Suspense>
            ),
          },
        ],
      },
      {
        path: 'capabilities/:section?/:detailId?',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <CapabilitiesPage />
          </Suspense>
        ),
      },
      {
        path: 'settings/connector-service',
        element: <Suspense fallback={<SecondaryRouteFallback />}><ConnectorServicePage /></Suspense>,
      },
      {
        path: 'apps',
        children: [
          {
            index: true,
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <LocalAppsPage />
              </Suspense>
            ),
          },
          {
            path: 'run/:extensionId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ExtensionPage />
              </Suspense>
            ),
          },
          {
            path: 'run/:extensionId/:pageId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <ExtensionPage />
              </Suspense>
            ),
          },
          {
            path: ':appId',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <LocalAppWorkbenchPage />
              </Suspense>
            ),
          },
        ],
      },
      {
        path: 'spaces',
        children: [
          { index: true, element: <LegacyAppsRedirect /> },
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
      {
        path: 'extensions/:extensionId',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <ExtensionPage />
          </Suspense>
        ),
      },
      {
        path: 'extensions/:extensionId/:pageId',
        element: (
          <Suspense fallback={<SecondaryRouteFallback />}>
            <ExtensionPage />
          </Suspense>
        ),
      },
      {
        path: 'settings',
        element: (
          <SettingsSheet>
            <SettingsPageLayout />
          </SettingsSheet>
        ),
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          { path: 'imports', element: <Suspense fallback={<SettingsRouteFallback />}><ImportsPage /></Suspense> },
          {
            path: 'sessions',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <SessionsPage />
              </Suspense>
            ),
          },
          {
            path: 'tracing',
            element: <Suspense fallback={<SettingsRouteFallback />}><TracingSettingsPage /></Suspense>,
          },
          {
            path: 'usage',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <UsageSettingsPage />
              </Suspense>
            ),
          },
          {
            path: 'logs',
            element: (
              <Suspense fallback={<SecondaryRouteFallback />}>
                <LogsPage />
              </Suspense>
            ),
          },
          {
            path: 'agent-browser',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <AgentBrowserSettingsPage />
              </Suspense>
            ),
          },
          {
            path: 'capabilities/:capability',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <CapabilitiesSettingsPanel />
              </Suspense>
            ),
          },
          {
            path: 'ext/:extensionId',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <ExtensionSettingsPage />
              </Suspense>
            ),
          },
          {
            path: 'ext/:extensionId/:panelId',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <ExtensionSettingsPage />
              </Suspense>
            ),
          },
          {
            path: ':section',
            element: (
              <Suspense fallback={<SettingsRouteFallback />}>
                <SettingsPage />
              </Suspense>
            ),
          },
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
    <SwrProvider>
      <ExtensionProvider>
        <div className="flex min-h-0 flex-1 flex-col">
          <ThemeEffects />
          <div className="flex min-h-0 flex-1 flex-col *:min-h-0 *:flex-1">
            <DesktopPetEventBridge />
            <RouterProvider router={router} />
          </div>
        </div>
      </ExtensionProvider>
    </SwrProvider>
  );
}
