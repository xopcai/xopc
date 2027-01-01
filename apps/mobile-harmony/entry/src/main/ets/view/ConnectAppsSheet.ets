import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { nameCapabilityPrompt } from '../common/capabilityText';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcCapabilityItem } from '../repository/capabilitiesRepository';
import { XopcReportedCapability } from '../repository/deviceConnectionsRepository';
import { appSettings } from '../service/settings';
import {
  classifyConnectCapability,
  deviceCapabilitySymbol,
  filterCapabilityItems,
  filterDeviceCapabilities,
  isConnectorConnected,
  XopcConnectAppsViewModel,
} from '../viewmodel/connectAppsViewModel';
import {
  buildConnectionElevatorSections,
  CapabilityCategorySection,
  ELEVATOR_SECTION_AVAILABLE,
  ELEVATOR_SECTION_DEVICE,
  ELEVATOR_SECTION_INSTALLED,
  ElevatorTab,
  resolveElevatorActiveSection,
} from '../viewmodel/capabilityElevator';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcCapabilityLogo } from './CapabilityLogo';
import { capabilityDrawerHeight, XopcCapabilityPanelView } from './CapabilityPanelView';
import { XopcActiveSearchChip, XopcBottomActionSearchBar, XopcDockCreateButton, XopcEmptyHint, XopcErrorState, XopcListSkeleton } from './MobileComponents';

@ComponentV2
export struct XopcConnectAppsSheet {
  @Param store: XopcConnectAppsViewModel = new XopcConnectAppsViewModel();
  @Param activeView: string = 'discover';
  @Event onActiveViewChange: (view: string) => void = (_view: string): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onUseInChat: (prompt: string) => void = (_prompt: string): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local activeSectionId: string = '';
  private elevatorJumping: boolean = false;
  private elevatorJumpTimer: number = -1;
  private previousIds: string[] = [];
  @Local recentId: string = '';
  @Local scopedList: boolean = false;
  private discoverQuery: string = '';
  private chipScroller: Scroller = new Scroller();
  @Local searchOpen: boolean = false;
  private listScroller: Scroller = new Scroller();
  @Local searchQuery: string = '';
  @Local detailItem?: XopcCapabilityItem;
  @Local detailOpen: boolean = false;
  @Local detailExpanded: boolean = false;
  private pendingChatPrompt: string = '';

  aboutToAppear(): void {
    this.previousIds = this.installedIds();
    void this.store.load(false);
  }

  aboutToDisappear(): void {
    clearTimeout(this.elevatorJumpTimer);
    this.elevatorJumping = false;
  }

  @Monitor('activeView')
  onActiveViewChanged(): void {
    this.searchOpen = false;
    this.searchQuery = this.activeView === 'installed' && !this.scopedList ? '' : this.discoverQuery;
  }

  private showMyApps(scoped: boolean): void {
    this.getUIContext().getFocusController().clearFocus();
    this.discoverQuery = this.searchQuery;
    this.scopedList = scoped;
    this.onActiveViewChange('installed');
  }

  private getLabel(value: ResourceStr): string {
    if (typeof value === 'string') return value;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(value.id) ?? '';
  }

  private openCapabilityDetail(item: XopcCapabilityItem): void {
    if (this.detailOpen) return;
    this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
    this.detailItem = item;
    this.detailExpanded = false;
    this.detailOpen = true;
  }

  private openCustomMcpSetup(): void {
    this.openCapabilityDetail({
      id: 'mcp:setup',
      name: this.getLabel($r('app.string.connect_apps_add_custom_mcp')),
      group: 'available',
    });
  }

  private async handleToggleDeviceCapability(cap: XopcReportedCapability): Promise<void> {
    if (this.store.busyDeviceTool.length > 0) return;
    const ok = await this.store.toggleDeviceCapability(cap.name, !cap.allowed);
    if (!ok) {
      xopcToast(this.getUIContext(), $r('app.string.connect_apps_device_toggle_failed'));
    }
  }

  private deviceCapabilityTitle(cap: XopcReportedCapability): string {
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    return (isZh ? cap.titleZh : cap.title) || cap.title || cap.name;
  }

  private filteredConnections(): XopcCapabilityItem[] {
    return filterCapabilityItems(this.store.visibleConnections, this.searchQuery);
  }

