// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import Link from '@tiptap/extension-link';
import StarterKit from '@tiptap/starter-kit';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import { Markdown } from 'tiptap-markdown';
import { describe, expect, it } from 'vitest';
import {
  NOTE_LINK_OPTIONS,
  NOTE_MARKDOWN_OPTIONS,
  NOTE_STARTER_KIT_OPTIONS,
  NOTE_TASK_ITEM_OPTIONS,
  serializeNoteMarkdown,
} from '@/components/block-editor/note-markdown';

import {
  normalizeMemoryMarkdownBody,
  replaceMemoryMarkdownBody,
  splitMemoryMarkdownFrontMatter,
} from '../memory-markdown';

describe('memory-markdown helpers', () => {
  it('splits and preserves YAML frontmatter verbatim', () => {
    const raw = `---
id: topic-general
title: 工作与知识笔记
kind: topic
scope: global
---

## 笔记

- [2026-12-10] [置顶] 先给结论再给代码
`;
    const { frontMatter, body } = splitMemoryMarkdownFrontMatter(raw);
    expect(frontMatter).toBe(`---
id: topic-general
title: 工作与知识笔记
kind: topic
scope: global
---

`);
    expect(body).toContain('## 笔记');
    expect(replaceMemoryMarkdownBody(raw, '## 笔记\n\n- [2026-12-14] 新条目\n')).toBe(
      `${frontMatter}## 笔记\n\n- [2026-12-14] 新条目\n`,
    );
  });

  it('unescapes date and badge brackets produced by markdown serializers on list lines', () => {
    const escaped = [
      '- \\[2026-12-10\\] \\[置顶\\] \\[硬规则\\] 禁止直接推送 main 分支',
      '- [ ] \\[2026-12-14\\] 整理周报',
      '普通段落中的 \\[2026-12-10\\] 保持不变',
    ].join('\n');

    expect(normalizeMemoryMarkdownBody(escaped)).toBe([
      '- [2026-12-10] [置顶] [硬规则] 禁止直接推送 main 分支',
      '- [ ] [2026-12-14] 整理周报',
      '普通段落中的 \\[2026-12-10\\] 保持不变',
    ].join('\n'));
  });

  it('round-trips a realistic Memory 2.0 document through Tiptap Markdown without losing frontmatter or badges', () => {
    const raw = `---
id: profile
title: 关于你
kind: profile
scope: global
---

## AI 眼中的你

你是 Alex，全栈工程师。

## 协作偏好与规则

- [2026-12-10] [置顶] [硬规则] 技术讨论先给结论再给代码 *(明确告知 · [原对话](xopc://chat/c1))*
- [ ] [2026-12-14] 跟进发布清单
`;

    const { frontMatter, body } = splitMemoryMarkdownFrontMatter(raw);
    const editor = new Editor({
      extensions: [
        StarterKit.configure(NOTE_STARTER_KIT_OPTIONS),
        TaskList,
        TaskItem.configure(NOTE_TASK_ITEM_OPTIONS),
        Link.configure(NOTE_LINK_OPTIONS),
        Markdown.configure(NOTE_MARKDOWN_OPTIONS),
      ],
      content: body,
    });

    try {
      const serialized = serializeNoteMarkdown(editor);
      const rebuilt = replaceMemoryMarkdownBody(raw, serialized);
      expect(rebuilt.startsWith(frontMatter)).toBe(true);
      expect(rebuilt).toContain('## AI 眼中的你');
      expect(rebuilt).toContain('- [2026-12-10] [置顶] [硬规则] 技术讨论先给结论再给代码');
      expect(rebuilt).toContain('[原对话](xopc://chat/c1)');
      expect(rebuilt).toContain('- [ ] [2026-12-14] 跟进发布清单');
    } finally {
      editor.destroy();
    }
  });
});
