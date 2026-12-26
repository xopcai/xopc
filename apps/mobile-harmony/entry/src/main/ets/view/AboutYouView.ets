import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcSegmentedTabs } from './SegmentedTabs';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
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
  XOPC_BOTTOM_SEARCH_CLEARANCE_VP,
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcBrandLoading,
  XopcListSkeleton,
  XopcPageBottomSearchBar,
  XopcPageHeader,
  XopcSectionLabel,
  XopcSheetHeader
} from './MobileComponents';
import { userErrorMessage } from '../common/userError';

@ComponentV2
export struct XopcAboutYouView {
  @Param initialId: string = '';
  @Local colors: XopcThemeColors = appThemeColors;
  @Local model: XopcUserUnderstandingViewModel = new XopcUserUnderstandingViewModel();
  @Local section: number = 0;
  @Local layout: XopcLayoutState = layoutState;
  private pager: SwiperController = new SwiperController();
  private sections: string[] = ['about', 'timeline', 'settings'];

  @Local searchOpen: boolean = false;
  @Local quickInput: string = '';
  @Local showRawMarkdown: boolean = false;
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
  @Local createDocKind: string = 'project';
  @Local createDocTitle: string = '';
  @Local createDocSummary: string = '';

  @Event onExit: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  aboutToAppear(): void { void this.loadInitial(); }
  aboutToDisappear(): void { this.model.dispose(); }

  private async loadInitial(): Promise<void> {
    const key = appSettings.pageSelection('privacy-memory-v2', this.sections, 'about');
    this.section = Math.max(0, this.sections.indexOf(key));
    await this.model.refreshAll();
    if (this.initialId && this.initialId !== 'profile') {
      await this.model.openDoc(this.initialId);
    }
  }

