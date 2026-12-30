import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  const eventListeners = new Set<(event: { topic: string; seq: number; event: string; data: unknown }) => void>();
  const gapListeners = new Set<(topic: string) => void>();
  return {
    request: vi.fn(),
    eventListeners,
    gapListeners,
    emitEvent: (event: { topic: string; seq: number; event: string; data: unknown }) => {
      eventListeners.forEach((listener) => listener(event));
    },
    emitGap: (topic: string) => {
      gapListeners.forEach((listener) => listener(topic));
    },
  };
});
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mock.request, currentProfile: () => ({ gatewayId: 'g' }) } }));
vi.mock('../entry/src/main/ets/service/realtimeClient.ets', () => ({
  realtimeClient: {
    addEventListener: (listener: (event: { topic: string; seq: number; event: string; data: unknown }) => void) => {
      mock.eventListeners.add(listener);
      return () => { mock.eventListeners.delete(listener); };
    },
    addGapListener: (listener: (topic: string) => void) => {
      mock.gapListeners.add(listener);
      return () => { mock.gapListeners.delete(listener); };
    },
  },
}));
vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({ localSessionStore: { read: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class { materialize = vi.fn(); } }));
import { composerRange, workspaceMention } from '../entry/src/main/ets/common/composerTokens.ets';
import { XopcChatPaletteViewModel } from '../entry/src/main/ets/viewmodel/chatPaletteViewModel.ets';
describe('composer token palette', () => {
  beforeEach(() => { vi.resetAllMocks(); mock.eventListeners.clear(); mock.gapListeners.clear(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());
  it('gives mentions precedence over slashes in paths, without reopening applied tokens or email addresses', () => {
    expect(composerRange('@src/', 5)).toMatchObject({ kind: 'mention', query: 'src/' });
    expect(composerRange('me@example', 10)).toBeUndefined();
    expect(composerRange('/skill:review', 13)).toBeUndefined();
    expect(composerRange('@file:readme', 12)).toBeUndefined();
    expect(composerRange('https://example.com/meet', 24)).toBeUndefined();
    expect(composerRange('src/agent/tools', 15)).toBeUndefined();
    expect(composerRange('hello /review', 13)).toMatchObject({ kind: 'slash', start: 6 });
    expect(workspaceMention('my notes/a.md')).toBe('@file:"my notes/a.md" ');
  });
  it('inserts canonical skills and only offers commands at the start of input', async () => {
    mock.request.mockImplementation(async (path) => JSON.stringify({ payload: path === '/api/commands'
      ? { commands: [{ id: 'help', name: 'help', description: 'Help', aliases: [], acceptsArgs: false }] }
      : { catalog: [{ name: 'review', description: 'Review', enabled: true, localizations: { 'zh-CN': { displayName: '代码审查', description: '审查修改' } } }, { name: 'disabled', enabled: false }] } }));
    const model = new XopcChatPaletteViewModel(); model.update('/', 1, 'one', 'zh-CN'); await vi.advanceTimersByTimeAsync(150);
    expect(model.items.map(item => item.token)).toEqual(['/skill:review ', '/help\n']);
    expect(model.items[0].name).toBe('代码审查');
    model.update('check /', 7, 'one', 'zh-CN'); await vi.advanceTimersByTimeAsync(150);
    expect(model.items.map(item => item.kind)).toEqual(['skill']); expect(mock.request).toHaveBeenCalledTimes(2); model.dispose();
  });
  it('keeps mention searches conversation-scoped and preserves note versions', async () => {
    mock.request.mockImplementation(async (path) => path.startsWith('/api/notes') ? JSON.stringify({ items: [{ id: 'n', title: 'Note', updatedAt: 42, status: 'active' }] })
      : path.includes('/contexts/session/') ? JSON.stringify({ space: { id: 'space-one' } })
      : JSON.stringify({ items: [{ id: 'f', name: 'file.md', relativePath: 'dir/file.md', kind: 'file', revision: 'r' }] }));
    const model = new XopcChatPaletteViewModel(); model.update('@dir/', 5, 'one', 'en'); await vi.advanceTimersByTimeAsync(150);
    expect(mock.request).toHaveBeenCalledWith('/api/files/contexts/session/one');
    expect(mock.request).toHaveBeenCalledWith('/api/files/spaces/space-one/children?path=dir');
    expect(model.items[0]).toMatchObject({ kind: 'note', sourceId: 'n', version: '42' });
    expect(model.items[1].token).toBe('@file:dir/file.md '); model.dispose();
  });
  it('cancels pending search when the drawer or another page opens', async () => {
    const model = new XopcChatPaletteViewModel(); model.update('/', 1, 'one', 'en'); model.close(); await vi.advanceTimersByTimeAsync(1000);
    expect(mock.request).not.toHaveBeenCalled(); expect(model.range).toBeUndefined(); model.dispose();
  });
  it('invalidates cached skills on gateway config.reload for skills/extensions and refreshes an open slash palette', async () => {
    let skills = [{ name: 'review', description: 'Review', enabled: true }];
    mock.request.mockImplementation(async (path) => JSON.stringify({
      payload: path === '/api/commands'
        ? { commands: [] }
        : { catalog: skills },
    }));
    const model = new XopcChatPaletteViewModel();
    model.update('/', 1, 'one', 'en');
    await vi.advanceTimersByTimeAsync(150);
    expect(model.items.map(item => item.token)).toEqual(['/skill:review ']);
    expect(mock.request).toHaveBeenCalledTimes(2);

    // Unrelated config.reload sections keep the cache warm.
    skills = [
      { name: 'review', description: 'Review', enabled: true },
      { name: 'deploy', description: 'Deploy', enabled: true },
    ];
    mock.emitEvent({ topic: 'gateway', seq: 1, event: 'config.reload', data: { section: 'models' } });
    await vi.runAllTimersAsync();
    expect(mock.request).toHaveBeenCalledTimes(2);

    // Skills reload refreshes the currently open slash palette immediately.
    mock.emitEvent({ topic: 'gateway', seq: 2, event: 'config.reload', data: { section: 'skills' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(mock.request).toHaveBeenCalledTimes(4);
    expect(model.items.map(item => item.token)).toEqual(['/skill:review ', '/skill:deploy ']);

    // Extensions reload invalidates cache even while palette is closed, so next open fetches fresh data.
    model.close();
    skills = [
      { name: 'review', description: 'Review', enabled: true },
      { name: 'deploy', description: 'Deploy', enabled: true },
      { name: 'extra-skill', description: 'From extra source', enabled: true },
    ];
    mock.emitEvent({ topic: 'gateway', seq: 3, event: 'config.reload', data: { section: 'extensions' } });
    model.update('/', 1, 'one', 'en');
    await vi.advanceTimersByTimeAsync(150);
    expect(mock.request).toHaveBeenCalledTimes(6);
    expect(model.items.map(item => item.token)).toContain('/skill:extra-skill ');

    // Gateway gap also invalidates cache.
    model.close();
    mock.emitGap('gateway');
    model.update('/', 1, 'one', 'en');
    await vi.advanceTimersByTimeAsync(150);
    expect(mock.request).toHaveBeenCalledTimes(8);

    model.dispose();
    expect(mock.eventListeners.size).toBe(0);
    expect(mock.gapListeners.size).toBe(0);
  });
});
