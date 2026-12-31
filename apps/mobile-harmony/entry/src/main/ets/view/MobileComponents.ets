import { CHAT_MESSAGE_TAP_SLOP_VP } from '../common/chatSidebarGesture';
import { ROOT_DOCK_CONTROL_HEIGHT_VP, ROOT_DOCK_HORIZONTAL_PADDING_VP, ROOT_DOCK_KEYBOARD_SPACING_VP,
  ROOT_DOCK_TOP_PADDING_VP, xopcBottomDockInset as resolveBottomDockInset } from '../common/composerLayout';
import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, XOPC_RADIUS_COMPOSER, xopcBackIcon } from '../common/designTokens';
import { FLOATING_TAB_BAR_COMPOSER_GAP_VP } from '../common/mobileTabNavigation';
import {
  XOPC_MOTION_EXIT_MS,
  XOPC_MOTION_SKELETON_MS,
  XOPC_MOTION_STANDARD_MS,
  xopcClickEffect,
  xopcMotionDuration,
  xopcRevealTransition,
  xopcStandardCurve,
} from '../common/motionTokens';
import { appThemeColors, xopcSurfaceBackgroundHex, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage, userErrorTitle } from '../common/userError';
import { XopcUserErrorContext } from '../common/userErrorClassifier';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import { XopcLoopi } from './Loopi';

export { XopcButton, XopcButtonSize, XopcButtonVariant } from './ui/XopcButton';
export { XopcBannerTone, XopcBatchActionBar, XopcInlineBanner, XopcSheetHeader, XopcUndoBar } from './ui/XopcOverlays';

@ComponentV2
export struct XopcPaginationFooter {
  @Param loadingPage: boolean = false;
  @Param failedPage: boolean = false;
  @Event onLoad: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Row() {
      if (this.loadingPage) {
        LoadingProgress().width(22).height(22).color(this.colors.secondary)
          .accessibilityText($r('app.string.loading'))
      } else if (this.failedPage) {
        Button($r('app.string.retry')).height(44).backgroundColor(Color.Transparent)
          .fontColor(this.colors.accent).clickEffect(xopcClickEffect())
          .onClick((): void => { this.onLoad(); }, CHAT_MESSAGE_TAP_SLOP_VP)
      } else {
        Blank().width('100%').height(32).accessibilityLevel('no')
          .onVisibleAreaChange([0.25], (visible: boolean, ratio: number): void => {
            if (visible && ratio >= 0.25 && !this.loadingPage && !this.failedPage) this.onLoad();
          })
      }
    }.width('100%').height(this.loadingPage || this.failedPage ? 44 : 32).justifyContent(FlexAlign.Center)
  }
}

@ComponentV2
export struct XopcBrandLoading {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param compact: boolean = false;
  @Param reduceMotion: boolean = false;
  @Param label: ResourceStr = $r('app.string.loading');

  private labelText(): string {
    if (typeof this.label === 'string') return this.label;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(this.label.id) ?? '';
  }

  build() {
    Column({ space: this.compact ? 0 : 12 }) {
      XopcLoopi({ extent: this.compact ? 20 : 42, compact: this.compact,
        activePage: !this.reduceMotion, mood: 'work' })
      if (!this.compact) {
        Text(this.label).fontSize(13).fontColor(this.colors.tertiary)
      }
    }.width(this.compact ? 20 : '100%').constraintSize({ minHeight: this.compact ? 20 : 220 })
      .justifyContent(FlexAlign.Center).accessibilityText(this.labelText())
  }
}

export const XOPC_PAGE_HEADER_HEIGHT_VP: number = 60;

@ComponentV2
export struct XopcPageTitleMenu {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param heading: ResourceStr = '';
  @Param selected: string = '';
  @Param options: XopcPageTitleOption[] = [];
  @Param menuId: string = '';
  @Event onSelect: (key: string) => void = (_key: string): void => {};

  @Builder
  menu() {
    Menu() {
      ForEach(this.options, (option: XopcPageTitleOption) => {
        MenuItem({ content: option.label }).id(option.id ?? '')
          .selected(option.key === this.selected).selectIcon(true)
          .onChange((): void => { this.onSelect(option.key); })
      }, (option: XopcPageTitleOption): string => option.key)
    }.width(208).borderRadius(this.colors.corner(22))
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        Text(this.heading).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(13).fontColor([this.colors.secondary])
      }.constraintSize({ maxWidth: '100%' }).justifyContent(FlexAlign.Center)
    }.id(this.menuId).height(44).padding({ left: 16, right: 12 }).backgroundColor(this.colors.panel)
      .borderRadius(22).clip(true)
      .hitTestBehavior(HitTestMode.Default)
      .clickEffect(xopcClickEffect())
      .bindMenu(this.menu, { placement: Placement.Bottom })
  }
}

export interface XopcPageTitleOption {
  key: string;
  label: ResourceStr;
  id?: string;
}

@ComponentV2
export struct XopcPageHeader {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param heading: ResourceStr = '';
  @Param showStaticTitle: boolean = false;
  @Param plainTitle: boolean = false;
  @Param selectionTitle: ResourceStr = '';
  @Param titleOptions: XopcPageTitleOption[] = [];
  @Param selectedTitle: string = '';
  @Param titleMenuId: string = '';
  @Event onSelectTitle: (key: string) => void = (_key: string): void => {};
  @Param backVisible: boolean = false;
  @Param backId: string = '';
  @Param backEnabled: boolean = true;
  @Event onBack: () => void = (): void => {};
  @Param drawerVisible: boolean = false;
  @Param drawerId: string = '';
  @Event onOpenDrawer: () => void = (): void => {};
  @Param searchId: string = '';
  @Param searchOpen: boolean = false;
  @Param searchLabel: Resource = $r('app.string.search');
  @Event onSearch: () => void = (): void => {};
  @Param secondaryActionLabel: ResourceStr = '';
  @Param secondaryActionIcon: Resource = $r('sys.symbol.plus');
  @Param secondaryActionId: string = '';
  @Param secondaryActionTone: 'default' | 'accent' = 'default';
  @Param secondaryActionEnabled: boolean = true;
  @Event onSecondaryAction: () => void = (): void => {};
  @Param actionLabel: ResourceStr = '';
  @Param actionIcon: Resource = $r('sys.symbol.arrow_clockwise');
  @Param actionId: string = '';
  @Param actionTone: 'default' | 'accent' = 'default';
  @Param actionEnabled: boolean = true;
  @Event onAction: () => void = (): void => {};
  @Param actionMenuOptions: XopcPageTitleOption[] = [];
  @Param selectedActionMenu: string = '';
  @Event onSelectActionMenu: (key: string) => void = (_key: string): void => {};

