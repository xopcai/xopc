// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { BrowserTabView, useBrowserEvents } from '../browser-tab';
import { useEmbeddedBrowserStore } from '../browser-store';

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => { if (root) act(() => root!.unmount()); container?.remove(); delete window.electronAPI; vi.unstubAllGlobals(); });
it('keeps the idempotent native instance alive through StrictMode effect replay', async () => {
  const api = { ensure: vi.fn(async () => ({ id: 'native', workspaceTabId: 'browser', scope: 'parent', url: '', title: 'Browser', loading: false, canGoBack: false, canGoForward: false })), close: vi.fn(async () => true), present: vi.fn(async () => {}), navigate: vi.fn(async () => {}) };
  window.electronAPI = { browser: api } as any;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1)); vi.stubGlobal('cancelAnimationFrame', vi.fn());
  useGatewayStore.setState({ conversationId: 'public-test-identity' });
  const tab = { id: 'browser', kind: 'browser' as const, title: 'Browser', visitedAt: 1 };
  useRightWorkspaceStore.setState({ panes: { parent: { open: true, tabs: [tab], activeId: tab.id } } });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<StrictMode><BrowserTabView tab={tab} scope="parent" active /></StrictMode>));
  expect(api.ensure).toHaveBeenCalledTimes(2);
  expect(api.close).not.toHaveBeenCalled();
  expect(useEmbeddedBrowserStore.getState().tabs.browser.id).toBe('native');
});

it('registers Electron managed tabs quietly when the right pane is closed and follows switches only when already watching a browser tab', async () => {
  let listener: ((event: any) => void) | undefined;
  window.electronAPI = {
    browser: {
      onEvent: vi.fn((cb: (event: any) => void) => {
        listener = cb;
        return () => { listener = undefined; };
      }),
    },
  } as any;
  useRightWorkspaceStore.setState({ panes: {} });

  function Harness() {
    useBrowserEvents();
    return null;
  }

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Harness />));

  // Right pane closed -> registers managed tab without auto-opening the right workspace pane.
  await act(async () => {
    listener?.({ kind: 'open-managed-tab', workspaceTabId: 'tab-1', scope: 'conv-1', title: 'News', url: 'https://news.google.com' });
  });
  let pane = useRightWorkspaceStore.getState().panes['conv-1'];
  expect(pane?.open).toBe(false);
  expect(pane?.tabs.some((t) => t.id === 'tab-1')).toBe(true);

  // User opens tab-1 in right pane -> subsequent managed tab switch follows cleanly.
  await act(async () => {
    useRightWorkspaceStore.getState().openManagedBrowserTab('tab-1', 'conv-1', 'News', 'https://news.google.com', true);
  });
  await act(async () => {
    listener?.({ kind: 'open-managed-tab', workspaceTabId: 'tab-2', scope: 'conv-1', title: 'Article', url: 'https://news.google.com/a' });
  });
  pane = useRightWorkspaceStore.getState().panes['conv-1'];
  expect(pane?.open).toBe(true);
  expect(pane?.activeId).toBe('tab-2');
});

