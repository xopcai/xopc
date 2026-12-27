// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  insertComposerText,
  isComposerCaretAtEnd,
  scrollComposerCaretIntoView,
} from '@/features/chat/composer/composer-editor-scroll';
import { createComposerSentinelBr } from '@/features/chat/composer/composer-editor-wire';

function setCaret(node: Node, offset: number): void {
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('composer-editor-scroll', () => {
  afterEach(() => {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  it('treats caret at end of text and on a trailing empty line as end of editor', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    document.body.append(root);

    const text = document.createTextNode('line 1');
    root.append(text);
    setCaret(text, text.length);
    expect(isComposerCaretAtEnd(root)).toBe(true);

    const trailingLine = document.createElement('div');
    trailingLine.append(document.createElement('br'));
    root.append(trailingLine);
    setCaret(trailingLine, 0);
    expect(isComposerCaretAtEnd(root)).toBe(true);
  });

  it('returns false when text, pills, or extra lines follow the caret', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    document.body.append(root);

    const first = document.createElement('div');
    first.textContent = 'line 1';
    const emptyMiddle = document.createElement('div');
    emptyMiddle.append(document.createElement('br'));
    const last = document.createElement('div');
    last.textContent = 'line 3';
    root.append(first, emptyMiddle, last);

    setCaret(first.firstChild!, 3);
    expect(isComposerCaretAtEnd(root)).toBe(false);

    setCaret(emptyMiddle, 0);
    expect(isComposerCaretAtEnd(root)).toBe(false);

    // Trailing pill after caret is also not at end.
    root.replaceChildren();
    const prefix = document.createTextNode('hi ');
    const pill = document.createElement('span');
    pill.dataset.skill = 'summarize';
    pill.textContent = '/summarize';
    root.append(prefix, pill);
    setCaret(prefix, prefix.length);
    expect(isComposerCaretAtEnd(root)).toBe(false);
  });

  it('scrolls directly to scrollHeight when caret is at the end', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    const text = document.createTextNode('a'.repeat(500));
    root.append(text);
    document.body.append(root);
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 640 });
    root.scrollTop = 0;

    setCaret(text, text.length);
    scrollComposerCaretIntoView(root);

    expect(root.scrollTop).toBe(640);
  });

  it('scrolls to reveal a middle caret line with vertical padding when below viewport', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    root.style.paddingTop = '8px';
    root.style.paddingBottom = '8px';
    const first = document.createElement('div');
    first.textContent = 'line 1';
    const emptyMiddle = document.createElement('div');
    const br = document.createElement('br');
    emptyMiddle.append(br);
    const last = document.createElement('div');
    last.textContent = 'line 3';
    root.append(first, emptyMiddle, last);
    document.body.append(root);

    root.scrollTop = 0;
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 700 });
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 10, 400, 128),
    );
    // Simulate Chromium returning an empty collapsed range rect on <div><br></div>,
    // while the <br> itself reports the actual line box below the 128px viewport.
    vi.spyOn(br, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 280, 0, 24),
    );

    setCaret(emptyMiddle, 0);
    scrollComposerCaretIntoView(root);

    // visibleBottom = 10 + 128 - 8 = 130; caretBottom = 304; delta = 174
    expect(root.scrollTop).toBe(174);
  });

  it('scrolls up when a middle caret sits above the visible viewport', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    root.style.paddingTop = '8px';
    root.style.paddingBottom = '8px';
    const first = document.createElement('div');
    const br = document.createElement('br');
    first.append(br);
    const last = document.createElement('div');
    last.textContent = 'tail';
    root.append(first, last);
    document.body.append(root);

    root.scrollTop = 200;
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 700 });
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 100, 400, 128),
    );
    vi.spyOn(br, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 60, 0, 24),
    );

    setCaret(first, 0);
    scrollComposerCaretIntoView(root);

    // visibleTop = 100 + 8 = 108; caretTop = 60; delta = 48 -> 200 - 48 = 152
    expect(root.scrollTop).toBe(152);
  });

  it('clears a lone sentinel BR before inserting text or newline on an empty editor', () => {
    const root = document.createElement('div');
    root.contentEditable = 'true';
    root.append(createComposerSentinelBr());
    document.body.append(root);
    setCaret(root, 0);

    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });

    insertComposerText(root, '\n');

    expect(root.querySelector('br[data-composer-sentinel]')).toBeNull();
    expect(execCommand).toHaveBeenCalledWith('insertText', false, '\n');
  });
});
