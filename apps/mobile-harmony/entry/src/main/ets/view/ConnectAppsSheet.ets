import { nameCapabilityPrompt } from '../common/capabilityText';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcCapabilityItem } from '../repository/capabilitiesRepository';
import { XopcReportedCapability } from '../repository/deviceConnectionsRepository';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import {
  classifyConnectCapability,
  deviceCapabilitySymbol,
  filterCapabilityItems,
  filterDeviceCapabilities,
  isConnectorConnected,
  isPluginInstalled,
  matchesCustomMcpQuery,
  XopcConnectAppsViewModel,
} from '../viewmodel/connectAppsViewModel';
import { XopcCapabilityLogo } from './CapabilityLogo';
import { capabilityDrawerHeight, XopcCapabilityPanelView } from './CapabilityPanelView';
import { XopcEmptyHint, XopcErrorState, XopcListSkeleton } from './MobileComponents';

interface ConnectAppsCategoryChip {
  id: string;
  label: Resource;
}

const CATEGORY_CHIPS: ConnectAppsCategoryChip[] = [
  { id: 'all', label: $r('app.string.connect_apps_cat_all') },
  { id: 'device', label: $r('app.string.connect_apps_cat_device') },
  { id: 'connections', label: $r('app.string.connect_apps_cat_connectors') },
  { id: 'plugins', label: $r('app.string.connect_apps_cat_plugins') },
];

@ComponentV2
export struct XopcConnectAppsSheet {
  @Param store: XopcConnectAppsViewModel = new XopcConnectAppsViewModel();
  @Param activeView: string = 'discover';
  @Event onActiveViewChange: (view: string) => void = (_view: string): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onUseInChat: (prompt: string) => void = (_prompt: string): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local selectedCategory: string = 'all';
  @Local searchQuery: string = '';
  @Local detailItem?: XopcCapabilityItem;
  @Local detailCategory: string = 'connections';
  @Local detailOpen: boolean = false;
  @Local detailExpanded: boolean = false;
  private pendingChatPrompt: string = '';

  aboutToAppear(): void {
    void this.store.load(false);
  }

  @Monitor('activeView')
  onActiveViewChanged(): void {
    this.searchQuery = '';
  }

  private getLabel(value: ResourceStr): string {
    if (typeof value === 'string') return value;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(value.id) ?? '';
  }

  private openCapabilityDetail(item: XopcCapabilityItem, category: string): void {
    if (this.detailOpen) return;
    this.getUIContext().getFocusController().clearFocus();
    this.detailCategory = category;
    this.detailItem = item;
    this.detailExpanded = false;
    this.detailOpen = true;
  }