it('never invokes browser:navigate or displays "blank" when initialUrl is about:blank, and matches native Electron tabs by sessionId in openBrowserActivity', async () => {
  const { openBrowserActivity } = await import('../managed-browser-control');
  const api = {
    ensure: vi.fn(async () => ({
      id: 'native-uuid-1',
      workspaceTabId: 'managed-browser:conv-blank',
      scope: 'conv-blank',
      url: '',
      title: 'Browser',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      managed: { sessionId: 'bs_123', conversationId: 'conv-blank', status: 'running' as const },
    })),
    close: vi.fn(async () => true),
    present: vi.fn(async () => {}),
    navigate: vi.fn(async () => {}),
  };
  window.electronAPI = { browser: api } as any;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  useGatewayStore.setState({ conversationId: 'public-test-identity' });
  useRightWorkspaceStore.setState({ panes: {} });
  useRightWorkspaceStore.getState().openManagedBrowserTab('managed-browser:conv-blank', 'conv-blank', 'Browser', 'about:blank', true);
  const createdTab = useRightWorkspaceStore.getState().panes['conv-blank']?.tabs[0];
  expect(createdTab?.kind).toBe('browser');
  if (createdTab?.kind === 'browser') {
    expect(createdTab.initialUrl).toBeUndefined();
  }

  // Even if a legacy tab object still carries initialUrl="about:blank", BrowserTabView must never navigate to it or display "blank".
  const legacyTab = { id: 'managed-browser:conv-blank', kind: 'browser' as const, title: 'Browser', initialUrl: 'about:blank', visitedAt: 1 };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<BrowserTabView tab={legacyTab} scope="conv-blank" active />));
  expect(api.navigate).not.toHaveBeenCalled();
  const input = container.querySelector('input');
  expect(input?.value).toBe('');
  expect(container.textContent).not.toContain('Use an HTTP or HTTPS address');

  // openBrowserActivity should open the native Electron tab even when Playwright's browserTabId ("tab-1") differs from Electron's UUID.
  useRightWorkspaceStore.setState({ panes: {} });
  openBrowserActivity('conv-blank', {
    available: true,
    mode: 'managed',
    status: 'running',
    driver: 'desktop',
    browserSessionId: 'bs_123',
    browserTabId: 'tab-1',
    url: 'https://kyfw.12306.cn/otn/resources/login.html',
  });
  const opened = useRightWorkspaceStore.getState().panes['conv-blank'];
  expect(opened?.open).toBe(true);
  expect(opened?.activeId).toBe('managed-browser:conv-blank');
});

it('removes workspace and embedded browser state when native tab emits closed, while ignoring stale tabId mismatches', async () => {
  let listener: ((event: any) => void) | undefined;
  window.electronAPI = {
    browser: {
      onEvent: vi.fn((cb: (event: any) => void) => {
        listener = cb;
        return () => { listener = undefined; };
      }),
    },
  } as any;
  const tab = { id: 'notion-popup-tab', kind: 'browser' as const, title: 'app.notion.com', visitedAt: 1 };
  useRightWorkspaceStore.setState({ panes: { 'conv-1': { open: true, tabs: [tab], activeId: tab.id } } });
  useEmbeddedBrowserStore.setState({
    tabs: {
      'notion-popup-tab': {
        id: 'native-tab-2',
        workspaceTabId: 'notion-popup-tab',
        scope: 'conv-1',
        url: 'https://app.notion.com/verifyNoPopupBlockerHtmlAndRedirect',
        title: 'app.notion.com',
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
    },
    pendingGrants: {},
  });

  function Harness() {
    useBrowserEvents();
    return null;
  }

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Harness />));

  // Stale closed event from a superseded native tab ID must not close the active tab.
  await act(async () => {
    listener?.({ kind: 'closed', tabId: 'native-tab-1', workspaceTabId: 'notion-popup-tab', scope: 'conv-1' });
  });
  expect(useEmbeddedBrowserStore.getState().tabs['notion-popup-tab']?.id).toBe('native-tab-2');
  expect(useRightWorkspaceStore.getState().panes['conv-1']?.tabs.some((t) => t.id === 'notion-popup-tab')).toBe(true);

  // Matching closed event cleanly removes both store state and workspace tab.
  await act(async () => {
    listener?.({ kind: 'closed', tabId: 'native-tab-2', workspaceTabId: 'notion-popup-tab', scope: 'conv-1' });
  });
  expect(useEmbeddedBrowserStore.getState().tabs['notion-popup-tab']).toBeUndefined();
  expect(useRightWorkspaceStore.getState().panes['conv-1']?.tabs.some((t) => t.id === 'notion-popup-tab')).toBe(false);
});
