import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, xopcBackIcon } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import {
  XOPC_MOTION_STANDARD_MS,
  xopcClickEffect,
  xopcStandardCurve,
  xopcWithMotion,
} from '../common/motionTokens';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { SEGMENTED_PAGE_TAP_SLOP_VP, XopcSegmentOption } from './SegmentedTabs';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  XopcSection, XopcWorkspaceItem, XopcAutomationRun, XopcMobileTaskDetail,
  XopcMobileTaskReceipt, XopcMobileTaskEvidence, XopcMobileTaskDeliverable,
  XopcMobileTaskContext, XopcMobileTaskSession, XopcMobileTaskAttention
} from '../model/workspace';
import { taskDescriptionForDisplay } from '../common/chatDisplay';
import {
  effectiveTaskStatus,
  isTerminalTaskStatus,
  matchesTaskFilterGroup,
  taskActiveRootRun,
  taskPausedWaitId,
  taskQuickListAction,
} from '../common/taskManagement';
import { XopcTaskExternalAction, XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcWorkspaceViewModel } from '../viewmodel/workspaceViewModel';
import { XopcMarkdownView } from './MarkdownView';
import {
  XOPC_BOTTOM_SEARCH_CLEARANCE_VP,
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcActiveSearchChip,
  XopcBottomActionSearchBar,
  XopcBrandLoading,
  XopcEmptyHint,
  XopcErrorState,
  XopcHubRow,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcPageBottomSearchBar,
  XopcPageHeader,
  XopcPageTitleOption,
  XopcPaginationFooter,
} from './MobileComponents';
import { automationCronLabel } from '../common/workspaceProtocol';
import { XopcMobileRoute } from '../model/home';
import { userErrorMessage } from '../common/userError';
import { XopcChatRepository } from '../repository/chatRepository';
import { XopcChatAgent, XopcChatAgents } from '../model/chat';
import { XopcAutomationExamplesSheet } from './AutomationIdeas';

interface TaskDeliverableDisplayItem {
  id: string;
  title: string;
  uri: string;
}

@ComponentV2
struct XopcAutomationActionMenu {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param menuId: string = '';
  @Param inList: boolean = false;
  @Param busy: boolean = false;
  @Param editable: boolean = false;
  @Param toggleable: boolean = false;
  @Param enabledAutomation: boolean = false;
  @Param deletable: boolean = false;
  @Event onEdit: () => void = (): void => {};
  @Event onToggle: () => void = (): void => {};
  @Event onDelete: () => void = (): void => {};

  @Builder
  menu() {
    Menu() {
      if (this.editable) {
        MenuItem({ content: $r('app.string.edit_automation') }).id('automation-menu-edit')
          .contentFontColor(this.colors.foreground).onClick(this.onEdit)
      }
      if (this.inList && this.toggleable) {
        MenuItem({ content: this.enabledAutomation ? $r('app.string.pause') : $r('app.string.resume') })
          .id('automation-menu-toggle').contentFontColor(this.colors.foreground).onClick(this.onToggle)
      }
      if (this.deletable) {
        MenuItem({ content: $r('app.string.delete') }).id('automation-menu-delete')
          .contentFontColor(this.colors.danger).onClick(this.onDelete)
      }
    }.width(196).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
  }

  build() {
    Button({ type: ButtonType.Circle }) {
      Row({ space: 3 }) {
        Circle().width(3).height(3).fill(this.colors.foreground)
        Circle().width(3).height(3).fill(this.colors.foreground)
        Circle().width(3).height(3).fill(this.colors.foreground)
      }
    }.id(this.menuId).width(44).height(44).padding(0).backgroundColor(this.inList ? Color.Transparent : this.colors.panel)
      .accessibilityText($r('app.string.more')).enabled(!this.busy)
      .bindMenu(this.menu, { placement: Placement.BottomRight })
  }
}