  @Builder
  actionMenu() {
    Menu() {
      ForEach(this.actionMenuOptions, (option: XopcPageTitleOption) => {
        MenuItem({ content: option.label }).id(option.id ?? '')
          .selected(option.key === this.selectedActionMenu).selectIcon(true)
          .onChange((): void => { this.onSelectActionMenu(option.key); })
      }, (option: XopcPageTitleOption): string => option.key)
    }.width(208).borderRadius(this.colors.corner(22))
  }

  private resolveText(value: ResourceStr): string {
    if (typeof value === 'string') return value;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(value.id) ?? '';
  }

  private actionFill(tone: 'default' | 'accent'): ResourceColor {
    return tone === 'accent' ? this.colors.accentSoft : this.colors.panel;
  }

  private actionTint(tone: 'default' | 'accent'): Resource {
    return tone === 'accent' ? this.colors.accent : this.colors.foreground;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
     Row({ space: 8 }) {
      if (this.backVisible) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id(this.backId).width(44).height(44).padding(0)
          .backgroundColor(this.colors.panel).enabled(this.backEnabled)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.back')).onClick((): void => { this.onBack(); })
      } else if (this.drawerVisible) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
        }.id(this.drawerId).width(44).height(44).padding(0)
          .backgroundColor(this.colors.panel)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.chat_open_drawer')).onClick((): void => { this.onOpenDrawer(); })
      }
      if (this.selectionTitle !== '') {
        Row() {
          Text(this.selectionTitle).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.height(44).padding({ left: 16, right: 16 }).borderRadius(22).backgroundColor(this.colors.panel)
          .alignItems(VerticalAlign.Center).constraintSize({ maxWidth: '64%' })
        Blank().layoutWeight(1)
      } else {
        Blank().layoutWeight(1)
      }
      if (this.selectionTitle === '' && this.searchId) {
        XopcPageSearchButton({ searchId: this.searchId, open: this.searchOpen, label: this.searchLabel, onToggle: this.onSearch })
      }
      if (this.selectionTitle === '' && this.secondaryActionLabel !== '') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(this.secondaryActionIcon).fontSize(XOPC_ICON_HEADER).fontColor([this.actionTint(this.secondaryActionTone)])
        }
          .id(this.secondaryActionId).width(44).height(44).padding(0)
          .backgroundColor(this.actionFill(this.secondaryActionTone)).enabled(this.secondaryActionEnabled)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText(this.resolveText(this.secondaryActionLabel)).onClick((): void => { this.onSecondaryAction(); })
      }
      if (this.selectionTitle === '' && this.actionMenuOptions.length) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(this.actionIcon).fontSize(XOPC_ICON_HEADER).fontColor([this.actionTint(this.actionTone)])
        }
          .id(this.actionId).width(44).height(44).padding(0)
          .backgroundColor(this.actionFill(this.actionTone)).enabled(this.actionEnabled)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText(this.resolveText(this.actionLabel))
          .bindMenu(this.actionMenu, { placement: Placement.BottomRight })
      } else if (this.selectionTitle === '' && this.actionLabel !== '') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(this.actionIcon).fontSize(XOPC_ICON_HEADER).fontColor([this.actionTint(this.actionTone)])
        }
          .id(this.actionId).width(44).height(44).padding(0)
          .backgroundColor(this.actionFill(this.actionTone)).enabled(this.actionEnabled)
          .hitTestBehavior(HitTestMode.Default)
          .clickEffect(xopcClickEffect())
          .accessibilityText(this.resolveText(this.actionLabel)).onClick((): void => { this.onAction(); })
      }
     }.width('100%').height(44).hitTestBehavior(HitTestMode.None)
      if (this.selectionTitle === '' && this.titleOptions.length) {
        XopcPageTitleMenu({ heading: this.heading, options: this.titleOptions,
          selected: this.selectedTitle, menuId: this.titleMenuId, onSelect: this.onSelectTitle })
          .constraintSize({ maxWidth: '54%' })
      } else if (this.selectionTitle === '' && this.showStaticTitle) {
        Row() {
          Text(this.heading).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.height(44).padding({ left: this.plainTitle ? 0 : 16, right: this.plainTitle ? 0 : 16 })
          .borderRadius(22).backgroundColor(this.plainTitle ? Color.Transparent : this.colors.panel)
          .alignItems(VerticalAlign.Center).justifyContent(FlexAlign.Center)
          .constraintSize({ maxWidth: this.plainTitle && this.searchId && (this.actionLabel !== '' || this.actionMenuOptions.length > 0) ? '42%' : '57%' })
          .accessibilityGroup(true).hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
  }
}

@ComponentV2
export struct XopcPageSearchButton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param searchId: string = '';
  @Param open: boolean = false;
  @Param label: Resource = $r('app.string.search');
  @Event onToggle: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.open ? $r('sys.symbol.xmark') : $r('sys.symbol.magnifyingglass'))
        .fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
    }.id(this.open ? this.searchId + '-close' : this.searchId)
      .width(44).height(44).padding(0)
      .backgroundColor(this.colors.panel)
      .hitTestBehavior(HitTestMode.Default)
      .clickEffect(xopcClickEffect())
      .accessibilityText(this.open ? $r('app.string.close') : this.label).onClick((): void => { this.onToggle(); })
  }
}

