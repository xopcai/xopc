// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { EditorTextSelection } from '@/components/editor-text-selection';
import { NoteSelectionActions } from '../note-selection-actions';

let root: ReturnType<typeof createRoot>; let container: HTMLDivElement;
const insert = vi.fn(); const dismiss = vi.fn(); const restore = vi.fn(); const ask = vi.fn();
const selection = (): EditorTextSelection => ({ text: 'Only the selected passage', rect: { left: 100, right: 300, top: 100, bottom: 130 }, insertAfter: insert, restore });
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); vi.resetAllMocks();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const render = (value = selection()) => act(() => root.render(<NoteSelectionActions selection={value} zh onDismiss={dismiss} onAsk={ask} />));
const button = (text: string) => [...document.querySelectorAll('button')].find(button => button.textContent === text)!;

it('routes quick actions directly into note chat with the selected passage', () => {
  render();
  act(() => button('提取待办').click());
  expect(ask).toHaveBeenCalledWith('请从下面这段笔记中提取可执行的待办事项：\n\nOnly the selected passage');
  act(() => button('摘要').click());
  expect(ask).toHaveBeenCalledWith('请帮我总结下面这段笔记：\n\nOnly the selected passage');
  act(() => button('润色改写').click());
  expect(ask).toHaveBeenCalledWith('请帮我润色改写下面这段笔记：\n\nOnly the selected passage');
  expect(insert).not.toHaveBeenCalled();
});

it('passes an immutable quote to the question flow and restores selection on Escape', () => {
  render();
  act(() => button('引用提问').click());
  expect(ask).toHaveBeenCalledWith('请帮我分析或改写下面这段笔记：\n\nOnly the selected passage');
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(dismiss).toHaveBeenCalled();
  expect(restore).toHaveBeenCalled();
});

it('disables selection actions when the passage exceeds 16,000 characters', () => {
  render({ ...selection(), text: 'a'.repeat(16_001) });
  expect(button('摘要').disabled).toBe(true);
  expect(button('引用提问').disabled).toBe(true);
  expect(document.body.textContent).toContain('16000');
});
