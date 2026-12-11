// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/side-chat/side-chat-column', () => ({
  SideChatColumn: () => <div data-testid="side-chat-column" />,
}));
vi.mock('@/features/workspace/workspace-file-preview-dialog', () => ({
  WorkspaceFilePreviewPanel: () => <div data-testid="file-preview" />,
}));
vi.mock('@/components/shell/workspace-column', () => ({
  WorkspaceColumn: () => <div data-testid="workspace-tree" />,
}));

import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import { computeTabDropTarget } from '@/features/right-workspace/use-workspace-tab-drag';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';

function dispatchPointer(target: EventTarget, type: string, init: { clientX: number; button?: number; pointerId?: number }) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  target.dispatchEvent(event);
}

describe('computeTabDropTarget', () => {
  const rects = [
    { id: 't0', left: 0, width: 100 },
    { id: 't1', left: 104, width: 100 },
    { id: 't2', left: 208, width: 100 },
    { id: 't3', left: 312, width: 100 },
  ];

  it('returns null when pointer stays in the dragged tab own slot', () => {
    expect(computeTabDropTarget(rects, 't1', 150)).toBeNull();
    expect(computeTabDropTarget(rects, 't3', 350)).toBeNull();
    expect(computeTabDropTarget(rects, 't0', 20)).toBeNull();
  });

  it('resolves before and after insertion slots across sibling midpoints', () => {
    expect(computeTabDropTarget(rects, 't1', 20)).toEqual({ id: 't0', position: 'before' });
    expect(computeTabDropTarget(rects, 't1', 270)).toEqual({ id: 't3', position: 'before' });
    expect(computeTabDropTarget(rects, 't1', 390)).toEqual({ id: 't3', position: 'after' });
    expect(computeTabDropTarget(rects, 't3', 220)).toEqual({ id: 't2', position: 'before' });
  });
});

describe('RightWorkspace tab drag reordering', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useLocaleStore.setState({ language: 'zh' });
    useRightWorkspaceStore.getState().reset();
    useSideChatStore.getState().reset();
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  function mockTabRects(width = 100, gap = 4) {
    const nodes = [...container.querySelectorAll<HTMLElement>('[data-workspace-tab-id]')];
    nodes.forEach((node, index) => {
      const left = index * (width + gap);
      node.getBoundingClientRect = () => ({
        left,
        right: left + width,
        top: 0,
        bottom: 36,
        width,
        height: 36,
        x: left,
        y: 0,
        toJSON: () => ({}),
      });
    });
    return nodes;
  }

  async function renderTabs() {
    const store = useRightWorkspaceStore.getState();
    store.setScope('parent');
    store.addSideChat('s1', 'Side chat', 'parent');
    store.addSideChat('s2', 'Side chat', 'parent');
    const fileId = store.openFile({ path: 'notes.md' }, 'parent');
    store.keepFileOpen(fileId);
    store.addSideChat('s3', 'Side chat', 'parent');

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/parent']}>
          <RightWorkspace scope="parent" enabled />
        </MemoryRouter>,
      );
    });
    return fileId;
  }

  it('drags a side-chat tab across sibling tabs and reorders on release', async () => {
    const fileId = await renderTabs();
    const nodes = mockTabRects();
    expect(nodes.map((n) => n.dataset.workspaceTabId)).toEqual(['side:s1', 'side:s2', fileId, 'side:s3']);

    // Drag first tab (side:s1, left=0..100) past the midpoint of the last tab (side:s3, left=312..412).
    await act(async () => {
      dispatchPointer(nodes[0], 'pointerdown', { clientX: 40 });
    });
    await act(async () => {
      dispatchPointer(window, 'pointermove', { clientX: 390 });
    });

    expect(nodes[0].dataset.tabDragging).toBe('true');
    expect(container.querySelector('[data-browser-occluder]')).not.toBeNull();
    expect(nodes[3].querySelector('[data-tab-drop-indicator="after"]')).not.toBeNull();

    await act(async () => {
      dispatchPointer(window, 'pointerup', { clientX: 390 });
    });

    expect(useRightWorkspaceStore.getState().panes.parent.tabs.map((t) => t.id)).toEqual([
      'side:s2',
      fileId,
      'side:s3',
      'side:s1',
    ]);
    expect(useRightWorkspaceStore.getState().panes.parent.activeId).toBe('side:s3');
    expect(container.querySelector('[data-browser-occluder]')).toBeNull();
  });

  it('cancels tab drag on Escape without changing order and ignores pointerdown on the close button', async () => {
    const fileId = await renderTabs();
    const nodes = mockTabRects();

    // Pointerdown on close button must not initiate dragging.
    const closeBtn = nodes[0].querySelector<HTMLButtonElement>('[data-tab-close]')!;
    await act(async () => {
      dispatchPointer(closeBtn, 'pointerdown', { clientX: 90 });
      dispatchPointer(window, 'pointermove', { clientX: 350 });
    });
    expect(nodes[0].dataset.tabDragging).toBeUndefined();
    await act(async () => {
      dispatchPointer(window, 'pointerup', { clientX: 350 });
    });
    expect(useRightWorkspaceStore.getState().panes.parent.tabs.map((t) => t.id)).toEqual([
      'side:s1',
      'side:s2',
      fileId,
      'side:s3',
    ]);

    // Dragging then pressing Escape cancels the reorder.
    await act(async () => {
      dispatchPointer(nodes[0], 'pointerdown', { clientX: 40 });
      dispatchPointer(window, 'pointermove', { clientX: 390 });
    });
    expect(nodes[0].dataset.tabDragging).toBe('true');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(nodes[0].dataset.tabDragging).toBeUndefined();
    expect(useRightWorkspaceStore.getState().panes.parent.tabs.map((t) => t.id)).toEqual([
      'side:s1',
      'side:s2',
      fileId,
      'side:s3',
    ]);
  });

  it('supports keyboard Alt+ArrowLeft/ArrowRight tab reordering', async () => {
    const fileId = await renderTabs();
    const firstTabButton = container.querySelector<HTMLButtonElement>('#workspace-tab-side\\:s1')!;
    firstTabButton.focus();

    await act(async () => {
      firstTabButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
    });
    expect(useRightWorkspaceStore.getState().panes.parent.tabs.map((t) => t.id)).toEqual([
      'side:s2',
      'side:s1',
      fileId,
      'side:s3',
    ]);

    await act(async () => {
      firstTabButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
    });
    expect(useRightWorkspaceStore.getState().panes.parent.tabs.map((t) => t.id)).toEqual([
      'side:s1',
      'side:s2',
      fileId,
      'side:s3',
    ]);
  });
});
