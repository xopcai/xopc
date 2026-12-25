import { useCallback, useMemo, useRef, type MutableRefObject, type RefObject } from 'react';
import { contextRefWireToken } from '@xopcai/gateway-contract';
import { mutate } from 'swr';

import { executionTargetPath } from '@/features/endpoint-tools/execution-device-picker';
import { fetchJson } from '@/lib/fetch';

import {
  applyExternalLeadingToken,
  applyPaletteItem,
  replaceRange,
  type PaletteApplyContext,
} from '@/features/chat/composer/palette-item-handlers';
import type { PickerKeyAdapter } from '@/features/chat/composer/picker-key-adapter';
import type { ComposerContextRef, ComposerSendHandler, ResetEditorOptions, WireAttachment } from '@/features/chat/composer/composer.types';
import { useDismissOnOutsideClick } from '@/features/chat/composer/use-dismiss-on-outside-click';
import type { AtMentionItem, AtMentionItemKind } from '@/features/chat/palette/at-mention-api';
import { recordRecentAtPath } from '@/features/chat/palette/at-mention-recent';
import type { PaletteItem, SkillPaletteItem } from '@/features/chat/palette/command-palette.types';
import {
  browseDirFromQuery,
  browseParentDir,
  detectAtRange,
  escapeAtQuery,
  useAtMentionPicker,
} from '@/features/chat/palette/use-at-mention-picker';
import { commandRowDisabled, useCommandPalette } from '@/features/chat/palette/use-command-palette';

import { CHAT_COMPOSER_CAPABILITIES, type ComposerCapabilities } from './composer-capabilities';

export interface UseComposerPickersOptions {
  capabilities?: Readonly<ComposerCapabilities>;
  atMentionAllowedKinds?: ReadonlySet<AtMentionItemKind>;
  fileReferenceMode?: 'context-ref' | 'inline-wire';
  conversationId: string | null;
  editorValue: string;
  editorCursor: number;
  isComposing: boolean;
  runBusy: boolean;
  thinkingLevel: string;

  editorRef: MutableRefObject<HTMLDivElement | null>;
  valueRef: MutableRefObject<string>;
  resetEditor: (opts?: ResetEditorOptions) => void;
  clearAttachments: () => void;

  onSend: ComposerSendHandler;
  onUserTextCommitted?: (text: string, conversationId?: string) => void;
  /** Optional: when set, palette can offer agent rows that switch the active session agent. */
  onChatAgentChange?: (agentId: string) => void;
  /** Active session agent id; used to resolve skill availability in `/` palette. */
  currentAgentId?: string;
  prepareSession?: () => Promise<string | null>;
  contextRefs: ComposerContextRef[];
  onAddContextRef: (ref: ComposerContextRef) => ComposerContextRef | null;
  onUnavailableSkill?: (item: SkillPaletteItem) => void;
  onReviewLauncher?: () => void;
  onOpenDevicePairing?: () => void;
  /** When runBusy and command is `acceptsArgs=false` non-abort: queue the command. */
  onAddPendingFollowUp?: (text: string, atts?: WireAttachment[], contextRefs?: ComposerContextRef[]) => void | Promise<void>;
  /** When runBusy and command is abort-class: stop the current generation. */
  onAbort?: () => void;
  /** Treat as stream-like for command-queue/disable decisions even when not currently streaming. */
  pendingFollowUpsCount: number;
  maxPendingFollowUps: number;
  clearContextRefs: () => void;

  /** Anchor for the slash-palette outside-click dismiss (the floating panel itself). */
  commandPalettePanelRef: RefObject<HTMLDivElement | null>;
}

export interface UseComposerPickersReturn {
  palette: ReturnType<typeof useCommandPalette>;
  atPicker: ReturnType<typeof useAtMentionPicker>;
  /** True iff some picker / at-range is open — parent uses this to drive selectionchange sync. */
  shouldSyncSelection: boolean;
  /** In-order priority list for `dispatchPickerKey`. */
  adapters: readonly PickerKeyAdapter[];
  /** Externally invoked when user clicks a row in the slash palette. */
  applyPalette: (item: PaletteItem) => void;
  /** Externally invoked when user clicks a row in the @-mention picker. */
  applyAtMention: (item: AtMentionItem) => void;
}

const UNQUOTED_FILE_WIRE_RE = /^[a-zA-Z0-9_./\-\p{L}\p{N}]+$/u;

