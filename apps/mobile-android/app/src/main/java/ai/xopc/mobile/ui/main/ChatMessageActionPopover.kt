package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class ChatMessageQuickAction(
  val id: String,
  @param:StringRes val label: Int,
  @param:DrawableRes val icon: Int,
  val active: Boolean = false,
  val enabled: Boolean = true,
  val onClick: () -> Unit,
)

@Composable
internal fun ChatMessagePopoverQuickRow(
  actions: List<ChatMessageQuickAction>,
  modifier: Modifier = Modifier,
) {
  if (actions.isEmpty()) return
  val chat = LocalChatColors.current
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 6.dp, vertical = 2.dp),
    horizontalArrangement = Arrangement.spacedBy(2.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    actions.forEach { action ->
      val fg = if (action.active) chat.action else scheme.onSurface
      val bg = if (action.active) scheme.primaryContainer.copy(alpha = 0.5f) else androidx.compose.ui.graphics.Color.Transparent
      Column(
        modifier = Modifier
          .weight(1f)
          .clip(themedCorners(10))
          .background(bg)
          .clickable(enabled = action.enabled, onClick = action.onClick)
          .alpha(if (action.enabled) 1f else 0.4f)
          .padding(horizontal = 4.dp, vertical = 8.dp)
          .testTag("message-${action.id}-action"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Icon(
          painter = painterResource(action.icon),
          contentDescription = null,
          tint = fg,
          modifier = Modifier.size(18.dp),
        )
        Text(
          text = stringResource(action.label),
          color = fg,
          fontSize = 11.sp,
          lineHeight = 13.sp,
          fontWeight = FontWeight.Medium,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
internal fun ChatMessagePopoverDivider() {
  HorizontalDivider(
    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
    thickness = 0.5.dp,
    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.65f),
  )
}

@Composable
internal fun ChatMessagePopoverListItem(
  @StringRes label: Int,
  @DrawableRes icon: Int,
  id: String,
  enabled: Boolean = true,
  destructive: Boolean = false,
  showDividerBelow: Boolean = false,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val textColor = if (destructive) scheme.error else scheme.onSurface
  val iconColor = if (destructive) scheme.error else scheme.onSurfaceVariant
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 42.dp)
      .clickable(enabled = enabled, onClick = onClick)
      .alpha(if (enabled) 1f else 0.4f)
      .padding(horizontal = 14.dp, vertical = 10.dp)
      .testTag("message-$id-action"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text(
      text = stringResource(label),
      color = textColor,
      style = MaterialTheme.typography.bodyMedium,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    Spacer(Modifier.width(12.dp))
    Icon(
      painter = painterResource(icon),
      contentDescription = null,
      tint = iconColor,
      modifier = Modifier.size(18.dp),
    )
  }
  if (showDividerBelow) {
    HorizontalDivider(
      modifier = Modifier.padding(horizontal = 12.dp),
      thickness = 0.5.dp,
      color = scheme.outlineVariant.copy(alpha = 0.45f),
    )
  }
}

@Composable
internal fun ChatMessageSpeakingPill(
  messageId: String,
  phase: String,
  onToggle: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val isZh = context.resources.configuration.locales[0]?.language?.startsWith("zh") == true
  val chat = LocalChatColors.current
  val scheme = MaterialTheme.colorScheme
  val isPlaying = phase == "playing"
  val isLoading = phase == "loading"
  val statusLabel = when {
    isLoading -> if (isZh) "准备朗读…" else "Loading audio…"
    isPlaying -> if (isZh) "正在朗读" else "Reading aloud"
    else -> if (isZh) "已暂停" else "Paused"
  }
  val buttonLabel = if (isPlaying) {
    stringResource(R.string.assistant_pause)
  } else {
    stringResource(R.string.assistant_resume)
  }

  Row(
    modifier = modifier
      .padding(start = 4.dp, top = 4.dp)
      .clip(CircleShape)
      .background(scheme.primaryContainer.copy(alpha = 0.65f))
      .clickable(enabled = !isLoading, onClick = onToggle)
      .padding(horizontal = 10.dp, vertical = 4.dp)
      .testTag("message-speaking-pill-$messageId"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Icon(
      painter = painterResource(if (isPlaying) R.drawable.action_speaker else R.drawable.message_pause),
      contentDescription = null,
      tint = chat.action,
      modifier = Modifier.size(13.dp),
    )
    Text(
      text = statusLabel,
      color = chat.action,
      fontSize = 12.sp,
      fontWeight = FontWeight.Medium,
    )
    if (!isLoading) {
      Text(
        text = buttonLabel,
        color = scheme.onPrimary,
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier
          .clip(CircleShape)
          .background(chat.action)
          .padding(horizontal = 7.dp, vertical = 1.dp),
      )
    }
  }
}
