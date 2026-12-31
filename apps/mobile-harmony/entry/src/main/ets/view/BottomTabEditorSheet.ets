import {
  dropRelocatedNativeTabIntoBottomBar,
  dropSpaceIntoBottomBar,
  editModernBottomTabs,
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
  tabDisplayLabel,
  toneForSpaceSeed,
  unpinSpaceFromLayout,
  XopcBottomTabEditorRequest,
  XopcModernBottomTabEdit,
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
import { XopcAssistantRecord } from '../model/assistant';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { XopcSpaceAppIcon } from './CapabilityLogo';
import { XopcRectBox } from './SpaceDragDropDock';

type DragItemKind = '' | 'bar-tab' | 'relocated-native' | 'space';

@ComponentV2
export struct XopcBottomTabEditorSheet {
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Param assistant: XopcAssistantRecord | null = null;
  @Param request: XopcBottomTabEditorRequest | null = null;
  @Event onClose: () => void = (): void => {};
  @Event onApplyLayout: (nextLayout: XopcSpacesLayout) => Promise<void> = async (_next: XopcSpacesLayout): Promise<void> => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local draftLayout: XopcSpacesLayout | null = null;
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

  private editingLayout(): XopcSpacesLayout {
    return this.draftLayout ?? this.spacesLayout;
  }

  private syncRequestSelection(): void {
    const request = this.request;
    if (!request) return;
    this.draftLayout = null;
    this.undoLayout = null;
    this.undoMessage = '';
    const tabs = this.resolvedTabs();
    const activePins = this.activePinnedEntries();
    if (
      request.initialSelectedTab &&
      !this.isLockedTab(request.initialSelectedTab) &&
      tabs.includes(request.initialSelectedTab)
    ) {
      this.selectedTab = request.initialSelectedTab;
    } else {
      this.selectedTab = '';
    }
    if (
      request.pendingExtensionId &&
      !activePins.some((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === request.pendingExtensionId) &&
      activePins.length >= MAX_MOBILE_PINNED_SPACES
    ) {
      this.pendingPinSpaceId = request.pendingExtensionId;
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
    return this.editingLayout().mobilePins
      .slice()
      .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
      .filter((entry: XopcSpaceMobilePinEntry): boolean => installedSet.has(entry.extensionId));
  }

  private isSpacePinned(extensionId: string): boolean {
    return this.activePinnedEntries().some((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === extensionId);
  }

  private resolvedTabs(): XopcMobileTab[] {
    return resolveMobileTabLayout(this.editingLayout(), this.installedIds(), [], Date.now(), true).visibleBottomTabs;
  }

  private relocatedTabs(): XopcReplaceableMobileTab[] {
    return resolveMobileTabLayout(this.editingLayout(), this.installedIds(), [], Date.now(), true).relocatedCoreTabs;
  }

  private spaceByExtensionId(extId: string): XopcSpaceSummary | undefined {
    return this.spaces.find((s: XopcSpaceSummary): boolean => s.extensionId === extId || s.id === extId);
  }

  private spaceName(extId: string): string {
    const found = this.spaceByExtensionId(extId);
    return tabDisplayLabel(found?.name, extId);
  }

  private tabLabel(tab: XopcMobileTab): string {
    if (tab === 'ada') return '助理';
    if (tab === 'more') return '更多';
    if (tab === 'conversations') return '对话';
    if (tab === 'notes') return '笔记';
    if (tab === 'automations') return '自动化';
    if (tab === 'library') return '资料库';
    if (isPinnedSpaceTab(tab)) return this.spaceName(pinnedSpaceIdFromTab(tab));
    return tab;
  }

  private nativeSymbol(tab: XopcReplaceableMobileTab): Resource {
    if (tab === 'conversations') return $r('sys.symbol.ellipsis_bubble');
    if (tab === 'notes') return $r('sys.symbol.doc_text');
    if (tab === 'automations') return $r('sys.symbol.clock');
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
    if (this.saving || this.isLockedTab(tab)) return;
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

    if (tabs.includes('more')) {
      this.finishModernDrag(tabs, kind, barTab, nativeTab, spaceId, pillIdx, removeZone, addMode);
      return;
    }

    if (kind === 'bar-tab' && barTab) {
      const dragged = barTab as XopcMobileTab;
      if (removeZone) {
        const next = removeVisibleTabFromBottomBar(this.editingLayout(), dragged, installedIds);
        if (next) {
          this.commit(next, '已移出「' + label + '」');
        } else {
          this.statusHint = '至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项';
        }
        return;
      }
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 固定在第 1 位';
        return;
      }
      if (pillIdx >= 1 && pillIdx !== fromIdx && pillIdx < tabs.length) {
        const next = reorderVisibleTabInLayout(this.editingLayout(), dragged, pillIdx, installedIds);
        this.commit(next, '已调整「' + label + '」位置');
      }
      return;
    }

    if (kind === 'space' && spaceId.length > 0) {
      if (removeZone && this.isSpacePinned(spaceId)) {
        const next = removeVisibleTabFromBottomBar(this.editingLayout(), pinnedSpaceTabId(spaceId), installedIds);
        if (next) {
          this.commit(next, '已移出「' + label + '」');
        } else {
          this.statusHint = '至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项';
        }
        return;
      }
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 固定在第 1 位';
        return;
      }
      if (addMode && pillIdx >= 1 && pillIdx <= tabs.length) {
        const next = insertSpaceIntoBottomBar(this.editingLayout(), spaceId, pillIdx, installedIds);
        if (next) {
          this.pendingPinSpaceId = '';
          this.commit(next, '已添加「' + label + '」');
        }
        return;
      }
      if (pillIdx >= 1 && pillIdx < tabs.length) {
        const targetTab = tabs[pillIdx];
        const next = dropSpaceIntoBottomBar(this.editingLayout(), spaceId, targetTab, installedIds);
        if (next) {
          this.pendingPinSpaceId = '';
          if (this.isSpacePinned(spaceId)) {
            this.commit(next, '已调整「' + label + '」位置');
          } else {
            this.commit(next, '已替换为「' + label + '」');
          }
        } else if (!this.isSpacePinned(spaceId) && this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
          this.pendingPinSpaceId = spaceId;
          this.statusHint = '最多固定 2 个应用，请拖到应用槽位';
        }
      }
      return;
    }

    if (kind === 'relocated-native' && nativeTab) {
      if (pillIdx === 0) {
        this.statusHint = this.tabLabel('ada') + ' 固定在第 1 位';
        return;
      }
      if (addMode && pillIdx >= 1 && pillIdx <= tabs.length) {
        const next = insertRelocatedNativeTabIntoBottomBar(
          this.editingLayout(),
          nativeTab as XopcReplaceableMobileTab,
          pillIdx,
          installedIds,
        );
        if (next) {
          this.commit(next, '已添加「' + label + '」');
        }
        return;
      }
      if (pillIdx >= 1 && pillIdx < tabs.length) {
        const targetTab = tabs[pillIdx];
        const next = dropRelocatedNativeTabIntoBottomBar(
          this.editingLayout(),
          nativeTab as XopcReplaceableMobileTab,
          targetTab,
          installedIds,
        );
        if (next) {
          this.commit(next, '已替换为「' + label + '」');
        }
      }
    }
  }

  private slotShiftX(index: number): number {
    const pill = this.pillBox;
    const tabs = this.resolvedTabs();
    if (tabs.includes('more')) return 0;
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
    if (this.isLockedTab(tab)) return false;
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

  private isLockedTab(tab: XopcMobileTab): boolean {
    return tab === 'ada' || tab === 'more';
  }

  private editModern(tabs: XopcMobileTab[], tab: XopcMobileTab, index: number, edit: XopcModernBottomTabEdit): void {
    const layout = this.editingLayout();
    const resolved = resolveMobileTabLayout(layout, this.installedIds(), [], Date.now(), true);
    const next = editModernBottomTabs(layout, tabs, tab, index, edit, resolved.mobilePinOrigins);
    if (!next) {
      this.statusHint = edit === 'insert' ? '底栏或应用位置已满' : '请选择可编辑的位置';
      return;
    }
    this.pendingPinSpaceId = '';
    this.selectedTab = '';
    this.commit(next, '已调整底栏');
  }

  private finishModernDrag(tabs: XopcMobileTab[], kind: DragItemKind, barTab: XopcMobileTab,
    nativeTab: XopcReplaceableMobileTab | '', spaceId: string, index: number,
    remove: boolean, insert: boolean): void {
    const source = kind === 'bar-tab' ? barTab : kind === 'space' ? pinnedSpaceTabId(spaceId) : nativeTab;
    if (!source) return;
    if (remove) {
      this.editModern(tabs, source, index, 'remove');
    } else if (index >= 0) {
      if (kind === 'bar-tab' || tabs.includes(source)) {
        if (source !== tabs[index]) this.editModern(tabs, source, index, 'move');
      } else {
        this.editModern(tabs, source, index, insert ? 'insert' : 'replace');
      }
    }
  }

  private addModernTab(tabs: XopcMobileTab[], tab: XopcMobileTab): void {
    if (tabs.includes(tab)) {
      this.editModern(tabs, tab, -1, 'remove');
      return;
    }
    const selected = this.selectedTab ? tabs.indexOf(this.selectedTab) : -1;
    const pinsFull = isPinnedSpaceTab(tab) && this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES;
    if (selected >= 0) this.editModern(tabs, tab, selected, 'replace');
    else if (tabs.length < MAX_MOBILE_BOTTOM_TABS && !pinsFull) this.editModern(tabs, tab, tabs.indexOf('more'), 'insert');
    else this.statusHint = '先选择要替换的位置';
  }

  private contextHint(): string {
    if (this.hoverRemoveZone) return this.canRemoveDraggedBarTab() ? '松手移出' : '至少保留 2 项';
    if (this.statusHint) return this.statusHint;
    if (this.selectedTab) return '点选下方替换「' + this.tabLabel(this.selectedTab as XopcMobileTab) + '」';
    return '拖动排序 · 拖出移走';
  }

  private slotIndices(): number[] {
    const list: number[] = [];
    for (let i = 0; i < MAX_MOBILE_BOTTOM_TABS; i++) {
      list.push(i);
    }
    return list;
  }

  @Builder
  private sixDotGrip() {
    Column({ space: 3 }) {
      ForEach([0, 1, 2], (_row: number): void => {
        Row({ space: 3 }) {
          Row().width(2.5).height(2.5).borderRadius(1.5).backgroundColor(this.colors.tertiary).opacity(0.55)
          Row().width(2.5).height(2.5).borderRadius(1.5).backgroundColor(this.colors.tertiary).opacity(0.55)
        }
      }, (row: number): string => String(row))
    }
    .width(22)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  private commit(nextLayout: XopcSpacesLayout, summary: string): void {
    if (this.saving || this.editingLayout() === nextLayout) return;
    const previous = this.editingLayout();
    this.draftLayout = nextLayout === this.spacesLayout ? null : nextLayout;
    this.errorMessage = '';
    this.statusHint = '';
    if (summary.length > 0) {
      this.undoLayout = previous;
      this.undoMessage = summary;
    }
  }

  private closeEditor(): void {
    if (!this.saving && this.dragKind.length === 0) this.onClose();
  }

  private async saveEditor(): Promise<void> {
    if (this.saving || this.dragKind.length > 0) return;
    if (!this.draftLayout) {
      this.onClose();
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.onApplyLayout(this.draftLayout);
      this.onClose();
    } catch (err) {
      this.errorMessage = '保存失败，请重试';
    } finally {
      this.saving = false;
    }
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
          XopcAssistantAvatar({
            extent: 22, compact: true, activePage: false,
            agentId: this.assistant?.agentId ?? '',
            appearance: this.assistant?.appearance ?? 'loopi',
            revision: this.assistant?.revision ?? 0,
          })
        } else if (tab === 'conversations' || tab === 'notes' || tab === 'automations' || tab === 'library' || tab === 'more') {
          Image(tab === 'conversations'
            ? $r('app.media.chat_dock_conversations')
            : tab === 'notes'
              ? $r('app.media.chat_dock_notes')
              : tab === 'automations'
                ? $r('app.media.more_automations')
                : (tab === 'library' ? $r('app.media.chat_dock_library') : $r('app.media.chat_dock_more')))
            .width(20).height(20)
            .fillColor(this.selectedTab === tab || this.isExternalSlotHighlighted(tab)
              ? this.colors.accent
              : this.colors.secondary)
        } else if (isPinnedSpaceTab(tab)) {
          XopcSpaceAppIcon({
            iconUrl: this.spaceByExtensionId(pinnedSpaceIdFromTab(tab))?.iconUrl ?? '',
            icon: this.spaceByExtensionId(pinnedSpaceIdFromTab(tab))?.icon ?? '',
            label: this.tabLabel(tab),
            seed: pinnedSpaceIdFromTab(tab),
            extent: 20,
            radius: 6,
          })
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
          .width('100%')
          .constraintSize({ maxWidth: 80 })
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .id('bottom-tab-editor-slot-' + tab)
      .accessibilityText(this.tabLabel(tab))
      .width('100%')
      .height(48)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 6, right: 6 })
      .borderRadius(24)
      .backgroundColor(
        this.dragKind === 'bar-tab' && this.dragBarTab === tab
          ? (this.hoverRemoveZone ? this.colors.dangerSoft : this.colors.accentSoft)
          : (this.isExternalSlotHighlighted(tab) || this.selectedTab === tab
            ? this.colors.accentSoft
            : (this.isExternalSlotRejected(tab) ? this.colors.grouped : Color.Transparent)),
      )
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
        if (this.isLockedTab(tab)) {
          this.statusHint = '此入口固定在底栏';
        } else {
          this.statusHint = '';
          this.selectedTab = this.selectedTab === tab ? '' : tab;
        }
      })
      .gesture(
        PanGesture({ distance: 4 })
          .onActionStart((event: GestureEvent): void => {
            if (this.isLockedTab(tab)) {
              this.statusHint = '此入口固定在底栏';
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

      if (this.isLockedTab(tab)) {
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
            const tabs = this.resolvedTabs();
            if (tabs.includes('more')) {
              this.editModern(tabs, tab, -1, 'remove');
              return;
            }
            const extId = pinnedSpaceIdFromTab(tab);
            const title = this.tabLabel(tab);
            const removed = removeVisibleTabFromBottomBar(this.editingLayout(), tab, this.installedIds());
            const next = removed ?? unpinSpaceFromLayout(this.editingLayout(), extId);
            if (this.selectedTab === tab) this.selectedTab = '';
            this.pendingPinSpaceId = '';
            this.commit(next, '已将「' + title + '」移出底栏');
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
    .backgroundColor(this.hoverPillIndex >= 1 ? this.colors.accentSoft : this.colors.grouped)
    .translate({ x: this.slotShiftX(this.resolvedTabs().length), y: 0 })
    .animation({ duration: 150, curve: Curve.EaseOut })
  }

  @Builder
  private floatingDragPill() {
    Row({ space: 8 }) {
      if (this.dragKind === 'space' || (this.dragKind === 'bar-tab' && this.dragBarTab && isPinnedSpaceTab(this.dragBarTab as XopcMobileTab))) {
        XopcSpaceAppIcon({
          iconUrl: this.spaceByExtensionId(this.dragSpaceId)?.iconUrl ?? '',
          icon: this.spaceByExtensionId(this.dragSpaceId)?.icon ?? '',
          label: this.dragLabel,
          seed: this.dragSpaceId,
          extent: 24,
          radius: 7,
        })
      } else if (this.dragKind === 'relocated-native' && this.dragNativeTab) {
        if (this.dragNativeTab === 'library' || this.dragNativeTab === 'notes') {
          Image(this.dragNativeTab === 'notes' ? $r('app.media.chat_dock_notes') : $r('app.media.chat_dock_library'))
            .width(16).height(16)
            .fillColor(this.hoverRemoveZone ? this.colors.danger : this.colors.accent)
        } else {
          SymbolGlyph(this.nativeSymbol(this.dragNativeTab as XopcReplaceableMobileTab))
            .fontSize(15)
            .fontColor([this.hoverRemoveZone ? this.colors.danger : this.colors.accent])
        }
      } else if (this.dragKind === 'bar-tab' && this.dragBarTab) {
        if (this.dragBarTab === 'library' || this.dragBarTab === 'notes') {
          Image(this.dragBarTab === 'notes' ? $r('app.media.chat_dock_notes') : $r('app.media.chat_dock_library'))
            .width(16).height(16)
            .fillColor(this.hoverRemoveZone ? this.colors.danger : this.colors.accent)
        } else {
          SymbolGlyph(this.nativeSymbol(this.dragBarTab as XopcReplaceableMobileTab))
            .fontSize(15)
            .fontColor([this.hoverRemoveZone ? this.colors.danger : this.colors.accent])
        }
      }
      Text(this.dragLabel)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.hoverRemoveZone ? this.colors.danger : this.colors.foreground)
        .constraintSize({ maxWidth: 180 })
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .padding({ left: 10, right: 14, top: 8, bottom: 8 })
    .borderRadius(22)
    .backgroundColor(this.hoverRemoveZone ? this.colors.dangerSoft : this.colors.panel)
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
          this.closeEditor();
        })

      Column({ space: 12 }) {
        // Subtle grabber
        Row() {
          Row()
            .width(36)
            .height(4)
            .borderRadius(2)
            .backgroundColor(this.colors.border)
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)

        Row({ space: 12 }) {
          Button({ type: ButtonType.Circle, stateEffect: false }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(15).fontColor([this.colors.secondary])
          }
          .id('bottom-tab-editor-close')
          .accessibilityText('关闭')
          .width(36).height(36).padding(0)
          .backgroundColor(this.colors.input)
          .onClick((): void => { this.closeEditor(); })

          Text('编辑底栏')
            .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .textAlign(TextAlign.Center)
            .layoutWeight(1)

          Button(this.saving ? '保存中' : '完成', { type: ButtonType.Capsule })
            .id('bottom-tab-editor-done')
            .height(34).padding({ left: 14, right: 14 })
            .fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
            .enabled(!this.saving)
            .onClick((): void => { void this.saveEditor(); })
        }.width('100%').alignItems(VerticalAlign.Center)

        // Hero Dock Stage Card
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            Row({ space: 4 }) {
              ForEach(this.slotIndices(), (slotIdx: number): void => {
                Row()
                  .width(slotIdx < this.resolvedTabs().length ? 12 : 6)
                  .height(4)
                  .borderRadius(2)
                  .backgroundColor(slotIdx < this.resolvedTabs().length ? this.colors.foreground : this.colors.border)
                  .opacity(slotIdx < this.resolvedTabs().length ? 0.72 : 0.7)
                  .animation({ duration: 180, curve: Curve.EaseOut })
              }, (slotIdx: number): string => String(slotIdx))
              Text(String(this.resolvedTabs().length) + '/' + String(MAX_MOBILE_BOTTOM_TABS))
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .margin({ left: 4 })
            }
            .alignItems(VerticalAlign.Center)
            .layoutWeight(1)

            if (this.selectedTab && this.dragKind.length === 0 && this.resolvedTabs().length > MIN_MOBILE_BOTTOM_TABS) {
              Text('移出')
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.danger)
                .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                .borderRadius(12)
                .backgroundColor(this.colors.dangerSoft)
                .onClick((): void => {
                  if (this.saving || !this.selectedTab) return;
                  const target = this.selectedTab as XopcMobileTab;
                  const tabs = this.resolvedTabs();
                  if (tabs.includes('more')) {
                    this.editModern(tabs, target, -1, 'remove');
                    return;
                  }
                  const next = removeVisibleTabFromBottomBar(this.editingLayout(), target, this.installedIds());
                  if (next) {
                    const name = this.tabLabel(target);
                    this.selectedTab = '';
                    this.pendingPinSpaceId = '';
                    this.commit(next, '已移出「' + name + '」');
                  }
                })
            } else if (hasBottomTabCustomization(this.editingLayout()) && this.dragKind.length === 0) {
              Text('重置')
                .id('bottom-tab-editor-reset')
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                .borderRadius(12)
                .backgroundColor(this.colors.panel)
                .onClick((): void => {
                  this.selectedTab = '';
                  this.pendingPinSpaceId = '';
                  this.commit(resetBottomTabsLayout(this.editingLayout()), '已恢复默认');
                })
            }
          }
          .width('100%')
          .height(24)
          .padding({ left: 4, right: 4 })
          .alignItems(VerticalAlign.Center)

          // Floating Dock Pill (panel layered on input stage)
          Row({ space: 4 }) {
            ForEach(this.resolvedTabs(), (tab: XopcMobileTab): void => {
              if (tab === 'more' && this.isAddModeExternalDrag()) this.addGhostSlot()
              this.previewSlot(tab)
            }, (tab: XopcMobileTab): string => tab)

            if (this.isAddModeExternalDrag() && !this.resolvedTabs().includes('more')) {
              this.addGhostSlot()
            }
          }
          .width('100%')
          .padding(5)
          .borderRadius(30)
          .backgroundColor(this.colors.panel)
          .onAreaChange((_old: Area, next: Area): void => {
            this.pillBox = this.toRectBox(next);
          })

          // Single fixed-slot contextual status / drag-remove / undo / error footer
          Row({ space: 8 }) {
            if (this.canShowRemoveZone()) {
              Text(
                !this.canRemoveDraggedBarTab()
                  ? ('至少保留 ' + String(MIN_MOBILE_BOTTOM_TABS) + ' 项')
                  : (this.hoverRemoveZone ? ('松手移出「' + this.dragLabel + '」') : '向下拖出移走'),
              )
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(
                  this.hoverRemoveZone && this.canRemoveDraggedBarTab()
                    ? this.colors.onAccent
                    : (this.canRemoveDraggedBarTab() ? this.colors.danger : this.colors.secondary),
                )
                .textAlign(TextAlign.Center)
                .width('100%')
                .padding({ left: 12, right: 12, top: 4, bottom: 4 })
                .borderRadius(12)
                .backgroundColor(
                  this.hoverRemoveZone && this.canRemoveDraggedBarTab()
                    ? this.colors.danger
                    : (this.canRemoveDraggedBarTab() ? this.colors.dangerSoft : this.colors.panel),
                )
            } else if (this.errorMessage.length > 0) {
              Text(this.errorMessage)
                .fontSize(12)
                .fontColor(this.colors.danger)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            } else if (this.undoMessage && this.undoLayout && !this.statusHint && !this.selectedTab && this.dragKind.length === 0) {
              Text(this.undoMessage)
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1)
              Text('撤销')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .onClick((): void => {
                  if (!this.undoLayout || this.saving) return;
                  const previous = this.undoLayout;
                  this.undoLayout = null;
                  this.undoMessage = '';
                  this.commit(previous, '');
                })
            } else {
              Text(this.contextHint())
                .fontSize(11)
                .fontColor(this.hoverRemoveZone ? this.colors.danger : (this.selectedTab ? this.colors.accent : this.colors.secondary))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .width('100%')
          .height(24)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .padding(12)
        .borderRadius(22)
        .backgroundColor(this.colors.surface)

        // Scrollable lower list (relocated native tabs + custom apps)
        Scroll() {
          Column({ space: 14 }) {
            if (this.pendingPinSpaceId.length > 0) {
              Column({ space: 10 }) {
                Row() {
                  Text('选择替换位置')
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                  Text('取消')
                    .fontSize(12)
                    .fontColor(this.colors.accent)
                    .onClick((): void => { this.pendingPinSpaceId = ''; })
                }.width('100%')
                Row({ space: 8 }) {
                  ForEach(this.activePinnedEntries(), (entry: XopcSpaceMobilePinEntry): void => {
                    Button(this.spaceName(entry.extensionId), { type: ButtonType.Capsule })
                      .layoutWeight(1)
                      .height(34)
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.foreground)
                      .backgroundColor(this.colors.panel)
                      .enabled(!this.saving)
                      .onClick((): void => {
                        const targetId = this.pendingPinSpaceId;
                        const tabs = this.resolvedTabs();
                        if (tabs.includes('more')) {
                          this.editModern(tabs, pinnedSpaceTabId(targetId), tabs.indexOf(pinnedSpaceTabId(entry.extensionId)), 'replace');
                          return;
                        }
                        const next = dropSpaceIntoBottomBar(
                          this.editingLayout(),
                          targetId,
                          pinnedSpaceTabId(entry.extensionId),
                          this.installedIds(),
                        ) ?? pinSpaceToLayout(this.editingLayout(), targetId, entry.slot);
                        this.pendingPinSpaceId = '';
                        this.selectedTab = pinnedSpaceTabId(targetId);
                        this.commit(next, '已替换为「' + this.spaceName(targetId) + '」');
                      })
                  }, (entry: XopcSpaceMobilePinEntry): string => entry.extensionId)
                }
                .width('100%')
              }
              .width('100%')
              .padding(12)
              .borderRadius(18)
              .backgroundColor(this.colors.accentSoft)
            }

            if (this.relocatedTabs().length > 0) {
              Column({ space: 8 }) {
                Text('系统入口')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ left: 4, right: 4 })
                  .width('100%')
                Column() {
                  ForEach(this.relocatedTabs(), (nativeTab: XopcReplaceableMobileTab): void => {
                    this.relocatedNativeRow(nativeTab)
                  }, (nativeTab: XopcReplaceableMobileTab): string => nativeTab)
                }
                .width('100%')
                .borderRadius(18)
                .backgroundColor(this.colors.surface)
              }
              .width('100%')
            }

            if (this.installedSpaces().length > 0) {
              Column({ space: 8 }) {
                Row() {
                  Text('个人应用')
                    .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary).layoutWeight(1)
                  Text(String(this.activePinnedEntries().length) + '/' + String(MAX_MOBILE_PINNED_SPACES))
                    .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary)
                }
                .width('100%')
                .padding({ left: 4, right: 4 })
                Column({ space: 2 }) {
                  ForEach(this.installedSpaces(), (space: XopcSpaceSummary): void => {
                    this.installedSpaceRow(space)
                  }, (space: XopcSpaceSummary): string => space.extensionId)
                }.width('100%').borderRadius(18).backgroundColor(this.colors.surface)
              }.width('100%')
            } else if (this.relocatedTabs().length === 0) {
              Text('暂无个人应用')
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 14, bottom: 14 })
                .borderRadius(16)
                .backgroundColor(this.colors.surface)
            }

          }
          .width('100%')
          .padding({ bottom: 8 })
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .enableScrollInteraction(this.dragKind.length === 0)
      }
      .width('100%')
      .height(this.installedSpaces().length > 1 ? '56%' : '46%')
      .padding({ left: 20, right: 20, top: 10, bottom: 20 })
      .borderRadius({ topLeft: 24, topRight: 24 })
      .backgroundColor(this.colors.panel)
      .onClick((): void => {})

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
        this.sixDotGrip()
      }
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
        if (nativeTab === 'library' || nativeTab === 'notes') {
          Image(nativeTab === 'notes' ? $r('app.media.chat_dock_notes') : $r('app.media.chat_dock_library'))
            .width(17).height(17)
            .fillColor(this.colors.secondary)
        } else {
          SymbolGlyph(this.nativeSymbol(nativeTab))
            .fontSize(16)
            .fontColor([this.colors.secondary])
        }
      }
      .width(32)
      .height(32)
      .borderRadius(10)
      .backgroundColor(this.colors.panel)
      .justifyContent(FlexAlign.Center)

      Text(this.tabLabel(nativeTab))
        .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)

      Text((this.selectedTab || this.resolvedTabs().length >= MAX_MOBILE_BOTTOM_TABS) ? '替换' : '添加')
        .id('bottom-tab-editor-add-' + nativeTab)
        .accessibilityText('添加' + this.tabLabel(nativeTab))
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.accent)
        .padding({ left: 13, right: 13, top: 6, bottom: 6 })
        .borderRadius(14)
        .backgroundColor(this.colors.accentSoft)
        .onClick((): void => {
          if (this.saving || this.dragKind.length > 0) return;
          const tabs = this.resolvedTabs();
          if (tabs.includes('more')) {
            this.addModernTab(tabs, nativeTab);
            return;
          }
          if (tabs.length < MAX_MOBILE_BOTTOM_TABS) {
            const added = insertRelocatedNativeTabIntoBottomBar(this.editingLayout(), nativeTab, tabs.length, this.installedIds());
            if (added) {
              this.selectedTab = '';
              this.commit(added, '已添加「' + nativeTabChineseLabel(nativeTab) + '」');
              return;
            }
          }
          if (this.selectedTab) {
            const replaced = dropRelocatedNativeTabIntoBottomBar(
              this.editingLayout(),
              nativeTab,
              this.selectedTab as XopcMobileTab,
              this.installedIds(),
            );
            if (replaced) {
              this.selectedTab = '';
              this.commit(replaced, '已替换为「' + nativeTabChineseLabel(nativeTab) + '」');
              return;
            }
          }
          const next = restoreRelocatedNativeTabInLayout(
            this.editingLayout(),
            nativeTab,
            this.selectedNativeTab(),
          );
          this.selectedTab = '';
          this.commit(next, '已添加「' + nativeTabChineseLabel(nativeTab) + '」');
        })
    }
    .width('100%')
    .padding({ left: 8, right: 12, top: 6, bottom: 6 })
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
          this.sixDotGrip()
        }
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

        if (space.iconUrl && space.iconUrl.length > 0) {
          Image(space.iconUrl)
            .width(30)
            .height(30)
            .borderRadius(9)
            .objectFit(ImageFit.Cover)
        } else if (space.icon && space.icon.trim().length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            Text(space.icon.trim())
              .fontSize(16)
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId)))
        } else {
          Text((space.name || space.extensionId).slice(0, 1).toUpperCase())
            .fontSize(12)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.colors.highlightFg(toneForSpaceSeed(space.extensionId)))
            .textAlign(TextAlign.Center)
            .width(30)
            .height(30)
            .borderRadius(9)
            .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId)))
        }

        Row({ space: 6 }) {
          Text(space.name || space.extensionId)
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
          if (this.isSpacePinned(space.extensionId)) {
            Text('底栏中')
              .fontSize(10)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(10)
              .backgroundColor(this.colors.accentSoft)
          }
        }
        .alignItems(VerticalAlign.Center)
        .layoutWeight(1)

        if (this.isSpacePinned(space.extensionId)) {
          Text('移出')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .padding({ left: 13, right: 13, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.panel)
            .onClick((): void => {
              if (this.saving || this.dragKind.length > 0) return;
              const tabs = this.resolvedTabs();
              if (tabs.includes('more')) {
                this.addModernTab(tabs, pinnedSpaceTabId(space.extensionId));
                return;
              }
              const removed = removeVisibleTabFromBottomBar(
                this.editingLayout(),
                pinnedSpaceTabId(space.extensionId),
                this.installedIds(),
              );
              const next = removed ?? unpinSpaceFromLayout(this.editingLayout(), space.extensionId);
              if (this.selectedTab === pinnedSpaceTabId(space.extensionId)) this.selectedTab = '';
              this.pendingPinSpaceId = '';
              this.commit(next, '已移出「' + (space.name || space.extensionId) + '」');
            })
        } else {
          Text((this.selectedTab || this.resolvedTabs().length >= MAX_MOBILE_BOTTOM_TABS) ? '替换' : '添加')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .padding({ left: 13, right: 13, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.accentSoft)
            .onClick((): void => {
              if (this.saving || this.dragKind.length > 0) return;
              const tabs = this.resolvedTabs();
              if (tabs.includes('more')) {
                this.addModernTab(tabs, pinnedSpaceTabId(space.extensionId));
                return;
              }
              const slot = this.selectedPinnedSlot();
              if (slot !== undefined) {
                const next = pinSpaceToLayout(this.editingLayout(), space.extensionId, slot);
                this.pendingPinSpaceId = '';
                this.selectedTab = pinnedSpaceTabId(space.extensionId);
                this.commit(next, '已替换为「' + (space.name || space.extensionId) + '」');
              } else if (this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
                this.pendingPinSpaceId = space.extensionId;
              } else if (tabs.length < MAX_MOBILE_BOTTOM_TABS) {
                const added = insertSpaceIntoBottomBar(this.editingLayout(), space.extensionId, tabs.length, this.installedIds());
                if (added) {
                  this.pendingPinSpaceId = '';
                  this.selectedTab = '';
                  this.commit(added, '已添加「' + (space.name || space.extensionId) + '」');
                }
              } else {
                const targetTab = this.selectedTab ? this.selectedTab as XopcMobileTab : undefined;
                const next = targetTab
                  ? (dropSpaceIntoBottomBar(this.editingLayout(), space.extensionId, targetTab, this.installedIds())
                    ?? pinSpaceToLayout(this.editingLayout(), space.extensionId, undefined, this.selectedNativeTab()))
                  : pinSpaceToLayout(this.editingLayout(), space.extensionId, undefined, this.selectedNativeTab());
                this.pendingPinSpaceId = '';
                this.selectedTab = '';
                this.commit(next, '已固定「' + (space.name || space.extensionId) + '」');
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
