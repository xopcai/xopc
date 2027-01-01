import { capabilityText } from '../common/capabilityText';
import { XOPC_DISABLED_OPACITY } from '../common/designTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { localizeApprovalGrantLabel } from '../model/approvalLocalization';
import { XopcChatModel, XopcChatAgent, XopcSessionApprovalGrant } from '../model/chat';
import { XopcHubRow, XopcListSkeleton, XopcSheetHeader } from './MobileComponents';
import { appSettings } from '../service/settings';
import { userErrorMessage } from '../common/userError';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { XopcAssistantRecord } from '../model/assistant';
import { agentDisplayDescription, agentDisplayName, agentExternalRuntimeBadge, isExternalAgent } from '../common/agentPresentation';
import { XopcProject } from '../model/workspace';

function chatThinkingLabel(level: string): ResourceStr {
  if (level === 'off') return $r('app.string.chat_thinking_off');
  if (level === 'minimal') return $r('app.string.chat_thinking_minimal');
  if (level === 'low') return $r('app.string.chat_thinking_low');
  if (level === 'medium') return $r('app.string.chat_thinking_medium');
  if (level === 'high') return $r('app.string.chat_thinking_high');
  if (level === 'xhigh') return $r('app.string.chat_thinking_xhigh');
  if (level === 'max') return $r('app.string.chat_thinking_max');
  return level;
}

function chatThinkingSummary(model: XopcChatOptionsViewModel): ResourceStr {
  const mode = model.selectedModel()?.thinking?.mode;
  if (mode === 'none' || !mode) return $r('app.string.chat_thinking_unsupported');
  if (mode === 'fixed') return $r('app.string.chat_thinking_fixed');
  return chatThinkingLabel(model.thinkingLevel);
}

@ComponentV2
export struct XopcChatOptions {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param model: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Param assistant: boolean = false;
  @Param assistantRecord: XopcAssistantRecord | null = null;
  @Param conversationTitle: string = '';
  @Param mode: string = 'actions';
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Param contextSummary: ResourceStr = '';
  @Param thinkingBusy: boolean = false;
  @Param modelBusy: boolean = false;
  @Param rememberModel: boolean = true;
  @Event onMode: (mode: string) => void = (_mode: string): void => {};
  @Param canShare: boolean = false;
  @Event onShare: () => void = (): void => {};
  @Param showSchedule: boolean = false;
  @Param scheduleSummary: ResourceStr = '';
  @Event onSchedule: () => void = (): void => {};
  @Event onSearch: () => void = (): void => {};
  @Event onContext: () => void = (): void => {};
  @Event onAgent: (id: string) => void = (_id: string): void => {};
  @Event onAgentInProject: (agentId: string, projectId: string) => void = (_agentId: string, _projectId: string): void => {};
  @Param hasProjectWorkspace: boolean = false;
  @Param canHandoff: boolean = false;
  @Event onFiles: () => void = (): void => {};
  @Event onNewChat: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onRetry: () => void = (): void => {};
  @Local query: string = '';
  @Local pendingExternalAgent: XopcChatAgent | null = null;

  private displayConversationTitle(): string {
    if (this.assistant) return '';
    const trimmed = this.conversationTitle.trim();
    if (!trimmed || trimmed === '新对话' || trimmed === 'New chat') return '';
    return trimmed;
  }

  private supportsThinkingOptions(): boolean {
    const mode = this.model.selectedModel()?.thinking?.mode;
    return (mode === 'levels' || mode === 'toggle') && (this.model.selectedModel()?.thinking?.options?.length ?? 0) > 1;
  }

  private thinkingSummary(): ResourceStr {
    return chatThinkingSummary(this.model);
  }

  private preparationErrorMessage(): ResourceStr {
    const error = this.model.preparationError;
    if (this.model.preparation?.state === 'preparation_failed') {
      if (error.startsWith('Repository has uncommitted changes:')) return $r('app.string.chat_worktree_dirty');
      if (error.startsWith('git rev-parse failed:')) return $r('app.string.chat_worktree_git_unavailable');
      if (error === 'Project workspace is unavailable' || error.startsWith('Local checkout does not exist:')) {
        return $r('app.string.chat_project_folder_unavailable');
      }
      if (error === this.model.preparation?.lastError || error === 'SESSION_PREPARATION_FAILED') {
        return $r('app.string.chat_project_preparation_failed');
      }
    }
    return userErrorMessage(error, 'save');
  }

