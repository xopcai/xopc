import { agentDisplayName } from '../common/agentPresentation';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import {
  formatSideChatRemaining,
  sideChatIsRunning,
  sideChatNeedsAttention,
  sideChatPillTitle,
  sideChatRemainingMs,
} from '../common/sideChatState';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatAgent, XopcChatModel } from '../model/chat';
import { XopcSideChatView } from '../model/sideChat';
import { appSettings } from '../service/settings';
import { sideChatStore, XopcSideChatStore } from '../viewmodel/sideChatStore';

const THINKING_LEVELS: string[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

@ComponentV2
export struct XopcSideChatSettingsSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local store: XopcSideChatStore = sideChatStore;
  @Param sideChatId: string = '';
  @Param parentConversationId: string = '';
  @Param quotaMode: boolean = false;
  @Param agents: XopcChatAgent[] = [];
  @Param models: XopcChatModel[] = [];
  @Event onClose: () => void = (): void => {};
  @Event onOpenSideChat: (id: string) => void = (_id: string): void => {};
  @Event onPromoted: (conversationId: string) => void = (_conversationId: string): void => {};
  @Local subPage: string = 'main'; // 'main' | 'agent' | 'model' | 'thinking' | 'all'
  @Local busy: boolean = false;
  @Local nowMs: number = Date.now();

  @Computed get isZh(): boolean { return appSettings.effectiveLanguage().startsWith('zh'); }

  @Computed get item(): XopcSideChatView | undefined {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return undefined;
    return this.store.getItem(this.sideChatId);
  }

  @Computed get activeList(): XopcSideChatView[] {
    const _rev = this.store.revision;
    if (_rev < 0) return [];
    return this.store.activeItems();
  }

  @Computed get currentParentItems(): XopcSideChatView[] {
    return this.activeList.filter((entry: XopcSideChatView): boolean =>
      entry.parentConversationId === this.parentConversationId);
  }

  @Computed get otherParentItems(): XopcSideChatView[] {
    return this.activeList.filter((entry: XopcSideChatView): boolean =>
      entry.parentConversationId !== this.parentConversationId);
  }

  @Computed get idleCount(): number {
    return this.activeList.filter((entry: XopcSideChatView): boolean =>
      !sideChatIsRunning(entry) && !sideChatNeedsAttention(entry)).length;
  }

  private currentAgentLabel(): ResourceStr {
    const id = this.item?.config.agentId || 'main';
    const found = this.agents.find((agent: XopcChatAgent): boolean => agent.id === id);
    if (found) return agentDisplayName(found);
    return id;
  }

  private modelDisplayName(model: XopcChatModel): string {
    const key = this.isZh ? 'zh-CN' : 'en';
    return model.displayNames?.[key] || model.name || model.id;
  }

  private currentModelLabel(): string {
    const ref = this.item?.config.modelRef || '';
    if (!ref) return this.isZh ? '默认' : 'Default';
    const found = this.models.find((model: XopcChatModel): boolean => model.id === ref);
    if (found) return this.modelDisplayName(found);
    const slash = ref.indexOf('/');
    return slash >= 0 ? ref.slice(slash + 1) : ref;
  }

  private thinkingLabel(level: string): string {
    const zh = this.isZh;
    if (level === 'off') return zh ? '关闭' : 'Off';
    if (level === 'minimal') return zh ? '极低' : 'Minimal';
    if (level === 'low') return zh ? '低' : 'Low';
    if (level === 'medium') return zh ? '中' : 'Medium';
    if (level === 'high') return zh ? '高' : 'High';
    if (level === 'xhigh') return zh ? '极高' : 'XHigh';
    if (level === 'max') return zh ? '最高' : 'Max';
    return level || (zh ? '默认' : 'Default');
  }

  private async handleExtend(): Promise<void> {
    if (!this.sideChatId || this.busy) return;
    this.busy = true;
    try {
      const ok = await this.store.extend(this.sideChatId);
      if (ok) {
        this.nowMs = Date.now();
        xopcToast(this.getUIContext(), $r('app.string.side_chat_extended'));
      } else {
        xopcToast(this.getUIContext(), $r('app.string.side_chat_extend_failed'));
      }
    } finally {
      this.busy = false;
    }
  }

  private async handlePromote(): Promise<void> {
    if (!this.sideChatId || this.busy || this.store.isPromoting(this.sideChatId)) return;
    const item = this.item;
    if (!item) return;
    if (this.store.isBusyForPromote(this.sideChatId)) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_save_busy'));
      return;
    }
    if (!this.store.hasMessages(this.sideChatId)) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_save_empty'));
      return;
    }
    if (this.store.hasDraft(this.sideChatId)) {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.side_chat_save_draft_title'),
        message: $r('app.string.side_chat_save_draft_desc'),
        confirmLabel: $r('app.string.side_chat_save_draft_action'),
      });
      if (!confirmed) return;
    }
    this.busy = true;
    try {
      const conversationId = await this.store.promote(this.sideChatId);
      if (conversationId) {
        xopcToast(this.getUIContext(), $r('app.string.side_chat_saved_title'));
        this.onClose();
        this.onPromoted(conversationId);
      } else if (this.store.endedReason(this.sideChatId)) {
        this.onClose();
      } else {
        xopcToast(this.getUIContext(), $r('app.string.side_chat_save_failed'));
      }
    } finally {
      this.busy = false;
    }
  }

  private async handleDeleteTarget(targetId: string, closeSheetAfter: boolean): Promise<void> {
    if (this.busy) return;
    const target = this.store.getItem(targetId);
    const running = target ? sideChatIsRunning(target) : false;
    const empty = this.store.isEmpty(targetId);
    if (!empty) {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: running ? $r('app.string.side_chat_stop_delete_title') : $r('app.string.side_chat_delete_confirm_title'),
        message: running ? $r('app.string.side_chat_stop_delete_desc') : $r('app.string.side_chat_delete_confirm_desc'),
        confirmLabel: running ? $r('app.string.side_chat_stop_delete_action') : $r('app.string.side_chat_delete_action'),
        destructive: true,
      });
      if (!confirmed) return;
    }
    this.busy = true;
    try {
      const ok = await this.store.dispose(targetId);
      if (ok) {
        if (this.quotaMode && this.store.activeItems().length < this.store.limit) {
          await this.store.retryPendingCreateAfterCleanup();
        } else if (closeSheetAfter) {
          this.onClose();
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async handleClearAllIdle(): Promise<void> {
    if (this.busy || this.idleCount === 0) return;
    this.busy = true;
    try {
      await this.store.clearAllIdle();
      if (this.quotaMode && this.store.activeItems().length < this.store.limit) {
        await this.store.retryPendingCreateAfterCleanup();
      }
    } finally {
      this.busy = false;
    }
  }

  @Builder
  private sheetHeader(title: ResourceStr, showBack: boolean) {
    Row({ space: 8 }) {
      if (showBack) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([this.colors.foreground])
        }.width(36).height(36).padding(0).backgroundColor(Color.Transparent)
          .onClick((): void => { this.subPage = 'main'; })
      }
      Text(title).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.secondary])
      }.id('side-chat-settings-close').width(36).height(36).padding(0).backgroundColor(this.colors.input)
        .onClick((): void => { this.onClose(); })
    }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 12 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  private settingRow(label: ResourceStr, value: ResourceStr, enabled: boolean, onTap: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Text(label).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
        if (value) {
          Text(value).fontSize(14).fontColor(this.colors.secondary).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '52%' })
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 }).alignItems(VerticalAlign.Center)
    }.width('100%').backgroundColor(Color.Transparent).enabled(enabled).opacity(enabled ? 1 : 0.45)
      .clickEffect(xopcClickEffect()).onClick(onTap)
  }

  @Builder
  private managedItemRow(entry: XopcSideChatView, isCurrentParent: boolean) {
    Row({ space: 10 }) {
      Circle().width(8).height(8)
        .fill(sideChatNeedsAttention(entry) ? this.colors.attentionForeground
          : sideChatIsRunning(entry) ? this.colors.accent : this.colors.tertiary)
      Column({ space: 2 }) {
        Text(sideChatPillTitle(entry, this.isZh, 1, 24))
          .fontSize(14).fontWeight(entry.id === this.sideChatId ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text((!isCurrentParent && entry.parentTitle ? entry.parentTitle + ' · ' : '')
          + formatSideChatRemaining(sideChatRemainingMs(entry, this.nowMs, this.store.clockOffsetMs), this.isZh))
          .fontSize(12).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        .onClick((): void => {
          if (!this.quotaMode && isCurrentParent) {
            this.onClose();
            this.onOpenSideChat(entry.id);
          }
        })
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.trash')).fontSize(16).fontColor([this.colors.danger])
      }.id('side-chat-manage-delete-' + entry.id).width(34).height(34).padding(0)
        .backgroundColor(this.colors.dangerSoft).enabled(!this.busy)
        .accessibilityText($r('app.string.side_chat_delete_action'))
        .onClick((): void => { void this.handleDeleteTarget(entry.id, entry.id === this.sideChatId && !this.quotaMode); })
    }.width('100%').padding({ left: 14, right: 12, top: 10, bottom: 10 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  private managerListBody() {
    Column({ space: 12 }) {
      if (this.quotaMode) {
        Text($r('app.string.side_chat_quota_reached_hint'))
          .fontSize(13).fontColor(this.colors.secondary).width('100%').padding({ left: 16, right: 16 })
      }
      if (this.store.quotaError) {
        Text(this.store.quotaError).fontSize(13).fontColor(this.colors.danger).width('100%').padding({ left: 16, right: 16 })
      }
      if (this.currentParentItems.length > 0) {
        Column() {
          Text($r('app.string.side_chat_group_current'))
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            .width('100%').padding({ left: 16, right: 16, bottom: 6 })
          Column() {
            ForEach(this.currentParentItems, (entry: XopcSideChatView, index: number) => {
              if (index > 0) Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              this.managedItemRow(entry, true)
            }, (entry: XopcSideChatView): string => entry.id)
          }.width('100%').backgroundColor(this.colors.input).borderRadius(14).clip(true)
        }.width('100%').padding({ left: 16, right: 16 })
      }
      if (this.otherParentItems.length > 0) {
        Column() {
          Text($r('app.string.side_chat_group_other'))
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            .width('100%').padding({ left: 16, right: 16, bottom: 6 })
          Column() {
            ForEach(this.otherParentItems, (entry: XopcSideChatView, index: number) => {
              if (index > 0) Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              this.managedItemRow(entry, false)
            }, (entry: XopcSideChatView): string => entry.id)
          }.width('100%').backgroundColor(this.colors.input).borderRadius(14).clip(true)
        }.width('100%').padding({ left: 16, right: 16 })
      }
      if (this.idleCount > 0) {
        Button($r('app.string.side_chat_clear_idle'))
          .id('side-chat-clear-idle').width('calc(100% - 32vp)').height(44)
          .fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground).backgroundColor(this.colors.input)
          .borderRadius(12).enabled(!this.busy)
          .onClick((): void => { void this.handleClearAllIdle(); })
      }
    }.width('100%').padding({ bottom: 20 })
  }

  build() {
    Column() {
      if (this.quotaMode || this.subPage === 'all') {
        this.sheetHeader(
          (this.isZh ? '全部临时对话' : 'Temporary side chats') + ` (${this.activeList.length}/${this.store.limit})`,
          !this.quotaMode,
        )
        Scroll() { this.managerListBody() }.layoutWeight(1).width('100%')
      } else if (this.subPage === 'agent') {
        this.sheetHeader($r('app.string.side_chat_setting_agent'), true)
        Scroll() {
          Column() {
            ForEach(this.agents, (agent: XopcChatAgent, index: number) => {
              if (index > 0) Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  Text(agentDisplayName(agent)).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  if (agent.id === this.item?.config.agentId) {
                    SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                  }
                }.width('100%').padding({ left: 16, right: 16, top: 13, bottom: 13 })
              }.width('100%').backgroundColor(Color.Transparent)
                .onClick((): void => {
                  void this.store.updateConfig(this.sideChatId, { agentId: agent.id }).then((): void => {
                    this.subPage = 'main';
                  });
                })
            }, (agent: XopcChatAgent): string => agent.id)
          }.width('100%').padding({ bottom: 20 })
        }.layoutWeight(1).width('100%')
      } else if (this.subPage === 'model') {
        this.sheetHeader($r('app.string.side_chat_setting_model'), true)
        Scroll() {
          Column() {
            ForEach(this.models, (model: XopcChatModel, index: number) => {
              if (index > 0) Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  Text(this.modelDisplayName(model)).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  if (model.id === this.item?.config.modelRef) {
                    SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                  }
                }.width('100%').padding({ left: 16, right: 16, top: 13, bottom: 13 })
              }.width('100%').backgroundColor(Color.Transparent)
                .onClick((): void => {
                  void this.store.updateConfig(this.sideChatId, { modelRef: model.id }).then((): void => {
                    this.subPage = 'main';
                  });
                })
            }, (model: XopcChatModel): string => model.id)
          }.width('100%').padding({ bottom: 20 })
        }.layoutWeight(1).width('100%')
      } else if (this.subPage === 'thinking') {
        this.sheetHeader($r('app.string.side_chat_setting_thinking'), true)
        Scroll() {
          Column() {
            ForEach(THINKING_LEVELS, (level: string, index: number) => {
              if (index > 0) Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  Text(this.thinkingLabel(level)).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  if (level === this.item?.config.thinkingLevel) {
                    SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                  }
                }.width('100%').padding({ left: 16, right: 16, top: 13, bottom: 13 })
              }.width('100%').backgroundColor(Color.Transparent)
                .onClick((): void => {
                  void this.store.updateConfig(this.sideChatId, { thinkingLevel: level }).then((): void => {
                    this.subPage = 'main';
                  });
                })
            }, (level: string): string => level)
          }.width('100%').padding({ bottom: 20 })
        }.layoutWeight(1).width('100%')
      } else {
        this.sheetHeader($r('app.string.side_chat_settings_title'), false)
        Scroll() {
          Column({ space: 14 }) {
            // 1. Lifecycle & Keep Alive
            if (this.item && !this.store.endedReason(this.sideChatId)) {
              Column({ space: 10 }) {
                Row({ space: 8 }) {
                  Text($r('app.string.side_chat_temp_badge'))
                    .fontSize(11).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                    .padding({ left: 8, right: 8, top: 3, bottom: 3 }).borderRadius(10)
                  Text(formatSideChatRemaining(sideChatRemainingMs(this.item, this.nowMs, this.store.clockOffsetMs), this.isZh))
                    .fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
                }.width('100%').alignItems(VerticalAlign.Center)
                Text($r('app.string.side_chat_temp_desc')).fontSize(12).fontColor(this.colors.tertiary).lineHeight(18).width('100%')
                if (!sideChatIsRunning(this.item)) {
                  Button($r('app.string.side_chat_keep_alive_6h'))
                    .id('side-chat-settings-extend').width('100%').height(38)
                    .fontSize(13).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                    .borderRadius(10).enabled(!this.busy)
                    .onClick((): void => { void this.handleExtend(); })
                }
              }.width('100%').padding(14).backgroundColor(this.colors.input).borderRadius(14)
            }

            // 2. Model / Agent / Thinking config
            if (this.item && !this.store.endedReason(this.sideChatId)) {
              Column() {
                if (this.agents.length > 1) {
                  this.settingRow($r('app.string.side_chat_setting_agent'), this.currentAgentLabel(),
                    !sideChatIsRunning(this.item), (): void => { this.subPage = 'agent'; })
                  Column().width('100%').height(0.5).backgroundColor(this.colors.border)
                }
                if (this.models.length > 0) {
                  this.settingRow($r('app.string.side_chat_setting_model'), this.currentModelLabel(),
                    true, (): void => { this.subPage = 'model'; })
                  Column().width('100%').height(0.5).backgroundColor(this.colors.border)
                }
                this.settingRow($r('app.string.side_chat_setting_thinking'),
                  this.thinkingLabel(this.item.config.thinkingLevel),
                  true, (): void => { this.subPage = 'thinking'; })
              }.width('100%').backgroundColor(this.colors.input).borderRadius(14).clip(true)
            }

            // 3. Save as formal chat & Manage all temporary chats
            Column() {
              if (this.item && !this.store.endedReason(this.sideChatId)) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 8 }) {
                    Column({ space: 2 }) {
                      Text($r('app.string.side_chat_save_as_chat'))
                        .fontSize(15)
                        .fontColor(this.store.canPromote(this.sideChatId) && !this.busy
                          ? this.colors.foreground : this.colors.secondary)
                      if (this.store.isPromoting(this.sideChatId)) {
                        Text($r('app.string.side_chat_saving_chat')).fontSize(12).fontColor(this.colors.secondary)
                      } else if (this.store.isBusyForPromote(this.sideChatId)) {
                        Text($r('app.string.side_chat_save_busy')).fontSize(12).fontColor(this.colors.secondary)
                      } else if (!this.store.hasMessages(this.sideChatId)) {
                        Text($r('app.string.side_chat_save_empty')).fontSize(12).fontColor(this.colors.secondary)
                      }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    if (this.store.isPromoting(this.sideChatId)) {
                      LoadingProgress().width(16).height(16).color(this.colors.secondary)
                    } else {
                      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
                    }
                  }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 }).alignItems(VerticalAlign.Center)
                }
                .id('side-chat-settings-save')
                .width('100%')
                .backgroundColor(Color.Transparent)
                .enabled(!this.busy && !this.store.isPromoting(this.sideChatId))
                .opacity(this.store.canPromote(this.sideChatId) && !this.busy ? 1 : 0.65)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { void this.handlePromote(); })
                Column().width('100%').height(0.5).backgroundColor(this.colors.border)
              }
              this.settingRow(
                $r('app.string.side_chat_manage_all'),
                `${this.activeList.length}/${this.store.limit}`,
                true,
                (): void => { this.subPage = 'all'; },
              )
            }.width('100%').backgroundColor(this.colors.input).borderRadius(14).clip(true)

            // 4. Delete side chat (destructive)
            Button(this.item && sideChatIsRunning(this.item)
              ? $r('app.string.side_chat_stop_delete_action')
              : $r('app.string.side_chat_delete_action'))
              .id('side-chat-settings-delete')
              .width('100%').height(46)
              .fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger).backgroundColor(this.colors.dangerSoft)
              .borderRadius(14).enabled(!this.busy)
              .onClick((): void => { void this.handleDeleteTarget(this.sideChatId, true); })
          }.width('100%').padding({ left: 16, right: 16, bottom: 24 })
        }.layoutWeight(1).width('100%')
      }
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }
}
