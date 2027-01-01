// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantTaskPanel } from '@/features/assistant/assistant-task-panel';
import { ASSISTANT_TASKS_TAB_ID, useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { AssistantPage } from '@/features/assistant/assistant-page';
import { fetchJson } from '@/lib/fetch';
import { usePageHeaderStore } from '@/stores/page-header-store';

const { openVoiceCall, minimizeVoiceCall, callState } = vi.hoisted(() => ({
  openVoiceCall: vi.fn(), minimizeVoiceCall: vi.fn(), callState: { active: false, expanded: false },
}));

vi.mock('@/features/chat/chat-page', () => ({
  ChatPage: ({ personalWelcome }: { personalWelcome?: { addressAs?: string } }) => <div data-testid="personal-chat" data-user-name={personalWelcome?.addressAs} />,
}));
vi.mock('@/features/voice/realtime/voice-call-context', () => ({
  useVoiceCall: () => ({ ...callState, open: openVoiceCall, minimize: minimizeVoiceCall, setMiniAnchor: vi.fn() }),
}));
vi.mock('@/features/assistant/assistant-avatar', () => ({
  AssistantAvatar: ({ appearance, className }: { appearance: string; className?: string }) => <span data-testid="assistant-avatar" data-appearance={appearance} className={className} />,
}));
vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/features/chat/api/registry-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/chat/api/registry-api')>()),
  fetchConfiguredModelsCached: vi.fn(async () => []),
}));

function TaskPanelHost() {
  const pane = useRightWorkspaceStore(state => state.panes['conversation-1']);
  return pane?.open && pane.activeId === ASSISTANT_TASKS_TAB_ID
    ? <aside><AssistantTaskPanel scope="conversation-1" zh={false} /></aside> : null;
}

