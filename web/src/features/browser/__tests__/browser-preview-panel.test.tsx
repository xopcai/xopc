// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';

import { BrowserPreviewPanel } from '../browser-preview-panel';
import type { BrowserPreviewStatus } from '../managed-browser-control';

const preview = vi.hoisted(() => ({
  data: undefined as BrowserPreviewStatus | undefined,
  mutate: vi.fn(async () => {}),
  resume: vi.fn(),
  focusChrome: vi.fn(async () => {}),
  resumeChrome: vi.fn(async () => {}),
}));
vi.mock('../managed-browser-control', async importOriginal => ({
  ...await importOriginal<typeof import('../managed-browser-control')>(),
  useBrowserPreviewStatus: () => preview,
  resumeManagedBrowserTask: preview.resume,
  focusChromeExtensionTab: preview.focusChrome,
  resumeChromeExtensionTask: preview.resumeChrome,
}));

beforeEach(() => {
  preview.data = undefined;
  preview.mutate.mockClear();
  preview.resume.mockReset();
  preview.focusChrome.mockReset().mockResolvedValue(undefined);
  preview.resumeChrome.mockReset().mockResolvedValue(undefined);
});

it('shows Chrome tab focus and resume controls for running, needs_user, and privacy-paused states', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () => act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
  const target = {
    available: true, mode: 'extension', status: 'running', url: 'https://example.org',
    browserSessionId: 'session-1', runId: 'run-1', previewTargetId: 'page-1',
  } satisfies BrowserPreviewStatus;
  const button = (pattern: RegExp) => Array.from(container.querySelectorAll('button')).find(node => pattern.test(node.textContent ?? ''));
  try {
    preview.data = target;
    await render();
    expect(container.textContent).toMatch(/Running in your Chrome tab|任务正在你的 Chrome 标签页中运行/);
    await act(async () => button(/View in Chrome|前往 Chrome 查看/)!.click());
    expect(preview.focusChrome).toHaveBeenCalledWith('conversation');

    preview.data = { ...target, status: 'needs_user', reason: 'Complete login in Chrome' };
    await render();
    expect(container.textContent).toContain('Complete login in Chrome');
    await act(async () => button(/Done, resume|已完成，继续/)!.click());
    expect(preview.resumeChrome).toHaveBeenCalledWith('conversation');
    expect(preview.mutate).toHaveBeenCalledOnce();

    preview.data = { ...target, previewTargetId: 'page-3', privacyPaused: true };
    await render();
    expect(container.textContent).toMatch(/保护敏感信息|protect sensitive information/);
    expect(container.textContent).toMatch(/对话会显示接管入口|the chat will show how to take over/);
    expect(container.querySelector('video, button')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
