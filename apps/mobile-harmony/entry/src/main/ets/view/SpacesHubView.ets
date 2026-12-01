import { XOPC_PAGE_PADDING_X } from '../common/designTokens';
import {
  createEmptySpacesLayout,
  XopcReplaceableMobileTab,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
  XopcStoreAppItem,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { XOPC_PAGE_HEADER_HEIGHT_VP, XopcPageHeader } from './MobileComponents';

interface SpaceStarterTemplate {
  title: string;
  idea: string;
}

const STARTER_TEMPLATES: SpaceStarterTemplate[] = [
  { title: '晨间简报', idea: '做一个清爽的晨间简报个人应用：顶部显示今日问候和完成进度，中间列出今日 3 件最重要的待办并支持一键离线勾选' },
  { title: '饮水与运动', idea: '做一个简洁的每日饮水与运动打卡小应用，记录每次喝水毫升数与运动分钟数，展示今日目标进度和最近 7 天趋势' },
  { title: '阅读清单', idea: '做一个阅读清单与灵感摘录应用，支持添加文章标题、链接、主题标签和笔记，并按待读/在读/已读筛选' },
  { title: '订阅账单', idea: '做一个个人订阅与月度账单追踪小应用，记录续费日期、金额和分类，高亮即将续费项' },
  { title: '习惯打卡', idea: '做一个极简微习惯打卡应用，展示每日核心习惯、连续天数和本周热力点，点击即可离线打卡' },
  { title: '旅行预算', idea: '做一个旅行行程与预算追踪小应用，按日期分组展示行程项、是否已预订状态以及总预算汇总' },
];

@ComponentV2
export struct XopcSpacesHubView {
  @Param spaces: XopcSpaceSummary[] = [];
  @Param spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  @Event onBack: () => void = (): void => {};
  @Event onRefresh: () => void = (): void => {};
  @Event onOpenSpace: (space: XopcSpaceSummary) => void = (_space: XopcSpaceSummary): void => {};
  @Event onLayoutUpdated: (layout: XopcSpacesLayout) => void = (_layout: XopcSpacesLayout): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local showCreate: boolean = false;
  @Local createName: string = '';
  @Local createIdea: string = '';
  @Local busy: boolean = false;
  @Local statusMessage: string = '';
  @Local storeApps: XopcStoreAppItem[] = [];
  @Local installingPackage: string = '';

  aboutToAppear(): void {
    void this.loadStoreApps();
  }

  private async loadStoreApps(): Promise<void> {
    try {
      this.storeApps = await spacesRepository.listStoreApps();
    } catch (_err) {
      // Offline / unreachable store gracefully falls back to local quick-create prompt.
    }
  }

  private async installFromStore(item: XopcStoreAppItem): Promise<void> {
    if (this.busy || this.installingPackage.length > 0) return;
    this.installingPackage = item.name;
    this.statusMessage = '';
    try {
      const installed = await spacesRepository.installStoreApp(item.name);
      this.onRefresh();
      await this.loadStoreApps();
      this.onOpenSpace(installed);
    } catch (err) {
      this.statusMessage = '安装应用失败：' + (err instanceof Error ? err.message : String(err));
    }
    this.installingPackage = '';
  }

  private async upgradeInstalled(item: XopcStoreAppItem): Promise<void> {
    if (!item.installedAppId || this.busy || this.installingPackage.length > 0) return;
    this.installingPackage = item.name;
    this.statusMessage = '';
    try {
      await spacesRepository.upgradeStoreApp(item.installedAppId);
      this.onRefresh();
      await this.loadStoreApps();
    } catch (err) {
      this.statusMessage = '升级应用失败：' + (err instanceof Error ? err.message : String(err));
    }
    this.installingPackage = '';
  }

  private isPinned(extensionId: string): boolean {
    return this.spacesLayout.mobilePins.some(
      (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === extensionId,
    );
  }

  private async togglePin(space: XopcSpaceSummary): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.statusMessage = '';
    try {
      const existing = this.spacesLayout.mobilePins.slice();
      let nextPins: XopcSpaceMobilePinEntry[];
      if (this.isPinned(space.extensionId)) {
        nextPins = existing
          .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId !== space.extensionId)
          .map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
            slot: idx,
            extensionId: entry.extensionId,
            mode: entry.mode,
          }));
      } else {
        const trimmed = existing.slice(0, 1);
        trimmed.push({
          slot: trimmed.length,
          extensionId: space.extensionId,
          mode: 'fixed',
        });
        nextPins = trimmed.map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
          slot: idx,
          extensionId: entry.extensionId,
          mode: entry.mode,
        }));
      }
      const nextReplaced: XopcReplaceableMobileTab[] = nextPins.length === 0
        ? []
        : (nextPins.length === 1 ? ['library'] : ['library', 'notes']);
      const updated = await spacesRepository.patchLayout({
        mobilePins: nextPins,
        replacedMobileTabs: nextReplaced,
      });
      this.onLayoutUpdated(updated);
    } catch (err) {
      this.statusMessage = '更新固定栏失败：' + (err instanceof Error ? err.message : String(err));
    }
    this.busy = false;
  }

  private async submitCreate(): Promise<void> {
    const name = this.createName.trim();
    const idea = this.createIdea.trim();
    if (!idea || this.busy) return;
    this.busy = true;
    this.statusMessage = '';
    try {
      const created = await spacesRepository.createSpace(name, idea);
      this.createName = '';
      this.createIdea = '';
      this.showCreate = false;
      this.onRefresh();
      this.onOpenSpace(created);
    } catch (err) {
      this.statusMessage = '创建应用失败：' + (err instanceof Error ? err.message : String(err));
    }
    this.busy = false;
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.statusMessage) {
          Text(this.statusMessage)
            .fontSize(12)
            .fontColor(this.colors.danger)
            .width('100%')
            .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 8 })
        }

        if (this.spaces.length === 0 && this.storeApps.length === 0) {
          Column({ space: 12 }) {
            Text('还没有自定义应用')
              .fontSize(16)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            Text('让 Ada 为你生成专属晨间简报、习惯打卡或阅读工作台，并支持固定到底部栏。')
              .fontSize(13)
              .fontColor(this.colors.secondary)
              .textAlign(TextAlign.Center)
              .padding({ left: 28, right: 28 })
            Button('创建第一个应用')
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .onClick((): void => {
                this.statusMessage = '';
                this.showCreate = true;
              })
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        } else {
          List({ space: 10 }) {
            if (this.spaces.length > 0) {
              ListItem() {
                Text('已安装的应用')
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ top: 4, bottom: 2 })
              }
              ForEach(this.spaces, (space: XopcSpaceSummary): void => {
                ListItem() {
                  Row({ space: 12 }) {
                    Column({ space: 4 }) {
                      Text(space.name || space.extensionId)
                        .fontSize(16)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      if (space.description) {
                        Text(space.description)
                          .fontSize(13)
                          .fontColor(this.colors.secondary)
                          .maxLines(2)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      }
                      Text(this.isPinned(space.extensionId) ? '已固定到底部导航栏' : ('状态：' + space.status))
                        .fontSize(11)
                        .fontColor(this.isPinned(space.extensionId) ? this.colors.accent : this.colors.secondary)
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)

                    Button(this.isPinned(space.extensionId) ? '取消固定' : '固定底栏')
                      .height(34)
                      .fontSize(12)
                      .backgroundColor(this.isPinned(space.extensionId) ? this.colors.accentSoft : this.colors.input)
                      .fontColor(this.isPinned(space.extensionId) ? this.colors.accent : this.colors.foreground)
                      .enabled(!this.busy)
                      .onClick((): void => { void this.togglePin(space); })
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.colors.panel)
                  .onClick((): void => { this.onOpenSpace(space); })
                }
              }, (space: XopcSpaceSummary): string => space.id || space.extensionId)
            }

            if (this.storeApps.length > 0) {
              ListItem() {
                Text('精选应用商店 · 一键安装即用')
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ top: this.spaces.length > 0 ? 12 : 4, bottom: 2 })
              }
              ForEach(this.storeApps, (item: XopcStoreAppItem): void => {
                ListItem() {
                  Row({ space: 12 }) {
                    if (item.iconUrl) {
                      Image(item.iconUrl)
                        .width(42)
                        .height(42)
                        .borderRadius(11)
                        .objectFit(ImageFit.Cover)
                    } else {
                      Text(item.displayName.slice(0, 1))
                        .width(42)
                        .height(42)
                        .borderRadius(11)
                        .backgroundColor(this.colors.accentSoft)
                        .fontColor(this.colors.accent)
                        .fontSize(16)
                        .fontWeight(FontWeight.Medium)
                        .textAlign(TextAlign.Center)
                    }
                    Column({ space: 4 }) {
                      Row({ space: 6 }) {
                        Text(item.displayName)
                          .fontSize(15)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.foreground)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                        if (item.verified) {
                          Text('官方')
                            .fontSize(10)
                            .fontColor(this.colors.accent)
                            .backgroundColor(this.colors.accentSoft)
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(6)
                        }
                      }
                      if (item.description) {
                        Text(item.description)
                          .fontSize(12)
                          .fontColor(this.colors.secondary)
                          .maxLines(2)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      }
                      Text('v' + item.latestVersion + ' · 仅本地离线')
                        .fontSize(11)
                        .fontColor(this.colors.secondary)
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)

                    if (item.installedAppId && item.updateAvailable) {
                      Button(this.installingPackage === item.name ? '升级中…' : '升级')
                        .height(34)
                        .fontSize(12)
                        .backgroundColor(this.colors.accent)
                        .fontColor(this.colors.onAccent)
                        .enabled(this.installingPackage.length === 0)
                        .onClick((): void => { void this.upgradeInstalled(item); })
                    } else if (item.installedAppId) {
                      Button('打开')
                        .height(34)
                        .fontSize(12)
                        .backgroundColor(this.colors.accentSoft)
                        .fontColor(this.colors.accent)
                        .onClick((): void => {
                          const found = this.spaces.find((s: XopcSpaceSummary): boolean => s.id === item.installedAppId);
                          if (found) this.onOpenSpace(found);
                        })
                    } else {
                      Button(this.installingPackage === item.name ? '安装中…' : '安装')
                        .height(34)
                        .fontSize(12)
                        .backgroundColor(this.colors.accent)
                        .fontColor(this.colors.onAccent)
                        .enabled(this.installingPackage.length === 0)
                        .onClick((): void => { void this.installFromStore(item); })
                    }
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(14)
                  .backgroundColor(this.colors.panel)
                }
              }, (item: XopcStoreAppItem): string => item.name + ':' + (item.installedVersion ?? '') + ':' + (item.updateAvailable ? '1' : '0'))
            }
          }
          .width('100%')
          .layoutWeight(1)
          .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, bottom: 16 })
        }
      }
      .width('100%')
      .height('100%')
      .padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
      .backgroundColor(this.colors.surface)

      XopcPageHeader({
        heading: '我的应用',
        showStaticTitle: true,
        backVisible: true,
        backId: 'spaces-hub-back',
        onBack: (): void => { this.onBack(); },
        secondaryActionLabel: '刷新',
        secondaryActionIcon: $r('sys.symbol.arrow_clockwise'),
        secondaryActionId: 'spaces-hub-refresh',
        onSecondaryAction: (): void => {
          this.onRefresh();
          void this.loadStoreApps();
        },
        actionLabel: '新建',
        actionIcon: $r('sys.symbol.plus'),
        actionId: 'spaces-hub-create',
        actionTone: 'accent',
        onAction: (): void => {
          this.statusMessage = '';
          this.showCreate = true;
        },
      })

      if (this.showCreate) {
        Column() {
          Column({ space: 12 }) {
            Text('新建自定义应用')
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .width('100%')
            Scroll() {
              Row({ space: 6 }) {
                ForEach(STARTER_TEMPLATES, (tpl: SpaceStarterTemplate): void => {
                  Text(tpl.title)
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .borderRadius(10)
                    .onClick((): void => {
                      this.createName = tpl.title;
                      this.createIdea = tpl.idea;
                    })
                }, (tpl: SpaceStarterTemplate): string => tpl.title)
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%')

            TextInput({ placeholder: '应用名称（可选，留空自动命名）', text: this.createName })
              .height(42)
              .fontSize(14)
              .fontColor(this.colors.foreground)
              .backgroundColor(this.colors.input)
              .borderRadius(12)
              .onChange((val: string): void => { this.createName = val; })

            TextInput({ placeholder: '想在这个应用里看什么、做什么？', text: this.createIdea })
              .height(72)
              .fontSize(14)
              .fontColor(this.colors.foreground)
              .backgroundColor(this.colors.input)
              .borderRadius(12)
              .onChange((val: string): void => { this.createIdea = val; })

            if (this.statusMessage) {
              Text(this.statusMessage)
                .fontSize(12)
                .fontColor(this.colors.danger)
                .width('100%')
            }

            Row({ space: 10 }) {
              Button('取消')
                .layoutWeight(1)
                .backgroundColor(this.colors.input)
                .fontColor(this.colors.foreground)
                .onClick((): void => { this.showCreate = false; })
              Button(this.busy ? '创建中…' : '创建')
                .layoutWeight(1)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .enabled(!this.busy && this.createIdea.trim().length > 0)
                .onClick((): void => { void this.submitCreate(); })
            }
            .width('100%')
          }
          .width('88%')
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
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.surface)
  }
}
