// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/preview-runtime/preview-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/preview-runtime/preview-runtime')>(),
  PreviewRuntimeView: () => null,
}));
vi.mock('@/features/sessions/session-api', () => ({
  getSessionDetail: vi.fn().mockResolvedValue({ projectId: 'project-a', routing: { agentId: 'agent-a' } }),
}));
vi.mock('@/features/preview-runtime/use-workspace-preview-state', () => ({
  useWorkspacePreviewState: () => ({
    descriptor: {
      id: 'workspace-file', fileName: 'report.html', type: 'html', mimeType: 'text/html',
      context: 'workspace', source: { kind: 'workspace', path: 'report.html' },
    },
    loading: false, loadError: null, textContent: '<h1>Report</h1>', binaryBuffer: null,
    fileResourceId: 'file-a', mtimeMs: null, saveStatus: 'idle', canDownload: true,
    sourceEditMode: false,
    recommendedOpenWithApps: [], recentOpenWithApps: [],
    setSourceEditMode: vi.fn(), onDownload: vi.fn(),
    createAttachmentFile: async () => new File(['<h1>Report</h1>'], 'report.html', { type: 'text/html' }),
  }),
}));

import { AttachmentPreviewDialog } from '@/features/chat/attachments/attachment-preview-dialog';
import { takeComposerAttachmentHandoff, resetComposerAttachmentHandoffsForTests } from '@/features/chat/composer/composer-attachment-handoff';
import { FilePreview } from '@/features/preview-runtime/file-preview';
import { WorkspaceTreeControlContext } from '@/features/right-workspace/workspace-context';
import { getSessionDetail } from '@/features/sessions/session-api';
import { WorkspaceFilePreviewPanel } from '@/features/workspace/workspace-file-preview-dialog';
import { SharePreviewPage } from '@/pages/share-preview-page';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

function LocationProbe() {
  const location = useLocation();
  return <output data-location>{JSON.stringify(location)}</output>;
}

