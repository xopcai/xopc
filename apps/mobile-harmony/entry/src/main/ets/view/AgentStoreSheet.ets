import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { xopcClickEffect } from '../common/motionTokens';
import {
  installStoreAgent,
  loadAgentStoreDetail,
  StoreAgentCatalogItem,
  StoreAgentDependencyStatus,
  StoreAgentDetail,
  StoreAgentPlaybook,
} from '../repository/agentStore';
import { XopcCapabilityLogo } from './CapabilityLogo';
import { XopcInlineBanner } from './MobileComponents';

@ComponentV2
export struct XopcAgentStoreSheet {
  @Param item: StoreAgentCatalogItem | undefined = undefined;
  @Event onClose: () => void = (): void => {};
  @Event onInstalled: (packageName: string, agentId: string) => void = (_pkg: string, _agentId: string): void => {};
  @Event onViewInstalled: () => void = (): void => {};
  @Event onStartChat: (agentId: string) => void = (_agentId: string): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local detail?: StoreAgentDetail;
  @Local loadingDetail: boolean = false;
  @Local installing: boolean = false;
  @Local installError: string = '';
  @Local installedFlag: boolean = false;
  @Local installedAgentId: string = '';
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    if (this.item) {
      this.installedFlag = this.item.installed;
      this.installedAgentId = this.item.installedAgentId;
      void this.fetchDetail(this.item.name);
    }
  }

  aboutToDisappear(): void {
    this.active = false;
  }

  private getLabel(value: ResourceStr): string {
    if (typeof value === 'string') return value;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(value.id) ?? '';
  }

  private currentItem(): StoreAgentCatalogItem | undefined {
    return this.detail?.item ?? this.item;
  }

  private async fetchDetail(packageName: string): Promise<void> {
    this.loadingDetail = true;
    try {
      const loaded = await loadAgentStoreDetail(packageName);
      if (!this.active) return;
      this.detail = loaded;
      if (loaded.item.installed) {
        this.installedFlag = true;
        if (loaded.item.installedAgentId) this.installedAgentId = loaded.item.installedAgentId;
      }
    } catch (_) {
      // Keep list preview metadata when detail request fails.
    } finally {
      if (this.active) this.loadingDetail = false;
    }
  }

  private async performInstall(): Promise<void> {
    const current = this.currentItem();
    if (!current || this.installing) return;
    this.installing = true;
    this.installError = '';
    try {
      const res = await installStoreAgent(current.name, false);
      if (!this.active) return;
      this.installedFlag = true;
      this.installedAgentId = res.agentId;
      this.onInstalled(current.name, res.agentId);
    } catch (error) {
      if (this.active) {
        this.installError = error instanceof Error && error.message ? error.message : 'Install failed';
      }
    } finally {
      if (this.active) this.installing = false;
    }
  }

  private subtitle(item: StoreAgentCatalogItem): string {
    const parts: string[] = [];
    if (item.verified) parts.push(this.getLabel($r('app.string.agent_store_official')));
    else if (item.author) parts.push(item.author);
    if (item.version) parts.push('v' + item.version);
    if (item.downloads > 0) parts.push(this.getLabel($r('app.string.agent_store_downloads_fmt')).replace('%d', String(item.downloads)));
    return parts.join(' · ');
  }

  @Builder
  private avatar(item: StoreAgentCatalogItem) {
    if (item.iconUrl.length > 0) {
      XopcCapabilityLogo({ reference: item.iconUrl, label: item.title, kind: 'agents', extent: 48 })
    } else {
      Column() {
        Text(item.emoji || '🤖').fontSize(22)
      }.width(48).height(48).borderRadius(14).backgroundColor(this.colors.accentSoft)
        .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    }
  }

  build() {
    Column() {
      if (this.currentItem()) {
        Row({ space: 12 }) {
          this.avatar(this.currentItem()!)
          Column({ space: 3 }) {
            Row({ space: 6 }) {
              Text(this.currentItem()!.title)
                .fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
              if (this.currentItem()!.verified) {
                Text($r('app.string.agent_store_official'))
                  .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.chat.action)
                  .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                  .borderRadius(999).backgroundColor(this.colors.accentSoft)
              }
            }.width('100%')
            if (this.subtitle(this.currentItem()!).length > 0) {
              Text(this.subtitle(this.currentItem()!))
                .fontSize(12).fontColor(this.colors.secondary).maxLines(1)
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(15).fontColor([this.colors.secondary])
          }.id('agent-store-detail-close').width(32).height(32).backgroundColor(this.colors.grouped)
            .clickEffect(xopcClickEffect()).onClick((): void => { this.onClose(); })
        }.width('100%').padding({ left: 18, right: 18, top: 14, bottom: 12 })
          .border({ width: { bottom: 1 }, color: this.colors.border })

        Scroll() {
          Column({ space: 12 }) {
            if (this.installError.length > 0) {
              XopcInlineBanner({ message: this.installError })
            }

            Column({ space: 6 }) {
              Text($r('app.string.agent_store_one_job'))
                .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              Text(this.currentItem()!.oneJob || this.currentItem()!.description)
                .fontSize(14).fontColor(this.colors.foreground).lineHeight(21)
            }.width('100%').padding(14).borderRadius(16).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)

            if (this.currentItem()!.antiJobs.length > 0) {
              Column({ space: 6 }) {
                Text($r('app.string.agent_store_anti_jobs'))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                ForEach(this.currentItem()!.antiJobs, (rule: string): void => {
                  Text('• ' + rule).fontSize(13).fontColor(this.colors.secondary).lineHeight(19)
                }, (rule: string): string => rule)
              }.width('100%').padding(14).borderRadius(16).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
            }

            if (this.currentItem()!.playbooks.length > 0) {
              Column({ space: 8 }) {
                Text($r('app.string.agent_store_playbooks'))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                ForEach(this.currentItem()!.playbooks, (pb: StoreAgentPlaybook): void => {
                  Column({ space: 2 }) {
                    Text(pb.title).fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                    if (pb.summary.length > 0) {
                      Text(pb.summary).fontSize(12).fontColor(this.colors.secondary).lineHeight(17)
                    }
                  }.width('100%').alignItems(HorizontalAlign.Start)
                }, (pb: StoreAgentPlaybook): string => pb.name)
              }.width('100%').padding(14).borderRadius(16).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
            }

            if ((this.detail?.dependencyStatus ?? []).length > 0) {
              Column({ space: 8 }) {
                Text($r('app.string.agent_store_dependencies'))
                  .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                ForEach(this.detail?.dependencyStatus ?? [], (dep: StoreAgentDependencyStatus): void => {
                  Row({ space: 8 }) {
                    Column({ space: 2 }) {
                      Text(dep.displayName).fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                      if (dep.reason.length > 0) {
                        Text(dep.reason).fontSize(12).fontColor(this.colors.secondary)
                      }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    Text(dep.status === 'installed' ? $r('app.string.capability_state_ready')
                      : dep.status === 'needs_auth' ? $r('app.string.agent_store_dep_needs_auth')
                      : $r('app.string.agent_store_dep_optional'))
                      .fontSize(11).fontWeight(FontWeight.Medium)
                      .fontColor(dep.status === 'installed' ? this.colors.success : this.colors.warningForeground)
                      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                      .borderRadius(999)
                      .backgroundColor(dep.status === 'installed' ? this.colors.successSoft : this.colors.warningFill)
                  }.width('100%')
                }, (dep: StoreAgentDependencyStatus): string => dep.kind + ':' + dep.name)
              }.width('100%').padding(14).borderRadius(16).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
            }

            Row() {
              Text(!this.currentItem()!.verified ? $r('app.string.agent_store_unverified_notice')
                : this.currentItem()!.routines.length > 0 ? $r('app.string.agent_store_routine_notice')
                : $r('app.string.agent_store_safety_notice'))
                .fontSize(12).lineHeight(18)
                .fontColor(this.currentItem()!.verified ? this.colors.chat.action : this.colors.warningForeground)
            }.width('100%').padding(12).borderRadius(14)
              .backgroundColor(this.currentItem()!.verified ? this.colors.accentSoft : this.colors.warningFill)
          }.width('100%').padding({ left: 18, right: 18, top: 14, bottom: 18 })
        }.layoutWeight(1).width('100%').scrollBar(BarState.Off)

        Row({ space: 10 }) {
          if (this.installedFlag) {
            Button($r('app.string.agent_store_view_installed'))
              .id('agent-store-view-installed')
              .layoutWeight(1).height(44).borderRadius(14)
              .backgroundColor(this.colors.grouped).fontColor(this.colors.foreground)
              .fontSize(14).fontWeight(FontWeight.Medium)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onViewInstalled(); })
            if (this.installedAgentId.length > 0) {
              Button($r('app.string.agent_store_start_chat'))
                .id('agent-store-start-chat')
                .layoutWeight(1).height(44).borderRadius(14)
                .backgroundColor(this.colors.chat.action).fontColor(Color.White)
                .fontSize(14).fontWeight(FontWeight.Medium)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.onStartChat(this.installedAgentId); })
            }
          } else {
            Button(this.installing ? $r('app.string.agent_store_installing') : $r('app.string.agent_store_install_confirm'))
              .id('agent-store-install-confirm')
              .width('100%').height(44).borderRadius(14)
              .backgroundColor(this.colors.chat.action).fontColor(Color.White)
              .fontSize(14.5).fontWeight(FontWeight.Medium)
              .enabled(!this.installing && !this.loadingDetail)
              .opacity(this.installing || this.loadingDetail ? 0.72 : 1)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.performInstall(); })
          }
        }.width('100%').padding({ left: 18, right: 18, top: 12, bottom: 20 })
          .backgroundColor(this.colors.panel)
          .border({ width: { top: 1 }, color: this.colors.border })
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }
}
