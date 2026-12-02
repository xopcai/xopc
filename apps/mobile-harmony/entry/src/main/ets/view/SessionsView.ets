import { XOPC_PAGE_PADDING_X } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect, xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcSessionsViewModel } from '../viewmodel/sessionsViewModel';
import { XopcChatAgent, XopcSessionItem, XopcSessionGroup, XopcSidebarTaskChild, XopcSidebarTaskGroup } from '../model/chat';
import { agentDisplayDescription, agentDisplayName, agentExternalRuntimeBadge } from '../common/agentPresentation';
import { formatSessionTimestamp, groupChatSessions, secondarySessionAgentName } from '../common/sessionGroups';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcBatchActionBar,
  XopcEmptyHint,
  XopcErrorState,
  XopcHubRow,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcPageHeader,
  XopcPageSearchField,
  XopcPageTitleOption,
  XopcPaginationFooter,
  XopcSheetHeader,
  XopcUndoBar,
} from './MobileComponents';
import { userErrorMessage } from '../common/userError';
import { appSettings } from '../service/settings';
import { XopcConversationShare } from './ConversationShare';
import { XopcPersonalAgentAvatar } from './PersonalAgentAvatar';
import { XopcSessionRenameForm } from './SessionRenameForm';
import { XopcConversationUnreadItem, XopcPersonalAgentRecord } from '../model/personalAgent';

import { XopcChatRepository } from '../repository/chatRepository';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcWorkspaceItem } from '../model/workspace';

interface XopcHistoryGroup { id: string; name: ResourceStr; agent?: XopcChatAgent; }

interface XopcSessionDisplayRow {
  key: string;
  label: string;
  groupId?: string;
  firstSection?: boolean;
  session?: XopcSessionItem;
  agent?: XopcChatAgent;
  agentAppearance?: string;
  agentLabel?: string;
  secondaryAgentName?: string;
  task?: XopcSidebarTaskChild;
  taskGroup?: XopcSidebarTaskGroup;
  expanded?: boolean;
  first: boolean;
  last: boolean;
}

function xopcTaskStatus(task: XopcSidebarTaskChild): string {
  const status = task.runStatus ?? task.phase;
  if (appSettings.effectiveLanguage() === 'zh') {
    if (status === 'running' || status === 'active' || status === 'verifying') return '进行中';
    if (status === 'completed' || status === 'succeeded' || status === 'closed') return '已完成';
    if (status === 'failed') return '失败';
    if (status === 'backlog' || status === 'ready' || status === 'queued' || status === 'waiting') return '待开始';
  }
  return status;
}

function sessionGroupLabel(label: string): ResourceStr {
  switch (label) {
    case 'pinned': return $r('app.string.sessions_pinned');
    case 'today': return $r('app.string.chat_today');
    case 'yesterday': return $r('app.string.chat_yesterday');
    case 'this_week': return $r('app.string.chat_this_week');
    case 'last_week': return $r('app.string.chat_last_week');
    case 'this_month': return $r('app.string.chat_this_month');
    case 'earlier': return $r('app.string.chat_earlier');
    default: {
      const date = new Date(label + '-01T12:00:00');
      return Number.isFinite(date.getTime()) ? date.toLocaleDateString(appSettings.effectiveLanguage() === 'zh' ? 'zh-CN' : 'en-US',
        { month: 'long', year: 'numeric' }) : label;
    }
  }
}

@ComponentV2
struct XopcSessionManagerRow {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param entry: XopcSessionDisplayRow = { key: '', label: '', first: false, last: false };
  @Param selecting: boolean = false;
  @Param selected: boolean = false;
  @Param current: boolean = false;
  @Param locked: boolean = false;
  @Param unreadCount: number = 0;
  @Param hasActiveRun: boolean = false;
  @Event onOpen: (item: XopcSessionItem) => void = (_item: XopcSessionItem): void => {};
  @Event onMenu: (item: XopcSessionItem) => void = (_item: XopcSessionItem): void => {};
  @Event onToggle: (id: string) => void = (_id: string): void => {};
  @Event onOpenTask: (id: string) => void = (_id: string): void => {};

  private time(): string {
    return formatSessionTimestamp(
      this.entry.session?.updatedAt ?? '',
      appSettings.effectiveLanguage(),
      this.entry.groupId ?? '',
    );
  }

  private previewText(): string {
    return (this.entry.session?.lastMessagePreview ?? '').trim();
  }

  private isUntitledPlaceholder(): boolean {
    const raw = (this.entry.session?.displayName || this.entry.session?.name || this.entry.session?.title || '').trim();
    return !raw || raw === '新对话' || raw === 'New chat' || raw === 'New Chat';
  }

  private taskCountLabel(): string {
    const total = this.entry.taskGroup?.total ?? 0;
    return appSettings.effectiveLanguage() === 'zh' ? total.toString() + ' 任务' : total.toString() + ' tasks';
  }

  private hasSecondLine(): boolean {
    const hasTasks = !!(this.entry.taskGroup && this.entry.taskGroup.total > 0 && !this.selecting);
    return this.hasActiveRun
      || !!this.previewText()
      || !!this.entry.secondaryAgentName
      || this.entry.session?.status === 'archived'
      || hasTasks
      || this.unreadCount > 0;
  }

  private rowCornerRadius(): BorderRadiuses {
    const radius = this.colors.corner(16);
    return {
      topLeft: this.entry.first ? radius : 0,
      topRight: this.entry.first ? radius : 0,
      bottomLeft: this.entry.last ? radius : 0,
      bottomRight: this.entry.last ? radius : 0,
    };
  }

