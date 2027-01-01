import {
  AssistantIdeaFloor,
  assistantIdeaFloors,
  assistantIdeaHeroColdStart,
  AssistantIdeaItem,
  AssistantIdeaPromptSegment,
  assistantIdeaPromptSegments,
  assistantIdeaQuickItems,
  AssistantIdeaSlot,
  AssistantIdeaSlotSession,
  AssistantIdeaTone,
  isAssistantIdeaChinese,
} from '../common/assistantIdeas';
import {
  XOPC_BUTTON_HEIGHT_SM,
  XOPC_CARD_PADDING_COMPACT,
  XOPC_RADIUS_MD,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcContextMenuOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcSheetHeader } from './ui/XopcOverlays';

function assistantIdeaSymbol(iconKind: string): Resource {
  switch (iconKind) {
    case 'search': return $r('sys.symbol.magnifyingglass');
    case 'checklist': return $r('sys.symbol.list_bullet');
    case 'doc': return $r('sys.symbol.doc_text');
    case 'bell': return $r('sys.symbol.bell');
    case 'eye': return $r('sys.symbol.eye');
    case 'shield': return $r('sys.symbol.checkmark_shield_fill');
    case 'clock': return $r('sys.symbol.clock');
    case 'calendar': return $r('sys.symbol.calendar');
    case 'mic': return $r('sys.symbol.mic');
    case 'user': return $r('sys.symbol.person');
    case 'plug': return $r('sys.symbol.link');
    case 'sliders': return $r('sys.symbol.slider_horizontal_2');
    default: return $r('sys.symbol.lightbulb');
  }
}

@ComponentV2
export struct XopcAssistantIdeasCollar {
  @Param language: string = 'zh';
  @Param isColdStart: boolean = false;
  @Param compactOnly: boolean = false;
  @Param activeSlotSession?: AssistantIdeaSlotSession = undefined;
  @Event onOpenSheet: () => void = (): void => {};
  @Event onSelectQuickItem: (item: AssistantIdeaItem) => void = (_item: AssistantIdeaItem): void => {};
  @Event onSelectSlotOption: (option: string) => void = (_option: string): void => {};
  @Event onExitSlotSession: () => void = (): void => {};
  @Event onToggleCompact: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private isZh(): boolean {
    return isAssistantIdeaChinese(this.language);
  }

  private activeSlot(): AssistantIdeaSlot | undefined {
    const session = this.activeSlotSession;
    if (!session || session.item.slots.length === 0) return undefined;
    const idx = Math.max(0, Math.min(session.slotIndex, session.item.slots.length - 1));
    return session.item.slots[idx];
  }

  private slotBackLabel(session: AssistantIdeaSlotSession, slot: AssistantIdeaSlot): string {
    const total = session.item.slots.length;
    const idx = Math.max(0, Math.min(session.slotIndex, total - 1));
    const suffix = total > 1 ? ` (${idx + 1}/${total})` : '';
    return this.isZh() ? `填入${slot.label}${suffix}` : `Fill ${slot.label}${suffix}`;
  }

  @Builder
  compactToggleMenu() {
    Menu() {
      MenuItem({
        content: this.compactOnly
          ? (this.isZh() ? '显示快捷场景胶囊' : 'Show quick scenario pills')
          : (this.isZh() ? '仅保留「灵感」胶囊' : 'Keep only Ideas pill'),
      })
        .onClick((): void => { this.onToggleCompact(); })
    }
  }

