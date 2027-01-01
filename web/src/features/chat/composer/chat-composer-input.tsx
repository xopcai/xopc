import { recordStartupPhase } from '@/lib/performance/diagnostics';
import { memo, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';

import {
  insertComposerText,
  type AdjustComposerHeightOptions,
} from '@/features/chat/composer/composer-editor-scroll';
import {
  getWireCaretOffset,
  handleComposerBackspace,
  normalizeOrphanComposerDom,
  serializeEditorToWire,
  stripLoneBrowserEmptyBr,
} from '@/features/chat/composer/composer-editor-wire';
import {
  dispatchPickerKey,
  type PickerKeyAdapter,
} from '@/features/chat/composer/picker-key-adapter';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { applyComposerPaste, resolveComposerPaste } from '@/features/chat/composer/composer-paste';
import type { PastedTextAttachment } from '@xopcai/composer-core/pasted-text';
import { syncComposerPlaceholderClass } from '@/features/chat/composer/use-composer-editor';
import { cn } from '@/lib/cn';

export interface ComposerKbdContext {
  /** Picker dispatcher list, in priority order. */
  adapters: readonly PickerKeyAdapter[];
  send: () => void;
  runBusy: boolean;
  /** Treat like runBusy for Enter: queue rows waiting to flush after the model went idle. */
  pendingFollowUpsCount: number;
  submitFollowUp?: () => void | Promise<void>;
  onEscapeWhileRunning?: () => void;
  editingFollowUpId: string | null;
  editingUserTurnId?: string | null;
  onCancelUserMessageEdit?: () => void;
  onCancelEditFollowUp: () => void;
  hasReplyTo?: boolean;
  onClearReplyTo?: () => void;
  attachmentsLen: number;
  contextRefsLen: number;
  isComposing: boolean;
  valueRef: MutableRefObject<string>;
  adjustHeight: (options?: AdjustComposerHeightOptions) => void;
  editorRef: MutableRefObject<HTMLDivElement | null>;
  tryInputHistoryArrow?: (dir: 'up' | 'down') => boolean;
  acceptEmptySuggestion?: () => boolean;
  cycleIdeaSlot?: (direction: 1 | -1) => boolean;
  onDismissIdeaSlot?: () => boolean;
}

export const ChatComposerInput = memo(function ChatComposerInput({
  editorRef,
  disabled,
  hidden,
  compact = false,
  isEmpty = true,
  placeholder,
  ariaLabel,
  onWireInput,
  adjustHeight,
  processFiles,
  processPastedText,
  setIsComposing,
  kbdRef,
  chatMessages,
}: {
  editorRef: MutableRefObject<HTMLDivElement | null>;
  disabled: boolean;
  hidden?: boolean;
  compact?: boolean;
  isEmpty?: boolean;
  placeholder: string;
  ariaLabel?: string;
  onWireInput: (wire: string, caret: number) => void;
  adjustHeight: (options?: AdjustComposerHeightOptions) => void;
  processFiles: (files: File[]) => Promise<void>;
  processPastedText: (paste: PastedTextAttachment) => Promise<void>;
  setIsComposing: (v: boolean) => void;
  kbdRef: MutableRefObject<ComposerKbdContext>;
  chatMessages: { clipboardFileTypeUnsupported: string };
}) {
  const isComposingRef = useRef(false);
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;
    if (serializeEditorToWire(el).length === 0) {
      syncComposerPlaceholderClass(el, '');
    }
  }, [editorRef]);
  useEffect(() => {
    if (disabled || hidden || !editorRef.current) return;
    const frame = requestAnimationFrame(() => recordStartupPhase('composer_ready_frame'));
    return () => cancelAnimationFrame(frame);
  }, [disabled, hidden, editorRef]);
  useEffect(() => {
    const el = editorRef.current;
    if (!el || disabled) return;
    const beforeInput = (event: InputEvent) => {
      if (event.inputType !== 'deleteContentBackward' || !event.cancelable
        || event.isComposing || isComposingRef.current) return;
      if (handleComposerBackspace(el)) event.preventDefault();
    };
    el.addEventListener('beforeinput', beforeInput);
    return () => el.removeEventListener('beforeinput', beforeInput);
  }, [disabled, editorRef]);
  return (
    <div
      ref={editorRef}
      hidden={hidden}
      role="textbox"
      aria-multiline="true"
      aria-label={ariaLabel ?? placeholder}
      contentEditable={!disabled}
      suppressContentEditableWarning
      spellCheck
      className={cn(
        'composer-input box-border m-0 w-full overflow-y-auto border-0 bg-transparent px-0 text-[0.9375rem] leading-6 text-fg focus:outline-none focus:ring-0 disabled:opacity-50',
        compact
          ? 'max-h-32 min-h-10 py-2'
          : 'max-h-32 min-h-16 py-2 @max-[30rem]/composer:max-h-28 @max-[30rem]/composer:min-h-11 @max-[30rem]/composer:py-1.5 @max-[30rem]/composer:text-sm @max-[30rem]/composer:leading-5',
        isEmpty && 'composer-input-empty',
      )}
      data-placeholder={placeholder}
      onInput={(e) => {
        const el = e.currentTarget;
        let wire = isComposingRef.current ? serializeEditorToWire(el) : normalizeOrphanComposerDom(el);
        // Deleting the last character leaves a browser caret BR, not a draft newline.
        const inputType = e.nativeEvent.inputType;
        if (!isComposingRef.current && inputType?.startsWith('delete') && wire === '\n'
          && stripLoneBrowserEmptyBr(el)) {
          wire = '';
        }
        syncComposerPlaceholderClass(el, wire, { composing: isComposingRef.current });
        onWireInput(wire, getWireCaretOffset(el));
        adjustHeight();
      }}
      onCompositionStart={() => {
        isComposingRef.current = true;
        setIsComposing(true);
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
        setIsComposing(false);
        queueMicrotask(() => {
          const el = editorRef.current;
          if (!el || isComposingRef.current) return;
          let wire = normalizeOrphanComposerDom(el);
          if (wire === '\n' && stripLoneBrowserEmptyBr(el)) {
            wire = '';
          }
          syncComposerPlaceholderClass(el, wire);
          onWireInput(wire, getWireCaretOffset(el));
          adjustHeight();
        });
      }}
      onPaste={async (e) => {
        const action = resolveComposerPaste(e.clipboardData);
        if (!action) return;

        e.preventDefault();
        await applyComposerPaste(action, {
          processFiles,
          processPastedText,
          insertText: (text) => insertComposerText(editorRef.current, text, adjustHeight),
          onUnsupportedFiles: () =>
            showComposerNotification('warning', chatMessages.clipboardFileTypeUnsupported),
        });
      }}
      onKeyDown={(e) => {
        const k = kbdRef.current;
        // IME confirmation must never select a picker item, submit, or insert a newline.
        if (k.isComposing || isComposingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;

        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat && k.runBusy && !k.editingUserTurnId && !k.editingFollowUpId && !disabled && !hidden
            && (k.valueRef.current.trim() || k.attachmentsLen > 0 || k.contextRefsLen > 0)) {
            void k.submitFollowUp?.();
          }
          return;
        }

        // 1. Pill-aware Backspace (handles single-char deletes that should swallow whole tokens).
        if (e.key === 'Backspace' && !k.isComposing && !isComposingRef.current && !e.nativeEvent.isComposing && editorRef.current) {
          if (handleComposerBackspace(editorRef.current)) {
            e.preventDefault();
            return;
          }
        }

        // 2. Picker dispatch (at-mention takes priority, then slash palette).
        if (dispatchPickerKey(k.adapters, e)) {
          return;
        }

        // 2b. Cycle template slots when a personal idea slot session is active.
        if (
          e.key === 'Tab' &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !k.isComposing &&
          !isComposingRef.current &&
          !e.nativeEvent.isComposing &&
          !disabled &&
          !hidden &&
          k.cycleIdeaSlot?.(e.shiftKey ? -1 : 1)
        ) {
          e.preventDefault();
          return;
        }

        // 3. Accept the contextual empty-state suggestion after picker key handling.
        // Keep Enter free to send attachment/reference-only drafts; Tab still fills the suggestion.
        const hasNonTextDraft = k.attachmentsLen > 0 || k.contextRefsLen > 0;
        if (
          (e.key === 'Tab' || (e.key === 'Enter' && !hasNonTextDraft)) &&
          !e.shiftKey &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !k.isComposing &&
          !isComposingRef.current && !e.nativeEvent.isComposing &&
          !disabled && !hidden && !k.runBusy && !k.pendingFollowUpsCount && !k.editingFollowUpId &&
          k.valueRef.current.length === 0 &&
          k.acceptEmptySuggestion?.()
        ) {
          e.preventDefault();
          return;
        }

        // 4. Input history walk (only when no picker open — adapters above already returned).
        if (!k.isComposing && !disabled && !hidden && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const dir = e.key === 'ArrowUp' ? 'up' : 'down';
          if (k.tryInputHistoryArrow?.(dir)) {
            e.preventDefault();
            k.adjustHeight();
            return;
          }
        }

        if (e.key === 'Escape' && !k.isComposing && k.editingUserTurnId) {
          e.preventDefault(); k.onCancelUserMessageEdit?.(); return;
        }

        // 5. Cancel editing of a queued follow-up.
        if (e.key === 'Escape' && !k.isComposing && k.editingFollowUpId) {
          e.preventDefault();
          k.onCancelEditFollowUp?.();
          return;
        }

        // 5b. Dismiss active quote/reply target.
        if (e.key === 'Escape' && !k.isComposing && !isComposingRef.current && k.hasReplyTo && k.onClearReplyTo) {
          e.preventDefault();
          k.onClearReplyTo();
          return;
        }

        // 5c. Exit active idea slot quick-fill mode.
        if (e.key === 'Escape' && !k.isComposing && !isComposingRef.current && k.onDismissIdeaSlot?.()) {
          e.preventDefault();
          return;
        }

        // 6. Arm double-Esc abort while running.
        if (e.key === 'Escape' && !k.isComposing && !isComposingRef.current) {
          if (!e.repeat && k.runBusy && !k.editingUserTurnId && !k.editingFollowUpId && !disabled && !hidden && k.onEscapeWhileRunning) {
            e.preventDefault();
            k.onEscapeWhileRunning();
            return;
          }
        }
        if (e.key === 'Enter' && e.shiftKey && !k.isComposing) {
          e.preventDefault();
          insertComposerText(editorRef.current, '\n', k.adjustHeight);
          return;
        }

        // 7. Send / steer (Enter sends when idle, steers when busy).
        const nativeComposing =
          typeof KeyboardEvent !== 'undefined' &&
          e.nativeEvent instanceof KeyboardEvent &&
          e.nativeEvent.isComposing;
        if (e.key === 'Enter' && !e.shiftKey && !k.isComposing && !isComposingRef.current && !nativeComposing && !disabled && !hidden) {
          e.preventDefault();
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          const hasDraft = Boolean(
            k.valueRef.current.trim() || k.attachmentsLen > 0 || k.contextRefsLen > 0,
          );
          if (hasDraft) k.send();
        }
      }}
    />
  );
});
