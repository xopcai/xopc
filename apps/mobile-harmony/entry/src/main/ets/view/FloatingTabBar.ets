import { vibrator } from '@kit.SensorServiceKit';
import { tabDisplayLabel } from '../common/bottomTabLayoutEditor';
import { ROOT_DOCK_HORIZONTAL_PADDING_VP } from '../common/composerLayout';
import {
  FLOATING_TAB_BAR_FADE_HEIGHT_VP,
  FLOATING_TAB_BAR_HEIGHT_VP,
  FLOATING_TAB_BAR_MARGIN_BOTTOM_VP,
  FLOATING_TAB_BAR_TOP_PADDING_VP,
  FLOATING_TAB_ITEM_HEIGHT_VP,
  FLOATING_TAB_PILL_WIDTH_VP,
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  PRIMARY_MOBILE_TABS,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_MICRO_MS, xopcComposerSpring, xopcMotionDuration, xopcStandardCurve } from '../common/motionTokens';
import { XopcSpaceSummary } from '../common/spacesModels';
import { appThemeColors, xopcSurfaceBackgroundHex, XopcThemeColors } from '../common/themePalette';
import { isUnreadClearableTab, UNREAD_SWIPE_ARM_DELAY_MS, XopcUnreadSwipeState } from '../common/unreadSwipeClear';
import { XopcAssistantRecord } from '../model/assistant';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcSpaceAppIcon } from './CapabilityLogo';
import { XopcAssistantAvatar } from './AssistantAvatar';

const TAB_BADGE_OFFSET_X_VP: number = 13;
const TAB_BADGE_OFFSET_Y_VP: number = -4;

@ComponentV2
export struct XopcFloatingTabBar {
  @Param selectedTab: XopcMobileTab = 'ada';
  @Param assistant: XopcAssistantRecord | null = null;
  @Param assistantUnread: number = 0;
  @Param assistantActive: boolean = false;
  @Param conversationsUnread: number = 0;
  @Param recordingAvailable: boolean = false;
  @Param recordingActive: boolean = false;
  @Param visibleTabs: XopcMobileTab[] = PRIMARY_MOBILE_TABS;
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spaceLabels: Record<string, string> = {};
  @Param swipeState: XopcUnreadSwipeState | null = null;
  @Event onSelectTab: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Event onLongPressTab: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Event onClearUnread: (tab: XopcMobileTab) => void = (_tab: XopcMobileTab): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local private hoveredTab: XopcMobileTab = '';
  @Local private pressedTab: XopcMobileTab = '';
  @Local private echoTab: XopcMobileTab = '';
  @Local private echoScale: number = 1;
  private armTimer: number = -1;
  private suppressResetTimer: number = -1;
  private echoTimers: number[] = [];
  private activeTouchTab: XopcMobileTab = '';
  private suppressNextClickTab: XopcMobileTab = '';
  private swipeArmedOnTouch: boolean = false;
  private latestTouchX: number = 0;
  private latestTouchY: number = 0;

  aboutToDisappear(): void {
    this.clearArmTimer();
    this.clearSuppressResetTimer();
    this.clearEchoTimers();
  }

  @Monitor('conversationsUnread')
  onConversationsUnreadChanged(): void {
    this.swipeState?.updateLiveUnread('conversations', this.conversationsUnread);
  }

  @Monitor('assistantUnread')
  onAssistantUnreadChanged(): void {
    this.swipeState?.updateLiveUnread('ada', this.assistantUnread);
  }

  private clearArmTimer(): void {
    if (this.armTimer !== -1) {
      clearTimeout(this.armTimer);
      this.armTimer = -1;
    }
  }

  private clearSuppressResetTimer(): void {
    if (this.suppressResetTimer !== -1) {
      clearTimeout(this.suppressResetTimer);
      this.suppressResetTimer = -1;
    }
  }

  private scheduleSuppressClickReset(tab: XopcMobileTab): void {
    this.clearSuppressResetTimer();
    this.suppressResetTimer = setTimeout((): void => {
      this.suppressResetTimer = -1;
      if (this.suppressNextClickTab === tab) {
        this.suppressNextClickTab = '';
      }
    }, 80);
  }

  private clearEchoTimers(): void {
    for (let i = 0; i < this.echoTimers.length; i++) {
      clearTimeout(this.echoTimers[i]);
    }
    this.echoTimers = [];
  }