  build() {
    Row({ space: 6 }) {
      if (this.activeSlotSession && this.activeSlot()) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.chevron_left'))
              .fontSize(11)
              .fontColor([this.colors.chat.action])
              .accessibilityLevel('no')
            Text(this.slotBackLabel(this.activeSlotSession, this.activeSlot() as AssistantIdeaSlot))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.chat.action)
              .maxLines(1)
          }.alignItems(VerticalAlign.Center)
        }
          .id('ada-ideas-slot-back')
          .constraintSize({ minHeight: 32 })
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .borderRadius(16)
          .clip(true)
          .backgroundColor(this.colors.accentSoft)
          .clickEffect(xopcClickEffect())
          .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
          .onClick((): void => { this.onExitSlotSession(); })

        ForEach((this.activeSlot() as AssistantIdeaSlot).options, (option: string, idx: number) => {
          Button({ type: ButtonType.Normal }) {
            Text(option)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
          }
            .id(`ada-ideas-slot-option-${idx}`)
            .constraintSize({ minHeight: 32 })
            .padding({ left: 11, right: 11, top: 6, bottom: 6 })
            .borderRadius(16)
            .clip(true)
            .backgroundColor(this.colors.panel)
            .clickEffect(xopcClickEffect())
            .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
            .onClick((): void => { this.onSelectSlotOption(option); })
        }, (option: string, idx: number): string => `${idx}-${option}`)
      } else {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 5 }) {
            SymbolGlyph($r('sys.symbol.lightbulb'))
              .fontSize(13)
              .fontColor([this.colors.chat.action])
              .accessibilityLevel('no')
            Text(this.isZh() ? '灵感' : 'Ideas')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
            if (this.isColdStart) {
              Column().width(5).height(5).borderRadius(3).backgroundColor(this.colors.accent)
            }
            SymbolGlyph($r('sys.symbol.chevron_down'))
              .fontSize(11)
              .fontColor([this.colors.secondary])
              .accessibilityLevel('no')
          }.alignItems(VerticalAlign.Center)
        }
          .id('ada-ideas-open-sheet')
          .constraintSize({ minHeight: 32 })
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .borderRadius(16)
          .clip(true)
          .backgroundColor(this.colors.panel)
          .clickEffect(xopcClickEffect())
          .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
          .bindContextMenu(this.compactToggleMenu, ResponseType.LongPress, xopcContextMenuOptions())
          .onClick((): void => { this.onOpenSheet(); })

        if (!this.compactOnly) {
          ForEach(assistantIdeaQuickItems(this.isZh(), this.isColdStart), (item: AssistantIdeaItem) => {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                SymbolGlyph(assistantIdeaSymbol(item.iconKind))
                  .fontSize(12)
                  .fontColor([this.colors.secondary])
                  .accessibilityLevel('no')
                Text(item.shortLabel)
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .maxLines(1)
              }.alignItems(VerticalAlign.Center)
            }
              .id(`ada-ideas-quick-${item.id}`)
              .constraintSize({ minHeight: 32 })
              .padding({ left: 11, right: 11, top: 6, bottom: 6 })
              .borderRadius(16)
              .clip(true)
              .backgroundColor(this.colors.panel)
              .clickEffect(xopcClickEffect())
              .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
              .onClick((): void => { this.onSelectQuickItem(item); })
          }, (item: AssistantIdeaItem): string => item.id)
        }
      }
    }
      .id('ada-ideas-collar')
      .alignItems(VerticalAlign.Center)
  }
}

@ComponentV2
export struct XopcAssistantEmptyHeroIdeaCard {
  @Param language: string = 'zh';
  @Event onSelect: (item: AssistantIdeaItem) => void = (_item: AssistantIdeaItem): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private heroItem(): AssistantIdeaItem {
    return assistantIdeaHeroColdStart(isAssistantIdeaChinese(this.language));
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Column() {
          SymbolGlyph(assistantIdeaSymbol(this.heroItem().iconKind))
            .fontSize(16)
            .fontColor([this.colors.chat.action])
            .accessibilityLevel('no')
        }
          .width(36)
          .height(36)
          .borderRadius(this.colors.corner(10))
          .backgroundColor(this.colors.accentSoft)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)

        Column({ space: 2 }) {
          Text(this.heroItem().title)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          Text(this.heroItem().subtitle)
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.tertiary])
          .accessibilityLevel('no')
      }.width('100%').alignItems(VerticalAlign.Center)
    }
      .id('ada-empty-hero-idea')
      .width('100%')
      .constraintSize({ maxWidth: 420 })
      .padding(XOPC_CARD_PADDING_COMPACT)
      .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
      .clipShape(this.colors.cornerClip(XOPC_RADIUS_MD))
      .backgroundColor(this.colors.panel)
      .clickEffect(xopcClickEffect())
      .onClick((): void => { this.onSelect(this.heroItem()); })
  }
}

@ComponentV2
export struct XopcAssistantIdeasSheet {
  @Param language: string = 'zh';
  @Param isColdStart: boolean = false;
  @Event onClose: () => void = (): void => {};
  @Event onPrefill: (item: AssistantIdeaItem) => void = (_item: AssistantIdeaItem): void => {};
  @Event onDirectSend: (item: AssistantIdeaItem) => void = (_item: AssistantIdeaItem): void => {};
  @Event onNavigate: (href: string) => void = (_href: string): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local activeFloorId: string = '';
  private tabScroller: ListScroller = new ListScroller();
  private floorScroller: ListScroller = new ListScroller();
  private jumpLockUntilMs: number = 0;

