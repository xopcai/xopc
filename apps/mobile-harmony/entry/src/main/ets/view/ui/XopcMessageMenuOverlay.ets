import { XOPC_RADIUS_MD } from '../../common/designTokens';
import {
  computeMessageMenuPlacement,
  XopcMessageMenuPlacement,
  XopcMessageMenuPoint,
  XopcMessageMenuRect,
} from '../../common/messageMenuPlacement';
import { xopcFloatingMenuTransition, xopcScrimTransition } from '../../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../../common/themePalette';
import { layoutState, XopcLayoutState } from '../../service/layoutState';

@ComponentV2
export struct XopcMessageMenuOverlay {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local measuredHeight: number = 0;
  @Param anchor: XopcMessageMenuRect = { left: 0, top: 0, right: 0, bottom: 0 };
  @Param containerWidth: number = 360;
  @Param containerHeight: number = 780;
  @Param viewportTop: number = 0;
  @Param viewportBottom: number = 780;
  @Param menuWidth: number = 256;
  @Param estimatedHeight: number = 240;
  @Param alignTrailing: boolean = false;
  @Param tapPoint: XopcMessageMenuPoint | undefined = undefined;
  @Event onDismiss: () => void = (): void => {};
  @BuilderParam content: () => void = this.emptyContent;

  @Builder
  private emptyContent() {}

  @Computed get resolvedPlacement(): XopcMessageMenuPlacement {
    return computeMessageMenuPlacement({
      anchor: this.anchor,
      menuWidth: this.menuWidth,
      menuHeight: this.measuredHeight > 0 ? this.measuredHeight : this.estimatedHeight,
      containerWidth: this.containerWidth,
      containerHeight: this.containerHeight,
      viewportTop: this.viewportTop,
      viewportBottom: this.viewportBottom,
      alignTrailing: this.alignTrailing,
      tapPoint: this.tapPoint,
    });
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column()
        .id('xopc-floating-menu-scrim')
        .width('100%')
        .height('100%')
        .backgroundColor(this.colors.scrim)
        .opacity(0.72)
        .accessibilityText($r('app.string.close'))
        .onClick((): void => { this.onDismiss(); })
        .transition(xopcScrimTransition(this.layout.reduceMotion))

      Scroll() {
        Column() {
          this.content()
        }
          .width('100%')
          .onAreaChange((_previous: Area, current: Area): void => {
            const height = Number(current.height);
            if (height > 0 && Math.abs(height - this.measuredHeight) > 0.5) {
              this.measuredHeight = height;
            }
          })
      }
        .width(this.resolvedPlacement.width)
        .constraintSize({ maxHeight: this.resolvedPlacement.maxHeight })
        .scrollBar(BarState.Off)
        .backgroundColor(this.colors.panel)
        .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
        .clipShape(this.colors.cornerClip(XOPC_RADIUS_MD))
        .position({ x: this.resolvedPlacement.x, y: this.resolvedPlacement.y })
        .transition(xopcFloatingMenuTransition(this.layout.reduceMotion))
    }
      .width('100%')
      .height('100%')
      .zIndex(80)
  }
}