@ComponentV2
export struct XopcPageSearchField {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param searchId: string = '';
  @Param text: string = '';
  @Param placeholder: ResourceStr = $r('app.string.search');
  @Param autoFocus: boolean = true;
  @Event onChange: (text: string) => void = (_text: string): void => {};
  @Event onSubmit: () => void = (): void => {};
  private focusTimer: number = -1;

  build() {
    TextInput({ text: this.text, placeholder: this.placeholder }).id(this.searchId).width('100%').height(46)
      .backgroundColor(this.colors.input)
      .borderRadius(this.colors.corner(23)).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
      .enterKeyType(EnterKeyType.Search).defaultFocus(this.autoFocus)
      .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
      .onChange(this.onChange).onSubmit(this.onSubmit)
      .onAppear((): void => {
        if (!this.autoFocus) return;
        this.focusTimer = setTimeout((): void => {
          if (this.autoFocus) this.getUIContext().getFocusController().requestFocus(this.searchId);
        }, 50);
      })
      .onDisAppear((): void => { clearTimeout(this.focusTimer); })
  }
}

export const XOPC_DOCK_FADE_HEIGHT_VP: number = 16;
const ROOT_DOCK_SEARCH_TAB_SPACING_VP: number = FLOATING_TAB_BAR_COMPOSER_GAP_VP + ROOT_DOCK_KEYBOARD_SPACING_VP;
export const XOPC_DOCK_SEARCH_HEIGHT_VP: number = ROOT_DOCK_TOP_PADDING_VP + ROOT_DOCK_CONTROL_HEIGHT_VP + ROOT_DOCK_SEARCH_TAB_SPACING_VP;
export const XOPC_BOTTOM_SEARCH_CLEARANCE_VP: number = 76;

export function xopcBottomDockInset(rootTab: boolean, searchOpen: boolean, bottomChromeInset: number): number {
  return resolveBottomDockInset(rootTab, searchOpen, bottomChromeInset);
}

export function xopcDockGradient(colors: XopcThemeColors, measuredHeight: number, enabled: boolean): LinearGradientOptions {
  if (!enabled) {
    return { direction: GradientDirection.Bottom, colors: [[Color.Transparent, 0], [Color.Transparent, 1]] };
  }
  const midpoint = XOPC_DOCK_FADE_HEIGHT_VP + ROOT_DOCK_TOP_PADDING_VP + ROOT_DOCK_CONTROL_HEIGHT_VP / 2;
  const height = Math.max(midpoint, measuredHeight);
  const canvas = xopcSurfaceBackgroundHex(colors.scheme, !colors.light).slice(1);
  return {
    direction: GradientDirection.Bottom,
    colors: [['#00' + canvas, 0], ['#A3' + canvas, XOPC_DOCK_FADE_HEIGHT_VP / height],
      [colors.surface, midpoint / height], [colors.surface, 1]],
  };
}

@ComponentV2
export struct XopcDockSearchBar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param searchLabel: Resource = $r('app.string.search');
  @Param expanded: boolean = false;
  @Param query: string = '';
  @Param bottomInset: number = 0;
  @Event onOpen: () => void = (): void => {};
  @Event onChange: (text: string) => void = (_text: string): void => {};
  @Event onClose: () => void = (): void => {};
  private focusTimer: number = -1;

  build() {
    Row({ space: 8 }) {
      if (this.expanded) {
        Row({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.foreground])
            .accessibilityLevel('no')
          TextInput({ text: this.query, placeholder: this.searchLabel }).id('dock-search-input')
            .layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(0).maxLength(160).fontSize(16)
            .fontColor(this.colors.foreground).placeholderColor(this.colors.secondary)
            .backgroundColor(Color.Transparent).enterKeyType(EnterKeyType.Search).defaultFocus(true)
            .onChange(this.onChange)
            .onSubmit((): void => { this.getUIContext().getFocusController().clearFocus(); })
            .onAppear((): void => {
              this.focusTimer = setTimeout((): void => {
                if (this.expanded) this.getUIContext().getFocusController().requestFocus('dock-search-input');
              }, 50);
            })
            .onDisAppear((): void => { clearTimeout(this.focusTimer); })
          if (this.query.length > 0) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(18).fontColor([this.colors.tertiary])
            }.width(28).height(28).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText($r('app.string.capability_clear'))
              .onClick((): void => { this.onChange(''); })
          }
        }.layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding({ left: 14, right: this.query.length > 0 ? 10 : 14 })
          .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER)).backgroundColor(this.colors.panel)
          .clip(true)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(21).fontColor([this.colors.foreground])
        }.id('dock-search-close').width(ROOT_DOCK_CONTROL_HEIGHT_VP).height(ROOT_DOCK_CONTROL_HEIGHT_VP)
          .padding(0).backgroundColor(this.colors.panel)
          .accessibilityText($r('app.string.note_ui_close_search')).onClick(this.onClose)
      } else {
        Button({ type: ButtonType.Normal }) {
          Stack({ alignContent: Alignment.Center }) {
            Text(this.searchLabel).fontSize(16).fontColor(this.colors.secondary).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).padding({ left: 44, right: 44 })
            Row() {
              SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.foreground])
                .accessibilityLevel('no')
              Blank().layoutWeight(1)
            }.width('100%').padding({ left: 14, right: 14 })
          }.width('100%')
        }.id('dock-search-open').accessibilityText(this.searchLabel)
          .layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(0)
          .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
          .clip(true)
          .clickEffect(xopcClickEffect()).onClick(this.onOpen)
      }
    }.id('dock-search-bar').width('100%').padding({
      left: ROOT_DOCK_HORIZONTAL_PADDING_VP, right: ROOT_DOCK_HORIZONTAL_PADDING_VP, top: ROOT_DOCK_TOP_PADDING_VP,
      bottom: (this.expanded ? ROOT_DOCK_KEYBOARD_SPACING_VP : ROOT_DOCK_SEARCH_TAB_SPACING_VP) + this.bottomInset,
    }).hitTestBehavior(HitTestMode.Default)
  }
}