  private isZh(): boolean {
    return isAssistantIdeaChinese(this.language);
  }

  private floors(): AssistantIdeaFloor[] {
    return assistantIdeaFloors(this.isZh(), this.isColdStart);
  }

  private resolvedActiveFloorId(): string {
    const list = this.floors();
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === this.activeFloorId) return this.activeFloorId;
    }
    return list.length > 0 ? list[0].id : '';
  }

  aboutToAppear(): void {
    const list = this.floors();
    if (list.length > 0) {
      this.activeFloorId = list[0].id;
    }
  }

  private jumpToFloor(floorId: string, index: number): void {
    this.jumpLockUntilMs = Date.now() + 450;
    this.activeFloorId = floorId;
    this.tabScroller.scrollToIndex(index, true, ScrollAlign.CENTER);
    this.floorScroller.scrollToIndex(index, true, ScrollAlign.START);
  }

  private onFloorScrollIndex(start: number, end: number): void {
    const list = this.floors();
    if (list.length === 0) return;
    if (Date.now() < this.jumpLockUntilMs) return;
    // Footer item sits at index === list.length
    const isAtBottom = end >= list.length;
    const clampedIndex = isAtBottom ? list.length - 1 : Math.max(0, Math.min(start, list.length - 1));
    const nextFloorId = list[clampedIndex].id;
    if (nextFloorId !== this.activeFloorId) {
      this.activeFloorId = nextFloorId;
      this.tabScroller.scrollToIndex(clampedIndex, true, ScrollAlign.CENTER);
    }
  }

  private badgeBackground(tone: AssistantIdeaTone): Resource {
    if (tone === 'accent') return this.colors.accentSoft;
    if (tone === 'warning') return this.colors.warningFill;
    if (tone === 'success') return this.colors.successSoft;
    return this.colors.input;
  }

  private badgeForeground(tone: AssistantIdeaTone): Resource {
    if (tone === 'accent') return this.colors.chat.action;
    if (tone === 'warning') return this.colors.warningForeground;
    if (tone === 'success') return this.colors.success;
    return this.colors.secondary;
  }

  private totalScenarioCount(): number {
    const list = this.floors();
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      count += list[i].items.length;
    }
    return count;
  }

  @Builder
  scenarioCard(item: AssistantIdeaItem) {
    Column({ space: 9 }) {
      Row({ space: 10 }) {
        Column() {
          SymbolGlyph(assistantIdeaSymbol(item.iconKind))
            .fontSize(16)
            .fontColor([this.badgeForeground(item.tone)])
            .accessibilityLevel('no')
        }
          .width(34)
          .height(34)
          .borderRadius(this.colors.corner(10))
          .backgroundColor(this.badgeBackground(item.tone))
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)

        Column({ space: 2 }) {
          Text(item.title)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .width('100%')
          Text(item.subtitle)
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        if (item.directSend) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.arrow_up'))
              .fontSize(13)
              .fontColor([this.colors.chat.action])
              .accessibilityLevel('no')
          }
            .id(`ada-ideas-direct-${item.id}`)
            .width(32)
            .height(32)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .clickEffect(xopcClickEffect())
            .accessibilityText(this.isZh() ? '直接发送' : 'Send now')
            .onClick((): void => {
              this.onClose();
              this.onDirectSend(item);
            })
        } else if (item.navigateHref) {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(14)
            .fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
        }
      }.width('100%').alignItems(VerticalAlign.Center)

      if (!item.navigateHref) {
        Text() {
          ForEach(
            assistantIdeaPromptSegments(item.prompt, this.isZh() ? '待填入' : 'fill in'),
            (seg: AssistantIdeaPromptSegment, idx: number) => {
              Span(seg.text)
                .fontSize(12)
                .fontWeight(seg.isSlot ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(seg.isSlot ? this.colors.chat.action : this.colors.secondary)
            },
            (seg: AssistantIdeaPromptSegment, idx: number): string => `${idx}-${seg.text}`,
          )
        }
          .lineHeight(18)
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .borderRadius(this.colors.corner(10))
          .backgroundColor(this.colors.panel)
      }
    }
      .id(`ada-ideas-card-${item.id}`)
      .width('100%')
      .padding(XOPC_CARD_PADDING_COMPACT)
      .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
      .backgroundColor(this.colors.grouped)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        this.onClose();
        if (item.navigateHref) {
          this.onNavigate(item.navigateHref);
        } else {
          this.onPrefill(item);
        }
      })
  }

  build() {
    Column({ space: 0 }) {
      XopcSheetHeader({
        heading: this.isZh() ? '灵感与场景' : 'Ideas & Scenarios',
        subtitle: this.isZh() ? '下滑浏览全部分类，点选快速填入' : 'Scroll all categories, tap to fill composer',
        closeId: 'ada-ideas-sheet-close',
        onClose: (): void => { this.onClose(); },
      })

      // Sticky Horizontal Elevator Tab Bar
      List({ space: 6, scroller: this.tabScroller }) {
        ForEach(this.floors(), (floor: AssistantIdeaFloor, idx: number) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Text(floor.label)
                .fontSize(12)
                .fontWeight(this.resolvedActiveFloorId() === floor.id ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.resolvedActiveFloorId() === floor.id ? this.colors.chat.action : this.colors.secondary)
                .maxLines(1)
            }
              .id(`ada-ideas-tab-${floor.id}`)
              .constraintSize({ minHeight: 32 })
              .padding({ left: 13, right: 13, top: 6, bottom: 6 })
              .borderRadius(16)
              .clip(true)
              .backgroundColor(this.resolvedActiveFloorId() === floor.id ? this.colors.accentSoft : this.colors.grouped)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.jumpToFloor(floor.id, idx); })
          }
        }, (floor: AssistantIdeaFloor): string => floor.id)
      }
        .id('ada-ideas-elevator-bar')
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
        .height(44)
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 4, bottom: 8 })

      // All-floors Continuous Elevator List
      List({ space: 18, scroller: this.floorScroller }) {
        ForEach(this.floors(), (floor: AssistantIdeaFloor) => {
          ListItem() {
            Column({ space: 9 }) {
              Row({ space: 6 }) {
                Column()
                  .width(6)
                  .height(6)
                  .borderRadius(3)
                  .backgroundColor(this.resolvedActiveFloorId() === floor.id ? this.colors.accent : this.colors.tertiary)
                  .opacity(this.resolvedActiveFloorId() === floor.id ? 1 : 0.35)
                Text(floor.label)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                Blank()
                Text(floor.subtitle)
                  .fontSize(11)
                  .fontColor(this.colors.tertiary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%').padding({ left: 2, right: 2 }).alignItems(VerticalAlign.Center)

              Column({ space: 9 }) {
                ForEach(floor.items, (item: AssistantIdeaItem) => {
                  this.scenarioCard(item)
                }, (item: AssistantIdeaItem): string => `${floor.id}-${item.id}`)
              }.width('100%')
            }
              .id(`ada-ideas-floor-${floor.id}`)
              .width('100%')
          }
        }, (floor: AssistantIdeaFloor): string => floor.id)

        ListItem() {
          Column({ space: 10 }) {
            Text(this.isZh()
              ? `已浏览全部 ${this.totalScenarioCount()} 个场景 · 也可以直接告诉 Ada 你想做什么`
              : `Browsed all ${this.totalScenarioCount()} scenarios · or just tell Ada what you need`)
              .fontSize(12)
              .fontColor(this.colors.tertiary)
              .textAlign(TextAlign.Center)
            Button({ type: ButtonType.Normal }) {
              Text(this.isZh() ? '回到顶部' : 'Back to top')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
            }
              .id('ada-ideas-back-to-top')
              .constraintSize({ minHeight: XOPC_BUTTON_HEIGHT_SM })
              .padding({ left: 14, right: 14 })
              .borderRadius(18)
              .clip(true)
              .backgroundColor(this.colors.grouped)
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                const list = this.floors();
                if (list.length > 0) this.jumpToFloor(list[0].id, 0);
              })
          }
            .width('100%')
            .padding({ top: 10, bottom: 96 })
            .alignItems(HorizontalAlign.Center)
        }
      }
        .id('ada-ideas-sheet-scroll')
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 8, bottom: 16 })
        .onScrollIndex((start: number, end: number): void => {
          this.onFloorScrollIndex(start, end);
        })
    }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.panel)
  }
}