  private collapseSearch(): void {
    if (this.searchOpen) this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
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
    const isTodo = this.entrySection.includes('待办') || this.entrySection.includes('承诺');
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
        checked: isTodo ? false : undefined,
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

  private openCreateDoc(kind: string): void {
    this.createDocKind = kind;
    this.createDocTitle = '';
    this.createDocSummary = '';
    this.createDocSheetOpen = true;
  }

  private async submitCreateDoc(): Promise<void> {
    const created = await this.model.createDoc(this.createDocKind, this.createDocTitle, this.createDocSummary);
    if (created) {
      this.createDocSheetOpen = false;
      this.showRawMarkdown = false;
      this.model.rawEditing = false;
    }
  }

  @Builder
  private mainHeader() {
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
      onBack: (): void => {
        if (this.searchOpen || this.model.query.trim().length > 0) this.closeSearch();
        else this.onExit();
      },
    })
  }

  @Builder
  private noticeBanner() {
    if (this.model.noticeText || this.model.noticeKind) {
      Row({ space: 10 }) {
        Text(this.model.noticeText || this.noticeKindLabel(this.model.noticeKind))
          .fontSize(13).fontColor(this.colors.foreground).layoutWeight(1)
        if (this.model.noticeRevertId) {
          Button($r('app.string.memory_undo')).height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
            .borderRadius(this.colors.corner(16))
            .onClick((): void => { void this.model.revertRevision(this.model.noticeRevertId); })
        }
        Button($r('app.string.close')).height(32).fontSize(12).fontColor(this.colors.secondary).backgroundColor(Color.Transparent)
          .onClick((): void => { this.model.clearNotice(); })
      }.width('100%').padding({ left: 14, right: 10, top: 8, bottom: 8 })
        .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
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
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else if (!this.model.query.trim()) {
          Text($r('app.string.memory_search_hint')).fontSize(14).fontColor(this.colors.secondary)
            .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else if (!this.model.searchHits.length) {
          Text($r('app.string.memory_search_empty')).fontSize(14).fontColor(this.colors.secondary)
            .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else {
          ForEach(this.model.searchHits, (hit: XopcMemorySearchHit) => {
            Button({ type: ButtonType.Normal }) {
              Column({ space: 6 }) {
                Row({ space: 8 }) {
                  Text(hit.docTitle).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                  Text(hit.sectionTitle).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%')
                Text(hit.cleanText).fontSize(15).lineHeight(22).fontColor(this.colors.foreground)
                  .width('100%').textAlign(TextAlign.Start).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%').padding(14).alignItems(HorizontalAlign.Start)
            }.width('100%').padding(0).borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
              .backgroundColor(this.colors.panel)
              .onClick((): void => {
                this.closeSearch();
                if (hit.docId === 'profile') this.selectSection('about');
                else void this.model.openDoc(hit.docId);
              })
          }, (hit: XopcMemorySearchHit): string => hit.docId + ':' + hit.entryKey)
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 12 })
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
      .backgroundColor(this.colors.surface)
  }

  @Builder
  private entryRow(docId: string, entry: XopcMemoryParsedEntry) {
    Row({ space: 10 }) {
      if (entry.checked === true || entry.checked === false) {
        Checkbox()
          .select(entry.checked)
          .onChange((checked: boolean): void => {
            if (checked === entry.checked) return;
            void this.model.patchDoc(docId, { action: 'toggle_check', entryKey: entry.entryKey, checked: checked });
          })
      }
      Column({ space: 4 }) {
        Text(entry.cleanText)
          .fontSize(15)
          .lineHeight(22)
          .fontColor(entry.checked ? this.colors.secondary : this.colors.foreground)
          .decoration({ type: entry.checked ? TextDecorationType.LineThrough : TextDecorationType.None })
          .width('100%')
        Row({ space: 8 }) {
          if (entry.pinned) {
            Text($r('app.string.memory_pinned')).fontSize(11).fontColor(this.colors.accent)
          }
          if (entry.isHardRule) {
            Text($r('app.string.memory_hard_rule')).fontSize(11).fontColor(this.colors.danger)
          }
          Text(this.originLabel(entry.origin)).fontSize(11).fontColor(this.colors.secondary)
          if (entry.entryDate) {
            Text(entry.entryDate).fontSize(11).fontColor(this.colors.tertiary)
          }
        }.width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        .onClick((): void => { this.openEditEntry(docId, entry); })
    }.width('100%').padding({ top: 10, bottom: 10 })
  }

  @Builder
  private sectionCard(docId: string, sec: XopcMemoryParsedSection) {
    Column({ space: 6 }) {
      Row() {
        Text(sec.title).fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
        if (sec.title !== '历史变更') {
          Button($r('app.string.memory_add_entry')).height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
            .onClick((): void => { this.openAddEntry(docId, sec.title); })
        }
      }.width('100%')
      if (sec.entries.length === 0) {
        Text($r('app.string.memory_section_empty')).fontSize(13).fontColor(this.colors.secondary).width('100%').padding({ top: 4, bottom: 4 })
      } else {
        ForEach(sec.entries, (entry: XopcMemoryParsedEntry) => {
          this.entryRow(docId, entry)
        }, (entry: XopcMemoryParsedEntry): string => entry.entryKey)
      }
    }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
  }

  @Builder
  private notebookRow(meta: XopcMemoryDocMeta) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Column({ space: 3 }) {
          Text(meta.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          if (meta.summary) {
            Text(meta.summary).fontSize(12).fontColor(this.colors.secondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text($r('app.string.memory_entry_count', meta.entryCount)).fontSize(12).fontColor(this.colors.secondary)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(14)
    }.width('100%').padding(0).borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
      .onClick((): void => {
        this.showRawMarkdown = false;
        this.model.rawEditing = false;
        void this.model.openDoc(meta.docId);
      })
  }

  @Builder
  private aboutPage() {
    Scroll() {
      Column({ space: 12 }) {
        this.noticeBanner()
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
          }.width('100%').padding(20).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Center)
        } else {
          // Natural portrait + one-line correction
          Column({ space: 10 }) {
            Text($r('app.string.memory_portrait_title')).fontSize(14).fontWeight(FontWeight.Bold).fontColor(this.colors.accent).width('100%')
            Text(this.model.profileDoc?.narrativeSummary || $r('app.string.memory_portrait_empty'))
              .fontSize(15).lineHeight(23).fontColor(this.colors.foreground).width('100%')
            Row({ space: 8 }) {
              TextInput({ text: this.quickInput, placeholder: $r('app.string.memory_quick_placeholder') })
                .layoutWeight(1).height(44).backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(14)).fontColor(this.colors.foreground)
                .onChange((val: string): void => { this.quickInput = val; })
              Button(this.model.saving ? $r('app.string.memory_updating') : $r('app.string.memory_update')).height(44)
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .borderRadius(this.colors.corner(14))
                .enabled(!this.model.saving && !!this.quickInput.trim())
                .onClick((): void => {
                  const text = this.quickInput.trim();
                  if (!text) return;
                  void this.model.quickCorrect(text).then((ok: boolean): void => {
                    if (ok) this.quickInput = '';
                  });
                })
            }.width('100%')
          }.width('100%').padding(16).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)

          // Core profile sections (with Markdown toggle)
          Row() {
            Text($r('app.string.memory_core_title')).fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
            Button(this.showRawMarkdown ? $r('app.string.memory_view_cards') : $r('app.string.memory_view_markdown')).height(34).fontSize(12)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(16))
              .onClick((): void => {
                if (!this.showRawMarkdown && this.model.profileDoc) {
                  this.rawDraft = this.model.profileDoc.rawMarkdown;
                }
                this.showRawMarkdown = !this.showRawMarkdown;
                this.model.rawEditing = this.showRawMarkdown;
              })
          }.width('100%').padding({ top: 4 })

          if (this.showRawMarkdown && this.model.profileDoc) {
            Column({ space: 10 }) {
              TextArea({ text: this.rawDraft }).fontSize(13).lineHeight(20).fontColor(this.colors.foreground)
                .height(260).width('100%').padding(12).borderRadius(this.colors.corner(14))
                .backgroundColor(this.colors.input)
                .onChange((val: string): void => { this.rawDraft = val; })
              Button($r('app.string.memory_save_raw')).width('100%').height(44).borderRadius(this.colors.corner(22))
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .enabled(!this.model.saving)
                .onClick((): void => { void this.model.saveRaw('profile', this.rawDraft); })
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          } else if (this.model.profileDoc) {
            ForEach(
              this.model.profileDoc.sections.filter(
                (sec: XopcMemoryParsedSection): boolean => sec.title !== 'AI 眼中的你' && sec.title.toLowerCase() !== 'about you',
              ),
              (sec: XopcMemoryParsedSection) => {
                this.sectionCard('profile', sec)
              },
              (sec: XopcMemoryParsedSection): string => sec.title,
            )
          }

          // My notebooks (1-tap drill-down)
          Row() {
            Text($r('app.string.memory_notebooks_title')).fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
            Button($r('app.string.memory_add_project')).height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
              .onClick((): void => { this.openCreateDoc('project'); })
            Button($r('app.string.memory_add_topic')).height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
              .onClick((): void => { this.openCreateDoc('topic'); })
          }.width('100%').padding({ top: 8 })

          if (this.model.tree && this.model.tree.projects.length > 0) {
            XopcSectionLabel({ heading: $r('app.string.memory_group_projects') })
            ForEach(this.model.tree.projects, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.topics.length > 0) {
            XopcSectionLabel({ heading: $r('app.string.memory_group_topics') })
            ForEach(this.model.tree.topics, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.agents.length > 0) {
            XopcSectionLabel({ heading: $r('app.string.memory_group_agents') })
            ForEach(this.model.tree.agents, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.journals.length > 0) {
            XopcSectionLabel({ heading: $r('app.string.memory_group_journals') })
            ForEach(this.model.tree.journals, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 12 })
        .alignItems(HorizontalAlign.Start)
    }.id('privacy-memory-overview').width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private timelinePage() {
    Scroll() {
      Column({ space: 10 }) {
        this.noticeBanner()
        if (this.model.tree?.lastDreamingSummary) {
          Column({ space: 4 }) {
            Text($r('app.string.memory_last_dreaming')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            Text(this.model.tree.lastDreamingSummary).fontSize(13).lineHeight(19).fontColor(this.colors.secondary)
          }.width('100%').padding(14).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Start)
        }
        if (this.model.loading && !this.model.revisionsLoaded) {
          XopcListSkeleton()
        } else if ((this.model.error || this.model.revisionsError) && !this.model.revisions.length) {
          Column({ space: 10 }) {
            Text(userErrorMessage(this.model.revisionsError || this.model.error, 'collection')).fontSize(14).fontColor(this.colors.secondary)
            Button($r('app.string.refresh')).height(38).onClick((): void => { void this.model.refreshAll(); })
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Center)
        } else if (!this.model.revisions.length) {
          Text($r('app.string.memory_timeline_empty'))
            .fontSize(14).lineHeight(22).fontColor(this.colors.secondary)
            .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else {
          ForEach(this.model.revisions, (rev: XopcMemoryRevision) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Text(this.actorLabel(rev.actor)).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                Text(rev.docTitle).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                if (!rev.revertedAt && rev.action !== 'revert') {
                  Button($r('app.string.memory_revert')).height(30).fontSize(12).fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(14))
                    .enabled(!this.model.saving)
                    .onClick((): void => { void this.model.revertRevision(rev.revisionId); })
                } else if (rev.revertedAt) {
                  Text($r('app.string.memory_reverted')).fontSize(11).fontColor(this.colors.tertiary)
                }
              }.width('100%')
              Text(rev.summary).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).width('100%')
              Column({ space: 4 }) {
                ForEach(this.diffLines(rev.diffUnified), (line: string, idx: number) => {
                  Text(line)
                    .fontSize(12)
                    .lineHeight(18)
                    .fontColor(line.startsWith('+') ? this.colors.success : this.colors.danger)
                    .width('100%')
                    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                    .borderRadius(this.colors.corner(8))
                    .backgroundColor(line.startsWith('+') ? this.colors.successSoft : this.colors.dangerSoft)
                }, (line: string, idx: number): string => rev.revisionId + '-' + idx.toString())
              }.width('100%')
              Text(new Date(rev.createdAt).toLocaleString()).fontSize(11).fontColor(this.colors.tertiary).width('100%')
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          }, (rev: XopcMemoryRevision): string => rev.revisionId)
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 12 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private settingsPage() {
    Scroll() {
      Column({ space: 12 }) {
        this.noticeBanner()
        if (this.model.loading && !this.model.settingsLoaded) {
          XopcListSkeleton()
        } else if ((this.model.error || this.model.settingsError) && !this.model.settingsLoaded) {
          Column({ space: 10 }) {
            Text(userErrorMessage(this.model.settingsError || this.model.error, 'collection')).fontSize(14).fontColor(this.colors.secondary)
            Button($r('app.string.refresh')).height(38).onClick((): void => { void this.model.refreshAll(); })
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Center)
        } else {
          Column({ space: 14 }) {
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text($r('app.string.memory_setting_enabled')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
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
            }.width('100%')

            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text($r('app.string.memory_setting_refs')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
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
            }.width('100%')

            Column({ space: 8 }) {
              Text($r('app.string.memory_setting_sensitive')).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).width('100%')
              XopcSegmentedTabs({
                options: [
                  { key: 'confirm', label: $r('app.string.memory_policy_confirm') },
                  { key: 'allow', label: $r('app.string.memory_policy_allow') },
                  { key: 'deny', label: $r('app.string.memory_policy_deny') }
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
            }.width('100%')
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        }

        // Dreaming consolidation
        Column({ space: 10 }) {
          Text($r('app.string.memory_dreaming_title')).fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
          Text(this.model.tree?.lastDreamingSummary || $r('app.string.memory_dreaming_desc'))
            .fontSize(13).lineHeight(20).fontColor(this.colors.secondary).width('100%')
          Button(this.model.consolidating ? $r('app.string.memory_consolidating') : $r('app.string.memory_consolidate_now')).width('100%').height(44)
            .borderRadius(this.colors.corner(22))
            .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
            .enabled(!this.model.consolidating)
            .onClick((): void => { void this.model.consolidate(); })
        }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

        if (this.model.tree) {
          Column({ space: 4 }) {
            Text($r('app.string.memory_storage_title')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            Text(this.model.tree.memoryDir).fontSize(12).fontColor(this.colors.tertiary)
            Text($r('app.string.memory_storage_summary', this.model.tree.totalEntries, this.model.tree.recentRevisionCount))
              .fontSize(12).fontColor(this.colors.secondary)
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Start)
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 12 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private docDetail(doc: XopcMemoryParsedDoc) {
    Stack({ alignContent: Alignment.Top }) {
      Scroll() {
        Column({ space: 12 }) {
          this.noticeBanner()
          if (this.model.error) {
            Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger)
              .width('100%').padding(12).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
          }
          Row({ space: 8 }) {
            Text(doc.frontmatter.summary || doc.relPath).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
            Button(this.showRawMarkdown ? $r('app.string.memory_view_cards') : $r('app.string.memory_view_markdown')).height(32).fontSize(12)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(16))
              .onClick((): void => {
                if (!this.showRawMarkdown) this.rawDraft = doc.rawMarkdown;
                this.showRawMarkdown = !this.showRawMarkdown;
                this.model.rawEditing = this.showRawMarkdown;
              })
          }.width('100%')

          if (this.showRawMarkdown) {
            Column({ space: 10 }) {
              TextArea({ text: this.rawDraft }).fontSize(13).lineHeight(20).fontColor(this.colors.foreground)
                .height(300).width('100%').padding(12).borderRadius(this.colors.corner(14))
                .backgroundColor(this.colors.input)
                .onChange((val: string): void => { this.rawDraft = val; })
              Button($r('app.string.memory_save_raw')).width('100%').height(44).borderRadius(this.colors.corner(22))
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .enabled(!this.model.saving)
                .onClick((): void => { void this.model.saveRaw(doc.docId, this.rawDraft); })
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          } else {
            ForEach(doc.sections, (sec: XopcMemoryParsedSection) => {
              this.sectionCard(doc.docId, sec)
            }, (sec: XopcMemoryParsedSection): string => sec.title)
          }

          Button($r('app.string.memory_delete_notebook')).width('100%').height(46).borderRadius(this.colors.corner(22))
            .backgroundColor(this.colors.dangerSoft).fontColor(this.colors.danger)
            .enabled(!this.model.saving)
            .onClick((): void => { void this.confirmDeleteDoc(doc); })
        }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 12 })
          .alignItems(HorizontalAlign.Start)
      }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)

      XopcPageHeader({
        heading: doc.frontmatter.title,
        showStaticTitle: true,
        backVisible: true,
        onBack: (): void => { this.showRawMarkdown = false; this.model.closeDoc(); }
      })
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
        .height(140).width('100%').padding(12).borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
        .onChange((val: string): void => { this.entryText = val; })
      Row({ space: 12 }) {
        Text($r('app.string.memory_toggle_pinned')).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.entryPinned })
          .onChange((val: boolean): void => { this.entryPinned = val; })
      }.width('100%')
      Row({ space: 12 }) {
        Text($r('app.string.memory_toggle_hard_rule')).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.entryHardRule })
          .onChange((val: boolean): void => { this.entryHardRule = val; })
      }.width('100%')
      Blank().layoutWeight(1)
      Row({ space: 10 }) {
        if (this.entryKey) {
          Button($r('app.string.delete')).layoutWeight(1).height(46).borderRadius(this.colors.corner(22))
            .backgroundColor(this.colors.dangerSoft).fontColor(this.colors.danger)
            .enabled(!this.model.saving)
            .onClick((): void => { void this.confirmDeleteEntry(); })
        }
        Button($r('app.string.save')).layoutWeight(2).height(46).borderRadius(this.colors.corner(22))
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.model.saving && !!this.entryText.trim())
          .onClick((): void => { void this.submitEntrySheet(); })
      }.width('100%')
    }.width('100%').height('100%').padding({ left: 20, right: 20, top: 12, bottom: 24 }).backgroundColor(this.colors.panel)
  }

  @Builder
  private createDocSheet() {
    Column({ space: 14 }) {
      XopcSheetHeader({
        heading: this.createDocKind === 'project' ? $r('app.string.memory_new_project') : $r('app.string.memory_new_topic'),
        onClose: (): void => { this.createDocSheetOpen = false; }
      })
      if (this.model.error) {
        Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger).width('100%')
      }
      TextInput({ text: this.createDocTitle, placeholder: this.createDocKind === 'project' ? $r('app.string.memory_project_name') : $r('app.string.memory_topic_name') })
        .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
        .onChange((val: string): void => { this.createDocTitle = val; })
      TextInput({ text: this.createDocSummary, placeholder: $r('app.string.memory_summary_optional') })
        .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
        .onChange((val: string): void => { this.createDocSummary = val; })
      Blank().layoutWeight(1)
      Button($r('app.string.memory_create')).width('100%').height(46).borderRadius(this.colors.corner(22))
        .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
        .enabled(!this.model.saving && !!this.createDocTitle.trim())
        .onClick((): void => { void this.submitCreateDoc(); })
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
        onBack: (): void => { this.showRawMarkdown = false; this.model.closeDoc(); }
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
            .disableSwipe(this.entrySheetOpen || this.createDocSheetOpen || this.searchOpen)
            .onChange((index: number): void => { this.commitSection(index); })
            .width('100%').height('100%')

          if (this.searchOpen || this.model.query.trim().length > 0) {
            this.searchOverlay()
          }

          Column() {
            this.mainHeader()
          }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)

          Column() {
            XopcPageBottomSearchBar({
              searchLabel: $r('app.string.memory_search_placeholder'),
              expanded: this.searchOpen,
              query: this.model.query,
              maxLength: 100,
              openId: 'about-you-search-open',
              inputId: 'about-you-search',
              clearId: 'about-you-search-clear',
              closeId: 'about-you-search-open-close',
              onOpen: (): void => { this.searchOpen = true; },
              onChange: (query: string): void => { this.model.search(query); },
              onSubmit: (): void => { this.getUIContext().getFocusController().clearFocus(); },
              onCollapse: (): void => { this.collapseSearch(); },
              onClose: (): void => { this.closeSearch(); },
            })
          }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
        }.width('100%').height('100%')
      }
    }.hideTitleBar(true).backgroundColor(this.colors.surface)
      .onBackPressed((): boolean => {
        if (this.model.openedDoc || this.model.openingDocId || this.model.failedDocId) {
          this.showRawMarkdown = false;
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
      .bindSheet($$this.createDocSheetOpen, this.createDocSheet, xopcSheetOptions('medium'))
  }
}
