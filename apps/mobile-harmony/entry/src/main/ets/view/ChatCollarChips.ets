import { localizedTaskStatus, XopcChatContextStrip } from '../common/chatHeaderPresentation';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcDesktopChatTarget } from '../repository/deviceConnectionsRepository';
import { appSettings } from '../service/settings';
import { XopcAssistantAvatar } from './AssistantAvatar';

@ComponentV2
export struct XopcChatContextStripBar {
  @Param strip?: XopcChatContextStrip = undefined;
  @Event onOpenContext: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        if (this.strip?.needsAttention || this.strip?.isTaskActive) {
          Circle()
            .width(6)
            .height(6)
            .fill(this.strip?.needsAttention ? this.colors.attentionForeground : this.colors.accent)
        } else {
          SymbolGlyph(this.strip?.hasProject ? $r('sys.symbol.folder') : $r('sys.symbol.checkmark_circle'))
            .fontSize(13)
            .fontColor([this.colors.secondary])
            .accessibilityLevel('no')
        }
        if (this.strip?.taskText) {
          Text(this.strip?.taskText ?? '')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.strip?.needsAttention ? this.colors.attentionForeground
              : this.strip?.isTaskActive ? this.colors.chat.action : this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 180 })
        }
        if (this.strip?.projectTitle) {
          if (this.strip?.taskText) {
            Text('·').fontSize(12).fontColor(this.strip?.needsAttention ? this.colors.attentionForeground : this.colors.secondary)
          }
          Text(this.strip?.projectTitle ?? '')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.strip?.needsAttention ? this.colors.attentionForeground : this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: this.strip?.taskText ? 120 : 220 })
        }
        if (!this.strip?.taskText && this.strip?.environmentTag) {
          Text('·').fontSize(12).fontColor(this.colors.secondary)
          Text(this.strip?.environmentTag ?? '')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 140 })
        }
        SymbolGlyph(this.strip?.taskText ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_down'))
          .fontSize(11)
          .fontColor([this.strip?.needsAttention ? this.colors.attentionForeground
            : this.strip?.isTaskActive ? this.colors.chat.action : this.colors.secondary])
          .accessibilityLevel('no')
      }.alignItems(VerticalAlign.Center)
    }
    .id('chat-context-bar')
    .constraintSize({ minHeight: 32 })
    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
    .borderRadius(16)
    .clip(true)
    .backgroundColor(this.strip?.needsAttention ? this.colors.attentionFill
      : this.strip?.isTaskActive ? this.colors.accentSoft : this.colors.panel)
    .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
    .hitTestBehavior(HitTestMode.Default)
    .accessibilityText(this.strip?.summaryText ?? '')
    .onClick((): void => { this.onOpenContext(); })
  }
}

@ComponentV2
export struct XopcTaskDetailsCollarChip {
  @Param taskStatus?: string = undefined;
  @Param projectTitle?: string = undefined;
  @Param needsAttention: boolean = false;
  @Param isActive: boolean = false;
  @Event onOpenTaskDetail: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.needsAttention || this.isActive) {
            Circle().width(6).height(6)
              .fill(this.needsAttention ? this.colors.attentionForeground : this.colors.accent)
          } else {
            SymbolGlyph($r('sys.symbol.info_circle')).fontSize(13).fontColor([this.colors.secondary])
          }
          Text(localizedTaskStatus(this.taskStatus, appSettings.effectiveLanguage().startsWith('zh'))
            ? `${this.getUIContext().getHostContext()?.resourceManager.getStringSync($r('app.string.task_detail_title')) ?? '任务详情'} · ${localizedTaskStatus(this.taskStatus, appSettings.effectiveLanguage().startsWith('zh'))}`
            : $r('app.string.task_detail_title'))
            .fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.needsAttention ? this.colors.attentionForeground
              : this.isActive ? this.colors.chat.action : this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11)
            .fontColor([this.needsAttention ? this.colors.attentionForeground
              : this.isActive ? this.colors.chat.action : this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('task-chat-details-tip').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.needsAttention ? this.colors.attentionFill
          : this.isActive ? this.colors.accentSoft : this.colors.panel)
        .borderRadius(16).clip(true)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.onOpenTaskDetail(); })
      if (this.projectTitle) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(13).fontColor([this.colors.secondary])
          Text(this.projectTitle).fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .borderRadius(16).backgroundColor(this.colors.panel)
      }
    }.alignItems(VerticalAlign.Center)
  }
}

@ComponentV2
export struct XopcDraftQuickSetupCollarChips {
  @Param agentId: string = '';
  @Param agentName: ResourceStr = 'Main';
  @Param appearance: string = '';
  @Param avatarReference: string = '';
  @Param scopedProjectName: string = '';
  @Event onOpenAgent: () => void = (): void => {};
  @Event onOpenProject: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          XopcAssistantAvatar({
            extent: 16,
            activePage: false,
            agentId: this.agentId,
            appearance: this.appearance,
            avatarReference: this.avatarReference,
            compact: true,
          })
          Text(this.agentName || 'Main')
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('chat-welcome-agent').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16).clip(true).backgroundColor(this.colors.panel)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.onOpenAgent(); })

      Button({ type: ButtonType.Normal }) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(13)
            .fontColor([this.scopedProjectName ? this.colors.chat.action : this.colors.secondary])
          Text(this.scopedProjectName || (appSettings.effectiveLanguage().startsWith('zh') ? '关联项目' : 'Project'))
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('chat-welcome-project').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16).clip(true).backgroundColor(this.colors.panel)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.onOpenProject(); })
    }.id('chat-draft-quick-actions').alignItems(VerticalAlign.Center)
  }
}

@ComponentV2
export struct XopcDesktopTargetCollarChip {
  @Param target?: XopcDesktopChatTarget = undefined;
  @Param label: ResourceStr = '';
  @Param needsAttention: boolean = false;
  @Param enabledAction: boolean = true;
  @Event onReselect: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    if (this.target?.reselectEndpointId) {
      Button(this.label).constraintSize({ minHeight: 32 }).fontSize(12).fontWeight(FontWeight.Medium)
        .fontColor(this.needsAttention ? this.colors.attentionForeground : this.colors.chat.action)
        .backgroundColor(this.needsAttention ? this.colors.attentionFill : this.colors.panel)
        .borderRadius(16)
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .hitTestBehavior(HitTestMode.Default)
        .enabled(this.enabledAction)
        .id('chat-execution-device').onClick((): void => { this.onReselect(); })
    } else {
      Text(this.label).fontSize(12).fontWeight(FontWeight.Medium)
        .fontColor(this.needsAttention ? this.colors.attentionForeground : this.colors.foreground)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ minHeight: 32 })
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16)
        .backgroundColor(this.needsAttention ? this.colors.attentionFill : this.colors.panel)
        .id('chat-execution-device-label')
    }
  }
}
