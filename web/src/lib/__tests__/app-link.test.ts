// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  decorateAppLinks,
  openDesktopSystemSettingsPane,
  openExternalHttpLink,
  resolveAppLink,
  tryOpenDesktopSystemSettingsRoute,
} from '../app-link';

afterEach(() => {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

describe('app links', () => {
  it('keeps trusted setup routes inside the app and rejects unsafe scheme aliases', () => {
    expect(resolveAppLink('xopc://app/mcp-setup/goal')).toEqual({ kind: 'internal-route', route: '/mcp-setup/goal' });
    expect(resolveAppLink('/mcp-setup/goal')).toEqual({ kind: 'internal-route', route: '/mcp-setup/goal' });
    expect(resolveAppLink('/configuration/browser/goal?conversationId=original')).toEqual({ kind: 'internal-route', route: '/configuration/browser/goal?conversationId=original' });
    expect(resolveAppLink('xopc://evil/mcp-setup/goal')).toEqual({ kind: 'blocked' });
    expect(resolveAppLink('xopc://user:secret@app/mcp-setup/goal')).toEqual({ kind: 'blocked' });
    expect(resolveAppLink('xopc://app//evil.example')).toEqual({ kind: 'blocked' });
  });
  it('resolves supported product, settings, and hash routes internally', () => {
    expect(resolveAppLink('xopc://open?kind=note&id=note%2Fone')).toEqual({
      kind: 'internal-route',
      route: '/notes/note%2Fone',
    });
    expect(resolveAppLink('xopc://settings/appearance?tab=theme')).toEqual({
      kind: 'internal-route',
      route: '/settings/appearance?tab=theme',
    });
    expect(resolveAppLink('#/chat/session-1')).toEqual({
      kind: 'internal-route',
      route: '/chat/session-1',
    });
  });

  it('resolves HTTP(S) links externally and blocks unsafe targets', () => {
    expect(resolveAppLink('https://example.com/docs')).toEqual({
      kind: 'external-http',
      url: 'https://example.com/docs',
    });
    expect(resolveAppLink('http://127.0.0.1:9999/site/demo')).toEqual({
      kind: 'external-http',
      url: 'http://127.0.0.1:9999/site/demo',
    });
    expect(resolveAppLink('javascript:alert(1)')).toEqual({ kind: 'blocked' });
    expect(resolveAppLink('file:///tmp/private')).toEqual({ kind: 'blocked' });
    expect(resolveAppLink('https://user:password@example.com')).toEqual({ kind: 'blocked' });
    expect(resolveAppLink('/api/config')).toEqual({ kind: 'blocked' });
  });

  it('decorates only external links with safe new-tab attributes', () => {
    const root = document.createElement('div');
    root.innerHTML = '<a href="https://example.com">external</a><a href="#/notes/note-1">internal</a>';

    decorateAppLinks(root);

    const [external, internal] = [...root.querySelectorAll<HTMLAnchorElement>('a')];
    expect(external?.target).toBe('_blank');
    expect(external?.rel).toContain('noopener');
    expect(external?.rel).toContain('noreferrer');
    expect(internal?.target).toBe('');
  });

  it('uses the Electron bridge when available', async () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { shell: { openExternalUrl } },
    });

    await expect(openExternalHttpLink('https://example.com/docs')).resolves.toEqual({ ok: true });

    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/docs');
  });

  it('resolves allowlisted OS system settings deep links and triggers Electron settings bridge', async () => {
    expect(resolveAppLink('xopc://open?kind=settings&id=system%3Astorage')).toEqual({
      kind: 'internal-route',
      route: '/settings/system?open=storage',
    });
    expect(resolveAppLink('xopc://open?kind=settings&id=system%3AfullDisk')).toEqual({
      kind: 'internal-route',
      route: '/settings/system?open=fullDisk',
    });
    expect(resolveAppLink('x-apple.systempreferences:com.apple.settings.Storage')).toEqual({
      kind: 'blocked',
    });

    await expect(tryOpenDesktopSystemSettingsRoute('/settings/system?open=storage')).resolves.toBe(false);

    const openPrivacy = vi.fn(async () => ({ ok: true as const }));
    const openPermissionGuide = vi.fn(async () => ({ ok: true }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { system: { openPrivacy, openPermissionGuide } },
    });

    await expect(tryOpenDesktopSystemSettingsRoute('/settings/system?open=storage')).resolves.toBe(true);
    expect(openPrivacy).toHaveBeenCalledWith('storage');
    expect(openPermissionGuide).not.toHaveBeenCalled();

    await expect(openDesktopSystemSettingsPane('fullDisk')).resolves.toBe(true);
    expect(openPermissionGuide).toHaveBeenCalledWith('fullDisk');

    openPermissionGuide.mockRejectedValueOnce(new Error('non-main window'));
    await expect(openDesktopSystemSettingsPane('fullDisk')).resolves.toBe(true);
    expect(openPrivacy).toHaveBeenCalledWith('fullDisk');
  });
});
