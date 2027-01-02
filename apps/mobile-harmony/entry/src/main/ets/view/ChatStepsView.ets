import { XOPC_MOTION_MICRO_MS, xopcClickEffect, xopcComposerSpring, xopcRevealTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow, XopcLiveStepRow } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import {
  chatExecutionDrawerRows,
  chatLiveDisplayLines,
  chatStageStatus,
} from '../common/chatLiveActivity';
import { XopcAssistantAvatar } from './AssistantAvatar';

const LIVE_STATUS_MIN_DWELL_MS: number = 950;
const LIVE_STATUS_CAROUSEL_MS: number = 3800;
const LIVE_STATUS_ENTER_MS: number = 360;
const LIVE_STATUS_EXIT_MS: number = 250;
const LIVE_STATUS_PULSE_MS: number = 1400;

@ComponentV2
export struct XopcChatStepsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param row: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Param animateDots: boolean = true;
  @Param staged: boolean = false;
  @Param paused: boolean = false;
  @Param agentId: string = '';
  @Param agentAppearance: string = 'loopi';
  @Param agentAvatarReference: string = '';
  @Param agentFallbackLabel: string = '';
  @Param agentRevision: number = 0;

  @Local displayedText: string = '';
  @Local slotParity: number = 0;
  @Local slot0Text: string = '';
  @Local slot1Text: string = '';
  @Local shimmerGlow: boolean = false;
  @Local detailsExpanded: boolean = false;

  private lastSwitchMs: number = 0;
  private hasShownServerStatus: boolean = false;
  private pendingTimer: number = -1;
  private carouselTimer: number = -1;
  private carouselIndex: number = 0;
  private mounted: boolean = false;

  @Computed get stageStatus(): string {
    return this.staged ? (this.paused ? 'waiting' : chatStageStatus(this.row)) : '';
  }

  @Computed get isActivelyRunning(): boolean {
    return !this.stageStatus;
  }

  @Computed get placeholderResource(): Resource {
    return $r('app.string.agent_live_thinking');
  }

  @Computed get terminalResource(): Resource {
    if (this.stageStatus === 'failed') return $r('app.string.chat_response_failed');
    if (this.stageStatus === 'waiting') return $r('app.string.chat_response_waiting');
    return $r('app.string.chat_response_interrupted');
  }

  @Computed get accessibilityStatusText(): string {
    if (!this.stageStatus && this.displayedText) return this.displayedText;
    const resource = this.stageStatus ? this.terminalResource : this.placeholderResource;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(resource) ?? '';
  }

  @Computed get serverLines(): string[] {
    if (!this.isActivelyRunning) return [];
    return chatLiveDisplayLines(this.row, !this.staged, '');
  }

  @Computed get statusSignature(): string {
    if (this.serverLines.length > 0) {
      return 's:' + this.serverLines.join('\u001f');
    }
    return 'p:thinking';
  }

  private lastRowId: string = '';

  aboutToAppear(): void {
    this.mounted = true;
    this.lastRowId = this.row.id;
    this.syncDisplayedText(true);
    this.syncCarousel();
    this.shimmerGlow = this.animateDots && this.isActivelyRunning;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.clearTimers();
  }

  @Monitor('statusSignature', 'stageStatus')
  onStatusSourceChange(): void {
    this.syncDisplayedText(false);
    this.syncCarousel();
  }

  @Monitor('row')
  onRowIdentityChange(): void {
    if (this.row.id !== this.lastRowId || !this.canExpandDetails) {
      this.detailsExpanded = false;
    }
    this.lastRowId = this.row.id;
  }

  @Monitor('animateDots', 'stageStatus')
  onAnimationModeChange(): void {
    this.shimmerGlow = this.animateDots && this.isActivelyRunning;
    this.syncCarousel();
  }

  private clearTimers(): void {
    if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
    if (this.carouselTimer !== -1) { clearInterval(this.carouselTimer); this.carouselTimer = -1; }
  }

  private resolvePlaceholderText(): string {
    try {
      const raw = this.getUIContext().getHostContext()?.resourceManager.getStringSync(this.placeholderResource) ?? '';
      return raw.trim().replace(/[….]+$/, '').trim();
    } catch (_) {
      return '';
    }
  }

  private syncDisplayedText(immediate: boolean): void {
    const hasServer = this.serverLines.length > 0;
    const target = hasServer ? this.serverLines[0] : this.resolvePlaceholderText();
    if (!target) {
      if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
      if (!hasServer) this.hasShownServerStatus = false;
      return;
    }
    const promoteFromPlaceholder = hasServer && !this.hasShownServerStatus;
    if (hasServer) {
      this.hasShownServerStatus = true;
    }
    const isInitialSeed = immediate && !this.displayedText;
    this.scheduleTransition(target, immediate || !this.displayedText || promoteFromPlaceholder, isInitialSeed);
  }

  private syncCarousel(): void {
    if (this.carouselTimer !== -1) { clearInterval(this.carouselTimer); this.carouselTimer = -1; }
    this.carouselIndex = 0;
    if (!this.animateDots || !this.isActivelyRunning || this.serverLines.length <= 1) return;
    this.carouselTimer = setInterval((): void => {
      if (!this.mounted || this.serverLines.length <= 1) return;
      this.carouselIndex = (this.carouselIndex + 1) % this.serverLines.length;
      const next = this.serverLines[this.carouselIndex];
      if (next) this.scheduleTransition(next, false, false);
    }, LIVE_STATUS_CAROUSEL_MS);
  }

  private scheduleTransition(target: string, immediate: boolean, initialSeed: boolean): void {
    const trimmed = target.trim();
    if (!trimmed || trimmed === this.displayedText) return;
    if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
    const elapsed = Date.now() - this.lastSwitchMs;
    if (!immediate && this.lastSwitchMs > 0 && elapsed < LIVE_STATUS_MIN_DWELL_MS) {
      this.pendingTimer = setTimeout((): void => {
        this.pendingTimer = -1;
        if (this.mounted) this.commitTransition(trimmed, false);
      }, LIVE_STATUS_MIN_DWELL_MS - elapsed);
      return;
    }
    this.commitTransition(trimmed, initialSeed);
  }

  private commitTransition(nextText: string, initialSeed: boolean): void {
    if (nextText === this.displayedText) return;
    const previous = this.displayedText;
    this.displayedText = nextText;
    if (initialSeed || !previous || !this.animateDots) {
      if (this.slotParity === 0) {
        this.slot0Text = nextText;
      } else {
        this.slot1Text = nextText;
      }
      if (this.hasShownServerStatus) {
        this.lastSwitchMs = Date.now();
      }
      return;
    }
    this.lastSwitchMs = Date.now();
    if (this.slotParity === 0) {
      this.slot1Text = nextText;
      this.slotParity = 1;
    } else {
      this.slot0Text = nextText;
      this.slotParity = 0;
    }
  }

  private lineTransition(): TransitionEffect {
    if (!this.animateDots) return TransitionEffect.IDENTITY;
    return TransitionEffect.asymmetric(
      TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 3.5 }))
        .animation({ duration: LIVE_STATUS_ENTER_MS, curve: Curve.EaseInOut }),
      TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: -2.5 }))
        .animation({ duration: LIVE_STATUS_EXIT_MS, curve: Curve.EaseOut }),
    );
  }

  @Builder
  statusText(content: ResourceStr, color: ResourceColor, enableMarquee: boolean) {
    Text(content)
      .fontSize(14)
      .lineHeight(20)
      .fontColor(color)
      .maxLines(1)
      .textOverflow({ overflow: enableMarquee ? TextOverflow.MARQUEE : TextOverflow.Ellipsis })
      .marqueeOptions({
        start: enableMarquee,
        fromStart: true,
        step: 4,
        loop: -1,
        delay: 1400,
        fadeout: true,
        marqueeStartPolicy: MarqueeStartPolicy.DEFAULT,
      })
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  @Computed get drawerRows(): XopcLiveStepRow[] {
    return chatExecutionDrawerRows(this.row, !this.staged);
  }

  @Computed get canExpandDetails(): boolean {
    return this.drawerRows.length > 0;
  }

  private stepHeadline(step: XopcLiveStepRow): string {
    return step.target ? (step.title + ' · ' + step.target) : step.title;
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: 10 }) {
        XopcAssistantAvatar({
          extent: 22,
          activePage: this.animateDots && (this.isActivelyRunning || this.stageStatus === 'waiting'),
          waiting: this.stageStatus === 'waiting',
          agentId: this.agentId,
          appearance: this.agentAppearance,
          avatarReference: this.agentAvatarReference,
          fallbackLabel: this.agentFallbackLabel,
          revision: this.agentRevision,
          compact: true,
          working: this.isActivelyRunning,
        })
        if (this.stageStatus) {
          Row() {
            this.statusText(
              this.terminalResource,
              this.stageStatus === 'failed' ? this.colors.danger : this.colors.secondary,
              false,
            )
          }.layoutWeight(1)
        } else {
          Stack({ alignContent: Alignment.Start }) {
            if (this.slotParity === 0) {
              Stack({ alignContent: Alignment.Start }) {
                this.statusText(
                  this.slot0Text || this.placeholderResource,
                  this.colors.secondary,
                  this.animateDots,
                )
              }
              .width('100%')
              .height(22)
              .transition(this.lineTransition())
            } else {
              Stack({ alignContent: Alignment.Start }) {
                this.statusText(
                  this.slot1Text || this.placeholderResource,
                  this.colors.secondary,
                  this.animateDots,
                )
              }
              .width('100%')
              .height(22)
              .transition(this.lineTransition())
            }
          }
          .layoutWeight(1)
          .height(22)
          .clip(true)
          .opacity(this.animateDots && this.shimmerGlow ? 0.64 : 1.0)
          .animation({
            duration: this.animateDots ? LIVE_STATUS_PULSE_MS : 0,
            curve: Curve.EaseInOut,
            iterations: this.animateDots ? -1 : 1,
            playMode: PlayMode.Alternate,
          })
        }
        if (this.canExpandDetails) {
          SymbolGlyph($r('sys.symbol.chevron_down'))
            .fontSize(13)
            .fontColor([this.colors.tertiary])
            .rotate({ angle: this.detailsExpanded ? 180 : 0 })
            .animation(this.layout.reduceMotion
              ? { duration: 0, curve: Curve.Linear }
              : { duration: XOPC_MOTION_MICRO_MS, curve: xopcComposerSpring() })
            .accessibilityLevel('no')
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 26 })
      .padding({ left: 4, right: 8, top: 2, bottom: 2 })
      .borderRadius(999)
      .clip(true)
      .alignItems(VerticalAlign.Center)
      .hoverEffect(this.canExpandDetails ? HoverEffect.Highlight : HoverEffect.None)
      .clickEffect(this.canExpandDetails ? xopcClickEffect() : null)
      .onClick((): void => {
        if (!this.canExpandDetails) return;
        this.detailsExpanded = !this.detailsExpanded;
      })

      if (this.detailsExpanded && this.canExpandDetails) {
        Column({ space: 6 }) {
          ForEach(this.drawerRows, (step: XopcLiveStepRow) => {
            Row({ space: 7 }) {
              if (step.kind === 'milestone') {
                Circle()
                  .width(6)
                  .height(6)
                  .fill(Color.Transparent)
                  .stroke(step.status === 'running' ? this.colors.accent : this.colors.tertiary)
                  .strokeWidth(1.4)
              } else {
                Circle()
                  .width(6)
                  .height(6)
                  .fill((step.status === 'failed' || step.status === 'error') ? this.colors.danger
                    : (step.status === 'running' ? this.colors.accent : this.colors.success))
              }
              Text(this.stepHeadline(step))
                .fontSize(12)
                .lineHeight(17)
                .fontColor(step.status === 'running' ? this.colors.foreground : this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
              if (step.count > 1) {
                Text('×' + step.count)
                  .fontSize(11)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                  .borderRadius(999)
                  .backgroundColor(this.colors.surface)
              }
              if (step.meta) {
                Text(step.meta)
                  .fontSize(11)
                  .fontColor((step.status === 'failed' || step.status === 'error') ? this.colors.danger : this.colors.tertiary)
                  .maxLines(1)
              }
            }.width('100%').alignItems(VerticalAlign.Center)
          }, (step: XopcLiveStepRow): string => `${step.id}:${step.kind}:${step.status}:${step.count}:${step.target ?? ''}:${step.meta ?? ''}`)
        }
        .id('chat-live-details')
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(this.colors.corner(12))
        .backgroundColor(this.colors.panel)
        .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
      }
    }
    .id('chat-waiting-' + this.row.id)
    .width('100%')
    .padding({ top: 4, bottom: 4 })
    .alignItems(HorizontalAlign.Start)
    .accessibilityText(this.accessibilityStatusText)
  }
}

