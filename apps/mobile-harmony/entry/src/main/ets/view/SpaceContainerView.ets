import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, xopcBackIcon } from '../common/designTokens';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { sanitizeSpaceAssetPath, XopcSpaceCachedAsset } from '../common/spaceBundleCacheCore';
import {
  XopcSpacePendingApproval,
  XopcSpaceRecordConflictItem,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { gatewaySession } from '../service/gatewaySession';
import {
  createHarmonySpaceBundleCache,
  readHarmonySpaceAssetSync,
  XopcPersistentSpaceRecordsStore,
} from '../service/spaceBundleCache';
import { XopcSpaceNativeBridge, XopcSpaceNotificationPayload } from '../service/spaceNativeBridge';
import { XopcSpaceQuickSettingsSheet } from './SpaceQuickSettingsSheet';
import { XopcSpaceWebView } from './SpaceWebView';

const REFINE_SUGGESTION_CHIPS: string[] = [
  '精简卡片布局',
  '放大文字和按钮',
  '增加今日待办提醒',
  '优化暗色模式对比',
];

@ComponentV2
export struct XopcSpaceContainerView {
  @Param space: XopcSpaceSummary = {
    id: '',
    extensionId: '',
    name: '',
    description: '',
    status: 'draft',
    updatedAt: '',
  };
  @Param isPinnedTabRoot: boolean = false;
  @Param bottomChromeInset: number = 0;
  @Param isPinnedToBottomBar: boolean = false;
  @Param canPinToBottomBar: boolean = false;
  @Param findInPage: string = '';
  @Param externalReloadToken: number = 0;
  @Event onOpenSidebar: () => void = (): void => {};
  @Event onBack: () => void = (): void => {};
  @Event onOpenHub: () => void = (): void => {};
  @Event onToggleBottomPin: () => void = (): void => {};
  @Event onEditBottomTabs: () => void = (): void => {};
  @Event onRefreshSpaces: () => void = (): void => {};
  @Event onOpenSpace: (extensionId: string) => void = (_extensionId: string): void => {};
  @Event onNavigatePath: (path: string) => void = (_path: string): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local loading: boolean = true;
  @Local loadError: string = '';
  @Local entryUrl: string = '';
  @Local releaseId: string = '';
  @Local isOffline: boolean = false;
  @Local pendingCount: number = 0;
  @Local conflicts: XopcSpaceRecordConflictItem[] = [];
  @Local showConflicts: boolean = false;
  @Local showRefineBar: boolean = false;
  @Local showQuickSettings: boolean = false;
  @Local refineText: string = '';
  @Local refineBusy: boolean = false;
  @Local refineNotice: string = '';
  @Local pendingApproval: XopcSpacePendingApproval | null = null;
  @Local seedBannerDismissed: boolean = false;
  @Local seedClearing: boolean = false;
  @Local reloadToken: number = 0;
  @Local isDarkMode: boolean = false;

  private approvalRespond?: (approved: boolean) => void;
  private webController?: webview.WebviewController;
  private recordsHolder?: XopcPersistentSpaceRecordsStore;
  private bridge?: XopcSpaceNativeBridge;
  private activeScope: string = 'default';
  private activeContext?: common.UIAbilityContext;
  private lastLoadedKey: string = '';

  private accountScope(): string {
    const profile = gatewaySession.currentProfile();
    if (!profile) return 'default';
    return profile.gatewayId + '_' + profile.deviceId;
  }

  aboutToAppear(): void {
    void this.prepareSpaceRuntime(false);
  }

  @Monitor('externalReloadToken')
  private onExternalReloadTokenChanged(): void {
    if (this.externalReloadToken > 0) {
      this.reloadToken++;
    }
  }

  @Monitor('space')
  private onSpaceChanged(): void {
    const nextKey = this.space.id + '|' + (this.space.activeReleaseId ?? '') + '|' + this.accountScope();
    if (nextKey === this.lastLoadedKey) return;
    this.seedBannerDismissed = false;
    this.seedClearing = false;
    void this.prepareSpaceRuntime(false);
  }

  private resolveSpaceAssetSync = (relativePath: string): XopcSpaceCachedAsset | undefined => {
    const ctx = this.activeContext;
    if (!ctx || !this.releaseId || !this.space.extensionId) return undefined;
    return readHarmonySpaceAssetSync(ctx, this.activeScope, this.space.extensionId, this.releaseId, relativePath);
  };

  private async prepareSpaceRuntime(forceRefresh: boolean = false): Promise<void> {
    if (!this.space.id) return;
    this.loading = true;
    this.loadError = '';
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const scope = this.accountScope();
    this.activeContext = context;
    this.activeScope = scope;
    const cache = createHarmonySpaceBundleCache(context);
    const recordsHolder = new XopcPersistentSpaceRecordsStore(context, scope);
    await recordsHolder.ensureLoaded();
    this.recordsHolder = recordsHolder;

    const isDark = context.config.colorMode === 0;
    this.isDarkMode = isDark;
    const bridge = new XopcSpaceNativeBridge(
      context,
      this.space,
      scope,
      recordsHolder,
      this.isPinnedTabRoot ? 'tab' : 'fullscreen',
      this.isPinnedTabRoot ? this.bottomChromeInset : 0,
      isDark,
      {
        dispatchToWeb: (jsonPayload: string): void => {
          this.webController?.runJavaScript(
            'window.__XOPC_DISPATCH_HOST_MESSAGE__ && window.__XOPC_DISPATCH_HOST_MESSAGE__(' + JSON.stringify(jsonPayload) + ');',
          ).catch((): void => {});
        },
        onConnectivityChanged: (offline: boolean, pending: number): void => {
          this.isOffline = offline;
          this.pendingCount = pending;
          this.conflicts = recordsHolder.store.conflicts(scope, this.space.extensionId);
        },
        onRequestApproval: (approval: XopcSpacePendingApproval, respond: (approved: boolean) => void): void => {
          if (this.approvalRespond) {
            this.approvalRespond(false);
          }
          this.pendingApproval = approval;
          this.approvalRespond = respond;
        },
        onShowNotification: (notification: XopcSpaceNotificationPayload): void => {
          const text = notification.message && notification.message.length > 0
            ? notification.title + ' · ' + notification.message
            : notification.title;
          xopcToast(this.getUIContext(), text);
        },
        onOpenSpace: (targetExtensionId: string): void => {
          this.onOpenSpace(targetExtensionId);
        },
        onNavigatePath: (path: string): void => {
          this.onNavigatePath(path);
        },
      },
    );
    this.bridge = bridge;

    const targetRelease = this.space.activeReleaseId ?? '';
    if (!targetRelease) {
      this.loading = false;
      this.loadError = '这个应用还在准备中，完成后即可在手机打开。';
      return;
    }

    this.lastLoadedKey = this.space.id + '|' + targetRelease + '|' + scope;

    // Immutable releaseId bundles are served cache-first for instant startup and offline reliability.
    const hasCached = !forceRefresh && await cache.hasBundle(scope, this.space.extensionId, targetRelease);
    if (hasCached) {
      const entry = await cache.readEntrypoint(scope, this.space.extensionId, targetRelease);
      this.releaseId = targetRelease;
      this.entryUrl = 'https://' + this.space.extensionId + '.space.xopc.invalid/' + targetRelease + '/' + entry;
      this.loading = false;
      this.reloadToken++;
      void bridge.flushPendingMutations();
      this.pendingCount = recordsHolder.store.pendingMutationCount(scope, this.space.extensionId);
      this.conflicts = recordsHolder.store.conflicts(scope, this.space.extensionId);
      return;
    }

    try {
      const manifest = await spacesRepository.fetchBundle(this.space.id, targetRelease);
      await cache.store(manifest, scope);
      const entry = sanitizeSpaceAssetPath(manifest.entrypoint) ?? 'ui/index.html';
      this.releaseId = manifest.releaseId;
      this.entryUrl = 'https://' + manifest.extensionId + '.space.xopc.invalid/' + manifest.releaseId + '/' + entry;
      this.isOffline = false;
      this.loading = false;
      this.reloadToken++;
      void bridge.flushPendingMutations();
    } catch (err) {
      const fallbackHasCached = await cache.hasBundle(scope, this.space.extensionId, targetRelease);
      if (fallbackHasCached) {
        const entry = await cache.readEntrypoint(scope, this.space.extensionId, targetRelease);
        this.releaseId = targetRelease;
        this.entryUrl = 'https://' + this.space.extensionId + '.space.xopc.invalid/' + targetRelease + '/' + entry;
        this.isOffline = true;
        this.loading = false;
        this.reloadToken++;
      } else {
        this.loading = false;
        this.loadError = '电脑暂时离线，恢复连接后点击重试即可打开。';
      }
    }
    this.pendingCount = recordsHolder.store.pendingMutationCount(scope, this.space.extensionId);
    this.conflicts = recordsHolder.store.conflicts(scope, this.space.extensionId);
  }

  private async submitRefine(): Promise<void> {
    const instruction = this.refineText.trim();
    if (!instruction || this.refineBusy) return;
    this.refineBusy = true;
    this.refineNotice = '';
    try {
      await spacesRepository.submitMobileRefine(this.space.id, instruction);
      this.refineText = '';
      this.refineNotice = '已交给 Ada 在后台微调，完成后会提醒你一键切换。';
    } catch (err) {
      this.refineNotice = '提交失败：' + (err instanceof Error ? err.message : String(err));
    }
    this.refineBusy = false;
  }

  private async resolveFirstConflict(keepClient: boolean): Promise<void> {
    const holder = this.recordsHolder;
    const first = this.conflicts[0];
    if (!holder || !first) return;
    const scope = this.accountScope();
    if (keepClient) {
      holder.store.resolveConflictKeepClient(scope, this.space.extensionId, first);
      await holder.persist();
      await this.bridge?.flushPendingMutations();
    } else {
      holder.store.resolveConflictKeepServer(scope, this.space.extensionId, first.clientMutationId);
      await holder.persist();
    }
    this.conflicts = holder.store.conflicts(scope, this.space.extensionId);
    this.pendingCount = holder.store.pendingMutationCount(scope, this.space.extensionId);
    if (this.conflicts.length === 0) this.showConflicts = false;
  }

  private async clearSeedDataInline(): Promise<void> {
    if (!this.space.id || this.seedClearing) return;
    this.seedClearing = true;
    try {
      await spacesRepository.clearSpaceSeedRecords(this.space.id);
      this.seedBannerDismissed = true;
      this.onRefreshSpaces();
      this.reloadToken++;
    } catch (_err) {
      // Keep banner visible for retry.
    }
    this.seedClearing = false;
  }

  private answerApproval(approved: boolean): void {
    const respond = this.approvalRespond;
    this.pendingApproval = null;
    this.approvalRespond = undefined;
    if (respond) respond(approved);
  }

  @Builder
  private quickSettingsSheetBuilder() {
    XopcSpaceQuickSettingsSheet({
      space: this.space,
      isPinnedToBottomBar: this.isPinnedToBottomBar,
      canPinToBottomBar: this.canPinToBottomBar,
      onToggleBottomPin: (): void => { this.onToggleBottomPin(); },
      onEditBottomTabs: (): void => { this.onEditBottomTabs(); },
      onRefine: (): void => { this.showRefineBar = true; },
      onOpenHub: (): void => { this.onOpenHub(); },
      onAppearanceApplied: (updated: XopcSpaceSummary): void => {
        if (this.bridge) {
          this.bridge.accentPreset = updated.accentPreset;
          this.bridge.pushEnvironmentUpdate();
        }
        this.onRefreshSpaces();
      },
      onRolledBack: (_updated: XopcSpaceSummary): void => {
        this.onRefreshSpaces();
        void this.prepareSpaceRuntime(true);
      },
      onSeedCleared: (): void => {
        this.onRefreshSpaces();
        this.reloadToken++;
      },
      onClose: (): void => { this.showQuickSettings = false; },
    })
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        Stack({ alignContent: Alignment.Center }) {
          Row({ space: 8 }) {
            if (this.isPinnedTabRoot) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
              }
              .id('space-open-sidebar')
              .width(44)
              .height(44)
              .padding(0)
              .backgroundColor(this.colors.panel)
              .hitTestBehavior(HitTestMode.Default)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onOpenSidebar(); })
            } else {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
              }
              .id('space-back')
              .width(44)
              .height(44)
              .padding(0)
              .backgroundColor(this.colors.panel)
              .hitTestBehavior(HitTestMode.Default)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onBack(); })
            }

            Blank().layoutWeight(1)

            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
            }
            .id('space-reload')
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText('刷新应用')
            .onClick((): void => { void this.prepareSpaceRuntime(true); })

            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.gearshape')).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
            }
            .id('space-settings')
            .width(44)
            .height(44)
            .padding(0)
            .backgroundColor(this.colors.panel)
            .hitTestBehavior(HitTestMode.Default)
            .clickEffect(xopcClickEffect())
            .accessibilityText('应用设置')
            .onClick((): void => { this.showQuickSettings = true; })
          }
          .width('100%')
          .height(44)
          .alignItems(VerticalAlign.Center)
          .hitTestBehavior(HitTestMode.None)

          Column({ space: 2 }) {
            Text(this.space.name || this.space.extensionId)
              .fontSize(16)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.isOffline || this.pendingCount > 0 || this.conflicts.length > 0) {
              Row({ space: 6 }) {
                if (this.isOffline) {
                  Text('离线已保存')
                    .fontSize(10)
                    .fontColor(this.colors.warningForeground)
                    .backgroundColor(this.colors.warningFill)
                    .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                    .borderRadius(6)
                }
                if (this.pendingCount > 0) {
                  Text('待同步 ' + this.pendingCount.toString())
                    .fontSize(10)
                    .fontColor(this.colors.secondary)
                }
                if (this.conflicts.length > 0) {
                  Text('冲突 ' + this.conflicts.length.toString())
                    .fontSize(10)
                    .fontColor(this.colors.danger)
                    .onClick((): void => { this.showConflicts = true; })
                }
              }
            }
          }
          .constraintSize({ minHeight: 44, maxWidth: '48%' })
          .padding({ left: 16, right: 16, top: 4, bottom: 4 })
          .borderRadius(22)
          .backgroundColor(this.colors.panel)
          .alignItems(HorizontalAlign.Center)
          .justifyContent(FlexAlign.Center)
        }
        .width('100%')
        .padding({
          left: XOPC_PAGE_PADDING_X,
          right: XOPC_PAGE_PADDING_X,
          top: 8,
          bottom: 8,
        })
        .backgroundColor(Color.Transparent)

        if (!this.seedBannerDismissed && (this.space.seedRecordCount ?? 0) > 0) {
          Row({ space: 8 }) {
            Text('当前含 ' + (this.space.seedRecordCount ?? 0).toString() + ' 条示例记录供你试用')
              .fontSize(12)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            Button(this.seedClearing ? '清空中…' : '一键清空', { type: ButtonType.Normal })
              .id('space-clear-seed-inline')
              .height(28)
              .padding({ left: 10, right: 10 })
              .borderRadius(this.colors.corner(8))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
              .backgroundColor(Color.Transparent)
              .enabled(!this.seedClearing)
              .onClick((): void => { void this.clearSeedDataInline(); })
            Button('忽略', { type: ButtonType.Normal })
              .height(28)
              .padding({ left: 6, right: 6 })
              .borderRadius(this.colors.corner(8))
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .backgroundColor(Color.Transparent)
              .onClick((): void => { this.seedBannerDismissed = true; })
          }
          .width('100%')
          .padding({ left: 14, right: 10, top: 6, bottom: 6 })
          .backgroundColor(this.colors.accentSoft)
          .alignItems(VerticalAlign.Center)
        }

        if (this.loading) {
          Column({ space: 10 }) {
            LoadingProgress().width(32).height(32).color(this.colors.accent)
            Text('正在加载应用…').fontSize(14).fontColor(this.colors.secondary)
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        } else if (this.loadError) {
          Column({ space: 12 }) {
            Text(this.loadError)
              .fontSize(14)
              .fontColor(this.colors.secondary)
              .textAlign(TextAlign.Center)
              .padding({ left: 24, right: 24 })
            Button('重试')
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .onClick((): void => { void this.prepareSpaceRuntime(); })
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        } else if (this.bridge && this.entryUrl) {
          Column() {
            XopcSpaceWebView({
              entryUrl: this.entryUrl,
              extensionId: this.space.extensionId,
              releaseId: this.releaseId,
              surface: this.isPinnedTabRoot ? 'tab' : 'fullscreen',
              tabBarInsetVp: this.isPinnedTabRoot ? this.bottomChromeInset : 0,
              isDarkMode: this.isDarkMode,
              readAsset: this.resolveSpaceAssetSync,
              jsProxy: this.bridge.jsProxy,
              reloadToken: this.reloadToken,
              findInPage: this.findInPage,
              onControllerReady: (ctrl: webview.WebviewController): void => {
                this.webController = ctrl;
              },
            })
          }
          .width('100%')
          .layoutWeight(1)
        }

        if (this.showRefineBar) {
          Column({ space: 8 }) {
            Row() {
              Text('让 Ada 修改这个应用')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
                .layoutWeight(1)
              Button('收起', { type: ButtonType.Normal })
                .id('space-refine-close')
                .height(30)
                .padding({ left: 10, right: 10 })
                .borderRadius(this.colors.corner(8))
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .backgroundColor(Color.Transparent)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { this.showRefineBar = false; })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            Scroll() {
              Row({ space: 6 }) {
                ForEach(REFINE_SUGGESTION_CHIPS, (chip: string): void => {
                  Text(chip)
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .borderRadius(12)
                    .onClick((): void => {
                      this.refineText = this.refineText.trim().length === 0 ? chip : this.refineText + ' ' + chip;
                    })
                }, (chip: string): string => chip)
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%')

            Row({ space: 8 }) {
              TextInput({ placeholder: '描述想微调的布局或功能…', text: this.refineText })
                .layoutWeight(1)
                .height(40)
                .fontSize(14)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(12)
                .onChange((val: string): void => { this.refineText = val; })
              Button(this.refineBusy ? '…' : '发送')
                .height(40)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .enabled(!this.refineBusy && this.refineText.trim().length > 0)
                .onClick((): void => { void this.submitRefine(); })
            }
            .width('100%')

            if (this.refineNotice) {
              Text(this.refineNotice).fontSize(12).fontColor(this.colors.secondary).width('100%')
            }
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 10, bottom: 10 + (this.isPinnedTabRoot ? this.bottomChromeInset : 0) })
          .backgroundColor(this.colors.panel)
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.surface)

      if (this.pendingApproval) {
        Column() {
          Column({ space: 12 }) {
            Text(this.pendingApproval.title)
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .width('100%')
            Text(this.pendingApproval.summary)
              .fontSize(14)
              .fontColor(this.colors.secondary)
              .width('100%')
            ForEach(this.pendingApproval.details, (detail: string): void => {
              Text('• ' + detail).fontSize(13).fontColor(this.colors.secondary).width('100%')
            }, (detail: string): string => detail)
            Row({ space: 10 }) {
              Button('允许继续')
                .layoutWeight(1)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .onClick((): void => { this.answerApproval(true); })
              Button('取消')
                .layoutWeight(1)
                .backgroundColor(this.colors.input)
                .fontColor(this.colors.foreground)
                .onClick((): void => { this.answerApproval(false); })
            }
            .width('100%')
          }
          .width('86%')
          .padding(18)
          .borderRadius(16)
          .backgroundColor(this.colors.panel)
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .backgroundColor(this.colors.scrim)
      }

      if (this.showConflicts && this.conflicts.length > 0) {
        Column() {
          Column({ space: 12 }) {
            Text('离线同步冲突')
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .width('100%')
            Text(this.conflicts[0].collection + ' · ' + this.conflicts[0].recordId
              + '（电脑端 v' + this.conflicts[0].serverRecord.version.toString() + '）')
              .fontSize(13)
              .fontColor(this.colors.secondary)
              .width('100%')
            Text('电脑端：' + this.conflicts[0].serverRecord.dataJson)
              .fontSize(12)
              .fontColor(this.colors.foreground)
              .width('100%')
            if (this.conflicts[0].clientDataJson) {
              Text('手机离线：' + this.conflicts[0].clientDataJson)
                .fontSize(12)
                .fontColor(this.colors.accent)
                .width('100%')
            }
            Row({ space: 10 }) {
              Button('采用手机修改')
                .layoutWeight(1)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .onClick((): void => { void this.resolveFirstConflict(true); })
              Button('保留电脑端')
                .layoutWeight(1)
                .backgroundColor(this.colors.input)
                .fontColor(this.colors.foreground)
                .onClick((): void => { void this.resolveFirstConflict(false); })
            }
            .width('100%')
          }
          .width('86%')
          .padding(18)
          .borderRadius(16)
          .backgroundColor(this.colors.panel)
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .backgroundColor(this.colors.scrim)
        .onClick((): void => { this.showConflicts = false; })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.surface)
    .bindSheet($$this.showQuickSettings, this.quickSettingsSheetBuilder, xopcSheetOptions('large'))
  }
}
