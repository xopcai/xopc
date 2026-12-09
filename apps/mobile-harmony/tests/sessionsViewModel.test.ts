import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return { list: vi.fn(), pinnedList: vi.fn(), cachedRecent: vi.fn(), restoreRecent: vi.fn(), refreshRecent: vi.fn(), recentPage: vi.fn(),
    action: vi.fn(), rename: vi.fn(), create: vi.fn(), gatewayId: 'gateway-a' };
});
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class {
  historyList = mock.list; pinnedHistoryList = mock.pinnedList; action = mock.action; rename = mock.rename; create = mock.create;
  cachedRecent = mock.cachedRecent; restoreRecent = mock.restoreRecent;
  refreshRecent = mock.refreshRecent; recentPage = mock.recentPage;
} }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: {
  currentProfile: () => ({ gatewayId: mock.gatewayId }),
  connectionRevision: () => 0,
} }));
import { XopcSessionsViewModel } from '../entry/src/main/ets/viewmodel/sessionsViewModel.ets';

const item = (key: string, status = 'active') => ({ key, status, updatedAt: '2026-09-17T12:00:00Z', messageCount: 3 });
const page = (keys: string[], hasMore = false) => ({ items: keys.map(key => item(key)), total: 100, hasMore });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
};
describe('native conversation manager', () => {
  beforeEach(() => {
    vi.resetAllMocks(); vi.useFakeTimers(); mock.gatewayId = 'gateway-a';
    mock.list.mockResolvedValue(page(['a', 'b'])); mock.pinnedList.mockResolvedValue({ items: [], total: 0, hasMore: false });
    mock.action.mockResolvedValue(undefined); mock.rename.mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());
  it('refreshes existing rows silently on activation and animates only a manual pull', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load();
    for (const manual of [false, true]) {
      const next = deferred<ReturnType<typeof page>>(); mock.list.mockReturnValueOnce(next.promise);
      const pending = vm.load(false, manual);
      expect(vm.loading).toBe(true); expect(vm.refreshing).toBe(manual);
      expect(vm.items.map(x => x.key)).toEqual(['a', 'b']);
      next.resolve(page(['a', 'b'])); await pending;
      expect(vm.refreshing).toBe(false);
    }
  });
  it('ends the manual animation on failure and does not let a stale refresh end a newer one', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load();
    mock.list.mockRejectedValueOnce(new Error('OFFLINE'));
    await vm.load(false, true); expect(vm.refreshing).toBe(false); expect(vm.items).toHaveLength(2);
    const first = deferred<ReturnType<typeof page>>(); const second = deferred<ReturnType<typeof page>>();
    mock.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const old = vm.load(); const current = vm.load(false, true);
    first.resolve(page(['old'])); await old; expect(vm.refreshing).toBe(true);
    second.resolve(page(['new'])); await current; expect(vm.refreshing).toBe(false);
    expect(vm.items[0].key).toBe('new');
  });
  it('clears manual refresh state when returning to silent activation, search, or disposal', async () => {
    const vm = new XopcSessionsViewModel();
    const first = deferred<ReturnType<typeof page>>(); mock.list.mockReturnValueOnce(first.promise);
    const pending = vm.load(false, true); expect(vm.refreshing).toBe(true);
    await vm.load(); expect(vm.refreshing).toBe(false);
    first.resolve(page(['old'])); await pending;
    vm.refreshing = true; vm.setSearch('query'); expect(vm.refreshing).toBe(false);
    vm.refreshing = true; vm.dispose(); expect(vm.refreshing).toBe(false);
  });
  it('queries all channels and advances raw offsets even when rows overlap', async () => {
    mock.list.mockResolvedValueOnce(page(['a', 'b'], true)).mockResolvedValueOnce(page(['b', 'c'], true)).mockResolvedValueOnce(page(['d']));
    const vm = new XopcSessionsViewModel(); await vm.load(); await vm.load(true); await vm.load(true);
    expect(mock.list.mock.calls).toEqual([['', 0, {}, true, undefined], ['', 2, {}, false, undefined], ['', 4, {}, false, undefined]]);
    expect(vm.items.map(x => x.key)).toEqual(['a', 'b', 'c', 'd']); expect(vm.hasMore).toBe(false);
  });
  it('prepends pinned conversations on page one without corrupting pagination offsets', async () => {
    mock.pinnedList.mockResolvedValueOnce({ items: [item('older-pinned', 'pinned')], total: 1, hasMore: false });
    mock.list.mockResolvedValueOnce(page(['recent-1'], true))
      .mockResolvedValueOnce({ items: [item('older-pinned', 'pinned'), item('older-2')], total: 3, hasMore: false });
    const vm = new XopcSessionsViewModel();
    await vm.load();
    expect(vm.items.map(x => x.key)).toEqual(['older-pinned', 'recent-1']);
    expect(vm.hasMore).toBe(true);
    await vm.load(true);
    expect(mock.list).toHaveBeenLastCalledWith('', 1, {}, false, undefined);
    expect(vm.items.map(x => x.key)).toEqual(['older-pinned', 'recent-1', 'older-2']);
    expect(vm.hasMore).toBe(false);
  });
  it('uses the sidebar cache and raw pagination cursor through session operations', async () => {
    mock.cachedRecent.mockReturnValue(page(['cached']));
    mock.refreshRecent.mockResolvedValueOnce({ ...page(['first'], true), nextOffset: 40 });
    mock.recentPage.mockResolvedValueOnce({ ...page(['older']), nextOffset: null });
    const vm = new XopcSessionsViewModel(true);
    expect(vm.items.map(row => row.key)).toEqual(['cached']);
    await vm.load();
    await vm.load(true);
    expect(mock.recentPage).toHaveBeenCalledExactlyOnceWith(40, undefined, '');
    expect(vm.hasMore).toBe(false);

    mock.action.mockRejectedValueOnce(new Error('DENIED'));
    mock.refreshRecent.mockResolvedValue({ ...page(['first'], true), nextOffset: 40 });
    await vm.act([item('older')], 'pin');
    expect(vm.selecting).toBe(false);
    expect(vm.actionError).toBe('DENIED');
    expect(vm.items.map(row => row.key)).toEqual(['first', 'older']);
  });
  it('resets pagination on a scope change and skips expert setup chats without losing the raw offset', async () => {
    const vm = new XopcSessionsViewModel();
    const old = deferred<ReturnType<typeof page>>();
    mock.list.mockReturnValueOnce(old.promise);
    const recent = vm.load();
    mock.list.mockResolvedValueOnce({
      items: [{ ...item('setup'), customData: { agentSetup: true } }],
      total: 2, hasMore: true,
    });
    vm.setScope({ expertId: 'expert' });
    await vi.advanceTimersByTimeAsync(0);
    old.resolve(page(['recent'])); await recent;
    expect(vm.items).toEqual([]);
    expect(vm.hasMore).toBe(true);
    mock.list.mockResolvedValueOnce(page(['expert-session']));
    await vm.load(true);
    expect(mock.list).toHaveBeenLastCalledWith('', 1, { expertId: 'expert' }, false, undefined);
    expect(vm.items.map(row => row.key)).toEqual(['expert-session']);
  });
  it('debounces search and ignores the old response during the debounce window', async () => {
    const old = deferred<ReturnType<typeof page>>(); mock.list.mockReturnValueOnce(old.promise);
    const vm = new XopcSessionsViewModel(); const loading = vm.load(); vm.setSearch('n'); vm.setSearch(' new ');
    old.resolve(page(['old'])); await loading; expect(vm.items).toEqual([]);
    await vi.advanceTimersByTimeAsync(249); expect(mock.list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(mock.list).toHaveBeenLastCalledWith('new', 0, {}, false, undefined); expect(vm.loading).toBe(false);
  });
  it('submit cancels pending debounce and clearing search resets the query', async () => {
    const vm = new XopcSessionsViewModel(); vm.setSearch('term'); await vm.load();
    await vi.advanceTimersByTimeAsync(250); expect(mock.list).toHaveBeenCalledOnce();
    vm.setSearch(''); await vi.advanceTimersByTimeAsync(250); expect(mock.list).toHaveBeenLastCalledWith('', 0, {}, true, undefined);
  });
  it('prevents duplicate pagination and stops after an empty page', async () => {
    const vm = new XopcSessionsViewModel(); mock.list.mockResolvedValueOnce(page(['a'], true)); await vm.load();
    const next = deferred<ReturnType<typeof page>>(); mock.list.mockReturnValueOnce(next.promise);
    const pending = vm.load(true); await vm.load(true); expect(mock.list).toHaveBeenCalledTimes(2);
    next.resolve(page([], true)); await pending; expect(vm.hasMore).toBe(false);
  });
  it('keeps current rows on refresh failure and exposes a retryable error', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load(); mock.list.mockRejectedValueOnce(new Error('OFFLINE'));
    await vm.load(); expect(vm.error).toBe('OFFLINE'); expect(vm.items).toHaveLength(2); expect(vm.loading).toBe(false);
    await vm.load(); expect(vm.error).toBe('');
  });
  it('only explicit selection changes the selected ids; search exits selection', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load(); expect(vm.selecting).toBe(false);
    vm.select('a'); vm.select('b'); vm.select('a'); expect(vm.selected).toEqual(['b']);
    vm.cancelSelection(); expect(vm.selected).toEqual([]); vm.select('a'); vm.setSearch('b'); expect(vm.selecting).toBe(false);
  });
  it('retains selected later-page rows through refresh without corrupting the raw offset', async () => {
    const vm = new XopcSessionsViewModel(); mock.list.mockResolvedValueOnce(page(['a'], true)); await vm.load();
    mock.list.mockResolvedValueOnce(page(['later'], true)); await vm.load(true); vm.select('later');
    mock.list.mockResolvedValueOnce(page(['a'], true)); await vm.load();
    expect(vm.selectedItems().map(x => x.key)).toEqual(['later']);
    await vm.load(true); expect(mock.list).toHaveBeenLastCalledWith('', 1, {}, false, undefined);
  });
  it('keeps confirmed action results if the following read fails', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load(); mock.list.mockRejectedValue(new Error('OFFLINE'));
    await vm.act([item('a')], 'archive'); expect(vm.items.find(x => x.key === 'a')?.status).toBe('archived');
    await vm.rename('a', 'Confirmed'); expect(vm.items.find(x => x.key === 'a')?.name).toBe('Confirmed');
    await vm.act([item('b')], 'delete'); expect(vm.items.some(x => x.key === 'b')).toBe(false); expect(vm.error).toBe('OFFLINE');
  });
  it('preserves only failed batch targets, including targets outside refreshed page one', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load();
    mock.action.mockRejectedValueOnce(new Error('CONFLICT')).mockResolvedValueOnce(undefined);
    await vm.act([item('later'), item('a')], 'delete');
    expect(mock.action.mock.calls).toEqual([['later', 'delete'], ['a', 'delete']]);
    expect(vm.selected).toEqual(['later']); expect(vm.selecting).toBe(true); expect(vm.actionError).toBe('CONFLICT');
    expect(vm.selectedItems().map(x => x.key)).toEqual(['later']); expect(vm.busy).toBe(false);
  });
  it('toggles archive per row and skips already pinned rows for batch pin', async () => {
    const vm = new XopcSessionsViewModel(); await vm.act([item('a'), item('b', 'archived')], 'archive');
    expect(mock.action.mock.calls).toEqual([['a', 'archive'], ['b', 'unarchive']]);
    mock.action.mockClear(); await vm.act([item('a', 'pinned'), item('b'), item('b')], 'pin');
    expect(mock.action.mock.calls).toEqual([['b', 'pin']]); expect(vm.selecting).toBe(false);
  });
  it('locks concurrent mutations and preserves rename draft/selection after failure', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load(); vm.select('a');
    const pending = deferred<void>(); mock.rename.mockReturnValueOnce(pending.promise);
    const saving = vm.rename('a', ' Name '); await vm.act([item('a')], 'delete'); vm.cancelSelection(); vm.setSearch('ignored');
    expect(mock.action).not.toHaveBeenCalled(); expect(vm.selected).toEqual(['a']); expect(vm.search).toBe('');
    pending.resolve(); expect(await saving).toBe(true); expect(mock.rename).toHaveBeenCalledWith('a', 'Name');
    vm.select('a'); mock.rename.mockRejectedValueOnce(new Error('INVALID_NAME'));
    expect(await vm.rename('a', 'new')).toBe(false); expect(vm.selected).toEqual(['a']); expect(vm.actionError).toBe('INVALID_NAME');
    expect(await vm.rename('a', '  ')).toBe(false); expect(mock.rename).toHaveBeenCalledTimes(2);
  });
  it('hides single deletes immediately and undo cancels the five-second write', async () => {
    const deleted = vi.fn();
    const vm = new XopcSessionsViewModel(); await vm.load(); vm.scheduleDelete('a', deleted);
    expect(vm.hidden).toEqual(['a']); expect(vm.undoId).toBe('a'); await vi.advanceTimersByTimeAsync(4999);
    expect(mock.action).not.toHaveBeenCalled(); vm.undoDelete(); await vi.advanceTimersByTimeAsync(1);
    expect(mock.action).not.toHaveBeenCalled(); expect(deleted).not.toHaveBeenCalled(); expect(vm.hidden).toEqual([]);
  });
  it('commits requested deletes after the deadline and restores failed deletes', async () => {
    const vm = new XopcSessionsViewModel(); await vm.load(); mock.action.mockRejectedValueOnce(new Error('DENIED'));
    const deleted = vi.fn();
    vm.scheduleDelete('a', deleted); await vi.advanceTimersByTimeAsync(5000);
    expect(mock.action).toHaveBeenCalledWith('a', 'delete'); expect(vm.hidden).toEqual([]); expect(vm.undoId).toBe(''); expect(vm.actionError).toBe('DENIED');
    expect(deleted).not.toHaveBeenCalled();
    vm.scheduleDelete('a', deleted); vm.dispose(); await vi.advanceTimersByTimeAsync(5000);
    expect(mock.action).toHaveBeenCalledTimes(2); expect(deleted).toHaveBeenCalledExactlyOnceWith('a');
  });
  it('never sends delayed or subsequent batch writes to a different Gateway', async () => {
    const vm = new XopcSessionsViewModel(); vm.scheduleDelete('later'); mock.gatewayId = 'gateway-b';
    await vi.advanceTimersByTimeAsync(5000); await vm.rename('a', 'new'); await vm.act([item('a')], 'delete');
    expect(mock.action).not.toHaveBeenCalled(); expect(mock.rename).not.toHaveBeenCalled();
    mock.gatewayId = 'gateway-a';
    const first = deferred<void>(); mock.action.mockReturnValueOnce(first.promise);
    const batch = vm.act([item('a'), item('b')], 'delete'); mock.gatewayId = 'gateway-b'; first.resolve(); await batch;
    expect(mock.action.mock.calls).toEqual([['a', 'delete']]);
  });
  it('ignores old reads and creates after disposal or Gateway switch', async () => {
    const vm = new XopcSessionsViewModel(); const result = deferred<ReturnType<typeof page>>(); mock.list.mockReturnValueOnce(result.promise);
    const loading = vm.load(); vm.dispose(); result.resolve(page(['late'])); await loading; expect(vm.items).toEqual([]);
    const next = new XopcSessionsViewModel(); const created = deferred<string>(); mock.create.mockReturnValueOnce(created.promise);
    const creating = next.newConversation(); mock.gatewayId = 'gateway-b'; created.resolve('new'); expect(await creating).toBe('');
  });
  it('applies optimistic sidebar mutations immediately, preserves unread metadata, and rolls back failures', async () => {
    const rich = { ...item('alpha'), transcriptId: 'tr-1', unreadCount: 2, lastSeq: 7, hasActiveRun: false };
    const second = { ...item('beta'), transcriptId: 'tr-2', unreadCount: 0, lastSeq: 3, hasActiveRun: false };
    mock.restoreRecent.mockResolvedValueOnce(undefined);
    mock.refreshRecent.mockResolvedValueOnce({ items: [rich, second], total: 2, hasMore: false, nextOffset: null });
    const vm = new XopcSessionsViewModel(true);
    await vm.load();

    // Pin updates status optimistically and preserves transcriptId / unreadCount.
    const pendingPin = deferred<void>();
    mock.action.mockReturnValueOnce(pendingPin.promise);
    const pinning = vm.act([rich], 'pin');
    expect(vm.items[0].status).toBe('pinned');
    expect(vm.items[0].transcriptId).toBe('tr-1');
    expect(vm.items[0].unreadCount).toBe(2);
    pendingPin.resolve();
    await pinning;
    expect(mock.refreshRecent).toHaveBeenCalledTimes(1);

    // Rename preserves metadata and skips redundant sidebar reload.
    expect(await vm.rename('alpha', 'Renamed Alpha')).toBe(true);
    expect(vm.items[0].name).toBe('Renamed Alpha');
    expect(vm.items[0].transcriptId).toBe('tr-1');
    expect(vm.items[0].unreadCount).toBe(2);
    expect(mock.refreshRecent).toHaveBeenCalledTimes(1);

    // Hide the row immediately and keep navigation until the gateway confirms deletion.
    const onDeleted = vi.fn();
    const pendingDelete = deferred<void>();
    mock.action.mockReturnValueOnce(pendingDelete.promise);
    const deleting = vm.act([vm.items[0]], 'delete', onDeleted);
    expect(vm.items.filter(row => !vm.hidden.includes(row.key)).map(row => row.key)).toEqual(['beta']);
    expect(onDeleted).not.toHaveBeenCalled();
    pendingDelete.resolve();
    await deleting;
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith('alpha');
    expect(vm.items.map(row => row.key)).toEqual(['beta']);
    expect(vm.busy).toBe(false);

    // Failed delete rolls back item into place and exposes actionError.
    mock.action.mockRejectedValueOnce(new Error('SERVER_ERROR'));
    await vm.act([vm.items[0]], 'delete');
    expect(vm.items.map(row => row.key)).toEqual(['beta']);
    expect(vm.hidden).not.toContain('beta');
    expect(vm.actionError).toBe('SERVER_ERROR');
  });
});