/**
 * Web-Ada-aligned calm breathing thought bubble shown while Ada is working
 * (no thinking text, no tool execution steps, no expandable drawer).
 */
@ComponentV2
export struct XopcAdaThinkingBubble {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param rowId: string = '';
  @Param animateDots: boolean = true;

  @Local breathing: boolean = false;
  @Local dot0Active: boolean = false;
  @Local dot1Active: boolean = false;
  @Local dot2Active: boolean = false;

  private startTimer: number = -1;
  private dot1Timer: number = -1;
  private dot2Timer: number = -1;
  private mounted: boolean = false;

  @Computed get motionActive(): boolean {
    return this.animateDots && !this.layout.reduceMotion;
  }

  aboutToAppear(): void {
    this.mounted = true;
    this.syncMotion();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.clearTimers();
  }

  @Monitor('motionActive')
  onMotionActiveChange(): void {
    this.syncMotion();
  }

  private clearTimers(): void {
    if (this.startTimer !== -1) { clearTimeout(this.startTimer); this.startTimer = -1; }
    if (this.dot1Timer !== -1) { clearTimeout(this.dot1Timer); this.dot1Timer = -1; }
    if (this.dot2Timer !== -1) { clearTimeout(this.dot2Timer); this.dot2Timer = -1; }
  }

