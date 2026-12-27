import {
  XOPC_BUTTON_HEIGHT_LG,
  XOPC_BUTTON_HEIGHT_MD,
  XOPC_BUTTON_HEIGHT_SM,
  XOPC_RADIUS_MD,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import {
  XopcSpaceAccentPreset,
  XopcSpaceQuickSettingsPatch,
  XopcSpaceReleaseSummary,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { XopcListSkeleton, XopcSheetHeader } from './MobileComponents';
import { XopcSpaceShareSheet } from './SpaceShareSheet';

interface AccentPresetOption {
  id: XopcSpaceAccentPreset;
  label: string;
}

const ICON_CHOICES: string[] = ['✨', '☕️', '💧', '💳', '🔥', '📚', '✈️', '☀️', '🥗', '🌙', '🧠', '🐾'];

const ACCENT_PRESETS: AccentPresetOption[] = [
  { id: 'default', label: '默认蓝' },
  { id: 'emerald', label: '翡翠绿' },
  { id: 'clay', label: '暖陶橙' },
  { id: 'slate', label: '沉静灰' },
];

function parseAccentPreset(raw?: string): XopcSpaceAccentPreset {
  if (raw === 'emerald' || raw === 'clay' || raw === 'slate') {
    return raw;
  }
  return 'default';
}

@ComponentV2
export struct XopcSpaceQuickSettingsSheet {
  @Param space: XopcSpaceSummary = {
    id: '',
    extensionId: '',
    name: '',
    description: '',
    status: 'draft',
    updatedAt: '',
  };
  @Param isPinnedToBottomBar: boolean = false;
  @Param canPinToBottomBar: boolean = false;
  @Event onToggleBottomPin: () => void = (): void => {};
  @Event onEditBottomTabs: () => void = (): void => {};
  @Event onRefine: () => void = (): void => {};
  @Event onOpenHub: () => void = (): void => {};
  @Event onAppearanceApplied: (updated: XopcSpaceSummary) => void = (_updated: XopcSpaceSummary): void => {};
  @Event onRolledBack: (updated: XopcSpaceSummary) => void = (_updated: XopcSpaceSummary): void => {};
  @Event onSeedCleared: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local editedName: string = '';
  @Local selectedIcon: string = '✨';
  @Local selectedAccent: XopcSpaceAccentPreset = 'default';
  @Local releases: XopcSpaceReleaseSummary[] = [];
  @Local permissions: string[] = [];
  @Local loadingDetail: boolean = true;
  @Local saving: boolean = false;
  @Local statusBanner: string = '';
  @Local errorMessage: string = '';
  @Local showShareSheet: boolean = false;

  aboutToAppear(): void {
    this.editedName = this.space.name;
    this.selectedIcon = this.space.icon && this.space.icon.length > 0 ? this.space.icon : '✨';
    this.selectedAccent = parseAccentPreset(this.space.accentPreset);
    void this.loadDetail();
  }

  private subtitleText(): string {
    if (this.space.activeReleaseVersion !== undefined) {
      return '版本 v' + this.space.activeReleaseVersion.toString() + ' · 本地离线可用';
    }
    return '本地离线可用';
  }

  private async loadDetail(): Promise<void> {
    if (!this.space.id) {
      this.loadingDetail = false;
      return;
    }
    this.loadingDetail = true;
    try {
      const detail = await spacesRepository.fetchSpaceDetailWithReleases(this.space.id);
      this.releases = detail.releases;
      this.permissions = detail.permissions;
    } catch (_err) {
      // Keep graceful offline fallback.
    }
    this.loadingDetail = false;
  }

  private async saveAppearance(patch: XopcSpaceQuickSettingsPatch): Promise<void> {
    if (!this.space.id || this.saving) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      const updated = await spacesRepository.updateSpaceQuickSettings(this.space.id, patch);
      this.statusBanner = '已即时生效';
      this.onAppearanceApplied(updated);
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '保存设置失败';
    }
    this.saving = false;
  }

  private async clearSeedData(): Promise<void> {
    if (!this.space.id || this.saving) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      const res = await spacesRepository.clearSpaceSeedRecords(this.space.id);
      this.statusBanner = '已清空 ' + res.clearedCount.toString() + ' 条示例数据';
      this.onSeedCleared();
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '清空示例数据失败';
    }
    this.saving = false;
  }

  private async rollback(releaseId: string): Promise<void> {
    if (!this.space.id || this.saving) return;
    this.saving = true;
    this.errorMessage = '';
    try {
      const updated = await spacesRepository.rollbackSpace(this.space.id, releaseId);
      this.onRolledBack(updated);
      this.onClose();
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '切换版本失败';
    }
    this.saving = false;
  }

  @Builder
  private shareSheetBuilder() {
    XopcSpaceShareSheet({
      space: this.space,
      onClose: (): void => { this.showShareSheet = false; },
    })
  }

  @Builder
  private iconPickerMenu() {
    Menu() {
      ForEach(ICON_CHOICES, (emoji: string): void => {
        MenuItem({ content: emoji })
          .onClick((): void => {
            this.selectedIcon = emoji;
            void this.saveAppearance({ icon: emoji });
          })
      }, (emoji: string): string => emoji)
    }
    .borderRadius(this.colors.corner(16))
  }

  @Builder
  private actionRow(icon: Resource, title: string, value: string, rowId: string, onTap: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph(icon).fontSize(18).fontColor([this.colors.accent])
        Text(title)
          .fontSize(15)
          .fontColor(this.colors.foreground)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (value.length > 0) {
          Text(value)
            .fontSize(12)
            .fontColor(this.colors.secondary)
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
      }
      .width('100%')
      .constraintSize({ minHeight: XOPC_BUTTON_HEIGHT_LG })
      .padding({ left: 14, right: 14 })
      .alignItems(VerticalAlign.Center)
    }
    .id(rowId)
    .width('100%')
    .padding(0)
    .backgroundColor(Color.Transparent)
    .clickEffect(xopcClickEffect())
    .onClick((): void => { onTap(); })
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: '应用设置',
        subtitle: this.subtitleText(),
        closeId: 'space-quick-settings-close',
        onClose: (): void => { this.onClose(); },
      })

      Scroll() {
        Column({ space: 18 }) {
          if (this.errorMessage.length > 0) {
            Text(this.errorMessage)
              .fontSize(13)
              .fontColor(this.colors.danger)
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .backgroundColor(this.colors.dangerSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          } else if (this.statusBanner.length > 0) {
            Text(this.statusBanner)
              .fontSize(13)
              .fontColor(this.colors.success)
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .backgroundColor(this.colors.successSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          }

          // Identity & Instant Rename / Icon
          Column({ space: 10 }) {
            Text('名称与图标（即时生效）')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')

            Row({ space: 10 }) {
              Button({ type: ButtonType.Normal }) {
                Text(this.selectedIcon).fontSize(22)
              }
              .width(48)
              .height(48)
              .padding(0)
              .backgroundColor(this.colors.accentSoft)
              .borderRadius(this.colors.corner(14))
              .enabled(!this.saving)
              .bindMenu(this.iconPickerMenu())

              TextInput({ placeholder: '应用名称', text: this.editedName })
                .layoutWeight(1)
                .height(XOPC_BUTTON_HEIGHT_MD)
                .fontSize(15)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .onChange((val: string): void => { this.editedName = val; })

              Button('保存', { type: ButtonType.Normal })
                .height(XOPC_BUTTON_HEIGHT_MD)
                .padding({ left: 14, right: 14 })
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
                .backgroundColor(this.colors.accent)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .enabled(!this.saving && this.editedName.trim().length > 0)
                .clickEffect(xopcClickEffect())
                .onClick((): void => {
                  void this.saveAppearance({ name: this.editedName.trim() });
                })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }
          .width('100%')

          // Instant Accent Theme Preset
          Column({ space: 10 }) {
            Text('外观强调色（0 延迟切换）')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')

            Row({ space: 8 }) {
              ForEach(ACCENT_PRESETS, (preset: AccentPresetOption): void => {
                Button(preset.label, { type: ButtonType.Capsule })
                  .layoutWeight(1)
                  .height(XOPC_BUTTON_HEIGHT_SM)
                  .fontSize(12)
                  .fontWeight(this.selectedAccent === preset.id ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.selectedAccent === preset.id ? this.colors.accent : this.colors.foreground)
                  .backgroundColor(this.selectedAccent === preset.id ? this.colors.accentSoft : this.colors.input)
                  .enabled(!this.saving)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => {
                    this.selectedAccent = preset.id;
                    void this.saveAppearance({ accentPreset: preset.id });
                  })
              }, (preset: AccentPresetOption): string => preset.id)
            }
            .width('100%')
          }
          .width('100%')

          // App Actions & Navigation
          Column({ space: 4 }) {
            this.actionRow(
              $r('sys.symbol.share'),
              '云端分享 (*.xopc.space)',
              '发布与协作',
              'space-settings-share',
              (): void => {
                this.showShareSheet = true;
              },
            )

            this.actionRow(
              $r('sys.symbol.wand_and_stars'),
              '微调这个应用',
              '',
              'space-settings-refine',
              (): void => {
                this.onClose();
                this.onRefine();
              },
            )

            if (this.canPinToBottomBar) {
              this.actionRow(
                $r('sys.symbol.pin'),
                this.isPinnedToBottomBar ? '取消底栏固定' : '固定到底部导航栏',
                this.isPinnedToBottomBar ? '已固定' : '未固定',
                'space-settings-toggle-pin',
                (): void => {
                  this.onClose();
                  this.onToggleBottomPin();
                },
              )
            }

            this.actionRow(
              $r('sys.symbol.slider_horizontal_2'),
              '编辑底部导航',
              '',
              'space-settings-edit-tabs',
              (): void => {
                this.onClose();
                this.onEditBottomTabs();
              },
            )

            if ((this.space.seedRecordCount ?? 0) > 0) {
              this.actionRow(
                $r('sys.symbol.trash'),
                '一键清空示例数据',
                (this.space.seedRecordCount ?? 0).toString() + ' 条示例',
                'space-settings-clear-seed',
                (): void => {
                  void this.clearSeedData();
                },
              )
            }

            this.actionRow(
              $r('sys.symbol.rectangle_stack'),
              '管理全部应用',
              '',
              'space-settings-open-hub',
              (): void => {
                this.onClose();
                this.onOpenHub();
              },
            )
          }
          .width('100%')
          .backgroundColor(this.colors.grouped)
          .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
          .clip(true)

          // Version History & 1-Tap Rollback
          Column({ space: 8 }) {
            Text('历史版本与回滚')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')

            if (this.loadingDetail) {
              XopcListSkeleton()
            } else if (this.releases.length === 0) {
              Text('当前为首个已发布版本')
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .width('100%')
            } else {
              Column({ space: 4 }) {
                ForEach(this.releases.slice(0, 5), (rel: XopcSpaceReleaseSummary): void => {
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text('版本 v' + rel.version.toString())
                        .fontSize(15)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground)
                      Text(rel.isActive ? '当前运行中' : '可一键回滚')
                        .fontSize(12)
                        .fontColor(rel.isActive ? this.colors.success : this.colors.secondary)
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)

                    if (!rel.isActive && rel.healthStatus === 'healthy') {
                      Button('切回此版', { type: ButtonType.Capsule })
                        .height(XOPC_BUTTON_HEIGHT_SM)
                        .padding({ left: 12, right: 12 })
                        .fontSize(12)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.accent)
                        .backgroundColor(this.colors.accentSoft)
                        .enabled(!this.saving)
                        .clickEffect(xopcClickEffect())
                        .onClick((): void => { void this.rollback(rel.id); })
                    }
                  }
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                  .alignItems(VerticalAlign.Center)
                }, (rel: XopcSpaceReleaseSummary): string => rel.id)
              }
              .width('100%')
              .backgroundColor(this.colors.grouped)
              .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
              .clip(true)
            }
          }
          .width('100%')

          if (this.permissions.length > 0) {
            Column({ space: 6 }) {
              Text('已声明权限')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              Text(this.permissions.join(' · '))
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .width('100%')
            }
            .width('100%')
          }
        }
        .width('100%')
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 8, bottom: 24 })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
    .bindSheet($$this.showShareSheet, this.shareSheetBuilder, xopcSheetOptions('large'))
  }
}
