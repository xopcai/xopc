import { XOPC_ICON_HEADER, xopcBackIcon, xopcMoreIcon } from '../common/designTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { localizedTaskPhase } from '../common/chatHeaderPresentation';
import { appSettings } from '../service/settings';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcWorkspaceItem } from '../model/workspace';
import { layoutState } from '../service/layoutState';

@ComponentV2
export struct XopcTaskChatHeader {
  @Param taskId: string = '';
  @Param topInset: number = 0;
  @BuilderParam readAloudAction: () => void;
  @Event onClose: () => void = (): void => {};
  @Event onSearch: () => void = (): void => {};
  @Event onOptions: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local item?: XopcWorkspaceItem;
  @Local busy: boolean = false;
  @Local headerVisible: boolean = true;
  private repository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private timer: number = -1;
  private generation: number = 0;

  aboutToAppear(): void {
    void this.refresh();
    this.timer = setInterval((): void => { if (this.headerVisible && layoutState.foreground) void this.refresh(); }, 8000);
  }
  aboutToDisappear(): void { clearInterval(this.timer); this.generation++; }
  private async refresh(): Promise<void> {
    if (this.busy || !this.taskId) return;
    const generation = this.generation;
    this.busy = true;
    try {
      const item = await this.repository.detail('tasks', this.taskId);
      if (generation === this.generation) this.item = item;
    } catch (_error) {
      // The details page has its own retry when the task cannot be loaded.
    }
    finally { if (generation === this.generation) this.busy = false; }
  }
  @Builder
  taskMenu() {
    Menu() {
      MenuItem({ content: $r('app.string.search') }).onClick((): void => { this.onSearch(); })
      MenuItem({ content: $r('app.string.chat_actions') }).onClick((): void => { this.onOptions(); })
    }
  }

  private currentTaskPhase(): string {
    return (this.item?.displayStatus ?? this.item?.status ?? '').trim();
  }

  private taskPhaseLabel(): string {
    return localizedTaskPhase(this.currentTaskPhase(), appSettings.effectiveLanguage().startsWith('zh'));
  }

  private taskPhaseNeedsAttention(): boolean {
    const lower: string = this.currentTaskPhase().toLowerCase();
    return lower === 'review' || lower === 'failed' || lower === 'blocked'
      || lower === 'needsuser' || lower === 'needs_user' || lower === 'waiting_for_user';
  }

  private taskPhaseActive(): boolean {
    const lower: string = this.currentTaskPhase().toLowerCase();
    return lower === 'running' || lower === 'active' || lower === 'in_progress'
      || lower === 'verifying' || lower === 'queued' || lower === 'allocating';
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('task-chat-close').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.back')).onClick((): void => { this.onClose(); })
        Column({ space: 1 }) {
          Text(this.item?.title || $r('app.string.task_detail_title')).fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.taskPhaseLabel()) {
            Text(this.taskPhaseLabel()).fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(this.taskPhaseNeedsAttention() ? this.colors.attentionForeground
                : this.taskPhaseActive() ? this.colors.chat.action : this.colors.secondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.padding({ left: 6, right: 6 }).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
          .constraintSize({ minHeight: 44 }).layoutWeight(1)
        this.readAloudAction()
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('task-chat-menu').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.more')).bindMenu(this.taskMenu)
      }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 12, right: 12, top: 4, bottom: 8 })
        .alignItems(VerticalAlign.Center)
      Column().width('100%').height(0.5).backgroundColor(this.colors.border).accessibilityLevel('no')
    }.id('task-chat-header').width('100%').padding({ top: this.topInset })
      .backgroundColor(this.colors.chat.canvas)
      .onVisibleAreaChange([0, 0.1], (visible: boolean, ratio: number): void => {
        const returning = !this.headerVisible && visible && ratio > 0;
        this.headerVisible = visible && ratio > 0;
        if (returning) void this.refresh();
      })
  }
}
