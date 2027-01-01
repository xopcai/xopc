import {
  applyHighlightToText,
  applyMarkdownLineShortcut,
  cloneNoteBlock,
  createEmptyNoteBlock,
  demoteOrMergeBlock,
  noteAttachmentIdFromUri,
  parseNoteDocument,
  parseNoteInlineRuns,
  serializeNoteDocument,
  wrapInlineMarkdown,
  XOPC_HIGHLIGHT_TONES,
  XopcHighlightTone,
  XopcNoteBlockKind,
  XopcNoteDocBlock,
  XopcNoteInlineRun,
} from '../common/noteDocument';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcNoteAttachment } from '../model/note';
import { XopcHistoryMedia } from '../model/chat';
import { XopcChatMediaView } from './ChatMediaView';

/** Sentinel value for initialFocusBlock that focuses the last block (or appends an empty trailing paragraph). */
export const NOTE_FOCUS_END: number = -2;
const KEYCODE_BACKSPACE: number = 2055;

/**
 * Native WYSIWYG block+inline note editor with a 5-slot floating keyboard accessory capsule,
 * inline Aa formatting drawer, contextual table bar, and cursor-accurate media insertion.
 */
@ComponentV2
export struct XopcNativeNoteEditor {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param markdown: string = '';
  @Param noteId: string = '';
  @Param attachments: XopcNoteAttachment[] = [];
  @Param revision: number = 0;
  @Param readOnly: boolean = false;
  @Param flushRevision: number = 0;
  @Param undoRevision: number = 0;
  @Param redoRevision: number = 0;
  @Param insertCommand: string = '';
  @Param insertCommandRevision: number = 0;
  @Param initialFocusBlock: number = -1;
  @Event onFlushed: () => void = (): void => {};
  @Event onChange: (markdown: string) => void = (_markdown: string): void => {};
  @Event onSelection: (text: string) => void = (_text: string): void => {};
  @Event onImageTap: (attachmentId: string) => void = (_attachmentId: string): void => {};
  @Event onCursorBlockChange: (blockIndex: number) => void = (_blockIndex: number): void => {};
  @Event onHistoryChange: (canUndo: boolean, canRedo: boolean) => void = (_canUndo: boolean, _canRedo: boolean): void => {};
  @Event onQuickPhoto: () => void = (): void => {};
  @Event onOpenInsert: () => void = (): void => {};
  @Event onDismissEditing: () => void = (): void => {};

  @Local blocks: XopcNoteDocBlock[] = [];
  @Local activeBlockIndex: number = 0;
  @Local formatPanelOpen: boolean = false;
  @Local linkBarOpen: boolean = false;
  @Local linkUrlDraft: string = '';
  @Local linkLabelDraft: string = '';
  private selectionStart: number = 0;
  private selectionEnd: number = 0;
  private lastMarkdown: string = '';
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private changeTimer: number = -1;
  private focusTimer: number = -1;
  private scrollEndTimer: number = -1;
  private suppressScrollDismissUntil: number = 0;
  private lastBackspaceHandledAt: number = 0;
  private autoAppendedBlockId: string = '';
  private pendingEmit: boolean = false;
  private pendingCaretBlockIndex: number = -1;
  private pendingCaretOffset: number = -1;
  private initialAutoFocusIndex: number = -1;
  private mounted: boolean = false;
  private listScroller: Scroller = new Scroller();
  private textControllers: Map<string, TextAreaController> = new Map<string, TextAreaController>();

  aboutToAppear(): void {
    this.mounted = true;
    this.hydrateFromMarkdown(this.markdown, true);
    if (this.initialFocusBlock === NOTE_FOCUS_END) {
      this.focusAtEnd();
    } else if (this.initialFocusBlock >= 0 && this.initialFocusBlock < this.blocks.length) {
      this.initialAutoFocusIndex = this.initialFocusBlock;
      this.selectBlock(this.initialFocusBlock, true);
    } else if (this.blocks.length > 0) {
      this.initialAutoFocusIndex = -1;
      this.selectBlock(0, false);
    }
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.cancelFocusTimers();
    this.emitImmediate();
    this.textControllers.clear();
  }

  @Monitor('flushRevision')
  onFlushRequested(): void {
    this.emitImmediate();
    this.onFlushed();
  }

  @Monitor('revision')
  onRevisionChanged(): void {
    this.hydrateFromMarkdown(this.markdown, false);
  }

  @Monitor('undoRevision')
  onUndoRequested(): void {
    if (this.undoRevision > 0) this.undo();
  }

  @Monitor('redoRevision')
  onRedoRequested(): void {
    if (this.redoRevision > 0) this.redo();
  }

  @Monitor('insertCommandRevision')
  onInsertCommandChanged(): void {
    if (this.insertCommandRevision <= 0 || !this.insertCommand) return;
    if (this.insertCommand === 'table') this.insertStructuredBlock('table');
    else if (this.insertCommand === 'callout') this.insertStructuredBlock('callout');
    else if (this.insertCommand === 'code') this.insertStructuredBlock('code');
    else if (this.insertCommand === 'divider') this.insertStructuredBlock('divider');
    else if (this.insertCommand.startsWith('text:')) this.insertInlineText(this.insertCommand.slice(5));
    else if (this.insertCommand === 'link') {
      this.formatPanelOpen = false;
      this.linkLabelDraft = this.selectedTextInActiveBlock();
      this.linkUrlDraft = '';
      this.linkBarOpen = true;
    }
  }

  private hydrateFromMarkdown(source: string, resetHistory: boolean): void {
    this.cancelChangeTimer();
    this.pendingEmit = false;
    this.lastMarkdown = source;
    this.autoAppendedBlockId = '';
    this.textControllers.clear();
    this.blocks = parseNoteDocument(source);
    if (this.activeBlockIndex >= this.blocks.length) {
      this.activeBlockIndex = Math.max(0, this.blocks.length - 1);
    }
    if (resetHistory) {
      this.undoStack = [];
      this.redoStack = [];
      this.notifyHistory();
    }
    this.onCursorBlockChange(this.activeBlockIndex);
  }

  private controllerForBlock(blockId: string): TextAreaController {
    let controller = this.textControllers.get(blockId);
    if (!controller) {
      controller = new TextAreaController();
      this.textControllers.set(blockId, controller);
    }
    return controller;
  }

  private blockAt(index: number, fallback: XopcNoteDocBlock): XopcNoteDocBlock {
    return index >= 0 && index < this.blocks.length ? this.blocks[index] : fallback;
  }

