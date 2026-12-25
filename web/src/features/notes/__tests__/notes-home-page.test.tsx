// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import { listNoteProjects, listNotes, listNoteTags } from '../notes-api';
import { NotesHomePage } from '../notes-home-page';
import { useVoicePlayerStore } from '../voice-player-store';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../notes-api', () => ({
  createNote: vi.fn(),
  deleteNote: vi.fn(),
  listNoteProjects: vi.fn().mockResolvedValue({ items: [] }),
  listNotes: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  listNoteTags: vi.fn().mockResolvedValue({ items: [] }),
  updateNote: vi.fn(),
}));

vi.mock('../note-detail-panel', () => ({
  NoteDetailPanel: ({ leadingHeaderAction }: { leadingHeaderAction?: React.ReactNode }) => (
    <div data-testid="note-detail-panel">
      <div data-testid="note-detail-leading-action">{leadingHeaderAction}</div>
    </div>
  ),
}));

vi.mock('../notes-home-composer', () => ({
  NotesHomeComposer: () => null,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(listNoteProjects).mockResolvedValue({ items: [] });
  vi.mocked(listNotes).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(listNoteTags).mockResolvedValue({ items: [] });
  useVoicePlayerStore.setState({
    noteId: null,
    attachmentId: null,
    playing: false,
    loading: false,
    currentTime: 0,
    duration: 0,
  });
  useGatewayStore.setState({ conversationId: 'test-token' });
  useLocaleStore.setState({ language: 'zh' });
  usePageHeaderStore.getState().clearPageHeader();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  usePageHeaderStore.getState().clearPageHeader();
});

async function renderNotesHome(selectedNoteId?: string, search = '') {
  const initialPath = selectedNoteId ? `/notes/${selectedNoteId}${search}` : `/notes${search}`;
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/notes" element={<NotesHomePage selectedNoteId={selectedNoteId} />} />
            <Route path="/notes/:noteId" element={<NotesHomePage selectedNoteId={selectedNoteId} />} />
          </Routes>
        </MemoryRouter>
      </SWRConfig>,
    );
    await Promise.resolve();
  });
}

