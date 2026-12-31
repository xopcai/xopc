import { common } from '@kit.AbilityKit';
import {
  applyBottomTabDrop,
  evaluateBottomTabDrop,
  installedSpaceExtensionIds,
  MAX_MOBILE_PINNED_SPACES,
  pinSpaceToLayout,
  unpinSpaceFromLayout,
  XopcBottomTabEditorRequest,
} from '../common/bottomTabLayoutEditor';
import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { XOPC_PAGE_PADDING_X, xopcMoreIcon } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { pinnedSpaceTabId, XopcMobileTab } from '../common/mobileTabNavigation';
import { XOPC_MOTION_STANDARD_MS, xopcClickEffect, xopcStandardCurve, xopcWithMotion } from '../common/motionTokens';
import { resolveMobileTabLayout } from '../common/spaceScheduleResolver';
import {
  createEmptySpacesLayout,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
  XopcStoreAppItem,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { gatewaySession } from '../service/gatewaySession';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { createHarmonySpaceBundleCache, XopcPersistentSpaceRecordsStore } from '../service/spaceBundleCache';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcActiveSearchChip,
  XopcBottomActionSearchBar,
  xopcBottomDockInset,
  XopcDockCreateButton,
  XopcEmptyHint,
  XopcPageHeader,
} from './MobileComponents';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import { XopcSpaceBlueprintImportResponse } from '../common/spaceShareModels';
import { XopcRectBox, XopcSpaceDragDropDock, XopcSpaceDragPreviewPill } from './SpaceDragDropDock';
import { XopcSpaceRemixImportSheet } from './SpaceRemixImportSheet';

interface InspirationChip {
  label: string;
  prompt: string;
}

interface SpaceRowPair {
  key: string;
  left: XopcSpaceSummary;
  right?: XopcSpaceSummary;
}

interface StatusPresentation {
  label: string;
  tone: 'accent' | 'success' | 'warning' | 'danger' | 'neutral';
}

const INSPIRATION_CHIPS: InspirationChip[] = [
  {
    label: '晨间简报',
    prompt: '帮我创建一个可安装的自定义应用「晨间简报」：顶部显示今日问候与完成进度，列出今日最重要的 3 件事并支持离线一键勾选。',
  },
  {
    label: '订阅账单',
    prompt: '帮我创建一个可安装的自定义应用「订阅账单」：记录我的月度/年度订阅服务、金额和续费日，自动汇总月支出并提醒即将扣费项。',
  },
  {
    label: '习惯热力图',
    prompt: '帮我创建一个可安装的自定义应用「习惯打卡」：每天一键打卡核心微习惯，展示连胜天数和最近 7 天热力点。',
  },
  {
    label: '专注复盘',
    prompt: '帮我创建一个可安装的自定义应用「每日复盘」：记录今日 3 件收获、情绪打分和明日计划，支持按天翻阅。',
  },
  {
    label: '阅读摘录',
    prompt: '帮我创建一个可安装的自定义应用「阅读摘录」：收集文章和书摘，按待读、在读、已读分类筛选。',
  },
];

const FALLBACK_TONES: string[] = ['blue', 'mint', 'purple', 'coral', 'amber'];

@ComponentV2
export struct XopcSpacesHubView {
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Param initialRemixUrl: string = '';
  @Param rootTab: boolean = false;
  @Param bottomChromeInset: number = 0;
  @Event onBack: () => void = (): void => {};
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onSearchOpenChange: (open: boolean) => void = (_open: boolean): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onRefresh: () => void = (): void => {};
  @Event onOpenSpace: (space: XopcSpaceSummary) => void = (_space: XopcSpaceSummary): void => {};
  @Event onCreateViaChat: (prompt: string) => void = (_prompt: string): void => {};
  @Event onApplyLayout: (layout: XopcSpacesLayout) => Promise<void> = async (_layout: XopcSpacesLayout): Promise<void> => {};
  @Event onOpenTabEditor: (request: XopcBottomTabEditorRequest) => void = (_req: XopcBottomTabEditorRequest): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local searchOpen: boolean = false;
  @Local searchQuery: string = '';
  @Local busy: boolean = false;
  @Local showRemixImport: boolean = false;
  @Local remixInitialUrl: string = '';
  @Local statusMessage: string = '';
  @Local storeApps: XopcStoreAppItem[] = [];
  @Local storeLoading: boolean = false;
  @Local selectedCategory: string = 'all';
  @Local installingPackages: string[] = [];
  @Local draggedSpace: XopcSpaceSummary | null = null;
  @Local dragGlobalX: number = 0;
  @Local dragGlobalY: number = 0;
  @Local hoveredTab: XopcMobileTab | '' = '';
  @Local hoveringUnpinZone: boolean = false;
  @Local undoToastText: string = '';
  @Local undoPreviousLayout: XopcSpacesLayout | null = null;

  private rootGlobalX: number = 0;
  private rootGlobalY: number = 0;
  private slotAreas: Map<XopcMobileTab, XopcRectBox> = new Map<XopcMobileTab, XopcRectBox>();
  private unpinZoneArea: XopcRectBox | null = null;
  private undoTimerId: number = -1;
  private editorTokenCounter: number = 1;

  private isInstalling(packageName: string): boolean {
    return this.installingPackages.includes(packageName);
  }

  private markInstalling(packageName: string): void {
    if (!this.installingPackages.includes(packageName)) {
      this.installingPackages = [...this.installingPackages, packageName];
    }
  }

  private unmarkInstalling(packageName: string): void {
    this.installingPackages = this.installingPackages.filter((name: string): boolean => name !== packageName);
  }