export function formatFilePathForWire(path: string): string {
  if (UNQUOTED_FILE_WIRE_RE.test(path)) return path;
  const escaped = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function contextRefFromAtMentionItem(item: AtMentionItem): ComposerContextRef | null {
  if (item.kind === 'note') {
    return {
      refId: crypto.randomUUID(),
      kind: 'note', sourceId: item.noteRef.sourceId,
      expectedVersion: item.noteRef.expectedVersion, title: item.name,
    };
  }
  if (item.kind === 'file' && !item.isBrowseUp && item.fileRef) {
    return {
      refId: crypto.randomUUID(),
      kind: 'file', sourceId: item.fileRef.sourceId,
      expectedVersion: item.fileRef.expectedVersion, title: item.name,
      fileKind: item.isDirectory ? 'directory' : 'file',
    };
  }
  if (item.kind === 'session') {
    return {
      refId: crypto.randomUUID(),
      kind: 'session', sourceId: item.sessionRef.sourceId,
      expectedVersion: item.sessionRef.expectedVersion, title: item.name,
    };
  }
  if (item.kind === 'browser_tab') {
    return {
      refId: crypto.randomUUID(),
      kind: 'browser_tab', sourceId: item.tabRef.sourceId,
      expectedVersion: item.tabRef.expectedVersion, title: item.name,
    };
  }

  return null;
}

/**
 * Composes the slash palette and @-mention pickers, their mutual exclusion, the keyboard adapters,
 * and outside-click dismissal for both floating pickers. ChatComposer wires the returned `adapters`
 * to its `<ChatComposerInput>`; nothing else changes about how each picker hook works internally.
 */
export function useComposerPickers(opts: UseComposerPickersOptions): UseComposerPickersReturn {
  const {
    conversationId,
    editorValue,
    editorCursor,
    isComposing,
    runBusy,
    thinkingLevel,
    editorRef,
    valueRef,
    resetEditor,
    clearAttachments,
    onSend,
    onUserTextCommitted,
    onChatAgentChange,
    currentAgentId,
    prepareSession,
    contextRefs,
    onAddContextRef,
    onUnavailableSkill,
    onReviewLauncher,
    onOpenDevicePairing,
    onAddPendingFollowUp,
    onAbort,
    pendingFollowUpsCount,
    maxPendingFollowUps,
    clearContextRefs,
    commandPalettePanelRef,
  } = opts;

  const capabilities = opts.capabilities ?? CHAT_COMPOSER_CAPABILITIES;
  const fileReferenceMode = opts.fileReferenceMode ?? 'context-ref';
  const atRangeRaw = useMemo(
    () => detectAtRange(editorValue, editorCursor),
    [editorValue, editorCursor],
  );
  const palette = useCommandPalette(editorValue, editorCursor, {
    suppress: atRangeRaw != null,
    capabilities,
    isComposing,
    currentAgentId,
    conversationId,
  });
  const atPicker = useAtMentionPicker(editorValue, editorCursor, {
    conversationId,
    currentAgentId,
    slashPaletteOpen: palette.open,
    capabilities,
    allowedKinds: opts.atMentionAllowedKinds,
    isComposing,
    precomputedAtRange: atRangeRaw,
    selectedContextKeys: new Set(contextRefs.map((ref) => `${ref.kind}:${ref.sourceId}`)),
    prepareSession,
  });

  const shouldSyncSelection = palette.open || atPicker.open || atRangeRaw != null;

  // ── Apply functions ─────────────────────────────────────────────

  const buildPaletteCtx = useCallback(
    (): PaletteApplyContext => ({
      slashRange: palette.slashRange,
      runBusy,
      pendingFollowUpsCount,
      maxPendingFollowUps,
      thinkingLevel,
      editor: { valueRef, resetEditor },
      attachments: { clearAttachments },
      contextRefs: { current: contextRefs, clear: clearContextRefs },
      callbacks: {
        onSend,
        onUserTextCommitted,
        onChatAgentChange,
        onAddPendingFollowUp,
        onAbort,
        onUnavailableSkill,
        onReviewLauncher,
      },
    }),
    [
      palette.slashRange,
      runBusy,
      pendingFollowUpsCount,
      maxPendingFollowUps,
      thinkingLevel,
      valueRef,
      resetEditor,
      clearAttachments,
      contextRefs,
      clearContextRefs,
      onSend,
      onUserTextCommitted,
      onChatAgentChange,
      onAddPendingFollowUp,
      onAbort,
      onUnavailableSkill,
      onReviewLauncher,
    ],
  );

  const applyPalette = useCallback(
    (item: PaletteItem) => {
      if (!capabilities.commands && item.kind === 'command') return;
      if (!capabilities.skills && item.kind === 'skill') return;
      if (!capabilities.agentSwitch && item.kind === 'agent') return;
      applyPaletteItem(item, buildPaletteCtx());
    },
    [buildPaletteCtx, capabilities],
  );

  const applyAtMention = useCallback(
    (item: AtMentionItem) => {
      const range = atPicker.atRange;
      if (!range) return;
      if (fileReferenceMode === 'inline-wire' && item.kind === 'file') {
        if (item.isBrowseUp) {
          const parentDir = browseParentDir(browseDirFromQuery(range.query));
          const newQuery = parentDir ? `${parentDir}/` : '';
          const insert = `@${escapeAtQuery(newQuery)}`;
          const next = replaceRange(valueRef.current, range.start, range.end, insert);
          resetEditor({ nextText: next, caretOffset: range.start + insert.length, focus: true });
          return;
        }
        const path = item.relativePath.trim();
        if (!path) return;
        const insert = `@file:${formatFilePathForWire(path)} `;
        const next = replaceRange(valueRef.current, range.start, range.end, insert);
        resetEditor({ nextText: next, caretOffset: range.start + insert.length, focus: true });
        if (conversationId) {
          recordRecentAtPath(conversationId, item.relativePath);
        }
        return;
      }
      const contextRef = contextRefFromAtMentionItem(item);
      if (contextRef) {
        const selectedRef = onAddContextRef(contextRef);
        if (!selectedRef?.refId) return;
        const insert = `${contextRefWireToken(selectedRef.refId)} `;
        const next = replaceRange(valueRef.current, range.start, range.end, insert);
        resetEditor({
          nextText: next,
          caretOffset: range.start + insert.length,
          focus: true,
        });
        if (conversationId && item.kind === 'file') {
          recordRecentAtPath(conversationId, item.relativePath);
        }
        return;
      }

      if (item.kind === 'skill') {
        if (!capabilities.skills) return;
        if (item.insertText) {
          const { nextText, caretOffset } = applyExternalLeadingToken(valueRef.current, range, item.insertText);
          resetEditor({ nextText, caretOffset, focus: true });
          return;
        }
        const insert = `/skill:${item.canonicalName} `;
        const next = replaceRange(valueRef.current, range.start, range.end, insert);
        resetEditor({ nextText: next, caretOffset: range.start + insert.length, focus: true });
        return;
      }

      if (item.kind === 'agent') {
        if (!capabilities.agentSwitch) return;
        const next = replaceRange(valueRef.current, range.start, range.end, '');
        resetEditor({ nextText: next, caretOffset: range.start, focus: true });
        onChatAgentChange?.(item.agentId);
        return;
      }

      if (item.kind === 'endpoint') {
        if (item.action === 'pair_device') {
          const next = replaceRange(valueRef.current, range.start, range.end, '');
          resetEditor({ nextText: next, caretOffset: range.start, focus: false });
          onOpenDevicePairing?.();
          return;
        }
        const insert = `@${item.name} `;
        const next = replaceRange(valueRef.current, range.start, range.end, insert);
        resetEditor({ nextText: next, caretOffset: range.start + insert.length, focus: true });
        void (async () => {
          const targetSessionId = conversationId?.trim() || (await prepareSession?.()) || '';
          const targetUrl = executionTargetPath(targetSessionId);
          if (!targetUrl) return;
          try {
            await fetchJson(targetUrl, {
              method: 'PUT',
              body: JSON.stringify({ endpointId: item.endpointId }),
            });
            await mutate(targetUrl);
          } catch {
            // Keep composer text intact even if endpoint becomes unavailable mid-selection.
          }
        })();
        return;
      }

      if (item.kind !== 'file' || !item.isDirectory) return;
      const newQuery = item.isBrowseUp
        ? (() => {
            const parentDir = browseParentDir(browseDirFromQuery(range.query));
            return parentDir ? `${parentDir}/` : '';
          })()
        : `${item.relativePath.replace(/\/+$/, '')}/`;
      const insert = `@${escapeAtQuery(newQuery)}`;
      const next = replaceRange(valueRef.current, range.start, range.end, insert);
      const pos = range.start + insert.length;
      resetEditor({ nextText: next, caretOffset: pos, focus: true });
    },
    [
      atPicker.atRange,
      capabilities,
      fileReferenceMode,
      onAddContextRef,
      conversationId,
      onChatAgentChange,
      onOpenDevicePairing,
      prepareSession,
      valueRef,
      resetEditor,
    ],
  );

  // ── Outside-click dismiss ───────────────────────────────────────

  const activePickerRangeRef = useRef<{ start: number; end: number } | null>(null);
  activePickerRangeRef.current = atPicker.open
    ? atPicker.atRange
    : palette.open
      ? palette.slashRange
      : null;
  const valueRefRef = valueRef;

  const dismissPicker = useCallback(() => {
    const range = activePickerRangeRef.current;
    if (!range) return;
    const v = valueRefRef.current;
    const next = v.slice(0, range.start) + v.slice(range.end);
    resetEditor({ nextText: next, caretOffset: range.start });
  }, [resetEditor, valueRefRef]);

  const dismissAnchors = useMemo(
    () => [editorRef, commandPalettePanelRef],
    [editorRef, commandPalettePanelRef],
  );

  useDismissOnOutsideClick({
    active: palette.open || atPicker.open,
    anchors: dismissAnchors,
    ignoreSelector: '[data-composer-picker-panel], [data-slash-palette-tooltip]',
    onDismiss: dismissPicker,
  });

  // ── Keyboard adapters ───────────────────────────────────────────

  // Latest values are read inside the adapter via refs so we don't recompute the adapters
  // on every keystroke (and to ensure ChatComposerInput stays memoized).
  const atPickerRef = useRef(atPicker);
  atPickerRef.current = atPicker;
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const isComposingRef = useRef(isComposing);
  isComposingRef.current = isComposing;
  const applyPaletteRef = useRef(applyPalette);
  applyPaletteRef.current = applyPalette;
  const applyAtMentionRef = useRef(applyAtMention);
  applyAtMentionRef.current = applyAtMention;
  const disabledCtxRef = useRef({ runBusy, pendingFollowUpsCount, maxPendingFollowUps });
  disabledCtxRef.current = { runBusy, pendingFollowUpsCount, maxPendingFollowUps };

  const atMentionAdapter = useMemo<PickerKeyAdapter>(
    () => ({
      name: 'at-mention',
      isActive: () => {
        const ap = atPickerRef.current;
        return ap.open && ap.atRange != null && !isComposingRef.current;
      },
      handleKey: (e) => {
        const ap = atPickerRef.current;
        if (!ap.atRange) return false;
        if (e.key === 'Escape') {
          e.preventDefault();
          const range = ap.atRange;
          const v = valueRefRef.current;
          const next = replaceRange(v, range.start, range.end, '');
          resetEditor({ nextText: next, caretOffset: range.start, focus: true });
          return true;
        }
        if (ap.items.length === 0) return false;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          ap.onNavigate('down');
          return true;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          ap.onNavigate('up');
          return true;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const item = ap.items[ap.selectedIndex];
          if (item) applyAtMentionRef.current(item);
          return true;
        }
        return false;
      },
    }),
    [resetEditor, valueRefRef],
  );

  const paletteAdapter = useMemo<PickerKeyAdapter>(
    () => ({
      name: 'slash-palette',
      isActive: () => paletteRef.current.open && !isComposingRef.current,
      handleKey: (e) => {
        const p = paletteRef.current;
        if (p.flatItems.length > 0) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            p.onNavigate('down');
            return true;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            p.onNavigate('up');
            return true;
          }
          if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
            e.preventDefault();
            const item = p.flatItems[p.selectedIndex];
            if (!item) return true;
            // Disabled row (e.g. queue full): consume the key so the global Enter
            // doesn't send the editor draft, but do nothing else — tooltip already
            // explains why. ArrowUp/Down still navigate so the user can move off.
            if (commandRowDisabled(item, disabledCtxRef.current)) {
              return true;
            }
            applyPaletteRef.current(item);
            return true;
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          const range = p.slashRange;
          if (range) {
            const v = valueRefRef.current;
            const next = replaceRange(v, range.start, range.end, '');
            resetEditor({ nextText: next, caretOffset: range.start, focus: true });
          }
          return true;
        }
        return false;
      },
    }),
    [resetEditor, valueRefRef],
  );

  // at-mention takes precedence over slash palette (mirrors original `chat-composer-input.tsx`).
  const adapters = useMemo<readonly PickerKeyAdapter[]>(
    () => [atMentionAdapter, paletteAdapter],
    [atMentionAdapter, paletteAdapter],
  );

  return {
    palette,
    atPicker,
    shouldSyncSelection,
    adapters,
    applyPalette,
    applyAtMention,
  };
}