describe('common file preview header', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => input.endsWith('/meta')
      ? new Response(JSON.stringify({
        kind: 'file', fileName: 'report.html', fileSize: 15, mimeType: 'text/html',
        expiresAt: '2026-10-01T00:00:00Z', valid: true,
      }))
      : new Response('<h1>Report</h1>')));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetComposerAttachmentHandoffsForTests();
    vi.unstubAllGlobals();
  });

  it.each(['en', 'zh'] as const)('keeps the same HTML action order across workspace, attachment and public share (%s)', async (language) => {
    useLocaleStore.setState({ language });
    const labels = messages(language).workspace;
    const entries = [
      { name: 'workspace', editable: true, canChat: true, element: <WorkspaceFilePreviewPanel filePath="report.html" projectId="project-a" onClose={vi.fn()} /> },
      { name: 'attachment', editable: false, canChat: true, element: <AttachmentPreviewDialog open conversationId="session-a" attachment={{
        name: 'report.html', mimeType: 'text/html', data: btoa('<h1>Report</h1>'), uri: 'media://outbound/report.html',
      }} onClose={vi.fn()} /> },
      { name: 'share', editable: false, canChat: false, element: <Routes><Route path="/share/:token" element={<SharePreviewPage />} /></Routes> },
    ];
    for (const entry of entries) {
      await act(async () => root.render(<MemoryRouter key={entry.name} initialEntries={['/share/token-a']}>{entry.element}</MemoryRouter>));
      expect(document.querySelector('h2[title="report.html"]')).toBeNull();
      const row = document.querySelector('[data-workspace-toolbar]')!.firstElementChild!;
      const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')];
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        labels.expandPreview, labels.moreActions, labels.close,
      ]);
      await act(async () => buttons.find(button => button.getAttribute('aria-label') === labels.moreActions)!.click());
      const menuItems = [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
      expect(menuItems.some(item => item.textContent === labels.expandPreview || item.textContent === labels.collapsePreview)).toBe(false);
      expect(menuItems.find((item) => item.textContent === labels.edit)?.disabled).toBe(!entry.editable);
      expect(menuItems.find((item) => item.textContent === labels.editInNewChat)?.disabled).toBe(!entry.canChat);
      expect(menuItems.find((item) => item.textContent === labels.shareLink)?.disabled).toBe(false);
      expect([...document.querySelectorAll('[role="menuitem"]')].filter((item) => item.textContent === labels.download)).toHaveLength(1);
      if (entry.name === 'share') {
        expect(document.querySelector('a[role="menuitem"]')?.getAttribute('href')).toContain('/s/token-a?inline=1');
      }
    }
  });

  it.each(['workspace', 'attachment'] as const)('expands %s only inside the content surface and leaves navigation usable', async (entry) => {
    useLocaleStore.setState({ language: 'en' });
    const navigate = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <nav><button onClick={navigate}>Navigation</button></nav>
      <div className="app-main-surface relative">
        {entry === 'workspace' ? <WorkspaceFilePreviewPanel filePath="report.html" projectId="project-a" onClose={vi.fn()} />
          : <AttachmentPreviewDialog embedded open conversationId="session-a" attachment={{ name: 'report.html', mimeType: 'text/html', data: btoa('<h1>Report</h1>') }} onClose={vi.fn()} />}
      </div>
    </MemoryRouter>));
    const labels = messages('en').workspace;
    const expand = container.querySelector<HTMLButtonElement>(`button[aria-label="${labels.expandPreview}"]`)!;
    expect(expand.textContent).toBe('');
    expect(expand.querySelector('svg')).not.toBeNull();
    expect(expand.disabled).toBe(false);
    await act(async () => expand.click());
    const expanded = container.querySelector<HTMLElement>('[data-file-preview-expanded]')!;
    expect(expanded).not.toBeNull();
    expect(expanded.parentElement).toBe(container.querySelector('.app-main-surface'));
    expect(expanded.classList.contains('absolute')).toBe(true);
    expect(expanded.classList.contains('w-screen')).toBe(false);
    expect(expanded.contains(container.querySelector('nav'))).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('nav button')!.click());
    expect(navigate).toHaveBeenCalledOnce();
    const collapse = container.querySelector<HTMLButtonElement>(`button[aria-label="${labels.collapsePreview}"]`)!;
    expect(collapse.textContent).toBe('');
    await act(async () => collapse.click());
    expect(container.querySelector('[data-file-preview-expanded]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${labels.expandPreview}"]`)!.click());
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })));
    expect(container.querySelector('[data-file-preview-expanded]')).toBeNull();
    expect(container.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  });

  it('keeps an expanded artifact preview inside its own modal surface', async () => {
    useLocaleStore.setState({ language: 'en' });
    await act(async () => root.render(<MemoryRouter>
      <div className="app-main-surface" data-shell-surface />
      <div role="dialog" className="app-main-surface relative" data-dialog-surface>
        <WorkspaceFilePreviewPanel filePath="report.html" projectId="project-a" onClose={vi.fn()} />
      </div>
    </MemoryRouter>));
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${messages('en').workspace.expandPreview}"]`)!.click());
    expect(container.querySelector('[data-file-preview-expanded]')?.parentElement).toBe(container.querySelector('[data-dialog-surface]'));
    expect(container.querySelector('[data-shell-surface]')?.querySelector('[data-file-preview-expanded]')).toBeNull();
  });

  it('keeps only tree and more actions when the workspace owns fullscreen', async () => {
    useLocaleStore.setState({ language: 'en' });
    const toggleTree = vi.fn();
    const openFile = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <WorkspaceTreeControlContext.Provider value={{ button: null, label: 'Hide file tree', active: true, onToggle: toggleTree }}>
        <FilePreview language="en"
          descriptor={{ id: 'nested-file', context: 'workspace', fileName: 'browser.ts', mimeType: 'text/typescript', type: 'code', source: { kind: 'workspace', path: 'project/src/browser.ts' } }}
          loading={false} loadError={null} textContent="export {};" binaryBuffer={null}
          actions={{ canDownload: true, onDownload: vi.fn() }}
          header={{ expanded: false, hideClose: true, hideExpand: true, onClose: vi.fn(), openWithSystemApp: { onClick: openFile } }}
        />
      </WorkspaceTreeControlContext.Provider>
    </MemoryRouter>));
    expect(container.querySelector('[title="project/src/browser.ts"]')).toBeNull();
    const labels = messages('en').workspace;
    const toolbar = container.querySelector('[data-workspace-toolbar]')!;
    expect([...toolbar.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')))
      .toEqual(['Hide file tree', labels.moreActions]);
    expect(toolbar.textContent).not.toContain('browser.ts');
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Hide file tree"]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[role="menu"]')).toBeNull();
    await act(async () => toggle.click());
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${labels.moreActions}"]`)!.click());
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === labels.openSystemApp)!.click());
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(toggleTree).toHaveBeenCalledOnce();
    expect(openFile).toHaveBeenCalledOnce();
  });

  it('uses the common chat action to hand off the file and its source project', async () => {
    useLocaleStore.setState({ language: 'en' });
    const file = new File(['original bytes'], 'report.html', { type: 'text/html' });
    const onClose = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <FilePreview
        language="en"
        descriptor={{ id: 'attachment-a', context: 'attachment', fileName: file.name, mimeType: file.type, type: 'html', source: { kind: 'inline' } }}
        loading={false} loadError={null} textContent="original bytes" binaryBuffer={null}
        actions={{ canDownload: true, onDownload: vi.fn() }}
        header={{ expanded: false, onClose }}
        chat={{ createFile: async () => file, conversationId: 'source-session' }}
      />
      <LocationProbe />
    </MemoryRouter>));
    await act(async () => document.querySelector<HTMLButtonElement>(`[aria-label="${messages('en').workspace.moreActions}"]`)?.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
      .find((item) => item.textContent === messages('en').workspace.editInNewChat)?.click());
    const location = JSON.parse(container.querySelector('[data-location]')!.textContent) as { pathname: string; search: string; state: { agentId: string } };
    expect(location.pathname).toBe('/chat/new');
    const params = new URLSearchParams(location.search);
    expect(params.get('projectId')).toBe('project-a');
    expect(takeComposerAttachmentHandoff(params.get('attachmentHandoff')!)).toBe(file);
    expect(location.state.agentId).toBe('agent-a');
    expect(getSessionDetail).toHaveBeenCalledWith('source-session');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('uses floating top-right pills with a top fade and tucks file metadata into the menu when embedded in a tabbed workspace', async () => {
    useLocaleStore.setState({ language: 'en' });
    const onToggleEdit = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <FilePreview
        language="en"
        descriptor={{ id: 'tab-doc', context: 'workspace', fileName: 'LICENSING.md', mimeType: 'text/markdown', type: 'markdown', source: { kind: 'workspace', path: 'docs/LICENSING.md' } }}
        loading={false}
        loadError={null}
        textContent="# License"
        binaryBuffer={null}
        actions={{ canDownload: true, onDownload: vi.fn() }}
        header={{
          expanded: false,
          hideClose: true,
          hideExpand: true,
          onClose: vi.fn(),
          subtitle: <span>Last modified: 2026-10-30 09:00</span>,
          status: <span>Saving…</span>,
          edit: { active: false, onToggle: onToggleEdit },
        }}
      />
    </MemoryRouter>));

    const labels = messages('en').workspace;
    const toolbar = container.querySelector<HTMLElement>('[data-workspace-toolbar="floating"]')!;
    expect(toolbar).not.toBeNull();
    expect(toolbar.classList.contains('absolute')).toBe(true);
    expect(container.querySelector('.file-preview-top-fade')).not.toBeNull();
    // Passive metadata is not taking a dedicated row above the document.
    expect(container.textContent).not.toContain('Last modified: 2026-10-30 09:00');
    // Active status and primary Edit action stay directly reachable in the floating cluster.
    expect(toolbar.textContent).toContain('Saving…');
    const editButton = toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${labels.edit}"]`)!;
    expect(editButton).not.toBeNull();
    await act(async () => editButton.click());
    expect(onToggleEdit).toHaveBeenCalledOnce();

    // Opening More reveals the file path and passive metadata header inside the menu.
    await act(async () => toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${labels.moreActions}"]`)!.click());
    const meta = container.querySelector('[data-file-preview-menu-meta]')!;
    expect(meta).not.toBeNull();
    expect(meta.textContent).toContain('docs/LICENSING.md');
    expect(meta.textContent).toContain('Last modified: 2026-10-30 09:00');
  });

  it.each([
    { type: 'spreadsheet' as const, fileName: 'sales.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    { type: 'unsupported' as const, fileName: 'archive.bin', mimeType: 'application/octet-stream' },
  ])('uses a non-floating compact toolbar for tabbed $type previews so actions stay reachable above top chrome', async ({ type, fileName, mimeType }) => {
    useLocaleStore.setState({ language: 'en' });
    const onDownload = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <FilePreview
        language="en"
        descriptor={{ id: `tab-${type}`, context: 'workspace', fileName, mimeType, type, source: { kind: 'workspace', path: `reports/${fileName}` } }}
        loading={false}
        loadError={null}
        textContent={null}
        binaryBuffer={new ArrayBuffer(4)}
        actions={{ canDownload: true, onDownload }}
        header={{
          expanded: false,
          hideClose: true,
          hideExpand: true,
          onClose: vi.fn(),
        }}
      />
    </MemoryRouter>));

    const labels = messages('en').workspace;
    expect(container.querySelector('[data-workspace-toolbar="floating"]')).toBeNull();
    expect(container.querySelector('.file-preview-top-fade')).toBeNull();
    const toolbar = container.querySelector<HTMLElement>('[data-workspace-toolbar=""]')!;
    expect(toolbar).not.toBeNull();
    const moreButton = toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${labels.moreActions}"]`)!;
    expect(moreButton).not.toBeNull();

    await act(async () => moreButton.click());
    const downloadItem = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === labels.download);
    expect(downloadItem).toBeDefined();
    expect(downloadItem?.disabled).toBe(false);
    await act(async () => downloadItem!.click());
    expect(onDownload).toHaveBeenCalledOnce();
  });
});
