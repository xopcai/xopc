import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, xopcBackIcon, xopcMoreIcon } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { markdownBlocks, XopcMarkdownCell, XopcMarkdownTableRow } from '../common/markdown';
import { markdownReadingBlocks } from '../common/markdownLayout';
import { common } from '@kit.AbilityKit';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcNote, XopcNoteAttachment, XopcNoteHistoryEntry, XopcNoteStatus } from '../model/note';
import { XopcNoteRecording } from '../model/noteRecording';
import { XopcHistoryMedia } from '../model/chat';
import { XopcShareResult } from '../model/share';
import { shareService } from '../service/shareService';
import { XopcNoteAiApplyMode, XopcNoteViewModel } from '../viewmodel/noteViewModel';
import { XopcNoteRecordingViewModel } from '../viewmodel/noteRecordingViewModel';
import { XopcMarkdownView } from './MarkdownView';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcBrandLoading,
  XopcEmptyHint,
  XopcErrorState,
  XopcHubRow,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcSheetHeader,
} from './MobileComponents';
import { NOTE_FOCUS_END, XopcNativeNoteEditor } from './NativeNoteEditor';
import { XopcShareResultView } from './ShareResultView';
import { XopcChatMediaView } from './ChatMediaView';
import { XopcNoteLiveRecordingBar, XopcNoteRecordingsStrip, XopcNoteTranscriptSheet } from './NoteRecordingViews';
import { noteRecordingCapture, XopcNoteRecordingCapture } from '../service/noteRecordingCapture';
import { noteRecordingPlayback, XopcNoteRecordingPlayback } from '../service/noteRecordingPlayback';
import { generatedMusicPlayback } from '../service/generatedMusicPlayback';
import { userErrorMessage } from '../common/userError';
import {
  formatNoteMetaSummary,
  formatNoteTimestamp,
  mergeTagInput,
  normalizeNoteTags,
  shouldShowNoteSearchInHeader,
} from '../common/notePresentation';
import { appSettings } from '../service/settings';

type XopcNoteSheet = 'history' | 'ai' | 'share' | 'tags' | 'more' | 'attachment' | 'reading' | 'transcript';

interface XopcNoteReadingEntry {
  index: number;
  text: string;
  level: number;
}