  private myApps(): XopcCapabilityItem[] {
    const items = this.filteredConnections().filter((item: XopcCapabilityItem): boolean => item.group !== 'available');
    return items.sort((a: XopcCapabilityItem, b: XopcCapabilityItem): number =>
      Number(b.id === this.recentId) - Number(a.id === this.recentId));
  }

  private installedIds(): string[] {
    return this.store.visibleConnections.filter((item: XopcCapabilityItem): boolean => item.group !== 'available')
      .map((item: XopcCapabilityItem): string => item.id);
  }

  private availableApps(): XopcCapabilityItem[] {
    return this.filteredConnections().filter((item: XopcCapabilityItem): boolean => item.group === 'available');
  }

  private discoverCategorySections(): CapabilityCategorySection[] {
    const available = this.availableApps();
    if (available.length === 0) return [];
    const fallbackTitle = appSettings.effectiveLanguage().startsWith('zh') ? '其他' : 'Other';
    const grouped = buildConnectionElevatorSections(available, false, '', fallbackTitle);
    if (grouped.length > 0) return grouped;
    return [{
      id: ELEVATOR_SECTION_AVAILABLE,
      title: this.getLabel($r('app.string.connect_apps_add_apps')),
      items: available,
    }];
  }

  private showDeviceSection(): boolean {
    if (this.filteredDeviceCapabilities().length > 0) return true;
    return this.searchQuery.trim().length === 0 && !this.store.devicesError && this.store.loaded;
  }

  private discoverElevatorTabs(): ElevatorTab[] {
    if (!this.store.loaded) return [];
    const tabs: ElevatorTab[] = [];
    if (this.myApps().length > 0) {
      tabs.push({
        id: ELEVATOR_SECTION_INSTALLED,
        label: $r('app.string.connect_apps_mine'),
        elementId: 'connect-apps-chip-mine',
      });
    }
    for (const section of this.discoverCategorySections()) {
      tabs.push({
        id: section.id,
        label: section.title,
        elementId: section.id === ELEVATOR_SECTION_AVAILABLE ? 'connect-apps-chip-all' : 'connect-apps-chip-store-' + section.id,
      });
    }
    if (this.showDeviceSection()) {
      tabs.push({
        id: ELEVATOR_SECTION_DEVICE,
        label: $r('app.string.connect_apps_cat_device'),
        elementId: 'connect-apps-chip-device',
        showIndicatorDot: this.store.enabledDeviceCapabilities.length > 0,
      });
    }
    return tabs;
  }

  private discoverSectionStartIndices(): Map<string, number> {
    const map: Map<string, number> = new Map<string, number>();
    let cursor = 0;
    if (this.store.connectionsError || this.store.devicesError) cursor++;
    if (this.myApps().length > 0) {
      map.set(ELEVATOR_SECTION_INSTALLED, cursor);
      cursor += 2;
    }
    for (const section of this.discoverCategorySections()) {
      map.set(section.id, cursor);
      cursor += 1 + section.items.length;
    }
    if (this.showDeviceSection()) {
      map.set(ELEVATOR_SECTION_DEVICE, cursor);
    }
    return map;
  }

  private discoverTotalItemCount(): number {
    let count = 0;
    if (this.store.connectionsError || this.store.devicesError) count++;
    if (this.myApps().length > 0) count += 2;
    for (const section of this.discoverCategorySections()) {
      count += 1 + section.items.length;
    }
    if (this.showDeviceSection()) {
      count += 2 + Math.max(1, this.filteredDeviceCapabilities().length);
    }
    return count;
  }

  private scrollChipIntoView(sectionId: string): void {
    const tabs = this.discoverElevatorTabs();
    const index = tabs.findIndex((tab: ElevatorTab): boolean => tab.id === sectionId);
    if (index >= 0) {
      this.chipScroller.scrollToIndex(index, !this.layout.reduceMotion, ScrollAlign.CENTER);
    }
  }

  private jumpToDiscoverSection(sectionId: string): void {
    const index = this.discoverSectionStartIndices().get(sectionId);
    if (index === undefined) return;
    this.activeSectionId = sectionId;
    this.scrollChipIntoView(sectionId);
    this.elevatorJumping = true;
    clearTimeout(this.elevatorJumpTimer);
    this.listScroller.scrollToIndex(index, !this.layout.reduceMotion, ScrollAlign.START);
    this.elevatorJumpTimer = setTimeout((): void => { this.elevatorJumping = false; }, 450);
  }