  private agentText(label: ResourceStr): string {
    return typeof label === 'string' ? label : this.getUIContext().getHostContext()?.resourceManager.getStringSync(label) ?? '';
  }

  private modelName(item: XopcChatModel): string {
    const key = appSettings.effectiveLanguage().startsWith('zh') ? 'zh-CN' : 'en';
    return item.displayNames?.[key] || item.name || item.id;
  }

  private matchingModels(): XopcChatModel[] {
    const search = this.query.trim().toLowerCase();
    return this.model.models.filter((item: XopcChatModel): boolean =>
      (this.modelName(item) + ' ' + (item.name ?? '') + ' ' + item.id).toLowerCase().includes(search));
  }

  private matchesAgent(agent: XopcChatAgent): boolean {
    const query = this.query.trim().toLowerCase();
    if (!query) return true;
    const name = this.agentText(agentDisplayName(agent));
    const description = this.agentText(agentDisplayDescription(agent));
    return (name + ' ' + description + ' ' + (agent.name ?? '') + ' ' + agent.id).toLowerCase().includes(query);
  }

  private appearance(agent: XopcChatAgent): string {
    if (this.assistantRecord?.agentId === agent.id) return this.assistantRecord.appearance;
    if (agent.avatar?.startsWith('xopc:loopi:')) return agent.avatar.endsWith(':care') ? 'loopi-care' : 'loopi';
    return 'configured';
  }

