package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlin.math.roundToInt

/**
 * Unified three-platform floating menu surface & popover primitives (Proposal A):
 * - Dimmed semantic scrim backdrop (`scrim * 0.72`)
 * - Crisp `surface` card with themed `RadiusMd` corners and `0.5.dp` `outlineVariant` hairline border
 * - Canonical `ExitMs` / `MicroMs` motion guarded by `rememberMotionAllowed()`
 */
@Composable
internal fun XopcMenuDangerSeparator(modifier: Modifier = Modifier) {
  Box(
    modifier
      .fillMaxWidth()
      .height(5.dp)
      .background(MaterialTheme.colorScheme.background),
  )
}

@Composable
internal fun XopcDropdownMenu(
  expanded: Boolean,
  onDismissRequest: () -> Unit,
  modifier: Modifier = Modifier,
  offset: DpOffset = DpOffset(0.dp, 6.dp),
  properties: PopupProperties = PopupProperties(focusable = true),
  content: @Composable ColumnScope.() -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val shape = themedCorners(XopcDesignTokens.RadiusMd)
  val containerColor = if (scheme.surface.luminance() < 0.5f) scheme.surfaceContainer else scheme.surface
  DropdownMenu(
    expanded = expanded,
    onDismissRequest = onDismissRequest,
    offset = offset,
    shape = shape,
    containerColor = containerColor,
    modifier = modifier,
    properties = properties,
    content = content,
  )
}

internal val LocalChatMessageViewportBounds = compositionLocalOf<Rect?> { null }

internal data class FloatingMenuPlacement(
  val x: Int,
  val y: Int,
  val maxHeight: Int,
  val pivotX: Float,
  val pivotY: Float,
)

