import { deviceInfo } from '@kit.BasicServicesKit';
import { vibrator } from '@kit.SensorServiceKit';
import { XOPC_DISABLED_OPACITY, XOPC_RADIUS_MD, XOPC_RADIUS_SM } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import {
  XOPC_MOTION_MICRO_MS,
  xopcClickEffect,
  xopcFloatingMenuTransition,
  xopcScrimTransition,
} from '../common/motionTokens';
import {
  filterUnpinnedSidebarSessions,
  formatCompactSidebarTime,
  groupSidebarRecentByPeriod,
  hasActiveScheduleSession,
  isAutomationRunSession,
  isAutomationSetupSession,
  sidebarChannelIconPath,
  matchesSidebarFilter,
  resolveSidebarGroupIndicatorStatus,
  resolveSidebarIndicatorStatus,
  resolveSidebarPinnedVisibility,
  resolveSidebarProjectVisibility,
  XopcSidebarGroupBy,
  XopcSidebarIndicatorStatus,
  XopcSidebarPinnedVisibility,
  XopcSidebarProjectGroup,
  XopcSidebarProjectVisibility,
  XopcSidebarRecentBucket,
  XopcSidebarRecentPeriod,
  XopcSidebarSessionFilter,
  XopcSidebarSortBy,
} from '../common/sidebarPreferences';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcConversationUnreadItem } from '../model/assistant';
import { XopcMobileRoute } from '../model/home';
import { XopcSessionItem } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { resolveSessionRowActiveRun, resolveSessionRowUnreadCount } from '../viewmodel/assistantViewModel';
import { deviceCapabilitySymbol, XopcConnectAppsPreviewItem } from '../viewmodel/connectAppsViewModel';
import { XopcSidebarDisplayViewModel } from '../viewmodel/sidebarDisplayViewModel';
import { XopcCapabilityLogo } from './CapabilityLogo';
import { XopcConversationShare } from './ConversationShare';
import { XopcSessionRenameForm } from './SessionRenameForm';

const SIDEBAR_TAP_SLOP_VP = 8;

interface XopcSidebarRecentRow {
  rowKey: string;
  period?: XopcSidebarRecentPeriod;
  item?: XopcSessionItem;
}

class XopcSidebarMenuAccessibility implements AttributeModifier<ButtonAttribute> {
  private open: () => void;

  constructor(open: () => void) {
    this.open = open;
  }

  applyNormalAttribute(button: ButtonAttribute): void {
    if (deviceInfo.sdkApiVersion >= 26) {
      button.accessibilityCustomActions([{ name: $r('app.string.sidebar_conversation_actions'), onAction: this.open }]);
    }
  }
}

@ComponentV2
struct XopcSidebarStatusDot {
  @Param status: XopcSidebarIndicatorStatus = 'none';
  @Param active: boolean = true;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local expanded: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.status === 'running' && this.active && this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('status', 'active', 'layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    if (!this.shouldAnimate) {
      this.expanded = false;
    }
  }

  build() {
    if (this.status === 'running') {
      Stack({ alignContent: Alignment.Center }) {
        if (this.shouldAnimate) {
          Column() {}
            .width(6.5)
            .height(6.5)
            .borderRadius(3.25)
            .backgroundColor(this.colors.accent)
            .scale({ x: this.expanded ? 1.9 : 1, y: this.expanded ? 1.9 : 1 })
            .opacity(this.expanded ? 0 : 0.7)
            .animation({
              duration: 1400,
              curve: Curve.EaseOut,
              iterations: -1,
              playMode: PlayMode.Normal,
            })
            .onAppear((): void => {
              this.expanded = true;
            })
            .onDisAppear((): void => {
              this.expanded = false;
            })
        } else {
          Column() {}
            .width(11)
            .height(11)
            .borderRadius(5.5)
            .backgroundColor(this.colors.accent)
            .opacity(0.26)
        }
        Column() {}.width(6.5).height(6.5).borderRadius(3.25).backgroundColor(this.colors.accent)
      }
        .width(10)
        .height(10)
        .accessibilityLevel('no')
    } else if (this.status === 'completed') {
      Stack({ alignContent: Alignment.Center }) {
        Column() {}.width(7).height(7).borderRadius(3.5).backgroundColor(this.colors.success)
      }
        .width(10)
        .height(10)
        .accessibilityLevel('no')
    }
  }
}

