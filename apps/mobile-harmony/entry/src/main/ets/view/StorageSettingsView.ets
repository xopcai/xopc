import { common } from '@kit.AbilityKit';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import {
  formatCacheBytes,
  MobileCacheCategory,
  MobileCacheClearResult,
} from '../common/mobileCacheCore';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { mobileCacheService, XopcMobileCacheService } from '../service/mobileCacheService';
import { XopcButton, XopcSectionLabel, XopcSkeletonBar } from './MobileComponents';

interface StorageCategoryDescriptor {
  category: MobileCacheCategory;
  title: Resource;
  description: Resource;
  symbol: Resource;
  buttonId: string;
  confirmTitle: Resource;
}

const STORAGE_CATEGORIES: StorageCategoryDescriptor[] = [
  {
    category: 'mediaAndTemp',
    title: $r('app.string.storage_cat_media_title'),
    description: $r('app.string.storage_cat_media_desc'),
    symbol: $r('sys.symbol.picture'),
    buttonId: 'storage-clear-media',
    confirmTitle: $r('app.string.storage_confirm_media_title'),
  },
  {
    category: 'chatAndMetadata',
    title: $r('app.string.storage_cat_chat_title'),
    description: $r('app.string.storage_cat_chat_desc'),
    symbol: $r('sys.symbol.ellipsis_bubble'),
    buttonId: 'storage-clear-chat',
    confirmTitle: $r('app.string.storage_confirm_chat_title'),
  },
  {
    category: 'spaceBundles',
    title: $r('app.string.storage_cat_spaces_title'),
    description: $r('app.string.storage_cat_spaces_desc'),
    symbol: $r('sys.symbol.square_grid_2x2'),
    buttonId: 'storage-clear-spaces',
    confirmTitle: $r('app.string.storage_confirm_spaces_title'),
  },
];

const PROTECTED_DATA_ITEMS: Resource[] = [
  $r('app.string.storage_protected_credentials'),
  $r('app.string.storage_protected_preferences'),
  $r('app.string.storage_protected_drafts'),
  $r('app.string.storage_protected_space_data'),
  $r('app.string.storage_protected_transfers'),
];