  @Monitor('store.connections')
  onCatalogChange(): void {
    const ids = this.installedIds();
    if (this.previousIds.length > 0) {
      const added = ids.find((id: string): boolean => !this.previousIds.includes(id));
      if (added) this.recentId = added;
    }
    this.previousIds = ids;
    const tabs = this.discoverElevatorTabs();
    if (!tabs.some((tab: ElevatorTab): boolean => tab.id === this.activeSectionId)) {
      this.activeSectionId = tabs.length > 0 ? tabs[0].id : '';
    }
  }

  private filteredDeviceCapabilities(): XopcReportedCapability[] {
    return filterDeviceCapabilities(this.store.deviceCapabilities, this.searchQuery);
  }

  private filteredConnectedConnectors(): XopcCapabilityItem[] {
    if (this.scopedList) return this.myApps();
    return filterCapabilityItems(this.store.visibleConnections.filter((item: XopcCapabilityItem): boolean =>
      item.group !== 'available'), this.searchQuery);
  }

  private filteredEnabledDeviceCapabilities(): XopcReportedCapability[] {
    if (this.scopedList) return [];
    return filterDeviceCapabilities(this.store.enabledDeviceCapabilities, this.searchQuery);
  }

  private ctaLabel(item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability('connections', item);
    if (state === 'disabled') return $r('app.string.capability_disabled');
    if (state === 'attention') return $r('app.string.connect_apps_action_attention');
    if (state === 'configured') return $r('app.string.capability_configured');
    return isConnectorConnected(item)
      ? $r('app.string.capability_connected')
      : $r('app.string.capability_action_connect');
  }

  private ctaBackground(item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability('connections', item);
    if (state === 'disabled') return this.colors.grouped;
    if (state === 'attention') return this.colors.warningFill;
    if (state === 'configured') return this.colors.grouped;
    return isConnectorConnected(item) ? this.colors.grouped : this.colors.input;
  }

  private ctaForeground(item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability('connections', item);
    if (state === 'disabled') return this.colors.secondary;
    if (state === 'attention') return this.colors.warningForeground;
    if (state === 'configured') return this.colors.secondary;
    return isConnectorConnected(item) ? this.colors.secondary : this.colors.foreground;
  }

  @Builder
  detailSheet() {
    if (this.detailItem) {
      XopcCapabilityPanelView({
        category: 'connections',
        itemId: this.detailItem.id,
        itemName: this.detailItem.name,
        description: this.detailItem.description ?? '',
        iconUrl: this.detailItem.iconUrl ?? '',
        onClose: (): void => { this.detailOpen = false; },
        onExpandedChange: (expanded: boolean): void => { this.detailExpanded = expanded; },
        onChanged: (): void => {
          if (this.detailItem?.id === 'mcp:setup') {
            this.activeSectionId = '';
            this.chipScroller.scrollEdge(Edge.Start);
            this.discoverQuery = '';
            this.searchQuery = '';
            if (this.activeView !== 'discover') this.onActiveViewChange('discover');
          }
          void this.store.load(true);
        },
        onUseInChat: (prompt: string): void => {
          this.pendingChatPrompt = this.detailItem
            ? nameCapabilityPrompt(prompt, this.detailItem.id, this.detailItem.name) : prompt;
          this.detailOpen = false;
        },
      })
    }
  }

