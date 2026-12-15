// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchHostEffect } from '@/features/chat/ui-surface/host-effects';
import { getWireCaretOffset } from '../composer-editor-wire';
import { dispatchFillChatComposer } from '../fill-composer-dispatch';
import { useComposerEditor } from '../use-composer-editor';

vi.mock('@/features/chat/palette/use-skill-label', () => {
  const label = (name: string) => name;
  return { useSkillLabel: () => label };
});

describe('composer height scheduling', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let editor: ReturnType<typeof useComposerEditor>;
  let frames: Map<number, FrameRequestCallback>;
  let resize: () => void;
  let reads: number;
  let height: number;
  let width: number;
  let rendering = false;
  function Harness({ seed, onReplace, conversationId }: { seed?: { id: number; text: string }; onReplace?: () => void; conversationId?: string }) {
    rendering = true;
    const selection = useRef(false);
    editor = useComposerEditor({ disabled: false, shouldSyncSelectionRef: selection, welcomeDraftSeed: seed, onExternalTextReplace: onReplace, conversationId });
    rendering = false;
    return <div ref={editor.editorRef} contentEditable suppressContentEditableWarning />;
  }
  const flush = () => act(() => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  });
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    frames = new Map();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<Harness />));
    height = 48;
    width = 300;
    reads = 0;
    Object.defineProperties(editor.editorRef.current!, {
      scrollHeight: { get: () => { reads++; return height; } },
      clientWidth: { get: () => width },
    });
    flush();
    reads = 0;
  });
  afterEach(() => {
    act(() => root.unmount());
    expect(frames.size).toBe(0);
    container.remove();
    vi.unstubAllGlobals();
  });
  it('measures a burst of draft changes once, grows to the cap, and shrinks after sending', () => {
    height = 300;
    for (let i = 0; i < 100; i++) editor.adjustHeight();
    expect(reads).toBe(0);
    flush();
    expect(reads).toBe(1);
    expect(editor.editorRef.current!.style.height).toBe('128px');
    height = 48;
    act(() => editor.resetEditor());
    flush();
    expect(editor.editorRef.current!.style.height).toBe('48px');
  });
  it('remeasures wrapped text after a width change and cancels pending work on unmount', () => {
    width = 200;
    height = 80;
    act(() => resize());
    flush();
    expect(editor.editorRef.current!.style.height).toBe('80px');
    reads = 0;
    act(() => resize());
    flush();
    expect(reads).toBe(0);
    editor.adjustHeight();
    act(() => root.unmount());
    expect(frames.size).toBe(0);
  });
  it('applies a discussion draft after render without notifying the parent during render', () => {
    const callbackPhases: boolean[] = [];
    const replace = () => callbackPhases.push(rendering);
    act(() => root.render(<Harness seed={{ id: 1, text: 'Discuss the report evidence' }} onReplace={replace} />));
    expect(editor.value).toBe('Discuss the report evidence');
    expect(callbackPhases).toEqual([false]);
    act(() => root.render(<Harness seed={{ id: 1, text: 'Discuss the report evidence' }} onReplace={replace} />));
    expect(callbackPhases).toEqual([false]);
  });

  it('appends a Rich UI handoff to the originating draft and ignores it after switching conversations', () => {
    const onReplace = vi.fn();
    const handoff = { kind: 'fill_composer', text: 'Summarize the results', replace: false } as const;
    act(() => root.render(<Harness conversationId="source" onReplace={onReplace} />));
    act(() => editor.resetEditor({ nextText: 'Draft with attachments' }));
    act(() => { dispatchHostEffect(handoff, { conversationId: 'source' }); });
    expect(editor.value).toBe('Draft with attachments\n\nSummarize the results');
    expect(onReplace).not.toHaveBeenCalled();

    act(() => root.render(<Harness conversationId="other" onReplace={onReplace} />));
    act(() => editor.resetEditor({ nextText: 'Other conversation draft' }));
    act(() => { dispatchHostEffect(handoff, { conversationId: 'source' }); });
    expect(editor.value).toBe('Other conversation draft');
    expect(onReplace).not.toHaveBeenCalled();

    expect(dispatchHostEffect(handoff)).toBe(false);
    act(() => { dispatchHostEffect({ ...handoff, replace: true }, { conversationId: 'other' }); });
    expect(editor.value).toBe('Summarize the results');
    expect(onReplace).toHaveBeenCalledTimes(1);

    act(() => dispatchFillChatComposer('Legacy replacement'));
    expect(editor.value).toBe('Legacy replacement');
    expect(onReplace).toHaveBeenCalledTimes(2);
  });

  it('positions the DOM caret at caretOffset on fill-chat-composer events', () => {
    const prompt = '帮我持续跟进一下「」，有进展或到时间再提醒我';
    const expectedOffset = '帮我持续跟进一下「'.length;

    act(() => dispatchFillChatComposer(prompt, undefined, undefined, { caretOffset: expectedOffset, replace: true }));
    expect(editor.value).toBe(prompt);
    expect(editor.cursor).toBe(expectedOffset);
    expect(document.activeElement).toBe(editor.editorRef.current);
    expect(getWireCaretOffset(editor.editorRef.current!)).toBe(expectedOffset);

    const appendedPrompt = '以后重点帮我盯着「」相关的动态';
    const appendedInnerOffset = '以后重点帮我盯着「'.length;
    act(() => dispatchFillChatComposer(appendedPrompt, undefined, undefined, { caretOffset: appendedInnerOffset, replace: false }));
    const expectedAppendedOffset = prompt.length + 2 + appendedInnerOffset;
    expect(editor.cursor).toBe(expectedAppendedOffset);
    expect(getWireCaretOffset(editor.editorRef.current!)).toBe(expectedAppendedOffset);
    flush();
  });

  it('scrolls to the bottom after resizing when scrollCaretIntoView is requested', () => {
    const el = editor.editorRef.current!;
    height = 520;
    el.scrollTop = 0;

    // Simulate onInput scheduling adjustHeight() first, followed by paste requesting caret reveal.
    editor.adjustHeight();
    editor.adjustHeight({ scrollCaretIntoView: true });
    expect(reads).toBe(0);

    flush();
    expect(reads).toBe(1);
    expect(el.style.height).toBe('128px');
    expect(el.scrollTop).toBe(520);
  });

  it('scrolls to the bottom after resetEditor focuses long text at the end', () => {
    const el = editor.editorRef.current!;
    height = 460;
    el.scrollTop = 0;

    act(() => {
      editor.resetEditor({
        nextText: Array.from({ length: 15 }, (_, i) => `Paragraph ${i + 1}`).join('\n'),
        focus: true,
      });
    });
    flush();

    expect(el.style.height).toBe('128px');
    expect(el.scrollTop).toBe(460);
  });

});