/** Unified Paper-First note canvas with seamless tap-to-edit, WYSIWYG rich text, and multi-clip voice recordings. */
@ComponentV2
export struct XopcNotesView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local capture: XopcNoteRecordingCapture = noteRecordingCapture;
  @Local playback: XopcNoteRecordingPlayback = noteRecordingPlayback;
  @Param initialId: string = '';
  @Param createOnAppear: boolean = false;
  @Param projectId: string = '';
  @Param embedded: boolean = false;
  @Event onExit: () => void = (): void => {};
  @Event onOpenConversation: (id: string, prompt?: string) => void = (_id: string, _prompt?: string): void => {};
  @Local model: XopcNoteViewModel = new XopcNoteViewModel();
  @Local recordings: XopcNoteRecordingViewModel = new XopcNoteRecordingViewModel();
  @Local aiInstruction: string = '';
  @Local draftTags: string[] = [];
  @Local tagInput: string = '';
  @Local showMetaSummary: boolean = false;
  @Local sheetOpen: boolean = false;
  @Local activeSheet: XopcNoteSheet = 'more';
  @Local shareResult?: XopcShareResult;
  @Local editorPreview?: XopcHistoryMedia;
  @Local readingQuery: string = '';
  @Local readingTarget: number = -1;
  @Local editorFlush: number = 0;
  @Local undoRevision: number = 0;
  @Local redoRevision: number = 0;
  @Local insertCommand: string = '';
  @Local insertCommandRevision: number = 0;
  private detailScroller: Scroller = new Scroller();
  private pendingReadingJump: number = -1;
  private restoreDetailOffset: number = 0;
  private startTask?: Promise<void>;
  private visible: boolean = false;
  private startingRecording: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.startTask = this.start(context);
  }

  private async start(context: common.Context): Promise<void> {
    await this.model.start(context, this.initialId, '', this.projectId, !this.createOnAppear);
    if (this.createOnAppear && !this.model.draft) this.model.create(this.projectId);
    const id = this.model.selected?.id ?? '';
    if (id) void this.recordings.load(id);
  }

  aboutToDisappear(): void {
    this.visible = false;
    if (this.playback.noteId && this.playback.noteId === this.model.selected?.id) void this.playback.stop();
    this.recordings.clear();
    void this.model.saveNow();
    this.model.dispose();
  }

  @Monitor('initialId')
  onInitialIdChanged(): void { void this.openInitialIdAfterStart(); }

  @Monitor('model.selected')
  onSelectedNoteChanged(): void {
    const id = this.model.selected?.id ?? '';
    if (id) {
      if (id !== this.recordings.noteId) {
        this.showMetaSummary = false;
        void this.recordings.load(id);
      }
    } else {
      this.recordings.clear();
    }
  }

  @Monitor('capture.completionRevision')
  onRecordingCompleted(): void {
    const finished = this.capture.lastFinishedRecording;
    if (finished && finished.noteId === this.model.selected?.id) {
      this.recordings.onRecordingFinished(finished);
    }
  }

  private async openInitialIdAfterStart(): Promise<void> {
    const startup = this.startTask;
    if (!startup) return;
    await startup;
    const id = this.initialId;
    if (this.visible && id && this.model.selected?.id !== id && this.model.openingId !== id) {
      this.readingTarget = -1;
      this.restoreDetailOffset = 0;
      this.readingQuery = '';
      this.showMetaSummary = false;
      this.sheetOpen = false;
      this.aiInstruction = '';
      await this.model.open(id);
    }
  }

  private openSheet(sheet: XopcNoteSheet): void {
    this.activeSheet = sheet;
    this.sheetOpen = true;
  }

  private sheetHeight(): number | string {
    if (this.activeSheet === 'history' || this.activeSheet === 'reading') return '88%';
    if (this.activeSheet === 'transcript') return '82%';
    if (this.activeSheet === 'ai') return '82%';
    if (this.activeSheet === 'share') return '92%';
    if (this.activeSheet === 'tags') return 420;
    if (this.activeSheet === 'attachment') return 440;
    return 560;
  }

  private openHistory(): void {
    this.model.snapshot = undefined;
    this.openSheet('history');
    void this.model.loadHistory();
  }

  private back(): void {
    if (this.model.editing) {
      this.getUIContext().getFocusController().clearFocus();
      this.editorFlush++;
      return;
    }
    this.onExit();
  }

  private enterEditing(blockIndex: number = 0): void {
    if (!this.model.draft && !this.model.selected) return;
    if (this.model.selected?.status === 'trashed') return;
    this.restoreDetailOffset = this.detailScroller.currentOffset().yOffset;
    this.model.initialFocusBlock = blockIndex;
    this.model.editing = true;
  }

  private enterEditingAtEnd(): void {
    if (!this.model.draft && !this.model.selected) return;
    if (this.model.selected?.status === 'trashed') return;
    this.restoreDetailOffset = this.detailScroller.currentOffset().yOffset;
    this.model.initialFocusBlock = NOTE_FOCUS_END;
    this.model.editing = true;
  }

  private openTagsSheet(tags: string[] = []): void {
    this.draftTags = normalizeNoteTags(tags);
    this.tagInput = '';
    this.openSheet('tags');
  }

  private addDraftTagsFromInput(): void {
    const raw = this.tagInput.trim();
    if (!raw) return;
    this.draftTags = mergeTagInput(this.draftTags, raw);
    this.tagInput = '';
  }

  private addSuggestedTag(tag: string): void {
    this.draftTags = mergeTagInput(this.draftTags, tag);
  }

  private removeDraftTag(tag: string): void {
    this.draftTags = this.draftTags.filter((item: string): boolean => item !== tag);
  }

  private handleInsertRecordingTimestamp(refText: string): void {
    if (this.model.editing) {
      this.dispatchEditorInsert('text:' + refText);
    } else {
      this.model.insertRecordingTimestamp(refText);
    }
    xopcToast(this.getUIContext(), $r('app.string.note_recording_timestamp_inserted'));
  }

  private handleRecordingTimestampTap(clipIndex: number, seconds: number): void {
    const matched: XopcNoteRecording | undefined =
      this.recordings.recordings.find((item: XopcNoteRecording): boolean => item.clipIndex === clipIndex);
    if (!matched || matched.status !== 'ready' || (!matched.audioAttachmentId && !matched.audioUrl)) {
      xopcToast(this.getUIContext(), $r('app.string.note_recording_clip_unavailable'));
      return;
    }
    void generatedMusicPlayback.pause();
    const context = this.getUIContext().getHostContext() as common.Context;
    void this.playback.seekAndPlay(context, matched, seconds);
  }

  private async applyAi(mode: XopcNoteAiApplyMode): Promise<void> {
    const ok = await this.model.applyAiPreview(mode);
    if (ok) {
      this.sheetOpen = false;
      if (mode === 'new_note') {
        xopcToast(this.getUIContext(), $r('app.string.note_ai_saved_new_toast'));
      }
    }
  }

  private showSyncBadge(): boolean {
    if (this.model.saving) return true;
    const state = this.model.draft?.syncState;
    return state === 'saving' || state === 'dirty' || state === 'offline' || state === 'conflict';
  }

  private syncText(): ResourceStr {
    if (this.model.saving || this.model.draft?.syncState === 'saving') return $r('app.string.note_sync_saving');
    if (this.model.draft?.syncState === 'offline') return $r('app.string.note_sync_offline');
    if (this.model.draft?.syncState === 'conflict') return $r('app.string.note_sync_conflict');
    if (this.model.draft?.syncState === 'dirty') return $r('app.string.note_sync_pending');
    return $r('app.string.note_sync_saved');
  }

  private statusLabel(status: XopcNoteStatus): ResourceStr {
    if (status === 'inbox') return $r('app.string.inbox');
    if (status === 'archived') return $r('app.string.archive');
    if (status === 'trashed') return $r('app.string.delete');
    return $r('app.string.note_processed');
  }

  private async confirmDelete(): Promise<void> {
    try {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.delete'),
        message: $r('app.string.note_delete_confirm'),
        confirmLabel: $r('app.string.delete'),
        destructive: true,
      });
      if (confirmed) {
        await this.model.remove();
        if ((this.embedded || this.initialId || this.createOnAppear) && !this.model.selected) this.onExit();
      }
    } catch (error) { this.model.error = (error as Error).message; }
  }

  private async share(note: XopcNote): Promise<void> {
    try {
      this.shareResult = await shareService.note(note.id, note.remoteVersion ?? 1); this.openSheet('share');
    } catch (error) { this.model.error = (error as Error).message; }
  }

  private attach(source: 'file' | 'photo' | 'camera'): void {
    this.sheetOpen = false;
    const context = this.getUIContext().getHostContext() as common.Context;
    void this.model.attach(context, source);
  }

  private dispatchEditorInsert(command: string): void {
    this.sheetOpen = false;
    this.insertCommand = command;
    this.insertCommandRevision++;
  }

  private async startNoteRecording(): Promise<void> {
    this.sheetOpen = false;
    const currentId = this.model.selected?.id ?? '';
    if (currentId && this.capture.isRecordingNote(currentId)) return;
    if (this.capture.active) {
      xopcToast(this.getUIContext(), $r('app.string.note_recording_other_active'));
      return;
    }
    if (this.startingRecording) return;
    this.startingRecording = true;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const note = await this.model.ensureRemoteNote();
      if (!note) return;
      if (this.recordings.noteId !== note.id) void this.recordings.load(note.id);
      await generatedMusicPlayback.pause();
      await this.playback.stop();
      const language = appSettings.effectiveLanguage().startsWith('zh') ? 'zh' : 'en';
      await this.capture.start(context, note.id, language);
    } catch (caught) {
      xopcToast(this.getUIContext(), userErrorMessage((caught as Error).message, 'save'));
    } finally {
      this.startingRecording = false;
    }
  }

  private async continueInChat(prompt: string = ''): Promise<void> {
    const conversationId = await this.model.openConversation();
    if (conversationId) this.onOpenConversation(conversationId, prompt || undefined);
  }

  private attachmentMedia(note: XopcNote, attachment: XopcNoteAttachment): XopcHistoryMedia {
    return {
      id: attachment.id, name: attachment.fileName, type: attachment.type, mimeType: attachment.mimeType,
      size: attachment.size, duration: attachment.duration,
      uri: 'xopc-attachment://notes/' + encodeURIComponent(note.id) + '/' + encodeURIComponent(attachment.id)
    };
  }

  private attachmentInBody(note: XopcNote, attachment: XopcNoteAttachment): boolean {
    const target = 'xopc-attachment://notes/' + encodeURIComponent(note.id) + '/' + encodeURIComponent(attachment.id);
    return note.markdown.includes(target);
  }

  private visibleAttachments(note: XopcNote): XopcNoteAttachment[] {
    const recordingAttachmentIds = new Set<string>();
    for (const recording of this.recordings.recordings) {
      if (recording.audioAttachmentId) recordingAttachmentIds.add(recording.audioAttachmentId);
    }
    return (note.attachments ?? []).filter((attachment: XopcNoteAttachment): boolean => {
      if (recordingAttachmentIds.has(attachment.id)) return false;
      return !this.attachmentInBody(note, attachment);
    });
  }

  @Builder
  noteAttachment(note: XopcNote, attachment: XopcNoteAttachment, editing: boolean = false) {
    if (attachment.type === 'audio') {
      XopcChatMediaView({ file: this.attachmentMedia(note, attachment), conversationId: note.id, inlineVoice: true })
        .padding({ left: 8, right: 8 }).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped)
    } else if (attachment.type === 'image') {
      XopcChatMediaView({ file: this.attachmentMedia(note, attachment), conversationId: note.id, noteInlineImage: true })
    } else {
      XopcChatMediaView({ file: this.attachmentMedia(note, attachment), conversationId: note.id, compact: true,
        compactAvailable: true, embedded: editing })
    }
  }

  @Builder
  header() {
    Row({ space: 8 }) {
      if (!this.embedded) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('note-back').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.back')).onClick((): void => { this.back(); })
      }
      Blank().layoutWeight(1)
      if (this.showSyncBadge()) {
        Row() {
          Text(this.syncText()).fontSize(12)
            .fontColor(this.model.draft?.syncState === 'conflict' ? this.colors.danger : this.colors.secondary)
        }.height(34).padding({ left: 10, right: 10 }).borderRadius(17)
          .backgroundColor(this.model.draft?.syncState === 'conflict' ? this.colors.dangerSoft : this.colors.panel)
          .alignItems(VerticalAlign.Center)
          .hitTestBehavior(HitTestMode.Default)
      }
      if (this.model.editing) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.undo')).fontSize(17)
            .fontColor([this.model.canUndo ? this.colors.foreground : this.colors.tertiary])
        }.id('note-undo').width(40).height(40).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default).enabled(this.model.canUndo).clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.note_undo')).onClick((): void => { this.undoRevision++; })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.redo')).fontSize(17)
            .fontColor([this.model.canRedo ? this.colors.foreground : this.colors.tertiary])
        }.id('note-redo').width(40).height(40).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default).enabled(this.model.canRedo).clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.note_redo')).onClick((): void => { this.redoRevision++; })
        if (this.model.selected) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.star')).fontSize(17).fontColor([this.colors.accent])
          }.id('note-ai-trigger').width(40).height(40).padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default).clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_ai_edit')).onClick((): void => { this.openSheet('ai'); })
        }
        Button($r('app.string.note_done'), { type: ButtonType.Normal })
          .id('note-done').height(38).padding({ left: 14, right: 14 }).fontSize(14).fontWeight(FontWeight.Medium)
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .borderRadius(19).hitTestBehavior(HitTestMode.Default)
          .enabled(!this.model.saving).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.getUIContext().getFocusController().clearFocus();
            this.editorFlush++;
          })
      } else {
        if (this.model.selected?.markdown && shouldShowNoteSearchInHeader(this.model.selected.markdown)) {
          Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground]) }
            .id('note-reading-tools').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_reading_tools')).onClick((): void => { this.openSheet('reading'); })
        }
        if (this.model.selected) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.mic')).fontSize(18)
              .fontColor([this.capture.isRecordingNote(this.model.selected.id) ? this.colors.danger : this.colors.foreground])
          }.id('note-record-trigger').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_record_audio')).onClick((): void => { void this.startNoteRecording(); })
          Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.message')).fontSize(18).fontColor([this.colors.foreground]) }
            .id('note-continue-chat').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .enabled(!this.model.openingConversation)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_continue_chat')).onClick((): void => { void this.continueInChat(); })
          Button({ type: ButtonType.Circle }) { SymbolGlyph(xopcMoreIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground]) }
            .id('note-more').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.more')).onClick((): void => { this.openSheet('more'); })
        }
      }
    }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  conflictCard() {
    if (this.model.remoteConflict) {
      Column({ space: 10 }) {
        Text($r('app.string.note_conflict_title')).fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.danger)
        Text($r('app.string.note_conflict_help')).fontSize(13).lineHeight(19).fontColor(this.colors.secondary)
        Row({ space: 8 }) {
          Button($r('app.string.note_use_remote')).layoutWeight(1).height(42).backgroundColor(this.colors.input)
            .fontColor(this.colors.foreground).onClick((): void => { void this.model.resolveConflict(false); })
          Button($r('app.string.note_keep_local')).layoutWeight(1).height(42).backgroundColor(this.colors.accent)
            .fontColor(this.colors.onAccent).onClick((): void => { void this.model.resolveConflict(true); })
        }.width('100%')
      }.width('100%').padding(14).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accentSoft)
    }
  }

  @Builder
  statusMenu(current: XopcNoteStatus) {
    Menu() {
      MenuItem({ content: $r('app.string.inbox') })
        .id('note-status-option-inbox')
        .selected(current === 'inbox').selectIcon(true)
        .onChange((): void => { void this.model.setStatus('inbox'); })
      MenuItem({ content: $r('app.string.note_processed') })
        .id('note-status-option-processed')
        .selected(current === 'processed').selectIcon(true)
        .onChange((): void => { void this.model.setStatus('processed'); })
      MenuItem({ content: $r('app.string.archive') })
        .id('note-status-option-archived')
        .selected(current === 'archived').selectIcon(true)
        .onChange((): void => { void this.model.setStatus('archived'); })
    }.width(180).borderRadius(this.colors.corner(20))
  }

  @Builder
  editor() {
    Column({ space: 8 }) {
      this.conflictCard()
      XopcNoteLiveRecordingBar({
        noteId: this.model.selected?.id ?? '',
        showTimestampAction: true,
        onInsertTimestamp: (refText: string): void => { this.handleInsertRecordingTimestamp(refText); },
      })
      Column({ space: 8 }) {
        TextInput({ text: this.model.draft?.title ?? '', placeholder: $r('app.string.note_title_placeholder') })
          .id('note-title-input')
          .width('100%').fontSize(26).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
          .placeholderColor(this.colors.tertiary)
          .backgroundColor(Color.Transparent).padding({ left: 0, right: 0, top: 4, bottom: 4 })
          .onChange((value: string): void => { this.model.updateTitle(value); })
        if (this.model.selected || this.model.draft) {
          Row({ space: 8 }) {
            Text(formatNoteTimestamp(this.model.draft?.updatedAt ?? this.model.selected?.updatedAt ?? Date.now(), appSettings.effectiveLanguage()))
              .fontSize(13).fontColor(this.colors.tertiary).layoutWeight(1)
            Text(this.statusLabel(this.model.selected?.status ?? 'inbox'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(999).backgroundColor(this.colors.panel)
          }.width('100%').alignItems(VerticalAlign.Center).opacity(0.7)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
      XopcNativeNoteEditor({
        markdown: this.model.draft?.markdown ?? '',
        revision: this.model.editorRevision,
        flushRevision: this.editorFlush,
        undoRevision: this.undoRevision,
        redoRevision: this.redoRevision,
        insertCommand: this.insertCommand,
        insertCommandRevision: this.insertCommandRevision,
        initialFocusBlock: this.model.initialFocusBlock,
        onFlushed: (): void => {
          void this.model.closeEditor().then((): void => {
            if (!this.model.editing && !this.model.selected && !this.model.draft) this.onExit();
          });
        },
        noteId: this.model.selected?.id || '',
        attachments: this.model.selected?.attachments || [],
        onChange: (value: string): void => { this.model.updateMarkdown(value); },
        onSelection: (value: string): void => { this.model.selectedText = value; },
        onCursorBlockChange: (blockIndex: number): void => { this.model.activeCursorBlockIndex = blockIndex; },
        onHistoryChange: (canUndo: boolean, canRedo: boolean): void => {
          this.model.canUndo = canUndo;
          this.model.canRedo = canRedo;
        },
        onQuickPhoto: (): void => { this.attach('photo'); },
        onOpenInsert: (): void => { this.openSheet('attachment'); },
        onDismissEditing: (): void => { this.editorFlush++; },
        onImageTap: (attachmentId: string): void => {
          const note = this.model.selected;
          const attachment = note?.attachments?.find((item: XopcNoteAttachment): boolean => item.id === attachmentId);
          if (note && attachment) this.editorPreview = this.attachmentMedia(note, attachment);
        },
      }).layoutWeight(1)
      if (this.editorPreview && this.model.selected) {
        XopcChatMediaView({ file: this.editorPreview, conversationId: this.model.selected.id, previewOnly: true,
          onPreviewClosed: (): void => { this.editorPreview = undefined; } }).height(0)
      }
    }.layoutWeight(1).width('100%').padding({ left: 20, right: 20, top: this.model.error && this.model.selected ? 8 : XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 8 }).alignItems(HorizontalAlign.Start)
  }

  @Builder
  noteTagsRow(note: XopcNote) {
    Scroll() {
      Row({ space: 6 }) {
        ForEach(note.tags ?? [], (tag: string) => {
          Button('#' + tag, { type: ButtonType.Normal })
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            .height(28).constraintSize({ maxWidth: 200 })
            .padding({ left: 10, right: 10 }).borderRadius(14).backgroundColor(this.colors.accentSoft)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.openTagsSheet(note.tags ?? []); })
        }, (tag: string): string => tag)
        Button($r('app.string.note_add_tag'), { type: ButtonType.Normal })
          .id('note-inline-add-tag').fontSize(12).fontColor(this.colors.secondary)
          .height(28).padding({ left: 10, right: 10 }).borderRadius(14).backgroundColor(this.colors.grouped)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.openTagsSheet(note.tags ?? []); })
      }
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
  }

  @Builder
  noteBodyReadingSurface(note: XopcNote) {
    if (note.markdown.trim()) {
      XopcMarkdownView({
        content: note.markdown,
        conversationId: note.id,
        inlineNoteImages: true,
        noteAttachments: note.attachments ?? [],
        interactiveTasks: true,
        collapsibleHeadings: true,
        noteReaderPrefix: 'note-block-' + note.id + '-',
        noteReaderTarget: this.readingTarget,
        onToggleTask: (taskIndex: number, checked: boolean): void => {
          this.model.toggleTaskInReading(taskIndex, checked);
        },
        onBlockTap: (blockIndex: number): void => {
          this.enterEditing(blockIndex);
        },
        onRecordingTimestampTap: (clipIndex: number, seconds: number): void => {
          this.handleRecordingTimestampTap(clipIndex, seconds);
        },
      })
    } else {
      Button({ type: ButtonType.Normal }) {
        Text($r('app.string.note_editor_placeholder'))
          .fontSize(16).lineHeight(25).fontColor(this.colors.tertiary)
          .width('100%').textAlign(TextAlign.Start)
      }.id('note-empty-tap-to-edit').width('100%').constraintSize({ minHeight: 160 })
        .padding({ top: 12, bottom: 24 }).backgroundColor(Color.Transparent)
        .align(Alignment.TopStart)
        .onClick((): void => { this.enterEditing(0); })
    }
  }

  @Builder
  detail() {
    if (this.model.selected) {
      List({ space: 0, scroller: this.detailScroller }) {
        ListItem() {
          Column({ space: 14 }) {
            // Title & compact metadata header (tap title to edit in-place)
            Column({ space: 8 }) {
              Text(this.model.selected.title || $r('app.string.untitled'))
                .id('note-detail-title')
                .fontSize(26).lineHeight(34).fontWeight(FontWeight.Bold)
                .fontColor(this.colors.foreground).width('100%')
                .onClick((): void => { this.enterEditing(0); })
              Row({ space: 8 }) {
                Text(this.showMetaSummary
                  ? formatNoteMetaSummary(this.model.selected.createdAt, this.model.selected.markdown, appSettings.effectiveLanguage())
                  : formatNoteTimestamp(this.model.selected.updatedAt, appSettings.effectiveLanguage()))
                  .id('note-meta-timestamp')
                  .fontSize(13).fontColor(this.colors.tertiary).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .onClick((): void => { this.showMetaSummary = !this.showMetaSummary; })
                if (this.model.selected.status !== 'trashed') {
                  Row({ space: 4 }) {
                    Text(this.statusLabel(this.model.selected.status))
                      .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                    SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(10).fontColor([this.colors.tertiary])
                  }.id('note-status-pill')
                    .padding({ left: 10, right: 9, top: 4, bottom: 4 })
                    .borderRadius(999).backgroundColor(this.colors.panel)
                    .alignItems(VerticalAlign.Center)
                    .accessibilityText($r('app.string.note_status_change'))
                    .clickEffect(xopcClickEffect())
                    .bindMenu(this.statusMenu(this.model.selected.status), { placement: Placement.BottomRight })
                } else {
                  Text(this.statusLabel(this.model.selected.status))
                    .id('note-status-pill-trashed')
                    .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                    .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                    .borderRadius(999).backgroundColor(this.colors.panel)
                }
              }.width('100%').alignItems(VerticalAlign.Center)
              this.noteTagsRow(this.model.selected)
            }.width('100%').alignItems(HorizontalAlign.Start)

            // Live recording bar (when recording a clip on this note)
            XopcNoteLiveRecordingBar({
              noteId: this.model.selected.id,
              showTimestampAction: true,
              onInsertTimestamp: (refText: string): void => { this.handleInsertRecordingTimestamp(refText); },
            })

            // Multi-clip audio pills + transcript trigger + calm post-recording AI suggestions
            XopcNoteRecordingsStrip({
              recordingsModel: this.recordings,
              noteId: this.model.selected.id,
              onOpenTranscript: (): void => { this.openSheet('transcript'); },
              onStartRecording: (): void => { void this.startNoteRecording(); },
              onAskAiWithPrompt: (prompt: string): void => { void this.continueInChat(prompt); },
            })

            // Unified note content surface
            this.noteBodyReadingSurface(this.model.selected)

            // Unreferenced extra attachments (kept cleanly inline at bottom of scroll flow)
            ForEach(this.visibleAttachments(this.model.selected), (attachment: XopcNoteAttachment) => {
              this.noteAttachment(this.model.selected as XopcNote, attachment)
            }, (attachment: XopcNoteAttachment): string => attachment.id)

            // Generous trailing blank canvas tap-to-edit area (yields cleanly to List scrolling)
            if (this.model.selected.status !== 'trashed') {
              Column()
                .id('note-reading-trailing-tap')
                .width('100%')
                .constraintSize({ minHeight: 260 })
                .backgroundColor(Color.Transparent)
                .onClick((): void => { this.enterEditingAtEnd(); })
            }
          }.width('100%')
            .padding({ left: 20, right: 20, top: this.model.error && this.model.selected ? 8 : XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 36 })
            .alignItems(HorizontalAlign.Start)
        }
      }.id('note-detail-content').layoutWeight(1).width('100%').scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring)
        .onAreaChange((_previous: Area, current: Area): void => {
          if (this.restoreDetailOffset <= 0 || Number(current.height) <= 0) return;
          const offset = this.restoreDetailOffset;
          this.restoreDetailOffset = 0;
          this.detailScroller.scrollTo({ xOffset: 0, yOffset: offset });
        })
    }
  }

  @Builder
  moreSheet() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.more'), onClose: (): void => { this.sheetOpen = false; } })
      Scroll() {
        Column({ space: 8 }) {
          XopcHubRow({ heading: $r('app.string.note_reading_tools'), symbol: $r('sys.symbol.magnifyingglass'), compact: true,
            onOpen: (): void => { this.openSheet('reading'); } })
          XopcHubRow({ heading: $r('app.string.note_ai_edit'), symbol: $r('sys.symbol.star'), compact: true,
            onOpen: (): void => { this.openSheet('ai'); } })
          XopcHubRow({ heading: $r('app.string.note_version_history'), symbol: $r('sys.symbol.clock'), compact: true,
            onOpen: (): void => { this.openHistory(); } })
          XopcHubRow({ heading: $r('app.string.note_continue_chat'), symbol: $r('sys.symbol.message'), compact: true,
            onOpen: (): void => { this.sheetOpen = false; void this.continueInChat(); } })
          XopcHubRow({ heading: this.model.selected?.pinned ? $r('app.string.unpin') : $r('app.string.pin'),
            symbol: $r('sys.symbol.pin'), compact: true, onOpen: (): void => {
              this.sheetOpen = false; void this.model.togglePin();
            } })
          XopcHubRow({ heading: $r('app.string.note_manage_tags'), symbol: $r('sys.symbol.flag'), compact: true,
            onOpen: (): void => { this.openTagsSheet(this.model.selected?.tags ?? []); } })
          XopcHubRow({ heading: $r('app.string.chat_share'), symbol: $r('sys.symbol.share'), compact: true,
            onOpen: (): void => {
              const note = this.model.selected; this.sheetOpen = false; if (note) void this.share(note);
            } })
          XopcHubRow({
            heading: this.model.selected?.status === 'archived' ? $r('app.string.unarchive') : $r('app.string.archive'),
            symbol: $r('sys.symbol.archivebox'),
            compact: true,
            onOpen: (): void => {
              this.sheetOpen = false;
              if (this.model.selected?.status === 'archived') void this.model.setStatus('inbox');
              else void this.model.archive();
            }
          })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([this.colors.danger])
              Text($r('app.string.delete')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.danger)
            }.width('100%').padding({ left: 14, right: 14 })
          }.width('100%').height(48).padding(0).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
            .backgroundColor(this.colors.dangerSoft).clickEffect(xopcClickEffect())
            .onClick((): void => { this.sheetOpen = false; void this.confirmDelete(); })
        }.width('100%').padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Builder
  historySheet() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.note_version_history'), onClose: (): void => { this.sheetOpen = false; } })
      Column({ space: 12 }) {
        if (this.model.loading) {
          XopcListSkeleton()
        } else if (this.model.snapshot) {
          Scroll() { Column({ space: 12 }) {
            XopcMarkdownView({ content: this.model.snapshot?.markdown ?? '' })
            Button($r('app.string.note_restore_version'), { type: ButtonType.Normal }).width('100%').height(46)
              .fontSize(15).fontWeight(FontWeight.Medium).borderRadius(23)
              .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).clickEffect(xopcClickEffect())
              .onClick((): void => { this.model.restoreSnapshotToDraft(); this.sheetOpen = false; })
          }.width('100%').alignItems(HorizontalAlign.Start) }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
        } else if (!this.model.history.length) {
          XopcEmptyHint({ message: $r('app.string.note_history_empty') })
        } else {
          List({ space: 8 }) {
            ForEach(this.model.history, (entry: XopcNoteHistoryEntry) => {
              ListItem() { XopcHubRow({ heading: new Date(entry.timestamp).toLocaleString(), summary: entry.snippet ?? entry.trigger,
                symbol: $r('sys.symbol.clock'), onOpen: (): void => { void this.model.loadSnapshot(entry.timestamp); } }) }
            }, (entry: XopcNoteHistoryEntry): string => entry.timestamp.toString())
          }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
        }
      }.width('100%').layoutWeight(1).padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Builder
  aiSheet() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.note_ai_edit'), onClose: (): void => { this.sheetOpen = false; } })
      Column({ space: 12 }) {
        if (this.model.selectedText.trim().length > 0) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.star')).fontSize(12).fontColor([this.colors.accent])
            Text($r('app.string.note_ai_selection_badge'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
          }.id('note-ai-selection-badge')
            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .borderRadius(999).backgroundColor(this.colors.accentSoft)
        }
        if (this.model.aiPreview) {
          Text(this.model.aiPreview?.patch.summary ?? '').fontSize(14).lineHeight(20).fontColor(this.colors.secondary).width('100%')
          Scroll() {
            Column({ space: 12 }) {
              Text($r('app.string.note_ai_before')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).width('100%')
              Column() { XopcMarkdownView({ content: this.model.aiOriginalMarkdown() }) }
                .width('100%').padding(14).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
              Text($r('app.string.note_ai_after')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent).width('100%')
              Column() { XopcMarkdownView({ content: this.model.aiPreviewMarkdown() }) }
                .width('100%').padding(14).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accentSoft)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
          Column({ space: 8 }) {
            Button($r('app.string.note_ai_apply_replace'), { type: ButtonType.Normal })
              .id('note-ai-apply-replace').width('100%').height(44).fontSize(15).fontWeight(FontWeight.Medium)
              .borderRadius(22).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .enabled(!this.model.saving).clickEffect(xopcClickEffect())
              .onClick((): void => { void this.applyAi('replace'); })
            Row({ space: 8 }) {
              Button($r('app.string.note_ai_apply_append'), { type: ButtonType.Normal })
                .id('note-ai-apply-append').layoutWeight(1).height(40).fontSize(13).fontWeight(FontWeight.Medium)
                .borderRadius(20).backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
                .enabled(!this.model.saving).clickEffect(xopcClickEffect())
                .onClick((): void => { void this.applyAi('append'); })
              Button($r('app.string.note_ai_apply_new_note'), { type: ButtonType.Normal })
                .id('note-ai-apply-new-note').layoutWeight(1).height(40).fontSize(13).fontWeight(FontWeight.Medium)
                .borderRadius(20).backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
                .enabled(!this.model.saving).clickEffect(xopcClickEffect())
                .onClick((): void => { void this.applyAi('new_note'); })
              Button($r('app.string.cancel'), { type: ButtonType.Normal })
                .id('note-ai-discard').height(40).padding({ left: 14, right: 14 }).fontSize(13)
                .borderRadius(20).backgroundColor(this.colors.input).fontColor(this.colors.secondary)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.model.discardAiPreview(); })
            }.width('100%')
          }.width('100%')
        } else {
          Scroll() {
            Row({ space: 8 }) {
              Button($r('app.string.note_ai_summary'), { type: ButtonType.Normal }).height(36).padding({ left: 14, right: 14 })
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => {
                  this.aiInstruction = appSettings.effectiveLanguage().startsWith('zh')
                    ? '总结并提炼核心观点'
                    : 'Summarize and extract key takeaways';
                })
              Button($r('app.string.note_ai_polish'), { type: ButtonType.Normal }).height(36).padding({ left: 14, right: 14 })
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => {
                  this.aiInstruction = appSettings.effectiveLanguage().startsWith('zh')
                    ? '润色并优化结构'
                    : 'Polish wording and improve structure';
                })
              Button($r('app.string.note_ai_todos'), { type: ButtonType.Normal }).height(36).padding({ left: 14, right: 14 })
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                .borderRadius(18).clickEffect(xopcClickEffect()).onClick((): void => {
                  this.aiInstruction = appSettings.effectiveLanguage().startsWith('zh')
                    ? '提取待办事项'
                    : 'Extract actionable to-do items';
                })
            }
          }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
          TextArea({ text: this.aiInstruction, placeholder: $r('app.string.note_ai_instruction') }).height(150)
            .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(14)).fontColor(this.colors.foreground)
            .onChange((value: string): void => { this.aiInstruction = value; })
          Button($r('app.string.note_generate_preview'), { type: ButtonType.Normal }).width('100%').height(46)
            .fontSize(15).fontWeight(FontWeight.Medium).borderRadius(23)
            .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).clickEffect(xopcClickEffect())
            .enabled(!this.model.loading && Boolean(this.aiInstruction.trim()))
            .onClick((): void => { void this.model.previewAi(this.aiInstruction); })
        }
      }.width('100%').layoutWeight(1).padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Builder
  shareSheet() { if (this.shareResult) { XopcShareResultView({ share: this.shareResult, onClose: (): void => { this.sheetOpen = false; } }) } }

  @Builder
  tagsSheet() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.note_manage_tags'), onClose: (): void => { this.sheetOpen = false; } })
      Column({ space: 14 }) {
        Row({ space: 8 }) {
          TextInput({ text: this.tagInput, placeholder: $r('app.string.note_tags_input_placeholder') })
            .id('note-tags-input')
            .layoutWeight(1).height(44)
            .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(14)).fontColor(this.colors.foreground)
            .placeholderColor(this.colors.tertiary)
            .enterKeyType(EnterKeyType.Done)
            .onChange((value: string): void => { this.tagInput = value; })
            .onSubmit((): void => { this.addDraftTagsFromInput(); })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.plus')).fontSize(18)
              .fontColor([this.tagInput.trim() ? this.colors.onAccent : this.colors.tertiary])
          }.id('note-tags-add-btn').width(44).height(44).padding(0)
            .backgroundColor(this.tagInput.trim() ? this.colors.accent : this.colors.panel)
            .enabled(Boolean(this.tagInput.trim()))
            .accessibilityText($r('app.string.note_tags_add'))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.addDraftTagsFromInput(); })
        }.width('100%').alignItems(VerticalAlign.Center)

        Scroll() {
          Column({ space: 14 }) {
            if (this.draftTags.length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.draftTags, (tag: string) => {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      Text('#' + tag).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                      SymbolGlyph($r('sys.symbol.xmark')).fontSize(11).fontColor([this.colors.accent])
                    }.alignItems(VerticalAlign.Center)
                  }.height(32).padding({ left: 11, right: 9 }).borderRadius(16)
                    .backgroundColor(this.colors.accentSoft).margin({ right: 8, bottom: 8 })
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { this.removeDraftTag(tag); })
                }, (tag: string): string => 'draft-' + tag)
              }.width('100%')
            }

            if (this.model.suggestedTags(this.draftTags).length > 0) {
              Column({ space: 8 }) {
                Text($r('app.string.note_tags_suggested'))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).width('100%')
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(this.model.suggestedTags(this.draftTags), (tag: string) => {
                    Button('+' + ' #' + tag, { type: ButtonType.Normal })
                      .height(30).padding({ left: 10, right: 10 }).fontSize(12).fontColor(this.colors.secondary)
                      .borderRadius(15).backgroundColor(this.colors.panel).margin({ right: 8, bottom: 8 })
                      .clickEffect(xopcClickEffect())
                      .onClick((): void => { this.addSuggestedTag(tag); })
                  }, (tag: string): string => 'suggest-' + tag)
                }.width('100%')
              }.width('100%').alignItems(HorizontalAlign.Start)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.layoutWeight(1).width('100%').scrollBar(BarState.Off)

        Button($r('app.string.save'), { type: ButtonType.Normal })
          .id('note-tags-save').width('100%').height(46)
          .fontSize(15).fontWeight(FontWeight.Medium).borderRadius(23)
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.model.saving).clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.addDraftTagsFromInput();
            void this.model.updateTags(this.draftTags).then((): void => {
              if (!this.model.error) this.sheetOpen = false;
            });
          })
      }.width('100%').layoutWeight(1).padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Builder
  insertGridCard(label: Resource, symbol: Resource, onPress: () => void, accent: boolean = false) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 6 }) {
        SymbolGlyph(symbol).fontSize(22).fontColor([accent ? this.colors.accent : this.colors.foreground])
        Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }.width('100%').height(76).padding({ left: 6, right: 6 })
      .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
      .clickEffect(xopcClickEffect()).onClick(onPress)
  }

  @Builder
  attachmentSheet() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.note_insert_title'), onClose: (): void => { this.sheetOpen = false; } })
      Scroll() {
        Column({ space: 16 }) {
          Column({ space: 8 }) {
            Text($r('app.string.note_insert_section_media'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).width('100%')
            Row({ space: 8 }) {
              Column() {
                this.insertGridCard($r('app.string.note_insert_photo_short'), $r('sys.symbol.picture'),
                  (): void => { this.attach('photo'); }, true)
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_camera_short'), $r('sys.symbol.camera'),
                  (): void => { this.attach('camera'); })
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_record_short'), $r('sys.symbol.mic'),
                  (): void => { void this.startNoteRecording(); })
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_file_short'), $r('sys.symbol.folder'),
                  (): void => { this.attach('file'); })
              }.layoutWeight(1)
            }.width('100%')
          }.width('100%').alignItems(HorizontalAlign.Start)

          Column({ space: 8 }) {
            Text($r('app.string.note_insert_section_blocks'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).width('100%')
            Row({ space: 8 }) {
              Column() {
                this.insertGridCard($r('app.string.note_insert_table'), $r('sys.symbol.square_grid_2x2'),
                  (): void => { this.dispatchEditorInsert('table'); })
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_callout'), $r('sys.symbol.lightbulb'),
                  (): void => { this.dispatchEditorInsert('callout'); })
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_code'), $r('sys.symbol.doc_plaintext'),
                  (): void => { this.dispatchEditorInsert('code'); })
              }.layoutWeight(1)
            }.width('100%')
            Row({ space: 8 }) {
              Column() {
                this.insertGridCard($r('app.string.note_insert_link'), $r('sys.symbol.link'),
                  (): void => { this.dispatchEditorInsert('link'); })
              }.layoutWeight(1)
              Column() {
                this.insertGridCard($r('app.string.note_insert_divider'), $r('sys.symbol.minus'),
                  (): void => { this.dispatchEditorInsert('divider'); })
              }.layoutWeight(1)
              Column().layoutWeight(1)
            }.width('100%')
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').padding({ left: 20, right: 20, top: 4, bottom: 24 }).alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Computed get readingEntries(): XopcNoteReadingEntry[] {
    const blocks = markdownReadingBlocks(markdownBlocks(this.model.selected?.markdown ?? ''));
    const query = this.readingQuery.trim().toLowerCase();
    const results: XopcNoteReadingEntry[] = [];
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      if (!query) {
        if (block.kind === 'heading') results.push({ index, text: block.text, level: block.level });
        continue;
      }
      const text = block.kind === 'table'
        ? (block.rows ?? []).map((row: XopcMarkdownTableRow): string => row.cells.map((cell: XopcMarkdownCell): string => cell.text).join(' ')).join(' ')
        : block.text;
      const match = text.toLowerCase().indexOf(query);
      if (match < 0) continue;
      const start = Math.max(0, match - 48);
      results.push({ index, text: (start > 0 ? '…' : '') + text.slice(start, match + query.length + 72), level: 0 });
    }
    return results;
  }

  private jumpToReadingResult(): void {
    const index = this.pendingReadingJump;
    this.pendingReadingJump = -1;
    const note = this.model.selected;
    if (index < 0 || !note) return;
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const viewport = components.getRectangleById('note-detail-content');
    const target = components.getRectangleById('note-block-' + note.id + '-' + index.toString());
    if (!viewport.size.height || !target.size.height) return;
    const offset = this.detailScroller.currentOffset().yOffset + context.px2vp(target.windowOffset.y - viewport.windowOffset.y);
    this.readingTarget = index;
    this.detailScroller.scrollTo({ xOffset: 0, yOffset: Math.max(0, offset) });
  }

  @Builder
  readingSheet() {
    Column() {
      XopcSheetHeader({
        heading: this.readingQuery.trim() ? $r('app.string.note_find_results') : $r('app.string.note_outline'),
        onClose: (): void => { this.sheetOpen = false; },
      })
      Column({ space: 12 }) {
        TextInput({ text: this.readingQuery, placeholder: $r('app.string.note_search_body') })
          .id('note-find-query').width('100%').height(46).backgroundColor(this.colors.panel)
          .borderRadius(23).fontColor(this.colors.foreground)
          .onChange((value: string): void => { this.readingQuery = value; })
        if (!this.readingEntries.length) {
          XopcEmptyHint({ message: this.readingQuery.trim() ? $r('app.string.note_no_matches') : $r('app.string.note_no_headings') })
        } else {
          List({ space: 6 }) {
            ForEach(this.readingEntries, (entry: XopcNoteReadingEntry) => {
              ListItem() {
                Button({ type: ButtonType.Normal }) {
                  Text(entry.text).fontSize(15).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%').textAlign(TextAlign.Start).fontColor(this.colors.foreground)
                }.width('100%').constraintSize({ minHeight: 46 })
                  .padding({ left: 14 + Math.max(0, entry.level - 1) * 10, right: 14, top: 8, bottom: 8 })
                  .borderRadius(this.colors.corner(12)).backgroundColor(this.colors.panel).clickEffect(xopcClickEffect())
                  .onClick((): void => {
                    this.pendingReadingJump = entry.index;
                    this.sheetOpen = false;
                  })
              }
            }, (entry: XopcNoteReadingEntry): string => entry.index.toString())
          }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
        }
      }.width('100%').layoutWeight(1).padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }

  @Builder
  activeSheetContent() {
    Column() {
      if (this.model.error) {
        Text(userErrorMessage(this.model.error, 'save')).fontSize(13).fontColor(this.colors.danger)
          .width('100%').padding({ left: 20, right: 20, bottom: 8 })
      }
      if (this.activeSheet === 'reading') { this.readingSheet() }
      else if (this.activeSheet === 'transcript') {
        XopcNoteTranscriptSheet({
          recordingsModel: this.recordings,
          onClose: (): void => { this.sheetOpen = false; },
          onAskAi: (prompt: string): void => { void this.continueInChat(prompt); },
        })
      }
      else if (this.activeSheet === 'history') { this.historySheet() }
      else if (this.activeSheet === 'ai') { this.aiSheet() }
      else if (this.activeSheet === 'share') { this.shareSheet() }
      else if (this.activeSheet === 'tags') { this.tagsSheet() }
      else if (this.activeSheet === 'attachment') { this.attachmentSheet() }
      else { this.moreSheet() }
    }.id('note-sheet-' + this.activeSheet).width('100%').height('100%')
      .backgroundColor(this.colors.surface)
  }

  @Builder
  page() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.model.error && this.model.selected) {
          Column() {
            XopcInlineBanner({ message: userErrorMessage(this.model.error, 'collection') })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 8 })
        }
        if (this.model.openingId) {
          Column() { XopcBrandLoading() }.width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
        } else if (this.model.error && !this.model.selected && !this.model.editing) {
          Column() {
            XopcErrorState({
              error: this.model.error,
              context: 'collection',
              onAction: (): void => { if (this.initialId) void this.model.open(this.initialId); },
            })
          }.width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
        } else if (this.model.editing && this.model.draft) {
          this.editor()
        } else if (this.model.selected) {
          this.detail()
        } else {
          Column() { XopcListSkeleton() }.width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
        }
      }.width('100%').height('100%')
      this.header()
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .bindSheet($$this.sheetOpen, this.activeSheetContent, xopcSheetOptions('medium', {
        height: this.sheetHeight(),
        backgroundColor: this.colors.surface,
        onDisappear: (): void => {
          if (this.activeSheet === 'reading') this.jumpToReadingResult();
        },
      }))
  }

  build() {
    if (this.embedded) {
      this.page()
    } else {
      NavDestination() { this.page() }.hideTitleBar(true).backgroundColor(this.colors.surface).onBackPressed((): boolean => { this.back(); return true; })
    }
  }
}
