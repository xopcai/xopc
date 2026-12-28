import { XOPC_ICON_HEADER, xopcBackIcon } from '../common/designTokens';
import { xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { connectionModel, XopcConnectionViewModel } from '../viewmodel/connectionViewModel';
import { CLOUD_CONSOLE_BILLING_URL, cloudSocialAuthInbox } from '../service/cloudAuth';
import { cloudRuntimeModel, XopcCloudRuntimeViewModel } from '../viewmodel/cloudRuntimeViewModel';
import { common } from '@kit.AbilityKit';
import { XopcGatewayProfilesView } from '../view/GatewayProfilesView';
import { XopcHomeView } from '../view/HomeView';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { readMobilePairingInvitation } from '../common/protocol';
import { XopcSettingsView } from '../view/SettingsView';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { voiceCall, XopcVoiceCall } from '../service/voiceCall';
import { XopcVoiceCallView } from '../view/VoiceCallView';
import { appSettings, XopcSettings } from '../service/settings';
import { generatedMusicPlayback, XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicPlayerView } from '../view/MusicPlaybackView';
import { browserLiveController, XopcBrowserLiveController } from '../service/browserLiveAccess';
import { realtimeClient } from '../service/realtimeClient';
import { XopcBrowserLiveHost } from '../view/BrowserLiveHost';
import { BrowserAssistanceVaultSheet } from '../view/BrowserAssistanceVaultSheet';

@Entry
@ComponentV2
struct XopcIndex {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local invitation: string = '';
  @Local connection: XopcConnectionViewModel = connectionModel;
  @Local showSettings: boolean = false;
  @Local settingsSection: string = '';
  @Local manualEntry: boolean = false;
  @Local cloudEntry: boolean = false;
  @Local selfHostedEntry: boolean = false;
  @Local cloudEmail: string = '';
  @Local cloudOtp: string = '';
  @Local cloudOtpSent: boolean = false;
  @Local cloudResendSec: number = 0;
  @Local cloudProviders: string[] = ['google', 'github'];
  @Local pendingSocialProvider: string = '';
  private cloudResendTimerId: number = -1;
  private unsubscribeCloudOAuth?: () => void;
  @Local cloudRuntime: XopcCloudRuntimeViewModel = cloudRuntimeModel;
  @Local cloudInviteCode: string = '';
  @Local cloudInviteError: string = '';
  @Local cloudWakeElapsedSec: number = 0;
  private cloudWakeTimerId: number = -1;
  private wasCloudWaking: boolean = false;
  @Local showHelp: boolean = false;
  @Local scanning: boolean = false;
  @Local contentHeight: number = 0;
  @Local viewportWidth: number = 0;
  @Local viewportHeight: number = 0;
  @Local call: XopcVoiceCall = voiceCall;
  @Local music: XopcGeneratedMusicPlayback = generatedMusicPlayback;
  @Local browserLive: XopcBrowserLiveController = browserLiveController;
  @Local layout: XopcLayoutState = layoutState;
  @Local preferences: XopcSettings = appSettings;
  private invitationEditor: TextAreaController = new TextAreaController();

  aboutToAppear(): void {
    this.restoreConnection();
    this.syncCloudWakeTimer();
    this.unsubscribeCloudOAuth = cloudSocialAuthInbox.subscribe((uri: string): void => {
      if (!uri) return;
      const provider = this.pendingSocialProvider;
      this.pendingSocialProvider = '';
      cloudSocialAuthInbox.consume();
      void this.connection.completeCloudSocialSignIn(provider, uri).then((): void => {
        this.cloudEntry = false;
        this.cloudOtpSent = false;
        this.cloudOtp = '';
      }).catch((): void => {});
    });
  }

  aboutToDisappear(): void {
    this.stopCloudWakeTimer();
    this.stopCloudResendTimer();
    this.unsubscribeCloudOAuth?.();
    this.unsubscribeCloudOAuth = undefined;
  }

  private stopCloudResendTimer(): void {
    if (this.cloudResendTimerId !== -1) {
      clearInterval(this.cloudResendTimerId);
      this.cloudResendTimerId = -1;
    }
  }

  private startCloudResendCooldown(): void {
    this.stopCloudResendTimer();
    this.cloudResendSec = 60;
    this.cloudResendTimerId = setInterval((): void => {
      if (this.cloudResendSec <= 1) {
        this.cloudResendSec = 0;
        this.stopCloudResendTimer();
      } else {
        this.cloudResendSec--;
      }
    }, 1000);
  }

  @Computed get cloudBannerTopOffset(): number {
    const topInsetVp = this.layout.systemTopInsetPx > 0
      ? this.getUIContext().px2vp(this.layout.systemTopInsetPx)
      : 38;
    return Math.round(topInsetVp) + 56;
  }

  private stopCloudWakeTimer(): void {
    if (this.cloudWakeTimerId !== -1) {
      clearInterval(this.cloudWakeTimerId);
      this.cloudWakeTimerId = -1;
    }
  }

  private syncCloudWakeTimer(): void {
    if (this.cloudRuntime.isWaking) {
      const startedAt = this.cloudRuntime.wakeStartedAtMs > 0 ? this.cloudRuntime.wakeStartedAtMs : Date.now();
      this.cloudWakeElapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      if (this.cloudWakeTimerId === -1) {
        this.cloudWakeTimerId = setInterval((): void => {
          const base = this.cloudRuntime.wakeStartedAtMs > 0 ? this.cloudRuntime.wakeStartedAtMs : startedAt;
          this.cloudWakeElapsedSec = Math.max(0, Math.floor((Date.now() - base) / 1000));
        }, 1000);
      }
    } else {
      this.stopCloudWakeTimer();
      this.cloudWakeElapsedSec = 0;
    }
  }

  @Monitor('cloudRuntime.isWaking')
  onCloudWakingChanged(): void {
    this.syncCloudWakeTimer();
    if (this.wasCloudWaking && !this.cloudRuntime.isWaking && this.connection.connected) {
      realtimeClient.onAppForegroundChanged(true);
    }
    this.wasCloudWaking = this.cloudRuntime.isWaking;
  }

  private async restoreConnection(): Promise<void> {
    await this.connection.restore();
    this.music.setGateway(this.connection.activeGatewayId);
    this.music.consumeOpenRequest();
  }
  @Monitor('connection.activeGatewayId')
  onGatewayChanged(): void {
    this.music.setGateway(this.connection.activeGatewayId);
    this.browserLive.resetForGatewaySwitch();
  }

  @Monitor('music.openRevision')
  onOpenMusic(): void { if (!this.connection.busy) this.music.consumeOpenRequest(); }

  @Monitor('connection.gatewayPage', 'connection.gatewayAddMode')
  onGatewayPageChanged(): void {
    if (this.connection.gatewayPage === 'add') {
      this.invitation = '';
      this.cloudOtpSent = false;
      this.cloudOtp = '';
      this.pendingSocialProvider = '';
      this.stopCloudResendTimer();
      this.cloudResendSec = 0;
      this.showHelp = false;
      const mode = this.connection.gatewayAddMode;
      this.cloudEntry = mode === 'cloud';
      this.manualEntry = mode === 'paste-link';
      this.selfHostedEntry = mode === 'self-hosted' || mode === 'scan';
      if (mode === 'cloud') {
        void this.loadCloudProviders();
      } else if (mode === 'scan') {
        void this.scan();
      }
    }
  }

  @Monitor('connection.accountSettingsTrigger')
  onAccountSettingsTriggered(): void {
    if (this.connection.accountSettingsTrigger > 0 && !this.connection.connected) {
      this.settingsSection = 'account';
      this.showSettings = true;
    }
  }

  private async loadCloudProviders(): Promise<void> {
    try {
      this.cloudProviders = await this.connection.fetchCloudAuthProviders();
    } catch (_) {
      this.cloudProviders = ['google', 'github'];
    }
  }

  private async launchSocialOAuth(provider: string): Promise<void> {
    if (this.connection.busy) return;
    try {
      const authUrl = await this.connection.startCloudSocialSignIn(provider);
      this.pendingSocialProvider = provider;
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (context) {
        await context.openLink(authUrl, { appLinkingOnly: false });
      }
    } catch (_) {
      this.pendingSocialProvider = '';
    }
  }

  private hasCloudProfile(): boolean {
    return this.connection.profiles.some((p): boolean => p.kind === 'cloud');
  }
  onBackPress(): boolean {
    if (this.browserLive.displayMode === 'takeover') { void this.browserLive.pauseTakeover('watch'); return true; }
    if (this.browserLive.displayMode === 'watch') { this.browserLive.minimizeToPip(); return true; }
    if (this.call.phase !== 'idle' && this.call.expanded) { this.call.expanded = false; return true; }
    if (this.music.expanded) { this.music.expanded = false; return true; }
    if (this.connection.gatewayPage !== 'hidden') { this.backFromGatewayFlow(); return true; }
    if (!this.connection.connected && this.showSettings) { this.backFromSettings(); return true; }
    if (!this.connection.connected && !this.connection.busy && (this.manualEntry || this.cloudEntry || this.selfHostedEntry || this.showHelp)) {
      this.closeSecondary(); return true;
    }
    if (this.connection.connected && layoutState.handleBackPress) {
      return layoutState.handleBackPress();
    }
    if (layoutState.dismissChatOverlay?.()) return true;
    return layoutState.dismissSidebar?.() ?? false;
  }

  private backFromSettings(): void {
    if (this.settingsSection) this.settingsSection = ''; else this.showSettings = false;
  }

  private backFromGatewayFlow(): void {
    if (this.connection.busy || this.scanning) return;
    this.pendingSocialProvider = '';
    if (this.connection.gatewayPage === 'add') {
      if (this.cloudEntry && this.cloudOtpSent) {
        this.cloudOtpSent = false;
        this.cloudOtp = '';
        this.stopCloudResendTimer();
        this.cloudResendSec = 0;
        this.connection.errorMessage = '';
      } else if (this.manualEntry || this.showHelp) {
        if (this.connection.gatewayAddMode === 'paste-link') {
          void this.connection.cancel();
        } else {
          this.invitationEditor.stopEditing();
          this.manualEntry = false;
          this.showHelp = false;
          this.connection.errorMessage = '';
        }
      } else {
        void this.connection.cancel();
      }
    } else {
      this.connection.closeGateways();
    }
  }

  private closeSecondary(): void {
    this.invitationEditor.stopEditing();
    this.pendingSocialProvider = '';
    if (this.cloudEntry && this.cloudOtpSent) {
      this.cloudOtpSent = false;
      this.cloudOtp = '';
      this.stopCloudResendTimer();
      this.cloudResendSec = 0;
      this.connection.errorMessage = '';
      return;
    }
    if (this.manualEntry || this.showHelp) {
      this.manualEntry = false;
      this.showHelp = false;
      this.connection.errorMessage = '';
      return;
    }
    this.cloudEntry = false;
    this.selfHostedEntry = false;
    this.cloudOtpSent = false;
    this.cloudOtp = '';
    this.stopCloudResendTimer();
    this.cloudResendSec = 0;
    this.connection.errorMessage = '';
  }

  private errorText(): Resource | string {
    const error = this.connection.errorMessage;
    if (error.includes('SOCIAL_UNAVAILABLE')) return $r('app.string.cloud_auth_social_unavailable');
    if (error.includes('EXPIRED')) return $r('app.string.pair_error_expired');
    if (error.includes('REJECTED')) return $r('app.string.pair_error_rejected');
    if (error.includes('IDENTITY') || error.includes('SIGNATURE')) return $r('app.string.pair_error_identity');
    if (error.includes('INVITATION') || error.includes('INVALID_URL') || error.includes('INVALID_ORIGIN')) return $r('app.string.pair_error_link');
    if (error.includes('SCAN') || error.includes('PERMISSION')) return $r('app.string.pair_error_camera');
    if (this.cloudEntry && error.trim().length > 0) return error;
    return $r('app.string.pair_error_retry');
  }

  private async scan(): Promise<void> {
    if (this.scanning || this.connection.busy) return;
    if (!canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) { this.connection.errorMessage = 'SCAN_UNAVAILABLE'; return; }
    this.scanning = true; this.connection.errorMessage = ''; this.invitationEditor.stopEditing();
    try {
      const context = this.getUIContext().getHostContext();
      if (!context) return;
      const options: scanBarcode.ScanOptions = { scanTypes: [scanCore.ScanType.QR_CODE], enableMultiMode: false, enableAlbum: true };
      const result = await new Promise<scanBarcode.ScanResult>((resolve, reject): void => {
        scanBarcode.startScanForResult(context, options, (error: BusinessError, value: scanBarcode.ScanResult): void => {
          if (error) reject(error); else resolve(value);
        });
      });
      readMobilePairingInvitation(result.originalValue, Date.now());
      this.invitation = result.originalValue;
      // Pairing credentials must not appear in logs or toasts.
      await this.connection.connect(this.invitation);
    } catch (error) {
      if ((error as BusinessError).code !== 1000500002) this.connection.errorMessage = (error as Error).message;
    } finally { this.scanning = false; }
  }

  @Builder
  connectionHeader() {
    Row({ space: 10 }) {
      if (this.manualEntry || this.cloudEntry || this.selfHostedEntry || this.showHelp || this.connection.gatewayPage === 'add') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('pairing-back').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .clickEffect(xopcClickEffect())
          .enabled(!this.connection.busy).accessibilityText($r('app.string.back')).onClick((): void => {
            if (this.connection.gatewayPage === 'add') this.backFromGatewayFlow(); else this.closeSecondary();
          })
      } else {
        Image($r('app.media.brand_logo')).width(30).height(30).objectFit(ImageFit.Contain).accessibilityText('xopc')
        Text('xopc').fontSize(21).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
      }
      Blank().layoutWeight(1)
      if (this.connection.gatewayPage !== 'add' && !this.cloudEntry && !this.selfHostedEntry && !this.manualEntry && !this.showHelp) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.slider_horizontal_2')).fontSize(22).fontColor([this.colors.secondary])
        }.id('open-settings').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.settings')).enabled(!this.connection.busy && !this.scanning)
          .onClick((): void => { this.invitationEditor.stopEditing(); this.showSettings = true; })
      }
    }.width('100%').height(56).padding({ left: 20, right: 16 })
  }

  @Builder
  welcomeSplitContent() {
    Column({ space: 12 }) {
      Column({ space: 10 }) {
        Text($r('app.string.onboarding_welcome_title'))
          .id('connect-title').fontSize(30).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
        Text($r('app.string.onboarding_welcome_subtitle'))
          .fontSize(15).lineHeight(23).fontColor(this.colors.secondary).width('100%')
      }.width('100%').padding({ top: 20, bottom: 16 }).alignItems(HorizontalAlign.Start)

      // Primary Cloud Card
      Column({ space: 16 }) {
        Row({ space: 13 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.cloud')).fontSize(20).fontColor([this.colors.accent])
          }.width(40).height(40).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(12))
          Column({ space: 4 }) {
            Row({ space: 6 }) {
              Text('XOPC Cloud').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text($r('app.string.onboarding_recommended_badge')).fontSize(11).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent).padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.colors.accentSoft).borderRadius(999)
            }
            Text($r('app.string.onboarding_cloud_card_desc'))
              .fontSize(13).lineHeight(20).fontColor(this.colors.secondary).width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Top)

        Button($r('app.string.onboarding_cloud_cta'))
          .id('pairing-cloud').height(48).width('100%').fontSize(16).fontWeight(FontWeight.Medium)
          .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.scanning)
          .onClick((): void => {
            this.cloudEntry = true;
            this.selfHostedEntry = false;
            this.connection.errorMessage = '';
            void this.loadCloudProviders();
          })
      }.width('100%').padding(18).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)

      // Secondary Self-Hosted Card
      Button({ type: ButtonType.Normal }) {
        Row({ space: 13 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.computer')).fontSize(20).fontColor([this.colors.foreground])
          }.width(40).height(40).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(12))
          Column({ space: 3 }) {
            Text($r('app.string.onboarding_self_hosted_title'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text($r('app.string.onboarding_self_hosted_subtitle'))
              .fontSize(12).lineHeight(18).fontColor(this.colors.secondary).maxLines(2)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
        }.width('100%').padding(18)
      }.id('welcome-self-hosted-card').width('100%').padding(0)
        .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20)).clipShape(this.colors.cornerClip(20))
        .clickEffect(xopcClickEffect()).enabled(!this.scanning)
        .onClick((): void => {
          this.selfHostedEntry = true;
          this.cloudEntry = false;
          this.connection.errorMessage = '';
        })

      Blank().layoutWeight(1)
      Text($r('app.string.onboarding_legal_footer'))
        .fontSize(12).fontColor(this.colors.tertiary).textAlign(TextAlign.Center)
        .width('100%').padding({ top: 24, bottom: 20 })
    }.width('100%').constraintSize({ minHeight: this.contentHeight })
  }

  @Builder
  connectionIntro() {
    Column({ space: 16 }) {
      Text((this.connection.busy && !this.cloudEntry) ? (this.connection.confirmationCode ? $r('app.string.pair_waiting') : $r('app.string.pair_connecting'))
        : this.showHelp ? $r('app.string.pair_help_title')
          : this.cloudEntry ? (this.cloudOtpSent ? $r('app.string.cloud_otp_title') : $r('app.string.cloud_signin_title'))
            : this.manualEntry ? $r('app.string.pair_manual_title')
              : $r('app.string.pair_title'))
        .id('connect-title').fontSize(30).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
      Text((this.connection.busy && !this.cloudEntry) ? (this.connection.confirmationCode ? $r('app.string.pair_approve_hint') : $r('app.string.pair_connecting_hint'))
        : this.showHelp ? $r('app.string.pair_help_steps')
          : this.cloudEntry ? (this.cloudOtpSent ? $r('app.string.cloud_otp_sent_subtitle', this.cloudEmail.trim()) : $r('app.string.cloud_signin_hint'))
            : this.manualEntry ? $r('app.string.pair_manual_hint')
              : $r('app.string.pair_hint'))
        .fontSize(15).lineHeight(24).fontColor(this.colors.secondary).width('100%')
      if (this.connection.confirmationCode) {
        Column({ space: 12 }) {
          Text(this.connection.confirmationCode).id('pairing-confirmation-code').fontSize(40).fontWeight(FontWeight.Medium)
            .letterSpacing(6).fontColor(this.colors.foreground)
          Text($r('app.string.pair_compare')).fontSize(13).lineHeight(20).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
        }.width('100%').padding(24).margin({ top: 16 }).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
      }
      if (!this.cloudEntry && !this.manualEntry && !this.showHelp && !this.connection.busy && this.hasCloudProfile()) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.info_circle')).fontSize(16).fontColor([this.colors.accent])
          Text($r('app.string.pair_cloud_companion_callout'))
            .fontSize(13).lineHeight(19).fontColor(this.colors.accent).layoutWeight(1)
        }.width('100%').padding(13).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accentSoft)
          .alignItems(VerticalAlign.Top)
      }
      if (this.cloudEntry) {
        Column({ space: 14 }) {
          if (!this.cloudOtpSent && this.cloudProviders.length > 0) {
            Row({ space: 8 }) {
              ForEach(this.cloudProviders, (provider: string) => {
                Button({ type: ButtonType.Normal }) {
                  Text(provider === 'google' ? 'Google' : 'GitHub')
                    .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                }.id('cloud-oauth-' + provider).layoutWeight(1).height(48)
                  .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
                  .clipShape(this.colors.cornerClip(14)).clickEffect(xopcClickEffect())
                  .enabled(!this.connection.busy)
                  .onClick((): void => { void this.launchSocialOAuth(provider); })
              }, (provider: string): string => provider)
            }.width('100%')
            Row({ space: 10 }) {
              Row().height(0.5).layoutWeight(1).backgroundColor(this.colors.border)
              Text($r('app.string.cloud_or_email')).fontSize(12).fontColor(this.colors.tertiary)
              Row().height(0.5).layoutWeight(1).backgroundColor(this.colors.border)
            }.width('100%')
          }
          if (!this.cloudOtpSent) {
            TextInput({ text: this.cloudEmail, placeholder: $r('app.string.cloud_email_placeholder') })
              .id('cloud-email-input').width('100%').height(48).fontSize(15).padding({ left: 14, right: 14 })
              .type(InputType.Email).enabled(!this.connection.busy)
              .backgroundColor(this.colors.input).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
              .borderRadius(this.colors.corner(13))
              .onChange((text: string): void => { this.cloudEmail = text; this.connection.errorMessage = ''; })
            Button($r('app.string.cloud_send_otp')).id('cloud-send-otp').height(48).width('100%').fontSize(16)
              .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .enabled(!this.connection.busy && this.cloudEmail.trim().includes('@'))
              .onClick((): void => {
                this.pendingSocialProvider = '';
                void this.connection.sendCloudOtp(this.cloudEmail.trim()).then((): void => {
                  this.cloudOtpSent = true;
                  this.startCloudResendCooldown();
                }).catch((): void => {});
              })
          } else {
            TextInput({ text: this.cloudOtp, placeholder: $r('app.string.cloud_otp_placeholder') })
              .id('cloud-otp-input').width('100%').height(48).fontSize(17).padding({ left: 14, right: 14 })
              .type(InputType.Number).maxLength(6).textAlign(TextAlign.Center).enabled(!this.connection.busy)
              .backgroundColor(this.colors.input).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
              .borderRadius(this.colors.corner(13))
              .onChange((text: string): void => { this.cloudOtp = text.replace(/[^0-9]/g, '').slice(0, 6); this.connection.errorMessage = ''; })
            Button($r('app.string.cloud_verify_and_start')).id('cloud-verify-otp').height(48).width('100%').fontSize(16)
              .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .enabled(!this.connection.busy && this.cloudOtp.trim().length >= 6)
              .onClick((): void => {
                this.pendingSocialProvider = '';
                void this.connection.signInCloudWithOtp(this.cloudEmail.trim(), this.cloudOtp.trim()).then((): void => {
                  this.cloudEntry = false; this.cloudOtpSent = false; this.cloudOtp = '';
                  this.stopCloudResendTimer(); this.cloudResendSec = 0;
                }).catch((): void => {});
              })
            Row() {
              Button($r('app.string.cloud_change_email'), { type: ButtonType.Normal })
                .height(40).backgroundColor(Color.Transparent).fontColor(this.colors.secondary).fontSize(14)
                .enabled(!this.connection.busy)
                .onClick((): void => {
                  this.cloudOtpSent = false; this.cloudOtp = '';
                  this.stopCloudResendTimer(); this.cloudResendSec = 0;
                  this.connection.errorMessage = '';
                })
              Blank().layoutWeight(1)
              Button(this.cloudResendSec > 0 ? $r('app.string.cloud_resend_in', this.cloudResendSec) : $r('app.string.cloud_resend_code'),
                { type: ButtonType.Normal })
                .id('cloud-resend-otp').height(40).backgroundColor(Color.Transparent)
                .fontColor(this.cloudResendSec > 0 ? this.colors.tertiary : this.colors.accent).fontSize(14)
                .enabled(!this.connection.busy && this.cloudResendSec === 0)
                .onClick((): void => {
                  void this.connection.sendCloudOtp(this.cloudEmail.trim()).then((): void => {
                    this.startCloudResendCooldown();
                  }).catch((): void => {});
                })
            }.width('100%')
          }
        }.width('100%').padding(18).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
        Text($r('app.string.cloud_companion_footnote'))
          .fontSize(12).lineHeight(18).fontColor(this.colors.tertiary).width('100%').padding({ left: 4, right: 4 })
      }
      if (this.manualEntry && !this.connection.busy) {
        TextArea({ text: this.invitation, placeholder: $r('app.string.invitation_hint'), controller: this.invitationEditor })
          .id('pairing-link').width('100%').height(112).fontSize(15).padding(16)
          .backgroundColor(this.colors.input).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
          .borderRadius(this.colors.corner(16))
          .onChange((text: string): void => { this.invitation = text; this.connection.errorMessage = ''; })
      }
      if (this.connection.errorMessage) {
        Text(this.errorText()).id('pairing-error').fontSize(14).lineHeight(22).width('100%')
          .fontColor(this.colors.danger).padding({ top: 4 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 24, bottom: 24 })
  }

  @Builder
  connectionActions() {
    Column({ space: 6 }) {
      if (this.connection.busy && !this.cloudEntry) {
        Button($r('app.string.cancel')).id('pairing-cancel').height(48).width('100%')
          .backgroundColor(this.colors.input).fontColor(this.colors.secondary).onClick((): void => { this.connection.cancel(); })
      } else if (this.showHelp) {
        Button($r('app.string.pair_ready')).height(48).width('100%').fontSize(16)
          .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .onClick((): void => { this.closeSecondary(); })
      } else if (this.cloudEntry) {
        Blank().height(12)
      } else if (this.manualEntry) {
        Button($r('app.string.connect')).id('pairing-connect').height(48).width('100%').fontSize(16)
          .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(this.invitation.trim().length > 0)
          .onClick((): void => { this.invitationEditor.stopEditing(); this.connection.connect(this.invitation); })
      } else {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.qrcode')).fontSize(20).fontColor([this.colors.onAccent])
            Text($r('app.string.pair_scan')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.onAccent)
          }.justifyContent(FlexAlign.Center).width('100%')
        }.id('pairing-scan').height(48).width('100%').borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14))
          .backgroundColor(this.colors.accent).enabled(!this.scanning).accessibilityText($r('app.string.pair_scan'))
          .onClick((): void => { this.scan(); })
        Button($r('app.string.pair_manual')).id('pairing-manual').height(44).width('100%').fontSize(15)
          .backgroundColor(Color.Transparent).fontColor(this.colors.accent).enabled(!this.scanning)
          .onClick((): void => { this.manualEntry = true; this.connection.errorMessage = ''; })
        Button($r('app.string.pair_help')).id('pairing-help').height(40).width('100%').fontSize(14)
          .backgroundColor(Color.Transparent).fontColor(this.colors.secondary).enabled(!this.scanning)
          .onClick((): void => { this.showHelp = true; this.connection.errorMessage = ''; })
        Text($r('app.string.pair_requirement')).fontSize(12).fontColor(this.colors.tertiary).textAlign(TextAlign.Center)
          .width('100%').margin({ top: 10 })
      }
    }.width('100%').padding({ bottom: 24 })
  }

  @Builder
  pairingContent() {
    this.connectionHeader()
    Scroll() {
      if (!this.connection.busy && this.connection.gatewayPage !== 'add' && !this.cloudEntry && !this.selfHostedEntry && !this.manualEntry && !this.showHelp) {
        Column() {
          this.welcomeSplitContent()
        }.width('100%').padding({ left: 20, right: 20 })
      } else {
        Column() {
          this.connectionIntro()
          this.connectionActions()
        }.width('100%').constraintSize({ minHeight: this.contentHeight }).justifyContent(FlexAlign.SpaceBetween)
          .padding({ left: 20, right: 20 })
      }
    }.width('100%').layoutWeight(1).scrollBar(BarState.Off)
      .onAreaChange((_previous: Area, current: Area): void => { this.contentHeight = Number(current.height); })
  }

  @Builder
  gatewayFlow() {
    Column() {
      if (this.connection.gatewayPage === 'add') {
        this.pairingContent()
      } else {
        XopcGatewayProfilesView()
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  musicPlayerSheet() {
    XopcMusicPlayerView()
  }

  build() {
    WithTheme({ theme: this.preferences.customTheme(), colorMode: this.preferences.themeColorMode() }) {
    Stack({ alignContent: Alignment.TopStart }) {
    Column() {
      if (this.connection.connected && this.cloudRuntime.inviteRequired) {
        Column({ space: 16 }) {
          Row() {
            Text('XOPC Cloud').fontSize(18).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Blank().layoutWeight(1)
            Button($r('app.string.cloud_sign_out'), { type: ButtonType.Normal })
              .id('cloud-invite-sign-out').height(34).padding({ left: 12, right: 12 }).fontSize(13)
              .backgroundColor(this.colors.panel).fontColor(this.colors.secondary).borderRadius(999)
              .onClick((): void => { void this.connection.remove(this.connection.activeGatewayId); })
          }.width('100%').height(52)
          if (this.cloudRuntime.email) {
            Text(this.cloudRuntime.email).fontSize(13).fontColor(this.colors.secondary).width('100%')
          }
          Column({ space: 10 }) {
            Text(this.cloudRuntime.accessRevoked ? $r('app.string.cloud_access_revoked_title') : $r('app.string.cloud_invite_required_title'))
              .fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
            Text(this.cloudRuntime.accessRevoked ? $r('app.string.cloud_access_revoked_hint') : $r('app.string.cloud_invite_required_hint'))
              .fontSize(14).lineHeight(22).fontColor(this.colors.secondary)
            if (!this.cloudRuntime.accessRevoked) {
              Row({ space: 8 }) {
                TextInput({ placeholder: 'XOPC-XXXX-XXXX', text: this.cloudInviteCode })
                  .id('cloud-invite-code-field').layoutWeight(1).height(44).fontSize(14)
                  .onChange((val: string): void => { this.cloudInviteCode = val.toUpperCase(); this.cloudInviteError = ''; })
                Button($r('app.string.cloud_invite_redeem'), { type: ButtonType.Normal })
                  .id('cloud-invite-redeem-button').height(44).padding({ left: 16, right: 16 }).fontSize(14)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(!this.connection.busy && this.cloudInviteCode.trim().length > 0)
                  .onClick((): void => {
                    void this.connection.redeemCloudInvite(this.cloudInviteCode)
                      .then((): void => { this.cloudInviteCode = ''; this.cloudInviteError = ''; })
                      .catch((err: Error): void => { this.cloudInviteError = err.message; });
                  })
              }.width('100%')
              Row({ space: 10 }) {
                if (this.cloudRuntime.waitlistStatus === 'pending') {
                  Text($r('app.string.cloud_waitlist_pending')).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1)
                  Button($r('app.string.cloud_waitlist_check'), { type: ButtonType.Normal })
                    .height(34).fontSize(13).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
                    .onClick((): void => { void this.connection.refreshCloudBootstrap(); })
                } else {
                  Button($r('app.string.cloud_waitlist_join'), { type: ButtonType.Normal })
                    .height(34).fontSize(13).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
                    .enabled(!this.connection.busy)
                    .onClick((): void => {
                      void this.connection.joinCloudWaitlist()
                        .catch((err: Error): void => { this.cloudInviteError = err.message; });
                    })
                }
              }.width('100%')
            }
            if (this.cloudInviteError) {
              Text(this.cloudInviteError).fontSize(13).fontColor(this.colors.danger)
            }
          }.id('cloud-invite-gate')
            .width('100%').alignItems(HorizontalAlign.Start)
            .padding(18).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
        }.width('100%').height('100%').padding({ left: 20, right: 20, top: this.cloudBannerTopOffset - 40 })
      } else if (this.connection.connected) {
        ForEach([this.connection.activeGatewayId], (gatewayId: string): void => {
          XopcHomeView({ gatewayId, openSettingsOnMount: this.connection.gatewayPage !== 'hidden' })
        }, (gatewayId: string): string => gatewayId)
      } else if (this.showSettings) {
        XopcSettingsView({ section: this.settingsSection, onExit: (): void => { this.backFromSettings(); },
          onOpenSection: (section: string): void => { this.settingsSection = section; } })
      } else if (this.connection.gatewayPage !== 'add') {
        this.pairingContent()
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .bindSheet(this.music.expanded, this.musicPlayerSheet, xopcSheetOptions('large', {
        height: '88%',
        backgroundColor: this.colors.chat.canvas,
        onDisappear: (): void => { this.music.closePreview(); },
      }))
    if (this.connection.connected && (this.cloudRuntime.inviteRequired || this.cloudRuntime.insufficientCredits || this.cloudRuntime.isWaking)) {
      Column() {
        if (this.cloudRuntime.inviteRequired) {
          Column({ space: 8 }) {
            Text(this.cloudRuntime.accessRevoked ? $r('app.string.cloud_access_revoked_title') : $r('app.string.cloud_invite_required_title'))
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text(this.cloudRuntime.accessRevoked ? $r('app.string.cloud_access_revoked_hint') : $r('app.string.cloud_invite_required_hint'))
              .fontSize(12).fontColor(this.colors.secondary)
            if (!this.cloudRuntime.accessRevoked) {
              Row({ space: 8 }) {
                TextInput({ placeholder: 'XOPC-XXXX-XXXX', text: this.cloudInviteCode })
                  .layoutWeight(1).height(38).fontSize(13)
                  .onChange((val: string): void => { this.cloudInviteCode = val.toUpperCase(); this.cloudInviteError = ''; })
                Button($r('app.string.cloud_invite_redeem'), { type: ButtonType.Normal })
                  .height(38).padding({ left: 14, right: 14 }).fontSize(13)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(!this.connection.busy && this.cloudInviteCode.trim().length > 0)
                  .onClick((): void => {
                    void this.connection.redeemCloudInvite(this.cloudInviteCode)
                      .then((): void => { this.cloudInviteCode = ''; this.cloudInviteError = ''; })
                      .catch((err: Error): void => { this.cloudInviteError = err.message; });
                  })
              }.width('100%')
              Row({ space: 10 }) {
                if (this.cloudRuntime.waitlistStatus === 'pending') {
                  Text($r('app.string.cloud_waitlist_pending')).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
                  Button($r('app.string.cloud_waitlist_check'), { type: ButtonType.Normal })
                    .height(32).fontSize(12).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
                    .onClick((): void => { void this.connection.refreshCloudBootstrap(); })
                } else {
                  Button($r('app.string.cloud_waitlist_join'), { type: ButtonType.Normal })
                    .height(32).fontSize(12).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
                    .enabled(!this.connection.busy)
                    .onClick((): void => {
                      void this.connection.joinCloudWaitlist()
                        .catch((err: Error): void => { this.cloudInviteError = err.message; });
                    })
                }
              }.width('100%')
            }
            if (this.cloudInviteError) {
              Text(this.cloudInviteError).fontSize(12).fontColor(this.colors.danger)
            }
          }.id('cloud-invite-banner')
            .width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(14))
        } else if (this.cloudRuntime.insufficientCredits) {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text($r('app.string.cloud_credits_exhausted_title'))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.danger)
              Text($r('app.string.cloud_credits_exhausted_hint'))
                .fontSize(12).fontColor(this.colors.secondary).maxLines(2)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Button($r('app.string.cloud_open_console'), { type: ButtonType.Normal })
              .height(34).padding({ left: 10, right: 10 }).fontSize(12)
              .backgroundColor(Color.Transparent).fontColor(this.colors.accent)
              .onClick((): void => {
                const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
                void ctx?.openLink(CLOUD_CONSOLE_BILLING_URL, { appLinkingOnly: false }).catch((): void => {});
              })
          }.id('cloud-credits-banner')
            .width('100%').padding({ left: 14, right: 8, top: 9, bottom: 9 })
            .backgroundColor(this.colors.dangerSoft)
            .borderRadius(this.colors.corner(14))
        } else if (this.cloudRuntime.isWaking) {
          Row({ space: 8 }) {
            LoadingProgress().width(14).height(14).color(this.colors.accent)
            Text($r('app.string.cloud_waking_title'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).maxLines(1)
            if (this.cloudWakeElapsedSec >= 2) {
              Text(`· ${this.cloudWakeElapsedSec}s`)
                .fontSize(12).fontWeight(FontWeight.Regular).fontColor(this.colors.secondary).maxLines(1)
            }
          }.id('cloud-waking-banner')
            .padding({ left: 14, right: 14, top: 7, bottom: 7 })
            .backgroundColor(this.colors.panel)
            .borderRadius(999)
        }
      }.width('100%')
        .alignItems(HorizontalAlign.Center)
        .padding({ left: 16, right: 16, top: this.cloudBannerTopOffset })
        .hitTestBehavior(HitTestMode.Transparent)
    }
    XopcVoiceCallView({ call: this.call, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight })
    XopcBrowserLiveHost({ live: this.browserLive, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight })
    BrowserAssistanceVaultSheet({ live: this.browserLive })
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .bindContentCover(this.connection.gatewayPage !== 'hidden', this.gatewayFlow, {
        enableSafeArea: true,
        onWillDismiss: (_action: DismissContentCoverAction): void => { this.backFromGatewayFlow(); }
      })
      .onAreaChange((_previous: Area, current: Area): void => {
        this.viewportWidth = Number(current.width); this.viewportHeight = Number(current.height);
      })
    }
  }
}
