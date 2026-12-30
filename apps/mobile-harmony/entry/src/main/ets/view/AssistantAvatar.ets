import {
  assistantAvatarStore,
  cachedAssistantAvatar,
  currentAssistantAvatarScope,
  fetchAssistantAvatar,
  isAssistantAvatarVerified,
  XopcAssistantAvatarStore,
} from '../service/assistantAvatar';
import { XopcLoopi } from './Loopi';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { agentDefaultAvatar } from '../common/agentPresentation';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcLoopiMood } from '../common/loopiMotion';

type StarterAvatarActivity = 'idle' | 'working' | 'waiting' | 'delivered';

@ComponentV2
struct StarterMotionAvatar {
  @Param agentId: string = '';
  @Param conversationId: string = '';
  @Param extent: number = 48;
  @Param activity: StarterAvatarActivity = 'idle';
  @Local layout: XopcLayoutState = layoutState;
  @Local frame: number = 0;
  private visibleArea: boolean = false;
  private previous: StarterAvatarActivity = 'idle';
  private identity: string = '';
  private timer: number = -1;

  private stop(): void { clearTimeout(this.timer); this.timer = -1; }

  aboutToDisappear(): void { this.visibleArea = false; this.stop(); }

  @Monitor('agentId', 'conversationId', 'activity', 'layout.foreground', 'layout.reduceMotion')
  syncPlayback(): void {
    this.stop();
    const identity = this.conversationId + '/' + this.agentId;
    const delivered = this.activity === 'delivered' && this.previous === 'working' && this.identity === identity;
    this.identity = identity;
    this.previous = this.activity;
    this.frame = this.activity === 'waiting' ? 3 : this.activity === 'working' ? 4 : 0;
    if (!this.visibleArea || !this.layout.foreground || this.layout.reduceMotion || this.activity === 'waiting') return;
    if (delivered) this.frame = 12;
    this.schedule();
  }

  private schedule(): void {
    const delay = this.frame >= 12 ? 145 : this.frame >= 4 ? 170 : this.frame === 0 ? 3600 : 75;
    const closing = this.frame === 0;
    this.timer = setTimeout((): void => {
      if (this.frame >= 12) this.frame = this.frame === 15 ? 0 : this.frame + 1;
      else if (this.activity === 'working') this.frame = this.frame === 11 ? 4 : this.frame + 1;
      else if (closing) this.frame = 1;
      else if (this.frame === 1) this.frame = 2;
      else this.frame = 0;
      this.schedule();
    }, delay);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Image($rawfile(`agent-avatars/${this.agentId}-motion.png`))
        .width(this.extent * 4).height(this.extent * 4).objectFit(ImageFit.Fill)
        .position({ x: -(this.frame % 4) * this.extent, y: -Math.floor(this.frame / 4) * this.extent })
    }.width(this.extent).height(this.extent).clip(true).accessibilityLevel('no-hide-descendants')
      .onVisibleAreaChange([0, 0.5], (_expanding: boolean, ratio: number): void => {
        const visible = ratio >= 0.5;
        if (this.visibleArea !== visible) { this.visibleArea = visible; this.syncPlayback(); }
      })
  }
}

@ComponentV2
export struct XopcAssistantAvatar {
  @Param agentId: string = '';
  @Param appearance: string = 'loopi';
  @Param avatarReference: string = '';
  @Param fallbackLabel: string = '';
  @Param resolveUnconfigured: boolean = true;
  @Param revision: number = 0;
  @Param extent: number = 48;
  @Param activePage: boolean = true;
  @Param compact: boolean = false;
  @Param interactive: boolean = false;
  @Param working: boolean = false;
  @Param waiting: boolean = false;
  @Param delivered: boolean = false;
  @Param conversationId: string = '';
  @Param moodOverride: XopcLoopiMood | undefined = undefined;
  @Local picture: string = '';
  @Local loadedKey: string = '';
  @Local loadFailed: boolean = false;
  @Local pulsing: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local avatarStore: XopcAssistantAvatarStore = assistantAvatarStore;
  private generation: number = 0;

