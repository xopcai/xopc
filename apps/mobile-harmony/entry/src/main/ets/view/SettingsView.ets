import { XOPC_PAGE_PADDING_X } from '../common/designTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { xopcAppVersion } from '../common/appInfo';
import {
  appThemeColors,
  XopcColorScheme,
  XopcThemeColors,
  XopcThemePreview,
  xopcThemePreview,
} from '../common/themePalette';
import { appSettings, XopcSettings } from '../service/settings';
import { gatewaySession } from '../service/gatewaySession';
import { CLOUD_CONSOLE_BILLING_URL, XopcCloudCompanionDevice } from '../service/cloudAuth';
import { common } from '@kit.AbilityKit';
import { pushNotifications, XopcPushNotifications } from '../service/pushNotifications';
import { XOPC_PAGE_HEADER_HEIGHT_VP, XopcPageHeader, XopcHubRow, XopcSectionLabel } from './MobileComponents';
import { connectionModel, XopcConnectionViewModel } from '../viewmodel/connectionViewModel';
import { cloudRuntimeModel, XopcCloudRuntimeViewModel } from '../viewmodel/cloudRuntimeViewModel';
import { xopcConfirmDialog } from '../common/dialogActions';
import { XopcMobileRoute } from '../model/home';
import { XopcAssistantRecord } from '../model/assistant';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { userErrorMessage } from '../common/userError';
import { formatCacheBytes } from '../common/mobileCacheCore';
import { mobileCacheService, XopcMobileCacheService } from '../service/mobileCacheService';
import { XopcStorageSettingsView } from './StorageSettingsView';
import { XopcBrowserVaultSettingsView } from './BrowserVaultSettingsView';
import { XopcComplianceSettingsView } from './ComplianceSettingsView';
import { complianceStore, XopcComplianceStore } from '../service/complianceStore';

@ComponentV2
struct XopcPreferenceOption {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param label: ResourceStr = '';
  @Param selected: boolean = false;
  @Param optionId: string = '';
  @Event onSelect: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Normal }) {
      Row() {
        Text(this.label).fontSize(16).fontColor(this.colors.foreground).layoutWeight(1)
        if (this.selected) { SymbolGlyph($r('sys.symbol.checkmark')).fontSize(20).fontColor([this.colors.accent]) }
      }.width('100%').height(56).padding({ left: 16, right: 16 })
    }.id(this.optionId).width('100%').padding(0)
      .backgroundColor(this.selected ? this.colors.accentSoft : this.colors.panel)
      .borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14)).margin({ bottom: 8 })
      .clickEffect(xopcClickEffect())
      .accessibilitySelected(this.selected)
      .onClick(this.onSelect)
  }
}