describe('Personal AI header', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let headerContainer: HTMLDivElement;
  let headerRoot: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useRightWorkspaceStore.getState().reset();
    callState.active = false;
    callState.expanded = false;
    minimizeVoiceCall.mockImplementation(() => { callState.expanded = false; });
    let revision = 1;
    vi.mocked(fetchJson).mockImplementation(async (url, options) => {
      if (String(url).includes('/activity')) return { ok: true, payload: { items: [], total: 0, current: [] } };
      if (String(url).includes('/clarification')) return { ok: true, payload: { clarification: null } };
      if (String(url).includes('/models')) return { ok: true, payload: [] };
      if (String(url).includes('/schedules')) return { ok: true, payload: [] };
      if (String(url).includes('/proactivity/following')) return { ok: true, payload: { matters: [], oneShot: [], recurring: [], waitingMatterCount: 0, inboxPendingCount: 0, digestBufferedCount: 0, activeCount: 0 } };
      if (String(url).includes('/proactivity/focus-rules')) return { ok: true, payload: { rules: [] } };
      if (String(url).includes('/proactivity/autonomy-promotions')) return { ok: true, payload: { items: [] } };
      const body = options?.method === 'PATCH' ? JSON.parse(String(options.body)) : null;
      return { ok: true, payload: {
        agentId: 'personal',
        conversationId: 'conversation-1',
        state: 'ready',
        displayName: body?.displayName ?? 'Ada',
        userCallName: 'Shared name',
        appearance: body?.appearance ?? 'loopi',
        revision: body ? ++revision : revision,
        errorMessage: null,
      } };
    });
    container = document.createElement('div');
    headerContainer = document.createElement('div');
    document.body.append(container, headerContainer);
    root = createRoot(container);
    headerRoot = createRoot(headerContainer);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
      headerRoot.unmount();
    });
    container.remove();
    headerContainer.remove();
    vi.clearAllMocks();
  });

  it('starts a realtime Ada call without a mode selector', async () => {
    const fetchPersonal = vi.mocked(fetchJson).getMockImplementation()!;
    vi.mocked(fetchJson).mockImplementation(async (url, options) => {
      if (String(url).includes('/api/voice/boson')) return { payload: { credentialSource: 'env', defaultForNatural: true, voice: 'default', legacyModel: null } };
      return await fetchPersonal(url, options);
    });
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter><AssistantPage /></MemoryRouter></SWRConfig>));
    act(() => headerRoot.render(usePageHeaderStore.getState().end));
    expect(headerContainer.querySelector('button[aria-label="Choose call mode"]')).toBeNull();
    act(() => headerContainer.querySelector<HTMLButtonElement>('button[aria-label="Voice call"]')?.click());
    expect(openVoiceCall).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'conversation-1', name: 'Ada',
    }, expect.objectContaining({ anchor: headerContainer.firstElementChild }));
  });

  it('keeps quick controls in settings and opens the settings page only for more settings', async () => {
    const label = 'Ada settings';
    function Location() { return <output data-testid="location">{useLocation().pathname}</output>; }
    await act(async () => root.render(<MemoryRouter initialEntries={['/assistant']}><AssistantPage /><Location /></MemoryRouter>));
    act(() => headerRoot.render(<>{usePageHeaderStore.getState().main}{usePageHeaderStore.getState().end}</>));
    const trigger = [...headerContainer.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label);
    expect(trigger).toBeDefined();
    await act(async () => trigger!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/assistant');
    const quick = document.querySelector('[aria-label="Ada quick settings"]');
    expect(quick?.querySelector('[aria-label="Call engine"]')).toBeNull();
    expect(quick?.querySelector('[aria-label="Natural voice model"]')).not.toBeNull();
    expect(quick?.querySelector('#personal-name')).not.toBeNull();
    expect(quick?.textContent).not.toContain('API Key');
    expect(quick?.textContent).not.toContain('Privacy');
    const more = [...quick!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'More settings');
    await act(async () => more!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/settings/assistant');
    expect(vi.mocked(fetchJson).mock.calls.some(([url, options]) => String(url).includes('/profile') && options?.method === 'PATCH')).toBe(false);
  });

  it('toggles the shared right-hand workspace from the avatar', async () => {
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter initialEntries={['/assistant']}><AssistantPage /><TaskPanelHost /></MemoryRouter></SWRConfig>));
    const renderHeader = () => act(() => headerRoot.render(usePageHeaderStore.getState().main));
    const trigger = () => headerContainer.querySelector<HTMLButtonElement>('[data-personal-tasks-trigger]');
    renderHeader();
    expect(trigger()?.textContent).toBe('Ada');
    expect(container.querySelector('aside')).toBeNull();

    await act(async () => trigger()!.click());
    renderHeader();
    expect(trigger()).toBeNull();
    expect(usePageHeaderStore.getState().assistantChat).toBe('controls');
    expect(container.querySelector('aside [aria-label="Delegated tasks"]')).not.toBeNull();
    expect(container.querySelector('[data-personal-task-identity]')?.textContent).toBe('Ada');
    act(() => useRightWorkspaceStore.getState().openFiles('conversation-1'));
    renderHeader();
    expect(trigger()?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('aside')).toBeNull();
    await act(async () => trigger()!.click());
    expect(useRightWorkspaceStore.getState().panes['conversation-1'].tabs.map(tab => tab.kind)).toEqual(['personal-tasks', 'files']);
    renderHeader();
    act(() => useRightWorkspaceStore.getState().setOpen(false, 'conversation-1'));
    renderHeader();
    expect(trigger()).not.toBeNull();
    expect(useRightWorkspaceStore.getState().panes['conversation-1'].open).toBe(false);
  });

  it('opens settings and calls beside the task panel', async () => {
    callState.active = true;
    callState.expanded = true;
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter><AssistantPage /><TaskPanelHost /></MemoryRouter></SWRConfig>));
    const renderHeader = () => act(() => headerRoot.render(<>{usePageHeaderStore.getState().main}{usePageHeaderStore.getState().end}</>));
    const click = async (label: string) => {
      renderHeader();
      const button = [...headerContainer.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === label);
      await act(async () => button!.click());
      renderHeader();
    };
    await click('Ada settings');
    expect(minimizeVoiceCall).toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Ada quick settings"]')).not.toBeNull();
    await click("Ada's tasks");
    expect(document.querySelector('[aria-label="Ada quick settings"]')).toBeNull();
    expect(document.querySelector('[aria-label="Delegated tasks"]')).not.toBeNull();
    await click('Ada settings');
    expect(document.querySelector('[aria-label="Delegated tasks"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Ada quick settings"]')).not.toBeNull();
    await click('Voice call');
    expect(openVoiceCall).toHaveBeenCalledExactlyOnceWith({ conversationId: 'conversation-1', name: 'Ada' },
      expect.objectContaining({ anchor: expect.any(HTMLElement) }));
    expect(document.querySelector('[aria-label="Delegated tasks"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Ada quick settings"]')).toBeNull();
  });

  it('updates the collapsed header and open panel as delegated work progresses', async () => {
    let finished = false;
    const fetchPersonal = vi.mocked(fetchJson).getMockImplementation()!;
    vi.mocked(fetchJson).mockImplementation(async (url, options) => {
      if (!String(url).includes('/activity')) return fetchPersonal(url, options);
      const task = { id: 'task-1', title: 'Research', updatedAt: Date.now() };
      return { ok: true, payload: finished
        ? { current: [], items: [{ ...task, status: 'completed', presentation: { status: 'completed' } }], total: 1 }
        : { current: [{ ...task, status: 'running', presentation: { status: 'running' } }], items: [], total: 0 } };
    });
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter><AssistantPage /><TaskPanelHost /></MemoryRouter></SWRConfig>));
    act(() => headerRoot.render(usePageHeaderStore.getState().main));
    expect(headerContainer.textContent).toContain('Working · Research');
    expect(container.querySelector('aside')).toBeNull();
    await act(async () => headerContainer.querySelector<HTMLButtonElement>('[data-personal-tasks-trigger]')!.click());
    expect(container.querySelector('aside')?.textContent).toContain('Running');

    finished = true;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('task-changed-v2'));
      await new Promise(resolve => setTimeout(resolve, 180));
    });
    act(() => headerRoot.render(usePageHeaderStore.getState().main));
    expect(container.querySelector('aside')?.textContent).toContain('Completed');
    expect([...container.querySelectorAll('aside [role="tabpanel"]:not([hidden]) h3')].map(node => node.textContent)).toEqual(['Today']);
    const tabs = container.querySelectorAll('aside [aria-label="Tasks, Following and Library"] [role="tab"]');
    expect([...tabs].map(tab => tab.textContent)).toEqual(['Tasks', 'Following', 'Library']);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-personal-task-identity]')?.textContent).toContain('Just delivered');
    expect(headerContainer.textContent).not.toContain('Just delivered');
  });

  it.each([
    ['audio', 'Rain', `music-generation/sessions/conversation-1/jobs/${'a'.repeat(64)}/audio`],
    ['video', 'Rain on a window', 'video-generation/sessions/conversation-1/jobs/7c3ed84c-9a9b-4ac8-8479-738197a2816a/video'],
  ])('previews and downloads completed %s from Library', async (kind, title, path) => {
    const uri = `/api/${path}`;
    const turnId = `${path.split('/')[0]}:${path.split('/')[4]}`;
    const fetchPersonal = vi.mocked(fetchJson).getMockImplementation()!;
    vi.mocked(fetchJson).mockImplementation(async (url, options) => {
      if (!String(url).includes('view=deliverables')) return fetchPersonal(url, options);
      return { payload: { items: [{ id: uri, turnId, createdAt: Date.now(), artifact: { uri, kind, title } }], nextOffset: null } };
    });
    function Source() { return <output>{useLocation().state?.personalSourceTurnId}</output>; }
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter initialEntries={['/assistant']}><AssistantTaskPanel scope="conversation-1" zh={false} /><Source /></MemoryRouter>
    </SWRConfig>));
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2].click());
    const trigger = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(title));
    expect(trigger).toBeDefined();
    act(() => trigger!.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector(kind)?.getAttribute('src')).toBe(new URL(uri, window.location.origin).href);
    expect(dialog?.querySelector('a[download]')?.getAttribute('href')).toBe(new URL(`${uri}?download=1`, window.location.origin).href);
    act(() => dialog?.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')?.click());
    await act(async () => container.querySelector<HTMLAnchorElement>(`[aria-label="Go to source · ${title}"]`)?.click());
    expect(container.querySelector('output')?.textContent).toBe(turnId);
  });

  it('updates the shell header in place without transiently clearing it when a run starts', async () => {
    const { markChatRunRunning, clearChatRunPresence } = await import('@/features/chat/session/chat-run-presence-store');
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><MemoryRouter initialEntries={['/assistant']}><AssistantPage /></MemoryRouter></SWRConfig>));
    const observedOverlays: Array<string | undefined> = [];
    const unsubscribe = usePageHeaderStore.subscribe((state) => {
      observedOverlays.push(state.assistantChat);
    });
    try {
      act(() => markChatRunRunning('conversation-1'));
      expect(observedOverlays.length).toBeGreaterThan(0);
      expect(observedOverlays.every(overlay => overlay === 'identity')).toBe(true);
    } finally {
      unsubscribe();
      act(() => clearChatRunPresence('conversation-1'));
    }
  });
});
