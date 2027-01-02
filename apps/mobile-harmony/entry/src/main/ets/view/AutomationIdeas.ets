import { xopcSheetOptions } from '../common/dialogActions';
import { selectAutomationIdeaBatch } from '../common/automationIdeasProtocol';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  XopcAutomationIdea,
  XopcAutomationIdeaCapability,
  XopcAutomationIdeaCategory,
  XopcAutomationIdeasResponse,
} from '../model/automationIdeas';
import { automationIdeasService } from '../service/automationIdeasService';
import { appSettings } from '../service/settings';

interface AutomationStarterItem {
  id: string;
  title: Resource;
  prompt: Resource;
  symbol: Resource;
}

function automationStarterCatalog(projectScoped: boolean): AutomationStarterItem[] {
  return [
    {
      id: 'morning',
      title: $r('app.string.automation_idea_morning'),
      prompt: $r('app.string.automation_idea_morning_prompt'),
      symbol: $r('sys.symbol.sun_max'),
    },
    {
      id: 'weekly',
      title: $r('app.string.automation_idea_weekly'),
      prompt: $r('app.string.automation_idea_weekly_prompt'),
      symbol: $r('sys.symbol.doc_text'),
    },
    {
      id: 'project',
      title: $r('app.string.automation_idea_project'),
      prompt: projectScoped
        ? $r('app.string.automation_idea_current_project_prompt')
        : $r('app.string.automation_idea_project_prompt'),
      symbol: $r('sys.symbol.folder'),
    },
    {
      id: 'reminder',
      title: $r('app.string.automation_idea_reminder'),
      prompt: $r('app.string.automation_idea_reminder_prompt'),
      symbol: $r('sys.symbol.bell'),
    },
  ];
}

function symbolForIdeaIcon(icon: string): Resource {
  switch (icon) {
    case 'sun': return $r('sys.symbol.sun_max');
    case 'clock': return $r('sys.symbol.clock');
    case 'list': return $r('sys.symbol.doc_text');
    case 'folder': return $r('sys.symbol.folder');
    case 'bell': return $r('sys.symbol.bell');
    default: return $r('sys.symbol.wand_and_stars');
  }
}

@ComponentV2
export struct XopcAutomationStarters {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param projectScoped: boolean = false;
  @Param projectId: string = '';
  @Param refreshRevision: number = 0;
  @Param showHeading: boolean = true;
  @Event onChoose: (prompt: string) => void = (_prompt: string): void => {};
  @Event onActivated: () => void = (): void => {};

  @Local liveResponse: XopcAutomationIdeasResponse | undefined = undefined;
  @Local batchIndex: number = 0;
  @Local dismissedList: string[] = [];
  @Local storeSheetOpen: boolean = false;
  @Local selectedCategory: string = 'all';
  @Local storeSearch: string = '';
  @Local refreshing: boolean = false;

  @Local quickIdea: XopcAutomationIdea | undefined = undefined;
  @Local pendingQuickIdea: XopcAutomationIdea | undefined = undefined;
  @Local quickSheetOpen: boolean = false;
  @Local draftName: string = '';
  @Local draftCron: string = '';
  @Local draftInstruction: string = '';
  @Local activating: boolean = false;
  @Local activateError: string = '';

  private isZh(): boolean {
    const lang = appSettings.effectiveLanguage();
    return lang.toLowerCase().startsWith('zh');
  }

  private dismissedSet(): Set<string> {
    return new Set<string>(this.dismissedList);
  }

  aboutToAppear(): void {
    void this.loadRemote(false);
  }

  @Monitor('refreshRevision', 'projectId')
  onScopeOrRevisionChanged(): void {
    void this.loadRemote(false);
  }

  private async loadRemote(forceRefresh: boolean): Promise<void> {
    if (forceRefresh) this.refreshing = true;
    try {
      const lang = this.isZh() ? 'zh' : 'en';
      const fetched = forceRefresh
        ? await automationIdeasService.refresh(lang, this.projectId, 3)
        : await automationIdeasService.load(lang, this.projectId, 3);
      this.liveResponse = fetched;
      if (forceRefresh) {
        this.dismissedList = [];
        this.batchIndex = 0;
      }
    } catch (_err) {
      // Keep local fallback catalog when offline or on older gateways.
    } finally {
      if (forceRefresh) this.refreshing = false;
    }
  }

  private resolvePrompt(prompt: Resource): string {
    try {
      return this.getUIContext().getHostContext()?.resourceManager.getStringSync(prompt.id) ?? '';
    } catch (_err) {
      return '';
    }
  }