@ComponentV2
export struct XopcSettingsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param section: string = '';
  @Param assistant: XopcAssistantRecord | null = null;
  @Param useNavigation: boolean = false;
  @Param showBottomBar: boolean = false;
  @Event onOpenSection: (section: string) => void = (_section: string): void => {};
  @Event onOpenBottomBar: () => void = (): void => {};
  @Event onExit: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local preferences: XopcSettings = appSettings;
  @Local selectedLanguage: string = '';
  @Local selectedTheme: string = 'system';
  @Local selectedScheme: XopcColorScheme = 'default';
  @Local error: string = '';
  @Local push: XopcPushNotifications = pushNotifications;
  @Local compliance: XopcComplianceStore = complianceStore;
  @Local cache: XopcMobileCacheService = mobileCacheService;
  @Local connection: XopcConnectionViewModel = connectionModel;
  @Local cloudRuntime: XopcCloudRuntimeViewModel = cloudRuntimeModel;
  @Local deletingCloudAccount: boolean = false;
  @Local refreshingCredits: boolean = false;
  @Local companionDevices: XopcCloudCompanionDevice[] = [];
  @Local loadingCompanions: boolean = false;
  @Local companionsLoadedOnce: boolean = false;
  @Local companionGuideExpanded: boolean = false;
  @Local togglingCompanionId: string = '';
  aboutToAppear(): void {
    this.selectedLanguage = this.preferences.language;
    this.selectedTheme = this.preferences.theme;
    this.selectedScheme = this.preferences.colorScheme;
    if (this.section === 'notifications') void this.push.restore();
    if (!this.section || this.section === 'compliance') void this.compliance.refresh();
    if (!this.section || this.section === 'account') {
      if (this.cloudProfile()) {
        void this.refreshCloudCredits();
        void this.refreshCompanions();
      }
      if (!this.section) {
        const context = this.getUIContext().getHostContext();
        if (context) void this.cache.refresh(context).catch((): void => {});
      }
    }
  }

  private async refreshCloudCredits(): Promise<void> {
    if (this.refreshingCredits) return;
    this.refreshingCredits = true;
    try {
      await connectionModel.refreshCloudBootstrap();
    } catch (_) {
      // Keep last known snapshot
    } finally {
      this.refreshingCredits = false;
    }
  }

  private formatCreditNumber(value: number): string {
    if (!Number.isFinite(value) || value < 0) return '—';
    const rounded = Math.round(value);
    const digits = Math.max(0, rounded).toString();
    let out = '';
    for (let i = 0; i < digits.length; i++) {
      const remaining = digits.length - i;
      if (i > 0 && remaining % 3 === 0) out += ',';
      out += digits.charAt(i);
    }
    return out;
  }

  private accountDisplayName(): string {
    const runtimeName = this.cloudRuntime.displayName.trim();
    if (runtimeName) return runtimeName;
    const profileName = (this.cloudProfile()?.name ?? '').trim();
    if (profileName && profileName !== 'XOPC Cloud') return profileName;
    const email = this.accountEmail();
    const at = email.indexOf('@');
    if (at > 0) return email.slice(0, at);
    return 'XOPC Cloud';
  }

  private accountEmail(): string {
    return (this.cloudProfile()?.cloudEmail || this.cloudRuntime.email || '').trim();
  }

  private accountInitial(): string {
    const source = this.accountDisplayName() || this.accountEmail() || 'X';
    return (source.trim().slice(0, 1) || 'X').toUpperCase();
  }

  private isCloudOnline(): boolean {
    const state = this.cloudRuntime.cellState.toLowerCase();
    return this.cloudRuntime.cellReady || state === 'online' || state === 'running';
  }

  private async openBillingConsole(): Promise<void> {
    try {
      await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(
        CLOUD_CONSOLE_BILLING_URL,
        { appLinkingOnly: false },
      );
    } catch (error) {
      this.error = (error as Error).message;
    }
  }

  private cloudProfile() {
    return this.connection.profiles.find((p): boolean => p.kind === 'cloud')
      ?? gatewaySession.savedProfiles().find((p): boolean => p.kind === 'cloud');
  }

  private fallbackSelfHostedProfile() {
    return this.connection.profiles.find((p): boolean => p.kind !== 'cloud')
      ?? gatewaySession.savedProfiles().find((p): boolean => p.kind !== 'cloud');
  }

  private async refreshCompanions(): Promise<void> {
    if (this.loadingCompanions) return;
    this.loadingCompanions = true;
    try {
      this.companionDevices = await gatewaySession.fetchCloudCompanionDevices();
    } catch (_) {
      // Keep last known snapshot
    } finally {
      this.loadingCompanions = false;
      this.companionsLoadedOnce = true;
    }
  }

  private async toggleCompanionPause(dev: XopcCloudCompanionDevice): Promise<void> {
    if (this.togglingCompanionId) return;
    this.togglingCompanionId = dev.deviceId;
    try {
      await gatewaySession.setCloudCompanionPaused(dev.deviceId, !dev.paused);
      await this.refreshCompanions();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.togglingCompanionId = '';
    }
  }

  private companionStatusText(dev: XopcCloudCompanionDevice): Resource {
    if (dev.paused) return $r('app.string.cloud_companion_status_paused');
    if (dev.screenLocked && dev.unattendedMode !== 'locked_projects_only') return $r('app.string.cloud_companion_status_locked');
    if (dev.activeToolLabel) return $r('app.string.cloud_companion_status_running');
    return $r('app.string.cloud_companion_status_online');
  }
  private languageLabel(): ResourceStr {
    return this.selectedLanguage === 'zh-CN' ? '中文' : this.selectedLanguage === 'en-US' ? 'English' : $r('app.string.system');
  }
  private themeLabel(): ResourceStr {
    return this.selectedTheme === 'dark' ? $r('app.string.dark') : this.selectedTheme === 'light' ? $r('app.string.light') : $r('app.string.system');
  }

  private sectionTitle(): ResourceStr {
    const zh = appSettings.effectiveLanguage().toLowerCase().startsWith('zh');
    switch (this.section) {
      case 'account': return $r('app.string.cloud_account_section');
      case 'about': return $r('app.string.settings_about_xopc');
      case 'language': return $r('app.string.language');
      case 'appearance': return $r('app.string.appearance');
      case 'notifications': return $r('app.string.notifications');
      case 'compliance': return zh ? '内容标识与合规' : 'Content Compliance';
      case 'storage': return $r('app.string.settings_storage_cache');
      case 'browser-vault': return $r('app.string.browser_vault_title');
      default: return $r('app.string.settings');
    }
  }

  private notificationStatus(): Resource {
    if (this.push.permissionBlocked) return $r('app.string.push_disabled');
    if (this.push.registered) return $r('app.string.push_registered');
    return this.push.enabled ? $r('app.string.push_not_registered') : $r('app.string.push_disabled');
  }

  private setPushEnabled(value: boolean): void {
    if (value) {
      void this.push.enable(this.getUIContext().getHostContext() as common.UIAbilityContext);
    } else {
      void this.push.disable();
    }
  }

  @Builder
  private notificationPreferences() {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        SymbolGlyph($r('sys.symbol.bell')).fontSize(22).fontColor([this.colors.accent])
        Column({ space: 4 }) {
          Text($r('app.string.push_title')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text($r('app.string.push_description')).fontSize(13).fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.push.busy) {
          LoadingProgress().width(26).height(26).color(this.colors.accent)
            .id('push-progress').margin({ left: 12, right: 12 }).accessibilityText($r('app.string.push_updating'))
        } else {
          Toggle({ type: ToggleType.Switch, isOn: this.push.registered && !this.push.permissionBlocked })
            .selectedColor(this.colors.accent).id('push-switch').accessibilityText($r('app.string.push_title'))
            .enabled(!!gatewaySession.currentProfile())
            .onChange((value: boolean): void => { this.setPushEnabled(value); })
        }
      }.width('100%').constraintSize({ minHeight: 48 })
      if (!this.push.busy && (this.push.permissionBlocked || this.push.error)) {
        Column({ space: 4 }) {
          Text(this.push.permissionBlocked ? $r('app.string.push_permission_required') : this.notificationError())
            .fontSize(13).fontColor(this.colors.secondary)
          Button(this.push.permissionBlocked ? $r('app.string.push_system_settings') : $r('app.string.retry'),
            { type: ButtonType.Normal })
            .height(44).padding({ left: 0, right: 16 }).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
            .id(this.push.permissionBlocked ? 'push-system-settings' : 'push-retry')
            .onClick((): void => {
              if (this.push.permissionBlocked) {
                void this.push.openSettings(this.getUIContext().getHostContext() as common.UIAbilityContext);
              } else {
                this.setPushEnabled(!this.push.retryDisable);
              }
            })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
  }

  private notificationError(): ResourceStr {
    switch (this.push.error) {
      case 'NOT_PAIRED': return $r('app.string.push_pair_required');
      case 'NOTIFICATION_PERMISSION_REQUIRED': return $r('app.string.push_permission_required');
      case 'PUSH_KIT_NOT_ENABLED': return $r('app.string.push_kit_not_enabled');
      case 'PUSH_TOKEN_UNAVAILABLE': return $r('app.string.push_token_unavailable');
      case 'PUSH_CLOUD_AUTH_REQUIRED': return $r('app.string.push_cloud_auth_required');
      case 'PUSH_PLATFORM_UNAVAILABLE': return $r('app.string.push_platform_unavailable');
      case 'PUSH_GATEWAY_UNREACHABLE': return $r('app.string.push_gateway_unreachable');
      default: return userErrorMessage(this.push.error, 'save');
    }
  }

  private async choose(language: string, theme: string, colorScheme: XopcColorScheme = this.selectedScheme,
    collapseLongMessages: boolean = this.preferences.collapseLongMessages): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext();
      if (!context) return;
      this.selectedLanguage = language;
      this.selectedTheme = theme;
      this.selectedScheme = colorScheme;
      await this.preferences.update(context, language, theme, colorScheme, collapseLongMessages);
    }
    catch (error) { this.error = (error as Error).message; }
  }

  @Builder
  schemePreviewHalf(preview: XopcThemePreview) {
    Column() {
      Column({ space: 4 }) {
        Row({ space: 4 }) {
          Row().width(7).height(7).borderRadius(4).backgroundColor(preview.accent)
          Row().height(5).layoutWeight(1).borderRadius(3).backgroundColor(preview.foreground)
        }.width('100%')
        Row().height(5).width('72%').borderRadius(3).backgroundColor(preview.muted)
      }.width('100%').padding(5).borderRadius(this.colors.corner(5)).backgroundColor(preview.panel)
    }.width('50%').height(44).padding(5).justifyContent(FlexAlign.Center).backgroundColor(preview.canvas)
  }

  @Builder
  schemeCard(scheme: XopcColorScheme, label: ResourceStr, id: string) {
    Button({ type: ButtonType.Normal }) {
      Column({ space: 8 }) {
        Row() {
          this.schemePreviewHalf(xopcThemePreview(scheme, false))
          this.schemePreviewHalf(xopcThemePreview(scheme, true))
        }.width('100%').borderRadius(this.colors.corner(8)).clip(true)
        Row() {
          Text(label).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor(this.selectedScheme === scheme ? this.colors.accent : this.colors.secondary)
            .layoutWeight(1)
          if (this.selectedScheme === scheme) {
            SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
          }
        }.width('100%')
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.id(id).width('100%').height(84).padding(8)
      .backgroundColor(this.selectedScheme === scheme ? this.colors.accentSoft : this.colors.panel)
      .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12)).clickEffect(xopcClickEffect())
      .accessibilitySelected(this.selectedScheme === scheme)
      .onClick((): void => { this.choose(this.selectedLanguage, this.selectedTheme, scheme); })
  }
  private async openAboutLink(path: string = ''): Promise<void> {
    const language = this.preferences.effectiveLanguage().startsWith('zh') ? 'zh' : 'en';
    const url = 'https://xopc.ai/' + language + path;
    try {
      await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(url, { appLinkingOnly: false });
    } catch (error) { this.error = (error as Error).message; }
  }

  @Builder
  aboutSettings() {
    Column({ space: 8 }) {
      Image($r('app.media.brand_logo')).width(64).height(64).accessibilityLevel('no')
      Text('xopc').fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
      Text(xopcAppVersion()).id('settings-about-version').fontSize(14).fontColor(this.colors.secondary)
    }.width('100%').padding({ top: 22, bottom: 28 })
    XopcHubRow({ heading: $r('app.string.settings_website'), symbol: $r('sys.symbol.link'),
      onOpen: (): void => { void this.openAboutLink(); } }).id('settings-about-website')
    XopcHubRow({ heading: $r('app.string.settings_support'), symbol: $r('sys.symbol.questionmark_circle'),
      onOpen: (): void => { void this.openAboutLink('/support'); } }).id('settings-about-support')
    XopcHubRow({ heading: $r('app.string.settings_privacy_policy'), symbol: $r('sys.symbol.lock'),
      onOpen: (): void => { void this.openAboutLink('/privacy'); } }).id('settings-about-privacy')
    XopcHubRow({ heading: $r('app.string.settings_terms'), symbol: $r('sys.symbol.doc_text'),
      onOpen: (): void => { void this.openAboutLink('/terms'); } }).id('settings-about-terms')
  }

  private async confirmSignOutCloudAccount(gatewayId: string): Promise<void> {
    const fallback = this.fallbackSelfHostedProfile();
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.cloud_sign_out_confirm_title'),
      message: fallback
        ? $r('app.string.cloud_sign_out_fallback_message', fallback.name)
        : $r('app.string.cloud_sign_out_empty_message'),
      confirmLabel: $r('app.string.cloud_sign_out'),
      destructive: true,
    });
    if (!confirmed) return;
    await connectionModel.remove(gatewayId);
    if (this.section === 'account') {
      this.onExit();
    }
  }

  private async confirmDeleteCloudAccount(gatewayId: string): Promise<void> {
    if (this.deletingCloudAccount) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.cloud_delete_account'),
      message: $r('app.string.cloud_delete_account_confirm'),
      confirmLabel: $r('app.string.cloud_delete_account'),
      destructive: true,
    });
    if (!confirmed) return;
    this.deletingCloudAccount = true;
    try {
      await connectionModel.deleteCloudAccount(gatewayId);
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.deletingCloudAccount = false;
    }
  }

  @Builder
  accountHeaderCard() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 13 }) {
        if (this.cloudProfile()) {
          Column() {
            Text(((this.cloudProfile()?.cloudEmail || this.cloudRuntime.email || 'X').trim().slice(0, 1) || 'X').toUpperCase())
              .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
          }.width(44).height(44).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.accentSoft).borderRadius(22)
          Column({ space: 3 }) {
            Row({ space: 6 }) {
              Text('XOPC Cloud').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text($r('app.string.cloud_badge')).fontSize(11).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent).padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.colors.accentSoft).borderRadius(999)
            }
            Text(this.cloudProfile()?.cloudEmail || this.cloudRuntime.email || '—')
              .fontSize(13).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        } else {
          Column() {
            SymbolGlyph($r('sys.symbol.cloud')).fontSize(20).fontColor([this.colors.accent])
          }.width(44).height(44).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.accentSoft).borderRadius(22)
          Column({ space: 2 }) {
            Text($r('app.string.settings_account_signin_title'))
              .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            Text($r('app.string.settings_account_signin_subtitle'))
              .fontSize(12).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.colors.tertiary])
      }.width('100%').padding({ left: 15, right: 14, top: 14, bottom: 14 })
    }.id('settings-account-card').width('100%').padding(0)
      .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18)).clipShape(this.colors.cornerClip(18))
      .margin({ top: 6, bottom: 8 }).clickEffect(xopcClickEffect())
      .onClick((): void => {
        if (this.cloudProfile()) {
          this.onOpenSection('account');
        } else {
          connectionModel.openCloudSignIn();
        }
      })
  }

  @Builder
  private accountStatusPill(label: ResourceStr, bg: Resource, fg: Resource) {
    Row({ space: 5 }) {
      Row().width(6).height(6).borderRadius(3).backgroundColor(fg)
      Text(label).fontSize(11).fontWeight(FontWeight.Medium).fontColor(fg).maxLines(1)
    }.padding({ left: 9, right: 9, top: 4, bottom: 4 }).borderRadius(999).backgroundColor(bg)
  }

  @Builder
  private accountGuideStep(stepNum: string, text: ResourceStr) {
    Row({ space: 8 }) {
      Column() {
        Text(stepNum).fontSize(10).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
      }.width(18).height(18).justifyContent(FlexAlign.Center).borderRadius(9)
        .backgroundColor(this.colors.panel).border({ width: 0.5, color: this.colors.border })
      Text(text).fontSize(12).lineHeight(18).fontColor(this.colors.secondary).layoutWeight(1)
    }.width('100%').alignItems(VerticalAlign.Top)
  }

  @Builder
  accountSettingsSection() {
    if (this.cloudProfile()) {
      // 1. Identity Card (pure identity + cloud instance status)
      Row({ space: 12 }) {
        Column() {
          Text(this.accountInitial())
            .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
        }.width(44).height(44).justifyContent(FlexAlign.Center)
          .backgroundColor(this.colors.accentSoft).borderRadius(22)

        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(this.accountDisplayName())
              .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text('Cloud')
              .fontSize(10).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(999)
              .backgroundColor(this.colors.surface).border({ width: 0.5, color: this.colors.border })
          }
          if (this.accountEmail()) {
            Text(this.accountEmail())
              .fontSize(12.5).fontColor(this.colors.secondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        if (this.cloudRuntime.isWaking) {
          this.accountStatusPill($r('app.string.cloud_companion_status_running'), this.colors.accentSoft, this.colors.accent)
        } else if (this.isCloudOnline()) {
          this.accountStatusPill($r('app.string.cloud_companion_status_online'), this.colors.successSoft, this.colors.success)
        } else if (this.cloudRuntime.creditsBalance >= 0 || this.cloudRuntime.cellState) {
          this.accountStatusPill($r('app.string.cloud_instance_standby'), this.colors.surface, this.colors.secondary)
        }
      }.id('cloud-account-section').width('100%').padding(14).margin({ top: 4 })
        .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

      // 2. Credits & Usage Card
      Row() {
        Text($r('app.string.cloud_credits_section_title'))
          .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            if (this.refreshingCredits) {
              LoadingProgress().width(13).height(13).color(this.colors.secondary)
            } else {
              SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(13).fontColor([this.colors.secondary])
            }
            Text(this.refreshingCredits ? $r('app.string.cloud_companions_refreshing') : $r('app.string.cloud_companions_refresh'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
          }.padding({ left: 8, right: 8, top: 4, bottom: 4 })
        }.backgroundColor(Color.Transparent).padding(0).enabled(!this.refreshingCredits)
          .onClick((): void => { void this.refreshCloudCredits(); })
      }.width('100%').padding({ left: 4, right: 2, top: 16, bottom: 6 })

      Column({ space: 12 }) {
        Row() {
          Column({ space: 3 }) {
            Text($r('app.string.cloud_credits_available')).fontSize(12).fontColor(this.colors.secondary)
            if (this.refreshingCredits && this.cloudRuntime.creditsBalance < 0) {
              Row().width(124).height(28).borderRadius(this.colors.corner(7)).backgroundColor(this.colors.surface)
            } else {
              Row({ space: 6 }) {
                Text(this.formatCreditNumber(this.cloudRuntime.creditsBalance))
                  .id('cloud-credits-balance')
                  .fontSize(26).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                if (this.cloudRuntime.creditsBalance >= 0) {
                  Text('Credits').fontSize(12.5).fontColor(this.colors.tertiary).margin({ bottom: 3 })
                }
              }.alignItems(VerticalAlign.Bottom)
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)

          Button({ type: ButtonType.Normal }) {
            Row({ space: 2 }) {
              Text($r('app.string.cloud_credits_billing_link'))
                .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
              Text('↗').fontSize(12.5).fontColor(this.colors.accent)
            }.padding({ left: 8, right: 6, top: 4, bottom: 4 })
          }.backgroundColor(Color.Transparent).padding(0)
            .onClick((): void => { void this.openBillingConsole(); })
        }.width('100%').alignItems(VerticalAlign.Top)

        if (this.cloudRuntime.grantedCredits >= 0 || this.cloudRuntime.purchasedCredits >= 0) {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text($r('app.string.cloud_credits_monthly_granted')).fontSize(11).fontColor(this.colors.tertiary)
              Text(this.cloudRuntime.grantedCredits >= 0 ? this.formatCreditNumber(this.cloudRuntime.grantedCredits) : '0')
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.surface)

            Column({ space: 2 }) {
              Text($r('app.string.cloud_credits_purchased')).fontSize(11).fontColor(this.colors.tertiary)
              Text(this.cloudRuntime.purchasedCredits >= 0 ? this.formatCreditNumber(this.cloudRuntime.purchasedCredits) : '0')
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.surface)
          }.width('100%')
        }

        Text($r('app.string.cloud_credits_footer'))
          .fontSize(11).fontColor(this.colors.tertiary).width('100%')
      }.width('100%').padding({ left: 15, right: 15, top: 14, bottom: 14 })
        .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

      // 3. Connected Computers
      Row() {
        Text($r('app.string.cloud_companions_title'))
          .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.tertiary).layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            if (this.loadingCompanions) {
              LoadingProgress().width(13).height(13).color(this.colors.secondary)
            } else {
              SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(13).fontColor([this.colors.secondary])
            }
            Text(this.loadingCompanions ? $r('app.string.cloud_companions_refreshing') : $r('app.string.cloud_companions_refresh'))
              .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
          }.padding({ left: 8, right: 8, top: 4, bottom: 4 })
        }.backgroundColor(Color.Transparent).padding(0).enabled(!this.loadingCompanions)
          .onClick((): void => { void this.refreshCompanions(); })
      }.width('100%').padding({ left: 4, right: 2, top: 16, bottom: 6 })

      Column() {
        if (this.loadingCompanions && !this.companionsLoadedOnce) {
          Column({ space: 10 }) {
            Row().width('100%').height(64).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.surface)
            Row().width('68%').height(14).borderRadius(this.colors.corner(6)).backgroundColor(this.colors.surface)
          }.width('100%').padding(14).alignItems(HorizontalAlign.Start)
        } else if (this.companionDevices.length === 0) {
          Column({ space: 8 }) {
            Column() {
              SymbolGlyph($r('sys.symbol.computer')).fontSize(22).fontColor([this.colors.secondary])
            }.width(44).height(44).justifyContent(FlexAlign.Center)
              .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.surface)

            Text($r('app.string.cloud_companions_empty_title'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text($r('app.string.cloud_companions_empty_desc'))
              .fontSize(12.5).lineHeight(18).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
              .padding({ left: 8, right: 8 })

            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                Text($r('app.string.cloud_companions_guide_toggle'))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                SymbolGlyph(this.companionGuideExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                  .fontSize(13).fontColor([this.colors.secondary])
              }.padding({ left: 14, right: 14, top: 7, bottom: 7 })
            }.backgroundColor(this.colors.panel).padding(0).margin({ top: 4 })
              .borderRadius(999).border({ width: 0.8, color: this.colors.border })
              .onClick((): void => { this.companionGuideExpanded = !this.companionGuideExpanded; })

            if (this.companionGuideExpanded) {
              Column({ space: 8 }) {
                this.accountGuideStep('1', $r('app.string.cloud_companions_guide_step_1'))
                this.accountGuideStep(
                  '2',
                  this.accountEmail()
                    ? $r('app.string.cloud_companions_guide_step_2', this.accountEmail())
                    : $r('app.string.cloud_companions_guide_step_2_fallback'),
                )
                this.accountGuideStep('3', $r('app.string.cloud_companions_guide_step_3'))
              }.width('100%').padding(12).margin({ top: 4 })
                .borderRadius(this.colors.corner(12)).backgroundColor(this.colors.surface)
            }
          }.width('100%').padding({ left: 16, right: 16, top: 20, bottom: 18 }).alignItems(HorizontalAlign.Center)
        } else {
          ForEach(this.companionDevices, (dev: XopcCloudCompanionDevice, idx: number) => {
            Column({ space: 9 }) {
              if (idx > 0) {
                Row().width('100%').height(0.5).backgroundColor(this.colors.surface)
              }
              Row({ space: 10 }) {
                Column() {
                  SymbolGlyph($r('sys.symbol.computer')).fontSize(17)
                    .fontColor([dev.paused ? this.colors.tertiary : this.colors.foreground])
                }.width(34).height(34).justifyContent(FlexAlign.Center)
                  .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.surface)

                Column({ space: 1 }) {
                  Text(dev.displayName)
                    .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(dev.activeToolLabel && !dev.paused
                    ? $r('app.string.cloud_companions_running_tool', dev.activeToolLabel)
                    : $r('app.string.cloud_companions_desktop_subtitle', dev.platform))
                    .fontSize(11.5).fontColor(this.colors.tertiary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                if (dev.paused) {
                  this.accountStatusPill(this.companionStatusText(dev), this.colors.warningFill, this.colors.warningForeground)
                } else if (dev.screenLocked && dev.unattendedMode !== 'locked_projects_only') {
                  this.accountStatusPill(this.companionStatusText(dev), this.colors.surface, this.colors.secondary)
                } else if (dev.activeToolLabel) {
                  this.accountStatusPill(this.companionStatusText(dev), this.colors.accentSoft, this.colors.accent)
                } else {
                  this.accountStatusPill(this.companionStatusText(dev), this.colors.successSoft, this.colors.success)
                }
              }.width('100%')

              if (dev.projects.length > 0) {
                Text(dev.projects.map((p): string => p.gitBranch ? `${p.label} (${p.gitBranch})` : p.label).join(' · '))
                  .fontSize(11.5).fontColor(this.colors.secondary).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                  .borderRadius(this.colors.corner(7)).backgroundColor(this.colors.surface)
              }

              if (dev.codingAgents.length > 0 || dev.kind === 'desktop') {
                Row({ space: 8 }) {
                  if (dev.codingAgents.length > 0) {
                    Text($r('app.string.cloud_companion_tools', dev.codingAgents.join(' · ')))
                      .fontSize(11).fontColor(this.colors.tertiary)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                  } else {
                    Blank().layoutWeight(1)
                  }
                  if (dev.kind === 'desktop') {
                    Button({ type: ButtonType.Normal }) {
                      Row({ space: 5 }) {
                        if (this.togglingCompanionId === dev.deviceId) {
                          LoadingProgress().width(12).height(12)
                            .color(dev.paused ? this.colors.accent : this.colors.foreground)
                        } else {
                          SymbolGlyph(dev.paused ? $r('sys.symbol.play_fill') : $r('sys.symbol.pause_fill'))
                            .fontSize(11).fontColor([dev.paused ? this.colors.accent : this.colors.foreground])
                        }
                        Text(dev.paused ? $r('app.string.cloud_companion_resume') : $r('app.string.cloud_companion_pause'))
                          .fontSize(12).fontWeight(FontWeight.Medium)
                          .fontColor(dev.paused ? this.colors.accent : this.colors.foreground)
                      }.padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    }.padding(0).borderRadius(this.colors.corner(8))
                      .backgroundColor(dev.paused ? this.colors.accentSoft : this.colors.panel)
                      .border({ width: dev.paused ? 0 : 0.8, color: this.colors.border })
                      .enabled(this.togglingCompanionId !== dev.deviceId)
                      .onClick((): void => { void this.toggleCompanionPause(dev); })
                  }
                }.width('100%')
              }
            }.width('100%').padding({ left: 14, right: 14, top: idx > 0 ? 0 : 13, bottom: 13 })
              .alignItems(HorizontalAlign.Start)
          }, (dev: XopcCloudCompanionDevice): string => dev.deviceId)
        }
      }.id('cloud-companion-section').width('100%')
        .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

      // 4. Account Management (Sign out — neutral, separated from destructive zone)
      XopcSectionLabel({ heading: $r('app.string.cloud_account_management_section') })
      Column() {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            Text($r('app.string.cloud_sign_out'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.colors.tertiary])
          }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 16, right: 16 })
        }.id('cloud-sign-out').width('100%').padding(0).backgroundColor(Color.Transparent)
          .enabled(!this.deletingCloudAccount).clickEffect(xopcClickEffect())
          .onClick((): void => {
            const id = this.cloudProfile()?.gatewayId;
            if (id) void this.confirmSignOutCloudAccount(id);
          })
      }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
        .backgroundColor(this.colors.panel)

      // 5. Bottom Danger Zone (Delete account — visually isolated)
      Column({ space: 6 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.deletingCloudAccount) {
              LoadingProgress().width(14).height(14).color(this.colors.danger)
            } else {
              SymbolGlyph($r('sys.symbol.trash')).fontSize(14).fontColor([this.colors.danger])
            }
            Text(this.deletingCloudAccount ? $r('app.string.cloud_deleting_account') : $r('app.string.cloud_delete_account'))
              .fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.colors.danger)
          }.padding({ left: 16, right: 16, top: 8, bottom: 8 })
        }.id('cloud-delete-account').padding(0).backgroundColor(Color.Transparent).borderRadius(999)
          .enabled(!this.deletingCloudAccount)
          .onClick((): void => {
            const id = this.cloudProfile()?.gatewayId;
            if (id) void this.confirmDeleteCloudAccount(id);
          })
        Text($r('app.string.cloud_delete_account_hint'))
          .fontSize(11).lineHeight(16).fontColor(this.colors.tertiary).textAlign(TextAlign.Center)
          .padding({ left: 24, right: 24 })
      }.width('100%').padding({ top: 20, bottom: 8 }).alignItems(HorizontalAlign.Center)
    } else {
      this.accountHeaderCard()
    }
  }

  private complianceProfileShortLabel(profile: string): string {
    const zh = appSettings.effectiveLanguage().toLowerCase().startsWith('zh');
    if (profile === 'auto') return zh ? '自动匹配' : 'Auto';
    if (profile === 'cn-gb45438') return zh ? '国标合规' : 'GB 45438';
    if (profile === 'minimal') return zh ? '基础透明' : 'Minimal';
    if (profile === 'off') return zh ? '已关闭' : 'Off';
    return profile;
  }

  @Builder
  private groupDivider() {
    Row() {
      Row().width('100%').height(0.5).backgroundColor(this.colors.surface)
    }.width('100%').padding({ left: 62, right: 16 })
  }

  @Builder
  rootSettings() {
    this.accountHeaderCard()
    // Group 1: Runtime & assistant
    XopcSectionLabel({ heading: $r('app.string.settings_section_runtime') })
    Column() {
      XopcHubRow({
        heading: $r('app.string.connections_title'),
        trailingValue: this.connection.gatewayName || gatewaySession.currentProfile()?.name || '',
        trailingDotColor: gatewaySession.currentProfile() ? this.colors.success : '',
        symbol: $r('sys.symbol.link'),
        grouped: true,
        onOpen: (): void => { connectionModel.openGateways(); },
      }).id('settings-gateways')
      if (gatewaySession.currentProfile()) {
        this.groupDivider()
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            XopcAssistantAvatar({ agentId: this.assistant?.agentId ?? '', extent: 34, compact: true,
              appearance: this.assistant?.appearance ?? 'loopi', revision: this.assistant?.revision ?? 0 })
            Text(this.assistant?.displayName || $r('app.string.chat_assistant')).fontSize(16)
              .fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(16).fontColor([this.colors.tertiary])
          }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 16, right: 16, top: 10, bottom: 10 })
        }.id('settings-assistant').width('100%').padding(0).backgroundColor(Color.Transparent)
          .enabled(!!this.assistant).clickEffect(xopcClickEffect())
          .onClick((): void => { this.onNavigate({ page: 'assistant-profile', itemId: '' }); })
        if (this.useNavigation) {
          this.groupDivider()
          XopcHubRow({
            heading: $r('app.string.ms_title'),
            symbol: $r('sys.symbol.rectangle_stack'),
            grouped: true,
            onOpen: (): void => { this.onNavigate({ page: 'model-settings', itemId: '' }); },
          }).id('settings-models')
        }
      }
    }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

    // Group 2: Privacy & security
    if (gatewaySession.currentProfile()) {
      XopcSectionLabel({ heading: $r('app.string.settings_section_privacy_security') })
      Column() {
        XopcHubRow({
          heading: $r('app.string.settings_privacy_memory'),
          summary: $r('app.string.settings_privacy_memory_summary'),
          symbol: $r('sys.symbol.lock'),
          grouped: true,
          onOpen: (): void => { this.onNavigate({ page: 'about-you', itemId: 'section:settings' }); },
        }).id('settings-privacy-memory')
        this.groupDivider()
        XopcHubRow({
          heading: $r('app.string.browser_vault_title'),
          symbol: $r('sys.symbol.key'),
          grouped: true,
          onOpen: (): void => { this.onOpenSection('browser-vault'); },
        }).id('settings-browser-vault')
        this.groupDivider()
        XopcHubRow({
          heading: appSettings.effectiveLanguage().toLowerCase().startsWith('zh') ? '内容标识与合规' : 'Content Compliance',
          trailingValue: this.complianceProfileShortLabel(this.compliance.policy.profile),
          symbol: $r('sys.symbol.checkmark_shield_fill'),
          grouped: true,
          onOpen: (): void => { this.onOpenSection('compliance'); },
        }).id('settings-compliance')
      }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
        .backgroundColor(this.colors.panel)
    }

    // Group 3: Preferences
    XopcSectionLabel({ heading: $r('app.string.preferences') })
    Column() {
      if (gatewaySession.currentProfile()) {
        XopcHubRow({
          heading: $r('app.string.notifications'),
          trailingValue: this.notificationStatus(),
          symbol: $r('sys.symbol.bell'),
          grouped: true,
          onOpen: (): void => { this.onOpenSection('notifications'); },
        }).id('settings-notifications')
        this.groupDivider()
      }
      XopcHubRow({
        heading: $r('app.string.appearance'),
        trailingValue: this.themeLabel(),
        symbol: $r('sys.symbol.sun_max'),
        grouped: true,
        onOpen: (): void => { this.onOpenSection('appearance'); },
      }).id('open-appearance')
      this.groupDivider()
      XopcHubRow({
        heading: $r('app.string.language'),
        trailingValue: this.languageLabel(),
        symbol: $r('sys.symbol.doc_text'),
        grouped: true,
        onOpen: (): void => { this.onOpenSection('language'); },
      }).id('open-language')
      if (this.showBottomBar && gatewaySession.currentProfile()) {
        this.groupDivider()
        XopcHubRow({
          heading: $r('app.string.settings_bottom_bar'),
          summary: $r('app.string.settings_bottom_bar_summary'),
          symbol: $r('sys.symbol.square_grid_2x2'),
          grouped: true,
          onOpen: (): void => { this.onOpenBottomBar(); },
        }).id('settings-bottom-bar')
      }
      this.groupDivider()
      Row({ space: 12 }) {
        Stack() {
          SymbolGlyph($r('sys.symbol.doc_plaintext')).fontSize(19).fontColor([this.colors.secondary])
        }.width(34).height(34).borderRadius(this.colors.corner(9))
          .backgroundColor(this.colors.light ? this.colors.grouped : Color.Transparent)
        Column({ space: 3 }) {
          Text($r('app.string.collapse_long_messages')).fontSize(16).lineHeight(22).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text($r('app.string.collapse_long_messages_summary')).fontSize(13).lineHeight(18)
            .fontColor(this.colors.tertiary).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Toggle({ type: ToggleType.Switch, isOn: this.preferences.collapseLongMessages })
          .selectedColor(this.colors.accent).id('settings-collapse-long-messages')
          .accessibilityText($r('app.string.collapse_long_messages'))
          .onChange((value: boolean): void => {
            if (value !== this.preferences.collapseLongMessages) {
              void this.choose(this.selectedLanguage, this.selectedTheme, this.selectedScheme, value);
            }
          })
      }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 16, right: 16, top: 11, bottom: 11 })
    }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

    // Group 4: Local storage
    XopcSectionLabel({ heading: $r('app.string.settings_section_local_storage') })
    Column() {
      XopcHubRow({
        heading: $r('app.string.settings_storage_cache'),
        trailingValue: this.cache.usage ? formatCacheBytes(this.cache.usage.totalBytes) : '',
        trailingSkeleton: this.cache.scanning && !this.cache.usage,
        symbol: $r('sys.symbol.archivebox'),
        grouped: true,
        onOpen: (): void => { this.onOpenSection('storage'); },
      }).id('settings-storage')
    }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

    // Group 5: About
    XopcSectionLabel({ heading: $r('app.string.settings_about_section') })
    Column() {
      XopcHubRow({
        heading: $r('app.string.settings_about_xopc'),
        trailingValue: xopcAppVersion(),
        symbol: $r('sys.symbol.info_circle'),
        grouped: true,
        onOpen: (): void => { this.onOpenSection('about'); },
      }).id('settings-about')
    }.width('100%').borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Scroll() {
        Column() {
          if (!this.section) { this.rootSettings() }
          else if (this.section === 'account') { this.accountSettingsSection() }
          else if (this.section === 'about') { this.aboutSettings() }
          else if (this.section === 'language') {
            XopcPreferenceOption({ label: $r('app.string.system'), selected: !this.selectedLanguage,
              optionId: 'language-system', onSelect: (): void => { this.choose('', this.selectedTheme); } })
            XopcPreferenceOption({ label: '中文', selected: this.selectedLanguage === 'zh-CN',
              optionId: 'language-zh', onSelect: (): void => { this.choose('zh-CN', this.selectedTheme); } })
            XopcPreferenceOption({ label: 'English', selected: this.selectedLanguage === 'en-US',
              optionId: 'language-en', onSelect: (): void => { this.choose('en-US', this.selectedTheme); } })
          } else if (this.section === 'appearance') {
            Text($r('app.string.display_mode')).fontSize(13).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary).margin({ top: 4, bottom: 4 })
            XopcPreferenceOption({ label: $r('app.string.system'), selected: this.selectedTheme === 'system',
              optionId: 'theme-system', onSelect: (): void => { this.choose(this.selectedLanguage, 'system'); } })
            XopcPreferenceOption({ label: $r('app.string.light'), selected: this.selectedTheme === 'light',
              optionId: 'theme-light', onSelect: (): void => { this.choose(this.selectedLanguage, 'light'); } })
            XopcPreferenceOption({ label: $r('app.string.dark'), selected: this.selectedTheme === 'dark',
              optionId: 'theme-dark', onSelect: (): void => { this.choose(this.selectedLanguage, 'dark'); } })
            Text($r('app.string.color_scheme')).fontSize(13).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary).margin({ top: 24, bottom: 12 })
            Grid() {
              GridItem() { this.schemeCard('default', $r('app.string.color_scheme_default'), 'scheme-default') }
              GridItem() { this.schemeCard('porcelain', $r('app.string.color_scheme_porcelain'), 'scheme-porcelain') }
              GridItem() { this.schemeCard('emerald', $r('app.string.color_scheme_emerald'), 'scheme-emerald') }
              GridItem() { this.schemeCard('clay', $r('app.string.color_scheme_clay'), 'scheme-clay') }
            }.columnsTemplate('1fr 1fr').columnsGap(12).rowsGap(12).height(180).width('100%')
          } else if (this.section === 'notifications') {
            this.notificationPreferences()
          } else if (this.section === 'compliance') {
            XopcComplianceSettingsView()
          } else if (this.section === 'storage') {
            XopcStorageSettingsView()
          } else if (this.section === 'browser-vault') {
            XopcBrowserVaultSettingsView()
          }
          if (this.error) { Text(userErrorMessage(this.error, 'save')).fontColor(this.colors.danger).margin({ top: 16 }) }
        }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 24 }).alignItems(HorizontalAlign.Start)
      }.height('100%').width('100%').align(Alignment.Top)
      XopcPageHeader({ heading: this.sectionTitle(), showStaticTitle: true,
        backVisible: true, backId: 'settings-back', onBack: this.onExit })
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }
}
