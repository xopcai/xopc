// @vitest-environment jsdom

import type { ITerminalOptions } from '@xterm/xterm';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import {
  isWorkspaceTerminalDisposed,
  resetWorkspaceTerminalRegistryForTests,
} from '@/features/chat/terminal/workspace-terminal-registry';
import { resolveSession } from '@/features/sessions/session-api';
import {
  dispatchCloseActiveShortcut,
  installActiveRegionTracker,
  resetActiveRegionTrackerForTests,
} from '@/lib/close-active-shortcut';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

const { terminalOptions, materialize } = vi.hoisted(() => ({
  terminalOptions: [] as ITerminalOptions[],
  materialize: vi.fn(async () => {}),
}));

vi.mock('@/components/shell/workspace-column', () => ({
  WorkspaceColumn: () => <div data-testid="workspace-column" />,
}));

vi.mock('@/features/chat/session/session-manager', () => ({
  SessionManager: class { materialize = materialize; },
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 100;
    rows = 24;
    constructor(public options: ITerminalOptions) {
      terminalOptions.push(options);
    }
    attachCustomKeyEventHandler() {}
    loadAddon() {}
    open() {}
    write() {}
    focus() {}
    dispose() {}
    onData() { return { dispose() {} }; }
  },
}));

vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@/features/sessions/session-api', () => ({
  resolveSession: vi.fn(async () => ({ transcriptId: 'session-id' })),
}));

