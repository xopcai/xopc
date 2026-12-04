import { toneForSpaceSeed } from '../common/bottomTabLayoutEditor';
import { xopcClickEffect } from '../common/motionTokens';
import { XopcReplaceableMobileTab, XopcSpaceSummary } from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMobileRoute } from '../model/home';
import { layoutState, XopcLayoutState } from '../service/layoutState';

const SIDEBAR_TAP_SLOP_VP = 8;

export interface XopcRelocatedTabEntry {
  tab: XopcReplaceableMobileTab;
  label: Resource;
  icon: Resource;
  badgeCount?: number;
  badgeAttention?: boolean;
  activeDot?: boolean;
  selected?: boolean;
}

@ComponentV2
export struct XopcChatSidebar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local capabilitiesExpanded: boolean = false;
  @Param reveal: number = 1;
  @Param drawerWidth: number = 0;
  @Param interactive: boolean = false;
  @Param spaces: XopcSpaceSummary[] = [];
  @Param pinnedSpaceIds: string[] = [];
  @Param activeScheduledSpaceIds: string[] = [];
  @Param relocatedCoreTabs: XopcRelocatedTabEntry[] = [];
  @Event onClose: () => void = (): void => {};
  @Event onDismissDrag: (offset: number) => void = (_offset: number): void => {};
  @Event onDismissEnd: (offset: number, velocity: number) => void = (_offset: number, _velocity: number): void => {};
  @Event onNew: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onSelectRelocatedTab: (tab: XopcReplaceableMobileTab) => void = (_tab: XopcReplaceableMobileTab): void => {};
  @Event onOpenSpace: (space: XopcSpaceSummary) => void = (_space: XopcSpaceSummary): void => {};
  @Event onOpenSpacesHub: () => void = (): void => {};
  @Event onManageBottomTabs: () => void = (): void => {};

  private go(page: string, itemId: string = ''): void {
    this.onNavigate({ page, itemId });
  }

  @Builder
  textSectionHeader(label: string) {
    Text(label)
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.colors.secondary)
      .width('100%')
      .padding({ left: 10, right: 10, top: 14, bottom: 4 })
  }

  @Builder
  private spaceIconBadge(space: XopcSpaceSummary) {
    if (space.iconUrl && space.iconUrl.length > 0) {
      Image(space.iconUrl)
        .width(26)
        .height(26)
        .borderRadius(7)
        .objectFit(ImageFit.Cover)
        .accessibilityLevel('no-hide-descendants')
    } else if (space.icon && space.icon.trim().length > 0) {
      Stack({ alignContent: Alignment.Center }) {
        Text(space.icon.trim())
          .fontSize(15)
      }
      .width(26)
      .height(26)
      .borderRadius(7)
      .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId || space.id)))
      .accessibilityLevel('no-hide-descendants')
    } else {
      Stack({ alignContent: Alignment.Center }) {
        Text((space.name || space.extensionId || 'A').slice(0, 1).toUpperCase())
          .fontSize(12)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.highlightFg(toneForSpaceSeed(space.extensionId || space.id)))
      }
      .width(26)
      .height(26)
      .borderRadius(7)
      .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId || space.id)))
      .accessibilityLevel('no-hide-descendants')
    }
  }

  private sortedSpaces(): XopcSpaceSummary[] {
    const activeSet = new Set<string>(this.activeScheduledSpaceIds);
    const pinnedSet = new Set<string>(this.pinnedSpaceIds);
    return this.spaces.slice().sort((a: XopcSpaceSummary, b: XopcSpaceSummary): number => {
      const aUnpinnedInstalled = a.status === 'installed' && !pinnedSet.has(a.extensionId) ? 1 : 0;
      const bUnpinnedInstalled = b.status === 'installed' && !pinnedSet.has(b.extensionId) ? 1 : 0;
      if (bUnpinnedInstalled !== aUnpinnedInstalled) return bUnpinnedInstalled - aUnpinnedInstalled;
      const aActive = activeSet.has(a.extensionId) ? 1 : 0;
      const bActive = activeSet.has(b.extensionId) ? 1 : 0;
      if (bActive !== aActive) return bActive - aActive;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  private isSpacePinned(extensionId: string): boolean {
    return this.pinnedSpaceIds.includes(extensionId);
  }

  @Builder
  sectionHeader(label: Resource) {
    Text(label)
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.colors.secondary)
      .width('100%')
      .padding({ left: 10, right: 10, top: 14, bottom: 4 })
  }

  @Builder
  shortcut(label: Resource, icon: Resource, page: string, itemId: string = '') {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Row() {
          SymbolGlyph(icon).fontSize(19).fontColor([this.colors.secondary])
        }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
        Text(label)
          .fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
    }.id(itemId ? 'chat-sidebar-' + page + '-' + itemId : 'chat-sidebar-' + page)
      .width('100%').padding(0)
      .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
      .backgroundColor(Color.Transparent)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        this.go(page, itemId);
      }, SIDEBAR_TAP_SLOP_VP)
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column().width('100%').height('100%').backgroundColor(this.colors.scrim)
        .opacity(this.reveal)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .accessibilityLevel('no').onClick((): void => { this.onClose(); })
      Column() {
        Row({ space: 8 }) {
          Image($r('app.media.brand_logo')).width(27).height(27).accessibilityLevel('no')
          Text('xopc').fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).layoutWeight(1)
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.foreground])
          }.id('chat-sidebar-close').width(44).height(44).padding(0).backgroundColor(this.colors.input)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.chat_close_drawer'))
            .onClick((): void => { this.onClose(); })
        }.width('100%').padding({ left: 16, right: 14, bottom: 8 })
        List({ space: 2 }) {
          ListItem() {
            Column({ space: 6 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 10 }) {
                  SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(18).fontColor([this.colors.secondary])
                  Text($r('app.string.sessions_search')).fontSize(14).fontColor(this.colors.secondary).layoutWeight(1)
                }.width('100%').height(44).padding({ left: 12, right: 12 })
              }.id('chat-sidebar-search').width('100%').padding(0).backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(22)).clipShape(this.colors.cornerClip(22))
                .onClick((): void => { this.go('sessions-search'); }, SIDEBAR_TAP_SLOP_VP)
            }.width('100%').padding({ bottom: 4 })
          }
          if (this.relocatedCoreTabs.length > 0) {
            ListItem() {
              Row() {
                Text('快捷入口')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .layoutWeight(1)
                Text('编辑底栏')
                  .id('chat-sidebar-manage-bottom-tabs')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent)
                  .onClick((): void => { this.onManageBottomTabs(); })
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 14, bottom: 4 })
            }
            ForEach(this.relocatedCoreTabs, (entry: XopcRelocatedTabEntry): void => {
              ListItem() {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 12 }) {
                    Row() {
                      SymbolGlyph(entry.icon)
                        .fontSize(19)
                        .fontColor([entry.selected ? this.colors.accent : this.colors.secondary])
                    }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
                    Text(entry.label)
                      .fontSize(15)
                      .fontWeight(entry.selected ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(entry.selected ? this.colors.accent : this.colors.foreground)
                      .layoutWeight(1)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    if ((entry.badgeCount ?? 0) > 0) {
                      Text((entry.badgeCount ?? 0) > 99 ? '99+' : String(entry.badgeCount ?? 0))
                        .fontSize(11)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(entry.badgeAttention ? this.colors.attentionForeground : this.colors.onAccent)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(9)
                        .backgroundColor(entry.badgeAttention ? this.colors.attentionFill : this.colors.accent)
                    } else if (entry.activeDot) {
                      Circle().width(7).height(7).fill(this.colors.accent)
                    }
                  }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
                }
                .id('chat-sidebar-relocated-' + entry.tab)
                .width('100%').padding(0)
                .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
                .backgroundColor(entry.selected ? this.colors.accentSoft : Color.Transparent)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.onSelectRelocatedTab(entry.tab); }, SIDEBAR_TAP_SLOP_VP)
              }
            }, (entry: XopcRelocatedTabEntry): string =>
              entry.tab + ':' + (entry.selected ? '1' : '0') + ':' + String(entry.badgeCount ?? 0) + ':' + (entry.activeDot ? '1' : '0'))
          }
          if (this.sortedSpaces().length > 0) {
            ListItem() {
              Row() {
                Text('我的应用')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .layoutWeight(1)
                if (this.relocatedCoreTabs.length === 0) {
                  Text('编辑底栏')
                    .id('chat-sidebar-manage-bottom-tabs-apps')
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .onClick((): void => { this.onManageBottomTabs(); })
                }
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 14, bottom: 4 })
            }
            ForEach(this.sortedSpaces(), (space: XopcSpaceSummary): void => {
              ListItem() {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 12 }) {
                    Row() {
                      this.spaceIconBadge(space)
                    }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
                    Text(space.name || space.extensionId)
                      .fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (this.isSpacePinned(space.extensionId)) {
                      Text('底栏')
                        .fontSize(10)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.accent)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(8)
                        .backgroundColor(this.colors.accentSoft)
                    } else if (this.activeScheduledSpaceIds.includes(space.extensionId)) {
                      Circle().width(7).height(7).fill(this.colors.accent)
                    }
                  }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
                }
                .id('chat-sidebar-space-' + space.extensionId)
                .width('100%').padding(0)
                .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
                .backgroundColor(Color.Transparent)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.onOpenSpace(space); }, SIDEBAR_TAP_SLOP_VP)
              }
            }, (space: XopcSpaceSummary): string =>
              (space.id || space.extensionId) + ':' + (this.isSpacePinned(space.extensionId) ? '1' : '0')
              + ':' + (space.iconUrl ? 'u' : (space.icon ?? '')) + ':' + (space.name ?? ''))
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  Row() {
                    SymbolGlyph($r('sys.symbol.plus_square')).fontSize(18).fontColor([this.colors.secondary])
                  }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
                  Text('全部应用与新建')
                    .fontSize(14).fontColor(this.colors.secondary).layoutWeight(1)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
              }
              .id('chat-sidebar-spaces-hub')
              .width('100%').padding(0)
              .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
              .backgroundColor(Color.Transparent)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onOpenSpacesHub(); }, SIDEBAR_TAP_SLOP_VP)
            }
          } else {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  Row() {
                    SymbolGlyph($r('sys.symbol.plus_square')).fontSize(18).fontColor([this.colors.secondary])
                  }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
                  Text('应用工坊')
                    .fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
              }
              .id('chat-sidebar-spaces-hub')
              .width('100%').padding(0)
              .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
              .backgroundColor(Color.Transparent)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onOpenSpacesHub(); }, SIDEBAR_TAP_SLOP_VP)
            }
          }
          ListItem() { this.sectionHeader($r('app.string.sidebar_section_work_tools')) }
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 12 }) {
                Row() {
                  SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(19).fontColor([this.colors.secondary])
                }.width(28).height(28).justifyContent(FlexAlign.Center).accessibilityLevel('no-hide-descendants')
                Text($r('app.string.capability_title'))
                  .fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                SymbolGlyph(this.capabilitiesExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                  .fontSize(14).fontColor([this.colors.secondary])
              }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 })
            }
            .id('chat-sidebar-capabilities')
            .width('100%').padding(0)
            .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
            .backgroundColor(Color.Transparent)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.capabilitiesExpanded = !this.capabilitiesExpanded; }, SIDEBAR_TAP_SLOP_VP)
          }
          if (this.capabilitiesExpanded) {
            ListItem() { this.shortcut($r('app.string.capability_plugins'), $r('sys.symbol.square_grid_2x2'), 'capabilities', 'plugins') }
              .padding({ left: 12 })
            ListItem() { this.shortcut($r('app.string.capability_skills'), $r('sys.symbol.lightbulb'), 'capabilities', 'skills') }
              .padding({ left: 12 })
            ListItem() { this.shortcut($r('app.string.capability_connections'), $r('sys.symbol.link'), 'capabilities', 'connections') }
              .padding({ left: 12 })
            ListItem() { this.shortcut($r('app.string.device_connection_devices'), $r('sys.symbol.phone_1'), 'capabilities', 'devices') }
              .padding({ left: 12 })
            ListItem() { this.shortcut($r('app.string.capability_agents'), $r('sys.symbol.person'), 'capabilities', 'agents') }
              .padding({ left: 12 })
            ListItem() { this.shortcut($r('app.string.capability_channels'), $r('sys.symbol.ellipsis_bubble'), 'capabilities', 'channels') }
              .padding({ left: 12 })
          }
          ListItem() { this.shortcut($r('app.string.automations'), $r('sys.symbol.clock'), 'automations') }
          ListItem() { this.sectionHeader($r('app.string.sidebar_section_mine')) }
          ListItem() { this.shortcut($r('app.string.about_you'), $r('sys.symbol.person'), 'about-you') }
          ListItem() { this.shortcut($r('app.string.sidebar_goals'), $r('sys.symbol.flag'), 'user-goals') }
          ListItem() { this.shortcut($r('app.string.sidebar_share_center'), $r('sys.symbol.share'), 'sharing') }
        }.id('chat-sidebar-list').layoutWeight(1).width('100%').scrollBar(BarState.Off)
        Row() {
          Button() {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(18).fontColor([this.colors.chat.onAction])
              Text($r('app.string.new_chat')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.chat.onAction)
            }
          }.id('chat-sidebar-new').constraintSize({ minHeight: 46, minWidth: 142 })
            .padding({ left: 16, right: 16 }).backgroundColor(this.colors.chat.action)
            .onClick((): void => { this.onNew(); })
          Blank().layoutWeight(1)
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.gearshape')).fontSize(22).fontColor([this.colors.foreground])
          }.id('chat-sidebar-profile').width(46).height(46).padding(0).backgroundColor(this.colors.input)
            .accessibilityText($r('app.string.settings')).onClick((): void => { this.go('settings'); })
        }.width('100%').padding({ top: 8, bottom: 8 })
      }.id('chat-sidebar').width('84%').constraintSize({ maxWidth: 350 }).height('100%')
        .padding({ left: 14, right: 14, top: this.getUIContext().px2vp(this.layout.systemTopInsetPx) + 8 })
        .alignItems(HorizontalAlign.Start).backgroundColor(this.colors.panel)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .translate({ x: (this.reveal - 1) * this.drawerWidth })
    }.width('100%').height('100%')
      .priorityGesture(PanGesture({ direction: PanDirection.Left, distance: SIDEBAR_TAP_SLOP_VP })
        .onActionUpdate((event: GestureEvent): void => { this.onDismissDrag(event.offsetX); })
        .onActionEnd((event: GestureEvent): void => { this.onDismissEnd(event.offsetX, event.velocityX); })
        .onActionCancel((): void => { this.onDismissEnd(0, 0); }))
      .hitTestBehavior(this.interactive ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.interactive ? 'auto' : 'no-hide-descendants')
  }
}
