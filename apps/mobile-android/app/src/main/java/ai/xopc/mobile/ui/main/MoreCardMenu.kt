package ai.xopc.mobile.ui.main

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

@Composable
internal fun MoreCardMenu(
  visible: MutableTransitionState<Boolean>,
  onDismiss: () -> Unit,
  alignToStart: Boolean = false,
  alignToEnd: Boolean = false,
  menuWidth: Dp = 228.dp,
  bottomClearance: Dp = 8.dp,
  containerColor: Color = MaterialTheme.colorScheme.surface,
  content: @Composable ColumnScope.() -> Unit,
) {
  if (!visible.currentState && !visible.targetState) return
  val density = LocalDensity.current
  val position = remember(density, alignToStart, alignToEnd, bottomClearance) {
    with(density) {
      MoreCardMenuPosition(
        gap = 6.dp.roundToPx(),
        margin = 8.dp.roundToPx(),
        alignToStart = alignToStart,
        alignToEnd = alignToEnd,
        bottomClearance = bottomClearance.roundToPx(),
      )
    }
  }
  val motionAllowed = rememberMotionAllowed()
  val enterTime = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  val exitTime = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
  val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
  Popup(position, onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
    val origin = remember(alignToStart, alignToEnd, isRtl) {
      val pivotX = when {
        alignToStart -> if (isRtl) 1f else 0f
        alignToEnd -> if (isRtl) 0f else 1f
        else -> 0.5f
      }
      androidx.compose.ui.graphics.TransformOrigin(pivotX, 0f)
    }
    AnimatedVisibility(
      visibleState = visible,
      enter = fadeIn(tween(enterTime, easing = XopcMotionTokens.StandardEasing)) +
        scaleIn(
          tween(enterTime, easing = XopcMotionTokens.StandardEasing),
          initialScale = 0.94f,
          transformOrigin = origin,
        ),
      exit = fadeOut(tween(exitTime, easing = XopcMotionTokens.StandardEasing)) +
        scaleOut(
          tween(exitTime, easing = XopcMotionTokens.StandardEasing),
          targetScale = 0.94f,
          transformOrigin = origin,
        ),
    ) {
      Surface(
        shape = MaterialTheme.shapes.large,
        color = containerColor,
      ) {
        Column(Modifier.width(menuWidth).verticalScroll(rememberScrollState()).padding(vertical = 6.dp), content = content)
      }
    }
  }
}

private class MoreCardMenuPosition(
  private val gap: Int,
  private val margin: Int,
  private val alignToStart: Boolean,
  private val alignToEnd: Boolean,
  private val bottomClearance: Int,
) : PopupPositionProvider {
  override fun calculatePosition(
    anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize,
  ): IntOffset {
    val maxX = (windowSize.width - popupContentSize.width - margin).coerceAtLeast(0)
    val maxY = (windowSize.height - popupContentSize.height - bottomClearance).coerceAtLeast(0)
    val x = when {
      alignToStart -> if (layoutDirection == LayoutDirection.Rtl) anchorBounds.right - popupContentSize.width else anchorBounds.left
      alignToEnd -> if (layoutDirection == LayoutDirection.Rtl) anchorBounds.left else anchorBounds.right - popupContentSize.width
      else -> anchorBounds.center.x - popupContentSize.width / 2
    }
    val above = anchorBounds.top - gap - popupContentSize.height
    val below = anchorBounds.bottom + gap
    val y = if (below <= maxY || above < margin) below else above
    return IntOffset(x.coerceIn(minOf(margin, maxX), maxX), y.coerceIn(minOf(margin, maxY), maxY))
  }
}
