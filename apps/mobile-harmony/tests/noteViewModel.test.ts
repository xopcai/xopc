import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    cachedList: vi.fn(),
    list: vi.fn(),
    detail: vi.fn(),
    updateMetadata: vi.fn(),
    removeRemote: vi.fn(),
    load: vi.fn(),
    initialize: vi.fn(),
    pending: vi.fn(),
    uuid: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
    create: vi.fn(),
    sync: vi.fn(),
    applyAiEdit: vi.fn(),
  };
});
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { warn: vi.fn() } }));
vi.mock('../entry/src/main/ets/repository/noteRepository.ets', () => ({ XopcNoteRepository: class {
  cachedList = mocks.cachedList;
  list = mocks.list;
  detail = mocks.detail;
  updateMetadata = mocks.updateMetadata;
  remove = mocks.removeRemote;
  create = mocks.create;
  sync = mocks.sync;
  applyAiEdit = mocks.applyAiEdit;
} }));
vi.mock('../entry/src/main/ets/service/noteDraftStore.ets', () => ({ XopcNoteDraftStore: class {
  initialize = mocks.initialize;
  pending = mocks.pending;
  load = mocks.load;
  save = mocks.save;
  remove = mocks.remove;
} }));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class {
  uuid = mocks.uuid;
} }));
vi.mock('../entry/src/main/ets/service/noteMedia.ets', () => ({ XopcNoteMediaService: class {} }));

import { XopcNoteViewModel } from '../entry/src/main/ets/viewmodel/noteViewModel.ets';

const page = (ids: string[]) => ({ items: ids.map((id) => ({ id, title: id, updatedAt: 10 })), hasMore: false });

