import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

import type { EditorTextSelection } from '@/components/editor-text-selection';
import { Button } from '@/components/ui/button';

export type NoteSelectionPromptAction = 'summary' | 'todo' | 'polish' | 'ask';

export function buildNoteSelectionChatPrompt(action: NoteSelectionPromptAction, text: string, zh: boolean): string {
  switch (action) {
    case 'summary':
      return zh ? `请帮我总结下面这段笔记：\n\n${text}` : `Summarize this selection:\n\n${text}`;
    case 'todo':
      return zh ? `请从下面这段笔记中提取可执行的待办事项：\n\n${text}` : `Extract actionable to-dos from this selection:\n\n${text}`;
    case 'polish':
      return zh ? `请帮我润色改写下面这段笔记：\n\n${text}` : `Polish and rewrite this selection:\n\n${text}`;
    case 'ask':
      return zh ? `请帮我分析或改写下面这段笔记：\n\n${text}` : `Help me analyze or rewrite this selection:\n\n${text}`;
  }
}

/** Routes selected note passages directly into the note-bound chat drawer. */
export function NoteSelectionActions({ selection, zh, onDismiss, onAsk }: {
  selection: EditorTextSelection; zh: boolean; onDismiss: () => void; onAsk: (prompt: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const tooLong = selection.text.length > 16_000;
  function dismiss() { onDismiss(); selection.restore(); }
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onDismiss(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onDismiss(); selection.restore(); } };
    const scroll = (event: Event) => { if (!root.current?.contains(event.target as Node) && !root.current?.contains(document.activeElement)) onDismiss(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', onDismiss); window.removeEventListener('scroll', scroll, true);
    };
  }, [selection, onDismiss]);
  useLayoutEffect(() => {
    const rect = root.current?.getBoundingClientRect(); if (!rect) return;
    const vv = window.visualViewport;
    const vx = vv?.offsetLeft ?? 0;
    const vy = vv?.offsetTop ?? 0;
    const vw = vv?.width ?? window.innerWidth;
    const vh = vv?.height ?? window.innerHeight;
    const left = Math.max(vx + 8, Math.min(selection.rect.left, vx + vw - rect.width - 8));
    const preferred = selection.rect.bottom + 10;
    const top = preferred + rect.height <= vy + vh - 8
      ? preferred
      : Math.max(vy + 8, Math.min(selection.rect.top - rect.height - 10, vy + vh - rect.height - 8));
    setPosition({ left, top });
  }, [selection]);
  const trigger = (action: NoteSelectionPromptAction) => onAsk(buildNoteSelectionChatPrompt(action, selection.text, zh));
  return createPortal(<div ref={root} role="region" data-note-selection-actions aria-keyshortcuts="Alt+Enter" aria-label={zh ? '笔记选段操作' : 'Note selection actions'}
    className="fixed z-[80] flex max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay text-fg shadow-popover"
    style={position} onPointerDown={event => { if ((event.target as Element).closest('button')) event.preventDefault(); }}>
    <div role="group" aria-label={zh ? '选段操作' : 'Selection actions'} className="flex shrink-0 flex-wrap items-center gap-1 p-1">
      <Button variant="ghost" className="text-xs" disabled={tooLong} onClick={() => trigger('summary')}>{zh ? '摘要' : 'Summarize'}</Button>
      <Button variant="ghost" className="text-xs" disabled={tooLong} onClick={() => trigger('todo')}>{zh ? '提取待办' : 'Extract to-dos'}</Button>
      <Button variant="ghost" className="text-xs" disabled={tooLong} onClick={() => trigger('polish')}>{zh ? '润色改写' : 'Polish'}</Button>
      <Button variant="ghost" className="text-xs" disabled={tooLong} onClick={() => trigger('ask')}>{zh ? '引用提问' : 'Ask about selection'}</Button>
      <button type="button" className="inline-flex size-9 items-center justify-center rounded-lg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" aria-label={zh ? '关闭选段操作' : 'Close selection actions'} onClick={dismiss}><X className="size-4" /></button>
    </div>
    {tooLong ? <p className="px-3 pb-3 text-xs text-fg-muted">{zh ? '请选择不超过 16000 字的片段。' : 'Select up to 16,000 characters.'}</p> : null}
  </div>, document.body);
}
