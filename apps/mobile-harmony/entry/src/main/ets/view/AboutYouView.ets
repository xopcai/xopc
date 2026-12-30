import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcSegmentedTabs } from './SegmentedTabs';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { xopcMoreIcon } from '../common/designTokens';
import { xopcClickEffect, xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMobileRoute } from '../model/home';
import {
  XopcMemoryDocMeta,
  XopcMemoryParsedDoc,
  XopcMemoryParsedEntry,
  XopcMemoryParsedSection,
  XopcMemoryRevision,
  XopcMemorySearchHit
} from '../model/userUnderstanding';
import { XopcUserUnderstandingViewModel } from '../viewmodel/userUnderstandingViewModel';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcBrandLoading,
  XopcListSkeleton,
  XopcPageHeader,
  XopcPageTitleOption,
  XopcSheetHeader,
  XopcUndoBar
} from './MobileComponents';
import { userErrorMessage } from '../common/userError';

const DEFAULT_GOALS_SECTION = '当前重点与目标';

function isGoalsSectionTitle(title: string): boolean {
  const lower = title.trim().toLowerCase();
  return lower.includes('目标') || lower.includes('重点') || lower.includes('goal') || lower.includes('focus');
}

function isEmptyPortraitNarrative(narrative: string | undefined): boolean {
  const trimmed = (narrative ?? '').trim();
  return trimmed.length === 0 || trimmed.includes('还没有足够的了解') || trimmed.toLowerCase().startsWith('not enough context yet');
}

interface XopcNotebookDisplayRow {
  doc: XopcMemoryDocMeta;
  kind: 'project' | 'topic' | 'agent' | 'journal';
  badge: ResourceStr;
  icon: Resource;
}

@ComponentV2
export struct XopcAboutYouView {
  @Param initialId: string = '';
  @Param focusGoals: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local model: XopcUserUnderstandingViewModel = new XopcUserUnderstandingViewModel();
  @Local section: number = 0;
  @Local layout: XopcLayoutState = layoutState;
  private pager: SwiperController = new SwiperController();
  private aboutScroller: Scroller = new Scroller();
  private sections: string[] = ['about', 'timeline', 'settings'];

  @Local searchOpen: boolean = false;
  @Local refreshing: boolean = false;
  @Local didAutoScrollGoals: boolean = false;
  @Local quickInput: string = '';
  @Local expandedRevIds: string[] = [];

  // Raw Markdown sheet state
  @Local rawSheetOpen: boolean = false;
  @Local rawDocId: string = 'profile';
  @Local rawDocTitle: string = 'PROFILE.md';
  @Local rawDraft: string = '';

  // Entry editor sheet state
  @Local entrySheetOpen: boolean = false;
  @Local entryDocId: string = 'profile';
  @Local entrySection: string = '';
  @Local entryKey: string = '';
  @Local entryText: string = '';
  @Local entryPinned: boolean = false;
  @Local entryHardRule: boolean = false;

  // Create notebook sheet state
  @Local createDocSheetOpen: boolean = false;
  @Local createDocKind: string = '';
  @Local createDocTitle: string = '';
  @Local createDocSummary: string = '';

  @Event onExit: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  aboutToAppear(): void { void this.loadInitial(); }
  aboutToDisappear(): void { this.model.dispose(); }

  private async loadInitial(): Promise<void> {
    if (this.focusGoals) {
      this.section = 0;
    } else {
      const key = appSettings.pageSelection('privacy-memory-v2', this.sections, 'about');
      this.section = Math.max(0, this.sections.indexOf(key));
    }
    await this.model.refreshAll();
    if (this.initialId && this.initialId !== 'profile') {
      await this.model.openDoc(this.initialId);
    } else if (this.focusGoals && !this.didAutoScrollGoals) {
      this.didAutoScrollGoals = true;
      setTimeout((): void => {
        this.aboutScroller.scrollTo({ xOffset: 0, yOffset: 220, animation: !this.layout.reduceMotion });
      }, 120);
    }
  }