describe('NotesHomePage two-column layout and unified filtering', () => {
  it('uses a full-bleed two-column layout without the legacy Views sidebar rail', async () => {
    await renderNotesHome();

    expect(usePageHeaderStore.getState().startExtra).toBeNull();
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('button[aria-label="收起分类侧栏"]')).toBeNull();
    expect(container.querySelector('button[aria-label="展开分类侧栏"]')).toBeNull();
    expect(container.firstElementChild?.className).not.toContain('workbench-content-width');
    expect(container.querySelector('button[aria-label="筛选笔记"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="收起笔记列表"]')).not.toBeNull();
  });

  it('collapses and expands the left notes list column with transition classes and header restore button', async () => {
    await renderNotesHome();

    const collapseBtn = container.querySelector<HTMLButtonElement>('button[aria-label="收起笔记列表"]');
    expect(collapseBtn).not.toBeNull();
    const listColumn = collapseBtn?.closest<HTMLElement>('[style*="--notes-stream-w"]');
    expect(listColumn?.className).toContain('lg:transition-[width,opacity,visibility]');
    expect(listColumn?.getAttribute('data-stream-collapsed')).toBeNull();
    expect(usePageHeaderStore.getState().startExtra).toBeNull();

    await act(async () => {
      collapseBtn?.click();
      await Promise.resolve();
    });

    expect(listColumn?.getAttribute('data-stream-collapsed')).toBe('true');
    expect(listColumn?.className).toContain('lg:w-0');
    expect(listColumn?.className).toContain('lg:invisible');
    expect(window.localStorage.getItem('xopc.notes.homeStreamCollapsed')).toBe('true');
    expect(usePageHeaderStore.getState().startExtra).not.toBeNull();

    // When a note is selected while collapsed, the expand control is forwarded to NoteDetailPanel.
    await renderNotesHome('n-1');
    const detailExpandBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="note-detail-leading-action"] button[aria-label="展开笔记列表"]',
    );
    expect(detailExpandBtn).not.toBeNull();

    await act(async () => {
      detailExpandBtn?.click();
      await Promise.resolve();
    });

    expect(window.localStorage.getItem('xopc.notes.homeStreamCollapsed')).toBe('false');
    expect(
      container.querySelector('[data-testid="note-detail-leading-action"] button[aria-label="展开笔记列表"]'),
    ).toBeNull();
  });

  it('filters by view, project, and tag from the filter popover and renders removable active filter chips', async () => {
    vi.mocked(listNoteProjects).mockResolvedValue({
      items: [
        { id: 'p1', name: 'today-cloud', noteCount: 1, updatedAt: Date.now() },
        { id: 'p2', name: 'agent-browser', noteCount: 0, updatedAt: Date.now() },
        { id: 'p3', name: 'scratchpad', noteCount: 0, updatedAt: Date.now() },
      ],
    });
    vi.mocked(listNoteTags).mockResolvedValue({
      items: [
        { tag: '11127', noteCount: 1, updatedAt: Date.now() },
        { tag: '11356', noteCount: 1, updatedAt: Date.now() },
      ],
    });

    await renderNotesHome();

    const filterTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="筛选笔记"]');
    expect(filterTrigger).not.toBeNull();

    await act(async () => {
      filterTrigger?.click();
      await Promise.resolve();
    });

    const popover = document.body.querySelector<HTMLElement>('[aria-label="笔记筛选"]');
    expect(popover).not.toBeNull();
    // Active project is visible; empty projects are tucked behind the disclosure toggle.
    expect(popover?.textContent).toContain('today-cloud');
    expect(popover?.textContent).not.toContain('agent-browser');
    expect(popover?.textContent).toContain('更多项目 (2)');
    expect(popover?.textContent).toContain('#11127');

    // Expand more projects to reveal empty projects.
    const moreProjectsButton = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('更多项目'),
    );
    await act(async () => {
      moreProjectsButton?.click();
      await Promise.resolve();
    });
    expect(popover?.textContent).toContain('agent-browser');

    // Combine pinned view + project + tag filters.
    const pinnedBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.trim() === '已置顶',
    );
    const projectBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('today-cloud'),
    );
    const tagBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('#11127'),
    );

    await act(async () => {
      pinnedBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      projectBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      tagBtn?.click();
      await Promise.resolve();
    });

    expect(filterTrigger?.textContent).toContain('3');
    expect(container.querySelector('[aria-label="当前筛选条件"]')?.textContent).toContain('已置顶');
    expect(container.querySelector('[aria-label="当前筛选条件"]')?.textContent).toContain('today-cloud');
    expect(container.querySelector('[aria-label="当前筛选条件"]')?.textContent).toContain('#11127');

    const lastCall = vi.mocked(listNotes).mock.calls.at(-1)?.[0];
    expect(lastCall).toMatchObject({
      pinned: true,
      projectId: 'p1',
      tag: '11127',
    });

    // Removing one chip keeps the other active filters intact.
    const removeTagChip = container.querySelector<HTMLButtonElement>('button[aria-label="移除标签筛选：#11127"]');
    await act(async () => {
      removeTagChip?.click();
      await Promise.resolve();
    });
    expect(filterTrigger?.textContent).toContain('2');
    expect(container.querySelector('[aria-label="当前筛选条件"]')?.textContent).not.toContain('#11127');
  });

  it('shows active tag chip and count when initialized with a URL tag filter', async () => {
    vi.mocked(listNoteTags).mockResolvedValue({
      items: [{ tag: 'focus', noteCount: 3, updatedAt: Date.now() }],
    });

    await renderNotesHome(undefined, '?tag=focus');

    const activeBar = container.querySelector('[aria-label="当前筛选条件"]');
    expect(activeBar).not.toBeNull();
    expect(activeBar?.textContent).toContain('#focus');
    expect(container.querySelector('button[aria-label="筛选笔记"]')?.textContent).toContain('1');
  });

  it('renders voice notes with compact duration instead of inline players at rest and omits single-page footer', async () => {
    const now = Date.now();
    vi.mocked(listNotes).mockResolvedValue({
      items: [
        {
          id: 'v1',
          title: '录音笔记',
          snippet: '',
          kind: 'voice',
          status: 'inbox',
          pinned: false,
          tags: ['11127'],
          voiceAttachmentId: 'att-1',
          voiceDurationSec: 1670,
          createdAt: now - 3600_000,
          updatedAt: now - 3600_000,
        },
      ],
      total: 1,
    });

    await renderNotesHome();

    const listText = container.querySelector('ul')?.textContent ?? '';
    expect(listText).toContain('27:50');
    expect(listText).not.toContain('音频记录');
    expect(container.querySelector('button[aria-label="Play"]')).toBeNull();
    // Single-page list does not render a redundant pagination footer.
    expect(container.querySelector('button[aria-label="上一页"]')).toBeNull();
    expect(container.querySelector('button[aria-label="下一页"]')).toBeNull();

    // When playback becomes active for that note, inline mini-player appears.
    await act(async () => {
      useVoicePlayerStore.setState({
        noteId: 'v1',
        attachmentId: 'att-1',
        playing: true,
        loading: false,
        currentTime: 12,
        duration: 1670,
      });
    });
    expect(container.querySelector('button[aria-label="Pause"]')).not.toBeNull();
  });
});
