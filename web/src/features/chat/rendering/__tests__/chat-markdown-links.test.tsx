// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatMarkdownRenderer as MarkdownView } from '../markdown/chat-markdown-renderer';
import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { useLocaleStore } from '@/stores/locale-store';
import { AutomationRunLinkContext } from '../../product-delivery/automation-run-link-context';

const mounted: Array<{ container: HTMLDivElement; unmount: () => void }> = [];

beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(entry.unmount);
    entry.container.remove();
  }
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
  useLocaleStore.setState({ language: 'en' });
});

function LocationProbe() {
  const location = useLocation();
  return <output data-location>{`${location.pathname}${location.search}`}</output>;
}

function renderMarkdown(
  content = '[Example](https://example.com)',
  onWorkspaceFileOpen?: (target: WorkspaceFileLinkTarget) => void,
  initialEntry = '/',
  onWorkspaceFileOpenExternal?: (target: WorkspaceFileLinkTarget) => void,
): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <AutomationRunLinkContext.Provider value={new Map([['bound-task', 'original-run']])}>
          <MarkdownView
            content={content}
            onWorkspaceFileOpen={onWorkspaceFileOpen}
            onWorkspaceFileOpenExternal={onWorkspaceFileOpenExternal}
          />
        </AutomationRunLinkContext.Provider>
        <LocationProbe />
      </MemoryRouter>,
    );
  });
  mounted.push({ container, unmount: () => root.unmount() });
  return container;
}

