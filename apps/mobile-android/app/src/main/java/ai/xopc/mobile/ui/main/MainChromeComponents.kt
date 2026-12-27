package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors


import android.graphics.Bitmap
import ai.xopc.mobile.R
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.VoiceAgentArtifact
import ai.xopc.mobile.gateway.VoiceApprovalRequest
import ai.xopc.mobile.gateway.VoiceMediaQuality
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.Card
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.graphics.graphicsLayer
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException

internal data class WelcomeRecommendation(val title: String, val reason: String, val prompt: String)

@Composable
internal fun thinkingLevelLabel(level: String): String = stringResource(when (level) {
  "off" -> R.string.assistant_thinking_off
  "minimal" -> R.string.assistant_thinking_minimal
  "low" -> R.string.assistant_thinking_low
  "medium" -> R.string.assistant_thinking_medium
  "high" -> R.string.assistant_thinking_high
  "xhigh" -> R.string.assistant_thinking_xhigh
  "max" -> R.string.assistant_thinking_max
  "ultra" -> R.string.assistant_thinking_ultra
  else -> R.string.assistant_thinking_unknown
})

@Composable
internal fun taskRecommendation(info: TaskWelcomeInfo?): WelcomeRecommendation? {
  if (info == null) return null
  val task = info.taskTitle
  return when {
    !info.attentionSummary.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_attention_title, info.attentionSummary),
      stringResource(R.string.welcome_task_attention_reason, task),
      stringResource(R.string.welcome_task_attention_prompt, task, info.attentionSummary))
    !info.recentFailure.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_failure_title, info.recentFailure),
      stringResource(R.string.welcome_task_failure_reason, task),
      stringResource(R.string.welcome_task_failure_prompt, task, info.recentFailure))
    info.phase == "review" || info.operationalState == "verifying" -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_review_title),
      stringResource(R.string.welcome_task_review_reason, task),
      stringResource(R.string.welcome_task_review_prompt, task))
    info.phase == "closed" -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_closed_title),
      stringResource(R.string.welcome_task_closed_reason, task),
      stringResource(R.string.welcome_task_closed_prompt, task))
    !info.nextAction.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_next_title, info.nextAction),
      stringResource(R.string.welcome_task_next_reason, task),
      stringResource(R.string.welcome_task_next_prompt, task, info.nextAction))
    else -> null
  }
}

@Composable
internal fun projectRecommendation(info: ProjectWelcomeInfo?): WelcomeRecommendation? {
  if (info == null) return null
  val project = info.projectName
  return when {
    !info.blockedReason.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_blocked_title, info.blockedReason),
      stringResource(R.string.welcome_project_blocked_reason, project),
      stringResource(R.string.welcome_project_blocked_prompt, project, info.blockedReason))
    !info.recentFailure.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_failure_title, info.recentFailure),
      stringResource(R.string.welcome_project_failure_reason, project),
      stringResource(R.string.welcome_project_failure_prompt, project, info.recentFailure))
    !info.recommendedAction.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_next_title, info.recommendedAction),
      stringResource(R.string.welcome_project_next_reason, project),
      stringResource(R.string.welcome_project_next_prompt, project, info.recommendedAction))
    else -> null
  }
}

@Composable
internal fun AssistantWelcome(viewportHeight: androidx.compose.ui.unit.Dp,
  recommendation: WelcomeRecommendation?, assistantName: String?, standaloneDraft: Boolean,
  showQuickSetup: Boolean = false,
  agentAvatar: Bitmap? = null,
  agentAvatarRef: String = "",
  agentId: String = "main",
  agentName: String = "",
  modelLabel: String? = null,
  projectTitle: String? = null,
  isZh: Boolean = false,
  onSelectAgent: () -> Unit = {},
  onSelectModel: () -> Unit = {},
  onSelectProject: () -> Unit = {},
  onChoose: (String) -> Unit) {
  Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
    .heightIn(min = viewportHeight).padding(start = 8.dp, end = 8.dp,
      top = if (viewportHeight < 620.dp) 16.dp else 28.dp, bottom = 28.dp)
    .testTag("assistant-welcome"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterVertically)) {
    if (assistantName == null && !standaloneDraft) {
      AgentAvatar(agentAvatar, agentAvatarRef, agentId, if (viewportHeight < 620.dp) 88.dp else 108.dp,
        active = true, fallbackName = agentName, modifier = Modifier.testTag("assistant-welcome-loopi"))
    } else if (standaloneDraft) {
      if (showQuickSetup && agentName.isNotBlank()) {
        AgentAvatar(agentAvatar, agentAvatarRef, agentId, 52.dp, active = true, fallbackName = agentName)
      } else {
        val mark = if (MaterialTheme.colorScheme.background.luminance() < 0.2f)
          R.drawable.sidebar_brand_dark else R.drawable.sidebar_brand_light
        Icon(painterResource(mark), null, Modifier.size(44.dp), tint = Color.Unspecified)
      }
    }
    Text(when {
      assistantName != null -> stringResource(R.string.assistant_chat_greeting, assistantName)
      standaloneDraft -> stringResource(R.string.chat_draft_greeting)
      else -> stringResource(R.string.assistant_welcome)
    }, fontSize = if (standaloneDraft) 26.sp else 20.sp, lineHeight = 28.sp,
      fontWeight = FontWeight.Medium, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    if (assistantName != null) Text(stringResource(R.string.assistant_chat_invitation),
      color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    if (recommendation != null) {
      Card(onClick = { onChoose(recommendation.prompt) },
        modifier = Modifier.fillMaxWidth().testTag("assistant-welcome-recommendation")) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(recommendation.title, style = MaterialTheme.typography.titleMedium, maxLines = 2,
            overflow = TextOverflow.Ellipsis)
          Text(recommendation.reason, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        }
      }
    }
  }
}

@Composable
internal fun AssistantHistorySkeleton() {
  XopcChatTimelineSkeleton(
    topClearance = 4.dp,
    modifier = Modifier.padding(horizontal = 16.dp).testTag("assistant-history-skeleton"),
  )
}

