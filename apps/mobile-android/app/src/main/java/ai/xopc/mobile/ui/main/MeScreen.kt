package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ProactivitySettings
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun AssistantSettings(
  state: MeUiState,
  onOpenAgent: () -> Unit,
  onLoadVoiceSettings: () -> Unit,
  onUpdateAgentProfile: (String, String, String?, String?) -> Unit,
  onUploadAvatar: suspend (ByteArray) -> Unit,
  onLoadModel: LoadAssistantModel?,
  onSaveModel: SaveAssistantModel?,
  onUpdateMessageReactions: ((Boolean) -> Unit)? = null,
  onLoadProactivity: (suspend () -> ProactivitySettings)? = null,
  onSaveProactivity: (suspend (ProactivitySettings) -> ProactivitySettings)? = null,
  onOpenMemory: (() -> Unit)? = null,
  onLoadApprovalPolicy: LoadAssistantApprovalPolicy? = null,
  onSaveApprovalPolicy: SaveAssistantApprovalPolicy? = null,
  onResetConversation: (suspend () -> Boolean)? = null,
  grouped: Boolean = false,
) {
  var agentEditorOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  val ready = state.agent?.state == "ready"
  val enabled = !state.agentCreating && !state.agentLoading
  val rowContent: @Composable () -> Unit = {
    Row(
      Modifier.fillMaxWidth().heightIn(min = if (grouped) 56.dp else 64.dp)
        .padding(horizontal = 14.dp, vertical = if (grouped) 10.dp else 0.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      AssistantAvatar(state.agentAvatar, state.agent?.appearance ?: "loopi", if (grouped) 32.dp else 40.dp, active = false, loading = state.agentAvatarLoading)
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          state.agent?.displayName ?: stringResource(R.string.assistant_title),
          style = MaterialTheme.typography.bodyLarge,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          stringResource(
            when {
              state.agentError -> R.string.assistant_open_error
              ready -> R.string.assistant_profile_configure
              else -> R.string.assistant_create
            },
          ),
          style = MaterialTheme.typography.bodySmall,
          color = if (state.agentError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      ActionIcon(R.drawable.action_chevron_right, size = 16.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
  if (grouped) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .testTag(if (ready) "assistant-configure" else "assistant-open")
        .clickable(enabled = enabled) { if (ready) agentEditorOpen = true else onOpenAgent() },
    ) {
      rowContent()
    }
  } else {
    Card(
      onClick = { if (ready) agentEditorOpen = true else onOpenAgent() },
      enabled = enabled,
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
      shape = themedCorners(16),
      modifier = Modifier.fillMaxWidth().testTag(if (ready) "assistant-configure" else "assistant-open"),
    ) {
      rowContent()
    }
  }
  if (agentEditorOpen) {
    AssistantProfileSheet(
      state = state,
      onDismiss = { agentEditorOpen = false },
      onLoadVoiceSettings = onLoadVoiceSettings,
      onUpdateAgentProfile = onUpdateAgentProfile,
      onUploadAvatar = onUploadAvatar,
      onLoadModel = onLoadModel,
      onSaveModel = onSaveModel,
      onUpdateMessageReactions = onUpdateMessageReactions,
      onLoadProactivity = onLoadProactivity,
      onSaveProactivity = onSaveProactivity,
      onOpenMemory = onOpenMemory,
      onLoadApprovalPolicy = onLoadApprovalPolicy,
      onSaveApprovalPolicy = onSaveApprovalPolicy,
      onResetConversation = onResetConversation,
    )
  }
}
