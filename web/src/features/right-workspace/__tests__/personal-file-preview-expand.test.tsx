// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/preview-runtime/preview-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/preview-runtime/preview-runtime')>(),
  PreviewRuntimeView: () => null,
}));
vi.mock('@/features/preview-runtime/use-workspace-preview-state', () => ({
  useWorkspacePreviewState: ({ filePath }: { filePath: string | null }) => ({
    descriptor: {
      id: `workspace:${filePath ?? 'none'}`,
      fileName: filePath?.split('/').pop() ?? 'report.md',
      type: 'markdown',
      mimeType: 'text/markdown',
      context: 'workspace',
      source: { kind: 'workspace', path: filePath ?? 'report.md' },
    },
    loading: false,
    loadError: null,
    textContent: '# Report',
    binaryBuffer: null,
    fileResourceId: `file:${filePath ?? 'none'}`,
    mtimeMs: null,
    saveStatus: 'idle',
    dirty: false,
    externalChange: false,
    canDownload: true,
    canOpenWithSystemApp: false,
    canChooseOpenWithApp: false,
    canRevealInFolder: false,
    sourceEditMode: false,
    recommendedOpenWithApps: [],
    recentOpenWithApps: [],
    setSourceEditMode: vi.fn(),
    onSourceChange: vi.fn(),
    flushSource: vi.fn().mockResolvedValue(true),
    refresh: vi.fn(),
    checkForUpdates: vi.fn(),
    onDownload: vi.fn(),
    onOpenWithSystemApp: vi.fn(),
    onChooseOpenWithApp: vi.fn(),
    onOpenWithRecentApp: vi.fn(),
    onRevealInFolder: vi.fn(),
    createAttachmentFile: async () => new File(['# Report'], 'report.md', { type: 'text/markdown' }),
  }),
}));
vi.mock('@/components/shell/workspace-column', () => ({
  WorkspaceColumn: ({ onCloseTree }: { onCloseTree?: () => void }) => (
    <aside data-workspace><button type="button" aria-label="Close file tree" onClick={onCloseTree} /></aside>
  ),
}));
vi.mock('@/features/personal-agent/personal-task-panel', () => ({
  PersonalTaskPanel: () => <div data-personal-task-panel />,
}));
vi.mock('@/features/phone/phone-live-api', () => ({
  phoneEnded: () => true,
  useConversationPhone: () => ({ data: undefined, isLoading: false, error: undefined }),
}));

import '@/features/chat/attachments/attachment-preview-dialog';
import '@/features/workspace/workspace-file-preview-dialog';
import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

