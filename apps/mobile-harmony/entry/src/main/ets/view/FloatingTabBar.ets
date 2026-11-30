import {
  FLOATING_TAB_BAR_HEIGHT_VP,
  FLOATING_TAB_BAR_MARGIN_BOTTOM_VP,
  FLOATING_TAB_BAR_TOP_PADDING_VP,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcInAppMessageBannerItem, XopcPersonalAgentRecord } from '../model/personalAgent';
import { XopcPersonalAgentAvatar } from './PersonalAgentAvatar';

@ComponentV2
export struct XopcFloatingTabBar {
  @Param selectedTab: XopcMobileTab = 'ada';
  @Param personalAgent: XopcPersonalAgentRecord | null = null;
  @Param personalUnread: number = 0;
  @Param personalActive: boolean = false;
  @Param conversationsUnread: number = 0;
  @Param conversationsActive: boolean = false;
  @Param pendingAttention: number = 0;
  @Param recordingAvailable: boolean = false;
  @Param recordingActive: boolean = false;
  @Event onSelectTab: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Local colors: XopcThemeColors = appThemeColors;

  private adaLabel(): string {
    const name = this.personalAgent?.displayName?.trim() ?? '';
    return name || 'Ada';
  }

  private badgeText(count: number): string {
    return count > 99 ? '99+' : count.toString();
  }

  private adaAccessibilityLabel(): string {
    if (this.personalUnread > 0) return this.adaLabel() + ', ' + this.personalUnread.toString() + ' 条未读消息';
    if (this.personalActive) return this.adaLabel() + ', 正在回答';
    return this.adaLabel();
  }

  @Builder
  tabBadge(count: number, attention: boolean) {
    if (count > 0) {
      Text(this.badgeText(count))
        .fontSize(10)
        .fontWeight(FontWeight.Medium)
        .fontColor(attention ? this.colors.attentionForeground : this.colors.onAccent)
        .backgroundColor(attention ? this.colors.attentionFill : this.colors.accent)
        .padding({ left: 5, right: 5 })
        .constraintSize({ minWidth: 16, minHeight: 16 })
        .borderRadius(8)
        .textAlign(TextAlign.Center)
        .maxLines(1)
        .offset({ x: 8, y: -4 })
        .accessibilityLevel('no')
    }
  }

  @Builder
  tabActiveDot(color: ResourceColor) {
    Circle()
      .width(7)
      .height(7)
      .fill(color)
      .offset({ x: 4, y: -2 })
      .accessibilityLevel('no')
  }

  @Builder
  adaTab() {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 1 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          XopcPersonalAgentAvatar({
            extent: 20,
            compact: true,
            activePage: false,
            agentId: this.personalAgent?.agentId ?? '',
            appearance: this.personalAgent?.appearance ?? 'loopi',
            revision: this.personalAgent?.revision ?? 0,
          })
          if (this.personalUnread > 0) {
            this.tabBadge(this.personalUnread, false)
          } else if (this.personalActive) {
            this.tabActiveDot(this.colors.accent)
          }
        }.width(26).height(21).alignContent(Alignment.Center)
        Text(this.adaLabel())
          .fontSize(10)
          .fontWeight(this.selectedTab === 'ada' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.selectedTab === 'ada' ? this.colors.accent : this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
    .id('floating-tab-ada')
    .layoutWeight(1)
    .constraintSize({ minWidth: 44, minHeight: 44 })
    .height(46)
    .padding({ left: 2, right: 2 })
    .borderRadius(23)
    .backgroundColor(this.selectedTab === 'ada' ? this.colors.accentSoft : Color.Transparent)
    .clickEffect(xopcClickEffect())
    .accessibilitySelected(this.selectedTab === 'ada')
    .accessibilityText(this.adaAccessibilityLabel())
    .onClick((): void => { this.onSelectTab('ada'); })
  }