internal fun computeFloatingMenuPlacement(
  anchorLeft: Float,
  anchorTop: Float,
  anchorRight: Float,
  anchorBottom: Float,
  menuWidth: Int,
  naturalHeight: Int,
  containerWidth: Int,
  containerHeight: Int,
  topInsetPx: Int,
  bottomInsetPx: Int,
  marginXPx: Int,
  gapPx: Int,
  topMarginPx: Int,
  bottomClearancePx: Int,
  alignToStart: Boolean,
  alignToEnd: Boolean,
  isRtl: Boolean,
  centerOnWideAnchor: Boolean = false,
  wideAnchorSlackPx: Int = 0,
  tapX: Float? = null,
  tapY: Float? = null,
  viewportTop: Float? = null,
  viewportBottom: Float? = null,
): FloatingMenuPlacement {
  val screenTopSafe = topInsetPx + topMarginPx
  val screenBottomLimit = containerHeight - bottomInsetPx - bottomClearancePx
  val hasViewportBounds = viewportTop != null && viewportBottom != null && viewportBottom > viewportTop
  val rawTopSafe = if (hasViewportBounds) (viewportTop!! + topMarginPx).roundToInt() else screenTopSafe
  val rawBottomLimit = if (hasViewportBounds) (viewportBottom!! - bottomClearancePx).roundToInt() else screenBottomLimit
  val topSafe = maxOf(screenTopSafe, rawTopSafe)
  val minBudget = minOf(120, (containerHeight - topSafe).coerceAtLeast(1))
  val bottomLimit = minOf(screenBottomLimit, rawBottomLimit).coerceAtLeast(topSafe + minBudget)
  val fullVerticalBudget = (bottomLimit - topSafe).coerceAtLeast(minBudget)

  val effectiveHeight = naturalHeight.coerceIn(1, fullVerticalBudget)
  val maxY = (bottomLimit - effectiveHeight).coerceAtLeast(topSafe)
  val anchorWidth = anchorRight - anchorLeft
  val anchorHeight = anchorBottom - anchorTop
  val hasAnchor = anchorWidth > 0f && anchorHeight > 0f

  val spaceBelow = if (hasAnchor) (bottomLimit - (anchorBottom.roundToInt() + gapPx)).coerceAtLeast(0) else fullVerticalBudget
  val spaceAbove = if (hasAnchor) (anchorTop.roundToInt() - gapPx - topSafe).coerceAtLeast(0) else 0

  val menuY: Int
  val pivotY: Float
  if (!hasAnchor) {
    menuY = (topSafe + (fullVerticalBudget - effectiveHeight) / 2).coerceIn(topSafe, maxY)
    pivotY = 0.5f
  } else if (spaceBelow >= effectiveHeight) {
    menuY = (anchorBottom.roundToInt() + gapPx).coerceIn(topSafe, maxY)
    pivotY = 0f
  } else if (spaceAbove >= effectiveHeight) {
    menuY = (anchorTop.roundToInt() - gapPx - effectiveHeight).coerceIn(topSafe, maxY)
    pivotY = 1f
  } else if (tapY != null) {
    val clampedTapY = tapY.coerceIn(topSafe.toFloat(), bottomLimit.toFloat())
    val belowTapSpace = bottomLimit - (clampedTapY.roundToInt() + gapPx)
    val aboveTapSpace = (clampedTapY.roundToInt() - gapPx) - topSafe
    if (belowTapSpace >= effectiveHeight) {
      menuY = (clampedTapY.roundToInt() + gapPx).coerceIn(topSafe, maxY)
      pivotY = 0f
    } else if (aboveTapSpace >= effectiveHeight) {
      menuY = (clampedTapY.roundToInt() - gapPx - effectiveHeight).coerceIn(topSafe, maxY)
      pivotY = 1f
    } else {
      val rawY = (clampedTapY - effectiveHeight * 0.35f).roundToInt()
      menuY = rawY.coerceIn(topSafe, maxY)
      pivotY = ((clampedTapY - menuY) / effectiveHeight.coerceAtLeast(1).toFloat()).coerceIn(0.12f, 0.88f)
    }
  } else {
    val visibleTop = anchorTop.coerceIn(topSafe.toFloat(), bottomLimit.toFloat())
    val visibleBottom = anchorBottom.coerceIn(topSafe.toFloat(), bottomLimit.toFloat())
    val centerY = if (visibleBottom > visibleTop) {
      (visibleTop + visibleBottom) / 2f
    } else {
      (topSafe + bottomLimit) / 2f
    }
    menuY = (centerY - effectiveHeight / 2f).roundToInt().coerceIn(topSafe, maxY)
    pivotY = 0.5f
  }

  val isWideAnchor = hasAnchor && centerOnWideAnchor && anchorWidth > (menuWidth + wideAnchorSlackPx)
  val rawX = if (!hasAnchor) {
    (containerWidth - menuWidth) / 2
  } else if (isWideAnchor) {
    ((anchorLeft + anchorRight) / 2f - menuWidth / 2f).roundToInt()
  } else {
    when {
      alignToStart -> (if (isRtl) anchorRight - menuWidth else anchorLeft).roundToInt()
      alignToEnd -> (if (isRtl) anchorLeft else anchorRight - menuWidth).roundToInt()
      else -> ((anchorLeft + anchorRight) / 2f - menuWidth / 2f).roundToInt()
    }
  }
  val maxX = (containerWidth - menuWidth - marginXPx).coerceAtLeast(marginXPx)
  val menuX = rawX.coerceIn(marginXPx, maxX)

  val pivotX = if (!hasAnchor) {
    0.5f
  } else if (isWideAnchor) {
    if (tapX != null) {
      ((tapX - menuX) / menuWidth.coerceAtLeast(1).toFloat()).coerceIn(0.15f, 0.85f)
    } else {
      0.5f
    }
  } else {
    when {
      alignToStart -> if (isRtl) 0.85f else 0.15f
      alignToEnd -> if (isRtl) 0.15f else 0.85f
      else -> 0.5f
    }
  }

  return FloatingMenuPlacement(
    x = menuX,
    y = menuY,
    maxHeight = fullVerticalBudget,
    pivotX = pivotX,
    pivotY = pivotY,
  )
}