@ComponentV2
export struct XopcPageBottomSearchBar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param searchLabel: ResourceStr = $r('app.string.search');
  @Param expanded: boolean = false;
  @Param query: string = '';
  @Param bottomInset: number = 0;
  @Param hasTabBarBelow: boolean = false;
  @Param maxLength: number = 160;
  @Param openId: string = 'page-search-open';
  @Param inputId: string = 'page-search-input';
  @Param clearId: string = 'page-search-clear';
  @Param closeId: string = 'page-search-close';
  @Event onOpen: () => void = (): void => {};
  @Event onChange: (text: string) => void = (_text: string): void => {};
  @Event onSubmit: () => void = (): void => {};
  @Event onCollapse: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};
  @Local measuredHeight: number = 0;
  private searchAccessibilityLabel(): string {
    const label = this.searchLabel;
    if (typeof label === 'string') return label;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(label.id) ?? '';
  }

  private focusTimer: number = -1;
  private keyboardSeenWhileOpen: boolean = false;

  private trimmedQuery(): string {
    return this.query.trim();
  }

  private hasActiveQuery(): boolean {
    return this.trimmedQuery().length > 0;
  }

  private bottomPadding(): number {
    if (this.expanded) return ROOT_DOCK_KEYBOARD_SPACING_VP + this.bottomInset;
    return (this.hasTabBarBelow ? ROOT_DOCK_SEARCH_TAB_SPACING_VP : 12) + this.bottomInset;
  }

  @Monitor('expanded')
  onExpandedChanged(): void {
    clearTimeout(this.focusTimer);
    if (this.expanded) {
      this.keyboardSeenWhileOpen = this.layout.keyboardVisible;
    } else {
      this.keyboardSeenWhileOpen = false;
    }
  }

  @Monitor('layout.keyboardVisible')
  onKeyboardVisibilityChanged(): void {
    if (!this.expanded) {
      this.keyboardSeenWhileOpen = false;
      return;
    }
    if (this.layout.keyboardVisible) {
      this.keyboardSeenWhileOpen = true;
    } else if (this.keyboardSeenWhileOpen) {
      this.keyboardSeenWhileOpen = false;
      this.onCollapse();
    }
  }

  aboutToDisappear(): void {
    clearTimeout(this.focusTimer);
  }

  private morphTransition(scale: number, translateX: number = 0): TransitionEffect {
    const duration = xopcMotionDuration(XOPC_MOTION_STANDARD_MS, this.layout.reduceMotion);
    if (duration === 0) return TransitionEffect.OPACITY.animation({ duration: 0 });
    let effect = TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: scale, y: scale }));
    if (translateX !== 0) effect = effect.combine(TransitionEffect.translate({ x: translateX }));
    return effect.animation({ duration, curve: xopcStandardCurve() });
  }

  build() {
    Column() {
      Blank().height(XOPC_DOCK_FADE_HEIGHT_VP).hitTestBehavior(HitTestMode.None)
      Row({ space: 8 }) {
        if (this.expanded) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.foreground])
              .accessibilityLevel('no')
            TextInput({ text: this.query, placeholder: this.searchLabel }).id(this.inputId)
              .layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(0).maxLength(this.maxLength).fontSize(16)
              .fontColor(this.colors.foreground).placeholderColor(this.colors.secondary)
              .backgroundColor(Color.Transparent).enterKeyType(EnterKeyType.Search).defaultFocus(true)
              .onChange(this.onChange)
              .onSubmit((): void => {
                this.getUIContext().getFocusController().clearFocus();
                this.onSubmit();
                this.onCollapse();
              })
              .onAppear((): void => {
                this.focusTimer = setTimeout((): void => {
                  if (this.expanded) this.getUIContext().getFocusController().requestFocus(this.inputId);
                }, 50);
              })
              .onDisAppear((): void => { clearTimeout(this.focusTimer); })
            if (this.query.length > 0) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(18).fontColor([this.colors.tertiary])
              }.id(this.clearId).width(28).height(28).padding(0).backgroundColor(Color.Transparent)
                .accessibilityText($r('app.string.capability_clear'))
                .onClick((): void => { this.onChange(''); })
            }
          }.layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding({ left: 14, right: this.query.length > 0 ? 10 : 14 })
            .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER)).backgroundColor(this.colors.panel)
            .clip(true).hitTestBehavior(HitTestMode.Default)
            .transition(this.morphTransition(0.96, -8))
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(21).fontColor([this.colors.foreground])
          }.id(this.closeId).width(ROOT_DOCK_CONTROL_HEIGHT_VP).height(ROOT_DOCK_CONTROL_HEIGHT_VP)
            .padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_ui_close_search'))
            .transition(TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: 0.85, y: 0.85 }))
              .animation({ duration: xopcMotionDuration(XOPC_MOTION_EXIT_MS, this.layout.reduceMotion), curve: xopcStandardCurve() }))
            .onClick((): void => {
              this.getUIContext().getFocusController().clearFocus();
              this.onClose();
            })
        } else if (this.hasActiveQuery()) {
          Row({ space: 10 }) {
            Row({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.accent])
                .accessibilityLevel('no')
              Text(this.trimmedQuery()).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            }.id(this.openId).layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP)
              .alignItems(VerticalAlign.Center).onClick((): void => { this.onOpen(); })
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(18).fontColor([this.colors.tertiary])
            }.id(this.clearId).width(28).height(28).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText($r('app.string.capability_clear'))
              .onClick((): void => { this.onClose(); })
          }.layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding({ left: 14, right: 10 })
            .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER)).backgroundColor(this.colors.panel)
            .clip(true).hitTestBehavior(HitTestMode.Default)
            .transition(this.morphTransition(0.96))
        } else {
          Button({ type: ButtonType.Normal }) {
            Stack({ alignContent: Alignment.Center }) {
              Text(this.searchLabel).fontSize(16).fontColor(this.colors.secondary).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).padding({ left: 44, right: 44 })
              Row() {
                SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.secondary])
                  .accessibilityLevel('no')
                Blank().layoutWeight(1)
              }.width('100%').padding({ left: 14, right: 14 })
            }.width('100%')
          }.id(this.openId).accessibilityText(this.searchAccessibilityLabel())
            .layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(0)
            .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
            .clip(true).hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect()).onClick((): void => { this.onOpen(); })
            .transition(this.morphTransition(0.96))
        }
      }.id('page-bottom-search-bar').width('100%').alignItems(VerticalAlign.Center).padding({
        left: ROOT_DOCK_HORIZONTAL_PADDING_VP,
        right: ROOT_DOCK_HORIZONTAL_PADDING_VP,
        top: ROOT_DOCK_TOP_PADDING_VP,
        bottom: this.bottomPadding(),
      }).hitTestBehavior(HitTestMode.None)
    }.width('100%')
      .linearGradient(xopcDockGradient(this.colors, this.measuredHeight, true))
      .onAreaChange((_previous: Area, current: Area): void => {
        this.measuredHeight = Number(current.height);
      })
      .hitTestBehavior(HitTestMode.None)
  }
}

