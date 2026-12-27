import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcProfile, XopcRoute } from '../model/gateway';
import { gatewaySession } from '../service/gatewaySession';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcLinkPathKind, XopcLinkPathSnapshot } from '../service/xopcLinkTransport';
import { cloudRuntimeModel, XopcCloudRuntimeViewModel } from '../viewmodel/cloudRuntimeViewModel';
import { connectionModel, XopcConnectionViewModel, XopcGatewayProbeState } from '../viewmodel/connectionViewModel';
import { XOPC_PAGE_HEADER_HEIGHT_VP, XopcPageHeader, XopcSectionLabel, XopcSheetHeader } from './MobileComponents';

@ComponentV2
export struct XopcGatewayProfilesView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local connection: XopcConnectionViewModel = connectionModel;
  @Local cloudRuntime: XopcCloudRuntimeViewModel = cloudRuntimeModel;
  @Local detailGatewayId: string = '';
  @Local showDetailSheet: boolean = false;
  @Local showAddSheet: boolean = false;
  @Local refreshing: boolean = false;
  @Local editingId: string = '';
  @Local editedName: string = '';
  @Local p2pPath?: XopcLinkPathSnapshot;
  @Local reprobingP2p: boolean = false;
  private p2pEpoch: number = 0;

  aboutToAppear(): void {
    void this.refreshP2pPath();
  }

  aboutToDisappear(): void {
    this.p2pEpoch++;
  }

  @Monitor('connection.activeGatewayId', 'connection.activeRouteId')
  onActiveRouteChanged(): void {
    this.p2pPath = undefined;
    void this.refreshP2pPath();
  }

  private cloudProfile(): XopcProfile | undefined {
    return this.connection.profiles.find((p: XopcProfile): boolean => p.kind === 'cloud');
  }

  private selfHostedProfiles(): XopcProfile[] {
    return this.connection.profiles.filter((p: XopcProfile): boolean => p.kind !== 'cloud');
  }

  private detailProfile(): XopcProfile | undefined {
    return this.connection.profiles.find((p: XopcProfile): boolean => p.gatewayId === this.detailGatewayId);
  }

  private isActiveP2pProfile(profile: XopcProfile): boolean {
    if (profile.kind === 'cloud' || profile.gatewayId !== this.connection.activeGatewayId) return false;
    const selectedId = this.selectedRouteId(profile);
    const activeRoute = profile.routes.find((route: XopcRoute): boolean => route.id === selectedId) ?? profile.routes[0];
    return activeRoute?.kind === 'p2p' || activeRoute?.p2pLink !== undefined;
  }

  private p2pPathLabel(kind: XopcLinkPathKind): Resource {
    if (kind === 'direct_lan') return $r('app.string.gateways_p2p_path_direct_lan');
    if (kind === 'direct_ipv6') return $r('app.string.gateways_p2p_path_direct_ipv6');
    if (kind === 'direct_ipv4') return $r('app.string.gateways_p2p_path_direct_ipv4');
    if (kind === 'relay') return $r('app.string.gateways_p2p_path_relay');
    return $r('app.string.gateways_p2p_path_unknown');
  }

  private p2pPathColor(kind: XopcLinkPathKind): Resource {
    if (kind === 'direct_lan' || kind === 'direct_ipv6' || kind === 'direct_ipv4') return this.colors.success;
    if (kind === 'relay') return this.colors.attentionForeground;
    return this.colors.secondary;
  }

  private p2pRttText(snapshot: XopcLinkPathSnapshot | undefined): string {
    if (snapshot?.rttMs === undefined || !Number.isFinite(snapshot.rttMs)) return '';
    return Math.max(0, Math.round(snapshot.rttMs)).toString() + ' ms';
  }

  private async refreshP2pPath(): Promise<void> {
    const epoch = ++this.p2pEpoch;
    const snapshot = await gatewaySession.activeP2pPathSnapshot();
    if (epoch !== this.p2pEpoch) return;
    this.p2pPath = snapshot ?? undefined;
  }

  private async reprobeP2p(): Promise<void> {
    if (this.reprobingP2p || this.connection.busy) return;
    const epoch = ++this.p2pEpoch;
    this.reprobingP2p = true;
    try {
      const snapshot = await gatewaySession.reprobeP2pNetwork();
      if (epoch !== this.p2pEpoch) return;
      this.p2pPath = snapshot ?? undefined;
    } finally {
      if (epoch === this.p2pEpoch) this.reprobingP2p = false;
    }
  }

  private formatRouteDisplay(url: string): string {
    if (url.startsWith('xopc-p2p://')) {
      const endpointId = url.slice('xopc-p2p://'.length);
      const shortId = endpointId.length > 16
        ? endpointId.slice(0, 8) + '…' + endpointId.slice(-6)
        : endpointId;
      return 'P2P · ' + shortId;
    }
    return url.replace(/^https:\/\//, '');
  }

  private preferredRoute(profile: XopcProfile): string {
    return profile.routes.find((route: XopcRoute): boolean => route.id === this.selectedRouteId(profile))?.url ?? '';
  }

  private selectedRouteId(profile: XopcProfile): string {
    return profile.gatewayId === this.connection.activeGatewayId ? this.connection.activeRouteId : profile.activeRouteId;
  }

  private routeLabel(kind: string): Resource {
    if (kind === 'p2p') return $r('app.string.gateways_route_p2p');
    if (kind === 'tailscale') return $r('app.string.gateways_route_tailscale');
    if (kind === 'xopc-secure-link') return $r('app.string.gateways_route_public');
    return $r('app.string.gateways_route_https');
  }

  private statusText(state: XopcGatewayProbeState | undefined): Resource {
    if (!state || state.phase === 'checking') return $r('app.string.gateways_checking');
    if (state.phase === 'online') return $r('app.string.gateways_online');
    if (state.phase === 'degraded') return $r('app.string.gateways_degraded');
    return $r('app.string.gateways_offline');
  }

  private statusColor(state: XopcGatewayProbeState | undefined): Resource {
    if (state?.phase === 'online') return this.colors.success;
    if (state?.phase === 'degraded') return this.colors.attentionForeground;
    if (state?.phase === 'offline') return this.colors.danger;
    return this.colors.secondary;
  }

  private canSwitch(gatewayId: string): boolean {
    const phase = this.connection.probeState(gatewayId)?.phase;
    return !this.connection.busy && (phase === 'online' || phase === 'degraded');
  }

  private probeError(error: string): Resource {
    if (error === 'DEVICE_AUTH_DENIED' || error === 'DEVICE_CREDENTIALS_MISSING' || error === 'HTTP_401' || error === 'HTTP_403')
      return $r('app.string.gateways_probe_auth');
    if (error === 'GATEWAY_IDENTITY_MISMATCH') return $r('app.string.gateways_probe_identity');
    return $r('app.string.gateways_probe_network');
  }

  private async remove(profile: XopcProfile): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.gateways_remove'),
      message: $r('app.string.gateways_remove_hint'),
      confirmLabel: $r('app.string.gateways_remove'),
      destructive: true,
    });
    if (confirmed) {
      this.showDetailSheet = false;
      this.detailGatewayId = '';
      await this.connection.remove(profile.gatewayId);
    }
  }

  private openDetail(profile: XopcProfile): void {
    this.detailGatewayId = profile.gatewayId;
    this.editingId = '';
    this.showDetailSheet = true;
    if (this.isActiveP2pProfile(profile)) {
      void this.refreshP2pPath();
    }
  }

  @Builder
  header() {
    XopcPageHeader({
      heading: $r('app.string.connections_title'),
      showStaticTitle: true,
      backVisible: true,
      backId: 'gateways-back',
      backEnabled: !this.connection.busy,
      onBack: (): void => { this.connection.closeGateways(); },
      actionLabel: $r('app.string.gateways_add'),
      actionIcon: $r('sys.symbol.plus'),
      actionId: 'gateways-add',
      actionTone: 'accent',
      actionEnabled: !this.connection.busy,
      onAction: (): void => { this.showAddSheet = true; },
    })
  }

  @Builder
  cloudRow(profile: XopcProfile) {
    Row({ space: 12 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 12 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.cloud')).fontSize(19).fontColor([this.colors.accent])
          }.width(38).height(38).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(11))
          Column({ space: 3 }) {
            Text(profile.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Row({ space: 6 }) {
              Row().width(7).height(7).borderRadius(4)
                .backgroundColor(this.connection.probeState(profile.gatewayId)?.phase === 'offline' ? this.colors.danger : this.colors.success)
              Text(profile.cloudEmail || this.cloudRuntime.email || this.formatRouteDisplay(this.preferredRoute(profile)))
                .id('gateway-status-' + profile.gatewayId)
                .fontSize(13).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
            }.width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (profile.gatewayId === this.connection.activeGatewayId) {
            SymbolGlyph($r('sys.symbol.checkmark')).fontSize(17).fontColor([this.colors.accent])
          }
        }.width('100%').padding({ left: 14, right: 6, top: 12, bottom: 12 })
      }.id('gateway-select-' + profile.gatewayId).layoutWeight(1).padding(0)
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .onClick((): void => {
          if (profile.gatewayId !== this.connection.activeGatewayId) {
            void this.connection.activate(profile.gatewayId);
          }
        })

      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.info_circle')).fontSize(19).fontColor([this.colors.tertiary])
      }.id('gateway-cloud-info').width(38).height(38).padding(0).margin({ right: 8 })
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .accessibilityText($r('app.string.cloud_account_section'))
        .onClick((): void => { this.connection.requestOpenCloudAccount(); })
    }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18))
  }

  @Builder
  selfHostedRow(profile: XopcProfile) {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 12 }) {
          Column() {
            SymbolGlyph($r('sys.symbol.laptopcomputer')).fontSize(19).fontColor([this.colors.foreground])
          }.width(38).height(38).justifyContent(FlexAlign.Center)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(11))
          Column({ space: 3 }) {
            Text(profile.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Row({ space: 6 }) {
              Row().width(7).height(7).borderRadius(4)
                .backgroundColor(this.statusColor(this.connection.probeState(profile.gatewayId)))
              if (this.isActiveP2pProfile(profile) && this.p2pPath) {
                Text(this.p2pPathLabel(this.p2pPath.selectedKind))
                  .id('gateway-p2p-path-' + profile.gatewayId)
                  .fontSize(13).fontColor(this.p2pPathColor(this.p2pPath.selectedKind))
                if (this.p2pRttText(this.p2pPath)) {
                  Text('· ' + this.p2pRttText(this.p2pPath)).fontSize(12).fontColor(this.colors.secondary)
                }
              } else {
                Text(this.statusText(this.connection.probeState(profile.gatewayId)))
                  .id('gateway-status-' + profile.gatewayId)
                  .fontSize(13).fontColor(this.statusColor(this.connection.probeState(profile.gatewayId)))
                if (this.connection.probeState(profile.gatewayId)?.result?.latencyMs !== undefined) {
                  Text('· ' + (this.connection.probeState(profile.gatewayId)?.result?.latencyMs ?? 0).toString() + ' ms')
                    .fontSize(12).fontColor(this.colors.secondary)
                }
              }
            }.width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (profile.gatewayId === this.connection.activeGatewayId) {
            SymbolGlyph($r('sys.symbol.checkmark')).fontSize(17).fontColor([this.colors.accent])
          }
        }.width('100%').padding({ left: 14, right: 6, top: 12, bottom: 12 })
      }.id('gateway-select-' + profile.gatewayId).layoutWeight(1).padding(0)
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .onClick((): void => {
          if (profile.gatewayId !== this.connection.activeGatewayId) {
            if (this.canSwitch(profile.gatewayId)) {
              void this.connection.activate(profile.gatewayId);
            } else {
              this.openDetail(profile);
              void this.connection.probeOne(profile.gatewayId);
            }
          }
        })

      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.info_circle')).fontSize(19).fontColor([this.colors.tertiary])
      }.id('gateway-detail-' + profile.gatewayId).width(38).height(38).padding(0).margin({ right: 8 })
        .backgroundColor(Color.Transparent).clickEffect(xopcClickEffect())
        .accessibilityText($r('app.string.gateways_details'))
        .onClick((): void => { this.openDetail(profile); })
    }.width('100%')
  }

  @Builder
  addConnectionSheet() {
    Column({ space: 12 }) {
      XopcSheetHeader({
        title: this.cloudProfile() ? $r('app.string.add_connection_sheet_title_self_hosted') : $r('app.string.add_connection_sheet_title'),
        onClose: (): void => { this.showAddSheet = false; },
      })
      Column() {
        if (!this.cloudProfile()) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 12 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.cloud')).fontSize(19).fontColor([this.colors.accent])
              }.width(38).height(38).justifyContent(FlexAlign.Center)
                .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(11))
              Column({ space: 2 }) {
                Row({ space: 6 }) {
                  Text($r('app.string.cloud_signin_title')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  Text($r('app.string.onboarding_recommended_badge')).fontSize(11).fontColor(this.colors.accent)
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 }).backgroundColor(this.colors.accentSoft).borderRadius(999)
                }
                Text($r('app.string.add_connection_cloud_subtitle')).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
            }.width('100%').padding(14)
          }.id('add-sheet-cloud').width('100%').padding(0).backgroundColor(Color.Transparent)
            .onClick((): void => { this.showAddSheet = false; this.connection.addGateway('cloud'); })
          Row().width('100%').height(0.5).backgroundColor(this.colors.border).padding({ left: 64, right: 14 })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 12 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.laptopcomputer')).fontSize(19).fontColor([this.colors.foreground])
              }.width(38).height(38).justifyContent(FlexAlign.Center)
                .backgroundColor(this.colors.input).borderRadius(this.colors.corner(11))
              Column({ space: 2 }) {
                Text($r('app.string.add_connection_self_hosted_title')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text($r('app.string.add_connection_self_hosted_subtitle')).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
            }.width('100%').padding(14)
          }.id('add-sheet-self-hosted').width('100%').padding(0).backgroundColor(Color.Transparent)
            .onClick((): void => { this.showAddSheet = false; this.connection.addGateway('self-hosted'); })
        } else {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 12 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.qrcode')).fontSize(19).fontColor([this.colors.accent])
              }.width(38).height(38).justifyContent(FlexAlign.Center)
                .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(11))
              Column({ space: 2 }) {
                Text($r('app.string.add_connection_scan_title')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text($r('app.string.add_connection_scan_subtitle')).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
            }.width('100%').padding(14)
          }.id('add-sheet-scan').width('100%').padding(0).backgroundColor(Color.Transparent)
            .onClick((): void => { this.showAddSheet = false; this.connection.addGateway('scan'); })
          Row().width('100%').height(0.5).backgroundColor(this.colors.border).padding({ left: 64, right: 14 })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 12 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.link')).fontSize(19).fontColor([this.colors.foreground])
              }.width(38).height(38).justifyContent(FlexAlign.Center)
                .backgroundColor(this.colors.input).borderRadius(this.colors.corner(11))
              Column({ space: 2 }) {
                Text($r('app.string.pair_manual')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text($r('app.string.add_connection_link_subtitle')).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
            }.width('100%').padding(14)
          }.id('add-sheet-paste-link').width('100%').padding(0).backgroundColor(Color.Transparent)
            .onClick((): void => { this.showAddSheet = false; this.connection.addGateway('paste-link'); })
        }
      }.width('100%').backgroundColor(this.colors.surface).borderRadius(this.colors.corner(18))

      if (this.cloudProfile()) {
        Text($r('app.string.add_connection_companion_note'))
          .fontSize(12).lineHeight(18).fontColor(this.colors.tertiary).width('100%').padding({ left: 4, right: 4 })
      }
    }.width('100%').padding({ left: 20, right: 20, top: 8, bottom: 24 })
  }

  @Builder
  detailValue(label: Resource, content: string) {
    Row({ space: 10 }) {
      Text(label).fontSize(13).fontColor(this.colors.secondary)
      Text(content).fontSize(13).fontColor(this.colors.foreground).textAlign(TextAlign.End)
        .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%')
  }

  @Builder
  hostDetailSheet() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.detailProfile()) {
          XopcSheetHeader({
            title: this.detailProfile()!.name,
            onClose: (): void => { this.showDetailSheet = false; this.editingId = ''; },
          })
          Column({ space: 8 }) {
            this.detailValue($r('app.string.gateways_server_version_label'),
              this.connection.probeState(this.detailProfile()!.gatewayId)?.result?.version || '—')
            this.detailValue($r('app.string.gateways_address_label'),
              this.formatRouteDisplay(this.preferredRoute(this.detailProfile()!)))
            if (this.connection.probeState(this.detailProfile()!.gatewayId)?.result) {
              this.detailValue($r('app.string.gateways_latency'),
                (this.connection.probeState(this.detailProfile()!.gatewayId)?.result?.latencyMs ?? 0).toString() + ' ms')
            }
            if (this.connection.probeState(this.detailProfile()!.gatewayId)?.phase === 'offline') {
              Text(this.probeError(this.connection.probeState(this.detailProfile()!.gatewayId)?.error ?? ''))
                .fontSize(13).lineHeight(19).fontColor(this.colors.danger).width('100%')
            }
          }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.surface)

          if (this.isActiveP2pProfile(this.detailProfile()!)) {
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text($r('app.string.gateways_p2p_path')).fontSize(12).fontColor(this.colors.secondary)
                Row({ space: 6 }) {
                  Text(this.p2pPathLabel(this.p2pPath?.selectedKind ?? 'unknown'))
                    .fontSize(13).fontWeight(FontWeight.Medium)
                    .fontColor(this.p2pPathColor(this.p2pPath?.selectedKind ?? 'unknown'))
                  if (this.p2pRttText(this.p2pPath)) {
                    Text(this.p2pRttText(this.p2pPath)).fontSize(12).fontColor(this.colors.secondary)
                  }
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Button(this.reprobingP2p ? $r('app.string.gateways_p2p_reprobing') : $r('app.string.gateways_p2p_reprobe'))
                .id('gateway-p2p-reprobe-' + this.detailProfile()!.gatewayId)
                .height(36).fontSize(12).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                .padding({ left: 12, right: 12 }).enabled(!this.reprobingP2p && !this.connection.busy)
                .onClick((): void => { void this.reprobeP2p(); })
            }.width('100%').padding(14).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.surface)
          }

          if (this.detailProfile()!.gatewayId === this.connection.activeGatewayId && this.detailProfile()!.routes.length > 1) {
            XopcSectionLabel({ heading: $r('app.string.gateways_routes') })
            Column() {
              ForEach(this.detailProfile()!.routes, (item: XopcRoute, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 8 }) {
                    Column({ space: 3 }) {
                      Text(this.routeLabel(item.kind)).fontSize(14).fontColor(this.colors.foreground)
                      Text(this.formatRouteDisplay(item.url)).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    if (item.id === this.selectedRouteId(this.detailProfile()!)) {
                      SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                    }
                  }.width('100%').padding(12)
                }.id('gateway-route-' + item.id).width('100%').backgroundColor(Color.Transparent)
                  .enabled(!this.connection.busy && item.id !== this.selectedRouteId(this.detailProfile()!))
                  .onClick((): void => { void this.connection.selectRoute(this.detailProfile()!.gatewayId, item.id); })
                if (idx < this.detailProfile()!.routes.length - 1) {
                  Row().width('100%').height(0.5).backgroundColor(this.colors.border).padding({ left: 12, right: 12 })
                }
              }, (item: XopcRoute): string => item.id)
            }.width('100%').backgroundColor(this.colors.surface).borderRadius(this.colors.corner(16))
          }

          Row({ space: 8 }) {
            if (this.detailProfile()!.gatewayId !== this.connection.activeGatewayId) {
              Button($r('app.string.gateways_switch')).id('gateway-switch-' + this.detailProfile()!.gatewayId)
                .layoutWeight(1).height(44).fontSize(14).fontColor(this.colors.onAccent)
                .backgroundColor(this.colors.accent).enabled(this.canSwitch(this.detailProfile()!.gatewayId))
                .onClick((): void => {
                  this.showDetailSheet = false;
                  void this.connection.activate(this.detailProfile()!.gatewayId);
                })
            }
            Button($r('app.string.gateways_check')).id('gateway-check-' + this.detailProfile()!.gatewayId)
              .layoutWeight(1).height(44).fontSize(14).fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
              .enabled(this.connection.probeState(this.detailProfile()!.gatewayId)?.phase !== 'checking' && !this.connection.busy)
              .onClick((): void => {
                void this.connection.probeOne(this.detailProfile()!.gatewayId).then((): void => {
                  if (this.detailProfile() && this.isActiveP2pProfile(this.detailProfile()!)) void this.refreshP2pPath();
                });
              })
          }.width('100%')

          if (this.editingId === this.detailProfile()!.gatewayId) {
            TextInput({ text: this.editedName, placeholder: $r('app.string.gateways_name') })
              .id('gateway-name').height(44).maxLength(80).fontColor(this.colors.foreground).backgroundColor(this.colors.input)
              .onChange((text: string): void => { this.editedName = text; })
            Row({ space: 8 }) {
              Button($r('app.string.cancel')).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
                .enabled(!this.connection.busy).onClick((): void => { this.editingId = ''; })
              Button($r('app.string.save')).id('gateway-rename-save').height(44).backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent).enabled(!this.connection.busy && !!this.editedName.trim())
                .onClick(async (): Promise<void> => {
                  await this.connection.rename(this.detailProfile()!.gatewayId, this.editedName);
                  if (!this.connection.errorMessage) this.editingId = '';
                })
            }.width('100%').justifyContent(FlexAlign.End)
          } else {
            Row({ space: 8 }) {
              Button($r('app.string.gateways_rename')).height(44).fontSize(14).backgroundColor(Color.Transparent)
                .fontColor(this.colors.secondary).enabled(!this.connection.busy)
                .onClick((): void => { this.editingId = this.detailProfile()!.gatewayId; this.editedName = this.detailProfile()!.name; })
              Blank().layoutWeight(1)
              if (this.detailProfile()!.kind !== 'cloud') {
                Button($r('app.string.gateways_remove')).height(44).fontSize(14).backgroundColor(Color.Transparent)
                  .fontColor(this.colors.danger).enabled(!this.connection.busy)
                  .onClick((): void => { void this.remove(this.detailProfile()!); })
              }
            }.width('100%')
          }
        }
      }.width('100%').padding({ left: 20, right: 20, top: 8, bottom: 24 })
    }.width('100%')
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Refresh({ refreshing: $$this.refreshing }) {
        Scroll() {
          Column({ space: 8 }) {
            XopcSectionLabel({ heading: $r('app.string.connections_section_cloud') })
            if (this.cloudProfile()) {
              this.cloudRow(this.cloudProfile()!)
            } else {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  Column() {
                    SymbolGlyph($r('sys.symbol.cloud')).fontSize(19).fontColor([this.colors.accent])
                  }.width(38).height(38).justifyContent(FlexAlign.Center)
                    .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(11))
                  Column({ space: 2 }) {
                    Text($r('app.string.cloud_signin_title')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                    Text($r('app.string.connections_cloud_signin_hint')).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
                }.width('100%').padding(14)
              }.id('connections-inline-cloud-signin').width('100%').padding(0)
                .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18))
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.connection.openCloudSignIn(); })
            }

            XopcSectionLabel({ heading: $r('app.string.connections_section_self_hosted') })
            if (this.selfHostedProfiles().length === 0) {
              Column({ space: 6 }) {
                Text($r('app.string.connections_self_hosted_empty_title'))
                  .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text($r('app.string.connections_self_hosted_empty_subtitle'))
                  .fontSize(12).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
              }.width('100%').padding(20).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18))
            } else {
              Column() {
                ForEach(this.selfHostedProfiles(), (profile: XopcProfile, idx: number) => {
                  this.selfHostedRow(profile)
                  if (idx < this.selfHostedProfiles().length - 1) {
                    Row().width('100%').height(0.5).backgroundColor(this.colors.border).padding({ left: 64, right: 14 })
                  }
                }, (profile: XopcProfile): string => profile.gatewayId + ':' + profile.name)
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(18))
            }

            Text($r('app.string.connections_footer_note'))
              .fontSize(12).lineHeight(18).fontColor(this.colors.tertiary).width('100%').padding({ left: 4, right: 4, top: 4 })

            if (this.connection.busy) {
              Text($r('app.string.gateways_working')).fontColor(this.colors.secondary).padding(8)
            }
            if (this.connection.errorMessage) {
              Text(this.connection.errorMessage === 'ROUTE_SWITCH_FAILED' ? $r('app.string.gateways_route_failed') : $r('app.string.gateways_failed'))
                .id('gateways-error').fontColor(this.colors.danger).padding(8)
            }
          }.width('100%').padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: 28 })
        }.id('gateways-list').width('100%').height('100%').scrollBar(BarState.Off).align(Alignment.Top)
      }.onRefreshing((): void => {
        void this.connection.probeAll().finally((): void => {
          this.refreshing = false;
          void this.refreshP2pPath();
        });
      })
      this.header()
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .bindSheet($$this.showAddSheet, this.addConnectionSheet(), xopcSheetOptions('compact'))
      .bindSheet($$this.showDetailSheet, this.hostDetailSheet(), xopcSheetOptions('large'))
  }
}
