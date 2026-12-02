import {
  dropRelocatedNativeTabIntoBottomBar,
  dropSpaceIntoBottomBar,
  hasBottomTabCustomization,
  insertRelocatedNativeTabIntoBottomBar,
  insertSpaceIntoBottomBar,
  installedSpaceExtensionIds,
  MAX_MOBILE_BOTTOM_TABS,
  MAX_MOBILE_PINNED_SPACES,
  MIN_MOBILE_BOTTOM_TABS,
  nativeTabChineseLabel,
  pinSpaceToLayout,
  removeVisibleTabFromBottomBar,
  reorderVisibleTabInLayout,
  replaceableTabFromMobileTab,
  resetBottomTabsLayout,
  restoreRelocatedNativeTabInLayout,
  swapPinnedSpacesInLayout,
  toneForSpaceSeed,
  unpinSpaceFromLayout,
  XopcBottomTabEditorRequest,
} from '../common/bottomTabLayoutEditor';
import {
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  pinnedSpaceTabId,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import { xopcClickEffect } from '../common/motionTokens';
import { resolveMobileTabLayout } from '../common/spaceScheduleResolver';
import {
  createEmptySpacesLayout,
  XopcReplaceableMobileTab,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcRectBox } from './SpaceDragDropDock';

type DragItemKind = '' | 'bar-tab' | 'relocated-native' | 'space';

@ComponentV2
export struct XopcBottomTabEditorSheet {
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Param personalName: string = 'Ada';
  @Param request: XopcBottomTabEditorRequest = { token: 0 };
  @Event onClose: () => void = (): void => {};
  @Event onApplyLayout: (nextLayout: XopcSpacesLayout) => Promise<void> = async (_next: XopcSpacesLayout): Promise<void> => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local selectedTab: XopcMobileTab | '' = '';
  @Local pendingPinSpaceId: string = '';
  @Local statusHint: string = '';
  @Local undoLayout: XopcSpacesLayout | null = null;
  @Local undoMessage: string = '';
  @Local errorMessage: string = '';
  @Local saving: boolean = false;

  // Interactive drag state (reorder, drag-in add/replace, drag-out remove)
  @Local dragKind: DragItemKind = '';
  @Local dragBarTab: XopcMobileTab | '' = '';
  @Local dragBarFromIdx: number = -1;
  @Local dragNativeTab: XopcReplaceableMobileTab | '' = '';
  @Local dragSpaceId: string = '';
  @Local dragLabel: string = '';
  @Local dragGlobalX: number = 0;
  @Local dragGlobalY: number = 0;
  @Local hoverPillIndex: number = -1;
  @Local hoverRemoveZone: boolean = false;

  private rootGlobalX: number = 0;
  private rootGlobalY: number = 0;
  private pillBox: XopcRectBox | null = null;

  aboutToAppear(): void {
    this.syncRequestSelection();
  }

  @Monitor('request')
  private onRequestChanged(): void {
    this.syncRequestSelection();
  }

  private syncRequestSelection(): void {
    const installedIds = installedSpaceExtensionIds(this.spaces);
    const resolved = resolveMobileTabLayout(this.spacesLayout, installedIds);
    const activePins = this.activePinnedEntries();
    if (
      this.request.initialSelectedTab &&
      this.request.initialSelectedTab !== 'ada' &&
      resolved.visibleBottomTabs.includes(this.request.initialSelectedTab)
    ) {
      this.selectedTab = this.request.initialSelectedTab;
    } else {
      this.selectedTab = '';
    }
    if (
      this.request.pendingExtensionId &&
      !activePins.some((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === this.request.pendingExtensionId) &&
      activePins.length >= MAX_MOBILE_PINNED_SPACES
    ) {
      this.pendingPinSpaceId = this.request.pendingExtensionId;
      const lastPin = activePins[activePins.length - 1];
      if (lastPin) this.selectedTab = pinnedSpaceTabId(lastPin.extensionId);
    } else {
      this.pendingPinSpaceId = '';
    }
    this.clearDragState();
    this.statusHint = '';
    this.errorMessage = '';
  }

  private clearDragState(): void {
    this.dragKind = '';
    this.dragBarTab = '';
    this.dragBarFromIdx = -1;
    this.dragNativeTab = '';
    this.dragSpaceId = '';
    this.dragLabel = '';
    this.hoverPillIndex = -1;
    this.hoverRemoveZone = false;
  }

  private installedSpaces(): XopcSpaceSummary[] {
    return this.spaces.filter((s: XopcSpaceSummary): boolean => s.status === 'installed' && s.extensionId.length > 0);
  }

  private installedIds(): string[] {
    return installedSpaceExtensionIds(this.spaces);
  }

  private activePinnedEntries(): XopcSpaceMobilePinEntry[] {
    const installedSet = new Set<string>(this.installedIds());
    return this.spacesLayout.mobilePins
      .slice()
      .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
      .filter((entry: XopcSpaceMobilePinEntry): boolean => installedSet.has(entry.extensionId));
  }

  private isSpacePinned(extensionId: string): boolean {
    return this.activePinnedEntries().some((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === extensionId);
  }

  private resolvedTabs(): XopcMobileTab[] {
    return resolveMobileTabLayout(this.spacesLayout, this.installedIds()).visibleBottomTabs;
  }

  private relocatedTabs(): XopcReplaceableMobileTab[] {
    return resolveMobileTabLayout(this.spacesLayout, this.installedIds()).relocatedCoreTabs;
  }

  private spaceName(extId: string): string {
    const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.extensionId === extId);
    return found && found.name ? found.name : extId;
  }

  private tabLabel(tab: XopcMobileTab): string {
    if (tab === 'ada') return this.personalName.trim() || 'Ada';
    if (tab === 'conversations') return '对话';
    if (tab === 'workbench') return '工作台';
    if (tab === 'notes') return '笔记';
    if (tab === 'library') return '资料库';
    if (isPinnedSpaceTab(tab)) return this.spaceName(pinnedSpaceIdFromTab(tab));
    return tab;
  }

  private nativeSymbol(tab: XopcReplaceableMobileTab): Resource {
    if (tab === 'conversations') return $r('sys.symbol.ellipsis_bubble');
    if (tab === 'workbench') return $r('sys.symbol.square_grid_2x2');
    if (tab === 'notes') return $r('sys.symbol.doc_text');
    return $r('sys.symbol.doc');
  }

  private selectedNativeTab(): XopcReplaceableMobileTab | undefined {
    if (!this.selectedTab) return undefined;
    return replaceableTabFromMobileTab(this.selectedTab as XopcMobileTab);
  }

  private selectedPinnedSlot(): number | undefined {
    if (!this.selectedTab || !isPinnedSpaceTab(this.selectedTab as XopcMobileTab)) return undefined;
    const extId = pinnedSpaceIdFromTab(this.selectedTab as XopcMobileTab);
    const match = this.activePinnedEntries().find((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === extId);
    return match ? match.slot : undefined;
  }

  private toRectBox(area: Area): XopcRectBox {
    const x = Number(area.globalPosition.x ?? 0);
    const y = Number(area.globalPosition.y ?? 0);
    const w = Number(area.width ?? 0);
    const h = Number(area.height ?? 0);
    return { left: x, top: y, right: x + w, bottom: y + h };
  }

  private isAddModeExternalDrag(): boolean {
    if (this.resolvedTabs().length >= MAX_MOBILE_BOTTOM_TABS) return false;
    if (this.dragKind === 'relocated-native') return true;
    if (this.dragKind === 'space') {
      return !this.isSpacePinned(this.dragSpaceId) && this.activePinnedEntries().length < MAX_MOBILE_PINNED_SPACES;
    }
    return false;
  }

  private canShowRemoveZone(): boolean {
    if (this.dragKind === 'bar-tab') return true;
    if (this.dragKind === 'space' && this.isSpacePinned(this.dragSpaceId)) return true;
    return false;
  }

  private canRemoveDraggedBarTab(): boolean {
    if (!this.canShowRemoveZone()) return false;
    return this.resolvedTabs().length > MIN_MOBILE_BOTTOM_TABS;
  }

  private startBarTabDrag(tab: XopcMobileTab, index: number, gx: number, gy: number): void {
    if (this.saving || tab === 'ada') return;
    this.statusHint = '';
    this.selectedTab = '';
    this.dragKind = 'bar-tab';
    this.dragBarTab = tab;
    this.dragBarFromIdx = index;
    this.dragNativeTab = '';
    this.dragSpaceId = isPinnedSpaceTab(tab) ? pinnedSpaceIdFromTab(tab) : '';
    this.dragLabel = this.tabLabel(tab);
    this.dragGlobalX = gx;
    this.dragGlobalY = gy;
    this.updateDragTarget(gx, gy);
  }

  private startRelocatedNativeDrag(nativeTab: XopcReplaceableMobileTab, gx: number, gy: number): void {
    if (this.saving) return;
    this.statusHint = '';
    this.selectedTab = '';
    this.dragKind = 'relocated-native';
    this.dragBarTab = '';
    this.dragBarFromIdx = -1;
    this.dragNativeTab = nativeTab;
    this.dragSpaceId = '';
    this.dragLabel = nativeTabChineseLabel(nativeTab);
    this.dragGlobalX = gx;
    this.dragGlobalY = gy;
    this.updateDragTarget(gx, gy);
  }

  private startSpaceDrag(space: XopcSpaceSummary, gx: number, gy: number): void {
    if (this.saving) return;
    this.statusHint = '';
    this.selectedTab = '';
    this.dragKind = 'space';
    this.dragBarTab = '';
    this.dragBarFromIdx = -1;
    this.dragNativeTab = '';
    this.dragSpaceId = space.extensionId;
    this.dragLabel = space.name || space.extensionId;
    this.dragGlobalX = gx;
    this.dragGlobalY = gy;
    this.updateDragTarget(gx, gy);
  }

  private updateDragTarget(gx: number, gy: number): void {
    this.dragGlobalX = gx;
    this.dragGlobalY = gy;
    const pill = this.pillBox;
    const tabs = this.resolvedTabs();
    const visualCount = this.isAddModeExternalDrag() ? tabs.length + 1 : tabs.length;

    let nextPillIdx = -1;
    let nextRemoveZone = false;

    if (pill && pill.right > pill.left && visualCount > 0) {
      const topTolerance = this.dragKind === 'bar-tab' ? 40 : 32;
      const bottomTolerance = this.dragKind === 'bar-tab' ? 20 : 24;
      const inPillY = gy >= pill.top - topTolerance && gy <= pill.bottom + bottomTolerance;
      const inPillX = gx >= pill.left - 16 && gx <= pill.right + 16;

      if (inPillY && inPillX) {
        const innerLeft = pill.left + 6;
        const innerWidth = Math.max(1, (pill.right - pill.left) - 12);
        const rawIdx = Math.floor(((gx - innerLeft) / innerWidth) * visualCount);
        nextPillIdx = Math.max(0, Math.min(visualCount - 1, rawIdx));
      } else if (gy > pill.bottom + bottomTolerance && this.canShowRemoveZone()) {
        nextRemoveZone = true;
      }
    }

    this.hoverPillIndex = nextPillIdx;
    this.hoverRemoveZone = nextRemoveZone;
  }

  private finishDrag(): void {
    if (this.dragKind.length === 0) return;

    const kind = this.dragKind;
    const barTab = this.dragBarTab;
    const fromIdx = this.dragBarFromIdx;
    const nativeTab = this.dragNativeTab;
    const spaceId = this.dragSpaceId;
    const label = this.dragLabel;
    const pillIdx = this.hoverPillIndex;
    const removeZone = this.hoverRemoveZone;
    const addMode = this.isAddModeExternalDrag();
    const tabs = this.resolvedTabs();
    const installedIds = this.installedIds();

    this.clearDragState();

    if (kind === 'bar-tab' && barTab) {
      const dragged = barTab as XopcMobileTab;
      if (removeZone) {
        const next = removeVisibleTabFromBottomBar(this.spacesLayout, dragged, installedIds);
        if (next) {
          const nextCount = tabs.length - 1;
          void this.commit(next, '已将「' + label + '」移出底栏（' + String(nextCount) + '/' + String(MAX_MOBILE_BOTTOM_TABS) + '）');
        } else {
          this.statusHint = '底部导航至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项';
        }
        return;
      }
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 永久锁定在第 1 位';
        return;
      }
      if (pillIdx >= 1 && pillIdx !== fromIdx && pillIdx < tabs.length) {
        const next = reorderVisibleTabInLayout(this.spacesLayout, dragged, pillIdx, installedIds);
        void this.commit(next, '已调整「' + label + '」的位置');
      }
      return;
    }

    if (kind === 'space' && spaceId.length > 0) {
      if (removeZone && this.isSpacePinned(spaceId)) {
        const next = removeVisibleTabFromBottomBar(this.spacesLayout, pinnedSpaceTabId(spaceId), installedIds);
        if (next) {
          void this.commit(next, '已将「' + label + '」移出底栏（' + String(tabs.length - 1) + '/' + String(MAX_MOBILE_BOTTOM_TABS) + '）');
        } else {
          this.statusHint = '底部导航至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项';
        }
        return;
      }
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 永久锁定在第 1 位';
        return;
      }
      if (addMode && pillIdx >= 1 && pillIdx <= tabs.length) {
        const next = insertSpaceIntoBottomBar(this.spacesLayout, spaceId, pillIdx, installedIds);
        if (next) {
          this.pendingPinSpaceId = '';
          void this.commit(next, '已将「' + label + '」加入底栏第 ' + String(pillIdx + 1) + ' 位');
        }
        return;
      }
      if (pillIdx >= 1 && pillIdx < tabs.length) {
        const targetTab = tabs[pillIdx];
        const next = dropSpaceIntoBottomBar(this.spacesLayout, spaceId, targetTab, installedIds);
        if (next) {
          this.pendingPinSpaceId = '';
          if (this.isSpacePinned(spaceId)) {
            void this.commit(next, '已调整「' + label + '」的位置');
          } else {
            void this.commit(next, '已用「' + label + '」替换「' + this.tabLabel(targetTab) + '」');
          }
        } else if (!this.isSpacePinned(spaceId) && this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
          this.pendingPinSpaceId = spaceId;
          this.statusHint = '最多固定 2 个个人应用，请拖到已有应用槽位替换';
        }
      }
      return;
    }

    if (kind === 'relocated-native' && nativeTab) {
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 永久锁定在第 1 位';
        return;
      }
      if (addMode && pillIdx >= 1 && pillIdx <= tabs.length) {
        const next = insertRelocatedNativeTabIntoBottomBar(
          this.spacesLayout,
          nativeTab as XopcReplaceableMobileTab,
          pillIdx,
          installedIds,
        );
        if (next) {
          void this.commit(next, '已将「' + label + '」加入底栏第 ' + String(pillIdx + 1) + ' 位');
        }
        return;
      }
      if (pillIdx >= 1 && pillIdx < tabs.length) {
        const targetTab = tabs[pillIdx];
        const next = dropRelocatedNativeTabIntoBottomBar(
          this.spacesLayout,
          nativeTab as XopcReplaceableMobileTab,
          targetTab,
          installedIds,
        );
        if (next) {
          void this.commit(next, '已用「' + label + '」替换「' + this.tabLabel(targetTab) + '」');
        }
      }
    }
  }

  private slotShiftX(index: number): number {
    const pill = this.pillBox;
    const tabs = this.resolvedTabs();
    if (!pill || tabs.length === 0 || this.hoverRemoveZone || this.hoverPillIndex < 1) return 0;

    if (this.dragKind === 'bar-tab' && this.dragBarFromIdx >= 1) {
      const stepX = ((pill.right - pill.left) - 12 + 4) / tabs.length;
      const fromIdx = this.dragBarFromIdx;
      const toIdx = this.hoverPillIndex;
      if (index === 0 || fromIdx === toIdx) return 0;
      if (index === fromIdx) return (toIdx - fromIdx) * stepX;
      if (fromIdx < toIdx && index > fromIdx && index <= toIdx) return -stepX;
      if (fromIdx > toIdx && index >= toIdx && index < fromIdx) return stepX;
      return 0;
    }

    if (this.isAddModeExternalDrag()) {
      const visualCount = tabs.length + 1;
      const stepX = ((pill.right - pill.left) - 12 + 4) / visualCount;
      const fromIdx = tabs.length;
      const toIdx = this.hoverPillIndex;
      if (index === 0 || fromIdx === toIdx) return 0;
      if (index === fromIdx) return (toIdx - fromIdx) * stepX;
      if (index >= toIdx && index < fromIdx) return stepX;
      return 0;
    }

    return 0;
  }

  private slotAcceptsExternalDrop(tab: XopcMobileTab): boolean {
    if (tab === 'ada') return false;
    if (this.isAddModeExternalDrag()) return true;
    if (this.dragKind === 'relocated-native') return true;
    if (this.dragKind === 'space') {
      if (this.isSpacePinned(this.dragSpaceId)) {
        return tab !== pinnedSpaceTabId(this.dragSpaceId);
      }
      if (isPinnedSpaceTab(tab)) return true;
      return this.activePinnedEntries().length < MAX_MOBILE_PINNED_SPACES;
    }
    return false;
  }

  private dragCalloutTone(): 'accent' | 'danger' | 'warning' | 'neutral' {
    if (this.dragKind.length === 0) return 'neutral';
    if (this.hoverRemoveZone) {
      return this.canRemoveDraggedBarTab() ? 'danger' : 'warning';
    }
    if (this.hoverPillIndex === 0) return 'warning';
    if (this.hoverPillIndex >= 1) {
      if (this.dragKind === 'bar-tab' || this.isAddModeExternalDrag()) return 'accent';
      const tabs = this.resolvedTabs();
      const targetTab = this.hoverPillIndex < tabs.length ? tabs[this.hoverPillIndex] : undefined;
      if (targetTab && this.slotAcceptsExternalDrop(targetTab)) return 'accent';
      return 'warning';
    }
    return 'neutral';
  }

  private contextHint(): string {
    const tabs = this.resolvedTabs();
    if (this.dragKind.length > 0) {
      if (this.hoverRemoveZone) {
        if (!this.canRemoveDraggedBarTab()) {
          return '底部导航至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项，无法继续移出';
        }
        return '松手移出「' + this.dragLabel + '」（底栏将变为 ' + String(tabs.length - 1) + '/' + String(MAX_MOBILE_BOTTOM_TABS) + '）';
      }
      if (this.hoverPillIndex === 0) {
        return this.tabLabel('ada') + ' 永久锁定在第 1 位';
      }
      if (this.isAddModeExternalDrag() && this.hoverPillIndex >= 1 && this.hoverPillIndex <= tabs.length) {
        return '松手新增「' + this.dragLabel + '」到第 ' + String(this.hoverPillIndex + 1) + ' 位（' + String(tabs.length + 1) + '/' + String(MAX_MOBILE_BOTTOM_TABS) + '）';
      }
      if (this.hoverPillIndex >= 1 && this.hoverPillIndex < tabs.length) {
        const targetTab = tabs[this.hoverPillIndex];
        const targetName = this.tabLabel(targetTab);
        if (this.dragKind === 'bar-tab') {
          if (this.hoverPillIndex === this.dragBarFromIdx) {
            return '左右拖动调整顺序，向下拖出移出底栏';
          }
          return '松手将「' + this.dragLabel + '」移至第 ' + String(this.hoverPillIndex + 1) + ' 位';
        }
        if (this.dragKind === 'space') {
          if (this.isSpacePinned(this.dragSpaceId)) {
            if (targetTab === pinnedSpaceTabId(this.dragSpaceId)) {
              return '左右拖动可调顺序，向下拖出可移出底栏';
            }
            return '松手将「' + this.dragLabel + '」移至第 ' + String(this.hoverPillIndex + 1) + ' 位';
          }
          if (isPinnedSpaceTab(targetTab)) {
            return '松手用「' + this.dragLabel + '」替换「' + targetName + '」';
          }
          if (this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
            return '最多固定 2 个个人应用，请拖到已有应用槽位替换';
          }
          return '底栏已满 5 项，松手用「' + this.dragLabel + '」替换「' + targetName + '」';
        }
        if (this.dragKind === 'relocated-native') {
          return '底栏已满 5 项，松手用「' + this.dragLabel + '」替换「' + targetName + '」';
        }
      }
      if (this.dragKind === 'bar-tab') {
        return '左右拖动调整顺序，向下拖出移出底栏';
      }
      return this.isAddModeExternalDrag()
        ? '拖到上方底栏即可新增（当前 ' + String(tabs.length) + '/' + String(MAX_MOBILE_BOTTOM_TABS) + '）'
        : '拖到上方底栏槽位即可替换（满 5 项）';
    }

    if (this.statusHint) return this.statusHint;
    if (this.selectedTab) {
      const name = this.tabLabel(this.selectedTab as XopcMobileTab);
      return '已选中「' + name + '」：点下方入口替换此槽位，或直接拖动排序/向下移出';
    }
    return '支持 2～5 项：拖出即减少，拖入即新增，满 5 项时替换（个人应用最多 2 个）';
  }

  private async commit(nextLayout: XopcSpacesLayout, summary: string): Promise<void> {
    if (this.saving) return;
    const previous = this.spacesLayout;
    this.saving = true;
    this.errorMessage = '';
    this.statusHint = '';
    try {
      await this.onApplyLayout(nextLayout);
      if (summary.length > 0) {
        this.undoLayout = previous;
        this.undoMessage = summary;
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '更新底栏失败';
    }
    this.saving = false;
  }

  private slotIndexForTab(tab: XopcMobileTab): number {
    return this.resolvedTabs().indexOf(tab);
  }

  private isExternalSlotHighlighted(tab: XopcMobileTab): boolean {
    if (this.isAddModeExternalDrag()) return false;
    if (this.dragKind !== 'space' && this.dragKind !== 'relocated-native') return false;
    const idx = this.slotIndexForTab(tab);
    return idx >= 0 && this.hoverPillIndex === idx && this.slotAcceptsExternalDrop(tab);
  }

  private isExternalSlotRejected(tab: XopcMobileTab): boolean {
    if (this.isAddModeExternalDrag()) return false;
    if (this.dragKind !== 'space' && this.dragKind !== 'relocated-native') return false;
    const idx = this.slotIndexForTab(tab);
    return idx >= 0 && this.hoverPillIndex === idx && !this.slotAcceptsExternalDrop(tab);
  }

  @Builder
  private previewSlot(tab: XopcMobileTab) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column({ space: 2 }) {
        if (tab === 'ada') {
          SymbolGlyph($r('sys.symbol.wand_and_stars'))
            .fontSize(16)
            .fontColor([this.colors.tertiary])
        } else if (isPinnedSpaceTab(tab)) {
          Text((this.tabLabel(tab).slice(0, 1) || 'A').toUpperCase())
            .fontSize(10)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.selectedTab === tab || this.isExternalSlotHighlighted(tab)
              ? this.colors.onAccent
              : this.colors.highlightFg(toneForSpaceSeed(pinnedSpaceIdFromTab(tab))))
            .textAlign(TextAlign.Center)
            .width(19)
            .height(19)
            .borderRadius(6)
            .backgroundColor(this.selectedTab === tab || this.isExternalSlotHighlighted(tab)
              ? this.colors.accent
              : this.colors.highlightBg(toneForSpaceSeed(pinnedSpaceIdFromTab(tab))))
        } else {
          SymbolGlyph(this.nativeSymbol(tab as XopcReplaceableMobileTab))
            .fontSize(16)
            .fontColor([this.selectedTab === tab || this.isExternalSlotHighlighted(tab)
              ? this.colors.accent
              : this.colors.secondary])
        }
        Text(this.tabLabel(tab))
          .fontSize(10)
          .fontWeight(this.selectedTab === tab || this.isExternalSlotHighlighted(tab) ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(tab === 'ada'
            ? this.colors.tertiary
            : (this.selectedTab === tab || this.isExternalSlotHighlighted(tab)
              ? this.colors.accent
              : this.colors.foreground))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(48)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 2, right: 2 })
      .borderRadius(24)
      .backgroundColor(
        this.dragKind === 'bar-tab' && this.dragBarTab === tab
          ? (this.hoverRemoveZone ? this.colors.dangerSoft : this.colors.accentSoft)
          : (this.isExternalSlotHighlighted(tab) || this.selectedTab === tab
            ? this.colors.accentSoft
            : (this.isExternalSlotRejected(tab) ? this.colors.grouped : Color.Transparent)),
      )
      .border({
        width: (this.dragKind === 'bar-tab' && this.dragBarTab === tab) || this.isExternalSlotHighlighted(tab) || this.selectedTab === tab ? 1.5 : 0,
        color: this.dragKind === 'bar-tab' && this.dragBarTab === tab && this.hoverRemoveZone
          ? this.colors.danger
          : this.colors.accent,
        style: this.dragKind === 'bar-tab' && this.dragBarTab === tab ? BorderStyle.Dashed : BorderStyle.Solid,
      })
      .opacity(
        this.dragKind === 'bar-tab' && this.dragBarTab === tab
          ? (this.hoverRemoveZone ? 0.35 : 0.55)
          : (tab === 'ada' && this.dragKind.length > 0 ? 0.5 : 1),
      )
      .scale({
        x: this.isExternalSlotHighlighted(tab) ? 1.06 : 1,
        y: this.isExternalSlotHighlighted(tab) ? 1.06 : 1,
      })
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        if (this.dragKind.length > 0) return;
        if (tab === 'ada') {
          this.statusHint = this.tabLabel('ada') + ' 永久锁定在第 1 位';
        } else {
          this.statusHint = '';
          this.selectedTab = this.selectedTab === tab ? '' : tab;
        }
      })
      .gesture(
        PanGesture({ distance: 4 })
          .onActionStart((event: GestureEvent): void => {
            if (tab === 'ada') {
              this.statusHint = this.tabLabel('ada') + ' 永久锁定在第 1 位';
              return;
            }
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            const gx = finger ? finger.globalX : 0;
            const gy = finger ? finger.globalY : 0;
            this.startBarTabDrag(tab, this.slotIndexForTab(tab), gx, gy);
          })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.dragKind !== 'bar-tab' || this.dragBarTab !== tab) return;
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            if (!finger) return;
            this.updateDragTarget(finger.globalX, finger.globalY);
          })
          .onActionEnd((): void => {
            if (this.dragKind === 'bar-tab' && this.dragBarTab === tab) {
              this.finishDrag();
            }
          })
          .onActionCancel((): void => {
            if (this.dragKind === 'bar-tab' && this.dragBarTab === tab) {
              this.clearDragState();
            }
          }),
      )

      if (tab === 'ada') {
        SymbolGlyph($r('sys.symbol.lock'))
          .fontSize(9)
          .fontColor([this.colors.tertiary])
          .offset({ x: -6, y: 4 })
          .hitTestBehavior(HitTestMode.None)
      } else if (isPinnedSpaceTab(tab) && this.dragKind.length === 0) {
        Text('×')
          .fontSize(10)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.panel)
          .textAlign(TextAlign.Center)
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor(this.colors.secondary)
          .offset({ x: -2, y: -2 })
          .onClick((): void => {
            if (this.saving) return;
            const extId = pinnedSpaceIdFromTab(tab);
            const title = this.tabLabel(tab);
            const removed = removeVisibleTabFromBottomBar(this.spacesLayout, tab, this.installedIds());
            const next = removed ?? unpinSpaceFromLayout(this.spacesLayout, extId);
            if (this.selectedTab === tab) this.selectedTab = '';
            this.pendingPinSpaceId = '';
            void this.commit(next, '已将「' + title + '」移出底栏');
          })
      }
    }
    .layoutWeight(1)
    .translate({ x: this.slotShiftX(this.slotIndexForTab(tab)), y: 0 })
    .animation({ duration: 150, curve: Curve.EaseOut })
  }

  @Builder
  private addGhostSlot() {
    Column({ space: 2 }) {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(14)
        .fontColor([this.colors.accent])
      Text(this.hoverPillIndex >= 1 ? '放入此处' : '新增')
        .fontSize(10)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.accent)
        .maxLines(1)
    }
    .layoutWeight(1)
    .height(48)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .borderRadius(24)
    .backgroundColor(this.hoverPillIndex >= 1 ? this.colors.accentSoft : Color.Transparent)
    .border({
      width: 1.5,
      color: this.colors.accent,
      style: BorderStyle.Dashed,
    })
    .translate({ x: this.slotShiftX(this.resolvedTabs().length), y: 0 })
    .animation({ duration: 150, curve: Curve.EaseOut })
  }

  @Builder
  private floatingDragPill() {
    Row({ space: 8 }) {
      if (this.dragKind === 'space' || (this.dragKind === 'bar-tab' && this.dragBarTab && isPinnedSpaceTab(this.dragBarTab as XopcMobileTab))) {
        Text((this.dragLabel.slice(0, 1) || 'A').toUpperCase())
          .fontSize(11)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.highlightFg(toneForSpaceSeed(this.dragSpaceId)))
          .textAlign(TextAlign.Center)
          .width(24)
          .height(24)
          .borderRadius(7)
          .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(this.dragSpaceId)))
      } else if (this.dragKind === 'relocated-native' && this.dragNativeTab) {
        SymbolGlyph(this.nativeSymbol(this.dragNativeTab as XopcReplaceableMobileTab))
          .fontSize(15)
          .fontColor([this.hoverRemoveZone ? this.colors.danger : this.colors.accent])
      } else if (this.dragKind === 'bar-tab' && this.dragBarTab) {
        SymbolGlyph(this.nativeSymbol(this.dragBarTab as XopcReplaceableMobileTab))
          .fontSize(15)
          .fontColor([this.hoverRemoveZone ? this.colors.danger : this.colors.accent])
      }
      Text(this.dragLabel)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.hoverRemoveZone ? this.colors.danger : this.colors.foreground)
        .maxLines(1)
    }
    .padding({ left: 10, right: 14, top: 8, bottom: 8 })
    .borderRadius(22)
    .backgroundColor(this.hoverRemoveZone ? this.colors.dangerSoft : this.colors.panel)
    .border({
      width: 1.5,
      color: this.hoverRemoveZone ? this.colors.danger : this.colors.accent,
    })
    .shadow({ radius: 18, color: '#26000000', offsetX: 0, offsetY: 6 })
    .position({
      x: Math.max(12, this.dragGlobalX - this.rootGlobalX - 60),
      y: Math.max(48, this.dragGlobalY - this.rootGlobalY - 54),
    })
    .hitTestBehavior(HitTestMode.None)
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.colors.scrim)
        .onClick((): void => {
          if (this.dragKind.length === 0) this.onClose();
        })

      Column({ space: 12 }) {
        // Sheet header
        Row() {
          if (hasBottomTabCustomization(this.spacesLayout)) {
            Text('重置')
              .fontSize(14)
              .fontColor(this.colors.accent)
              .padding({ left: 6, right: 6, top: 6, bottom: 6 })
              .onClick((): void => {
                if (this.saving) return;
                void this.commit(resetBottomTabsLayout(this.spacesLayout), '已恢复默认底部导航');
              })
          } else {
            Row().width(44)
          }
          Text('编辑底部导航')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
          Text('完成')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .padding({ left: 6, right: 6, top: 6, bottom: 6 })
            .onClick((): void => { this.onClose(); })
        }
        .width('100%')

        // Feedback / Undo banner
        if (this.errorMessage.length > 0) {
          Text(this.errorMessage)
            .fontSize(12)
            .fontColor(this.colors.danger)
            .width('100%')
            .padding({ left: 12, right: 12, top: 9, bottom: 9 })
            .borderRadius(12)
            .backgroundColor(this.colors.dangerSoft)
        } else if (this.undoMessage.length > 0 && this.undoLayout && this.dragKind.length === 0) {
          Row({ space: 8 }) {
            Text(this.undoMessage)
              .fontSize(12)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            Text('撤销')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
              .onClick((): void => {
                if (!this.undoLayout || this.saving) return;
                const prev = this.undoLayout;
                this.undoLayout = null;
                this.undoMessage = '';
                void this.commit(prev, '');
              })
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 9, bottom: 9 })
          .borderRadius(12)
          .backgroundColor(this.colors.panel)
        }

        // Fixed preview pill section (2-5 slots)
        Column({ space: 8 }) {
          Row() {
            Text('当前底部导航（拖动排序/移出）')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .layoutWeight(1)
            Text(
              String(this.resolvedTabs().length) + '/' + String(MAX_MOBILE_BOTTOM_TABS)
              + ' · 应用 ' + String(this.activePinnedEntries().length) + '/' + String(MAX_MOBILE_PINNED_SPACES),
            )
              .fontSize(11)
              .fontColor(this.colors.tertiary)
          }
          .width('100%')

          Row({ space: 4 }) {
            ForEach(this.resolvedTabs(), (tab: XopcMobileTab): void => {
              this.previewSlot(tab)
            }, (tab: XopcMobileTab): string => tab)

            if (this.isAddModeExternalDrag()) {
              this.addGhostSlot()
            }
          }
          .width('100%')
          .padding(6)
          .borderRadius(30)
          .backgroundColor(this.colors.panel)
          .border({
            width: this.dragKind.length > 0 && this.hoverPillIndex >= 1 ? 1.5 : 0.5,
            color: this.dragKind.length > 0 && this.hoverPillIndex >= 1 ? this.colors.accent : this.colors.border,
          })
          .onAreaChange((_old: Area, next: Area): void => {
            this.pillBox = this.toRectBox(next);
          })

          // Drag-out remove zone when dragging an item from the bottom bar
          if (this.canShowRemoveZone()) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.arrow_down_to_line'))
                .fontSize(13)
                .fontColor([
                  this.hoverRemoveZone && this.canRemoveDraggedBarTab()
                    ? this.colors.onAccent
                    : (this.canRemoveDraggedBarTab() ? this.colors.danger : this.colors.tertiary),
                ])
              Text(
                !this.canRemoveDraggedBarTab()
                  ? '底部导航至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项，无法继续移出'
                  : (this.hoverRemoveZone
                    ? '松手移出「' + this.dragLabel + '」（剩余 ' + String(this.resolvedTabs().length - 1) + ' 项）'
                    : '拖到下方移出底栏'),
              )
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(
                  this.hoverRemoveZone && this.canRemoveDraggedBarTab()
                    ? this.colors.onAccent
                    : (this.canRemoveDraggedBarTab() ? this.colors.danger : this.colors.tertiary),
                )
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding({ left: 12, right: 12, top: 8, bottom: 8 })
            .borderRadius(14)
            .backgroundColor(
              this.hoverRemoveZone && this.canRemoveDraggedBarTab()
                ? this.colors.danger
                : (this.canRemoveDraggedBarTab() ? this.colors.dangerSoft : this.colors.grouped),
            )
            .border({
              width: 1,
              color: this.canRemoveDraggedBarTab() ? this.colors.danger : this.colors.border,
              style: BorderStyle.Dashed,
            })
          }

          Row({ space: 8 }) {
            Text(this.contextHint())
              .fontSize(12)
              .fontWeight(this.dragKind.length > 0 ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(
                this.dragCalloutTone() === 'accent'
                  ? this.colors.accent
                  : (this.dragCalloutTone() === 'danger'
                    ? this.colors.danger
                    : this.colors.secondary),
              )
              .layoutWeight(1)
            if (this.activePinnedEntries().length === 2 && this.dragKind.length === 0) {
              Text('⇄ 互换顺序')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .borderRadius(14)
                .backgroundColor(this.colors.accentSoft)
                .onClick((): void => {
                  if (this.saving) return;
                  void this.commit(swapPinnedSpacesInLayout(this.spacesLayout), '已互换两个应用的位置');
                })
            }
          }
          .width('100%')
        }
        .width('100%')

        // Scrollable lower list (relocated native tabs + personal apps)
        Scroll() {
          Column({ space: 16 }) {
            if (this.pendingPinSpaceId.length > 0) {
              Column({ space: 8 }) {
                Text('已固定 2 个个人应用，选择要替换为「' + this.spaceName(this.pendingPinSpaceId) + '」的位置：')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .width('100%')
                Row({ space: 8 }) {
                  ForEach(this.activePinnedEntries(), (entry: XopcSpaceMobilePinEntry): void => {
                    Button('替换「' + this.spaceName(entry.extensionId) + '」')
                      .layoutWeight(1)
                      .height(34)
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.onAccent)
                      .backgroundColor(this.colors.accent)
                      .borderRadius(10)
                      .enabled(!this.saving)
                      .onClick((): void => {
                        const targetId = this.pendingPinSpaceId;
                        const existingName = this.spaceName(entry.extensionId);
                        const next = dropSpaceIntoBottomBar(
                          this.spacesLayout,
                          targetId,
                          pinnedSpaceTabId(entry.extensionId),
                          this.installedIds(),
                        ) ?? pinSpaceToLayout(this.spacesLayout, targetId, entry.slot);
                        this.pendingPinSpaceId = '';
                        this.selectedTab = pinnedSpaceTabId(targetId);
                        void this.commit(next, '已用「' + this.spaceName(targetId) + '」替换「' + existingName + '」');
                      })
                  }, (entry: XopcSpaceMobilePinEntry): string => entry.extensionId)
                }
                .width('100%')
              }
              .width('100%')
              .padding(12)
              .borderRadius(14)
              .backgroundColor(this.colors.accentSoft)
            }

            if (this.relocatedTabs().length > 0) {
              Column({ space: 8 }) {
                Text('已移入侧栏的原生入口（拖入新增/替换）')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                Column() {
                  ForEach(this.relocatedTabs(), (nativeTab: XopcReplaceableMobileTab): void => {
                    this.relocatedNativeRow(nativeTab)
                  }, (nativeTab: XopcReplaceableMobileTab): string => nativeTab)
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.colors.panel)
              }
              .width('100%')
            }

            Column({ space: 8 }) {
              Text('可固定的个人应用（拖入新增/替换）')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              if (this.installedSpaces().length === 0) {
                Text('还没有已安装的个人应用，前往「我的应用」获取或用对话创建。')
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
                  .width('100%')
                  .padding(14)
                  .borderRadius(16)
                  .backgroundColor(this.colors.panel)
              } else {
                Column({ space: 2 }) {
                  ForEach(this.installedSpaces(), (space: XopcSpaceSummary): void => {
                    this.installedSpaceRow(space)
                  }, (space: XopcSpaceSummary): string => space.extensionId)
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.colors.panel)
              }
            }
            .width('100%')
          }
          .width('100%')
          .padding({ bottom: 20 })
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .enableScrollInteraction(this.dragKind.length === 0)
      }
      .width('100%')
      .height('78%')
      .padding({ left: 16, right: 16, top: 16, bottom: 20 })
      .borderRadius({ topLeft: 24, topRight: 24 })
      .backgroundColor(this.colors.surface)

      if (this.dragKind.length > 0) {
        this.floatingDragPill()
      }
    }
    .id('bottom-tab-editor-sheet')
    .width('100%')
    .height('100%')
    .onAreaChange((_old: Area, next: Area): void => {
      this.rootGlobalX = Number(next.globalPosition.x ?? 0);
      this.rootGlobalY = Number(next.globalPosition.y ?? 0);
    })
  }

  @Builder
  private relocatedNativeRow(nativeTab: XopcReplaceableMobileTab) {
    Row({ space: 10 }) {
      // Immediate drag grip handle
      Row() {
        SymbolGlyph($r('sys.symbol.line_3_horizontal'))
          .fontSize(14)
          .fontColor([this.colors.tertiary])
      }
      .width(24)
      .height(34)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center)
      .gesture(
        PanGesture({ distance: 3 })
          .onActionStart((event: GestureEvent): void => {
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            this.startRelocatedNativeDrag(nativeTab, finger ? finger.globalX : 0, finger ? finger.globalY : 0);
          })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.dragKind !== 'relocated-native' || this.dragNativeTab !== nativeTab) return;
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            if (!finger) return;
            this.updateDragTarget(finger.globalX, finger.globalY);
          })
          .onActionEnd((): void => {
            if (this.dragKind === 'relocated-native' && this.dragNativeTab === nativeTab) {
              this.finishDrag();
            }
          })
          .onActionCancel((): void => {
            if (this.dragKind === 'relocated-native' && this.dragNativeTab === nativeTab) {
              this.clearDragState();
            }
          }),
      )

      Row() {
        SymbolGlyph(this.nativeSymbol(nativeTab))
          .fontSize(16)
          .fontColor([this.colors.secondary])
      }
      .width(30)
      .height(30)
      .borderRadius(8)
      .backgroundColor(this.colors.grouped)
      .justifyContent(FlexAlign.Center)

      Column({ space: 2 }) {
        Text(nativeTabChineseLabel(nativeTab))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
        Text(this.selectedTab && this.resolvedTabs().length >= MAX_MOBILE_BOTTOM_TABS
          ? '将替换「' + this.tabLabel(this.selectedTab as XopcMobileTab) + '」'
          : (this.resolvedTabs().length < MAX_MOBILE_BOTTOM_TABS
            ? '拖动进入底栏即可新增'
            : '拖动进入底栏槽位即可替换'))
          .fontSize(11)
          .fontColor(this.colors.tertiary)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      Text(this.selectedTab && this.resolvedTabs().length >= MAX_MOBILE_BOTTOM_TABS
        ? '替换「' + this.tabLabel(this.selectedTab as XopcMobileTab) + '」'
        : (this.resolvedTabs().length < MAX_MOBILE_BOTTOM_TABS ? '加入底栏' : '放回底栏'))
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.accent)
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .borderRadius(14)
        .backgroundColor(this.colors.accentSoft)
        .onClick((): void => {
          if (this.saving || this.dragKind.length > 0) return;
          const tabs = this.resolvedTabs();
          if (tabs.length < MAX_MOBILE_BOTTOM_TABS) {
            const added = insertRelocatedNativeTabIntoBottomBar(this.spacesLayout, nativeTab, tabs.length, this.installedIds());
            if (added) {
              this.selectedTab = '';
              void this.commit(added, '已将「' + nativeTabChineseLabel(nativeTab) + '」加入底栏');
              return;
            }
          }
          if (this.selectedTab) {
            const replaced = dropRelocatedNativeTabIntoBottomBar(
              this.spacesLayout,
              nativeTab,
              this.selectedTab as XopcMobileTab,
              this.installedIds(),
            );
            if (replaced) {
              const targetName = this.tabLabel(this.selectedTab as XopcMobileTab);
              this.selectedTab = '';
              void this.commit(replaced, '已用「' + nativeTabChineseLabel(nativeTab) + '」替换「' + targetName + '」');
              return;
            }
          }
          const next = restoreRelocatedNativeTabInLayout(
            this.spacesLayout,
            nativeTab,
            this.selectedNativeTab(),
          );
          this.selectedTab = '';
          void this.commit(next, '已将「' + nativeTabChineseLabel(nativeTab) + '」放回底栏');
        })
    }
    .width('100%')
    .padding({ left: 8, right: 12, top: 10, bottom: 10 })
    .borderRadius(14)
    .opacity(this.dragKind === 'relocated-native' && this.dragNativeTab === nativeTab ? 0.4 : 1)
    .gesture(
      GestureGroup(
        GestureMode.Sequence,
        LongPressGesture({ duration: 170 }).onAction((event: GestureEvent): void => {
          const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
          this.startRelocatedNativeDrag(nativeTab, finger ? finger.globalX : 0, finger ? finger.globalY : 0);
        }),
        PanGesture({ distance: 1 })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.dragKind !== 'relocated-native' || this.dragNativeTab !== nativeTab) return;
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            if (!finger) return;
            this.updateDragTarget(finger.globalX, finger.globalY);
          })
          .onActionEnd((): void => {
            if (this.dragKind === 'relocated-native' && this.dragNativeTab === nativeTab) {
              this.finishDrag();
            }
          }),
      ).onCancel((): void => {
        if (this.dragKind === 'relocated-native' && this.dragNativeTab === nativeTab) {
          this.clearDragState();
        }
      }),
    )
  }

  @Builder
  private installedSpaceRow(space: XopcSpaceSummary) {
    Column() {
      Row({ space: 10 }) {
        // Immediate drag grip handle
        Row() {
          SymbolGlyph($r('sys.symbol.line_3_horizontal'))
            .fontSize(14)
            .fontColor([this.colors.tertiary])
        }
        .width(24)
        .height(34)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .gesture(
          PanGesture({ distance: 3 })
            .onActionStart((event: GestureEvent): void => {
              const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
              this.startSpaceDrag(space, finger ? finger.globalX : 0, finger ? finger.globalY : 0);
            })
            .onActionUpdate((event: GestureEvent): void => {
              if (this.dragKind !== 'space' || this.dragSpaceId !== space.extensionId) return;
              const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
              if (!finger) return;
              this.updateDragTarget(finger.globalX, finger.globalY);
            })
            .onActionEnd((): void => {
              if (this.dragKind === 'space' && this.dragSpaceId === space.extensionId) {
                this.finishDrag();
              }
            })
            .onActionCancel((): void => {
              if (this.dragKind === 'space' && this.dragSpaceId === space.extensionId) {
                this.clearDragState();
              }
            }),
        )

        Text((space.name || space.extensionId).slice(0, 1).toUpperCase())
          .fontSize(12)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.highlightFg(toneForSpaceSeed(space.extensionId)))
          .textAlign(TextAlign.Center)
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId)))

        Column({ space: 2 }) {
          Text(space.name || space.extensionId)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.isSpacePinned(space.extensionId)
            ? '已固定在底栏'
            : (space.description || (this.resolvedTabs().length < MAX_MOBILE_BOTTOM_TABS
              ? '拖动进入底栏即可新增'
              : '拖动进入底栏槽位即可替换')))
            .fontSize(11)
            .fontColor(this.isSpacePinned(space.extensionId)
              ? this.colors.accent
              : this.colors.tertiary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.isSpacePinned(space.extensionId)) {
          Text('移出')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.grouped)
            .onClick((): void => {
              if (this.saving || this.dragKind.length > 0) return;
              const removed = removeVisibleTabFromBottomBar(
                this.spacesLayout,
                pinnedSpaceTabId(space.extensionId),
                this.installedIds(),
              );
              const next = removed ?? unpinSpaceFromLayout(this.spacesLayout, space.extensionId);
              if (this.selectedTab === pinnedSpaceTabId(space.extensionId)) this.selectedTab = '';
              this.pendingPinSpaceId = '';
              void this.commit(next, '已移出「' + (space.name || space.extensionId) + '」');
            })
        } else {
          Text(this.selectedPinnedSlot() !== undefined
            ? '替换槽位 ' + String(this.selectedPinnedSlot()! + 1)
            : (this.resolvedTabs().length < MAX_MOBILE_BOTTOM_TABS && this.activePinnedEntries().length < MAX_MOBILE_PINNED_SPACES
              ? '加入底栏'
              : (this.selectedNativeTab() && this.activePinnedEntries().length < MAX_MOBILE_PINNED_SPACES
                ? '替换「' + nativeTabChineseLabel(this.selectedNativeTab()!) + '」'
                : '固定')))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.accent)
            .onClick((): void => {
              if (this.saving || this.dragKind.length > 0) return;
              const tabs = this.resolvedTabs();
              const slot = this.selectedPinnedSlot();
              if (slot !== undefined) {
                const next = pinSpaceToLayout(this.spacesLayout, space.extensionId, slot);
                this.pendingPinSpaceId = '';
                this.selectedTab = pinnedSpaceTabId(space.extensionId);
                void this.commit(next, '已固定「' + (space.name || space.extensionId) + '」到底栏');
              } else if (this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
                this.pendingPinSpaceId = space.extensionId;
              } else if (tabs.length < MAX_MOBILE_BOTTOM_TABS) {
                const added = insertSpaceIntoBottomBar(this.spacesLayout, space.extensionId, tabs.length, this.installedIds());
                if (added) {
                  this.pendingPinSpaceId = '';
                  this.selectedTab = '';
                  void this.commit(added, '已将「' + (space.name || space.extensionId) + '」加入底栏');
                }
              } else {
                const targetTab = this.selectedTab ? this.selectedTab as XopcMobileTab : undefined;
                const next = targetTab
                  ? (dropSpaceIntoBottomBar(this.spacesLayout, space.extensionId, targetTab, this.installedIds())
                    ?? pinSpaceToLayout(this.spacesLayout, space.extensionId, undefined, this.selectedNativeTab()))
                  : pinSpaceToLayout(this.spacesLayout, space.extensionId, undefined, this.selectedNativeTab());
                this.pendingPinSpaceId = '';
                this.selectedTab = '';
                void this.commit(next, '已固定「' + (space.name || space.extensionId) + '」到底栏');
              }
            })
        }
      }
      .width('100%')
      .padding({ left: 8, right: 12, top: 10, bottom: 10 })
      .borderRadius(14)
      .opacity(this.dragKind === 'space' && this.dragSpaceId === space.extensionId ? 0.4 : 1)
    }
    .width('100%')
    .gesture(
      GestureGroup(
        GestureMode.Sequence,
        LongPressGesture({ duration: 170 }).onAction((event: GestureEvent): void => {
          const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
          this.startSpaceDrag(space, finger ? finger.globalX : 0, finger ? finger.globalY : 0);
        }),
        PanGesture({ distance: 1 })
          .onActionUpdate((event: GestureEvent): void => {
            if (this.dragKind !== 'space' || this.dragSpaceId !== space.extensionId) return;
            const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
            if (!finger) return;
            this.updateDragTarget(finger.globalX, finger.globalY);
          })
          .onActionEnd((): void => {
            if (this.dragKind === 'space' && this.dragSpaceId === space.extensionId) {
              this.finishDrag();
            }
          }),
      ).onCancel((): void => {
        if (this.dragKind === 'space' && this.dragSpaceId === space.extensionId) {
          this.clearDragState();
        }
      }),
    )
  }
}