  @Builder
  iconTab(
    tab: XopcMobileTab,
    label: Resource,
    symbol: Resource,
    badgeCount: number = 0,
    showRecordingDot: boolean = false,
    attentionBadge: boolean = true,
    showActiveDot: boolean = false,
  ) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 1 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          SymbolGlyph(symbol)
            .fontSize(18)
            .fontColor([this.selectedTab === tab ? this.colors.accent : this.colors.secondary])
            .accessibilityLevel('no')
          if (badgeCount > 0) {
            this.tabBadge(badgeCount, attentionBadge)
          } else if (showActiveDot) {
            this.tabActiveDot(this.colors.accent)
          } else if (showRecordingDot) {
            this.tabActiveDot(this.recordingActive ? this.colors.danger : this.colors.accent)
          }
        }.width(26).height(21).alignContent(Alignment.Center)
        Text(label)
          .fontSize(10)
          .fontWeight(this.selectedTab === tab ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.selectedTab === tab ? this.colors.accent : this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
    .id('floating-tab-' + tab)
    .layoutWeight(1)
    .constraintSize({ minWidth: 44, minHeight: 44 })
    .height(46)
    .padding({ left: 2, right: 2 })
    .borderRadius(23)
    .backgroundColor(this.selectedTab === tab ? this.colors.accentSoft : Color.Transparent)
    .clickEffect(xopcClickEffect())
    .accessibilitySelected(this.selectedTab === tab)
    .accessibilityText(label)
    .onClick((): void => { this.onSelectTab(tab); })
  }

  build() {
    Row() {
      Row({ space: 2 }) {
        this.adaTab()
        this.iconTab('conversations', $r('app.string.sessions'), $r('sys.symbol.ellipsis_bubble'),
          this.conversationsUnread, false, false, this.conversationsActive)
        this.iconTab('workbench', $r('app.string.workbench'), $r('sys.symbol.square_grid_2x2'),
          this.pendingAttention, false, true, false)
        this.iconTab('notes', $r('app.string.notes'), $r('sys.symbol.doc_text'), 0, this.recordingAvailable, true, false)
        this.iconTab('library', $r('app.string.library_title'), $r('sys.symbol.doc'), 0, false, true, false)
      }
      .id('floating-tab-bar')
      .width('100%')
      .constraintSize({ maxWidth: 460 })
      .height(FLOATING_TAB_BAR_HEIGHT_VP)
      .padding({ left: 4, right: 4 })
      .borderRadius(FLOATING_TAB_BAR_HEIGHT_VP / 2)
      .backgroundColor(this.colors.panel)
      .alignItems(VerticalAlign.Center)
    }
    .id('floating-tab-bar-host')
    .width('100%')
    .padding({
      left: 12,
      right: 12,
      top: FLOATING_TAB_BAR_TOP_PADDING_VP,
      bottom: FLOATING_TAB_BAR_MARGIN_BOTTOM_VP,
    })
    .backgroundColor(Color.Transparent)
    .justifyContent(FlexAlign.Center)
  }
}

@ComponentV2
export struct XopcInAppMessageBanner {
  @Param banner: XopcInAppMessageBannerItem = {
    id: '', conversationId: '', domain: 'conversations', title: '', previewText: '', unreadCount: 0,
  };
  @Param personalAgent: XopcPersonalAgentRecord | null = null;
  @Param topInset: number = 0;
  @Event onTap: () => void = (): void => {};
  @Event onDismiss: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local dragY: number = 0;

  build() {
    Row() {
      Row({ space: 12 }) {
        if (this.banner.domain === 'ada') {
          XopcPersonalAgentAvatar({
            extent: 32,
            compact: true,
            activePage: false,
            agentId: this.personalAgent?.agentId ?? '',
            appearance: this.personalAgent?.appearance ?? 'loopi',
            revision: this.personalAgent?.revision ?? 0,
          })
        } else {
          Row() {
            SymbolGlyph($r('sys.symbol.ellipsis_bubble'))
              .fontSize(16)
              .fontColor([this.colors.accent])
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.colors.accentSoft)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
        }
        Column({ space: 2 }) {
          Text(this.banner.title)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.banner.previewText || $r('app.string.in_app_banner_fallback_body'))
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.banner.unreadCount > 0) {
          Text(this.banner.unreadCount > 99 ? '99+' : this.banner.unreadCount.toString())
            .fontSize(10)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.accent)
            .padding({ left: 6, right: 6 })
            .constraintSize({ minWidth: 18, minHeight: 18 })
            .borderRadius(9)
            .textAlign(TextAlign.Center)
            .maxLines(1)
        }
      }
      .id('in-app-message-banner')
      .width('100%')
      .constraintSize({ maxWidth: 420 })
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .borderRadius(this.colors.corner(20))
      .clipShape(this.colors.cornerClip(20))
      .backgroundColor(this.colors.panel)
      .translate({ y: Math.min(0, this.dragY) })
      .clickEffect(xopcClickEffect())
      .onClick((): void => { this.onTap(); })
      .gesture(PanGesture({ fingers: 1, direction: PanDirection.Up, distance: 8 })
        .onActionUpdate((event: GestureEvent): void => {
          this.dragY = Math.min(0, event.offsetY);
        })
        .onActionEnd((event: GestureEvent): void => {
          if (event.offsetY < -24) this.onDismiss();
          this.dragY = 0;
        })
        .onActionCancel((): void => { this.dragY = 0; }))
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: this.topInset + 8 })
    .justifyContent(FlexAlign.Center)
  }
}
