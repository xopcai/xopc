import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, xopcBackIcon } from '../common/designTokens';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import {
  XOPC_MOTION_STANDARD_MS,
  xopcClickEffect,
  xopcStandardCurve,
  xopcWithMotion,
} from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import {
  automationCronLabel,
  automationFrequencyCategory,
  automationIsRunning,
  automationMatchesSearch,
  automationNeedsAttention,
  formatAutomationTimestamp,
  isCompletedOneTimeAutomation,
  isSystemManagedAutomation,
  sanitizeAutomationPreview,
} from '../common/workspaceProtocol';
import { XopcMobileRoute } from '../model/home';
import { XopcWorkspaceItem } from '../model/workspace';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcAutomationStarters } from './AutomationIdeas';
import {
  XOPC_BOTTOM_SEARCH_CLEARANCE_VP,
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcActiveSearchChip,
  XopcBottomActionSearchBar,
  xopcBottomDockInset,
  XopcDockCreateButton,
  XopcEmptyHint,
  XopcErrorState,
  XopcInlineBanner,
  XopcListSkeleton,
} from './MobileComponents';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';

interface AutomationFilterOption {
  key: 'all' | 'running' | 'attention' | 'paused';
  testId: string;
  label: Resource;
}

const AUTOMATION_FILTER_OPTIONS: AutomationFilterOption[] = [
  { key: 'all', testId: 'automation-filter-all', label: $r('app.string.automation_filter_all') },
  { key: 'running', testId: 'automation-filter-running', label: $r('app.string.automation_filter_running') },
  { key: 'attention', testId: 'automation-filter-attention', label: $r('app.string.automation_filter_attention') },
  { key: 'paused', testId: 'automation-filter-paused', label: $r('app.string.automation_filter_paused') },
];

