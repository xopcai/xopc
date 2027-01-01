package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ChatContinuousReadButton(
  state: ReadAloudUiState,
  enabled: Boolean,
  searchOpen: Boolean,
  pillColor: Color,
  onToggleContinuous: () -> Unit,
  onTogglePlayback: () -> Unit,
  onStopPlayback: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val showPlayback = state.phase == "loading" || state.phase == "playing" || state.phase == "paused"
  val continuousSelected = state.continuousEnabled
  var menuOpen by remember { mutableStateOf(false) }

  LaunchedEffect(showPlayback, searchOpen) {
    if (!showPlayback || searchOpen) menuOpen = false
  }

  val statusText = stringResource(
    when (state.phase) {
      "loading" -> R.string.assistant_speech_loading
      "paused" -> R.string.assistant_speech_paused
      else -> R.string.assistant_speech_playing
    },
  )

  if (showPlayback) {
    Box(modifier = modifier) {
      val playbackContainerColor = MaterialTheme.colorScheme.primary
      IconButton(
        onClick = { menuOpen = !menuOpen },
        modifier = Modifier
          .size(44.dp)
          .semantics {
            selected = continuousSelected
            contentDescription = statusText
          }
          .testTag("chat-header-read-aloud-playback"),
        colors = IconButtonDefaults.iconButtonColors(
          containerColor = playbackContainerColor,
          disabledContainerColor = playbackContainerColor,
        ),
      ) {
        if (state.phase == "loading") {
          CircularProgressIndicator(
            modifier = Modifier.size(21.dp),
            color = MaterialTheme.colorScheme.onPrimary,
            strokeWidth = 2.dp,
          )
        } else {
          Icon(
            painter = painterResource(
              if (state.phase == "paused") R.drawable.action_pause_fill else R.drawable.action_waveform,
            ),
            contentDescription = null,
            modifier = Modifier.size(22.dp),
            tint = MaterialTheme.colorScheme.onPrimary,
          )
        }
      }
      XopcDropdownMenu(
        expanded = menuOpen,
        onDismissRequest = { menuOpen = false },
        modifier = Modifier
          .width(176.dp)
          .testTag("chat-header-read-aloud-menu"),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(4.dp),
        ) {
          Text(
            text = statusText,
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier
              .fillMaxWidth()
              .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp),
          )
          Row(modifier = Modifier.fillMaxWidth()) {
            if (state.phase == "playing" || state.phase == "paused") {
              ReadAloudMenuAction(
                label = stringResource(
                  if (state.phase == "paused") R.string.assistant_resume else R.string.assistant_pause,
                ),
                tag = "chat-read-aloud-toggle",
                modifier = Modifier.weight(1f),
                onClick = {
                  menuOpen = false
                  if (showPlayback) onTogglePlayback()
                },
              )
            }
            ReadAloudMenuAction(
              label = stringResource(R.string.assistant_stop),
              tag = "chat-read-aloud-stop",
              modifier = Modifier.weight(1f),
              onClick = {
                menuOpen = false
                if (showPlayback) onStopPlayback()
              },
            )
          }
          if (continuousSelected) {
            Row(modifier = Modifier.fillMaxWidth()) {
              ReadAloudMenuAction(
                label = stringResource(R.string.chat_continuous_stop),
                tag = "chat-read-aloud-stop-continuous",
                modifier = Modifier.weight(1f),
                onClick = {
                  menuOpen = false
                  if (showPlayback) onToggleContinuous()
                },
              )
            }
          }
        }
      }
    }
  } else {
    val background = if (continuousSelected) MaterialTheme.colorScheme.primaryContainer else pillColor
    val tint = if (continuousSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
    val label = stringResource(
      if (continuousSelected) R.string.chat_continuous_stop else R.string.chat_continuous_start,
    )
    IconButton(
      onClick = onToggleContinuous,
      enabled = enabled,
      modifier = modifier
        .size(44.dp)
        .semantics {
          selected = continuousSelected
          contentDescription = label
        }
        .testTag("chat-header-continuous-read"),
      colors = IconButtonDefaults.iconButtonColors(
        containerColor = background,
        disabledContainerColor = background,
      ),
    ) {
      Icon(
        painter = painterResource(
          if (continuousSelected) R.drawable.action_speaker_fill else R.drawable.action_speaker_off,
        ),
        contentDescription = null,
        modifier = Modifier.size(21.dp),
        tint = if (enabled) tint else tint.copy(alpha = 0.38f),
      )
    }
  }
}

@Composable
private fun ReadAloudMenuAction(
  label: String,
  tag: String,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  Box(
    modifier = modifier
      .height(44.dp)
      .clip(themedCorners(10))
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 6.dp)
      .testTag(tag),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp),
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 2,
      textAlign = TextAlign.Center,
      modifier = Modifier.fillMaxWidth(),
    )
  }
}
