package ai.xopc.mobile.ui.main

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.Stable
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

@Stable
internal data class ChatMessagePadding(
  private val composerInsets: PaddingValues,
  private val top: Dp,
  private val extraBottom: Dp,
) : PaddingValues {
  override fun calculateLeftPadding(layoutDirection: LayoutDirection) = 0.dp
  override fun calculateRightPadding(layoutDirection: LayoutDirection) = 0.dp
  override fun calculateTopPadding() = top
  // LazyColumn reads this during measure, after Scaffold measures the current composer height.
  override fun calculateBottomPadding() = composerInsets.calculateBottomPadding() + extraBottom
}

@Stable
internal data class ChatBottomOverlayPadding(
  private val composerInsets: PaddingValues,
  private val horizontal: Dp = 0.dp,
  private val extraBottom: Dp = 0.dp,
) : PaddingValues {
  override fun calculateLeftPadding(layoutDirection: LayoutDirection) = horizontal
  override fun calculateRightPadding(layoutDirection: LayoutDirection) = horizontal
  override fun calculateTopPadding() = 0.dp
  // Deferred to layout/measure so IME height changes do not recompose the parent chat screen.
  override fun calculateBottomPadding() = composerInsets.calculateBottomPadding() + extraBottom
}
