import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';

import {
  scrollComposerCaretIntoView,
  type AdjustComposerHeightOptions,
} from '@/features/chat/composer/composer-editor-scroll';
import {
  applyWireToEditor,
  createComposerSentinelBr,
  getWireCaretOffset,
  isComposerBlockLike,
  isComposerSentinelBr,
  selectEditorTextRange,
  setComposerExternalTokens,
  updateComposerContextRefLabels,
  updateComposerSkillLabels,
  type ComposerContextRefResolver,
} from '@/features/chat/composer/composer-editor-wire';
import type { ResetEditorOptions } from '@/features/chat/composer/composer.types';
import { FILL_CHAT_COMPOSER_EVENT, type FillChatComposerDetail } from '@/features/chat/composer/fill-composer-dispatch';
import { getCachedExternalRuntimeCommandsSync } from '@/features/chat/api/registry-api';
import {
  externalWireTokensFromCommands,
  useExternalWireTokens,
} from '@/features/chat/palette/external-wire-tokens';

import { CHAT_COMPOSER_CAPABILITIES, type ComposerCapabilities } from './composer-capabilities';
import { useSkillLabel } from '@/features/chat/palette/use-skill-label';

const TEXTAREA_MAX_HEIGHT_PX = 128;

export function syncComposerPlaceholderClass(
  el: HTMLElement,
  wire: string,
  options?: { composing?: boolean },
): void {
  const empty = wire.length === 0;
  el.classList.toggle('composer-input-empty', empty);
  if (options?.composing) return;

  if (empty) {
    // Keep a sentinel <br> inside empty contentEditable hosts so browsers compute the caret
    // from the real line-height box instead of a top-aligned empty-block fallback.
    const hasOnlySentinel = el.childNodes.length === 1 && isComposerSentinelBr(el.firstChild);
    if (!hasOnlySentinel) {
      const sel = window.getSelection();
      const shouldRestoreCaret =
        document.activeElement === el ||
        Boolean(sel && sel.rangeCount > 0 && el.contains(sel.anchorNode));
      el.replaceChildren(createComposerSentinelBr());
      if (shouldRestoreCaret && sel) {
        const range = document.createRange();
        range.setStart(el, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  } else {
    for (const br of el.querySelectorAll('br[data-composer-sentinel]')) {
      if (isComposerBlockLike(br.nextSibling)) {
        br.removeAttribute('data-composer-sentinel');
      } else {
        br.remove();
      }
    }
  }
}

export interface UseComposerEditorOptions {
  disabled: boolean;
  receiveExternalFill?: boolean;
  capabilities?: Readonly<ComposerCapabilities>;
  agentId?: string;
  externalAgentId?: string;
  conversationId?: string | null;
  /** Initial value for composer instances whose draft is owned by a parent store. */
  initialValue?: string;
  /** Mirrors draft changes to an optional parent store. */
  onValueChange?: (value: string) => void;
  /** Route/session identity that should focus the editor when it changes. */
  autoFocusKey?: string | null;
  /** Fills the editor when user picks a welcome scenario. */
  welcomeDraftSeed?: ComposerDraftSeed | null;
  /** Run before full text replacement (welcome, fill) — e.g. clear attachments. */
  onExternalTextReplace?: (detail?: FillChatComposerDetail) => void;
  /**
   * Parent sets each render: `palette.open || atPicker.open || atRange != null`
   * so selection-driven cursor state stays in sync when pickers are open.
   */
  shouldSyncSelectionRef: MutableRefObject<boolean>;
  resolveContextRef?: ComposerContextRefResolver;
}

export type ComposerDraftSeed = { id: number; text: string; preserveDraft?: boolean; caretOffset?: number };

export interface UseComposerEditorReturn {
  value: string;
  cursor: number;
  isComposing: boolean;
  setIsComposing: (v: boolean) => void;

  editorRef: MutableRefObject<HTMLDivElement | null>;
  valueRef: MutableRefObject<string>;

  adjustHeight: (options?: AdjustComposerHeightOptions) => void;
  focusForExternalPaste: () => void;
  resetEditor: (opts?: ResetEditorOptions) => void;
  onWireInput: (wire: string, caret: number) => void;
}

export function useComposerEditor(options: UseComposerEditorOptions): UseComposerEditorReturn {
  const {
    disabled,
    initialValue = '',
    onValueChange,
    autoFocusKey,
    welcomeDraftSeed,
    onExternalTextReplace,
    shouldSyncSelectionRef,
    resolveContextRef,
  } = options;

  const capabilities = options.capabilities ?? CHAT_COMPOSER_CAPABILITIES;
  const externalTokenForceKind = !capabilities.commands && capabilities.skills ? 'skill' : undefined;
  const resolveSkillLabel = useSkillLabel(options.agentId, options.conversationId, capabilities.skills && !options.externalAgentId);
  const externalTokens = useExternalWireTokens(options.externalAgentId, { forceKind: externalTokenForceKind });
  const externalTokensRef = useRef(externalTokens);
  externalTokensRef.current = externalTokens;
  const externalAgentIdRef = useRef(options.externalAgentId);
  externalAgentIdRef.current = options.externalAgentId;

  const currentExternalTokens = useCallback(() => {
    if (externalTokensRef.current.length > 0 || !externalAgentIdRef.current) {
      return externalTokensRef.current;
    }
    return externalWireTokensFromCommands(
      getCachedExternalRuntimeCommandsSync(externalAgentIdRef.current),
      externalTokenForceKind,
    );
  }, [externalTokenForceKind]);

  const [value, setValue] = useState(initialValue);
  const [cursor, setCursor] = useState(initialValue.length);
  const [isComposing, setIsComposing] = useState(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  const cursorRef = useRef(cursor);
  const selectionRangeRef = useRef<Range | null>(null);
  const lastWelcomeDraftIdRef = useRef(0);
  const onValueChangeRef = useRef(onValueChange);

  const pendingFocusAfterEnableRef = useRef(true);
  const lastAutoFocusKeyRef = useRef<string | null>(null);
  const initializedEditorRef = useRef(false);

  valueRef.current = value;
  cursorRef.current = cursor;
  onValueChangeRef.current = onValueChange;

  const heightFrameRef = useRef<number | null>(null);
  const pendingScrollToCaretRef = useRef(false);
  const resizeEditorNow = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const prevScrollTop = el.scrollTop;
    el.style.height = 'auto';
    const scrollHeight = el.scrollHeight;
    el.style.height = `${Math.min(scrollHeight, TEXTAREA_MAX_HEIGHT_PX)}px`;
    if (pendingScrollToCaretRef.current) {
      pendingScrollToCaretRef.current = false;
      scrollComposerCaretIntoView(el, scrollHeight);
    } else if (prevScrollTop > 0 && el.scrollTop !== prevScrollTop) {
      el.scrollTop = prevScrollTop;
    }
  }, []);
  const adjustHeight = useCallback((options?: AdjustComposerHeightOptions) => {
    if (options?.scrollCaretIntoView) {
      pendingScrollToCaretRef.current = true;
    }
    if (heightFrameRef.current !== null) return;
    heightFrameRef.current = requestAnimationFrame(() => {
      heightFrameRef.current = null;
      resizeEditorNow();
    });
  }, [resizeEditorNow]);

  useEffect(() => () => {
    if (heightFrameRef.current !== null) cancelAnimationFrame(heightFrameRef.current);
    heightFrameRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      adjustHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [adjustHeight]);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el || isComposing) return;
    updateComposerSkillLabels(el, resolveSkillLabel);
    if (resolveContextRef) updateComposerContextRefLabels(el, resolveContextRef);
    // Scope changes refresh the resolvers even when there are no pills to resize.
    if (el.querySelector('[data-skill], [data-context-ref-id]')) resizeEditorNow();
  }, [resolveSkillLabel, resolveContextRef, isComposing, resizeEditorNow]);

  useLayoutEffect(() => {
    if (initializedEditorRef.current) return;
    const el = editorRef.current;
    if (!el) return;
    initializedEditorRef.current = true;
    if (resolveContextRef) updateComposerContextRefLabels(el, resolveContextRef);
    applyWireToEditor(el, initialValue, initialValue.length, capabilities, currentExternalTokens());
    syncComposerPlaceholderClass(el, initialValue);
    resizeEditorNow();
  }, [resizeEditorNow, initialValue, resolveContextRef, capabilities, currentExternalTokens]);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (el) {
      const caret = document.activeElement === el ? getWireCaretOffset(el) : undefined;
      applyWireToEditor(el, valueRef.current, caret, capabilities, currentExternalTokens());
      syncComposerPlaceholderClass(el, valueRef.current);
    }
  }, [capabilities, currentExternalTokens]);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    setComposerExternalTokens(el, externalTokens);
    if (isComposing) return;
    const wire = valueRef.current;
    const focused = document.activeElement === el;
    const caret = focused ? getWireCaretOffset(el) : undefined;
    // Never turn an unfinished typed `/query` into a pill while background runtime metadata loads.
    if (focused && caret !== undefined && /^\s*\/[^\s]+$/.test(wire) && caret === wire.length) return;
    const hasRenderedExternalPill = Boolean(el.querySelector('[data-external-skill], [data-slash-command]'));
    if (!wire.includes('/') && !hasRenderedExternalPill) return;
    applyWireToEditor(el, wire, caret, capabilities, externalTokens);
    syncComposerPlaceholderClass(el, wire);
  }, [externalTokens, capabilities, isComposing]);

  const focusForExternalPaste = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;

    el.focus({ preventScroll: true });
    const selection = window.getSelection();
    const range = selectionRangeRef.current;
    if (
      selection &&
      range?.startContainer.isConnected &&
      range.endContainer.isConnected &&
      el.contains(range.startContainer) &&
      el.contains(range.endContainer)
    ) {
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }

    applyWireToEditor(el, valueRef.current, cursorRef.current, capabilities, currentExternalTokens());
    syncComposerPlaceholderClass(el, valueRef.current);
  }, [capabilities, currentExternalTokens]);

  const resetEditor = useCallback(
    (opts?: ResetEditorOptions) => {
      const nextText = opts?.nextText ?? '';
      const rawCaretOffset = opts?.caretOffset ?? nextText.length;
      const caretOffset = Number.isFinite(rawCaretOffset)
        ? Math.max(0, Math.min(Math.trunc(rawCaretOffset), nextText.length))
        : nextText.length;
      const selectionEnd = typeof opts?.selectionEnd === 'number' && Number.isFinite(opts.selectionEnd)
        ? Math.max(caretOffset, Math.min(Math.trunc(opts.selectionEnd), nextText.length))
        : caretOffset;

      setValue(nextText);
      onValueChangeRef.current?.(nextText);
      valueRef.current = nextText;
      setCursor(caretOffset);
      cursorRef.current = caretOffset;
      selectionRangeRef.current = null;

      const el = editorRef.current;
      if (el) {
        if (opts?.focus) el.focus({ preventScroll: true });
        applyWireToEditor(el, nextText, caretOffset, capabilities, currentExternalTokens());
        if (selectionEnd > caretOffset) {
          selectEditorTextRange(el, caretOffset, selectionEnd);
        }
        syncComposerPlaceholderClass(el, nextText);
      }
      const shouldRevealCaret =
        nextText.length > 0 && Boolean(opts?.focus || (el && document.activeElement === el));
      adjustHeight(shouldRevealCaret ? { scrollCaretIntoView: true } : undefined);
    },
    [adjustHeight, capabilities, currentExternalTokens],
  );

  useEffect(() => {
    adjustHeight();
  }, [value, adjustHeight]);

  const trackedWelcomeRef = useRef(0);
  useLayoutEffect(() => {
    if (!welcomeDraftSeed || welcomeDraftSeed.id === trackedWelcomeRef.current) return;
    trackedWelcomeRef.current = welcomeDraftSeed.id;
    lastWelcomeDraftIdRef.current = welcomeDraftSeed.id;
    if (!welcomeDraftSeed.preserveDraft) onExternalTextReplace?.();
    const keepExisting = Boolean(welcomeDraftSeed.preserveDraft && valueRef.current.trim());
    resetEditor({
      nextText: keepExisting ? valueRef.current : welcomeDraftSeed.text,
      ...(!keepExisting && welcomeDraftSeed.caretOffset !== undefined ? { caretOffset: welcomeDraftSeed.caretOffset } : {}),
      focus: typeof globalThis.matchMedia === 'function'
        && globalThis.matchMedia('(hover: hover) and (pointer: fine)').matches,
    });
  }, [welcomeDraftSeed, onExternalTextReplace, resetEditor]);

  useLayoutEffect(() => {
    if (disabled) {
      pendingFocusAfterEnableRef.current = true;
      return;
    }

    const focusKey = autoFocusKey ?? null;
    const shouldFocusAfterEnable = pendingFocusAfterEnableRef.current;
    const shouldFocusForRoute = focusKey !== lastAutoFocusKeyRef.current;
    if (!shouldFocusAfterEnable && !shouldFocusForRoute) return;

    pendingFocusAfterEnableRef.current = true;
    const id = requestAnimationFrame(() => {
      const allowAutoFocus =
        typeof globalThis.matchMedia === 'function' &&
        globalThis.matchMedia('(hover: hover) and (pointer: fine)').matches;
      if (!allowAutoFocus || document.activeElement?.closest('[role="dialog"]')) return;
      const el = editorRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      // Cancelled frames (including StrictMode replay) must not consume the request.
      if (document.activeElement !== el) return;
      pendingFocusAfterEnableRef.current = false;
      lastAutoFocusKeyRef.current = focusKey;
    });
    return () => cancelAnimationFrame(id);
  }, [disabled, autoFocusKey]);

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;

    let listening = false;
    let rafId: number | null = null;
    let queued = false;
    let lastOffset = -1;

    const rememberSelection = () => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) {
        return null;
      }
      const next = getWireCaretOffset(el);
      cursorRef.current = next;
      selectionRangeRef.current = selection.getRangeAt(0).cloneRange();
      return next;
    };

    const flush = () => {
      rafId = null;
      queued = false;
      if (document.activeElement !== el) return;
      const next = rememberSelection();
      if (next === null) return;
      if (next === lastOffset) return;
      lastOffset = next;
      if (!shouldSyncSelectionRef.current) return;
      setCursor(next);
    };

    const onSelectionChange = () => {
      if (!listening) return;
      if (queued) return;
      queued = true;
      rafId = requestAnimationFrame(flush);
    };

    const attach = () => {
      if (listening) return;
      listening = true;
      document.addEventListener('selectionchange', onSelectionChange);
      onSelectionChange();
    };

    const detach = () => {
      if (!listening) return;
      listening = false;
      document.removeEventListener('selectionchange', onSelectionChange);
      if (rafId != null) cancelAnimationFrame(rafId);
      rafId = null;
      queued = false;
    };

    const onFocus = () => attach();
    const onBlur = () => {
      rememberSelection();
      detach();
    };

    el.addEventListener('focus', onFocus);
    el.addEventListener('blur', onBlur);

    if (document.activeElement === el) attach();

    return () => {
      el.removeEventListener('focus', onFocus);
      el.removeEventListener('blur', onBlur);
      detach();
    };
  }, [shouldSyncSelectionRef]);

  useLayoutEffect(() => {
    const handler = (e: Event) => {
      if (options.receiveExternalFill === false) return;
      const d = (e as CustomEvent<FillChatComposerDetail>).detail;
      if (typeof d?.text !== 'string') return;
      if (d.conversationId !== undefined && d.conversationId !== options.conversationId) return;
      if (d.replace !== false) onExternalTextReplace?.(d);
      const draft = valueRef.current;
      const appended = d.replace === false && Boolean(draft);
      const nextText = appended ? `${draft}\n\n${d.text}` : d.text;
      const clampedOffset = typeof d.caretOffset === 'number' && Number.isFinite(d.caretOffset)
        ? Math.max(0, Math.min(Math.trunc(d.caretOffset), d.text.length))
        : undefined;
      const caretOffset = clampedOffset !== undefined
        ? (appended ? draft.length + 2 + clampedOffset : clampedOffset)
        : undefined;
      resetEditor({ nextText, caretOffset, focus: true });
    };
    window.addEventListener(FILL_CHAT_COMPOSER_EVENT, handler);
    return () => window.removeEventListener(FILL_CHAT_COMPOSER_EVENT, handler);
  }, [onExternalTextReplace, options.conversationId, options.receiveExternalFill, resetEditor]);

  const onWireInput = useCallback((wire: string, caret: number) => {
    valueRef.current = wire;
    cursorRef.current = caret;
    setValue(wire);
    onValueChangeRef.current?.(wire);
    setCursor(caret);
  }, []);

  return {
    value,
    cursor,
    isComposing,
    setIsComposing,
    editorRef,
    valueRef,
    adjustHeight,
    focusForExternalPaste,
    resetEditor,
    onWireInput,
  };
}

export { TEXTAREA_MAX_HEIGHT_PX };
