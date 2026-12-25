import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/fetch', () => ({ apiFetch }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));

import { clearWorkspaceSpaceCache, deleteWorkspaceFile, fetchWorkspaceFileBlob, resolveWorkspaceFileReference, uploadWorkspaceFile } from '../workspace-api';

const space = {
  id: 'space-1', title: 'Project', kind: 'workspace', bindings: [{ kind: 'project', id: 'project one' }], writable: true,
};
const resource = {
  id: 'file-1', spaceId: 'space-1', name: 'file.html', relativePath: 'nested/file.html', parentPath: 'nested',
  kind: 'file', mimeType: 'text/html', size: 12, modifiedAt: 10, revision: '10:1:12', capabilities: ['preview', 'edit'],
};

describe('resolveWorkspaceFileReference', () => {
  beforeEach(() => {
    clearWorkspaceSpaceCache();
    apiFetch.mockReset();
  });

  it('resolves a project path through its managed file space', async () => {
    apiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource })));

    await expect(resolveWorkspaceFileReference('nested/file.html', { projectId: 'project one' }))
      .resolves.toMatchObject({ fileId: 'file-1', workspaceRelativePath: 'nested/file.html' });
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/files/contexts/project/project%20one', undefined);
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/files/resolve', {
      method: 'POST',
      body: JSON.stringify({ spaceId: 'space-1', path: 'nested/file.html' }),
    });
  });

  it('sends the producing task id for forwarded result links', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource, absolutePath: '/worker/file.html' })));
    await resolveWorkspaceFileReference('file.html', { projectId: 'project one', taskRunId: 'producing-run' });
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/files/resolve', {
      method: 'POST', body: JSON.stringify({ spaceId: space.id, path: 'file.html', taskRunId: 'producing-run' }),
    });
  });

  it('preserves the absolute host path for external previews', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource: { ...resource, capabilities: ['preview', 'download'] }, absolutePath: '/tmp/file.html' })));
    await expect(resolveWorkspaceFileReference('/tmp/file.html')).resolves.toMatchObject({
      scope: 'external', locationKind: 'host', absolutePath: '/tmp/file.html', capabilities: ['preview'],
    });
  });

  it('resolves an unscoped path using the configured default space', async () => {
    apiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource })));
    await expect(resolveWorkspaceFileReference('nested/file.html')).resolves.toMatchObject({ fileId: 'file-1' });
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/files/default-space', undefined);
  });

  it('keeps outside-workspace desktop actions when managed resolution rejects the path', async () => {
    const reference = {
      inputPath: '/tmp/report.pdf', displayName: 'report.pdf', absolutePath: '/tmp/report.pdf',
      scope: 'external', exists: true, fileRefId: 'ref-one', capabilities: ['openExternal', 'revealInFolder', 'copyPath'],
    };
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Outside workspace' } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ reference })));
    await expect(resolveWorkspaceFileReference('/tmp/report.pdf', { conversationId: 'session' })).resolves.toEqual(reference);
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/api/files/resolve-reference', {
      method: 'POST', body: JSON.stringify({ spaceId: space.id, path: '/tmp/report.pdf', conversationId: 'session' }),
    });
  });

  it('returns no managed reference when the path is unavailable', async () => {
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 }));
    await expect(resolveWorkspaceFileReference('missing.html', { conversationId: 'session' })).resolves.toBeNull();
  });

  it('uploads a file into the requested subdirectory', async () => {
    apiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ space })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource }), { status: 201 }));
    const file = new File(['hello'], 'file.html', { type: 'text/html' });

    await expect(uploadWorkspaceFile(file, 'nested', { projectId: 'project one' }))
      .resolves.toMatchObject({ id: 'file-1', path: 'nested/file.html' });
    const request = apiFetch.mock.calls[1] as [string, RequestInit];
    expect(request[0]).toBe('/api/files/spaces/space-1/upload');
    expect(request[1].method).toBe('POST');
    expect(request[1].body).toBeInstanceOf(FormData);
    expect((request[1].body as FormData).get('directory')).toBe('nested');
    expect((request[1].body as FormData).get('file')).toBe(file);
  });

  it('still resolves local or library files when the context space is unavailable', async () => {
    apiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Unavailable' } }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ resource })));

    await expect(resolveWorkspaceFileReference('today-proactive-xopc-review.html', { conversationId: 'session' }))
      .resolves.toMatchObject({ fileId: 'file-1', workspaceRelativePath: 'nested/file.html' });
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/files/resolve', {
      method: 'POST',
      body: JSON.stringify({ path: 'today-proactive-xopc-review.html', conversationId: 'session' }),
    });
  });

  it('fetches binary blobs directly when a resolved file resource id is provided', async () => {
    apiFetch.mockResolvedValueOnce(new Response('binary-bytes'));

    const blob = await fetchWorkspaceFileBlob('report.pdf', { conversationId: 'session' }, { id: 'space-library.abc' });
    expect(await blob.text()).toBe('binary-bytes');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/files/space-library.abc/content', { headers: { Accept: '*/*' } });
  });

  it('deletes a managed file by its opaque resource id', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
    await expect(deleteWorkspaceFile('space/file one')).resolves.toBeUndefined();
    expect(apiFetch).toHaveBeenCalledWith('/api/files/space%2Ffile%20one', { method: 'DELETE' });
  });
});
vi.mock('@/features/chat/session/session-manager', () => ({ SessionManager: class { async materialize() {} } }));
