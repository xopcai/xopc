import {
  XOPC_RADIUS_MD,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  ALL_DISCLOSURE_MODULES,
  createDefaultWorkspaceDisclosureState,
  disclosureModuleSubtitle,
  disclosureModuleTitle,
  experiencePresetLabel,
  experiencePresetSummary,
  getDisclosureModuleState,
  XopcDisclosureModuleId,
  XopcExperiencePreset,
  XopcWorkspaceDisclosureState,
} from '../common/workspaceDisclosure';
import { XopcMobileRoute } from '../model/home';
import { XopcSheetHeader } from './ui/XopcOverlays';

interface ExploreShortcutItem {
  id: string;
  label: string;
  route: XopcMobileRoute;
}

const PRESET_OPTIONS: XopcExperiencePreset[] = ['focused', 'standard', 'full'];

const EXPLORE_SHORTCUTS: ExploreShortcutItem[] = [
  { id: 'spaces-hub', label: '全部本地应用', route: { page: 'spaces-hub', itemId: '' } },
  { id: 'capabilities', label: '能力中心', route: { page: 'capabilities', itemId: 'plugins' } },
  { id: 'automations', label: '自动化', route: { page: 'automations', itemId: '' } },
  { id: 'sharing', label: '分享中心', route: { page: 'sharing', itemId: '' } },
  { id: 'about-you', label: '关于我', route: { page: 'about-you', itemId: '' } },
  { id: 'user-goals', label: '目标', route: { page: 'user-goals', itemId: '' } },
  { id: 'settings', label: '设置', route: { page: 'settings', itemId: '' } },
];

@ComponentV2
export struct XopcExploreCenterSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param disclosure: XopcWorkspaceDisclosureState = createDefaultWorkspaceDisclosureState();
  @Event onClose: () => void = (): void => {};
  @Event onSelectPreset: (preset: XopcExperiencePreset) => void = (_preset: XopcExperiencePreset): void => {};
  @Event onToggleModule: (moduleId: XopcDisclosureModuleId, visible: boolean) => void =
    (_moduleId: XopcDisclosureModuleId, _visible: boolean): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  private isModuleEnabled(moduleId: XopcDisclosureModuleId): boolean {
    const mod = getDisclosureModuleState(this.disclosure, moduleId);
    return mod.unlocked && mod.pinnedInNav;
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: '探索中心',
        subtitle: '按需开启模块或随时切换体验密度',
        closeId: 'explore-center-close',
        onClose: (): void => { this.onClose(); },
      })

      Scroll() {
        Column({ space: 14 }) {
          Text('体验模式')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .width('100%')

          Row({ space: 8 }) {
            ForEach(PRESET_OPTIONS, (preset: XopcExperiencePreset): void => {
              Button({ type: ButtonType.Normal }) {
                Column({ space: 4 }) {
                  Text(experiencePresetLabel(preset))
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.disclosure.preset === preset ? this.colors.accent : this.colors.foreground)
                    .width('100%')
                    .maxLines(1)
                  Text(experiencePresetSummary(preset))
                    .fontSize(11)
                    .fontColor(this.colors.secondary)
                    .width('100%')
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 10, bottom: 10 })
              }
              .id('explore-preset-' + preset)
              .layoutWeight(1)
              .padding(0)
              .borderRadius(XOPC_RADIUS_MD)
              .backgroundColor(this.disclosure.preset === preset ? this.colors.accentSoft : this.colors.input)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onSelectPreset(preset); })
            }, (preset: XopcExperiencePreset): string => preset + ':' + (this.disclosure.preset === preset ? '1' : '0'))
          }
          .width('100%')

          Text('底部标签与功能模块')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .width('100%')
            .padding({ top: 4 })

          Column({ space: 8 }) {
            ForEach(ALL_DISCLOSURE_MODULES, (moduleId: XopcDisclosureModuleId): void => {
              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text(disclosureModuleTitle(moduleId))
                    .fontSize(15)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .width('100%')
                  Text(disclosureModuleSubtitle(moduleId))
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                    .width('100%')
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .layoutWeight(1)

                Toggle({ type: ToggleType.Switch, isOn: this.isModuleEnabled(moduleId) })
                  .selectedColor(this.colors.accent)
                  .onChange((isOn: boolean): void => {
                    if (isOn !== this.isModuleEnabled(moduleId)) {
                      this.onToggleModule(moduleId, isOn);
                    }
                  })
              }
              .id('explore-module-' + moduleId)
              .width('100%')
              .constraintSize({ minHeight: 56 })
              .padding({ left: 14, right: 12, top: 10, bottom: 10 })
              .borderRadius(XOPC_RADIUS_MD)
              .backgroundColor(this.colors.input)
              .alignItems(VerticalAlign.Center)
            }, (moduleId: XopcDisclosureModuleId): string =>
              moduleId + ':' + (this.isModuleEnabled(moduleId) ? '1' : '0'))
          }
          .width('100%')

          Text('直达功能与工具')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .width('100%')
            .padding({ top: 4 })

          Column({ space: 6 }) {
            ForEach(EXPLORE_SHORTCUTS, (item: ExploreShortcutItem): void => {
              Button({ type: ButtonType.Normal }) {
                Row() {
                  Text(item.label)
                    .fontSize(15)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                  SymbolGlyph($r('sys.symbol.chevron_right'))
                    .fontSize(16)
                    .fontColor([this.colors.secondary])
                }
                .width('100%')
                .constraintSize({ minHeight: 46 })
                .padding({ left: 14, right: 14 })
              }
              .id('explore-shortcut-' + item.id)
              .width('100%')
              .padding(0)
              .borderRadius(XOPC_RADIUS_SM)
              .backgroundColor(this.colors.input)
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                this.onClose();
                this.onNavigate(item.route);
              })
            }, (item: ExploreShortcutItem): string => item.id)
          }
          .width('100%')
        }
        .width('100%')
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 4, bottom: 24 })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
  }
}