  @Builder
  discoverHeader() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.colors.foreground]).accessibilityLevel('no')
      }.id('connect-apps-close').width(38).height(38).padding(0).backgroundColor(this.colors.grouped)
        .accessibilityText($r('app.string.close')).clickEffect(xopcClickEffect())
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.onClose();
        })

      Text($r('app.string.connect_apps_title'))
        .fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        .layoutWeight(1).textAlign(TextAlign.Start).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ left: 4 })

      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(18).fontColor([this.colors.foreground])
      }.id('connect-apps-installed-pill').height(38).width(38).padding(0)
        .accessibilityText($r('app.string.connect_apps_mine'))
        .backgroundColor(this.colors.grouped).clickEffect(xopcClickEffect())
        .onClick((): void => {
          this.showMyApps(false);
        })
    }.width('100%').padding({ left: 16, right: 16, top: 16, bottom: 10 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  installedHeader() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(17).fontColor([this.colors.foreground]).accessibilityLevel('no')
      }.id('connect-apps-back').width(38).height(38).padding(0).backgroundColor(this.colors.grouped)
        .accessibilityText($r('app.string.back')).clickEffect(xopcClickEffect())
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.onActiveViewChange('discover');
        })

      Text($r('app.string.connect_apps_mine'))
        .fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        .layoutWeight(1).textAlign(TextAlign.Start).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ left: 4 })
    }.width('100%').padding({ left: 16, right: 16, top: 16, bottom: 10 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  categoryChips() {
    List({ space: 8, scroller: this.chipScroller }) {
      ForEach(this.discoverElevatorTabs(), (tab: ElevatorTab): void => {
        ListItem() {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 6 }) {
              if (tab.showIndicatorDot) {
                Circle().width(6).height(6).fill(this.colors.success).accessibilityLevel('no')
              }
              Text(tab.label)
                .fontSize(13.5)
                .fontWeight((this.activeSectionId || this.discoverElevatorTabs()[0]?.id) === tab.id ? FontWeight.Bold : FontWeight.Medium)
                .fontColor((this.activeSectionId || this.discoverElevatorTabs()[0]?.id) === tab.id ? this.colors.panel : this.colors.foreground)
                .maxLines(1)
            }.alignItems(VerticalAlign.Center)
          }.id(tab.elementId).height(36).padding({ left: 14, right: 14 })
            .backgroundColor((this.activeSectionId || this.discoverElevatorTabs()[0]?.id) === tab.id ? this.colors.foreground : this.colors.grouped)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.jumpToDiscoverSection(tab.id);
            })
        }
      }, (tab: ElevatorTab): string => tab.id + ':' + this.getLabel(tab.label))
    }.id('connect-apps-elevator-bar').listDirection(Axis.Horizontal).scrollBar(BarState.Off)
      .width('100%').height(44).margin({ bottom: 4 })
      .contentStartOffset(16).contentEndOffset(16).alignListItem(ListItemAlign.Center)
      .visibility(this.activeView === 'discover' && this.discoverElevatorTabs().length > 0 ? Visibility.Visible : Visibility.None)
  }

  @Builder
  sectionLabel(label: Resource) {
    Text(label)
      .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
      .width('100%').padding({ left: 4, top: 12, bottom: 4 })
  }

  @Builder
  partialErrorRow() {
    Row({ space: 10 }) {
      SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
        .fontSize(16).fontColor([this.colors.warningForeground]).accessibilityLevel('no')
      Text($r('app.string.capability_partial'))
        .fontSize(13).fontColor(this.colors.warningForeground)
        .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Button($r('app.string.capability_retry'), { type: ButtonType.Capsule })
        .height(30).padding({ left: 12, right: 12 })
        .fontSize(12.5).fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.store.load(true); })
    }.id('connect-apps-partial-error').width('100%').padding({ left: 12, right: 10, top: 10, bottom: 10 })
      .backgroundColor(this.colors.warningFill).borderRadius(this.colors.corner(14))
      .alignItems(VerticalAlign.Center)
  }

  @Builder
  capabilityRow(item: XopcCapabilityItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        XopcCapabilityLogo({ category: 'connections', iconUrl: item.iconUrl ?? '', label: item.name, extent: 42 })
        Column({ space: 3 }) {
          Text(item.name)
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1)
            .width('100%').textAlign(TextAlign.Start)
          if (item.description && item.description.trim().length > 0) {
            Text(item.description)
              .fontSize(12.5).fontColor(this.colors.secondary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%').textAlign(TextAlign.Start)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Text(this.ctaLabel(item))
          .fontSize(12.5).fontWeight(FontWeight.Medium)
          .fontColor(this.ctaForeground(item))
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .backgroundColor(this.ctaBackground(item))
          .borderRadius(999).maxLines(1)
          .flexShrink(0)
      }.width('100%').alignItems(VerticalAlign.Center).padding(12)
    }.id('connect-apps-item-connections-' + item.id).width('100%').padding(0)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16)).clickEffect(xopcClickEffect())
      .onClick((): void => { this.openCapabilityDetail(item); })
  }

  @Builder
  deviceCapabilityRow(cap: XopcReportedCapability) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph(deviceCapabilitySymbol(cap.name))
            .fontSize(20)
            .fontColor([cap.allowed ? this.colors.accent : this.colors.foreground])
            .accessibilityLevel('no')
        }.width(42).height(42).borderRadius(this.colors.corner(12))
          .backgroundColor(cap.allowed ? this.colors.accentSoft : this.colors.grouped)

        Column({ space: 3 }) {
          Text(this.deviceCapabilityTitle(cap))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%').textAlign(TextAlign.Start)
          Text(cap.allowed ? $r('app.string.device_capability_allowed') : $r('app.string.device_capability_denied'))
            .fontSize(12.5).fontColor(this.colors.secondary)
            .maxLines(1).width('100%').textAlign(TextAlign.Start)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        if (this.store.busyDeviceTool === cap.name) {
          Row() {
            LoadingProgress().width(16).height(16).color(this.colors.accent)
          }.padding({ left: 16, right: 16, top: 6, bottom: 6 })
            .backgroundColor(this.colors.grouped).borderRadius(999).flexShrink(0)
        } else {
          Text(cap.allowed ? $r('app.string.connect_apps_device_enabled') : $r('app.string.connect_apps_device_allow'))
            .fontSize(12.5).fontWeight(FontWeight.Medium)
            .fontColor(cap.allowed ? this.colors.secondary : this.colors.onAccent)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .backgroundColor(cap.allowed ? this.colors.grouped : this.colors.accent)
            .borderRadius(999).maxLines(1).flexShrink(0)
        }
      }.width('100%').alignItems(VerticalAlign.Center).padding(12)
    }.id('connect-apps-device-cap-' + cap.name).width('100%').padding(0)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16)).clickEffect(xopcClickEffect())
      .enabled(this.store.busyDeviceTool.length === 0)
      .onClick((): void => { void this.handleToggleDeviceCapability(cap); })
  }

  @Builder
  appTile(item: XopcCapabilityItem) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 6 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          Row() {
            XopcCapabilityLogo({ category: 'connections', iconUrl: item.iconUrl ?? '', label: item.name, extent: 42 })
          }.width(56).height(56).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.grouped).borderRadius(this.colors.corner(16))
          if (classifyConnectCapability('connections', item) !== 'ready') {
            Text(item.group === 'disabled' ? 'Ⅱ' : '!').fontSize(12).fontWeight(FontWeight.Bold)
              .fontColor(this.colors.warningForeground).backgroundColor(this.colors.warningFill)
              .width(18).height(18).borderRadius(9).textAlign(TextAlign.Center)
          }
        }
        Text(item.name).fontSize(12).fontColor(this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width(78)
    }.padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(item.name + ' ' + this.getLabel(this.ctaLabel(item)))
      .onClick((): void => { this.openCapabilityDetail(item); })
  }

  @Builder
  discoverList() {
    List({ space: 10, scroller: this.listScroller }) {
      if (this.store.loading && !this.store.loaded) {
        ListItem() { XopcListSkeleton() }
      } else if (this.store.error.length > 0 && !this.store.loaded) {
        ListItem() {
          XopcErrorState({
            error: this.store.error,
            context: 'collection',
            actionLabel: $r('app.string.capability_retry'),
            onAction: (): void => { void this.store.load(true); },
          })
        }
      } else {
        if (this.store.connectionsError || this.store.devicesError) {
          ListItem() { this.partialErrorRow() }
        }
        if (this.myApps().length > 0) {
          ListItem() {
            Row() {
              Text($r('app.string.connect_apps_mine')).fontSize(12.5).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary).padding({ left: 4, top: 12, bottom: 4 })
              if (this.myApps().length > 4) {
                Blank()
                Button($r('app.string.connect_apps_view_all')).fontSize(13).height(36)
                  .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                  .onClick((): void => { this.showMyApps(true); })
              }
            }.width('100%')
          }
          ListItem() {
            Scroll() {
              Row({ space: 8 }) {
                ForEach(this.myApps(), (item: XopcCapabilityItem): void => {
                  this.appTile(item)
                }, (item: XopcCapabilityItem): string => JSON.stringify(item))
              }
            }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
          }
        }
        ForEach(this.discoverCategorySections(), (section: CapabilityCategorySection): void => {
          ListItem() {
            Text(section.title)
              .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .width('100%').padding({ left: 4, top: 12, bottom: 4 })
          }
          ForEach(section.items, (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item) }
          }, (item: XopcCapabilityItem): string => JSON.stringify(item))
        }, (section: CapabilityCategorySection): string => section.id + ':' + section.items.map((item: XopcCapabilityItem): string => item.id).join(','))
        if (this.showDeviceSection()) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_cat_device')) }
          ListItem() {
            Column({ space: 4 }) {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.phone')).fontSize(18).fontColor([this.colors.accent]).accessibilityLevel('no')
                Text(this.store.currentDevice?.name || $r('app.string.device_connection_this_phone'))
                  .fontSize(15).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
                  .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%').alignItems(VerticalAlign.Center)
              Text($r('app.string.connect_apps_device_subtitle'))
                .fontSize(13).fontColor(this.colors.secondary).width('100%').lineHeight(18)
            }.width('100%').padding(14).backgroundColor(this.colors.grouped).borderRadius(this.colors.corner(16))
              .alignItems(HorizontalAlign.Start)
          }
          if (this.filteredDeviceCapabilities().length === 0) {
            ListItem() {
              XopcEmptyHint({
                message: this.searchQuery.trim().length > 0
                  ? $r('app.string.capability_no_matches')
                  : $r('app.string.device_capability_empty'),
                actionLabel: this.searchQuery.trim().length > 0 ? $r('app.string.capability_clear') : '',
                centered: true,
                onAction: (): void => { this.searchQuery = ''; },
              })
            }
          } else {
            ForEach(this.filteredDeviceCapabilities(), (cap: XopcReportedCapability): void => {
              ListItem() { this.deviceCapabilityRow(cap) }
            }, (cap: XopcReportedCapability): string => 'dev:' + cap.name + ':' + cap.allowed)
          }
        }
        if (!this.store.connectionsError && !this.store.devicesError
          && this.myApps().length === 0
          && this.discoverCategorySections().length === 0
          && !this.showDeviceSection()) {
          ListItem() {
            XopcEmptyHint({
              message: this.searchQuery.trim().length > 0
                ? $r('app.string.capability_no_matches')
                : $r('app.string.capability_empty'),
              actionLabel: this.searchQuery.trim().length > 0 ? $r('app.string.capability_clear') : '',
              centered: true,
              onAction: (): void => { this.searchQuery = ''; },
            })
          }
        }
      }
    }.id('connect-apps-discover-list').layoutWeight(1).width('100%')
      .padding({ left: 16, right: 16 }).contentEndOffset(78).scrollBar(BarState.Off)
      .onScrollIndex((start: number, end: number): void => {
        if (this.elevatorJumping) return;
        const tabs = this.discoverElevatorTabs();
        if (tabs.length === 0) return;
        const resolved = resolveElevatorActiveSection(
          tabs.map((tab: ElevatorTab): string => tab.id),
          this.discoverSectionStartIndices(),
          start,
          end,
          this.discoverTotalItemCount(),
        );
        if (resolved && resolved !== this.activeSectionId) {
          this.activeSectionId = resolved;
          this.scrollChipIntoView(resolved);
        }
      })
      .onScrollStop((): void => { this.elevatorJumping = false; })
  }

  @Builder
  installedList() {
    List({ space: 10 }) {
      if (this.store.loading && !this.store.loaded) {
        ListItem() { XopcListSkeleton() }
      } else if (this.store.error.length > 0 && !this.store.loaded) {
        ListItem() {
          XopcErrorState({
            error: this.store.error,
            context: 'collection',
            actionLabel: $r('app.string.capability_retry'),
            onAction: (): void => { void this.store.load(true); },
          })
        }
      } else {
        if (this.store.connectionsError || (!this.scopedList && this.store.devicesError)) {
          ListItem() { this.partialErrorRow() }
        }
        if (this.filteredConnectedConnectors().length > 0) {
          ForEach(this.filteredConnectedConnectors(), (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item) }
          }, (item: XopcCapabilityItem): string => 'inst-conn:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
        }

        if (this.filteredEnabledDeviceCapabilities().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_section_device_enabled')) }
          ForEach(this.filteredEnabledDeviceCapabilities(), (cap: XopcReportedCapability): void => {
            ListItem() { this.deviceCapabilityRow(cap) }
          }, (cap: XopcReportedCapability): string => 'inst-dev:' + cap.name + ':' + cap.allowed)
        }

        if (!this.store.connectionsError && (this.scopedList || !this.store.devicesError)
          && this.filteredConnectedConnectors().length === 0
          && this.filteredEnabledDeviceCapabilities().length === 0) {
          ListItem() {
            XopcEmptyHint({
              message: this.searchQuery.trim().length > 0
                ? $r('app.string.capability_no_matches')
                : $r('app.string.connect_apps_installed_empty'),
              actionLabel: this.searchQuery.trim().length > 0 ? $r('app.string.capability_clear') : '',
              centered: true,
              onAction: (): void => { this.searchQuery = ''; },
            })
          }
        }
      }
    }.id('connect-apps-installed-list').layoutWeight(1).width('100%')
      .padding({ left: 16, right: 16 }).contentEndOffset(78).scrollBar(BarState.Off)
  }

  @Builder
  activeSearchChip() {
    if (!this.searchOpen && this.searchQuery.trim().length > 0) {
      Row() {
        XopcActiveSearchChip({
          query: this.searchQuery.trim(),
          chipId: 'connect-apps-active-search-chip',
          clearId: 'connect-apps-active-search-clear',
          onEdit: (): void => { this.searchOpen = true; },
          onClear: (): void => { this.searchQuery = ''; },
        })
      }.width('100%').padding({ left: 16, right: 16, bottom: 8 })
    }
  }

  @Builder
  createAction() {
    Row() {
      XopcDockCreateButton({
        label: $r('app.string.connect_apps_create'),
        accessibleLabel: $r('app.string.connect_apps_create'),
        onCreate: (): void => { this.openCustomMcpSetup(); },
      }).id('connect-apps-add-mcp')
    }.height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  @Builder
  bottomSearchBar() {
    XopcBottomActionSearchBar({
      searchLabel: $r('app.string.connect_apps_search_placeholder'),
      expanded: this.searchOpen,
      query: this.searchQuery,
      bottomInset: 0,
      searchButtonId: 'connect-apps-open-search',
      inputId: 'connect-apps-search-input',
      clearId: 'connect-apps-search-clear-inline',
      closeButtonId: 'connect-apps-search-clear',
      onOpen: (): void => { this.searchOpen = true; },
      onChange: (text: string): void => {
        this.searchQuery = text;
        if (this.activeView === 'discover') {
          this.activeSectionId = '';
          this.elevatorJumping = false;
          clearTimeout(this.elevatorJumpTimer);
          this.listScroller.scrollToIndex(0);
        }
      },
      onSubmit: (): void => {
        this.getUIContext().getFocusController().clearFocus();
        if (!this.searchQuery.trim()) this.searchQuery = '';
        this.searchOpen = false;
      },
      onCollapse: (): void => {
        if (!this.searchQuery.trim()) this.searchQuery = '';
        this.searchOpen = false;
      },
      onClose: (): void => { this.searchOpen = false; this.searchQuery = ''; },
      actions: (): void => { this.createAction(); },
    })
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        if (this.activeView === 'installed') {
          this.installedHeader()
        } else {
          this.discoverHeader()
        }
        this.categoryChips()
        this.activeSearchChip()
        if (this.activeView === 'installed') {
          this.installedList()
        } else {
          this.discoverList()
        }
      }.width('100%').height('100%')
      this.bottomSearchBar()
    }.id('connect-apps-sheet').width('100%').height('100%').backgroundColor(this.colors.surface)
      .bindSheet($$this.detailOpen, this.detailSheet, xopcSheetOptions('large', {
        height: capabilityDrawerHeight(this.detailExpanded),
        backgroundColor: this.colors.surface,
        onDisappear: (): void => {
          this.detailItem = undefined;
          const prompt = this.pendingChatPrompt;
          this.pendingChatPrompt = '';
          if (prompt) this.onUseInChat(prompt);
        },
      }))
  }
}