describe('chat Markdown links', () => {
  it('binds old message links to immutable tool results from the same turn', () => {
    const container = renderMarkdown('[查看运行情况](xopc://open?kind=automation&id=bound-task)', undefined, '/chat/config');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('#/automations?automation=bound-task&view=run&run=original-run');
  });
  it('preserves an explicit execution instead of replacing it with a turn binding', () => {
    const container = renderMarkdown('[查看运行情况](xopc://open?kind=automation&id=bound-task&runId=another-run)');
    expect(container.querySelector('a')?.getAttribute('href')).toContain('run=another-run');
  });
  it('opens legacy run links as execution progress rather than task editing', () => {
    const container = renderMarkdown('[查看运行情况](xopc://open?kind=automation&id=a1)', undefined, '/chat/config');
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('#/automations?automation=a1&view=run');
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toContain('preview=%2Ftasks%2Fautomations%3Fautomation%3Da1%26view%3Drun');
  });

  const key = 'agent:coder:webchat:default:direct:chat_801605448ec548c9b90d1c4eb5024727';
  const url = `xopc://open?kind=session&key=${key}`;

  it.each([
    `[Open in xopc](${url})`,
    `[${url}](${url})`,
    url,
    `<${url}>`,
    `[新会话](<${url}> "会话详情")`,
    `[新会话][session]\n\n[session]: ${url}`,
    `[${url.replace('_', '\\_')}]\\(${url.replace('_', '\\_')}\\)`,
    `**新会话链接：**\n\n${url}。`,
  ])('opens the reported session link: %s', (markdown) => {
    const container = renderMarkdown(markdown);
    const anchor = container.querySelector('a');
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(anchor?.getAttribute('href')).toBe(`#/chat/${encodeURIComponent(key)}`);
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe(`/chat/${encodeURIComponent(key)}`);
  });

  it('localizes generic labels while preserving descriptive titles', () => {
    useLocaleStore.setState({ language: 'zh' });
    const container = renderMarkdown(`[Open in xopc](${url}) [需求讨论](${url})`);
    const anchors = container.querySelectorAll('a');
    expect(anchors[0]?.textContent).toBe('打开会话');
    expect(anchors[1]?.textContent).toBe('需求讨论');
    expect(anchors[1]?.title).toBe('打开会话');
  });

  it('renders unavailable targets as plain text without availability noise', () => {
    useLocaleStore.setState({ language: 'zh' });
    const container = renderMarkdown('[无效](xopc://open?kind=session) micjoyce90@gmail.com [危险](javascript:alert%281%29)');
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toContain('无效 micjoyce90@gmail.com 危险');
    expect(container.textContent).not.toContain('链接不可用');
  });

  it('preserves native modified-click navigation', () => {
    const container = renderMarkdown(`[新会话](${url})`);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => container.querySelector('a')?.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(container.querySelector('[data-location]')?.textContent).toBe('/');
  });

  it('reports external opening failures', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { shell: { openExternalUrl: vi.fn(async () => ({ ok: false, error: 'Failed' })) } },
    });
    const container = renderMarkdown();
    await act(async () => {
      container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Unable to open this link');
  });

  it('opens external links separately by default', () => {
    const anchor = renderMarkdown().querySelector('a');

    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toContain('noopener');
    expect(anchor?.getAttribute('rel')).toContain('noreferrer');
  });

  it('keeps internal product links in the app', () => {
    const container = renderMarkdown('[Note](xopc://open?kind=note&id=note-1)');
    const anchor = container.querySelector('a');

    expect(anchor?.getAttribute('href')).toBe('#/notes/note-1');
    expect(anchor?.getAttribute('target')).toBeNull();

    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe('/notes/note-1?returnTo=%2F');
  });

  it.each(['xopc://open?kind=note&id=note-1', '/notes/note-1'])('previews a note link from chat: %s', (href) => {
    const container = renderMarkdown(`[Note](${href})`, undefined, '/chat/session-1?view=full');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe('/chat/session-1?view=full&note=note-1');
  });

  it.each([
    ['xopc://open?kind=project&id=p1', '/projects/p1'],
    ['xopc://open?kind=automation&id=a1', '/tasks/automations?automation=a1'],
    ['xopc://open?kind=local_app&id=app1', '/apps/app1'],
  ])('opens a product preview from chat: %s', (href, preview) => {
    const container = renderMarkdown(`[Open](${href})`, undefined, '/chat/c1');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    const location = new URL(container.querySelector('[data-location]')!.textContent, 'https://xopc.local');
    expect(location.pathname).toBe('/chat/c1');
    expect(location.searchParams.get('preview')).toBe(preview);
  });

  it.each(['/settings/agent-browser', '/capabilities/skills', '/user-model'])('keeps intentional page navigation from chat: %s', (href) => {
    const container = renderMarkdown(`[Open](${href})`, undefined, '/chat/c1');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe(href);
  });

  it.each(['xopc://open?kind=note&id=note-1', '/notes/note-1'])('previews a note from Personal AI without leaving the conversation: %s', (href) => {
    const container = renderMarkdown(`[Note](${href})`, undefined, '/assistant?view=full');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe('/assistant?view=full&note=note-1');
  });

  it('previews related products from Personal AI', () => {
    const container = renderMarkdown('[Project](/projects/p1)', undefined, '/assistant');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[data-location]')?.textContent).toBe('/assistant?preview=%2Fprojects%2Fp1');
  });

  it('uses the Electron bridge for external link clicks', async () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { shell: { openExternalUrl } },
    });
    const anchor = renderMarkdown().querySelector('a');

    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));

    await vi.waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/'));
  });

  it.each([
    '来源：ithome.com/1/017/078.htm。更多内容见原文。',
    '[查看来源](ithome.com/1/017/078.htm)',
    '[查看来源][source]\n\n[source]: ithome.com/1/017/078.htm',
  ])('opens a scheme-less source URL from Personal AI as a web link: %s', async (markdown) => {
    const openExternalUrl = vi.fn(async () => ({ ok: true as const }));
    const openFile = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { shell: { openExternalUrl } },
    });
    const container = renderMarkdown(markdown, openFile, '/assistant');
    const anchor = container.querySelector('a');

    expect(anchor?.getAttribute('href')).toBe('https://ithome.com/1/017/078.htm');
    expect(anchor?.target).toBe('_blank');
    await act(async () => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(openExternalUrl).toHaveBeenCalledWith('https://ithome.com/1/017/078.htm');
    expect(openFile).not.toHaveBeenCalled();
  });

  it('preserves workspace paths with dotted names alongside bare web links', () => {
    const container = renderMarkdown(
      './example.com/report.html docs/v1.0/intro.md report.md help.aliyun.com/zh/model-studio/update-log',
      vi.fn(),
    );
    expect([...container.querySelectorAll('a')].map(anchor => anchor.getAttribute('href'))).toEqual([
      '/xopc/workspace/file?path=example.com%2Freport.html',
      '/xopc/workspace/file?path=docs%2Fv1.0%2Fintro.md',
      '/xopc/workspace/file?path=report.md',
      'https://help.aliyun.com/zh/model-studio/update-log',
    ]);
  });

  it('opens a bare non-ASCII output filename as a workspace file', () => {
    const onOpen = vi.fn();
    const container = renderMarkdown(
      '已完成：**销售明细查询-按客户分类汇总-2026-09-02.xlsx**',
      onOpen,
    );
    const anchor = container.querySelector('a.markdown-file-link');

    expect(anchor?.textContent).toBe('销售明细查询-按客户分类汇总-2026-09-02.xlsx');
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(onOpen).toHaveBeenCalledWith({
      path: '销售明细查询-按客户分类汇总-2026-09-02.xlsx',
      kind: 'workspace-relative',
      line: undefined,
    });
  });

  it('normalizes a file URL before opening the workspace file', () => {
    const onOpen = vi.fn();
    const container = renderMarkdown('[下载](file:///Users/me/My%20Report.xlsx)', onOpen);
    const anchor = container.querySelector('a');

    expect(anchor?.getAttribute('href')).toBe('/xopc/workspace/file?path=%2FUsers%2Fme%2FMy+Report.xlsx');
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(onOpen).toHaveBeenCalledWith({
      path: '/Users/me/My Report.xlsx',
      kind: 'absolute',
    });
  });

  it('opens a delegated result workspace link from chat Markdown', () => {
    const onOpen = vi.fn();
    const container = renderMarkdown(
      '完整文件：[ai-news-brief-2026-10-07.md](xopc://workspace/file?path=ai-news-brief-2026-10-07.md)',
      onOpen,
    );
    const anchor = container.querySelector('a');

    expect(anchor?.getAttribute('href')).toBe('/xopc/workspace/file?path=ai-news-brief-2026-10-07.md');
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(onOpen).toHaveBeenCalledWith({
      path: 'ai-news-brief-2026-10-07.md',
      kind: 'workspace-relative',
      line: undefined,
    });
  });
  it('preserves an explicit internal-link title and normalizes same-origin absolute hash routes', () => {
    const href = `${window.location.origin}/#/notes/note-1`;
    const container = renderMarkdown(`[Note](${href} "My descriptive title")`);
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('#/notes/note-1');
    expect(anchor?.title).toBe('My descriptive title');
  });

  it('retains JSX/TSX mention extensions and line numbers without linking code text', () => {
    const openFile = vi.fn();
    const container = renderMarkdown('src/components/app.tsx:18 · ui/view.jsx#L3 · `src/skip.tsx`', openFile);
    const links = container.querySelectorAll('a.markdown-file-link');
    expect(links).toHaveLength(2);
    act(() => links[0]?.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true})));
    expect(openFile).toHaveBeenCalledWith({path: 'src/components/app.tsx', line: 18, kind: 'workspace-relative'});
    expect(container.querySelector('code a')).toBeNull();
  });

  it.each(['detail', '中文', 'a%20', 'reference.md'])('keeps footnote %s scoped and scrolls locally without external opening or route changes', name => {
    const content = `Text[^${name}].\n\n[^${name}]: Footnote content.`;
    const first = renderMarkdown(content);
    const second = renderMarkdown(content);
    const reference = first.querySelector<HTMLAnchorElement>('sup a')!;
    const target = first.querySelector<HTMLElement>(`[id="${reference.getAttribute('href')!.slice(1)}"]`)!;
    const scroll = vi.fn(); target.scrollIntoView = scroll;
    const external = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(target).toBeTruthy();
    expect(second.querySelector('sup a')?.getAttribute('href')).not.toBe(reference.getAttribute('href'));
    expect(reference.target).toBe('');
    act(() => reference.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true})));
    expect(scroll).toHaveBeenCalledWith({block: 'nearest', behavior: 'auto'});
    expect(document.activeElement).toBe(target);
    expect(first.querySelector('[data-location]')?.textContent).toBe('/');
    expect(external).not.toHaveBeenCalled();
    external.mockRestore();
  });

  it('ignores an earlier external failure after a later link opens successfully', async () => {
    let rejectFirst: ((value: {ok: false; error: string}) => void) | undefined;
    const bridge = vi.fn().mockImplementationOnce(() => new Promise(resolve => { rejectFirst = resolve; }))
      .mockResolvedValue({ok: true});
    Object.defineProperty(window, 'electronAPI', {configurable: true, value: {shell: {openExternalUrl: bridge}}});
    const container = renderMarkdown('[First](https://example.com/first) [Second](https://example.com/second)');
    const links = container.querySelectorAll('a');
    await act(async () => {
      links[0]?.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
      links[1]?.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
    });
    await act(async () => rejectFirst?.({ok: false, error: 'Outdated failure'}));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each(['xopc://open?kind=note&id=report.md', '#/notes/report.md', '/notes/report.md'])('keeps route %s internal even when its ID looks like a filename', href => {
    const openFile = vi.fn();
    const container = renderMarkdown(`[Note](${href})`, openFile, '/chat/c1');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('#/notes/report.md');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true})));
    expect(openFile).not.toHaveBeenCalled();
    expect(container.querySelector('[data-location]')?.textContent).toBe('/chat/c1?note=report.md');
  });

  it('opens workspace file links in the default app on Cmd+Click in macOS Electron while keeping normal click in-app', () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: {} },
    });
    const openFile = vi.fn();
    const openFileExternal = vi.fn();
    const container = renderMarkdown(
      '[2026-12-24-hotfix-v0-0-142-summary.html](xopc://workspace/file?path=2026-12-24-hotfix-v0-0-142-summary.html)',
      openFile,
      '/',
      openFileExternal,
    );
    const anchor = container.querySelector('a')!;

    const modEvent = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => anchor.dispatchEvent(modEvent));
    expect(modEvent.defaultPrevented).toBe(true);
    expect(openFileExternal).toHaveBeenCalledWith({
      path: '2026-12-24-hotfix-v0-0-142-summary.html',
      kind: 'workspace-relative',
      line: undefined,
    });
    expect(openFile).not.toHaveBeenCalled();

    const plainEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => anchor.dispatchEvent(plainEvent));
    expect(plainEvent.defaultPrevented).toBe(true);
    expect(openFile).toHaveBeenCalledWith({
      path: '2026-12-24-hotfix-v0-0-142-summary.html',
      kind: 'workspace-relative',
      line: undefined,
    });
  });

  it('opens workspace file links in the default app on Ctrl+Click in Windows Electron', () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'win32', shell: {} },
    });
    const openFile = vi.fn();
    const openFileExternal = vi.fn();
    const container = renderMarkdown(
      '[report.html](xopc://workspace/file?path=report.html)',
      openFile,
      '/',
      openFileExternal,
    );
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    act(() => container.querySelector('a')?.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(openFileExternal).toHaveBeenCalledWith({
      path: 'report.html',
      kind: 'workspace-relative',
      line: undefined,
    });
    expect(openFile).not.toHaveBeenCalled();
  });

  it('does not invoke default-app workspace open on Cmd+Click outside Electron', () => {
    const openFile = vi.fn();
    const openFileExternal = vi.fn();
    const container = renderMarkdown(
      '[report.html](xopc://workspace/file?path=report.html)',
      openFile,
      '/',
      openFileExternal,
    );
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => container.querySelector('a')?.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(openFileExternal).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('opens library and media artifact links via onWorkspaceFileOpen instead of stripping them', () => {
    const openFile = vi.fn();
    const itemId = '11111111-1111-4111-8111-111111111111';
    const versionId = '22222222-2222-4222-8222-222222222222';
    const container = renderMarkdown(
      `[报告A](media://outbound/today-proactive-xopc-review---id.html) [报告B](xopc-space:${itemId}/${versionId}) [报告C](/api/spaces/items/${itemId}/versions/${versionId}/content)`,
      openFile,
    );
    const links = Array.from(container.querySelectorAll('a'));
    expect(links).toHaveLength(3);
    for (const link of links) {
      act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    }
    expect(openFile).toHaveBeenNthCalledWith(1, {
      path: 'media://outbound/today-proactive-xopc-review---id.html',
      kind: 'absolute',
    });
    expect(openFile).toHaveBeenNthCalledWith(2, {
      path: `xopc-space:${itemId}/${versionId}`,
      kind: 'absolute',
    });
    expect(openFile).toHaveBeenNthCalledWith(3, {
      path: `/api/spaces/items/${itemId}/versions/${versionId}/content`,
      kind: 'absolute',
    });
  });

  it('opens external HTTP links via Electron shell on Cmd+Click', async () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', shell: { openExternalUrl } },
    });
    const container = renderMarkdown('[Deploy](https://example.com/deploy)');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    act(() => container.querySelector('a')?.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/deploy'));
  });

});
