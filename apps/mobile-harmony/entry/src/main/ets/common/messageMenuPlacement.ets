export interface XopcMessageMenuRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface XopcMessageMenuPoint {
  x: number;
  y: number;
}

export interface XopcMessageMenuPlacementInput {
  anchor: XopcMessageMenuRect;
  menuWidth: number;
  menuHeight: number;
  containerWidth: number;
  containerHeight: number;
  viewportTop: number;
  viewportBottom: number;
  alignTrailing: boolean;
  tapPoint?: XopcMessageMenuPoint;
}

export interface XopcMessageMenuPlacement {
  x: number;
  y: number;
  width: number;
  maxHeight: number;
}

const MENU_HORIZONTAL_MARGIN_VP: number = 14;
const MENU_VERTICAL_GAP_VP: number = 8;
const MENU_TOP_MARGIN_VP: number = 8;
const MENU_BOTTOM_MARGIN_VP: number = 12;
const WIDE_BUBBLE_CENTER_SLACK_VP: number = 24;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function computeMessageMenuPlacement(input: XopcMessageMenuPlacementInput): XopcMessageMenuPlacement {
  const containerWidth = Math.max(200, input.containerWidth);
  const containerHeight = Math.max(200, input.containerHeight);
  const hasViewport = input.viewportBottom > input.viewportTop;
  const rawTopSafe = hasViewport ? input.viewportTop + MENU_TOP_MARGIN_VP : MENU_TOP_MARGIN_VP;
  const rawBottomLimit = hasViewport ? input.viewportBottom - MENU_BOTTOM_MARGIN_VP : containerHeight - MENU_BOTTOM_MARGIN_VP;
  const topSafe = Math.max(MENU_TOP_MARGIN_VP, rawTopSafe);
  const bottomLimit = Math.max(topSafe + 120, Math.min(containerHeight - MENU_BOTTOM_MARGIN_VP, rawBottomLimit));
  const fullVerticalBudget = Math.max(120, bottomLimit - topSafe);

  const width = Math.min(input.menuWidth, Math.max(180, containerWidth - MENU_HORIZONTAL_MARGIN_VP * 2));
  const effectiveHeight = Math.min(Math.max(60, input.menuHeight), fullVerticalBudget);
  const maxY = Math.max(topSafe, bottomLimit - effectiveHeight);

  const anchorWidth = input.anchor.right - input.anchor.left;
  const anchorHeight = input.anchor.bottom - input.anchor.top;
  const hasAnchor = anchorWidth > 0 && anchorHeight > 0;

  const spaceBelow = hasAnchor ? Math.max(0, bottomLimit - (input.anchor.bottom + MENU_VERTICAL_GAP_VP)) : fullVerticalBudget;
  const spaceAbove = hasAnchor ? Math.max(0, input.anchor.top - MENU_VERTICAL_GAP_VP - topSafe) : 0;

  let resolvedY: number;
  if (!hasAnchor) {
    resolvedY = clamp(topSafe + (fullVerticalBudget - effectiveHeight) / 2, topSafe, maxY);
  } else if (spaceBelow >= effectiveHeight) {
    resolvedY = clamp(input.anchor.bottom + MENU_VERTICAL_GAP_VP, topSafe, maxY);
  } else if (spaceAbove >= effectiveHeight) {
    resolvedY = clamp(input.anchor.top - MENU_VERTICAL_GAP_VP - effectiveHeight, topSafe, maxY);
  } else if (input.tapPoint !== undefined) {
    const clampedTapY = clamp(input.tapPoint.y, topSafe, bottomLimit);
    const belowTapSpace = bottomLimit - (clampedTapY + MENU_VERTICAL_GAP_VP);
    const aboveTapSpace = (clampedTapY - MENU_VERTICAL_GAP_VP) - topSafe;
    if (belowTapSpace >= effectiveHeight) {
      resolvedY = clamp(clampedTapY + MENU_VERTICAL_GAP_VP, topSafe, maxY);
    } else if (aboveTapSpace >= effectiveHeight) {
      resolvedY = clamp(clampedTapY - MENU_VERTICAL_GAP_VP - effectiveHeight, topSafe, maxY);
    } else {
      resolvedY = clamp(clampedTapY - effectiveHeight * 0.35, topSafe, maxY);
    }
  } else {
    const visibleTop = clamp(input.anchor.top, topSafe, bottomLimit);
    const visibleBottom = clamp(input.anchor.bottom, topSafe, bottomLimit);
    const centerY = visibleBottom > visibleTop
      ? (visibleTop + visibleBottom) / 2
      : (topSafe + bottomLimit) / 2;
    resolvedY = clamp(centerY - effectiveHeight / 2, topSafe, maxY);
  }

  const isWideBubble = hasAnchor && anchorWidth > width + WIDE_BUBBLE_CENTER_SLACK_VP;
  let rawX: number;
  if (!hasAnchor) {
    rawX = (containerWidth - width) / 2;
  } else if (isWideBubble) {
    rawX = (input.anchor.left + input.anchor.right) / 2 - width / 2;
  } else if (input.alignTrailing) {
    rawX = input.anchor.right - width;
  } else {
    rawX = input.anchor.left;
  }
  const maxX = Math.max(MENU_HORIZONTAL_MARGIN_VP, containerWidth - width - MENU_HORIZONTAL_MARGIN_VP);
  const resolvedX = clamp(rawX, MENU_HORIZONTAL_MARGIN_VP, maxX);

  return {
    x: resolvedX,
    y: resolvedY,
    width,
    maxHeight: fullVerticalBudget,
  };
}