@ComponentV2
export struct XopcAutomationsTabView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param rootTab: boolean = false;
  @Param activePage: boolean = true;
  @Param scrollTopRevision: number = 0;
  @Param refreshRevision: number = 0;
  @Param searchDismissToken: number = 0;
  @Param bottomChromeInset: number = 0;
  @Param projectId: string = '';
  @Event onExit: () => void = (): void => {};
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onSearchOpenChange: (open: boolean) => void = (_open: boolean): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  @Local items: XopcWorkspaceItem[] = [];
  @Local ideasRefreshRevision: number = 0;
  @Local loading: boolean = false;
  @Local refreshing: boolean = false;
  @Local busy: boolean = false;
  @Local error: string = '';
  @Local search: string = '';
  @Local searchOpen: boolean = false;
  @Local filter: string = 'all';

  private repository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private listScroller: Scroller = new Scroller();
  private generation: number = 0;
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
    const stored = appSettings.pageSelection('automation-filter', ['all', 'running', 'attention', 'paused', 'primary', 'secondary'], 'all');
    this.filter = stored === 'primary' ? 'running' : stored === 'secondary' ? 'paused' : stored;
    if (this.rootTab) {
      this.onBackHandler((): boolean => this.handleRootBack());
    }
    const cached = this.repository.cachedList('automations');
    if (cached) {
      this.items = cached.items.filter((item: XopcWorkspaceItem): boolean => !isSystemManagedAutomation(item.automation));
    }
    void this.load(false);
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.generation++;
    if (this.searchOpen) this.onSearchOpenChange(false);
    if (this.rootTab) this.onBackHandler();
  }

  @Monitor('refreshRevision')
  onRefreshRevisionChange(): void {
    if (this.refreshRevision > 0 && !this.disposed) {
      void this.load(false);
    }
  }

  @Monitor('searchDismissToken')
  onSearchDismissTokenChange(): void {
    if (this.searchDismissToken > 0 && this.searchOpen) {
      this.getUIContext().getFocusController().clearFocus();
      this.searchOpen = false;
      this.onSearchOpenChange(false);
    }
  }

  @Monitor('activePage')
  onActivePageChange(): void {
    if (!this.activePage && this.searchOpen) {
      this.getUIContext().getFocusController().clearFocus();
      this.searchOpen = false;
      this.onSearchOpenChange(false);
    }
    if (this.rootTab && this.activePage) {
      void this.load(false);
    }
  }

  @Monitor('scrollTopRevision')
  onScrollTopRevision(): void {
    if (this.scrollTopRevision > 0) {
      this.listScroller.scrollEdge(Edge.Top);
    }
  }

  private handleRootBack(): boolean {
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

  private setSearchOpen(open: boolean): void {
    if (this.searchOpen === open) return;
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.searchOpen = open;
      this.onSearchOpenChange(open);
    }, undefined, this.layout.reduceMotion);
  }

  private collapseSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    if (!this.search.trim()) {
      this.search = '';
    }
    this.setSearchOpen(false);
  }

  private closeSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.search = '';
    this.setSearchOpen(false);
  }

  private bottomDockInset(): number {
    return xopcBottomDockInset(this.rootTab, this.searchOpen, this.bottomChromeInset);
  }

  private async load(pullToRefresh: boolean): Promise<void> {
    if (this.disposed || (this.loading && !pullToRefresh)) return;
    const generation = ++this.generation;
    this.loading = true;
    if (pullToRefresh) this.refreshing = true;
    this.error = '';
    try {
      const page = await this.repository.list('automations', '');
      if (generation !== this.generation || this.disposed) return;
      this.items = page.items.filter((item: XopcWorkspaceItem): boolean => !isSystemManagedAutomation(item.automation));
      this.ideasRefreshRevision += 1;
    } catch (error) {
      if (generation === this.generation && !this.disposed) this.error = (error as Error).message;
    } finally {
      if (generation === this.generation && !this.disposed) {
        this.loading = false;
        this.refreshing = false;
      }
    }
  }

  private selectFilter(key: string): void {
    this.filter = key;
    appSettings.rememberPageSelection('automation-filter', key);
  }

  private clearFilters(): void {
    this.selectFilter('all');
    if (this.searchOpen || this.search.trim().length > 0) this.closeSearch();
  }

  private matchesFilter(item: XopcWorkspaceItem, key: string = this.filter, applySearch: boolean = true): boolean {
    if (applySearch && !automationMatchesSearch(item, this.search)) return false;
    if (key === 'all') return true;
    if (key === 'attention') return automationNeedsAttention(item.automation);
    if (key === 'running') return item.enabled === true && !automationNeedsAttention(item.automation);
    if (key === 'paused') return item.enabled !== true && !isCompletedOneTimeAutomation(item.automation);
    return true;
  }

  private filterCount(key: string): number {
    return this.items.filter((item: XopcWorkspaceItem): boolean => this.matchesFilter(item, key, false)).length;
  }

  private filteredItems(): XopcWorkspaceItem[] {
    return this.items.filter((item: XopcWorkspaceItem): boolean => this.matchesFilter(item, this.filter, true));
  }

  private openCreate(prompt: string = ''): void {
    if (this.busy) return;
    if (this.searchOpen) this.collapseSearch();
    this.onNavigate({ page: 'automation-setup', itemId: '', projectId: this.projectId, prompt });
  }

  private openThread(item: XopcWorkspaceItem, openControlSheet: boolean = false): void {
    if (this.searchOpen) this.collapseSearch();
    this.onNavigate({ page: 'automations', itemId: item.id, openControlSheet });
  }

  private async runNow(item: XopcWorkspaceItem): Promise<void> {
    if (this.busy || !item.actions.includes('run')) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.startAutomation(item.id, this.repository.uuid());
      if (this.disposed) return;
      xopcToast(this.getUIContext(), $r('app.string.automation_run_started'));
      this.openThread(item, false);
    } catch (error) {
      if (!this.disposed) this.error = (error as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async toggleAutomation(item: XopcWorkspaceItem): Promise<void> {
    const action = item.enabled ? 'pause' : 'resume';
    if (this.busy || !item.actions.includes(action)) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.action('automations', item, action, '', this.repository.uuid());
      if (this.disposed) return;
      xopcToast(this.getUIContext(), item.enabled ? $r('app.string.automation_paused_toast') : $r('app.string.automation_resumed_toast'));
      await this.load(false);
    } catch (error) {
      if (!this.disposed) this.error = (error as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async deleteAutomation(item: XopcWorkspaceItem): Promise<void> {
    if (this.busy || !item.actions.includes('delete')) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.automation_delete_task'),
      message: $r('app.string.automation_delete_confirm', item.title || ''),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed || this.disposed) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.action('automations', item, 'delete', '', this.repository.uuid());
      if (this.disposed) return;
      await this.load(false);
    } catch (error) {
      if (!this.disposed) this.error = (error as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private cardPreview(item: XopcWorkspaceItem): string {
    return sanitizeAutomationPreview(item.automation?.description, item.automation?.action.instruction ?? item.body);
  }

  private resolveString(res: Resource): string {
    try {
      return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
    } catch (_err) {
      return '';
    }
  }

  private frequencyBadgeLabel(item: XopcWorkspaceItem): Resource {
    if (!item.automation) return $r('app.string.automation_freq_custom');
    const category = automationFrequencyCategory(item.automation);
    if (category === 'daily') return $r('app.string.automation_freq_daily');
    if (category === 'weekly') return $r('app.string.automation_freq_weekly');
    if (category === 'workdays') return $r('app.string.automation_freq_workdays');
    if (category === 'monthly') return $r('app.string.automation_freq_monthly');
    if (category === 'once') return $r('app.string.automation_freq_once');
    return $r('app.string.automation_freq_custom');
  }

  private scheduleText(item: XopcWorkspaceItem): string {
    const schedule = item.automation?.trigger.schedule;
    const expression = item.cron ?? '';
    if (!expression) {
      if (schedule?.kind === 'once' && schedule.at) {
        const time = formatAutomationTimestamp(Date.parse(schedule.at));
        return time ? this.resolveFormatted($r('app.string.automation_once_at'), time) : this.resolveString($r('app.string.automation_custom_schedule'));
      }
      if (schedule?.kind === 'interval' && schedule.everyMs) {
        if (schedule.everyMs % 3600000 === 0) return this.resolveFormattedNum($r('app.string.automation_every_hours'), schedule.everyMs / 3600000);
        if (schedule.everyMs % 60000 === 0) return this.resolveFormattedNum($r('app.string.automation_every_minutes'), schedule.everyMs / 60000);
        return this.resolveString($r('app.string.automation_custom_schedule'));
      }
      return item.automation?.trigger.kind === 'manual'
        ? this.resolveString($r('app.string.manual_trigger'))
        : this.resolveString($r('app.string.automation_custom_schedule'));
    }
    const summary = automationCronLabel(expression);
    const time = summary.time ?? '';
    const value = summary.value ?? 0;
    if (summary.cadence === 'daily') return this.resolveFormatted($r('app.string.automation_daily_at'), time);
    if (summary.cadence === 'workdays') return this.resolveFormatted($r('app.string.automation_workday_at'), time);
    if (summary.cadence === 'weekday') {
      const weekdays: Resource[] = [
        $r('app.string.automation_weekday_sun'), $r('app.string.automation_weekday_mon'),
        $r('app.string.automation_weekday_tue'), $r('app.string.automation_weekday_wed'),
        $r('app.string.automation_weekday_thu'), $r('app.string.automation_weekday_fri'),
        $r('app.string.automation_weekday_sat'),
      ];
      const day = this.resolveString(weekdays[value]);
      return this.resolveFormattedTwo($r('app.string.automation_weekly_at'), day, time);
    }
    if (summary.cadence === 'monthly') return this.resolveFormattedNumStr($r('app.string.automation_monthly_at'), value, time);
    if (summary.cadence === 'minutes') return this.resolveFormattedNum($r('app.string.automation_every_minutes'), value);
    if (summary.cadence === 'hours') return this.resolveFormattedNum($r('app.string.automation_every_hours'), value);
    return this.resolveString($r('app.string.automation_custom_schedule'));
  }

  private resolveFormatted(res: Resource, arg: string): string {
    return this.resolveString(res).replace('%s', arg);
  }

  private resolveFormattedNum(res: Resource, value: number): string {
    return this.resolveString(res).replace('%d', value.toString());
  }

  private resolveFormattedTwo(res: Resource, first: string, second: string): string {
    return this.resolveString(res).replace('%s', first).replace('%s', second);
  }

  private resolveFormattedNumStr(res: Resource, num: number, str: string): string {
    return this.resolveString(res).replace('%d', num.toString()).replace('%s', str);
  }

  private footerScheduleLine(item: XopcWorkspaceItem): string {
    const base = this.scheduleText(item);
    const nextRun = item.enabled ? formatAutomationTimestamp(item.automation?.state?.nextRunAtMs) : '';
    return nextRun ? `${base} · ${nextRun}` : base;
  }

  @Builder
  filterMenu() {
    Column({ space: 2 }) {
      ForEach(AUTOMATION_FILTER_OPTIONS, (option: AutomationFilterOption): void => {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 10 }) {
            Row() {
              if (this.filter === option.key) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(15)
                  .fontColor([this.colors.accent])
                  .accessibilityLevel('no')
              }
            }.width(18).height(20).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
            Text(option.label)
              .fontSize(15)
              .fontWeight(this.filter === option.key ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .layoutWeight(1)
            Text(this.filterCount(option.key).toString())
              .fontSize(13)
              .fontColor(this.colors.tertiary)
          }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .alignItems(VerticalAlign.Center)
        }
          .id(option.testId)
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .accessibilitySelected(this.filter === option.key)
          .onClick((): void => { this.selectFilter(option.key); })
      }, (option: AutomationFilterOption): string => option.key)
    }
      .id('automation-filter-menu')
      .width(204)
      .padding({ top: 6, bottom: 6 })
      .borderRadius(this.colors.corner(18))
      .backgroundColor(this.colors.panel)
  }

  @Builder
  cardMenu(item: XopcWorkspaceItem) {
    Menu() {
      if (item.actions.includes('run')) {
        MenuItem({ content: $r('app.string.run_now') })
          .id('automation-menu-run')
          .contentFontColor(this.colors.foreground)
          .onClick((): void => { void this.runNow(item); })
      }
      MenuItem({ content: $r('app.string.edit_automation') })
        .id('automation-menu-edit')
        .contentFontColor(this.colors.foreground)
        .onClick((): void => { this.openThread(item, true); })
      if (item.actions.includes('pause') || item.actions.includes('resume')) {
        MenuItem({ content: item.enabled ? $r('app.string.pause') : $r('app.string.resume') })
          .id('automation-menu-toggle')
          .contentFontColor(this.colors.foreground)
          .onClick((): void => { void this.toggleAutomation(item); })
      }
      if (item.actions.includes('delete')) {
        MenuItem({ content: $r('app.string.delete') })
          .id('automation-menu-delete')
          .contentFontColor(this.colors.danger)
          .onClick((): void => { void this.deleteAutomation(item); })
      }
    }.width(196).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.panel)
  }

  @Builder
  taskCard(item: XopcWorkspaceItem) {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(this.frequencyBadgeLabel(item))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(item.enabled ? this.colors.accent : this.colors.secondary)
          .maxLines(1)
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          Column({ space: 3 }) {
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.tertiary)
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.tertiary)
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.tertiary)
          }
        }
          .id('automation-card-menu-' + item.id)
          .width(28)
          .height(24)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .responseRegion({ x: -8, y: -10, width: 44, height: 44 })
          .accessibilityText($r('app.string.more'))
          .enabled(!this.busy)
          .bindMenu(this.cardMenu(item), {
            placement: Placement.BottomRight,
            backgroundColor: this.colors.panel,
            backgroundBlurStyle: BlurStyle.NONE,
          })
      }.width('100%').alignItems(VerticalAlign.Center)

      Text(item.title || $r('app.string.untitled'))
        .fontSize(16)
        .lineHeight(22)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground)
        .width('100%')
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ top: 4 })

      if (this.cardPreview(item).length > 0) {
        Text(this.cardPreview(item))
          .fontSize(13.5)
          .lineHeight(20)
          .fontColor(this.colors.secondary)
          .width('100%')
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 6 })
      }

      Column() {}
        .width('100%')
        .height(1)
        .backgroundColor(this.colors.border)
        .opacity(0.6)
        .margin({ top: 12, bottom: 9 })

      Row({ space: 8 }) {
        Text(this.footerScheduleLine(item))
          .fontSize(12.5)
          .fontColor(this.colors.tertiary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (automationIsRunning(item.automation)) {
          Text($r('app.string.automation_status_running'))
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .maxLines(1)
        } else if (automationNeedsAttention(item.automation)) {
          Row({ space: 5 }) {
            Column() {}.width(6).height(6).borderRadius(3).backgroundColor(this.colors.danger).accessibilityLevel('no')
            Text($r('app.string.automation_status_attention'))
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
              .maxLines(1)
          }.alignItems(VerticalAlign.Center)
        } else if (item.enabled) {
          Text($r('app.string.automation_status_active'))
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.tertiary)
            .maxLines(1)
        } else if (isCompletedOneTimeAutomation(item.automation)) {
          Text($r('app.string.automation_status_completed'))
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.tertiary)
            .maxLines(1)
        } else {
          Text($r('app.string.automation_status_paused'))
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.tertiary)
            .maxLines(1)
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }
      .id('automation-' + item.id)
      .width('100%')
      .padding({ left: 17, right: 17, top: 14, bottom: 13 })
      .alignItems(HorizontalAlign.Start)
      .backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(20))
      .clipShape(this.colors.cornerClip(20))
      .clickEffect(xopcClickEffect())
      .onClick((): void => { this.openThread(item, false); }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }

  @Builder
  automationDockActions() {
    Row() {
      XopcDockCreateButton({
        label: $r('app.string.automation_new_short'),
        accessibleLabel: $r('app.string.new_automation'),
        available: !this.busy,
        onCreate: (): void => { this.openCreate(); },
      }).id('automation-create')
    }.id('automation-capture-actions').height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  @Builder
  header() {
    Stack({ alignContent: Alignment.Center }) {
      Row({ space: 8 }) {
        if (this.rootTab) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
          }
            .id('automations-header-sidebar')
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.chat_open_drawer'))
            .onClick((): void => { this.onOpenSidebar(); })
        } else {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
          }
            .id('automations-header-back')
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.back'))
            .onClick((): void => { this.onExit(); })
        }
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          Image($r('app.media.action_filter_lines'))
            .width(19)
            .height(19)
            .fillColor(this.filter === 'all' ? this.colors.foreground : this.colors.accent)
            .accessibilityLevel('no')
        }
          .id('automation-filter-button')
          .width(44)
          .height(44)
          .padding(0)
          .backgroundColor(this.filter === 'all' ? this.colors.panel : this.colors.accentSoft)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.automation_filter'))
          .bindMenu(this.filterMenu, {
            placement: Placement.BottomRight,
            backgroundColor: this.colors.panel,
            backgroundBlurStyle: BlurStyle.NONE,
            onAppear: (): void => {
              if (this.searchOpen) {
                this.collapseSearch();
              }
            },
          })
      }.width('100%').height(44).hitTestBehavior(HitTestMode.None)

      Row() {
        Text($r('app.string.automations'))
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
        .height(44)
        .padding({ left: 16, right: 16 })
        .borderRadius(22)
        .backgroundColor(this.colors.panel)
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center)
        .constraintSize({ maxWidth: '48%' })
        .accessibilityGroup(true)
        .hitTestBehavior(HitTestMode.None)
    }
      .width('100%')
      .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  content() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.error && this.items.length > 0) {
          Column() {
            XopcInlineBanner({
              message: userErrorMessage(this.error, 'collection'),
              actionLabel: !this.loading ? $r('app.string.retry') : '',
              busy: this.loading,
              onAction: (): void => { void this.load(false); },
            })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 8 })
        }
        if (this.error && !this.items.length && !this.loading) {
          Column() {
            XopcErrorState({
              error: this.error,
              context: 'collection',
              onAction: (): void => { void this.load(false); },
            })
          }.width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
        } else {
          Refresh({ refreshing: this.refreshing }) {
            List({ space: 12, scroller: this.listScroller }) {
              if (!this.searchOpen && this.search.trim().length > 0) {
                ListItem() {
                  Row() {
                    XopcActiveSearchChip({
                      query: this.search.trim(),
                      chipId: 'automation-active-search-chip',
                      clearId: 'automation-active-search-clear',
                      onEdit: (): void => { this.setSearchOpen(true); },
                      onClear: (): void => { this.search = ''; },
                    })
                  }.width('100%').padding({ bottom: 4 })
                }
              }
              if (this.loading && !this.items.length) {
                ListItem() { XopcListSkeleton() }
              }
              ForEach(this.filteredItems(), (item: XopcWorkspaceItem) => {
                ListItem() { this.taskCard(item) }
              }, (item: XopcWorkspaceItem): string => item.id + ':' + item.version + ':' + item.status + ':' + (item.automation?.state?.lastRunStatus ?? '') + ':' + (item.automation?.state?.runningRunId ?? ''))
              if (!this.loading && !this.error && this.filteredItems().length === 0) {
                if (this.filter !== 'all' || this.search.trim().length > 0) {
                  ListItem() {
                    XopcEmptyHint({
                      message: $r('app.string.workspace_no_matches'),
                      centered: true,
                      actionLabel: $r('app.string.clear_filters'),
                      onAction: (): void => { this.clearFilters(); },
                    })
                  }
                } else {
                  ListItem() {
                    Column({ space: 8 }) {
                      Row() {
                        SymbolGlyph($r('sys.symbol.clock'))
                          .fontSize(24)
                          .fontColor([this.colors.secondary])
                          .accessibilityLevel('no')
                      }
                        .width(50)
                        .height(50)
                        .justifyContent(FlexAlign.Center)
                        .borderRadius(this.colors.corner(16))
                        .backgroundColor(this.colors.panel)
                      Text($r('app.string.automation_empty_title'))
                        .fontSize(16)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground)
                        .textAlign(TextAlign.Center)
                      Text($r('app.string.automation_empty_desc'))
                        .fontSize(13)
                        .lineHeight(19)
                        .fontColor(this.colors.secondary)
                        .textAlign(TextAlign.Center)
                        .constraintSize({ maxWidth: 268 })
                    }
                      .id('automation-empty-state')
                      .width('100%')
                      .padding({ top: 32, bottom: 16, left: 16, right: 16 })
                      .alignItems(HorizontalAlign.Center)
                  }
                }
              }
              if (!this.loading && this.search.trim().length === 0 && (this.filter === 'all' || this.filteredItems().length > 0)) {
                ListItem() {
                  Column() {
                    XopcAutomationStarters({
                      projectScoped: !!this.projectId,
                      projectId: this.projectId,
                      refreshRevision: this.ideasRefreshRevision,
                      onChoose: (prompt: string): void => { this.openCreate(prompt); },
                      onActivated: (): void => { void this.load(true); },
                    })
                  }.width('100%').padding({ top: this.filteredItems().length > 0 ? 8 : 4 })
                }
              }
            }
              .id('automations-list')
              .width('100%')
              .height('100%')
              .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X })
              .contentStartOffset(this.error && this.items.length > 0 ? 4 : XOPC_PAGE_HEADER_HEIGHT_VP + 4)
              .contentEndOffset(XOPC_BOTTOM_SEARCH_CLEARANCE_VP + this.bottomDockInset())
              .scrollBar(BarState.Off)
          }
            .layoutWeight(1)
            .width('100%')
            .pullToRefresh(!this.loading)
            .onRefreshing((): void => { void this.load(true); })
        }
      }.width('100%').height('100%')

      this.header()

      Column() {
        XopcBottomActionSearchBar({
          searchLabel: $r('app.string.search_automations'),
          expanded: this.searchOpen,
          query: this.search,
          bottomInset: this.bottomDockInset(),
          hasTabBarBelow: this.rootTab,
          searchButtonId: 'automation-open-search',
          inputId: 'automation-search',
          clearId: 'automation-search-clear',
          closeButtonId: 'automation-open-search-close',
          onOpen: (): void => { this.setSearchOpen(true); },
          onChange: (text: string): void => { this.search = text; },
          onCollapse: (): void => { this.collapseSearch(); },
          onClose: (): void => { this.closeSearch(); },
          actions: (): void => { this.automationDockActions(); },
        })
      }
        .width('100%')
        .position({ x: 0, y: '100%' })
        .markAnchor({ x: 0, y: '100%' })
        .hitTestBehavior(HitTestMode.None)
    }
      .id('automations-tab-root')
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.surface)
  }

  build() {
    if (this.rootTab) {
      this.content()
    } else {
      NavDestination() {
        this.content()
      }
        .hideTitleBar(true)
        .backgroundColor(this.colors.surface)
        .onShown((): void => { void this.load(false); })
        .onBackPressed((): boolean => {
          if (this.searchOpen || this.search.trim().length > 0) {
            this.closeSearch();
            return true;
          }
          this.onExit();
          return true;
        })
    }
  }
}