  build() {
    if (this.entry.task) {
      Column() {
        Row({ space: 10 }) {
          Circle().width(6).height(6).fill(this.colors.accent).margin({ left: 2 })
          Text(this.entry.task.title).fontSize(13).fontColor(this.colors.secondary).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Text(xopcTaskStatus(this.entry.task)).fontSize(12).fontColor(this.colors.tertiary).maxLines(1)
        }.width('100%').constraintSize({ minHeight: 44 })
          .padding({ left: 28, right: 16, top: 8, bottom: 8 })
          .alignItems(VerticalAlign.Center)
        if (!this.entry.last) {
          Divider().strokeWidth(0.5).color(this.colors.border).opacity(0.6).margin({ left: 28, right: 16 })
        }
      }.width('100%')
        .backgroundColor(this.colors.grouped)
        .borderRadius(this.rowCornerRadius())
        .clip(true)
        .clickEffect(xopcClickEffect())
        .id('sessions-task-' + this.entry.task.taskId)
        .enabled(!this.locked)
        .onClick((): void => {
          if (this.entry.task) this.onOpenTask(this.entry.task.taskId);
        })
    } else if (this.entry.session) {
      Column() {
        Row({ space: 10 }) {
          if (this.selecting) {
            SymbolGlyph(this.selected ? $r('sys.symbol.checkmark_circle') : $r('sys.symbol.circle'))
              .fontSize(22).fontColor([this.selected ? this.colors.accent : this.colors.tertiary])
          }
          if (this.entry.secondaryAgentName) {
            XopcPersonalAgentAvatar({
              extent: 28,
              activePage: false,
              agentId: this.entry.session.agentId || 'main',
              appearance: this.entry.agentAppearance || 'configured',
              avatarReference: this.entry.agent?.avatar ?? '',
              fallbackLabel: this.entry.agentLabel || this.entry.session.agentId || 'main',
              resolveUnconfigured: false,
              compact: true,
            })
          }
          Column({ space: 4 }) {
            Row({ space: 8 }) {
              Row({ space: 5 }) {
                if (this.entry.session.status === 'pinned') {
                  SymbolGlyph($r('sys.symbol.pin')).fontSize(12).fontColor([this.colors.accent])
                }
                Text(this.entry.session.displayName || this.entry.session.name || this.entry.session.title || $r('app.string.untitled'))
                  .fontSize(15.5)
                  .fontWeight(this.unreadCount > 0 ? FontWeight.Bold : FontWeight.Medium)
                  .fontColor(this.colors.light && (this.selected || this.current) ? this.colors.accent
                    : (this.entry.session.status === 'archived' || this.isUntitledPlaceholder()) ? this.colors.secondary
                    : this.colors.foreground)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
              }.layoutWeight(1).alignItems(VerticalAlign.Center)
              Text(this.time())
                .fontSize(12)
                .fontColor(this.unreadCount > 0 ? this.colors.accent : this.colors.tertiary)
                .fontFeature('"tnum" 1')
                .maxLines(1)
            }.width('100%').alignItems(VerticalAlign.Center)

            if (this.hasSecondLine()) {
              Row({ space: 8 }) {
                if (this.hasActiveRun) {
                  Row({ space: 5 }) {
                    Circle().width(6).height(6).fill(this.colors.accent)
                    Text($r('app.string.sessions_replying'))
                      .fontSize(13).fontColor(this.colors.accent).maxLines(1)
                  }.layoutWeight(1).alignItems(VerticalAlign.Center)
                } else {
                  Row({ space: 5 }) {
                    if (this.entry.secondaryAgentName) {
                      Text(this.entry.secondaryAgentName)
                        .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: 112 }).flexShrink(0)
                    }
                    if (this.entry.secondaryAgentName && (this.previewText() || this.entry.session.status === 'archived')) {
                      Text('·').fontSize(12).fontColor(this.colors.tertiary).flexShrink(0)
                    }
                    if (this.previewText()) {
                      Text(this.previewText())
                        .fontSize(13).fontColor(this.colors.secondary)
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                    } else if (this.entry.session.status === 'archived') {
                      Text($r('app.string.sessions_archived'))
                        .fontSize(12).fontColor(this.colors.tertiary).maxLines(1).flexShrink(0)
                    }
                  }.layoutWeight(1).alignItems(VerticalAlign.Center)
                }

                if (this.entry.taskGroup && this.entry.taskGroup.total > 0 && !this.selecting) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 3 }) {
                      Text(this.taskCountLabel())
                        .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary).maxLines(1)
                      SymbolGlyph(this.entry.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                        .fontSize(10).fontColor([this.colors.tertiary])
                    }.alignItems(VerticalAlign.Center)
                  }.height(22).padding({ left: 8, right: 6 }).borderRadius(11)
                    .backgroundColor(this.colors.grouped)
                    .accessibilityText(this.entry.expanded ? $r('app.string.sessions_collapse_tasks') : $r('app.string.sessions_expand_tasks'))
                    .onClick((): void => { if (this.entry.session) this.onToggle(this.entry.session.key); })
                }

                if (this.unreadCount > 0) {
                  Text(this.unreadCount > 99 ? '99+' : this.unreadCount.toString())
                    .fontSize(10).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.onAccent)
                    .backgroundColor(this.colors.accent)
                    .padding({ left: 6, right: 6 })
                    .constraintSize({ minWidth: 18, minHeight: 18 })
                    .borderRadius(9)
                    .textAlign(TextAlign.Center)
                    .maxLines(1)
                    .id('sessions-unread-' + this.entry.session.key)
                }
              }.width('100%').alignItems(VerticalAlign.Center)
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center)
        if (!this.entry.last) {
          Divider().strokeWidth(0.5).color(this.colors.border).opacity(0.6).margin({ left: 16, right: 16 })
        }
      }.width('100%')
        .backgroundColor(this.selected || this.current ? this.colors.active : this.colors.panel)
        .borderRadius(this.rowCornerRadius())
        .clip(true)
        .clickEffect(xopcClickEffect())
        .id('sessions-row-' + this.entry.session.key).accessibilitySelected(this.selected || this.current).enabled(!this.locked)
        .onClick((): void => { if (this.entry.session) this.onOpen(this.entry.session); }, SEGMENTED_PAGE_TAP_SLOP_VP)
        .gesture(LongPressGesture({ duration: 300, repeat: false }).onAction((): void => {
          if (!this.selecting && this.entry.session) this.onMenu(this.entry.session);
        }))
    } else {
      Text(sessionGroupLabel(this.entry.label))
        .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
        .width('100%').padding({ top: this.entry.firstSection ? 8 : 20, bottom: 8, left: 4 })
    }
  }
}