@Composable
internal fun XopcFloatingMenuPopup(
  visible: MutableTransitionState<Boolean>,
  anchorBoundsInRoot: Rect,
  onDismiss: () -> Unit,
  alignToStart: Boolean = false,
  alignToEnd: Boolean = false,
  menuWidth: Dp = 236.dp,
  bottomClearance: Dp = 16.dp,
  tapOffsetInRoot: Offset? = null,
  viewportBoundsInRoot: Rect? = null,
  centerOnWideAnchor: Boolean = false,
  content: @Composable ColumnScope.() -> Unit,
) {
  if (!visible.currentState && !visible.targetState) return
  val motionAllowed = rememberMotionAllowed()
  val enterTime = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  val exitTime = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val scrimColor = statusColors.scrim.copy(alpha = statusColors.scrim.alpha * 0.72f)
  val scrimInteraction = remember { MutableInteractionSource() }
  val dismissLabel = stringResource(R.string.assistant_close)
  val menuShape = themedCorners(XopcDesignTokens.RadiusMd)
  val density = LocalDensity.current
  val topInsetPx = WindowInsets.safeDrawing.getTop(density)
  val bottomInsetPx = WindowInsets.safeDrawing.getBottom(density)
  val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
  var popupRootBounds by remember { mutableStateOf(Rect.Zero) }

  Popup(
    popupPositionProvider = FullscreenOverlayPositionProvider,
    onDismissRequest = onDismiss,
    properties = PopupProperties(focusable = true, clippingEnabled = false),
  ) {
    Box(
      Modifier
        .fillMaxSize()
        .onGloballyPositioned { popupRootBounds = it.boundsInRoot() },
    ) {
      AnimatedVisibility(
        visibleState = visible,
        enter = fadeIn(tween(enterTime, easing = XopcMotionTokens.StandardEasing)),
        exit = fadeOut(tween(exitTime, easing = XopcMotionTokens.StandardEasing)),
      ) {
        Box(
          Modifier
            .fillMaxSize()
            .background(scrimColor)
            .clickable(
              interactionSource = scrimInteraction,
              indication = null,
              role = Role.Button,
              onClick = onDismiss,
            )
            .semantics { contentDescription = dismissLabel }
            .testTag("xopc-floating-menu-scrim"),
        )
      }

      val origin = remember(alignToStart, alignToEnd, isRtl, centerOnWideAnchor, anchorBoundsInRoot, menuWidth) {
        val wideAnchor = centerOnWideAnchor && anchorBoundsInRoot.width > with(density) { (menuWidth + 24.dp).toPx() }
        val pivotX = when {
          wideAnchor -> 0.5f
          alignToStart -> if (isRtl) 0.85f else 0.15f
          alignToEnd -> if (isRtl) 0.15f else 0.85f
          else -> 0.5f
        }
        TransformOrigin(pivotX, 0.5f)
      }

      Layout(
        modifier = Modifier.fillMaxSize(),
        content = {
          AnimatedVisibility(
            visibleState = visible,
            enter = fadeIn(tween(enterTime, easing = XopcMotionTokens.StandardEasing)) +
              scaleIn(
                tween(enterTime, easing = XopcMotionTokens.StandardEasing),
                initialScale = 0.95f,
                transformOrigin = origin,
              ),
            exit = fadeOut(tween(exitTime, easing = XopcMotionTokens.StandardEasing)) +
              scaleOut(
                tween(exitTime, easing = XopcMotionTokens.StandardEasing),
                targetScale = 0.95f,
                transformOrigin = origin,
              ),
          ) {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clip(menuShape)
                .background(scheme.surface)
                .border(0.5.dp, scheme.outlineVariant, menuShape)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 6.dp),
              content = content,
            )
          }
        },
      ) { measurables, constraints ->
        // AnimatedVisibility removes its LayoutNode once the exit transition finishes
        // inside Popup's subcomposition before the outer popup unmounts.
        val menuMeasurable = measurables.firstOrNull()
          ?: return@Layout layout(constraints.maxWidth, constraints.maxHeight) {}

        val gapPx = 8.dp.roundToPx()
        val marginX = 14.dp.roundToPx()
        val topMarginPx = 8.dp.roundToPx()
        val bottomClearancePx = bottomClearance.roundToPx()
        val minWidthCap = minOf(180.dp.roundToPx(), constraints.maxWidth)
        val resolvedWidth = minOf(
          menuWidth.roundToPx(),
          (constraints.maxWidth - marginX * 2).coerceAtLeast(minWidthCap),
        ).coerceIn(0, constraints.maxWidth)
        val wideAnchorSlackPx = 24.dp.roundToPx()

        val anchorLeft = anchorBoundsInRoot.left - popupRootBounds.left
        val anchorRight = anchorBoundsInRoot.right - popupRootBounds.left
        val anchorTop = anchorBoundsInRoot.top - popupRootBounds.top
        val anchorBottom = anchorBoundsInRoot.bottom - popupRootBounds.top
        val localTapX = tapOffsetInRoot?.let { it.x - popupRootBounds.left }
        val localTapY = tapOffsetInRoot?.let { it.y - popupRootBounds.top }
        val localViewportTop = viewportBoundsInRoot?.let { it.top - popupRootBounds.top }
        val localViewportBottom = viewportBoundsInRoot?.let { it.bottom - popupRootBounds.top }

        val naturalHeight = menuMeasurable.maxIntrinsicHeight(resolvedWidth).takeIf { it > 0 } ?: 220.dp.roundToPx()
        val initialPlacement = computeFloatingMenuPlacement(
          anchorLeft = anchorLeft,
          anchorTop = anchorTop,
          anchorRight = anchorRight,
          anchorBottom = anchorBottom,
          menuWidth = resolvedWidth,
          naturalHeight = naturalHeight,
          containerWidth = constraints.maxWidth,
          containerHeight = constraints.maxHeight,
          topInsetPx = topInsetPx,
          bottomInsetPx = bottomInsetPx,
          marginXPx = marginX,
          gapPx = gapPx,
          topMarginPx = topMarginPx,
          bottomClearancePx = bottomClearancePx,
          alignToStart = alignToStart,
          alignToEnd = alignToEnd,
          isRtl = isRtl,
          centerOnWideAnchor = centerOnWideAnchor,
          wideAnchorSlackPx = wideAnchorSlackPx,
          tapX = localTapX,
          tapY = localTapY,
          viewportTop = localViewportTop,
          viewportBottom = localViewportBottom,
        )

        val placeable = menuMeasurable.measure(
          Constraints(
            minWidth = resolvedWidth,
            maxWidth = resolvedWidth,
            minHeight = 0,
            maxHeight = initialPlacement.maxHeight,
          ),
        )
        val placement = computeFloatingMenuPlacement(
          anchorLeft = anchorLeft,
          anchorTop = anchorTop,
          anchorRight = anchorRight,
          anchorBottom = anchorBottom,
          menuWidth = placeable.width,
          naturalHeight = placeable.height,
          containerWidth = constraints.maxWidth,
          containerHeight = constraints.maxHeight,
          topInsetPx = topInsetPx,
          bottomInsetPx = bottomInsetPx,
          marginXPx = marginX,
          gapPx = gapPx,
          topMarginPx = topMarginPx,
          bottomClearancePx = bottomClearancePx,
          alignToStart = alignToStart,
          alignToEnd = alignToEnd,
          isRtl = isRtl,
          centerOnWideAnchor = centerOnWideAnchor,
          wideAnchorSlackPx = wideAnchorSlackPx,
          tapX = localTapX,
          tapY = localTapY,
          viewportTop = localViewportTop,
          viewportBottom = localViewportBottom,
        )

        layout(constraints.maxWidth, constraints.maxHeight) {
          placeable.place(placement.x, placement.y)
        }
      }
    }
  }
}

private object FullscreenOverlayPositionProvider : PopupPositionProvider {
  override fun calculatePosition(
    anchorBounds: IntRect,
    windowSize: IntSize,
    layoutDirection: LayoutDirection,
    popupContentSize: IntSize,
  ): IntOffset = IntOffset.Zero
}