@ComponentV2
export struct XopcActiveSearchChip {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param chipId: string = 'active-search-chip';
  @Param clearId: string = 'active-search-clear';
  @Param query: string = '';
  @Event onEdit: () => void = (): void => {};
  @Event onClear: () => void = (): void => {};

  build() {
    Row({ space: 2 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(13).fontColor([this.colors.accent])
            .accessibilityLevel('no')
          Text(this.query.trim()).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 180 })
        }
      }.id(this.chipId).height(34).padding({ left: 12, right: 6 }).borderRadius(17)
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .onClick((): void => { this.onEdit(); })
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.accent])
      }.id(this.clearId).width(28).height(28).padding(0).margin({ right: 3 })
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .accessibilityText($r('app.string.note_ui_close_search'))
        .onClick((): void => { this.onClear(); })
    }.height(34).borderRadius(17).backgroundColor(this.colors.accentSoft)
      .hitTestBehavior(HitTestMode.Default)
      .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
  }
}

@ComponentV2
export struct XopcDockCreateButton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param label: Resource = $r('app.string.automation_new_short');
  @Param accessibleLabel: Resource = $r('app.string.automation_new_short');
  @Param icon: Resource = $r('sys.symbol.plus');
  @Param available: boolean = true;
  @Event onCreate: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        SymbolGlyph(this.icon).fontSize(17).fontColor([this.colors.accent])
        Text(this.label).fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.justifyContent(FlexAlign.Center)
    }.height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
      .borderRadius(20).backgroundColor(this.colors.accentSoft).enabled(this.available)
      .accessibilityText(this.accessibleLabel)
      .onClick((): void => {
        this.getUIContext().getFocusController().clearFocus();
        this.onCreate();
      }, SEGMENTED_PAGE_TAP_SLOP_VP)
  }
}

