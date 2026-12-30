// @vitest-environment jsdom

import { act, lazy, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppShell } from '@/components/shell/app-shell';
import { LibrarySectionSwitcher } from '@/features/space/library-section-switcher';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

vi.mock('@/components/shell/primary-app-header', () => ({
  PrimaryAppHeader: () => {
    const main = usePageHeaderStore((state) => state.main);
    const end = usePageHeaderStore((state) => state.end);
    return <header data-testid="primary-header">{main}{end}</header>;
  },
}));
vi.mock('@/features/voice/realtime/voice-call-provider', () => ({ VoiceCallProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/voice/read-aloud-dock', () => ({ ReadAloudDockProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/updater/use-update-reminder', () => ({ useUpdateReminder: () => null }));
vi.mock('@/components/shell/mobile-primary-nav', () => ({ MobilePrimaryNav: () => null }));
vi.mock('@/components/shell/sidebar-column', () => ({ SidebarColumn: () => null }));
vi.mock('@/components/shell/token-dialog', () => ({ TokenDialog: () => null }));
vi.mock('@/components/shell/windows-titlebar', () => ({ WindowsTitlebar: () => null }));
vi.mock('@/components/shell/onboarding-dialog', () => ({ OnboardingDialog: () => null }));
vi.mock('@/features/electron/electron-gateway-exit-banner', () => ({ ElectronGatewayExitBanner: () => null }));
vi.mock('@/features/endpoint-tools/endpoint-tool-bridge', () => ({ EndpointToolBridge: () => null }));
vi.mock('@/features/electron/electron-menu-listener', () => ({ ElectronMenuListener: () => null }));
vi.mock('@/features/gateway/gateway-restart-banner', () => ({ GatewayRestartBanner: () => null }));
vi.mock('@/features/updater/update-reminder-bar', () => ({ UpdateReminderBar: () => null }));
vi.mock('@/features/agents/external-runtime-hot-detect-banner', () => ({ ExternalRuntimeHotDetectBanner: () => null }));
vi.mock('@/features/search/global-command-palette/global-command-palette-host', () => ({ GlobalCommandPaletteHost: () => null }));
vi.mock('@/features/chat/product-preview/product-preview-modal', () => ({ ProductPreviewModal: () => null }));
vi.mock('@/features/notes/note-preview-modal', () => ({ NotePreviewModal: () => null }));
vi.mock('@/features/notes/global-quick-capture', () => ({ GlobalQuickCaptureHost: () => null }));
vi.mock('@/features/notes/recordings/global-note-recorder-host', () => ({ GlobalNoteRecorderHost: () => null }));
vi.mock('@/features/gateway/gateway-realtime-bridge', () => ({ GatewayRealtimeBridge: () => null }));
vi.mock('@/features/notifications/product-notification-coordinator', () => ({ ProductNotificationCoordinator: () => null }));
vi.mock('@/features/support/support-report-host', () => ({ SupportReportHost: () => null }));
vi.mock('@/features/voice/global-read-aloud-player', () => ({ GlobalReadAloudPlayer: () => null }));
vi.mock('@/features/voice/global-voice-input-shortcut-host', () => ({ GlobalVoiceInputShortcutHost: () => null }));
vi.mock('@/features/media-playback/global-media-player', () => ({ GlobalMediaPlayer: () => null }));
vi.mock('@/features/chat/external-intake-host', () => ({ ExternalIntakeHost: () => null }));
vi.mock('@/features/screenshot/global-screenshot-host', () => ({ GlobalScreenshotHost: () => null }));
vi.mock('@/features/side-chat/side-chat-selection-launcher', () => ({ SideChatSelectionLauncher: () => null }));
vi.mock('@/features/chat/ui-surface/ui-surface-host-effects-layer', () => ({ UiSurfaceHostEffectsLayer: () => null }));
vi.mock('@/components/shell/action-feedback-toast', () => ({ ActionFeedbackToast: () => null }));
vi.mock('@/features/onboarding/desktop-habit-toast', () => ({ DesktopHabitToast: () => null }));
vi.mock('@/features/navigation/nav-drag-overlay', () => ({ NavDragHost: () => null }));
vi.mock('@/features/right-workspace/right-workspace', () => ({ RightWorkspace: () => null }));
vi.mock('@/features/assistant/use-assistant-profile', () => ({ useAssistantProfile: () => ({ profile: null }) }));
vi.mock('@/features/tasks/use-task-detail', () => ({ useTaskDetailQuery: () => ({ data: undefined }) }));

function createDeferredLazy(Component: ComponentType) {
  let resolve!: () => void;
  const gate = new Promise<void>((done) => {
    resolve = done;
  });
  const LazyComponent = lazy(async () => {
    await gate;
    return { default: Component };
  });
  return { LazyComponent, resolve };
}

function HeaderBackedPage({
  main,
  body,
}: {
  main: ReactNode;
  body: string;
}) {
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);

  useLayoutEffect(() => {
    setPageHeader({ startExtra: null, main, end: null });
    return () => clearPageHeader();
  }, [clearPageHeader, main, setPageHeader]);

  return <section>{body}</section>;
}

describe('AppShell hub route transition stability', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    window.matchMedia ??= () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    useGatewayStore.setState({ conversationId: 'gateway-token' });
    useLocaleStore.setState({ language: 'en' });
    usePageHeaderStore.getState().clearPageHeader();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    usePageHeaderStore.getState().clearPageHeader();
    vi.unstubAllGlobals();
  });

  it('keeps header switcher and current view intact while first-time Work hub chunks load', async () => {
    const projectsChunk = createDeferredLazy(() => (
      <HeaderBackedPage main={<TasksSectionSwitcher active="projects" />} body="Projects view" />
    ));
    const automationsChunk = createDeferredLazy(() => (
      <HeaderBackedPage main={<TasksSectionSwitcher active="automations" />} body="Automations view" />
    ));

    const router = createMemoryRouter(
      [
        {
          element: <AppShell />,
          children: [
            {
              path: 'tasks',
              element: <HeaderBackedPage main={<TasksSectionSwitcher active="tasks" />} body="Tasks view" />,
            },
            { path: 'projects', element: <projectsChunk.LazyComponent /> },
            { path: 'tasks/automations', element: <automationsChunk.LazyComponent /> },
          ],
        },
      ],
      { initialEntries: ['/tasks'] },
    );

    try {
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <RouterProvider router={router} />
          </SWRConfig>,
        );
      });

      const mainWrapper = container.querySelector('#app-main-content > div');
      expect(mainWrapper).not.toBeNull();
      expect(container.querySelector('[data-testid="primary-header"] h1')?.textContent).toBe('Tasks');
      expect(container.textContent).toContain('Tasks view');

      // Navigate to an uncached lazy sibling route — header and current content must stay mounted without fallback flash.
      await act(async () => {
        await router.navigate('/projects');
      });

      expect(container.querySelector('[data-testid="primary-header"] nav')).not.toBeNull();
      expect(container.querySelector('#app-main-content [aria-busy="true"]')).toBeNull();
      expect(container.textContent).toContain('Tasks view');

      await act(async () => {
        projectsChunk.resolve();
      });

      expect(container.querySelector('[data-testid="primary-header"] h1')?.textContent).toBe('Projects');
      expect(container.textContent).toContain('Projects view');
      // Same wrapper DOM node means no page-enter remount flash between Work hub tabs.
      expect(container.querySelector('#app-main-content > div')).toBe(mainWrapper);

      // Navigate to Automations — uses workbench canvas consistently and stays in the same Work wrapper.
      await act(async () => {
        await router.navigate('/tasks/automations');
      });
      expect(container.querySelector('#app-main-content [aria-busy="true"]')).toBeNull();

      await act(async () => {
        automationsChunk.resolve();
      });
      expect(container.querySelector('[data-testid="primary-header"] h1')?.textContent).toBe('Automations');
      expect(container.textContent).toContain('Automations view');
      expect(container.querySelector('#app-main-content > div')).toBe(mainWrapper);
      expect(container.querySelector('#app-main-content')?.parentElement?.className).toContain('bg-surface-base');
    } finally {
      projectsChunk.resolve();
      automationsChunk.resolve();
      router.dispose();
    }
  });

  it('keeps Library switcher and view stable while first-time Files chunk loads', async () => {
    const spaceChunk = createDeferredLazy(() => (
      <HeaderBackedPage main={<LibrarySectionSwitcher active="files" />} body="Files view" />
    ));

    const router = createMemoryRouter(
      [
        {
          element: <AppShell />,
          children: [
            {
              path: 'notes',
              element: <HeaderBackedPage main={<LibrarySectionSwitcher active="notes" />} body="Notes view" />,
            },
            { path: 'space', element: <spaceChunk.LazyComponent /> },
          ],
        },
      ],
      { initialEntries: ['/notes'] },
    );

    try {
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <RouterProvider router={router} />
          </SWRConfig>,
        );
      });

      const mainWrapper = container.querySelector('#app-main-content > div');
      expect(container.querySelector('[data-testid="primary-header"] h1')?.textContent).toBe('Notes');
      expect(container.textContent).toContain('Notes view');
      expect(container.querySelector('#app-main-content')?.parentElement?.className).toContain('bg-surface-base');

      await act(async () => {
        await router.navigate('/space');
      });

      expect(container.querySelector('[data-testid="primary-header"] nav')).not.toBeNull();
      expect(container.querySelector('#app-main-content [aria-busy="true"]')).toBeNull();
      expect(container.textContent).toContain('Notes view');

      await act(async () => {
        spaceChunk.resolve();
      });

      expect(container.querySelector('[data-testid="primary-header"] h1')?.textContent).toBe('Files');
      expect(container.textContent).toContain('Files view');
      expect(container.querySelector('#app-main-content > div')).toBe(mainWrapper);
    } finally {
      spaceChunk.resolve();
      router.dispose();
    }
  });

  it('still shows SecondaryRouteFallback on cold initial load of a lazy route', async () => {
    const initialChunk = createDeferredLazy(() => (
      <HeaderBackedPage main={<TasksSectionSwitcher active="projects" />} body="Cold Projects view" />
    ));

    const router = createMemoryRouter(
      [
        {
          element: <AppShell />,
          children: [{ path: 'projects', element: <initialChunk.LazyComponent /> }],
        },
      ],
      { initialEntries: ['/projects'] },
    );

    try {
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <RouterProvider router={router} />
          </SWRConfig>,
        );
      });

      expect(container.querySelector('#app-main-content [aria-busy="true"]')).not.toBeNull();

      await act(async () => {
        initialChunk.resolve();
      });

      expect(container.querySelector('#app-main-content [aria-busy="true"]')).toBeNull();
      expect(container.textContent).toContain('Cold Projects view');
    } finally {
      initialChunk.resolve();
      router.dispose();
    }
  });
});