  @Computed get runtimeAsset(): string {
    if (this.appearance !== 'configured') return '';
    switch (this.avatarReference.trim()) {
      case 'xopc:runtime:codex': return 'runtime-codex';
      case 'xopc:runtime:agy': return 'runtime-agy';
      case 'xopc:runtime:claude': return 'runtime-claude';
      default: return '';
    }
  }

  @Computed get defaultAvatar(): Resource | undefined {
    if (this.runtimeAsset) return $rawfile(`agent-avatars/${this.runtimeAsset}.png`);
    return this.appearance === 'configured' ? agentDefaultAvatar(this.agentId) : undefined;
  }

  @Computed get usesStarterAvatar(): boolean {
    return !!this.runtimeAsset || (!!this.defaultAvatar && this.agentId !== 'task-router' && !this.avatarReference.trim());
  }

  @Computed get shouldPulse(): boolean {
    return this.working && this.activePage;
  }

  @Computed get canFetchRemote(): boolean {
    if ((this.appearance !== 'custom' && this.appearance !== 'configured') || !this.agentId) return false;
    if (this.usesStarterAvatar) return false;
    if (this.appearance === 'configured' && !this.resolveUnconfigured && !this.avatarReference.trim()) return false;
    return true;
  }

  @Computed get currentLoadKey(): string {
    if (!this.canFetchRemote) return '';
    const scope = currentAssistantAvatarScope();
    return scope + '|' + this.agentId + '|' + (this.appearance === 'configured' ? 'configured:' + this.avatarReference.trim() : 'assistant');
  }

  @Computed get resolvedPicture(): string {
    const _version = this.avatarStore.version;
    if (_version < 0 || !this.canFetchRemote) return '';
    const reference = this.appearance === 'configured' ? this.avatarReference : undefined;
    const cached = cachedAssistantAvatar(this.agentId, reference);
    if (cached) return cached;
    return this.loadedKey === this.currentLoadKey ? this.picture : '';
  }

  @Computed get awaitingCustomPicture(): boolean {
    if (!this.canFetchRemote || this.resolvedPicture) return false;
    if (this.loadFailed && this.loadedKey === this.currentLoadKey) return false;
    if (this.appearance === 'custom') return true;
    const trimmed = this.avatarReference.trim();
    return trimmed === 'xopc:custom' || trimmed.startsWith('https://');
  }

  aboutToAppear(): void {
    void this.loadPicture();
    this.pulsing = this.shouldPulse;
  }
  aboutToDisappear(): void { this.generation++; this.pulsing = false; }

  @Monitor('working', 'activePage')
  syncPulse(): void {
    this.pulsing = this.shouldPulse;
  }

  @Monitor('agentId', 'appearance', 'revision', 'avatarReference')
  async loadPicture(): Promise<void> {
    const generation = ++this.generation;
    if (!this.canFetchRemote) {
      this.picture = '';
      this.loadedKey = '';
      this.loadFailed = false;
      return;
    }
    const key = this.currentLoadKey;
    const reference = this.appearance === 'configured' ? this.avatarReference : undefined;
    const token = this.appearance === 'configured'
      ? 'ref:' + this.avatarReference.trim()
      : 'rev:' + String(this.revision);
    const cached = cachedAssistantAvatar(this.agentId, reference);
    if (cached) {
      this.picture = cached;
      this.loadedKey = key;
      this.loadFailed = false;
      if (isAssistantAvatarVerified(this.agentId, token, reference)) return;
    } else if (this.loadedKey !== key) {
      this.picture = '';
      this.loadedKey = key;
      this.loadFailed = false;
    }
    try {
      const picture = await fetchAssistantAvatar(this.agentId, reference, token);
      if (generation !== this.generation) return;
      if (picture) {
        this.picture = picture;
        this.loadedKey = key;
        this.loadFailed = false;
      } else if (!cachedAssistantAvatar(this.agentId, reference)) {
        this.loadedKey = key;
        this.loadFailed = true;
      }
    } catch (_) {
      if (generation === this.generation && !cachedAssistantAvatar(this.agentId, reference)) {
        this.loadedKey = key;
        this.loadFailed = true;
      }
    }
  }

