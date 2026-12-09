import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ request: vi.fn(), currentProfile: vi.fn(), cacheWrite: vi.fn() }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mock.request,
  currentProfile: mock.currentProfile,
  connectionRevision: () => 0, assertConnection: () => {} } }));
vi.mock('../entry/src/main/ets/service/chatSessionCache.ets', () => ({ chatSessionCache: { write: mock.cacheWrite } }));
vi.mock('../entry/src/main/ets/service/realtimeClient.ets', () => ({ realtimeClient: {} }));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class {} }));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({ XopcSecureStore: class {} }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({ XopcHttpError: class extends Error { status: number = 500; } }));
vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({ localSessionStore: {
  read: vi.fn().mockResolvedValue(undefined), readCommand: vi.fn().mockResolvedValue(undefined),
  save: vi.fn(), saveCommand: vi.fn(), clearCommand: vi.fn(), remove: vi.fn(),
} }));
import { XopcChatRepository } from '../entry/src/main/ets/repository/chatRepository.ets';
describe('session manager Gateway requests', () => {
  beforeEach(() => { vi.resetAllMocks(); mock.request.mockResolvedValue(JSON.stringify({ items: [], total: 0, hasMore: false })); });
  it('preserves the default webchat query and allows queries across channels', async () => {
    const repo = new XopcChatRepository(); await repo.list(); await repo.list('  中文 & ?  ', 20, 20, '');
    const paths = mock.request.mock.calls.map(call => new URL(call[0], 'https://gateway.invalid'));
    expect(paths[0].searchParams.get('channel')).toBe('webchat');
    expect(paths[1].searchParams.has('channel')).toBe(false);
    expect(Object.fromEntries(paths[1].searchParams)).toEqual({ limit: '20', offset: '20', sortBy: 'updatedAt', sortOrder: 'desc', search: '中文 & ?' });
  });
  it('continues sidebar pagination from the raw offset after filtering unusable sessions', async () => {
    mock.currentProfile.mockReturnValue({ gatewayId: 'gateway', deviceId: 'device' });
    const row = (key: string, messageCount = 1, status = 'active') =>
      ({ key, messageCount, status, updatedAt: '2026-11-17T00:00:00Z' });
    const assistant = row('assistant');
    const first = row('one');
    const older = ['two', 'three', 'four', 'five', 'six'].map(key => row(key));
    const last = row('seven');
    const pinned = row('old-pinned', 1, 'pinned');
    const history = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ items: [assistant, row('empty', 0), first, row('archived', 1, 'archived')],
        total: 12, hasMore: true }))
      .mockResolvedValueOnce(JSON.stringify({ items: [pinned, ...older], total: 12, hasMore: true }))
      .mockResolvedValueOnce(JSON.stringify({ items: [row('empty-again', 0), last], total: 12, hasMore: false }));
    mock.request.mockImplementation((path: string) =>
      new URL(path, 'https://gateway.invalid').searchParams.get('status') === 'pinned'
        ? Promise.resolve(JSON.stringify({ items: [pinned], total: 1, hasMore: false }))
        : history());
    mock.cacheWrite.mockResolvedValue(undefined);

    const repo = new XopcChatRepository();
    const page = await repo.refreshRecent();
    expect(page.nextOffset).toBe(10);
    const next = await repo.recentPage(page.nextOffset!);

    expect(page.items).toEqual([pinned, assistant, first, ...older]);
    expect(next).toMatchObject({ items: [last], hasMore: false, nextOffset: null });
    expect(mock.request.mock.calls.map(([path]) =>
      Object.fromEntries(new URL(path, 'https://gateway.invalid').searchParams)).filter(query => !query.status)).toEqual(
      ['0', '4', '10'].map(offset => ({ limit: '20', offset, rootConversationsOnly: 'true', excludeArchived: 'true',
        excludeAutomationRuns: 'true', sortBy: 'updatedAt', sortOrder: 'desc', search: '',
        ...(offset === '0' ? { view: 'mobile', sidebar: 'true' } : {}) })));
    expect(mock.request.mock.calls.map(([path]) =>
      Object.fromEntries(new URL(path, 'https://gateway.invalid').searchParams)).find(query => query.status))
      .toMatchObject({ offset: '0', status: 'pinned', rootConversationsOnly: 'true', excludeAutomationRuns: 'true' });
    expect(mock.cacheWrite).toHaveBeenCalledWith('gateway', 'device', page);
    expect(mock.cacheWrite).toHaveBeenCalledTimes(1);
  });
  it('uses one request for a mobile sidebar page and forwards the cursor', async () => {
    mock.currentProfile.mockReturnValue({ gatewayId: 'gateway', deviceId: 'device' });
    const row = (key: string, status: string) => ({ key, status, messageCount: 1, updatedAt: '2026-11-17T00:00:00Z' });
    const first = [row('pinned', 'pinned'), row('first', 'active')];
    mock.request.mockResolvedValueOnce(JSON.stringify({ view: 'mobile', items: first, hasMore: true, nextCursor: 'page-two' }))
      .mockResolvedValueOnce(JSON.stringify({ view: 'mobile', items: [row('second', 'active')], hasMore: false, nextCursor: null }));
    mock.cacheWrite.mockResolvedValue(undefined);
    const repo = new XopcChatRepository();
    const page = await repo.refreshRecent('assistant');
    expect(mock.request).toHaveBeenCalledTimes(1);
    expect(page).toMatchObject({ items: first, nextOffset: 2, nextCursor: 'page-two' });
    const next = await repo.recentPage(page.nextOffset!, page.nextCursor!, 'assistant');
    expect(next).toMatchObject({ items: [{ key: 'second' }], nextOffset: null });
    const query = new URL(mock.request.mock.calls[1][0], 'https://gateway.invalid').searchParams;
    expect(Object.fromEntries(query)).toMatchObject({ view: 'mobile', sidebar: 'true', cursor: 'page-two', excludeConversationId: 'assistant' });
    expect(query.has('status')).toBe(false);
  });
  it('combines scoped history filters and search on the Gateway', async () => {
    const repo = new XopcChatRepository();
    await repo.historyList('term', 20, { projectId: 'id/a?' });
    await repo.historyList('', 0, { unassigned: true });
    await repo.historyList('term', 0, { expertId: 'expert' });
    const [project, inbox, expert] = mock.request.mock.calls.map(call =>
      Object.fromEntries(new URL(call[0], 'https://gateway.invalid').searchParams));
    expect(project).toMatchObject({ projectId: 'id/a?', search: 'term', offset: '20',
      excludeArchived: 'true', excludeAutomationRuns: 'true' });
    expect(inbox).toMatchObject({ unassigned: 'true', rootConversationsOnly: 'true' });
    expect(expert).toMatchObject({ agentId: 'expert', sources: 'workbench', purposes: 'chat',
      activity: 'manual', excludeArchived: 'true', rootConversationsOnly: 'true', search: 'term' });
  });
  it('fetches all pinned conversations for the active history scope', async () => {
    const row = (key: string, status = 'pinned') => ({ key, messageCount: 2, status, updatedAt: '2026-11-17T00:00:00Z' });
    mock.request
      .mockResolvedValueOnce(JSON.stringify({ items: [row('p1')], total: 2, hasMore: true }))
      .mockResolvedValueOnce(JSON.stringify({ items: [row('p2')], total: 2, hasMore: false }));
    const repo = new XopcChatRepository();
    const pinned = await repo.pinnedHistoryList({ projectId: 'proj-1' });
    expect(pinned.items.map(item => item.key)).toEqual(['p1', 'p2']);
    expect(mock.request.mock.calls.map(([path]) =>
      Object.fromEntries(new URL(path, 'https://gateway.invalid').searchParams))).toEqual([
      { limit: '20', offset: '0', rootConversationsOnly: 'true', excludeArchived: 'true',
        excludeAutomationRuns: 'true', projectId: 'proj-1', status: 'pinned', sortBy: 'updatedAt', sortOrder: 'desc', search: '' },
      { limit: '20', offset: '1', rootConversationsOnly: 'true', excludeArchived: 'true',
        excludeAutomationRuns: 'true', projectId: 'proj-1', status: 'pinned', sortBy: 'updatedAt', sortOrder: 'desc', search: '' },
    ]);
  });
  it('rejects malformed pages before the list accesses row properties', async () => {
    for (const payload of [{}, { items: [null], hasMore: false }, { items: [{ key: 'a' }], hasMore: true }]) {
      mock.request.mockResolvedValueOnce(JSON.stringify(payload));
      await expect(new XopcChatRepository().list()).rejects.toThrow('INVALID_SESSION_LIST');
    }
  });
  it('encodes stable conversation ids and uses the existing action API without new routes', async () => {
    mock.request.mockResolvedValueOnce('{}').mockResolvedValueOnce('{"deleted":true}');
    const repo = new XopcChatRepository(); await repo.rename('id/a?', 'Renamed'); await repo.action('id/a?', 'delete'); await repo.action('id/a?', 'unarchive');
    expect(mock.request.mock.calls).toEqual([
      ['/api/sessions/id%2Fa%3F/rename', 'POST', '{"name":"Renamed"}'],
      ['/api/sessions/id%2Fa%3F', 'DELETE', '{}'],
      ['/api/sessions/id%2Fa%3F/unarchive', 'POST', '{}'],
    ]);
    mock.request.mockResolvedValueOnce('{"deleted":false}');
    await expect(repo.action('id', 'delete')).rejects.toThrow('DELETE_FAILED');
    await expect(repo.action('id', 'arbitrary')).rejects.toThrow('INVALID_ACTION');
  });
});
