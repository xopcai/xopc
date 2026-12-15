// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetElectronHistorySnapshotForTests } from '@/components/shell/electron-history-state';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { ElectronMenuListener } from '@/features/electron/electron-menu-listener';
import { APP_CLOSE_ACTIVE_EVENT, resetActiveRegionTrackerForTests } from '@/lib/close-active-shortcut';

let onCloseActiveCb: ((payload: { embeddedBrowserFocused?: boolean }) => void) | null = null;
let onNavigateCb: ((path: string) => void) | null = null;
let onHistoryNavigateCb: ((delta: -1 | 1) => void) | null = null;
const invokeMock = vi.fn(async () => ({ ok: true as const }));

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <output data-testid="path">{location.pathname}</output>
      <output data-testid="force">{String((location.state as { forceNewChat?: boolean } | null)?.forceNewChat ?? false)}</output>
      <div data-primary-chat-composer="">
        <div role="textbox" contentEditable="true" suppressContentEditableWarning tabIndex={0} />
      </div>
    </>
  );
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  onCloseActiveCb = null;
  onNavigateCb = null;
  onHistoryNavigateCb = null;
  invokeMock.mockClear();
  resetActiveRegionTrackerForTests();
  resetElectronHistorySnapshotForTests();
  useChatSessionStore.setState({ sessions: {}, focusedConversationId: null });
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    platform: 'darwin',
    menu: {
      getModel: vi.fn(async () => []),
      invoke: invokeMock,
      onNavigate: (cb: (path: string) => void) => {
        onNavigateCb = cb;
        return () => { onNavigateCb = null; };
      },
      onTogglePalette: () => () => {},
      onQuickCapture: () => () => {},
      onToggleSidebar: () => () => {},
      onHistoryNavigate: (cb: (delta: -1 | 1) => void) => {
        onHistoryNavigateCb = cb;
        return () => { onHistoryNavigateCb = null; };
      },
      onCloseActive: (cb: (payload: { embeddedBrowserFocused?: boolean }) => void) => {
        onCloseActiveCb = cb;
        return () => { onCloseActiveCb = null; };
      },
    },
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('ElectronMenuListener smart close & new chat', () => {
  it('lets active tab listeners claim Cmd+W before touching the conversation or window', async () => {
    useChatSessionStore.setState({
      sessions: {
        'conv-1': {
          name: null,
          model: 'test',
          thinkingLevel: 'off',
          reasoningLevel: 'off',
          modelSupportsThinking: false,
          effectiveWorkspacePath: '',
          workspaceSource: 'agent_workspace',
          userContextMode: 'enabled',
          historyStatus: 'ready',
          messages: [{ role: 'user', content: 'hi', timestamp: 1 } as never],
          hasMore: false,
          streamingMsg: null,
          progress: null,
          taskPlan: null,
          sending: false,
          streaming: false,
        },
      },
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <ElectronMenuListener />
          <LocationProbe />
        </MemoryRouter>,
      );
    });

    const claim = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, claim);
    try {
      await act(async () => onCloseActiveCb?.({ embeddedBrowserFocused: false }));
      expect(claim).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/chat/conv-1');
      expect(invokeMock).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, claim);
    }
  });

  it('closes an active conversation by opening a new chat and focusing the composer', async () => {
    useChatSessionStore.setState({
      sessions: {
        'conv-1': {
          name: null,
          model: 'test',
          thinkingLevel: 'off',
          reasoningLevel: 'off',
          modelSupportsThinking: false,
          effectiveWorkspacePath: '',
          workspaceSource: 'agent_workspace',
          userContextMode: 'enabled',
          historyStatus: 'ready',
          messages: [{ role: 'user', content: 'hi', timestamp: 1 } as never],
          hasMore: false,
          streamingMsg: null,
          progress: null,
          taskPlan: null,
          sending: false,
          streaming: false,
        },
      },
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <ElectronMenuListener />
          <LocationProbe />
        </MemoryRouter>,
      );
    });

    await act(async () => onCloseActiveCb?.({}));
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/chat/new');
    expect(container.querySelector('[data-testid="force"]')?.textContent).toBe('true');
    expect(document.activeElement).toBe(container.querySelector('[role="textbox"]'));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('closes the window (without quitting) when already in a new empty draft conversation', async () => {
    useChatSessionStore.setState({
      sessions: {
        'draft-1': {
          name: null,
          model: 'test',
          localDraft: true,
          thinkingLevel: 'off',
          reasoningLevel: 'off',
          modelSupportsThinking: false,
          effectiveWorkspacePath: '',
          workspaceSource: 'agent_workspace',
          userContextMode: 'enabled',
          historyStatus: 'ready',
          messages: [],
          hasMore: false,
          streamingMsg: null,
          progress: null,
          taskPlan: null,
          sending: false,
          streaming: false,
        },
      },
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/draft-1']}>
          <ElectronMenuListener />
          <LocationProbe />
        </MemoryRouter>,
      );
    });

    await act(async () => onCloseActiveCb?.({}));
    expect(invokeMock).toHaveBeenCalledWith('window.close');
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/chat/draft-1');
  });

  it('focuses composer without re-navigating when Cmd+N is pressed on a new empty chat', async () => {
    useChatSessionStore.setState({
      sessions: {
        'draft-1': {
          name: null,
          model: 'test',
          localDraft: true,
          thinkingLevel: 'off',
          reasoningLevel: 'off',
          modelSupportsThinking: false,
          effectiveWorkspacePath: '',
          workspaceSource: 'agent_workspace',
          userContextMode: 'enabled',
          historyStatus: 'ready',
          messages: [],
          hasMore: false,
          streamingMsg: null,
          progress: null,
          taskPlan: null,
          sending: false,
          streaming: false,
        },
      },
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/draft-1']}>
          <ElectronMenuListener />
          <LocationProbe />
        </MemoryRouter>,
      );
    });

    await act(async () => onNavigateCb?.('/chat/new'));
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/chat/draft-1');
    expect(document.activeElement).toBe(container.querySelector('[role="textbox"]'));
  });

  it('navigates history via two-finger swipe, mouse side buttons, and IPC while clamping to history bounds', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <ElectronMenuListener />
          <LocationProbe />
        </MemoryRouter>,
      );
    });

    // At index 0, back navigation does nothing.
    await act(async () => onHistoryNavigateCb?.(-1));
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/assistant');

    // Push a second route -> now back is available.
    await act(async () => onNavigateCb?.('/notes'));
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/notes');

    // Two-finger horizontal swipe right goes back to /assistant and shows indicator.
    await act(async () => {
      window.dispatchEvent(new WheelEvent('wheel', { deltaX: -36, deltaY: 0, deltaMode: 0 }));
    });
    expect(container.querySelector('[data-testid="electron-swipe-nav-indicator"]')?.getAttribute('data-direction')).toBe('back');

    await act(async () => {
      window.dispatchEvent(new WheelEvent('wheel', { deltaX: -36, deltaY: 0, deltaMode: 0 }));
      window.dispatchEvent(new WheelEvent('wheel', { deltaX: -36, deltaY: 0, deltaMode: 0 }));
    });
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/assistant');

    // Mouse Forward side button (button 4) goes forward to /notes.
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 4, cancelable: true }));
    });
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/notes');

    // Mouse Back side button (button 3) returns to /assistant.
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 3, cancelable: true }));
    });
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/assistant');

    // Main-process IPC forward navigation returns to /notes.
    await act(async () => onHistoryNavigateCb?.(1));
    expect(container.querySelector('[data-testid="path"]')?.textContent).toBe('/notes');
  });
});