  private applyCaretPosition(index: number, offset: number): void {
    const target = this.blocks[index];
    if (!target || !this.isTextBlockKind(target.kind)) return;
    const clampedOffset = Math.max(0, Math.min(offset, target.text.length));
    this.selectionStart = clampedOffset;
    this.selectionEnd = clampedOffset;
    try {
      this.controllerForBlock(target.id).caretPosition(clampedOffset);
    } catch (_error) {}
  }

  private notifyHistory(): void {
    this.onHistoryChange(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  private isTextBlockKind(kind: XopcNoteBlockKind): boolean {
    return kind === 'paragraph' || kind === 'heading' || kind === 'bullet'
      || kind === 'numbered' || kind === 'todo' || kind === 'quote' || kind === 'callout' || kind === 'code';
  }

  private isNonTextTrailingKind(kind: XopcNoteBlockKind): boolean {
    return kind === 'image' || kind === 'table' || kind === 'divider' || kind === 'attachment' || kind === 'code';
  }

  private cancelFocusTimers(): void {
    if (this.focusTimer >= 0) clearTimeout(this.focusTimer);
    if (this.scrollEndTimer >= 0) clearTimeout(this.scrollEndTimer);
    this.focusTimer = -1;
    this.scrollEndTimer = -1;
  }

  private focusAtEnd(): void {
    const last = this.blocks.length > 0 ? this.blocks[this.blocks.length - 1] : undefined;
    if (!last || this.isNonTextTrailingKind(last.kind)) {
      const trailing = createEmptyNoteBlock('paragraph', '');
      this.autoAppendedBlockId = trailing.id;
      this.blocks = this.blocks.concat([trailing]);
    }
    const targetIndex = Math.max(0, this.blocks.length - 1);
    const targetTextLen = this.blocks[targetIndex]?.text.length ?? 0;
    this.initialAutoFocusIndex = targetIndex;
    this.selectBlock(targetIndex, true, targetTextLen);
    if (this.scrollEndTimer >= 0) clearTimeout(this.scrollEndTimer);
    this.scrollEndTimer = setTimeout((): void => {
      this.scrollEndTimer = -1;
      if (!this.mounted) return;
      this.listScroller.scrollEdge(Edge.Bottom);
    }, 32);
  }

  private selectBlock(index: number, requestKeyboard: boolean = true, caretOffset?: number): void {
    const clamped = Math.max(0, Math.min(index, Math.max(0, this.blocks.length - 1)));
    const target = this.blocks[clamped];
    const resolvedCaret = target && this.isTextBlockKind(target.kind)
      ? Math.max(0, Math.min(caretOffset !== undefined ? caretOffset : target.text.length, target.text.length))
      : 0;
    this.activeBlockIndex = clamped;
    this.selectionStart = resolvedCaret;
    this.selectionEnd = resolvedCaret;
    this.onSelection('');
    this.onCursorBlockChange(clamped);
    if (requestKeyboard && !this.readOnly) {
      if (target && this.isTextBlockKind(target.kind)) {
        this.pendingCaretBlockIndex = clamped;
        this.pendingCaretOffset = resolvedCaret;
        this.suppressScrollDismissUntil = Date.now() + 450;
        if (this.focusTimer >= 0) clearTimeout(this.focusTimer);
        this.focusTimer = setTimeout((): void => {
          this.focusTimer = -1;
          if (!this.mounted || this.readOnly) return;
          try {
            this.getUIContext().getFocusController().requestFocus('note-block-input-' + clamped.toString());
          } catch (_error) {}
          this.applyCaretPosition(clamped, resolvedCaret);
        }, 16);
      }
    } else {
      this.pendingCaretBlockIndex = -1;
      this.pendingCaretOffset = -1;
    }
  }

  private activeBlock(): XopcNoteDocBlock | undefined {
    return this.blocks[this.activeBlockIndex];
  }

  private selectedTextInActiveBlock(): string {
    const block = this.activeBlock();
    if (!block || this.selectionEnd <= this.selectionStart) return '';
    return block.text.slice(this.selectionStart, this.selectionEnd);
  }

  private cleanBlocksForSerialize(source: XopcNoteDocBlock[]): XopcNoteDocBlock[] {
    if (this.autoAppendedBlockId && source.length > 1) {
      const last = source[source.length - 1];
      if (last.id === this.autoAppendedBlockId && last.kind === 'paragraph' && last.text.length === 0) {
        return source.slice(0, -1);
      }
    }
    return source;
  }

  private commitBlocks(nextBlocks: XopcNoteDocBlock[], recordUndo: boolean = true, immediate: boolean = false): void {
    const ensured = nextBlocks.length ? nextBlocks : [createEmptyNoteBlock('paragraph', '')];
    const nextMarkdown = serializeNoteDocument(this.cleanBlocksForSerialize(ensured));
    this.blocks = ensured;
    if (nextMarkdown === this.lastMarkdown) return;
    this.autoAppendedBlockId = '';
    if (recordUndo) {
      this.undoStack.push(this.lastMarkdown);
      if (this.undoStack.length > 80) this.undoStack.shift();
      this.redoStack = [];
      this.notifyHistory();
    }
    this.lastMarkdown = nextMarkdown;
    if (immediate) {
      this.cancelChangeTimer();
      this.pendingEmit = false;
      this.onChange(nextMarkdown);
    } else {
      this.pendingEmit = true;
      this.scheduleEmit();
    }
  }

  private scheduleEmit(): void {
    this.cancelChangeTimer();
    this.changeTimer = setTimeout((): void => {
      this.changeTimer = -1;
      this.pendingEmit = false;
      this.onChange(this.lastMarkdown);
    }, 140);
  }

  private emitImmediate(): void {
    this.cancelChangeTimer();
    if (!this.pendingEmit) return;
    this.pendingEmit = false;
    const serialized = serializeNoteDocument(this.cleanBlocksForSerialize(this.blocks));
    if (serialized !== this.lastMarkdown) {
      this.lastMarkdown = serialized;
    }
    this.onChange(this.lastMarkdown);
  }

  private cancelChangeTimer(): void {
    if (this.changeTimer >= 0) clearTimeout(this.changeTimer);
    this.changeTimer = -1;
  }

  private undo(): void {
    const previous = this.undoStack.pop();
    if (previous === undefined) return;
    this.redoStack.push(this.lastMarkdown);
    this.notifyHistory();
    this.hydrateFromMarkdown(previous, false);
    this.onChange(previous);
  }

  private redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.lastMarkdown);
    this.notifyHistory();
    this.hydrateFromMarkdown(next, false);
    this.onChange(next);
  }