@ComponentV2
export struct XopcChatSidebar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param reveal: number = 1;
  @Param drawerWidth: number = 0;
  @Param interactive: boolean = false;
  @Param recentConversations: XopcSessionItem[] = [];
  @Param hiddenConversationIds: string[] = [];
  @Param selectedConversationId: string = '';
  @Param recentLoading: boolean = false;
  @Param recentHasMore: boolean = false;
  @Param recentError: boolean = false;
  @Param actionsBusy: boolean = false;
  @Param actionError: string = '';
  @Param dismissMenuRevision: number = 0;
  @Param unreadByConversation: Map<string, XopcConversationUnreadItem> = new Map<string, XopcConversationUnreadItem>();
  @Param unreadVersion: number = 0;
  @Param unreadSummaryLoaded: boolean = false;
  @Param display: XopcSidebarDisplayViewModel = new XopcSidebarDisplayViewModel();
  @Param userDisplayName: string = 'XOPC';
  @Param connectedPreviewItems: XopcConnectAppsPreviewItem[] = [];
  @Param connectedAppsCount: number = 0;
  @Event onOpenConnectApps: () => void = (): void => {};
  @Event onMarkRead: (id: string, transcriptId: string, seq: number) => void =
    (_id: string, _transcriptId: string, _seq: number): void => {};
  @Event onRename: (id: string, name: string) => Promise<boolean> =
    async (_id: string, _name: string): Promise<boolean> => false;
  @Event onMutate: (item: XopcSessionItem, action: string) => void =
    (_item: XopcSessionItem, _action: string): void => {};
  @Event onMenuVisibilityChange: (open: boolean) => void = (_open: boolean): void => {};
  @Event onSetGroupBy: (next: XopcSidebarGroupBy) => void = (_next: XopcSidebarGroupBy): void => {};
  @Event onSetSortBy: (next: XopcSidebarSortBy) => void = (_next: XopcSidebarSortBy): void => {};
  @Event onSetFilter: (next: XopcSidebarSessionFilter) => void = (_next: XopcSidebarSessionFilter): void => {};
  @Event onSetArchivedOnly: (next: boolean) => void = (_next: boolean): void => {};
  @Event onToggleProjectExpanded: (projectId: string) => void = (_projectId: string): void => {};
  @Event onRetryProjects: () => void = (): void => {};
  @Event onLoadMoreArchived: () => void = (): void => {};
  @Event onRetryArchived: () => void = (): void => {};
  @Event onCreateProject: () => void = (): void => {};
  @Local menuConversation: XopcSessionItem | undefined = undefined;
  @Local menuClosing: boolean = false;
  @Local menuOffsetX: number = 0;
  @Local menuOffsetY: number = 0;
  @Local menuWidth: number = 240;
  @Local menuHeight: number = 0;
  @Local menuRowOffsetX: number = 0;
  @Local menuRowOffsetY: number = 0;
  @Local menuRowWidth: number = 240;
  @Local menuRowHeight: number = 48;
  @Local menuShowProjectSubtitle: boolean = false;
  @Local displayOptionsOpen: boolean = false;
  @Local displayOptionsSubmenu: string = '';
  @Local displayOptionsOffsetX: number = 14;
  @Local displayOptionsOffsetY: number = 88;
  @Local displayOptionsWidth: number = 236;
  @Local displayOptionsMaxHeight: number = 320;
  @Local renameOpen: boolean = false;
  @Local shareOpen: boolean = false;
  @Local renameText: string = '';
  @Local renameAttempted: boolean = false;
  @Local actionItemKey: string = '';
  @Event onOpenConversation: (id: string) => void = (_id: string): void => {};
  @Event onLoadMore: () => void = (): void => {};
  @Event onRetry: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onDismissDrag: (offset: number) => void = (_offset: number): void => {};
  @Event onDismissEnd: (offset: number, velocity: number) => void = (_offset: number, _velocity: number): void => {};
  @Event onNew: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  private go(page: string): void {
    this.onNavigate({ page, itemId: '' });
  }

  private resolvedUserDisplayName(): string {
    const trimmed = this.userDisplayName.trim();
    return trimmed.length > 0 ? trimmed : 'XOPC';
  }

  private userMonogram(): string {
    const name = this.resolvedUserDisplayName();
    const first = Array.from(name)[0];
    return first ? first.toUpperCase() : 'X';
  }

  private titleFor(item: XopcSessionItem): string {
    return item.name?.trim() || item.title?.trim() || item.displayName?.trim() || '';
  }

  private unreadFor(item: XopcSessionItem): XopcConversationUnreadItem | undefined {
    const _version = this.unreadVersion;
    return this.unreadByConversation.get(item.key);
  }

  private unreadCountFor(item: XopcSessionItem): number {
    return resolveSessionRowUnreadCount(this.unreadFor(item), item.unreadCount, this.unreadSummaryLoaded);
  }

  private hasActiveRunFor(item: XopcSessionItem): boolean {
    return resolveSessionRowActiveRun(this.unreadFor(item), item.hasActiveRun, this.unreadSummaryLoaded);
  }

  private indicatorStatusFor(item: XopcSessionItem): XopcSidebarIndicatorStatus {
    return resolveSidebarIndicatorStatus(this.hasActiveRunFor(item), this.unreadCountFor(item));
  }

  private projectIndicatorStatus(sessions: XopcSessionItem[]): XopcSidebarIndicatorStatus {
    let hasUnread = false;
    for (const item of sessions) {
      if (this.hasActiveRunFor(item)) return 'running';
      if (this.unreadCountFor(item) > 0) hasUnread = true;
    }
    return resolveSidebarGroupIndicatorStatus(false, hasUnread);
  }

  private projectNameFor(item: XopcSessionItem): string {
    if (!item.projectId) return '';
    return this.display.projectNames[item.projectId] ?? '';
  }

  private formatRelativeTime(item: XopcSessionItem): string {
    const rm = this.getUIContext().getHostContext()?.resourceManager;
    const justNow = rm?.getStringSync($r('app.string.sidebar_time_just_now').id) ?? 'now';
    const yesterday = rm?.getStringSync($r('app.string.sidebar_period_yesterday').id) ?? 'Yesterday';
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    return formatCompactSidebarTime(item.updatedAt, justNow, yesterday, isZh);
  }

  private periodLabel(period: XopcSidebarRecentPeriod): Resource {
    if (period === 'today') return $r('app.string.sidebar_period_today');
    if (period === 'yesterday') return $r('app.string.sidebar_period_yesterday');
    return $r('app.string.sidebar_period_older');
  }

  private statusDescriptionFor(item: XopcSessionItem): string {
    if (this.hasActiveRunFor(item)) {
      return this.getUIContext().getHostContext()?.resourceManager
        .getStringSync($r('app.string.sessions_replying').id) ?? '';
    }
    const count = this.unreadCountFor(item);
    if (count <= 0) return '';
    return this.getUIContext().getHostContext()?.resourceManager
      .getStringSync($r('app.string.assistant_unread_messages').id, count) ?? '';
  }

  private canMarkRead(item: XopcSessionItem): boolean {
    const live = this.unreadFor(item);
    return !!(live?.transcriptId || item.transcriptId) &&
      resolveSessionRowUnreadCount(live, item.unreadCount, this.unreadSummaryLoaded) > 0;
  }

  private canDelete(item: XopcSessionItem): boolean {
    return !this.hasActiveRunFor(item);
  }

  private visibleItems(items: XopcSessionItem[]): XopcSessionItem[] {
    return items.filter((item: XopcSessionItem): boolean =>
      !this.hiddenConversationIds.includes(item.key) && matchesSidebarFilter(item, this.display.filter));
  }

  private hasActiveDisplayFilter(): boolean {
    return this.display.archivedOnly || this.display.filter !== 'all';
  }

  private filterChipLabel(filter: XopcSidebarSessionFilter): Resource {
    if (filter === 'channel') return $r('app.string.sidebar_filter_chip_channel');
    return filter === 'automation'
      ? $r('app.string.sidebar_filter_chip_automation')
      : $r('app.string.sidebar_filter_chip_chat');
  }

  private filterOptionLabel(filter: XopcSidebarSessionFilter): Resource {
    if (filter === 'channel') return $r('app.string.sidebar_filter_channel');
    if (filter === 'chat') return $r('app.string.sidebar_filter_chat');
    if (filter === 'automation') return $r('app.string.sidebar_filter_automation');
    return $r('app.string.sidebar_filter_all');
  }

  private activePinnedItems(): XopcSessionItem[] {
    if (this.display.groupBy === 'projects' && this.display.projectsLoaded) {
      return this.visibleItems(this.display.pinnedSessions);
    }
    return this.visibleItems(this.recentConversations).filter((item: XopcSessionItem): boolean => item.status === 'pinned');
  }

  private pinnedVisibility(): XopcSidebarPinnedVisibility<XopcSessionItem> {
    return resolveSidebarPinnedVisibility(
      this.activePinnedItems(),
      this.selectedConversationId,
      this.display.pinnedExpanded,
      (item: XopcSessionItem): string => item.key,
    );
  }

  private unpinnedRecentItems(): XopcSessionItem[] {
    return this.visibleItems(this.recentConversations).filter((item: XopcSessionItem): boolean => item.status !== 'pinned');
  }

  private recentPeriodRows(): XopcSidebarRecentRow[] {
    const buckets: XopcSidebarRecentBucket[] = groupSidebarRecentByPeriod(this.unpinnedRecentItems());
    const rows: XopcSidebarRecentRow[] = [];
    for (const bucket of buckets) {
      rows.push({ rowKey: 'period:' + bucket.period, period: bucket.period });
      for (const item of bucket.items) {
        rows.push({ rowKey: 'recent:' + item.key, item });
      }
    }
    return rows;
  }

  private activeProjectId(): string {
    return this.display.activeProjectIdFor(this.selectedConversationId, this.recentConversations);
  }

  private activePinnedKeys(): Set<string> {
    return new Set<string>(this.activePinnedItems().map((item: XopcSessionItem): string => item.key));
  }

  private visibleUnpinnedInboxItems(): XopcSessionItem[] {
    return filterUnpinnedSidebarSessions(this.visibleItems(this.display.inboxSessions), this.activePinnedKeys());
  }

  private visibleProjectGroup(group: XopcSidebarProjectGroup): XopcSidebarProjectGroup {
    const sessions = this.visibleItems(group.sessions);
    return {
      project: group.project,
      sessions,
      sessionTotal: Math.max(sessions.length, group.sessionTotal - (group.sessions.length - sessions.length)),
      sessionHasMore: group.sessionHasMore,
    };
  }

  private projectVisibility(group: XopcSidebarProjectGroup): XopcSidebarProjectVisibility {
    return resolveSidebarProjectVisibility(
      group,
      this.activePinnedKeys(),
      this.selectedConversationId,
      this.display.expandedProjectIds.includes(group.project.id),
    );
  }

  private openDisplayOptions(): void {
    if (!this.interactive || this.menuConversation || this.menuClosing) return;
    if (this.displayOptionsOpen) {
      this.closeDisplayOptions();
      return;
    }
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const host = components.getRectangleById('chat-sidebar-layer');
    const drawer = components.getRectangleById('chat-sidebar');
    const trigger = components.getRectangleById('chat-sidebar-display-options');
    const measuredDrawerWidth = drawer.size.width > 0 ? context.px2vp(drawer.size.width) : this.drawerWidth;
    const effectiveDrawerWidth = measuredDrawerWidth > 0 ? measuredDrawerWidth : 264;
    const cardWidth = Math.min(236, Math.max(180, effectiveDrawerWidth - 28));
    this.displayOptionsWidth = cardWidth;
    if (host.size.width > 0 && drawer.size.width > 0) {
      const drawerRight = context.px2vp(drawer.windowOffset.x - host.windowOffset.x + drawer.size.width);
      this.displayOptionsOffsetX = Math.max(14, drawerRight - cardWidth - 12);
    } else {
      this.displayOptionsOffsetX = 14;
    }
    if (host.size.height > 0 && trigger.size.height > 0) {
      this.displayOptionsOffsetY = context.px2vp(trigger.windowOffset.y - host.windowOffset.y + trigger.size.height) + 6;
      const hostHeight = context.px2vp(host.size.height);
      this.displayOptionsMaxHeight = Math.max(140, hostHeight - this.displayOptionsOffsetY - 16);
    } else {
      this.displayOptionsOffsetY = 96;
      this.displayOptionsMaxHeight = 320;
    }
    this.displayOptionsSubmenu = '';
    this.displayOptionsOpen = true;
    this.onMenuVisibilityChange(true);
  }

  private closeDisplayOptions(): void {
    if (!this.displayOptionsOpen) return;
    this.displayOptionsOpen = false;
    this.displayOptionsSubmenu = '';
    this.onMenuVisibilityChange(false);
  }

  private openMenu(item: XopcSessionItem, anchorId: string, showProjectSubtitle: boolean = false, haptic: boolean = false): void {
    if (!this.interactive || this.menuConversation || this.menuClosing || this.actionsBusy || this.displayOptionsOpen) return;
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const host = components.getRectangleById('chat-sidebar-layer');
    const list = components.getRectangleById('chat-sidebar-list');
    const row = components.getRectangleById(anchorId);
    if (!host.size.width || !list.size.height || !row.size.height) return;
    const width = context.px2vp(list.size.width);
    const listLeft = context.px2vp(list.windowOffset.x - host.windowOffset.x);
    const top = context.px2vp(list.windowOffset.y - host.windowOffset.y);
    const bottom = top + context.px2vp(list.size.height);
    const rowLeft = context.px2vp(row.windowOffset.x - host.windowOffset.x);
    const rowTop = context.px2vp(row.windowOffset.y - host.windowOffset.y);
    const rowWidth = context.px2vp(row.size.width);
    const rowHeight = context.px2vp(row.size.height);
    const gap = 8;
    this.menuRowOffsetX = rowLeft;
    this.menuRowOffsetY = Math.max(top, Math.min(bottom - rowHeight, rowTop));
    this.menuRowWidth = rowWidth;
    this.menuRowHeight = rowHeight;
    this.menuShowProjectSubtitle = showProjectSubtitle;
    this.menuWidth = Math.min(240, Math.max(180, width));
    const estimatedHeight = item.status === 'archived' ? 122 : (this.canMarkRead(item) ? 314 : 266);
    const spaceBelow = Math.max(0, bottom - (this.menuRowOffsetY + rowHeight + gap));
    const spaceAbove = Math.max(0, this.menuRowOffsetY - gap - top);
    const placeBelow = spaceBelow >= estimatedHeight || spaceBelow >= spaceAbove;
    const sideSpace = placeBelow ? spaceBelow : spaceAbove;
    const maxHeight = sideSpace >= 96 ? sideSpace : Math.max(96, bottom - top);
    this.menuHeight = Math.min(estimatedHeight, maxHeight);
    const below = this.menuRowOffsetY + rowHeight + gap;
    const above = this.menuRowOffsetY - this.menuHeight - gap;
    const maxMenuX = Math.max(listLeft, listLeft + width - this.menuWidth);
    this.menuOffsetX = Math.max(listLeft, Math.min(maxMenuX, rowLeft));
    this.menuOffsetY = Math.max(top, Math.min(bottom - this.menuHeight, placeBelow ? below : above));
    this.menuConversation = item;
    this.onMenuVisibilityChange(true);
    if (haptic) {
      vibrator.startVibration({ type: 'time', duration: 10 }, { id: 0, usage: 'touch' }).catch((): void => {});
    }
  }

  @Monitor('dismissMenuRevision')
  onDismissMenuRequest(): void {
    this.closeDisplayOptions();
    this.dismissMenu();
  }

  private dismissMenu(action: string = ''): void {
    const item = this.menuConversation;
    if (!item || this.menuClosing) return;
    this.menuClosing = true;
    this.menuConversation = undefined;
    const immediate = action === 'mark-read' || action === 'pin' || action === 'unpin'
      || action === 'archive' || action === 'unarchive';
    if (immediate) void this.performMenuAction(item, action);
    const delay = this.layout.reduceMotion ? 0 : XOPC_MOTION_MICRO_MS;
    setTimeout((): void => {
      this.menuClosing = false;
      this.onMenuVisibilityChange(false);
      if (action && !immediate) void this.performMenuAction(item, action);
    }, delay);
  }

  private async performMenuAction(item: XopcSessionItem, action: string): Promise<void> {
    if (!this.interactive || this.actionsBusy || !action) return;
    if (action === 'mark-read') {
      const live = this.unreadFor(item);
      const transcript = live?.transcriptId || item.transcriptId || '';
      if (transcript) this.onMarkRead(item.key, transcript, live?.lastSeq ?? item.lastSeq ?? 0);
      return;
    }
    if (action === 'share' || action === 'rename') {
      this.actionItemKey = item.key;
      if (action === 'share') this.shareOpen = true;
      else {
        this.renameText = this.titleFor(item);
        this.renameAttempted = false;
        this.renameOpen = true;
      }
      return;
    }
    if (action === 'delete') {
      if (!this.canDelete(item)) return;
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.delete'),
        message: $r('app.string.sidebar_delete_conversation', this.titleFor(item)),
        confirmLabel: $r('app.string.delete'),
        destructive: true,
      });
      if (!confirmed || !this.interactive || !this.canDelete(item)) return;
    }
    this.onMutate(item, action);
  }

  @Builder
  menuItem(
    action: string,
    label: Resource,
    icon: Resource,
    allowed: boolean = true,
    emphasized: boolean = false,
    disabledBadge: Resource | undefined = undefined,
  ) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph(icon).fontSize(19)
          .fontColor([!allowed ? this.colors.foreground : action === 'delete' ? this.colors.danger : emphasized ? this.colors.accent : this.colors.foreground])
          .opacity(allowed ? 1 : XOPC_DISABLED_OPACITY)
          .accessibilityLevel('no')
        Text(label).fontSize(16)
          .fontColor(!allowed ? this.colors.foreground : action === 'delete' ? this.colors.danger : emphasized ? this.colors.accent : this.colors.foreground)
          .opacity(allowed ? 1 : XOPC_DISABLED_OPACITY)
          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.Start)
        if (disabledBadge !== undefined) {
          Text(disabledBadge)
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(999).backgroundColor(this.colors.grouped)
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('chat-sidebar-action-' + action).height(46).width('100%')
      .padding({ left: 12, right: 12 }).borderRadius(this.colors.corner(10))
      .backgroundColor(Color.Transparent).accessibilityText(label)
      .enabled(allowed)
      .onClick((): void => { this.dismissMenu(action); })
  }

  @Builder
  spotlightRow(item: XopcSessionItem) {
    Row({ space: 8 }) {
      if (this.indicatorStatusFor(item) !== 'none') {
        XopcSidebarStatusDot({ status: this.indicatorStatusFor(item), active: this.reveal > 0 })
      }
      if (sidebarChannelIconPath(item)) {
        XopcCapabilityLogo({ category: 'channels', iconUrl: sidebarChannelIconPath(item), extent: 18, radius: 9, symbolSize: 11 })
      }
      Column({ space: 2 }) {
        Text(this.titleFor(item) || $r('app.string.sessions'))
          .fontSize(14.5).fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontWeight(FontWeight.Medium)
          .width('100%').textAlign(TextAlign.Start)
        if (this.menuShowProjectSubtitle && this.projectNameFor(item).length > 0) {
          Text(this.projectNameFor(item))
            .fontSize(11.5).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%').textAlign(TextAlign.Start)
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      if (hasActiveScheduleSession(item)) {
        SymbolGlyph(item.activeSchedule?.mode === 'direct' ? $r('sys.symbol.clock') : $r('sys.symbol.eye'))
          .fontSize(12).fontColor([this.colors.success]).accessibilityLevel('no')
      }
      if (isAutomationSetupSession(item)) {
        SymbolGlyph($r('sys.symbol.bolt'))
          .fontSize(12).fontColor([this.colors.secondary]).accessibilityLevel('no')
      } else if (isAutomationRunSession(item)) {
        SymbolGlyph($r('sys.symbol.clock'))
          .fontSize(12).fontColor([this.colors.secondary]).accessibilityLevel('no')
      }
      if (this.formatRelativeTime(item).length > 0) {
        Text(this.formatRelativeTime(item))
          .fontSize(11.5).fontColor(this.colors.tertiary).maxLines(1)
      }
    }.width(this.menuRowWidth).constraintSize({ minHeight: this.menuRowHeight })
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
      .scale(this.layout.reduceMotion ? { x: 1, y: 1 } : { x: 1.015, y: 1.015 })
      .alignItems(VerticalAlign.Center)
      .position({ x: this.menuRowOffsetX, y: this.menuRowOffsetY })
      .transition(xopcFloatingMenuTransition(this.layout.reduceMotion))
      .accessibilityLevel('no')
      .onClick((): void => { this.dismissMenu(); })
  }

  @Builder
  conversationMenu(item: XopcSessionItem) {
    Scroll() {
      Column() {
        Column({ space: 2 }) {
          if (item.status === 'archived') {
            this.menuItem('unarchive', $r('app.string.unarchive'), $r('sys.symbol.archivebox'))
          } else {
            if (this.canMarkRead(item)) {
              this.menuItem('mark-read', $r('app.string.sessions_mark_read'), $r('sys.symbol.checkmark_circle'), true, true)
            }
            if (item.status === 'pinned') {
              this.menuItem('unpin', $r('app.string.unpin'), $r('sys.symbol.pin'))
            } else {
              this.menuItem('pin', $r('app.string.pin'), $r('sys.symbol.pin'))
            }
            this.menuItem('rename', $r('app.string.sessions_rename'), $r('sys.symbol.pencil_line'))
            this.menuItem('share', $r('app.string.chat_share'), $r('sys.symbol.share'))
            this.menuItem('archive', $r('app.string.archive'), $r('sys.symbol.archivebox'))
          }
        }.width('100%').padding(6)

        Column().width('100%').height(5).backgroundColor(this.colors.surface).accessibilityLevel('no')

        Column() {
          this.menuItem(
            'delete',
            $r('app.string.delete'),
            $r('sys.symbol.trash'),
            this.canDelete(item),
            false,
            this.canDelete(item) ? undefined : $r('app.string.status_running'),
          )
        }.width('100%').padding(6)
      }.width('100%')
    }.id('chat-sidebar-conversation-menu').width(this.menuWidth).height(this.menuHeight)
      .backgroundColor(this.colors.panel).scrollBar(BarState.Off)
      .borderRadius(this.colors.corner(XOPC_RADIUS_MD)).clip(true)
      .position({ x: this.menuOffsetX, y: this.menuOffsetY })
      .transition(xopcFloatingMenuTransition(this.layout.reduceMotion))
  }

  @Builder
  displayOptionsChoice(id: string, label: Resource, selected: boolean, onSelect: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Text(label).fontSize(14)
          .fontColor(selected ? this.colors.accent : this.colors.foreground)
          .fontWeight(selected ? FontWeight.Medium : FontWeight.Normal)
          .layoutWeight(1).textAlign(TextAlign.Start)
        if (selected) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(14).fontColor([this.colors.accent]).accessibilityLevel('no')
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id(id).width('100%').height(36).padding({ left: 20, right: 14 }).borderRadius(0)
      .backgroundColor(selected ? this.colors.accentSoft : Color.Transparent)
      .onClick((): void => { onSelect(); })
  }

  @Builder
  displayOptionsPopover() {
    Scroll() {
      Column() {
      // Group By
      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          Text($r('app.string.sidebar_group_by')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
          Text(this.display.groupBy === 'projects'
            ? $r('app.string.sidebar_group_project') : $r('app.string.sidebar_group_recent'))
            .fontSize(13).fontColor(this.colors.secondary)
          SymbolGlyph(this.displayOptionsSubmenu === 'groupBy'
            ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
            .fontSize(12).fontColor([this.colors.tertiary]).accessibilityLevel('no')
        }.width('100%').alignItems(VerticalAlign.Center)
      }.id('chat-sidebar-option-group-by').width('100%').height(42).padding({ left: 14, right: 14 })
        .backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.displayOptionsSubmenu = this.displayOptionsSubmenu === 'groupBy' ? '' : 'groupBy';
        })

      if (this.displayOptionsSubmenu === 'groupBy') {
        this.displayOptionsChoice(
          'chat-sidebar-group-projects',
          $r('app.string.sidebar_group_project'),
          this.display.groupBy === 'projects',
          (): void => {
            this.onSetGroupBy('projects');
            this.displayOptionsSubmenu = '';
          },
        )
        this.displayOptionsChoice(
          'chat-sidebar-group-recent',
          $r('app.string.sidebar_group_recent'),
          this.display.groupBy === 'recent',
          (): void => {
            this.onSetGroupBy('recent');
            this.displayOptionsSubmenu = '';
          },
        )
      }

      // Sort By (only when grouped by Project and not Archived Only)
      if (this.display.groupBy === 'projects' && !this.display.archivedOnly) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Text($r('app.string.sidebar_sort_by')).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
            Text(this.display.sortBy === 'manual'
              ? $r('app.string.sidebar_sort_manual') : $r('app.string.sidebar_sort_recent'))
              .fontSize(13).fontColor(this.colors.secondary)
            SymbolGlyph(this.displayOptionsSubmenu === 'sortBy'
              ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
              .fontSize(12).fontColor([this.colors.tertiary]).accessibilityLevel('no')
          }.width('100%').alignItems(VerticalAlign.Center)
        }.id('chat-sidebar-option-sort-by').width('100%').height(42).padding({ left: 14, right: 14 })
          .backgroundColor(Color.Transparent)
          .onClick((): void => {
            this.displayOptionsSubmenu = this.displayOptionsSubmenu === 'sortBy' ? '' : 'sortBy';
          })

        if (this.displayOptionsSubmenu === 'sortBy') {
          this.displayOptionsChoice(
            'chat-sidebar-sort-manual',
            $r('app.string.sidebar_sort_manual'),
            this.display.sortBy === 'manual',
            (): void => {
              this.onSetSortBy('manual');
              this.displayOptionsSubmenu = '';
            },
          )
          this.displayOptionsChoice(
            'chat-sidebar-sort-recent',
            $r('app.string.sidebar_sort_recent'),
            this.display.sortBy === 'recent',
            (): void => {
              this.onSetSortBy('recent');
              this.displayOptionsSubmenu = '';
            },
          )
        }
      }

      // Filter selector
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          Text($r('app.string.sidebar_filter_by')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
          Text(this.filterOptionLabel(this.display.filter))
            .fontSize(13).fontColor(this.colors.secondary)
          SymbolGlyph(this.displayOptionsSubmenu === 'filter'
            ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
            .fontSize(12).fontColor([this.colors.tertiary]).accessibilityLevel('no')
        }.width('100%').alignItems(VerticalAlign.Center)
      }.id('chat-sidebar-option-filter').width('100%').height(42).padding({ left: 14, right: 14 })
        .backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.displayOptionsSubmenu = this.displayOptionsSubmenu === 'filter' ? '' : 'filter';
        })

      if (this.displayOptionsSubmenu === 'filter') {
        this.displayOptionsChoice(
          'chat-sidebar-filter-all',
          $r('app.string.sidebar_filter_all'),
          this.display.filter === 'all',
          (): void => {
            this.onSetFilter('all');
            this.displayOptionsSubmenu = '';
          },
        )
        this.displayOptionsChoice(
          'chat-sidebar-filter-chat',
          $r('app.string.sidebar_filter_chat'),
          this.display.filter === 'chat',
          (): void => {
            this.onSetFilter('chat');
            this.displayOptionsSubmenu = '';
          },
        )
        this.displayOptionsChoice(
          'chat-sidebar-filter-automation',
          $r('app.string.sidebar_filter_automation'),
          this.display.filter === 'automation',
          (): void => {
            this.onSetFilter('automation');
            this.displayOptionsSubmenu = '';
          },
        )
        this.displayOptionsChoice(
          'chat-sidebar-filter-channel',
          $r('app.string.sidebar_filter_channel'),
          this.display.filter === 'channel',
          (): void => {
            this.onSetFilter('channel');
            this.displayOptionsSubmenu = '';
          },
        )
      }

      // Archived Only switch
      Row({ space: 8 }) {
        Text($r('app.string.sidebar_archived_only')).fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
        Toggle({ type: ToggleType.Switch, isOn: this.display.archivedOnly })
          .id('chat-sidebar-option-archived-only')
          .selectedColor(this.colors.accent)
          .onChange((isOn: boolean): void => {
            if (isOn !== this.display.archivedOnly) {
              this.onSetArchivedOnly(isOn);
            }
          })
      }.width('100%').height(44).padding({ left: 14, right: 12 }).alignItems(VerticalAlign.Center)

      // Collapse / Expand all projects
      if (this.display.groupBy === 'projects' && !this.display.archivedOnly && this.display.projectGroups.length > 1) {
        Button({ type: ButtonType.Normal }) {
          Row() {
            Text(this.display.allProjectsCollapsed(this.activeProjectId())
              ? $r('app.string.sidebar_expand_all') : $r('app.string.sidebar_collapse_all'))
              .fontSize(14).fontColor(this.colors.secondary).layoutWeight(1).textAlign(TextAlign.Start)
          }.width('100%').alignItems(VerticalAlign.Center)
        }.id('chat-sidebar-option-collapse-all').width('100%').height(40).padding({ left: 14, right: 14 })
          .backgroundColor(Color.Transparent)
          .onClick((): void => {
            this.display.toggleAllProjectsCollapsed(this.activeProjectId());
            this.closeDisplayOptions();
          })
      }
      }.width('100%').padding({ top: 6, bottom: 6 })
    }.id('chat-sidebar-display-options-card').width(this.displayOptionsWidth)
      .constraintSize({ maxHeight: this.displayOptionsMaxHeight })
      .scrollBar(BarState.Off)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(XOPC_RADIUS_MD)).clip(true)
      .position({ x: this.displayOptionsOffsetX, y: this.displayOptionsOffsetY })
      .transition(xopcFloatingMenuTransition(this.layout.reduceMotion))
  }

  @Builder
  renameSheet() {
    XopcSessionRenameForm({
      name: this.renameText, busy: this.actionsBusy, error: this.renameAttempted ? this.actionError : '',
      onChange: (name: string): void => { this.renameText = name; },
      onCancel: (): void => { this.renameOpen = false; },
      onSave: async (): Promise<void> => {
        this.renameAttempted = true;
        if (await this.onRename(this.actionItemKey, this.renameText)) this.renameOpen = false;
      },
    })
  }

  @Builder
  shareSheet() {
    XopcConversationShare({ conversationId: this.actionItemKey, onClose: (): void => { this.shareOpen = false; } })
  }

  @Builder
  sectionHeading(label: Resource, showNewProject: boolean = false) {
    Row({ space: 4 }) {
      Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (showNewProject) {
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(15).fontColor([this.colors.secondary]).accessibilityLevel('no')
        }.id('chat-sidebar-new-project').width(28).height(28).padding(0)
          .borderRadius(this.colors.corner(7)).backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.sidebar_new_project')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.onCreateProject(); }, SIDEBAR_TAP_SLOP_VP)
      }
    }.width('100%').padding({ left: 12, right: 6, top: 10, bottom: 4 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  historyEntry(item: XopcSessionItem, showProjectSubtitle: boolean = false, customAnchorId: string = '') {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        if (this.indicatorStatusFor(item) !== 'none') {
          XopcSidebarStatusDot({ status: this.indicatorStatusFor(item), active: this.reveal > 0 })
        }
        if (sidebarChannelIconPath(item)) {
          XopcCapabilityLogo({ category: 'channels', iconUrl: sidebarChannelIconPath(item), extent: 18, radius: 9, symbolSize: 11 })
        }
        Column({ space: 2 }) {
          Text(this.titleFor(item) || $r('app.string.sessions'))
            .fontSize(14.5).fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontWeight(this.selectedConversationId === item.key ? FontWeight.Medium : FontWeight.Normal)
            .width('100%').textAlign(TextAlign.Start)
          if (showProjectSubtitle && this.projectNameFor(item).length > 0) {
            Text(this.projectNameFor(item))
              .fontSize(11.5).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%').textAlign(TextAlign.Start)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (hasActiveScheduleSession(item)) {
          SymbolGlyph(item.activeSchedule?.mode === 'direct' ? $r('sys.symbol.clock') : $r('sys.symbol.eye'))
            .fontSize(12).fontColor([this.colors.success]).accessibilityLevel('no')
        }
        if (isAutomationSetupSession(item)) {
          SymbolGlyph($r('sys.symbol.bolt'))
            .fontSize(12).fontColor([this.colors.secondary]).accessibilityLevel('no')
        } else if (isAutomationRunSession(item)) {
          SymbolGlyph($r('sys.symbol.clock'))
            .fontSize(12).fontColor([this.colors.secondary]).accessibilityLevel('no')
        }
        if (this.formatRelativeTime(item).length > 0) {
          Text(this.formatRelativeTime(item))
            .fontSize(11.5).fontColor(this.colors.tertiary).maxLines(1)
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id(customAnchorId || ('chat-sidebar-conversation-' + item.key)).width('100%')
      .constraintSize({ minHeight: showProjectSubtitle && this.projectNameFor(item).length > 0 ? 50 : 42 })
      .backgroundColor(this.menuConversation?.key === item.key ? this.colors.active
        : this.selectedConversationId === item.key ? this.colors.accentSoft : Color.Transparent)
      .borderRadius(this.colors.corner(10)).padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .accessibilitySelected(this.selectedConversationId === item.key)
      .accessibilityDescription(this.statusDescriptionFor(item))
      .attributeModifier(new XopcSidebarMenuAccessibility((): void => {
        this.openMenu(item, customAnchorId || ('chat-sidebar-conversation-' + item.key), showProjectSubtitle);
      }))
      .onClick((): void => { this.onOpenConversation(item.key); }, SIDEBAR_TAP_SLOP_VP)
      .onMouse((event: MouseEvent): void => {
        if (event.button === MouseButton.Right && event.action === MouseAction.Release) {
          event.stopPropagation();
          this.openMenu(item, customAnchorId || ('chat-sidebar-conversation-' + item.key), showProjectSubtitle);
        }
      })
      .gesture(LongPressGesture({ duration: 300, repeat: false }).onAction((): void => {
        this.openMenu(item, customAnchorId || ('chat-sidebar-conversation-' + item.key), showProjectSubtitle, true);
      }))
  }

  @Builder
  projectGroupBlock(
    group: XopcSidebarProjectGroup,
    index: number,
    activeProjectId: string,
    visibility: XopcSidebarProjectVisibility,
  ) {
    Column({ space: 2 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(11).fontColor([this.colors.tertiary])
            .rotate({ angle: this.display.isProjectCollapsed(group.project.id, index, activeProjectId) ? 0 : 90 })
            .accessibilityLevel('no')
          SymbolGlyph($r('sys.symbol.folder'))
            .fontSize(15)
            .fontColor([visibility.hasActiveSession ? this.colors.accent : this.colors.secondary])
            .accessibilityLevel('no')
          Text(group.project.name)
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1).textAlign(TextAlign.Start)
          if (group.project.pinnedAt !== undefined && group.project.pinnedAt > 0) {
            SymbolGlyph($r('sys.symbol.pin')).fontSize(11).fontColor([this.colors.tertiary]).accessibilityLevel('no')
          }
          if (this.display.isProjectCollapsed(group.project.id, index, activeProjectId)) {
            if (this.projectIndicatorStatus(visibility.unpinnedSessions) !== 'none') {
              XopcSidebarStatusDot({
                status: this.projectIndicatorStatus(visibility.unpinnedSessions),
                active: this.reveal > 0,
              })
            }
            if (visibility.totalUnpinned > 0) {
              Text(String(visibility.totalUnpinned))
                .fontSize(11.5).fontColor(this.colors.tertiary)
            }
          }
        }.width('100%').alignItems(VerticalAlign.Center)
      }.id('chat-sidebar-project-' + group.project.id).width('100%').height(38)
        .padding({ left: 8, right: 10 }).borderRadius(this.colors.corner(8))
        .backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.display.toggleProjectCollapsed(group.project.id, index, activeProjectId);
        }, SIDEBAR_TAP_SLOP_VP)

      if (!this.display.isProjectCollapsed(group.project.id, index, activeProjectId)
        && (visibility.visibleSessions.length > 0 || visibility.canToggle)) {
        Column({ space: 2 }) {
          ForEach(
            visibility.visibleSessions,
            (item: XopcSessionItem): void => {
              this.historyEntry(item, false)
            },
            (item: XopcSessionItem): string => 'proj:' + group.project.id + ':' + item.key,
          )
          if (this.display.loadingProjectIds.includes(group.project.id)) {
            Row() {
              LoadingProgress().width(16).height(16).color(this.colors.secondary)
            }.width('100%').height(32).justifyContent(FlexAlign.Center)
          } else if (visibility.canToggle) {
            Button({ type: ButtonType.Normal }) {
              Text(visibility.showLess
                ? $r('app.string.sidebar_show_less')
                : visibility.remainingCount > 0
                  ? $r('app.string.sidebar_show_more_count', visibility.remainingCount)
                  : $r('app.string.sidebar_show_more'))
                .fontSize(12.5).fontColor(this.colors.secondary).width('100%').textAlign(TextAlign.Start)
            }.width('100%').height(32).padding({ left: 10, right: 10 }).borderRadius(this.colors.corner(10)).backgroundColor(Color.Transparent)
              .onClick((): void => { this.onToggleProjectExpanded(group.project.id); }, SIDEBAR_TAP_SLOP_VP)
          }
        }.width('100%').padding({ left: 8 })
          .margin({ left: 13 })
      }
    }.width('100%')
  }

  @Builder
  pinnedToggleButton() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        SymbolGlyph(this.pinnedVisibility().showLess ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
          .fontSize(11).fontColor([this.colors.secondary]).accessibilityLevel('no')
        Text(this.pinnedVisibility().showLess
          ? $r('app.string.sidebar_show_less')
          : $r('app.string.sidebar_show_more_count', this.pinnedVisibility().remainingCount))
          .fontSize(12.5).fontColor(this.colors.secondary).layoutWeight(1).textAlign(TextAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('chat-sidebar-pinned-toggle').width('100%').height(32).padding({ left: 10, right: 10 })
      .borderRadius(this.colors.corner(10))
      .backgroundColor(Color.Transparent)
      .onClick((): void => { this.display.togglePinnedExpanded(); }, SIDEBAR_TAP_SLOP_VP)
  }

  @Builder
  headerBar() {
    Row({ space: 10 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 9 }) {
          Stack({ alignContent: Alignment.Center }) {
            Text(this.userMonogram())
              .fontSize(13).fontWeight(FontWeight.Bold).fontColor(this.colors.accent)
          }.width(30).height(30).borderRadius(15).backgroundColor(this.colors.accentSoft)
            .accessibilityLevel('no')
          Text(this.resolvedUserDisplayName())
            .fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
            .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Center)
      }.id('chat-sidebar-settings').layoutWeight(1).constraintSize({ minHeight: 44 })
        .padding({ left: 2, right: 6 }).borderRadius(this.colors.corner(22))
        .backgroundColor(Color.Transparent)
        .accessibilityText($r('app.string.sidebar_user_settings_hint'))
        .clickEffect(xopcClickEffect())
        .onClick((): void => { this.go('settings'); }, SIDEBAR_TAP_SLOP_VP)

      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          Image($r('app.media.sidebar_search')).width(21).height(21)
            .fillColor(this.colors.foreground)
            .accessibilityLevel('no')
        }.id('chat-sidebar-search').width(44).height(44).padding(0)
          .backgroundColor(this.colors.surface)
          .accessibilityText($r('app.string.sessions_search')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.go('sessions-search'); }, SIDEBAR_TAP_SLOP_VP)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.slider_horizontal_2'))
            .fontSize(21)
            .fontColor([this.hasActiveDisplayFilter() ? this.colors.accent : this.colors.foreground])
            .accessibilityLevel('no')
        }.id('chat-sidebar-display-options').width(44).height(44).padding(0)
          .backgroundColor(this.hasActiveDisplayFilter() ? this.colors.accentSoft : this.colors.surface)
          .accessibilityText($r('app.string.sidebar_display_options')).clickEffect(xopcClickEffect())
          .onClick((): void => { this.openDisplayOptions(); }, SIDEBAR_TAP_SLOP_VP)
      }.alignItems(VerticalAlign.Center)
    }.width('100%').padding({ left: 2, right: 2, bottom: 10 }).alignItems(VerticalAlign.Center)
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column().width('100%').height('100%').backgroundColor(this.colors.scrim)
        .opacity(this.reveal)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .accessibilityLevel('no').onClick((): void => { this.onClose(); })
      Column() {
        Column() {
          this.headerBar()

        List({ space: 2 }) {
          if (this.hasActiveDisplayFilter()) {
            ListItem() {
              Row({ space: 6 }) {
                if (this.display.archivedOnly) {
                  Row({ space: 4 }) {
                    Text($r('app.string.sidebar_archived_only'))
                      .fontSize(11.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                    Button({ type: ButtonType.Circle }) {
                      SymbolGlyph($r('sys.symbol.xmark')).fontSize(10).fontColor([this.colors.accent]).accessibilityLevel('no')
                    }.id('chat-sidebar-archived-clear').width(20).height(20).padding(0).backgroundColor(Color.Transparent)
                      .accessibilityText($r('app.string.sidebar_filter_clear'))
                      .onClick((): void => { this.onSetArchivedOnly(false); }, SIDEBAR_TAP_SLOP_VP)
                  }.padding({ left: 10, right: 4, top: 4, bottom: 4 }).backgroundColor(this.colors.accentSoft)
                    .borderRadius(999)
                }
                if (this.display.filter !== 'all') {
                  Row({ space: 4 }) {
                    Text(this.filterChipLabel(this.display.filter))
                      .fontSize(11.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                    Button({ type: ButtonType.Circle }) {
                      SymbolGlyph($r('sys.symbol.xmark')).fontSize(10).fontColor([this.colors.accent]).accessibilityLevel('no')
                    }.id('chat-sidebar-filter-clear').width(20).height(20).padding(0).backgroundColor(Color.Transparent)
                      .accessibilityText($r('app.string.sidebar_filter_clear'))
                      .onClick((): void => { this.onSetFilter('all'); }, SIDEBAR_TAP_SLOP_VP)
                  }.padding({ left: 10, right: 4, top: 4, bottom: 4 }).backgroundColor(this.colors.accentSoft)
                    .borderRadius(999)
                }
              }.margin({ left: 10, bottom: 4 })
            }
          }
          if (this.display.archivedOnly) {
            ListItem() { this.sectionHeading($r('app.string.sessions_archived'), false) }
            ForEach(this.visibleItems(this.display.archivedConversations),
              (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item, true) } },
              (item: XopcSessionItem): string => 'archived:' + item.key)
            if (this.display.archivedLoading) {
              ListItem() {
                Row() {
                  LoadingProgress().width(22).height(22).color(this.colors.secondary)
                }.id('chat-sidebar-archived-loading').width('100%').height(44).justifyContent(FlexAlign.Center)
              }
            } else if (this.display.archivedHasMore || this.display.archivedError.length > 0) {
              ListItem() {
                Button(this.display.archivedError.length > 0 ? $r('app.string.retry') : $r('app.string.load_more'))
                  .id('chat-sidebar-archived-load-more').width('100%').height(44)
                  .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                  .onClick((): void => {
                    if (this.display.archivedError.length > 0) this.onRetryArchived();
                    else this.onLoadMoreArchived();
                  })
              }
            } else if (this.visibleItems(this.display.archivedConversations).length === 0) {
              ListItem() {
                Text($r('app.string.sidebar_archived_empty')).fontSize(14).fontColor(this.colors.secondary)
                  .width('100%').padding({ left: 12, right: 12, top: 14 })
              }
            }
          } else if (this.display.groupBy === 'projects') {
            if (this.activePinnedItems().length > 0) {
              ListItem() { this.sectionHeading($r('app.string.sessions_pinned'), false) }
              ForEach(this.pinnedVisibility().visibleItems,
                (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item, true) } },
                (item: XopcSessionItem): string => 'pinned:' + item.key)
              if (this.pinnedVisibility().canToggle) {
                ListItem() { this.pinnedToggleButton() }
              }
            }

            ListItem() {
              this.sectionHeading($r('app.string.sidebar_projects_heading'), true)
            }

            ForEach(
              this.display.orderedProjects(),
              (group: XopcSidebarProjectGroup, index: number): void => {
                ListItem() {
                  this.projectGroupBlock(
                    this.visibleProjectGroup(group),
                    index,
                    this.activeProjectId(),
                    this.projectVisibility(this.visibleProjectGroup(group)),
                  )
                }
              },
              (group: XopcSidebarProjectGroup): string => 'group:' + group.project.id,
            )

            if (this.display.projectsLoading && this.display.projectGroups.length === 0) {
              ListItem() {
                Row() {
                  LoadingProgress().width(22).height(22).color(this.colors.secondary)
                }.id('chat-sidebar-projects-loading').width('100%').height(44).justifyContent(FlexAlign.Center)
              }
            } else if (this.display.projectsError.length > 0 && this.display.projectGroups.length === 0) {
              ListItem() {
                Button($r('app.string.retry'))
                  .id('chat-sidebar-projects-retry').width('100%').height(44)
                  .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                  .onClick((): void => { this.onRetryProjects(); })
              }
            }

            if (this.visibleUnpinnedInboxItems().length > 0) {
              ListItem() {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 6 }) {
                    SymbolGlyph($r('sys.symbol.chevron_right'))
                      .fontSize(11).fontColor([this.colors.tertiary])
                      .rotate({ angle: this.display.inboxCollapsed ? 0 : 90 })
                      .accessibilityLevel('no')
                    Text($r('app.string.sidebar_standalone_heading'))
                      .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                      .layoutWeight(1).textAlign(TextAlign.Start)
                    if (this.display.inboxCollapsed) {
                      Text(String(this.visibleUnpinnedInboxItems().length)).fontSize(11.5).fontColor(this.colors.tertiary)
                    }
                  }.width('100%').alignItems(VerticalAlign.Center)
                }.id('chat-sidebar-standalone-toggle').width('100%').height(34)
                  .padding({ left: 10, right: 10 }).borderRadius(this.colors.corner(10)).backgroundColor(Color.Transparent)
                  .onClick((): void => { this.display.toggleInboxCollapsed(); }, SIDEBAR_TAP_SLOP_VP)
              }
              if (!this.display.inboxCollapsed) {
                ForEach(
                  this.visibleUnpinnedInboxItems(),
                  (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item, false) } },
                  (item: XopcSessionItem): string => 'inbox:' + item.key,
                )
              }
            }

            if (!this.display.projectsLoading && this.display.projectsError.length === 0
              && this.display.projectGroups.length === 0 && this.visibleUnpinnedInboxItems().length === 0
              && this.activePinnedItems().length === 0) {
              ListItem() {
                Text($r('app.string.sidebar_no_conversations')).fontSize(14).fontColor(this.colors.secondary)
                  .width('100%').padding({ left: 12, right: 12, top: 14 })
              }
            }
          } else {
            // Recent view (grouped by time periods)
            if (this.activePinnedItems().length > 0) {
              ListItem() { this.sectionHeading($r('app.string.sessions_pinned'), false) }
              ForEach(this.pinnedVisibility().visibleItems,
                (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item, true) } },
                (item: XopcSessionItem): string => 'pinned:' + item.key)
              if (this.pinnedVisibility().canToggle) {
                ListItem() { this.pinnedToggleButton() }
              }
            }

            if (this.unpinnedRecentItems().length > 0 || this.activePinnedItems().length === 0) {
              ListItem() {
                this.sectionHeading($r('app.string.sessions_recent'), false)
              }
            }

            ForEach(
              this.recentPeriodRows(),
              (row: XopcSidebarRecentRow): void => {
                ListItem() {
                  if (row.period !== undefined) {
                    Text(this.periodLabel(row.period))
                      .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary)
                      .width('100%').padding({ left: 12, top: 6, bottom: 2 })
                  } else if (row.item !== undefined) {
                    this.historyEntry(row.item, true)
                  }
                }
              },
              (row: XopcSidebarRecentRow): string => row.rowKey,
            )

            if (this.recentLoading) {
              ListItem() {
                Row() {
                  LoadingProgress().width(22).height(22).color(this.colors.secondary)
                }.id('chat-sidebar-loading').width('100%').height(44).justifyContent(FlexAlign.Center)
              }
            } else if (this.recentHasMore || this.recentError) {
              ListItem() {
                Button(this.recentError ? $r('app.string.retry') : $r('app.string.load_more'))
                  .id('chat-sidebar-load-more').width('100%').height(44)
                  .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                  .onClick((): void => {
                    if (this.recentError) this.onRetry();
                    else this.onLoadMore();
                  })
              }
            } else if (this.activePinnedItems().length === 0 && this.unpinnedRecentItems().length === 0) {
              ListItem() {
                Text($r('app.string.sidebar_no_conversations')).fontSize(14).fontColor(this.colors.secondary)
                  .width('100%').padding({ left: 12, right: 12, top: 14 })
              }
            }
          }
        }.id('chat-sidebar-list').layoutWeight(1).width('100%').scrollBar(BarState.Off)
          .onReachEnd((): void => {
            if (!this.interactive) return;
            if (this.display.archivedOnly) {
              if (this.display.archivedHasMore && !this.display.archivedLoading && !this.display.archivedError) {
                this.onLoadMoreArchived();
              }
            } else if (this.display.groupBy === 'recent') {
              if (this.recentHasMore && !this.recentLoading && !this.recentError) this.onLoadMore();
            }
          })

        Row({ space: 10 }) {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 8 }) {
              Image($r('app.media.sidebar_compose')).width(20).height(20)
                .fillColor(this.colors.accent)
                .accessibilityLevel('no')
              Text($r('app.string.sidebar_new_action')).fontSize(15).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent).maxLines(1)
            }
          }.id('chat-sidebar-new').constraintSize({ minHeight: 44 })
            .padding({ left: 14, right: 16, top: 8, bottom: 8 }).backgroundColor(this.colors.accentSoft)
            .accessibilityText($r('app.string.new_chat')).clickEffect(xopcClickEffect())
            .onClick((): void => { this.onNew(); }, SIDEBAR_TAP_SLOP_VP)
          Button({ type: ButtonType.Capsule }) {
            Row() {
              if (this.connectedPreviewItems.length > 0) {
                ForEach(this.connectedPreviewItems.slice(0, 3), (item: XopcConnectAppsPreviewItem, index: number): void => {
                  Stack({ alignContent: Alignment.Center }) {
                    Stack({ alignContent: Alignment.Center }) {
                      if (item.category === 'device') {
                        SymbolGlyph(deviceCapabilitySymbol(item.id))
                          .fontSize(16).fontColor([this.colors.accent]).accessibilityLevel('no')
                      } else {
                        XopcCapabilityLogo({
                          category: item.category,
                          iconUrl: item.iconUrl ?? '',
                          label: item.name,
                          extent: 28,
                          radius: 8,
                          symbolSize: 16,
                        })
                      }
                    }.width(28).height(28).borderRadius(8).clip(true)
                      .backgroundColor(item.category === 'device' ? this.colors.accentSoft : this.colors.panel)
                  }.padding(1.5).borderRadius(9.5).backgroundColor(this.colors.surface)
                    .margin({ left: index === 0 ? 0 : -5 })
                }, (item: XopcConnectAppsPreviewItem, index: number): string =>
                  'cap-tile:' + index + ':' + item.category + ':' + item.id + ':' + (item.iconUrl ?? '').slice(-40))
              } else {
                Stack({ alignContent: Alignment.Center }) {
                  SymbolGlyph($r('sys.symbol.link')).fontSize(16).fontColor([this.colors.secondary]).accessibilityLevel('no')
                }.width(28).height(28).borderRadius(8).backgroundColor(this.colors.panel)
              }

              Stack({ alignContent: Alignment.Center }) {
                SymbolGlyph($r('sys.symbol.plus')).fontSize(15).fontColor([this.colors.secondary]).accessibilityLevel('no')
              }.width(28).height(28).borderRadius(8).backgroundColor(this.colors.input)
                .margin({ left: 5 })
            }.alignItems(VerticalAlign.Center)
          }.id('chat-sidebar-connect-apps').height(44).padding({ left: 8, right: 8 })
            .backgroundColor(this.colors.surface)
            .accessibilityText(this.connectedAppsCount > 0
              ? $r('app.string.connect_apps_connected_count', this.connectedAppsCount)
              : $r('app.string.connect_apps_title'))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.onOpenConnectApps(); }, SIDEBAR_TAP_SLOP_VP)
        }.id('chat-sidebar-toolbar').width('100%').justifyContent(FlexAlign.SpaceBetween)
          .margin({ top: 10, bottom: 10 }).alignItems(VerticalAlign.Center)
        }.width('100%').layoutWeight(1).alignItems(HorizontalAlign.Start)
          .blur(this.menuConversation || this.displayOptionsOpen ? 4 : 0)
      }.id('chat-sidebar').width('84%').constraintSize({ maxWidth: 350 }).height('100%')
        .padding({ left: 14, right: 14, top: this.getUIContext().px2vp(this.layout.systemTopInsetPx) + 8 })
        .alignItems(HorizontalAlign.Start).backgroundColor(this.colors.panel)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .translate({ x: (this.reveal - 1) * this.drawerWidth })
        .accessibilityLevel(this.menuConversation || this.displayOptionsOpen ? 'no-hide-descendants' : 'auto')
      if (this.menuClosing) {
        Column().width('100%').height('100%').backgroundColor(Color.Transparent)
          .accessibilityLevel('no')
      }
      if (this.menuConversation || this.displayOptionsOpen) {
        Column().width('100%').height('100%')
          .backgroundColor(this.colors.scrim).opacity(0.72)
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
          .transition(xopcScrimTransition(this.layout.reduceMotion))
          .accessibilityLevel('no').onClick((): void => {
            if (this.displayOptionsOpen) this.closeDisplayOptions();
            else this.dismissMenu();
          })
      }
      if (this.menuConversation) {
        this.spotlightRow(this.menuConversation)
        this.conversationMenu(this.menuConversation)
      }
      if (this.displayOptionsOpen) {
        this.displayOptionsPopover()
      }
      Column().width(0).height(0)
        .bindSheet($$this.renameOpen, this.renameSheet, xopcSheetOptions('compact'))
      Column().width(0).height(0)
        .bindSheet($$this.shareOpen, this.shareSheet, xopcSheetOptions('immersive', { backgroundColor: this.colors.panel }))
    }.id('chat-sidebar-layer').width('100%').height('100%')
      .priorityGesture(PanGesture({ direction: PanDirection.Left, distance: SIDEBAR_TAP_SLOP_VP })
        .onActionUpdate((event: GestureEvent): void => {
          if (!this.menuConversation && !this.menuClosing && !this.displayOptionsOpen) this.onDismissDrag(event.offsetX);
        })
        .onActionEnd((event: GestureEvent): void => {
          if (!this.menuConversation && !this.menuClosing && !this.displayOptionsOpen) this.onDismissEnd(event.offsetX, event.velocityX);
        })
        .onActionCancel((): void => {
          if (!this.menuConversation && !this.menuClosing && !this.displayOptionsOpen) this.onDismissEnd(0, 0);
        }))
      .hitTestBehavior(this.interactive ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.interactive ? 'auto' : 'no-hide-descendants')
  }
}
