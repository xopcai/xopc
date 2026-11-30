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

vi.mock('@/features/discussions/discussion-draft-store', () => ({
  listDiscussionDrafts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/features/discussions/meeting-import-button', () => ({
  MeetingImportButton: () => null,
}));

vi.mock('../note-detail-panel', () => ({
  NoteDetailPanel: () => <div data-testid="note-detail-panel" />,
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

describe('NotesHomePage navigation rail toggle layout', () => {
  it('omits the rail toggle from the page header and toggles the rail from the notes pane', async () => {
    await renderNotesHome();

    expect(usePageHeaderStore.getState().startExtra).toBeNull();

    const collapseButton = container.querySelector<HTMLButtonElement>('button[aria-label="收起分类侧栏"]');
    expect(collapseButton).not.toBeNull();
    expect(container.querySelector('button[aria-label="展开分类侧栏"]')).toBeNull();

    act(() => {
      collapseButton?.click();
    });

    expect(usePageHeaderStore.getState().startExtra).toBeNull();
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('button[aria-label="收起分类侧栏"]')).toBeNull();

    const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="展开分类侧栏"]');
    expect(expandButton).not.toBeNull();

    act(() => {
      expandButton?.click();
    });

    expect(usePageHeaderStore.getState().startExtra).toBeNull();
    expect(container.querySelector('aside')).not.toBeNull();
    expect(container.querySelector('button[aria-label="收起分类侧栏"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="展开分类侧栏"]')).toBeNull();
  });

  it('collapses rail tags by default and tucks empty projects behind a disclosure toggle', async () => {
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

    const aside = container.querySelector('aside');
    expect(aside).not.toBeNull();
    // Active project is visible; empty projects are hidden behind disclosure.
    expect(aside?.textContent).toContain('today-cloud');
    expect(aside?.textContent).not.toContain('agent-browser');
    expect(aside?.textContent).toContain('更多项目 (2)');

    // Tags section is collapsed by default.
    expect(container.querySelector('#notes-rail-tags')).toBeNull();
    const tagsToggle = Array.from(aside?.querySelectorAll('button') ?? []).find(
      (btn) => btn.getAttribute('aria-controls') === 'notes-rail-tags',
    );
    expect(tagsToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      tagsToggle?.click();
    });
    expect(container.querySelector('#notes-rail-tags')).not.toBeNull();
    expect(container.querySelector('#notes-rail-tags')?.textContent).toContain('#11127');

    // Expanding more projects reveals empty projects.
    const moreProjectsButton = Array.from(aside?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('更多项目'),
    );
    act(() => {
      moreProjectsButton?.click();
    });
    expect(aside?.textContent).toContain('agent-browser');
  });

  it('auto-expands rail tags when a tag filter is active in the URL', async () => {
    vi.mocked(listNoteTags).mockResolvedValue({
      items: [{ tag: 'focus', noteCount: 3, updatedAt: Date.now() }],
    });

    await renderNotesHome(undefined, '?tag=focus');

    expect(container.querySelector('#notes-rail-tags')).not.toBeNull();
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