  private visibleLiveIdeas(): XopcAutomationIdea[] {
    return selectAutomationIdeaBatch(this.liveResponse, this.dismissedSet(), this.batchIndex, 3);
  }

  private filteredCatalogIdeas(): XopcAutomationIdea[] {
    if (!this.liveResponse) return [];
    const dismissed = this.dismissedSet();
    const query = this.storeSearch.trim().toLowerCase();
    return this.liveResponse.catalog.filter((item: XopcAutomationIdea): boolean => {
      if (dismissed.has(item.id)) return false;
      if (this.selectedCategory !== 'all' && item.category !== this.selectedCategory) return false;
      if (!query) return true;
      return item.title.toLowerCase().includes(query)
        || item.summary.toLowerCase().includes(query)
        || (item.reason ?? '').toLowerCase().includes(query);
    });
  }

  private selectLiveIdea(item: XopcAutomationIdea): void {
    if (item.activationMode === 'quick_create' && item.draft) {
      this.quickIdea = item;
      this.draftName = item.draft.name;
      this.draftCron = item.draft.cron;
      this.draftInstruction = item.draft.instruction;
      this.activateError = '';
      this.quickSheetOpen = true;
      return;
    }
    this.onChoose(item.prompt);
  }

  private hideIdea(item: XopcAutomationIdea): void {
    if (!this.dismissedList.includes(item.id)) {
      this.dismissedList = this.dismissedList.concat([item.id]);
    }
    void automationIdeasService.submitFeedback(item.id, item.intentKey, 'dismiss').catch((): void => {});
  }

  private async submitQuickEnable(): Promise<void> {
    const target = this.quickIdea;
    if (!target || this.activating) return;
    if (!this.draftName.trim() || !this.draftCron.trim() || !this.draftInstruction.trim()) return;
    this.activating = true;
    this.activateError = '';
    try {
      await automationIdeasService.activate(
        target.id,
        target.intentKey,
        this.draftName.trim(),
        target.draft?.description,
        this.draftCron.trim(),
        target.draft?.tz,
        this.draftInstruction.trim(),
        target.draft?.projectId ?? (this.projectId || undefined),
      );
      if (!this.dismissedList.includes(target.id)) {
        this.dismissedList = this.dismissedList.concat([target.id]);
      }
      this.quickSheetOpen = false;
      this.quickIdea = undefined;
      this.onActivated();
      void this.loadRemote(false);
    } catch (err) {
      this.activateError = (err as Error).message || (this.isZh() ? '启用失败，请检查 Cron 表达式' : 'Failed to enable');
    } finally {
      this.activating = false;
    }
  }

  @Builder
  private quickEnableSheet(): void {
    Column({ space: 12 }) {
      Row() {
        Text(this.isZh() ? '快速开启定时任务' : 'Quick Enable')
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .layoutWeight(1)
        Button(this.isZh() ? '取消' : 'Cancel', { type: ButtonType.Normal })
          .backgroundColor(Color.Transparent)
          .fontColor(this.colors.secondary)
          .onClick((): void => { this.quickSheetOpen = false; })
      }.width('100%')

      if (this.quickIdea?.reason) {
        Text(this.quickIdea.reason)
          .fontSize(12)
          .fontColor(this.colors.chat.action)
          .width('100%')
      }

      TextInput({ text: this.draftName, placeholder: this.isZh() ? '任务名称' : 'Name' })
        .width('100%')
        .onChange((val: string): void => { this.draftName = val; })

      TextInput({ text: this.draftCron, placeholder: '30 8 * * *' })
        .width('100%')
        .onChange((val: string): void => { this.draftCron = val; })

      TextArea({ text: this.draftInstruction, placeholder: this.isZh() ? '执行指令' : 'Instruction' })
        .width('100%')
        .height(100)
        .onChange((val: string): void => { this.draftInstruction = val; })

      if (this.activateError) {
        Text(this.activateError).fontSize(12).fontColor(this.colors.danger).width('100%')
      }

      Row({ space: 10 }) {
        Button(this.isZh() ? '和 Ada 聊着改' : 'Customize in chat', { type: ButtonType.Normal })
          .layoutWeight(1)
          .height(42)
          .backgroundColor(this.colors.panel)
          .fontColor(this.colors.foreground)
          .borderRadius(12)
          .onClick((): void => {
            const prompt = this.quickIdea?.prompt ?? '';
            this.quickSheetOpen = false;
            if (prompt) this.onChoose(prompt);
          })
        Button(this.isZh() ? '立即开启' : 'Enable', { type: ButtonType.Normal })
          .layoutWeight(1)
          .height(42)
          .backgroundColor(this.colors.chat.action)
          .fontColor(this.colors.chat.onAction)
          .borderRadius(12)
          .enabled(!this.activating)
          .onClick((): void => { void this.submitQuickEnable(); })
      }.width('100%')
    }
      .width('100%')
      .padding({ left: 18, right: 18, top: 18, bottom: 24 })
  }

