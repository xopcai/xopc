import { XopcChatContextStrip } from '../common/chatHeaderPresentation';
import { xopcClickEffect } from '../common/motionTokens';
import { resolveTaskTrayState, XopcTaskTrayState } from '../common/taskManagement';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcWorkspaceItem } from '../model/workspace';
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
  @Param taskItem?: XopcWorkspaceItem = undefined;
  @Param taskStatus?: string = undefined;
  @Param projectTitle?: string = undefined;
  @Param needsAttention: boolean = false;
  @Param isActive: boolean = false;
  @Param actionBusy: boolean = false;
  @Event onOpenTaskDetail: () => void = (): void => {};
  @Event onTaskAction: (action: string) => void = (_action: string): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private tray(): XopcTaskTrayState {
    return resolveTaskTrayState(this.taskItem, this.taskStatus, appSettings.effectiveLanguage().startsWith('zh'));
  }

  private trayBackground(tone: string): Resource {
    if (tone === 'accent') return this.colors.accentSoft;
    if (tone === 'attention') return this.colors.attentionFill;
    if (tone === 'danger') return this.colors.dangerSoft;
    if (tone === 'success') return this.colors.successSoft;
    return this.colors.panel;
  }

  private trayForeground(tone: string): Resource {
    if (tone === 'accent') return this.colors.chat.action;
    if (tone === 'attention') return this.colors.attentionForeground;
    if (tone === 'danger') return this.colors.danger;
    if (tone === 'success') return this.colors.success;
    return this.colors.foreground;
  }

  private actionBackground(tray: XopcTaskTrayState): Resource {
    if (tray.tone === 'danger' && (tray.actionKind === 'resume' || tray.actionKind === 'retry')) {
      return this.colors.danger;
    }
    if (tray.tone === 'attention' && tray.actionKind !== '') {
      return this.colors.attentionForeground;
    }
    if (tray.tone === 'accent' || tray.tone === 'success') {
      return this.colors.panel;
    }
    return this.colors.input;
  }

  private actionForeground(tray: XopcTaskTrayState): ResourceColor {
    if (tray.tone === 'danger' && (tray.actionKind === 'resume' || tray.actionKind === 'retry')) {
      return Color.White;
    }
    if (tray.tone === 'attention' && tray.actionKind !== '') {
      return this.colors.panel;
    }
    if (tray.actionKind === 'cancel') return this.colors.danger;
    if (tray.tone === 'success') return this.colors.success;
    return this.colors.foreground;
  }

  private triggerTrayAction(tray: XopcTaskTrayState): void {
    if (this.actionBusy) return;
    if (tray.actionKind === 'detail' || !tray.actionKind) {
      this.onOpenTaskDetail();
      return;
    }
    if (tray.actionKind === 'resolve_wait' && tray.waitId) {
      this.onTaskAction('resolve_wait:' + tray.waitId);
      return;
    }
    this.onTaskAction(tray.actionKind);
  }

  build() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 7 }) {
          if (this.tray().tone === 'accent') {
            Circle().width(7).height(7).fill(this.colors.accent)
          } else if (this.tray().tone === 'attention') {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle')).fontSize(14)
              .fontColor([this.colors.attentionForeground]).accessibilityLevel('no')
          } else if (this.tray().tone === 'danger') {
            SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(14)
              .fontColor([this.colors.danger]).accessibilityLevel('no')
          } else if (this.tray().tone === 'success') {
            SymbolGlyph($r('sys.symbol.checkmark_circle_fill')).fontSize(14)
              .fontColor([this.colors.success]).accessibilityLevel('no')
          } else {
            SymbolGlyph($r('sys.symbol.info_circle')).fontSize(14)
              .fontColor([this.colors.secondary]).accessibilityLevel('no')
          }
          Text(this.tray().title)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.trayForeground(this.tray().tone))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Center)
      }
        .id('task-chat-details-tip')
        .layoutWeight(1)
        .constraintSize({ minHeight: 32 })
        .padding({ left: 2, right: 4, top: 4, bottom: 4 })
        .backgroundColor(Color.Transparent)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.onOpenTaskDetail(); })

      if (this.tray().actionLabel) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            if (this.tray().actionKind === 'cancel') {
              SymbolGlyph($r('sys.symbol.stop_circle_fill')).fontSize(12)
                .fontColor([this.colors.danger]).accessibilityLevel('no')
            } else if (this.tray().actionKind === 'resume' || this.tray().actionKind === 'retry') {
              SymbolGlyph($r('sys.symbol.play_fill')).fontSize(11)
                .fontColor([this.actionForeground(this.tray())]).accessibilityLevel('no')
            }
            Text(this.tray().actionLabel)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.actionForeground(this.tray()))
              .maxLines(1)
          }.alignItems(VerticalAlign.Center)
        }
          .id('task-chat-tray-action')
          .constraintSize({ minHeight: 30 })
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(15)
          .clip(true)
          .backgroundColor(this.actionBackground(this.tray()))
          .enabled(!this.actionBusy)
          .opacity(this.actionBusy ? 0.6 : 1)
          .clickEffect(xopcClickEffect())
          .responseRegion({ x: 0, y: -7, width: '100%', height: 44 })
          .onClick((): void => { this.triggerTrayAction(this.tray()); })
      }
    }
      .id('task-chat-action-tray')
      .width('100%')
      .constraintSize({ minHeight: 42 })
      .padding({ left: 10, right: 8, top: 5, bottom: 5 })
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.trayBackground(this.tray().tone))
      .alignItems(VerticalAlign.Center)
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
