// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/side-chat/side-chat-column', () => ({
  SideChatColumn: ({ visible }: { visible?: boolean }) => (
    <div id="app-side-chat-panel" hidden={!visible}>
      <textarea data-testid="sidechat-input" />
    </div>
  ),
}));
vi.mock('@/features/workspace/workspace-file-preview-dialog', () => ({
  WorkspaceFilePreviewPanel: ({ filePath }: { filePath: string | null }) => (
    <div data-testid="file-preview">{filePath}</div>
  ),
}));

import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import {
  dispatchCloseActiveShortcut,
  installActiveRegionTracker,
  resetActiveRegionTrackerForTests,
} from '@/lib/close-active-shortcut';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let stopTracker: (() => void) | null = null;

beforeEach(() => {
  useRightWorkspaceStore.getState().reset();
  useRightWorkspaceStore.getState().setScope('conv-1');
  resetActiveRegionTrackerForTests();
  stopTracker = installActiveRegionTracker();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  stopTracker?.();
  stopTracker = null;
  act(() => root.unmount());
  container.remove();
  resetActiveRegionTrackerForTests();
});

describe('RightWorkspace Cmd+W and tab shortcuts', () => {
  it('closes the active right-workspace tab when focus is inside right workspace, and ignores when focus is in main chat', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <div id="app-main-content">
            <textarea data-testid="main-composer" />
          </div>
          <RightWorkspace scope="conv-1" enabled />
        </MemoryRouter>,
      );
    });

    let firstTab = '';
    let secondTab = '';
    await act(async () => {
      firstTab = useRightWorkspaceStore.getState().openTools('conv-1');
      secondTab = useRightWorkspaceStore.getState().openTools('conv-1');
    });
    expect(useRightWorkspaceStore.getState().panes['conv-1'].tabs).toHaveLength(2);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].activeId).toBe(secondTab);

    // Focus in main chat -> RightWorkspace should NOT claim Cmd+W.
    const mainComposer = container.querySelector<HTMLTextAreaElement>('[data-testid="main-composer"]')!;
    act(() => mainComposer.focus());
    let claimed = false;
    await act(async () => {
      claimed = dispatchCloseActiveShortcut();
    });
    expect(claimed).toBe(false);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].tabs).toHaveLength(2);

    // Focus inside RightWorkspace -> first Cmd+W closes active tab, second closes remaining tab.
    const tabButton = container.querySelector<HTMLButtonElement>(`#workspace-tab-${secondTab}`)!;
    act(() => tabButton.focus());
    await act(async () => {
      claimed = dispatchCloseActiveShortcut();
    });
    expect(claimed).toBe(true);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].tabs).toHaveLength(1);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].activeId).toBe(firstTab);

    // Even if focus drops to document.body after tab unmount, region stays right-workspace for repeated Cmd+W.
    act(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await act(async () => {
      claimed = dispatchCloseActiveShortcut();
    });
    expect(claimed).toBe(true);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].tabs).toHaveLength(0);
    expect(useRightWorkspaceStore.getState().panes['conv-1'].open).toBe(false);
  });

  it('dispatches workspace-close-sidechat when Cmd+W is triggered inside a sidechat tab', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <RightWorkspace scope="conv-1" enabled />
        </MemoryRouter>,
      );
    });

    await act(async () => {
      useRightWorkspaceStore.getState().addSideChat('side-42', 'Side chat', 'conv-1', true);
    });

    const sideChatCloseListener = vi.fn();
    window.addEventListener('workspace-close-sidechat', sideChatCloseListener);
    try {
      const panel = container.querySelector<HTMLElement>('#app-workspace-panel')!;
      act(() => panel.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      let claimed = false;
      await act(async () => {
        claimed = dispatchCloseActiveShortcut();
      });
      expect(claimed).toBe(true);
      expect(sideChatCloseListener).toHaveBeenCalledTimes(1);
      expect((sideChatCloseListener.mock.calls[0][0] as CustomEvent).detail).toBe('side-42');
    } finally {
      window.removeEventListener('workspace-close-sidechat', sideChatCloseListener);
    }
  });

  it('cycles right-workspace tabs with Cmd+Shift+[ and Cmd+Shift+] on macOS', async () => {
    (window as unknown as { electronAPI?: unknown }).electronAPI = { platform: 'darwin' };
    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/chat/conv-1']}>
            <RightWorkspace scope="conv-1" enabled />
          </MemoryRouter>,
        );
      });

      let firstTab = '';
      let secondTab = '';
      await act(async () => {
        firstTab = useRightWorkspaceStore.getState().openTools('conv-1');
        secondTab = useRightWorkspaceStore.getState().openTools('conv-1');
      });
      expect(useRightWorkspaceStore.getState().panes['conv-1'].activeId).toBe(secondTab);

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(useRightWorkspaceStore.getState().panes['conv-1'].activeId).toBe(firstTab);

      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: '}', code: 'BracketRight', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(useRightWorkspaceStore.getState().panes['conv-1'].activeId).toBe(secondTab);
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });
});
