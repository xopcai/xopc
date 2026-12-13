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
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcBrandLoading,
  XopcListSkeleton,
  XopcPageHeader,
  XopcPageSearchField,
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

  private originLabel(origin: string): string {
    switch (origin) {
      case 'explicit': return '明确告知';
      case 'learned': return '对话习得';
      case 'verified': return '验证通过';
      case 'manual': return '手动编辑';
      case 'migrated': return '已迁移';
      default: return origin;
    }
  }

  private actorLabel(actor: string): string {
    switch (actor) {
      case 'user': return '你的修改';
      case 'agent_tool': return '对话中记住';
      case 'background_learn': return '自动学习';
      case 'dreaming': return '记忆整理';
      case 'external_edit': return '外部编辑器';
      case 'migration': return '迁移';
      default: return actor;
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
        action: 'update',
        entryKey: this.entryKey,
        content: content,
        pinned: this.entryPinned,
        isHardRule: this.entryHardRule,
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
      title: '删除这条记忆？',
      message: '删除后可在「动态」中一键还原。',
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await this.model.patchDoc(this.entryDocId, { action: 'delete', entryKey: this.entryKey });
    if (ok) this.entrySheetOpen = false;
  }

  private async confirmDeleteDoc(doc: XopcMemoryParsedDoc): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: '删除记忆本「' + doc.frontmatter.title + '」？',
      message: '文件将被移入回收归档，可在动态中查看记录。',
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
    }
  }

  @Builder
  private mainHeader() {
    XopcPageHeader({
      heading: this.section === 0 ? '关于你' : this.section === 1 ? '记忆动态' : '隐私与设置',
      titleOptions: [
        { key: 'about', label: '关于你', id: 'about-you-tab-about' },
        { key: 'timeline', label: '动态', id: 'about-you-tab-timeline' },
        { key: 'settings', label: '设置', id: 'about-you-tab-settings' }
      ],
      selectedTitle: this.sections[this.section],
      titleMenuId: 'about-you-menu',
      onSelectTitle: (key: string): void => { this.selectSection(key); },
      backVisible: true,
      onBack: (): void => { if (this.searchOpen) this.closeSearch(); else this.onExit(); },
      searchId: 'about-you-search-open',
      searchOpen: this.searchOpen,
      onSearch: (): void => { if (this.searchOpen) this.closeSearch(); else this.searchOpen = true; }
    })
  }

  @Builder
  private noticeBanner() {
    if (this.model.noticeText) {
      Row({ space: 10 }) {
        Text(this.model.noticeText).fontSize(13).fontColor(this.colors.foreground).layoutWeight(1)
        if (this.model.noticeRevertId) {
          Button('撤销').height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
            .borderRadius(this.colors.corner(16))
            .onClick((): void => { void this.model.revertRevision(this.model.noticeRevertId); })
        }
        Button('关闭').height(32).fontSize(12).fontColor(this.colors.secondary).backgroundColor(Color.Transparent)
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
        } else if (!this.model.query.trim()) {
          Text('输入关键词，跨所有记忆本全文搜索。').fontSize(14).fontColor(this.colors.secondary)
            .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else if (!this.model.searchHits.length) {
          Text('没有找到相关记忆').fontSize(14).fontColor(this.colors.secondary)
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
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 60, bottom: 28 })
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
      .backgroundColor(this.colors.surface)
  }

  @Builder
  private entryRow(docId: string, entry: XopcMemoryParsedEntry) {
    Row({ space: 10 }) {
      if (entry.checked !== undefined) {
        Checkbox()
          .select(entry.checked)
          .onChange((checked: boolean): void => {
            void this.model.patchDoc(docId, { action: 'toggle', entryKey: entry.entryKey, checked: checked });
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
            Text('置顶').fontSize(11).fontColor(this.colors.accent)
          }
          if (entry.isHardRule) {
            Text('铁律').fontSize(11).fontColor(this.colors.danger)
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
        Button('+ 添加').height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
          .onClick((): void => { this.openAddEntry(docId, sec.title); })
      }.width('100%')
      if (sec.entries.length === 0) {
        Text('暂无记录，点击右上角添加。').fontSize(13).fontColor(this.colors.secondary).width('100%').padding({ top: 4, bottom: 4 })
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
        Text(meta.entryCount.toString() + ' 条').fontSize(12).fontColor(this.colors.secondary)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(14)
    }.width('100%').padding(0).borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
      .onClick((): void => {
        this.showRawMarkdown = false;
        void this.model.openDoc(meta.docId);
      })
  }

  @Builder
  private aboutPage() {
    Scroll() {
      Column({ space: 12 }) {
        this.noticeBanner()
        if (this.model.loading && !this.model.profileDoc) {
          XopcListSkeleton()
        } else {
          // "AI 眼中的你" natural portrait + one-line correction
          Column({ space: 10 }) {
            Text('AI 眼中的你').fontSize(14).fontWeight(FontWeight.Bold).fontColor(this.colors.accent).width('100%')
            Text(this.model.profileDoc?.narrativeSummary || '我还在逐步了解你。你可以在下方用一句话告诉我你的偏好、工作重点或约束。')
              .fontSize(15).lineHeight(23).fontColor(this.colors.foreground).width('100%')
            Row({ space: 8 }) {
              TextInput({ text: this.quickInput, placeholder: '一句话告诉 AI 记住或纠正，如“回答先给结论”' })
                .layoutWeight(1).height(44).backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(14)).fontColor(this.colors.foreground)
                .onChange((val: string): void => { this.quickInput = val; })
              Button(this.model.saving ? '更新中' : '更新').height(44)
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
            Text('核心记忆').fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
            Button(this.showRawMarkdown ? '卡片视图' : 'Markdown 源码').height(34).fontSize(12)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(16))
              .onClick((): void => {
                if (!this.showRawMarkdown && this.model.profileDoc) {
                  this.rawDraft = this.model.profileDoc.rawMarkdown;
                }
                this.showRawMarkdown = !this.showRawMarkdown;
              })
          }.width('100%').padding({ top: 4 })

          if (this.showRawMarkdown && this.model.profileDoc) {
            Column({ space: 10 }) {
              TextArea({ text: this.rawDraft }).fontSize(13).lineHeight(20).fontColor(this.colors.foreground)
                .height(260).width('100%').padding(12).borderRadius(this.colors.corner(14))
                .backgroundColor(this.colors.input)
                .onChange((val: string): void => { this.rawDraft = val; })
              Button('保存源码').width('100%').height(44).borderRadius(this.colors.corner(22))
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .enabled(!this.model.saving)
                .onClick((): void => { void this.model.saveRaw('profile', this.rawDraft); })
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          } else if (this.model.profileDoc) {
            ForEach(this.model.profileDoc.sections, (sec: XopcMemoryParsedSection) => {
              this.sectionCard('profile', sec)
            }, (sec: XopcMemoryParsedSection): string => sec.title)
          }

          // My notebooks (1-tap drill-down)
          Row() {
            Text('我的记忆本').fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
            Button('+ 项目').height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
              .onClick((): void => { this.openCreateDoc('project'); })
            Button('+ 主题').height(32).fontSize(12).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
              .onClick((): void => { this.openCreateDoc('topic'); })
          }.width('100%').padding({ top: 8 })

          if (this.model.tree && this.model.tree.projects.length > 0) {
            XopcSectionLabel({ heading: '项目记忆' })
            ForEach(this.model.tree.projects, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.topics.length > 0) {
            XopcSectionLabel({ heading: '主题笔记' })
            ForEach(this.model.tree.topics, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.agents.length > 0) {
            XopcSectionLabel({ heading: '助手专属记忆' })
            ForEach(this.model.tree.agents, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
          if (this.model.tree && this.model.tree.journals.length > 0) {
            XopcSectionLabel({ heading: '近期日志' })
            ForEach(this.model.tree.journals, (doc: XopcMemoryDocMeta) => {
              this.notebookRow(doc)
            }, (doc: XopcMemoryDocMeta): string => doc.docId)
          }
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 32 })
        .alignItems(HorizontalAlign.Start)
    }.id('privacy-memory-overview').width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private timelinePage() {
    Scroll() {
      Column({ space: 10 }) {
        this.noticeBanner()
        if (this.model.loading && !this.model.revisions.length) {
          XopcListSkeleton()
        } else if (!this.model.revisions.length) {
          Text('还没有记忆变更记录。当你对话、手动编辑或运行记忆整理后，变更会出现在这里。')
            .fontSize(14).lineHeight(22).fontColor(this.colors.secondary)
            .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        } else {
          ForEach(this.model.revisions, (rev: XopcMemoryRevision) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Text(this.actorLabel(rev.actor)).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                Text(rev.docTitle).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                if (!rev.revertedAt) {
                  Button('还原').height(30).fontSize(12).fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(14))
                    .enabled(!this.model.saving)
                    .onClick((): void => { void this.model.revertRevision(rev.revisionId); })
                } else {
                  Text('已还原').fontSize(11).fontColor(this.colors.tertiary)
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
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 32 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private settingsPage() {
    Scroll() {
      Column({ space: 12 }) {
        this.noticeBanner()
        Column({ space: 14 }) {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text('启用记忆').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text('允许 AI 记住你的长期偏好与项目上下文').fontSize(12).fontColor(this.colors.secondary)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Toggle({ type: ToggleType.Switch, isOn: this.model.settings.memoryEnabled })
              .onChange((isOn: boolean): void => {
                void this.model.updateSettings({
                  memoryEnabled: isOn,
                  showMemoryReferences: this.model.settings.showMemoryReferences,
                  sensitiveWritePolicy: this.model.settings.sensitiveWritePolicy,
                });
              })
          }.width('100%')

          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text('显示记忆引用').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text('在对话回复下方展示参考过的记忆条目').fontSize(12).fontColor(this.colors.secondary)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Toggle({ type: ToggleType.Switch, isOn: this.model.settings.showMemoryReferences })
              .onChange((isOn: boolean): void => {
                void this.model.updateSettings({
                  memoryEnabled: this.model.settings.memoryEnabled,
                  showMemoryReferences: isOn,
                  sensitiveWritePolicy: this.model.settings.sensitiveWritePolicy,
                });
              })
          }.width('100%')

          Column({ space: 8 }) {
            Text('敏感信息写入策略').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).width('100%')
            XopcSegmentedTabs({
              options: [
                { key: 'confirm', label: '先问我' },
                { key: 'allow', label: '允许' },
                { key: 'deny', label: '禁止' }
              ],
              selectedKey: this.model.settings.sensitiveWritePolicy,
              onSelect: (key: string): void => {
                void this.model.updateSettings({
                  memoryEnabled: this.model.settings.memoryEnabled,
                  showMemoryReferences: this.model.settings.showMemoryReferences,
                  sensitiveWritePolicy: key,
                });
              }
            })
          }.width('100%')
        }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

        // Dreaming consolidation
        Column({ space: 10 }) {
          Text('记忆整理（Dreaming）').fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
          Text(this.model.tree?.lastDreamingSummary || '自动去重、归档陈旧条目并刷新核心画像。')
            .fontSize(13).lineHeight(20).fontColor(this.colors.secondary).width('100%')
          Button(this.model.consolidating ? '整理中…' : '立即整理').width('100%').height(44)
            .borderRadius(this.colors.corner(22))
            .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
            .enabled(!this.model.consolidating)
            .onClick((): void => { void this.model.consolidate(); })
        }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

        if (this.model.tree) {
          Column({ space: 4 }) {
            Text('本地 Markdown 存储').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            Text(this.model.tree.memoryDir).fontSize(12).fontColor(this.colors.tertiary)
            Text('共 ' + this.model.tree.totalEntries.toString() + ' 条记忆 · 近期变更 ' + this.model.tree.recentRevisionCount.toString() + ' 次')
              .fontSize(12).fontColor(this.colors.secondary)
          }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            .alignItems(HorizontalAlign.Start)
        }
      }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 32 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
  }

  @Builder
  private docDetail(doc: XopcMemoryParsedDoc) {
    Stack({ alignContent: Alignment.Top }) {
      Scroll() {
        Column({ space: 12 }) {
          this.noticeBanner()
          Row({ space: 8 }) {
            Text(doc.frontmatter.summary || doc.relPath).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
            Button(this.showRawMarkdown ? '卡片视图' : 'Markdown').height(32).fontSize(12)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(16))
              .onClick((): void => {
                if (!this.showRawMarkdown) this.rawDraft = doc.rawMarkdown;
                this.showRawMarkdown = !this.showRawMarkdown;
              })
          }.width('100%')

          if (this.showRawMarkdown) {
            Column({ space: 10 }) {
              TextArea({ text: this.rawDraft }).fontSize(13).lineHeight(20).fontColor(this.colors.foreground)
                .height(300).width('100%').padding(12).borderRadius(this.colors.corner(14))
                .backgroundColor(this.colors.input)
                .onChange((val: string): void => { this.rawDraft = val; })
              Button('保存源码').width('100%').height(44).borderRadius(this.colors.corner(22))
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .enabled(!this.model.saving)
                .onClick((): void => { void this.model.saveRaw(doc.docId, this.rawDraft); })
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          } else {
            ForEach(doc.sections, (sec: XopcMemoryParsedSection) => {
              this.sectionCard(doc.docId, sec)
            }, (sec: XopcMemoryParsedSection): string => sec.title)
          }

          Button('删除此记忆本').width('100%').height(46).borderRadius(this.colors.corner(22))
            .backgroundColor(this.colors.dangerSoft).fontColor(this.colors.danger)
            .enabled(!this.model.saving)
            .onClick((): void => { void this.confirmDeleteDoc(doc); })
        }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 32 })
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
        heading: this.entryKey ? '编辑记忆' : '添加到「' + this.entrySection + '」',
        onClose: (): void => { this.entrySheetOpen = false; }
      })
      TextArea({ text: this.entryText, placeholder: '输入记忆内容…' })
        .height(140).width('100%').padding(12).borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
        .onChange((val: string): void => { this.entryText = val; })
      Row({ space: 12 }) {
        Text('置顶（永不衰减）').fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.entryPinned })
          .onChange((val: boolean): void => { this.entryPinned = val; })
      }.width('100%')
      Row({ space: 12 }) {
        Text('标记为硬规则').fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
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
        heading: this.createDocKind === 'project' ? '新建项目记忆' : '新建主题笔记',
        onClose: (): void => { this.createDocSheetOpen = false; }
      })
      TextInput({ text: this.createDocTitle, placeholder: this.createDocKind === 'project' ? '项目名称' : '主题名称' })
        .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
        .onChange((val: string): void => { this.createDocTitle = val; })
      TextInput({ text: this.createDocSummary, placeholder: '一句话摘要（可选）' })
        .height(48).width('100%').backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
        .onChange((val: string): void => { this.createDocSummary = val; })
      Blank().layoutWeight(1)
      Button('创建').width('100%').height(46).borderRadius(this.colors.corner(22))
        .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
        .enabled(!this.model.saving && !!this.createDocTitle.trim())
        .onClick((): void => { void this.submitCreateDoc(); })
    }.width('100%').height('100%').padding({ left: 20, right: 20, top: 12, bottom: 24 }).backgroundColor(this.colors.panel)
  }

  @Builder
  private sectionPage(section: string) {
    Column() {
      if (this.model.error) {
        Row({ space: 8 }) {
          Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
          Button($r('app.string.refresh')).height(40).onClick((): void => { void this.model.refreshAll(); })
        }.width('100%').padding({ left: 20, right: 20, top: XOPC_PAGE_HEADER_HEIGHT_VP + 4 })
      }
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

  build() {
    NavDestination() {
      if (this.model.openedDoc) {
        this.docDetail(this.model.openedDoc)
      } else if (this.model.openingDocId) {
        XopcBrandLoading()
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

          if (this.searchOpen) {
            this.searchOverlay()
          }

          Column() {
            this.mainHeader()
            if (this.searchOpen) {
              XopcPageSearchField({
                text: this.model.query,
                placeholder: '搜索所有记忆本…',
                searchId: 'about-you-search',
                onChange: (query: string): void => { this.model.search(query); },
                onSubmit: (): void => { this.getUIContext().getFocusController().clearFocus(); }
              }).margin({ left: 20, right: 20, bottom: 8 }).hitTestBehavior(HitTestMode.Default)
            }
          }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
        }.width('100%').height('100%')
      }
    }.hideTitleBar(true).backgroundColor(this.colors.surface)
      .onBackPressed((): boolean => {
        if (this.model.openedDoc || this.model.openingDocId) {
          this.showRawMarkdown = false;
          this.model.closeDoc();
          return true;
        }
        if (this.searchOpen) {
          this.closeSearch();
          return true;
        }
        return false;
      })
      .bindSheet($$this.entrySheetOpen, this.entryEditorSheet, xopcSheetOptions('medium'))
      .bindSheet($$this.createDocSheetOpen, this.createDocSheet, xopcSheetOptions('medium'))
  }
}
