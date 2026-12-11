// Up/Down arrow recall of previously-sent messages for the current session,
// modeled after a shell history walk. State lives in a ref so unrelated
// re-renders don't disturb the walk; a wire-input event (real user typing)
// clears the walk so subsequent arrow presses start fresh.

import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { parseUserTurnDocument } from '@xopcai/gateway-contract';

import { getWireCaretOffset } from '@/features/chat/composer/composer-editor-wire';
import {
  applyComposerHistoryAppended,
  applyComposerHistoryCleared,
  getComposerInputHistory,
  loadComposerInputHistory,
  recordComposerInputHistory,
} from '@/features/chat/composer/composer-input-history';
import type { ResetEditorOptions } from '@/features/chat/composer/composer.types';

export function useInputHistoryWalk(opts: {
  scopeKey: string | null;
  getHistory: () => readonly string[];
  editorRef: MutableRefObject<HTMLDivElement | null>;
  valueRef: MutableRefObject<string>;
  resetEditor: (opts?: ResetEditorOptions) => void;
  onWireInput: (wire: string, caret: number) => void;
}): {
  clearWalk: () => void;
  onWireInputClearWalk: (wire: string, caret: number) => void;
  tryInputHistoryArrow: (dir: 'up' | 'down') => boolean;
} {
  const { scopeKey, getHistory, editorRef, valueRef, resetEditor, onWireInput } = opts;

  const walkRef = useRef<{ index: number; stash: string } | null>(null);

  const clearWalk = useCallback(() => {
    walkRef.current = null;
  }, []);

  useEffect(() => {
    clearWalk();
  }, [scopeKey, clearWalk]);

  const onWireInputClearWalk = useCallback(
    (wire: string, caret: number) => {
      walkRef.current = null;
      onWireInput(wire, caret);
    },
    [onWireInput],
  );

  const tryInputHistoryArrow = useCallback(
    (dir: 'up' | 'down'): boolean => {
      if (!scopeKey) return false;
      const history = getHistory();
      if (history.length === 0) return false;

      const walk = walkRef.current;
      const el = editorRef.current;
      const caret = el ? getWireCaretOffset(el) : 0;
      const value = valueRef.current;

      if (dir === 'up') {
        if (walk == null) {
          if (caret !== 0) return false;
          walkRef.current = { index: 0, stash: value };
          const line = history[0];
          if (!line) return false;
          resetEditor({ nextText: line, caretOffset: line.length, focus: true });
          return true;
        }
        if (walk.index >= history.length - 1) return true;
        walk.index += 1;
        const line = history[walk.index];
        if (!line) return false;
        resetEditor({ nextText: line, caretOffset: line.length, focus: true });
        return true;
      }

      if (walk == null) return false;
      walk.index -= 1;
      if (walk.index < 0) {
        const stash = walk.stash;
        walkRef.current = null;
        resetEditor({ nextText: stash, caretOffset: stash.length, focus: true });
        return true;
      }
      const line = history[walk.index];
      if (!line) return false;
      resetEditor({ nextText: line, caretOffset: line.length, focus: true });
      return true;
    },
    [scopeKey, getHistory, editorRef, valueRef, resetEditor],
  );

  return { clearWalk, onWireInputClearWalk, tryInputHistoryArrow };
}

export function useComposerInputHistoryWalk(opts: {
  conversationId: string | null;
  editorRef: MutableRefObject<HTMLDivElement | null>;
  valueRef: MutableRefObject<string>;
  resetEditor: (opts?: ResetEditorOptions) => void;
  onWireInput: (wire: string, caret: number) => void;
}): {
  onUserTextCommitted: (text: string, targetConversationId?: string) => void;
  onWireInputClearWalk: (wire: string, caret: number) => void;
  tryInputHistoryArrow: (dir: 'up' | 'down') => boolean;
} {
  const { conversationId, editorRef, valueRef, resetEditor, onWireInput } = opts;

  const activeConversationRef = useRef(conversationId);
  activeConversationRef.current = conversationId;

  const getHistory = useCallback(
    () => (conversationId ? getComposerInputHistory(conversationId) : []),
    [conversationId],
  );

  const { clearWalk, onWireInputClearWalk, tryInputHistoryArrow } = useInputHistoryWalk({
    scopeKey: conversationId,
    getHistory,
    editorRef,
    valueRef,
    resetEditor,
    onWireInput,
  });

  useEffect(() => {
    if (conversationId) void loadComposerInputHistory(conversationId, true);
    const onAppend = (event: Event) => {
      if (applyComposerHistoryAppended((event as CustomEvent).detail) === conversationId) clearWalk();
    };
    const onClear = (event: Event) => {
      if (applyComposerHistoryCleared((event as CustomEvent).detail) === conversationId) clearWalk();
    };
    const onReconnect = () => { if (conversationId) void loadComposerInputHistory(conversationId, true); };
    window.addEventListener('composer-history-appended', onAppend);
    window.addEventListener('composer-history-cleared', onClear);
    window.addEventListener('gateway-realtime-connected', onReconnect);
    return () => {
      window.removeEventListener('composer-history-appended', onAppend);
      window.removeEventListener('composer-history-cleared', onClear);
      window.removeEventListener('gateway-realtime-connected', onReconnect);
    };
  }, [conversationId, clearWalk]);

  const onUserTextCommitted = useCallback(
    (text: string, targetConversationId = conversationId) => {
      if (targetConversationId && !parseUserTurnDocument(text)) recordComposerInputHistory(targetConversationId, text);
      if (targetConversationId === activeConversationRef.current) clearWalk();
    },
    [conversationId, clearWalk],
  );

  return { onUserTextCommitted, onWireInputClearWalk, tryInputHistoryArrow };
}
