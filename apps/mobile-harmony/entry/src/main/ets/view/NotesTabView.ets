import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { XOPC_PAGE_PADDING_X } from '../common/designTokens';
import { xopcConfirmDialog } from '../common/dialogActions';
import {
  XOPC_MOTION_STANDARD_MS,
  xopcClickEffect,
  xopcStandardCurve,
  xopcWithMotion,
} from '../common/motionTokens';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import { generatedMusicPlayback, XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicMiniPlayer } from './MusicPlaybackView';
import { common } from '@kit.AbilityKit';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMobileRoute } from '../model/home';
import { XopcNoteIndexEntry, XopcNoteProjectReference, XopcNoteStatus } from '../model/note';
import { XopcNoteViewModel } from '../viewmodel/noteViewModel';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcActiveSearchChip,
  XopcBatchActionBar,
  XopcBottomActionSearchBar,
  xopcBottomDockInset,
  XopcDockCreateButton,
  XopcEmptyHint,
  XopcErrorState,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcPageHeader,
  XopcPageTitleOption,
  XopcPaginationFooter,
} from './MobileComponents';
import { XopcNotesView } from './NotesView';
import { userErrorMessage } from '../common/userError';
import { noteRecordingCapture, XopcNoteRecordingCapture } from '../service/noteRecordingCapture';
import { xopcFormatCaptureTime } from '../common/noteRecordingAudio';
import { formatNoteTimestamp } from '../common/notePresentation';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';

