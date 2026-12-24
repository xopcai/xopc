// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveWorkspaceFileReference: vi.fn(),
  resolveFileReferenceAction: vi.fn(),
  showComposerNotification: vi.fn(),
}));

vi.mock('@/features/workspace/workspace-api', () => ({
  resolveWorkspaceFileReference: mocks.resolveWorkspaceFileReference,
  resolveFileReferenceAction: mocks.resolveFileReferenceAction,
}));

vi.mock('@/features/chat/composer/composer-notifications', () => ({
  showComposerNotification: mocks.showComposerNotification,
}));

import { openWorkspaceFileInDefaultApp } from '../open-workspace-file-external';

describe('openWorkspaceFileInDefaultApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'electronAPI');
  });

  it('opens a workspace file resource via Electron shell.openFileResource', async () => {
    const openFileResource = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: { openFileResource } },
    });
    mocks.resolveWorkspaceFileReference.mockResolvedValue({
      inputPath: '2026-12-24-hotfix-v0-0-142-summary.html',
      displayName: '2026-12-24-hotfix-v0-0-142-summary.html',
      scope: 'workspace',
      exists: true,
      fileId: 'file-123',
      capabilities: ['preview', 'edit'],
    });

    const ok = await openWorkspaceFileInDefaultApp(
      { path: '2026-12-24-hotfix-v0-0-142-summary.html', kind: 'workspace-relative' },
      { conversationId: 'conv-1', fallbackErrorMessage: 'Unable to open file' },
    );

    expect(ok).toBe(true);
    expect(mocks.resolveWorkspaceFileReference).toHaveBeenCalledWith(
      '2026-12-24-hotfix-v0-0-142-summary.html',
      { projectId: undefined, conversationId: 'conv-1', taskRunId: undefined },
    );
    expect(openFileResource).toHaveBeenCalledWith('file-123');
    expect(mocks.showComposerNotification).not.toHaveBeenCalled();
  });

  it('falls back to the default workspace when conversation-scoped resolution fails', async () => {
    const openFileResource = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: { openFileResource } },
    });
    mocks.resolveWorkspaceFileReference
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        inputPath: 'report.html',
        displayName: 'report.html',
        scope: 'workspace',
        exists: true,
        fileId: 'default-file-1',
        capabilities: ['preview'],
      });

    const ok = await openWorkspaceFileInDefaultApp(
      { path: 'report.html', kind: 'workspace-relative' },
      { conversationId: 'conv-1', fallbackErrorMessage: 'Unable to open file' },
    );

    expect(ok).toBe(true);
    expect(mocks.resolveWorkspaceFileReference).toHaveBeenNthCalledWith(2, 'report.html');
    expect(openFileResource).toHaveBeenCalledWith('default-file-1');
  });

  it('opens an external file reference via resolveFileReferenceAction and shell.openPath', async () => {
    const openPath = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: { openPath } },
    });
    mocks.resolveWorkspaceFileReference.mockResolvedValue({
      inputPath: '/Users/me/report.html',
      displayName: 'report.html',
      scope: 'external',
      exists: true,
      fileRefId: 'ref-9',
      capabilities: ['openExternal'],
    });
    mocks.resolveFileReferenceAction.mockResolvedValue({
      absolutePath: '/Users/me/report.html',
      isDirectory: false,
    });

    const ok = await openWorkspaceFileInDefaultApp(
      { path: '/Users/me/report.html', kind: 'absolute' },
      { conversationId: 'conv-1', fallbackErrorMessage: 'Unable to open file' },
    );

    expect(ok).toBe(true);
    expect(mocks.resolveFileReferenceAction).toHaveBeenCalledWith('ref-9', 'openExternal', {
      conversationId: 'conv-1',
    });
    expect(openPath).toHaveBeenCalledWith('/Users/me/report.html');
  });

  it('surfaces a warning notification when opening fails', async () => {
    const openFileResource = vi.fn(async () => ({ ok: false as const, error: 'File not found' }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: { openFileResource } },
    });
    mocks.resolveWorkspaceFileReference.mockResolvedValue({
      inputPath: 'missing.html',
      displayName: 'missing.html',
      scope: 'workspace',
      exists: true,
      fileId: 'file-missing',
      capabilities: ['preview'],
    });

    const ok = await openWorkspaceFileInDefaultApp(
      { path: 'missing.html', kind: 'workspace-relative' },
      { fallbackErrorMessage: 'Unable to open file' },
    );

    expect(ok).toBe(false);
    expect(mocks.showComposerNotification).toHaveBeenCalledWith(
      'warning',
      'File not found',
      undefined,
      { duration: 4000 },
    );
  });
});
