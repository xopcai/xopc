// @vitest-environment jsdom

import type { ITerminalOptions } from '@xterm/xterm';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatTerminalDock } from '@/features/chat/terminal/chat-terminal-dock';
import { resolveSession } from '@/features/sessions/session-api';
import { useLocaleStore } from '@/stores/locale-store';
import { useTerminalPanelStore } from '@/stores/terminal-panel-store';

const { terminalOptions, materialize } = vi.hoisted(() => ({
  terminalOptions: [] as ITerminalOptions[],
  materialize: vi.fn(async () => {}),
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

describe('ChatTerminalDock', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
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

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('electronAPI', { terminal: api });
    Element.prototype.scrollIntoView = vi.fn();
    vi.clearAllMocks();
    terminalOptions.length = 0;
    document.documentElement.style.setProperty('--color-surface-terminal', '#ffffff');
    document.documentElement.style.setProperty('--color-fg', '#111111');
    useLocaleStore.setState({ language: 'en' });
    useTerminalPanelStore.setState({
      openByConversationId: {},
      tabsByConversationId: {},
      activeTabKeyByConversationId: {},
      hostConversationId: null,
      height: 300,
      width: 520,
    });
    useTerminalPanelStore.getState().toggle('session-key');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    document.documentElement.style.removeProperty('--color-surface-terminal');
    document.documentElement.style.removeProperty('--color-fg');
    vi.unstubAllGlobals();
  });

  it('docks on the right side with a neutral canvas and starts the shell without confirmation', async () => {
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));

    const section = container.querySelector('section');
    expect(section?.getAttribute('data-terminal-side')).toBe('right');
    expect(section?.classList.contains('h-full')).toBe(true);
    expect(section?.classList.contains('border-l')).toBe(true);
    expect(section?.classList.contains('bg-surface-terminal')).toBe(true);
    expect(terminalOptions[0]).toMatchObject({
      minimumContrastRatio: 4.5,
      theme: { background: '#ffffff', foreground: '#111111', cursor: '#111111' },
    });
    expect(api.create).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('keeps the terminal instance alive across hide and reopen toggles without recreating the PTY', async () => {
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
    expect(materialize).toHaveBeenCalledOnce();
    expect(resolveSession).toHaveBeenCalledOnce();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);

    await act(async () => {
      useTerminalPanelStore.getState().close('session-key');
    });
    const section = container.querySelector('section');
    expect(section?.getAttribute('aria-hidden')).toBe('true');
    expect(section?.classList.contains('hidden')).toBe(true);

    await act(async () => {
      useTerminalPanelStore.getState().open('session-key');
    });
    expect(section?.getAttribute('aria-hidden')).toBe('false');
    expect(section?.classList.contains('flex')).toBe(true);
    expect(materialize).toHaveBeenCalledOnce();
    expect(resolveSession).toHaveBeenCalledOnce();
    expect(api.create).toHaveBeenCalledOnce();
    expect(terminalOptions).toHaveLength(1);
  });

  it('displays the resolved working directory in the header sub-bar and tab label', async () => {
    api.create.mockResolvedValueOnce({
      terminalId: 'term-cwd',
      cwd: '/Users/alice/develop/github/xopc',
      replay: '',
      replaySequence: 0,
    });
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));

    expect(container.querySelector('[role="tab"]')?.textContent).toContain('xopc');
    expect(container.querySelector('[data-terminal-cwd-bar]')?.textContent).toBe('~/develop/github/xopc');
  });

  it('animates panel open and close using GPU transform/opacity instead of layout width/height', async () => {
    const animateMock = vi.fn(() => ({
      finished: Promise.resolve(),
      playState: 'finished',
      cancel: vi.fn(),
    }));
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: animateMock,
    });
    try {
      await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
      expect(animateMock).toHaveBeenCalled();
      const [enterKeyframes] = animateMock.mock.calls[0] as unknown as [Keyframe[]];
      expect(enterKeyframes[0]).toMatchObject({ opacity: 0, transform: expect.stringContaining('translate3d') });
      expect(enterKeyframes[0]).not.toHaveProperty('width');
      expect(enterKeyframes[0]).not.toHaveProperty('height');

      await act(async () => {
        useTerminalPanelStore.getState().close('session-key');
      });
      const [exitKeyframes] = animateMock.mock.calls.at(-1) as unknown as [Keyframe[]];
      expect(exitKeyframes[1]).toMatchObject({ opacity: 0, transform: expect.stringContaining('translate3d') });
      expect(exitKeyframes[1]).not.toHaveProperty('width');
      expect(exitKeyframes[1]).not.toHaveProperty('height');
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    }
  });

  it('materializes a new conversation before resolving its transcript and opening the PTY', async () => {
    let finishPreparation!: () => void;
    materialize.mockImplementationOnce(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));

    expect(materialize).toHaveBeenCalledWith('session-key', 'session_resources');
    expect(resolveSession).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    await act(async () => finishPreparation());

    expect(resolveSession).toHaveBeenCalledWith({ conversationId: 'session-key' });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'session-key', transcriptId: 'session-id',
    }));
  });

  it('shows preparation failures without trying to resolve a missing session', async () => {
    materialize.mockRejectedValueOnce(new Error('Project workspace is unavailable'));
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Project workspace is unavailable');
    expect(resolveSession).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('retries a failed preparation in place without adding another terminal tab', async () => {
    materialize.mockRejectedValueOnce(new Error('Choose a model first'));
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
    expect(api.create).not.toHaveBeenCalled();
    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry terminal');
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(materialize).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('does not open a terminal if the dock unmounts during session preparation', async () => {
    let finishPreparation!: () => void;
    materialize.mockImplementationOnce(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
    await act(async () => root.render(null));
    await act(async () => finishPreparation());

    expect(resolveSession).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('updates the terminal theme in place without recreating the PTY', async () => {
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
    await act(async () => {
      document.documentElement.style.setProperty('--color-surface-terminal', '#181818');
      document.documentElement.style.setProperty('--color-fg', '#f4f6f8');
    });

    expect(terminalOptions[0].theme).toMatchObject({
      background: '#181818', foreground: '#f4f6f8', cursorAccent: '#181818',
    });
    expect(terminalOptions).toHaveLength(1);
    expect(api.create).toHaveBeenCalledOnce();
  });

  it('keeps new-tab, expand, and tab-close actions available in the right-panel header and preserves tabs on switch', async () => {
    await act(async () => root.render(<ChatTerminalDock conversationId="session-key" />));
    const firstKey = useTerminalPanelStore.getState().activeTabKeyByConversationId['session-key']!;
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="New terminal"]')!.click());
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(api.create).toHaveBeenCalledTimes(2);

    // Switching back to the first tab reuses its mounted Terminal without recreating the PTY.
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0].click());
    expect(useTerminalPanelStore.getState().activeTabKeyByConversationId['session-key']).toBe(firstKey);
    expect(api.create).toHaveBeenCalledTimes(2);

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close terminal 2"]')!.click());
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(api.dispose).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('header button')).toHaveLength(5);

    const expandButton = container.querySelector<HTMLButtonElement>('[aria-label="Expand terminal"]');
    expect(expandButton).not.toBeNull();
    await act(async () => expandButton!.click());
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Restore terminal"]')).not.toBeNull();
  });
});
