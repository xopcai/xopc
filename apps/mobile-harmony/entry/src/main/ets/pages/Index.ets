import { XOPC_ICON_HEADER, xopcBackIcon } from '../common/designTokens';
import { xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { connectionModel, XopcConnectionViewModel } from '../viewmodel/connectionViewModel';
import { XopcGatewayProfilesView } from '../view/GatewayProfilesView';
import { XopcHomeView } from '../view/HomeView';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { readMobilePairingInvitation } from '../common/protocol';
import { decodePairingQrFromImageUri, pickLocalPairingQrImageUri } from '../service/pairingQrImage';
import { XopcSettingsView } from '../view/SettingsView';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { voiceCall, XopcVoiceCall } from '../service/voiceCall';
import { XopcVoiceCallView } from '../view/VoiceCallView';
import { appSettings, XopcSettings } from '../service/settings';
import { generatedMusicPlayback, XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicPlayerView } from '../view/MusicPlaybackView';
import { browserLiveController, XopcBrowserLiveController } from '../service/browserLiveAccess';
import { XopcBrowserLiveHost } from '../view/BrowserLiveHost';
import { computerTakeover, XopcComputerTakeover } from '../service/computerTakeover';
import { XopcComputerTakeoverView } from '../view/ComputerTakeoverView';

@Entry
@ComponentV2
struct XopcIndex {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local invitation: string = '';
  @Local connection: XopcConnectionViewModel = connectionModel;
  @Local showSettings: boolean = false;
  @Local settingsSection: string = '';
  @Local manualEntry: boolean = false;
  @Local showHelp: boolean = false;
  @Local scanning: boolean = false;
  @Local scanningImage: boolean = false;
  @Local contentHeight: number = 0;
  @Local viewportWidth: number = 0;
  @Local viewportHeight: number = 0;
  @Local call: XopcVoiceCall = voiceCall;
  @Local music: XopcGeneratedMusicPlayback = generatedMusicPlayback;
  @Local browserLive: XopcBrowserLiveController = browserLiveController;
  @Local desktopTakeover: XopcComputerTakeover = computerTakeover;
  @Local layout: XopcLayoutState = layoutState;
  @Local preferences: XopcSettings = appSettings;
  private invitationEditor: TextAreaController = new TextAreaController();

  aboutToAppear(): void { this.restoreConnection(); }

  private async restoreConnection(): Promise<void> {
    await this.connection.restore();
    this.music.setGateway(this.connection.activeGatewayId);
    this.music.consumeOpenRequest();
  }
  @Monitor('layout.foreground')
  onForegroundChanged(): void {
    if (!this.layout.foreground && this.desktopTakeover.phase !== 'hidden') this.desktopTakeover.close();
  }

  @Monitor('connection.activeGatewayId')
  onGatewayChanged(): void {
    this.music.setGateway(this.connection.activeGatewayId);
    this.browserLive.resetForGatewaySwitch();
    this.desktopTakeover.observe('');
    this.desktopTakeover.close();
  }

  @Monitor('music.openRevision')
  onOpenMusic(): void { if (!this.connection.busy) this.music.consumeOpenRequest(); }

  @Monitor('connection.gatewayPage')
  onGatewayPageChanged(): void {
    if (this.connection.gatewayPage === 'add') {
      this.invitation = ''; this.manualEntry = false; this.showHelp = false;
    }
  }
  onBackPress(): boolean {
    if (this.desktopTakeover.phase !== 'hidden') { this.desktopTakeover.close(); return true; }
    if (this.browserLive.displayMode === 'takeover') { void this.browserLive.pauseTakeover('watch'); return true; }
    if (this.browserLive.displayMode === 'watch') { this.browserLive.minimizeToPip(); return true; }
    if (this.call.phase !== 'idle' && this.call.expanded) { this.call.expanded = false; return true; }
    if (this.music.expanded) { this.music.expanded = false; return true; }
    if (this.connection.gatewayPage !== 'hidden') { this.backFromGatewayFlow(); return true; }
    if (!this.connection.connected && this.showSettings) { this.backFromSettings(); return true; }
    if (!this.connection.connected && !this.connection.busy && (this.manualEntry || this.showHelp)) {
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
    if (this.connection.busy || this.scanning || this.scanningImage) return;
    if (this.connection.gatewayPage === 'add') {
      if (this.manualEntry || this.showHelp) this.closeSecondary(); else void this.connection.cancel();
    } else {
      this.connection.closeGateways();
    }
  }

  private closeSecondary(): void {
    this.invitationEditor.stopEditing(); this.manualEntry = false; this.showHelp = false; this.connection.errorMessage = '';
  }

  private errorText(): Resource {
    const error = this.connection.errorMessage;
    if (error.includes('EXPIRED')) return $r('app.string.pair_error_expired');
    if (error.includes('REJECTED')) return $r('app.string.pair_error_rejected');
    if (error.includes('IDENTITY') || error.includes('SIGNATURE')) return $r('app.string.pair_error_identity');
    if (error.includes('QR_IMAGE_NOT_FOUND')) return $r('app.string.pair_error_qr_image');
    if (error.includes('INVITATION') || error.includes('INVALID_URL') || error.includes('INVALID_ORIGIN')) return $r('app.string.pair_error_link');
    if (error.includes('SCAN') || error.includes('PERMISSION')) return $r('app.string.pair_error_camera');
    return $r('app.string.pair_error_retry');
  }

  private async scan(): Promise<void> {
    if (this.scanning || this.scanningImage || this.connection.busy) return;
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

  private async scanFromLocalImage(): Promise<void> {
    if (this.scanning || this.scanningImage || this.connection.busy) return;
    this.scanningImage = true; this.connection.errorMessage = ''; this.invitationEditor.stopEditing();
    try {
      const context = this.getUIContext().getHostContext();
      if (!context) return;
      const uri = await pickLocalPairingQrImageUri(context);
      if (!uri) return;
      const decoded = await decodePairingQrFromImageUri(context, uri);
      if (!decoded) {
        this.connection.errorMessage = 'QR_IMAGE_NOT_FOUND';
        return;
      }
      readMobilePairingInvitation(decoded, Date.now());
      this.invitation = decoded;
      // Pairing credentials must not appear in logs or toasts.
      await this.connection.connect(this.invitation);
    } catch (error) {
      const code = (error as BusinessError).code;
      if (code !== 1000500002) {
        this.connection.errorMessage = (error as Error).message || 'QR_IMAGE_NOT_FOUND';
      }
    } finally { this.scanningImage = false; }
  }

  @Builder
  connectionHeader() {
    Row({ space: 10 }) {
      if (this.manualEntry || this.showHelp || this.connection.gatewayPage === 'add') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
        }.id('pairing-back').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .clickEffect(xopcClickEffect())
          .enabled(!this.connection.busy).accessibilityText($r('app.string.back')).onClick((): void => {
            if (this.connection.gatewayPage === 'add') this.backFromGatewayFlow(); else this.closeSecondary();
          })
      } else {
        Image($r('app.media.brand_logo')).width(32).height(32).objectFit(ImageFit.Contain).accessibilityText('xopc')
        Text('xopc').fontSize(22).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
      }
      Blank().layoutWeight(1)
      if (this.connection.gatewayPage !== 'add') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.slider_horizontal_2')).fontSize(22).fontColor([this.colors.secondary])
        }.id('open-settings').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.settings')).enabled(!this.connection.busy && !this.scanning && !this.scanningImage)
          .onClick((): void => { this.invitationEditor.stopEditing(); this.showSettings = true; })
      }
    }.width('100%').height(56).padding({ left: 24, right: 16 })
  }

  @Builder
  connectionIntro() {
    Column({ space: 16 }) {
      Text(this.connection.busy ? (this.connection.confirmationCode ? $r('app.string.pair_waiting') : $r('app.string.pair_connecting'))
        : this.showHelp ? $r('app.string.pair_help_title') : this.manualEntry ? $r('app.string.pair_manual_title') : $r('app.string.pair_title'))
        .id('connect-title').fontSize(32).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).width('100%')
      Text(this.connection.busy ? (this.connection.confirmationCode ? $r('app.string.pair_approve_hint') : $r('app.string.pair_connecting_hint'))
        : this.showHelp ? $r('app.string.pair_help_steps') : this.manualEntry ? $r('app.string.pair_manual_hint') : $r('app.string.pair_hint'))
        .fontSize(16).lineHeight(26).fontColor(this.colors.secondary).width('100%')
      if (this.connection.confirmationCode) {
        Column({ space: 12 }) {
          Text(this.connection.confirmationCode).id('pairing-confirmation-code').fontSize(40).fontWeight(FontWeight.Medium)
            .letterSpacing(6).fontColor(this.colors.foreground)
          Text($r('app.string.pair_compare')).fontSize(13).lineHeight(20).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
        }.width('100%').padding(24).margin({ top: 16 }).borderRadius(this.colors.corner(20)).backgroundColor(this.colors.panel)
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
          .fontColor(this.colors.danger).padding({ top: 8 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 40, bottom: 32 })
  }

  @Builder
  connectionActions() {
    Column({ space: 8 }) {
      if (this.connection.busy) {
        Button($r('app.string.cancel')).id('pairing-cancel').height(48).width('100%')
          .backgroundColor(this.colors.input).fontColor(this.colors.secondary).onClick((): void => { this.connection.cancel(); })
      } else if (this.showHelp) {
        Button($r('app.string.pair_ready')).height(52).width('100%').fontSize(16)
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).onClick((): void => { this.closeSecondary(); })
      } else if (this.manualEntry) {
        Button($r('app.string.connect')).id('pairing-connect').height(52).width('100%').fontSize(16)
          .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).enabled(this.invitation.trim().length > 0)
          .onClick((): void => { this.invitationEditor.stopEditing(); this.connection.connect(this.invitation); })
      } else {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.qrcode')).fontSize(22).fontColor([this.colors.onAccent])
            Text($r('app.string.pair_scan')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.onAccent)
          }.justifyContent(FlexAlign.Center).width('100%')
        }.id('pairing-scan').height(52).width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16)).backgroundColor(this.colors.accent)
          .enabled(!this.scanning && !this.scanningImage).accessibilityText($r('app.string.pair_scan')).onClick((): void => { this.scan(); })
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.picture')).fontSize(20).fontColor([this.colors.foreground])
            Text(this.scanningImage ? $r('app.string.pair_scanning_image') : $r('app.string.pair_scan_image'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          }.justifyContent(FlexAlign.Center).width('100%')
        }.id('pairing-scan-image').height(48).width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
          .backgroundColor(this.colors.panel)
          .enabled(!this.scanning && !this.scanningImage).accessibilityText($r('app.string.pair_scan_image'))
          .onClick((): void => { void this.scanFromLocalImage(); })
        Button($r('app.string.pair_manual')).id('pairing-manual').height(48).width('100%').fontSize(15)
          .backgroundColor(Color.Transparent).fontColor(this.colors.secondary).enabled(!this.scanning && !this.scanningImage)
          .onClick((): void => { this.manualEntry = true; this.connection.errorMessage = ''; })
        Button($r('app.string.pair_help')).id('pairing-help').height(44).width('100%').fontSize(14)
          .backgroundColor(Color.Transparent).fontColor(this.colors.tertiary).enabled(!this.scanning && !this.scanningImage)
          .onClick((): void => { this.showHelp = true; this.connection.errorMessage = ''; })
      }
      Text($r('app.string.pair_requirement')).fontSize(12).fontColor(this.colors.tertiary).textAlign(TextAlign.Center)
        .width('100%').margin({ top: 20 })
    }.width('100%').padding({ bottom: 24 })
  }

  @Builder
  pairingContent() {
    this.connectionHeader()
    Scroll() {
      Column() {
        this.connectionIntro()
        this.connectionActions()
      }.width('100%').constraintSize({ minHeight: this.contentHeight }).justifyContent(FlexAlign.SpaceBetween)
        .padding({ left: 24, right: 24 })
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
      if (this.connection.connected) {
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
    XopcVoiceCallView({ call: this.call, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight })
    XopcBrowserLiveHost({ live: this.browserLive, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight })
    if (this.desktopTakeover.phase !== 'hidden') {
      XopcComputerTakeoverView({ takeover: this.desktopTakeover })
    }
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