  private syncMotion(): void {
    this.clearTimers();
    this.breathing = false;
    this.dot0Active = false;
    this.dot1Active = false;
    this.dot2Active = false;
    if (!this.motionActive) {
      return;
    }
    // Defer activation past the first mounted frame so ArkUI implicit `.animation(...)`
    // observes a real false -> true transition and starts infinite alternating playback.
    this.startTimer = setTimeout((): void => {
      this.startTimer = -1;
      if (!this.mounted || !this.motionActive) return;
      this.breathing = true;
      this.dot0Active = true;
    }, 16);
    this.dot1Timer = setTimeout((): void => {
      this.dot1Timer = -1;
      if (this.mounted && this.motionActive) this.dot1Active = true;
    }, 166);
    this.dot2Timer = setTimeout((): void => {
      this.dot2Timer = -1;
      if (this.mounted && this.motionActive) this.dot2Active = true;
    }, 316);
  }

  @Builder
  private dotView(active: boolean) {
    Circle()
      .width(9.5)
      .height(9.5)
      .fill(this.colors.tertiary)
      .opacity(this.motionActive ? (active ? 0.88 : 0.45) : 0.65)
      .scale(this.motionActive && active ? { x: 1.06, y: 1.06 } : { x: 0.96, y: 0.96 })
      .translate({ y: this.motionActive && active ? -2.2 : 0 })
      .animation(this.motionActive
        ? { duration: 600, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }
        : { duration: 0, curve: Curve.Linear })
      .accessibilityLevel('no')
  }

