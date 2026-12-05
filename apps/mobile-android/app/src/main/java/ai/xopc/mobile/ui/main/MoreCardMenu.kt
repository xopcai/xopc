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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

@Composable
internal fun MoreCardMenu(
  visible: MutableTransitionState<Boolean>,
  onDismiss: () -> Unit,
  content: @Composable ColumnScope.() -> Unit,
) {
  if (!visible.currentState && !visible.targetState) return
  val density = LocalDensity.current
  val position = remember(density) {
    with(density) { MoreCardMenuPosition(6.dp.roundToPx(), 8.dp.roundToPx()) }
  }
  val motionAllowed = rememberMotionAllowed()
  val enterTime = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  val exitTime = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
  Popup(position, onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
    AnimatedVisibility(
      visibleState = visible,
      enter = fadeIn(tween(enterTime, easing = XopcMotionTokens.StandardEasing)) +
        scaleIn(tween(enterTime, easing = XopcMotionTokens.StandardEasing), initialScale = 0.97f),
      exit = fadeOut(tween(exitTime, easing = XopcMotionTokens.StandardEasing)) +
        scaleOut(tween(exitTime, easing = XopcMotionTokens.StandardEasing), targetScale = 0.97f),
    ) {
      Surface(
        shape = MaterialTheme.shapes.large,
        color = MaterialTheme.colorScheme.surfaceContainer,
        shadowElevation = 8.dp,
      ) {
        Column(Modifier.width(228.dp).verticalScroll(rememberScrollState()).padding(vertical = 6.dp), content = content)
      }
    }
  }
}

private class MoreCardMenuPosition(private val gap: Int, private val margin: Int) : PopupPositionProvider {
  override fun calculatePosition(
    anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize,
  ): IntOffset {
    val maxX = (windowSize.width - popupContentSize.width - margin).coerceAtLeast(0)
    val maxY = (windowSize.height - popupContentSize.height - margin).coerceAtLeast(0)
    val x = anchorBounds.center.x - popupContentSize.width / 2
    val above = anchorBounds.top - gap - popupContentSize.height
    val below = anchorBounds.bottom + gap
    val y = if (below <= maxY || above < margin) below else above
    return IntOffset(x.coerceIn(minOf(margin, maxX), maxX), y.coerceIn(minOf(margin, maxY), maxY))
  }
}