  private canSwipeClear(tab: XopcMobileTab): boolean {
    if (!this.swipeState || !isUnreadClearableTab(tab)) return false;
    return this.unreadCountFor(tab) > 0;
  }

  private unreadCountFor(tab: XopcMobileTab): number {
    if (tab === 'conversations') return this.conversationsUnread;
    if (tab === 'ada') return this.assistantUnread;
    return 0;
  }

  private badgeCountForTab(tab: XopcMobileTab): number {
    if (tab === 'ada') return this.assistantUnread;
    if (tab === 'conversations') return this.conversationsUnread;
    return 0;
  }

  private showRecordingDotForTab(tab: XopcMobileTab): boolean {
    return tab === 'notes' && this.recordingAvailable;
  }

  private triggerHaptic(stage: 'armed' | 'threshold' | 'commit'): void {
    const duration = stage === 'threshold' ? 24 : (stage === 'commit' ? 16 : 10);
    try {
      vibrator.startVibration({ type: 'time', duration }, { id: 0, usage: 'touch' }).catch((): void => {});
    } catch (_) {
      // Ignore on devices or emulators without vibrator support.
    }
  }

  private triggerCommitEcho(tab: XopcMobileTab): void {
    this.clearEchoTimers();
    if (layoutState.reduceMotion) {
      this.echoTab = '';
      this.echoScale = 1;
      return;
    }
    this.echoTab = tab;
    this.echoScale = 0.96;
    const t1 = setTimeout((): void => {
      if (this.echoTab === tab) this.echoScale = 1.04;
    }, 60);
    const t2 = setTimeout((): void => {
      if (this.echoTab === tab) {
        this.echoScale = 1;
        this.echoTab = '';
      }
    }, 190);
    this.echoTimers.push(t1, t2);
  }

  private tabIconScale(tab: XopcMobileTab): number {
    if (this.echoTab === tab) return this.echoScale;
    return this.swipeState ? this.swipeState.tabIconScale(tab) : 1;
  }

  private handleTabTouch(tab: XopcMobileTab, event: TouchEvent): void {
    this.setTabPress(tab, event);
    if (!isUnreadClearableTab(tab)) return;
    const touch = event.touches.length > 0
      ? event.touches[0]
      : (event.changedTouches.length > 0 ? event.changedTouches[0] : undefined);
    const wx = touch ? touch.windowX : this.latestTouchX;
    const wy = touch ? touch.windowY : this.latestTouchY;

    if (event.type === TouchType.Down) {
      this.clearArmTimer();
      this.clearSuppressResetTimer();
      this.suppressNextClickTab = '';
      this.swipeArmedOnTouch = false;
      this.activeTouchTab = tab;
      this.latestTouchX = wx;
      this.latestTouchY = wy;
      if (!this.canSwipeClear(tab)) {
        const downX = wx;
        const downY = wy;
        this.armTimer = setTimeout((): void => {
          this.armTimer = -1;
          if (this.activeTouchTab !== tab) return;
          if (Math.hypot(this.latestTouchX - downX, this.latestTouchY - downY) <= 10) {
            this.suppressNextClickTab = tab;
            this.scheduleSuppressClickReset(tab);
            this.activeTouchTab = '';
            this.onLongPressTab(tab);
          }
        }, 350);
        return;
      }
      if (!this.swipeState) return;
      const count = this.unreadCountFor(tab);
      const token = this.swipeState.beginPress(tab, count, wx, wy);
      if (token > 0) {
        this.armTimer = setTimeout((): void => {
          this.armTimer = -1;
          if (this.swipeState && this.swipeState.armPress(token, this.latestTouchX, this.latestTouchY)) {
            this.swipeArmedOnTouch = true;
            this.suppressNextClickTab = tab;
            this.triggerHaptic('armed');
          }
        }, UNREAD_SWIPE_ARM_DELAY_MS);
      }
      return;
    }

    if (event.type === TouchType.Move) {
      if (this.activeTouchTab !== tab) return;
      this.latestTouchX = wx;
      this.latestTouchY = wy;
      if (!this.swipeState || this.swipeState.activeTab !== tab) return;
      if (this.swipeArmedOnTouch) {
        event.stopPropagation();
      }
      const signal = this.swipeState.updateTouchMove(wx, wy);
      if (signal === 'cancelled') {
        this.clearArmTimer();
        this.activeTouchTab = '';
      } else if (signal === 'threshold_entered') {
        this.triggerHaptic('threshold');
      }
      return;
    }

    if (event.type === TouchType.Up) {
      if (this.activeTouchTab !== tab) return;
      this.clearArmTimer();
      this.activeTouchTab = '';
      if (!this.swipeState || this.swipeState.activeTab !== tab) {
        this.swipeArmedOnTouch = false;
        return;
      }
      const result = this.swipeState.endTouch(layoutState.reduceMotion);
      if (result.action === 'commit') {
        this.suppressNextClickTab = tab;
        this.scheduleSuppressClickReset(tab);
        this.triggerHaptic('commit');
        this.triggerCommitEcho(tab);
        this.onClearUnread(tab);
      } else if (result.action === 'rebound') {
        this.suppressNextClickTab = tab;
        this.scheduleSuppressClickReset(tab);
      }
      this.swipeArmedOnTouch = false;
      return;
    }

    if (event.type === TouchType.Cancel) {
      if (this.activeTouchTab !== tab) return;
      this.clearArmTimer();
      this.clearSuppressResetTimer();
      this.activeTouchTab = '';
      this.suppressNextClickTab = '';
      this.swipeArmedOnTouch = false;
      if (this.swipeState && (this.swipeState.phase === 'pressing'
        || this.swipeState.phase === 'armed'
        || this.swipeState.phase === 'stretching'
        || this.swipeState.phase === 'thresholdReached')) {
        this.swipeState.reset();
      }
    }
  }