@ComponentV2
export struct XopcBottomActionSearchBar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param searchLabel: Resource = $r('app.string.search');
  @Param expanded: boolean = false;
  @Param query: string = '';
  @Param bottomInset: number = 0;
  @Param hasTabBarBelow: boolean = false;
  @Param searchButtonId: string = 'bottom-search-open';
  @Param inputId: string = 'bottom-search-input';
  @Param clearId: string = 'bottom-search-clear';
  @Param closeButtonId: string = 'bottom-search-close';
  @Event onOpen: () => void = (): void => {};
  @Event onChange: (text: string) => void = (_text: string): void => {};
  @Event onSubmit: () => void = (): void => {};
  @Event onCollapse: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};
  @BuilderParam actions: () => void = this.emptyActions;
  @Local measuredHeight: number = 0;
  private focusTimer: number = -1;
  private keyboardSeenWhileOpen: boolean = false;

  @Builder
  private emptyActions() {}

  private hasActiveQuery(): boolean {
    return this.query.trim().length > 0;
  }

  private bottomPadding(): number {
    if (this.expanded) return ROOT_DOCK_KEYBOARD_SPACING_VP + this.bottomInset;
    return (this.hasTabBarBelow ? ROOT_DOCK_SEARCH_TAB_SPACING_VP : 12) + this.bottomInset;
  }

  @Monitor('expanded')
  onExpandedChanged(): void {
    clearTimeout(this.focusTimer);
    if (this.expanded) {
      this.keyboardSeenWhileOpen = this.layout.keyboardVisible;
    } else {
      this.keyboardSeenWhileOpen = false;
    }
  }

  @Monitor('layout.keyboardVisible')
  onKeyboardVisibilityChanged(): void {
    if (!this.expanded) {
      this.keyboardSeenWhileOpen = false;
      return;
    }
    if (this.layout.keyboardVisible) {
      this.keyboardSeenWhileOpen = true;
    } else if (this.keyboardSeenWhileOpen) {
      this.keyboardSeenWhileOpen = false;
      this.onCollapse();
    }
  }

  aboutToDisappear(): void {
    clearTimeout(this.focusTimer);
  }

  private morphTransition(scale: number, translateX: number = 0): TransitionEffect {
    const duration = xopcMotionDuration(XOPC_MOTION_STANDARD_MS, this.layout.reduceMotion);
    if (duration === 0) return TransitionEffect.OPACITY.animation({ duration: 0 });
    let effect = TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: scale, y: scale }));
    if (translateX !== 0) effect = effect.combine(TransitionEffect.translate({ x: translateX }));
    return effect.animation({ duration, curve: xopcStandardCurve() });
  }

  build() {
    Column() {
      Blank().height(XOPC_DOCK_FADE_HEIGHT_VP).hitTestBehavior(HitTestMode.None)
      Row({ space: 8 }) {
        if (this.expanded) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.foreground])
              .accessibilityLevel('no')
            TextInput({ text: this.query, placeholder: this.searchLabel }).id(this.inputId)
              .layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(0).maxLength(160).fontSize(16)
              .fontColor(this.colors.foreground).placeholderColor(this.colors.secondary)
              .backgroundColor(Color.Transparent).enterKeyType(EnterKeyType.Search).defaultFocus(true)
              .onChange(this.onChange)
              .onSubmit((): void => {
                this.getUIContext().getFocusController().clearFocus();
                this.onSubmit();
                this.onCollapse();
              })
              .onAppear((): void => {
                this.focusTimer = setTimeout((): void => {
                  if (this.expanded) this.getUIContext().getFocusController().requestFocus(this.inputId);
                }, 50);
              })
              .onDisAppear((): void => { clearTimeout(this.focusTimer); })
            if (this.query.length > 0) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(18).fontColor([this.colors.tertiary])
              }.id(this.clearId).width(28).height(28).padding(0).backgroundColor(Color.Transparent)
                .accessibilityText($r('app.string.capability_clear'))
                .onClick((): void => { this.onChange(''); })
            }
          }.layoutWeight(1).height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding({ left: 14, right: this.query.length > 0 ? 10 : 14 })
            .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER)).backgroundColor(this.colors.panel)
            .clip(true).hitTestBehavior(HitTestMode.Default)
            .transition(this.morphTransition(0.96, -8))
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(21).fontColor([this.colors.foreground])
          }.id(this.closeButtonId).width(ROOT_DOCK_CONTROL_HEIGHT_VP).height(ROOT_DOCK_CONTROL_HEIGHT_VP)
            .padding(0).backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.note_ui_close_search'))
            .transition(TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: 0.85, y: 0.85 }))
              .animation({ duration: xopcMotionDuration(XOPC_MOTION_EXIT_MS, this.layout.reduceMotion), curve: xopcStandardCurve() }))
            .onClick((): void => {
              this.getUIContext().getFocusController().clearFocus();
              this.onClose();
            })
        } else {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20)
              .fontColor([this.hasActiveQuery() ? this.colors.accent : this.colors.foreground])
              .accessibilityLevel('no')
          }.id(this.searchButtonId).width(ROOT_DOCK_CONTROL_HEIGHT_VP).height(ROOT_DOCK_CONTROL_HEIGHT_VP)
            .padding(0).backgroundColor(this.hasActiveQuery() ? this.colors.accentSoft : this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText(this.searchLabel)
            .transition(this.morphTransition(0.88))
            .onClick((): void => { this.onOpen(); })
          Row() {
            this.actions()
          }.flexShrink(1).hitTestBehavior(HitTestMode.Default)
            .transition(this.morphTransition(0.94, 14))
        }
      }.id('bottom-action-search-bar').width('100%')
        .justifyContent(this.expanded ? FlexAlign.Start : FlexAlign.Center)
        .alignItems(VerticalAlign.Center).padding({
        left: ROOT_DOCK_HORIZONTAL_PADDING_VP,
        right: ROOT_DOCK_HORIZONTAL_PADDING_VP,
        top: ROOT_DOCK_TOP_PADDING_VP,
        bottom: this.bottomPadding(),
      }).hitTestBehavior(HitTestMode.None)
    }.width('100%')
      .linearGradient(xopcDockGradient(this.colors, this.measuredHeight, true))
      .onAreaChange((_previous: Area, current: Area): void => {
        this.measuredHeight = Number(current.height);
      })
      .hitTestBehavior(HitTestMode.None)
  }
}

@ComponentV2
export struct XopcSkeletonBar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pulsed: boolean = false;
  @Param barWidth: Length = 64;
  @Param barHeight: number = 14;
  @Param radius: number = 7;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  aboutToAppear(): void {
    if (this.shouldAnimate) this.pulsed = true;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.pulsed = this.shouldAnimate;
  }

  build() {
    Row()
      .width(this.barWidth)
      .height(this.barHeight)
      .borderRadius(this.colors.corner(this.radius))
      .backgroundColor(this.colors.input)
      .opacity(this.shouldAnimate && this.pulsed ? 0.45 : 0.92)
      .animation({
        duration: this.shouldAnimate ? XOPC_MOTION_SKELETON_MS : 0,
        curve: Curve.EaseInOut,
        iterations: this.shouldAnimate ? -1 : 1,
        playMode: PlayMode.Alternate,
      })
      .accessibilityLevel('no')
  }
}

@ComponentV2
export struct XopcHubRow {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param heading: ResourceStr = '';
  @Param summary: ResourceStr = '';
  @Param trailingValue: ResourceStr = '';
  @Param trailingDotColor: ResourceColor = '';
  @Param trailingSkeleton: boolean = false;
  @Param symbol: Resource = $r('sys.symbol.doc');
  @Param navigable: boolean = true;
  @Param showChevron: boolean = true;
  @Param compact: boolean = false;
  @Param grouped: boolean = false;
  @Event onOpen: () => void = (): void => {};
  @Param attention: boolean = false;

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: this.compact ? 10 : 12 }) {
        Stack() {
          SymbolGlyph(this.symbol).fontSize(this.compact ? 17 : 19)
            .fontColor([this.attention ? this.colors.attentionForeground : this.colors.secondary])
        }.width(this.compact ? 30 : 34).height(this.compact ? 30 : 34).borderRadius(this.colors.corner(9))
          .backgroundColor(this.colors.light && !this.attention ? this.colors.grouped : Color.Transparent)
        Column({ space: this.compact ? 2 : 3 }) {
          Text(this.heading).fontSize(this.compact ? 15 : 16).lineHeight(this.compact ? 21 : 22).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.summary !== '') {
            Text(this.summary).fontSize(13).lineHeight(18).fontColor(this.colors.tertiary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.trailingSkeleton) {
          XopcSkeletonBar({ barWidth: 54, barHeight: 14, radius: 7 })
        } else if (this.trailingValue !== '') {
          Row({ space: 6 }) {
            if (this.trailingDotColor !== '') {
              Circle().width(7).height(7).fill(this.trailingDotColor)
            }
            Text(this.trailingValue).fontSize(13).fontColor(this.colors.secondary).textAlign(TextAlign.End)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.constraintSize({ maxWidth: '42%' }).alignItems(VerticalAlign.Center)
        }
        if (this.navigable && this.showChevron) { SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(16).fontColor([this.colors.tertiary]) }
      }.width('100%').constraintSize({ minHeight: this.compact ? 52 : (this.grouped ? 56 : 64) })
        .padding({ left: this.compact ? 12 : 16, right: this.compact ? 12 : 16,
          top: this.compact ? 6 : 11, bottom: this.compact ? 6 : 11 })
    }.width('100%').padding(0)
      .backgroundColor(this.attention ? this.colors.attentionFill : this.colors.panel)
      .borderRadius(this.grouped ? 0 : this.colors.corner(this.compact ? 12 : 16))
      .clipShape(this.colors.cornerClip(this.grouped ? 0 : (this.compact ? 12 : 16)))
      .margin({ bottom: this.grouped ? 0 : 8 })
      .hoverEffect(this.navigable ? HoverEffect.Auto : HoverEffect.None)
      .clickEffect(this.navigable ? xopcClickEffect() : null)
      .onClick((): void => { if (this.navigable) this.onOpen(); }, CHAT_MESSAGE_TAP_SLOP_VP)
  }
}

