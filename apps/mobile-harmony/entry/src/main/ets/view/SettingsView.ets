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
import { XopcCloudCompanionDevice } from '../service/cloudAuth';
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
  @Local companionDevices: XopcCloudCompanionDevice[] = [];
  @Local loadingCompanions: boolean = false;
  @Local togglingCompanionId: string = '';
  aboutToAppear(): void {
    this.selectedLanguage = this.preferences.language;
    this.selectedTheme = this.preferences.theme;
    this.selectedScheme = this.preferences.colorScheme;
    if (this.section === 'notifications') void this.push.restore();
    if (!this.section || this.section === 'compliance') void this.compliance.refresh();
    if (!this.section || this.section === 'account') {
      if (this.cloudProfile()) {
        void connectionModel.refreshCloudBootstrap();
        void this.refreshCompanions();
      }
      if (!this.section) {
        const context = this.getUIContext().getHostContext();
        if (context) void this.cache.refresh(context).catch((): void => {});
      }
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
  accountSettingsSection() {
    if (this.cloudProfile()) {
      Column({ space: 10 }) {
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text('XOPC Cloud').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            if (this.cloudProfile()?.cloudEmail || this.cloudRuntime.email) {
              Text(this.cloudProfile()?.cloudEmail || this.cloudRuntime.email)
                .fontSize(13).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(this.cloudRuntime.creditsBalance >= 0
            ? $r('app.string.cloud_credits_value', this.cloudRuntime.creditsBalance.toString())
            : '—')
            .id('cloud-credits-balance').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
        }.width('100%')
        Row() {
          Button($r('app.string.cloud_sign_out'), { type: ButtonType.Normal })
            .id('cloud-sign-out').height(40).padding({ left: 0, right: 12 })
            .backgroundColor(Color.Transparent).fontColor(this.colors.accent).fontSize(14)
            .enabled(!this.deletingCloudAccount)
            .onClick((): void => {
              const id = this.cloudProfile()?.gatewayId;
              if (id) void this.confirmSignOutCloudAccount(id);
            })
          Blank().layoutWeight(1)
          Button(this.deletingCloudAccount ? $r('app.string.cloud_deleting_account') : $r('app.string.cloud_delete_account'),
            { type: ButtonType.Normal })
            .id('cloud-delete-account').height(40).padding({ left: 12, right: 0 })
            .backgroundColor(Color.Transparent).fontColor(this.colors.danger).fontSize(14)
            .enabled(!this.deletingCloudAccount)
            .onClick((): void => {
              const id = this.cloudProfile()?.gatewayId;
              if (id) void this.confirmDeleteCloudAccount(id);
            })
        }.width('100%')
      }.id('cloud-account-section').width('100%').padding(16).margin({ bottom: 8 })
        .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)

      Column({ space: 10 }) {
        Row({ space: 8 }) {
          Text($r('app.string.cloud_companions_title'))
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)
          Button(this.loadingCompanions ? $r('app.string.cloud_companions_refreshing') : $r('app.string.cloud_companions_refresh'),
            { type: ButtonType.Normal })
            .height(30).padding({ left: 8, right: 8 })
            .backgroundColor(Color.Transparent).fontColor(this.colors.accent).fontSize(13)
            .enabled(!this.loadingCompanions)
            .onClick((): void => { void this.refreshCompanions(); })
        }.width('100%')

        if (this.companionDevices.length === 0) {
          Text($r('app.string.cloud_companions_empty'))
            .fontSize(12).fontColor(this.colors.secondary).width('100%')
        } else {
          ForEach(this.companionDevices, (dev: XopcCloudCompanionDevice) => {
            Column({ space: 4 }) {
              Row({ space: 8 }) {
                Text(dev.displayName)
                  .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                Text(this.companionStatusText(dev))
                  .fontSize(12).fontColor(dev.paused ? this.colors.danger : this.colors.accent)
              }.width('100%')
              if (dev.projects.length > 0) {
                Text(dev.projects.map((p): string => p.gitBranch ? `${p.label} (${p.gitBranch})` : p.label).join(' · '))
                  .fontSize(12).fontColor(this.colors.secondary).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
              }
              if (dev.codingAgents.length > 0) {
                Text($r('app.string.cloud_companion_tools', dev.codingAgents.join(', ')))
                  .fontSize(11).fontColor(this.colors.secondary).width('100%')
              }
              if (dev.kind === 'desktop') {
                Row() {
                  Button(dev.paused ? $r('app.string.cloud_companion_resume') : $r('app.string.cloud_companion_pause'),
                    { type: ButtonType.Normal })
                    .height(32).padding({ left: 0, right: 8 })
                    .backgroundColor(Color.Transparent).fontColor(this.colors.accent).fontSize(13)
                    .enabled(this.togglingCompanionId !== dev.deviceId)
                    .onClick((): void => { void this.toggleCompanionPause(dev); })
                }.width('100%')
              }
            }.width('100%').padding(12).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.surface)
          }, (dev: XopcCloudCompanionDevice): string => dev.deviceId)
        }
      }.id('cloud-companion-section').width('100%').padding(16).margin({ bottom: 8 })
        .borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel)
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