  private handleTabClick(tab: XopcMobileTab): void {
    if (this.suppressNextClickTab === tab) {
      this.suppressNextClickTab = '';
      return;
    }
    if (tab !== this.selectedTab) {
      xopcHaptic('selection');
    }
    this.onSelectTab(tab);
  }

  private handleLongPressTab(tab: XopcMobileTab): void {
    if (this.swipeArmedOnTouch || this.suppressNextClickTab === tab || this.canSwipeClear(tab)) {
      return;
    }
    this.onLongPressTab(tab);
  }

  private swipeClearAccessibilityDescription(tab: XopcMobileTab): string {
    if (!this.canSwipeClear(tab)) return '';
    return appSettings.effectiveLanguage().startsWith('zh')
      ? '长按并上滑可清除未读消息'
      : 'Long press and swipe up to clear unread messages';
  }

  private setTabHovered(tab: XopcMobileTab, hovering: boolean): void {
    if (hovering) {
      this.hoveredTab = tab;
    } else if (this.hoveredTab === tab) {
      this.hoveredTab = '';
    }
  }

  private setTabPress(tab: XopcMobileTab, event: TouchEvent): void {
    if (event.type === TouchType.Down) {
      this.pressedTab = tab;
    } else if (this.pressedTab === tab && (event.type === TouchType.Up || event.type === TouchType.Cancel)) {
      this.pressedTab = '';
    }
  }

  private adaLabel(): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync($r('app.string.tab_assistant').id) ?? 'Ada';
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
  tabBadge(tab: XopcMobileTab, attention: boolean) {
    if (this.badgeCountForTab(tab) > 0) {
      Text(this.badgeText(this.badgeCountForTab(tab)))
        .fontSize(10)
        .fontWeight(FontWeight.Medium)
        .fontColor(attention ? this.colors.attentionForeground : this.colors.onAccent)
        .backgroundColor(attention ? this.colors.attentionFill : this.colors.accent)
        .padding({ left: 5, right: 5 })
        .constraintSize({ minWidth: 16, minHeight: 16 })
        .borderRadius(8)
        .textAlign(TextAlign.Center)
        .maxLines(1)
        .offset({ x: TAB_BADGE_OFFSET_X_VP, y: TAB_BADGE_OFFSET_Y_VP })
        .opacity(this.swipeState?.isDetached(tab) ? 0 : 1)
        .onAreaChange((_previous: Area, current: Area): void => {
          if (!this.swipeState || !isUnreadClearableTab(tab)) return;
          const w = Number(current.width ?? 0);
          const h = Number(current.height ?? 0);
          if (w > 0 && h > 0) {
            const gx = Number(current.globalPosition.x ?? 0);
            const gy = Number(current.globalPosition.y ?? 0);
            this.swipeState.updateAnchor(
              tab,
              gx + TAB_BADGE_OFFSET_X_VP + w / 2,
              gy + TAB_BADGE_OFFSET_Y_VP + h / 2,
            );
          }
        })
        .accessibilityLevel('no')
    }
  }

