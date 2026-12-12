// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';
import { UserModelPage } from '../user-model-page';

const mockTree = {
  memoryDir: '/Users/tester/.xopc/memory',
  profile: {
    docId: 'profile',
    relPath: 'PROFILE.md',
    kind: 'profile',
    title: '关于你',
    scopeType: 'global',
    scopeId: '',
    summary: '核心画像',
    contentHash: 'h1',
    lineCount: 16,
    charCount: 320,
    entryCount: 2,
    updatedAt: Date.now(),
    indexedAt: Date.now(),
  },
  projects: [
    {
      docId: 'project-xopc',
      relPath: 'projects/xopc.md',
      kind: 'project',
      title: 'xopc 项目',
      scopeType: 'project',
      scopeId: 'xopc',
      summary: '架构决策与发布规范',
      contentHash: 'h2',
      lineCount: 12,
      charCount: 240,
      entryCount: 1,
      updatedAt: Date.now(),
      indexedAt: Date.now(),
    },
  ],
  topics: [],
  agents: [],
  journals: [],
  archives: [],
  recentRevisionCount: 2,
  totalEntries: 3,
  profileCharLimit: 2500,
};

const mockProfileDoc = {
  docId: 'profile',
  relPath: 'PROFILE.md',
  frontmatter: {
    id: 'profile',
    title: '关于你',
    kind: 'profile',
    scope: 'global',
    scopeType: 'global',
    scopeId: '',
    summary: '核心画像',
    updated: '2026-12-12',
  },
  narrativeSummary: '你是 Alex，全栈架构师，喜欢先给结论再给代码的中文回复风格。',
  sections: [
    { title: 'AI 眼中的你', lineStart: 10, lineEnd: 11, bodyText: '你是 Alex...', entries: [] },
    {
      title: '协作偏好与规则',
      lineStart: 13,
      lineEnd: 16,
      bodyText: '',
      entries: [
        {
          entryKey: 'e1',
          docId: 'profile',
          sectionTitle: '协作偏好与规则',
          lineStart: 14,
          lineEnd: 14,
          entryDate: '2026-12-10',
          pinned: true,
          isHardRule: false,
          checked: null,
          origin: 'explicit',
          rawText: '- [2026-12-10] [置顶] 技术讨论先给结论再给代码',
          cleanText: '技术讨论先给结论再给代码',
          normalizedHash: 'nh1',
        },
      ],
    },
  ],
  entries: [],
  rawMarkdown: '---\nid: profile\ntitle: 关于你\n---\n\n## AI 眼中的你\n你是 Alex\n',
  contentHash: 'h1',
  lineCount: 16,
  charCount: 320,
  updatedAt: Date.now(),
};

const mockRevisions = [
  {
    revisionId: 'rev-1',
    batchId: 'b1',
    docId: 'profile',
    relPath: 'PROFILE.md',
    docTitle: '关于你',
    actor: 'agent_tool',
    action: 'update',
    summary: '新增偏好：先给结论再给代码',
    diffUnified: '--- a/PROFILE.md\n+++ b/PROFILE.md\n@@ -1,1 +1,2 @@\n+- [2026-12-10] 技术讨论先给结论再给代码',
    createdAt: Date.now(),
  },
];

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

describe('UserModelPage (Memory 2.0 Modified Option A)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useLocaleStore.setState({ language: 'zh' });
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/memory/tree')) {
        return new Response(JSON.stringify(mockTree), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/memory/docs/profile')) {
        return new Response(JSON.stringify({ doc: mockProfileDoc }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/memory/revisions')) {
        return new Response(JSON.stringify({ revisions: mockRevisions }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/user-model?view=about')) {
        return new Response(JSON.stringify({ settings: { memoryEnabled: true, showMemoryReferences: true, sensitiveWritePolicy: 'confirm' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders dual-pane Modified Option A with AI portrait, quick-correction box, card view, and 1-click Markdown toggle', async () => {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter initialEntries={['/user-model']}>
            <UserModelPage />
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await flush();

    expect(container.textContent).toContain('AI 眼中的你');
    expect(container.textContent).toContain('你是 Alex');
    expect(container.textContent).toContain('技术讨论先给结论再给代码');
    expect(container.textContent).toContain('xopc 项目');

    const mdBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Markdown 源码'));
    expect(mdBtn).toBeTruthy();
    await act(async () => {
      mdBtn!.click();
    });
    const textarea = container.querySelector('textarea');
    expect(textarea?.value).toContain('id: profile');
  });

  it('shows revision timeline with expandable red/green diff and revert button', async () => {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter initialEntries={['/user-model?pane=timeline']}>
            <UserModelPage />
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await flush();

    expect(container.textContent).toContain('新增偏好：先给结论再给代码');
    expect(container.textContent).toContain('还原');
    const revBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('新增偏好：先给结论再给代码'));
    expect(revBtn).toBeTruthy();
    await act(async () => {
      revBtn!.click();
    });
    expect(container.textContent).toContain('+- [2026-12-10]');
  });
});