@ComponentV2
export struct XopcWorkspaceView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param section: XopcSection = 'tasks';
  @Param heading: ResourceStr = '';
  @Param initialId: string = '';
  @Param initialTaskAction: string = '';
  @Param createOnAppear: boolean = false;
  @Param projectId: string = '';
  @Param rootTab: boolean = false;
  @Param activePage: boolean = true;
  @Param dockSearchQuery: string = '';
  @Param scrollTopRevision: number = 0;
  @Param bottomChromeInset: number = 0;
  @Event onExit: () => void = (): void => {};
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onSearchOpenChange: (open: boolean) => void = (_open: boolean): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onCreated: (page: string, id: string) => void = (_page: string, _id: string): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local model: XopcWorkspaceViewModel = new XopcWorkspaceViewModel();
  @Local search: string = '';
  @Local searchOpen: boolean = false;
  @Local filter: string = 'all';
  private listScroller: Scroller = new Scroller();
  @Local agentId: string = '';
  @Local agents: XopcChatAgent[] = [];
  @Local defaultAgent: string = '';
  @Local agentsLoading: boolean = false;
  @Local agentsError: string = '';
  @Local sheetOpen: boolean = false;
  @Local sheetKind: string = 'agent';
  @Local projects: XopcWorkspaceItem[] = [];
  @Local projectsLoading: boolean = false;
  @Local projectsError: string = '';
  @Local projectQuery: string = '';
  private workspaceRepository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  @Local agentQuery: string = '';
  private chatRepository: XopcChatRepository = new XopcChatRepository();
  private searchTimer: number = -1;
  @Local expandedInstructionId: string = '';
  @Local automationAdvancedSchedule: boolean = false;
  @Local expandedTaskGoalId: string = '';
  @Local expandedTaskDetailsId: string = '';
  @Local expandedTaskEvidenceId: string = '';

  aboutToAppear(): void {
    if (this.section === 'automations') {
      this.filter = appSettings.pageSelection('automation-filter', ['all', 'primary', 'secondary', 'attention'], 'all');
      this.onBackHandler((): boolean => this.handleAutomationsRootBack());
    }
    if (this.initialTaskAction) void this.openTaskAction();
    else this.model.start(this.section, this.initialId, this.createOnAppear, this.projectId);
    if (this.section === 'tasks') this.loadAgents();
    if (this.section === 'tasks' || this.section === 'automations') this.loadProjects();
  }

  private handleAutomationsRootBack(): boolean {
    if (this.sheetOpen) {
      this.sheetOpen = false;
      return true;
    }
    if (this.searchOpen) {
      this.closeSearch();
      return true;
    }
    if (this.search.trim().length > 0) {
      this.search = '';
      return true;
    }
    return false;
  }

  private clearSearchTimer(): void {
    if (this.searchTimer !== -1) {
      clearTimeout(this.searchTimer);
      this.searchTimer = -1;
    }
  }

  private scheduleTaskSearch(text: string): void {
    this.clearSearchTimer();
    const trimmed = text.trim();
    if (trimmed === this.model.loadedSearch) return;
    this.searchTimer = setTimeout((): void => {
      this.searchTimer = -1;
      void this.model.list(this.search);
    }, 250);
  }

  private resetSearchOnClose(): void {
    this.clearSearchTimer();
    const hadSearch = this.search.trim().length > 0 || this.model.loadedSearch.length > 0;
    this.search = '';
    if (this.section === 'tasks' && hadSearch) {
      void this.model.list('');
    }
  }

  private async openTaskAction(): Promise<void> {
    await this.model.open(this.initialId);
    if (this.initialTaskAction === 'edit' && this.model.selected) this.model.editing = true;
  }
  @Monitor('initialId')
  onTargetChange(): void {
    this.agentId = this.defaultAgentId();
    if (this.initialId) this.model.open(this.initialId);
  }
  @Monitor('activePage')
  onActivePageChange(): void {
    if (!this.activePage && this.searchOpen && this.section === 'automations') {
      this.searchOpen = false;
      this.onSearchOpenChange(false);
    }
    if (this.rootTab && this.activePage && this.section === 'automations' && !this.model.selected && !this.model.openingId) {
      void this.model.list('');
    }
  }
  @Monitor('scrollTopRevision')
  onScrollTopRevision(): void {
    if (this.scrollTopRevision > 0) {
      this.listScroller.scrollEdge(Edge.Top);
    }
  }
  aboutToDisappear(): void {
    this.clearSearchTimer();
    if (this.searchOpen && this.section === 'automations') this.onSearchOpenChange(false);
    if (this.section === 'automations') this.onBackHandler();
    this.model.dispose();
  }

  private defaultAgentId(): string { return this.defaultAgent || this.agents[0]?.id || ''; }

  private async loadAgents(): Promise<void> {
    this.agentsLoading = true; this.agentsError = '';
    try {
      const result: XopcChatAgents = await this.chatRepository.agents();
      this.agents = result.agents;
      this.defaultAgent = result.agents.some((item: XopcChatAgent): boolean => item.id === result.defaultId)
        ? result.defaultId : result.agents[0]?.id || '';
      this.agentId = result.agents.some((item: XopcChatAgent): boolean => item.id === this.agentId)
        ? this.agentId : this.defaultAgentId();
    } catch (error) { this.agentsError = (error as Error).message; }
    finally { this.agentsLoading = false; }
  }

  private selectedAgentName(): string {
    const agent = this.agents.find((item: XopcChatAgent): boolean => item.id === this.agentId);
    return agent?.name || agent?.id || '';
  }

  private matchingAgents(): XopcChatAgent[] {
    const query = this.agentQuery.trim().toLowerCase();
    return this.agents.filter((item: XopcChatAgent): boolean =>
      !query || (item.name + ' ' + item.id + ' ' + (item.description ?? '')).toLowerCase().includes(query));
  }

  @Builder
  agentPicker() {
    Column({ space: 12 }) {
      Text($r('app.string.chat_agent')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        .width('100%').padding({ top: 12 })
      TextInput({ text: this.agentQuery, placeholder: $r('app.string.search') }).height(48)
        .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14)).padding({ left: 14, right: 14 })
        .onChange((text: string): void => { this.agentQuery = text; })
      List({ space: 8 }) {
        ForEach(this.matchingAgents(), (agent: XopcChatAgent) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 10 }) {
                Column({ space: 4 }) {
                  Text(agent.name || agent.id).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(agent.description || agent.id).fontSize(12).fontColor(this.colors.secondary)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                if (agent.id === this.agentId) {
                  SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(20).fontColor([this.colors.accent])
                }
              }.width('100%').padding(14)
            }.width('100%').padding(0).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14)).backgroundColor(this.colors.input)
              .onClick((): void => { this.agentId = agent.id; this.sheetOpen = false; this.agentQuery = ''; })
          }
        }, (agent: XopcChatAgent): string => agent.id)
        if (!this.matchingAgents().length) {
          ListItem() {
            Text($r('app.string.workspace_no_matches')).fontSize(14).fontColor(this.colors.secondary)
              .width('100%').padding(20).textAlign(TextAlign.Center)
          }
        }
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%').padding({ left: 20, right: 20, bottom: 20 })
      .backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
  }

  private setAutomationSearchOpen(open: boolean): void {
    if (this.searchOpen === open) return;
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.searchOpen = open;
      this.onSearchOpenChange(open);
    }, undefined, this.layout.reduceMotion);
  }

  private automationBottomActionBarInset(): number {
    if (this.searchOpen) {
      return this.layout.keyboardVisible ? 0 : this.getUIContext().px2vp(this.layout.systemBottomInsetPx);
    }
    return this.rootTab ? this.bottomChromeInset : this.getUIContext().px2vp(this.layout.systemBottomInsetPx);
  }

  private collapseSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    if (!this.search.trim()) this.search = '';
    if (this.section === 'automations') this.setAutomationSearchOpen(false);
    else this.searchOpen = false;
  }

  private closeSearch(): void {
    if (this.section === 'automations') this.setAutomationSearchOpen(false);
    else this.searchOpen = false;
    this.getUIContext().getFocusController().clearFocus();
    this.resetSearchOnClose();
  }

  private async goBack(): Promise<void> {
    if (!this.model.selected && !this.model.openingId && (this.searchOpen || this.search.trim().length > 0)) {
      this.closeSearch();
      return;
    }
    if (this.model.openingId) {
      this.model.cancelOpening();
      if (this.initialId) this.onExit();
      return;
    }
    if (this.model.editing) {
      const selected = this.model.selected;
      if (selected && (this.model.title !== selected.title || this.model.body !== selected.body || this.model.cron !== (selected.cron ?? '') || this.model.automationTimeZone !== (selected.automationTimeZone ?? '') || this.model.projectId !== (selected.projectId ?? '') || this.model.priority !== (selected.priority || 'normal') || this.model.dueAt !== selected.dueAt)) {
        const confirmed = await xopcConfirmDialog(this.getUIContext(), {
          title: $r('app.string.back'),
          message: $r('app.string.discard_changes'),
          destructive: true,
        });
        if (!confirmed) return;
      }
    }
    if (this.initialTaskAction) { this.onExit(); return; }
    if (this.model.editing && this.model.selected?.id) { this.model.cancelEdit(); return; }
    if (this.createOnAppear) this.onExit();
    else if (this.model.selected && !this.initialId) this.model.back(); else this.onExit();
  }

  private label(action: string): ResourceStr {
    if (action === 'cancel' || action === 'cancel_task') return $r('app.string.task_cancel');
    if (action === 'pause_task') return $r('app.string.task_pause');
    if (action === 'resume_task') return $r('app.string.task_resume');
    if (action === 'stop_run') return $r('app.string.task_stop_run');
    if (action === 'complete') return $r('app.string.complete');
    if (action === 'reopen') return $r('app.string.reopen');
    if (action === 'start') return $r('app.string.start_task');
    if (action === 'run') return $r('app.string.run_now');
    if (action === 'pause') return $r('app.string.pause');
    if (action === 'resume' || action === 'activate') return this.section === 'tasks' ? $r('app.string.task_resume') : $r('app.string.resume');
    if (action === 'delete') return $r('app.string.delete');
    if (action === 'pin') return $r('app.string.pin');
    if (action === 'unpin') return $r('app.string.unpin');
    if (action === 'archive') return $r('app.string.archive');
    return action;
  }

  private supportedActions(item: XopcWorkspaceItem): string[] {
    return item.actions.filter((action: string): boolean => ['start', 'resume', 'complete', 'reopen', 'cancel',
      'run', 'pause', 'activate', 'delete', 'pin', 'unpin', 'archive'].includes(action));
  }

  private createLabel(): Resource {
    if (this.section === 'automations') return $r('app.string.new_automation');
    if (this.section === 'tasks') return $r('app.string.new_task');
    if (this.section === 'projects') return $r('app.string.new_project');
    return $r('app.string.new_task');
  }

  private openCreate(prompt: string = ''): void {
    if (!this.model.busy) this.onNavigate({ page: this.section === 'projects' ? 'project-create'
      : this.section === 'automations' ? 'automation-setup' : 'task-create', itemId: '', projectId: this.projectId, prompt });
  }

  private statusLabel(status: string): ResourceStr {
    if (status === 'queued') return $r('app.string.status_queued');
    if (status === 'running') return $r('app.string.status_running');
    if (status === 'waiting_user') return $r('app.string.task_status_waiting_user');
    if (status === 'completed') return $r('app.string.task_status_completed');
    if (status === 'failed') return $r('app.string.status_failed');
    if (status === 'cancelled') return $r('app.string.status_cancelled');
    if (status === 'enabled') return $r('app.string.enabled');
    if (status === 'paused') return $r('app.string.paused');
    if (status === 'succeeded') return $r('app.string.status_succeeded');
    if (status === 'timeout') return $r('app.string.status_timeout');
    if (status === 'active') return $r('app.string.project_status_active');
    if (status === 'archived') return $r('app.string.project_status_archived');
    return status;
  }

  private firstFilterLabel(): ResourceStr {
    if (this.section === 'projects') return $r('app.string.filter_active');
    if (this.section === 'automations') return $r('app.string.filter_enabled');
    return $r('app.string.filter_in_progress');
  }

  private secondFilterLabel(): ResourceStr {
    if (this.section === 'projects') return $r('app.string.filter_archived');
    if (this.section === 'automations') return $r('app.string.filter_paused');
    return $r('app.string.filter_completed');
  }

  private activeSearchText(): string {
    return (this.rootTab && this.section !== 'automations') ? this.dockSearchQuery : this.search;
  }

  private matchesFilter(item: XopcWorkspaceItem, filter: string = this.filter, applySearch: boolean = true): boolean {
    if (applySearch && this.section !== 'tasks' && !item.title.toLowerCase().includes(this.activeSearchText().trim().toLowerCase())) return false;
    if (filter === 'all') return true;
    if (this.section === 'tasks') {
      return matchesTaskFilterGroup(item, filter);
    }
    if (this.section === 'projects') return filter === 'primary' ? item.status !== 'archived' : item.status === 'archived';
    if (filter === 'attention') {
      const status = item.automation?.state?.lastRunStatus;
      return status === 'failed' || status === 'timeout' || status === 'timed_out';
    }
    return filter === 'primary' ? item.enabled === true : item.enabled !== true;
  }

  private automationFilterSubtitle(key: string): ResourceStr | undefined {
    if (key === 'all') return undefined;
    const count = this.model.items.filter((item: XopcWorkspaceItem): boolean => this.matchesFilter(item, key, false)).length;
    if (count === 0) return $r('app.string.automation_filter_empty');
    return count === 1
      ? $r('app.string.automation_filter_count_one', count)
      : $r('app.string.automation_filter_count', count);
  }

  @Builder
  automationFilterMenu() {
    Column({ space: 2 }) {
      ForEach(this.filterOptions(), (option: XopcSegmentOption): void => {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            Row() {
              if (this.filter === option.key) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(17)
                  .fontColor([this.colors.foreground])
                  .accessibilityLevel('no')
              }
            }.width(20).height(22).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
            Column({ space: 2 }) {
              Text(option.label)
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
              if (this.automationFilterSubtitle(option.key) !== undefined) {
                Text(this.automationFilterSubtitle(option.key)!)
                  .fontSize(13)
                  .fontColor(this.colors.secondary)
                  .maxLines(1)
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 }).alignItems(VerticalAlign.Top)
        }
          .id(option.testId ?? ('automation-filter-' + option.key))
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .accessibilitySelected(this.filter === option.key)
          .onClick((): void => { this.selectFilter(option.key); })
      }, (option: XopcSegmentOption): string => option.key)
    }
      .id('automation-filter-menu')
      .width(220)
      .padding({ top: 8, bottom: 8 })
      .borderRadius(this.colors.corner(22))
      .backgroundColor(this.colors.panel)
  }

  private filteredItems(filter: string = this.filter): XopcWorkspaceItem[] {
    return this.model.items.filter((item: XopcWorkspaceItem): boolean => this.matchesFilter(item, filter));
  }

  private filterCount(filter: string): number {
    return this.model.items.filter((item: XopcWorkspaceItem): boolean => this.matchesFilter(item, filter)).length;
  }

  private filterOptions(): XopcSegmentOption[] {
    if (this.section === 'tasks') {
      return [
        { key: 'attention', testId: 'tasks-filter-attention', label: $r('app.string.filter_attention'), count: this.model.hasMore ? undefined : this.filterCount('attention') },
        { key: 'in_progress', testId: 'tasks-filter-in_progress', label: $r('app.string.filter_in_progress'), count: this.model.hasMore ? undefined : this.filterCount('in_progress') },
        { key: 'completed', testId: 'tasks-filter-completed', label: $r('app.string.filter_completed'), count: this.model.hasMore ? undefined : this.filterCount('completed') },
        { key: 'all', testId: 'tasks-filter-all', label: $r('app.string.filter_all'), count: this.model.hasMore ? undefined : this.filterCount('all') },
      ];
    }
    const options: XopcSegmentOption[] = [
      { key: 'all', testId: this.section + '-filter-all', label: $r('app.string.filter_all'), count: this.section !== 'automations' && !this.model.hasMore ? this.filterCount('all') : undefined },
      { key: 'primary', testId: this.section + '-filter-primary', label: this.firstFilterLabel(), count: this.section !== 'automations' && !this.model.hasMore ? this.filterCount('primary') : undefined },
    ];
    options.push({ key: 'secondary', testId: this.section + '-filter-secondary', label: this.secondFilterLabel(), count: this.section !== 'automations' && !this.model.hasMore ? this.filterCount('secondary') : undefined });
    if (this.section === 'automations') {
      options.push({ key: 'attention', testId: 'automations-filter-attention', label: $r('app.string.progress_action_required') });
    }
    return options;
  }

  private formatTime(timestamp?: number): string {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const pad = (part: number): string => part.toString().padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  private searchLabel(): Resource {
    if (this.section === 'projects') return $r('app.string.search_projects');
    if (this.section === 'automations') return $r('app.string.search_automations');
    return $r('app.string.search_tasks');
  }

  private selectFilter(key: string): void {
    this.filter = key;
    if (this.section === 'automations') appSettings.rememberPageSelection('automation-filter', key);
  }

  private clearListFilters(): void {
    this.selectFilter('all');
    if (this.searchOpen || this.search.trim().length > 0) this.closeSearch();
    else this.resetSearchOnClose();
  }

  private headerFilterOptions(): XopcPageTitleOption[] {
    return this.filterOptions().map((option: XopcSegmentOption): XopcPageTitleOption => ({
      key: option.key,
      label: option.label,
      id: option.testId ?? (this.section + '-filter-' + option.key),
    }));
  }

  private itemSummary(item: XopcWorkspaceItem): string {
    if (this.section === 'projects') return item.body || item.brief || item.outcome || '';
    return this.section === 'tasks' ? taskDescriptionForDisplay(item.body) : item.body;
  }

  private latestTaskReceipt(info: XopcMobileTaskDetail): XopcMobileTaskReceipt | undefined {
    return info.receipts.reduce((latest: XopcMobileTaskReceipt | undefined, receipt: XopcMobileTaskReceipt): XopcMobileTaskReceipt =>
      !latest || receipt.finalizedAt > latest.finalizedAt ? receipt : latest, undefined);
  }

  private primaryTaskAction(item: XopcWorkspaceItem): string {
    const primaryType = item.taskDetail?.presentation?.primaryAction?.type;
    if (primaryType === 'resume' && item.actions.includes('resume')) return 'resume';
    if (primaryType === 'start' && item.actions.includes('start')) return 'start';
    for (const action of ['resume', 'start', 'complete', 'reopen']) {
      if (item.actions.includes(action)) return action;
    }
    return '';
  }

  private async action(action: string, listItem?: XopcWorkspaceItem): Promise<void> {
    if (this.model.busy || !action) return;
    if (['delete', 'archive', 'cancel', 'cancel_task', 'stop_run', 'run', 'start'].includes(action)) {
      const destructive = ['delete', 'cancel', 'cancel_task', 'stop_run'].includes(action);
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: this.label(action),
        message: (action === 'cancel' || action === 'cancel_task') ? $r('app.string.task_cancel_help')
          : action === 'stop_run' ? $r('app.string.task_stop_run_help')
            : $r('app.string.confirm_action_help'),
        confirmLabel: this.label(action),
        destructive,
      });
      if (!confirmed) return;
    }
    if (listItem) {
      await this.model.automationListAction(listItem, action);
    } else if (action === 'run' && this.section === 'automations') {
      const runId = await this.model.startAutomation();
      if (runId) this.onNavigate({ page: 'automation-run', itemId: runId });
    } else {
      await this.model.action(action, this.agentId);
    }
  }

  private openSheet(kind: string): void {
    this.sheetKind = kind; this.sheetOpen = true;
  }

  private taskStatusLabel(item: XopcWorkspaceItem): ResourceStr {
    const presentationStatus = item.taskDetail?.presentation?.status;
    if (presentationStatus) return this.statusLabel(presentationStatus);
    return this.statusLabel(item.status);
  }

  private priorityLabel(priority: string): ResourceStr {
    if (priority === 'low') return $r('app.string.task_priority_low');
    if (priority === 'high') return $r('app.string.task_priority_high');
    if (priority === 'critical') return $r('app.string.task_priority_critical');
    return $r('app.string.task_priority_normal');
  }

  private projectName(id?: string): ResourceStr {
    if (!id) return $r('app.string.task_no_project');
    return this.projects.find((project: XopcWorkspaceItem): boolean => project.id === id)?.title || $r('app.string.workspace_project');
  }

  private async loadProjects(): Promise<void> {
    if (this.projectsLoading) return;
    this.projectsLoading = true; this.projectsError = '';
    try { this.projects = (await this.workspaceRepository.list('projects', '')).items; }
    catch (error) { this.projectsError = (error as Error).message; }
    finally { this.projectsLoading = false; }
  }

  private matchingProjects(): XopcWorkspaceItem[] {
    const query = this.projectQuery.trim().toLowerCase();
    return this.projects.filter((project: XopcWorkspaceItem): boolean => !query || project.title.toLowerCase().includes(query));
  }

  private pickDueDate(): void {
    this.getUIContext().showDatePickerDialog({ selected: new Date(this.model.dueAt ?? Date.now()),
      onDateAccept: (date: Date): void => {
        date.setHours(23, 59, 59, 999); this.model.dueAt = date.getTime();
      } });
  }


  private async applySheetAction(action: string): Promise<void> {
    await this.action(action);
    if (!this.model.error) this.sheetOpen = false;
  }

  private primaryTaskActionSymbol(action: string): Resource {
    if (action === 'reopen') return $r('sys.symbol.arrow_clockwise');
    if (action === 'start' || action === 'resume' || action === 'resume_task') return $r('sys.symbol.play_fill');
    if (action === 'complete') return $r('sys.symbol.checkmark_circle_fill');
    return $r('sys.symbol.message');
  }

  private taskEvidenceSymbol(kind: string): Resource {
    if (kind === 'artifact') return $r('sys.symbol.doc_text');
    if (kind === 'test') return $r('sys.symbol.checkmark_shield_fill');
    if (kind === 'source') return $r('sys.symbol.link');
    return $r('sys.symbol.lightbulb');
  }

  private taskDeliverables(info: XopcMobileTaskDetail): TaskDeliverableDisplayItem[] {
    const items: TaskDeliverableDisplayItem[] = [];
    const seen: Set<string> = new Set<string>();
    const rawDeliverables: XopcMobileTaskDeliverable[] = info.deliverables ?? [];
    for (let i = 0; i < rawDeliverables.length; i++) {
      const entry = rawDeliverables[i];
      const title = (entry.artifact?.title || entry.reference?.title || entry.artifact?.workspaceRelativePath || entry.id).trim();
      const uri = (entry.artifact?.shareUrl || entry.artifact?.uri || entry.artifact?.workspaceRelativePath || '').trim();
      const key = uri || title;
      if (title && !seen.has(key)) {
        seen.add(key);
        const item: TaskDeliverableDisplayItem = { id: 'del:' + entry.id, title, uri };
        items.push(item);
      }
    }
    for (let i = 0; i < info.context.length; i++) {
      const edge = info.context[i];
      if (edge.role !== 'deliverable' && edge.role !== 'evidence') continue;
      const title = (edge.title || edge.targetId).trim();
      const uri = (edge.targetKind === 'file' || edge.targetKind === 'url') ? edge.targetId.trim() : '';
      const key = uri || title;
      if (title && !seen.has(key)) {
        seen.add(key);
        const item: TaskDeliverableDisplayItem = { id: 'ctx:' + edge.id, title, uri };
        items.push(item);
      }
    }
    return items;
  }

  private taskEvidenceItems(info: XopcMobileTaskDetail): XopcMobileTaskEvidence[] {
    const list: XopcMobileTaskEvidence[] = this.latestTaskReceipt(info)?.evidence ?? [];
    return list.filter((entry: XopcMobileTaskEvidence): boolean =>
      !!(entry.title && entry.title.trim()) || !!(entry.summary && entry.summary.trim()));
  }

  private visibleTaskEvidence(itemId: string, info: XopcMobileTaskDetail): XopcMobileTaskEvidence[] {
    const all = this.taskEvidenceItems(info);
    if (this.expandedTaskEvidenceId === itemId || all.length <= 3) return all;
    return all.slice(0, 3);
  }

  private markdownBulletList(lines: string[]): string {
    return lines.map((line: string): string => '- ' + line).join('\n');
  }

  private primaryTaskActionLabel(item: XopcWorkspaceItem, primary: string): ResourceStr {
    if (!primary) return $r('app.string.task_conversation_short');
    if (primary === 'resume' && effectiveTaskStatus(item) === 'failed') {
      return $r('app.string.task_resume_checkpoint');
    }
    return this.label(primary);
  }

  private secondaryTaskMenuActions(item: XopcWorkspaceItem): string[] {
    const primary = this.primaryTaskAction(item);
    const directCancelShown = !isTerminalTaskStatus(item.status) && item.actions.includes('cancel');
    const extras: string[] = [];
    if (item.actions.includes('complete') && primary !== 'complete') extras.push('complete');
    if (item.actions.includes('reopen') && primary !== 'reopen') extras.push('reopen');
    if (taskPausedWaitId(item) && item.actions.includes('resolve_wait') && primary !== 'resume') extras.push('resume_task');
    else if (!isTerminalTaskStatus(item.status) && item.actions.includes('add_wait')) extras.push('pause_task');
    if (taskActiveRootRun(item)?.version) extras.push('stop_run');
    if (item.actions.includes('cancel') && !directCancelShown) extras.push('cancel');
    return extras;
  }

  @Builder
  taskDetailSecondaryMenu(item: XopcWorkspaceItem) {
    Menu() {
      ForEach(this.secondaryTaskMenuActions(item), (actionName: string) => {
        MenuItem({ content: this.label(actionName) })
          .id('task-detail-menu-' + actionName)
          .contentFontColor((actionName === 'cancel' || actionName === 'stop_run') ? this.colors.danger : this.colors.foreground)
          .enabled(!this.model.busy)
          .onClick((): void => { void this.action(actionName); })
      }, (actionName: string): string => actionName)
    }
  }

  @Builder
  taskActionBar(item: XopcWorkspaceItem) {
    Column() {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            SymbolGlyph(this.primaryTaskAction(item) ? this.primaryTaskActionSymbol(this.primaryTaskAction(item)) : $r('sys.symbol.message'))
              .fontSize(17)
              .fontColor([this.colors.onAccent])
            Text(this.primaryTaskActionLabel(item, this.primaryTaskAction(item)))
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }.justifyContent(FlexAlign.Center).padding({ left: 18, right: 18 })
        }
          .id('task-primary-action')
          .layoutWeight(1)
          .height(48)
          .padding(0)
          .borderRadius(24)
          .backgroundColor(this.colors.accent)
          .enabled(!this.model.busy)
          .opacity(this.model.busy ? 0.65 : 1)
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            const primary = this.primaryTaskAction(item);
            if (!primary) {
              this.onNavigate({ page: 'task-chat', itemId: item.id, title: item.title, projectId: item.projectId });
            } else if (primary === 'start' && !this.agents.some((agent: XopcChatAgent): boolean => agent.id === this.agentId)) {
              this.agentQuery = '';
              this.openSheet('agent');
            } else {
              void this.action(primary);
            }
          })

        if (this.primaryTaskAction(item)) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.message')).fontSize(19).fontColor([this.colors.accent])
          }
            .width(48)
            .height(48)
            .padding(0)
            .backgroundColor(this.colors.accentSoft)
            .enabled(!this.model.busy)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.task_conversation_short'))
            .onClick((): void => {
              this.onNavigate({ page: 'task-chat', itemId: item.id, title: item.title, projectId: item.projectId });
            })
        }

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(19).fontColor([this.colors.foreground])
        }
          .id('task-edit')
          .width(48)
          .height(48)
          .padding(0)
          .backgroundColor(this.colors.input)
          .enabled(!this.model.busy && item.editable)
          .opacity(!this.model.busy && item.editable ? 1 : 0.45)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.edit'))
          .onClick((): void => { this.model.editing = true; })

        if (!isTerminalTaskStatus(item.status) && item.actions.includes('cancel')) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark_circle')).fontSize(19).fontColor([this.colors.danger])
          }
            .id('task-cancel-direct')
            .width(48)
            .height(48)
            .padding(0)
            .backgroundColor(this.colors.dangerSoft)
            .enabled(!this.model.busy)
            .opacity(this.model.busy ? 0.45 : 1)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.task_cancel'))
            .onClick((): void => { void this.action('cancel'); })
        }

        if (this.secondaryTaskMenuActions(item).length > 0) {
          Button({ type: ButtonType.Circle }) {
            Row({ space: 3 }) {
              Circle().width(3).height(3).fill(this.colors.foreground)
              Circle().width(3).height(3).fill(this.colors.foreground)
              Circle().width(3).height(3).fill(this.colors.foreground)
            }
          }
            .id('task-more-actions')
            .width(48)
            .height(48)
            .padding(0)
            .backgroundColor(this.colors.input)
            .enabled(!this.model.busy)
            .opacity(this.model.busy ? 0.45 : 1)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.more'))
            .bindMenu(this.taskDetailSecondaryMenu(item), { placement: Placement.TopRight })
        }
      }
        .width('100%')
        .padding(10)
        .borderRadius(34)
        .backgroundColor(this.colors.panel)
    }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 12 })
  }

  @Builder
  taskStatusSheet(item: XopcWorkspaceItem) {
    Column({ space: 12 }) {
      Text($r('app.string.task_adjust_status')).fontSize(20).fontWeight(FontWeight.Bold)
        .fontColor(this.colors.foreground).width('100%')
      Text($r('app.string.task_status_help')).fontSize(13).lineHeight(20).fontColor(this.colors.secondary).width('100%')
      if (this.model.error) {
        Text(userErrorMessage(this.model.error, 'collection')).fontSize(13).fontColor(this.colors.danger).width('100%')
        Button($r('app.string.refresh')).width('100%').height(44).backgroundColor(this.colors.input)
          .fontColor(this.colors.foreground).enabled(!this.model.busy).onClick((): void => { this.model.refreshDetail(); })
      }
      List({ space: 8 }) {
        if (item.actions.includes('start')) {
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.start_task')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text($r('app.string.task_execution_help')).fontSize(13).lineHeight(20).fontColor(this.colors.secondary)
              if (this.agentsError) {
                Button($r('app.string.refresh')).width('100%').height(44).backgroundColor(this.colors.input)
                  .fontColor(this.colors.foreground).onClick((): void => { this.loadAgents(); })
              }
              Select(this.agents.map((agent: XopcChatAgent): SelectOption => ({ value: agent.name || agent.id })))
                .value(this.selectedAgentName()).width('100%').height(48).fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input).enabled(!this.model.busy && !this.agentsLoading)
                .onSelect((index: number): void => { this.agentId = this.agents[index]?.id || ''; })
              Button(this.label('start')).width('100%').height(48).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .enabled(!this.model.busy && !this.agentsLoading && this.agents.some((agent: XopcChatAgent): boolean => agent.id === this.agentId))
                .onClick((): void => { this.applySheetAction('start'); })
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }
        if (item.actions.includes('resume')) {
          ListItem() {
            Button($r('app.string.task_resume')).width('100%').height(48).backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('resume'); })
          }
        } else if (taskPausedWaitId(item) && item.actions.includes('resolve_wait')) {
          ListItem() {
            Button($r('app.string.task_resume')).width('100%').height(48).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('resume_task'); })
          }
        } else if (!isTerminalTaskStatus(item.status) && item.actions.includes('add_wait')) {
          ListItem() {
            Button($r('app.string.task_pause')).width('100%').height(48).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('pause_task'); })
          }
        }
        if (taskActiveRootRun(item)?.version) {
          ListItem() {
            Button($r('app.string.task_stop_run')).width('100%').height(48).backgroundColor(Color.Transparent)
              .fontColor(this.colors.danger).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('stop_run'); })
          }
        }
        if (item.actions.includes('complete')) {
          ListItem() {
            Button(this.label('complete')).width('100%').height(48).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('complete'); })
          }
        }
        if (item.actions.includes('reopen')) {
          ListItem() {
            Button(this.label('reopen')).width('100%').height(48).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('reopen'); })
          }
        }
        if (item.actions.includes('cancel')) {
          ListItem() {
            Button($r('app.string.task_cancel')).width('100%').height(48).backgroundColor(Color.Transparent)
              .fontColor(this.colors.danger).enabled(!this.model.busy)
              .onClick((): void => { this.applySheetAction('cancel'); })
          }
        }
      }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
    }.width('100%').height('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor(this.colors.panel)
  }

  @Builder
  projectPicker() {
    Column({ space: 12 }) {
      Text($r('app.string.workspace_project')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
      TextInput({ text: this.projectQuery, placeholder: $r('app.string.search') }).height(48)
        .backgroundColor(this.colors.input).onChange((text: string): void => { this.projectQuery = text; })
      List({ space: 8 }) {
        ListItem() {
          Button($r('app.string.task_no_project')).width('100%').height(48).backgroundColor(this.colors.input)
            .fontColor(this.colors.foreground).onClick((): void => { this.model.projectId = ''; this.sheetOpen = false; })
        }
        if (this.projectsLoading) { ListItem() { XopcListSkeleton() } }
        if (this.projectsError) {
          ListItem() {
            Text(userErrorMessage(this.projectsError, 'collection')).fontSize(13).fontColor(this.colors.secondary)
          }
          ListItem() {
            Button($r('app.string.refresh')).width('100%').height(44).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).onClick((): void => { this.loadProjects(); })
          }
        }
        ForEach(this.matchingProjects(), (project: XopcWorkspaceItem) => {
          ListItem() {
            Button(project.title).width('100%').constraintSize({ minHeight: 48 }).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).onClick((): void => { this.model.projectId = project.id; this.sheetOpen = false; })
          }
        }, (project: XopcWorkspaceItem): string => project.id)
        if (!this.projectsLoading && !this.projectsError && !this.matchingProjects().length) {
          ListItem() { Text($r('app.string.workspace_no_matches')).fontSize(14).fontColor(this.colors.secondary) }
        }
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor(this.colors.panel)
  }

  @Builder
  workspaceSheet() {
    if (this.sheetKind === 'automation-examples') {
      XopcAutomationExamplesSheet({
        projectScoped: !!this.projectId,
        onChoose: (prompt: string): void => {
          this.sheetOpen = false;
          this.openCreate(prompt);
        },
        onCreateCustom: (): void => {
          this.sheetOpen = false;
          this.openCreate();
        },
      })
    } else if (this.sheetKind === 'status' && this.model.selected) { this.taskStatusSheet(this.model.selected) }
    else if (this.sheetKind === 'project') { this.projectPicker() }
    else { this.agentPicker() }
  }

  @Builder
  automationDockActions() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.wand_and_stars')).fontSize(17).fontColor([this.colors.secondary])
          Text($r('app.string.automation_examples_action')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.justifyContent(FlexAlign.Center)
      }.id('automation-ideas-toggle').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
        .borderRadius(20).backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.openSheet('automation-examples');
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(17).fontColor([this.colors.accent])
          Text($r('app.string.automation_new_short')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.justifyContent(FlexAlign.Center)
      }.id('automation-create').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
        .borderRadius(20).backgroundColor(this.colors.accentSoft).enabled(!this.model.busy)
        .accessibilityText(this.createLabel())
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.openCreate();
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
    }.id('automation-capture-actions').height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  @Builder
  automationCard(item: XopcWorkspaceItem) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 12 }) {
          Row() {
            SymbolGlyph($r('sys.symbol.clock')).fontSize(19).fontColor([this.colors.secondary]).accessibilityLevel('no')
          }.width(36).height(36).justifyContent(FlexAlign.Center)
            .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.input)
          Column({ space: 4 }) {
            Text(item.title || $r('app.string.untitled')).fontSize(16).lineHeight(22).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground).width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.automationScheduleLabel(item)).fontSize(13).fontColor(this.colors.secondary).width('100%')
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.statusLabel(item.status)).fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(item.enabled ? this.colors.accent : this.colors.secondary).width('100%')
            if (item.enabled && item.automation?.state?.nextRunAtMs) {
              Text($r('app.string.automation_next_run_list', this.formatTime(item.automation?.state?.nextRunAtMs)))
                .fontSize(12).fontColor(this.colors.secondary).width('100%')
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').padding({ left: 14, right: 48, top: 12, bottom: 12 }).alignItems(VerticalAlign.Top)
      }.id('automation-' + item.id).width('100%').padding(0)
        .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18)).clipShape(this.colors.cornerClip(18))
        .onClick((): void => {
          if (this.searchOpen) this.collapseSearch();
          if (this.rootTab) this.onNavigate({ page: 'automations', itemId: item.id });
          else void this.model.open(item.id);
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      if (item.editable || item.actions.some((action: string): boolean => ['pause', 'resume', 'delete'].includes(action))) {
        this.automationMore(item, true)
      }
    }.width('100%')
  }

  @Builder
  workspaceCard(item: XopcWorkspaceItem) {
    Column({ space: 0 }) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            Row() {
              SymbolGlyph(this.section === 'projects' ? $r('sys.symbol.folder')
                : $r('sys.symbol.checkmark_circle'))
                .fontSize(19).fontColor([this.colors.secondary]).accessibilityLevel('no')
            }.width(36).height(36).justifyContent(FlexAlign.Center)
              .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.input)
            Column({ space: 4 }) {
              Text(item.title || $r('app.string.untitled')).fontSize(16).lineHeight(22).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground).width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.statusLabel(item.displayStatus || item.status)).fontSize(12).fontWeight(FontWeight.Medium)
                .fontColor((item.displayStatus || item.status) === 'failed' ? this.colors.danger
                  : (item.displayStatus || item.status) === 'waiting_user' ? this.colors.attentionForeground
                  : (item.displayStatus || item.status) === 'completed' ? this.colors.success
                  : item.enabled || ['active', 'running', 'queued'].includes(item.displayStatus || item.status)
                    ? this.colors.accent : this.colors.secondary)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.colors.tertiary])
          }.width('100%')
          if (item.statusReason || this.itemSummary(item)) {
            Text(item.statusReason || this.itemSummary(item)).fontSize(14).lineHeight(20).fontColor(this.colors.secondary)
              .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.width('100%').padding({
          left: 14,
          right: 14,
          top: 12,
          bottom: this.section === 'tasks' && (item.priority === 'high' || item.priority === 'critical' || !!taskQuickListAction(item)) ? 8 : 12,
        }).alignItems(HorizontalAlign.Start)
      }.id(this.section + '-item-' + item.id).width('100%').padding(0).backgroundColor(Color.Transparent)
        .onClick((): void => {
          if (this.section === 'projects') this.onNavigate({ page: 'project-detail', itemId: item.id });
          else if (this.section === 'tasks') this.onNavigate({ page: 'task-chat', itemId: item.id });
          else { this.model.open(item.id); }
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      if (this.section === 'tasks' && (item.priority === 'high' || item.priority === 'critical' || !!taskQuickListAction(item))) {
        Row({ space: 8 }) {
          if (item.priority === 'high' || item.priority === 'critical') {
            Text(item.priority === 'critical' ? $r('app.string.task_priority_critical') : $r('app.string.task_priority_high'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.attentionForeground)
              .backgroundColor(this.colors.attentionFill).borderRadius(this.colors.corner(9))
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          }
          Blank().layoutWeight(1)
          if (taskQuickListAction(item)?.tone === 'danger') {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                SymbolGlyph($r('sys.symbol.play_fill')).fontSize(11).fontColor([this.colors.danger]).accessibilityLevel('no')
                Text($r('app.string.task_resume_checkpoint')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.danger)
              }.alignItems(VerticalAlign.Center)
            }
              .id('task-quick-resume-' + item.id)
              .constraintSize({ minHeight: 30 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(15)
              .backgroundColor(this.colors.dangerSoft)
              .enabled(!this.model.busy)
              .responseRegion({ x: 0, y: -7, width: '100%', height: 44 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                if (item.actions.includes('resume')) void this.model.taskListAction(item, 'resume');
                else this.onNavigate({ page: 'task-chat', itemId: item.id });
              })
          } else if (taskQuickListAction(item)?.tone === 'attention') {
            Button({ type: ButtonType.Normal }) {
              Text($r('app.string.task_handle_now')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.attentionForeground)
            }
              .id('task-quick-handle-' + item.id)
              .constraintSize({ minHeight: 30 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(15)
              .backgroundColor(this.colors.attentionFill)
              .enabled(!this.model.busy)
              .responseRegion({ x: 0, y: -7, width: '100%', height: 44 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                this.onNavigate({ page: 'task-chat', itemId: item.id });
              })
          }
        }.width('100%').padding({ left: 14, right: 14, bottom: 12 }).alignItems(VerticalAlign.Center)
      }
    }.width('100%').backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(18)).clipShape(this.colors.cornerClip(18))
  }

  @Builder
  list() {
    Column() {
      this.filterPage(this.filter)
    }.layoutWeight(1).width('100%')
  }

  @Builder
  filterPage(pageFilter: string) {
    List({ space: 8, scroller: this.section === 'automations' ? this.listScroller : undefined }) {
      if (this.section === 'automations' && !this.searchOpen && this.search.trim().length > 0) {
        ListItem() {
          Row() {
            XopcActiveSearchChip({
              query: this.search.trim(),
              chipId: 'automation-active-search-chip',
              clearId: 'automation-active-search-clear',
              onEdit: (): void => { this.setAutomationSearchOpen(true); },
              onClear: (): void => { this.search = ''; },
            })
          }.width('100%').padding({ bottom: 4 })
        }
      }
      if (this.model.busy && !this.model.items.length) {
        ListItem() { XopcListSkeleton() }
      }
      ForEach(this.filteredItems(pageFilter), (item: XopcWorkspaceItem) => {
        ListItem() { if (this.section === 'automations') this.automationCard(item); else this.workspaceCard(item); }
      }, (item: XopcWorkspaceItem): string => item.id + ':' + item.version + ':' + item.title + ':' + (item.displayStatus || item.status))
      if (!this.model.busy && this.section === 'automations' && !this.model.error && !this.model.hasMore
        && pageFilter === 'all' && !this.activeSearchText().trim() && !this.model.loadedSearch
        && !this.model.items.length) {
        ListItem() {
          Column({ space: 10 }) {
            Row() {
              SymbolGlyph($r('sys.symbol.clock')).fontSize(24).fontColor([this.colors.secondary]).accessibilityLevel('no')
            }.width(52).height(52).justifyContent(FlexAlign.Center)
              .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
            Text($r('app.string.automation_empty_title'))
              .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).textAlign(TextAlign.Center)
            Text($r('app.string.automation_empty_desc'))
              .fontSize(13).lineHeight(19).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
              .constraintSize({ maxWidth: 260 })
            Row({ space: 8 }) {
              Button($r('app.string.automation_browse_examples'))
                .id('automation-empty-browse-examples').height(36).padding({ left: 14, right: 14 })
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                .backgroundColor(this.colors.panel).borderRadius(18)
                .onClick((): void => { this.openSheet('automation-examples'); })
              Button($r('app.string.new_automation'))
                .id('automation-empty-create').height(36).padding({ left: 14, right: 14 })
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                .backgroundColor(this.colors.accentSoft).borderRadius(18).enabled(!this.model.busy)
                .onClick((): void => { this.openCreate(); })
            }.padding({ top: 4 })
          }.id('automation-empty-state').width('100%').padding({ top: 44, bottom: 24, left: 20, right: 20 })
            .alignItems(HorizontalAlign.Center)
        }
      } else if (!this.model.busy && !this.model.hasMore && this.filteredItems(pageFilter).length === 0) {
        ListItem() {
          if (pageFilter !== 'all' || this.activeSearchText().trim() || this.model.loadedSearch) {
            XopcEmptyHint({ message: $r('app.string.workspace_no_matches'), centered: true,
              actionLabel: $r('app.string.clear_filters'), onAction: (): void => { this.clearListFilters(); } })
          } else {
            XopcEmptyHint({ message: this.section === 'projects' ? $r('app.string.projects_empty') : $r('app.string.tasks_empty'),
              centered: true, actionLabel: this.createLabel(), onAction: (): void => { this.openCreate(); } })
          }
        }
      }
      if (this.model.hasMore) {
        ListItem() {
          XopcPaginationFooter({ loadingPage: this.model.busy, failedPage: !!this.model.error,
            onLoad: (): void => { void this.model.list(this.model.loadedSearch, true); } })
        }
      }
    }.height('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X })
      .contentEndOffset(this.section === 'automations'
        ? 78 + this.automationBottomActionBarInset()
        : Math.max(this.bottomChromeInset + 20, XOPC_BOTTOM_SEARCH_CLEARANCE_VP))
      .width('100%').scrollBar(BarState.Off)
      .accessibilityLevel(pageFilter === this.filter ? 'auto' : 'no-hide-descendants')
  }

  private async editAutomation(item: XopcWorkspaceItem, fromList: boolean): Promise<void> {
    if (fromList) await this.model.open(item.id);
    if (this.model.selected?.id === item.id && this.model.selected?.editable) {
      this.automationAdvancedSchedule = false;
      this.model.editing = true;
    }
  }

  @Builder
  automationMore(item: XopcWorkspaceItem, fromList: boolean) {
    XopcAutomationActionMenu({
      menuId: fromList ? 'automation-card-menu-' + item.id : 'automation-detail-menu',
      inList: fromList, busy: this.model.busy, editable: item.editable,
      toggleable: item.actions.includes('pause') || item.actions.includes('resume'),
      enabledAutomation: item.enabled === true, deletable: item.actions.includes('delete'),
      onEdit: (): void => { void this.editAutomation(item, fromList); },
      onToggle: (): void => { void this.action(item.enabled ? 'pause' : 'resume', item); },
      onDelete: (): void => { void this.action('delete', fromList ? item : undefined); }
    }).margin(fromList ? { top: 4, right: 5 } : 0)
  }

  private automationScheduleLabel(item: XopcWorkspaceItem, expression: string = item.cron ?? ''): ResourceStr {
    const schedule = item.automation?.trigger.schedule;
    if (!expression) {
      if (schedule?.kind === 'once' && schedule.at) {
        const time = this.formatTime(Date.parse(schedule.at));
        return time ? $r('app.string.automation_once_at', time) : $r('app.string.automation_custom_schedule');
      }
      if (schedule?.kind === 'interval' && schedule.everyMs) {
        if (schedule.everyMs % 3600000 === 0) return $r('app.string.automation_every_hours', schedule.everyMs / 3600000);
        if (schedule.everyMs % 60000 === 0) return $r('app.string.automation_every_minutes', schedule.everyMs / 60000);
        return $r('app.string.automation_custom_schedule');
      }
      return item.automation?.trigger.kind === 'manual' ? $r('app.string.manual_trigger') : $r('app.string.automation_custom_schedule');
    }
    const summary = automationCronLabel(expression);
    const time = summary.time ?? '';
    const value = summary.value ?? 0;
    if (summary.cadence === 'daily') return $r('app.string.automation_daily_at', time);
    if (summary.cadence === 'workdays') return $r('app.string.automation_workday_at', time);
    if (summary.cadence === 'weekday') {
      const weekdays: Resource[] = [$r('app.string.automation_weekday_sun'), $r('app.string.automation_weekday_mon'),
        $r('app.string.automation_weekday_tue'), $r('app.string.automation_weekday_wed'), $r('app.string.automation_weekday_thu'),
        $r('app.string.automation_weekday_fri'), $r('app.string.automation_weekday_sat')];
      const day = this.getUIContext().getHostContext()?.resourceManager.getStringSync(weekdays[value].id) ?? '';
      return $r('app.string.automation_weekly_at', day, time);
    }
    if (summary.cadence === 'monthly') return $r('app.string.automation_monthly_at', value, time);
    if (summary.cadence === 'minutes') return $r('app.string.automation_every_minutes', value);
    if (summary.cadence === 'hours') return $r('app.string.automation_every_hours', value);
    return $r('app.string.automation_custom_schedule');
  }

  @Builder
  automationDetail(item: XopcWorkspaceItem) {
    List({ space: 12 }) {
      ListItem() {
        Column({ space: 9 }) {
          Text(item.title || $r('app.string.untitled')).id('automation-detail-title')
            .fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
          Row({ space: 10 }) {
            Row({ space: 6 }) {
              Circle().width(6).height(6).fill(item.enabled ? this.colors.success : this.colors.tertiary)
                .accessibilityLevel('no')
              Text(this.statusLabel(item.status)).fontSize(12).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
            }.padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
            if (item.projectId) Text(this.projectName(item.projectId)).fontSize(13).fontColor(this.colors.secondary)
              .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.width('100%')
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 6, bottom: 8 })
      }
      ListItem() {
        Column({ space: 9 }) {
          Row({ space: 9 }) {
            SymbolGlyph($r('sys.symbol.clock')).fontSize(18).fontColor([this.colors.secondary]).accessibilityLevel('no')
            if (item.enabled && item.automation?.state?.nextRunAtMs) {
              Text($r('app.string.workspace_next_run')).fontSize(14).fontColor(this.colors.secondary).layoutWeight(1)
              Text(this.formatTime(item.automation?.state?.nextRunAtMs)).fontSize(16).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
            } else {
              Text(!item.enabled ? $r('app.string.automation_pause_notice')
                : item.automation?.trigger.kind === 'manual' ? $r('app.string.manual_trigger') : $r('app.string.schedule'))
                .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)
            }
          }.width('100%')
          if (item.automation?.trigger.kind !== 'manual') {
            Text(this.automationScheduleLabel(item)).id('automation-detail-schedule')
              .fontSize(14).fontColor(this.colors.secondary).width('100%')
          }
          if (item.automationTimeZone) {
            Text(item.automationTimeZone).fontSize(12).fontColor(this.colors.tertiary).width('100%')
          }
        }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
          .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(17))
      }
      ListItem() {
        Row({ space: 12 }) {
          if (item.actions.includes('run')) {
            Button($r('app.string.run_now')).id('automation-run-now').layoutWeight(1).height(48)
              .backgroundColor(this.colors.chat.action).fontColor(this.colors.chat.onAction).enabled(!this.model.busy)
              .onClick((): void => { void this.action('run'); })
          }
          if (item.actions.includes('pause') || item.actions.includes('resume')) {
            Button(item.enabled ? $r('app.string.pause') : $r('app.string.resume')).id('automation-toggle').layoutWeight(1).height(48)
              .backgroundColor(this.colors.input).fontColor(this.colors.foreground).enabled(!this.model.busy)
              .onClick((): void => { void this.action(item.enabled ? 'pause' : 'resume'); })
          }
        }.width('100%').margin({ top: 5 })
      }
      if (item.body.trim()) {
        ListItem() {
          Button({ type: ButtonType.Normal }) {
            Column({ space: 8 }) {
              Row() {
                Text($r('app.string.automation_instruction')).fontSize(14).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground).layoutWeight(1)
                SymbolGlyph(this.expandedInstructionId === item.id ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                  .fontSize(14).fontColor([this.colors.secondary]).accessibilityLevel('no')
              }.width('100%')
              if (this.expandedInstructionId === item.id) {
                Text(item.body).fontSize(14).lineHeight(21).fontColor(this.colors.foreground).width('100%')
              } else {
                Text(item.body).fontSize(14).lineHeight(21).fontColor(this.colors.secondary).width('100%')
                  .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }.width('100%').alignItems(HorizontalAlign.Start).padding(16)
          }.id('automation-instruction-toggle').width('100%').padding(0)
            .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(17)).clipShape(this.colors.cornerClip(17))
            .accessibilityDescription(this.expandedInstructionId === item.id
              ? $r('app.string.chat_collapse_content') : $r('app.string.chat_view_more'))
            .onClick((): void => { this.expandedInstructionId = this.expandedInstructionId === item.id ? '' : item.id; })
        }
      }
      ListItem() {
        Text($r('app.string.recent_runs')).fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground).width('100%').padding({ top: 10, bottom: 2 })
      }
      if (!this.model.runs.length) {
        ListItem() { Text($r('app.string.no_runs')).fontSize(14).fontColor(this.colors.tertiary).width('100%') }
      }
      ForEach(this.model.runs, (run: XopcAutomationRun) => {
        ListItem() {
          XopcHubRow({ heading: this.statusLabel(run.status),
            summary: [this.formatTime(run.startedAtMs ?? run.createdAtMs), run.error ?? run.summary ?? ''].filter((part: string): boolean => !!part).join(' · '),
            symbol: run.status === 'succeeded' ? $r('sys.symbol.checkmark_circle') : run.status === 'failed' || run.status === 'timeout'
              ? $r('sys.symbol.exclamationmark_circle') : $r('sys.symbol.clock'),
            onOpen: (): void => { this.onNavigate({ page: 'automation-run', itemId: run.id }); } })
        }.id('automation-run-' + run.id)
      }, (run: XopcAutomationRun): string => run.id + ':' + run.status)
    }.layoutWeight(1).width('100%').padding({ left: 20, right: 20 }).scrollBar(BarState.Off)
  }

  private taskHasDeliverables(info: XopcMobileTaskDetail): boolean {
    return this.taskDeliverables(info).length > 0 || this.taskEvidenceItems(info).length > 0;
  }

  private taskHasReason(info: XopcMobileTaskDetail): boolean {
    const reason = (info.presentation?.reason ?? '').trim();
    if (!reason) return false;
    return !info.attention.some((entry: XopcMobileTaskAttention): boolean => entry.summary.trim() === reason);
  }

  private taskGoalDominates(info: XopcMobileTaskDetail): boolean {
    return info.attention.length === 0
      && !this.latestTaskReceipt(info)
      && !this.taskHasDeliverables(info);
  }

  private externalActionStatus(status: string): ResourceStr {
    switch (status) {
      case 'pending': return $r('app.string.external_action_status_pending');
      case 'approved': return $r('app.string.external_action_status_approved');
      case 'executing': return $r('app.string.external_action_status_executing');
      case 'executed': return $r('app.string.external_action_status_executed');
      case 'failed': return $r('app.string.external_action_status_failed');
      case 'discarded': return $r('app.string.external_action_status_discarded');
      default: return status;
    }
  }

  private async decideExternalAction(taskId: string, action: XopcTaskExternalAction, approve: boolean): Promise<void> {
    const label = approve ? $r('app.string.external_action_approve') : $r('app.string.external_action_discard');
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: label, message: action.targetSummary, confirmLabel: label, destructive: !approve,
    });
    if (confirmed) await this.model.decideExternalAction(taskId, action.id, approve);
  }

  private async approveAllExternalActions(taskId: string): Promise<void> {
    const pending = this.model.externalActions.filter((item: XopcTaskExternalAction) => item.status === 'pending');
    if (pending.length === 0) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.external_action_approve_all'),
      message: pending.map((item: XopcTaskExternalAction) => '• ' + item.targetSummary).join('\n'),
      confirmLabel: $r('app.string.external_action_approve_all'),
      destructive: false,
    });
    if (confirmed) await this.model.approveAllPendingExternalActions(taskId);
  }

  private pendingExternalActionCount(): number {
    return this.model.externalActions.filter((item: XopcTaskExternalAction) => item.status === 'pending').length;
  }

  private allExternalActionsHandled(): boolean {
    return this.model.externalActions.length > 0
      && this.pendingExternalActionCount() === 0
      && !this.model.externalActions.some((item: XopcTaskExternalAction) => item.status === 'failed');
  }

  @Builder taskExternalActions(taskId: string) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(this.allExternalActionsHandled() ? $r('app.string.external_actions_done_title') : $r('app.string.external_actions_title'))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text($r('app.string.external_actions_subtitle'))
            .fontSize(12).fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.pendingExternalActionCount() >= 2) {
          Button($r('app.string.external_action_approve_all'))
            .height(30).fontSize(12).fontColor(this.colors.onAccent).backgroundColor(this.colors.accent)
            .borderRadius(8).padding({ left: 12, right: 12 })
            .enabled(!this.model.externalActionsLoading && !this.model.externalActionsError)
            .onClick((): void => { void this.approveAllExternalActions(taskId); })
        }
      }.width('100%').alignItems(VerticalAlign.Top)
      if (this.model.externalActionsLoading && this.model.externalActions.length === 0) { XopcListSkeleton() }
      if (this.model.externalActionsError) {
        Text($r('app.string.external_action_error')).fontSize(13).fontColor(this.colors.danger)
        Button($r('app.string.retry')).enabled(!this.model.externalActionsLoading)
          .onClick((): void => { void this.model.loadExternalActions(); })
      }
      ForEach(this.model.externalActions, (action: XopcTaskExternalAction) => {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(action.targetSummary).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)
            Text(this.externalActionStatus(action.status))
              .fontSize(11).fontColor(this.colors.secondary)
              .padding({ left: 8, right: 8, top: 2, bottom: 2 })
              .backgroundColor(this.colors.panel).borderRadius(999)
          }.width('100%').alignItems(VerticalAlign.Center)
          if (action.draftPreview) { Text(action.draftPreview).fontSize(13).fontColor(this.colors.secondary) }
          if (action.errorMessage) { Text(action.errorMessage).fontSize(13).fontColor(this.colors.danger) }
          if (action.status === 'pending' || action.status === 'failed') {
            Row({ space: 8 }) {
              if (action.status === 'pending') {
                Button($r('app.string.external_action_approve'))
                  .height(32).fontSize(12).fontColor(this.colors.onAccent).backgroundColor(this.colors.accent)
                  .borderRadius(8).padding({ left: 14, right: 14 })
                  .enabled(!this.model.externalActionsLoading && !this.model.externalActionsError)
                  .onClick((): void => { void this.decideExternalAction(taskId, action, true); })
              }
              Button($r('app.string.external_action_discard'))
                .height(32).fontSize(12).fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
                .borderRadius(8).padding({ left: 14, right: 14 })
                .enabled(!this.model.externalActionsLoading && !this.model.externalActionsError)
                .onClick((): void => { void this.decideExternalAction(taskId, action, false); })
            }
          }
        }.width('100%').padding(12).alignItems(HorizontalAlign.Start)
          .backgroundColor(this.colors.input).borderRadius(12)
      }, (action: XopcTaskExternalAction): string => action.id)
    }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16))
  }

  @Builder
  taskDetailView(item: XopcWorkspaceItem, info: XopcMobileTaskDetail) {
    List({ space: 12 }) {
      ListItem() {
        Column({ space: 10 }) {
          Row({ space: 6 }) {
            Text(this.taskStatusLabel(item))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(effectiveTaskStatus(item) === 'failed' ? this.colors.danger
                : effectiveTaskStatus(item) === 'waiting_user' ? this.colors.attentionForeground
                : effectiveTaskStatus(item) === 'completed' ? this.colors.success
                : (effectiveTaskStatus(item) === 'running' || effectiveTaskStatus(item) === 'queued') ? this.colors.accent
                : this.colors.secondary)
          }
            .height(28)
            .padding({ left: 11, right: 11 })
            .borderRadius(14)
            .backgroundColor(effectiveTaskStatus(item) === 'failed' ? this.colors.dangerSoft
              : effectiveTaskStatus(item) === 'waiting_user' ? this.colors.attentionFill
              : effectiveTaskStatus(item) === 'completed' ? this.colors.successSoft
              : (effectiveTaskStatus(item) === 'running' || effectiveTaskStatus(item) === 'queued') ? this.colors.accentSoft
              : this.colors.input)
            .alignItems(VerticalAlign.Center)
          Text(item.title || $r('app.string.untitled')).fontSize(20).lineHeight(28).fontWeight(FontWeight.Bold)
            .fontColor(this.colors.foreground).width('100%')
          if (this.taskHasReason(info)) {
            Text(info.presentation?.reason ?? '').fontSize(14).lineHeight(20).fontColor(this.colors.secondary).width('100%')
          }
          if (item.projectId || item.priority === 'high' || item.priority === 'critical' || item.dueAt !== undefined) {
            Row({ space: 10 }) {
              if (item.projectId) {
                Text(this.projectName(item.projectId)).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
              }
              if (item.priority === 'high' || item.priority === 'critical') {
                Text(this.priorityLabel(item.priority)).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(item.priority === 'critical' ? this.colors.danger : this.colors.attentionForeground)
              }
              if (item.dueAt !== undefined) {
                Text(this.formatTime(item.dueAt)).fontSize(12).fontColor(this.colors.secondary)
              }
            }.width('100%')
          }
        }.width('100%').padding(18).alignItems(HorizontalAlign.Start)
          .borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
      }
      if (info.attention.length > 0) {
        ListItem() {
          Column({ space: 8 }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_circle')).fontSize(16).fontColor([this.colors.attentionForeground])
              Text($r('app.string.task_needs_attention')).fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.attentionForeground)
            }
            ForEach(info.attention, (attention: XopcMobileTaskAttention) => {
              XopcMarkdownView({
                content: attention.summary,
                conversationId: info.activeConversationId ?? '',
                compactReading: true,
                onNavigate: this.onNavigate,
              })
            }, (attention: XopcMobileTaskAttention, index: number): string => attention.kind + ':' + index.toString())
          }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
            .backgroundColor(this.colors.attentionFill).borderRadius(this.colors.corner(16))
        }
      }
      if (this.model.externalActions.length > 0 || this.model.externalActionsLoading || this.model.externalActionsError) {
        ListItem() { this.taskExternalActions(item.id) }
      }
      if (this.latestTaskReceipt(info) || this.taskHasDeliverables(info)) {
        ListItem() {
          Column({ space: 12 }) {
            Text($r('app.string.task_deliverables')).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            if (this.latestTaskReceipt(info)?.summary) {
              XopcMarkdownView({
                content: this.latestTaskReceipt(info)?.summary ?? '',
                conversationId: info.activeConversationId ?? '',
                compactReading: true,
                onNavigate: this.onNavigate,
              })
            }
            if (this.taskDeliverables(info).length > 0) {
              Column({ space: 8 }) {
                Text($r('app.string.task_deliverables_files')).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                ForEach(this.taskDeliverables(info), (deliverable: TaskDeliverableDisplayItem) => {
                  Row({ space: 10 }) {
                    Row() {
                      SymbolGlyph(deliverable.uri.startsWith('http://') || deliverable.uri.startsWith('https://')
                        ? $r('sys.symbol.link') : $r('sys.symbol.doc_text'))
                        .fontSize(16).fontColor([this.colors.accent])
                    }.width(32).height(32).justifyContent(FlexAlign.Center)
                      .borderRadius(10).backgroundColor(this.colors.accentSoft)
                    Column({ space: 2 }) {
                      Text(deliverable.title).fontSize(14).lineHeight(20).fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground).width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                      if (deliverable.uri && deliverable.uri !== deliverable.title) {
                        Text(deliverable.uri).fontSize(12).fontColor(this.colors.secondary)
                          .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 10 })
                    .backgroundColor(this.colors.input).borderRadius(this.colors.corner(12))
                }, (deliverable: TaskDeliverableDisplayItem): string => deliverable.id)
              }.width('100%').alignItems(HorizontalAlign.Start)
            }
            if (this.taskEvidenceItems(info).length > 0) {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  Text($r('app.string.task_evidence_section')).fontSize(12).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.secondary).layoutWeight(1)
                  Text(this.taskEvidenceItems(info).length.toString())
                    .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                    .padding({ left: 8, right: 8, top: 2, bottom: 2 })
                    .borderRadius(10).backgroundColor(this.colors.input)
                }.width('100%')
                ForEach(this.visibleTaskEvidence(item.id, info), (evidence: XopcMobileTaskEvidence, index: number) => {
                  Column({ space: 8 }) {
                    Row({ space: 8 }) {
                      SymbolGlyph(this.taskEvidenceSymbol(evidence.kind))
                        .fontSize(15)
                        .fontColor([evidence.strength === 'verified' ? this.colors.success : this.colors.accent])
                      Text(evidence.title || evidence.uri || '')
                        .fontSize(14).lineHeight(20).fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground).layoutWeight(1)
                      Text(evidence.strength === 'verified' ? $r('app.string.task_evidence_verified') : $r('app.string.task_evidence_observed'))
                        .fontSize(11).fontWeight(FontWeight.Medium)
                        .fontColor(evidence.strength === 'verified' ? this.colors.success : this.colors.secondary)
                        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                        .borderRadius(10)
                        .backgroundColor(evidence.strength === 'verified' ? this.colors.successSoft : this.colors.panel)
                    }.width('100%').alignItems(VerticalAlign.Top)
                    if (evidence.summary && evidence.summary.trim()) {
                      XopcMarkdownView({
                        content: evidence.summary.trim(),
                        conversationId: info.activeConversationId ?? '',
                        compactReading: true,
                        onNavigate: this.onNavigate,
                      })
                    }
                    if (evidence.uri && evidence.uri !== evidence.title) {
                      Text(evidence.uri).fontSize(12).fontColor(this.colors.secondary)
                        .width('100%').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.width('100%').padding(12).alignItems(HorizontalAlign.Start)
                    .backgroundColor(this.colors.input).borderRadius(this.colors.corner(12))
                }, (evidence: XopcMobileTaskEvidence, index: number): string => index.toString() + ':' + evidence.title + ':' + (evidence.uri ?? ''))
                if (this.taskEvidenceItems(info).length > 3) {
                  Button(this.expandedTaskEvidenceId === item.id ? $r('app.string.task_evidence_less') : $r('app.string.task_evidence_more'))
                    .buttonStyle(ButtonStyleMode.TEXTUAL)
                    .fontSize(13)
                    .fontColor(this.colors.accent)
                    .onClick((): void => {
                      this.expandedTaskEvidenceId = this.expandedTaskEvidenceId === item.id ? '' : item.id;
                    })
                }
              }.width('100%').alignItems(HorizontalAlign.Start)
            }
            if ((this.latestTaskReceipt(info)?.remainingWork.length ?? 0) > 0) {
              Column({ space: 6 }) {
                Text($r('app.string.task_remaining_work')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                XopcMarkdownView({
                  content: this.markdownBulletList(this.latestTaskReceipt(info)?.remainingWork ?? []),
                  conversationId: info.activeConversationId ?? '',
                  compactReading: true,
                  onNavigate: this.onNavigate,
                })
              }.width('100%').alignItems(HorizontalAlign.Start)
            }
          }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
            .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        }
      }
      if ((info.contract?.objective && info.contract.objective !== item.title) || item.body || (info.contract?.expectedOutputs.length ?? 0) > 0) {
        ListItem() {
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Text($r('app.string.workspace_description')).fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary).layoutWeight(1)
              if (!this.taskGoalDominates(info)) {
                Text(this.expandedTaskGoalId === item.id ? '−' : '+').fontSize(16).fontColor(this.colors.secondary)
              }
            }.width('100%').onClick((): void => {
              if (!this.taskGoalDominates(info)) {
                this.expandedTaskGoalId = this.expandedTaskGoalId === item.id ? '' : item.id;
              }
            })
            if (this.taskGoalDominates(info) || this.expandedTaskGoalId === item.id) {
              if (info.contract?.objective && info.contract.objective !== item.title) {
                XopcMarkdownView({
                  content: info.contract.objective,
                  conversationId: info.activeConversationId ?? '',
                  compactReading: true,
                  onNavigate: this.onNavigate,
                })
              }
              if (item.body && item.body !== info.contract?.objective) {
                XopcMarkdownView({
                  content: item.body,
                  conversationId: info.activeConversationId ?? '',
                  compactReading: true,
                  onNavigate: this.onNavigate,
                })
              }
              if ((info.contract?.expectedOutputs.length ?? 0) > 0) {
                Text($r('app.string.task_expected_outputs')).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary).margin({ top: 4 })
                XopcMarkdownView({
                  content: this.markdownBulletList(info.contract?.expectedOutputs ?? []),
                  conversationId: info.activeConversationId ?? '',
                  compactReading: true,
                  onNavigate: this.onNavigate,
                })
              }
            }
          }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
            .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
        }
      }
      ListItem() {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            Text($r('app.string.workspace_details')).fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary).layoutWeight(1)
            Text(this.expandedTaskDetailsId === item.id ? '−' : '+').fontSize(16).fontColor(this.colors.secondary)
          }.width('100%').onClick((): void => {
            this.expandedTaskDetailsId = this.expandedTaskDetailsId === item.id ? '' : item.id;
          })
          if (this.expandedTaskDetailsId === item.id) {
            if (item.priority) {
              Row({ space: 8 }) {
                Text($r('app.string.workspace_priority')).fontSize(13).fontColor(this.colors.secondary)
                Text(this.priorityLabel(item.priority)).fontSize(13).fontColor(this.colors.foreground)
              }
            }
            if (item.updatedAt) {
              Row({ space: 8 }) {
                Text($r('app.string.workspace_updated')).fontSize(13).fontColor(this.colors.secondary)
                Text(this.formatTime(item.updatedAt)).fontSize(13).fontColor(this.colors.secondary)
              }
            }
            if (info.sessions.length > 0) {
              Text($r('app.string.task_conversations')).fontSize(12).fontColor(this.colors.secondary).margin({ top: 4 })
              ForEach(info.sessions, (session: XopcMobileTaskSession) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 8 }) {
                    SymbolGlyph($r('sys.symbol.message')).fontSize(16).fontColor([this.colors.accent])
                    Text(session.conversationId === info.activeConversationId
                      ? $r('app.string.task_current_conversation') : $r('app.string.task_previous_conversation'))
                      .fontSize(14).fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.tertiary])
                  }.width('100%').padding({ left: 12, right: 12 })
                }.width('100%').height(42).padding(0).borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12)).backgroundColor(this.colors.input)
                  .onClick((): void => {
                    if (session.conversationId === info.activeConversationId) {
                      this.onNavigate({ page: 'task-chat', itemId: item.id, title: item.title, projectId: item.projectId });
                    } else {
                      this.onNavigate({ page: 'chat', itemId: session.conversationId });
                    }
                  })
              }, (session: XopcMobileTaskSession): string => session.id)
            }
            if (info.runs.length > 0) {
              Row({ space: 6 }) {
                Text($r('app.string.task_run_count')).fontSize(13).fontColor(this.colors.secondary)
                Text(info.runs.length.toString()).fontSize(13).fontColor(this.colors.foreground)
              }
            }
          }
        }.width('100%').padding(16).alignItems(HorizontalAlign.Start)
          .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
      }
      ListItem() { Column().height(24) }
    }.id('workspace-task-detail').layoutWeight(1).width('100%').padding({ left: 20, right: 20, bottom: 20 }).scrollBar(BarState.Off)
  }

  @Builder
  detail(item: XopcWorkspaceItem) {
    if (this.section === 'automations' && !this.model.editing) {
      this.automationDetail(item)
    } else if (this.section === 'tasks' && !this.model.editing && item.taskDetail) {
      this.taskDetailView(item, item.taskDetail)
    } else {
    List({ space: 12 }) {
      if (this.model.editing) {
        ListItem() {
          Column({ space: 8 }) {
            Text($r('app.string.name')).fontSize(13).fontColor(this.colors.secondary).width('100%')
            TextInput({ text: this.model.title, placeholder: $r('app.string.name') }).height(48)
              .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14)).padding({ left: 14, right: 14 })
            .onChange((text: string): void => { this.model.title = text; })
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        ListItem() {
          Column({ space: 8 }) {
            Text($r('app.string.workspace_description'))
              .fontSize(13).fontColor(this.colors.secondary).width('100%')
            TextArea({ text: this.model.body, placeholder: $r('app.string.description') }).height(220)
              .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14)).padding(14)
              .onChange((text: string): void => { this.model.body = text; })
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        if (this.section === 'automations') {
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.schedule')).fontSize(14).fontColor(this.colors.secondary).width('100%')
              Text(this.automationScheduleLabel(item, this.model.cron)).width('100%')
                .fontSize(16).fontColor(this.colors.foreground)
              Button($r('app.string.automation_advanced_schedule')).id('automation-edit-advanced').height(44)
                .backgroundColor(this.colors.panel).fontColor(this.colors.accent)
                .onClick((): void => { this.automationAdvancedSchedule = !this.automationAdvancedSchedule; })
              if (this.automationAdvancedSchedule) {
                TextInput({ text: this.model.cron, placeholder: $r('app.string.cron_help') }).id('automation-edit-cron')
                  .height(50).backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
                  .onChange((text: string): void => { this.model.cron = text; })
              }
            }.width('100%')
          }
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.automation_timezone')).fontSize(14).fontColor(this.colors.secondary).width('100%')
              TextInput({ text: this.model.automationTimeZone, placeholder: $r('app.string.automation_gateway_timezone') })
                .id('automation-edit-timezone').height(50).backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
                .onChange((text: string): void => { this.model.automationTimeZone = text; })
            }.width('100%')
          }
          if (this.model.projectId) {
            ListItem() {
              XopcHubRow({ heading: $r('app.string.automation_delivery'), summary: this.projectName(this.model.projectId),
                symbol: $r('sys.symbol.folder'), navigable: false })
            }
          }
        }
        if (this.section === 'tasks') {
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.workspace_project')).fontSize(13).fontColor(this.colors.secondary).width('100%')
              Button(this.projectName(this.model.projectId)).width('100%').height(48)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground).enabled(!this.model.busy)
                .onClick((): void => { this.projectQuery = ''; this.openSheet('project'); })
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }
        if (this.section === 'tasks') {
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.workspace_priority')).fontSize(13).fontColor(this.colors.secondary)
              Select([{ value: $r('app.string.task_priority_low') }, { value: $r('app.string.task_priority_normal') },
                { value: $r('app.string.task_priority_high') }, { value: $r('app.string.task_priority_critical') }])
                .value(this.priorityLabel(this.model.priority)).width('100%').height(48)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground).enabled(!this.model.busy)
                .onSelect((index: number): void => { this.model.priority = ['low', 'normal', 'high', 'critical'][index]; })
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.task_due_date')).fontSize(13).fontColor(this.colors.secondary)
              Button(this.model.dueAt !== undefined ? this.formatTime(this.model.dueAt) : $r('app.string.task_no_due_date'))
                .width('100%').height(48).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .enabled(!this.model.busy).onClick((): void => { this.pickDueDate(); })
              if (this.model.dueAt !== undefined) {
                Button($r('app.string.task_clear_due_date')).width('100%').height(44)
                  .backgroundColor(Color.Transparent).fontColor(this.colors.accent).enabled(!this.model.busy)
                  .onClick((): void => { this.model.dueAt = undefined; })
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }
        ListItem() {
          Button(this.section === 'automations' ? $r('app.string.automation_save_rule') : $r('app.string.save'))
            .id('workspace-save').width('100%').height(48).backgroundColor(this.colors.accent)
            .fontColor(this.colors.onAccent).enabled(!this.model.busy && !!this.model.title.trim())
            .onClick(async (): Promise<void> => {
              const id = await this.model.save();
              if (!id || this.model.error) return;
              if (this.createOnAppear) this.onCreated(this.section === 'projects' ? 'project-detail' : this.section, id);
              else if (this.initialTaskAction) this.onExit();
            })
        }
      } else {
        ListItem() {
          Column({ space: 12 }) {
            if (this.section === 'tasks') {
              Text(this.statusLabel(item.status)).fontSize(12).fontWeight(FontWeight.Medium)
                .fontColor(item.status === 'running' || item.status === 'queued'
                  ? this.colors.accent : this.colors.secondary)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 }).borderRadius(this.colors.corner(10)).backgroundColor(this.colors.accentSoft)
              Text(item.title || $r('app.string.untitled')).fontSize(20).lineHeight(28).fontWeight(FontWeight.Bold)
                .fontColor(this.colors.foreground).width('100%')
            } else {
              Row({ space: 12 }) {
                Row() { SymbolGlyph($r('sys.symbol.folder')).fontSize(24).fontColor([this.colors.accent]) }
                  .width(48).height(48).justifyContent(FlexAlign.Center).borderRadius(24).backgroundColor(this.colors.accentSoft)
                Column({ space: 5 }) {
                  Text(item.title || $r('app.string.untitled')).fontSize(21).lineHeight(28).fontWeight(FontWeight.Bold)
                    .fontColor(this.colors.foreground).width('100%')
                  Text(this.statusLabel(item.status)).fontSize(13).fontWeight(FontWeight.Medium)
                    .fontColor(item.status === 'active' ? this.colors.accent : this.colors.secondary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }.width('100%')
            }
            if (this.section === 'tasks' && item.projectId) {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.folder')).fontSize(15).fontColor([this.colors.tertiary])
                Text(this.projectName(item.projectId)).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
              }.width('100%')
            }
          }.width('100%').padding(18).alignItems(HorizontalAlign.Start).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
        }
        if (item.body || this.section !== 'tasks') {
          ListItem() { Text($r('app.string.workspace_description')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary) }
          ListItem() {
            Column() {
              if (item.body) { XopcMarkdownView({ content: item.body }) }
              else { Text($r('app.string.workspace_no_description')).fontSize(14).fontColor(this.colors.tertiary).width('100%') }
            }
              .width('100%').padding(16).alignItems(HorizontalAlign.Start).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          }
        }
        if (item.projectId || item.priority || item.updatedAt || item.outcome) {
          ListItem() { Text($r('app.string.workspace_details')).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary).margin({ top: 8 }) }
          ListItem() {
            Column({ space: 14 }) {
              if (item.projectId) {
                Row({ space: 10 }) {
                  Text($r('app.string.workspace_project')).fontSize(13).fontColor(this.colors.tertiary)
                  Text(this.projectName(item.projectId)).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.End)
                }.width('100%')
              }
              if (item.priority) {
                Row({ space: 10 }) {
                  Text($r('app.string.workspace_priority')).fontSize(13).fontColor(this.colors.tertiary)
                  Text(this.priorityLabel(item.priority)).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.End)
                }.width('100%')
              }
              if (item.updatedAt) {
                Row({ space: 10 }) {
                  Text($r('app.string.workspace_updated')).fontSize(13).fontColor(this.colors.tertiary)
                  Text(this.formatTime(item.updatedAt)).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.End)
                }.width('100%')
              }
              if (item.outcome) {
                Text(item.outcome).fontSize(14).lineHeight(20).fontColor(this.colors.foreground).width('100%')
              }
            }.width('100%').padding(16).alignItems(HorizontalAlign.Start).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          }
        }
        if (this.section === 'tasks' && item.id) {
          ListItem() {
            Row({ space: 10 }) {
              Button() {
                Row({ space: 8 }) {
                  SymbolGlyph($r('sys.symbol.message')).fontSize(18).fontColor([this.colors.accent])
                  Text($r('app.string.task_open_conversation')).fontSize(14).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                }
              }.layoutWeight(1).height(48).backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
                .onClick((): void => { this.onNavigate({ page: 'task-chat', itemId: item.id, title: item.title, projectId: item.projectId }); })
              if (item.editable) {
                Button($r('app.string.edit')).height(48).backgroundColor(this.colors.input)
                  .fontColor(this.colors.foreground).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
                  .onClick((): void => { this.model.editing = true; })
              }
            }.width('100%')
          }
        } else if (item.editable) {
          ListItem() {
            Button($r('app.string.edit')).width('100%').height(46).backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground).onClick((): void => { this.model.editing = true; })
          }
        }
        if (this.section === 'tasks' && item.actions.includes('start')) {
          ListItem() {
            Column({ space: 8 }) {
              Text($r('app.string.chat_agent')).fontSize(13).fontColor(this.colors.secondary)
              Button({ type: ButtonType.Normal }) {
                Row({ space: 10 }) {
                  Text(this.selectedAgentName() || $r('app.string.loading')).fontSize(15)
                    .fontColor(this.colors.foreground).layoutWeight(1).textAlign(TextAlign.Start)
                  SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(14).fontColor([this.colors.secondary])
                }.width('100%').padding({ left: 16, right: 16 })
              }.width('100%').height(48).padding(0).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14)).backgroundColor(this.colors.input)
                .enabled(!this.agentsLoading && this.agents.length > 0)
                .onClick((): void => { this.agentQuery = ''; this.openSheet('agent'); })
              if (this.agentsError) {
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(18).fontColor([this.colors.accent])
                }.width(40).height(40).padding(0).backgroundColor(Color.Transparent)
                  .accessibilityText($r('app.string.refresh'))
                  .onClick((): void => { this.loadAgents(); })
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }
        ForEach(this.supportedActions(item), (action: string) => {
          ListItem() {
            Button(this.label(action)).width('100%').height(action === 'complete' ? 52 : 46).borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
              .backgroundColor(action === 'start' || action === 'resume' || action === 'complete'
                ? this.colors.accent : (action === 'delete' || action === 'cancel') ? Color.Transparent : this.colors.input)
              .fontColor(action === 'start' || action === 'resume' || action === 'complete'
                ? Color.White : (action === 'delete' || action === 'cancel') ? this.colors.danger : this.colors.foreground)
              .enabled(!this.model.busy && (action !== 'start' || this.agents.some((agent: XopcChatAgent): boolean => agent.id === this.agentId)))
              .onClick((): void => { this.action(action); })
          }
        }, (action: string): string => action)
        if (this.section === 'tasks') { ListItem() { Column().height(32) } }
      }
    }.layoutWeight(1).width('100%').padding({ left: 20, right: 20, bottom: 20 }).scrollBar(BarState.Off)
    }
  }

  @Builder
  header() {
    if (!this.model.selected && !this.model.openingId && !(this.section === 'tasks' && this.initialId)) {
      if (this.section === 'automations') {
        Stack({ alignContent: Alignment.Center }) {
          Row({ space: 8 }) {
            if (this.rootTab) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
              }.id('automations-header-sidebar').width(44).height(44).padding(0)
                .backgroundColor(this.colors.panel).hitTestBehavior(HitTestMode.Default)
                .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.chat_open_drawer'))
                .onClick((): void => { this.onOpenSidebar(); })
            } else {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
              }.width(44).height(44).padding(0).backgroundColor(this.colors.panel)
                .enabled(!this.model.busy || this.searchOpen || this.search.trim().length > 0)
                .hitTestBehavior(HitTestMode.Default).clickEffect(xopcClickEffect())
                .accessibilityText($r('app.string.back')).onClick((): void => { this.goBack(); })
            }
            Blank().layoutWeight(1)
            Button({ type: ButtonType.Circle }) {
              Image($r('app.media.action_filter_lines'))
                .width(20).height(20)
                .fillColor(this.filter === 'all' ? this.colors.foreground : this.colors.accent)
                .accessibilityLevel('no')
            }.id('automation-filter-button').width(44).height(44).padding(0)
              .backgroundColor(this.filter === 'all' ? this.colors.panel : this.colors.accentSoft)
              .hitTestBehavior(HitTestMode.Default).clickEffect(xopcClickEffect())
              .accessibilityText($r('app.string.automation_filter'))
              .bindMenu(this.automationFilterMenu, {
                placement: Placement.BottomRight,
                backgroundColor: this.colors.panel,
                backgroundBlurStyle: BlurStyle.NONE,
              })
          }.width('100%').height(44).hitTestBehavior(HitTestMode.None)
          Row() {
            Text(this.heading).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.height(44).alignItems(VerticalAlign.Center).justifyContent(FlexAlign.Center)
            .constraintSize({ maxWidth: '50%' }).accessibilityGroup(true).hitTestBehavior(HitTestMode.None)
        }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 8, bottom: 8 })
          .backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
      } else {
        XopcPageHeader({
          heading: this.headerFilterOptions().find((option: XopcPageTitleOption): boolean => option.key === this.filter)?.label ?? this.heading,
          selectedTitle: this.filter,
          titleOptions: this.headerFilterOptions(),
          titleMenuId: this.section + '-filter-menu',
          onSelectTitle: (key: string): void => { this.selectFilter(key); },
          backVisible: true, backEnabled: !this.model.busy || this.searchOpen || this.search.trim().length > 0,
          onBack: (): void => { this.goBack(); },
          actionId: this.section + '-create',
          actionLabel: this.createLabel(), actionIcon: $r('sys.symbol.plus'), actionTone: 'accent',
          actionEnabled: !this.model.busy, onAction: (): void => { this.openCreate(); },
        })
      }
    } else {
      Row() {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.width(44).height(44).padding(0).backgroundColor(this.colors.panel).clickEffect(xopcClickEffect())
          .hitTestBehavior(HitTestMode.Default).accessibilityText($r('app.string.back'))
          .enabled(!this.model.busy || !!this.model.openingId).onClick((): void => { this.goBack(); })
        Blank().layoutWeight(1)
        if (this.section === 'automations' && !this.model.editing && this.model.selected &&
          (this.model.selected.editable || this.model.selected.actions.includes('delete'))) {
          this.automationMore(this.model.selected, false)
        }
      }.width('100%').height(XOPC_PAGE_HEADER_HEIGHT_VP)
        .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X }).hitTestBehavior(HitTestMode.None)
    }
  }

  @Builder
  workspaceContent() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.model.error && (this.model.items.length > 0 || !!this.model.selected)) {
          Column() {
            XopcInlineBanner({
              message: userErrorMessage(this.model.error, 'collection'),
              actionLabel: !(this.section === 'tasks' && this.initialId) && !this.model.busy && !this.model.selected && !this.model.openingId && !this.model.hasMore ? $r('app.string.retry') : '',
              busy: this.model.busy,
              onAction: (): void => { void this.model.list(this.section === 'tasks' ? this.search : ''); },
            })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 })
        }
        if (this.model.selected) {
          if (this.initialTaskAction === 'status') { this.taskStatusSheet(this.model.selected) }
          else { this.detail(this.model.selected) }
          if (!this.initialTaskAction && this.section === 'tasks' && !this.model.editing && this.model.selected.taskDetail) {
            this.taskActionBar(this.model.selected)
          }
        }
        else if (this.model.openingId) { XopcBrandLoading() }
        else if (this.model.error && !this.model.items.length) {
          XopcErrorState({
            error: this.model.error,
            context: 'collection',
            onAction: (): void => {
              if (this.section === 'tasks' && this.initialId) void this.openTaskAction();
              else void this.model.list(this.section === 'tasks' ? this.search : '');
            },
          })
        }
        else if (this.section === 'tasks' && this.initialId) {
          Button($r('app.string.retry')).height(44).enabled(!this.model.busy).clickEffect(xopcClickEffect())
            .onClick((): void => { void this.openTaskAction(); })
        }
        else { this.list() }
      }.height('100%').width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
      this.header()
      if (this.section === 'automations' && !this.model.selected && !this.model.openingId) {
        Column() {
          XopcBottomActionSearchBar({
            searchLabel: this.searchLabel(),
            expanded: this.searchOpen,
            query: this.search,
            bottomInset: this.automationBottomActionBarInset(),
            hasTabBarBelow: this.rootTab,
            searchButtonId: 'automation-open-search',
            inputId: 'automation-search',
            closeButtonId: 'automation-open-search-close',
            onOpen: (): void => { this.setAutomationSearchOpen(true); },
            onChange: (text: string): void => { this.search = text; },
            onSubmit: (): void => { this.collapseSearch(); },
            onCollapse: (): void => { this.collapseSearch(); },
            onClose: (): void => { this.closeSearch(); },
            actions: (): void => { this.automationDockActions(); },
          })
        }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
      } else if (!this.rootTab && !this.model.selected && !this.model.openingId && !(this.section === 'tasks' && this.initialId)) {
        Column() {
          XopcPageBottomSearchBar({
            searchLabel: this.searchLabel(),
            expanded: this.searchOpen,
            query: this.search,
            bottomInset: this.bottomChromeInset,
            openId: this.section + '-open-search',
            inputId: this.section + '-search',
            clearId: this.section + '-search-clear',
            closeId: this.section + '-open-search-close',
            onOpen: (): void => { this.searchOpen = true; },
            onChange: (text: string): void => {
              this.search = text;
              if (this.section === 'tasks') this.scheduleTaskSearch(text);
            },
            onSubmit: (): void => {
              this.getUIContext().getFocusController().clearFocus();
              if (this.section === 'tasks') {
                this.clearSearchTimer();
                void this.model.list(this.search);
              }
            },
            onCollapse: (): void => { this.collapseSearch(); },
            onClose: (): void => { this.closeSearch(); },
          })
        }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
      }
    }.height('100%').width('100%').backgroundColor(this.colors.surface)
      .bindSheet($$this.sheetOpen, this.workspaceSheet, xopcSheetOptions('medium', {
        showClose: true,
        onDisappear: (): void => { this.agentQuery = ''; this.projectQuery = ''; },
      }))
  }

  build() {
    if (this.rootTab) {
      this.workspaceContent()
    } else {
      NavDestination() {
        this.workspaceContent()
      }.hideTitleBar(true).backgroundColor(this.colors.surface).onShown((): void => {
        if (this.section === 'automations' && !this.model.selected && !this.model.openingId) void this.model.list('');
      }).onBackPressed((): boolean => {
        if (!this.model.busy || !!this.model.openingId || (!this.model.selected && (this.searchOpen || this.search.trim().length > 0))) this.goBack();
        return true;
      })
    }
  }
}