  @Builder
  tabActiveDot(isRecordingDot: boolean = false) {
    Circle()
      .width(7)
      .height(7)
      .fill(isRecordingDot && this.recordingActive ? this.colors.danger : this.colors.accent)
      .offset({ x: 4, y: -2 })
      .accessibilityLevel('no')
  }

  @Builder
  tabPillBackground(tab: XopcMobileTab) {
    Stack() {
      Column() {}
        .width('100%').height('100%')
        .backgroundColor(this.colors.foreground)
        .opacity(this.hoveredTab === tab || this.pressedTab === tab ? 0.08 : 0)
        .animation({ duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion), curve: xopcStandardCurve() })
    }
    .width('100%').constraintSize({ maxWidth: FLOATING_TAB_PILL_WIDTH_VP })
    .height(FLOATING_TAB_ITEM_HEIGHT_VP).borderRadius(FLOATING_TAB_ITEM_HEIGHT_VP / 2)
    .backgroundColor(this.selectedTab === tab ? this.colors.accentSoft : Color.Transparent)
    .scale({ x: this.selectedTab === tab ? 1 : 0.92, y: this.selectedTab === tab ? 1 : 0.92 })
    .animation(this.layout.reduceMotion
      ? { duration: 0, curve: Curve.Linear }
      : { duration: XOPC_MOTION_MICRO_MS, curve: xopcComposerSpring() })
    .clip(true).hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
  }

  @Builder
  adaTab() {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Stack() {
        this.tabPillBackground('ada')
        Stack({ alignContent: Alignment.TopEnd }) {
          Column() {
            XopcAssistantAvatar({
              extent: 22,
              compact: true,
              activePage: false,
              agentId: this.assistant?.agentId ?? '',
              appearance: this.assistant?.appearance ?? 'loopi',
              revision: this.assistant?.revision ?? 0,
            })
          }
          .scale({ x: this.tabIconScale('ada'), y: this.tabIconScale('ada') })
          .animation({ duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS), curve: xopcStandardCurve() })
          if (this.assistantUnread > 0) {
            this.tabBadge('ada', false)
          } else if (this.assistantActive) {
            this.tabActiveDot(false)
          }
        }.width(24).height(24).alignContent(Alignment.Center)
      }.width('100%').height(FLOATING_TAB_ITEM_HEIGHT_VP)
    }
    .id('floating-tab-ada')
    .layoutWeight(1)
    .constraintSize({ minWidth: 44 }).height(FLOATING_TAB_ITEM_HEIGHT_VP).padding(0)
    .backgroundColor(Color.Transparent)
    .hoverEffect(HoverEffect.None)
    .onHover((hovering: boolean): void => { this.setTabHovered('ada', hovering); })
    .onTouch((event: TouchEvent): void => { this.handleTabTouch('ada', event); })
    .accessibilitySelected(this.selectedTab === 'ada')
    .accessibilityText(this.adaAccessibilityLabel())
    .accessibilityDescription(this.swipeClearAccessibilityDescription('ada'))
    .onClick((): void => { this.handleTabClick('ada'); })
  }

  @Builder
  iconTabContent(
    tab: XopcMobileTab,
    icon: Resource,
    attentionBadge: boolean,
  ) {
    Stack() {
      this.tabPillBackground(tab)
      Stack({ alignContent: Alignment.TopEnd }) {
        if (tab === 'conversations' || tab === 'more') {
          Image(icon)
            .width(22).height(22)
            .fillColor(this.selectedTab === tab ? this.colors.accent : this.colors.secondary)
            .scale({ x: this.tabIconScale(tab), y: this.tabIconScale(tab) })
            .animation({ duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS), curve: xopcStandardCurve() })
            .accessibilityLevel('no')
        } else {
          SymbolGlyph(icon)
            .fontSize(20)
            .fontColor([this.selectedTab === tab ? this.colors.accent : this.colors.secondary])
            .accessibilityLevel('no')
        }
        if (this.badgeCountForTab(tab) > 0) {
          this.tabBadge(tab, attentionBadge)
        } else if (this.showRecordingDotForTab(tab)) {
          this.tabActiveDot(true)
        }
      }.width(24).height(24).alignContent(Alignment.Center)
    }.width('100%').height(FLOATING_TAB_ITEM_HEIGHT_VP)
  }

  @Builder
  conversationsTab() {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      this.iconTabContent('conversations', $r('app.media.chat_dock_conversations'), false)
    }
    .id('floating-tab-conversations')
    .layoutWeight(1)
    .constraintSize({ minWidth: 44 }).height(FLOATING_TAB_ITEM_HEIGHT_VP).padding(0)
    .backgroundColor(Color.Transparent)
    .hoverEffect(HoverEffect.None)
    .onHover((hovering: boolean): void => { this.setTabHovered('conversations', hovering); })
    .onTouch((event: TouchEvent): void => { this.handleTabTouch('conversations', event); })
    .accessibilitySelected(this.selectedTab === 'conversations')
    .accessibilityText($r('app.string.sessions'))
    .accessibilityDescription(this.swipeClearAccessibilityDescription('conversations'))
    .onClick((): void => { this.handleTabClick('conversations'); })
  }

  @Builder
  iconTab(
    tab: XopcMobileTab,
    label: Resource,
    icon: Resource,
    attentionBadge: boolean = true,
  ) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      this.iconTabContent(tab, icon, attentionBadge)
    }
    .id('floating-tab-' + tab)
    .layoutWeight(1)
    .constraintSize({ minWidth: 44 }).height(FLOATING_TAB_ITEM_HEIGHT_VP).padding(0)
    .backgroundColor(Color.Transparent)
    .hoverEffect(HoverEffect.None)
    .onHover((hovering: boolean): void => { this.setTabHovered(tab, hovering); })
    .onTouch((event: TouchEvent): void => { this.setTabPress(tab, event); })
    .accessibilitySelected(this.selectedTab === tab)
    .accessibilityText(label)
    .onClick((): void => { this.handleTabClick(tab); })
    .gesture(LongPressGesture({ duration: 350 }).onAction((): void => { this.handleLongPressTab(tab); }))
  }

  @Builder
  pinnedSpaceTab(tab: XopcMobileTab, spaceId: string) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Stack() {
        this.tabPillBackground(tab)
        XopcSpaceAppIcon({
          iconUrl: this.spaceById(spaceId)?.iconUrl ?? '',
          icon: this.spaceById(spaceId)?.icon ?? '',
          label: this.pinnedSpaceLabel(spaceId),
          seed: spaceId,
          extent: 22,
          radius: 6,
        })
      }.width('100%').height(FLOATING_TAB_ITEM_HEIGHT_VP)
    }
    .id('floating-tab-' + tab)
    .layoutWeight(1)
    .constraintSize({ minWidth: 44 }).height(FLOATING_TAB_ITEM_HEIGHT_VP).padding(0)
    .backgroundColor(Color.Transparent)
    .hoverEffect(HoverEffect.None)
    .onHover((hovering: boolean): void => { this.setTabHovered(tab, hovering); })
    .onTouch((event: TouchEvent): void => { this.setTabPress(tab, event); })
    .accessibilitySelected(this.selectedTab === tab)
    .accessibilityText(this.pinnedSpaceLabel(spaceId))
    .onClick((): void => { this.handleTabClick(tab); })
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
              this.conversationsTab()
            } else if (tab === 'notes') {
              this.iconTab('notes', $r('app.string.notes'), $r('sys.symbol.doc_text'), false)
            } else if (tab === 'more') {
              this.iconTab('more', $r('app.string.more'), $r('app.media.chat_dock_more'), false)
            } else if (tab === 'library') {
              this.iconTab('library', $r('app.string.library_title'), $r('sys.symbol.doc'), false)
            } else if (isPinnedSpaceTab(tab)) {
              this.pinnedSpaceTab(tab, pinnedSpaceIdFromTab(tab))
            }
          }, (tab: XopcMobileTab): string => tab)
        }
        .id('floating-tab-bar')
        .width('100%')
        .height(FLOATING_TAB_BAR_HEIGHT_VP)
        .padding({ left: 4, right: 4 })
        .alignItems(VerticalAlign.Center)
        .hitTestBehavior(HitTestMode.Default)
      }
      .id('floating-tab-bar-host')
      .width('100%')
      .padding({
        left: ROOT_DOCK_HORIZONTAL_PADDING_VP,
        right: ROOT_DOCK_HORIZONTAL_PADDING_VP,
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