  @Builder agentRow(agent: XopcChatAgent) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        XopcAssistantAvatar({ agentId: agent.id, appearance: this.appearance(agent), avatarReference: agent.avatar ?? '',
          revision: this.assistantRecord?.agentId === agent.id ? this.assistantRecord.revision ?? 0 : 0,
          fallbackLabel: this.agentText(agentDisplayName(agent)), extent: 40, activePage: false, compact: true })
        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(agentDisplayName(agent)).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            if (agentExternalRuntimeBadge(agent)) {
              Text(agentExternalRuntimeBadge(agent))
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .backgroundColor(this.colors.input)
                .borderRadius(999)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            }
          }.width('100%')
          if (agentDisplayDescription(agent)) {
            Text(agentDisplayDescription(agent)).width('100%').fontSize(12).fontColor(this.colors.secondary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (agent.id === this.model.agentId) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent]).accessibilityLevel('no')
        }
      }.width('100%').padding(10)
    }.id('chat-agent-option-' + agent.id).width('100%').constraintSize({ minHeight: 60 }).padding(0)
      .borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14)).backgroundColor(this.colors.chat.card)
      .onClick((): void => {
        if (agent.id === this.model.agentId) { this.onClose(); return; }
        if (isExternalAgent(agent) && !this.hasProjectWorkspace && !this.canHandoff) {
          this.pendingExternalAgent = agent;
          void this.model.loadWorkspaceProjects();
          return;
        }
        this.onAgent(agent.id);
      })
  }

  private approvalTierOptions(): string[] {
    return ['ask', 'auto', 'full'];
  }

  private approvalTierIcon(tier: string, isPlan: boolean): Resource {
    if (isPlan) return $r('sys.symbol.eye');
    if (tier === 'ask') return $r('sys.symbol.lock');
    if (tier === 'full') return $r('sys.symbol.exclamationmark_triangle');
    return $r('sys.symbol.checkmark_shield_fill');
  }

  private approvalTone(): 'warning' | 'accent' | 'neutral' {
    if (this.model.interactionMode === 'plan') return 'accent';
    if (this.model.approvalTier === 'full') return 'warning';
    if (this.model.approvalTier === 'auto') return 'accent';
    return 'neutral';
  }

  private approvalTint(): Resource {
    const tone = this.approvalTone();
    if (tone === 'warning') return this.colors.warningForeground;
    if (tone === 'accent') return this.colors.accent;
    return this.colors.secondary;
  }

  private approvalBadgeBg(): Resource {
    const tone = this.approvalTone();
    if (tone === 'warning') return this.colors.warningFill;
    if (tone === 'accent') return this.colors.accentSoft;
    return this.colors.input;
  }

  private isZh(): boolean {
    return appSettings.effectiveLanguage().startsWith('zh');
  }

  private isCompactInlineThinking(): boolean {
    return this.isZh() && (this.model.selectedModel()?.thinking?.options?.length ?? 0) <= 4;
  }

  @Builder optionQuickTile(label: ResourceStr, symbol: Resource, onTap: () => void, tileId: string = '') {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 6 }) {
        SymbolGlyph(symbol).fontSize(18).fontColor([this.colors.secondary]).accessibilityLevel('no')
        Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').constraintSize({ minHeight: 62 }).justifyContent(FlexAlign.Center)
        .padding({ left: 6, right: 6, top: 10, bottom: 10 }).alignItems(HorizontalAlign.Center)
    }
    .id(tileId)
    .layoutWeight(1)
    .padding(0)
    .borderRadius(this.colors.corner(14))
    .clipShape(this.colors.cornerClip(14))
    .backgroundColor(this.colors.chat.card)
    .onClick((): void => { onTap(); })
  }

  @Builder optionDivider() {
    Divider().strokeWidth(0.5).color(this.colors.border).margin({ left: 46 })
  }

  @Builder optionSectionLabel(label: string) {
    Text(label)
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.colors.tertiary)
      .width('100%')
      .padding({ left: 6, top: 4, bottom: 4 })
  }

  @Builder optionGroupRow(
    symbol: Resource,
    heading: ResourceStr,
    value: ResourceStr,
    onTap: () => void,
    iconTint: Resource = this.colors.secondary,
    badgeBg: Resource | null = null,
    badgeFg: Resource = this.colors.secondary,
    rowId: string = '',
  ) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph(symbol).fontSize(18).fontColor([iconTint]).accessibilityLevel('no')
        Text(heading)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (value !== '') {
          if (badgeBg !== null) {
            Text(value)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(badgeFg)
              .backgroundColor(badgeBg)
              .borderRadius(999)
              .padding({ left: 9, right: 9, top: 4, bottom: 4 })
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 156 })
          } else {
            Text(value)
              .fontSize(13)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 148 })
          }
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary]).accessibilityLevel('no')
      }
      .width('100%')
      .constraintSize({ minHeight: 50 })
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
    }
    .id(rowId)
    .width('100%')
    .padding(0)
    .backgroundColor(Color.Transparent)
    .onClick((): void => { onTap(); })
  }

  @Builder inlineThinkingPills(options: string[]) {
    Row({ space: 2 }) {
      ForEach(options, (level: string) => {
        Button({ type: ButtonType.Capsule }) {
          Text(chatThinkingLabel(level))
            .fontSize(12)
            .fontWeight(level === this.model.thinkingLevel ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(level === this.model.thinkingLevel ? this.colors.onAccent : this.colors.secondary)
            .maxLines(1)
        }
        .id('chat-thinking-inline-' + level)
        .height(28)
        .padding({ left: 9, right: 9 })
        .backgroundColor(level === this.model.thinkingLevel ? this.colors.accent : Color.Transparent)
        .enabled(!this.model.loading && !this.model.saving && !this.thinkingBusy)
        .onClick((): void => {
          if (level !== this.model.thinkingLevel) {
            void this.model.selectThinking(level, this.rememberModel);
          }
        })
      }, (level: string): string => level)
    }
    .padding(2)
    .borderRadius(999)
    .backgroundColor(this.colors.input)
    .opacity(!this.model.loading && !this.model.saving && !this.thinkingBusy ? 1 : XOPC_DISABLED_OPACITY)
  }

  private approvalTierTitle(tier: string, isZh: boolean): string {
    if (tier === 'ask') return isZh ? '谨慎确认' : 'Ask for approval';
    if (tier === 'full') return isZh ? '完全放行' : 'Full access';
    return isZh ? '替我审批' : 'Approve for me';
  }

  private approvalTierDesc(tier: string, isZh: boolean): string {
    if (tier === 'ask') {
      return isZh ? '执行较高风险命令或修改工作区外的内容前询问' : 'Ask before higher-risk commands or changes outside the workspace';
    }
    if (tier === 'full') {
      return isZh ? '工具策略允许时跳过会话审批提示' : 'Skip session approval prompts where tool policies permit';
    }
    return isZh ? '常规操作自动放行，仅在检测到高风险或外部写入时询问' : 'Only ask for actions detected as potentially unsafe or external writes';
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: this.mode === 'model' ? $r('app.string.chat_model') : this.mode === 'thinking' ? $r('app.string.chat_thinking_effort')
          : this.mode === 'approval' ? (appSettings.effectiveLanguage().startsWith('zh') ? '操作审批' : 'Approval mode')
          : this.mode === 'agent' ? $r('app.string.chat_agent')
          : this.mode === 'preparation' ? $r('app.string.chat_project_preparation_title') : $r('app.string.chat_actions'),
        onClose: (): void => { this.onClose(); },
      })
      Column({ space: 8 }) {
      if (this.mode === 'model' || this.mode === 'agent') {
        TextInput({ text: this.query, placeholder: $r('app.string.search') }).onChange((value: string): void => { this.query = value; })
      }
      if (this.model.loading) { XopcListSkeleton() }
      if (this.mode === 'model' && !this.model.loading && !this.model.error && !this.model.models.length) {
        Text($r('app.string.chat_models_empty')).fontColor(this.colors.secondary).width('100%')
      }
      if (this.model.error && this.mode !== 'preparation') {
        Text(userErrorMessage(this.model.error, 'collection')).fontColor(this.colors.secondary)
        Button($r('app.string.refresh')).onClick((): void => { this.onRetry(); })
      }
      List({ space: this.mode === 'actions' ? 0 : 8 }) {
        if (this.mode === 'model') {
          if (this.supportsThinkingOptions() || this.model.fastTier()) {
            ListItem() {
              Column({ space: 10 }) {
                if (this.supportsThinkingOptions()) {
                  Column({ space: 6 }) {
                    Text($r('app.string.chat_thinking_effort'))
                      .fontSize(12)
                      .fontColor(this.colors.secondary)
                      .width('100%')
                    Scroll() {
                      Row({ space: 6 }) {
                        ForEach(this.model.selectedModel()?.thinking?.options || [], (level: string) => {
                          Button({ type: ButtonType.Capsule }) {
                            Text(chatThinkingLabel(level))
                              .fontSize(12)
                              .fontWeight(FontWeight.Medium)
                              .fontColor(level === this.model.thinkingLevel ? this.colors.onAccent : this.colors.foreground)
                          }
                          .height(32)
                          .padding({ left: 12, right: 12 })
                          .backgroundColor(level === this.model.thinkingLevel ? this.colors.accent : this.colors.input)
                          .enabled(!this.model.loading && !this.model.saving && !this.thinkingBusy)
                          .onClick((): void => {
                            if (level !== this.model.thinkingLevel) {
                              void this.model.selectThinking(level, this.rememberModel);
                            }
                          })
                        }, (level: string): string => level)
                      }
                    }
                    .scrollable(ScrollDirection.Horizontal)
                    .scrollBar(BarState.Off)
                    .width('100%')
                  }.width('100%')
                }
                if (this.model.fastTier()) {
                  Row({ space: 12 }) {
                    Column({ space: 2 }) {
                      Text(appSettings.effectiveLanguage().startsWith('zh') ? '极速模式' : 'Fast mode')
                        .fontSize(14).fontColor(this.colors.foreground)
                      Text(this.model.fastModeSubtitle(appSettings.effectiveLanguage()))
                        .fontSize(12).fontColor(this.colors.secondary)
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    Toggle({ type: ToggleType.Switch, isOn: this.model.isFastModeEnabled() })
                      .enabled(!this.model.loading && !this.model.saving && !this.thinkingBusy)
                      .onChange((isOn: boolean): void => {
                        const fast = this.model.fastTier();
                        if (!fast) return;
                        void this.model.selectServiceTier(isOn ? fast.id : 'default');
                      })
                  }.width('100%')
                }
              }
              .width('100%')
              .padding(12)
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.chat.card)
            }
          }
          if (!this.model.loading && !this.model.error && this.model.models.length && !this.matchingModels().length) {
            ListItem() { Text($r('app.string.ms_no_match')).fontColor(this.colors.secondary).padding(12) }
          }
          ForEach(this.matchingModels(), (item: XopcChatModel) => {
            ListItem() {
              XopcHubRow({ heading: (item.id === this.model.modelId ? '✓ ' : '') + this.modelName(item),
                summary: item.id, showChevron: false, onOpen: async (): Promise<void> => { if (await this.model.selectModel(item.id, this.rememberModel)) this.onClose(); } })
            }.enabled(!this.model.loading && !this.model.saving && !this.modelBusy)
          }, (item: XopcChatModel): string => item.id)
        } else if (this.mode === 'thinking') {
          if (this.model.selectedModel()?.thinking?.mode === 'levels' || this.model.selectedModel()?.thinking?.mode === 'toggle') {
            ForEach(this.model.selectedModel()?.thinking?.options || [], (level: string) => {
              ListItem() {
                XopcHubRow({ heading: chatThinkingLabel(level),
                  summary: level === this.model.thinkingLevel ? $r('app.string.chat_thinking_selected') : '',
                  onOpen: async (): Promise<void> => { if (await this.model.selectThinking(level, this.rememberModel)) this.onClose(); } })
              }.enabled(!this.model.loading && !this.model.saving && !this.thinkingBusy)
            }, (level: string): string => level)
          } else {
            ListItem() { Text(this.thinkingSummary()).fontColor(this.colors.secondary).padding(12) }
          }
        } else if (this.mode === 'agent') {
          if (this.pendingExternalAgent) {
            ListItem() {
              Button(appSettings.effectiveLanguage().startsWith('zh') ? '← 返回智能体列表' : '← Back to agents',
                { buttonStyle: ButtonStyleMode.TEXTUAL })
                .onClick((): void => { this.pendingExternalAgent = null; })
            }
            if (this.model.projectsLoading) {
              ListItem() { XopcListSkeleton() }
            } else if (!this.model.workspaceProjects.length) {
              ListItem() {
                Text(appSettings.effectiveLanguage().startsWith('zh')
                  ? '该外部助手运行在电脑端，请先在电脑端为至少一个项目绑定本地目录后再使用。'
                  : 'This external agent runs on your host computer. Bind a local workspace folder to a project on desktop first.')
                  .fontSize(13)
                  .fontColor(this.colors.secondary)
                  .padding(12)
              }
            } else {
              ForEach(this.model.workspaceProjects, (project: XopcProject) => {
                ListItem() {
                  XopcHubRow({
                    heading: project.name,
                    summary: project.workspaceRoot ?? '',
                    onOpen: (): void => {
                      const targetAgent = this.pendingExternalAgent;
                      this.pendingExternalAgent = null;
                      if (targetAgent) this.onAgentInProject(targetAgent.id, project.id);
                    },
                  })
                }
              }, (project: XopcProject): string => project.id)
            }
          } else {
            ForEach(this.model.agents.filter((item: XopcChatAgent): boolean => this.matchesAgent(item)), (item: XopcChatAgent) => {
              ListItem() { this.agentRow(item) }
            }, (item: XopcChatAgent): string => item.id)
          }
        } else if (this.mode === 'approval') {
          ListItem() {
            Text(appSettings.effectiveLanguage().startsWith('zh')
              ? '此处的选择应用于当前对话。'
              : 'This selection applies to this conversation.')
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .width('100%')
              .padding({ left: 4, right: 4, bottom: 4 })
          }
          ForEach(this.approvalTierOptions(), (tierId: string) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  SymbolGlyph(this.approvalTierIcon(tierId, false))
                    .fontSize(18)
                    .fontColor([tierId === 'full' ? this.colors.warningForeground
                      : this.model.approvalTier === tierId ? this.colors.accent : this.colors.secondary])
                    .accessibilityLevel('no')
                  Column({ space: 3 }) {
                    Text(this.approvalTierTitle(tierId, appSettings.effectiveLanguage().startsWith('zh')))
                      .fontSize(15)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(tierId === 'full' ? this.colors.warningForeground : this.colors.foreground)
                      .width('100%')
                    Text(this.approvalTierDesc(tierId, appSettings.effectiveLanguage().startsWith('zh')))
                      .fontSize(12)
                      .fontColor(tierId === 'full' ? this.colors.warningForeground : this.colors.secondary)
                      .width('100%')
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  if (this.model.approvalTier === tierId) {
                    SymbolGlyph($r('sys.symbol.checkmark'))
                      .fontSize(16)
                      .fontColor([tierId === 'full' ? this.colors.warningForeground : this.colors.accent])
                      .accessibilityLevel('no')
                  }
                }.width('100%').padding(12)
              }
              .id('chat-approval-tier-' + tierId)
              .width('100%')
              .padding(0)
              .borderRadius(this.colors.corner(14))
              .clipShape(this.colors.cornerClip(14))
              .backgroundColor(this.model.approvalTier === tierId && tierId === 'full'
                ? this.colors.warningFill
                : this.model.approvalTier === tierId ? this.colors.chat.card : this.colors.input)
              .enabled(!this.thinkingBusy && !this.model.approvalSaving)
              .onClick((): void => {
                if (this.model.approvalTier !== tierId) {
                  void this.model.selectApprovalTier(tierId);
                }
              })
            }
          }, (tierId: string): string => tierId)
          if (!this.model.isDraftConversation) {
            ListItem() {
              Row({ space: 12 }) {
                SymbolGlyph($r('sys.symbol.eye'))
                  .fontSize(18)
                  .fontColor([this.model.interactionMode === 'plan' ? this.colors.accent : this.colors.secondary])
                  .accessibilityLevel('no')
                Column({ space: 2 }) {
                  Text(appSettings.effectiveLanguage().startsWith('zh') ? '只读规划模式 (Plan)' : 'Plan mode (read-only)')
                    .fontSize(15).fontColor(this.colors.foreground)
                  Text(appSettings.effectiveLanguage().startsWith('zh')
                    ? '仅分析与制定计划，不执行文件写入或变更'
                    : 'Inspect and propose a plan without editing files')
                    .fontSize(12).fontColor(this.colors.secondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Toggle({ type: ToggleType.Switch, isOn: this.model.interactionMode === 'plan' })
                  .enabled(!this.thinkingBusy && !this.model.approvalSaving)
                  .onChange((isOn: boolean): void => {
                    void this.model.setPlanMode(isOn);
                  })
              }
              .id('chat-approval-plan-toggle')
              .width('100%')
              .padding(12)
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.chat.card)
            }
          }
          if (!this.model.isDraftConversation && this.model.approvalGrants.length > 0) {
            ListItem() {
              Column({ space: 8 }) {
                Row() {
                  Text(appSettings.effectiveLanguage().startsWith('zh')
                    ? '本会话已记住的授权 (' + this.model.approvalGrants.length + ')'
                    : 'Remembered this session (' + this.model.approvalGrants.length + ')')
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                    .layoutWeight(1)
                  Button(appSettings.effectiveLanguage().startsWith('zh') ? '全部撤销' : 'Clear all',
                    { buttonStyle: ButtonStyleMode.TEXTUAL })
                    .fontSize(12)
                    .fontColor(this.colors.danger)
                    .enabled(!this.model.approvalSaving)
                    .onClick((): void => { void this.model.revokeApprovalGrant('all'); })
                }.width('100%')
                ForEach(this.model.approvalGrants, (grant: XopcSessionApprovalGrant) => {
                  Row({ space: 8 }) {
                    Text(localizeApprovalGrantLabel(grant.label, appSettings.effectiveLanguage().startsWith('zh')))
                      .fontSize(13)
                      .fontColor(this.colors.foreground)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1)
                    Button(appSettings.effectiveLanguage().startsWith('zh') ? '撤销' : 'Revoke',
                      { buttonStyle: ButtonStyleMode.TEXTUAL })
                      .fontSize(12)
                      .fontColor(this.colors.danger)
                      .enabled(!this.model.approvalSaving)
                      .onClick((): void => { void this.model.revokeApprovalGrant(grant.id); })
                  }.width('100%')
                }, (grant: XopcSessionApprovalGrant): string => grant.id)
              }
              .id('chat-approval-grants')
              .width('100%')
              .padding(12)
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.chat.card)
            }
          }
          if (this.thinkingBusy) {
            ListItem() {
              Text(appSettings.effectiveLanguage().startsWith('zh')
                ? '请先停止当前运行中的任务再切换审批模式。'
                : 'Stop the active run before changing approval mode.')
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .padding({ left: 4, right: 4 })
            }
          }
          if (this.model.approvalError) {
            ListItem() {
              Text(this.model.approvalError)
                .fontSize(12)
                .fontColor(this.colors.danger)
                .padding({ left: 4, right: 4 })
            }
          }
        } else if (this.mode === 'preparation') {
          if (this.model.preparationError) {
            ListItem() {
              Column({ space: 8 }) {
                Text(this.preparationErrorMessage()).fontColor(this.colors.danger)
                Button($r('app.string.retry')).enabled(!this.model.preparationBusy).onClick((): void => { this.model.retryPreparation(); })
                if (this.model.preparation?.state === 'preparation_failed'
                  && this.model.preparation?.executionMode === 'managed_worktree') {
                  Button($r('app.string.chat_send_from_project_folder'), { buttonStyle: ButtonStyleMode.NORMAL })
                    .enabled(!this.model.preparationBusy).onClick((): void => { this.model.retryPreparation(true); })
                }
              }
            }
          }
        } else {
          if (this.displayConversationTitle()) {
            ListItem() {
              Column({ space: 3 }) {
                Text(this.isZh() ? '当前对话' : 'Conversation')
                  .fontSize(11)
                  .fontColor(this.colors.secondary)
                Text(this.displayConversationTitle())
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .maxLines(3)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .id('chat-options-title')
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.chat.card)
              .margin({ bottom: 10 })
            }
          }
          ListItem() {
            Row({ space: 8 }) {
              this.optionQuickTile($r('app.string.new_chat'), $r('sys.symbol.square_and_pencil'), (): void => { this.onNewChat(); }, 'chat-option-new')
              this.optionQuickTile($r('app.string.chat_session_files'), $r('sys.symbol.folder'), (): void => { this.onFiles(); }, 'chat-option-files')
              this.optionQuickTile($r('app.string.chat_search_in_conversation'), $r('sys.symbol.magnifyingglass'), (): void => { this.onSearch(); }, 'chat-option-search')
              if (this.canShare) {
                this.optionQuickTile($r('app.string.share_session_title'), $r('sys.symbol.share'), (): void => { this.onShare(); }, 'chat-option-share')
              }
            }.width('100%').margin({ bottom: 12 })
          }
          ListItem() {
            Column() {
              this.optionSectionLabel(this.isZh() ? '模型与对话' : 'Model & Chat')
              Column() {
                if (!this.assistant) {
                  this.optionGroupRow(
                    $r('sys.symbol.person'),
                    $r('app.string.chat_agent'),
                    this.model.agentName(),
                    (): void => { this.onMode('agent'); },
                    this.colors.secondary,
                    null,
                    this.colors.secondary,
                    'chat-option-agent',
                  )
                  this.optionDivider()
                }
                this.optionGroupRow(
                  $r('sys.symbol.waveform'),
                  $r('app.string.chat_model'),
                  this.model.modelName(appSettings.effectiveLanguage()),
                  (): void => { this.onMode('model'); },
                  this.colors.secondary,
                  null,
                  this.colors.secondary,
                  'chat-option-model',
                )
                this.optionDivider()
                if (this.supportsThinkingOptions()) {
                  Column({ space: this.isCompactInlineThinking() ? 0 : 8 }) {
                    Row({ space: 12 }) {
                      Button({ type: ButtonType.Normal }) {
                        Row({ space: 12 }) {
                          SymbolGlyph($r('sys.symbol.slider_horizontal_2'))
                            .fontSize(18)
                            .fontColor([this.colors.secondary])
                            .accessibilityLevel('no')
                          Text($r('app.string.chat_thinking_effort'))
                            .fontSize(15)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.colors.foreground)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .layoutWeight(1)
                        }.width('100%').justifyContent(FlexAlign.Start).alignItems(VerticalAlign.Center)
                      }
                      .id('chat-option-thinking')
                      .layoutWeight(1)
                      .padding({ top: 4, bottom: 4 })
                      .backgroundColor(Color.Transparent)
                      .onClick((): void => { this.onMode('thinking'); })
                      if (this.isCompactInlineThinking()) {
                        this.inlineThinkingPills(this.model.selectedModel()?.thinking?.options || [])
                      } else {
                        SymbolGlyph($r('sys.symbol.chevron_right'))
                          .fontSize(14)
                          .fontColor([this.colors.tertiary])
                          .accessibilityLevel('no')
                      }
                    }.width('100%').constraintSize({ minHeight: 36 }).alignItems(VerticalAlign.Center)
                    if (!this.isCompactInlineThinking()) {
                      Scroll() {
                        this.inlineThinkingPills(this.model.selectedModel()?.thinking?.options || [])
                      }
                      .scrollable(ScrollDirection.Horizontal)
                      .scrollBar(BarState.Off)
                      .width('100%')
                      .padding({ left: 30 })
                    }
                  }
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 8, bottom: 8 })
                } else {
                  this.optionGroupRow(
                    $r('sys.symbol.slider_horizontal_2'),
                    $r('app.string.chat_thinking_effort'),
                    this.thinkingSummary(),
                    (): void => { this.onMode('thinking'); },
                    this.colors.secondary,
                    null,
                    this.colors.secondary,
                    'chat-option-thinking',
                  )
                }
                if (this.model.fastTier()) {
                  this.optionDivider()
                  Row({ space: 12 }) {
                    SymbolGlyph($r('sys.symbol.bolt'))
                      .fontSize(18)
                      .fontColor([this.model.isFastModeEnabled() ? this.colors.accent : this.colors.secondary])
                      .accessibilityLevel('no')
                    Column({ space: 2 }) {
                      Text(this.isZh() ? '极速模式' : 'Fast mode')
                        .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                      Text(this.model.fastModeSubtitle(appSettings.effectiveLanguage()))
                        .fontSize(12).fontColor(this.colors.secondary)
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    Toggle({ type: ToggleType.Switch, isOn: this.model.isFastModeEnabled() })
                      .enabled(!this.model.loading && !this.model.saving && !this.thinkingBusy)
                      .onChange((isOn: boolean): void => {
                        const fast = this.model.fastTier();
                        if (!fast) return;
                        void this.model.selectServiceTier(isOn ? fast.id : 'default');
                      })
                  }
                  .id('chat-fast-mode-toggle')
                  .width('100%')
                  .constraintSize({ minHeight: 52 })
                  .padding({ left: 14, right: 14, top: 8, bottom: 8 })
                  .opacity(!this.model.loading && !this.model.saving && !this.thinkingBusy ? 1 : XOPC_DISABLED_OPACITY)
                }
              }
              .width('100%')
              .borderRadius(this.colors.corner(16))
              .clipShape(this.colors.cornerClip(16))
              .backgroundColor(this.colors.chat.card)
            }.width('100%').margin({ bottom: 10 })
          }
          ListItem() {
            Column() {
              this.optionSectionLabel(this.isZh() ? '安全与会话' : 'Safety & Session')
              Column() {
                this.optionGroupRow(
                  this.approvalTierIcon(this.model.approvalTier, this.model.interactionMode === 'plan'),
                  this.isZh() ? '操作审批' : 'Approval mode',
                  this.model.approvalSummary(appSettings.effectiveLanguage()),
                  (): void => {
                    void this.model.refreshInteractionPolicy();
                    this.onMode('approval');
                  },
                  this.approvalTint(),
                  this.approvalBadgeBg(),
                  this.approvalTint(),
                  'chat-option-approval',
                )
                this.optionDivider()
                this.optionGroupRow(
                  $r('sys.symbol.rectangle_stack'),
                  $r('app.string.chat_context'),
                  this.contextSummary,
                  (): void => { this.onContext(); },
                  this.colors.secondary,
                  null,
                  this.colors.secondary,
                  'chat-option-context',
                )
                if (this.showSchedule) {
                  this.optionDivider()
                  this.optionGroupRow(
                    $r('sys.symbol.clock'),
                    $r('app.string.chat_schedule_entry_title'),
                    this.scheduleSummary,
                    (): void => { this.onSchedule(); },
                    this.colors.secondary,
                    null,
                    this.colors.secondary,
                    'chat-option-schedule',
                  )
                }
              }
              .width('100%')
              .borderRadius(this.colors.corner(16))
              .clipShape(this.colors.cornerClip(16))
              .backgroundColor(this.colors.chat.card)
            }.width('100%').margin({ bottom: 8 })
          }
        }
      }.layoutWeight(1).width('100%')
      }.padding({ left: 20, right: 20, bottom: 16 }).width('100%').layoutWeight(1)
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }
}
