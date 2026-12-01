import {
  installedSpaceExtensionIds,
  MAX_MOBILE_PINNED_SPACES,
  nativeTabChineseLabel,
  pinSpaceToLayout,
  replaceableTabFromMobileTab,
  resetBottomTabsLayout,
  restoreRelocatedNativeTabInLayout,
  swapPinnedSpacesInLayout,
  toneForSpaceSeed,
  unpinSpaceFromLayout,
  XopcBottomTabEditorRequest,
} from '../common/bottomTabLayoutEditor';
import {
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  pinnedSpaceTabId,
  XopcMobileTab,
} from '../common/mobileTabNavigation';
import { xopcClickEffect } from '../common/motionTokens';
import { resolveMobileTabLayout } from '../common/spaceScheduleResolver';
import {
  createEmptySpacesLayout,
  XopcReplaceableMobileTab,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

@ComponentV2
export struct XopcBottomTabEditorSheet {
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Param personalName: string = 'Ada';
  @Param request: XopcBottomTabEditorRequest = { token: 0 };
  @Event onClose: () => void = (): void => {};
  @Event onApplyLayout: (nextLayout: XopcSpacesLayout) => Promise<void> = async (_next: XopcSpacesLayout): Promise<void> => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local selectedTab: XopcMobileTab | '' = '';
  @Local pendingPinSpaceId: string = '';
  @Local statusHint: string = '';
  @Local undoLayout: XopcSpacesLayout | null = null;
  @Local undoMessage: string = '';
  @Local errorMessage: string = '';
  @Local saving: boolean = false;

  aboutToAppear(): void {
    this.syncRequestSelection();
  }

  @Monitor('request')
  private onRequestChanged(): void {
    this.syncRequestSelection();
  }

  private syncRequestSelection(): void {
    const installedIds = installedSpaceExtensionIds(this.spaces);
    const resolved = resolveMobileTabLayout(this.spacesLayout, installedIds);
    const activePins = this.activePinnedEntries();
    if (
      this.request.initialSelectedTab &&
      this.request.initialSelectedTab !== 'ada' &&
      resolved.visibleBottomTabs.includes(this.request.initialSelectedTab)
    ) {
      this.selectedTab = this.request.initialSelectedTab;
    } else {
      this.selectedTab = '';
    }
    if (
      this.request.pendingExtensionId &&
      !activePins.some((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === this.request.pendingExtensionId) &&
      activePins.length >= MAX_MOBILE_PINNED_SPACES
    ) {
      this.pendingPinSpaceId = this.request.pendingExtensionId;
      const lastPin = activePins[activePins.length - 1];
      if (lastPin) this.selectedTab = pinnedSpaceTabId(lastPin.extensionId);
    } else {
      this.pendingPinSpaceId = '';
    }
    this.statusHint = '';
    this.errorMessage = '';
  }

  private installedSpaces(): XopcSpaceSummary[] {
    return this.spaces.filter((s: XopcSpaceSummary): boolean => s.status === 'installed' && s.extensionId.length > 0);
  }

  private activePinnedEntries(): XopcSpaceMobilePinEntry[] {
    const installedIds = new Set<string>(installedSpaceExtensionIds(this.spaces));
    return this.spacesLayout.mobilePins
      .slice()
      .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
      .filter((entry: XopcSpaceMobilePinEntry): boolean => installedIds.has(entry.extensionId));
  }

  private resolvedTabs(): XopcMobileTab[] {
    return resolveMobileTabLayout(this.spacesLayout, installedSpaceExtensionIds(this.spaces)).visibleBottomTabs;
  }

  private relocatedTabs(): XopcReplaceableMobileTab[] {
    return resolveMobileTabLayout(this.spacesLayout, installedSpaceExtensionIds(this.spaces)).relocatedCoreTabs;
  }

  private spaceName(extId: string): string {
    const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.extensionId === extId);
    return found && found.name ? found.name : extId;
  }

  private tabLabel(tab: XopcMobileTab): string {
    if (tab === 'ada') return this.personalName.trim() || 'Ada';
    if (tab === 'conversations') return '对话';
    if (tab === 'workbench') return '工作台';
    if (tab === 'notes') return '笔记';
    if (tab === 'library') return '资料库';
    if (isPinnedSpaceTab(tab)) return this.spaceName(pinnedSpaceIdFromTab(tab));
    return tab;
  }

  private nativeSymbol(tab: XopcReplaceableMobileTab): Resource {
    if (tab === 'conversations') return $r('sys.symbol.ellipsis_bubble');
    if (tab === 'workbench') return $r('sys.symbol.square_grid_2x2');
    if (tab === 'notes') return $r('sys.symbol.doc_text');
    return $r('sys.symbol.doc');
  }

  private selectedNativeTab(): XopcReplaceableMobileTab | undefined {
    if (!this.selectedTab) return undefined;
    return replaceableTabFromMobileTab(this.selectedTab as XopcMobileTab);
  }

  private selectedPinnedSlot(): number | undefined {
    if (!this.selectedTab || !isPinnedSpaceTab(this.selectedTab as XopcMobileTab)) return undefined;
    const extId = pinnedSpaceIdFromTab(this.selectedTab as XopcMobileTab);
    const match = this.activePinnedEntries().find((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === extId);
    return match ? match.slot : undefined;
  }

  private contextHint(): string {
    if (this.statusHint) return this.statusHint;
    if (this.selectedTab) {
      const name = this.tabLabel(this.selectedTab as XopcMobileTab);
      if (isPinnedSpaceTab(this.selectedTab as XopcMobileTab)) {
        return '已选中「' + name + '」：点下方应用替换，或点右上角 × 移除';
      }
      return '已选中「' + name + '」：点下方应用或入口将直接替换此槽位';
    }
    return 'Ada 锁定第 1 位；最多固定 2 个应用，被替换入口自动移至侧栏顶部';
  }

  private async commit(nextLayout: XopcSpacesLayout, summary: string): Promise<void> {
    if (this.saving) return;
    const previous = this.spacesLayout;
    this.saving = true;
    this.errorMessage = '';
    this.statusHint = '';
    try {
      await this.onApplyLayout(nextLayout);
      if (summary.length > 0) {
        this.undoLayout = previous;
        this.undoMessage = summary;
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '更新底栏失败';
    }
    this.saving = false;
  }

  @Builder
  private previewSlot(tab: XopcMobileTab) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column({ space: 2 }) {
        if (tab === 'ada') {
          SymbolGlyph($r('sys.symbol.wand_and_stars'))
            .fontSize(16)
            .fontColor([this.colors.tertiary])
        } else if (isPinnedSpaceTab(tab)) {
          Text((this.tabLabel(tab).slice(0, 1) || 'A').toUpperCase())
            .fontSize(10)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.selectedTab === tab
              ? this.colors.onAccent
              : this.colors.highlightFg(toneForSpaceSeed(pinnedSpaceIdFromTab(tab))))
            .textAlign(TextAlign.Center)
            .width(19)
            .height(19)
            .borderRadius(6)
            .backgroundColor(this.selectedTab === tab
              ? this.colors.accent
              : this.colors.highlightBg(toneForSpaceSeed(pinnedSpaceIdFromTab(tab))))
        } else {
          SymbolGlyph(this.nativeSymbol(tab as XopcReplaceableMobileTab))
            .fontSize(16)
            .fontColor([this.selectedTab === tab ? this.colors.accent : this.colors.secondary])
        }
        Text(this.tabLabel(tab))
          .fontSize(10)
          .fontWeight(this.selectedTab === tab ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(tab === 'ada'
            ? this.colors.tertiary
            : (this.selectedTab === tab ? this.colors.accent : this.colors.foreground))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(48)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .padding({ left: 2, right: 2 })
      .borderRadius(24)
      .backgroundColor(this.selectedTab === tab ? this.colors.accentSoft : Color.Transparent)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        if (tab === 'ada') {
          this.statusHint = 'Ada 永久锁定在第 1 位';
        } else {
          this.statusHint = '';
          this.selectedTab = this.selectedTab === tab ? '' : tab;
        }
      })

      if (isPinnedSpaceTab(tab)) {
        Text('×')
          .fontSize(10)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.panel)
          .textAlign(TextAlign.Center)
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor(this.colors.secondary)
          .offset({ x: -2, y: -2 })
          .onClick((): void => {
            if (this.saving) return;
            const extId = pinnedSpaceIdFromTab(tab);
            const title = this.tabLabel(tab);
            const next = unpinSpaceFromLayout(this.spacesLayout, extId);
            if (this.selectedTab === tab) this.selectedTab = '';
            this.pendingPinSpaceId = '';
            void this.commit(next, '已取消固定「' + title + '」');
          })
      }
    }
    .layoutWeight(1)
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.colors.scrim)
        .onClick((): void => { this.onClose(); })

      Column({ space: 14 }) {
        Row() {
          if (this.spacesLayout.mobilePins.length > 0 || this.spacesLayout.replacedMobileTabs.length > 0) {
            Text('重置')
              .fontSize(14)
              .fontColor(this.colors.accent)
              .padding({ left: 6, right: 6, top: 6, bottom: 6 })
              .onClick((): void => {
                if (this.saving) return;
                void this.commit(resetBottomTabsLayout(this.spacesLayout), '已恢复默认底部导航');
              })
          } else {
            Row().width(44)
          }
          Text('编辑底部导航')
            .fontSize(16)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
          Text('完成')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .padding({ left: 6, right: 6, top: 6, bottom: 6 })
            .onClick((): void => { this.onClose(); })
        }
        .width('100%')

        Scroll() {
          Column({ space: 16 }) {
            if (this.errorMessage.length > 0) {
              Text(this.errorMessage)
                .fontSize(12)
                .fontColor(this.colors.danger)
                .width('100%')
                .padding({ left: 12, right: 12, top: 9, bottom: 9 })
                .borderRadius(12)
                .backgroundColor(this.colors.dangerSoft)
            } else if (this.undoMessage.length > 0 && this.undoLayout) {
              Row({ space: 8 }) {
                Text(this.undoMessage)
                  .fontSize(12)
                  .fontColor(this.colors.foreground)
                  .layoutWeight(1)
                Text('撤销')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent)
                  .onClick((): void => {
                    if (!this.undoLayout || this.saving) return;
                    const prev = this.undoLayout;
                    this.undoLayout = null;
                    this.undoMessage = '';
                    void this.commit(prev, '');
                  })
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 9, bottom: 9 })
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
            }

            Column({ space: 8 }) {
              Row() {
                Text('当前底部导航（点选槽位替换）')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .layoutWeight(1)
                Text(String(this.activePinnedEntries().length) + '/' + String(MAX_MOBILE_PINNED_SPACES))
                  .fontSize(11)
                  .fontColor(this.colors.tertiary)
              }
              .width('100%')

              Row({ space: 4 }) {
                ForEach(this.resolvedTabs(), (tab: XopcMobileTab): void => {
                  this.previewSlot(tab)
                }, (tab: XopcMobileTab): string => tab + ':' + this.selectedTab)
              }
              .width('100%')
              .padding(6)
              .borderRadius(30)
              .backgroundColor(this.colors.panel)

              Row({ space: 8 }) {
                Text(this.contextHint())
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                  .layoutWeight(1)
                if (this.activePinnedEntries().length === 2) {
                  Text('⇄ 互换顺序')
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                    .borderRadius(14)
                    .backgroundColor(this.colors.accentSoft)
                    .onClick((): void => {
                      if (this.saving) return;
                      void this.commit(swapPinnedSpacesInLayout(this.spacesLayout), '已互换两个应用的位置');
                    })
                }
              }
              .width('100%')
            }
            .width('100%')

            if (this.pendingPinSpaceId.length > 0) {
              Column({ space: 8 }) {
                Text('底栏已满 2 个应用，选择要替换为「' + this.spaceName(this.pendingPinSpaceId) + '」的位置：')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .width('100%')
                Row({ space: 8 }) {
                  ForEach(this.activePinnedEntries(), (entry: XopcSpaceMobilePinEntry): void => {
                    Button('替换「' + this.spaceName(entry.extensionId) + '」')
                      .layoutWeight(1)
                      .height(34)
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.onAccent)
                      .backgroundColor(this.colors.accent)
                      .borderRadius(10)
                      .enabled(!this.saving)
                      .onClick((): void => {
                        const targetId = this.pendingPinSpaceId;
                        const existingName = this.spaceName(entry.extensionId);
                        const next = pinSpaceToLayout(this.spacesLayout, targetId, entry.slot);
                        this.pendingPinSpaceId = '';
                        this.selectedTab = pinnedSpaceTabId(targetId);
                        void this.commit(next, '已用「' + this.spaceName(targetId) + '」替换「' + existingName + '」');
                      })
                  }, (entry: XopcSpaceMobilePinEntry): string => entry.extensionId)
                }
                .width('100%')
              }
              .width('100%')
              .padding(12)
              .borderRadius(14)
              .backgroundColor(this.colors.accentSoft)
            }

            if (this.relocatedTabs().length > 0) {
              Column({ space: 8 }) {
                Text('已移入侧栏的原生入口')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                Column() {
                  ForEach(this.relocatedTabs(), (nativeTab: XopcReplaceableMobileTab, idx: number): void => {
                    Row({ space: 10 }) {
                      Row() {
                        SymbolGlyph(this.nativeSymbol(nativeTab))
                          .fontSize(16)
                          .fontColor([this.colors.secondary])
                      }
                      .width(30)
                      .height(30)
                      .borderRadius(8)
                      .backgroundColor(this.colors.grouped)
                      .justifyContent(FlexAlign.Center)

                      Column({ space: 2 }) {
                        Text(nativeTabChineseLabel(nativeTab))
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.foreground)
                        Text(this.selectedNativeTab()
                          ? '将与「' + nativeTabChineseLabel(this.selectedNativeTab()!) + '」互换位置'
                          : '当前在侧栏顶部「快捷入口」')
                          .fontSize(11)
                          .fontColor(this.colors.tertiary)
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start)

                      Text(this.selectedNativeTab()
                        ? '替换「' + nativeTabChineseLabel(this.selectedNativeTab()!) + '」'
                        : '放回底栏')
                        .fontSize(12)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.accent)
                        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                        .borderRadius(14)
                        .backgroundColor(this.colors.accentSoft)
                        .onClick((): void => {
                          if (this.saving) return;
                          const next = restoreRelocatedNativeTabInLayout(
                            this.spacesLayout,
                            nativeTab,
                            this.selectedNativeTab(),
                          );
                          this.selectedTab = '';
                          void this.commit(next, '已将「' + nativeTabChineseLabel(nativeTab) + '」放回底栏');
                        })
                    }
                    .width('100%')
                    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  }, (nativeTab: XopcReplaceableMobileTab): string => nativeTab + ':' + this.selectedTab)
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.colors.panel)
              }
              .width('100%')
            }

            Column({ space: 8 }) {
              Text('可固定的个人应用')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              if (this.installedSpaces().length === 0) {
                Text('还没有已安装的个人应用，前往「我的应用」获取或用对话创建。')
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
                  .width('100%')
                  .padding(14)
                  .borderRadius(16)
                  .backgroundColor(this.colors.panel)
              } else {
                Column({ space: 2 }) {
                  ForEach(this.installedSpaces(), (space: XopcSpaceSummary, idx: number): void => {
                    this.installedSpaceRow(space, idx === this.installedSpaces().length - 1)
                  }, (space: XopcSpaceSummary): string => space.extensionId + ':' + this.selectedTab + ':' + String(this.spacesLayout.mobilePins.length))
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.colors.panel)
              }
            }
            .width('100%')
          }
          .width('100%')
          .padding({ bottom: 20 })
        }
        .layoutWeight(1)
        .scrollBar(BarState.Off)
      }
      .width('100%')
      .constraintSize({ maxHeight: '78%' })
      .padding({ left: 16, right: 16, top: 16, bottom: 20 })
      .borderRadius({ topLeft: 24, topRight: 24 })
      .backgroundColor(this.colors.surface)
    }
    .id('bottom-tab-editor-sheet')
    .width('100%')
    .height('100%')
  }

  @Builder
  private installedSpaceRow(space: XopcSpaceSummary, isLast: boolean) {
    Column() {
      Row({ space: 10 }) {
        Text((space.name || space.extensionId).slice(0, 1).toUpperCase())
          .fontSize(12)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.highlightFg(toneForSpaceSeed(space.extensionId)))
          .textAlign(TextAlign.Center)
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.colors.highlightBg(toneForSpaceSeed(space.extensionId)))

        Column({ space: 2 }) {
          Text(space.name || space.extensionId)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.activePinnedEntries().some((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === space.extensionId)
            ? '已固定在底栏'
            : (space.description || '自定义个人应用'))
            .fontSize(11)
            .fontColor(this.activePinnedEntries().some((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === space.extensionId)
              ? this.colors.accent
              : this.colors.tertiary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.activePinnedEntries().some((e: XopcSpaceMobilePinEntry): boolean => e.extensionId === space.extensionId)) {
          Text('移出')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.grouped)
            .onClick((): void => {
              if (this.saving) return;
              const next = unpinSpaceFromLayout(this.spacesLayout, space.extensionId);
              if (this.selectedTab === pinnedSpaceTabId(space.extensionId)) this.selectedTab = '';
              this.pendingPinSpaceId = '';
              void this.commit(next, '已移出「' + (space.name || space.extensionId) + '」');
            })
        } else {
          Text(this.selectedPinnedSlot() !== undefined
            ? '替换槽位 ' + String(this.selectedPinnedSlot()! + 1)
            : (this.selectedNativeTab() && this.activePinnedEntries().length < MAX_MOBILE_PINNED_SPACES
              ? '替换「' + nativeTabChineseLabel(this.selectedNativeTab()!) + '」'
              : '固定'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.colors.accent)
            .onClick((): void => {
              if (this.saving) return;
              const slot = this.selectedPinnedSlot();
              if (slot !== undefined) {
                const next = pinSpaceToLayout(this.spacesLayout, space.extensionId, slot);
                this.pendingPinSpaceId = '';
                this.selectedTab = pinnedSpaceTabId(space.extensionId);
                void this.commit(next, '已固定「' + (space.name || space.extensionId) + '」到底栏');
              } else if (this.activePinnedEntries().length >= MAX_MOBILE_PINNED_SPACES) {
                this.pendingPinSpaceId = space.extensionId;
              } else {
                const next = pinSpaceToLayout(this.spacesLayout, space.extensionId, undefined, this.selectedNativeTab());
                this.pendingPinSpaceId = '';
                this.selectedTab = '';
                void this.commit(next, '已固定「' + (space.name || space.extensionId) + '」到底栏');
              }
            })
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    }
    .width('100%')
  }
}
