// @vitest-environment jsdom

import { act, useContext, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppShell } from '@/components/shell/app-shell';
import { ChatPageHeaderRegistration } from '@/features/chat/chat-page-header-registration';
import { ChatMarkdownView } from '@/features/chat/messages/message-content-renderer';
import { TaskChatPage } from '@/features/chat/task/task-chat-page';
import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import { useWorkspaceOwner, WorkspaceTreeControlContext } from '@/features/right-workspace/workspace-context';
import { fetchTask, type TaskDetail } from '@/features/tasks/home-api';
import * as workspaceApi from '@/features/workspace/workspace-api';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';
import { useWorkspacePreviewStore } from '@/stores/workspace-preview-store';

vi.mock('@/features/tasks/home-api', () => ({ fetchTask: vi.fn(), ensureTaskConversation: vi.fn() }));
vi.mock('@/features/tasks/task-detail-view', () => ({
  TaskDetailView: function TaskDetail({ taskId }: { taskId: string }) {
    const owner = useWorkspaceOwner();
    return <div data-task-workspace-owner={owner}>
      <ChatMarkdownView content="[Open report](xopc://workspace/file?path=report.html)" conversationId={`conversation-${taskId}`} />
    </div>;
  },
}));
vi.mock('@/lib/copy-to-clipboard', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/copy-to-clipboard')>(),
  copyTextToClipboard: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/features/chat/chat-page', () => ({
  ChatPage: ({ conversationId }: { conversationId: string }) => <>
    <ChatPageHeaderRegistration
      conversationId={conversationId} hasMessages chatHeadline="Research"
      chatAgents={[]} showChatAgentSelector={false} chatAgentId="main"
      onChatAgentChange={() => {}} chatAgentDisabled
    />
    <p data-chat-message-index="0">Research results for {conversationId}</p>
    <Link to="/chat/task/task-2">Next task</Link>
    <Link to="/chat/ordinary">Ordinary chat</Link>
    <Link to="/chat/new">New chat</Link>
    <Link to="/tasks">Tasks</Link>
  </>,
}));
vi.mock('@/components/shell/primary-app-header', () => ({
  PrimaryAppHeader: () => <header>{usePageHeaderStore((state) => state.end)}</header>,
}));
vi.mock('@/features/side-chat/side-chat-column', () => ({
  SideChatColumn: ({ parentConversationId, visible = true }: { parentConversationId: string; visible?: boolean }) => visible ? (
    <aside id="app-side-chat-panel" data-parent={parentConversationId} />
  ) : null,
}));
vi.mock('@/features/chat/context/use-session-context', () => ({ useSessionContext: () => ({ mutate: vi.fn() }) }));
vi.mock('@/features/shares/session-share-button', () => ({ SessionShareButton: () => null }));
vi.mock('@/features/browser-preview/browser-preview-button', () => ({ BrowserPreviewButton: () => null }));
vi.mock('@/features/voice/realtime/voice-call-provider', () => ({ VoiceCallProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/voice/read-aloud-dock', () => ({ ReadAloudDockProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/updater/use-update-reminder', () => ({ useUpdateReminder: () => null }));
vi.mock('@/features/workspace/workspace-file-preview-dialog', () => ({ WorkspaceFilePreviewPanel: function Preview({ active, filePath }: { active: boolean; filePath: string }) {
  const tree = useContext(WorkspaceTreeControlContext);
  return active ? <div data-file-preview>{filePath}<button aria-label="Toggle file tree" onClick={tree?.onToggle} /></div> : null;
} }));
vi.mock('@/components/shell/workspace-column', () => ({ WorkspaceColumn: ({ onCloseTree }: { onCloseTree?: () => void }) => <aside data-workspace><button aria-label="Close file tree" onClick={onCloseTree} /></aside> }));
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
vi.mock('@/features/settings/agents/external-runtime-hot-detect-banner', () => ({ ExternalRuntimeHotDetectBanner: () => null }));
vi.mock('@/features/search/global-command-palette/global-command-palette-host', () => ({ GlobalCommandPaletteHost: () => null }));
vi.mock('@/features/chat/product-preview/product-preview-modal', () => ({ ProductPreviewModal: () => null }));
vi.mock('@/features/notes/note-preview-modal', () => ({ NotePreviewModal: () => null }));
vi.mock('@/features/notes/global-quick-capture', () => ({ GlobalQuickCaptureHost: () => null }));
vi.mock('@/features/gateway/gateway-realtime-bridge', () => ({ GatewayRealtimeBridge: () => null }));
vi.mock('@/features/notifications/product-notification-coordinator', () => ({ ProductNotificationCoordinator: () => null }));
vi.mock('@/features/support/support-report-host', () => ({ SupportReportHost: () => null }));
vi.mock('@/features/voice/global-read-aloud-player', () => ({ GlobalReadAloudPlayer: () => null }));
vi.mock('@/features/voice/global-voice-input-shortcut-host', () => ({ GlobalVoiceInputShortcutHost: () => null }));
vi.mock('@/features/work-discovery/understanding-activity-coordinator', () => ({ UnderstandingActivityCoordinator: () => null }));

function detail(conversationId: string): TaskDetail {
  return { conversation: { activeConversationId: conversationId }, task: { version: 1 }, operationalState: 'idle' } as TaskDetail;
}

describe('AppShell task Sidechat', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    window.matchMedia ??= () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    useGatewayStore.setState({ conversationId: 'gateway-token' });
    useLocaleStore.setState({ language: 'en' });
    useSideChatStore.getState().reset();
    useWorkspacePreviewStore.setState({ path: null });
    usePageHeaderStore.getState().clearPageHeader();
    vi.mocked(fetchTask).mockImplementation(async (taskId) => detail(`conversation-${taskId}`));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(path = '/chat/task/task-1') {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/chat/task/:taskId" element={<TaskChatPage />} />
              <Route path="/chat/:conversationId" element={<OrdinaryChat />} />
              <Route path="/tasks" element={<p>Tasks page</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </SWRConfig>,
    ));
  }

  async function click(label: string) {
    if (label === 'Open side chat' || label === 'Collapse side chat') {
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })));
      return;
    }
    const element = [...container.querySelectorAll<HTMLElement>('button, a')]
      .find((node) => node.getAttribute('aria-label') === label || node.textContent === label);
    expect(element, label).toBeDefined();
    await act(async () => element!.click());
  }

  it('opens and collapses the panel using the task conversation, then isolates another task', async () => {
    await render();
    await click('Open side chat');
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('conversation-task-1');
    expect(useSideChatStore.getState().panes['conversation-task-1']?.open).toBe(true);
    await click('Collapse side chat');
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
    await click('Open side chat');
    await click('Next task');
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
    await click('Open side chat');
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('conversation-task-2');
    expect(useSideChatStore.getState().panes['task/task-1']).toBeUndefined();
  });

  it('waits for task detail instead of treating the task route as a conversation ID', async () => {
    let resolve!: (value: TaskDetail) => void;
    vi.mocked(fetchTask).mockReturnValue(new Promise((done) => { resolve = done; }));
    useSideChatStore.getState().setOpen('task/task-1', true);
    await render();
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
    expect(container.querySelector('[aria-label="Open side chat"]')).toBeNull();
    await act(async () => resolve(detail('real-conversation')));
    await click('Open side chat');
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('real-conversation');
  });

  it('follows a refreshed task conversation instead of keeping the old parent', async () => {
    await render();
    await click('Open side chat');
    vi.mocked(fetchTask).mockResolvedValue(detail('replacement-conversation'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => window.dispatchEvent(new CustomEvent('task-changed-v2', { detail: {
        taskId: 'task-1', version: 2, source: 'agent', changedFields: ['conversation'], occurredAt: 1,
      } })));
      await act(async () => vi.advanceTimersByTimeAsync(120));
    } finally {
      vi.useRealTimers();
    }
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
    await click('Open side chat');
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('replacement-conversation');
  });

  it('keeps ordinary chats working and hides the panel on new chats and non-chat pages', async () => {
    await render();
    await click('Ordinary chat');
    await click('Open side chat');
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('ordinary');
    await click('New chat');
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
    await click('Tasks');
    expect(container.querySelector('#app-side-chat-panel')).toBeNull();
  });

  it('previews links from the task detail chat in the task workspace above the dialog', async () => {
    const workspace = useRightWorkspaceStore.getState();
    workspace.reset();
    workspace.openFile({ path: 'background.md', conversationId: 'ordinary' }, 'ordinary');
    const resolveFile = vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      inputPath: 'report.html', displayName: 'report.html', workspaceRelativePath: 'report.html',
      scope: 'workspace', exists: true, capabilities: ['preview'],
    });

    await render('/chat/ordinary?task=task-1');
    const dialog = () => document.querySelector<HTMLElement>('.task-detail-modal-content');
    await vi.waitFor(() => expect(dialog()?.querySelector('[data-task-workspace-owner="conversation-task-1"]')).toBeTruthy());
    const link = dialog()!.querySelector<HTMLAnchorElement>('a')!;
    await act(async () => link.click());
    expect(resolveFile).toHaveBeenCalledWith('report.html', expect.objectContaining({ conversationId: 'conversation-task-1' }));
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('report.html');
    expect(container.querySelector('[data-right-workspace]')?.classList.contains('z-[110]')).toBe(true);
    expect(useRightWorkspaceStore.getState().panes.ordinary.tabs).toMatchObject([{ path: 'background.md' }]);

    await click('Close report.html');
    await act(async () => container.querySelector<HTMLInputElement>('[data-main-draft]')!.focus());
    expect(dialog()?.contains(link)).toBe(true);
    expect(container.querySelector('[data-file-preview]')).toBeNull();
    await act(async () => link.click());
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('report.html');
    await act(async () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Close task details"]')?.click());
    expect(dialog()).toBeNull();
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('background.md');
  });

  it('keeps the main chat mounted with its draft while switching file and side chat tabs', async () => {
    await render('/chat/ordinary');
    const draft = container.querySelector<HTMLInputElement>('[data-main-draft]')!;
    draft.value = 'unsent main draft';
    let file = '';
    await act(async () => { file = useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'ordinary' }, 'ordinary'); });
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('report.md');
    expect(container.querySelector('[data-main-draft]')).toBe(draft);
    await act(async () => useSideChatStore.getState().addTab({ id: 'side-1', title: 'Side chat', parentConversationId: 'ordinary' }));
    expect(container.querySelector('#app-side-chat-panel')).not.toBeNull();
    expect(container.querySelector('[data-main-draft]')).toBe(draft);
    expect(draft.value).toBe('unsent main draft');
    await act(async () => useRightWorkspaceStore.getState().activate(file, 'ordinary'));
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('report.md');
    await act(async () => useRightWorkspaceStore.getState().setOpen(false, 'ordinary'));
    expect(useRightWorkspaceStore.getState().panes.ordinary.open).toBe(false);
    expect(draft.value).toBe('unsent main draft');
  });

  it('closes the last tool tab without revealing project files and can reopen tools', async () => {
    await render('/chat/ordinary');
    const draft = container.querySelector<HTMLInputElement>('[data-main-draft]')!;
    draft.value = 'keep my draft';
    await act(async () => useRightWorkspaceStore.getState().openTools('ordinary'));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close New tab"]')!.click());
    const panel = container.querySelector<HTMLElement>('[data-right-workspace]')!;
    expect(panel.getAttribute('aria-hidden')).toBe('true');
    expect(panel.querySelector('[data-workspace-tree]')?.classList.contains('hidden')).toBe(true);
    expect(panel.textContent).not.toContain('Project files');
    expect(container.querySelector('[data-main-draft]')).toBe(draft);
    expect(draft.value).toBe('keep my draft');
    await act(async () => useRightWorkspaceStore.getState().setOpen(true, 'ordinary'));
    expect(panel.getAttribute('aria-hidden')).toBe('false');
    expect(panel.querySelector('[aria-label="Close New tab"]')).not.toBeNull();
  });

  it('closes the files tab from its tree toolbar and returns to another open tab', async () => {
    await render('/chat/ordinary');
    let home = '';
    await act(async () => {
      const s = useRightWorkspaceStore.getState();
      home = s.openTools('ordinary');
      s.openTools('ordinary');
      s.openFiles('ordinary');
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close file tree"]')!.click());
    expect(useRightWorkspaceStore.getState().panes.ordinary).toMatchObject({ open: true, activeId: home, tabs: [{ id: home, kind: 'home' }] });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close New tab"]')!.click());
    expect(container.querySelector('[data-right-workspace]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps files on the right of the preview at the minimum desktop pane width', async () => {
    useRightWorkspaceStore.getState().reset();
    useRightWorkspaceStore.setState({ width: 460, treeWidth: 320, fileTreeOpen: true });
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    useRightWorkspaceStore.getState().openFiles('ordinary');
    await act(async () => root.render(<MemoryRouter><RightWorkspace scope="ordinary" /></MemoryRouter>));
    const tree = container.querySelector<HTMLElement>('[data-workspace-tree]')!;
    const placeholder = container.querySelector('[data-workspace-file-placeholder]')!;
    expect(placeholder.textContent).toContain('Select a file to preview');
    expect(container.querySelector('[aria-label="Workspace actions"]')).toBeNull();
    expect(container.querySelector('[aria-label^="Tab list"]')).toBeNull();
    expect(placeholder.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tree.style.width).toBe('212px');
    expect(tree.classList.contains('hidden')).toBe(false);
    const originalTree = tree.firstElementChild;
    await act(async () => useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'ordinary' }, 'ordinary'));
    const preview = container.querySelector('[data-file-preview]')!;
    expect(preview.textContent).toBe('report.md');
    expect(preview.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tree.firstElementChild).toBe(originalTree);
    expect(tree.classList.contains('hidden')).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close file tree"]')!.click());
    expect(tree.classList.contains('hidden')).toBe(true);
    expect(container.querySelector('[data-file-preview]')).not.toBeNull();
  });

  it('uses a tree overlay on narrow screens and restores the inline tree on widening', async () => {
    useRightWorkspaceStore.getState().reset();
    useRightWorkspaceStore.setState({ width: 460, treeWidth: 240, fileTreeOpen: true });
    let available = 375;
    vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => available);
    useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'ordinary' }, 'ordinary');
    await act(async () => root.render(<MemoryRouter><RightWorkspace scope="ordinary" /></MemoryRouter>));
    const tree = container.querySelector<HTMLElement>('[data-workspace-tree]')!;
    expect(tree.classList.contains('hidden')).toBe(true);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Toggle file tree"]')!.click());
    expect(container.querySelector('[aria-label="Close file tree"]')).not.toBeNull();
    expect(tree.classList.contains('absolute')).toBe(true);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(tree.classList.contains('hidden')).toBe(true);
    available = 1200;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(tree.classList.contains('hidden')).toBe(false);
    expect(tree.classList.contains('absolute')).toBe(false);
    expect(container.querySelector('[data-file-preview]')?.textContent).toBe('report.md');
  });

  it('reserves modal space only for a visible docked workspace at its rendered width', async () => {
    const onDockedWidthChange = vi.fn();
    useRightWorkspaceStore.getState().openFiles('ordinary');
    useRightWorkspaceStore.getState().setWidth(900);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    const renderWorkspace = async (enabled: boolean) => {
      await act(async () => root.render(
        <MemoryRouter><RightWorkspace scope="ordinary" enabled={enabled} onDockedWidthChange={onDockedWidthChange} /></MemoryRouter>,
      ));
    };
    await renderWorkspace(false);
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(0);
    await renderWorkspace(true);
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(820);
    expect(container.querySelector<HTMLElement>('[data-right-workspace]')?.style.width).toBe('820px');
    await act(async () => useRightWorkspaceStore.getState().setWidth(500));
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(500);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand workspace"]')!.click());
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(0);
    const expandedPanel = container.querySelector<HTMLElement>('[data-right-workspace]')!;
    expect(expandedPanel.classList.contains('absolute')).toBe(true);
    expect(expandedPanel.classList.contains('fixed')).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Restore workspace"]')!.click());
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(500);
    await act(async () => useRightWorkspaceStore.getState().setOpen(false, 'ordinary'));
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(0);
    await act(async () => useRightWorkspaceStore.getState().setOpen(true, 'ordinary'));
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(500);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(700);
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(0);
  });

  it('copies the selected task text and uses the real parent conversation for side chat', async () => {
    await render();
    const messageText = container.querySelector('[data-chat-message-index]')!.firstChild!;
    const range = document.createRange();
    range.setStart(messageText, 'Research'.length);
    range.setEnd(messageText, 'Research results '.length);
    const selection = window.getSelection()!;
    Object.defineProperty(range, 'getBoundingClientRect', { value: () => ({ left: 40, top: 80, bottom: 100, width: 120, height: 20 }) });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 1; });
    const showSelectionActions = async () => {
      selection.removeAllRanges();
      selection.addRange(range);
      await act(async () => document.dispatchEvent(new Event('pointerup')));
      return Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="Selected text actions"] button'));
    };

    const actions = await showSelectionActions();
    expect(actions.map((button) => button.textContent)).toEqual(['Add to chat', 'Copy', 'Side chat']);
    await act(async () => actions[1].click());
    expect(copyTextToClipboard).toHaveBeenCalledWith(' results ');
    expect(selection.rangeCount).toBe(0);
    expect(container.querySelector('[aria-label="Selected text actions"]')).toBeNull();

    const [, , sideChatButton] = await showSelectionActions();
    await act(async () => sideChatButton.click());
    expect(useSideChatStore.getState().pendingCreate).toMatchObject({
      parentConversationId: 'conversation-task-1',
      selections: [{ text: 'results' }],
    });
    expect(container.querySelector('#app-side-chat-panel')?.getAttribute('data-parent')).toBe('conversation-task-1');
  });
});

function OrdinaryChat() {
  return <>
    <input data-main-draft aria-label="Main draft" />
    <ChatPageHeaderRegistration conversationId="ordinary" hasMessages chatHeadline="Chat"
      chatAgents={[]} showChatAgentSelector={false} chatAgentId="main"
      onChatAgentChange={() => {}} chatAgentDisabled />
    <Link to="/chat/new">New chat</Link><Link to="/tasks">Tasks</Link>
  </>;
}
