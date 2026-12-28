import { pasteboard } from '@kit.BasicServicesKit';
import {
  XOPC_BUTTON_HEIGHT_LG,
  XOPC_BUTTON_HEIGHT_MD,
  XOPC_RADIUS_MD,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcClickEffect } from '../common/motionTokens';
import {
  normalizeSpaceRemixBlueprintUrl,
  XopcSpaceBlueprintImportResponse,
  XopcSpaceRemoteBlueprintPreview,
} from '../common/spaceShareModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { XopcListSkeleton, XopcSheetHeader } from './MobileComponents';

@ComponentV2
export struct XopcSpaceRemixImportSheet {
  @Param initialUrl: string = '';
  @Event onImported: (imported: XopcSpaceBlueprintImportResponse) => void = (_imported: XopcSpaceBlueprintImportResponse): void => {};
  @Event onClose: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local urlInput: string = '';
  @Local fetching: boolean = false;
  @Local importing: boolean = false;
  @Local preview: XopcSpaceRemoteBlueprintPreview | null = null;
  @Local customName: string = '';
  @Local seedSampleRecords: boolean = true;
  @Local errorMessage: string = '';

  aboutToAppear(): void {
    const preset = this.initialUrl.trim();
    if (preset.length > 0) {
      this.urlInput = preset;
      void this.fetchBlueprint(preset);
    }
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = await board.getData();
      const text = data.getPrimaryText().trim();
      if (text.length > 0) {
        this.urlInput = text;
        await this.fetchBlueprint(text);
      }
    } catch (_err) {
      this.errorMessage = '读取剪贴板失败，请手动粘贴链接';
    }
  }

  private async fetchBlueprint(rawUrl: string): Promise<void> {
    this.errorMessage = '';
    this.preview = null;
    let normalized = '';
    try {
      normalized = normalizeSpaceRemixBlueprintUrl(rawUrl);
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '链接格式无效';
      return;
    }

    this.fetching = true;
    try {
      const loaded = await spacesRepository.fetchRemoteSpaceBlueprint(normalized);
      this.preview = loaded;
      this.customName = loaded.name;
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '解析 Space 蓝图失败';
    }
    this.fetching = false;
  }

  private async performImport(): Promise<void> {
    const bp = this.preview;
    if (!bp || this.importing) return;
    this.importing = true;
    this.errorMessage = '';
    try {
      const targetName = this.customName.trim().length > 0 ? this.customName.trim() : bp.name;
      const imported = await spacesRepository.importSpaceBlueprint(bp.rawBlueprintJson, targetName, this.seedSampleRecords);
      this.onImported(imported);
      this.onClose();
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : '克隆 Space 失败';
    }
    this.importing = false;
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: '链接一键 Remix',
        subtitle: '粘贴 *.xopc.space 分享链接克隆到我的 Space',
        closeId: 'space-remix-import-close',
        onClose: (): void => { this.onClose(); },
      })

      Scroll() {
        Column({ space: 16 }) {
          if (this.errorMessage.length > 0) {
            Text(this.errorMessage)
              .fontSize(13)
              .fontColor(this.colors.danger)
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .backgroundColor(this.colors.dangerSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          }

          Column({ space: 10 }) {
            Text('Space 分享链接')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')

            Row({ space: 8 }) {
              TextInput({ placeholder: 'https://example.xopc.space', text: this.urlInput })
                .layoutWeight(1)
                .height(XOPC_BUTTON_HEIGHT_MD)
                .fontSize(14)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .onChange((val: string): void => { this.urlInput = val; })

              Button('粘贴', { type: ButtonType.Normal })
                .height(XOPC_BUTTON_HEIGHT_MD)
                .padding({ left: 12, right: 12 })
                .fontSize(13)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .enabled(!this.fetching && !this.importing)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { void this.pasteFromClipboard(); })
            }
            .width('100%')

            Button(this.fetching ? '正在读取脱敏蓝图…' : '解析 Space 蓝图', { type: ButtonType.Normal })
              .width('100%')
              .height(XOPC_BUTTON_HEIGHT_MD)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
              .backgroundColor(this.colors.accent)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
              .enabled(!this.fetching && !this.importing && this.urlInput.trim().length > 0)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.fetchBlueprint(this.urlInput); })
          }
          .width('100%')

          if (this.fetching) {
            XopcListSkeleton()
          } else if (this.preview) {
            Column({ space: 10 }) {
              Row({ space: 10 }) {
                Text(this.preview.icon ?? '✨')
                  .fontSize(22)
                  .width(44)
                  .height(44)
                  .textAlign(TextAlign.Center)
                  .backgroundColor(this.colors.accentSoft)
                  .borderRadius(this.colors.corner(12))

                Column({ space: 2 }) {
                  Text(this.preview.name)
                    .fontSize(16)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                  Text(this.preview.slug)
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
              }
              .width('100%')

              if (this.preview.description.length > 0) {
                Text(this.preview.description)
                  .fontSize(13)
                  .fontColor(this.colors.secondary)
                  .width('100%')
              }

              Row({ space: 12 }) {
                Text('UI 文件：' + this.preview.uiFileCount.toString() + ' 个')
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                Text('数据集合：' + this.preview.collectionCount.toString() + ' 个')
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                Text('已脱敏')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.success)
              }
              .width('100%')
            }
            .width('100%')
            .padding(14)
            .backgroundColor(this.colors.grouped)
            .borderRadius(this.colors.corner(XOPC_RADIUS_MD))

            Column({ space: 6 }) {
              Text('克隆后的 Space 名称')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              TextInput({ placeholder: this.preview.name, text: this.customName })
                .width('100%')
                .height(XOPC_BUTTON_HEIGHT_MD)
                .maxLength(60)
                .fontSize(14)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .onChange((val: string): void => { this.customName = val; })
            }
            .width('100%')

            Row({ space: 10 }) {
              Text('预填充示例数据以便立即体验')
                .fontSize(14)
                .fontColor(this.colors.foreground)
                .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.seedSampleRecords })
                .selectedColor(this.colors.accent)
                .onChange((val: boolean): void => { this.seedSampleRecords = val; })
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 8, bottom: 8 })
            .backgroundColor(this.colors.grouped)
            .borderRadius(this.colors.corner(XOPC_RADIUS_MD))

            Button(this.importing ? '正在克隆…' : '克隆并打开 Space', { type: ButtonType.Normal })
              .width('100%')
              .height(XOPC_BUTTON_HEIGHT_LG)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
              .backgroundColor(this.colors.accent)
              .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
              .enabled(!this.importing)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.performImport(); })
          }
        }
        .width('100%')
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 8, bottom: 28 })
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