describe('Personal Agent single-file preview expand', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useLocaleStore.setState({ language: 'en' });
    useRightWorkspaceStore.getState().reset();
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

  async function renderPersonalWorkspace(onDockedWidthChange?: (width: number) => void) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/personal']}>
          <div className="app-main-surface relative">
            <RightWorkspace scope="personal-1" enabled onDockedWidthChange={onDockedWidthChange} />
          </div>
        </MemoryRouter>,
      );
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[data-workspace-toolbar]')).not.toBeNull();
    });
  }

  it('expands and restores a single workspace file preview in-place without a duplicate tab bar', async () => {
    const onDockedWidthChange = vi.fn();
    useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'personal-1' }, 'personal-1');
    await renderPersonalWorkspace(onDockedWidthChange);

    const labels = messages('en').workspace;
    expect(container.querySelector('[data-workspace-tab-bar]')).toBeNull();
    const toolbar = container.querySelector('[data-workspace-toolbar]')!;
    expect([...toolbar.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual([
      'Show file tree', labels.expandPreview, labels.moreActions, labels.close,
    ]);
    expect(toolbar.querySelector('[data-personal-preview-tasks]')).toBeNull();
    const panel = container.querySelector<HTMLElement>('[data-right-workspace]')!;
    expect(panel.classList.contains('absolute')).toBe(false);
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(expect.any(Number));
    expect(onDockedWidthChange.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);

    // Click expand preview -> workspace expands cleanly inside .app-main-surface (no FilePreviewSurface portal)
    await act(async () => toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.expandPreview}"]`)!.click());
    expect(panel.classList.contains('absolute')).toBe(true);
    expect(panel.classList.contains('inset-0')).toBe(true);
    expect(container.querySelector('[data-file-preview-expanded]')).toBeNull();
    expect(container.querySelector('[data-workspace-tab-bar]')).toBeNull();
    expect(onDockedWidthChange).toHaveBeenLastCalledWith(0);
    expect(toolbar.querySelector('[data-personal-preview-tasks]')).not.toBeNull();
    const collapseButton = toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.collapsePreview}"]`)!;
    expect(collapseButton.getAttribute('aria-pressed')).toBe('true');

    // Click collapse -> restores docked split view
    await act(async () => collapseButton.click());
    expect(panel.classList.contains('absolute')).toBe(false);
    expect(toolbar.querySelector('[data-personal-preview-tasks]')).toBeNull();
    expect(onDockedWidthChange.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);

    // Expand again -> Escape restores split view
    await act(async () => toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.expandPreview}"]`)!.click());
    expect(panel.classList.contains('absolute')).toBe(true);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })));
    expect(panel.classList.contains('absolute')).toBe(false);

    // Closing while expanded resets expanded state so reopening starts un-expanded
    await act(async () => toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.expandPreview}"]`)!.click());
    expect(panel.classList.contains('absolute')).toBe(true);
    await act(async () => toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.close}"]`)!.click());
    await act(async () => {
      useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'personal-1' }, 'personal-1');
    });
    expect(container.querySelector<HTMLElement>('[data-right-workspace]')!.classList.contains('absolute')).toBe(false);
  });

  it('expands a single embedded attachment preview through RightWorkspace instead of a portal', async () => {
    useRightWorkspaceStore.getState().openFile({
      attachment: { name: 'report.html', mimeType: 'text/html', data: btoa('<h1>Report</h1>') },
      conversationId: 'personal-1',
    }, 'personal-1');
    await renderPersonalWorkspace();

    const labels = messages('en').workspace;
    expect(container.querySelector('[data-workspace-tab-bar]')).toBeNull();
    const toolbar = container.querySelector('[data-workspace-toolbar]')!;
    const expandButton = toolbar.querySelector<HTMLButtonElement>(`[aria-label="${labels.expandPreview}"]`)!;
    expect(expandButton).not.toBeNull();

    await act(async () => expandButton.click());
    const panel = container.querySelector<HTMLElement>('[data-right-workspace]')!;
    expect(panel.classList.contains('absolute')).toBe(true);
    expect(container.querySelector('[data-file-preview-expanded]')).toBeNull();
    expect(toolbar.querySelector('[data-personal-preview-tasks]')).not.toBeNull();
    expect(toolbar.querySelector(`[aria-label="${labels.collapsePreview}"]`)).not.toBeNull();
  });

  it('hides the expand toggle on narrow viewports while keeping Agent details in the single header', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(700);
    useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'personal-1' }, 'personal-1');
    await renderPersonalWorkspace();

    const labels = messages('en').workspace;
    expect(container.querySelector('[data-workspace-tab-bar]')).toBeNull();
    const toolbar = container.querySelector('[data-workspace-toolbar]')!;
    expect(toolbar.querySelector(`[aria-label="${labels.expandPreview}"]`)).toBeNull();
    expect(toolbar.querySelector('[data-personal-preview-tasks]')).not.toBeNull();
  });

  it('hands off expanded state to the workspace tab bar without duplicate expand buttons when a second file opens', async () => {
    const store = useRightWorkspaceStore.getState();
    const firstId = store.openFile({ path: 'first.md', conversationId: 'personal-1' }, 'personal-1');
    store.keepFileOpen(firstId);
    await renderPersonalWorkspace();

    const labels = messages('en').workspace;
    await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${labels.expandPreview}"]`)!.click());
    expect(container.querySelector<HTMLElement>('[data-right-workspace]')!.classList.contains('absolute')).toBe(true);

    await act(async () => {
      store.openFile({ path: 'second.md', conversationId: 'personal-1' }, 'personal-1');
      await Promise.resolve();
    });

    const tabBar = container.querySelector('[data-workspace-tab-bar]')!;
    expect(tabBar).not.toBeNull();
    expect(tabBar.querySelector('[aria-label="Restore workspace"]')).not.toBeNull();
    const toolbar = container.querySelector('[data-workspace-toolbar]')!;
    expect(toolbar.querySelector(`[aria-label="${labels.expandPreview}"]`)).toBeNull();
    expect(toolbar.querySelector(`[aria-label="${labels.collapsePreview}"]`)).toBeNull();
    expect(toolbar.querySelector(`[aria-label="${labels.close}"]`)).toBeNull();
  });
});
