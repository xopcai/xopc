import { LengthMetrics } from '@kit.ArkUI';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { XopcAssistantPendingItem } from '../repository/assistantOverviewRepository';
import { xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { SEGMENTED_PAGE_TAP_SLOP_VP, XopcPagerProgress, XopcSegmentedTabs } from './SegmentedTabs';
import { artifactMedia, chatProductCapability } from '../common/chatRichContent';
import { isCompletedOneTimeAutomation } from '../common/workspaceProtocol';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcHistoryMedia, XopcProductReference } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { XopcAssistantRecord } from '../model/assistant';
import {
  assistantAddFocusRulePrompt,
  assistantAdjustFollowUpPrompt,
  assistantAdjustSchedulePrompt,
  assistantFollowingStarterPrompts,
  assistantNewFollowUpPrompt,
  assistantNewSchedulePrompt,
  assistantNewTaskPrompt,
  assistantTaskStarterPrompts,
  assistantWorkStatus,
  XopcAssistantDelivery,
  XopcAssistantWorkGroup,
  XopcAssistantWorkItem,
  XopcAutonomyPromotion,
  XopcFocusRule,
  XopcFocusRuleMode,
  XopcProactiveMatter,
  XopcProactiveOneShot,
  XopcProactiveRecurring,
} from '../model/assistantOverview';
import { XopcAutomation } from '../model/workspace';
import { appSettings } from '../service/settings';
import { generatedMusicPlayback } from '../service/generatedMusicPlayback';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcAssistantOverviewViewModel } from '../viewmodel/assistantOverviewViewModel';
import { XopcChatMediaView } from './ChatMediaView';
import { XopcInlineBanner, XopcListSkeleton, XopcPaginationFooter } from './MobileComponents';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { XopcAssistantLibraryThumbnail } from './AssistantLibraryThumbnail';

interface XopcOverviewRow {
  title: ResourceStr;
  subtitle: ResourceStr;
  stamp: string;
  symbol?: Resource;
  marker?: ResourceColor;
  attention?: boolean;
  delivery?: XopcAssistantDelivery;
  onOpen: () => void;
}

interface XopcAssistantDeliveryPreview {
  file: XopcHistoryMedia;
  conversationId: string;
}

interface XopcOverviewWorkSection {
  label: ResourceStr;
  items: XopcAssistantWorkItem[];
  attention?: boolean;
}

interface XopcInlineActionChip {
  label: ResourceStr;
  symbol?: Resource;
  tone?: 'neutral' | 'accent' | 'danger';
  disabled?: boolean;
  testId?: string;
  onPress: () => void;
}

const TAB_TASKS: number = 0;
const TAB_FOLLOWING: number = 1;
const TAB_LIBRARY: number = 2;
const ASSISTANT_HEADER_TRAVEL: number = 60;
const ASSISTANT_AVATAR_EXPANDED: number = 116;
const ASSISTANT_AVATAR_COMPACT: number = 68;
const ASSISTANT_AVATAR_IMAGE_EXPANDED: number = 110;

@ComponentV2
export struct XopcAssistantOverview {
  @Param record: XopcAssistantRecord | null = null;
  @Param activePage: boolean = true;
  @Param canShareConversation: boolean = false;
  @Event onClose: () => void = (): void => {};
  @Event onDraftInChat: (prompt: string) => void = (_prompt: string): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local model: XopcAssistantOverviewViewModel = new XopcAssistantOverviewViewModel();
  @Local selectedTab: number = TAB_TASKS;
  @Local headerTravel: number = 0;
  @Local deliveryPreview?: XopcAssistantDeliveryPreview;
  private pager: SwiperController = new SwiperController();
  private pagerProgress: XopcPagerProgress = new XopcPagerProgress();
  @Computed get headerProgress(): number { return this.headerTravel / ASSISTANT_HEADER_TRAVEL; }
  @Computed get avatarExtent(): number {
    return ASSISTANT_AVATAR_EXPANDED - (ASSISTANT_AVATAR_EXPANDED - ASSISTANT_AVATAR_COMPACT) * this.headerProgress;
  }
  @Computed get selectedTabKey(): string {
    if (this.selectedTab === TAB_FOLLOWING) return 'following';
    if (this.selectedTab === TAB_LIBRARY) return 'library';
    return 'tasks';
  }

  aboutToAppear(): void { this.refresh(); }
  aboutToDisappear(): void { this.model.dispose(); }

  @Monitor('activePage')
  refresh(): void {
    if (!this.activePage || !this.record?.conversationId) return;
    void this.model.work();
    void this.model.loadPending();
    void this.model.loadPrompt(this.record.conversationId);
    void this.model.loadFollowing();
    void this.model.loadPromotions();
    void this.model.loadSchedules();
    void this.model.loadFocusRules();
    if (this.selectedTab === TAB_LIBRARY) void this.model.loadDeliveries();
  }

  private selectTab(index: number): void {
    if (this.selectedTab === index) return;
    this.selectedTab = index;
    if (index === TAB_LIBRARY && !this.model.deliveryLoaded && !this.model.deliveryError) {
      void this.model.loadDeliveries();
    } else if (index === TAB_FOLLOWING) {
      if (!this.model.followingLoaded && !this.model.followingError) void this.model.loadFollowing();
      if (!this.model.promotionsLoaded && !this.model.promotionsError) void this.model.loadPromotions();
      if (!this.model.schedulesLoaded && !this.model.scheduleError) void this.model.loadSchedules();
      if (!this.model.focusRulesLoaded && !this.model.focusRulesError) void this.model.loadFocusRules();
    }
  }

  private tabIndexForKey(key: string): number {
    if (key === 'following') return TAB_FOLLOWING;
    if (key === 'library') return TAB_LIBRARY;
    return TAB_TASKS;
  }

  private language(): string {
    return appSettings.effectiveLanguage();
  }

  private draftInChat(prompt: string): void {
    this.onDraftInChat(prompt);
  }

  private scrollHeader(xOffset: number, yOffset: number, source: ScrollSource, tabIndex: number): OffsetResult {
    if (tabIndex !== this.selectedTab || (source !== ScrollSource.DRAG && source !== ScrollSource.FLING
      && source !== ScrollSource.OTHER_USER_INPUT)) {
      return { xOffset, yOffset };
    }
    const next = Math.max(0, Math.min(ASSISTANT_HEADER_TRAVEL, this.headerTravel + yOffset));
    const consumed = next - this.headerTravel;
    if (consumed !== 0) this.headerTravel = next;
    // Apply each part of the scroll to either the header or the content.
    return { xOffset, yOffset: yOffset - consumed };
  }

