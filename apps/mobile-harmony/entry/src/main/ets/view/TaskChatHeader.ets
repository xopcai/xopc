import { XOPC_ICON_HEADER, xopcBackIcon, xopcMoreIcon } from '../common/designTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { localizedTaskStatus } from '../common/chatHeaderPresentation';
import { appSettings } from '../service/settings';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcWorkspaceItem } from '../model/workspace';
import { layoutState } from '../service/layoutState';

@ComponentV2
export struct XopcTaskChatHeader {
  @Param taskId: string = '';
  @Param topInset: number = 0;
  @Param externalItem?: XopcWorkspaceItem = undefined;
  @Param projectTitle: string = '';
  @Param actionBusy: boolean = false;
  @BuilderParam readAloudAction: () => void;
  @Event onClose: () => void = (): void => {};
  @Event onOpenTaskDetail: () => void = (): void => {};
  @Event onTaskAction: (action: string) => void = (_action: string): void => {};
  @Event onSearch: () => void = (): void => {};
  @Event onOptions: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local fetchedItem?: XopcWorkspaceItem;
  @Local busy: boolean = false;
  @Local headerVisible: boolean = true;
  private repository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private timer: number = -1;
  private generation: number = 0;

  @Computed get activeItem(): XopcWorkspaceItem | undefined {
    return this.externalItem ?? this.fetchedItem;
  }

  aboutToAppear(): void {
    if (!this.externalItem) {
      void this.refresh();
      this.timer = setInterval((): void => {
        if (!this.externalItem && this.headerVisible && layoutState.foreground) void this.refresh();
      }, 8000);
    }
  }
  aboutToDisappear(): void { clearInterval(this.timer); this.generation++; }
  private async refresh(): Promise<void> {
    if (this.busy || !this.taskId || this.externalItem) return;
    const generation = this.generation;
    this.busy = true;
    try {
      const item = await this.repository.detail('tasks', this.taskId);
      if (generation === this.generation) this.fetchedItem = item;
    } catch (_error) {
      // The details page has its own retry when the task cannot be loaded.
    }
    finally { if (generation === this.generation) this.busy = false; }
  }

  private canCancelTask(): boolean {
    return this.activeItem?.actions.includes('cancel') === true;
  }

  private canReopenTask(): boolean {
    return this.activeItem?.actions.includes('reopen') === true;
  }

  @Builder
  taskMenu() {
    Menu() {
      MenuItem({ content: $r('app.string.search') }).onClick((): void => { this.onSearch(); })
      MenuItem({ content: $r('app.string.chat_actions') }).onClick((): void => { this.onOptions(); })
      if (this.canReopenTask()) {
        MenuItem({ content: $r('app.string.reopen') })
          .id('task-chat-menu-reopen')
          .enabled(!this.actionBusy)
          .onClick((): void => { this.onTaskAction('reopen'); })
      }
      if (this.canCancelTask()) {
        MenuItem({ content: $r('app.string.task_cancel') })
          .id('task-chat-menu-cancel')
          .contentFontColor(this.colors.danger)
          .enabled(!this.actionBusy)
          .onClick((): void => { this.onTaskAction('cancel'); })
      }
    }
  }

  private currentTaskStatus(): string {
    return (this.activeItem?.displayStatus ?? this.activeItem?.status ?? '').trim();
  }

  private taskStatusLabel(): string {
    return localizedTaskStatus(this.currentTaskStatus(), appSettings.effectiveLanguage().startsWith('zh'));
  }

  private compactSubtitle(): string {
    const status = this.taskStatusLabel();
    const project = this.projectTitle.trim();
    if (status && project) return `${status} · ${project}`;
    return status || project;
  }

  private taskSubtitleColor(): Resource {
    const lower: string = this.currentTaskStatus().toLowerCase();
    if (lower === 'failed') return this.colors.danger;
    if (lower === 'waiting_user') return this.colors.attentionForeground;
    if (lower === 'running' || lower === 'queued') return this.colors.chat.action;
    if (lower === 'completed') return this.colors.success;
    return this.colors.secondary;
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('task-chat-close').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.back')).onClick((): void => { this.onClose(); })
        Row() {
          Button({ type: ButtonType.Normal }) {
            Column({ space: 1 }) {
              Text(this.activeItem?.title || $r('app.string.task_detail_title')).fontSize(15).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.compactSubtitle()) {
                Text(this.compactSubtitle()).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(this.taskSubtitleColor())
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }.padding({ left: 14, right: 14, top: 4, bottom: 4 }).alignItems(HorizontalAlign.Center).justifyContent(FlexAlign.Center)
              .constraintSize({ minHeight: 44, maxWidth: '100%' })
          }.id('task-chat-title-pill').constraintSize({ minHeight: 44, maxWidth: '100%' }).padding(0)
            .borderRadius(22).backgroundColor(this.colors.panel).clip(true)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.onOpenTaskDetail(); })
        }.layoutWeight(1).justifyContent(FlexAlign.Center).hitTestBehavior(HitTestMode.None)
        this.readAloudAction()
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.info_circle')).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('task-chat-info').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.task_detail_title'))
          .onClick((): void => { this.onOpenTaskDetail(); })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('task-chat-menu').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.more')).bindMenu(this.taskMenu)
      }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12 })
        .alignItems(VerticalAlign.Center).hitTestBehavior(HitTestMode.None)
    }.id('task-chat-header').width('100%').padding({ top: this.topInset + 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
      .onVisibleAreaChange([0, 0.1], (visible: boolean, ratio: number): void => {
        const returning = !this.headerVisible && visible && ratio > 0;
        this.headerVisible = visible && ratio > 0;
        if (returning && !this.externalItem) void this.refresh();
      })
  }
}