@ComponentV2
export struct XopcSectionLabel {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param heading: ResourceStr = '';
  build() {
    Text(this.heading).fontSize(13).lineHeight(18).fontWeight(FontWeight.Medium)
      .fontColor(this.colors.secondary).width('100%').margin({ top: 24, bottom: 8 })
  }
}

@ComponentV2
export struct XopcEmptyHint {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param message: ResourceStr = '';
  @Param detail: ResourceStr = '';
  @Param actionLabel: ResourceStr = '';
  @Param centered: boolean = false;
  @Event onAction: () => void = (): void => {};

  build() {
    Column({ space: 8 }) {
      Text(this.message).fontSize(15).lineHeight(22).fontColor(this.colors.secondary)
        .textAlign(this.centered ? TextAlign.Center : TextAlign.Start).width('100%')
      if (this.detail !== '') {
        Text(this.detail).fontSize(13).lineHeight(19).fontColor(this.colors.tertiary)
          .textAlign(this.centered ? TextAlign.Center : TextAlign.Start).width('100%')
      }
      if (this.actionLabel !== '') {
        Button(this.actionLabel, { type: ButtonType.Normal })
          .height(44).padding({ left: 18, right: 18 }).fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
          .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
          .clickEffect(xopcClickEffect()).margin({ top: 4 })
          .onClick((): void => { this.onAction(); }, CHAT_MESSAGE_TAP_SLOP_VP)
      }
    }
      .width('100%')
      .padding({ top: this.centered ? 28 : 12, bottom: this.centered ? 28 : 12 })
      .alignItems(this.centered ? HorizontalAlign.Center : HorizontalAlign.Start)
  }
}

@ComponentV2
export struct XopcErrorState {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param error: string = '';
  @Param context: XopcUserErrorContext = 'generic';
  @Param compact: boolean = false;
  @Param actionLabel: ResourceStr = $r('app.string.retry');
  @Event onAction: () => void = (): void => {};

  build() {
    Column({ space: this.compact ? 6 : 10 }) {
      SymbolGlyph($r('sys.symbol.exclamationmark_circle')).fontSize(this.compact ? 22 : 30)
        .fontColor([this.colors.secondary])
      Text(userErrorTitle(this.error, this.context)).fontSize(this.compact ? 15 : 18).fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground).textAlign(TextAlign.Center)
      Text(userErrorMessage(this.error, this.context)).fontSize(13).lineHeight(19).fontColor(this.colors.secondary)
        .textAlign(TextAlign.Center).constraintSize({ maxWidth: 320 })
      Button(this.actionLabel).height(44).fontSize(14).fontColor(this.colors.foreground)
        .backgroundColor(this.colors.input).clickEffect(xopcClickEffect()).margin({ top: 2 })
        .onClick((): void => { this.onAction(); }, CHAT_MESSAGE_TAP_SLOP_VP)
    }.width('100%').constraintSize({ minHeight: this.compact ? 120 : 220 })
      .justifyContent(FlexAlign.Center).padding(this.compact ? 12 : 24)
      .accessibilityGroup(true)
  }
}

@ComponentV2
struct XopcAnimatedListSkeleton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pulsed: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.pulsed = this.shouldAnimate;
  }

  build() {
    Column({ space: 18 }) {
      ForEach(['first', 'second', 'third'], (key: string) => {
        Row({ space: 12 }) {
          Column().width(28).height(28).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.input)
          Column({ space: 8 }) {
            Column().width('75%').height(16).borderRadius(4).backgroundColor(this.colors.input)
            Column().width('50%').height(12).borderRadius(4).backgroundColor(this.colors.input)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%')
      }, (key: string): string => key)
    }
      .width('100%')
      .padding({ top: 12, bottom: 12 })
      .onAppear((): void => {
        if (this.shouldAnimate) this.pulsed = true;
      })
      .opacity(this.shouldAnimate && this.pulsed ? 0.5 : 0.92)
      .animation({
        duration: this.shouldAnimate ? XOPC_MOTION_SKELETON_MS : 0,
        curve: Curve.EaseInOut,
        iterations: this.shouldAnimate ? -1 : 1,
        playMode: PlayMode.Alternate,
      })
      .accessibilityText($r('app.string.loading'))
  }
}

@Builder
export function XopcListSkeleton() {
  XopcAnimatedListSkeleton()
}