@ComponentV2
export struct XopcNotesTabView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local music: XopcGeneratedMusicPlayback = generatedMusicPlayback;
  @Local capture: XopcNoteRecordingCapture = noteRecordingCapture;
  @Param activePage: boolean = false;
  @Param rootTab: boolean = false;
  @Param bottomChromeInset: number = 0;
  @Param dockSearchQuery: string | undefined = undefined;
  @Param scrollTopRevision: number = 0;
  @Param searchDismissToken: number = 0;
  @Param recordingAvailable: boolean = false;
  @Param initialStatus: XopcNoteStatus | '' = '';
  @Local searchText: string = '';
  @Local searchOpen: boolean = false;
  @Local selectedTag: string = '';
  @Event onExit: () => void = (): void => {};
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onSearchOpenChange: (open: boolean) => void = (_open: boolean): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onStartVoice: () => void = (): void => {};
  @Local model: XopcNoteViewModel = new XopcNoteViewModel();
  @Local contentWidth: number = 0;
  @Local selectedId: string = '';
  private initialized: boolean = false;
  private lastActiveRefreshAtMs: number = 0;
  private searchTimer: number = -1;

  @Monitor('dockSearchQuery')
  onDockSearchChanged(): void {
    if (this.dockSearchQuery !== undefined) this.scheduleSearch(this.dockSearchQuery);
  }

  private scheduleSearch(text: string): void {
    clearTimeout(this.searchTimer);
    const query = text.trim();
    if (query === this.model.search) return;
    this.searchTimer = setTimeout((): void => { this.applySearch(query); }, query ? 250 : 0);
  }

  private applySearch(query: string): void {
    clearTimeout(this.searchTimer);
    if (this.model.search === query) return;
    this.model.search = query;
    void this.model.list(false, true);
  }
  private listScroller: Scroller = new Scroller();
  private readonly statusOptions: XopcPageTitleOption[] = [
    { key: '', label: $r('app.string.note_all'), id: 'notes-status-all' },
    { key: 'inbox', label: $r('app.string.inbox'), id: 'notes-status-inbox' },
    { key: 'processed', label: $r('app.string.note_processed'), id: 'notes-status-processed' },
    { key: 'archived', label: $r('app.string.archive'), id: 'notes-status-archived' },
  ];

  private statusIndex(): number {
    return Math.max(0, this.statusOptions.findIndex((option: XopcPageTitleOption): boolean => option.key === this.model.status));
  }

  private currentStatusLabel(): ResourceStr {
    return this.statusOptions[this.statusIndex()]?.label ?? $r('app.string.note_all');
  }

  private selectStatus(key: string): void {
    if (key === this.model.status || !this.statusOptions.some((option: XopcPageTitleOption): boolean => option.key === key)) return;
    this.model.status = key as XopcNoteStatus | '';
    this.selectedTag = '';
    this.listScroller.scrollEdge(Edge.Top);
    void this.model.list(false, true);
  }

  @Computed get availableTags(): string[] {
    const counts = new Map<string, number>();
    for (let i = 0; i < this.model.items.length; i++) {
      const tags = this.model.items[i].tags ?? [];
      for (let t = 0; t < tags.length; t++) {
        const cleaned = tags[t].trim();
        if (!cleaned) continue;
        counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
      }
    }
    return Array.from(counts.keys()).sort((a: string, b: string): number => {
      const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  }

  @Monitor('model.items')
  onItemsChanged(): void {
    if (this.selectedTag && !this.availableTags.includes(this.selectedTag)) {
      this.selectedTag = '';
    }
  }

  @Computed get displayedItems(): XopcNoteIndexEntry[] {
    const tag = this.selectedTag;
    if (!tag) return this.model.items;
    return this.model.items.filter((item: XopcNoteIndexEntry): boolean =>
      Boolean(item.tags && item.tags.some((entryTag: string): boolean => entryTag.trim() === tag)));
  }

  private toggleTagFilter(tag: string): void {
    this.selectedTag = this.selectedTag === tag ? '' : tag;
    this.listScroller.scrollEdge(Edge.Top);
  }

  aboutToAppear(): void {
    this.onBackHandler((): boolean => this.back());
    this.updateActivity();
  }
  aboutToDisappear(): void {
    clearTimeout(this.searchTimer);
    if (this.searchOpen) this.onSearchOpenChange(false);
    this.onBackHandler();
    this.model.dispose();
    this.initialized = false;
  }

  private back(): boolean {
    if (this.model.saving) return true;
    if (this.model.selecting) { this.model.clearSelection(); return true; }
    if (this.searchOpen) { this.closeSearchAndClear(); return true; }
    if (this.selectedTag) { this.selectedTag = ''; return true; }
    if (this.searchText.trim().length > 0) { this.clearSearchFilter(); return true; }
    return false;
  }

  private stackBottomInset(): number {
    return this.model.selecting || (this.activePage && !!this.music.track) ? 0 : this.bottomChromeInset;
  }

  private bottomActionBarInset(): number {
    return xopcBottomDockInset(this.rootTab, this.searchOpen, this.stackBottomInset());
  }

  private allSelectedPinned(): boolean {
    if (!this.model.selectedIds.length) return false;
    let remoteCount = 0;
    for (const id of this.model.selectedIds) {
      if (id.startsWith('local:')) continue;
      const item = this.model.items.find((entry: XopcNoteIndexEntry): boolean => entry.id === id);
      if (!item || !item.pinned) return false;
      remoteCount++;
    }
    return remoteCount > 0;
  }

  private setSearchOpen(open: boolean): void {
    if (this.searchOpen === open) return;
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.searchOpen = open;
      this.onSearchOpenChange(open);
    }, undefined, this.layout.reduceMotion);
  }

  private collapseSearchKeepingFilter(): void {
    this.getUIContext().getFocusController().clearFocus();
    if (!this.searchText.trim()) {
      this.searchText = '';
      this.applySearch('');
    }
    this.setSearchOpen(false);
  }

  private closeSearchAndClear(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.searchText = '';
    this.applySearch('');
    this.setSearchOpen(false);
  }

  private clearSearchFilter(): void {
    this.searchText = '';
    this.applySearch('');
  }

  private openNote(id: string): void {
    if (this.searchOpen) this.collapseSearchKeepingFilter();
    if (this.contentWidth >= 840) this.selectedId = id;
    else this.onNavigate({ page: 'notes', itemId: id });
  }

  @Monitor('searchDismissToken')
  onSearchDismissTokenChange(): void {
    if (this.searchDismissToken > 0 && this.searchOpen) {
      this.getUIContext().getFocusController().clearFocus();
      this.searchOpen = false;
      this.onSearchOpenChange(false);
    }
  }

  @Monitor('activePage')
  updateActivity(): void {
    if (!this.activePage) {
      if (this.searchOpen) {
        this.getUIContext().getFocusController().clearFocus();
        this.searchOpen = false;
        this.onSearchOpenChange(false);
      }
      return;
    }
    if (!this.initialized) {
      this.initialized = true;
      this.lastActiveRefreshAtMs = Date.now();
      const context = this.getUIContext().getHostContext() as common.Context;
      void this.model.start(context, '', this.initialStatus);
    } else {
      const now = Date.now();
      if (!this.model.items.length || this.model.error || now - this.lastActiveRefreshAtMs >= 15000) {
        this.lastActiveRefreshAtMs = now;
        void this.model.list(false, false, true);
      }
    }
  }

  @Monitor('capture.completionRevision')
  refreshSavedRecording(): void {
    if (this.activePage && this.initialized && this.capture.completionRevision > 0) void this.model.list(false, true);
  }

  @Monitor('scrollTopRevision')
  onScrollTop(): void {
    if (this.scrollTopRevision > 0) this.listScroller.scrollEdge(Edge.Top);
  }

  private recordingLabel(): Resource {
    if (!this.recordingAvailable) return $r('app.string.notes_action_record');
    if (this.capture.phase === 'recording') return $r('app.string.note_recording_live');
    if (this.capture.phase === 'paused') return $r('app.string.note_recording_paused');
    if (this.capture.phase === 'finishing') return $r('app.string.note_recording_saving');
    return $r('app.string.notes_action_record');
  }

  @Builder
  captureActions() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.capture.phase === 'recording' || this.capture.phase === 'paused') {
            Row() {}.width(7).height(7).borderRadius(4)
              .backgroundColor(this.capture.phase === 'recording' ? this.colors.danger : this.colors.secondary)
          } else {
            SymbolGlyph($r('sys.symbol.mic')).fontSize(17).fontColor([this.colors.secondary])
          }
          Text(this.recordingLabel()).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.capture.phase === 'recording' || this.capture.phase === 'paused') {
            Text(xopcFormatCaptureTime(this.capture.elapsedMs)).fontSize(12).fontFamily('monospace').fontColor(this.colors.secondary)
          }
        }.justifyContent(FlexAlign.Center)
      }.id('notes-create-voice').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
        .borderRadius(20).backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.onStartVoice();
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      if (!this.model.selecting) {
        XopcDockCreateButton({
          label: $r('app.string.new_note'),
          accessibleLabel: $r('app.string.new_note'),
          icon: $r('sys.symbol.square_and_pencil'),
          onCreate: (): void => {
            this.onNavigate({ page: 'note-create', itemId: '' });
          },
        }).id('notes-create-text')
      }
    }.id('notes-capture-actions').height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  private async confirmBatchDelete(): Promise<void> {
    try {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.delete'),
        message: $r('app.string.notes_delete_selection_confirm'),
        confirmLabel: $r('app.string.delete'),
        destructive: true,
      });
      if (confirmed) await this.model.batch('delete');
    } catch (error) { this.model.error = (error as Error).message; }
  }

  private async confirmQuickDelete(item: XopcNoteIndexEntry): Promise<void> {
    try {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.delete'),
        message: $r('app.string.note_delete_confirm'),
        confirmLabel: $r('app.string.delete'),
        destructive: true,
      });
      if (confirmed) await this.model.quickAction(item.id, 'delete');
    } catch (error) { this.model.error = (error as Error).message; }
  }

  @Builder
  private swipeStartActions(item: XopcNoteIndexEntry) {
    Row() {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 3 }) {
          SymbolGlyph($r('sys.symbol.pin')).fontSize(18).fontColor([this.colors.onAccent])
          Text(item.pinned ? $r('app.string.unpin') : $r('app.string.pin'))
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.onAccent)
        }.justifyContent(FlexAlign.Center)
      }.width(72).height('100%').padding(0)
        .backgroundColor(this.colors.accent)
        .borderRadius(this.colors.corner(16))
        .enabled(!this.model.saving)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.model.quickAction(item.id, item.pinned ? 'unpin' : 'pin'); })
    }.height('100%').padding({ right: 8 })
  }

  @Builder
  private swipeEndActions(item: XopcNoteIndexEntry) {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 3 }) {
          SymbolGlyph($r('sys.symbol.archivebox')).fontSize(18).fontColor([this.colors.foreground])
          Text(item.status === 'archived' ? $r('app.string.unarchive') : $r('app.string.archive'))
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
        }.justifyContent(FlexAlign.Center)
      }.width(68).height('100%').padding(0)
        .backgroundColor(this.colors.grouped)
        .borderRadius(this.colors.corner(16))
        .enabled(!this.model.saving)
        .clickEffect(xopcClickEffect())
        .onClick((): void => {
          void this.model.quickAction(item.id, item.status === 'archived' ? 'unarchive' : 'archive');
        })
      Button({ type: ButtonType.Normal }) {
        Column({ space: 3 }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([this.colors.danger])
          Text($r('app.string.delete'))
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.danger)
        }.justifyContent(FlexAlign.Center)
      }.width(68).height('100%').padding(0)
        .backgroundColor(this.colors.dangerSoft)
        .borderRadius(this.colors.corner(16))
        .enabled(!this.model.saving)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.confirmQuickDelete(item); })
    }.height('100%').padding({ left: 8 })
  }

  @Builder
  private tagFilterBar() {
    Scroll() {
      Row({ space: 6 }) {
        Button($r('app.string.note_tag_filter_all'), { type: ButtonType.Normal })
          .id('notes-tag-filter-all')
          .height(30).padding({ left: 12, right: 12 }).borderRadius(15)
          .fontSize(12).fontWeight(!this.selectedTag ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(!this.selectedTag ? this.colors.onAccent : this.colors.secondary)
          .backgroundColor(!this.selectedTag ? this.colors.accent : this.colors.panel)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.selectedTag = ''; })
        ForEach(this.availableTags, (tag: string) => {
          Button('#' + tag, { type: ButtonType.Normal })
            .id('notes-tag-filter-' + tag)
            .height(30).padding({ left: 12, right: 12 }).borderRadius(15)
            .fontSize(12).fontWeight(this.selectedTag === tag ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.selectedTag === tag ? this.colors.onAccent : this.colors.secondary)
            .backgroundColor(this.selectedTag === tag ? this.colors.accent : this.colors.panel)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.toggleTagFilter(tag); })
        }, (tag: string): string => 'filter-' + tag)
      }
    }.id('notes-tag-filter-bar').width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      .padding({ bottom: 4 })
  }

  @Builder
  private notesListBody() {
    Refresh({ refreshing: this.model.loading && this.model.items.length > 0 }) {
      List({ space: 8, scroller: this.listScroller }) {
        if (this.availableTags.length > 0 && !this.model.selecting) {
          ListItem() { this.tagFilterBar() }
        }
        if (this.model.loading && !this.model.items.length) {
          ListItem() { XopcListSkeleton() }
        } else if (this.model.error && !this.model.items.length) {
          ListItem() {
            XopcErrorState({ error: this.model.error, context: 'collection',
              onAction: (): void => { void this.model.list(); } })
          }
        } else if (!this.displayedItems.length) {
          ListItem() {
            Column({ space: 10 }) {
              XopcEmptyHint({ message: (this.model.search || this.selectedTag) ? $r('app.string.notes_no_results') : $r('app.string.no_notes'),
                centered: true })
              if (this.selectedTag) {
                Button($r('app.string.clear_filters'), { type: ButtonType.Normal })
                  .id('notes-tag-filter-clear')
                  .height(34).padding({ left: 14, right: 14 }).borderRadius(17)
                  .fontSize(13).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => { this.selectedTag = ''; })
              }
            }.width('100%').alignItems(HorizontalAlign.Center)
          }
        }
        ForEach(this.displayedItems, (item: XopcNoteIndexEntry) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 10 }) {
                Column({ space: 6 }) {
                  Row({ space: 6 }) {
                    if (item.pinned) {
                      SymbolGlyph($r('sys.symbol.pin')).fontSize(13).fontColor([this.colors.accent])
                    }
                    Text(item.title || $r('app.string.untitled')).fontSize(16).fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.foreground).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }.width('100%').alignItems(VerticalAlign.Center)
                  if (item.snippet) {
                    Text(item.snippet).fontSize(14).lineHeight(20).fontColor(this.colors.secondary)
                      .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                  }
                  Row({ space: 6 }) {
                    Text(item.projects?.length
                      ? formatNoteTimestamp(item.updatedAt, appSettings.effectiveLanguage()) + ' · ' +
                        item.projects.map((project: XopcNoteProjectReference): string => project.name).join(' · ')
                      : formatNoteTimestamp(item.updatedAt, appSettings.effectiveLanguage()))
                      .fontSize(12).fontColor(this.colors.tertiary).maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '72%' })
                    if (item.kind === 'voice') {
                      Row({ space: 3 }) {
                        SymbolGlyph($r('sys.symbol.mic')).fontSize(11).fontColor([this.colors.accent])
                        Text($r('app.string.note_badge_voice')).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                      }.padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(999).backgroundColor(this.colors.accentSoft)
                    }
                    if (!this.model.status && item.status === 'archived') {
                      Text($r('app.string.archive')).fontSize(11).fontColor(this.colors.secondary)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(999).backgroundColor(this.colors.grouped)
                    }
                  }.width('100%').alignItems(VerticalAlign.Center)
                  if (item.tags?.length) {
                    Row({ space: 6 }) {
                      ForEach(item.tags.slice(0, 3), (tag: string) => {
                        Text('#' + tag).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 }).borderRadius(999)
                          .backgroundColor(this.colors.accentSoft)
                          .constraintSize({ maxWidth: 112 })
                          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      }, (tag: string): string => item.id + ':tag:' + tag)
                      if (item.tags.length > 3) {
                        Text('+' + (item.tags.length - 3).toString())
                          .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(999)
                          .backgroundColor(this.colors.grouped)
                      }
                    }.width('100%').clip(true)
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                if (this.model.selecting) {
                  SymbolGlyph(this.model.selectedIds.includes(item.id) ? $r('sys.symbol.checkmark_circle_fill')
                    : $r('sys.symbol.circle')).fontSize(21)
                    .fontColor([this.model.selectedIds.includes(item.id) ? this.colors.accent : this.colors.tertiary])
                }
              }.width('100%').padding({ left: 16, right: 16, top: 13, bottom: 13 })
            }.id('notes-item-' + item.id).width('100%').constraintSize({ minHeight: 64 }).padding(0)
              .backgroundColor(this.model.selecting && this.model.selectedIds.includes(item.id) ? this.colors.active : this.colors.panel)
              .borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
              .accessibilitySelected(this.model.selecting && this.model.selectedIds.includes(item.id))
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                if (this.model.selecting) this.model.toggleSelection(item.id);
                else this.openNote(item.id);
              }, SEGMENTED_PAGE_TAP_SLOP_VP)
              .gesture(LongPressGesture({ duration: 350, repeat: false }).onAction((): void => {
                if (this.searchOpen) this.collapseSearchKeepingFilter();
                this.model.toggleSelection(item.id);
              }))
          }.swipeAction(this.model.selecting || item.id.startsWith('local:') ? {} : {
            start: { builder: (): void => { this.swipeStartActions(item); } },
            end: { builder: (): void => { this.swipeEndActions(item); } },
            edgeEffect: SwipeEdgeEffect.Spring,
          })
        }, (item: XopcNoteIndexEntry): string =>
          item.id + ':' + item.updatedAt + ':' + (item.pinned ? '1' : '0') + ':' + item.status + ':' + (item.tags?.join(',') ?? ''))
        if (this.model.hasMore && !this.selectedTag) {
          ListItem() {
            XopcPaginationFooter({ loadingPage: this.model.loading || this.model.loadingMore, failedPage: !!this.model.error,
              onLoad: (): void => { void this.model.list(true); } })
          }
        }
      }.width('100%').height('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X }).scrollBar(BarState.Off)
        .contentStartOffset(this.model.error && this.model.items.length > 0 ? 0 : this.headerClearance())
        .contentEndOffset(!this.model.selecting ? 78 + this.bottomActionBarInset() : 12 + this.stackBottomInset())
    }.width('100%').height('100%').pullToRefresh(!this.model.loading)
      .onRefreshing((): void => { void this.model.list(false, true); })
  }

  @Builder
  batchBar() {
    XopcBatchActionBar({ barId: 'notes-batch-bar', barEnabled: !this.model.saving && this.model.selectedIds.length > 0 }) {
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.pin')).fontSize(18).fontColor([this.colors.secondary])
          Text(this.allSelectedPinned() ? $r('app.string.unpin') : $r('app.string.pin')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('notes-batch-pin').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .enabled(!this.model.saving).clickEffect(xopcClickEffect())
        .accessibilityText(this.allSelectedPinned() ? $r('app.string.unpin') : $r('app.string.pin'))
        .onClick((): void => { void this.model.batch(this.allSelectedPinned() ? 'unpin' : 'pin'); })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.archivebox')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.archive')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('notes-batch-archive').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .enabled(!this.model.saving).clickEffect(xopcClickEffect()).accessibilityText($r('app.string.archive'))
        .onClick((): void => { void this.model.batch('archive'); })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([this.colors.danger])
          Text($r('app.string.delete')).fontSize(11).fontColor(this.colors.danger)
        }
      }.id('notes-batch-delete').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .enabled(!this.model.saving).clickEffect(xopcClickEffect()).accessibilityText($r('app.string.delete'))
        .onClick((): void => { void this.confirmBatchDelete(); })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.cancel')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('notes-batch-cancel').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.cancel'))
        .onClick((): void => { this.model.clearSelection(); })
    }
  }

  private hasActiveSearchChip(): boolean {
    return !this.searchOpen && !this.model.selecting && this.searchText.trim().length > 0;
  }

  private headerClearance(): number {
    return XOPC_PAGE_HEADER_HEIGHT_VP + (this.hasActiveSearchChip() ? 42 : 0);
  }

  @Builder
  listHeader() {
    Column() {
      XopcPageHeader({ heading: this.currentStatusLabel(),
        selectionTitle: this.model.selecting ? $r('app.string.sessions_selected', this.model.selectedIds.length) : '',
        titleOptions: this.statusOptions,
        selectedTitle: this.model.status, titleMenuId: 'notes-page-menu',
        onSelectTitle: (key: string): void => { this.selectStatus(key); },
        backVisible: !this.rootTab || this.model.selecting, backId: 'notes-back',
        onBack: (): void => { if (!this.back()) this.onExit(); },
        drawerVisible: this.rootTab && !this.model.selecting, drawerId: 'notes-header-sidebar', onOpenDrawer: this.onOpenSidebar })
      if (this.hasActiveSearchChip()) {
        Row() {
          XopcActiveSearchChip({
            chipId: 'notes-active-search-chip',
            clearId: 'notes-active-search-clear',
            query: this.searchText,
            onEdit: (): void => { this.setSearchOpen(true); },
            onClear: (): void => { this.clearSearchFilter(); },
          })
        }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 })
          .hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
  }

  @Builder
  listPane() {
    Column() {
      this.listContent()
    }.id('notes-tab-list-pane').width(this.contentWidth >= 840 ? 400 : '100%').height('100%')
      .backgroundColor(this.contentWidth >= 840 ? this.colors.grouped : Color.Transparent)
  }

  @Builder
  listContent() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.model.error && this.model.items.length > 0) {
          Column() {
            XopcInlineBanner({
              message: userErrorMessage(this.model.error, 'collection'),
              actionLabel: $r('app.string.retry'),
              busy: this.model.loading,
              onAction: (): void => { void this.model.list(); },
            })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: this.headerClearance(), bottom: 8 })
        }
        Stack({ alignContent: Alignment.Bottom }) {
          this.notesListBody()
          if (!this.model.selecting) {
            XopcBottomActionSearchBar({
              searchLabel: $r('app.string.search_notes'),
              expanded: this.searchOpen,
              query: this.searchText,
              bottomInset: this.bottomActionBarInset(),
              hasTabBarBelow: this.rootTab && !this.music.track,
              searchButtonId: 'notes-open-search',
              inputId: 'notes-search',
              closeButtonId: 'notes-open-search-close',
              onOpen: (): void => { this.setSearchOpen(true); },
              onChange: (value: string): void => { this.searchText = value; this.scheduleSearch(value); },
              onSubmit: (): void => { this.applySearch(this.searchText.trim()); },
              onCollapse: (): void => { this.collapseSearchKeepingFilter(); },
              onClose: (): void => { this.closeSearchAndClear(); },
              actions: (): void => { this.captureActions(); },
            })
          }
        }.layoutWeight(1).width('100%')
        if (this.model.selecting) {
          Column() { this.batchBar() }.width('100%')
            .padding({ bottom: this.activePage && this.music.track ? 0 : this.bottomChromeInset })
        }
        if (this.activePage && this.music.track) {
          Column() { XopcMusicMiniPlayer() }.width('100%')
            .padding({ top: 4, bottom: this.bottomChromeInset > 0 ? this.bottomChromeInset + 8 : 4 })
        }
      }.width('100%').height('100%')
      this.listHeader()
    }.width('100%').layoutWeight(1)
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
        Row() {
        this.listPane()
        if (this.contentWidth >= 840) {
          if (this.selectedId) {
            XopcNotesView({ initialId: this.selectedId, embedded: true, onExit: (): void => {
              this.selectedId = ''; void this.model.list();
            }, onOpenConversation: (id: string, prompt?: string): void => {
              this.onNavigate({ page: 'chat', itemId: id, prompt });
            } })
          } else {
            Column({ space: 12 }) {
              SymbolGlyph($r('sys.symbol.doc')).fontSize(42).fontColor([this.colors.tertiary])
              Text($r('app.string.note_select_hint')).fontSize(16).fontColor(this.colors.secondary)
            }.layoutWeight(1).height('100%').justifyContent(FlexAlign.Center)
          }
        }
        }.id('notes-tab-content-viewport').width('100%').height('100%')
          .clip(true)
    }.id('notes-tab-root').width('100%').height('100%').backgroundColor(this.colors.surface)
      .onAreaChange((_previous: Area, current: Area): void => { this.contentWidth = Number(current.width); })
  }
}
