import { tabDisplayLabel } from '../common/bottomTabLayoutEditor';
import {
  CORE_MOBILE_TABS,
  FLOATING_TAB_BAR_FADE_HEIGHT_VP,
  FLOATING_TAB_BAR_HEIGHT_VP,
  FLOATING_TAB_BAR_MARGIN_BOTTOM_VP,
  FLOATING_TAB_BAR_TOP_PADDING_VP,
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import { xopcClickEffect } from '../common/motionTokens';
import { XopcSpaceSummary } from '../common/spacesModels';
import { appThemeColors, xopcSurfaceBackgroundHex, XopcThemeColors } from '../common/themePalette';
import { XopcAssistantRecord } from '../model/assistant';
import { XopcSpaceAppIcon } from './CapabilityLogo';
import { XopcAssistantAvatar } from './AssistantAvatar';

@ComponentV2
export struct XopcFloatingTabBar {
  @Param selectedTab: XopcMobileTab = 'ada';
  @Param assistant: XopcAssistantRecord | null = null;
  @Param assistantUnread: number = 0;
  @Param assistantActive: boolean = false;
  @Param conversationsUnread: number = 0;
  @Param conversationsActive: boolean = false;
  @Param pendingAttention: number = 0;
  @Param recordingAvailable: boolean = false;
  @Param recordingActive: boolean = false;
  @Param visibleTabs: XopcMobileTab[] = CORE_MOBILE_TABS;
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spaceLabels: Record<string, string> = {};
  @Event onSelectTab: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Event onLongPressTab: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Local colors: XopcThemeColors = appThemeColors;

  private adaLabel(): string {
    const name = this.assistant?.displayName?.trim() ?? '';
    return name || 'Ada';
  }

  private spaceById(spaceId: string): XopcSpaceSummary | undefined {
    return this.spaces.find((s: XopcSpaceSummary): boolean => s.extensionId === spaceId || s.id === spaceId);
  }

  private pinnedSpaceLabel(spaceId: string): string {
    const space = this.spaceById(spaceId);
    return tabDisplayLabel(space?.name || this.spaceLabels[spaceId], spaceId);
  }

  private badgeText(count: number): string {
    return count > 99 ? '99+' : count.toString();
  }

  private adaAccessibilityLabel(): string {
    if (this.assistantUnread > 0) return this.adaLabel() + ', ' + this.assistantUnread.toString() + ' 条未读消息';
    if (this.assistantActive) return this.adaLabel() + ', 正在回答';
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
          XopcAssistantAvatar({
            extent: 20,
            compact: true,
            activePage: false,
            agentId: this.assistant?.agentId ?? '',
            appearance: this.assistant?.appearance ?? 'loopi',
            revision: this.assistant?.revision ?? 0,
          })
          if (this.assistantUnread > 0) {
            this.tabBadge(this.assistantUnread, false)
          } else if (this.assistantActive) {
            this.tabActiveDot(this.colors.accent)
          }
        }.width(26).height(21).alignContent(Alignment.Center)
        Text(this.adaLabel())
          .fontSize(10)
          .fontWeight(this.selectedTab === 'ada' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.selectedTab === 'ada' ? this.colors.accent : this.colors.secondary)
          .width('100%')
          .constraintSize({ maxWidth: 80 })
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
    .id('floating-tab-ada')
    .layoutWeight(1)
    .constraintSize({ minWidth: 44, minHeight: 44 })
    .height(46)
    .padding({ left: 6, right: 6 })
    .borderRadius(23)
    .backgroundColor(this.selectedTab === 'ada' ? this.colors.accentSoft : Color.Transparent)
    .clickEffect(xopcClickEffect())
    .accessibilitySelected(this.selectedTab === 'ada')
    .accessibilityText(this.adaAccessibilityLabel())
    .onClick((): void => { this.onSelectTab('ada'); })
    .gesture(LongPressGesture({ duration: 350 }).onAction((): void => { this.onLongPressTab('ada'); }))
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
          .width('100%')
          .constraintSize({ maxWidth: 80 })
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
    .id('floating-tab-' + tab)
    .layoutWeight(1)
    .constraintSize({ minWidth: 44, minHeight: 44 })
    .height(46)
    .padding({ left: 6, right: 6 })
    .borderRadius(23)
    .backgroundColor(this.selectedTab === tab ? this.colors.accentSoft : Color.Transparent)
    .clickEffect(xopcClickEffect())
    .accessibilitySelected(this.selectedTab === tab)
    .accessibilityText(label)
    .onClick((): void => { this.onSelectTab(tab); })
    .gesture(LongPressGesture({ duration: 350 }).onAction((): void => { this.onLongPressTab(tab); }))
  }

  @Builder
  pinnedSpaceTab(tab: XopcMobileTab, spaceId: string) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 1 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          XopcSpaceAppIcon({
            iconUrl: this.spaceById(spaceId)?.iconUrl ?? '',
            icon: this.spaceById(spaceId)?.icon ?? '',
            label: this.pinnedSpaceLabel(spaceId),
            seed: spaceId,
            extent: 20,
            radius: 6,
          })
        }.width(26).height(21).alignContent(Alignment.Center)
        Text(this.pinnedSpaceLabel(spaceId))
          .fontSize(10)
          .fontWeight(this.selectedTab === tab ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.selectedTab === tab ? this.colors.accent : this.colors.secondary)
          .width('100%')
          .constraintSize({ maxWidth: 80 })
          .textAlign(TextAlign.Center)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
    .id('floating-tab-' + tab)
    .layoutWeight(1)
    .constraintSize({ minWidth: 44, minHeight: 44 })
    .height(46)
    .padding({ left: 6, right: 6 })
    .borderRadius(23)
    .backgroundColor(this.selectedTab === tab ? this.colors.accentSoft : Color.Transparent)
    .clickEffect(xopcClickEffect())
    .accessibilitySelected(this.selectedTab === tab)
    .accessibilityText(this.pinnedSpaceLabel(spaceId))
    .onClick((): void => { this.onSelectTab(tab); })
    .gesture(LongPressGesture({ duration: 350 }).onAction((): void => { this.onLongPressTab(tab); }))
  }

  private surfaceFadeColor(alpha: string): string {
    const hex = xopcSurfaceBackgroundHex(this.colors.scheme, !this.colors.light);
    return '#' + alpha + hex.slice(1);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        Column() {}
          .id('floating-tab-bar-fade')
          .width('100%')
          .height(FLOATING_TAB_BAR_FADE_HEIGHT_VP)
          .linearGradient({
            direction: GradientDirection.Bottom,
            colors: [
              [this.surfaceFadeColor('00'), 0],
              [this.surfaceFadeColor('3D'), 0.35],
              [this.surfaceFadeColor('C2'), 0.72],
              [this.surfaceFadeColor('FF'), 1],
            ],
          })
        Column() {}
          .id('floating-tab-bar-bottom-shield')
          .width('100%')
          .height(FLOATING_TAB_BAR_HEIGHT_VP / 2 + FLOATING_TAB_BAR_MARGIN_BOTTOM_VP)
          .backgroundColor(this.colors.surface)
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
      }
      .width('100%')
      .hitTestBehavior(HitTestMode.None)
      .accessibilityLevel('no')

      Row() {
        Row({ space: 2 }) {
          ForEach(this.visibleTabs, (tab: XopcMobileTab): void => {
            if (tab === 'ada') {
              this.adaTab()
            } else if (tab === 'conversations') {
              this.iconTab('conversations', $r('app.string.sessions'), $r('sys.symbol.ellipsis_bubble'),
                this.conversationsUnread, false, false, this.conversationsActive)
            } else if (tab === 'workbench') {
              this.iconTab('workbench', $r('app.string.workbench'), $r('sys.symbol.square_grid_2x2'),
                this.pendingAttention, false, true, false)
            } else if (tab === 'notes') {
              this.iconTab('notes', $r('app.string.notes'), $r('sys.symbol.doc_text'), 0, this.recordingAvailable, true, false)
            } else if (tab === 'library') {
              this.iconTab('library', $r('app.string.library_title'), $r('sys.symbol.doc'), 0, false, true, false)
            } else if (isPinnedSpaceTab(tab)) {
              this.pinnedSpaceTab(tab, pinnedSpaceIdFromTab(tab))
            }
          }, (tab: XopcMobileTab): string => tab)
        }
        .id('floating-tab-bar')
        .width('100%')
        .constraintSize({
          maxWidth: this.visibleTabs.length <= 2 ? 224 : (this.visibleTabs.length === 3 ? 316 : (this.visibleTabs.length === 4 ? 392 : 460)),
        })
        .height(FLOATING_TAB_BAR_HEIGHT_VP)
        .padding({ left: 4, right: 4 })
        .borderRadius(FLOATING_TAB_BAR_HEIGHT_VP / 2)
        .backgroundColor(this.colors.panel)
        .alignItems(VerticalAlign.Center)
        .hitTestBehavior(HitTestMode.Default)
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
      .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .hitTestBehavior(HitTestMode.None)
  }
}