@ComponentV2
export struct XopcSessionsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  private pager: SwiperController = new SwiperController();
  @Param rootTab: boolean = false;
  @Param activePage: boolean = true;
  @Param bottomChromeInset: number = 0;
  @Param scrollTopRevision: number = 0;
  @Param startSearching: boolean = false;
  @Param currentId: string = '';
  @Param personalAgent: XopcPersonalAgentRecord | null = null;
  @Param unreadByConversation: Map<string, XopcConversationUnreadItem> = new Map<string, XopcConversationUnreadItem>();
  @Param unreadVersion: number = 0;
  @Param totalUnreadCount: number = 0;
  @Event onExit: () => void = (): void => {};
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onOpen: (id: string) => void = (_id: string): void => {};
  @Event onTask: (id: string) => void = (_id: string): void => {};
  @Event onNew: (id: string) => void = (_id: string): void => {};
  @Event onMarkRead: (conversationId: string, transcriptId: string, lastSeq: number) => void =
    (_cid: string, _tid: string, _seq: number): void => {};
  @Event onMarkAllRead: () => void = (): void => {};
  @Event onDelete: (id: string) => void = (_id: string): void => {};
  @Local sessions: XopcSessionsViewModel = new XopcSessionsViewModel();
  @Local historyMode: string = 'recent';
  private historyOptions: XopcPageTitleOption[] = [
    { key: 'recent', label: $r('app.string.sessions_recent'), id: 'sessions-mode-recent' },
    { key: 'projects', label: $r('app.string.projects'), id: 'sessions-mode-projects' },
    { key: 'experts', label: $r('app.string.capability_experts'), id: 'sessions-mode-experts' }
  ];
  @Local groupId: string = '';
  @Local groupName: ResourceStr = '';
  @Local groupQuery: string = '';
  @Local groups: XopcHistoryGroup[] = [];
  @Local groupsLoading: boolean = false;
  @Local groupsError: string = '';
  @Local agentsCatalog: XopcChatAgent[] = [];
  @Local defaultAgentId: string = 'main';
  @Local agentsLoading: boolean = false;
  @Local agentsError: string = '';
  @Local expertPickerOpen: boolean = false;
  @Local expertPickerQuery: string = '';
  private catalogRevision: number = 0;
  private agentsRevision: number = 0;
  @Local searchOpen: boolean = false;
  @Local expandedTaskParents: string[] = [];
  @Local collapsedTaskParents: string[] = [];
  @Local renameOpen: boolean = false;
  @Local menuOpen: boolean = false;
  @Local menuItem?: XopcSessionItem;
  private pendingMenuAction: string = '';
  @Local renameId: string = '';
  @Local renameText: string = '';
  @Local shareConversationId: string = '';
  @Local shareOpen: boolean = false;
  private scroller: Scroller = new Scroller();
  private opening: boolean = false;

  aboutToAppear(): void {
    this.historyMode = this.startSearching ? 'recent'
      : appSettings.pageSelection('conversation-history', ['recent', 'projects', 'experts'], 'recent');
    this.searchOpen = this.startSearching;
    if (this.rootTab) {
      this.onBackHandler((): boolean => this.back());
      if (this.activePage) this.activate();
    }
  }
  aboutToDisappear(): void {
    if (this.rootTab) this.onBackHandler();
    this.catalogRevision++;
    this.sessions.dispose();
  }
  @Monitor('activePage')
  onActivePageChange(): void {
    if (this.rootTab && this.activePage) this.activate();
  }
  @Monitor('scrollTopRevision')
  onScrollTopRequest(): void {
    if (this.scrollTopRevision <= 0) return;
    if (this.searchOpen) this.closeSearch();
    if (this.groupId) this.clearGroup();
    if (this.historyMode !== 'recent') this.selectMode('recent');
    this.scroller.scrollEdge(Edge.Top);
  }
  private activate(): void {
    this.opening = false;
    void this.loadAgentsCatalog();
    if (this.browsingGroups()) void this.loadGroups(); else void this.sessions.load();
  }
  private browsingGroups(): boolean { return this.historyMode !== 'recent' && !this.groupId; }

  private async loadAgentsCatalog(): Promise<void> {
    const revision = ++this.agentsRevision;
    this.agentsLoading = true;
    this.agentsError = '';
    try {
      const catalog = await new XopcChatRepository().agents();
      if (revision !== this.agentsRevision) return;
      this.agentsCatalog = catalog.agents;
      this.defaultAgentId = catalog.defaultId?.trim() || 'main';
    } catch (error) {
      if (revision === this.agentsRevision) this.agentsError = (error as Error).message;
    } finally {
      if (revision === this.agentsRevision) this.agentsLoading = false;
    }
  }

  private agentAppearance(agent: XopcChatAgent | undefined): string {
    if (agent && this.personalAgent?.agentId === agent.id) return this.personalAgent.appearance;
    if (agent?.avatar?.startsWith('xopc:loopi:')) return agent.avatar.endsWith(':care') ? 'loopi-care' : 'loopi';
    return 'configured';
  }

  private agentNameText(agent: XopcChatAgent | undefined, fallbackId: string): string {
    if (!agent) return fallbackId;
    return this.groupText(agentDisplayName(agent));
  }

  private async loadGroups(): Promise<void> {
    const mode = this.historyMode;
    const revision = ++this.catalogRevision;
    this.groupsLoading = true; this.groupsError = '';
    try {
      let groups: XopcHistoryGroup[];
      if (mode === 'projects') {
        const page = await new XopcWorkspaceRepository().list('projects', '');
        groups = page.items.filter((item: XopcWorkspaceItem): boolean => item.status !== 'archived')
          .map((item: XopcWorkspaceItem): XopcHistoryGroup => ({ id: item.id, name: item.title }));
        groups.unshift({ id: 'unassigned', name: $r('app.string.sessions_unassigned') });
      } else {
        const catalog = await new XopcChatRepository().agents();
        this.agentsCatalog = catalog.agents;
        this.defaultAgentId = catalog.defaultId?.trim() || 'main';
        groups = catalog.agents.filter((agent: XopcChatAgent): boolean =>
          agent.id !== 'main' && agent.id !== 'task-router' && !/^personal-[a-f0-9]{12}$/i.test(agent.id)
          && agent.override?.purpose !== 'task_dispatcher')
          .map((agent: XopcChatAgent): XopcHistoryGroup => ({ id: agent.id, name: agentDisplayName(agent), agent }));
      }
      if (revision === this.catalogRevision) this.groups = groups;
    } catch (error) {
      if (revision === this.catalogRevision) this.groupsError = (error as Error).message;
    } finally { if (revision === this.catalogRevision) this.groupsLoading = false; }
  }

  private modeIndex(mode: string = this.historyMode): number {
    return Math.max(0, this.historyOptions.findIndex((option: XopcPageTitleOption): boolean => option.key === mode));
  }

  private selectMode(mode: string): void {
    if (mode === this.historyMode) return;
    const target = this.modeIndex(mode);
    const current = this.modeIndex(this.historyMode);
    this.pager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, target - current));
  }

  private commitMode(index: number): void {
    const mode = this.historyOptions[index]?.key;
    if (!mode || mode === this.historyMode) return;
    this.catalogRevision++;
    this.historyMode = mode; this.groupId = ''; this.groupName = '';
    appSettings.rememberPageSelection('conversation-history', mode);
    this.groups = []; this.groupQuery = '';
    this.getUIContext().getFocusController().clearFocus();
    if (mode === 'recent') this.sessions.setScope({});
    else void this.loadGroups();
  }

  private chooseGroup(group: XopcHistoryGroup): void {
    this.searchOpen = false;
    this.getUIContext().getFocusController().clearFocus();
    this.groupId = group.id; this.groupName = group.name;
    if (this.historyMode === 'experts') this.sessions.setScope({ expertId: group.id });
    else if (group.id === 'unassigned') this.sessions.setScope({ unassigned: true });
    else this.sessions.setScope({ projectId: group.id });
  }

  private clearGroup(): void {
    this.groupId = ''; this.groupName = ''; this.closeSearch();
  }

  private searchLabel(): Resource {
    if (!this.browsingGroups()) return $r('app.string.sessions_search');
    return this.historyMode === 'projects' ? $r('app.string.sessions_search_projects') : $r('app.string.sessions_search_experts');
  }

  private groupText(name: ResourceStr): string {
    return typeof name === 'string' ? name : this.text(name);
  }

  @Builder
  private groupList() {
    List({ space: 8 }) {
      if (this.groupsLoading) {
        ListItem() { XopcListSkeleton() }
      } else if (this.groupsError) {
        ListItem() { XopcErrorState({ error: this.groupsError, context: 'collection',
          onAction: (): void => { void this.loadGroups(); } }) }
      } else {
        ForEach(this.groups.filter((group: XopcHistoryGroup): boolean =>
          this.groupText(group.name).toLowerCase().includes(this.groupQuery.trim().toLowerCase())),
          (group: XopcHistoryGroup): void => {
            ListItem() {
              if (this.historyMode === 'experts') {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 12 }) {
                    XopcPersonalAgentAvatar({
                      extent: 36,
                      activePage: false,
                      agentId: group.id,
                      appearance: this.agentAppearance(group.agent),
                      avatarReference: group.agent?.avatar ?? '',
                      fallbackLabel: this.groupText(group.name),
                      resolveUnconfigured: false,
                      compact: true,
                    })
                    Text(group.name)
                      .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
                  }.width('100%').padding({ left: 16, right: 14, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)
                }.width('100%').constraintSize({ minHeight: 60 }).padding(0)
                  .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => { this.chooseGroup(group); })
              } else {
                XopcHubRow({ heading: group.name, symbol: $r('sys.symbol.folder'),
                  onOpen: (): void => { this.chooseGroup(group); } })
              }
            }
          }, (group: XopcHistoryGroup): string => group.id)
        if (!this.groups.some((group: XopcHistoryGroup): boolean =>
          this.groupText(group.name).toLowerCase().includes(this.groupQuery.trim().toLowerCase()))) {
          ListItem() { Text($r('app.string.workspace_no_matches')).fontColor(this.colors.secondary).padding(24) }
        }
      }
    }.width('100%').layoutWeight(1).padding({ left: 20, right: 20 })
      .contentEndOffset(this.bottomChromeInset + 72)
  }

  @Computed
  get rows(): XopcSessionDisplayRow[] {
    const result: XopcSessionDisplayRow[] = [];
    const agentById: Map<string, XopcChatAgent> = new Map();
    for (const agent of this.agentsCatalog) agentById.set(agent.id, agent);
    const groups = groupChatSessions(this.sessions.items.filter((item: XopcSessionItem): boolean =>
      !this.sessions.hidden.includes(item.key) && item.key !== this.personalAgent?.conversationId));
    groups.forEach((group: XopcSessionGroup, groupIndex: number): void => {
      result.push({ key: 'section:' + group.id, label: group.label, groupId: group.id, firstSection: groupIndex === 0, first: false, last: false });
      group.items.forEach((item: XopcSessionItem, index: number): void => {
        const taskGroup = this.sessions.taskGroups[item.key];
        const expanded = !this.collapsedTaskParents.includes(item.key) && (this.expandedTaskParents.includes(item.key)
          || (taskGroup?.items.some((task: XopcSidebarTaskChild): boolean => task.activeConversationId === this.currentId) ?? false));
        const showExpandedTasks = expanded && !this.sessions.selecting && !this.sessions.search.trim()
          && !!taskGroup && taskGroup.items.length > 0;
        const isLastSessionInGroup = index === group.items.length - 1;
        const rowAgentId = item.agentId || this.defaultAgentId || 'main';
        const agent = agentById.get(rowAgentId);
        const agentLabel = this.agentNameText(agent, rowAgentId);
        result.push({
          key: item.key,
          label: '',
          groupId: group.id,
          session: item,
          agent,
          agentAppearance: this.agentAppearance(agent),
          agentLabel,
          secondaryAgentName: secondarySessionAgentName(rowAgentId, this.defaultAgentId, agentLabel),
          taskGroup,
          expanded,
          first: index === 0,
          last: isLastSessionInGroup && !showExpandedTasks,
        });
        if (showExpandedTasks && taskGroup) {
          taskGroup.items.forEach((task: XopcSidebarTaskChild, taskIndex: number): void => {
            const isLastTask = taskIndex === taskGroup.items.length - 1;
            result.push({
              key: 'task:' + task.taskId,
              label: '',
              groupId: group.id,
              task,
              first: false,
              last: isLastSessionInGroup && isLastTask,
            });
          });
        }
      });
    });
    return result;
  }
  private text(resource: Resource): string { return this.getUIContext().getHostContext()?.resourceManager.getStringSync(resource.id) ?? ''; }
  private open(item: XopcSessionItem): void {
    if (this.sessions.selecting) this.sessions.select(item.key);
    else if (!this.opening) {
      this.opening = true;
      this.getUIContext().getFocusController().clearFocus();
      this.onOpen(item.key);
    }
  }
  private openTask(id: string): void {
    if (!this.opening && !this.sessions.selecting) {
      this.getUIContext().getFocusController().clearFocus();
      this.onTask(id);
    }
  }
  private toggleTasks(id: string): void {
    const group = this.sessions.taskGroups[id];
    const active = group?.items.some((task: XopcSidebarTaskChild): boolean => task.activeConversationId === this.currentId) ?? false;
    const expanded = !this.collapsedTaskParents.includes(id) && (this.expandedTaskParents.includes(id) || active);
    if (expanded) {
      this.expandedTaskParents = this.expandedTaskParents.filter((key: string): boolean => key !== id);
      this.collapsedTaskParents = this.collapsedTaskParents.concat(id);
    } else {
      this.collapsedTaskParents = this.collapsedTaskParents.filter((key: string): boolean => key !== id);
      if (!this.expandedTaskParents.includes(id)) this.expandedTaskParents = this.expandedTaskParents.concat(id);
    }
  }
  private async createConversation(agentId?: string): Promise<void> {
    const id = await this.sessions.newConversation(agentId);
    if (!id) return;
    this.opening = true;
    this.getUIContext().getFocusController().clearFocus();
    this.onNew(id);
  }
  private closeSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
    this.groupQuery = '';
    if (!this.browsingGroups()) this.sessions.setSearch('');
  }

  private back(): boolean {
    if (this.expertPickerOpen) { this.expertPickerOpen = false; return true; }
    if (this.menuOpen) { this.menuOpen = false; return true; }
    if (this.sessions.busy) return true;
    if (this.renameOpen) { this.renameOpen = false; return true; }
    if (this.sessions.selecting) { this.sessions.cancelSelection(); return true; }
    if (this.searchOpen) { this.closeSearch(); return true; }
    if (this.groupId) { this.clearGroup(); return true; }
    return false;
  }
  private renameItem(item: XopcSessionItem): void {
    this.renameId = item.key; this.renameText = item.name || item.displayName || item.title || ''; this.renameOpen = true;
  }
  private menu(item: XopcSessionItem): void {
    if (this.sessions.busy) return;
    this.getUIContext().getFocusController().clearFocus();
    this.menuItem = item; this.pendingMenuAction = ''; this.menuOpen = true;
  }
  private rowUnreadCount(item?: XopcSessionItem): number {
    if (!item) return 0;
    const _v = this.unreadVersion;
    const live = this.unreadByConversation.get(item.key);
    if (live !== undefined) return live.unreadCount;
    return item.unreadCount ?? 0;
  }
  private rowActiveRun(item?: XopcSessionItem): boolean {
    if (!item) return false;
    const _v = this.unreadVersion;
    const live = this.unreadByConversation.get(item.key);
    if (live !== undefined) return live.hasActiveRun;
    return item.hasActiveRun ?? false;
  }
  private menuActions(): string[] {
    const actions: string[] = [];
    if (this.rowUnreadCount(this.menuItem) > 0) actions.push('mark-read');
    actions.push('share', 'rename', 'pin', 'archive', 'select', 'delete');
    return actions;
  }
  private menuLabel(action: string): Resource {
    if (action === 'mark-read') return $r('app.string.sessions_mark_read');
    if (action === 'share') return $r('app.string.chat_share');
    if (action === 'rename') return $r('app.string.sessions_rename');
    if (action === 'pin') return this.menuItem?.status === 'pinned' ? $r('app.string.unpin') : $r('app.string.pin');
    if (action === 'archive') return this.menuItem?.status === 'archived' ? $r('app.string.unarchive') : $r('app.string.archive');
    return action === 'delete' ? $r('app.string.delete') : $r('app.string.sessions_select');
  }
  private chooseMenuAction(action: string): void {
    if (!this.menuOpen || this.sessions.busy) return;
    this.pendingMenuAction = action; this.menuOpen = false;
  }
  private finishMenuDismiss(): void {
    const item = this.menuItem; const action = this.pendingMenuAction;
    this.pendingMenuAction = ''; this.menuItem = undefined;
    if (!item || !action || this.sessions.busy) return;
    // Open follow-up dialogs only after the action sheet has fully dismissed.
    if (action === 'mark-read') {
      const live = this.unreadByConversation.get(item.key);
      const transcriptId = live?.transcriptId || item.transcriptId || '';
      const lastSeq = live?.lastSeq ?? item.lastSeq ?? 0;
      if (transcriptId) this.onMarkRead(item.key, transcriptId, lastSeq);
    } else if (action === 'share') this.shareSession(item);
    else if (action === 'rename') this.renameItem(item);
    else if (action === 'pin') this.sessions.act([item], item.status === 'pinned' ? 'unpin' : 'pin');
    else if (action === 'archive') this.sessions.act([item], 'archive');
    else if (action === 'delete') this.sessions.scheduleDelete(item.key, this.onDelete);
    else if (action === 'select') this.sessions.select(item.key);
  }
  private shareSession(item: XopcSessionItem): void {
    this.shareConversationId = item.key;
    this.shareOpen = true;
  }
  private async confirmDelete(): Promise<void> {
    const targets = this.sessions.selectedItems();
    if (!targets.length) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.delete'),
      message: $r('app.string.sessions_delete_confirm', targets.length),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (confirmed) void this.sessions.act(targets, 'delete', this.onDelete);
  }
  @Builder
  sessionMenuSheet() {
    Column({ space: 12 }) {
      Text(this.menuItem?.displayName || this.menuItem?.name || this.menuItem?.title || $r('app.string.untitled'))
        .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 4 })
      Scroll() {
        Column({ space: 4 }) {
          ForEach(this.menuActions(), (action: string) => {
            Button({ type: ButtonType.Normal }) {
              Text(this.menuLabel(action)).fontSize(16)
                .fontColor(action === 'delete' ? this.colors.danger : this.colors.foreground)
                .width('100%').textAlign(TextAlign.Start)
            }.id('session-menu-' + action).width('100%').constraintSize({ minHeight: 52 })
              .padding({ left: 16, right: 16, top: 14, bottom: 14 }).borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
              .backgroundColor(this.colors.grouped).enabled(!this.sessions.busy)
              .onClick((): void => { this.chooseMenuAction(action); })
          }, (action: string): string => action)
        }.width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.TopStart).scrollBar(BarState.Auto)
      Button($r('app.string.cancel')).id('session-menu-cancel').width('100%').height(48)
        .backgroundColor(this.colors.input).fontColor(this.colors.secondary)
        .onClick((): void => { this.menuOpen = false; })
    }.id('session-actions-sheet').width('100%').height('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 24 }).alignItems(HorizontalAlign.Start)
  }
  @Builder
  renameSheet() {
    XopcSessionRenameForm({ name: this.renameText, busy: this.sessions.busy, error: this.sessions.actionError,
      onChange: (name: string): void => { this.renameText = name; },
      onCancel: (): void => { this.renameOpen = false; },
      onSave: async (): Promise<void> => { if (await this.sessions.rename(this.renameId, this.renameText)) this.renameOpen = false; } })
  }
  @Builder
  captureActions() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.person')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.sessions_choose_expert')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1)
        }.justifyContent(FlexAlign.Center)
      }.id('sessions-choose-expert').height(46).padding({ left: 12, right: 12 })
        .borderRadius(23).backgroundColor(Color.Transparent)
        .enabled(!this.sessions.busy)
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.expertPickerQuery = '';
          this.expertPickerOpen = true;
          if (!this.agentsCatalog.length && !this.agentsLoading) void this.loadAgentsCatalog();
        })
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(18).fontColor([this.colors.accent])
          Text($r('app.string.new_chat')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent).maxLines(1)
        }.justifyContent(FlexAlign.Center)
      }.id('sessions-new').height(46).padding({ left: 14, right: 14 })
        .borderRadius(23).backgroundColor(this.colors.accentSoft)
        .enabled(!this.sessions.busy)
        .accessibilityText($r('app.string.new_chat'))
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          void this.createConversation();
        })
    }.id('sessions-capture-actions').padding(5).margin({ bottom: 12 + this.bottomChromeInset })
      .borderRadius(30).backgroundColor(this.colors.panel)
      .border({ width: 0.75, color: this.colors.border })
      .shadow({ radius: 16, color: this.colors.cardShadow, offsetX: 0, offsetY: 6 })
  }

  private filteredPickerAgents(): XopcChatAgent[] {
    const query = this.expertPickerQuery.trim().toLowerCase();
    return this.agentsCatalog.filter((agent: XopcChatAgent): boolean => {
      if (!query) return true;
      const name = this.agentNameText(agent, agent.id).toLowerCase();
      const desc = this.groupText(agentDisplayDescription(agent)).toLowerCase();
      return name.includes(query) || desc.includes(query) || agent.id.toLowerCase().includes(query);
    });
  }

  @Builder
  expertPickerSheet() {
    Column({ space: 12 }) {
      XopcSheetHeader({ heading: $r('app.string.chat_switch_agent'), onClose: (): void => { this.expertPickerOpen = false; } })
      XopcPageSearchField({
        searchId: 'sessions-expert-picker-search',
        text: this.expertPickerQuery,
        placeholder: $r('app.string.sessions_search_experts'),
        onChange: (value: string): void => { this.expertPickerQuery = value; },
      })
      if (this.agentsLoading && !this.agentsCatalog.length) {
        XopcListSkeleton()
      } else if (this.agentsError && !this.agentsCatalog.length) {
        XopcErrorState({ error: this.agentsError, context: 'collection',
          onAction: (): void => { void this.loadAgentsCatalog(); } })
      } else {
        List({ space: 8 }) {
          ForEach(this.filteredPickerAgents(), (agent: XopcChatAgent) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  XopcPersonalAgentAvatar({
                    extent: 40,
                    activePage: false,
                    agentId: agent.id,
                    appearance: this.agentAppearance(agent),
                    avatarReference: agent.avatar ?? '',
                    fallbackLabel: this.agentNameText(agent, agent.id),
                    resolveUnconfigured: false,
                    compact: true,
                  })
                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(agentDisplayName(agent))
                        .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
                      if (agentExternalRuntimeBadge(agent)) {
                        Text(agentExternalRuntimeBadge(agent))
                          .fontSize(10).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                          .backgroundColor(this.colors.input).borderRadius(999)
                          .padding({ left: 6, right: 6, top: 1, bottom: 1 }).flexShrink(0)
                      }
                    }.width('100%').alignItems(VerticalAlign.Center)
                    if (this.groupText(agentDisplayDescription(agent))) {
                      Text(agentDisplayDescription(agent))
                        .fontSize(12).fontColor(this.colors.secondary)
                        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                }.width('100%').padding(10).alignItems(VerticalAlign.Center)
              }.id('sessions-agent-picker-' + agent.id).width('100%').constraintSize({ minHeight: 60 }).padding(0)
                .backgroundColor(this.colors.grouped).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
                .enabled(!this.sessions.busy)
                .onClick((): void => {
                  this.expertPickerOpen = false;
                  void this.createConversation(agent.id);
                })
            }
          }, (agent: XopcChatAgent): string => agent.id)
        }.width('100%').layoutWeight(1).scrollBar(BarState.Off)
      }
    }.id('sessions-expert-picker-sheet').width('100%').height('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 24 }).alignItems(HorizontalAlign.Start)
  }

  @Builder
  shareSheet() {
    XopcConversationShare({ conversationId: this.shareConversationId,
      onClose: (): void => { this.shareOpen = false; } })
  }
  @Builder
  batchBar() {
    XopcBatchActionBar({ barId: 'sessions-batch-bar', barEnabled: !this.sessions.busy && this.sessions.selected.length > 0 }) {
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.archivebox')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.archive')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('sessions-batch-archive').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.archive'))
        .onClick((): void => { this.sessions.act(this.sessions.selectedItems(), 'archive'); })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.pin')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.pin')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('sessions-batch-pin').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.pin'))
        .onClick((): void => { this.sessions.act(this.sessions.selectedItems(), 'pin'); })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.pencil_line')).fontSize(18).fontColor([this.colors.secondary])
          Text($r('app.string.sessions_rename')).fontSize(11).fontColor(this.colors.tertiary)
        }
      }.id('sessions-batch-rename').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.sessions_rename'))
        .enabled(this.sessions.selected.length === 1).onClick((): void => {
          const item = this.sessions.selectedItems()[0]; if (item) this.renameItem(item);
        })
      Button() {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([this.colors.danger])
          Text($r('app.string.delete')).fontSize(11).fontColor(this.colors.danger)
        }
      }.id('sessions-batch-delete').layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent)
        .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.delete'))
        .onClick((): void => { void this.confirmDelete(); })
    }
  }
  private headerClearance(): number {
    let total = XOPC_PAGE_HEADER_HEIGHT_VP;
    if (this.groupId) total += 48;
    if (this.searchOpen && !this.sessions.selecting) total += 54;
    return total;
  }

  @Builder
  content() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        Stack({ alignContent: Alignment.Bottom }) {
          Swiper(this.pager) {
          ForEach(this.historyOptions, (option: XopcPageTitleOption) => {
            Column() {
              if (option.key !== this.historyMode) {
                Column() { XopcListSkeleton() }.width('100%')
                  .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: this.headerClearance() })
              } else if (this.browsingGroups()) {
                Column() { this.groupList() }.width('100%').height('100%').padding({ top: this.headerClearance() })
              } else {
                if ((this.sessions.error || this.sessions.actionError) && this.sessions.items.length) {
                  Column() {
                    XopcInlineBanner({
                      message: userErrorMessage(this.sessions.actionError || this.sessions.error, 'collection'),
                      actionLabel: $r('app.string.refresh'),
                      busy: this.sessions.busy,
                      onAction: (): void => { void this.sessions.load(); },
                    })
                  }.padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: this.headerClearance(), bottom: 8 })
                }
                Refresh({ refreshing: this.sessions.refreshing }) {
                  List({ scroller: this.scroller }) {
                    if (this.sessions.loading && !this.sessions.items.length) { ListItem() { XopcListSkeleton() } }
                    if (!this.sessions.loading && this.sessions.error && !this.sessions.items.length) {
                      ListItem() { XopcErrorState({ error: this.sessions.error, context: 'collection',
                        onAction: (): void => { this.sessions.load(); } }) }
                    }
                    Repeat<XopcSessionDisplayRow>(this.rows).each((row: RepeatItem<XopcSessionDisplayRow>) => {
                      ListItem() {
                        XopcSessionManagerRow({ entry: row.item, selecting: this.sessions.selecting,
                          selected: this.sessions.selected.includes(row.item.key), current: row.item.key === this.currentId,
                          locked: this.sessions.busy,
                          unreadCount: this.rowUnreadCount(row.item.session),
                          hasActiveRun: this.rowActiveRun(row.item.session),
                          onOpen: (item: XopcSessionItem): void => { this.open(item); }, onMenu: (item: XopcSessionItem): void => { this.menu(item); },
                          onToggle: (id: string): void => { this.toggleTasks(id); },
                          onOpenTask: (id: string): void => { this.openTask(id); } })
                      }
                    }).key((row: XopcSessionDisplayRow): string => row.key).virtualScroll({ totalCount: this.rows.length })
                    if (!this.sessions.loading && !this.rows.length && !this.sessions.error) {
                      ListItem() {
                        XopcEmptyHint({
                          message: this.sessions.search.trim() ? $r('app.string.sessions_no_results') : $r('app.string.no_conversations'),
                          centered: true,
                        })
                      }
                    }
                    if (this.sessions.hasMore) {
                      ListItem() {
                        XopcPaginationFooter({ loadingPage: this.sessions.loading || this.sessions.loadingMore || this.sessions.busy,
                          failedPage: !!this.sessions.error,
                          onLoad: (): void => { void this.sessions.load(true); } })
                      }
                    }
                  }.id('sessions-list').width('100%').height('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X }).cachedCount(5)
                    .contentStartOffset((this.sessions.error || this.sessions.actionError) && this.sessions.items.length ? 0 : this.headerClearance())
                    .contentEndOffset((!this.sessions.selecting && !this.sessions.undoId ? 72 : 24) + this.bottomChromeInset)
                }.layoutWeight(1).pullToRefresh(!this.sessions.busy).onRefreshing((): void => { this.sessions.load(false, true); })
              }
            }.width('100%').height('100%')
              .accessibilityLevel(option.key === this.historyMode ? 'auto' : 'no-hide-descendants')
          }, (option: XopcPageTitleOption): string => option.key)
        }.id('sessions-pager').index(this.modeIndex()).loop(false).indicator(false).cachedCount(1)
          .duration(xopcPagerDuration(this.layout.reduceMotion))
          .disableSwipe(true)
          .onChange((index: number): void => { this.commitMode(index); })
          .width('100%').height('100%')
          if (!this.sessions.selecting && !this.sessions.undoId) {
            this.captureActions()
          }
        }.layoutWeight(1).width('100%')
        if (this.sessions.undoId) {
          Column() {
            XopcUndoBar({
              message: $r('app.string.sessions_deleted'),
              actionLabel: $r('app.string.sessions_undo'),
              actionId: 'sessions-undo',
              onUndo: (): void => { this.sessions.undoDelete(); },
            })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 + (this.sessions.selecting ? 0 : this.bottomChromeInset) })
        }
        if (this.sessions.selecting) {
          Column() { this.batchBar() }.width('100%').padding({ bottom: this.bottomChromeInset })
        }
        Column().id('session-menu-sheet-host').width('100%').height(0)
          .bindSheet($$this.menuOpen, this.sessionMenuSheet, xopcSheetOptions('medium', {
            height: '65%',
            onDisappear: (): void => { this.finishMenuDismiss(); },
          }))
        Column().id('session-expert-picker-sheet-host').width('100%').height(0)
          .bindSheet($$this.expertPickerOpen, this.expertPickerSheet, xopcSheetOptions('medium', {
            height: '65%',
          }))
        Column().id('session-rename-sheet-host').width('100%').height(0)
          .bindSheet($$this.renameOpen, this.renameSheet, xopcSheetOptions('compact'))
      }.width('100%').height('100%')
      Column() {
        XopcPageHeader({
          heading: this.historyMode === 'projects' ? $r('app.string.projects')
            : this.historyMode === 'experts' ? $r('app.string.capability_experts') : $r('app.string.sessions_recent'),
          selectionTitle: this.sessions.selecting ? $r('app.string.sessions_selected', this.sessions.selected.length) : '',
          titleOptions: this.historyOptions,
          selectedTitle: this.historyMode,
          titleMenuId: 'sessions-mode-menu',
          onSelectTitle: (mode: string): void => { this.selectMode(mode); },
          backVisible: !this.rootTab || this.sessions.selecting || !!this.groupId,
          backId: 'sessions-back',
          onBack: (): void => { if (!this.back()) this.onExit(); },
          drawerVisible: this.rootTab && !this.sessions.selecting && !this.groupId,
          drawerId: 'sessions-header-sidebar',
          onOpenDrawer: (): void => { this.onOpenSidebar(); },
          searchId: 'sessions-open-search',
          searchOpen: this.searchOpen,
          searchLabel: this.searchLabel(),
          onSearch: (): void => {
            if (this.searchOpen) this.closeSearch(); else this.searchOpen = true;
          },
        })
        if (this.groupId || (!this.sessions.selecting && !this.searchOpen && this.totalUnreadCount > 0)) {
          Row({ space: 8 }) {
            if (this.groupId) {
              Button(this.groupText(this.groupName) + ' ×').onClick((): void => { this.clearGroup(); })
                .height(36).padding({ left: 14, right: 14 }).borderRadius(18)
                .backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
                .hitTestBehavior(HitTestMode.Default)
            }
            Blank()
            if (!this.sessions.selecting && !this.searchOpen && this.totalUnreadCount > 0) {
              Button($r('app.string.sessions_mark_all_read'))
                .id('sessions-mark-all-read')
                .fontSize(13).fontWeight(FontWeight.Medium)
                .height(36).padding({ left: 14, right: 14 }).borderRadius(18)
                .backgroundColor(this.colors.panel).fontColor(this.colors.accent)
                .clickEffect(xopcClickEffect())
                .hitTestBehavior(HitTestMode.Default)
                .onClick((): void => { this.onMarkAllRead(); })
            }
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 })
            .hitTestBehavior(HitTestMode.None)
        }
        if (this.searchOpen && !this.sessions.selecting) {
          Column() {
            XopcPageSearchField({ searchId: 'sessions-search', text: this.browsingGroups() ? this.groupQuery : this.sessions.search,
              placeholder: this.searchLabel(),
              onChange: (text: string): void => {
                if (this.browsingGroups()) this.groupQuery = text;
                else { this.scroller.scrollTo({ xOffset: 0, yOffset: 0 }); this.sessions.setSearch(text); }
              },
              onSubmit: (): void => { if (!this.browsingGroups()) void this.sessions.load(); } })
          }.padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 })
            .hitTestBehavior(HitTestMode.Default)
        }
      }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
    }.width('100%').height('100%')
      .bindSheet($$this.shareOpen, this.shareSheet, xopcSheetOptions('immersive', { backgroundColor: this.colors.panel }))
  }
  build() {
    if (this.rootTab) {
      Column() { this.content() }
        .id('conversations-tab-root')
        .width('100%').height('100%').backgroundColor(this.colors.surface)
    } else {
      NavDestination() { this.content() }
        .hideTitleBar(true).backgroundColor(this.colors.surface)
        .onShown((): void => { this.activate(); })
        .onBackPressed((): boolean => { if (!this.back()) this.onExit(); return true; })
    }
  }
}