@Composable
internal fun ChatRouteLoading(
  backTag: String,
  insets: PaddingValues,
  onBack: () -> Unit,
  sidebarGesture: Modifier = Modifier,
  failed: Boolean = false,
  onRetry: () -> Unit = {},
) {
  Column(Modifier.fillMaxSize().then(sidebarGesture).padding(insets)) {
    IconButton(onClick = onBack, modifier = Modifier.testTag(backTag)) {
      Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
    }
    if (failed) {
      Column(Modifier.padding(horizontal = 16.dp)) {
        Text(stringResource(R.string.progress_task_chat_error))
        TextButton(onClick = onRetry, modifier = Modifier.testTag("task-chat-open-retry")) {
          Text(stringResource(R.string.assistant_retry))
        }
      }
    } else {
      AssistantHistorySkeleton()
    }
  }
}


@Composable
internal fun RenameConversationDialog(
  connection: ConnectionUiState,
  onRenameDraftChange: (String) -> Unit,
  onSaveRename: () -> Unit,
  onCancelRename: () -> Unit,
) {
  AlertDialog(
    onDismissRequest = onCancelRename,
    title = { Text(stringResource(R.string.conversations_rename)) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
          value = connection.renameDraftText,
          onValueChange = onRenameDraftChange,
          modifier = Modifier.fillMaxWidth().testTag("conversations-rename-input"),
          singleLine = true,
          label = { Text(stringResource(R.string.conversations_name)) },
          enabled = !connection.renamingConversation,
        )
        if (connection.renameError) {
          Text(stringResource(R.string.conversations_rename_error), color = MaterialTheme.colorScheme.error)
        }
      }
    },
    confirmButton = {
      TextButton(
        onClick = onSaveRename,
        enabled = connection.renameDraftText.isNotBlank() && !connection.renamingConversation,
        modifier = Modifier.testTag("conversations-rename-save"),
      ) { Text(stringResource(R.string.conversations_save)) }
    },
    dismissButton = {
      TextButton(onClick = onCancelRename, enabled = !connection.renamingConversation) {
        Text(stringResource(R.string.conversations_cancel))
      }
    },
  )
}