  private time(timestamp: number, withTime: boolean = false): string {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    const locale = this.language().startsWith('zh') ? 'zh-CN' : 'en-US';
    const date = new Date(timestamp);
    return date.toLocaleDateString(locale, withTime
      ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
      : { month: 'numeric', day: 'numeric' });
  }

  private status(item: XopcAssistantWorkItem): ResourceStr {
    switch (assistantWorkStatus(item)) {
      case 'queued': return $r('app.string.status_queued');
      case 'running': return $r('app.string.status_running');
      case 'waiting_user': return $r('app.string.task_status_waiting_user');
      case 'completed': return $r('app.string.task_status_completed');
      case 'failed': return $r('app.string.status_failed');
      case 'cancelled': return $r('app.string.status_cancelled');
      default: return assistantWorkStatus(item);
    }
  }

  private marker(item: XopcAssistantWorkItem): ResourceColor | undefined {
    const status = assistantWorkStatus(item);
    if (status === 'failed') return this.colors.danger;
    if (item.attention || status === 'waiting_user') {
      return this.colors.attentionForeground;
    }
    if (status === 'completed') return this.colors.success;
    if (status === 'running') return this.colors.accent;
    return undefined;
  }

  private taskSymbol(item: XopcAssistantWorkItem): Resource {
    const status = assistantWorkStatus(item);
    if (status === 'completed') return $r('sys.symbol.checkmark_circle');
    if (status === 'failed') return $r('sys.symbol.exclamationmark_circle');
    if (status === 'running' || status === 'queued' || status === 'waiting_user') return $r('sys.symbol.clock');
    return $r('sys.symbol.circle');
  }

  private historyTitle(id: string): Resource {
    if (id === 'today') return $r('app.string.chat_today');
    if (id === 'week') return $r('app.string.chat_this_week');
    return $r('app.string.chat_earlier');
  }

  private focusModeLabel(mode: XopcFocusRuleMode): Resource {
    if (mode === 'mute') return $r('app.string.assistant_overview_focus_mode_mute');
    if (mode === 'briefing_topic') return $r('app.string.assistant_overview_focus_mode_briefing');
    return $r('app.string.assistant_overview_focus_mode_watch');
  }

  private focusModeBackground(mode: XopcFocusRuleMode): Resource {
    if (mode === 'mute') return this.colors.grouped;
    if (mode === 'briefing_topic') return this.colors.successSoft;
    return this.colors.accentSoft;
  }

  private focusModeForeground(mode: XopcFocusRuleMode): Resource {
    if (mode === 'mute') return this.colors.secondary;
    if (mode === 'briefing_topic') return this.colors.success;
    return this.colors.accent;
  }

  private matterStatusLabel(status: string): Resource {
    if (status === 'waiting_user') return $r('app.string.assistant_overview_status_waiting');
    if (status === 'paused') return $r('app.string.paused');
    return $r('app.string.assistant_overview_status_active');
  }

