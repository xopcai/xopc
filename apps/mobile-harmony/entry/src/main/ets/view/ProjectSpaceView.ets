import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import { XOPC_PAGE_PADDING_X } from '../common/designTokens';
import { xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect, xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMobileRoute } from '../model/home';
import { XopcNoteIndexEntry } from '../model/note';
import { isTerminalTaskStatus } from '../common/taskManagement';
import {
  automationIsRunning,
  automationNeedsAttention,
  isCompletedOneTimeAutomation,
} from '../common/workspaceProtocol';
import { XopcWorkspaceItem } from '../model/workspace';
import { XopcSessionItem } from '../model/chat';
import { XopcProjectSpaceViewModel } from '../viewmodel/projectSpaceViewModel';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcEmptyHint,
  XopcHubRow,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcPageHeader,
  XopcPageTitleOption,
  XopcPaginationFooter,
  XopcSectionLabel,
} from './MobileComponents';
import { XopcAutomationStarters } from './AutomationIdeas';

@ComponentV2
export struct XopcProjectSpaceView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param projectId: string = '';
  @Computed get continuingTasks(): XopcWorkspaceItem[] {
    return this.model.tasks.filter((item: XopcWorkspaceItem): boolean => !isTerminalTaskStatus(item.status)).slice(0, 3);
  }
  @Event onExit: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local model: XopcProjectSpaceViewModel = new XopcProjectSpaceViewModel();
  @Local tab: string = 'overview';
  @Local menuOpen: boolean = false;
  private menuDestination: string = '';
  private shownOnce: boolean = false;

  aboutToAppear(): void { this.onProjectChange(); }
  aboutToDisappear(): void { this.model.dispose(); }
  @Monitor('projectId')
  onProjectChange(): void {
    this.tab = appSettings.pageSelection('project.' + this.projectId,
      this.tabOptions.map((option: XopcPageTitleOption): string => option.key), 'overview');
    void this.model.load(this.projectId);
  }

  private go(page: string, itemId: string = ''): void {
    const title = page === 'project-new-chat' || page === 'project-chat' ? this.model.project?.name : undefined;
    this.onNavigate({ page, itemId, projectId: this.projectId, title });
  }

  private taskStatus(status: string): ResourceStr {
    if (status === 'queued') return $r('app.string.status_queued');
    if (status === 'running') return $r('app.string.status_running');
    if (status === 'waiting_user') return $r('app.string.task_status_waiting_user');
    if (status === 'completed') return $r('app.string.task_status_completed');
    if (status === 'failed') return $r('app.string.status_failed');
    if (status === 'cancelled') return $r('app.string.status_cancelled');
    return status;
  }

  @Builder
  taskCard(item: XopcWorkspaceItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(22).fontColor([this.colors.accent])
        Column({ space: 5 }) {
          Text(item.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.taskStatus(item.displayStatus || item.status)).fontSize(12).fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(15)
    }.width('100%').padding(0).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(15)).clipShape(this.colors.cornerClip(15))
      .onClick((): void => { this.go('tasks', item.id); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder
  sessionCard(item: XopcSessionItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.message')).fontSize(21).fontColor([this.colors.accent])
        Column({ space: 4 }) {
          Text(item.displayName || item.name || item.title || $r('app.string.untitled'))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '')
            .fontSize(12).fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(15)
    }.width('100%').padding(0).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(15)).clipShape(this.colors.cornerClip(15))
      .onClick((): void => { this.go('project-chat', item.key); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder
  noteCard(item: XopcNoteIndexEntry) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.doc_text')).fontSize(22).fontColor([this.colors.accent])
        Column({ space: 5 }) {
          Text(item.title || $r('app.string.untitled')).fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(item.snippet ?? '').fontSize(12).fontColor(this.colors.secondary)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(15)
    }.width('100%').padding(0).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(15)).clipShape(this.colors.cornerClip(15))
      .onClick((): void => { this.go('notes', item.id); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  private automationStatusResource(item: XopcWorkspaceItem): Resource {
    if (automationIsRunning(item.automation)) return $r('app.string.automation_status_running');
    if (automationNeedsAttention(item.automation)) return $r('app.string.automation_status_attention');
    if (item.enabled) return $r('app.string.automation_status_active');
    if (isCompletedOneTimeAutomation(item.automation)) return $r('app.string.automation_status_completed');
    return $r('app.string.automation_status_paused');
  }

  @Builder
  automationCard(item: XopcWorkspaceItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.clock')).fontSize(22).fontColor([this.colors.accent])
        Column({ space: 5 }) {
          Text(item.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.automationStatusResource(item))
            .fontSize(12).fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }.width('100%').padding(15)
    }.width('100%').padding(0).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(15)).clipShape(this.colors.cornerClip(15))
      .onClick((): void => { this.go('automations', item.id); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  private chooseAction(page: string): void {
    this.menuDestination = page; this.menuOpen = false;
  }

  @Builder
  projectMenu() {
    Column({ space: 5 }) {
      Text(this.model.project?.name || $r('app.string.projects')).fontSize(20).fontWeight(FontWeight.Bold)
        .fontColor(this.colors.foreground).width('100%').margin({ bottom: 8 })
      XopcHubRow({ heading: $r('app.string.project_new_chat'), symbol: $r('sys.symbol.message'),
        onOpen: (): void => { this.chooseAction('project-new-chat'); } })
      XopcHubRow({ heading: $r('app.string.new_task'), symbol: $r('sys.symbol.checkmark_circle'),
        onOpen: (): void => { this.chooseAction('task-create'); } })
      XopcHubRow({ heading: $r('app.string.new_note'), symbol: $r('sys.symbol.doc'),
        onOpen: (): void => { this.chooseAction('note-create'); } })
      XopcHubRow({ heading: $r('app.string.new_automation'), symbol: $r('sys.symbol.clock'),
        onOpen: (): void => { this.chooseAction('automation-setup'); } })
      XopcHubRow({ heading: $r('app.string.project_manage'), symbol: $r('sys.symbol.folder'),
        onOpen: (): void => { this.chooseAction('project-settings'); } })
    }.width('100%').padding(18)
  }

  @Local layout: XopcLayoutState = layoutState;
  private pager: SwiperController = new SwiperController();

  private selectTab(key: string): void {
    const current = this.tabOptions.findIndex((option: XopcPageTitleOption): boolean => option.key === this.tab);
    const target = this.tabOptions.findIndex((option: XopcPageTitleOption): boolean => option.key === key);
    if (target < 0 || current === target) return;
    this.pager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, current - target));
  }

  private commitTab(index: number): void {
    const key = this.tabOptions[index]?.key;
    if (!key || this.tab === key) return;
    this.tab = key;
    appSettings.rememberPageSelection('project.' + this.projectId, key);
  }

  private tabOptions: XopcPageTitleOption[] = [
    { key: 'overview', label: $r('app.string.project_overview'), id: 'project-tab-overview' },
    { key: 'sessions', label: $r('app.string.conversations'), id: 'project-tab-sessions' },
    { key: 'tasks', label: $r('app.string.tasks'), id: 'project-tab-tasks' },
    { key: 'notes', label: $r('app.string.notes'), id: 'project-tab-notes' },
    { key: 'automations', label: $r('app.string.automations'), id: 'project-tab-automations' }
  ];

  @Builder
  private sectionPage(section: string) {
    Column() {
      if (section === 'overview' && (this.model.project?.description || this.model.project?.brief)) {
        Text(this.model.project?.description || this.model.project?.brief || '').fontSize(14).lineHeight(21)
          .fontColor(this.colors.secondary).width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 10 })
      }
      Refresh({ refreshing: this.model.loading && !!this.model.project }) {
      List({ space: 12 }) {
        if (this.model.loading && !this.model.project) {
          ListItem() { XopcListSkeleton() }
        }
        if (section === 'overview' || section === 'sessions') {
          if (section === 'overview' && this.model.sessions.length) {
            ListItem() { XopcSectionLabel({ heading: $r('app.string.conversations') }) }
          }
          if (this.model.sessionsError) {
            ListItem() { XopcInlineBanner({ message: $r('app.string.project_section_error'), actionLabel: $r('app.string.retry'), onAction: (): void => { void this.model.load(this.projectId); } }) }
          } else if (this.model.loading && !this.model.sessions.length) {
            ListItem() { XopcListSkeleton() }
          } else if (section === 'sessions' && !this.model.sessions.length) {
            ListItem() { XopcEmptyHint({ message: $r('app.string.project_no_sessions'), centered: true }) }
          }
          ForEach(section === 'overview' ? this.model.sessions.slice(0, 3) : this.model.sessions, (item: XopcSessionItem) => {
            ListItem() { this.sessionCard(item) }
          }, (item: XopcSessionItem): string => item.key)
        }
        if (section === 'overview' || section === 'tasks') {
          if (section === 'overview' && this.continuingTasks.length) {
            ListItem() { XopcSectionLabel({ heading: $r('app.string.project_continue_work') }) }
          }
          if (this.model.tasksError) {
            ListItem() { XopcInlineBanner({ message: $r('app.string.project_section_error'), actionLabel: $r('app.string.retry'), onAction: (): void => { void this.model.load(this.projectId); } }) }
          } else if (this.model.loading && !this.model.tasks.length) {
            ListItem() { XopcListSkeleton() }
          } else if (section === 'tasks' && !this.model.tasks.length) {
            ListItem() { XopcEmptyHint({ message: $r('app.string.project_no_tasks'), centered: true }) }
          }
          ForEach(section === 'overview' ? this.continuingTasks : this.model.tasks, (item: XopcWorkspaceItem) => {
            ListItem() { this.taskCard(item) }
          }, (item: XopcWorkspaceItem): string => item.id)
          if (section === 'tasks' && this.model.tasks.length < this.model.tasksTotal) {
            ListItem() {
              XopcPaginationFooter({ loadingPage: this.model.loadingTasksMore, failedPage: this.model.tasksError,
                onLoad: (): void => { void this.model.moreTasks(this.projectId); } })
            }
          }
        }
        if (section === 'notes') {
          if (this.model.notesError) {
            ListItem() { XopcInlineBanner({ message: $r('app.string.project_section_error'), actionLabel: $r('app.string.retry'), onAction: (): void => { void this.model.load(this.projectId); } }) }
          } else if (this.model.loading && !this.model.notes.length) {
            ListItem() { XopcListSkeleton() }
          } else if (!this.model.notes.length) {
            ListItem() { XopcEmptyHint({ message: $r('app.string.project_no_notes'), centered: true }) }
          }
          ForEach(this.model.notes, (item: XopcNoteIndexEntry) => {
            ListItem() { this.noteCard(item) }
          }, (item: XopcNoteIndexEntry): string => item.id)
          if (section === 'notes' && this.model.notes.length < this.model.notesTotal) {
            ListItem() {
              XopcPaginationFooter({ loadingPage: this.model.loadingNotesMore, failedPage: this.model.notesError,
                onLoad: (): void => { void this.model.moreNotes(this.projectId); } })
            }
          }
        }
        if (section === 'automations') {
          if (this.model.automationsError) {
            ListItem() { XopcInlineBanner({ message: $r('app.string.project_section_error'), actionLabel: $r('app.string.retry'), onAction: (): void => { void this.model.load(this.projectId); } }) }
          } else if (this.model.loading && !this.model.automations.length) {
            ListItem() { XopcListSkeleton() }
          } else if (this.model.project && !this.model.automations.length) {
            ListItem() {
              XopcAutomationStarters({
                projectScoped: true,
                projectId: this.projectId,
                onChoose: (prompt: string): void => {
                  this.onNavigate({ page: 'automation-setup', itemId: '', projectId: this.projectId, prompt });
                },
                onActivated: (): void => { void this.model.load(this.projectId); },
              })
            }
          }
          ForEach(this.model.automations, (item: XopcWorkspaceItem) => {
            ListItem() { this.automationCard(item) }
          }, (item: XopcWorkspaceItem): string => item.id)
        }
      }.height('100%').width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X }).scrollBar(BarState.Off)
      }.layoutWeight(1).width('100%').pullToRefresh(!this.model.loading).onRefreshing((): void => { void this.model.load(this.projectId); })
      if (this.model.project && (section === 'overview' || section === 'sessions')) {
        Button(section === 'overview' ? $r('app.string.project_chat_cta') : $r('app.string.project_new_chat'))
          .id('project-start-chat').width('100%').height(48).fontColor(this.colors.chat.onAction)
          .backgroundColor(this.colors.chat.action).clickEffect(xopcClickEffect())
          .onClick((): void => { this.go('project-new-chat'); })
      }
    }.width('100%').height('100%')
      .accessibilityLevel(section === this.tab ? 'auto' : 'no-hide-descendants')
  }

  build() {
    NavDestination() {
      Stack({ alignContent: Alignment.Top }) {
        Column() {
          if (this.model.project) {
            Text(this.model.project.name).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
              .width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 8 })
          }
          if (this.model.error) {
            Column() {
              XopcInlineBanner({
                message: $r('app.string.project_load_error'),
                actionLabel: $r('app.string.refresh'),
                busy: this.model.loading,
                onAction: (): void => { void this.model.load(this.projectId); },
              })
            }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: this.model.project ? 4 : XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 8 })
          }
          Swiper(this.pager) {
            ForEach(this.tabOptions, (option: XopcPageTitleOption) => {
              this.sectionPage(option.key)
            }, (option: XopcPageTitleOption): string => option.key)
          }.id('project-pager')
            .index(Math.max(0, this.tabOptions.findIndex((option: XopcPageTitleOption): boolean => option.key === this.tab)))
            .loop(false).indicator(false).cachedCount(1).disableSwipe(this.menuOpen)
            .duration(xopcPagerDuration(this.layout.reduceMotion))
            .onChange((index: number): void => { this.commitTab(index); })
            .width('100%').layoutWeight(1)
            .padding({ top: !this.model.project && !this.model.error ? XOPC_PAGE_HEADER_HEIGHT_VP : 0 })
        }.height('100%').width('100%')
        XopcPageHeader({ heading: this.tabOptions.find((option: XopcPageTitleOption): boolean => option.key === this.tab)?.label
          ?? $r('app.string.project_overview'), selectedTitle: this.tab, titleOptions: this.tabOptions,
          titleMenuId: 'project-tabs', onSelectTitle: (key: string): void => { this.selectTab(key); },
          backVisible: true, onBack: this.onExit, actionLabel: $r('app.string.project_add_item'), actionIcon: $r('sys.symbol.plus'),
          actionTone: 'accent', onAction: (): void => { this.menuOpen = true; } })
      }.height('100%').width('100%').backgroundColor(this.colors.surface)
        .bindSheet($$this.menuOpen, this.projectMenu, xopcSheetOptions('medium', {
          height: 455,
          onDisappear: (): void => {
            const page = this.menuDestination; this.menuDestination = '';
            if (page) this.go(page, page === 'project-settings' ? this.projectId : '');
          },
        }))
    }.hideTitleBar(true).backgroundColor(this.colors.surface)
      .onShown((): void => {
        if (this.shownOnce) void this.model.load(this.projectId);
        else this.shownOnce = true;
      })
      .onBackPressed((): boolean => { this.onExit(); return true; })
  }
}
