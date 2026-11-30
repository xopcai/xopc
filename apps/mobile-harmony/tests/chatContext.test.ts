import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined }); return { request: vi.fn(), read: vi.fn() };
});
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mock.request } }));
vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({ localSessionStore: { read: mock.read } }));
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class { materialize = vi.fn(); } }));
import { XopcChatContextViewModel } from '../entry/src/main/ets/viewmodel/chatContextViewModel.ets';
const summary = (id: string) => ({ summary: { conversationId: id, work: {}, sources: [], sourcesHasMore: false, unavailableSections: [] } });
describe('chat context', () => {
  beforeEach(() => { vi.resetAllMocks(); mock.read.mockResolvedValue(undefined); });
  it('uses a local draft without requesting a missing Gateway session', async () => {
    mock.read.mockResolvedValue({ creation: { model: 'test/model', thinkingLevel: 'off', projectId: null, execution: null } });
    const model = new XopcChatContextViewModel(); await model.load('draft');
    expect(model.config).toMatchObject({ model: 'test/model', thinkingLevel: 'off' });
    expect(model.summary).toMatchObject({ conversationId: 'draft', work: {} });
    expect(mock.request).not.toHaveBeenCalled();
  });
  it('restores project and environment context for a local project draft', async () => {
    mock.read.mockResolvedValue({ creation: { model: 'test/model', thinkingLevel: 'off', projectId: 'project one',
      execution: { mode: 'managed_worktree' } } });
    mock.request.mockResolvedValueOnce(JSON.stringify({ project: { id: 'project one', name: 'Project One', status: 'active',
      workspaceRoot: '/workspace', executionMode: 'managed_worktree' } }))
      .mockResolvedValueOnce(JSON.stringify({ options: { localAvailable: true } }));
    const model = new XopcChatContextViewModel(); await model.load('draft'); await model.choices('environment');
    expect(model.summary).toMatchObject({ work: { project: { id: 'project one', title: 'Project One' } },
      environment: { kind: 'managed_worktree', rootPath: '/workspace', available: true } });
    expect(model.environment).toEqual({ localAvailable: true });
    expect(mock.request.mock.calls.map((call) => call[0])).toEqual([
      '/api/projects/project%20one', '/api/projects/project%20one/environment-options'
    ]);
  });
  it('does not apply another conversation summary', async () => {
    mock.request.mockResolvedValue(JSON.stringify(summary('other'))); const model = new XopcChatContextViewModel(); await model.load('one');
    expect(model.summary).toBeUndefined(); expect(model.error).toBe('INVALID_CONTEXT');
  });
  it('does not allow directory changes for a locked session', async () => {
    const model = new XopcChatContextViewModel(); model.config = { workingDirectoryLocked: true };
    model.directories = { currentPath: '/project', entries: [] }; expect(await model.setDirectory()).toBe(false); expect(mock.request).not.toHaveBeenCalled();
  });
  it('uses server note timestamps as expected reference versions', async () => {
    mock.request.mockResolvedValue(JSON.stringify({ items: [{ id: 'one', title: 'Note', updatedAt: 123, status: 'active' }, { id: 'trash', updatedAt: 456, status: 'trashed' }] }));
    const model = new XopcChatContextViewModel(); await model.searchReferences('note', 'hello');
    expect(model.references).toHaveLength(1); expect(model.references[0].version).toBe('123'); expect(mock.request.mock.calls[0][0]).toContain('search=hello');
  });
  it('reads file references from the selected conversation space, including scoped search', async () => {
    mock.request.mockResolvedValueOnce(JSON.stringify(summary('one'))).mockResolvedValueOnce(JSON.stringify({ payload: {} }))
      .mockResolvedValueOnce(JSON.stringify({ space: { id: 'space-one' } })).mockResolvedValueOnce(JSON.stringify({ items: [{ id: 'f', name: 'a.txt', relativePath: 'docs/a.txt', revision: 'r1', kind: 'file', mimeType: 'text/plain', size: 8 }] }));
    const model = new XopcChatContextViewModel(); await model.load('one'); await model.searchReferences('file', 'a');
    expect(mock.request.mock.calls[2][0]).toBe('/api/files/contexts/session/one');
    expect(mock.request.mock.calls[3][0]).toContain('spaceId=space-one'); expect(model.references[0].relativePath).toBe('docs/a.txt');
  });
  it('renders ChatContext with XopcSheetHeader, themed cards, XopcButton actions, and no bare system-blue pills', () => {
    const source = readFileSync(new URL('../entry/src/main/ets/view/ChatContext.ets', import.meta.url), 'utf8');
    expect(source).toContain('XopcSheetHeader(');
    expect(source).toContain('showBack: this.canGoBack()');
    expect(source).toContain('XopcButton(');
    expect(source).toContain('XopcErrorState(');
    expect(source).toContain("sys.symbol.desktop");
    expect(source).toContain("this.choose('context')");
    expect(source).not.toMatch(/Button\(\$r\('app\.string\.chat_(?:change_directory|add_reference|use_directory)'\)\)/);
    expect(source).not.toMatch(/Button\(['"]×['"]\)/);
    expect(source).not.toMatch(/Button\(['"]↑['"]\)/);
  });
});
