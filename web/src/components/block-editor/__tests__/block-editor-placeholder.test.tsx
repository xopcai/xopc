// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';

import { BlockEditor, isEmptyParagraphAtDocEdge } from '../block-editor';

vi.mock('../link-bubble-menu', () => ({ LinkBubbleMenu: () => null }));

const mounted: Array<{ container: HTMLDivElement; unmount: () => void }> = [];

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(document, 'elementFromPoint', {
  configurable: true,
  value: () => document.body,
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(entry.unmount);
    entry.container.remove();
  }
});

function renderEditor(content: string, onChange = vi.fn()): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter>
        <BlockEditor initialContent={content} onChange={onChange} />
      </MemoryRouter>,
    );
  });
  mounted.push({ container, unmount: () => root.unmount() });
  return container;
}

function getMountedEditor(container: HTMLDivElement): Editor {
  const proseMirror = container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror');
  if (!proseMirror?.editor) {
    throw new Error('ProseMirror editor instance not mounted');
  }
  return proseMirror.editor;
}

describe('BlockEditor placeholder & paste safety', () => {
  it('does not throw RangeError when pasting long multi-block content with a trailing empty paragraph', async () => {
    const onChange = vi.fn();
    const container = renderEditor('', onChange);
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());

    const editor = getMountedEditor(container);
    const longParagraph = 'a'.repeat(700);
    const pastedMarkdown = `${longParagraph}\n\n# Heading\n\n\`\`\`ts\nconst x = 1;\n\`\`\``;

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [],
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? pastedMarkdown : ''),
      },
    });

    expect(() => {
      act(() => {
        editor.view.dom.dispatchEvent(pasteEvent);
      });
    }).not.toThrow();

    expect(editor.getText()).toContain(longParagraph);
    expect(editor.getText()).toContain('Heading');
  });

  it('does not throw RangeError when inserting content that places an empty paragraph beyond previous doc size', async () => {
    const container = renderEditor('');
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());

    const editor = getMountedEditor(container);
    const longText = 'b'.repeat(700);

    expect(() => {
      act(() => {
        editor.commands.insertContent([
          { type: 'paragraph', content: [{ type: 'text', text: longText }] },
          { type: 'paragraph' },
        ]);
      });
    }).not.toThrow();

    expect(editor.state.doc.content.size).toBeGreaterThan(655);
  });

  it('shows placeholder on empty initial paragraph and trailing empty paragraph, but not middle empty paragraph', async () => {
    const placeholderText = 'Type something...';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <MemoryRouter>
          <BlockEditor initialContent="" placeholder={placeholderText} onChange={vi.fn()} />
        </MemoryRouter>,
      );
    });
    mounted.push({ container, unmount: () => root.unmount() });

    await vi.waitFor(() => expect(container.querySelector('.ProseMirror p')).not.toBeNull());
    const editor = getMountedEditor(container);

    // Initial empty paragraph gets placeholder
    expect(container.querySelector('.ProseMirror p')?.getAttribute('data-placeholder')).toBe(placeholderText);

    // Middle empty paragraph between two paragraphs does not get placeholder
    act(() => {
      editor.commands.setContent([
        { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Last' }] },
      ]);
      // Place cursor in the middle empty paragraph (after <p>First</p> which has nodeSize 7)
      editor.commands.setTextSelection(8);
    });
    const paragraphs = [...container.querySelectorAll('.ProseMirror p')];
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[1].getAttribute('data-placeholder')).toBe('');

    // Trailing empty paragraph after a heading gets placeholder when cursor is inside it
    act(() => {
      editor.commands.setContent([
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph' },
      ]);
      editor.commands.focus('end');
    });
    const trailingP = container.querySelector('.ProseMirror p');
    expect(trailingP?.getAttribute('data-placeholder')).toBe(placeholderText);
  });

  it('isEmptyParagraphAtDocEdge returns null safely for out-of-range positions', async () => {
    const container = renderEditor('');
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());
    const editor = getMountedEditor(container);

    expect(isEmptyParagraphAtDocEdge(editor, 0)).toBe('first');
    expect(isEmptyParagraphAtDocEdge(editor, 655)).toBeNull();
    expect(isEmptyParagraphAtDocEdge(editor, -1)).toBeNull();
  });

  it('does not crash or corrupt table cells when pasting an attachment link inside a table', async () => {
    const container = renderEditor('| File | Note |\n| --- | --- |\n| a | b |');
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror table')).not.toBeNull());
    const editor = getMountedEditor(container);

    let firstBodyCellPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell' && firstBodyCellPos === -1) {
        firstBodyCellPos = pos + 2;
        return false;
      }
      return undefined;
    });
    expect(firstBodyCellPos).toBeGreaterThan(-1);

    expect(() => {
      act(() => {
        editor.commands.setTextSelection(firstBodyCellPos);
        editor.commands.insertContent('[report.pdf](xopc-attachment://notes/note-1/att-1)');
      });
    }).not.toThrow();

    expect(container.querySelectorAll('.ProseMirror table td')).toHaveLength(2);
  });

  it('does not open the slash command menu when pasting a URL containing slashes', async () => {
    const container = renderEditor('');
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());
    const editor = getMountedEditor(container);

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [],
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'https://example.com/code' : ''),
      },
    });

    act(() => {
      editor.commands.focus('end');
      editor.view.dom.dispatchEvent(pasteEvent);
    });

    expect(editor.getText()).toContain('https://example.com/code');
    expect(document.querySelector('[data-slash-menu-root]')).toBeNull();
  });

  it('does not swallow text paste when noteId is absent and clipboard also includes an image item', async () => {
    const container = renderEditor('');
    await vi.waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());
    const editor = getMountedEditor(container);

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ type: 'image/png', getAsFile: () => new File(['x'], 'clip.png', { type: 'image/png' }) }],
        types: ['text/plain', 'Files'],
        getData: (type: string) => (type === 'text/plain' ? 'Copied table text' : ''),
      },
    });

    act(() => {
      editor.commands.focus('end');
      editor.view.dom.dispatchEvent(pasteEvent);
    });

    expect(editor.getText()).toContain('Copied table text');
  });
});