  build() {
    Row() {
      Stack({ alignContent: Alignment.BottomStart }) {
        Circle()
          .width(7)
          .height(7)
          .fill(this.colors.assistantBubble)
          .position({ x: -10, y: 48 })
          .scale(this.motionActive && this.breathing ? { x: 1.14, y: 1.14 } : { x: 0.86, y: 0.86 })
          .opacity(this.motionActive ? (this.breathing ? 1 : 0.72) : 0.9)
          .animation(this.motionActive
            ? { duration: 350, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }
            : { duration: 0, curve: Curve.Linear })
          .accessibilityLevel('no')

        Circle()
          .width(13)
          .height(13)
          .fill(this.colors.assistantBubble)
          .position({ x: -3, y: 37 })
          .scale(this.motionActive && this.breathing ? { x: 1.08, y: 1.08 } : { x: 0.92, y: 0.92 })
          .opacity(this.motionActive ? (this.breathing ? 1 : 0.85) : 0.95)
          .animation(this.motionActive
            ? { duration: 450, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }
            : { duration: 0, curve: Curve.Linear })
          .accessibilityLevel('no')

        Row({ space: 6 }) {
          this.dotView(this.dot0Active)
          this.dotView(this.dot1Active)
          this.dotView(this.dot2Active)
        }
        .width(78)
        .height(46)
        .borderRadius(999)
        .backgroundColor(this.colors.assistantBubble)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
      }
      .width(78)
      .height(46)
      .scale(this.motionActive && this.breathing
        ? { x: 1.035, y: 1.035, centerX: 0, centerY: 46 }
        : { x: 1, y: 1, centerX: 0, centerY: 46 })
      .animation(this.motionActive
        ? { duration: 950, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }
        : { duration: 0, curve: Curve.Linear })
    }
    .id('chat-waiting-' + this.rowId)
    .width('100%')
    .padding({ left: 14, top: 6, bottom: 12 })
    .justifyContent(FlexAlign.Start)
    .accessibilityText($r('app.string.agent_live_thinking'))
  }
}