@ComponentV2
struct XopcAnimatedPanelSkeleton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pulsed: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.pulsed = this.shouldAnimate;
  }

  build() {
    Column({ space: 12 }) {
      Column({ space: 10 }) {
        Column() {}.width('36%').height(12).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.input)
        Column() {}.width('92%').height(12).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.input)
        Column() {}.width('72%').height(12).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.input)
      }
        .width('100%')
        .padding(14)
        .alignItems(HorizontalAlign.Start)
        .backgroundColor(this.colors.panel)
        .borderRadius(this.colors.corner(16))
      Column({ space: 10 }) {
        Column() {}.width('30%').height(12).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.input)
        Column() {}.width('100%').height(42).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.input)
        Column() {}.width('58%').height(10).borderRadius(this.colors.corner(5)).backgroundColor(this.colors.input)
      }
        .width('100%')
        .padding(14)
        .alignItems(HorizontalAlign.Start)
        .backgroundColor(this.colors.panel)
        .borderRadius(this.colors.corner(16))
    }
      .id('capability-panel-loading')
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .onAppear((): void => {
        if (this.shouldAnimate) this.pulsed = true;
      })
      .opacity(this.shouldAnimate && this.pulsed ? 0.5 : 0.92)
      .animation({
        duration: this.shouldAnimate ? XOPC_MOTION_SKELETON_MS : 0,
        curve: Curve.EaseInOut,
        iterations: this.shouldAnimate ? -1 : 1,
        playMode: PlayMode.Alternate,
      })
      .accessibilityText($r('app.string.loading'))
  }
}

@Builder
export function XopcPanelSkeleton() {
  XopcAnimatedPanelSkeleton()
}

@ComponentV2
struct XopcAnimatedPanelFooterSkeleton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pulsed: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.pulsed = this.shouldAnimate;
  }

  build() {
    Column() {
      Divider().color(this.colors.border).strokeWidth(0.5)
      Column() {
        Column() {}
          .width('100%')
          .height(48)
          .borderRadius(24)
          .backgroundColor(this.colors.input)
          .opacity(this.shouldAnimate && this.pulsed ? 0.5 : 0.92)
          .animation({
            duration: this.shouldAnimate ? XOPC_MOTION_SKELETON_MS : 0,
            curve: Curve.EaseInOut,
            iterations: this.shouldAnimate ? -1 : 1,
            playMode: PlayMode.Alternate,
          })
      }
        .width('100%')
        .padding({ left: 20, right: 20, top: 10, bottom: 12 })
        .backgroundColor(this.colors.surface)
    }
      .width('100%')
      .onAppear((): void => {
        if (this.shouldAnimate) this.pulsed = true;
      })
  }
}

@Builder
export function XopcPanelFooterSkeleton() {
  XopcAnimatedPanelFooterSkeleton()
}

@ComponentV2
export struct XopcPulsingDot {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local expanded: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.expanded = this.shouldAnimate;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.shouldAnimate) {
        Column() {}
          .width(8)
          .height(8)
          .borderRadius(4)
          .border({ width: 1.5, color: this.colors.accent })
          .scale({ x: this.expanded ? 1.85 : 1, y: this.expanded ? 1.85 : 1 })
          .opacity(this.expanded ? 0 : 0.55)
          .animation({
            duration: 1500,
            curve: Curve.EaseOut,
            iterations: -1,
            playMode: PlayMode.Normal,
          })
      }
      Column() {}.width(8).height(8).borderRadius(4).backgroundColor(this.colors.accent)
    }
      .width(14)
      .height(14)
      .accessibilityLevel('no')
      .onAppear((): void => {
        if (this.shouldAnimate) this.expanded = true;
      })
  }
}

@ComponentV2
export struct XopcAnimatedChatSkeleton {
  @Param topClearance: number = 0;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pulsed: boolean = false;

  @Computed get shouldAnimate(): boolean {
    return this.layout.foreground && !this.layout.reduceMotion;
  }

  @Monitor('layout.foreground', 'layout.reduceMotion')
  onMotionChanged(): void {
    this.pulsed = this.shouldAnimate;
  }

  build() {
    Column({ space: 18 }) {
      Row() {
        Column() {}.width('52%').height(38).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.input)
      }.width('100%').justifyContent(FlexAlign.End)
      Row({ space: 10 }) {
        Column() {}.width(28).height(28).borderRadius(14).backgroundColor(this.colors.input)
        Column({ space: 8 }) {
          Column() {}.width('82%').height(14).borderRadius(this.colors.corner(4)).backgroundColor(this.colors.input)
          Column() {}.width('68%').height(14).borderRadius(this.colors.corner(4)).backgroundColor(this.colors.input)
          Column() {}.width('46%').height(14).borderRadius(this.colors.corner(4)).backgroundColor(this.colors.input)
        }.layoutWeight(1).padding(12).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          .alignItems(HorizontalAlign.Start)
      }.width('88%').alignItems(VerticalAlign.Top)
      Row() {
        Column() {}.width('40%').height(36).borderRadius(this.colors.corner(18)).backgroundColor(this.colors.input)
      }.width('100%').justifyContent(FlexAlign.End)
      Row({ space: 10 }) {
        Column() {}.width(28).height(28).borderRadius(14).backgroundColor(this.colors.input)
        Column({ space: 8 }) {
          Column() {}.width('76%').height(14).borderRadius(this.colors.corner(4)).backgroundColor(this.colors.input)
          Column() {}.width('54%').height(14).borderRadius(this.colors.corner(4)).backgroundColor(this.colors.input)
        }.layoutWeight(1).padding(12).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
          .alignItems(HorizontalAlign.Start)
      }.width('88%').alignItems(VerticalAlign.Top)
    }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .onAppear((): void => {
        if (this.shouldAnimate) this.pulsed = true;
      })
      .opacity(this.shouldAnimate && this.pulsed ? 0.5 : 0.92)
      .animation({
        duration: this.shouldAnimate ? XOPC_MOTION_SKELETON_MS : 0,
        curve: Curve.EaseInOut,
        iterations: this.shouldAnimate ? -1 : 1,
        playMode: PlayMode.Alternate,
      })
      .padding({ top: 16 + this.topClearance, left: 16, right: 16, bottom: 16 })
      .accessibilityText($r('app.string.loading'))
  }
}