  @Builder
  private ideasCatalogSheet(): void {
    Column({ space: 12 }) {
      Row() {
        Text(this.isZh() ? '自动化灵感' : 'Automation Ideas')
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .layoutWeight(1)
        Button(this.isZh() ? '刷新' : 'Refresh', { type: ButtonType.Normal })
          .backgroundColor(Color.Transparent)
          .fontColor(this.colors.chat.action)
          .enabled(!this.refreshing)
          .onClick((): void => { void this.loadRemote(true); })
        Button(this.isZh() ? '关闭' : 'Close', { type: ButtonType.Normal })
          .backgroundColor(Color.Transparent)
          .fontColor(this.colors.secondary)
          .onClick((): void => { this.storeSheetOpen = false; })
      }.width('100%')

      TextInput({ text: this.storeSearch, placeholder: this.isZh() ? '搜索灵感场景…' : 'Search ideas…' })
        .width('100%')
        .onChange((val: string): void => { this.storeSearch = val; })

      Scroll() {
        Row({ space: 8 }) {
          Button(this.isZh() ? '全部' : 'All', { type: ButtonType.Normal })
            .height(30)
            .fontSize(12)
            .padding({ left: 12, right: 12 })
            .borderRadius(15)
            .backgroundColor(this.selectedCategory === 'all' ? this.colors.chat.action : this.colors.panel)
            .fontColor(this.selectedCategory === 'all' ? this.colors.chat.onAction : this.colors.secondary)
            .onClick((): void => { this.selectedCategory = 'all'; })
          ForEach(this.liveResponse?.categories ?? [], (cat: XopcAutomationIdeaCategory) => {
            Button(cat.label + ' (' + String(cat.count) + ')', { type: ButtonType.Normal })
              .height(30)
              .fontSize(12)
              .padding({ left: 12, right: 12 })
              .borderRadius(15)
              .backgroundColor(this.selectedCategory === cat.id ? this.colors.chat.action : this.colors.panel)
              .fontColor(this.selectedCategory === cat.id ? this.colors.chat.onAction : this.colors.secondary)
              .onClick((): void => { this.selectedCategory = cat.id; })
          }, (cat: XopcAutomationIdeaCategory): string => cat.id)
        }
      }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')

      List({ space: 10 }) {
        ForEach(this.filteredCatalogIdeas(), (item: XopcAutomationIdea) => {
          ListItem() {
            Column({ space: 6 }) {
              Row({ space: 8 }) {
                SymbolGlyph(symbolForIdeaIcon(item.icon))
                  .fontSize(16)
                  .fontColor([this.colors.chat.action])
                Text(item.title)
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .layoutWeight(1)
              }.width('100%')
              Text(item.summary)
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
              if (item.reason) {
                Text(item.reason)
                  .fontSize(11)
                  .fontColor(this.colors.chat.action)
                  .width('100%')
              }
              Row({ space: 8 }) {
                Text(
                  item.requiredCapabilities.some((cap: XopcAutomationIdeaCapability): boolean => !cap.connected)
                    ? (this.isZh() ? '需要：' : 'Requires: ') + item.requiredCapabilities
                      .filter((cap: XopcAutomationIdeaCapability): boolean => !cap.connected)
                      .map((cap: XopcAutomationIdeaCapability): string => cap.label)
                      .join(' / ')
                    : item.cadenceLabel,
                )
                  .fontSize(11)
                  .fontColor(this.colors.tertiary)
                  .layoutWeight(1)
                Button(this.isZh() ? '隐藏' : 'Hide', { type: ButtonType.Normal })
                  .height(28)
                  .fontSize(12)
                  .backgroundColor(Color.Transparent)
                  .fontColor(this.colors.secondary)
                  .onClick((): void => { this.hideIdea(item); })
                Button(
                  item.activationMode === 'connect_capability'
                    ? (this.isZh() ? '去配置' : 'Setup')
                    : (item.activationMode === 'quick_create' && item.draft
                      ? (this.isZh() ? '启用' : 'Enable')
                      : (this.isZh() ? '定制' : 'Customize')),
                  { type: ButtonType.Normal },
                )
                  .height(28)
                  .fontSize(12)
                  .padding({ left: 12, right: 12 })
                  .borderRadius(14)
                  .backgroundColor(this.colors.chat.action)
                  .fontColor(this.colors.chat.onAction)
                  .onClick((): void => {
                    if (item.activationMode === 'quick_create' && item.draft) {
                      this.pendingQuickIdea = item;
                      this.storeSheetOpen = false;
                    } else {
                      this.storeSheetOpen = false;
                      this.onChoose(item.prompt);
                    }
                  })
              }.width('100%')
            }
              .width('100%')
              .padding(14)
              .backgroundColor(this.colors.panel)
              .borderRadius(this.colors.corner(14))
          }
        }, (item: XopcAutomationIdea): string => item.id)
      }
        .layoutWeight(1)
        .width('100%')
    }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: 20 })
  }

  build() {
    Column({ space: 9 }) {
      if (this.showHeading) {
        Row({ space: 8 }) {
          Text($r('app.string.automation_ideas_title'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.tertiary)
            .layoutWeight(1)
          if (this.liveResponse && this.liveResponse.catalog.length > 3) {
            Text(this.isZh() ? '换一批' : 'Rotate')
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .onClick((): void => { this.batchIndex += 1; })
            Text(this.isZh() ? '更多灵感' : 'More')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.chat.action)
              .padding({ left: 6, right: 4, top: 2, bottom: 2 })
              .onClick((): void => { this.storeSheetOpen = true; })
          }
        }
          .width('100%')
          .padding({ left: 2, right: 2 })
      }

      if (this.liveResponse && this.visibleLiveIdeas().length > 0) {
        ForEach(this.visibleLiveIdeas(), (item: XopcAutomationIdea) => {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 10 }) {
              SymbolGlyph(symbolForIdeaIcon(item.icon))
                .fontSize(17)
                .fontColor([this.colors.chat.action])
                .accessibilityLevel('no')
              Column({ space: 2 }) {
                Text(item.title)
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
                  .textAlign(TextAlign.Start)
                if (item.reason || item.cadenceLabel) {
                  Text(item.reason || item.cadenceLabel)
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                    .textAlign(TextAlign.Start)
                }
              }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.plus'))
                .fontSize(16)
                .fontColor([item.activationMode === 'quick_create' && item.draft ? this.colors.chat.action : this.colors.tertiary])
                .accessibilityLevel('no')
            }
              .width('100%')
              .padding({ left: 15, right: 15, top: 12, bottom: 12 })
              .alignItems(VerticalAlign.Center)
          }
            .id('automation-starter-' + item.id)
            .width('100%')
            .padding(0)
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(16))
            .clipShape(this.colors.cornerClip(16))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.selectLiveIdea(item); })
        }, (item: XopcAutomationIdea): string => item.id)
      } else {
        ForEach(automationStarterCatalog(this.projectScoped), (item: AutomationStarterItem) => {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 10 }) {
              SymbolGlyph(item.symbol)
                .fontSize(17)
                .fontColor([this.colors.secondary])
                .accessibilityLevel('no')
              Text(item.title)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
                .textAlign(TextAlign.Start)
              SymbolGlyph($r('sys.symbol.plus'))
                .fontSize(16)
                .fontColor([this.colors.tertiary])
                .accessibilityLevel('no')
            }
              .width('100%')
              .padding({ left: 15, right: 15, top: 13, bottom: 13 })
              .alignItems(VerticalAlign.Center)
          }
            .id('automation-starter-' + item.id)
            .width('100%')
            .padding(0)
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(16))
            .clipShape(this.colors.cornerClip(16))
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              const prompt = this.resolvePrompt(item.prompt);
              if (prompt) this.onChoose(prompt);
            })
        }, (item: AutomationStarterItem): string => item.id)
      }
    }
      .id('automation-starters')
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .bindSheet($$this.quickSheetOpen, this.quickEnableSheet, this.quickEnableSheetOptions())
      .bindSheet($$this.storeSheetOpen, this.ideasCatalogSheet, xopcSheetOptions('large', {
        onDisappear: (): void => {
          const pending = this.pendingQuickIdea;
          if (pending) {
            this.pendingQuickIdea = undefined;
            this.selectLiveIdea(pending);
          }
        },
      }))
  }

  private quickEnableSheetOptions(): SheetOptions {
    const options = xopcSheetOptions('medium');
    options.detents = [SheetSize.MEDIUM, SheetSize.LARGE];
    return options;
  }
}