  build() {
    if (this.usesStarterAvatar && this.activePage) {
      StarterMotionAvatar({ agentId: this.runtimeAsset || this.agentId, conversationId: this.conversationId, extent: this.extent,
        activity: this.waiting ? 'waiting' : this.working ? 'working' : this.delivered ? 'delivered' : 'idle' })
    } else if (this.resolvedPicture) {
      Image(this.resolvedPicture).width(this.extent).height(this.extent).objectFit(ImageFit.Cover)
        .borderRadius(this.extent / 2).backgroundColor(this.colors.accentSoft).accessibilityLevel('no-hide-descendants')
        .scale({ x: this.shouldPulse && this.pulsing ? 1.06 : 0.96, y: this.shouldPulse && this.pulsing ? 1.06 : 0.96 })
        .opacity(this.shouldPulse && this.pulsing ? 1.0 : 0.86)
        .animation({ duration: this.shouldPulse ? 1100 : 0, curve: Curve.EaseInOut,
          iterations: this.shouldPulse ? -1 : 1, playMode: PlayMode.Alternate })
    } else if (this.awaitingCustomPicture) {
      Column()
        .width(this.extent)
        .height(this.extent)
        .borderRadius(this.extent / 2)
        .backgroundColor(this.colors.panel)
        .accessibilityLevel('no-hide-descendants')
    } else if (this.defaultAvatar) {
      Image(this.defaultAvatar).width(this.extent).height(this.extent).objectFit(ImageFit.Cover)
        .borderRadius(this.extent / 2).backgroundColor(this.colors.accentSoft).accessibilityLevel('no-hide-descendants')
        .scale({ x: this.shouldPulse && this.pulsing ? 1.06 : 0.96, y: this.shouldPulse && this.pulsing ? 1.06 : 0.96 })
        .opacity(this.shouldPulse && this.pulsing ? 1.0 : 0.86)
        .animation({ duration: this.shouldPulse ? 1100 : 0, curve: Curve.EaseInOut,
          iterations: this.shouldPulse ? -1 : 1, playMode: PlayMode.Alternate })
    } else if (this.appearance === 'configured' && (this.fallbackLabel.trim() || this.agentId.trim())) {
      Text(Array.from((this.fallbackLabel.trim() || this.agentId).toUpperCase())[0] ?? '?').fontSize(this.extent * 0.5)
        .width(this.extent).height(this.extent).textAlign(TextAlign.Center).borderRadius(this.extent / 2)
        .backgroundColor(this.colors.accentSoft).fontColor(this.colors.foreground).accessibilityLevel('no-hide-descendants')
        .scale({ x: this.shouldPulse && this.pulsing ? 1.06 : 0.96, y: this.shouldPulse && this.pulsing ? 1.06 : 0.96 })
        .opacity(this.shouldPulse && this.pulsing ? 1.0 : 0.86)
        .animation({ duration: this.shouldPulse ? 1100 : 0, curve: Curve.EaseInOut,
          iterations: this.shouldPulse ? -1 : 1, playMode: PlayMode.Alternate })
    } else {
      Stack({ alignContent: Alignment.Center }) {
        XopcLoopi({ extent: this.extent, compact: this.compact, activePage: this.activePage, interactive: this.interactive,
          mood: this.moodOverride ?? (this.working ? 'work' : (this.appearance === 'loopi-care' ? 'care' : 'listen')) })
      }.width(this.extent).height(this.extent).borderRadius(this.extent / 2).clip(true)
        .backgroundColor(this.appearance === 'loopi-curious'
          ? this.colors.accentSoft
          : (this.appearance === 'loopi-care' ? this.colors.warningFill : Color.Transparent))
    }
  }
}
