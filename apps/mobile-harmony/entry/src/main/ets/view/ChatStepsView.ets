import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow } from '../model/chat';
import {
  chatAgentLiveStatusKey,
  chatAssistantAmbientStatus,
  chatLiveDisplayLines,
  chatStageStatus,
  XopcAssistantAmbientStatus,
} from '../common/chatLiveActivity';
import { XopcAssistantAvatar } from './AssistantAvatar';

const LIVE_STATUS_MIN_DWELL_MS: number = 650;
const LIVE_STATUS_CAROUSEL_MS: number = 3200;
const LIVE_STATUS_TRANSITION_MS: number = 220;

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
  @Local exitingText: string = '';
  @Local enterOffsetY: number = 0;
  @Local enterOpacity: number = 1;
  @Local exitOffsetY: number = 0;
  @Local exitOpacity: number = 0;
  @Local shimmerGlow: boolean = false;

  private lastSwitchMs: number = 0;
  private hasShownServerStatus: boolean = false;
  private pendingTimer: number = -1;
  private carouselTimer: number = -1;
  private exitTimer: number = -1;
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

  @Computed get fallbackResource(): Resource {
    if (!this.staged) {
      return fallbackStatusResource(this.ambientStatus?.key || 'agent_live_thinking');
    }
    return fallbackStatusResource(chatAgentLiveStatusKey(this.row));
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

  @Computed get serverSignature(): string {
    return this.serverLines.join('\u001f');
  }

  aboutToAppear(): void {
    this.mounted = true;
    this.syncDisplayedText(true);
    this.syncCarousel();
    this.shimmerGlow = this.animateDots && this.isActivelyRunning;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.clearTimers();
  }

  @Monitor('serverSignature', 'stageStatus')
  onStatusSourceChange(): void {
    this.syncDisplayedText(false);
    this.syncCarousel();
  }

  @Monitor('animateDots', 'stageStatus')
  onAnimationModeChange(): void {
    this.shimmerGlow = this.animateDots && this.isActivelyRunning;
    this.syncCarousel();
  }

  private clearTimers(): void {
    if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
    if (this.carouselTimer !== -1) { clearInterval(this.carouselTimer); this.carouselTimer = -1; }
    if (this.exitTimer !== -1) { clearTimeout(this.exitTimer); this.exitTimer = -1; }
  }

  private syncDisplayedText(immediate: boolean): void {
    const target = this.serverLines[0] || '';
    if (!target) {
      if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
      this.displayedText = '';
      this.exitingText = '';
      this.hasShownServerStatus = false;
      return;
    }
    const promoteFromPlaceholder = !this.hasShownServerStatus;
    this.hasShownServerStatus = true;
    this.scheduleTransition(target, immediate || !this.displayedText || promoteFromPlaceholder);
  }

  private syncCarousel(): void {
    if (this.carouselTimer !== -1) { clearInterval(this.carouselTimer); this.carouselTimer = -1; }
    this.carouselIndex = 0;
    if (!this.animateDots || !this.isActivelyRunning || this.serverLines.length <= 1) return;
    this.carouselTimer = setInterval((): void => {
      if (!this.mounted || this.serverLines.length <= 1) return;
      this.carouselIndex = (this.carouselIndex + 1) % this.serverLines.length;
      const next = this.serverLines[this.carouselIndex];
      if (next) this.scheduleTransition(next, false);
    }, LIVE_STATUS_CAROUSEL_MS);
  }

  private scheduleTransition(target: string, immediate: boolean): void {
    const trimmed = target.trim();
    if (!trimmed || trimmed === this.displayedText) return;
    if (this.pendingTimer !== -1) { clearTimeout(this.pendingTimer); this.pendingTimer = -1; }
    const elapsed = Date.now() - this.lastSwitchMs;
    if (!immediate && this.lastSwitchMs > 0 && elapsed < LIVE_STATUS_MIN_DWELL_MS) {
      this.pendingTimer = setTimeout((): void => {
        this.pendingTimer = -1;
        if (this.mounted) this.commitTransition(trimmed);
      }, LIVE_STATUS_MIN_DWELL_MS - elapsed);
      return;
    }
    this.commitTransition(trimmed);
  }

  private commitTransition(nextText: string): void {
    if (nextText === this.displayedText) return;
    const previous = this.displayedText;
    this.lastSwitchMs = Date.now();
    if (!previous || !this.animateDots) {
      this.exitingText = '';
      this.displayedText = nextText;
      this.enterOffsetY = 0;
      this.enterOpacity = 1;
      return;
    }
    if (this.exitTimer !== -1) { clearTimeout(this.exitTimer); this.exitTimer = -1; }
    this.exitingText = previous;
    this.exitOffsetY = 0;
    this.exitOpacity = 1;
    this.displayedText = nextText;
    this.enterOffsetY = 8;
    this.enterOpacity = 0;
    this.getUIContext().animateTo({ duration: LIVE_STATUS_TRANSITION_MS, curve: Curve.EaseOut }, (): void => {
      this.exitOffsetY = -8;
      this.exitOpacity = 0;
      this.enterOffsetY = 0;
      this.enterOpacity = 1;
    });
    this.exitTimer = setTimeout((): void => {
      this.exitTimer = -1;
      if (this.mounted) this.exitingText = '';
    }, LIVE_STATUS_TRANSITION_MS + 20);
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
        delay: 1200,
        fadeout: true,
        marqueeStartPolicy: MarqueeStartPolicy.DEFAULT,
      })
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  build() {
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
        this.statusText(
          this.terminalResource,
          this.stageStatus === 'failed' ? this.colors.danger : this.colors.secondary,
          false,
        )
      } else {
        Stack({ alignContent: Alignment.Start }) {
          if (this.exitingText) {
            Stack({ alignContent: Alignment.Start }) {
              this.statusText(this.exitingText, this.colors.secondary, false)
            }
            .translate({ y: this.exitOffsetY })
            .opacity(this.exitOpacity)
          }
          Stack({ alignContent: Alignment.Start }) {
            this.statusText(
              this.displayedText || this.fallbackResource,
              this.colors.secondary,
              this.animateDots,
            )
          }
          .translate({ y: this.enterOffsetY })
          .opacity(this.enterOpacity * (this.animateDots && this.shimmerGlow ? 0.56 : 1.0))
          .animation({
            duration: this.animateDots ? 1050 : 0,
            curve: Curve.EaseInOut,
            iterations: this.animateDots ? -1 : 1,
            playMode: PlayMode.Alternate,
          })
        }
        .layoutWeight(1)
        .constraintSize({ minHeight: 22 })
        .clip(true)
        if (this.canStop) {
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
          .enabled(!this.stopping)
          .accessibilityText($r('app.string.stop'))
          .onClick((): void => { this.onStop(); })
        }
      }
    }
    .id('chat-waiting-' + this.row.id)
    .width('100%')
    .padding({ top: 6, bottom: 6 })
    .alignItems(VerticalAlign.Center)
    .accessibilityText(this.accessibilityStatusText)
  }
}