  private handleBlockBackspace(index: number): boolean {
    const now = Date.now();
    if (now - this.lastBackspaceHandledAt < 80) return true;
    const result = demoteOrMergeBlock(this.blocks, index);
    if (!result.changed) return false;
    this.lastBackspaceHandledAt = now;
    if (this.autoAppendedBlockId && this.blocks[index]?.id === this.autoAppendedBlockId) {
      this.autoAppendedBlockId = '';
    }
    this.commitBlocks(result.blocks, true, true);
    this.selectBlock(result.focusIndex, true, result.caretOffset);
    return true;
  }

  private insertInlineText(rawText: string): void {
    const token = rawText.trim();
    if (!token) return;
    const current = this.activeBlock();
    if (current && this.isTextBlockKind(current.kind) && current.kind !== 'code') {
      const hasRange = this.selectionEnd > this.selectionStart;
      const start = hasRange
        ? Math.max(0, Math.min(this.selectionStart, current.text.length))
        : Math.max(0, Math.min(this.selectionStart >= 0 ? this.selectionStart : current.text.length, current.text.length));
      const end = hasRange ? Math.max(start, Math.min(this.selectionEnd, current.text.length)) : start;
      const before = current.text.slice(0, start);
      const after = current.text.slice(end);
      const leadSep = before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n') ? ' ' : '';
      const trailSep = after.length === 0 || (!after.startsWith(' ') && !after.startsWith('\n')) ? ' ' : '';
      const inserted = leadSep + token + trailSep;
      const nextText = before + inserted + after;
      const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
        if (idx !== this.activeBlockIndex) return item;
        const copy = cloneNoteBlock(item);
        copy.text = nextText;
        return copy;
      });
      this.commitBlocks(next, true, true);
      this.selectBlock(this.activeBlockIndex, true, start + inserted.length);
      return;
    }
    const insertAt = Math.max(0, Math.min(this.activeBlockIndex + 1, this.blocks.length));
    const created = createEmptyNoteBlock('paragraph', token + ' ');
    const next = this.blocks.map((item: XopcNoteDocBlock): XopcNoteDocBlock => cloneNoteBlock(item));
    next.splice(insertAt, 0, created);
    this.commitBlocks(next, true, true);
    this.selectBlock(insertAt, true, created.text.length);
  }

  private updateBlockText(index: number, value: string): void {
    if (index < 0 || index >= this.blocks.length) return;
    const current = this.blocks[index];
    if (current.text === value) return;
    if (current.id === this.autoAppendedBlockId && value.length > 0) {
      this.autoAppendedBlockId = '';
    }

    // Markdown line-start shortcuts (e.g. `# `, `- `, `1. `, `[ ] `, `> `, `---`)
    const shortcut = applyMarkdownLineShortcut(current, value);
    if (shortcut) {
      const next = this.blocks.map((item: XopcNoteDocBlock): XopcNoteDocBlock => cloneNoteBlock(item));
      next.splice(index, 1, ...shortcut.blocks);
      const targetIndex = index + shortcut.focusOffset;
      const targetTextLen = shortcut.blocks[shortcut.focusOffset]?.text.length ?? 0;
      const caretOffset = current.text.length === 0 ? targetTextLen : 0;
      this.commitBlocks(next, true, false);
      this.selectBlock(targetIndex, true, caretOffset);
      return;
    }

    // Handle smart Enter continuation for list/todo/heading blocks
    if (value.endsWith('\n') && (current.kind === 'todo' || current.kind === 'bullet' || current.kind === 'numbered' || current.kind === 'heading')) {
      const stripped = value.slice(0, -1);
      const next = this.blocks.map((item: XopcNoteDocBlock): XopcNoteDocBlock => cloneNoteBlock(item));
      if (!stripped.trim() && current.kind !== 'heading') {
        next[index].kind = 'paragraph';
        next[index].level = 0;
        next[index].text = '';
        this.commitBlocks(next, true, false);
        return;
      }
      next[index].text = stripped;
      const followKind: XopcNoteBlockKind = current.kind === 'heading' ? 'paragraph' : current.kind;
      const inserted = createEmptyNoteBlock(followKind, '');
      inserted.level = followKind === 'paragraph' ? 0 : current.level;
      inserted.order = followKind === 'numbered' ? current.order + 1 : 1;
      next.splice(index + 1, 0, inserted);
      this.commitBlocks(next, true, false);
      this.selectBlock(index + 1, true);
      return;
    }

    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== index) return item;
      const copy = cloneNoteBlock(item);
      copy.text = value;
      return copy;
    });
    this.commitBlocks(next, true, false);
  }

  private setActiveBlockStyle(kind: XopcNoteBlockKind, level: number = 0): void {
    if (this.activeBlockIndex < 0 || this.activeBlockIndex >= this.blocks.length) return;
    if (this.blocks[this.activeBlockIndex]?.id === this.autoAppendedBlockId) {
      this.autoAppendedBlockId = '';
    }
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      if (copy.kind === kind && (kind !== 'heading' || copy.level === level)) {
        copy.kind = 'paragraph';
        copy.level = 0;
      } else {
        copy.kind = kind;
        copy.level = level;
        if (kind === 'callout' && !copy.calloutKind) copy.calloutKind = 'NOTE';
        if (kind === 'numbered' && copy.order < 1) copy.order = 1;
      }
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private adjustActiveIndent(delta: number): void {
    const current = this.activeBlock();
    if (!current) return;
    if (current.kind !== 'bullet' && current.kind !== 'numbered' && current.kind !== 'todo') return;
    const nextLevel = Math.max(0, Math.min(3, current.level + delta));
    if (nextLevel === current.level) return;
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      copy.level = nextLevel;
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private toggleTodoChecked(index: number): void {
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== index) return item;
      const copy = cloneNoteBlock(item);
      copy.checked = !copy.checked;
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private applyInlineWrap(prefix: string, suffix: string, placeholder: string): void {
    const current = this.activeBlock();
    if (!current || current.kind === 'table' || current.kind === 'image' || current.kind === 'attachment' || current.kind === 'divider') return;
    const start = this.selectionEnd > this.selectionStart ? this.selectionStart : current.text.length;
    const end = this.selectionEnd > this.selectionStart ? this.selectionEnd : current.text.length;
    const updated = wrapInlineMarkdown(current.text, start, end, prefix, suffix, placeholder);
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      copy.text = updated;
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private applyHighlight(tone: string): void {
    const current = this.activeBlock();
    if (!current || current.kind === 'table' || current.kind === 'image' || current.kind === 'attachment' || current.kind === 'divider') return;
    const updated = applyHighlightToText(current.text, this.selectionStart, this.selectionEnd, tone);
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      copy.text = updated;
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private applyLinkInsert(): void {
    const url = this.linkUrlDraft.trim();
    if (!url) {
      this.linkBarOpen = false;
      return;
    }
    const label = this.linkLabelDraft.trim() || url;
    const token = '[' + label.replace(/([\\\[\]])/g, '\\$1') + '](' + url + ')';
    const current = this.activeBlock();
    if (!current) return;
    const start = this.selectionEnd > this.selectionStart ? this.selectionStart : current.text.length;
    const end = this.selectionEnd > this.selectionStart ? this.selectionEnd : current.text.length;
    const nextText = current.text.slice(0, start) + token + current.text.slice(end);
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      copy.text = nextText;
      return copy;
    });
    this.linkBarOpen = false;
    this.commitBlocks(next, true, true);
  }

  private insertStructuredBlock(kind: XopcNoteBlockKind): void {
    const insertAt = Math.max(0, Math.min(this.activeBlockIndex + 1, this.blocks.length));
    const created = createEmptyNoteBlock(kind, '');
    const next = this.blocks.map((item: XopcNoteDocBlock): XopcNoteDocBlock => cloneNoteBlock(item));
    next.splice(insertAt, 0, created);
    if (kind === 'divider' || kind === 'table' || kind === 'image' || kind === 'attachment') {
      if (insertAt === next.length - 1) {
        next.push(createEmptyNoteBlock('paragraph', ''));
      }
    }
    this.formatPanelOpen = false;
    this.commitBlocks(next, true, true);
    this.selectBlock(insertAt);
  }

  private removeBlock(index: number): void {
    const next = this.blocks.filter((_item: XopcNoteDocBlock, idx: number): boolean => idx !== index);
    this.commitBlocks(next, true, true);
    this.selectBlock(Math.max(0, index - 1));
  }

  private toggleImageCompact(index: number): void {
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== index) return item;
      const copy = cloneNoteBlock(item);
      copy.compactImage = !copy.compactImage;
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private updateTableHeader(blockIndex: number, colIndex: number, value: string): void {
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== blockIndex) return item;
      const copy = cloneNoteBlock(item);
      copy.headers[colIndex] = value;
      return copy;
    });
    this.commitBlocks(next, true, false);
  }

  private updateTableCell(blockIndex: number, rowIndex: number, colIndex: number, value: string): void {
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== blockIndex) return item;
      const copy = cloneNoteBlock(item);
      if (copy.rows[rowIndex]) copy.rows[rowIndex][colIndex] = value;
      return copy;
    });
    this.commitBlocks(next, true, false);
  }

  private mutateActiveTable(action: 'addRow' | 'addCol' | 'delRow' | 'delCol' | 'delete'): void {
    const block = this.activeBlock();
    if (!block || block.kind !== 'table') return;
    if (action === 'delete') {
      this.removeBlock(this.activeBlockIndex);
      return;
    }
    const next = this.blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== this.activeBlockIndex) return item;
      const copy = cloneNoteBlock(item);
      if (action === 'addRow') {
        copy.rows.push(copy.headers.map((): string => ''));
      } else if (action === 'addCol') {
        const colNum = copy.headers.length + 1;
        copy.headers.push('列 ' + colNum.toString());
        copy.alignments.push('left');
        copy.rows.forEach((row: string[]): void => { row.push(''); });
      } else if (action === 'delRow' && copy.rows.length > 1) {
        copy.rows.pop();
      } else if (action === 'delCol' && copy.headers.length > 1) {
        copy.headers.pop();
        copy.alignments.pop();
        copy.rows.forEach((row: string[]): void => { row.pop(); });
      }
      return copy;
    });
    this.commitBlocks(next, true, true);
  }

  private attachmentMediaForBlock(block: XopcNoteDocBlock): XopcHistoryMedia {
    const attachmentId = noteAttachmentIdFromUri(block.href);
    const matched = this.attachments.find((item: XopcNoteAttachment): boolean => item.id === attachmentId);
    if (matched) {
      return {
        id: matched.id,
        name: matched.fileName || block.alt,
        type: matched.type,
        mimeType: matched.mimeType,
        size: matched.size,
        duration: matched.duration,
        uri: block.href,
      };
    }
    return {
      id: attachmentId || block.id,
      name: block.alt || block.text || 'file',
      type: block.kind === 'image' ? 'image' : 'file',
      mimeType: block.kind === 'image' ? 'image/png' : 'application/octet-stream',
      size: 0,
      uri: block.href,
    };
  }

  private textFontSize(block: XopcNoteDocBlock): number {
    if (block.kind === 'heading') {
      if (block.level === 1) return 26;
      if (block.level === 2) return 21;
      return 18;
    }
    if (block.kind === 'code') return 14;
    return 16;
  }

  private textLineHeight(block: XopcNoteDocBlock): number {
    if (block.kind === 'heading') {
      if (block.level === 1) return 34;
      if (block.level === 2) return 29;
      return 26;
    }
    return 25;
  }

  private calloutFill(calloutKind: string): Resource {
    if (calloutKind === 'TIP') return this.colors.successSoft;
    if (calloutKind === 'WARNING') return this.colors.warningFill;
    if (calloutKind === 'CAUTION') return this.colors.dangerSoft;
    return this.colors.accentSoft;
  }

  private calloutTint(calloutKind: string): Resource {
    if (calloutKind === 'TIP') return this.colors.success;
    if (calloutKind === 'WARNING') return this.colors.warningForeground;
    if (calloutKind === 'CAUTION') return this.colors.danger;
    return this.colors.accent;
  }

  @Builder
  renderedInlinePreview(block: XopcNoteDocBlock, index: number) {
    Text() {
      if (!this.blockAt(index, block).text) {
        Span(index === 0 ? $r('app.string.note_editor_placeholder') : ' ')
          .fontColor(this.colors.tertiary)
      } else {
        ForEach(parseNoteInlineRuns(this.blockAt(index, block).text), (run: XopcNoteInlineRun) => {
          Span(run.text)
            .fontWeight(this.blockAt(index, block).kind === 'heading' || run.bold ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(run.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontFamily(run.code ? 'monospace' : 'sans-serif')
            .fontColor(run.highlight ? this.colors.highlightFg(run.highlight)
              : run.href ? this.colors.accent
              : (this.blockAt(index, block).kind === 'todo' && this.blockAt(index, block).checked) || this.blockAt(index, block).kind === 'quote' ? this.colors.secondary
              : this.colors.foreground)
            .textBackgroundStyle(run.highlight
              ? { color: this.colors.highlightBg(run.highlight), radius: 4 }
              : run.code ? { color: this.colors.grouped, radius: 4 } : { color: Color.Transparent })
            .decoration({
              type: run.href ? TextDecorationType.Underline
                : (run.strike || (this.blockAt(index, block).kind === 'todo' && this.blockAt(index, block).checked)) ? TextDecorationType.LineThrough
                : TextDecorationType.None
            })
        }, (run: XopcNoteInlineRun, runIdx: number): string => this.blockAt(index, block).id + ':' + runIdx.toString() + ':' + run.text.length.toString() + ':' + (run.bold ? 'b' : '') + (run.italic ? 'i' : '') + (run.strike ? 's' : '') + (run.code ? 'c' : '') + run.highlight)
      }
    }
      .width('100%')
      .fontSize(this.textFontSize(this.blockAt(index, block)))
      .lineHeight(this.textLineHeight(this.blockAt(index, block)))
      .padding({ top: 6, bottom: 6 })
      .onClick((): void => {
        this.formatPanelOpen = false;
        this.selectBlock(index);
      })
  }

  @Builder
  editableTextSurface(block: XopcNoteDocBlock, index: number) {
    if (this.activeBlockIndex === index && !this.readOnly) {
      TextArea({
        text: this.blockAt(index, block).text,
        placeholder: index === 0 ? $r('app.string.note_editor_placeholder') : '',
        controller: this.controllerForBlock(this.blockAt(index, block).id),
      })
        .id('note-block-input-' + index.toString())
        .width('100%')
        .fontSize(this.textFontSize(this.blockAt(index, block)))
        .lineHeight(this.textLineHeight(this.blockAt(index, block)))
        .fontWeight(this.blockAt(index, block).kind === 'heading' ? FontWeight.Bold : FontWeight.Normal)
        .fontColor((this.blockAt(index, block).kind === 'todo' && this.blockAt(index, block).checked) || this.blockAt(index, block).kind === 'quote' ? this.colors.secondary : this.colors.foreground)
        .placeholderColor(this.colors.tertiary)
        .backgroundColor(Color.Transparent)
        .padding({ left: 0, right: 0, top: 6, bottom: 6 })
        .defaultFocus(this.initialAutoFocusIndex === index)
        .onFocus((): void => {
          this.formatPanelOpen = false;
          this.suppressScrollDismissUntil = Date.now() + 350;
          this.activeBlockIndex = index;
          this.onCursorBlockChange(index);
          if (this.pendingCaretBlockIndex === index && this.pendingCaretOffset >= 0) {
            const offset = this.pendingCaretOffset;
            this.pendingCaretBlockIndex = -1;
            this.pendingCaretOffset = -1;
            this.applyCaretPosition(index, offset);
          }
        })
        .onTextSelectionChange((start: number, end: number): void => {
          this.selectionStart = start;
          this.selectionEnd = end;
          const liveText = this.blocks[index]?.text ?? '';
          const selected = end > start ? liveText.slice(start, end) : '';
          this.onSelection(selected);
        })
        .onChange((value: string): void => {
          this.updateBlockText(index, value);
        })
        .onWillDelete((info: DeleteValue): boolean => {
          if (info.direction === TextDeleteDirection.BACKWARD
            && info.deleteOffset === 0
            && info.deleteValue.length === 0
            && this.selectionStart === 0
            && this.selectionEnd === 0) {
            if (this.handleBlockBackspace(index)) return false;
          }
          return true;
        })
        .onKeyEvent((event: KeyEvent): void => {
          if (event.type === KeyType.Down
            && event.keyCode === KEYCODE_BACKSPACE
            && this.selectionStart === 0
            && this.selectionEnd === 0) {
            this.handleBlockBackspace(index);
          }
        })
    } else {
      this.renderedInlinePreview(this.blockAt(index, block), index)
    }
  }

  @Builder
  blockRow(block: XopcNoteDocBlock, index: number) {
    if (this.blockAt(index, block).kind === 'divider') {
      Row({ space: 8 }) {
        Column().layoutWeight(1).height(1).backgroundColor(this.colors.border)
        if (this.activeBlockIndex === index && !this.readOnly) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.secondary])
          }.width(28).height(28).padding(0).backgroundColor(this.colors.grouped)
            .onClick((): void => { this.removeBlock(index); })
        }
      }.width('100%').height(28).alignItems(VerticalAlign.Center)
        .onClick((): void => { this.selectBlock(index); })
    } else if (this.blockAt(index, block).kind === 'image') {
      Column({ space: 6 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          Column() {
            XopcChatMediaView({
              file: this.attachmentMediaForBlock(this.blockAt(index, block)),
              conversationId: this.noteId,
              noteInlineImage: true,
            })
          }.width(this.blockAt(index, block).compactImage ? 168 : '100%')
            .borderRadius(this.colors.corner(14))
            .clipShape(this.colors.cornerClip(14))
            .onClick((): void => {
              this.selectBlock(index);
              const attId = noteAttachmentIdFromUri(this.blockAt(index, block).href);
              if (attId) this.onImageTap(attId);
            })
          if (!this.readOnly) {
            Row({ space: 6 }) {
              Button(this.blockAt(index, block).compactImage ? $r('app.string.note_image_wide') : $r('app.string.note_image_compact'), { type: ButtonType.Normal })
                .height(28).padding({ left: 10, right: 10 }).fontSize(11).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground).backgroundColor(this.colors.panel).borderRadius(14)
                .onClick((): void => { this.toggleImageCompact(index); })
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.foreground])
              }.width(28).height(28).padding(0).backgroundColor(this.colors.panel)
                .onClick((): void => { this.removeBlock(index); })
            }.padding(8)
          }
        }.width(this.blockAt(index, block).compactImage ? 168 : '100%')
      }.width('100%').padding({ top: 4, bottom: 4 }).alignItems(HorizontalAlign.Start)
    } else if (this.blockAt(index, block).kind === 'attachment') {
      Row({ space: 8 }) {
        Column() {
          if (this.attachmentMediaForBlock(this.blockAt(index, block)).type === 'audio') {
            XopcChatMediaView({
              file: this.attachmentMediaForBlock(this.blockAt(index, block)),
              conversationId: this.noteId,
              inlineVoice: true,
            }).padding({ left: 8, right: 8 }).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.grouped)
          } else {
            XopcChatMediaView({
              file: this.attachmentMediaForBlock(this.blockAt(index, block)),
              conversationId: this.noteId,
              compact: true,
              compactAvailable: true,
              embedded: true,
            })
          }
        }.layoutWeight(1)
        if (!this.readOnly) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.secondary])
          }.width(30).height(30).padding(0).backgroundColor(this.colors.grouped)
            .onClick((): void => { this.removeBlock(index); })
        }
      }.width('100%').padding({ top: 4, bottom: 4 }).alignItems(VerticalAlign.Center)
        .onClick((): void => { this.selectBlock(index); })
    } else if (this.blockAt(index, block).kind === 'code') {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          Text(this.blockAt(index, block).language || 'code').fontSize(11).fontFamily('monospace').fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary).layoutWeight(1)
          if (!this.readOnly) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.secondary])
            }.width(26).height(26).padding(0).backgroundColor(this.colors.panel)
              .onClick((): void => { this.removeBlock(index); })
          }
        }.width('100%')
        TextArea({
          text: this.blockAt(index, block).text,
          placeholder: 'code…',
          controller: this.controllerForBlock(this.blockAt(index, block).id),
        })
          .id('note-block-input-' + index.toString())
          .width('100%').fontFamily('monospace').fontSize(14).lineHeight(21)
          .fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
          .backgroundColor(Color.Transparent).padding(0)
          .enabled(!this.readOnly)
          .onFocus((): void => {
            this.formatPanelOpen = false;
            this.suppressScrollDismissUntil = Date.now() + 350;
            this.activeBlockIndex = index;
            this.onCursorBlockChange(index);
            if (this.pendingCaretBlockIndex === index && this.pendingCaretOffset >= 0) {
              const offset = this.pendingCaretOffset;
              this.pendingCaretBlockIndex = -1;
              this.pendingCaretOffset = -1;
              this.applyCaretPosition(index, offset);
            }
          })
          .onChange((value: string): void => { this.updateBlockText(index, value); })
      }.width('100%').padding(12).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.grouped)
        .margin({ top: 4, bottom: 4 })
    } else if (this.blockAt(index, block).kind === 'table') {
      Column({ space: 6 }) {
        Scroll() {
          Column({ space: 2 }) {
            Row({ space: 2 }) {
              ForEach(this.blockAt(index, block).headers, (headerText: string, colIndex: number) => {
                TextInput({ text: headerText, placeholder: '—' })
                  .width(120).height(38).fontSize(14).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground).backgroundColor(this.colors.active)
                  .borderRadius(this.colors.corner(8)).padding({ left: 10, right: 10 })
                  .enabled(!this.readOnly)
                  .onFocus((): void => {
                    this.formatPanelOpen = false;
                    this.suppressScrollDismissUntil = Date.now() + 350;
                    this.selectBlock(index, false);
                  })
                  .onChange((value: string): void => { this.updateTableHeader(index, colIndex, value); })
              }, (_h: string, colIndex: number): string => this.blockAt(index, block).id + ':h:' + colIndex.toString())
            }
            ForEach(this.blockAt(index, block).rows, (row: string[], rowIndex: number) => {
              Row({ space: 2 }) {
                ForEach(row, (cell: string, colIndex: number) => {
                  TextInput({ text: cell, placeholder: '' })
                    .width(120).height(38).fontSize(14)
                    .fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
                    .borderRadius(this.colors.corner(8)).padding({ left: 10, right: 10 })
                    .enabled(!this.readOnly)
                    .onFocus((): void => {
                      this.formatPanelOpen = false;
                      this.suppressScrollDismissUntil = Date.now() + 350;
                      this.selectBlock(index, false);
                    })
                    .onChange((value: string): void => { this.updateTableCell(index, rowIndex, colIndex, value); })
                }, (_c: string, colIndex: number): string => this.blockAt(index, block).id + ':r:' + rowIndex.toString() + ':' + colIndex.toString())
              }
            }, (_row: string[], rowIndex: number): string => this.blockAt(index, block).id + ':row:' + rowIndex.toString())
          }.alignItems(HorizontalAlign.Start)
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }.width('100%').padding(8).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.grouped)
        .margin({ top: 4, bottom: 4 })
        .onClick((): void => { this.selectBlock(index, false); })
    } else if (this.blockAt(index, block).kind === 'callout') {
      Row({ space: 10 }) {
        Column().width(3).constraintSize({ minHeight: 28 }).borderRadius(2).backgroundColor(this.calloutTint(this.blockAt(index, block).calloutKind))
        SymbolGlyph($r('sys.symbol.lightbulb')).fontSize(17).fontColor([this.calloutTint(this.blockAt(index, block).calloutKind)]).margin({ top: 8 })
        Column() {
          this.editableTextSurface(this.blockAt(index, block), index)
        }.layoutWeight(1)
      }.width('100%').padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .borderRadius(this.colors.corner(14)).backgroundColor(this.calloutFill(this.blockAt(index, block).calloutKind))
        .alignItems(VerticalAlign.Top).margin({ top: 4, bottom: 4 })
    } else if (this.blockAt(index, block).kind === 'quote') {
      Row({ space: 10 }) {
        Column().width(3).constraintSize({ minHeight: 26 }).borderRadius(2).backgroundColor(this.colors.border)
        Column() {
          this.editableTextSurface(this.blockAt(index, block), index)
        }.layoutWeight(1)
      }.width('100%').padding({ left: 10, right: 10, top: 4, bottom: 4 })
        .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.grouped)
        .alignItems(VerticalAlign.Top).margin({ top: 3, bottom: 3 })
    } else if (this.blockAt(index, block).kind === 'todo') {
      Row({ space: 4 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(this.blockAt(index, block).checked ? $r('sys.symbol.checkmark_circle_fill') : $r('sys.symbol.circle'))
            .fontSize(20).fontColor([this.blockAt(index, block).checked ? this.colors.accent : this.colors.tertiary])
        }.width(36).height(36).padding(0).backgroundColor(Color.Transparent)
          .onClick((): void => { this.toggleTodoChecked(index); })
        Column() {
          this.editableTextSurface(this.blockAt(index, block), index)
        }.layoutWeight(1)
      }.width('100%').padding({ left: Math.min(this.blockAt(index, block).level, 3) * 18 }).alignItems(VerticalAlign.Top)
    } else if (this.blockAt(index, block).kind === 'bullet' || this.blockAt(index, block).kind === 'numbered') {
      Row({ space: 6 }) {
        Text(this.blockAt(index, block).kind === 'bullet' ? '•' : this.blockAt(index, block).order.toString() + '.')
          .fontSize(16).lineHeight(25).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
          .padding({ top: 6 })
        Column() {
          this.editableTextSurface(this.blockAt(index, block), index)
        }.layoutWeight(1)
      }.width('100%').padding({ left: 6 + Math.min(this.blockAt(index, block).level, 3) * 18 }).alignItems(VerticalAlign.Top)
    } else {
      Column() {
        this.editableTextSurface(this.blockAt(index, block), index)
      }.width('100%').padding({ top: this.blockAt(index, block).kind === 'heading' ? 6 : 0 })
    }
  }

  @Builder
  stylePill(label: Resource, active: boolean, onPress: () => void) {
    Button(label, { type: ButtonType.Normal })
      .height(36).padding({ left: 12, right: 12 }).fontSize(13)
      .fontWeight(active ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(active ? this.colors.accent : this.colors.foreground)
      .backgroundColor(active ? this.colors.accentSoft : this.colors.panel)
      .borderRadius(18).clickEffect(xopcClickEffect()).onClick(onPress)
  }

  @Builder
  formatIconButton(label: string, onPress: () => void, italic: boolean = false, bold: boolean = false) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(42).fontSize(15)
      .fontWeight(bold ? FontWeight.Bold : FontWeight.Medium)
      .fontStyle(italic ? FontStyle.Italic : FontStyle.Normal)
      .fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(12)).clickEffect(xopcClickEffect()).onClick(onPress)
  }

  @Builder
  inlineFormatDrawer() {
    Column({ space: 12 }) {
      // Row 1: Paragraph style capsules
      Scroll() {
        Row({ space: 8 }) {
          this.stylePill($r('app.string.note_style_h1'), this.activeBlock()?.kind === 'heading' && this.activeBlock()?.level === 1,
            (): void => { this.setActiveBlockStyle('heading', 1); })
          this.stylePill($r('app.string.note_style_h2'), this.activeBlock()?.kind === 'heading' && this.activeBlock()?.level === 2,
            (): void => { this.setActiveBlockStyle('heading', 2); })
          this.stylePill($r('app.string.note_style_h3'), this.activeBlock()?.kind === 'heading' && this.activeBlock()?.level === 3,
            (): void => { this.setActiveBlockStyle('heading', 3); })
          this.stylePill($r('app.string.note_style_body'), this.activeBlock()?.kind === 'paragraph',
            (): void => { this.setActiveBlockStyle('paragraph', 0); })
          this.stylePill($r('app.string.note_style_code'), this.activeBlock()?.kind === 'code',
            (): void => { this.setActiveBlockStyle('code', 0); })
        }
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)

      // Row 2: Inline character formatting
      Row({ space: 8 }) {
        this.formatIconButton('B', (): void => { this.applyInlineWrap('**', '**', '加粗'); }, false, true)
        this.formatIconButton('I', (): void => { this.applyInlineWrap('*', '*', '斜体'); }, true, false)
        this.formatIconButton('S', (): void => { this.applyInlineWrap('~~', '~~', '删除线'); }, false, false)
        this.formatIconButton('</>', (): void => { this.applyInlineWrap('`', '`', 'code'); }, false, false)
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.link')).fontSize(17).fontColor([this.colors.foreground])
        }.layoutWeight(1).height(42).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(12))
          .accessibilityText($r('app.string.note_insert_link')).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.formatPanelOpen = false;
            this.linkLabelDraft = this.selectedTextInActiveBlock();
            this.linkUrlDraft = '';
            this.linkBarOpen = true;
          })
      }.width('100%')

      // Row 3: Five two-tone semantic highlight swatches
      Row({ space: 10 }) {
        Text($r('app.string.note_highlight_label')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
        Button($r('app.string.note_highlight_none'), { type: ButtonType.Normal })
          .height(30).padding({ left: 10, right: 10 }).fontSize(12).fontColor(this.colors.secondary)
          .backgroundColor(this.colors.panel).borderRadius(15).clickEffect(xopcClickEffect())
          .onClick((): void => { this.applyHighlight(''); })
        ForEach(XOPC_HIGHLIGHT_TONES, (tone: XopcHighlightTone) => {
          Button({ type: ButtonType.Circle }) {
            Circle().width(14).height(14).fill(this.colors.highlightFg(tone))
          }.width(32).height(32).padding(0).backgroundColor(this.colors.highlightBg(tone))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.applyHighlight(tone); })
        }, (tone: XopcHighlightTone): string => tone)
      }.width('100%').alignItems(VerticalAlign.Center)

      // Row 4: Lists, Quote, Callout & Indent
      Row({ space: 8 }) {
        this.formatIconButton('•', (): void => { this.setActiveBlockStyle('bullet', 0); })
        this.formatIconButton('1.', (): void => { this.setActiveBlockStyle('numbered', 0); })
        this.formatIconButton('❝', (): void => { this.setActiveBlockStyle('quote', 0); })
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.lightbulb')).fontSize(17)
            .fontColor([this.activeBlock()?.kind === 'callout' ? this.colors.accent : this.colors.foreground])
        }.layoutWeight(1).height(42)
          .backgroundColor(this.activeBlock()?.kind === 'callout' ? this.colors.accentSoft : this.colors.panel)
          .borderRadius(this.colors.corner(12)).clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.note_insert_callout'))
          .onClick((): void => { this.setActiveBlockStyle('callout', 0); })
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(15).fontColor([this.colors.foreground])
        }.layoutWeight(1).height(42).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(12))
          .accessibilityText($r('app.string.note_indent_less')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.adjustActiveIndent(-1); })
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.colors.foreground])
        }.layoutWeight(1).height(42).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(12))
          .accessibilityText($r('app.string.note_indent_more')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.adjustActiveIndent(1); })
      }.width('100%')
    }.id('note-format-drawer').width('100%').padding({ left: 16, right: 16, top: 14, bottom: 16 })
      .borderRadius(this.colors.corner(20)).backgroundColor(this.colors.grouped)
  }

  @Builder
  tableContextAccessoryBar() {
    Scroll() {
      Row({ space: 6 }) {
        Button($r('app.string.note_table_add_row'), { type: ButtonType.Normal }).height(36).padding({ left: 12, right: 12 })
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).backgroundColor(this.colors.grouped)
          .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => { this.mutateActiveTable('addRow'); })
        Button($r('app.string.note_table_add_col'), { type: ButtonType.Normal }).height(36).padding({ left: 12, right: 12 })
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).backgroundColor(this.colors.grouped)
          .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => { this.mutateActiveTable('addCol'); })
        Button($r('app.string.note_table_del_row'), { type: ButtonType.Normal }).height(36).padding({ left: 10, right: 10 })
          .fontSize(13).fontColor(this.colors.secondary).backgroundColor(this.colors.grouped)
          .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => { this.mutateActiveTable('delRow'); })
        Button($r('app.string.note_table_del_col'), { type: ButtonType.Normal }).height(36).padding({ left: 10, right: 10 })
          .fontSize(13).fontColor(this.colors.secondary).backgroundColor(this.colors.grouped)
          .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => { this.mutateActiveTable('delCol'); })
        Button($r('app.string.note_table_delete'), { type: ButtonType.Normal }).height(36).padding({ left: 12, right: 12 })
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.danger).backgroundColor(this.colors.dangerSoft)
          .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => { this.mutateActiveTable('delete'); })
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
  }

  @Builder
  floatingAccessoryCapsule() {
    Row({ space: 6 }) {
      if (this.activeBlock()?.kind === 'table') {
        Row() { this.tableContextAccessoryBar() }.layoutWeight(1)
      } else {
        // Slot 1: Aa Typography & Highlight drawer
        Button({ type: ButtonType.Normal }) {
          Text('Aa').fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(this.formatPanelOpen ? this.colors.accent : this.colors.foreground)
        }.id('note-tool-format').layoutWeight(1).height(40).borderRadius(20)
          .backgroundColor(this.formatPanelOpen ? this.colors.accentSoft : Color.Transparent)
          .accessibilityText($r('app.string.note_format_title')).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.linkBarOpen = false;
            this.formatPanelOpen = !this.formatPanelOpen;
            if (this.formatPanelOpen) {
              this.getUIContext().getFocusController().clearFocus();
            }
          })

        // Slot 2: Checklist toggle
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(19)
            .fontColor([this.activeBlock()?.kind === 'todo' ? this.colors.accent : this.colors.foreground])
        }.id('note-tool-todo').layoutWeight(1).height(40).borderRadius(20)
          .backgroundColor(this.activeBlock()?.kind === 'todo' ? this.colors.accentSoft : Color.Transparent)
          .accessibilityText($r('app.string.note_checklist')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.setActiveBlockStyle('todo', 0); })

        // Slot 3: Direct Photo insert
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.picture')).fontSize(19).fontColor([this.colors.foreground])
        }.id('note-tool-photo').layoutWeight(1).height(40).borderRadius(20)
          .backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.note_choose_photo')).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.formatPanelOpen = false;
            this.onQuickPhoto();
          })

        // Slot 4: Unified + Insert menu (Photos, Camera, Audio, File, Table, Callout, Code, Link, Divider)
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(19).fontColor([this.colors.foreground])
        }.id('note-tool-insert').layoutWeight(1).height(40).borderRadius(20)
          .backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.note_insert_title')).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.formatPanelOpen = false;
            this.getUIContext().getFocusController().clearFocus();
            this.onOpenInsert();
          })
      }

      // Slot 5: Dismiss keyboard / format drawer
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(16).fontColor([this.colors.secondary])
      }.id('note-tool-dismiss').width(40).height(40).padding(0)
        .backgroundColor(this.colors.grouped)
        .accessibilityText($r('app.string.note_dismiss_keyboard')).clickEffect(xopcClickEffect())
        .onClick((): void => {
          if (this.formatPanelOpen) {
            this.formatPanelOpen = false;
          } else {
            this.getUIContext().getFocusController().clearFocus();
            this.onDismissEditing();
          }
        })
    }.id('note-keyboard-accessory').width('100%').height(48).padding({ left: 8, right: 6 })
      .borderRadius(24).backgroundColor(this.colors.panel).backgroundBlurStyle(BlurStyle.Thin)
      .alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 6 }) {
      List({ space: 2, scroller: this.listScroller }) {
        ForEach(this.blocks, (block: XopcNoteDocBlock, index: number) => {
          ListItem() {
            this.blockRow(block, index)
          }
        }, (block: XopcNoteDocBlock): string => block.id)
        ListItem() {
          // Generous tap target below the last block to append a fresh paragraph
          Column().width('100%').height(160).onClick((): void => {
            const last = this.blocks[this.blocks.length - 1];
            if (!last || last.kind !== 'paragraph' || last.text.trim().length > 0) {
              const trailing = createEmptyNoteBlock('paragraph', '');
              this.autoAppendedBlockId = trailing.id;
              this.blocks = this.blocks.concat([trailing]);
              this.selectBlock(this.blocks.length - 1, true);
            } else {
              this.selectBlock(this.blocks.length - 1, true);
            }
          })
        }
      }.layoutWeight(1).width('100%').scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring)
        .onWillScroll((offset: number, _state: ScrollState, source: ScrollSource): void => {
          if (source === ScrollSource.DRAG && Math.abs(offset) > 2 && Date.now() > this.suppressScrollDismissUntil) {
            this.getUIContext().getFocusController().clearFocus();
          }
        })

      if (this.linkBarOpen && !this.readOnly) {
        Row({ space: 8 }) {
          TextInput({ text: this.linkLabelDraft, placeholder: $r('app.string.note_link_label_placeholder') })
            .width(100).height(38).fontSize(13).fontColor(this.colors.foreground)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(12))
            .onChange((v: string): void => { this.linkLabelDraft = v; })
          TextInput({ text: this.linkUrlDraft, placeholder: $r('app.string.note_link_url_placeholder') })
            .layoutWeight(1).height(38).fontSize(13).fontColor(this.colors.foreground)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(12))
            .onChange((v: string): void => { this.linkUrlDraft = v; })
          Button($r('app.string.note_done'), { type: ButtonType.Normal })
            .height(38).padding({ left: 12, right: 12 }).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent).backgroundColor(this.colors.accent).borderRadius(19)
            .onClick((): void => { this.applyLinkInsert(); })
        }.width('100%').padding(8).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
      }

      if (!this.readOnly) {
        this.floatingAccessoryCapsule()
        if (this.formatPanelOpen) {
          this.inlineFormatDrawer()
        }
      }
    }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
  }
}
