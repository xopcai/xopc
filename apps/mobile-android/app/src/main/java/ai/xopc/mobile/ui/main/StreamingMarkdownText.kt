package ai.xopc.mobile.ui.main

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight

/**
 * Only the newly appended range fades in using a lightweight span color alpha.
 * Avoids CompositingStrategy.Offscreen textures that can fail to render on tall paragraphs.
 */
@Composable
internal fun StreamingMarkdownText(content: AnnotatedString, streaming: Boolean, modifier: Modifier,
  style: TextStyle, fontWeight: FontWeight?) {
  val alpha = remember { Animatable(1f) }
  var previous by remember { mutableStateOf(content.text) }
  var revealStart by remember { mutableIntStateOf(content.length) }
  val motionAllowed = if (streaming) rememberMotionAllowed() else false
  val characters = if (streaming) remember { android.icu.text.BreakIterator.getCharacterInstance() } else null
  LaunchedEffect(content.text, streaming, motionAllowed) {
    val old = previous
    previous = content.text
    val safeAppend = if (streaming && motionAllowed && content.length <= 8192 && content.text.startsWith(old) &&
      content.length - old.length in 1..256 && characters != null) {
      characters.setText(content.text)
      characters.isBoundary(old.length)
    } else false
    if (safeAppend) {
      revealStart = old.length
      alpha.snapTo(0.45f)
      alpha.animateTo(1f, tween(180))
    } else {
      revealStart = content.length
      alpha.snapTo(1f)
    }
  }
  val fading = streaming && motionAllowed && alpha.value < 1f && revealStart in 0 until content.length
  val rendered = if (fading) {
    val baseColor = style.color.takeOrElse { LocalContentColor.current }
    buildAnnotatedString {
      append(content)
      addStyle(
        SpanStyle(color = baseColor.copy(alpha = (baseColor.alpha * alpha.value).coerceIn(0f, 1f))),
        start = revealStart,
        end = content.length,
      )
    }
  } else {
    content
  }
  Text(rendered, modifier = modifier, style = style, fontWeight = fontWeight)
}