@Composable
internal fun DesktopTargetCollarChip(
  target: ai.xopc.mobile.gateway.DesktopChatTarget,
  enabled: Boolean,
  onReselect: () -> Unit,
) {
  val label = stringResource(R.string.device_execution_target, target.name)
  val status = when (target.state) {
    "offline" -> stringResource(R.string.device_execution_offline)
    "authorization_required" -> stringResource(R.string.device_execution_authorization)
    "reselect" -> stringResource(R.string.device_execution_reselect)
    else -> ""
  }
  val needsAttention = status.isNotBlank()
  val attentionColors = LocalAttentionColors.current
  val text = if (status.isBlank()) label else "$label · $status"
  if (target.reselectEndpointId != null) {
    Surface(
      onClick = onReselect,
      enabled = enabled,
      shape = CircleShape,
      color = if (needsAttention) attentionColors.fill else MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-execution-device"),
    ) {
      Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
        Text(
          text,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (needsAttention) attentionColors.foreground else LocalChatColors.current.action,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  } else {
    Surface(
      shape = CircleShape,
      color = if (needsAttention) attentionColors.fill else MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-execution-device"),
    ) {
      Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
        Text(
          text,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (needsAttention) attentionColors.foreground else MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun voiceCallErrorStringRes(errorCode: String, phase: String): Int = when (errorCode) {
  "VOICE_DISABLED" -> R.string.voice_error_disabled
  "PROVIDER_UNAVAILABLE" -> R.string.voice_error_provider_unavailable
  "SESSION_PREPARING" -> R.string.voice_error_session_preparing
  "SESSION_CONFLICT" -> R.string.voice_error_session_conflict
  "MICROPHONE_PERMISSION_REQUIRED" -> R.string.voice_permission_denied
  "AUDIO_FOCUS_UNAVAILABLE" -> R.string.voice_error_audio_focus
  "NETWORK", "CONNECT_TIMEOUT", "route_lost", "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED" ->
    R.string.voice_error_network
  "CAPTURE_FAILED", "CAPTURE_INTERRUPTED" -> R.string.voice_error_microphone
  "PLAYBACK_FAILED", "PLAYBACK_STALLED", "AUDIO_QUEUE_FULL" -> R.string.voice_error_playback
  "NO_RESPONSE_AUDIO" -> R.string.voice_reply_text_only
  "RESPONSE_FAILED" -> R.string.voice_reply_interrupted
  "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE" -> R.string.voice_repeat_input
  "INPUT_DROPPED" -> if (phase == "connected") R.string.voice_repeat_input else R.string.voice_error_input_dropped
  "ROUTE_CHANGE_FAILED" -> R.string.voice_error_route
  "TIME_LIMIT" -> R.string.voice_error_time_limit
  "background" -> R.string.voice_error_background
  "VOICE_CONFIRM_NOT_ALLOWED" -> R.string.voice_error_voice_confirm_not_allowed
  "APPROVAL_FAILED" -> R.string.voice_error_approval_failed
  "MULTIMODAL_UNAVAILABLE" -> R.string.voice_error_multimodal_unavailable
  else -> R.string.voice_error_generic
}

@Composable
private fun voiceAudioRouteLabel(route: String): String = stringResource(when (route) {
  "bluetooth" -> R.string.voice_route_bluetooth
  "headset" -> R.string.voice_route_headset
  "speaker" -> R.string.voice_route_speaker
  "earpiece" -> R.string.voice_route_earpiece
  else -> R.string.voice_route_system
})

@Composable
private fun voiceCallStatusLabel(voiceCall: RealtimeVoiceController): String = stringResource(when (voiceCall.phase) {
  "connecting" -> R.string.voice_connecting
  "recovering" -> R.string.voice_reconnecting
  "connected" -> when {
    voiceCall.held -> R.string.voice_on_hold
    voiceCall.requestedMute -> R.string.voice_muted_status
    voiceCall.speaking -> R.string.voice_speaking
    voiceCall.activity.isNotBlank() || voiceCall.taskId.isNotBlank() -> R.string.voice_working
    else -> R.string.voice_listening
  }
  else -> R.string.voice_paused
})

@Composable
internal fun VoiceCallOverlay(
  voiceCall: RealtimeVoiceController,
  voiceScope: kotlinx.coroutines.CoroutineScope,
  voiceExpanded: Boolean,
  onExpandedChange: (Boolean) -> Unit,
  activeVoiceConversationId: String?,
  voicePermissionDenied: Boolean,
  onDismissPermissionDenied: () -> Unit = {},
) {
  var voiceMiniX by remember(voiceCall) { mutableStateOf(0f) }
  var voiceMiniY by remember(voiceCall) { mutableStateOf(0f) }
  val overlayContext = LocalContext.current
  val miniDensity = LocalDensity.current
  val miniConfiguration = LocalConfiguration.current
  val voiceMiniMaxX = with(miniDensity) { miniConfiguration.screenWidthDp.dp.toPx() * 0.05f }
  val voiceMiniMaxY = with(miniDensity) { miniConfiguration.screenHeightDp.dp.toPx() * 0.75f }
  val voiceMiniBottomOffsetPx = with(miniDensity) { 60.dp.roundToPx() }
  val voiceImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    voiceCall.updatePickingVisualMedia(false)
    if (uri != null) {
      voiceScope.launch {
        val sent = voiceCall.sendVoiceImageUri(uri)
        xopcShowToast(
          overlayContext,
          if (sent) R.string.voice_image_sent else R.string.voice_image_send_failed,
        )
      }
    }
  }
  LaunchedEffect(voiceCall.phase) { if (voiceCall.phase == "idle") onExpandedChange(true) }

  if (voicePermissionDenied && voiceCall.phase == "idle") {
    AlertDialog(
      onDismissRequest = onDismissPermissionDenied,
      modifier = Modifier.testTag("voice-permission-denied"),
      title = { Text(stringResource(R.string.voice_call_title)) },
      text = {
        Text(
          stringResource(R.string.voice_permission_denied),
          color = MaterialTheme.colorScheme.error,
        )
      },
      confirmButton = {
        TextButton(onClick = onDismissPermissionDenied) {
          Text(stringResource(R.string.voice_permission_dismiss))
        }
      },
    )
  }

  if (voiceCall.phase != "idle" && voiceExpanded) {
    Dialog(
      onDismissRequest = { onExpandedChange(false) },
      properties = DialogProperties(
        usePlatformDefaultWidth = false,
        decorFitsSystemWindows = false,
      ),
    ) {
      val scheme = MaterialTheme.colorScheme
      val orbView = LocalView.current
      val transcriptScroll = rememberScrollState()
      LaunchedEffect(
        voiceCall.userText,
        voiceCall.assistantText,
        voiceCall.clarification?.id,
        voiceCall.pendingApprovals.size,
        voiceCall.artifacts.size,
        voiceCall.error,
        voiceCall.phase,
      ) {
        transcriptScroll.animateScrollTo(transcriptScroll.maxValue)
      }
      Surface(
        modifier = Modifier.fillMaxSize().testTag("voice-call-dialog"),
        color = scheme.background,
      ) {
        Column(
          modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 20.dp, vertical = 12.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          // Top bar: Minimize, elapsed call timer, audio route pill
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            TextButton(
              onClick = { onExpandedChange(false) },
              modifier = Modifier.heightIn(min = 44.dp).testTag("voice-minimize"),
              contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_chevron_down),
                contentDescription = null,
                modifier = Modifier.size(18.dp),
              )
              Text(
                stringResource(R.string.voice_minimize),
                modifier = Modifier.padding(start = 4.dp),
              )
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
              Text(
                stringResource(R.string.voice_call_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (voiceCall.phase == "connected" || voiceCall.connectedDurationMs > 0L) {
                Text(
                  formatVoiceCallDuration(voiceCall.connectedDurationMs),
                  style = MaterialTheme.typography.labelMedium,
                  color = scheme.onSurfaceVariant,
                  modifier = Modifier.testTag("voice-call-timer"),
                )
              }
            }
            Surface(
              shape = CircleShape,
              color = scheme.surfaceContainerHigh,
              modifier = Modifier.testTag("voice-audio-route"),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Icon(
                  painter = painterResource(
                    if (voiceCall.audioRoute == "speaker") R.drawable.action_speaker_fill
                    else R.drawable.action_speaker,
                  ),
                  contentDescription = null,
                  tint = scheme.onSurfaceVariant,
                  modifier = Modifier.size(14.dp),
                )
                Text(
                  voiceAudioRouteLabel(voiceCall.audioRoute),
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
          }

          // Orb + status + tool activity badge
          Column(
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            VoiceCallOrb(
              speaking = voiceCall.speaking && !voiceCall.held,
              active = voiceCall.phase == "connected" && !voiceCall.requestedMute && !voiceCall.held,
              muted = voiceCall.requestedMute,
              hasError = voiceCall.error.isNotBlank(),
            )
            Text(
              voiceCallStatusLabel(voiceCall),
              style = MaterialTheme.typography.titleMedium,
              textAlign = TextAlign.Center,
            )
            if (voiceCall.activity.isNotBlank()) {
              Surface(
                shape = CircleShape,
                color = scheme.secondaryContainer,
                modifier = Modifier.testTag("voice-activity-badge"),
              ) {
                Text(
                  voiceCall.activity,
                  style = MaterialTheme.typography.labelMedium,
                  color = scheme.onSecondaryContainer,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
              }
            }
            if (voiceCall.phase == "paused") {
              Text(
                stringResource(R.string.voice_paused_hint),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
              )
            }
            Row(
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              voiceCall.mediaQuality?.let { quality ->
                VoiceMediaQualityBadge(quality)
              }
              val badgeCount = voiceCall.workspace.badgeCount
              Surface(
                onClick = {
                  XopcHaptics.selection(orbView)
                  voiceCall.setDrawerExpanded(true)
                },
                shape = CircleShape,
                color = if (badgeCount > 0) scheme.secondaryContainer else scheme.surfaceContainerHigh,
                modifier = Modifier.testTag("voice-workspace-toggle"),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Icon(
                    painter = painterResource(R.drawable.action_task_list),
                    contentDescription = null,
                    tint = if (badgeCount > 0) scheme.onSecondaryContainer else scheme.onSurfaceVariant,
                    modifier = Modifier.size(14.dp),
                  )
                  Text(
                    text = if (badgeCount > 0) {
                      stringResource(R.string.voice_workspace_button_count, badgeCount)
                    } else {
                      stringResource(R.string.voice_workspace_button)
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = if (badgeCount > 0) scheme.onSecondaryContainer else scheme.onSurface,
                  )
                }
              }
            }
          }

          // Scrollable captions, clarification, approval, and errors
          Column(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .verticalScroll(transcriptScroll)
              .padding(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            if (voiceCall.userText.isNotBlank()) {
              Surface(
                shape = themedCorners(XopcDesignTokens.RadiusMd),
                color = scheme.surfaceContainerLow,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text(
                  voiceCall.userText,
                  style = MaterialTheme.typography.bodyMedium,
                  color = scheme.onSurfaceVariant,
                  modifier = Modifier.padding(14.dp).testTag("voice-user-transcript"),
                )
              }
            }
            if (voiceCall.assistantText.isNotBlank()) {
              Surface(
                shape = themedCorners(XopcDesignTokens.RadiusMd),
                color = scheme.surfaceContainer,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Box(Modifier.padding(14.dp)) {
                  MarkdownContent(
                    voiceCall.assistantText,
                    modifier = Modifier.testTag("voice-assistant-transcript"),
                  )
                }
              }
            }
            voiceCall.clarification?.let { pending ->
              ClarificationCard(
                pending,
                voiceCall.clarificationBusy,
                voiceCall.error.ifBlank { null },
                onCommand = { command -> voiceScope.launch { voiceCall.answerClarification(command) } },
                modifier = Modifier.fillMaxWidth(),
              )
            }
            for (pendingApproval in voiceCall.pendingApprovals) {
              VoiceApprovalCard(
                approval = pendingApproval,
                busy = pendingApproval.requestId in voiceCall.resolvingApprovalIds,
                onApprove = {
                  XopcHaptics.selection(orbView)
                  voiceCall.submitApprovalDecision(pendingApproval.requestId, allow = true, source = "tap")
                },
                onDeny = {
                  XopcHaptics.selection(orbView)
                  voiceCall.submitApprovalDecision(pendingApproval.requestId, allow = false, source = "tap")
                },
              )
            }
            voiceCall.artifacts.lastOrNull()?.let { latestArtifact ->
              VoiceArtifactCard(
                artifact = latestArtifact,
                onClick = { voiceCall.setDrawerExpanded(true) },
              )
            }
            if (voiceCall.error.isNotBlank()) {
              Surface(
                shape = themedCorners(XopcDesignTokens.RadiusMd),
                color = scheme.errorContainer,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text(
                  stringResource(voiceCallErrorStringRes(voiceCall.error, voiceCall.phase)),
                  style = MaterialTheme.typography.bodyMedium,
                  color = scheme.onErrorContainer,
                  modifier = Modifier.padding(14.dp).testTag("voice-call-error"),
                )
              }
            }
            if (voiceCall.phase == "paused" && activeVoiceConversationId != null) {
              Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                Button(
                  onClick = {
                    voiceScope.launch { voiceCall.start(requireNotNull(activeVoiceConversationId)) }
                  },
                  modifier = Modifier.testTag("voice-retry"),
                ) {
                  Text(stringResource(R.string.voice_retry))
                }
              }
            }
            if (voicePermissionDenied) {
              Text(
                stringResource(R.string.voice_permission_denied),
                color = scheme.error,
                style = MaterialTheme.typography.bodyMedium,
              )
            }
          }

          // Bottom circular action controls
          Row(
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.Top,
          ) {
            VoiceCallToggle(
              label = if (voiceCall.requestedMute) R.string.voice_unmute else R.string.voice_mute,
              icon = R.drawable.action_microphone,
              active = voiceCall.requestedMute,
              enabled = voiceCall.phase == "connected",
              tag = "voice-mute",
            ) {
              XopcHaptics.selection(orbView)
              voiceCall.changeMuted(!voiceCall.requestedMute)
            }
            VoiceCallToggle(
              label = R.string.voice_speaker,
              icon = if (voiceCall.speaker) R.drawable.action_speaker_fill else R.drawable.action_speaker,
              active = voiceCall.speaker,
              enabled = voiceCall.phase == "connected",
              tag = "voice-speaker",
            ) {
              XopcHaptics.selection(orbView)
              voiceCall.changeSpeaker(!voiceCall.speaker)
            }
            VoiceCallToggle(
              label = R.string.voice_send_image,
              icon = R.drawable.action_photo,
              active = voiceCall.attachmentSending,
              enabled = voiceCall.phase == "connected" && !voiceCall.attachmentSending,
              tag = "voice-send-image",
            ) {
              XopcHaptics.selection(orbView)
              voiceCall.updatePickingVisualMedia(true)
              voiceImagePicker.launch(
                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
              )
            }
            val stopEnabled = voiceCall.phase == "connected" &&
              (if (voiceCall.taskId.isNotBlank()) !voiceCall.taskCancelling else voiceCall.hasReply)
            VoiceCallToggle(
              label = if (voiceCall.taskId.isNotBlank()) R.string.voice_cancel_task else R.string.voice_stop_reply,
              icon = R.drawable.action_stop,
              active = false,
              enabled = stopEnabled,
              tag = "voice-stop-reply",
            ) {
              XopcHaptics.heavy(orbView)
              voiceCall.stopReply()
            }
            TextButton(
              onClick = {
                XopcHaptics.heavy(orbView)
                voiceScope.launch { voiceCall.stop() }
              },
              contentPadding = PaddingValues(4.dp),
              modifier = Modifier.testTag("voice-end"),
            ) {
              Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Box(
                  modifier = Modifier.size(44.dp).background(scheme.error, CircleShape),
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(
                    painter = painterResource(R.drawable.action_close),
                    contentDescription = null,
                    modifier = Modifier.size(22.dp),
                    tint = scheme.onError,
                  )
                }
                Text(
                  stringResource(R.string.voice_end),
                  color = scheme.error,
                  fontWeight = FontWeight.Medium,
                )
              }
            }
          }
        }
      }
      if (voiceCall.drawerExpanded) {
        VoiceWorkspaceDrawerSheet(
          voiceCall = voiceCall,
          onDismiss = { voiceCall.setDrawerExpanded(false) },
        )
      }
    }
  }

  if (voiceCall.phase != "idle" && !voiceExpanded) Popup(
    alignment = Alignment.BottomCenter,
    offset = IntOffset(voiceMiniX.roundToInt(), voiceMiniY.roundToInt() - voiceMiniBottomOffsetPx),
    properties = PopupProperties(focusable = false),
  ) {
    val scheme = MaterialTheme.colorScheme
    val miniView = LocalView.current
    Surface(
      onClick = { onExpandedChange(true) },
      shape = CircleShape,
      color = scheme.surfaceContainerHigh,
      modifier = Modifier
        .widthIn(min = 240.dp, max = 360.dp)
        .padding(horizontal = 16.dp)
        .navigationBarsPadding()
        .pointerInput(voiceCall) {
          detectDragGestures { change, drag ->
            change.consume()
            voiceMiniX = (voiceMiniX + drag.x).coerceIn(-voiceMiniMaxX, voiceMiniMaxX)
            voiceMiniY = (voiceMiniY + drag.y).coerceIn(-voiceMiniMaxY, 0f)
          }
        }
        .testTag("voice-call-mini"),
    ) {
      Row(
        modifier = Modifier.padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier
            .size(10.dp)
            .background(
              when {
                voiceCall.error.isNotBlank() -> scheme.error
                voiceCall.phase == "connected" && !voiceCall.requestedMute && !voiceCall.held -> scheme.primary
                else -> scheme.onSurfaceVariant
              },
              CircleShape,
            ),
        )
        Column(modifier = Modifier.weight(1f).padding(start = 6.dp, end = 2.dp)) {
          val timerSuffix = if (voiceCall.phase == "connected" || voiceCall.connectedDurationMs > 0L) {
            " · ${formatVoiceCallDuration(voiceCall.connectedDurationMs)}"
          } else ""
          Text(
            stringResource(R.string.voice_call_title) + timerSuffix,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            voiceCallStatusLabel(voiceCall),
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        IconButton(
          onClick = {
            XopcHaptics.selection(miniView)
            voiceCall.changeMuted(!voiceCall.requestedMute)
          },
          enabled = voiceCall.phase == "connected",
          modifier = Modifier
            .size(44.dp)
            .testTag("voice-mini-mute"),
        ) {
          Box(
            modifier = Modifier
              .size(36.dp)
              .background(
                if (voiceCall.requestedMute) scheme.primary else scheme.surfaceContainerHighest,
                CircleShape,
              ),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.action_microphone),
              contentDescription = stringResource(if (voiceCall.requestedMute) R.string.voice_unmute else R.string.voice_mute),
              tint = if (voiceCall.requestedMute) scheme.onPrimary else scheme.onSurface,
              modifier = Modifier.size(18.dp),
            )
          }
        }
        IconButton(
          onClick = {
            XopcHaptics.heavy(miniView)
            voiceScope.launch { voiceCall.stop() }
          },
          modifier = Modifier
            .size(44.dp)
            .testTag("voice-mini-end"),
        ) {
          Box(
            modifier = Modifier
              .size(36.dp)
              .background(scheme.error, CircleShape),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.action_close),
              contentDescription = stringResource(R.string.voice_end),
              tint = scheme.onError,
              modifier = Modifier.size(18.dp),
            )
          }
        }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MainScaffoldLayout(
  modifier: Modifier,
  sidebar: ChatSidebarState,
  layoutDirection: LayoutDirection,
  sidebarGestureEnabled: Boolean,
  onCloseKeyboard: () -> Unit,
  onOpenSidebar: () -> Unit,
  bottomBar: @Composable () -> Unit,
  page: @Composable (PaddingValues, Modifier) -> Unit,
  overlays: @Composable androidx.compose.foundation.layout.BoxScope.(Dp) -> Unit,
) {
  // Pass independent slots so the layout lambda does not capture every screen callback.
  val swipeExclusions = remember { HorizontalSwipeExclusionRegistry() }
  CompositionLocalProvider(LocalHorizontalSwipeExclusions provides swipeExclusions) {
  BoxWithConstraints(modifier.fillMaxSize()) {
    val sidebarWidth = (maxWidth * 0.84f).coerceAtMost(350.dp)
    val density = LocalDensity.current
    val backEdge = with(density) { 24.dp.roundToPx() }
    val leftBackEdge = maxOf(WindowInsets.systemGestures.getLeft(density, layoutDirection), backEdge)
    val rightBackEdge = maxOf(WindowInsets.systemGestures.getRight(density, layoutDirection), backEdge)
    val sidebarWidthPx = with(density) { sidebarWidth.toPx() }
    val latestGestureEnabled by rememberUpdatedState(sidebarGestureEnabled)
    val latestCloseKeyboard by rememberUpdatedState(onCloseKeyboard)
    val latestOpenSidebar by rememberUpdatedState(onOpenSidebar)
    val imeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
    val sidebarGesture = remember(leftBackEdge, rightBackEdge, sidebarWidthPx, sidebar, density) {
      Modifier.horizontalSwipe(
        leftGestureEdge = leftBackEdge,
        rightGestureEdge = rightBackEdge,
        allowLeft = false,
        respectExclusions = true,
        enabledProvider = { latestGestureEnabled && !sidebar.open && sidebarWidthPx > 0f },
        onPrepare = { sidebar.prepareDrag() },
        onCancelPrepare = { sidebar.cancelPrepare() },
        onDrag = { distance ->
          if (!sidebar.dragging && imeVisible) latestCloseKeyboard()
          sidebar.drag(distance, sidebarWidthPx)
        },
        onRelease = { distance, speed ->
          if (sidebar.release(distance, speed, sidebarWidthPx, density.density, opening = true)) {
            latestOpenSidebar()
          }
        },
        onCancel = { sidebar.finishDrag() },
      )
    }
    Scaffold(
      modifier = Modifier
        .imePadding()
        .graphicsLayer {
          // Pure draw-phase GPU parallax shift as the drawer slides in.
          val p = sidebar.progress
          translationX = if (p > 0f) p * sidebarWidthPx * SIDEBAR_CONTENT_PARALLAX_FRACTION else 0f
        }
        .then(if (sidebar.open) Modifier.semantics { hideFromAccessibility() } else Modifier),
      containerColor = MaterialTheme.colorScheme.background,
      bottomBar = bottomBar,
    ) { insets ->
      page(insets, sidebarGesture)
    }
    overlays(sidebarWidth)
  }
  }
}


@Composable
internal fun MainMobilePushHandler(
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient,
  connection: ConnectionUiState,
  gatewayId: String?,
  assistantConversationId: String?,
  navState: MobileTabNavState,
  onActivateGateway: (String) -> Unit,
  onCloseSidebar: () -> Unit,
  onOpenProgressTask: (String) -> Unit,
  onOpenAssistant: () -> Unit,
  onSelectConversation: (String) -> Unit,
  onOpenAutomationRun: (String) -> Unit,
  onOpenNote: (String) -> Unit,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val refreshBrowserPreview = LocalBrowserPreviewRefresh.current
  val openPushBrowserTakeover = LocalBrowserPreviewPushTakeover.current
  val clickRevision by ai.xopc.mobile.gateway.MobilePushInbox.revision.collectAsStateWithLifecycle()
  val tokenRevision by ai.xopc.mobile.gateway.MobilePushInbox.tokenRevision.collectAsStateWithLifecycle()
  val lifecycle by lifecycleOwner.lifecycle.currentStateFlow.collectAsStateWithLifecycle()
  val profile = connection.profile
  val active = lifecycle.isAtLeast(Lifecycle.State.STARTED)
  LaunchedEffect(active, profile?.deviceId, gatewayId, tokenRevision) {
    if (active && profile != null) {
      try { mobilePush.restore(profile, tokenRevision) }
      catch (error: kotlinx.coroutines.CancellationException) { throw error }
      catch (_: Exception) { }
    }
  }
  LaunchedEffect(active, clickRevision, gatewayId, connection.gatewayProfiles) {
    if (!active || profile == null) return@LaunchedEffect
    val inbox = ai.xopc.mobile.gateway.MobilePushInbox
    val route = inbox.pending(context).firstOrNull() ?: return@LaunchedEffect
    val click = ai.xopc.mobile.gateway.MobilePushClick.decode(route)
    val targetProfileGatewayId = click?.let {
      mobilePush.resolveTargetProfileGatewayId(it.gatewayId, connection.gatewayProfiles)
        ?: if (it.gatewayId == gatewayId) gatewayId else null
    }
    if (click == null || targetProfileGatewayId == null) {
      inbox.forget(context, route)
      return@LaunchedEffect
    }
    if (targetProfileGatewayId != gatewayId) {
      onActivateGateway(targetProfileGatewayId)
      return@LaunchedEffect
    }
    val retryDelaysMs = longArrayOf(600L, 1_000L, 1_500L, 2_000L, 3_000L, 4_000L, 5_000L)
    var attempt = 0
    while (true) {
      try {
        val ack = mobilePush.acknowledge(click, expectedProfileGatewayId = targetProfileGatewayId)
        val target = ack.target
        onCloseSidebar()
        when (target?.optString("kind")) {
          "task" -> {
            val tid = target.getString("taskId")
            val cid = target.optString("conversationId").takeIf { it.isNotBlank() && it != "null" }
            if (target.isBrowserTakeoverTarget() && cid != null) {
              if (cid == assistantConversationId) {
                navState.openPushTarget(PushNavTarget.AdaHome)
                onOpenAssistant()
              } else {
                navState.openPushTarget(PushNavTarget.OrdinaryChat(cid))
                onSelectConversation(cid)
              }
              openPushBrowserTakeover(cid, ack.browserTakeover)
            } else {
              navState.openPushTarget(PushNavTarget.TaskDetail(tid))
              onOpenProgressTask(tid)
            }
          }
          "task_chat" -> {
            val tid = target.getString("taskId")
            navState.openPushTarget(PushNavTarget.TaskChat(tid))
          }
          "chat", "browser_takeover" -> {
            val cid = target.getString("conversationId")
            if (cid == assistantConversationId) {
              navState.openPushTarget(PushNavTarget.AdaHome)
              onOpenAssistant()
            } else {
              navState.openPushTarget(PushNavTarget.OrdinaryChat(cid))
              onSelectConversation(cid)
            }
            if (target.isBrowserTakeoverTarget()) {
              openPushBrowserTakeover(cid, ack.browserTakeover)
            }
          }
          "automation_run" -> {
            val rid = target.getString("runId")
            navState.openPushTarget(PushNavTarget.AutomationRun(rid))
            onOpenAutomationRun(rid)
          }
          "note" -> {
            val nid = target.getString("noteId")
            navState.openPushTarget(PushNavTarget.NoteDetail(nid))
            onOpenNote(nid)
          }
        }
        inbox.forget(context, route)
        return@LaunchedEffect
      } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
      } catch (error: ai.xopc.mobile.gateway.GatewayHttpException) {
        if (error.status == 404) {
          inbox.forget(context, route)
          return@LaunchedEffect
        }
      } catch (_: Exception) { }
      delay(retryDelaysMs[attempt.coerceAtMost(retryDelaysMs.lastIndex)])
      attempt++
    }
  }
}

@Composable
internal fun MainTabBottomDock(
  showDockSearch: Boolean,
  showBottomTabBar: Boolean,
  activeMusic: MusicTrack?,
  onOpenMusicPlayer: () -> Unit,
  dockSearch: TabDockSearch,
  floatingTabBarSlot: @Composable () -> Unit,
) {
  Column(
    modifier = Modifier.fillMaxWidth()
      .then(if (showDockSearch) Modifier.dockBackdrop(MaterialTheme.colorScheme.background) else Modifier),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (activeMusic != null) {
      MusicMiniPlayer(
        activeMusic,
        onOpenMusicPlayer,
        Modifier.padding(horizontal = 12.dp).padding(top = 4.dp, bottom = 4.dp),
      )
    }
    if (showDockSearch) dockSearch.Content()
    if (showBottomTabBar) floatingTabBarSlot()
  }
}

@Composable
internal fun MainLibraryTabHost(
  profile: ai.xopc.mobile.gateway.GatewayProfile?,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess?,
  insets: PaddingValues,
  dockSearchQuery: String,
  bottomChromeInset: Dp,
  scrollToTopRevision: Int,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit,
  onOpenTaskConversation: (String) -> Unit,
  onOpenAutomationRun: (String) -> Unit,
  onOpenConversationRoute: (String) -> Unit,
) {
  if (profile == null || spaceLibraryAccess == null) return
  SpaceLibraryScreen(
    insets = insets,
    profile = profile,
    access = spaceLibraryAccess,
    onExit = {},
    onSource = { source ->
      when {
        source.kind == "task" && source.taskId != null -> onOpenTaskConversation(source.taskId)
        source.kind == "automation" && source.automationRunId != null -> onOpenAutomationRun(source.automationRunId)
        else -> onOpenConversationRoute(source.conversationId)
      }
    },
    onUse = onUseLibraryFile,
    onOpenSidebar = onOpenSidebar,
    dockSearchQuery = dockSearchQuery,
    bottomChromeInset = bottomChromeInset,
    scrollToTopRevision = scrollToTopRevision,
    sidebarGesture = sidebarGesture,
  )
}

@Composable
internal fun MainPinnedSpaceTabHost(
  spaceTab: MobileTab.PinnedSpace,
  spaces: List<ai.xopc.mobile.gateway.SpaceSummary>,
  profile: ai.xopc.mobile.gateway.GatewayProfile?,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess?,
  dockSearchQuery: String,
  bottomChromeInset: Dp,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onOpenHub: () -> Unit,
  onToggleBottomPin: (ai.xopc.mobile.gateway.SpaceSummary) -> Unit,
  onEditBottomTabs: () -> Unit,
  onRefreshSpaces: suspend () -> Unit,
) {
  val pinnedSpace = spaces.firstOrNull {
    it.extensionId == spaceTab.spaceId || it.id == spaceTab.spaceId
  }
  if (profile == null || spacesAccess == null || pinnedSpace == null) return
  SpaceContainerScreen(
    space = pinnedSpace,
    profile = profile,
    spacesAccess = spacesAccess,
    isPinnedTabRoot = true,
    findInPage = dockSearchQuery,
    bottomChromeInset = bottomChromeInset,
    onOpenSidebar = onOpenSidebar,
    onBack = null,
    onOpenHub = onOpenHub,
    isPinnedToBottomBar = true,
    onToggleBottomPin = { onToggleBottomPin(pinnedSpace) },
    onEditBottomTabs = onEditBottomTabs,
    onRefreshSpaces = onRefreshSpaces,
    modifier = sidebarGesture,
  )
}

@Composable
internal fun MainBottomSurface(tag: String, expanded: Boolean,
  content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
  Column(modifier = Modifier.fillMaxWidth().padding(horizontal = ROOT_DOCK_HORIZONTAL_PADDING).testTag(tag)
    .background(if (expanded) MaterialTheme.colorScheme.surface else Color.Transparent, themedCorners(XopcDesignTokens.RadiusComposer)),
    content = content)
}

@Composable
private fun VoiceCallOrb(
  speaking: Boolean,
  active: Boolean,
  muted: Boolean,
  hasError: Boolean,
) {
  val motionAllowed = rememberMotionAllowed()
  val scheme = MaterialTheme.colorScheme
  val tint = when {
    hasError -> scheme.error
    muted || !active -> scheme.onSurfaceVariant
    else -> scheme.primary
  }
  val pulse = if (active && motionAllowed) {
    val transition = rememberInfiniteTransition(label = "voice-call-orb")
    val animated by transition.animateFloat(
      initialValue = 0f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = if (speaking) 950 else 1550, easing = FastOutSlowInEasing),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "voice-call-orb-pulse",
    )
    animated
  } else 0f
  val outerScale = if (active && motionAllowed) 0.96f + pulse * (if (speaking) 0.20f else 0.10f) else 1f
  val middleScale = if (active && motionAllowed) 0.98f + pulse * (if (speaking) 0.12f else 0.06f) else 1f
  Box(
    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
    contentAlignment = Alignment.Center,
  ) {
    Box(
      modifier = Modifier.size(116.dp),
      contentAlignment = Alignment.Center,
    ) {
      Box(
        modifier = Modifier
          .size(112.dp)
          .scale(outerScale)
          .background(tint.copy(alpha = if (speaking) 0.15f else 0.08f), CircleShape),
      )
      Box(
        modifier = Modifier
          .size(92.dp)
          .scale(middleScale)
          .background(tint.copy(alpha = if (speaking) 0.24f else 0.14f), CircleShape),
      )
      Box(
        modifier = Modifier
          .size(72.dp)
          .background(scheme.primaryContainer, CircleShape),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(if (muted) R.drawable.action_microphone else R.drawable.action_waveform),
          contentDescription = null,
          tint = tint,
          modifier = Modifier.size(30.dp).alpha(if (muted) 0.55f else 1f),
        )
      }
    }
  }
}

@Composable
private fun VoiceMediaQualityBadge(quality: VoiceMediaQuality) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val (containerColor, contentColor, labelRes) = when (quality.level) {
    "good" -> Triple(statusColors.successSoft, statusColors.success, R.string.voice_quality_good)
    "fair" -> Triple(attentionColors.fill, attentionColors.foreground, R.string.voice_quality_fair)
    else -> Triple(scheme.errorContainer, scheme.onErrorContainer, R.string.voice_quality_poor)
  }
  val rttLabel = if (quality.rttMs > 0.0) " · ${quality.rttMs.roundToInt()}ms" else ""
  Surface(
    shape = CircleShape,
    color = containerColor,
    modifier = Modifier.testTag("voice-media-quality"),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      Box(Modifier.size(7.dp).background(contentColor, CircleShape))
      Text(
        text = stringResource(labelRes) + rttLabel,
        style = MaterialTheme.typography.labelSmall,
        color = contentColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun VoiceApprovalCard(
  approval: VoiceApprovalRequest,
  busy: Boolean,
  onApprove: () -> Unit,
  onDeny: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val (badgeBg, badgeFg, riskRes) = when (approval.riskLevel) {
    "low" -> Triple(statusColors.successSoft, statusColors.success, R.string.voice_risk_low)
    "high" -> Triple(scheme.errorContainer, scheme.onErrorContainer, R.string.voice_risk_high)
    else -> Triple(attentionColors.fill, attentionColors.foreground, R.string.voice_risk_medium)
  }
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = scheme.surfaceContainerHigh,
    modifier = Modifier.fillMaxWidth().testTag("voice-approval-card-${approval.requestId}"),
  ) {
    Column(
      modifier = Modifier.padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = approval.title.ifBlank { stringResource(R.string.voice_approval_needed) },
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurface,
          modifier = Modifier.weight(1f).padding(end = 8.dp),
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Surface(
          shape = CircleShape,
          color = badgeBg,
          modifier = Modifier.testTag("voice-approval-risk-${approval.riskLevel}"),
        ) {
          Text(
            text = stringResource(riskRes),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = badgeFg,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
          )
        }
      }
      if (approval.summary.isNotBlank()) {
        Text(
          text = approval.summary,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurface,
        )
      }
      if (approval.target.isNotBlank()) {
        Text(
          text = stringResource(R.string.voice_approval_target, approval.target),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (approval.impact.isNotBlank()) {
        Text(
          text = stringResource(R.string.voice_approval_impact, approval.impact),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Text(
        text = stringResource(
          if (approval.requiresExplicitTap) R.string.voice_approval_tap_required
          else R.string.voice_approval_voice_allowed,
        ),
        style = MaterialTheme.typography.labelSmall,
        color = if (approval.requiresExplicitTap) scheme.error else scheme.onSurfaceVariant,
      )
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
          onClick = onApprove,
          enabled = !busy,
          modifier = Modifier.testTag("voice-approval-allow"),
        ) {
          Text(stringResource(R.string.voice_approval_allow))
        }
        OutlinedButton(
          onClick = onDeny,
          enabled = !busy,
          modifier = Modifier.testTag("voice-approval-deny"),
        ) {
          Text(stringResource(R.string.voice_approval_deny))
        }
      }
    }
  }
}

@Composable
private fun VoiceArtifactCard(
  artifact: VoiceAgentArtifact,
  onClick: (() -> Unit)? = null,
) {
  val scheme = MaterialTheme.colorScheme
  val kindRes = when (artifact.kind) {
    "table" -> R.string.voice_artifact_kind_table
    "code" -> R.string.voice_artifact_kind_code
    "file" -> R.string.voice_artifact_kind_file
    "link" -> R.string.voice_artifact_kind_link
    "summary" -> R.string.voice_artifact_kind_summary
    else -> R.string.voice_artifact_kind_card
  }
  val contentSlot: @Composable () -> Unit = {
    Column(
      modifier = Modifier.padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = artifact.title,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.Medium,
          color = scheme.onSurface,
          modifier = Modifier.weight(1f).padding(end = 8.dp),
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Surface(
          shape = CircleShape,
          color = scheme.secondaryContainer,
        ) {
          Text(
            text = stringResource(kindRes),
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSecondaryContainer,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
          )
        }
      }
      if (artifact.content.isNotBlank()) {
        if (artifact.kind == "code") {
          Surface(
            shape = themedCorners(XopcDesignTokens.RadiusSm),
            color = scheme.surfaceContainerLowest,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text(
              text = artifact.content.take(1_500),
              style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
              color = scheme.onSurface,
              modifier = Modifier.padding(10.dp),
            )
          }
        } else {
          MarkdownContent(artifact.content.take(2_000))
        }
      }
      if (artifact.openUri.isNotBlank()) {
        Text(
          text = artifact.openUri,
          style = MaterialTheme.typography.labelSmall,
          color = scheme.primary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
  if (onClick != null) {
    Surface(
      onClick = onClick,
      shape = themedCorners(XopcDesignTokens.RadiusMd),
      color = scheme.surfaceContainer,
      modifier = Modifier.fillMaxWidth().testTag("voice-artifact-card-${artifact.artifactId}"),
      content = contentSlot,
    )
  } else {
    Surface(
      shape = themedCorners(XopcDesignTokens.RadiusMd),
      color = scheme.surfaceContainer,
      modifier = Modifier.fillMaxWidth().testTag("voice-artifact-card-${artifact.artifactId}"),
      content = contentSlot,
    )
  }
}

@Composable
private fun VoiceWorkspaceDrawerSheet(
  voiceCall: RealtimeVoiceController,
  onDismiss: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val view = LocalView.current
  XopcBottomSheet(
    drawerHeightFraction = 0.78f,
    onDismissRequest = onDismiss,
  ) {
    XopcSheetHeader(
      title = stringResource(R.string.voice_workspace_title),
      onClose = onDismiss,
      closeTag = "voice-workspace-close",
    )
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 10.dp)
        .testTag("voice-workspace-drawer"),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (voiceCall.pendingApprovals.isNotEmpty()) {
        Text(
          text = stringResource(R.string.voice_workspace_approvals),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurfaceVariant,
        )
        for (pending in voiceCall.pendingApprovals) {
          VoiceApprovalCard(
            approval = pending,
            busy = pending.requestId in voiceCall.resolvingApprovalIds,
            onApprove = {
              XopcHaptics.selection(view)
              voiceCall.submitApprovalDecision(pending.requestId, allow = true, source = "tap")
            },
            onDeny = {
              XopcHaptics.selection(view)
              voiceCall.submitApprovalDecision(pending.requestId, allow = false, source = "tap")
            },
          )
        }
      }

      if (voiceCall.artifacts.isNotEmpty()) {
        Text(
          text = stringResource(R.string.voice_workspace_artifacts),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurfaceVariant,
        )
        for (artifact in voiceCall.artifacts.asReversed()) {
          VoiceArtifactCard(artifact = artifact)
        }
      }

      if (voiceCall.sentAttachments.isNotEmpty()) {
        Text(
          text = stringResource(R.string.voice_workspace_attachments),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurfaceVariant,
        )
        for (attachment in voiceCall.sentAttachments.asReversed()) {
          Surface(
            shape = themedCorners(XopcDesignTokens.RadiusSm),
            color = scheme.surfaceContainerLow,
            modifier = Modifier.fillMaxWidth().testTag("voice-sent-attachment-${attachment.attachmentId}"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_photo),
                contentDescription = null,
                tint = scheme.primary,
                modifier = Modifier.size(18.dp),
              )
              Text(
                text = attachment.caption.ifBlank { stringResource(R.string.voice_image_sent) },
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurface,
                modifier = Modifier.weight(1f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }

      if (voiceCall.transcriptEntries.isNotEmpty() || voiceCall.userText.isNotBlank() || voiceCall.assistantText.isNotBlank()) {
        Text(
          text = stringResource(R.string.voice_workspace_transcript),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurfaceVariant,
        )
        for (entry in voiceCall.transcriptEntries) {
          val isUser = entry.role == "user"
          Surface(
            shape = themedCorners(XopcDesignTokens.RadiusMd),
            color = if (isUser) scheme.surfaceContainerLow else scheme.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(
              modifier = Modifier.padding(12.dp),
              verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Text(
                text = stringResource(if (isUser) R.string.voice_transcript_you else R.string.voice_transcript_assistant),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = if (isUser) scheme.primary else scheme.onSurfaceVariant,
              )
              if (isUser) {
                Text(
                  text = entry.text,
                  style = MaterialTheme.typography.bodyMedium,
                  color = scheme.onSurface,
                )
              } else {
                MarkdownContent(entry.text)
              }
            }
          }
        }
      } else if (!voiceCall.workspace.hasContent) {
        Text(
          text = stringResource(R.string.voice_workspace_empty),
          style = MaterialTheme.typography.bodyMedium,
          color = scheme.onSurfaceVariant,
          modifier = Modifier.padding(vertical = 24.dp),
        )
      }
    }
  }
}