describe('native notes list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.initialize.mockResolvedValue(undefined);
    mocks.pending.mockResolvedValue([]);
    mocks.list.mockResolvedValue(page(['first']));
    mocks.load.mockResolvedValue(undefined);
    mocks.save.mockResolvedValue(undefined);
    mocks.remove.mockResolvedValue(undefined);
    mocks.uuid.mockReturnValue("test-id");
    mocks.updateMetadata.mockResolvedValue({ id: 'first', title: 'first', markdown: '', updatedAt: 10 });
    mocks.removeRemote.mockResolvedValue(undefined);
    mocks.detail.mockResolvedValue({ id: 'recorded-note', title: 'Voice note', markdown: '', updatedAt: 10 });
  });

  it('starts the remote read while local drafts are initializing', async () => {
    let finishInitialization!: () => void;
    mocks.initialize.mockReturnValue(new Promise<void>((resolve) => { finishInitialization = resolve; }));
    const vm = new XopcNoteViewModel();
    const starting = vm.start({} as never);
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(vm.loading).toBe(true);
    finishInitialization();
    await starting;
    expect(vm.items.map((item) => item.id)).toEqual(['first']);
  });

  it('shows a cached unfiltered page before the refresh completes', async () => {
    mocks.cachedList.mockReturnValueOnce(page(['cached']));
    let finish!: (result: ReturnType<typeof page>) => void;
    mocks.list.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const vm = new XopcNoteViewModel();
    const loading = vm.start({} as never);
    expect(vm.items.map((item) => item.id)).toEqual(['cached']);
    expect(vm.loading).toBe(true);
    finish(page(['latest']));
    await loading;
    expect(vm.items.map((item) => item.id)).toEqual(['latest']);
  });

  it('keeps existing notes visible on refresh failure and replaces them after retry', async () => {
    const vm = new XopcNoteViewModel();
    await vm.start({} as never);
    mocks.list.mockRejectedValueOnce(new Error('OFFLINE'));
    await vm.list();
    expect(vm.items.map((item) => item.id)).toEqual(['first']);
    expect(vm.error).toBe('OFFLINE');
    mocks.list.mockResolvedValueOnce(page(['second']));
    await vm.list();
    expect(vm.items.map((item) => item.id)).toEqual(['second']);
    expect(vm.error).toBe('');
    expect(mocks.list).toHaveBeenCalledTimes(3);
  });

  it('paginates by remote rows even when local drafts and overlapping pages are visible', async () => {
    mocks.pending.mockResolvedValueOnce([{
      noteId: 'local:draft', title: 'Draft', markdown: 'Unsynced note', updatedAt: 10,
    }]);
    mocks.list.mockResolvedValueOnce({ ...page(['first']), hasMore: true });
    const vm = new XopcNoteViewModel();
    await vm.start({} as never);

    vm.search = 'not yet submitted';
    mocks.list.mockResolvedValueOnce({ ...page(['first', 'second']), hasMore: true });
    await Promise.all([vm.list(true), vm.list(true)]);
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.list).toHaveBeenLastCalledWith('', '', 1, '');

    mocks.list.mockResolvedValueOnce(page(['third']));
    await vm.list(true);
    expect(mocks.list).toHaveBeenLastCalledWith('', '', 3, '');
    expect(vm.items.map((item) => item.id)).toEqual(['local:draft', 'first', 'second', 'third']);
    expect(vm.hasMore).toBe(false);
  });

  it('restores the unfiltered list when search closes before the search response', async () => {
    const vm = new XopcNoteViewModel();
    await vm.start({} as never);
    let finishSearch!: (result: ReturnType<typeof page>) => void;
    mocks.list.mockReturnValueOnce(new Promise((resolve) => { finishSearch = resolve; }));
    vm.search = 'match';
    const searching = vm.list(false, true);
    expect(mocks.list).toHaveBeenLastCalledWith('match', '', 0, '');
    vm.search = '';
    await vm.list(false, true);
    finishSearch(page(['filtered']));
    await searching;
    expect(mocks.list).toHaveBeenLastCalledWith('', '', 0, '');
    expect(vm.items.map((item) => item.id)).toEqual(['first']);
    expect(vm.loading).toBe(false);
  });

  it('waits for draft initialization when navigation opens a recorded note during startup', async () => {
    let finishInitialization!: () => void;
    mocks.initialize.mockReturnValue(new Promise<void>((resolve) => { finishInitialization = resolve; }));
    const vm = new XopcNoteViewModel();
    const starting = vm.start({} as never, 'recorded-note');
    const opening = vm.open('recorded-note');
    expect(mocks.detail).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    finishInitialization();
    await Promise.all([starting, opening]);
    expect(vm.selected?.id).toBe('recorded-note');
    expect(mocks.load).toHaveBeenCalledWith('recorded-note');
  });

  it('opens the new note editor without fetching a list or creating an empty remote note', async () => {
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, '', '', 'project-1', false);
    vm.create();
    expect(vm.editing).toBe(true);
    expect(mocks.list).not.toHaveBeenCalled();
    await vm.closeEditor();
    expect(vm.editing).toBe(false);
    expect(vm.draft).toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('reopens an existing unsynced draft when its remote note cannot be fetched', async () => {
    mocks.load.mockResolvedValueOnce({
      noteId: 'recorded-note', title: 'Offline', markdown: 'Local text', baseRevision: 3,
      updatedAt: 10, localVersion: 1, syncState: 'offline',
    });
    mocks.detail.mockRejectedValueOnce(new Error('OFFLINE'));
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'recorded-note');
    expect(vm.draft?.markdown).toBe('Local text');
    expect(vm.editing).toBe(true);
    expect(vm.error).toBe('OFFLINE');
  });

  it('retains the conflict while persisting further local edits', async () => {
    mocks.load.mockResolvedValueOnce({
      noteId: 'recorded-note', title: 'Local', markdown: 'Original', baseRevision: 3,
      updatedAt: 10, localVersion: 1, syncState: 'dirty',
    });
    mocks.detail.mockResolvedValueOnce({ id: 'recorded-note', markdown: 'Remote', remoteVersion: 4 });
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'recorded-note');
    vm.updateMarkdown('Further local edits');
    expect(vm.remoteConflict?.markdown).toBe('Remote');
    expect(vm.draft?.syncState).toBe('conflict');
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ markdown: 'Further local edits', syncState: 'conflict' }));
    expect(await vm.saveNow()).toBe(false);
  });

  it('leaves the loading state when draft initialization fails', async () => {
    mocks.initialize.mockRejectedValueOnce(new Error('DRAFT_STORE_UNAVAILABLE'));
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'recorded-note');
    expect(vm.openingId).toBe('');
    expect(vm.error).toBe('DRAFT_STORE_UNAVAILABLE');
  });

  it('supports batch pin, unpin, archive, and delete on selected notes', async () => {
    const vm = new XopcNoteViewModel();
    await vm.start({} as never);
    mocks.detail.mockResolvedValue({ id: 'first', title: 'First', markdown: '', updatedAt: 10, remoteVersion: 2 });

    vm.toggleSelection('first');
    expect(vm.selecting).toBe(true);
    expect(vm.selectedIds).toEqual(['first']);
    await vm.batch('pin');
    expect(mocks.updateMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'first' }), { pinned: true });
    expect(vm.selecting).toBe(false);

    vm.toggleSelection('first');
    await vm.batch('unpin');
    expect(mocks.updateMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'first' }), { pinned: false });

    vm.toggleSelection('first');
    await vm.batch('archive');
    expect(mocks.updateMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'first' }), { status: 'archived' });

    vm.toggleSelection('first');
    await vm.batch('delete');
    expect(mocks.removeRemote).toHaveBeenCalledWith(expect.objectContaining({ id: 'first' }), 'test-id');
    expect(vm.selecting).toBe(false);
  });

  it('toggles a task checkbox in reading mode without switching into editing mode', async () => {
    mocks.detail.mockResolvedValueOnce({
      id: 'todo-note',
      title: 'Checklist',
      kind: 'thought',
      status: 'inbox',
      markdown: '- [ ] Buy milk\n- [x] Send report',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 2,
    });
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'todo-note');
    expect(vm.editing).toBe(false);
    vm.toggleTaskInReading(0, true);
    expect(vm.editing).toBe(false);
    expect(vm.selected?.markdown).toBe('- [x] Buy milk\n- [x] Send report');
    expect(vm.draft?.markdown).toBe('- [x] Buy milk\n- [x] Send report');
    expect(mocks.save).toHaveBeenCalled();
  });

  it('switches status cleanly via setStatus and skips no-op updates', async () => {
    mocks.detail.mockResolvedValueOnce({
      id: 'n-status',
      title: 'Note',
      kind: 'thought',
      status: 'inbox',
      markdown: 'Body',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    });
    mocks.updateMetadata.mockResolvedValueOnce({
      id: 'n-status',
      title: 'Note',
      kind: 'thought',
      status: 'processed',
      markdown: 'Body',
      createdAt: 10,
      updatedAt: 30,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 2,
    });
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'n-status');

    await vm.setStatus('inbox');
    expect(mocks.updateMetadata).not.toHaveBeenCalled();

    await vm.setStatus('processed');
    expect(mocks.updateMetadata).toHaveBeenCalledWith(expect.objectContaining({ id: 'n-status' }), { status: 'processed' });
    expect(vm.selected?.status).toBe('processed');
  });

  it('supports append and new_note modes in applyAiPreview', async () => {
    const baseNote = {
      id: 'n-ai',
      title: 'Sprint Plan',
      kind: 'thought' as const,
      status: 'inbox' as const,
      markdown: 'Original draft',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    };
    mocks.detail.mockResolvedValueOnce(baseNote);
    mocks.sync.mockResolvedValue({ conflict: false, note: { ...baseNote, markdown: 'Original draft\n\n---\n\nAI Summary', remoteVersion: 2 } });
    mocks.applyAiEdit.mockReturnValue('AI Summary');

    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'n-ai');

    vm.aiPreview = { message: 'Done', patch: { id: 'p1', summary: 'Summarized', operations: [] } };
    expect(await vm.applyAiPreview('append')).toBe(true);
    expect(vm.draft?.markdown).toBe('Original draft\n\n---\n\nAI Summary');
    expect(vm.aiPreview).toBeUndefined();

    // Now test new_note mode
    const createdNote = {
      id: 'n-ai-copy',
      title: 'Sprint Plan (AI)',
      kind: 'thought' as const,
      status: 'inbox' as const,
      markdown: 'AI Generated Note',
      createdAt: 50,
      updatedAt: 50,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    };
    mocks.applyAiEdit.mockReturnValue('AI Generated Note');
    mocks.create.mockResolvedValueOnce(createdNote);
    vm.aiPreview = { message: 'Done', patch: { id: 'p2', summary: 'Fresh note', operations: [] } };

    expect(await vm.applyAiPreview('new_note')).toBe(true);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Sprint Plan (AI)',
      markdown: 'AI Generated Note',
    }));
    expect(vm.selected?.id).toBe('n-ai-copy');
    expect(vm.editing).toBe(false);
  });

  it('collects frequency-ordered suggestedTags and inserts recording timestamps', async () => {
    mocks.cachedList.mockReturnValue({
      items: [
        { id: 'c1', title: 'A', kind: 'thought', status: 'inbox', createdAt: 1, updatedAt: 1, tags: ['work', 'ideas'] },
        { id: 'c2', title: 'B', kind: 'thought', status: 'inbox', createdAt: 2, updatedAt: 2, tags: ['work', 'design'] },
      ],
    });
    mocks.detail.mockResolvedValueOnce({
      id: 'n-ts',
      title: 'Meeting',
      kind: 'voice',
      status: 'inbox',
      markdown: 'Notes:',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    });
    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'n-ts');

    expect(vm.suggestedTags(['design'])).toEqual(['work', 'ideas']);

    vm.insertRecordingTimestamp('[录音1 · 01:24]');
    expect(vm.draft?.markdown).toBe('Notes:\n\n[录音1 · 01:24]');
    expect(vm.selected?.markdown).toBe('Notes:\n\n[录音1 · 01:24]');
  });

  it('prevents AI append duplication with appendSection ops, preserves preview on new_note failure, and resets editor UI state on note switch', async () => {
    const baseNote = {
      id: 'n-ai-ops',
      title: 'Weekly Review',
      kind: 'thought' as const,
      status: 'inbox' as const,
      markdown: 'Original notes',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    };
    mocks.detail.mockResolvedValueOnce(baseNote);
    mocks.applyAiEdit.mockReturnValue('Original notes\n\n## Highlights\n\n- Shipped');
    mocks.sync.mockResolvedValueOnce({
      conflict: false,
      note: { ...baseNote, markdown: 'Original notes\n\n---\n\n## Highlights\n\n- Shipped', remoteVersion: 2 },
    });

    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'n-ai-ops');
    vm.initialFocusBlock = -2;
    vm.selectedText = 'Original';
    vm.canUndo = true;
    vm.aiPreview = {
      message: 'Done',
      patch: {
        id: 'p-ops',
        summary: 'Added highlights',
        operations: [{ type: 'appendSection', heading: 'Highlights', markdown: '- Shipped' }],
      },
    };

    expect(await vm.applyAiPreview('append')).toBe(true);
    expect(vm.draft?.markdown).toBe('Original notes\n\n---\n\n## Highlights\n\n- Shipped');

    // new_note error preserves aiPreview so the user can retry
    mocks.create.mockRejectedValueOnce(new Error('NETWORK_DOWN'));
    vm.aiPreview = { message: 'Done', patch: { id: 'p-err', summary: 'Retryable', operations: [] } };
    expect(await vm.applyAiPreview('new_note')).toBe(false);
    expect(vm.aiPreview?.patch.id).toBe('p-err');
    expect(vm.error).toBe('NETWORK_DOWN');

    // Opening another note resets initialFocusBlock, selectedText, canUndo/canRedo
    mocks.detail.mockResolvedValueOnce({ ...baseNote, id: 'n-other', title: 'Other' });
    await vm.open('n-other');
    expect(vm.initialFocusBlock).toBe(-1);
    expect(vm.selectedText).toBe('');
    expect(vm.canUndo).toBe(false);
    expect(vm.canRedo).toBe(false);
  });

  it('normalizes tags in updateTags and preserves local drafts on quickAction pin/unarchive', async () => {
    const note = {
      id: 'n-meta',
      title: 'Archived Note',
      kind: 'thought' as const,
      status: 'archived' as const,
      markdown: 'Body',
      createdAt: 10,
      updatedAt: 20,
      capturedVia: { channel: 'harmony' },
      remoteVersion: 1,
    };
    mocks.detail.mockResolvedValue(note);
    mocks.updateMetadata.mockResolvedValue({ ...note, status: 'inbox', tags: ['Work', 'design'], remoteVersion: 2 });

    const vm = new XopcNoteViewModel();
    await vm.start({} as never, 'n-meta');

    await vm.updateTags([' #Work ', 'work', '###design', '']);
    expect(mocks.updateMetadata).toHaveBeenCalledWith(expect.objectContaining({ id: 'n-meta' }), { tags: ['Work', 'design'] });

    mocks.remove.mockClear();
    await vm.quickAction('n-meta', 'unarchive');
    expect(mocks.updateMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n-meta' }), { status: 'inbox' });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(vm.selected?.status).toBe('inbox');
  });
});