  private openCustomMcpSetup(): void {
    this.openCapabilityDetail(
      {
        id: 'mcp:setup',
        name: this.getLabel($r('app.string.connect_apps_add_custom_mcp')),
        group: 'available',
      },
      'connections',
    );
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

  private filteredPlugins(): XopcCapabilityItem[] {
    return filterCapabilityItems(this.store.plugins, this.searchQuery);
  }

  private filteredDeviceCapabilities(): XopcReportedCapability[] {
    return filterDeviceCapabilities(this.store.deviceCapabilities, this.searchQuery);
  }

  private filteredConnectedConnectors(): XopcCapabilityItem[] {
    return filterCapabilityItems(this.store.connectedConnectors, this.searchQuery);
  }

  private filteredInstalledPlugins(): XopcCapabilityItem[] {
    return filterCapabilityItems(this.store.installedPlugins, this.searchQuery);
  }

  private filteredEnabledDeviceCapabilities(): XopcReportedCapability[] {
    return filterDeviceCapabilities(this.store.enabledDeviceCapabilities, this.searchQuery);
  }

  private shouldShowAddCustomMcp(): boolean {
    return matchesCustomMcpQuery(
      this.searchQuery,
      this.getLabel($r('app.string.connect_apps_add_custom_mcp')),
      this.getLabel($r('app.string.connect_apps_add_custom_mcp_desc')),
    );
  }

  private ctaLabel(category: string, item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability(category, item);
    if (state === 'disabled') return $r('app.string.capability_disabled');
    if (state === 'attention') return $r('app.string.connect_apps_action_attention');
    if (state === 'configured') return $r('app.string.capability_configured');
    if (category === 'connections') {
      return isConnectorConnected(item)
        ? $r('app.string.capability_connected')
        : $r('app.string.capability_action_connect');
    }
    return isPluginInstalled(item)
      ? $r('app.string.capability_installed')
      : $r('app.string.capability_action_install');
  }

  private ctaBackground(category: string, item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability(category, item);
    if (state === 'disabled') return this.colors.grouped;
    if (state === 'attention') return this.colors.warningFill;
    if (state === 'configured') return this.colors.grouped;
    const active = category === 'connections' ? isConnectorConnected(item) : isPluginInstalled(item);
    return active ? this.colors.grouped : this.colors.input;
  }

  private ctaForeground(category: string, item: XopcCapabilityItem): Resource {
    const state = classifyConnectCapability(category, item);
    if (state === 'disabled') return this.colors.secondary;
    if (state === 'attention') return this.colors.warningForeground;
    if (state === 'configured') return this.colors.secondary;
    const active = category === 'connections' ? isConnectorConnected(item) : isPluginInstalled(item);
    return active ? this.colors.secondary : this.colors.foreground;
  }

  @Builder
  detailSheet() {
    if (this.detailItem) {
      XopcCapabilityPanelView({
        category: this.detailCategory,
        itemId: this.detailItem.targetId && this.detailCategory !== 'connections'
          ? this.detailItem.targetId : this.detailItem.id,
        itemName: this.detailItem.name,
        description: this.detailItem.description ?? '',
        iconUrl: this.detailItem.iconUrl ?? '',
        onClose: (): void => { this.detailOpen = false; },
        onExpandedChange: (expanded: boolean): void => { this.detailExpanded = expanded; },
        onChanged: (): void => { void this.store.load(true); },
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
        .fontSize(17).fontWeight(FontWeight.SemiBold).fontColor(this.colors.foreground)
        .layoutWeight(1).textAlign(TextAlign.Start).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ left: 4 })

      Button({ type: ButtonType.Capsule }) {
        Text($r('app.string.connect_apps_connected_count', this.store.connectedTotalCount))
          .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).maxLines(1)
      }.id('connect-apps-installed-pill').height(34).padding({ left: 12, right: 12 })
        .backgroundColor(this.colors.grouped).clickEffect(xopcClickEffect())
        .onClick((): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.searchQuery = '';
          this.onActiveViewChange('installed');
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
          this.searchQuery = '';
          this.onActiveViewChange('discover');
        })

      Text($r('app.string.connect_apps_installed_title'))
        .fontSize(17).fontWeight(FontWeight.SemiBold).fontColor(this.colors.foreground)
        .layoutWeight(1).textAlign(TextAlign.Start).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ left: 4 })
    }.width('100%').padding({ left: 16, right: 16, top: 16, bottom: 10 }).alignItems(VerticalAlign.Center)
  }

  @Builder
  categoryChips() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(CATEGORY_CHIPS, (chip: ConnectAppsCategoryChip): void => {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 6 }) {
              if (chip.id === 'device' && this.store.enabledDeviceCapabilities.length > 0) {
                Circle().width(6).height(6).fill(this.colors.success).accessibilityLevel('no')
              }
              Text(chip.label)
                .fontSize(13.5)
                .fontWeight(this.selectedCategory === chip.id ? FontWeight.SemiBold : FontWeight.Medium)
                .fontColor(this.selectedCategory === chip.id ? this.colors.panel : this.colors.foreground)
                .maxLines(1)
            }.alignItems(VerticalAlign.Center)
          }.id('connect-apps-chip-' + chip.id).height(36).padding({ left: 14, right: 14 })
            .backgroundColor(this.selectedCategory === chip.id ? this.colors.foreground : this.colors.grouped)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.selectedCategory = chip.id;
            })
        }, (chip: ConnectAppsCategoryChip): string => chip.id)
      }.padding({ left: 16, right: 16 })
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').margin({ bottom: 8 })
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
  capabilityRow(item: XopcCapabilityItem, category: string, showKindPill: boolean) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        XopcCapabilityLogo({ category, iconUrl: item.iconUrl ?? '', label: item.name, extent: 42 })
        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(item.name)
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)
              .textAlign(TextAlign.Start)
            if (showKindPill) {
              Text(category === 'connections'
                ? $r('app.string.connect_apps_kind_connector')
                : $r('app.string.connect_apps_kind_plugin'))
                .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .backgroundColor(this.colors.grouped).borderRadius(6).maxLines(1)
                .flexShrink(0)
            }
          }.width('100%').alignItems(VerticalAlign.Center)
          if (item.description && item.description.trim().length > 0) {
            Text(item.description)
              .fontSize(12.5).fontColor(this.colors.secondary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%').textAlign(TextAlign.Start)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Text(this.ctaLabel(category, item))
          .fontSize(12.5).fontWeight(FontWeight.Medium)
          .fontColor(this.ctaForeground(category, item))
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .backgroundColor(this.ctaBackground(category, item))
          .borderRadius(999).maxLines(1)
          .flexShrink(0)
      }.width('100%').alignItems(VerticalAlign.Center).padding(12)
    }.id('connect-apps-item-' + category + '-' + item.id).width('100%').padding(0)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16)).clickEffect(xopcClickEffect())
      .onClick((): void => { this.openCapabilityDetail(item, category); })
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
  addCustomMcpRow() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(18).fontColor([this.colors.accent]).accessibilityLevel('no')
        }.width(42).height(42).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.accentSoft)

        Column({ space: 2 }) {
          Text($r('app.string.connect_apps_add_custom_mcp'))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .width('100%').textAlign(TextAlign.Start)
          Text($r('app.string.connect_apps_add_custom_mcp_desc'))
            .fontSize(12.5).fontColor(this.colors.secondary)
            .width('100%').textAlign(TextAlign.Start)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary]).accessibilityLevel('no')
      }.width('100%').alignItems(VerticalAlign.Center).padding(12)
    }.id('connect-apps-add-mcp').width('100%').padding(0)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16)).clickEffect(xopcClickEffect())
      .onClick((): void => { this.openCustomMcpSetup(); })
  }

  @Builder
  discoverList() {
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
      } else if (this.selectedCategory === 'device') {
        ListItem() {
          Column({ space: 4 }) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.phone')).fontSize(18).fontColor([this.colors.accent]).accessibilityLevel('no')
              Text(this.store.currentDevice?.name || $r('app.string.device_connection_this_phone'))
                .fontSize(15).fontWeight(FontWeight.SemiBold).fontColor(this.colors.foreground)
                .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%').alignItems(VerticalAlign.Center)
            Text($r('app.string.connect_apps_device_subtitle'))
              .fontSize(13).fontColor(this.colors.secondary).width('100%').lineHeight(18)
          }.width('100%').padding(14).backgroundColor(this.colors.grouped).borderRadius(this.colors.corner(16))
            .alignItems(HorizontalAlign.Start)
        }
        if (this.store.devicesError && this.store.deviceCapabilities.length === 0) {
          ListItem() {
            XopcErrorState({
              error: 'LOAD_FAILED',
              context: 'collection',
              compact: true,
              actionLabel: $r('app.string.capability_retry'),
              onAction: (): void => { void this.store.load(true); },
            })
          }
        } else {
          if (this.store.devicesError) {
            ListItem() { this.partialErrorRow() }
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
      } else if (this.selectedCategory === 'connections') {
        if (this.store.connectionsError && this.store.connections.length === 0) {
          ListItem() {
            XopcErrorState({
              error: 'LOAD_FAILED',
              context: 'collection',
              compact: true,
              actionLabel: $r('app.string.capability_retry'),
              onAction: (): void => { void this.store.load(true); },
            })
          }
        } else if (this.store.connectionsError) {
          ListItem() { this.partialErrorRow() }
        }
        ForEach(this.filteredConnections(), (item: XopcCapabilityItem): void => {
          ListItem() { this.capabilityRow(item, 'connections', false) }
        }, (item: XopcCapabilityItem): string => 'conn:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
        if (this.shouldShowAddCustomMcp()) {
          ListItem() { this.addCustomMcpRow() }
        }
        if (!this.store.connectionsError && this.filteredConnections().length === 0 && !this.shouldShowAddCustomMcp()
          && this.searchQuery.trim().length > 0) {
          ListItem() {
            XopcEmptyHint({
              message: $r('app.string.capability_no_matches'),
              actionLabel: $r('app.string.capability_clear'),
              centered: true,
              onAction: (): void => { this.searchQuery = ''; },
            })
          }
        }
      } else if (this.selectedCategory === 'plugins') {
        if (this.store.pluginsError && this.store.plugins.length === 0) {
          ListItem() {
            XopcErrorState({
              error: 'LOAD_FAILED',
              context: 'collection',
              compact: true,
              actionLabel: $r('app.string.capability_retry'),
              onAction: (): void => { void this.store.load(true); },
            })
          }
        } else {
          if (this.store.pluginsError) {
            ListItem() { this.partialErrorRow() }
          }
          if (this.filteredPlugins().length === 0) {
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
          } else {
            ForEach(this.filteredPlugins(), (item: XopcCapabilityItem): void => {
              ListItem() { this.capabilityRow(item, 'plugins', false) }
            }, (item: XopcCapabilityItem): string => 'plug:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
          }
        }
      } else {
        // All view: Connectors + Plugins (+ matching device capabilities & custom MCP when searching)
        if (this.store.hasPartialError) {
          ListItem() { this.partialErrorRow() }
        }
        if (this.filteredConnections().length > 0
          || (this.searchQuery.trim().length > 0 && this.shouldShowAddCustomMcp())) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_cat_connectors')) }
          ForEach(this.filteredConnections(), (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item, 'connections', true) }
          }, (item: XopcCapabilityItem): string => 'all-conn:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
          if (this.searchQuery.trim().length > 0 && this.shouldShowAddCustomMcp()) {
            ListItem() { this.addCustomMcpRow() }
          }
        }
        if (this.filteredPlugins().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_cat_plugins')) }
          ForEach(this.filteredPlugins(), (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item, 'plugins', true) }
          }, (item: XopcCapabilityItem): string => 'all-plug:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
        }
        if (this.searchQuery.trim().length > 0 && this.filteredDeviceCapabilities().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_cat_device')) }
          ForEach(this.filteredDeviceCapabilities(), (cap: XopcReportedCapability): void => {
            ListItem() { this.deviceCapabilityRow(cap) }
          }, (cap: XopcReportedCapability): string => 'all-dev:' + cap.name + ':' + cap.allowed)
        }
        if (this.filteredConnections().length === 0 && this.filteredPlugins().length === 0
          && (this.searchQuery.trim().length === 0
            || (this.filteredDeviceCapabilities().length === 0 && !this.shouldShowAddCustomMcp()))) {
          if (this.store.hasPartialError && this.searchQuery.trim().length === 0) {
            ListItem() {
              XopcErrorState({
                error: 'LOAD_FAILED',
                context: 'collection',
                compact: true,
                actionLabel: $r('app.string.capability_retry'),
                onAction: (): void => { void this.store.load(true); },
              })
            }
          } else {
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
      }
    }.id('connect-apps-discover-list').layoutWeight(1).width('100%')
      .padding({ left: 16, right: 16, bottom: 12 }).scrollBar(BarState.Off)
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
        if (this.store.hasPartialError) {
          ListItem() { this.partialErrorRow() }
        }
        if (this.filteredConnectedConnectors().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_section_external')) }
          ForEach(this.filteredConnectedConnectors(), (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item, 'connections', false) }
          }, (item: XopcCapabilityItem): string => 'inst-conn:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
        }

        if (this.filteredInstalledPlugins().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_section_plugins')) }
          ForEach(this.filteredInstalledPlugins(), (item: XopcCapabilityItem): void => {
            ListItem() { this.capabilityRow(item, 'plugins', false) }
          }, (item: XopcCapabilityItem): string => 'inst-plug:' + item.id + ':' + item.group + ':' + (item.status ?? '') + ':' + (item.iconUrl ?? '').slice(-48))
        }

        if (this.filteredEnabledDeviceCapabilities().length > 0) {
          ListItem() { this.sectionLabel($r('app.string.connect_apps_section_device_enabled')) }
          ForEach(this.filteredEnabledDeviceCapabilities(), (cap: XopcReportedCapability): void => {
            ListItem() { this.deviceCapabilityRow(cap) }
          }, (cap: XopcReportedCapability): string => 'inst-dev:' + cap.name + ':' + cap.allowed)
        }

        if (this.filteredConnectedConnectors().length === 0
          && this.filteredInstalledPlugins().length === 0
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
      .padding({ left: 16, right: 16, bottom: 12 }).scrollBar(BarState.Off)
  }

  @Builder
  bottomSearchBar() {
    Column() {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.magnifyingglass'))
          .fontSize(16).fontColor([this.colors.secondary]).accessibilityLevel('no')
        TextInput({
          text: this.searchQuery,
          placeholder: $r('app.string.connect_apps_search_placeholder'),
        }).id('connect-apps-search-input').layoutWeight(1).height(40).padding({ left: 2, right: 2 })
          .backgroundColor(Color.Transparent).fontSize(14.5)
          .fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
          .enterKeyType(EnterKeyType.Search)
          .onChange((value: string): void => { this.searchQuery = value; })
          .onSubmit((): void => { this.getUIContext().getFocusController().clearFocus(); })
        if (this.searchQuery.length > 0) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark_circle_fill'))
              .fontSize(16).fontColor([this.colors.tertiary]).accessibilityLevel('no')
          }.id('connect-apps-search-clear').width(28).height(28).padding(0).backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.capability_clear'))
            .onClick((): void => { this.searchQuery = ''; })
        }
      }.width('100%').height(44).padding({ left: 14, right: 10 })
        .backgroundColor(this.colors.input).borderRadius(22).alignItems(VerticalAlign.Center)
    }.width('100%').backgroundColor(this.colors.surface)
      .padding({
        left: 16,
        right: 16,
        top: 8,
        bottom: this.layout.keyboardVisible
          ? 8
          : Math.max(12, this.getUIContext().px2vp(this.layout.systemBottomInsetPx) + 6),
      })
  }

  build() {
    Column() {
      if (this.activeView === 'installed') {
        this.installedHeader()
        this.installedList()
      } else {
        this.discoverHeader()
        this.categoryChips()
        this.discoverList()
      }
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