  aboutToAppear(): void {
    this.onBackHandler((): boolean => this.handleBack());
    void this.loadStoreApps();
    if (this.initialRemixUrl.trim().length > 0) {
      this.remixInitialUrl = this.initialRemixUrl.trim();
      this.showRemixImport = true;
    }
  }

  aboutToDisappear(): void {
    if (this.undoTimerId >= 0) {
      clearTimeout(this.undoTimerId);
      this.undoTimerId = -1;
    }
    if (this.searchOpen) this.onSearchOpenChange(false);
    this.onBackHandler();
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
    if (!this.searchQuery.trim()) this.searchQuery = '';
    this.setSearchOpen(false);
  }

  private closeSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.searchQuery = '';
    this.setSearchOpen(false);
  }

  private handleBack(): boolean {
    if (this.searchOpen || this.searchQuery.trim().length > 0) {
      this.closeSearch();
      return true;
    }
    return false;
  }

  private bottomActionBarInset(): number {
    return xopcBottomDockInset(this.rootTab, this.searchOpen, this.bottomChromeInset);
  }

  private matchesSearch(values: Array<string | undefined>): boolean {
    const query = this.searchQuery.trim().toLowerCase();
    if (!query) return true;
    return values.some((value: string | undefined): boolean => (value ?? '').toLowerCase().includes(query));
  }

  private filteredSpaces(): XopcSpaceSummary[] {
    if (!this.searchQuery.trim()) return this.spaces;
    return this.spaces.filter((space: XopcSpaceSummary): boolean =>
      this.matchesSearch([space.name, space.description, space.extensionId, space.storePackageName]));
  }

  private createAppChatPrompt(): string {
    return appSettings.effectiveLanguage().startsWith('zh')
      ? '帮我创建一个可安装的自定义应用，先问我想做什么。'
      : 'Help me create an installable custom app. Ask what it should do.';
  }

  private async loadStoreApps(): Promise<void> {
    if (this.storeLoading) return;
    this.storeLoading = true;
    try {
      this.storeApps = await spacesRepository.listStoreApps();
    } catch (_err) {
      // Offline / unreachable store degrades quietly while local apps and chat creation remain available.
    }
    this.storeLoading = false;
  }

  private friendlyError(prefix: string, err: Object): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('HTTP_500') || raw.includes('500')) {
      return prefix + '，请稍后重试或检查网关服务状态';
    }
    if (raw.includes('HTTP_401') || raw.includes('HTTP_403')) {
      return prefix + '，当前设备权限不足或登录已失效';
    }
    if (raw.includes('network') || raw.includes('Network') || raw.includes('timeout')) {
      return prefix + '，请检查网络连接后重试';
    }
    return prefix + '：' + raw;
  }

  private async installFromStore(item: XopcStoreAppItem): Promise<void> {
    if (this.isInstalling(item.name)) return;
    this.markInstalling(item.name);
    this.statusMessage = '';
    try {
      await spacesRepository.installStoreApp(item.name);
      this.onRefresh();
      await this.loadStoreApps();
    } catch (err) {
      this.statusMessage = this.friendlyError('安装应用失败', err as Object);
    }
    this.unmarkInstalling(item.name);
  }

  private async upgradeInstalled(item: XopcStoreAppItem): Promise<void> {
    if (!item.installedAppId || this.isInstalling(item.name)) return;
    this.markInstalling(item.name);
    this.statusMessage = '';
    try {
      await spacesRepository.upgradeStoreApp(item.installedAppId);
      this.onRefresh();
      await this.loadStoreApps();
    } catch (err) {
      this.statusMessage = this.friendlyError('升级应用失败', err as Object);
    }
    this.unmarkInstalling(item.name);
  }

  private isPinned(extensionId: string): boolean {
    return this.spacesLayout.mobilePins.some(
      (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === extensionId,
    );
  }

  private activePinnedCount(): number {
    const installedSet = new Set<string>(installedSpaceExtensionIds(this.spaces));
    let count = 0;
    for (const pin of this.spacesLayout.mobilePins) {
      if (installedSet.has(pin.extensionId)) count++;
    }
    return count;
  }

  private spaceLabelsMap(): Record<string, string> {
    const labels: Record<string, string> = {};
    for (const item of this.spaces) {
      labels[item.extensionId] = item.name || item.extensionId;
    }
    return labels;
  }

  private visibleDockTabs(): XopcMobileTab[] {
    return resolveMobileTabLayout(this.spacesLayout, installedSpaceExtensionIds(this.spaces)).visibleBottomTabs;
  }

  private openEditor(initialSelectedTab?: XopcMobileTab, pendingExtensionId?: string): void {
    this.editorTokenCounter++;
    this.onOpenTabEditor({
      token: this.editorTokenCounter,
      initialSelectedTab,
      pendingExtensionId,
    });
  }

  private async applyLayoutWithFeedback(nextLayout: XopcSpacesLayout, toast: string): Promise<void> {
    if (this.busy) return;
    const previous = this.spacesLayout;
    this.busy = true;
    this.statusMessage = '';
    try {
      await this.onApplyLayout(nextLayout);
      if (toast.length > 0) {
        if (this.undoTimerId >= 0) {
          clearTimeout(this.undoTimerId);
          this.undoTimerId = -1;
        }
        this.undoPreviousLayout = previous;
        this.undoToastText = toast;
        this.undoTimerId = setTimeout((): void => {
          this.undoToastText = '';
          this.undoPreviousLayout = null;
          this.undoTimerId = -1;
        }, 4000) as number;
      }
    } catch (err) {
      this.statusMessage = this.friendlyError('更新底栏固定失败', err as Object);
    }
    this.busy = false;
  }

  private updateDragHover(globalX: number, globalY: number, space: XopcSpaceSummary): void {
    const isPinned = this.isPinned(space.extensionId);
    const unpin = this.unpinZoneArea;
    if (
      isPinned &&
      unpin &&
      globalX >= unpin.left - 16 &&
      globalX <= unpin.right + 16 &&
      globalY >= unpin.top - 16 &&
      globalY <= unpin.bottom + 16
    ) {
      this.hoveringUnpinZone = true;
      this.hoveredTab = '';
      return;
    }
    this.hoveringUnpinZone = false;
    let matched: XopcMobileTab | '' = '';
    this.slotAreas.forEach((box: XopcRectBox, tab: XopcMobileTab): void => {
      if (
        globalX >= box.left - 4 &&
        globalX <= box.right + 4 &&
        globalY >= box.top - 28 &&
        globalY <= box.bottom + 28
      ) {
        matched = tab;
      }
    });
    this.hoveredTab = matched;
  }

  private finishSpaceDrag(space: XopcSpaceSummary): void {
    const isPinned = this.isPinned(space.extensionId);
    const targetTab = this.hoveredTab;
    const shouldUnpin = this.hoveringUnpinZone && isPinned;
    this.draggedSpace = null;
    this.hoveredTab = '';
    this.hoveringUnpinZone = false;

    const label = space.name || space.extensionId;
    if (shouldUnpin) {
      void this.applyLayoutWithFeedback(unpinSpaceFromLayout(this.spacesLayout, space.extensionId), '已取消「' + label + '」的底栏固定');
      return;
    }
    if (!targetTab) return;
    const installedIds = installedSpaceExtensionIds(this.spaces);
    const next = applyBottomTabDrop(this.spacesLayout, space.extensionId, targetTab as XopcMobileTab, installedIds);
    if (!next) return;
    const outcome = evaluateBottomTabDrop(this.spacesLayout, space.extensionId, targetTab as XopcMobileTab, installedIds);
    let toast = '已将「' + label + '」固定到底栏';
    if (outcome.kind === 'swap-pinned') {
      toast = '已互换底栏应用位置';
    } else if (outcome.kind === 'replace-pinned' && outcome.existingExtensionId) {
      const labels = this.spaceLabelsMap();
      toast = '已用「' + label + '」替换「' + (labels[outcome.existingExtensionId] || outcome.existingExtensionId) + '」';
    }
    void this.applyLayoutWithFeedback(next, toast);
  }

  private async togglePin(space: XopcSpaceSummary): Promise<void> {
    const label = space.name || space.extensionId;
    if (this.isPinned(space.extensionId)) {
      await this.applyLayoutWithFeedback(
        unpinSpaceFromLayout(this.spacesLayout, space.extensionId),
        '已取消「' + label + '」的底栏固定',
      );
      return;
    }
    if (this.activePinnedCount() >= MAX_MOBILE_PINNED_SPACES) {
      this.openEditor(undefined, space.extensionId);
      return;
    }
    await this.applyLayoutWithFeedback(
      pinSpaceToLayout(this.spacesLayout, space.extensionId),
      '已将「' + label + '」固定到底栏',
    );
  }

  private async confirmAndRemove(space: XopcSpaceSummary): Promise<void> {
    if (this.busy) return;
    const label = space.name || space.extensionId;
    const isDraft = space.status !== 'installed';
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: (isDraft ? '删除「' : '卸载「') + label + '」',
      message: '将同时取消底部导航栏固定；重新获取时可保留历史数据。',
      cancelLabel: '取消',
      confirmLabel: isDraft ? '删除' : '卸载',
      destructive: true,
    });
    if (!confirmed) return;
    this.busy = true;
    this.statusMessage = '';
    try {
      await spacesRepository.removeStoreApp(space.id, false);
      try {
        const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
        const profile = gatewaySession.currentProfile();
        const scope = profile ? (profile.gatewayId + '_' + profile.deviceId) : 'default';
        const cache = createHarmonySpaceBundleCache(context);
        await cache.removeExtension(scope, space.extensionId);
        const recordsHolder = new XopcPersistentSpaceRecordsStore(context, scope);
        await recordsHolder.ensureLoaded();
        recordsHolder.store.purgeExtension(scope, space.extensionId);
        await recordsHolder.persist();
      } catch (_cacheErr) {}
      this.onRefresh();
      await this.loadStoreApps();
    } catch (err) {
      this.statusMessage = this.friendlyError('卸载应用失败', err as Object);
    }
    this.busy = false;
  }

  @Builder
  private spaceCardMenu(space: XopcSpaceSummary) {
    Menu() {
      if (space.status === 'installed') {
        MenuItem({ content: this.isPinned(space.extensionId) ? '取消底栏固定' : '固定到底栏' })
          .onClick((): void => { void this.togglePin(space); })
        MenuItem({ content: '编辑底部导航' })
          .onClick((): void => {
            this.openEditor(
              this.isPinned(space.extensionId) ? pinnedSpaceTabId(space.extensionId) : undefined,
              this.isPinned(space.extensionId) ? undefined : space.extensionId,
            );
          })
      }
      MenuItem({ content: space.status === 'installed' ? '卸载应用' : '删除草稿' })
        .contentFontColor(this.colors.danger)
        .onClick((): void => { void this.confirmAndRemove(space); })
    }
    .borderRadius(this.colors.corner(16))
  }

  private categoryLabel(category: string): string {
    const key = category.toLowerCase();
    if (key === 'all') return '全部';
    if (key === 'efficiency') return '效率与创作';
    if (key === 'lifestyle') return '日常生活';
    if (key === 'reading') return '阅读与学习';
    if (key === 'tools') return '实用工具';
    if (key === 'daily') return '每日安排';
    if (key === 'life') return '日常生活';
    if (key === 'home') return '家庭事务';
    if (key === 'food') return '饮食与备餐';
    if (key === 'shopping') return '采购与购物';
    if (key === 'health') return '健康与运动';
    if (key === 'finance') return '财务与账单';
    if (key === 'travel') return '旅行与出行';
    if (key === 'learning') return '阅读与学习';
    if (key === 'leisure') return '兴趣与休闲';
    if (key === 'relationships') return '亲友与社交';
    if (key === 'productivity') return '效率与创作';
    if (key === 'business') return '商务与交付';
    if (key === 'utility') return '实用工具';
    return category;
  }

  private availableCategories(): string[] {
    const result: string[] = ['all'];
    for (const item of this.storeApps) {
      const categories = [item.category ?? '', ...(item.categories ?? [])];
      for (const raw of categories) {
        const category = raw.trim();
        if (category.length > 0 && !result.includes(category)) result.push(category);
      }
    }
    return result;
  }

  private filteredStoreApps(): XopcStoreAppItem[] {
    if (this.searchQuery.trim().length > 0) {
      return this.storeApps.filter((item: XopcStoreAppItem): boolean => {
        const categories: Array<string | undefined> = [
          item.category,
          item.category ? this.categoryLabel(item.category) : undefined,
        ];
        for (const cat of (item.categories ?? [])) {
          categories.push(cat);
          categories.push(this.categoryLabel(cat));
        }
        return this.matchesSearch([item.displayName, item.name, item.description, ...categories]);
      });
    }
    return this.selectedCategory === 'all'
      ? this.storeApps
      : this.storeApps.filter(
        (item: XopcStoreAppItem): boolean => item.category === this.selectedCategory
          || (item.categories ?? []).includes(this.selectedCategory),
      );
  }

  private featuredStoreApps(): XopcStoreAppItem[] {
    const verified = this.storeApps.filter((item: XopcStoreAppItem): boolean => item.verified);
    const source = verified.length > 0 ? verified : this.storeApps;
    return source.slice(0, 3);
  }

  private spotlightTone(index: number): string {
    if (index === 0) return 'blue';
    if (index === 1) return 'purple';
    return 'mint';
  }

  private spotlightKicker(item: XopcStoreAppItem, index: number): string {
    const cat = item.category ? this.categoryLabel(item.category) : '精选';
    if (index === 0) return '今日推荐 · ' + cat;
    if (index === 1) return '编辑精选 · ' + cat;
    return '人气应用 · ' + cat;
  }

  private pairedSpaces(): SpaceRowPair[] {
    const source = this.filteredSpaces();
    const pairs: SpaceRowPair[] = [];
    for (let i = 0; i < source.length; i += 2) {
      const left = source[i];
      const right = i + 1 < source.length ? source[i + 1] : undefined;
      const key = (left.id || left.extensionId) + ':' + (right ? (right.id || right.extensionId) : '_');
      pairs.push({ key, left, right });
    }
    return pairs;
  }

  private resolveSpaceIconUrl(space: XopcSpaceSummary): string {
    if (space.iconUrl && space.iconUrl.length > 0) return space.iconUrl;
    for (const item of this.storeApps) {
      if (!item.iconUrl) continue;
      if (space.storePackageName && item.name === space.storePackageName) return item.iconUrl;
      if (item.installedAppId && item.installedAppId === space.id) return item.iconUrl;
    }
    for (const item of this.storeApps) {
      if (item.iconUrl && item.displayName === space.name) return item.iconUrl;
    }
    return '';
  }

  private toneForKey(seed: string): string {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash * 31 + seed.charCodeAt(i)) % 10000;
    }
    return FALLBACK_TONES[Math.abs(hash) % FALLBACK_TONES.length];
  }

  private statusInfo(space: XopcSpaceSummary): StatusPresentation {
    if (this.isPinned(space.extensionId)) {
      return { label: '已固定底栏', tone: 'accent' };
    }
    if (space.status === 'installed') {
      return { label: '已就绪', tone: 'success' };
    }
    if (space.status === 'preview_ready') {
      return { label: '预览草稿', tone: 'warning' };
    }
    if (space.status === 'failed' || space.status === 'error') {
      return { label: '待修复', tone: 'danger' };
    }
    if (space.status === 'building' || space.status === 'draft') {
      return { label: '草稿中', tone: 'neutral' };
    }
    return { label: '本地可用', tone: 'neutral' };
  }

  private statusDotColor(tone: string): ResourceColor {
    if (tone === 'accent') return this.colors.accent;
    if (tone === 'success') return this.colors.success;
    if (tone === 'warning') return this.colors.warningForeground;
    if (tone === 'danger') return this.colors.danger;
    return this.colors.tertiary;
  }

  private statusTextColor(tone: string): ResourceColor {
    if (tone === 'accent') return this.colors.accent;
    if (tone === 'danger') return this.colors.danger;
    return this.colors.secondary;
  }

  @Builder
  private appIconBadge(iconUrl: string, title: string, seed: string, size: number, radius: number, emoji: string = '') {
    if (iconUrl.length > 0) {
      Image(iconUrl)
        .width(size)
        .height(size)
        .borderRadius(radius)
        .objectFit(ImageFit.Cover)
    } else if (emoji.trim().length > 0) {
      Stack({ alignContent: Alignment.Center }) {
        Text(emoji.trim())
          .fontSize(Math.round(size * 0.52))
      }
      .width(size)
      .height(size)
      .borderRadius(radius)
      .backgroundColor(this.colors.highlightBg(this.toneForKey(seed)))
    } else {
      Stack({ alignContent: Alignment.Center }) {
        Text((title || 'A').slice(0, 1))
          .fontSize(Math.round(size * 0.42))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.highlightFg(this.toneForKey(seed)))
      }
      .width(size)
      .height(size)
      .borderRadius(radius)
      .backgroundColor(this.colors.highlightBg(this.toneForKey(seed)))
    }
  }

  @Builder
  private creatorStudioCard() {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.wand_and_stars'))
            .fontSize(18)
            .fontColor([this.colors.accent])
        }
        .width(38)
        .height(38)
        .borderRadius(this.colors.corner(12))
        .backgroundColor(this.colors.accentSoft)

        Column({ space: 2 }) {
          Text('用对话打造专属应用')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
          Text('描述你想要的看板或小工具，Ada 自动设计并生成')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')

      Row({ space: 10 }) {
        Text('说说你想做什么应用…')
          .fontSize(13)
          .fontColor(this.colors.tertiary)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.arrow_up'))
            .fontSize(14)
            .fontColor([this.colors.onAccent])
        }
        .width(28)
        .height(28)
        .borderRadius(14)
        .backgroundColor(this.colors.accent)
      }
      .width('100%')
      .height(42)
      .padding({ left: 14, right: 7 })
      .borderRadius(this.colors.corner(14))
      .backgroundColor(this.colors.input)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        this.statusMessage = '';
        this.onCreateViaChat(this.createAppChatPrompt());
      })

      Scroll() {
        Row({ space: 8 }) {
          ForEach(INSPIRATION_CHIPS, (chip: InspirationChip): void => {
            Text(chip.label)
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .backgroundColor(this.colors.grouped)
              .padding({ left: 11, right: 11, top: 6, bottom: 6 })
              .borderRadius(14)
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                this.statusMessage = '';
                this.onCreateViaChat(chip.prompt);
              })
          }, (chip: InspirationChip): string => chip.label)
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%')
    }
    .width('100%')
    .padding(16)
    .borderRadius(this.colors.corner(20))
    .backgroundColor(this.colors.panel)
  }

  @Builder
  private mySpaceCard(space: XopcSpaceSummary) {
    Column({ space: 10 }) {
      Row() {
        this.appIconBadge(
          this.resolveSpaceIconUrl(space),
          space.name || space.extensionId,
          space.extensionId || space.id,
          42,
          this.colors.corner(12),
          space.icon ?? '',
        )
        Blank()
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon())
            .fontSize(16)
            .fontColor([this.colors.secondary])
        }
        .width(30)
        .height(30)
        .padding(0)
        .backgroundColor(this.colors.grouped)
        .enabled(!this.busy)
        .accessibilityText('应用更多操作')
        .clickEffect(xopcClickEffect())
        .bindMenu(this.spaceCardMenu(space), { placement: Placement.BottomRight })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      Column({ space: 3 }) {
        Text(space.name || space.extensionId)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(space.description || (space.sourceKind === 'store' ? '官方精选应用' : '自定义个人应用'))
          .fontSize(12)
          .fontColor(this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      Row({ space: 5 }) {
        Row()
          .width(6)
          .height(6)
          .borderRadius(3)
          .backgroundColor(this.statusDotColor(this.statusInfo(space).tone))
        Text(this.statusInfo(space).label)
          .fontSize(11)
          .fontColor(this.statusTextColor(this.statusInfo(space).tone))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .layoutWeight(1)
    .padding(14)
    .borderRadius(this.colors.corner(18))
    .backgroundColor(this.draggedSpace?.extensionId === space.extensionId ? this.colors.accentSoft : this.colors.panel)
    .opacity(this.draggedSpace?.extensionId === space.extensionId ? 0.45 : 1)
    .clickEffect(xopcClickEffect())
    .onClick((): void => {
      if (!this.draggedSpace) {
        if (this.searchOpen) this.collapseSearch();
        this.onOpenSpace(space);
      }
    })
    .gesture(
      GestureGroup(
        GestureMode.Sequence,
        LongPressGesture({ duration: 220 }).onAction((event: GestureEvent): void => {
          if (space.status !== 'installed') return;
          const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
          const gx = finger ? finger.globalX : 0;
          const gy = finger ? finger.globalY : 0;
          this.dragGlobalX = gx;
          this.dragGlobalY = gy;
          this.draggedSpace = space;
          this.updateDragHover(gx, gy, space);
        }),
        PanGesture({ distance: 1 })
          .onActionUpdate((event: GestureEvent): void => {
            if (!this.draggedSpace || this.draggedSpace.extensionId !== space.extensionId) return;
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            if (!finger) return;
            this.dragGlobalX = finger.globalX;
            this.dragGlobalY = finger.globalY;
            this.updateDragHover(finger.globalX, finger.globalY, space);
          })
          .onActionEnd((): void => {
            if (this.draggedSpace?.extensionId === space.extensionId) {
              this.finishSpaceDrag(space);
            }
          }),
      ).onCancel((): void => {
        if (this.draggedSpace?.extensionId === space.extensionId) {
          this.draggedSpace = null;
          this.hoveredTab = '';
          this.hoveringUnpinZone = false;
        }
      }),
    )
  }

  @Builder
  private storeActionPill(item: XopcStoreAppItem) {
    if (item.installedAppId && item.updateAvailable) {
      Button(this.isInstalling(item.name) ? '更新中' : '更新')
        .height(30)
        .constraintSize({ minWidth: 62 })
        .padding({ left: 14, right: 14 })
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .borderRadius(15)
        .backgroundColor(this.colors.accent)
        .fontColor(this.colors.onAccent)
        .enabled(!this.isInstalling(item.name))
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.upgradeInstalled(item); })
    } else if (item.installedAppId) {
      Button('打开')
        .height(30)
        .constraintSize({ minWidth: 62 })
        .padding({ left: 14, right: 14 })
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .borderRadius(15)
        .backgroundColor(this.colors.grouped)
        .fontColor(this.colors.foreground)
        .clickEffect(xopcClickEffect())
        .onClick((): void => {
          if (this.searchOpen) this.collapseSearch();
          const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.id === item.installedAppId);
          if (found) this.onOpenSpace(found);
        })
    } else {
      Button(this.isInstalling(item.name) ? '安装中' : '获取')
        .height(30)
        .constraintSize({ minWidth: 62 })
        .padding({ left: 14, right: 14 })
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .borderRadius(15)
        .backgroundColor(this.colors.accentSoft)
        .fontColor(this.colors.accent)
        .enabled(!this.isInstalling(item.name))
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.installFromStore(item); })
    }
  }

  @Builder
  private spotlightCard(item: XopcStoreAppItem, index: number) {
    Column() {
      // Apple App Store editorial top showcase
      Column({ space: 6 }) {
        Text(this.spotlightKicker(item, index))
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.highlightFg(this.spotlightTone(index)))
        Text(item.displayName)
          .fontSize(19)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(item.description)
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.colors.secondary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: 14 })
      .alignItems(HorizontalAlign.Start)
      .backgroundColor(this.colors.highlightBg(this.spotlightTone(index)))

      // Apple App Store bottom action bar
      Row({ space: 10 }) {
        this.appIconBadge(
          item.iconUrl ?? '',
          item.displayName,
          item.name,
          40,
          this.colors.corner(11),
        )
        Column({ space: 2 }) {
          Row({ space: 4 }) {
            Text(item.displayName)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (item.verified) {
              SymbolGlyph($r('sys.symbol.checkmark_shield_fill'))
                .fontSize(12)
                .fontColor([this.colors.accent])
            }
          }
          Text('官方认证 · 离线可用')
            .fontSize(11)
            .fontColor(this.colors.tertiary)
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        this.storeActionPill(item)
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 11, bottom: 11 })
      .backgroundColor(this.colors.panel)
      .alignItems(VerticalAlign.Center)
    }
    .width(282)
    .borderRadius(this.colors.corner(20))
    .backgroundColor(this.colors.panel)
    .clip(true)
    .clickEffect(xopcClickEffect())
    .onClick((): void => {
      if (this.searchOpen) this.collapseSearch();
      if (item.installedAppId) {
        const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.id === item.installedAppId);
        if (found) this.onOpenSpace(found);
      }
    })
  }

  @Builder
  private storeAppRow(item: XopcStoreAppItem, isLast: boolean) {
    Column() {
      Row({ space: 12 }) {
        this.appIconBadge(
          item.iconUrl ?? '',
          item.displayName,
          item.name,
          50,
          this.colors.corner(13),
        )

        Column({ space: 3 }) {
          Row({ space: 5 }) {
            Text(item.displayName)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: '82%' })
            if (item.verified) {
              SymbolGlyph($r('sys.symbol.checkmark_shield_fill'))
                .fontSize(13)
                .fontColor([this.colors.accent])
            }
          }
          .alignItems(VerticalAlign.Center)

          if (item.description) {
            Text(item.description)
              .fontSize(12)
              .lineHeight(17)
              .fontColor(this.colors.secondary)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }

          if (item.installedAppId && item.updateAvailable) {
            Text('有新版本 v' + item.latestVersion)
              .fontSize(11)
              .fontColor(this.colors.accent)
          } else {
            Text((item.category ? this.categoryLabel(item.category) + ' · ' : '') + '离线可用')
              .fontSize(11)
              .fontColor(this.colors.tertiary)
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        this.storeActionPill(item)
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 13, bottom: 13 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.searchOpen) this.collapseSearch();
        if (item.installedAppId) {
          const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.id === item.installedAppId);
          if (found) this.onOpenSpace(found);
        }
      })

      if (!isLast) {
        Row().height(2).width('100%')
      }
    }
    .width('100%')
  }

  @Builder
  private remixImportSheetBuilder() {
    XopcSpaceRemixImportSheet({
      initialUrl: this.remixInitialUrl || this.initialRemixUrl,
      onImported: (imported: XopcSpaceBlueprintImportResponse): void => {
        this.onRefresh();
        void spacesRepository.listSpaces()
          .then((fresh: XopcSpaceSummary[]): void => {
            const match = fresh.find((item: XopcSpaceSummary): boolean =>
              item.extensionId === imported.extensionId || item.id === imported.appId);
            if (match) this.onOpenSpace(match);
          })
          .catch((): void => {});
      },
      onClose: (): void => {
        this.showRemixImport = false;
        this.remixInitialUrl = '';
      },
    })
  }

  @Builder
  private spacesDockActions() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.link')).fontSize(17).fontColor([this.colors.secondary])
          Text($r('app.string.spaces_import_short')).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.justifyContent(FlexAlign.Center)
      }.id('spaces-hub-import-action').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
        .borderRadius(20).backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.showRemixImport = true;
        }, SEGMENTED_PAGE_TAP_SLOP_VP)
      XopcDockCreateButton({
        label: $r('app.string.automation_new_short'),
        accessibleLabel: $r('app.string.automation_new_short'),
        onCreate: (): void => {
          this.statusMessage = '';
          this.onCreateViaChat(this.createAppChatPrompt());
        },
      }).id('spaces-hub-create')
    }.id('spaces-hub-capture-actions').height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (!this.searchOpen && this.searchQuery.trim().length > 0) {
          Row() {
            XopcActiveSearchChip({
              query: this.searchQuery.trim(),
              chipId: 'spaces-hub-active-search-chip',
              clearId: 'spaces-hub-active-search-clear',
              onEdit: (): void => { this.setSearchOpen(true); },
              onClear: (): void => { this.searchQuery = ''; },
            })
          }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 4, bottom: 6 })
        }
        List({ space: 12 }) {
          if (this.statusMessage) {
            ListItem() {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
                  .fontSize(16)
                  .fontColor([this.colors.danger])
                Text(this.statusMessage)
                  .fontSize(12)
                  .lineHeight(17)
                  .fontColor(this.colors.danger)
                  .layoutWeight(1)
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.xmark'))
                    .fontSize(12)
                    .fontColor([this.colors.danger])
                }
                .width(24)
                .height(24)
                .padding(0)
                .backgroundColor(Color.Transparent)
                .onClick((): void => { this.statusMessage = ''; })
              }
              .width('100%')
              .padding({ left: 12, right: 10, top: 10, bottom: 10 })
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.dangerSoft)
            }
          }

          if (!this.searchQuery.trim()) {
            ListItem() {
              this.creatorStudioCard()
            }

            ListItem() {
              Row({ space: 10 }) {
                SymbolGlyph($r('sys.symbol.link'))
                  .fontSize(18)
                  .fontColor([this.colors.accent])
                Column({ space: 2 }) {
                  Text('通过 *.xopc.space 链接一键 Remix')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                  Text('粘贴他人分享的 Space 链接，脱敏克隆为自己的应用')
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)

                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(14)
                  .fontColor([this.colors.tertiary])
              }
              .id('spaces-hub-remix-import')
              .width('100%')
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .borderRadius(this.colors.corner(16))
              .backgroundColor(this.colors.panel)
              .alignItems(VerticalAlign.Center)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.showRemixImport = true; })
            }
          }

          if (this.searchQuery.trim().length > 0 && this.filteredSpaces().length === 0 && this.filteredStoreApps().length === 0) {
            ListItem() {
              XopcEmptyHint({
                message: $r('app.string.dock_search_no_results'),
                actionLabel: $r('app.string.capability_clear'),
                centered: true,
                onAction: (): void => { this.searchQuery = ''; },
              })
            }
          }

          if (this.filteredSpaces().length > 0) {
            ListItem() {
              Column({ space: 4 }) {
                Row() {
                  Row({ space: 6 }) {
                    Text('我的应用')
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.foreground)
                    Text(String(this.filteredSpaces().length))
                      .fontSize(11)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.secondary)
                      .backgroundColor(this.colors.grouped)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(10)
                  }
                  Blank()
                  Text(this.activePinnedCount() > 0
                    ? '底栏 ' + String(this.activePinnedCount()) + '/2 · 编辑'
                    : '编辑底栏')
                    .id('spaces-hub-edit-bottom-tabs')
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                    .borderRadius(14)
                    .backgroundColor(this.colors.accentSoft)
                    .onClick((): void => { this.openEditor(); })
                }
                .width('100%')

                if (installedSpaceExtensionIds(this.spaces).length > 0) {
                  Text('长按应用卡片并拖到底部槽位，可直接固定或替换底栏')
                    .fontSize(11)
                    .fontColor(this.colors.tertiary)
                    .width('100%')
                }
              }
              .width('100%')
              .padding({ top: 6, bottom: 0 })
            }

            ForEach(this.pairedSpaces(), (pair: SpaceRowPair): void => {
              ListItem() {
                Row({ space: 10 }) {
                  this.mySpaceCard(pair.left)
                  if (pair.right) {
                    this.mySpaceCard(pair.right)
                  } else {
                    Blank().layoutWeight(1)
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Top)
              }
            }, (pair: SpaceRowPair): string => pair.key)
          }

          if (this.storeApps.length > 0 && (!this.searchQuery.trim() || this.filteredStoreApps().length > 0)) {
            if (!this.searchQuery.trim() && this.featuredStoreApps().length > 0) {
              ListItem() {
                Column({ space: 10 }) {
                  Row() {
                    Text('精选推荐')
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.foreground)
                    Blank()
                    Text('编辑严选')
                      .fontSize(12)
                      .fontColor(this.colors.tertiary)
                  }
                  .width('100%')

                  Scroll() {
                    Row({ space: 12 }) {
                      ForEach(this.featuredStoreApps(), (item: XopcStoreAppItem, idx: number): void => {
                        this.spotlightCard(item, idx)
                      }, (item: XopcStoreAppItem): string => 'spot:' + item.name + ':' + (item.installedVersion ?? '') + ':' + (item.updateAvailable ? '1' : '0'))
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal)
                  .scrollBar(BarState.Off)
                  .width('100%')
                }
                .width('100%')
                .padding({ top: 8 })
              }
            }

            ListItem() {
              Column({ space: 10 }) {
                Row() {
                  Text('探索全部')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                  Blank()
                  Text('一键获取 · 离线可用')
                    .fontSize(12)
                    .fontColor(this.colors.tertiary)
                }
                .width('100%')

                if (this.availableCategories().length > 1) {
                  Scroll() {
                    Row({ space: 8 }) {
                      ForEach(this.availableCategories(), (cat: string): void => {
                        Text(this.categoryLabel(cat))
                          .fontSize(12)
                          .fontWeight(this.selectedCategory === cat ? FontWeight.Medium : FontWeight.Normal)
                          .fontColor(this.selectedCategory === cat ? this.colors.panel : this.colors.secondary)
                          .backgroundColor(this.selectedCategory === cat ? this.colors.foreground : this.colors.panel)
                          .padding({ left: 13, right: 13, top: 6, bottom: 6 })
                          .borderRadius(16)
                          .clickEffect(xopcClickEffect())
                          .onClick((): void => { this.selectedCategory = cat; })
                      }, (cat: string): string => cat)
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal)
                  .scrollBar(BarState.Off)
                  .width('100%')
                }
              }
              .width('100%')
              .padding({ top: 8 })
            }

            if (this.filteredStoreApps().length > 0) {
              ListItem() {
                Column() {
                  ForEach(this.filteredStoreApps(), (item: XopcStoreAppItem, idx: number): void => {
                    this.storeAppRow(item, idx === this.filteredStoreApps().length - 1)
                  }, (item: XopcStoreAppItem): string => item.name + ':' + (item.installedVersion ?? '') + ':' + (item.updateAvailable ? '1' : '0') + ':' + this.selectedCategory + ':' + this.searchQuery)
                }
                .width('100%')
                .borderRadius(this.colors.corner(20))
                .backgroundColor(this.colors.panel)
                .clip(true)
              }
            }
          }
        }
        .width('100%')
        .layoutWeight(1)
        .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 6 })
        .contentEndOffset(this.draggedSpace ? 140 : 78 + this.bottomActionBarInset())
        .scrollBar(BarState.Off)
        .enableScrollInteraction(this.draggedSpace === null)
      }
      .width('100%')
      .height('100%')
      .padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
      .backgroundColor(this.colors.surface)

      XopcPageHeader({
        heading: '我的应用',
        showStaticTitle: true,
        backVisible: !this.rootTab,
        backId: 'spaces-hub-back',
        onBack: (): void => { if (!this.handleBack()) this.onBack(); },
        drawerVisible: this.rootTab,
        drawerId: 'spaces-hub-header-sidebar',
        onOpenDrawer: (): void => { this.onOpenSidebar(); },
        actionLabel: '刷新',
        actionIcon: $r('sys.symbol.arrow_clockwise'),
        actionId: 'spaces-hub-refresh',
        onAction: (): void => {
          this.onRefresh();
          void this.loadStoreApps();
        },
      })

      if (!this.draggedSpace) {
        Column() {
          XopcBottomActionSearchBar({
            searchLabel: $r('app.string.spaces_search_placeholder'),
            expanded: this.searchOpen,
            query: this.searchQuery,
            bottomInset: this.bottomActionBarInset(),
            hasTabBarBelow: this.rootTab,
            searchButtonId: 'spaces-hub-open-search',
            inputId: 'spaces-hub-search',
            clearId: 'spaces-hub-search-clear',
            closeButtonId: 'spaces-hub-open-search-close',
            onOpen: (): void => { this.setSearchOpen(true); },
            onChange: (value: string): void => { this.searchQuery = value; },
            onSubmit: (): void => { this.collapseSearch(); },
            onCollapse: (): void => { this.collapseSearch(); },
            onClose: (): void => { this.closeSearch(); },
            actions: (): void => { this.spacesDockActions(); },
          })
        }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
      }

      if (this.draggedSpace) {
        Stack({ alignContent: Alignment.Bottom }) {
          XopcSpaceDragDropDock({
            draggedSpace: this.draggedSpace,
            visibleTabs: this.visibleDockTabs(),
            spaces: this.spaces,
            spaceLabels: this.spaceLabelsMap(),
            spacesLayout: this.spacesLayout,
            installedExtensionIds: installedSpaceExtensionIds(this.spaces),
            hoveredTab: this.hoveredTab,
            hoveringUnpinZone: this.hoveringUnpinZone,
            isDraggedPinned: this.isPinned(this.draggedSpace.extensionId),
            onSlotArea: (tab: XopcMobileTab, box: XopcRectBox): void => {
              this.slotAreas.set(tab, box);
            },
            onUnpinZoneArea: (box: XopcRectBox): void => {
              this.unpinZoneArea = box;
            },
          })
        }
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None)

        XopcSpaceDragPreviewPill({ space: this.draggedSpace })
          .position({
            x: Math.max(12, this.dragGlobalX - this.rootGlobalX - 72),
            y: Math.max(56, this.dragGlobalY - this.rootGlobalY - 56),
          })
          .hitTestBehavior(HitTestMode.None)
      } else if (this.undoToastText.length > 0 && this.undoPreviousLayout) {
        Stack({ alignContent: Alignment.Bottom }) {
          Row({ space: 10 }) {
            Text(this.undoToastText)
              .fontSize(12)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            Text('撤销')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
              .onClick((): void => {
                if (!this.undoPreviousLayout) return;
                const prev = this.undoPreviousLayout;
                if (this.undoTimerId >= 0) {
                  clearTimeout(this.undoTimerId);
                  this.undoTimerId = -1;
                }
                this.undoToastText = '';
                this.undoPreviousLayout = null;
                void this.applyLayoutWithFeedback(prev, '');
              })
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .borderRadius(14)
          .backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
        }
        .width('100%')
        .height('100%')
        .padding({ left: 16, right: 16, bottom: 80 + this.bottomActionBarInset() })
        .hitTestBehavior(HitTestMode.None)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.surface)
    .onAreaChange((_old: Area, next: Area): void => {
      this.rootGlobalX = Number(next.globalPosition.x ?? 0);
      this.rootGlobalY = Number(next.globalPosition.y ?? 0);
    })
    .bindSheet($$this.showRemixImport, this.remixImportSheetBuilder, xopcSheetOptions('large'))
  }
}
