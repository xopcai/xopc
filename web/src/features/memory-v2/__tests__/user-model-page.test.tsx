// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';

vi.mock('@/components/block-editor', () => ({
  BlockEditor: ({ initialContent, onChange }: { initialContent: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Visual editor" defaultValue={initialContent} onChange={(event) => onChange(event.target.value)} />
  ),
}));

vi.mock('@/components/markdown/markdown-editor', () => ({
  MarkdownEditor: ({ initialContent, onChange }: { initialContent: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Markdown source editor" defaultValue={initialContent} onChange={(event) => onChange(event.target.value)} />
  ),
}));

import { MemoryCenterPage as UserModelPage } from '../memory-center-page';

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
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/memory/tree')) {
        return new Response(JSON.stringify(mockTree), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/memory/docs/profile/raw')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { rawMarkdown?: string };
        return new Response(JSON.stringify({
          doc: {
            ...mockProfileDoc,
            contentHash: 'h1-saved',
            rawMarkdown: parsed.rawMarkdown ?? mockProfileDoc.rawMarkdown,
          },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/memory/docs/profile')) {
        return new Response(JSON.stringify({ doc: mockProfileDoc }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/memory/revisions')) {
        return new Response(JSON.stringify({ revisions: mockRevisions }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/memory/settings')) {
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

  it('renders memory cards and opens the Markdown source from the visual editor', async () => {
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

    const editButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === '编辑原文');
    expect(editButton).toBeTruthy();
    await act(async () => { editButton!.click(); });
    await flush();

    const markdownButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Markdown');
    expect(markdownButton).toBeTruthy();
    await act(async () => { markdownButton!.click(); });
    await flush();
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Markdown source editor"]');
    expect(textarea?.value).toContain('id: profile');
  });

  it('supports visual editing with frontmatter preservation, markdown source editing, and rendered preview', async () => {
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

    // Switch to Visual Editor: frontmatter is hidden from the visual body.
    const visualBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '编辑原文');
    expect(visualBtn).toBeTruthy();
    await act(async () => { visualBtn!.click(); });
    await flush();

    const visualEditor = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Visual editor"]');
    expect(visualEditor).toBeTruthy();
    expect(visualEditor?.value).not.toContain('id: profile');
    expect(visualEditor?.value).toContain('## AI 眼中的你');

    // Edit in visual mode and verify frontmatter stays intact in Markdown source mode.
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        visualEditor,
        '## AI 眼中的你\n你是 Mic，偏好简洁中文。\n',
      );
      visualEditor!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const mdBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Markdown');
    await act(async () => { mdBtn!.click(); });
    await flush();

    const sourceEditor = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Markdown source editor"]');
    expect(sourceEditor?.value).toContain('---\nid: profile\ntitle: 关于你\n---');
    expect(sourceEditor?.value).toContain('你是 Mic，偏好简洁中文。');

    // Switch to rendered preview inside Markdown mode.
    const previewBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '预览');
    expect(previewBtn).toBeTruthy();
    await act(async () => { previewBtn!.click(); });
    await flush();
    expect(container.textContent).toContain('你是 Mic，偏好简洁中文。');
    expect(container.textContent).not.toContain('id: profile');

    // Save the combined YAML + edited body.
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('保存'));
    expect(saveBtn?.disabled).toBe(false);
    await act(async () => { saveBtn!.click(); });
    await flush();

    const saveCall = vi.mocked(globalThis.fetch).mock.calls.find(([input]) => String(input).includes('/api/memory/docs/profile/raw'));
    expect(saveCall).toBeDefined();
    const sent = JSON.parse(String(saveCall![1]?.body ?? '{}')) as { rawMarkdown: string };
    expect(sent.rawMarkdown).toContain('---\nid: profile\ntitle: 关于你\n---');
    expect(sent.rawMarkdown).toContain('你是 Mic，偏好简洁中文。');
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

  it('copies the memory directory path via the Electron clipboard bridge without throwing when navigator.clipboard rejects', async () => {
    const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand');
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const electronApiDescriptor = Object.getOwnPropertyDescriptor(window, 'electronAPI');
    const previousMode = useUiPreferencesStore.getState().settingsMode;
    const electronWriteText = vi.fn().mockResolvedValue(true);

    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new DOMException('Write permission denied.', 'NotAllowedError')) },
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { clipboard: { writeText: electronWriteText } },
    });

    try {
      useUiPreferencesStore.getState().setSettingsMode('advanced');
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <MemoryRouter initialEntries={['/user-model?pane=settings']}>
              <UserModelPage />
            </MemoryRouter>
          </SWRConfig>,
        );
      });
      await flush();

      const copyBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('~/.xopc/memory'));
      expect(copyBtn).toBeTruthy();

      await act(async () => {
        copyBtn!.click();
        await Promise.resolve();
      });
      await flush();

      expect(electronWriteText).toHaveBeenCalledWith('/Users/tester/.xopc/memory');
      expect(container.textContent).toContain('已复制路径');
    } finally {
      useUiPreferencesStore.getState().setSettingsMode(previousMode);
      if (execCommandDescriptor) Object.defineProperty(document, 'execCommand', execCommandDescriptor);
      else Reflect.deleteProperty(document, 'execCommand');
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else Reflect.deleteProperty(navigator, 'clipboard');
      if (electronApiDescriptor) Object.defineProperty(window, 'electronAPI', electronApiDescriptor);
      else Reflect.deleteProperty(window, 'electronAPI');
    }
  });

  it('gates MemoryRecallDebugger behind advanced settings mode on the privacy settings pane', async () => {
    const previousMode = useUiPreferencesStore.getState().settingsMode;
    try {
      useUiPreferencesStore.getState().setSettingsMode('simple');
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <MemoryRouter initialEntries={['/user-model?pane=settings']}>
              <UserModelPage />
            </MemoryRouter>
          </SWRConfig>,
        );
      });
      await flush();

      expect(container.textContent).toContain('隐私与记忆引擎');
      expect(container.textContent).not.toContain('召回测试沙盒');

      await act(async () => {
        useUiPreferencesStore.getState().setSettingsMode('advanced');
      });
      await flush();

      expect(container.textContent).toContain('召回测试沙盒');
    } finally {
      useUiPreferencesStore.getState().setSettingsMode(previousMode);
    }
  });
});