  private async handleAcceptPromotion(id: string): Promise<void> {
    const ok = await this.model.acceptPromotion(id);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleDismissPromotion(id: string): Promise<void> {
    const ok = await this.model.dismissPromotion(id);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleToggleRecurring(item: XopcProactiveRecurring): Promise<void> {
    const ok = await this.model.toggleRecurringAttention(item);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleStopRecurring(item: XopcProactiveRecurring): Promise<void> {
    const ok = await this.model.stopRecurringAttention(item);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleToggleSchedule(item: XopcAutomation): Promise<void> {
    const ok = await this.model.toggleScheduleEnabled(item);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleRunSchedule(item: XopcAutomation): Promise<void> {
    const ok = await this.model.runScheduleNow(item);
    xopcToast(this.getUIContext(), ok
      ? $r('app.string.assistant_overview_schedule_started')
      : $r('app.string.assistant_overview_action_failed'));
  }

  private async handleToggleFocusRule(rule: XopcFocusRule): Promise<void> {
    const ok = await this.model.toggleFocusRuleEnabled(rule);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private async handleDeleteFocusRule(rule: XopcFocusRule): Promise<void> {
    const ok = await this.model.deleteFocusRule(rule);
    if (!ok) xopcToast(this.getUIContext(), $r('app.string.assistant_overview_action_failed'));
  }

  private referenceRoute(reference?: XopcProductReference): string {
    if (!chatProductCapability(reference, 'open')) return '';
    switch (reference?.kind) {
      case 'note': return 'notes';
      case 'file': return 'files';
      case 'task': return 'tasks';
      case 'project': return 'projects';
      case 'automation': return 'automations';
      case 'session': return 'chat';
      default: return '';
    }
  }

  private returnToDeliverySource(item: XopcAssistantDelivery): void {
    if (item.task?.id) this.onNavigate({ page: 'tasks', itemId: item.task.id });
    else this.onClose();
  }

  private deliveryScope(item: XopcAssistantDelivery): string {
    return item.task?.conversationId ?? this.record?.conversationId ?? '';
  }

  private deliveryFile(item: XopcAssistantDelivery): XopcHistoryMedia | undefined {
    const artifact = item.artifact;
    if (artifact?.availability !== 'available') return undefined;
    const uri = artifact.uri ?? '';
    if (uri ? /^(xopc-file:|xopc-file-version:|xopc-space:|xopc-attachment:\/\/notes\/|media:\/\/|data:)/.test(uri)
      : !!artifact.workspaceRelativePath) {
      return artifactMedia(artifact);
    }
    return undefined;
  }

  private deliveryThumbnailFile(item: XopcAssistantDelivery): XopcHistoryMedia | undefined {
    const file = this.deliveryFile(item);
    if (file) return file;
    const reference = item.reference;
    if (!item.artifact && reference?.id && this.referenceRoute(reference) === 'files') {
      return { id: reference.id, name: reference.title, type: 'file', mimeType: '', size: 0,
        uri: 'xopc-file:' + encodeURIComponent(reference.id) };
    }
    return undefined;
  }

  private openDelivery(item: XopcAssistantDelivery): void {
    const file = this.deliveryFile(item);
    const scope = this.deliveryScope(item);
    if (file) {
      this.deliveryPreview = { file, conversationId: scope };
      return;
    }
    const reference = item.reference;
    const page = this.referenceRoute(reference);
    if (page && reference?.id) {
      this.onNavigate({ page, itemId: reference.id });
      return;
    }
    const artifact = item.artifact;
    const expected = '/api/music-generation/sessions/' + encodeURIComponent(scope) + '/jobs/' +
      encodeURIComponent(artifact?.artifactId ?? '') + '/audio';
    const context = this.getUIContext().getHostContext();
    if (scope && context && artifact?.availability === 'available' && artifact.uri === expected) {
      if (!generatedMusicPlayback.matches(scope, artifact.artifactId)) {
        void generatedMusicPlayback.play({ id: artifact.artifactId, conversationId: scope,
          title: artifact.title, sourceTitle: item.task?.title ?? this.record?.displayName ?? '' });
      }
      generatedMusicPlayback.open();
      return;
    }
    this.returnToDeliverySource(item);
  }

  @Builder entry($$: XopcOverviewRow) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 14 }) {
        if ($$.delivery) {
          XopcAssistantLibraryThumbnail({ file: this.deliveryThumbnailFile($$.delivery),
            conversationId: this.deliveryScope($$.delivery),
            mediaKind: $$.delivery.artifact?.kind ?? $$.delivery.reference?.kind ?? '' })
        } else {
          Stack({ alignContent: Alignment.Center }) {
            SymbolGlyph($$.symbol ?? $r('sys.symbol.checkmark_circle')).fontSize(19)
              .fontColor([$$.attention ? this.colors.attentionForeground : this.colors.secondary])
          }.width(32).height(32).borderRadius(this.colors.corner(10))
            .backgroundColor($$.attention ? this.colors.attentionFill : this.colors.grouped)
            .accessibilityLevel('no')
        }
        Column({ space: 5 }) {
          Text($$.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .lineHeight('22fp').width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 6 }) {
            if ($$.marker !== undefined) { Blank().width(6).height(6).borderRadius(3).backgroundColor($$.marker) }
            Text($$.subtitle).fontSize(13)
              .fontColor($$.attention ? this.colors.attentionForeground : this.colors.secondary).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
            if ($$.stamp) {
              Text('·').fontSize(13).fontColor(this.colors.tertiary)
              Text($$.stamp).fontSize(13).fontColor(this.colors.secondary).maxLines(1).flexShrink(0)
            }
          }.width('100%').alignItems(VerticalAlign.Center)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([this.colors.tertiary])
          .accessibilityLevel('no')
      }.width('100%').padding({ left: 16, right: 16, top: 14, bottom: 14 })
    }.width('100%').constraintSize({ minHeight: $$.delivery ? 88 : 70 }).padding(0)
      .backgroundColor(Color.Transparent)
      .onClick((): void => { $$.onOpen(); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder groupHeading(label: ResourceStr) {
    Text(label).fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
      .width('100%').padding({ left: 4, right: 4 })
  }

  @Builder rowDivider() {
    Row() {
      Column().width('100%').height(0.5).backgroundColor(this.colors.border).opacity(0.55)
    }.width('100%').padding({ left: 16, right: 16 })
  }

  @Builder inlineAction($$: XopcInlineActionChip) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 5 }) {
        if ($$.symbol) {
          SymbolGlyph($$.symbol).fontSize(13).fontColor([
            $$.tone === 'accent' ? this.colors.accent
              : $$.tone === 'danger' ? this.colors.danger : this.colors.secondary
          ]).accessibilityLevel('no')
        }
        Text($$.label).fontSize(13).fontWeight(FontWeight.Medium).maxLines(1)
          .fontColor($$.tone === 'accent' ? this.colors.accent
            : $$.tone === 'danger' ? this.colors.danger : this.colors.foreground)
      }.padding({ left: 12, right: 12, top: 6, bottom: 6 })
    }.id($$.testId ?? '').constraintSize({ minHeight: 34 }).padding(0)
      .borderRadius(this.colors.corner(17))
      .backgroundColor($$.tone === 'accent' ? this.colors.accentSoft
        : $$.tone === 'danger' ? this.colors.dangerSoft : this.colors.grouped)
      .enabled(!($$.disabled ?? false))
      .opacity($$.disabled ? 0.5 : 1)
      .onClick((): void => { $$.onPress(); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder starterChip(prompt: string, testId: string) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.message')).fontSize(14).fontColor([this.colors.accent]).accessibilityLevel('no')
        Text(prompt).fontSize(14).fontColor(this.colors.foreground).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([this.colors.tertiary]).accessibilityLevel('no')
      }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 }).alignItems(VerticalAlign.Center)
    }.id(testId).width('100%').constraintSize({ minHeight: 42 }).padding(0)
      .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.grouped)
      .onClick((): void => { this.draftInChat(prompt); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder workRow(item: XopcAssistantWorkItem, attention: boolean = false) {
    Column() {
      this.entry({ title: item.title, subtitle: this.status(item), stamp: this.time(item.updatedAt),
        symbol: attention ? $r('sys.symbol.bell') : this.taskSymbol(item),
        marker: attention ? this.colors.attentionForeground : this.marker(item), attention,
        onOpen: (): void => { this.onNavigate({ page: 'tasks', itemId: item.id }); } })
    }.id('assistant-overview-task-' + item.id).width('100%')
  }

  @Builder workGroup($$: XopcOverviewWorkSection) {
    Column({ space: 10 }) {
      this.groupHeading($$.label)
      Column() {
        if ($$.attention && this.model.prompt) {
          this.entry({ title: this.model.prompt.question, subtitle: $r('app.string.assistant_overview_attention'), stamp: '',
            symbol: $r('sys.symbol.bell'), marker: this.colors.attentionForeground, attention: true, onOpen: this.onClose })
        }
        ForEach($$.items, (item: XopcAssistantWorkItem) => {
          this.workRow(item, $$.attention ?? false)
        }, (item: XopcAssistantWorkItem): string => item.id)
        if ($$.attention) {
          if (this.model.pendingLoading && !this.model.pendingLoaded) { XopcListSkeleton() }
          if (this.model.pendingError) {
            Button($r('app.string.ada_pending_retry')).enabled(!this.model.pendingLoading)
              .onClick((): void => { void this.model.loadPending(); })
          }
          ForEach(this.model.pendingItems, (item: XopcAssistantPendingItem) => {
            this.pendingRow(item)
          }, (item: XopcAssistantPendingItem): string => item.id)
        }
      }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clip(true)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder tasks() {
    Column({ space: 20 }) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(15).fontColor([this.colors.accent]).accessibilityLevel('no')
            Text($r('app.string.assistant_overview_new_task')).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).justifyContent(FlexAlign.Center)
        }.id('assistant-overview-new-task').constraintSize({ minHeight: 42 }).padding(0)
          .borderRadius(this.colors.corner(21)).backgroundColor(this.colors.panel)
          .onClick((): void => { this.draftInChat(assistantNewTaskPrompt(this.language())); }, SEGMENTED_PAGE_TAP_SLOP_VP)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.model.workLoading && !this.model.workLoaded) { XopcListSkeleton() }
      if (this.model.attentionCount > 0 || this.model.pendingLoading || this.model.pendingError) {
        this.workGroup({ label: $r('app.string.assistant_overview_attention'), items: this.model.attention, attention: true })
      }
      if (this.model.active.length) {
        this.workGroup({ label: $r('app.string.assistant_overview_current'), items: this.model.active })
      }
      ForEach(this.model.groups, (group: XopcAssistantWorkGroup) => {
        this.workGroup({ label: this.historyTitle(group.id), items: group.items })
      }, (group: XopcAssistantWorkGroup): string => group.id)
      if (this.model.tasksEmpty) {
        Column({ space: 14 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(28).fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
          Text($r('app.string.assistant_overview_tasks_empty')).fontSize(14).fontColor(this.colors.secondary)
            .textAlign(TextAlign.Center).lineHeight('20fp')
          Column({ space: 8 }) {
            ForEach(assistantTaskStarterPrompts(this.language()), (prompt: string, index: number) => {
              this.starterChip(prompt, 'assistant-overview-task-starter-' + index)
            }, (prompt: string): string => prompt)
          }.width('100%')
        }.id('assistant-overview-tasks-empty').width('100%').padding(20)
          .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
      }
      if (this.model.workError || this.model.moreWork) {
        XopcPaginationFooter({ loadingPage: this.model.workLoading, failedPage: !!this.model.workError,
          onLoad: (): void => { void this.model.work(this.model.moreWork); } })
      }
    }.id('assistant-overview-task-list').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ top: 4, bottom: 24 })
  }

  private requiresPendingApproval(item: XopcAssistantPendingItem): boolean {
    return Boolean(item.preparedPayload?.preparedDraft || (item.proposedAction && item.proposedAction.kind !== 'acknowledge'));
  }

  private async approvePending(item: XopcAssistantPendingItem): Promise<void> {
    if (this.requiresPendingApproval(item)) {
      const message = item.title + '\n\n' + (item.proposedAction?.label ?? '') + '\n\n' + (item.preparedPayload?.preparedDraft ?? '');
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.ada_pending_approve'), message, confirmLabel: $r('app.string.ada_pending_approve'),
      });
      if (!confirmed || !this.activePage) return;
    }
    await this.model.resolvePending(item.id, 'approve');
  }

  @Builder pendingRow(item: XopcAssistantPendingItem) {
    Column({ space: 8 }) {
      Text(item.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
      Text(item.summary).fontSize(13).fontColor(this.colors.secondary)
      Row({ space: 8 }) {
        Button(this.requiresPendingApproval(item) ? $r('app.string.ada_pending_approve') : $r('app.string.ada_pending_handled'))
          .enabled(!this.model.pendingLoading && !this.model.pendingError)
          .onClick((): void => { void this.approvePending(item); })
        Button($r('app.string.ada_pending_digest')).enabled(!this.model.pendingLoading && !this.model.pendingError)
          .onClick((): void => { void this.model.resolvePending(item.id, 'move_to_digest'); })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
  }

  @Builder promotionCard(item: XopcAutonomyPromotion) {
    Column({ space: 10 }) {
      Column({ space: 4 }) {
        Text(item.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .lineHeight('22fp').width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (item.summary) {
          Text(item.summary).fontSize(13).fontColor(this.colors.secondary).lineHeight('19fp')
            .width('100%').maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
      Row({ space: 8 }) {
        Text($r('app.string.assistant_overview_promotion_streak', item.consecutiveApprovals)).fontSize(12)
          .fontColor(this.colors.accent).padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .borderRadius(this.colors.corner(8)).backgroundColor(this.colors.accentSoft)
        if (item.safetyBoundary) {
          Text(item.safetyBoundary).fontSize(12).fontColor(this.colors.secondary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      Row({ space: 8 }) {
        this.inlineAction({
          label: $r('app.string.assistant_overview_promotion_accept'),
          tone: 'accent',
          disabled: this.model.busyPromotionId === item.id,
          testId: 'assistant-overview-promotion-accept-' + item.id,
          onPress: (): void => { void this.handleAcceptPromotion(item.id); },
        })
        this.inlineAction({
          label: $r('app.string.assistant_overview_promotion_dismiss'),
          tone: 'neutral',
          disabled: this.model.busyPromotionId === item.id,
          testId: 'assistant-overview-promotion-dismiss-' + item.id,
          onPress: (): void => { void this.handleDismissPromotion(item.id); },
        })
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('assistant-overview-promotion-' + item.id).width('100%').padding(16)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
      .alignItems(HorizontalAlign.Start)
  }

  @Builder matterRow(item: XopcProactiveMatter) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph(item.status === 'waiting_user' ? $r('sys.symbol.bell') : $r('sys.symbol.eye')).fontSize(18)
            .fontColor([item.status === 'waiting_user' ? this.colors.attentionForeground : this.colors.secondary])
        }.width(32).height(32).borderRadius(this.colors.corner(10))
          .backgroundColor(item.status === 'waiting_user' ? this.colors.attentionFill : this.colors.grouped)
          .accessibilityLevel('no')
        Column({ space: 4 }) {
          Text(item.title || $r('app.string.assistant_overview_fallback_followup')).fontSize(16)
            .fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).lineHeight('22fp')
            .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (item.lastSummary || item.goal) {
            Text(item.lastSummary || item.goal || '').fontSize(13).fontColor(this.colors.secondary)
              .lineHeight('19fp').width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          Row({ space: 6 }) {
            Blank().width(6).height(6).borderRadius(3)
              .backgroundColor(item.status === 'waiting_user' ? this.colors.attentionForeground
                : item.status === 'paused' ? this.colors.tertiary : this.colors.accent)
            Text(this.matterStatusLabel(item.status)).fontSize(12)
              .fontColor(item.status === 'waiting_user' ? this.colors.attentionForeground : this.colors.secondary)
              .maxLines(1)
            if (item.nextCheckAt && item.nextCheckAt > 0) {
              Text('·').fontSize(12).fontColor(this.colors.tertiary)
              Text($r('app.string.assistant_overview_next_check', this.time(item.nextCheckAt, true))).fontSize(12)
                .fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1)
            }
          }.width('100%').alignItems(VerticalAlign.Center)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Top)
      Row({ space: 8 }) {
        this.inlineAction({
          label: $r('app.string.assistant_overview_adjust_in_chat'),
          symbol: $r('sys.symbol.message'),
          tone: 'neutral',
          testId: 'assistant-overview-matter-adjust-' + item.id,
          onPress: (): void => { this.draftInChat(assistantAdjustFollowUpPrompt(item.title, this.language())); },
        })
      }.width('100%').padding({ left: 44 })
    }.id('assistant-overview-matter-' + item.id).width('100%').padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder oneShotRow(item: XopcProactiveOneShot) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.clock')).fontSize(18).fontColor([this.colors.secondary])
        }.width(32).height(32).borderRadius(this.colors.corner(10))
          .backgroundColor(this.colors.grouped).accessibilityLevel('no')
        Column({ space: 4 }) {
          Text(item.taskTitle || item.subject || $r('app.string.assistant_overview_fallback_followup')).fontSize(16)
            .fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).lineHeight('22fp')
            .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (item.waitSummary || item.summary) {
            Text(item.waitSummary || item.summary || '').fontSize(13).fontColor(this.colors.secondary)
              .lineHeight('19fp').width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          Row({ space: 6 }) {
            Blank().width(6).height(6).borderRadius(3).backgroundColor(this.colors.accent)
            Text($r('app.string.assistant_overview_status_oneshot')).fontSize(12).fontColor(this.colors.secondary)
            if (item.checkAt > 0) {
              Text('·').fontSize(12).fontColor(this.colors.tertiary)
              Text(this.time(item.checkAt, true)).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
            }
          }.width('100%').alignItems(VerticalAlign.Center)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Top)
      Row({ space: 8 }) {
        this.inlineAction({
          label: $r('app.string.assistant_overview_adjust_in_chat'),
          symbol: $r('sys.symbol.message'),
          tone: 'neutral',
          testId: 'assistant-overview-oneshot-adjust-' + item.followUpId,
          onPress: (): void => {
            this.draftInChat(assistantAdjustFollowUpPrompt(item.taskTitle || item.subject, this.language()));
          },
        })
      }.width('100%').padding({ left: 44 })
    }.id('assistant-overview-oneshot-' + item.followUpId).width('100%').padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder recurringRow(item: XopcProactiveRecurring) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.eye')).fontSize(18).fontColor([this.colors.secondary])
        }.width(32).height(32).borderRadius(this.colors.corner(10))
          .backgroundColor(this.colors.grouped).accessibilityLevel('no')
        Column({ space: 4 }) {
          Text(item.subject || item.summary || $r('app.string.assistant_overview_fallback_followup')).fontSize(16)
            .fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).lineHeight('22fp')
            .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 6 }) {
            Blank().width(6).height(6).borderRadius(3)
              .backgroundColor(item.status === 'paused' ? this.colors.tertiary : this.colors.accent)
            Text(item.status === 'paused' ? $r('app.string.paused') : $r('app.string.assistant_overview_status_active'))
              .fontSize(12).fontColor(this.colors.secondary).maxLines(1)
            if (item.nextCheckAt && item.nextCheckAt > 0 && item.status !== 'paused') {
              Text('·').fontSize(12).fontColor(this.colors.tertiary)
              Text($r('app.string.assistant_overview_next_check', this.time(item.nextCheckAt, true))).fontSize(12)
                .fontColor(this.colors.secondary).maxLines(1).flexShrink(1)
            }
          }.width('100%').alignItems(VerticalAlign.Center)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Top)
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
        this.inlineAction({
          label: item.status === 'paused' ? $r('app.string.resume') : $r('app.string.pause'),
          symbol: item.status === 'paused' ? $r('sys.symbol.play_fill') : $r('sys.symbol.pause_fill'),
          tone: item.status === 'paused' ? 'accent' : 'neutral',
          disabled: this.model.busyAttentionId === item.id,
          testId: 'assistant-overview-recurring-toggle-' + item.id,
          onPress: (): void => { void this.handleToggleRecurring(item); },
        })
        this.inlineAction({
          label: $r('app.string.stop'),
          symbol: $r('sys.symbol.stop_circle_fill'),
          tone: 'danger',
          disabled: this.model.busyAttentionId === item.id,
          testId: 'assistant-overview-recurring-stop-' + item.id,
          onPress: (): void => { void this.handleStopRecurring(item); },
        })
        this.inlineAction({
          label: $r('app.string.assistant_overview_adjust_in_chat'),
          symbol: $r('sys.symbol.message'),
          tone: 'neutral',
          testId: 'assistant-overview-recurring-adjust-' + item.id,
          onPress: (): void => {
            this.draftInChat(assistantAdjustFollowUpPrompt(item.subject || item.summary || '', this.language()));
          },
        })
      }.width('100%').padding({ left: 44 })
    }.id('assistant-overview-recurring-' + item.id).width('100%').padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder scheduleRow(item: XopcAutomation) {
    Column({ space: 10 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 12 }) {
          Stack({ alignContent: Alignment.Center }) {
            SymbolGlyph($r('sys.symbol.clock')).fontSize(18)
              .fontColor([item.enabled ? this.colors.accent : this.colors.secondary])
          }.width(32).height(32).borderRadius(this.colors.corner(10))
            .backgroundColor(item.enabled ? this.colors.accentSoft : this.colors.grouped)
            .accessibilityLevel('no')
          Column({ space: 4 }) {
            Row({ space: 6 }) {
              Text(item.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                .lineHeight('22fp').layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.model.projectName(item.projectId)) {
                Text(this.model.projectName(item.projectId)).fontSize(11).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(999)
                  .backgroundColor(this.colors.grouped)
              }
            }.width('100%').alignItems(VerticalAlign.Center)
            Row({ space: 6 }) {
              Text(!item.enabled
                ? (isCompletedOneTimeAutomation(item) ? $r('app.string.automation_status_completed') : $r('app.string.paused'))
                : item.trigger.schedule?.kind === 'cron' ? $r('app.string.assistant_overview_repeats')
                : $r('app.string.schedule')).fontSize(13).fontColor(this.colors.secondary).maxLines(1)
              if (item.enabled && (item.state?.nextRunAtMs ?? 0) > 0) {
                Text('·').fontSize(13).fontColor(this.colors.tertiary)
                Text(this.time(item.state?.nextRunAtMs ?? 0, true)).fontSize(13)
                  .fontColor(this.colors.secondary).maxLines(1).flexShrink(0)
              }
            }.width('100%').alignItems(VerticalAlign.Center)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
        }.width('100%').alignItems(VerticalAlign.Center)
      }.width('100%').padding(0).backgroundColor(Color.Transparent)
        .onClick((): void => { this.onNavigate({ page: 'automations', itemId: item.id }); }, SEGMENTED_PAGE_TAP_SLOP_VP)
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
        if (!item.management || item.management.editable.includes('enabled')) {
          this.inlineAction({
            label: item.enabled ? $r('app.string.pause') : $r('app.string.resume'),
            symbol: item.enabled ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'),
            tone: item.enabled ? 'neutral' : 'accent',
            disabled: this.model.busyScheduleId === item.id,
            testId: 'assistant-overview-schedule-toggle-' + item.id,
            onPress: (): void => { void this.handleToggleSchedule(item); },
          })
        }
        if (!item.management || item.management.runnable) {
          this.inlineAction({
            label: $r('app.string.run_now'),
            symbol: $r('sys.symbol.bolt'),
            tone: 'neutral',
            disabled: this.model.busyScheduleId === item.id,
            testId: 'assistant-overview-schedule-run-' + item.id,
            onPress: (): void => { void this.handleRunSchedule(item); },
          })
        }
        this.inlineAction({
          label: $r('app.string.assistant_overview_adjust_in_chat'),
          symbol: $r('sys.symbol.message'),
          tone: 'neutral',
          testId: 'assistant-overview-schedule-adjust-' + item.id,
          onPress: (): void => { this.draftInChat(assistantAdjustSchedulePrompt(item.name, this.language())); },
        })
      }.width('100%').padding({ left: 44 })
    }.id('assistant-overview-schedule-' + item.id).width('100%').padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder focusRuleRow(rule: XopcFocusRule) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(rule.title).fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor(rule.enabled ? this.colors.foreground : this.colors.secondary)
          .lineHeight('22fp').layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.focusModeLabel(rule.mode)).fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(this.focusModeForeground(rule.mode))
          .padding({ left: 9, right: 9, top: 4, bottom: 4 })
          .borderRadius(this.colors.corner(10))
          .backgroundColor(this.focusModeBackground(rule.mode))
      }.width('100%').alignItems(VerticalAlign.Center)
      if (rule.instruction) {
        Text(rule.instruction).fontSize(13).fontColor(this.colors.secondary).lineHeight('19fp')
          .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      Row({ space: 8 }) {
        this.inlineAction({
          label: rule.enabled ? $r('app.string.assistant_overview_enabled') : $r('app.string.assistant_overview_disabled'),
          tone: rule.enabled ? 'accent' : 'neutral',
          disabled: this.model.busyFocusRuleId === rule.id,
          testId: 'assistant-overview-focus-toggle-' + rule.id,
          onPress: (): void => { void this.handleToggleFocusRule(rule); },
        })
        this.inlineAction({
          label: $r('app.string.delete'),
          symbol: $r('sys.symbol.trash'),
          tone: 'danger',
          disabled: this.model.busyFocusRuleId === rule.id,
          testId: 'assistant-overview-focus-delete-' + rule.id,
          onPress: (): void => { void this.handleDeleteFocusRule(rule); },
        })
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('assistant-overview-focus-rule-' + rule.id).width('100%').padding(16).alignItems(HorizontalAlign.Start)
  }

  @Builder following() {
    Column({ space: 18 }) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.eye')).fontSize(15).fontColor([this.colors.accent]).accessibilityLevel('no')
            Text($r('app.string.assistant_overview_new_following')).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).justifyContent(FlexAlign.Center)
        }.id('assistant-overview-new-following').layoutWeight(1).constraintSize({ minHeight: 42 }).padding(0)
          .borderRadius(this.colors.corner(21)).backgroundColor(this.colors.panel)
          .onClick((): void => { this.draftInChat(assistantNewFollowUpPrompt(this.language())); }, SEGMENTED_PAGE_TAP_SLOP_VP)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.clock')).fontSize(15).fontColor([this.colors.accent]).accessibilityLevel('no')
            Text($r('app.string.assistant_overview_add_schedule')).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).justifyContent(FlexAlign.Center)
        }.id('assistant-overview-new-schedule').layoutWeight(1).constraintSize({ minHeight: 42 }).padding(0)
          .borderRadius(this.colors.corner(21)).backgroundColor(this.colors.panel)
          .onClick((): void => { this.draftInChat(assistantNewSchedulePrompt(this.language())); }, SEGMENTED_PAGE_TAP_SLOP_VP)
      }.id('assistant-overview-following-actions').width('100%')

      if (this.model.followingTabInitialLoading) {
        XopcListSkeleton()
      } else if (this.model.followingTabAllFailed) {
        Column({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle')).fontSize(26).fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
          Text($r('app.string.assistant_overview_error_following')).fontSize(14).fontColor(this.colors.secondary)
            .textAlign(TextAlign.Center).lineHeight('20fp')
          Button($r('app.string.retry'), { type: ButtonType.Normal })
            .id('assistant-overview-following-retry')
            .height(38).padding({ left: 20, right: 20 }).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
            .borderRadius(this.colors.corner(19))
            .onClick((): void => { this.model.retryFollowingAll(); }, SEGMENTED_PAGE_TAP_SLOP_VP)
        }.id('assistant-overview-following-error').width('100%').padding(24)
          .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
          .alignItems(HorizontalAlign.Center)
      } else if (this.model.followingTabEmpty) {
        Column({ space: 14 }) {
          SymbolGlyph($r('sys.symbol.eye')).fontSize(28).fontColor([this.colors.tertiary]).accessibilityLevel('no')
          Text($r('app.string.assistant_overview_following_empty')).fontSize(14).fontColor(this.colors.secondary)
            .textAlign(TextAlign.Center).lineHeight('20fp')
          Column({ space: 8 }) {
            ForEach(assistantFollowingStarterPrompts(this.language()), (prompt: string, index: number) => {
              this.starterChip(prompt, 'assistant-overview-following-starter-' + index)
            }, (prompt: string): string => prompt)
          }.width('100%')
        }.id('assistant-overview-following-empty').width('100%').padding(20)
          .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
      } else {
        if (this.model.promotions.length > 0 || this.model.promotionsError) {
          Column({ space: 10 }) {
            this.groupHeading($r('app.string.assistant_overview_promotions'))
            if (this.model.promotionsError) {
              XopcInlineBanner({
                message: $r('app.string.assistant_overview_error_promotions'),
                tone: 'error',
                actionLabel: $r('app.string.retry'),
                onAction: (): void => { void this.model.loadPromotions(); },
              })
            }
            ForEach(this.model.promotions, (item: XopcAutonomyPromotion) => {
              this.promotionCard(item)
            }, (item: XopcAutonomyPromotion): string => item.id + ':' + item.status)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }

        if (this.model.hasFollowingItems || this.model.followingError || (this.model.followingLoading && !this.model.followingLoaded)) {
          Column({ space: 10 }) {
            this.groupHeading($r('app.string.assistant_overview_following_for_you'))
            if (this.model.followingLoading && !this.model.followingLoaded) { XopcListSkeleton() }
            if (this.model.followingError) {
              XopcInlineBanner({
                message: $r('app.string.assistant_overview_error_following'),
                tone: 'error',
                actionLabel: $r('app.string.retry'),
                onAction: (): void => { void this.model.loadFollowing(); },
              })
            }
            if (this.model.hasFollowingItems) {
              Column() {
                ForEach(this.model.matters, (item: XopcProactiveMatter, index: number) => {
                  if (index > 0) { this.rowDivider() }
                  this.matterRow(item)
                }, (item: XopcProactiveMatter): string => item.id + ':' + item.status + ':' + (item.nextCheckAt ?? 0))
                ForEach(this.model.oneShotFollowUps, (item: XopcProactiveOneShot, index: number) => {
                  if (index > 0 || this.model.matters.length > 0) { this.rowDivider() }
                  this.oneShotRow(item)
                }, (item: XopcProactiveOneShot): string => item.followUpId + ':' + item.checkAt)
                ForEach(this.model.recurringFollowUps, (item: XopcProactiveRecurring, index: number) => {
                  if (index > 0 || this.model.matters.length > 0 || this.model.oneShotFollowUps.length > 0) {
                    this.rowDivider()
                  }
                  this.recurringRow(item)
                }, (item: XopcProactiveRecurring): string => item.id + ':' + item.status + ':' + item.revision)
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clip(true)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }

        if (this.model.schedules.length > 0 || this.model.scheduleError || (this.model.schedulesLoading && !this.model.schedulesLoaded)) {
          Column({ space: 10 }) {
            this.groupHeading($r('app.string.assistant_overview_schedules'))
            if (this.model.schedulesLoading && !this.model.schedulesLoaded) { XopcListSkeleton() }
            if (this.model.scheduleError) {
              XopcInlineBanner({
                message: $r('app.string.assistant_overview_error_schedules'),
                tone: 'error',
                actionLabel: $r('app.string.retry'),
                onAction: (): void => { void this.model.loadSchedules(); },
              })
            }
            if (this.model.schedules.length > 0) {
              Column() {
                ForEach(this.model.schedules, (item: XopcAutomation, index: number) => {
                  if (index > 0) { this.rowDivider() }
                  this.scheduleRow(item)
                }, (item: XopcAutomation): string => item.id + ':' + (item.enabled ? '1' : '0') + ':' + (item.updatedAtMs ?? 0))
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clip(true)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }

        Column({ space: 10 }) {
          Row({ space: 8 }) {
            Text($r('app.string.assistant_overview_focus_rules')).fontSize(17).fontWeight(FontWeight.Bold)
              .fontColor(this.colors.foreground).layoutWeight(1)
            Button($r('app.string.assistant_overview_add_focus_rule'), { type: ButtonType.Normal })
              .id('assistant-overview-add-focus-rule')
              .height(32).padding({ left: 12, right: 12 }).fontSize(13).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
              .borderRadius(this.colors.corner(16))
              .onClick((): void => { this.draftInChat(assistantAddFocusRulePrompt(this.language())); }, SEGMENTED_PAGE_TAP_SLOP_VP)
          }.width('100%').padding({ left: 4, right: 4 }).alignItems(VerticalAlign.Center)
          if (this.model.focusRulesLoading && !this.model.focusRulesLoaded) { XopcListSkeleton() }
          if (this.model.focusRulesError) {
            XopcInlineBanner({
              message: $r('app.string.assistant_overview_error_focus_rules'),
              tone: 'error',
              actionLabel: $r('app.string.retry'),
              onAction: (): void => { void this.model.loadFocusRules(); },
            })
          }
          if (this.model.focusRules.length > 0) {
            Column() {
              ForEach(this.model.focusRules, (rule: XopcFocusRule, index: number) => {
                if (index > 0) { this.rowDivider() }
                this.focusRuleRow(rule)
              }, (rule: XopcFocusRule): string => rule.id + ':' + (rule.enabled ? '1' : '0') + ':' + rule.revision)
            }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clip(true)
          } else if (this.model.focusRulesLoaded && !this.model.focusRulesError && !this.model.focusRulesLoading) {
            Text($r('app.string.assistant_overview_focus_rules_empty')).fontSize(13).fontColor(this.colors.secondary)
              .lineHeight('19fp').width('100%').padding(16)
              .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.id('assistant-overview-following-list').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ top: 2, bottom: 24 })
  }

  @Builder library() {
    Column({ space: 16 }) {
      if (!this.model.deliveryLoaded && !this.model.deliveryError) { XopcListSkeleton() }
      if (this.model.deliveries.length) {
        Column({ space: 10 }) {
          ForEach(this.model.deliveries, (item: XopcAssistantDelivery) => {
            Column() {
              this.entry({ title: item.artifact?.title ?? item.reference?.title ?? $r('app.string.untitled'),
                subtitle: item.task?.title ?? $r('app.string.assistant_overview_source'), stamp: this.time(item.createdAt),
                delivery: item, onOpen: (): void => { this.openDelivery(item); } })
            }.id('assistant-overview-delivery-' + item.id).width('100%')
              .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clip(true)
          }, (item: XopcAssistantDelivery): string => item.id)
        }.width('100%')
      }
      if (this.model.deliveryLoaded && !this.model.deliveries.length && !this.model.deliveryError && !this.model.deliveryLoading) {
        Column({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.doc_text')).fontSize(28).fontColor([this.colors.tertiary]).accessibilityLevel('no')
          Text($r('app.string.assistant_overview_no_deliveries')).fontSize(15).fontColor(this.colors.secondary)
            .textAlign(TextAlign.Center)
        }.width('100%').padding(32).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
      }
      if (this.model.deliveryError || this.model.nextDeliveryOffset !== null) {
        XopcPaginationFooter({ loadingPage: this.model.deliveryLoading, failedPage: !!this.model.deliveryError,
          onLoad: (): void => {
            if (this.model.deliveryError) void this.model.retryDeliveries();
            else void this.model.loadDeliveries(true);
          } })
      }
    }.id('assistant-overview-library-list').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ top: 4, bottom: 24 })
  }

  build() {
    Column() {
      Row() {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(22).fontColor([this.colors.secondary])
        }.id('assistant-overview-close').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.close')).onClick((): void => { this.onClose(); })
      }.width('100%').justifyContent(FlexAlign.End)
      Button({ type: ButtonType.Circle }) {
        XopcAssistantAvatar({ agentId: this.record?.agentId ?? '', revision: this.record?.revision ?? 0,
          appearance: this.record?.appearance ?? 'loopi', activePage: this.activePage,
          extent: this.avatarExtent * ASSISTANT_AVATAR_IMAGE_EXPANDED / ASSISTANT_AVATAR_EXPANDED,
          moodOverride: this.model.attentionCount ? 'care' : this.model.runningCount ? 'work' : undefined })
      }.id('assistant-overview-avatar').width(this.avatarExtent).height(this.avatarExtent)
        .padding(0).backgroundColor(this.colors.grouped).accessibilityText($r('app.string.assistant_overview_edit'))
        .onClick((): void => {
          this.onNavigate({ page: 'assistant-profile', itemId: '', canShareConversation: this.canShareConversation });
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      Text(this.record?.displayName ?? '').fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        .textAlign(TextAlign.Center).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%').padding({ left: 16, right: 16, top: 8 - 4 * this.headerProgress })
      if (this.model.attentionCount || this.model.runningCount) {
        Row({ space: 6 }) {
          if (this.model.attentionCount) {
            Blank().width(6).height(6).borderRadius(3).backgroundColor(this.colors.attentionForeground)
            Text($r('app.string.chat_attention_count', this.model.attentionCount)).fontSize(14)
              .fontColor(this.colors.attentionForeground)
          } else {
            Blank().width(6).height(6).borderRadius(3).backgroundColor(this.colors.accent)
            Text($r('app.string.assistant_overview_running', this.model.runningCount)).fontSize(14).fontColor(this.colors.secondary)
          }
        }.constraintSize({ minHeight: 24 }).margin({ top: 4 - 2 * this.headerProgress })
      }
      Column() {
        XopcSegmentedTabs({ options: [
          {
            key: 'tasks',
            label: $r('app.string.tasks'),
            icon: $r('sys.symbol.checkmark_circle'),
            count: this.model.attentionCount > 0 ? this.model.attentionCount : undefined,
            testId: 'assistant-overview-tasks-tab'
          },
          {
            key: 'following',
            label: $r('app.string.assistant_overview_following'),
            icon: $r('sys.symbol.eye'),
            count: this.model.followingBadgeCount > 0 ? this.model.followingBadgeCount : undefined,
            testId: 'assistant-overview-following-tab'
          },
          {
            key: 'library',
            label: $r('app.string.assistant_overview_library'),
            icon: $r('sys.symbol.doc_text'),
            testId: 'assistant-overview-library-tab'
          }
        ], selectedKey: this.selectedTabKey, pagerProgress: this.pagerProgress,
          swipeToSelect: true, onSelect: (key: string): void => {
            const target = this.tabIndexForKey(key);
            if (target !== this.selectedTab && !this.deliveryPreview) {
              this.pager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, Math.abs(target - this.selectedTab)));
            }
          } })
      }.width('100%').margin({ top: 12 - 4 * this.headerProgress, bottom: 12 })
      Swiper(this.pager) {
        Scroll() { this.tasks() }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Auto)
          .accessibilityLevel(this.selectedTab === TAB_TASKS ? 'auto' : 'no-hide-descendants')
          .onWillScroll((x: number, y: number, _state: ScrollState, source: ScrollSource): OffsetResult =>
            this.scrollHeader(x, y, source, TAB_TASKS))
        Scroll() { this.following() }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Auto)
          .accessibilityLevel(this.selectedTab === TAB_FOLLOWING ? 'auto' : 'no-hide-descendants')
          .onWillScroll((x: number, y: number, _state: ScrollState, source: ScrollSource): OffsetResult =>
            this.scrollHeader(x, y, source, TAB_FOLLOWING))
        Scroll() { this.library() }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Auto)
          .accessibilityLevel(this.selectedTab === TAB_LIBRARY ? 'auto' : 'no-hide-descendants')
          .onWillScroll((x: number, y: number, _state: ScrollState, source: ScrollSource): OffsetResult =>
            this.scrollHeader(x, y, source, TAB_LIBRARY))
      }.id('assistant-overview-pager').index(this.selectedTab).loop(false).indicator(false).cachedCount(2)
        .duration(xopcPagerDuration(this.layout.reduceMotion)).disableSwipe(!this.activePage || !!this.deliveryPreview)
        .onContentDidScroll((_selected: number, index: number, position: number, length: number): void => {
          this.pagerProgress.update(index, position, length);
        })
        .onAnimationEnd((): void => { this.pagerProgress.reset(); })
        .onChange((index: number): void => { this.selectTab(index); })
        .width('100%').layoutWeight(1).clip(true)
      if (this.deliveryPreview) {
        XopcChatMediaView({ file: this.deliveryPreview.file, conversationId: this.deliveryPreview.conversationId,
          previewOnly: true, onPreviewClosed: (): void => { this.deliveryPreview = undefined; } })
      }
    }.id('assistant-overview').width('100%').height('100%').constraintSize({ maxWidth: 640 })
      .padding({ left: 20, right: 20 }).backgroundColor(this.colors.surface)
  }
}