describe('RightWorkspace embedded terminal tabs', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let stopTracker: (() => void) | null = null;
  const api = {
    create: vi.fn(async (input: { terminalKey: string }): Promise<{
      terminalId: string;
      cwd?: string;
      replay: string;
      replaySequence: number;
    }> => ({
      terminalId: input.terminalKey,
      replay: '',
      replaySequence: 0,
    })),
    resize: vi.fn(async () => ({ ok: true })),
    dispose: vi.fn(async () => ({ ok: true })),
    write: vi.fn(),
    onData: vi.fn(() => vi.fn()),
    onExit: vi.fn(() => vi.fn()),
    onError: vi.fn(() => vi.fn()),
  };

  beforeAll(async () => {
    await import('@/features/chat/terminal/workspace-terminal-tab');
  });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('electronAPI', { platform: 'darwin', terminal: api });
    Element.prototype.scrollIntoView = vi.fn();
    vi.clearAllMocks();
    terminalOptions.length = 0;
    resetWorkspaceTerminalRegistryForTests();
    resetActiveRegionTrackerForTests();
    stopTracker = installActiveRegionTracker();
    document.documentElement.style.setProperty('--color-surface-terminal', '#ffffff');
    document.documentElement.style.setProperty('--color-fg', '#111111');
    useLocaleStore.setState({ language: 'en' });
    useRightWorkspaceStore.getState().reset();
    useRightWorkspaceStore.getState().setScope('session-key');
    useRightWorkspaceStore.getState().openTerminal('session-key');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    stopTracker?.();
    stopTracker = null;
    act(() => root.unmount());
    container.remove();
    resetWorkspaceTerminalRegistryForTests();
    resetActiveRegionTrackerForTests();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    document.documentElement.style.removeProperty('--color-surface-terminal');
    document.documentElement.style.removeProperty('--color-fg');
    vi.unstubAllGlobals();
  });

  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const renderWorkspace = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-key']}>
          <RightWorkspace scope="session-key" enabled />
        </MemoryRouter>,
      );
    });
    await flush();
  };

  it('mounts terminal inside RightWorkspace with no nested terminal tab bar or new-terminal button', async () => {
    await renderWorkspace();

    const workspacePanel = container.querySelector('#app-workspace-panel');
    expect(workspacePanel).not.toBeNull();
    expect(container.querySelector('[data-chat-terminal-dock]')).toBeNull();
    expect(container.querySelector('[aria-label="New terminal"]')).toBeNull();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(container.querySelector('[data-workspace-terminal-tab]')?.classList.contains('bg-surface-terminal')).toBe(true);
    expect(terminalOptions[0]).toMatchObject({
      minimumContrastRatio: 4.5,
      theme: { background: '#ffffff', foreground: '#111111', cursor: '#111111' },
    });
    expect(api.create).toHaveBeenCalledOnce();
  });

  it('opens New tab (Files, Side chat, Browser, Terminal) via the unified + button and opens a second terminal in place', async () => {
    await renderWorkspace();
    expect(api.create).toHaveBeenCalledTimes(1);

    const newTabButton = container.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!;
    expect(newTabButton).not.toBeNull();
    await act(async () => newTabButton.click());

    // Start page renders with tool cards instead of directly spawning another terminal.
    const startPage = container.querySelector('[data-workspace-start]');
    expect(startPage).not.toBeNull();
    expect(api.create).toHaveBeenCalledTimes(1);

    const terminalCard = [...startPage!.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.includes('Terminal'),
    );
    expect(terminalCard).toBeDefined();
    await act(async () => terminalCard!.click());
    await flush();

    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(useRightWorkspaceStore.getState().panes['session-key'].tabs.map((t) => t.kind)).toEqual(['terminal', 'terminal']);
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it('keeps the terminal instance alive across tab switches and workspace hide/reopen without recreating the PTY', async () => {
    await renderWorkspace();
    const firstTabId = useRightWorkspaceStore.getState().panes['session-key'].activeId!;
    expect(materialize).toHaveBeenCalledOnce();
    expect(resolveSession).toHaveBeenCalledOnce();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);

    // Switch to New tab -> terminal stays mounted but hidden.
    await act(async () => {
      useRightWorkspaceStore.getState().openTools('session-key');
    });
    expect(container.querySelector('[data-workspace-terminal-tab]')?.getAttribute('hidden')).not.toBeNull();

    // Collapse and reopen workspace -> still no PTY recreation.
    await act(async () => {
      useRightWorkspaceStore.getState().setOpen(false, 'session-key');
    });
    await act(async () => {
      useRightWorkspaceStore.getState().activate(firstTabId, 'session-key');
    });
    expect(container.querySelector('[data-workspace-terminal-tab]')?.getAttribute('hidden')).toBeNull();
    expect(materialize).toHaveBeenCalledOnce();
    expect(resolveSession).toHaveBeenCalledOnce();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);
  });

  it('displays the resolved working directory in the sub-bar and updates the unified tab title', async () => {
    api.create.mockResolvedValueOnce({
      terminalId: 'term-cwd',
      cwd: '/Users/alice/develop/github/xopc',
      replay: '',
      replaySequence: 0,
    });
    await renderWorkspace();

    expect(container.querySelector('[role="tab"]')?.textContent).toContain('xopc');
    expect(container.querySelector('[data-terminal-cwd-bar]')?.textContent).toContain('~/develop/github/xopc');
  });

  it('materializes a new conversation before resolving its transcript and opening the PTY', async () => {
    let finishPreparation!: () => void;
    materialize.mockImplementationOnce(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    await renderWorkspace();

    expect(materialize).toHaveBeenCalledWith('session-key', 'session_resources');
    expect(resolveSession).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    await act(async () => finishPreparation());

    expect(resolveSession).toHaveBeenCalledWith({ conversationId: 'session-key' });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'session-key',
      transcriptId: 'session-id',
    }));
  });

  it('retries a failed preparation in place without adding another tab', async () => {
    materialize.mockRejectedValueOnce(new Error('Choose a model first'));
    await renderWorkspace();
    expect(api.create).not.toHaveBeenCalled();

    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Retry terminal',
    );
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    await flush();

    expect(materialize).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('updates the terminal theme in place without recreating the PTY', async () => {
    await renderWorkspace();
    await act(async () => {
      document.documentElement.style.setProperty('--color-surface-terminal', '#181818');
      document.documentElement.style.setProperty('--color-fg', '#f4f6f8');
    });

    expect(terminalOptions[0].theme).toMatchObject({
      background: '#181818',
      foreground: '#f4f6f8',
      cursorAccent: '#181818',
    });
    expect(terminalOptions).toHaveLength(1);
    expect(api.create).toHaveBeenCalledOnce();
  });

  it('disposes the PTY when closing a terminal tab via close button or Cmd+W', async () => {
    await renderWorkspace();
    const firstTab = useRightWorkspaceStore.getState().panes['session-key'].tabs[0];
    expect(firstTab?.kind).toBe('terminal');

    // Open a second terminal tab.
    await act(async () => {
      useRightWorkspaceStore.getState().openTerminal('session-key');
    });
    await flush();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);

    // Close the second tab via Cmd+W while region is right-workspace.
    const terminalNode = container.querySelector<HTMLElement>('[data-workspace-terminal-tab]')!;
    act(() => terminalNode.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await act(async () => {
      expect(dispatchCloseActiveShortcut()).toBe(true);
    });
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(api.dispose).toHaveBeenCalledTimes(1);

    // Close the remaining tab via its tab close button.
    const closeButton = container.querySelector<HTMLButtonElement>('[data-tab-close]')!;
    await act(async () => closeButton.click());
    expect(api.dispose).toHaveBeenCalledTimes(2);
    expect(useRightWorkspaceStore.getState().panes['session-key'].tabs).toHaveLength(0);
    expect(useRightWorkspaceStore.getState().panes['session-key'].open).toBe(false);
  });

  it('keeps the terminal alive across UI language switches and disposes all PTYs on workspace reset', async () => {
    await renderWorkspace();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);

    await act(async () => {
      useLocaleStore.setState({ language: 'zh' });
    });
    await flush();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);

    await act(async () => {
      useRightWorkspaceStore.getState().reset();
    });
    expect(api.dispose).toHaveBeenCalledOnce();
  });

  it('cleans up disposed terminal tombstones if a tab closes while session preparation is still pending', async () => {
    let finishPreparation!: () => void;
    materialize.mockImplementationOnce(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    const tab = useRightWorkspaceStore.getState().panes['session-key'].tabs[0];
    expect(tab?.kind).toBe('terminal');
    const terminalKey = tab.kind === 'terminal' ? tab.terminalKey : '';

    await renderWorkspace();
    expect(api.create).not.toHaveBeenCalled();

    await act(async () => {
      useRightWorkspaceStore.getState().remove(tab.id, 'session-key');
    });
    expect(isWorkspaceTerminalDisposed(terminalKey)).toBe(true);

    await act(async () => finishPreparation());
    await flush();
    expect(api.create).not.toHaveBeenCalled();
    expect(isWorkspaceTerminalDisposed(terminalKey)).toBe(false);
  });

  it('disables the Terminal tool card on a blank non-project new chat and enables it when preparation is available', async () => {
    useRightWorkspaceStore.getState().reset();
    useRightWorkspaceStore.getState().setScope('new');
    useRightWorkspaceStore.getState().openTools('new');

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/new']}>
          <RightWorkspace scope="new" enabled />
        </MemoryRouter>,
      );
    });

    const getTerminalButton = () => [...container.querySelectorAll<HTMLButtonElement>('[data-workspace-start] button')]
      .find((btn) => btn.textContent?.includes('Terminal'));
    expect(getTerminalButton()?.disabled).toBe(true);
    expect(container.querySelector('[data-workspace-start]')?.textContent).toContain('side chat or terminal');

    await act(async () => {
      useRightWorkspaceStore.getState().setNewChatTerminal({ available: true, preparing: false });
    });
    expect(getTerminalButton()?.disabled).toBe(false);

    await act(async () => {
      useRightWorkspaceStore.getState().setNewChatTerminal({ available: true, preparing: true });
    });
    expect(getTerminalButton()?.disabled).toBe(true);
  });
});
