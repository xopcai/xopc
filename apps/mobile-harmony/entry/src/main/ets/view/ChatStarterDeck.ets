import {
  formatCitationObservedAt,
  splitSummaryWithCitations,
} from '../common/chatStartersProtocol';
import {
  XOPC_BUTTON_HEIGHT_MD,
  XOPC_CARD_PADDING,
  XOPC_ICON_CHEVRON,
  XOPC_ICON_HEADER,
  XOPC_ICON_ROW,
  XOPC_PAGE_PADDING_X,
  XOPC_RADIUS_LG,
  XOPC_RADIUS_MD,
  XOPC_RADIUS_PILL,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
  xopcCloseIcon,
  xopcMoreIcon,
} from '../common/designTokens';
import { xopcSheetOptions } from '../common/dialogActions';
import { mobileRoute } from '../common/mobileRoute';
import {
  XOPC_MOTION_EXIT_MS,
  XOPC_MOTION_MICRO_MS,
  XOPC_MOTION_STANDARD_MS,
  xopcClickEffect,
  xopcFadeTransition,
  xopcMotionDuration,
  xopcStandardCurve,
} from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  XopcStarterCard,
  XopcStarterCitation,
  XopcStarterDeckState,
  XopcStarterFeedbackAction,
  XopcStarterIconKind,
  XopcStarterSummarySegment,
  XopcStarterSummarySplit,
} from '../model/chatStarters';
import { XopcMobileRoute } from '../model/home';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcSheetHeader } from './MobileComponents';

function starterIconSymbol(kind: XopcStarterIconKind): Resource {
  if (kind === 'integration') return $r('sys.symbol.link');
  if (kind === 'code_change') return $r('sys.symbol.code');
  if (kind === 'mail') return $r('sys.symbol.message');
  if (kind === 'calendar') return $r('sys.symbol.calendar');
  if (kind === 'risk') return $r('sys.symbol.exclamationmark_triangle');
  if (kind === 'research') return $r('sys.symbol.magnifyingglass');
  if (kind === 'digest') return $r('sys.symbol.doc_text');
  if (kind === 'project') return $r('sys.symbol.folder');
  return $r('sys.symbol.gearshape');
}

function starterIconFill(kind: XopcStarterIconKind, colors: XopcThemeColors): Resource {
  if (kind === 'risk') return colors.warningFill;
  if (kind === 'integration' || kind === 'code_change' || kind === 'mail'
    || kind === 'calendar' || kind === 'project') {
    return colors.accentSoft;
  }
  return colors.grouped;
}

function starterIconTint(kind: XopcStarterIconKind, colors: XopcThemeColors): Resource {
  if (kind === 'risk') return colors.warningForeground;
  if (kind === 'integration' || kind === 'code_change' || kind === 'mail'
    || kind === 'calendar' || kind === 'project') {
    return colors.accent;
  }
  if (kind === 'setup') return colors.secondary;
  return colors.foreground;
}

@ComponentV2
export struct XopcStarterCollapsedStack {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param cards: XopcStarterCard[] = [];
  @Event onExpand: () => void = (): void => {};

  build() {
    if (this.cards.length > 0) {
      Stack({ alignContent: Alignment.Top }) {
        if (this.cards.length >= 3) {
          Column()
            .width('100%')
            .height(74)
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(XOPC_RADIUS_LG))
            .scale({ x: 0.92, y: 0.92 })
            .opacity(0.35)
            .offset({ x: 0, y: 11 })
            .hitTestBehavior(HitTestMode.None)
            .accessibilityLevel('no')
        }
        if (this.cards.length >= 2) {
          Column()
            .width('100%')
            .height(74)
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(XOPC_RADIUS_LG))
            .scale({ x: 0.96, y: 0.96 })
            .opacity(0.65)
            .offset({ x: 0, y: 6 })
            .hitTestBehavior(HitTestMode.None)
            .accessibilityLevel('no')
        }
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              SymbolGlyph(starterIconSymbol(this.cards[0].iconKind))
                .fontSize(XOPC_ICON_ROW)
                .fontColor([starterIconTint(this.cards[0].iconKind, this.colors)])
            }
              .width(32)
              .height(32)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
              .backgroundColor(starterIconFill(this.cards[0].iconKind, this.colors))
              .flexShrink(0)
              .accessibilityLevel('no')

