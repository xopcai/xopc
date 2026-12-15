// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchCloseActiveShortcut } from '@/lib/close-active-shortcut';

import { NoteFullscreenReader } from '../note-fullscreen-reader';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../note-tag-bar', () => ({
  NoteBacklinksSection: () => null,
}));

vi.mock('../note-read-aloud-controls', () => ({
  NoteReadAloudControls: () => <button type="button" aria-label="朗读笔记">朗读</button>,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('NoteFullscreenReader', () => {
  it('renders note title, tags, markdown body, and closes when clicking exit fullscreen', async () => {
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <NoteFullscreenReader
            open
            onOpenChange={onOpenChange}
            noteId="note-1"
            title="深度架构评审"
            untitledLabel="无标题笔记"
            time="12月15日 20:30"
            tags={['architecture', 'notes']}
            content={'## 核心目标\n\n保持阅读体验专注且流畅。\n\n## 下一步\n\n- [ ] 完成上线'}
            emptyPreviewLabel="暂无内容"
            outlineLabel="大纲"
            zh
            readAloudInput={() => ({
              source: { type: 'note', id: 'note-1', title: '深度架构评审' },
              text: '深度架构评审',
              language: 'zh-CN',
            })}
            readAloudLabels={{
              read: '朗读',
              preparing: '准备中',
              pause: '暂停',
              resume: '继续',
              retry: '重试',
              stop: '停止',
            }}
          />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const dialog = document.body.querySelector<HTMLElement>('[data-note-fullscreen-reader]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('深度架构评审');
    expect(dialog?.textContent).toContain('#architecture');
    expect(dialog?.textContent).toContain('保持阅读体验专注且流畅。');

    const exitBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="退出全屏阅读"]');
    expect(exitBtn).not.toBeNull();

    await act(async () => {
      exitBtn?.click();
      await Promise.resolve();
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('closes fullscreen reading when Cmd+W close-active shortcut is dispatched', async () => {
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <NoteFullscreenReader
            open
            onOpenChange={onOpenChange}
            noteId="note-1"
            title="评审记录"
            untitledLabel="无标题笔记"
            time=""
            content="正文内容"
            emptyPreviewLabel="暂无内容"
            outlineLabel="大纲"
            zh
            readAloudInput={() => ({
              source: { type: 'note', id: 'note-1', title: '评审记录' },
              text: '评审记录',
              language: 'zh-CN',
            })}
            readAloudLabels={{
              read: '朗读',
              preparing: '准备中',
              pause: '暂停',
              resume: '继续',
              retry: '重试',
              stop: '停止',
            }}
          />
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    let handled = false;
    await act(async () => {
      handled = dispatchCloseActiveShortcut();
      await Promise.resolve();
    });

    expect(handled).toBe(true);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
