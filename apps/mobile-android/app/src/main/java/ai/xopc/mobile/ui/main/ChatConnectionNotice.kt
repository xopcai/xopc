package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BlockedReason
import ai.xopc.mobile.gateway.TransportPhase
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

internal fun chatConnectionNoticeTitle(
  status: String,
  stage: Int,
  syncFailed: Boolean,
  transportPhase: TransportPhase = TransportPhase.AVAILABLE,
  blockedReason: BlockedReason? = null,
): Int? =
  when {
    transportPhase == TransportPhase.BLOCKED -> when (blockedReason) {
      BlockedReason.AUTHENTICATION -> R.string.chat_gateway_auth_expired
      BlockedReason.UNSUPPORTED -> R.string.chat_gateway_update_required
      else -> R.string.chat_gateway_blocked
    }
    status == "connected" -> if (syncFailed) R.string.chat_sync_interrupted else null
    stage == 0 -> null
    status == "network_offline" -> R.string.chat_network_offline
    stage == 2 -> R.string.chat_gateway_unreachable
    else -> R.string.chat_network_reconnecting
  }

@Composable
internal fun ChatConnectionNotice(
  status: String,
  stage: Int,
  syncFailed: Boolean,
  onRetry: () -> Unit,
  transportPhase: TransportPhase = TransportPhase.AVAILABLE,
  blockedReason: BlockedReason? = null,
) {
  val title = chatConnectionNoticeTitle(status, stage, syncFailed, transportPhase, blockedReason)
  val motionAllowed = rememberMotionAllowed()
  AnimatedVisibility(
    visible = title != null,
    enter = xopcExpandPanelEnter(motionAllowed, Alignment.Bottom),
    exit = xopcExpandPanelExit(motionAllowed, Alignment.Bottom),
  ) {
    val activeTitle = title ?: return@AnimatedVisibility
    val detail = when (activeTitle) {
      R.string.chat_network_offline -> R.string.chat_network_auto_resume
      R.string.chat_network_reconnecting -> R.string.chat_network_reconnecting_detail
      R.string.chat_gateway_unreachable -> R.string.chat_network_auto_retry
      R.string.chat_sync_interrupted -> R.string.chat_sync_interrupted_detail
      R.string.chat_gateway_auth_expired -> R.string.chat_gateway_auth_expired_detail
      R.string.chat_gateway_update_required -> R.string.chat_gateway_update_required_detail
      R.string.chat_gateway_blocked -> R.string.chat_gateway_blocked_detail
      else -> null
    }
    val action = when (activeTitle) {
      R.string.chat_sync_interrupted -> R.string.chat_retry_sync
      R.string.chat_gateway_unreachable -> R.string.chat_reconnect_now
      R.string.chat_gateway_auth_expired,
      R.string.chat_gateway_update_required,
      R.string.chat_gateway_blocked -> R.string.chat_retry_connection
      else -> null
    }
    val isActivelyReconnecting = activeTitle == R.string.chat_network_reconnecting
    if (isActivelyReconnecting) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          modifier = Modifier
            .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(999))
            .padding(horizontal = 10.dp, vertical = 5.dp)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("chat-network-notice"),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          CircularProgressIndicator(
            modifier = Modifier.size(12.dp),
            strokeWidth = 1.6.dp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            stringResource(activeTitle),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    } else {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 4.dp)
          .heightIn(min = 44.dp).background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14))
          .padding(start = 12.dp, end = if (action != null) 4.dp else 12.dp).testTag("chat-network-notice"),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(painterResource(R.drawable.action_refresh), contentDescription = null,
          modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.weight(1f).padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
          Text(stringResource(activeTitle), style = MaterialTheme.typography.labelLarge)
          detail?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (action != null) TextButton(onClick = onRetry, modifier = Modifier.testTag("chat-network-retry")) {
          Text(stringResource(action))
        }
      }
    }
  }
}