            Column({ space: 3 }) {
              Text(this.cards[0].title)
                .fontSize(15)
                .lineHeight(20)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
              Text(this.cards[0].teaser)
                .fontSize(13)
                .lineHeight(18)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)

            Row({ space: 6 }) {
              if (this.cards.length > 1) {
                Text(this.cards.length.toString())
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                  .borderRadius(XOPC_RADIUS_PILL)
                  .backgroundColor(this.colors.grouped)
                  .fontFeature('"tnum" 1')
              }
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(XOPC_ICON_CHEVRON)
                .fontColor([this.colors.tertiary])
                .accessibilityLevel('no')
            }
              .alignItems(VerticalAlign.Center)
              .flexShrink(0)
          }
            .width('100%')
            .alignItems(VerticalAlign.Center)
        }
          .id('chat-starter-collapsed-card')
          .width('100%')
          .constraintSize({ minHeight: 74 })
          .padding({ left: 16, right: 14, top: 14, bottom: 14 })
          .backgroundColor(this.colors.panel)
          .borderRadius(this.colors.corner(XOPC_RADIUS_LG))
          .clipShape(this.colors.cornerClip(XOPC_RADIUS_LG))
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.chat_starter_expand_hint', this.cards.length))
          .onClick((): void => { this.onExpand(); })
      }
        .id('chat-starter-collapsed-stack')
        .width('100%')
        .constraintSize({ maxWidth: 380 })
        .padding({ bottom: this.cards.length >= 3 ? 14 : this.cards.length === 2 ? 8 : 0 })
        .transition(xopcFadeTransition(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion))
    }
  }
}

@ComponentV2
export struct XopcChatStarterDeck {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param deckState: XopcStarterDeckState = 'expanded';
  @Param cards: XopcStarterCard[] = [];
  @Param focusedCard?: XopcStarterCard = undefined;
  @Param projectName: string = '';
  @Param language: string = 'en';
  @Param refreshing: boolean = false;
  @Param busyCardId: string = '';
  @Param topInset: number = 0;
  @Param bottomClearance: number = 0;
  @Event onClose: () => void = (): void => {};
  @Event onBackToExpanded: () => void = (): void => {};
  @Event onFocusCard: (card: XopcStarterCard) => void = (_card: XopcStarterCard): void => {};
  @Event onRefresh: () => void = (): void => {};
  @Event onFeedback: (card: XopcStarterCard, action: XopcStarterFeedbackAction) => void =
    (_card: XopcStarterCard, _action: XopcStarterFeedbackAction): void => {};
  @Event onBackgroundAction: (card: XopcStarterCard) => void = (_card: XopcStarterCard): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  @Local evidenceOpen: boolean = false;
  @Local activeCitation?: XopcStarterCitation = undefined;
  @Local deckViewportHeight: number = 0;
  @Local renderedFocusedCard?: XopcStarterCard = undefined;

  aboutToAppear(): void {
    this.renderedFocusedCard = this.focusedCard;
  }

  @Monitor('focusedCard')
  onFocusedCardChange(): void {
    if (this.focusedCard) {
      this.renderedFocusedCard = this.focusedCard;
    }
  }

  private activeFocusedCard(): XopcStarterCard | undefined {
    return this.focusedCard ?? this.renderedFocusedCard;
  }