  private resolveString(res: Resource): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
  }

  private async handleRefresh(): Promise<void> {
    this.refreshing = true;
    try {
      await this.model.refreshAll();
    } finally {
      this.refreshing = false;
    }
  }

  private closeSearch(): void {
    if (this.searchOpen) this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
    if (this.model.query) this.model.search('');
  }

  private selectSection(key: string): void {
    const target = this.sections.indexOf(key);
    if (target < 0 || target === this.section) return;
    this.pager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, this.section - target));
  }

  private commitSection(index: number): void {
    const key = this.sections[index];
    if (!key || index === this.section) return;
    this.section = index;
    appSettings.rememberPageSelection('privacy-memory-v2', key);
  }

  private originLabel(origin: string): ResourceStr {
    switch (origin) {
      case 'explicit': return $r('app.string.memory_origin_explicit');
      case 'learned': return $r('app.string.memory_origin_learned');
      case 'verified': return $r('app.string.memory_origin_verified');
      case 'manual': return $r('app.string.memory_origin_manual');
      case 'migrated': return $r('app.string.memory_origin_migrated');
      default: return origin;
    }
  }

  private actorLabel(actor: string): ResourceStr {
    switch (actor) {
      case 'user': return $r('app.string.memory_actor_user');
      case 'agent_tool': return $r('app.string.memory_actor_agent_tool');
      case 'background_learn': return $r('app.string.memory_actor_background_learn');
      case 'dreaming': return $r('app.string.memory_actor_dreaming');
      case 'external_edit': return $r('app.string.memory_actor_external_edit');
      case 'migration': return $r('app.string.memory_actor_migration');
      default: return actor;
    }
  }

  private noticeKindLabel(kind: string): ResourceStr {
    switch (kind) {
      case 'saved_raw': return $r('app.string.memory_notice_saved_raw');
      case 'deleted_doc': return $r('app.string.memory_notice_deleted_doc');
      case 'reverted': return $r('app.string.memory_notice_reverted');
      case 'consolidated': return $r('app.string.memory_notice_consolidated');
      case 'updated':
      default: return $r('app.string.memory_notice_updated');
    }
  }

  private diffLines(diff: string): string[] {
    return diff
      .split('\n')
      .filter((line: string): boolean => !line.startsWith('--- ') && !line.startsWith('+++ ') && !line.startsWith('@@ '))
      .filter((line: string): boolean => line.startsWith('+') || line.startsWith('-'));
  }

  private isRevExpanded(revisionId: string): boolean {
    return this.expandedRevIds.includes(revisionId);
  }

  private toggleRevExpanded(revisionId: string): void {
    if (this.expandedRevIds.includes(revisionId)) {
      this.expandedRevIds = this.expandedRevIds.filter((id: string): boolean => id !== revisionId);
    } else {
      this.expandedRevIds = [...this.expandedRevIds, revisionId];
    }
  }

  private openRawEditor(doc: XopcMemoryParsedDoc | undefined): void {
    if (!doc) return;
    this.rawDocId = doc.docId;
    this.rawDocTitle = doc.relPath || doc.frontmatter.title;
    this.rawDraft = doc.rawMarkdown;
    this.model.rawEditing = true;
    this.rawSheetOpen = true;
  }

  private closeRawEditor(): void {
    this.rawSheetOpen = false;
    this.model.rawEditing = false;
  }

  private openAddEntry(docId: string, sectionTitle: string): void {
    this.entryDocId = docId;
    this.entrySection = sectionTitle;
    this.entryKey = '';
    this.entryText = '';
    this.entryPinned = false;
    this.entryHardRule = false;
    this.entrySheetOpen = true;
  }

  private openEditEntry(docId: string, entry: XopcMemoryParsedEntry): void {
    this.entryDocId = docId;
    this.entrySection = entry.sectionTitle;
    this.entryKey = entry.entryKey;
    this.entryText = entry.cleanText;
    this.entryPinned = entry.pinned;
    this.entryHardRule = entry.isHardRule;
    this.entrySheetOpen = true;
  }

  private async submitEntrySheet(): Promise<void> {
    const content = this.entryText.trim();
    if (!content) return;
    const isCheckable = isGoalsSectionTitle(this.entrySection) || this.entrySection.includes('待办') || this.entrySection.includes('承诺');
    const ok = this.entryKey
      ? await this.model.patchDoc(this.entryDocId, {
        action: 'replace',
        entryKey: this.entryKey,
        content: content,
        pinned: this.entryPinned,
        isHardRule: this.entryHardRule,
        recordHistory: this.entryDocId !== 'profile' && this.model.openedDoc?.frontmatter.kind === 'project',
      })
      : await this.model.patchDoc(this.entryDocId, {
        action: 'add',
        section: this.entrySection,
        content: content,
        pinned: this.entryPinned,
        isHardRule: this.entryHardRule,
        checked: isCheckable ? false : undefined,
      });
    if (ok) this.entrySheetOpen = false;
  }

  private async confirmDeleteEntry(): Promise<void> {
    if (!this.entryKey) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.memory_delete_entry_title'),
      message: $r('app.string.memory_delete_entry_message'),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await this.model.patchDoc(this.entryDocId, { action: 'remove', entryKey: this.entryKey });
    if (ok) this.entrySheetOpen = false;
  }

  private async confirmDeleteDoc(doc: XopcMemoryParsedDoc): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.memory_delete_doc_title', doc.frontmatter.title),
      message: $r('app.string.memory_delete_doc_message'),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed) return;
    await this.model.deleteDoc(doc.docId);
  }

  private openCreateDocPicker(): void {
    this.createDocKind = '';
    this.createDocTitle = '';
    this.createDocSummary = '';
    this.createDocSheetOpen = true;
  }

  private async submitCreateDoc(): Promise<void> {
    if (!this.createDocKind) return;
    const created = await this.model.createDoc(this.createDocKind, this.createDocTitle, this.createDocSummary);
    if (created) {
      this.createDocSheetOpen = false;
      this.createDocKind = '';
    }
  }

  private visibleProfileSections(): XopcMemoryParsedSection[] {
    if (!this.model.profileDoc) return [];
    return this.model.profileDoc.sections.filter(
      (sec: XopcMemoryParsedSection): boolean =>
        sec.title !== 'AI 眼中的你' && sec.title.toLowerCase() !== 'about you' && sec.title !== '历史变更',
    );
  }

  private goalsSection(): XopcMemoryParsedSection | undefined {
    return this.visibleProfileSections().find((sec: XopcMemoryParsedSection): boolean => isGoalsSectionTitle(sec.title));
  }

  private nonGoalProfileSections(): XopcMemoryParsedSection[] {
    const g = this.goalsSection();
    return this.visibleProfileSections().filter((sec: XopcMemoryParsedSection): boolean => sec !== g);
  }

  private notebookDisplayRows(): XopcNotebookDisplayRow[] {
    const tree = this.model.tree;
    if (!tree) return [];
    const rows: XopcNotebookDisplayRow[] = [];
    for (const doc of tree.projects) {
      rows.push({ doc, kind: 'project', badge: $r('app.string.memory_badge_project'), icon: $r('sys.symbol.folder') });
    }
    for (const doc of tree.topics) {
      rows.push({ doc, kind: 'topic', badge: $r('app.string.memory_badge_topic'), icon: $r('sys.symbol.bookmark') });
    }
    for (const doc of tree.agents) {
      rows.push({ doc, kind: 'agent', badge: $r('app.string.memory_badge_agent'), icon: $r('sys.symbol.star') });
    }
    for (const doc of tree.journals.slice(0, 3)) {
      rows.push({ doc, kind: 'journal', badge: $r('app.string.memory_badge_journal'), icon: $r('sys.symbol.calendar') });
    }
    return rows;
  }

  private overflowMenuOptions(): XopcPageTitleOption[] {
    const opts: XopcPageTitleOption[] = [];
    if (this.model.profileDoc) {
      opts.push({ key: 'raw', label: $r('app.string.memory_menu_raw'), id: 'about-you-menu-raw' });
    }
    opts.push({ key: 'consolidate', label: $r('app.string.memory_consolidate_now'), id: 'about-you-menu-consolidate' });
    opts.push({ key: 'settings', label: $r('app.string.memory_menu_settings'), id: 'about-you-menu-settings' });
    return opts;
  }

  private handleOverflowSelect(key: string): void {
    if (key === 'raw') {
      this.openRawEditor(this.model.profileDoc);
    } else if (key === 'consolidate') {
      void this.model.consolidate();
    } else if (key === 'settings') {
      this.selectSection('settings');
    }
  }

  @Builder
  private mainHeader() {
    Column({ space: 6 }) {
      XopcPageHeader({
        heading: this.section === 0
          ? $r('app.string.memory_heading_about')
          : this.section === 1
            ? $r('app.string.memory_heading_timeline')
            : $r('app.string.memory_heading_settings'),
        titleOptions: [
          { key: 'about', label: $r('app.string.memory_tab_about'), id: 'about-you-tab-about' },
          { key: 'timeline', label: $r('app.string.memory_tab_timeline'), id: 'about-you-tab-timeline' },
          { key: 'settings', label: $r('app.string.memory_tab_settings'), id: 'about-you-tab-settings' }
        ],
        selectedTitle: this.sections[this.section],
        titleMenuId: 'about-you-menu',
        onSelectTitle: (key: string): void => { this.selectSection(key); },
        backVisible: true,
        backId: 'about-you-back',
        onBack: (): void => {
          if (this.searchOpen || this.model.query.trim().length > 0) this.closeSearch();
          else this.onExit();
        },
        searchId: 'about-you-search-open',
        searchOpen: this.searchOpen,
        searchLabel: $r('app.string.memory_search_placeholder'),
        onSearch: (): void => {
          if (this.searchOpen) this.closeSearch();
          else this.searchOpen = true;
        },
        actionIcon: xopcMoreIcon(),
        actionId: 'about-you-more',
        actionLabel: $r('app.string.memory_menu_raw'),
        actionMenuOptions: this.overflowMenuOptions(),
        onSelectActionMenu: (key: string): void => { this.handleOverflowSelect(key); },
      })

      if (this.searchOpen) {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(16).fontColor([this.colors.secondary])
          TextInput({ text: this.model.query, placeholder: $r('app.string.memory_search_placeholder') })
            .id('about-you-search')
            .layoutWeight(1)
            .height(40)
            .backgroundColor(Color.Transparent)
            .fontColor(this.colors.foreground)
            .placeholderColor(this.colors.tertiary)
            .onChange((val: string): void => { this.model.search(val.slice(0, 100)); })
            .onSubmit((): void => { this.getUIContext().getFocusController().clearFocus(); })
          if (this.model.query.length > 0) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.secondary])
            }
              .id('about-you-search-clear')
              .width(26).height(26).padding(0)
              .backgroundColor(this.colors.input)
              .onClick((): void => { this.model.search(''); })
          }
        }
          .width('100%')
          .height(44)
          .padding({ left: 14, right: 10 })
          .borderRadius(22)
          .backgroundColor(this.colors.panel)
          .margin({ left: 16, right: 16 })
          .hitTestBehavior(HitTestMode.Default)
      }
    }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
  }

  @Builder
  private floatingUndoBar() {
    if (this.model.noticeText || this.model.noticeKind) {
      Column() {
        Column() {
          XopcUndoBar({
            message: this.model.noticeText || this.noticeKindLabel(this.model.noticeKind),
            actionLabel: this.model.noticeRevertId ? $r('app.string.memory_undo') : $r('app.string.close'),
            barId: 'about-you-undo-bar',
            onUndo: (): void => {
              if (this.model.noticeRevertId) {
                void this.model.revertRevision(this.model.noticeRevertId);
              } else {
                this.model.clearNotice();
              }
            }
          })
        }.width('100%').hitTestBehavior(HitTestMode.Default)
      }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 16 })
        .position({ x: 0, y: '100%' })
        .markAnchor({ x: 0, y: '100%' })
        .hitTestBehavior(HitTestMode.None)
    }
  }

  @Builder
  private searchOverlay() {
    Scroll() {
      Column({ space: 10 }) {
        if (this.model.searching) {
          XopcListSkeleton()
        } else if (this.model.searchError) {
          Column({ space: 10 }) {
            Text(userErrorMessage(this.model.searchError, 'collection')).fontSize(14).fontColor(this.colors.secondary).width('100%')
            Button($r('app.string.refresh')).height(36).onClick((): void => { this.model.search(this.model.query); })
          }.width('100%').padding(16).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
        } else if (!this.model.query.trim()) {
          Text($r('app.string.memory_search_hint')).fontSize(14).fontColor(this.colors.secondary)
            .width('100%').padding(18).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
        } else if (!this.model.searchHits.length) {
          Text($r('app.string.memory_search_empty')).fontSize(14).fontColor(this.colors.secondary)
            .width('100%').padding(18).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
        } else {
          Column() {
            ForEach(this.model.searchHits, (hit: XopcMemorySearchHit, idx: number) => {
              if (idx > 0) {
                Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
              }
              Row({ space: 10 }) {
                Column({ space: 4 }) {
                  Row({ space: 6 }) {
                    Text(hit.docTitle).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                    Text(hit.sectionTitle).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }.width('100%')
                  Text(hit.cleanText).fontSize(14).lineHeight(21).fontColor(this.colors.foreground)
                    .width('100%').maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
              }
                .width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .clickEffect(xopcClickEffect())
                .onClick((): void => {
                  this.closeSearch();
                  if (hit.docId === 'profile') this.selectSection('about');
                  else void this.model.openDoc(hit.docId);
                })
            }, (hit: XopcMemorySearchHit): string => hit.docId + ':' + hit.entryKey)
          }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
        }
      }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 56, bottom: 32 })
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
      .backgroundColor(this.colors.surface)
  }

  @Builder
  private sectionHeading(title: ResourceStr, countText: string, onAdd?: () => void) {
    Row() {
      Row({ space: 6 }) {
        Text(title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
        if (countText) {
          Text(countText).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.layoutWeight(1)
      if (onAdd) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(14).fontColor([this.colors.secondary])
        }
          .width(26).height(26).padding(0)
          .backgroundColor(this.colors.input)
          .clickEffect(xopcClickEffect())
          .onClick(onAdd)
      }
    }.width('100%').padding({ left: 4, right: 4 })
  }

  @Builder
  private entryBadgesRow(entry: XopcMemoryParsedEntry, showOrigin: boolean) {
    if (entry.pinned || entry.isHardRule || showOrigin) {
      Row({ space: 6 }) {
        if (entry.pinned) {
          Text($r('app.string.memory_pinned'))
            .fontSize(10).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(this.colors.corner(6)).backgroundColor(this.colors.accentSoft)
        }
        if (entry.isHardRule) {
          Text($r('app.string.memory_hard_rule'))
            .fontSize(10).fontWeight(FontWeight.Medium).fontColor(this.colors.warningForeground)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(this.colors.corner(6)).backgroundColor(this.colors.warningFill)
        }
        if (showOrigin) {
          Text(this.originLabel(entry.origin)).fontSize(11).fontColor(this.colors.tertiary)
          if (entry.entryDate) {
            Text(entry.entryDate).fontSize(11).fontColor(this.colors.tertiary)
          }
        }
      }.width('100%')
    }
  }

  @Builder
  private heroPortraitCard() {
    Column({ space: 12 }) {
      Row() {
        Row({ space: 6 }) {
          Column().width(7).height(7).borderRadius(4).backgroundColor(this.colors.accent)
          Text($r('app.string.memory_portrait_title')).fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
        }.layoutWeight(1)
        Text(isEmptyPortraitNarrative(this.model.profileDoc?.narrativeSummary)
          ? $r('app.string.memory_portrait_status_empty')
          : $r('app.string.memory_portrait_status_ready'))
          .fontSize(11).fontColor(this.colors.tertiary)
      }.width('100%')

      Text(isEmptyPortraitNarrative(this.model.profileDoc?.narrativeSummary)
        ? $r('app.string.memory_portrait_empty')
        : (this.model.profileDoc?.narrativeSummary ?? ''))
        .fontSize(14.5).lineHeight(23)
        .fontColor(isEmptyPortraitNarrative(this.model.profileDoc?.narrativeSummary) ? this.colors.secondary : this.colors.foreground)
        .width('100%')

      // Borderless recessed quick composer pill
      Row({ space: 8 }) {
        TextInput({ text: this.quickInput, placeholder: $r('app.string.memory_quick_placeholder') })
          .layoutWeight(1).height(36).backgroundColor(Color.Transparent)
          .fontSize(13.5).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
          .onChange((val: string): void => { this.quickInput = val; })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_up')).fontSize(15)
            .fontColor([(!this.model.saving && !!this.quickInput.trim()) ? this.colors.onAccent : this.colors.secondary])
        }
          .width(32).height(32).padding(0)
          .backgroundColor((!this.model.saving && !!this.quickInput.trim()) ? this.colors.accent : this.colors.border)
          .enabled(!this.model.saving && !!this.quickInput.trim())
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            const text = this.quickInput.trim();
            if (!text) return;
            void this.model.quickCorrect(text).then((ok: boolean): void => {
              if (ok) this.quickInput = '';
            });
          })
      }
        .width('100%')
        .padding({ left: 14, right: 5, top: 5, bottom: 5 })
        .borderRadius(22)
        .backgroundColor(this.colors.input)

      if (isEmptyPortraitNarrative(this.model.profileDoc?.narrativeSummary)) {
        Scroll() {
          Row({ space: 6 }) {
            this.starterChip($r('app.string.memory_starter_identity_label'), $r('app.string.memory_starter_identity_prompt'))
            this.starterChip($r('app.string.memory_starter_style_label'), $r('app.string.memory_starter_style_prompt'))
            this.starterChip($r('app.string.memory_starter_goal_label'), $r('app.string.memory_starter_goal_prompt'))
          }
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
      }
    }.width('100%').padding(16).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
  }

  @Builder
  private starterChip(label: ResourceStr, prompt: Resource) {
    Button(label, { type: ButtonType.Normal })
      .height(28)
      .padding({ left: 10, right: 10 })
      .fontSize(12).fontColor(this.colors.secondary)
      .backgroundColor(this.colors.surface)
      .borderRadius(14)
      .clickEffect(xopcClickEffect())
      .onClick((): void => { this.quickInput = this.resolveString(prompt); })
  }

  @Builder
  private goalsFocusSection() {
    Column({ space: 8 }) {
      Row() {
        Row({ space: 6 }) {
          Text($r('app.string.memory_goals_title')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
          if ((this.goalsSection()?.entries.length ?? 0) > 0) {
            Text($r('app.string.memory_goals_active_count',
              this.goalsSection()!.entries.filter((e: XopcMemoryParsedEntry): boolean => e.checked !== true).length))
              .fontSize(11).fontColor(this.colors.tertiary)
          }
        }.layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(14).fontColor([this.colors.secondary])
        }
          .width(26).height(26).padding(0)
          .backgroundColor(this.colors.input)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.openAddEntry('profile', this.goalsSection()?.title ?? DEFAULT_GOALS_SECTION); })
      }.width('100%').padding({ left: 4, right: 4 })
      Column() {
        if ((this.goalsSection()?.entries.length ?? 0) === 0) {
          Row({ space: 10 }) {
            Column() {
              SymbolGlyph($r('sys.symbol.flag')).fontSize(15).fontColor([this.colors.warningForeground])
            }
              .width(30).height(30).borderRadius(this.colors.corner(9))
              .backgroundColor(this.colors.warningFill).justifyContent(FlexAlign.Center)
            Text($r('app.string.memory_goals_empty_hint'))
              .fontSize(13.5).fontColor(this.colors.secondary)
              .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
          }
            .width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.openAddEntry('profile', this.goalsSection()?.title ?? DEFAULT_GOALS_SECTION); })
        } else {
          ForEach(this.goalsSection()!.entries, (entry: XopcMemoryParsedEntry, idx: number) => {
            if (idx > 0) {
              Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 44, right: 14 })
            }
            Row({ space: 11 }) {
              Checkbox()
                .select(entry.checked === true)
                .shape(CheckBoxShape.CIRCLE)
                .selectedColor(this.colors.success)
                .width(19).height(19)
                .onChange((checked: boolean): void => {
                  if (checked === (entry.checked === true)) return;
                  void this.model.patchDoc('profile', { action: 'toggle_check', entryKey: entry.entryKey, checked: checked });
                })
              Column({ space: 4 }) {
                Text(entry.cleanText)
                  .fontSize(14.5).lineHeight(21)
                  .fontColor(entry.checked ? this.colors.secondary : this.colors.foreground)
                  .decoration({ type: entry.checked ? TextDecorationType.LineThrough : TextDecorationType.None })
                  .width('100%')
                this.entryBadgesRow(entry, true)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                .onClick((): void => { this.openEditEntry('profile', entry); })
            }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 }).alignItems(VerticalAlign.Top)
          }, (entry: XopcMemoryParsedEntry): string => entry.entryKey)
        }
      }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
    }.width('100%')
  }

  @Builder
  private unifiedProfileSection() {
    Column({ space: 8 }) {
      this.sectionHeading($r('app.string.memory_profile_group_title'), '')
      Column() {
        ForEach(this.nonGoalProfileSections(), (sec: XopcMemoryParsedSection, secIdx: number) => {
          if (secIdx > 0) {
            Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
          }
          if (sec.entries.length === 0) {
            Row({ space: 8 }) {
              Text(sec.title).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Blank().layoutWeight(1)
              Text(sec.title.includes('身份') || sec.title.includes('背景')
                ? $r('app.string.memory_identity_empty_hint')
                : sec.title.includes('偏好') || sec.title.includes('规则')
                  ? $r('app.string.memory_preferences_empty_hint')
                  : $r('app.string.memory_section_empty_hint'))
                .fontSize(12.5).fontColor(this.colors.tertiary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              SymbolGlyph($r('sys.symbol.plus')).fontSize(14).fontColor([this.colors.tertiary])
            }
              .width('100%').padding({ left: 14, right: 14, top: 14, bottom: 14 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.openAddEntry('profile', sec.title); })
          } else {
            Column() {
              Row() {
                Text(sec.title).fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary).layoutWeight(1)
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.plus')).fontSize(13).fontColor([this.colors.secondary])
                }
                  .width(24).height(24).padding(0)
                  .backgroundColor(this.colors.input)
                  .onClick((): void => { this.openAddEntry('profile', sec.title); })
              }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 4 })

              ForEach(sec.entries, (entry: XopcMemoryParsedEntry, entryIdx: number) => {
                if (entryIdx > 0) {
                  Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
                }
                Row({ space: 10 }) {
                  Column({ space: 4 }) {
                    Text(entry.cleanText).fontSize(14.5).lineHeight(21).fontColor(this.colors.foreground).width('100%')
                    this.entryBadgesRow(entry, false)
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
                }
                  .width('100%').padding({ left: 14, right: 14, top: 10, bottom: 11 })
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => { this.openEditEntry('profile', entry); })
              }, (entry: XopcMemoryParsedEntry): string => entry.entryKey)
            }.width('100%')
          }
        }, (sec: XopcMemoryParsedSection): string => sec.title)
      }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
    }.width('100%')
  }

  private notebookIconBg(kind: 'project' | 'topic' | 'agent' | 'journal'): Resource {
    if (kind === 'project') return this.colors.warningFill;
    if (kind === 'topic') return this.colors.accentSoft;
    if (kind === 'agent') return this.colors.successSoft;
    return this.colors.input;
  }

  private notebookIconFg(kind: 'project' | 'topic' | 'agent' | 'journal'): Resource {
    if (kind === 'project') return this.colors.warningForeground;
    if (kind === 'topic') return this.colors.accent;
    if (kind === 'agent') return this.colors.success;
    return this.colors.secondary;
  }

  @Builder
  private notebooksSection() {
    Column({ space: 8 }) {
      Row() {
        Row({ space: 6 }) {
          Text($r('app.string.memory_notebooks_title')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
          if (this.notebookDisplayRows().length > 0) {
            Text(`${this.notebookDisplayRows().length}`).fontSize(11).fontColor(this.colors.tertiary)
          }
        }.layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 3 }) {
            SymbolGlyph($r('sys.symbol.plus')).fontSize(13).fontColor([this.colors.accent])
            Text($r('app.string.memory_notebooks_new')).fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
          }
        }
          .height(28).padding({ left: 8, right: 6 }).backgroundColor(Color.Transparent)
          .onClick((): void => { this.openCreateDocPicker(); })
      }.width('100%').padding({ left: 4, right: 4 })

      Column() {
        if (this.notebookDisplayRows().length === 0) {
          Text($r('app.string.memory_section_empty')).fontSize(13).fontColor(this.colors.secondary)
            .width('100%').padding(16)
        } else {
          ForEach(this.notebookDisplayRows(), (row: XopcNotebookDisplayRow, idx: number) => {
            if (idx > 0) {
              Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 60, right: 14 })
            }
            Row({ space: 12 }) {
              Column() {
                SymbolGlyph(row.icon).fontSize(16).fontColor([this.notebookIconFg(row.kind)])
              }
                .width(34).height(34).borderRadius(this.colors.corner(10))
                .backgroundColor(this.notebookIconBg(row.kind)).justifyContent(FlexAlign.Center)
              Column({ space: 2 }) {
                Text(row.doc.title).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                Row({ space: 4 }) {
                  Text(row.badge).fontSize(12).fontColor(this.colors.secondary)
                  if (row.doc.summary) {
                    Text(`· ${row.doc.summary}`).fontSize(12).fontColor(this.colors.tertiary)
                      .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                }.width('100%')
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Row({ space: 4 }) {
                Text(`${row.doc.entryCount}`).fontSize(12.5).fontColor(this.colors.tertiary)
                SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
              }
            }
              .width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.model.openDoc(row.doc.docId); })
          }, (row: XopcNotebookDisplayRow): string => row.doc.docId)
        }
      }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
    }.width('100%')
  }

  @Builder
  private aboutPage() {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll(this.aboutScroller) {
        Column({ space: 18 }) {
          if (this.model.error && this.model.profileDoc) {
            Row({ space: 8 }) {
              Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
              Button($r('app.string.refresh')).height(34).fontSize(12).onClick((): void => { void this.model.refreshAll(); })
            }.width('100%').padding(12).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
          }
          if (this.model.loading && !this.model.profileDoc) {
            XopcListSkeleton()
          } else if (this.model.error && !this.model.profileDoc) {
            Column({ space: 10 }) {
              Text(userErrorMessage(this.model.error, 'collection')).fontSize(14).fontColor(this.colors.secondary)
              Button($r('app.string.refresh')).height(40)
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .borderRadius(this.colors.corner(20))
                .onClick((): void => { void this.model.refreshAll(); })
            }.width('100%').padding(20).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
              .alignItems(HorizontalAlign.Center)
          } else {
            this.heroPortraitCard()
            this.goalsFocusSection()
            if (this.nonGoalProfileSections().length > 0) {
              this.unifiedProfileSection()
            }
            if (this.model.tree) {
              this.notebooksSection()
            }
          }
        }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 80 })
          .alignItems(HorizontalAlign.Start)
      }.id('privacy-memory-overview').width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
    }.width('100%').height('100%').onRefreshing((): void => { void this.handleRefresh(); })
  }

  @Builder
  private timelinePage() {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll() {
        Column({ space: 16 }) {
        if (this.model.tree?.lastDreamingSummary) {
          Row({ space: 10 }) {
            Column() {
              SymbolGlyph($r('sys.symbol.lightbulb')).fontSize(14).fontColor([this.colors.accent])
            }
              .width(30).height(30).borderRadius(this.colors.corner(9))
              .backgroundColor(this.colors.accentSoft).justifyContent(FlexAlign.Center)
            Text(this.model.tree.lastDreamingSummary).fontSize(12.5).lineHeight(18).fontColor(this.colors.secondary).layoutWeight(1)
          }.width('100%').padding(12).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
        }
        if (this.model.loading && !this.model.revisionsLoaded) {
          XopcListSkeleton()
        } else if ((this.model.error || this.model.revisionsError) && !this.model.revisions.length) {
          Column({ space: 10 }) {
            Text(userErrorMessage(this.model.revisionsError || this.model.error, 'collection')).fontSize(14).fontColor(this.colors.secondary)
            Button($r('app.string.refresh')).height(38).onClick((): void => { void this.model.refreshAll(); })
          }.width('100%').padding(16).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Center)
        } else if (!this.model.revisions.length) {
          Text($r('app.string.memory_timeline_empty'))
            .fontSize(14).lineHeight(22).fontColor(this.colors.secondary)
            .width('100%').padding(18).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
        } else {
          Column({ space: 8 }) {
            this.sectionHeading($r('app.string.memory_timeline_changes_title'), `${this.model.revisions.length}`)
            Column() {
              ForEach(this.model.revisions, (rev: XopcMemoryRevision, idx: number) => {
                if (idx > 0) {
                  Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
                }
                Column({ space: 8 }) {
                  Row({ space: 8 }) {
                    Column({ space: 4 }) {
                      Text(rev.summary).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).width('100%')
                      Row({ space: 6 }) {
                        Text(this.actorLabel(rev.actor))
                          .fontSize(11).fontColor(this.colors.secondary)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(this.colors.corner(5)).backgroundColor(this.colors.input)
                        Text(rev.docTitle).fontSize(12).fontColor(this.colors.secondary)
                          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                        if (rev.revertedAt) {
                          Text($r('app.string.memory_reverted')).fontSize(11).fontColor(this.colors.tertiary)
                        }
                      }.width('100%')
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    SymbolGlyph(this.isRevExpanded(rev.revisionId) ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                      .fontSize(13).fontColor([this.colors.tertiary])
                  }.width('100%')

                  if (this.isRevExpanded(rev.revisionId)) {
                    Column({ space: 4 }) {
                      ForEach(this.diffLines(rev.diffUnified), (line: string, lineIdx: number) => {
                        Text(line)
                          .fontSize(12).lineHeight(18)
                          .fontColor(line.startsWith('+') ? this.colors.success : this.colors.danger)
                          .width('100%')
                          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                          .borderRadius(this.colors.corner(8))
                          .backgroundColor(line.startsWith('+') ? this.colors.successSoft : this.colors.dangerSoft)
                      }, (line: string, lineIdx: number): string => rev.revisionId + '-' + lineIdx.toString())
                    }.width('100%')
                    if (!rev.revertedAt && rev.action !== 'revert') {
                      Row() {
                        Blank().layoutWeight(1)
                        Button($r('app.string.memory_revert')).height(30).fontSize(12).fontColor(this.colors.accent)
                          .backgroundColor(this.colors.accentSoft).borderRadius(15)
                          .enabled(!this.model.saving)
                          .onClick((): void => { void this.model.revertRevision(rev.revisionId); })
                      }.width('100%')
                    }
                  }
                }
                  .width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })
                  .onClick((): void => { this.toggleRevExpanded(rev.revisionId); })
              }, (rev: XopcMemoryRevision): string => rev.revisionId)
            }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
          }.width('100%')
        }
      }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 80 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
    }.width('100%').height('100%').onRefreshing((): void => { void this.handleRefresh(); })
  }

  @Builder
  private settingsPage() {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll() {
      Column({ space: 20 }) {
        if (this.model.loading && !this.model.settingsLoaded) {
          XopcListSkeleton()
        } else if ((this.model.error || this.model.settingsError) && !this.model.settingsLoaded) {
          Column({ space: 10 }) {
            Text(userErrorMessage(this.model.settingsError || this.model.error, 'collection')).fontSize(14).fontColor(this.colors.secondary)
            Button($r('app.string.refresh')).height(38).onClick((): void => { void this.model.refreshAll(); })
          }.width('100%').padding(16).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Center)
        } else {
          // Group 1: Memory Behavior
          Column({ space: 8 }) {
            this.sectionHeading($r('app.string.memory_settings_group_behavior'), '')
            Column() {
              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text($r('app.string.memory_setting_enabled')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  Text($r('app.string.memory_setting_enabled_desc')).fontSize(12).fontColor(this.colors.secondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Toggle({ type: ToggleType.Switch, isOn: this.model.settings.memoryEnabled })
                  .onChange((isOn: boolean): void => {
                    if (isOn === this.model.settings.memoryEnabled) return;
                    void this.model.updateSettings({
                      memoryEnabled: isOn,
                      showMemoryReferences: this.model.settings.showMemoryReferences,
                      sensitiveWritePolicy: this.model.settings.sensitiveWritePolicy,
                    });
                  })
              }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })

              Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })

              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text($r('app.string.memory_setting_refs')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  Text($r('app.string.memory_setting_refs_desc')).fontSize(12).fontColor(this.colors.secondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Toggle({ type: ToggleType.Switch, isOn: this.model.settings.showMemoryReferences })
                  .onChange((isOn: boolean): void => {
                    if (isOn === this.model.settings.showMemoryReferences) return;
                    void this.model.updateSettings({
                      memoryEnabled: this.model.settings.memoryEnabled,
                      showMemoryReferences: isOn,
                      sensitiveWritePolicy: this.model.settings.sensitiveWritePolicy,
                    });
                  })
              }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })

              Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })

              Column({ space: 10 }) {
                Text($r('app.string.memory_setting_sensitive')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).width('100%')
                XopcSegmentedTabs({
                  options: [
                    { key: 'confirm', label: $r('app.string.memory_policy_confirm') },
                    { key: 'deny', label: $r('app.string.memory_policy_deny') },
                    { key: 'allow', label: $r('app.string.memory_policy_allow') }
                  ],
                  selectedKey: this.model.settings.sensitiveWritePolicy,
                  onSelect: (key: string): void => {
                    if (key === this.model.settings.sensitiveWritePolicy) return;
                    void this.model.updateSettings({
                      memoryEnabled: this.model.settings.memoryEnabled,
                      showMemoryReferences: this.model.settings.showMemoryReferences,
                      sensitiveWritePolicy: key,
                    });
                  }
                })
              }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 14 })
            }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
          }.width('100%')
        }

        // Group 2: Maintenance & Markdown Source
        Column({ space: 8 }) {
          this.sectionHeading($r('app.string.memory_settings_group_maintenance'), '')
          Column() {
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text($r('app.string.memory_consolidate_now')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text(this.model.tree?.lastDreamingSummary || $r('app.string.memory_dreaming_desc'))
                  .fontSize(12).fontColor(this.colors.secondary).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Text(this.model.consolidating ? $r('app.string.memory_consolidating') : $r('app.string.memory_consolidate_run'))
                .fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            }
              .width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .enabled(!this.model.consolidating)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.model.consolidate(); })

            if (this.model.profileDoc) {
              Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text($r('app.string.memory_settings_raw_title')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  Text($r('app.string.memory_settings_raw_desc')).fontSize(12).fontColor(this.colors.secondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
              }
                .width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 })
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.openRawEditor(this.model.profileDoc); })
            }
          }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)

          if (this.model.tree) {
            Column({ space: 2 }) {
              Text(this.model.tree.memoryDir || '~/.xopc/memory').fontSize(11.5).fontColor(this.colors.tertiary)
              Text($r('app.string.memory_storage_summary', this.model.tree.totalEntries, this.model.tree.recentRevisionCount))
                .fontSize(11.5).fontColor(this.colors.tertiary)
            }.width('100%').padding({ left: 6, right: 6, top: 2 }).alignItems(HorizontalAlign.Start)
          }
        }.width('100%')
      }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 80 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
    }.width('100%').height('100%').onRefreshing((): void => { void this.handleRefresh(); })
  }

  @Builder
  private docDetail(doc: XopcMemoryParsedDoc) {
    Stack({ alignContent: Alignment.Top }) {
      Scroll() {
        Column({ space: 18 }) {
          if (this.model.error) {
            Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger)
              .width('100%').padding(12).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
          }
          if (doc.frontmatter.summary) {
            Text(doc.frontmatter.summary).fontSize(13).lineHeight(19).fontColor(this.colors.secondary)
              .width('100%').padding({ left: 4, right: 4 })
          }
          ForEach(doc.sections, (sec: XopcMemoryParsedSection) => {
            Column({ space: 8 }) {
              this.sectionHeading(
                sec.title,
                sec.entries.length > 0 ? `${sec.entries.length}` : '',
                sec.title !== '历史变更' ? (): void => { this.openAddEntry(doc.docId, sec.title); } : undefined
              )
              Column() {
                if (sec.entries.length === 0) {
                  Text($r('app.string.memory_section_empty')).fontSize(13).fontColor(this.colors.secondary)
                    .width('100%').padding(14)
                } else {
                  ForEach(sec.entries, (entry: XopcMemoryParsedEntry, idx: number) => {
                    if (idx > 0) {
                      Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
                    }
                    Row({ space: 10 }) {
                      if (entry.checked === true || entry.checked === false) {
                        Checkbox()
                          .select(entry.checked)
                          .shape(CheckBoxShape.CIRCLE)
                          .selectedColor(this.colors.success)
                          .width(19).height(19)
                          .onChange((checked: boolean): void => {
                            if (checked === entry.checked) return;
                            void this.model.patchDoc(doc.docId, { action: 'toggle_check', entryKey: entry.entryKey, checked: checked });
                          })
                      }
                      Column({ space: 4 }) {
                        Text(entry.cleanText)
                          .fontSize(14.5).lineHeight(21)
                          .fontColor(entry.checked ? this.colors.secondary : this.colors.foreground)
                          .decoration({ type: entry.checked ? TextDecorationType.LineThrough : TextDecorationType.None })
                          .width('100%')
                        this.entryBadgesRow(entry, true)
                      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                        .onClick((): void => { this.openEditEntry(doc.docId, entry); })
                    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 }).alignItems(VerticalAlign.Top)
                  }, (entry: XopcMemoryParsedEntry): string => entry.entryKey)
                }
              }.width('100%').borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
            }.width('100%')
          }, (sec: XopcMemoryParsedSection): string => sec.title)
        }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 36 })
          .alignItems(HorizontalAlign.Start)
      }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)

      Column() {
        XopcPageHeader({
          heading: doc.frontmatter.title,
          showStaticTitle: true,
          backVisible: true,
          onBack: (): void => { this.model.closeDoc(); },
          actionIcon: xopcMoreIcon(),
          actionId: 'about-you-doc-more',
          actionLabel: $r('app.string.memory_menu_raw'),
          actionMenuOptions: doc.frontmatter.kind !== 'profile'
            ? [
              { key: 'raw', label: $r('app.string.memory_menu_raw'), id: 'doc-menu-raw' },
              { key: 'delete', label: $r('app.string.memory_delete_notebook'), id: 'doc-menu-delete' }
            ]
            : [{ key: 'raw', label: $r('app.string.memory_menu_raw'), id: 'doc-menu-raw' }],
          onSelectActionMenu: (key: string): void => {
            if (key === 'raw') this.openRawEditor(doc);
            else if (key === 'delete') void this.confirmDeleteDoc(doc);
          }
        })
      }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)

      this.floatingUndoBar()
    }.width('100%').height('100%')
  }

  @Builder
  private entryEditorSheet() {
    Column({ space: 14 }) {
      XopcSheetHeader({
        heading: this.entryKey ? $r('app.string.memory_edit_entry') : $r('app.string.memory_add_to_section', this.entrySection),
        onClose: (): void => { this.entrySheetOpen = false; }
      })
      if (this.model.error) {
        Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger).width('100%')
      }
      TextArea({ text: this.entryText, placeholder: $r('app.string.memory_entry_placeholder') })
        .height(130).width('100%').padding(12).borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
        .onChange((val: string): void => { this.entryText = val; })
      Column() {
        Row({ space: 12 }) {
          Text($r('app.string.memory_toggle_pinned')).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.entryPinned })
            .onChange((val: boolean): void => { this.entryPinned = val; })
        }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
        if (this.entryDocId === 'profile') {
          Divider().color(this.colors.border).strokeWidth(0.5).margin({ left: 14, right: 14 })
          Row({ space: 12 }) {
            Text($r('app.string.memory_toggle_hard_rule')).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.entryHardRule })
              .onChange((val: boolean): void => { this.entryHardRule = val; })
          }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
        }
      }.width('100%').borderRadius(this.colors.corner(14)).backgroundColor(this.colors.surface)
      Blank().layoutWeight(1)
      Row({ space: 10 }) {
        if (this.entryKey) {
          Button($r('app.string.delete')).layoutWeight(1).height(46).borderRadius(this.colors.corner(14))
            .backgroundColor(this.colors.dangerSoft).fontColor(this.colors.danger)
            .enabled(!this.model.saving)
            .onClick((): void => { void this.confirmDeleteEntry(); })
        }
        Button($r('app.string.save')).layoutWeight(2).height(46).borderRadius(this.colors.corner(14))
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.model.saving && !!this.entryText.trim())
          .onClick((): void => { void this.submitEntrySheet(); })
      }.width('100%')
    }.width('100%').height('100%').padding({ left: 20, right: 20, top: 12, bottom: 24 }).backgroundColor(this.colors.panel)
  }

  @Builder
  private createDocSheet() {
    Column({ space: 12 }) {
      XopcSheetHeader({
        heading: this.createDocKind === 'project'
          ? $r('app.string.memory_new_project')
          : this.createDocKind === 'topic'
            ? $r('app.string.memory_new_topic')
            : $r('app.string.memory_create_choose_title'),
        showBack: this.createDocKind !== '',
        onBack: (): void => { this.createDocKind = ''; },
        onClose: (): void => { this.createDocSheetOpen = false; this.createDocKind = ''; }
      })
      if (this.model.error) {
        Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger).width('100%')
      }
      if (!this.createDocKind) {
        Row({ space: 12 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.folder')).fontSize(18).fontColor([this.colors.warningForeground])
          }.width(36).height(36).borderRadius(this.colors.corner(10)).backgroundColor(this.colors.warningFill).justifyContent(FlexAlign.Center)
          Column({ space: 2 }) {
            Text($r('app.string.memory_new_project')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text($r('app.string.memory_create_project_desc')).fontSize(12).fontColor(this.colors.secondary)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
        }
          .width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.surface)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.createDocKind = 'project'; })

        Row({ space: 12 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.bookmark')).fontSize(18).fontColor([this.colors.accent])
          }.width(36).height(36).borderRadius(this.colors.corner(10)).backgroundColor(this.colors.accentSoft).justifyContent(FlexAlign.Center)
          Column({ space: 2 }) {
            Text($r('app.string.memory_new_topic')).fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text($r('app.string.memory_create_topic_desc')).fontSize(12).fontColor(this.colors.secondary)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
        }
          .width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.surface)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.createDocKind = 'topic'; })
      } else {
        TextInput({ text: this.createDocTitle, placeholder: this.createDocKind === 'project' ? $r('app.string.memory_project_name') : $r('app.string.memory_topic_name') })
          .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
          .onChange((val: string): void => { this.createDocTitle = val; })
        TextInput({ text: this.createDocSummary, placeholder: $r('app.string.memory_summary_optional') })
          .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
          .onChange((val: string): void => { this.createDocSummary = val; })
        Blank().layoutWeight(1)
        Button($r('app.string.memory_create')).width('100%').height(46).borderRadius(this.colors.corner(14))
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.model.saving && !!this.createDocTitle.trim())
          .onClick((): void => { void this.submitCreateDoc(); })
      }
    }.width('100%').height('100%').padding({ left: 20, right: 20, top: 12, bottom: 24 }).backgroundColor(this.colors.panel)
  }

  @Builder
  private rawEditorSheet() {
    Column({ space: 12 }) {
      XopcSheetHeader({
        heading: this.rawDocTitle,
        onClose: (): void => { this.closeRawEditor(); }
      })
      TextArea({ text: this.rawDraft }).fontSize(13).lineHeight(20).fontColor(this.colors.foreground)
        .layoutWeight(1).width('100%').padding(12).borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.input)
        .onChange((val: string): void => { this.rawDraft = val; })
      Button($r('app.string.memory_save_raw')).width('100%').height(46).borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
        .enabled(!this.model.saving)
        .onClick((): void => {
          void this.model.saveRaw(this.rawDocId, this.rawDraft).then((ok: boolean): void => {
            if (ok) this.closeRawEditor();
          });
        })
    }.width('100%').height('100%').padding({ left: 20, right: 20, top: 12, bottom: 24 }).backgroundColor(this.colors.panel)
  }

  @Builder
  private sectionPage(section: string) {
    Column() {
      if (section === 'timeline') {
        this.timelinePage()
      } else if (section === 'settings') {
        this.settingsPage()
      } else {
        this.aboutPage()
      }
    }.width('100%').height('100%')
      .accessibilityLevel(section === this.sections[this.section] ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  private docErrorView() {
    Stack({ alignContent: Alignment.Top }) {
      Column({ space: 12 }) {
        Text(userErrorMessage(this.model.docError, 'collection')).fontSize(14).fontColor(this.colors.secondary)
        Button($r('app.string.refresh')).height(40)
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .borderRadius(this.colors.corner(20))
          .onClick((): void => {
            if (this.model.failedDocId) void this.model.openDoc(this.model.failedDocId);
          })
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 36 })
        .alignItems(HorizontalAlign.Center)

      XopcPageHeader({
        heading: $r('app.string.memory_heading_notebook'),
        showStaticTitle: true,
        backVisible: true,
        backId: 'about-you-back',
        onBack: (): void => { this.model.closeDoc(); }
      })
    }.width('100%').height('100%')
  }

  build() {
    NavDestination() {
      if (this.model.openedDoc) {
        this.docDetail(this.model.openedDoc)
      } else if (this.model.openingDocId) {
        XopcBrandLoading()
      } else if (this.model.failedDocId) {
        this.docErrorView()
      } else {
        Stack({ alignContent: Alignment.Top }) {
          Swiper(this.pager) {
            ForEach(this.sections, (section: string) => {
              this.sectionPage(section)
            }, (section: string): string => section)
          }.id('about-you-pager').index(this.section).loop(false).indicator(false).cachedCount(2)
            .duration(xopcPagerDuration(this.layout.reduceMotion))
            .disableSwipe(this.entrySheetOpen || this.createDocSheetOpen || this.rawSheetOpen || this.searchOpen)
            .onChange((index: number): void => { this.commitSection(index); })
            .width('100%').height('100%')

          if (this.searchOpen || this.model.query.trim().length > 0) {
            this.searchOverlay()
          }

          this.mainHeader()
          this.floatingUndoBar()
        }.width('100%').height('100%')
      }
    }.hideTitleBar(true).backgroundColor(this.colors.surface)
      .onBackPressed((): boolean => {
        if (this.model.openedDoc || this.model.openingDocId || this.model.failedDocId) {
          this.model.closeDoc();
          return true;
        }
        if (this.searchOpen || this.model.query.trim().length > 0) {
          this.closeSearch();
          return true;
        }
        return false;
      })
      .bindSheet($$this.entrySheetOpen, this.entryEditorSheet, xopcSheetOptions('medium'))
      .bindSheet($$this.createDocSheetOpen, this.createDocSheet, xopcSheetOptions('compact'))
      .bindSheet($$this.rawSheetOpen, this.rawEditorSheet, xopcSheetOptions('large'))
  }
}