@ComponentV2
export struct XopcStorageSettingsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local cache: XopcMobileCacheService = mobileCacheService;

  aboutToAppear(): void {
    this.refreshUsage();
  }

  private hostContext(): common.Context | undefined {
    return this.getUIContext().getHostContext();
  }

  private refreshUsage(): void {
    const context = this.hostContext();
    if (!context) return;
    void this.cache.refresh(context).catch((): void => {});
  }

  private isBusy(): boolean {
    return this.cache.scanning || this.cache.clearingCategory !== '';
  }

  private isInitialScanning(): boolean {
    return this.cache.scanning && !this.cache.usage;
  }

  private totalBytes(): number {
    return this.cache.usage?.totalBytes ?? 0;
  }

  private categoryBytes(category: MobileCacheCategory): number {
    const categories = this.cache.usage?.categories;
    if (!categories) return 0;
    for (const item of categories) {
      if (item.category === category) return item.bytes;
    }
    return 0;
  }

  private canClearAll(): boolean {
    return !this.isBusy() && this.totalBytes() > 0;
  }

  private canClearCategory(category: MobileCacheCategory): boolean {
    return !this.isBusy() && this.categoryBytes(category) > 0;
  }

  private showClearFeedback(result: MobileCacheClearResult): void {
    const uiContext = this.getUIContext();
    if (result.skippedActiveCount > 0) {
      if (result.freedBytes > 0) {
        xopcToast(uiContext, $r('app.string.storage_cleared_partial_toast', formatCacheBytes(result.freedBytes)));
      } else {
        xopcToast(uiContext, $r('app.string.storage_cleared_partial_minimal_toast'));
      }
      return;
    }
    if (result.freedBytes > 0) {
      xopcToast(uiContext, $r('app.string.storage_cleared_toast', formatCacheBytes(result.freedBytes)));
    } else {
      xopcToast(uiContext, $r('app.string.storage_cleared_minimal_toast'));
    }
  }

  private async confirmAndClearAll(): Promise<void> {
    if (!this.canClearAll()) return;
    const context = this.hostContext();
    if (!context) return;
    const sizeText = formatCacheBytes(this.totalBytes());
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.storage_confirm_all_title'),
      message: $r('app.string.storage_confirm_all_msg', sizeText),
      confirmLabel: $r('app.string.storage_clear_action'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      const result = await this.cache.clearAll(context);
      this.showClearFeedback(result);
    } catch (_) {
      xopcToast(this.getUIContext(), $r('app.string.storage_clear_failed'));
    }
  }

  private async confirmAndClearCategory(descriptor: StorageCategoryDescriptor): Promise<void> {
    if (!this.canClearCategory(descriptor.category)) return;
    const context = this.hostContext();
    if (!context) return;
    const sizeText = formatCacheBytes(this.categoryBytes(descriptor.category));
    const messageRes = descriptor.category === 'mediaAndTemp'
      ? $r('app.string.storage_confirm_media_msg', sizeText)
      : descriptor.category === 'chatAndMetadata'
        ? $r('app.string.storage_confirm_chat_msg', sizeText)
        : $r('app.string.storage_confirm_spaces_msg', sizeText);
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: descriptor.confirmTitle,
      message: messageRes,
      confirmLabel: $r('app.string.storage_clear_action'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      const result = await this.cache.clearCategory(context, descriptor.category);
      this.showClearFeedback(result);
    } catch (_) {
      xopcToast(this.getUIContext(), $r('app.string.storage_clear_failed'));
    }
  }

  @Builder
  private overviewCard() {
    Column({ space: 10 }) {
      Text($r('app.string.storage_clearable_cache'))
        .fontSize(13)
        .lineHeight(18)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.secondary)
      if (this.isInitialScanning()) {
        XopcSkeletonBar({ barWidth: 136, barHeight: 34, radius: 8 })
      } else {
        Text(formatCacheBytes(this.totalBytes()))
          .id('storage-total-size')
          .fontSize(32)
          .lineHeight(38)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.foreground)
          .fontFeature('"tnum" 1')
      }
      Text($r('app.string.storage_safe_hint'))
        .fontSize(13)
        .lineHeight(19)
        .fontColor(this.colors.secondary)
      Column() {
        XopcButton({
          label: $r('app.string.storage_clear_all'),
          variant: 'danger',
          buttonSize: 'lg',
          fullWidth: true,
          loading: this.cache.clearingCategory === 'all',
          buttonEnabled: this.canClearAll(),
          buttonId: 'storage-clear-all',
          onAction: (): void => { void this.confirmAndClearAll(); },
        })
      }.width('100%').margin({ top: 6 })
    }
      .width('100%')
      .padding(16)
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private categoryCard(descriptor: StorageCategoryDescriptor) {
    Row({ space: 12 }) {
      Stack() {
        SymbolGlyph(descriptor.symbol).fontSize(19).fontColor([this.colors.secondary])
      }
        .width(36)
        .height(36)
        .borderRadius(this.colors.corner(9))
        .backgroundColor(this.colors.light ? this.colors.grouped : Color.Transparent)
      Column({ space: 4 }) {
        Text(descriptor.title)
          .fontSize(15)
          .lineHeight(21)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(descriptor.description)
          .fontSize(12)
          .lineHeight(17)
          .fontColor(this.colors.tertiary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Column({ space: 6 }) {
        if (this.isInitialScanning()) {
          XopcSkeletonBar({ barWidth: 52, barHeight: 14, radius: 7 })
        } else {
          Text(formatCacheBytes(this.categoryBytes(descriptor.category)))
            .fontSize(13)
            .lineHeight(18)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .fontFeature('"tnum" 1')
        }
        XopcButton({
          label: $r('app.string.storage_clear_action'),
          variant: 'secondary',
          buttonSize: 'sm',
          loading: this.cache.clearingCategory === descriptor.category,
          buttonEnabled: this.canClearCategory(descriptor.category),
          buttonId: descriptor.buttonId,
          onAction: (): void => { void this.confirmAndClearCategory(descriptor); },
        })
      }.alignItems(HorizontalAlign.End)
    }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 14 })
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
      .margin({ bottom: 8 })
      .alignItems(VerticalAlign.Center)
  }

  @Builder
  private protectedDataCard() {
    Column({ space: 10 }) {
      ForEach(PROTECTED_DATA_ITEMS, (item: Resource, index: number) => {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.checkmark_shield_fill'))
            .fontSize(15)
            .fontColor([this.colors.secondary])
            .margin({ top: 2 })
          Text(item)
            .fontSize(13)
            .lineHeight(19)
            .fontColor(this.colors.secondary)
            .layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (_item: Resource, index: number): string => 'protected-' + index.toString())
    }
      .width('100%')
      .padding(16)
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)
      .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      this.overviewCard()
      if (this.cache.error) {
        Row({ space: 8 }) {
          Text(this.cache.error === 'CACHE_SCAN_FAILED'
            ? $r('app.string.storage_scan_failed')
            : $r('app.string.storage_clear_failed'))
            .fontSize(13)
            .lineHeight(18)
            .fontColor(this.colors.danger)
            .layoutWeight(1)
          XopcButton({
            label: $r('app.string.retry'),
            variant: 'ghost',
            buttonSize: 'sm',
            buttonEnabled: !this.isBusy(),
            onAction: (): void => { this.refreshUsage(); },
          })
        }
          .width('100%')
          .padding({ left: 14, right: 8, top: 10, bottom: 10 })
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.dangerSoft)
          .margin({ top: 12 })
          .alignItems(VerticalAlign.Center)
      }
      XopcSectionLabel({ heading: $r('app.string.storage_breakdown_title') })
      ForEach(STORAGE_CATEGORIES, (descriptor: StorageCategoryDescriptor) => {
        this.categoryCard(descriptor)
      }, (descriptor: StorageCategoryDescriptor): string => descriptor.category)
      XopcSectionLabel({ heading: $r('app.string.storage_protected_title') })
      this.protectedDataCard()
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