  private stageTransition(): TransitionEffect {
    if (this.layout.reduceMotion) return TransitionEffect.IDENTITY;
    return TransitionEffect.asymmetric(
      TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: 0.98, y: 0.98 }))
        .animation({ duration: XOPC_MOTION_STANDARD_MS, curve: xopcStandardCurve() }),
      TransitionEffect.OPACITY
        .animation({ duration: XOPC_MOTION_EXIT_MS, curve: xopcStandardCurve() }),
    );
  }

  @Builder
  private focusedCardContent(card: XopcStarterCard | undefined) {
    if (card) {
      this.starterCardView(card, false)
    }
  }

  private openCitation(citation: XopcStarterCitation): void {
    this.activeCitation = citation;
    this.evidenceOpen = true;
  }

  private citationRoute(): XopcMobileRoute | undefined {
    const href = this.activeCitation?.href;
    return href ? mobileRoute(href) : undefined;
  }

  @Builder
  private cardMenu(card: XopcStarterCard) {
    Menu() {
      if (card.backgroundAction) {
        MenuItem({ content: card.backgroundAction.label })
          .onClick((): void => { this.onBackgroundAction(card); })
      }
      MenuItem({ content: $r('app.string.chat_starter_menu_done') })
        .onClick((): void => { this.onFeedback(card, 'already_done'); })
      MenuItem({ content: $r('app.string.chat_starter_menu_snooze') })
        .onClick((): void => { this.onFeedback(card, 'snoozed'); })
      MenuItem({ content: $r('app.string.chat_starter_menu_less') })
        .onClick((): void => { this.onFeedback(card, 'less_like_this'); })
    }
      .width(204)
      .borderRadius(this.colors.corner(20))
  }

  @Builder
  private cardSummaryContent(card: XopcStarterCard) {
    this.cardSummaryBody(splitSummaryWithCitations(card.summary, card.citations))
  }

  @Builder
  private cardSummaryBody(split: XopcStarterSummarySplit) {
    Column({ space: 8 }) {
      Text() {
        ForEach(split.segments, (segment: XopcStarterSummarySegment) => {
          if (segment.citation) {
            Span(segment.text)
              .fontColor(this.colors.accent)
              .decoration({ type: TextDecorationType.Underline, color: this.colors.accent })
              .onClick((): void => {
                if (segment.citation) this.openCitation(segment.citation);
              })
          } else {
            Span(segment.text)
              .fontColor(this.colors.secondary)
          }
        }, (segment: XopcStarterSummarySegment): string => segment.key)
      }
        .fontSize(14)
        .lineHeight(21)
        .width('100%')

      if (split.unmatchedCitations.length > 0) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(split.unmatchedCitations, (citation: XopcStarterCitation, index: number) => {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  SymbolGlyph($r('sys.symbol.doc_text'))
                    .fontSize(12)
                    .fontColor([this.colors.accent])
                    .accessibilityLevel('no')
                  Text(citation.sourceLabel)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .constraintSize({ maxWidth: 160 })
                }
              }
                .height(28)
                .padding({ left: 10, right: 10 })
                .backgroundColor(this.colors.accentSoft)
                .borderRadius(XOPC_RADIUS_PILL)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.openCitation(citation); })
            }, (citation: XopcStarterCitation, index: number): string => index.toString() + ':' + citation.anchorText)
          }
        }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%')
          .align(Alignment.Start)
      }
    }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private starterCardView(card: XopcStarterCard, showCta: boolean) {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph(starterIconSymbol(card.iconKind))
            .fontSize(XOPC_ICON_ROW)
            .fontColor([starterIconTint(card.iconKind, this.colors)])
        }
          .width(32)
          .height(32)
          .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          .backgroundColor(starterIconFill(card.iconKind, this.colors))
          .flexShrink(0)
          .accessibilityLevel('no')

        Text(card.title)
          .fontSize(16)
          .lineHeight(22)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon())
            .fontSize(XOPC_ICON_HEADER)
            .fontColor([this.colors.secondary])
        }
          .id('chat-starter-menu-' + card.id)
          .width(XOPC_BUTTON_HEIGHT_MD)
          .height(XOPC_BUTTON_HEIGHT_MD)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .enabled(this.busyCardId !== card.id)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.chat_starter_more_actions'))
          .bindMenu(this.cardMenu(card), { placement: Placement.BottomRight })
      }
        .width('100%')
        .alignItems(VerticalAlign.Center)

      this.cardSummaryContent(card)

      if (showCta) {
        Button({ type: ButtonType.Normal }) {
          Text(card.ctaLabel)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
          .id('chat-starter-cta-' + card.id)
          .width('100%')
          .height(XOPC_BUTTON_HEIGHT_MD)
          .padding({ left: 16, right: 16 })
          .backgroundColor(this.colors.accent)
          .borderRadius(XOPC_RADIUS_PILL)
          .enabled(this.busyCardId !== card.id)
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            const route = card.navigateHref ? mobileRoute(card.navigateHref) : undefined;
            if (route) {
              this.onClose();
              this.onNavigate(route);
            } else {
              this.onFocusCard(card);
            }
          })
      }
    }
      .id('chat-starter-card-' + card.id)
      .width('100%')
      .padding(XOPC_CARD_PADDING)
      .backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(XOPC_RADIUS_LG))
      .clipShape(this.colors.cornerClip(XOPC_RADIUS_LG))
      .alignItems(HorizontalAlign.Start)
      .bindContextMenu(this.busyCardId !== card.id ? this.cardMenu(card) : undefined, ResponseType.LongPress, {
        hapticFeedbackMode: HapticFeedbackMode.ENABLED,
      })
  }

  @Builder
  private evidenceSheetBuilder() {
    Column() {
      XopcSheetHeader({
        heading: $r('app.string.chat_starter_evidence_title'),
        subtitle: this.activeCitation?.sourceLabel ?? '',
        closeId: 'chat-starter-evidence-close',
        onClose: (): void => { this.evidenceOpen = false; },
      })
      if (this.activeCitation) {
        Scroll() {
          Column({ space: 12 }) {
            Row({ space: 8 }) {
              Text(this.activeCitation.anchorText)
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
                .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                .backgroundColor(this.colors.accentSoft)
                .borderRadius(XOPC_RADIUS_PILL)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '72%' })

              if (this.activeCitation.observedAt !== undefined) {
                Text(formatCitationObservedAt(this.activeCitation.observedAt, this.language))
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
                  .maxLines(1)
              }
            }
              .width('100%')
              .alignItems(VerticalAlign.Center)

            Column() {
              Text(this.activeCitation.excerpt)
                .fontSize(14)
                .lineHeight(22)
                .fontColor(this.colors.foreground)
                .width('100%')
            }
              .width('100%')
              .padding(14)
              .backgroundColor(this.colors.grouped)
              .borderRadius(this.colors.corner(XOPC_RADIUS_MD))

            if (this.citationRoute()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  Text($r('app.string.chat_starter_evidence_open'))
                    .fontSize(15)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                  SymbolGlyph($r('sys.symbol.chevron_right'))
                    .fontSize(XOPC_ICON_CHEVRON)
                    .fontColor([this.colors.accent])
                }
              }
                .id('chat-starter-evidence-open')
                .width('100%')
                .height(XOPC_BUTTON_HEIGHT_MD)
                .backgroundColor(this.colors.accentSoft)
                .borderRadius(XOPC_RADIUS_PILL)
                .clickEffect(xopcClickEffect())
                .onClick((): void => {
                  const route = this.citationRoute();
                  this.evidenceOpen = false;
                  if (route) this.onNavigate(route);
                })
            }
          }
            .width('100%')
            .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 4, bottom: 24 })
            .alignItems(HorizontalAlign.Start)
        }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
      }
    }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.panel)
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        Row({ space: 12 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(xopcCloseIcon())
              .fontSize(XOPC_ICON_HEADER)
              .fontColor([this.colors.foreground])
          }
            .id(this.deckState === 'focused' ? 'chat-starter-focused-close' : 'chat-starter-expanded-close')
            .width(XOPC_BUTTON_HEIGHT_MD)
            .height(XOPC_BUTTON_HEIGHT_MD)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.close'))
            .onClick((): void => {
              if (this.deckState === 'focused') {
                this.onBackToExpanded();
              } else {
                this.onClose();
              }
            })

          Text(this.projectName
            ? $r('app.string.chat_starter_deck_project_title', this.projectName)
            : $r('app.string.chat_starter_deck_title'))
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .opacity(this.deckState === 'expanded' ? 1 : 0)
            .animation({
              duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion),
              curve: xopcStandardCurve(),
            })
            .accessibilityLevel(this.deckState === 'expanded' ? 'auto' : 'no')
        }
          .width('100%')
          .padding({
            left: XOPC_PAGE_PADDING_X,
            right: XOPC_PAGE_PADDING_X,
            top: this.topInset + 8,
            bottom: 10,
          })
          .alignItems(VerticalAlign.Center)

        Stack({ alignContent: Alignment.TopStart }) {
          if (this.deckState === 'focused' && this.activeFocusedCard()) {
            Scroll() {
              Column() {
                Column() {
                  this.focusedCardContent(this.activeFocusedCard())
                }
                  .width('100%')
                  .constraintSize({ maxWidth: 520 })
                  .onClick((): void => {})
              }
                .width('100%')
                .constraintSize({ minHeight: this.deckViewportHeight })
                .justifyContent(FlexAlign.Center)
                .alignItems(HorizontalAlign.Center)
                .padding({
                  left: XOPC_PAGE_PADDING_X,
                  right: XOPC_PAGE_PADDING_X,
                  top: 12,
                  bottom: Math.max(20, this.bottomClearance + 8),
                })
                .onClick((): void => { this.onBackToExpanded(); })
            }
              .id('chat-starter-focused-layer')
              .width('100%')
              .height('100%')
              .scrollBar(BarState.Off)
              .align(Alignment.Top)
              .transition(this.stageTransition())
          } else if (this.deckState === 'expanded') {
            Scroll() {
              Column() {
                Column({ space: 12 }) {
                  ForEach(this.cards, (card: XopcStarterCard) => {
                    this.starterCardView(card, true)
                  }, (card: XopcStarterCard): string => card.id)

                  Column({ space: 10 }) {
                    Text($r('app.string.chat_starter_hard_stop', this.cards.length))
                      .fontSize(13)
                      .lineHeight(18)
                      .fontColor(this.colors.tertiary)
                      .textAlign(TextAlign.Center)
                      .width('100%')

                    Button({ type: ButtonType.Normal }) {
                      Row({ space: 6 }) {
                        if (this.refreshing) {
                          LoadingProgress().width(16).height(16).color(this.colors.secondary)
                        } else {
                          SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                            .fontSize(15)
                            .fontColor([this.colors.secondary])
                        }
                        Text(this.refreshing
                          ? $r('app.string.chat_starter_refreshing')
                          : $r('app.string.chat_starter_refresh'))
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.secondary)
                      }
                    }
                      .id('chat-starter-refresh')
                      .height(XOPC_BUTTON_HEIGHT_MD)
                      .padding({ left: 18, right: 18 })
                      .backgroundColor(this.colors.panel)
                      .borderRadius(XOPC_RADIUS_PILL)
                      .enabled(!this.refreshing)
                      .clickEffect(xopcClickEffect())
                      .onClick((): void => { this.onRefresh(); })
                  }
                    .id('chat-starter-hard-stop-footer')
                    .width('100%')
                    .padding({ top: 10, bottom: 4 })
                    .alignItems(HorizontalAlign.Center)
                }
                  .width('100%')
                  .constraintSize({ maxWidth: 520 })
              }
                .width('100%')
                .constraintSize({ minHeight: this.deckViewportHeight })
                .justifyContent(FlexAlign.Center)
                .alignItems(HorizontalAlign.Center)
                .padding({
                  left: XOPC_PAGE_PADDING_X,
                  right: XOPC_PAGE_PADDING_X,
                  top: 12,
                  bottom: Math.max(20, this.bottomClearance + 8),
                })
            }
              .id('chat-starter-expanded-deck')
              .width('100%')
              .height('100%')
              .scrollBar(BarState.Off)
              .align(Alignment.Top)
              .transition(this.stageTransition())
          }
        }
          .width('100%')
          .layoutWeight(1)
          .onSizeChange((_before: SizeOptions, after: SizeOptions): void => {
            this.deckViewportHeight = Number(after.height ?? 0);
          })
      }
        .width('100%')
        .height('100%')

      Column()
        .id('chat-starter-evidence-sheet-host')
        .width('100%')
        .height(0)
        .bindSheet($$this.evidenceOpen, this.evidenceSheetBuilder, xopcSheetOptions('compact', {
          onDisappear: (): void => { this.activeCitation = undefined; },
        }))
    }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.chat.canvas)
  }
}
