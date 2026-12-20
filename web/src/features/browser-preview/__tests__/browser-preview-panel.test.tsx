// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { BrowserActivityCard } from '@/features/chat/messages/browser-activity-card';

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

it('keeps browser actions mutually exclusive and shows a recoverable handback failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () => act(async () => root.render(
    <MemoryRouter>
      <BrowserActivityCard conversationId="conversation" runId="run" streaming={false} readonly={false} />
    </MemoryRouter>,
  ));
  const waiting = {
    mode: 'managed', status: 'needs_user', available: true, assistanceId: 'wait',
    assistanceCategory: 'login', runId: 'run', browserSessionId: 'session',
  } satisfies BrowserPreviewStatus;
  const button = (pattern: RegExp) => Array.from(container.querySelectorAll('button')).find(node => pattern.test(node.textContent ?? ''));
  const resume = /已扫码，继续|Scanned, resume|已完成，继续|Done, resume/;
  let fail!: (reason: Error) => void;
  preview.resume.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  try {
    preview.data = { ...waiting, approvalPending: true };
    await render();
    expect(button(resume)).toBeUndefined();
    preview.data = waiting;
    await render();
    expect(container.textContent).toMatch(/Sign in to continue|需要你登录/);
    await act(async () => button(resume)!.click());
    expect(button(/停止|Stop/)?.disabled).toBe(true);
    await act(async () => fail(new Error('connection lost')));
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/未能继续|Could not resume/);
    expect(button(resume)?.disabled).toBe(false);
    expect(preview.mutate).toHaveBeenCalledOnce();
    preview.data = { ...waiting, assistanceStatus: 'queued', status: 'running' };
    await render();
    expect(button(resume)).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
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

    await act(async () => root.render(
      <MemoryRouter>
        <BrowserActivityCard conversationId="conversation" runId="run-1" streaming readonly={false} />
      </MemoryRouter>,
    ));
    expect(container.textContent).toMatch(/Chrome 预览已暂停|Chrome preview paused/);
    expect(container.querySelector('button')?.textContent).toMatch(/查看说明|View details|查看操作指引|View instructions/);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
