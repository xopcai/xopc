import {
  evaluateBottomTabDrop,
  nativeTabChineseLabel,
  tabDisplayLabel,
} from '../common/bottomTabLayoutEditor';
import {
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import {
  createEmptySpacesLayout,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcSpaceAppIcon } from './CapabilityLogo';

export interface XopcRectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

@ComponentV2
export struct XopcSpaceDragDropDock {
  @Param draggedSpace: XopcSpaceSummary = {
    id: '',
    extensionId: '',
    name: '',
    description: '',
    status: 'installed',
    updatedAt: '',
  };
  @Param visibleTabs: XopcMobileTab[] = [];
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spaceLabels: Record<string, string> = {};
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Param installedExtensionIds: string[] = [];
  @Param hoveredTab: XopcMobileTab | '' = '';
  @Param hoveringUnpinZone: boolean = false;
  @Param isDraggedPinned: boolean = false;
  @Event onSlotArea: (tab: XopcMobileTab, box: XopcRectBox) => void = (_tab: XopcMobileTab, _box: XopcRectBox): void => {};
  @Event onUnpinZoneArea: (box: XopcRectBox) => void = (_box: XopcRectBox): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private spaceById(spaceId: string): XopcSpaceSummary | undefined {
    return this.spaces.find((s: XopcSpaceSummary): boolean => s.extensionId === spaceId || s.id === spaceId);
  }

  private tabLabel(tab: XopcMobileTab): string {
    if (tab === 'ada') return 'Ada';
    if (tab === 'conversations') return '对话';
    if (tab === 'notes') return '笔记';
    if (tab === 'automations') return '自动化';
    if (tab === 'library') return '资料库';
    if (isPinnedSpaceTab(tab)) {
      const id = pinnedSpaceIdFromTab(tab);
      return tabDisplayLabel(this.spaceById(id)?.name || this.spaceLabels[id], id);
    }
    return tab;
  }

  private nativeSymbol(tab: XopcMobileTab): Resource {
    if (tab === 'conversations') return $r('sys.symbol.ellipsis_bubble');
    if (tab === 'notes') return $r('sys.symbol.doc_text');
    if (tab === 'automations') return $r('sys.symbol.clock');
    if (tab === 'library') return $r('sys.symbol.doc');
    return $r('sys.symbol.wand_and_stars');
  }

  private calloutText(): string {
    const draggedName = this.draggedSpace.name || this.draggedSpace.extensionId;
    if (this.hoveringUnpinZone && this.isDraggedPinned) {
      return '松手取消「' + draggedName + '」的底栏固定';
    }
    if (!this.hoveredTab) {
      return this.isDraggedPinned
        ? '拖到另一应用可互换位置，或拖到上方取消固定'
        : '拖到下方底栏槽位即可固定';
    }
    const outcome = evaluateBottomTabDrop(
      this.spacesLayout,
      this.draggedSpace.extensionId,
      this.hoveredTab as XopcMobileTab,
      this.installedExtensionIds,
    );
    if (outcome.kind === 'locked-ada') return 'Ada 永久锁定在第 1 位';
    if (outcome.kind === 'same-slot') return '「' + draggedName + '」已在底栏，可拖到上方取消固定';
    if (outcome.kind === 'pin-replacing-native' && outcome.nativeTab) {
      return '松手固定 ·「' + nativeTabChineseLabel(outcome.nativeTab) + '」将移至侧栏顶部';
    }
    if (outcome.kind === 'replace-pinned' && outcome.existingExtensionId) {
      const existingName = this.spaceLabels[outcome.existingExtensionId] || outcome.existingExtensionId;
      return '松手替换「' + existingName + '」';
    }
    if (outcome.kind === 'swap-pinned') return '松手互换两个应用的位置';
    if (outcome.kind === 'slots-full') return '已满 2 个应用，请拖到已有应用槽位替换';
    return '松手取消底栏固定';
  }

  private slotAcceptsDrop(tab: XopcMobileTab): boolean {
    const outcome = evaluateBottomTabDrop(
      this.spacesLayout,
      this.draggedSpace.extensionId,
      tab,
      this.installedExtensionIds,
    );
    return outcome.kind === 'pin-replacing-native'
      || outcome.kind === 'replace-pinned'
      || outcome.kind === 'swap-pinned';
  }

  private toRectBox(area: Area): XopcRectBox {
    const x = Number(area.globalPosition.x ?? 0);
    const y = Number(area.globalPosition.y ?? 0);
    const w = Number(area.width ?? 0);
    const h = Number(area.height ?? 0);
    return { left: x, top: y, right: x + w, bottom: y + h };
  }

  build() {
    Column({ space: 10 }) {
      if (this.isDraggedPinned) {
        Text('拖到此处取消底栏固定')
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.hoveringUnpinZone ? this.colors.onAccent : this.colors.danger)
          .padding({ left: 16, right: 16, top: 9, bottom: 9 })
          .borderRadius(18)
          .backgroundColor(this.hoveringUnpinZone ? this.colors.danger : this.colors.dangerSoft)
          .onAreaChange((_old: Area, next: Area): void => {
            this.onUnpinZoneArea(this.toRectBox(next));
          })
      }

      Text(this.calloutText())
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.hoveringUnpinZone ? this.colors.danger : this.colors.accent)
        .padding({ left: 14, right: 14, top: 7, bottom: 7 })
        .borderRadius(16)
        .backgroundColor(this.hoveringUnpinZone ? this.colors.dangerSoft : this.colors.panel)

      Row({ space: 4 }) {
        ForEach(this.visibleTabs, (tab: XopcMobileTab): void => {
          Column({ space: 2 }) {
            if (isPinnedSpaceTab(tab)) {
              XopcSpaceAppIcon({
                iconUrl: this.spaceById(pinnedSpaceIdFromTab(tab))?.iconUrl ?? '',
                icon: this.spaceById(pinnedSpaceIdFromTab(tab))?.icon ?? '',
                label: this.tabLabel(tab),
                seed: pinnedSpaceIdFromTab(tab),
                extent: 20,
                radius: 6,
              })
            } else if (tab === 'notes' || tab === 'library' || tab === 'automations') {
              Image(tab === 'notes'
                ? $r('app.media.chat_dock_notes')
                : (tab === 'automations' ? $r('app.media.more_automations') : $r('app.media.chat_dock_library')))
                .width(18).height(18)
                .fillColor(this.hoveredTab === tab && this.slotAcceptsDrop(tab) ? this.colors.accent : this.colors.secondary)
            } else {
              SymbolGlyph(this.nativeSymbol(tab))
                .fontSize(16)
                .fontColor([this.hoveredTab === tab && this.slotAcceptsDrop(tab) ? this.colors.accent : this.colors.secondary])
            }
            Text(this.tabLabel(tab))
              .fontSize(10)
              .fontWeight(this.hoveredTab === tab ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(tab === 'ada'
                ? this.colors.tertiary
                : (this.hoveredTab === tab && this.slotAcceptsDrop(tab) ? this.colors.accent : this.colors.foreground))
              .width('100%')
              .constraintSize({ maxWidth: 80 })
              .textAlign(TextAlign.Center)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .height(48)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .padding({ left: 6, right: 6 })
          .borderRadius(24)
          .opacity(tab === 'ada' ? 0.55 : (this.slotAcceptsDrop(tab) ? 1 : 0.72))
          .backgroundColor(this.hoveredTab === tab && this.slotAcceptsDrop(tab)
            ? this.colors.accentSoft
            : (this.hoveredTab === tab ? this.colors.grouped : Color.Transparent))
          .onAreaChange((_old: Area, next: Area): void => {
            this.onSlotArea(tab, this.toRectBox(next));
          })
        }, (tab: XopcMobileTab): string => tab + ':' + this.hoveredTab)
      }
      .width('100%')
      .constraintSize({ maxWidth: 440 })
      .padding(6)
      .borderRadius(30)
      .backgroundColor(this.colors.panel)
    }
    .id('spaces-drag-drop-dock')
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 24 })
    .alignItems(HorizontalAlign.Center)
  }
}

@ComponentV2
export struct XopcSpaceDragPreviewPill {
  @Param space: XopcSpaceSummary = {
    id: '',
    extensionId: '',
    name: '',
    description: '',
    status: 'installed',
    updatedAt: '',
  };
  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Row({ space: 8 }) {
      XopcSpaceAppIcon({
        iconUrl: this.space.iconUrl ?? '',
        icon: this.space.icon ?? '',
        label: tabDisplayLabel(this.space.name, this.space.extensionId),
        seed: this.space.extensionId || this.space.id,
        extent: 26,
        radius: 8,
      })
      Text(tabDisplayLabel(this.space.name, this.space.extensionId))
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground)
        .constraintSize({ maxWidth: 180 })
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .padding({ left: 10, right: 14, top: 7, bottom: 7 })
    .borderRadius(22)
    .backgroundColor(this.colors.accentSoft)
  }
}
