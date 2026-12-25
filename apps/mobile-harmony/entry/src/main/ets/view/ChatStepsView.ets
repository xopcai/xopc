import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_MICRO_MS, xopcClickEffect, xopcComposerSpring, xopcRevealTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow, XopcLiveActivityTool } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import {
  chatAgentLiveStatusKey,
  chatAssistantAmbientStatus,
  chatLiveDisplayLines,
  chatStageStatus,
  XopcAssistantAmbientStatus,
} from '../common/chatLiveActivity';
import { XopcAssistantAvatar } from './AssistantAvatar';

const LIVE_STATUS_MIN_DWELL_MS: number = 950;
const LIVE_STATUS_CAROUSEL_MS: number = 3800;
const LIVE_STATUS_ENTER_MS: number = 360;
const LIVE_STATUS_EXIT_MS: number = 250;
const LIVE_STATUS_PULSE_MS: number = 1400;

function fallbackStatusResource(key: string): Resource {
  switch (key) {
    case 'assistant_ambient_browser': return $r('app.string.assistant_ambient_browser');
    case 'assistant_ambient_image': return $r('app.string.assistant_ambient_image');
    case 'assistant_ambient_music': return $r('app.string.assistant_ambient_music');
    case 'assistant_ambient_video': return $r('app.string.assistant_ambient_video');
    case 'assistant_ambient_task': return $r('app.string.assistant_ambient_task');
    case 'assistant_ambient_memory': return $r('app.string.assistant_ambient_memory');
    case 'assistant_ambient_search': return $r('app.string.assistant_ambient_search');
    case 'assistant_ambient_webpage': return $r('app.string.assistant_ambient_webpage');
    case 'assistant_ambient_materials': return $r('app.string.assistant_ambient_materials');
    case 'assistant_ambient_content': return $r('app.string.assistant_ambient_content');
    case 'assistant_ambient_working': return $r('app.string.assistant_ambient_working');
    case 'agent_live_preparing_tools': return $r('app.string.agent_live_preparing_tools');
    case 'agent_live_browser': return $r('app.string.agent_live_browser');
    case 'agent_live_image': return $r('app.string.agent_live_image');
    case 'agent_live_music': return $r('app.string.agent_live_music');
    case 'agent_live_video': return $r('app.string.agent_live_video');
    case 'agent_live_delegate': return $r('app.string.agent_live_delegate');
    case 'agent_live_memory': return $r('app.string.agent_live_memory');
    case 'agent_live_search': return $r('app.string.agent_live_search');
    case 'agent_live_webpage': return $r('app.string.agent_live_webpage');
    case 'agent_live_code': return $r('app.string.agent_live_code');
    case 'agent_live_read': return $r('app.string.agent_live_read');
    case 'agent_live_edit': return $r('app.string.agent_live_edit');
    case 'agent_live_command': return $r('app.string.agent_live_command');
    case 'agent_live_plan': return $r('app.string.agent_live_plan');
    case 'agent_live_tool': return $r('app.string.agent_live_tool');
    case 'agent_live_responding': return $r('app.string.agent_live_responding');
    case 'agent_live_retrying': return $r('app.string.agent_live_retrying');
    case 'agent_live_thinking': return $r('app.string.agent_live_thinking');
    default: return $r('app.string.chat_steps_working');
  }
}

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
  @Param canStop: boolean = false;
  @Param stopping: boolean = false;
  @Param onStop: () => void = (): void => {};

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

  @Computed get ambientStatus(): XopcAssistantAmbientStatus | undefined {
    return this.staged ? undefined : chatAssistantAmbientStatus(this.row);
  }

  @Computed get fallbackKey(): string {
    if (!this.staged) {
      return this.ambientStatus?.key || 'agent_live_thinking';
    }
    return chatAgentLiveStatusKey(this.row);
  }

  @Computed get fallbackResource(): Resource {
    return fallbackStatusResource(this.fallbackKey);
  }

  @Computed get terminalResource(): Resource {
    if (this.stageStatus === 'failed') return $r('app.string.chat_response_failed');
    if (this.stageStatus === 'waiting') return $r('app.string.chat_response_waiting');
    return $r('app.string.chat_response_interrupted');
  }

  @Computed get accessibilityStatusText(): string {
    if (!this.stageStatus && this.displayedText) return this.displayedText;
    const resource = this.stageStatus ? this.terminalResource : this.fallbackResource;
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
    return 'f:' + this.fallbackKey;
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

  private resolveFallbackText(): string {
    try {
      const raw = this.getUIContext().getHostContext()?.resourceManager.getStringSync(this.fallbackResource) ?? '';
      return raw.trim().replace(/[….]+$/, '').trim();
    } catch (_) {
      return '';
    }
  }

  private syncDisplayedText(immediate: boolean): void {
    const hasServer = this.serverLines.length > 0;
    const target = hasServer ? this.serverLines[0] : this.resolveFallbackText();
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

  @Computed get recentActivityTools(): XopcLiveActivityTool[] {
    const tools = this.row.activityTools ?? [];
    return tools.length > 5 ? tools.slice(tools.length - 5) : tools;
  }

  @Computed get canExpandDetails(): boolean {
    return this.recentActivityTools.length > 0;
  }

  private toolDisplayLabel(tool: XopcLiveActivityTool): string {
    const base = tool.toolName || tool.kind;
    return tool.action ? (base + ' · ' + tool.action) : base;
  }

  build() {
    Column({ space: 6 }) {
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
                  this.slot0Text || this.fallbackResource,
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
                  this.slot1Text || this.fallbackResource,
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
        if (!this.stageStatus && this.canStop) {
          Button({ type: ButtonType.Capsule }) {
            if (this.stopping) {
              LoadingProgress().width(14).height(14).color(this.colors.secondary)
            } else {
              Text($r('app.string.stop'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
            }
          }
          .id('chat-live-stop')
          .height(26)
          .padding({ left: 10, right: 10 })
          .backgroundColor(this.colors.panel)
          .clickEffect(xopcClickEffect())
          .enabled(!this.stopping)
          .accessibilityText($r('app.string.stop'))
          .onClick((): void => { xopcHaptic('medium'); this.onStop(); })
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 28 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (!this.canExpandDetails) return;
        xopcHaptic('selection');
        this.detailsExpanded = !this.detailsExpanded;
      })

      if (this.detailsExpanded && this.canExpandDetails) {
        Column({ space: 6 }) {
          ForEach(this.recentActivityTools, (tool: XopcLiveActivityTool) => {
            Row({ space: 7 }) {
              Circle()
                .width(6)
                .height(6)
                .fill((tool.status === 'failed' || tool.status === 'error') ? this.colors.danger
                  : (tool.status === 'running' ? this.colors.accent : this.colors.success))
              Text(this.toolDisplayLabel(tool))
                .fontSize(12)
                .lineHeight(17)
                .fontColor(tool.status === 'running' ? this.colors.foreground : this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
            }.width('100%').alignItems(VerticalAlign.Center)
          }, (tool: XopcLiveActivityTool): string => `${tool.id}:${tool.status}:${tool.action ?? ''}`)
        }
        .id('chat-live-details')
        .width('calc(100% - 32vp)')
        .margin({ left: 32 })
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(this.colors.corner(12))
        .backgroundColor(this.colors.panel)
        .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
      }
    }
    .id('chat-waiting-' + this.row.id)
    .width('100%')
    .padding({ top: 6, bottom: 6 })
    .alignItems(HorizontalAlign.Start)
    .accessibilityText(this.accessibilityStatusText)
  }
}
