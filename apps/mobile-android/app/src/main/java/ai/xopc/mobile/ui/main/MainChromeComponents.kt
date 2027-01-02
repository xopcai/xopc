package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.ui.compliance.AigcBadgePill
import ai.xopc.mobile.ui.compliance.AigcBadgeVariant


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
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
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
    info.status == "waiting_user" -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_attention_title, task),
      stringResource(R.string.welcome_task_attention_reason, task),
      stringResource(R.string.welcome_task_attention_prompt, task, task))
    info.status == "completed" || info.status == "cancelled" -> WelcomeRecommendation(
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
  composerActive: Boolean = false,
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
    if (assistantName != null) {
      Text(stringResource(R.string.assistant_chat_invitation),
        color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
      if (!composerActive) {
        AssistantEmptyHeroIdeaCard(
          isZh = isZh,
          onSelect = { item -> onChoose(item.prompt) },
        )
      }
    }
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
      val transcriptScroll = rememberScrollState()
      var pureVoice by remember(voiceCall) { mutableStateOf(false) }
      val hasHighPriorityOverlay =
        voiceCall.clarification != null ||
          voiceCall.pendingApprovals.isNotEmpty() ||
          voiceCall.artifacts.isNotEmpty()
      val isOrbInactive =
        voiceCall.phase == "paused" || voiceCall.requestedMute || voiceCall.held
      val isOrbActive =
        voiceCall.phase == "connected" && !voiceCall.requestedMute && !voiceCall.held
      val statusHintRes = when {
        voiceCall.phase == "paused" -> R.string.voice_paused_hint
        voiceCall.phase == "connected" && voiceCall.requestedMute -> R.string.voice_muted_status
        voiceCall.phase == "connected" && voiceCall.speaking && !voiceCall.held -> R.string.voice_speaking_hint
        voiceCall.phase == "connected" && !voiceCall.held -> R.string.voice_listening_hint
        else -> null
      }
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
            .padding(horizontal = 16.dp, vertical = 12.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          // Floating transparent top bar: symmetric 88dp left/right slots for true optical centering
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Box(
              modifier = Modifier.width(88.dp),
              contentAlignment = Alignment.CenterStart,
            ) {
              Surface(
                onClick = { onExpandedChange(false) },
                shape = CircleShape,
                color = scheme.surface,
                modifier = Modifier.size(40.dp).testTag("voice-minimize"),
              ) {
                Box(contentAlignment = Alignment.Center) {
                  Icon(
                    painter = painterResource(R.drawable.action_chevron_down),
                    contentDescription = stringResource(R.string.voice_minimize),
                    tint = scheme.onSurface,
                    modifier = Modifier.size(20.dp),
                  )
                }
              }
            }

            Column(
              modifier = Modifier.weight(1f).padding(horizontal = 6.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Box(
                  modifier = Modifier
                    .size(6.dp)
                    .background(
                      when {
                        voiceCall.error.isNotBlank() -> scheme.error
                        isOrbInactive -> scheme.onSurfaceVariant
                        else -> scheme.primary
                      },
                      CircleShape,
                    ),
                )
                Text(
                  stringResource(R.string.voice_call_title),
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = scheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
              ) {
                if (voiceCall.phase == "connected" || voiceCall.connectedDurationMs > 0L) {
                  Text(
                    formatVoiceCallDuration(voiceCall.connectedDurationMs),
                    style = MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant,
                    modifier = Modifier.testTag("voice-call-timer"),
                  )
                  Text(
                    "·",
                    style = MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant,
                  )
                }
                Text(
                  voiceAudioRouteLabel(voiceCall.audioRoute),
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }

            Row(
              modifier = Modifier.width(88.dp),
              horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Surface(
                onClick = { pureVoice = !pureVoice },
                shape = CircleShape,
                color = if (pureVoice) scheme.surface else scheme.primaryContainer,
                modifier = Modifier.size(40.dp).testTag("voice-caption-toggle"),
              ) {
                Box(contentAlignment = Alignment.Center) {
                  Icon(
                    painter = painterResource(R.drawable.action_captions),
                    contentDescription = stringResource(R.string.voice_captions_toggle),
                    tint = if (pureVoice) scheme.onSurfaceVariant else scheme.primary,
                    modifier = Modifier.size(18.dp),
                  )
                }
              }

              Surface(
                onClick = {
                  if (voiceCall.phase == "connected") {
                    voiceCall.changeSpeaker(!voiceCall.speaker)
                  }
                },
                shape = CircleShape,
                color = if (voiceCall.speaker) scheme.primaryContainer else scheme.surface,
                modifier = Modifier
                  .size(40.dp)
                  .alpha(if (voiceCall.phase == "connected") 1f else 0.42f)
                  .testTag("voice-audio-route"),
              ) {
                Box(contentAlignment = Alignment.Center) {
                  Icon(
                    painter = painterResource(
                      if (voiceCall.speaker || voiceCall.audioRoute == "speaker") R.drawable.action_speaker_fill
                      else R.drawable.action_speaker,
                    ),
                    contentDescription = stringResource(R.string.voice_speaker),
                    tint = if (voiceCall.speaker) scheme.primary else scheme.onSurface,
                    modifier = Modifier.size(18.dp),
                  )
                }
              }
            }
          }

          AigcBadgePill(
            variant = AigcBadgeVariant.Voice,
            modifier = Modifier.padding(top = 6.dp),
          )

          voiceCall.mediaQuality?.takeIf { it.level != "good" }?.let { quality ->
            Box(modifier = Modifier.padding(top = 10.dp)) {
              VoiceMediaQualityBadge(quality)
            }
          }

          // Adaptive Center Stage: High-priority cards float directly on main screen (zero workspace drawer)
          if (hasHighPriorityOverlay) {
            Surface(
              shape = themedCorners(XopcDesignTokens.RadiusLg),
              color = scheme.surface,
              modifier = Modifier.fillMaxWidth().padding(top = 14.dp),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
              ) {
                VoiceCallOrb(
                  speaking = voiceCall.speaking && !voiceCall.held,
                  active = isOrbActive,
                  muted = voiceCall.requestedMute,
                  hasError = voiceCall.error.isNotBlank(),
                  diameter = 48.dp,
                  showRipple = false,
                )
                Column(
                  modifier = Modifier.weight(1f),
                  verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                  Text(
                    voiceCallStatusLabel(voiceCall),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  val sub = voiceCall.activity.ifBlank {
                    statusHintRes?.let { stringResource(it) } ?: ""
                  }
                  if (sub.isNotBlank()) {
                    Text(
                      sub,
                      style = MaterialTheme.typography.bodySmall,
                      color = if (voiceCall.activity.isNotBlank()) scheme.primary else scheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }

            Column(
              modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(transcriptScroll)
                .padding(top = 12.dp, bottom = 8.dp),
              verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              if (voiceCall.error.isNotBlank()) {
                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusSm),
                  color = scheme.errorContainer,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text(
                    stringResource(voiceCallErrorStringRes(voiceCall.error, voiceCall.phase)),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onErrorContainer,
                    modifier = Modifier.padding(12.dp).testTag("voice-call-error"),
                  )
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
                    voiceCall.submitApprovalDecision(pendingApproval.requestId, allow = true, source = "tap")
                  },
                  onDeny = {
                    voiceCall.submitApprovalDecision(pendingApproval.requestId, allow = false, source = "tap")
                  },
                )
              }
              if (voiceCall.clarification == null && voiceCall.pendingApprovals.isEmpty()) {
                voiceCall.artifacts.lastOrNull()?.let { latestArtifact ->
                  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    VoiceArtifactCard(
                      artifact = latestArtifact,
                      onClick = { onExpandedChange(false) },
                    )
                    Row(
                      modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                      horizontalArrangement = Arrangement.End,
                    ) {
                      Text(
                        text = stringResource(R.string.voice_view_in_chat) + " →",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = scheme.primary,
                        modifier = Modifier.clickable { onExpandedChange(false) }.padding(vertical = 4.dp),
                      )
                    }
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
          } else {
            Column(
              modifier = Modifier.weight(1f).fillMaxWidth(),
              horizontalAlignment = Alignment.CenterHorizontally,
            ) {
              Spacer(modifier = Modifier.weight(if (pureVoice) 1f else 0.72f))

              VoiceCallOrb(
                speaking = voiceCall.speaking && !voiceCall.held,
                active = isOrbActive,
                muted = voiceCall.requestedMute,
                hasError = voiceCall.error.isNotBlank(),
                diameter = if (pureVoice) 224.dp else 192.dp,
              )

              Text(
                voiceCallStatusLabel(voiceCall),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (voiceCall.error.isNotBlank()) scheme.error else scheme.onSurface,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 14.dp),
              )

              if (statusHintRes != null) {
                Text(
                  stringResource(statusHintRes),
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                  textAlign = TextAlign.Center,
                  modifier = Modifier.padding(top = 4.dp, start = 20.dp, end = 20.dp),
                )
              }

              if (voiceCall.activity.isNotBlank()) {
                Surface(
                  shape = CircleShape,
                  color = scheme.primaryContainer,
                  modifier = Modifier.padding(top = 10.dp).testTag("voice-activity-badge"),
                ) {
                  Text(
                    voiceCall.activity,
                    style = MaterialTheme.typography.labelMedium,
                    color = scheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                  )
                }
              }

              if (voiceCall.error.isNotBlank()) {
                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusSm),
                  color = scheme.errorContainer,
                  modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
                ) {
                  Text(
                    stringResource(voiceCallErrorStringRes(voiceCall.error, voiceCall.phase)),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onErrorContainer,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp).testTag("voice-call-error"),
                  )
                }
              }

              if (voicePermissionDenied) {
                Text(
                  stringResource(R.string.voice_permission_denied),
                  color = scheme.error,
                  style = MaterialTheme.typography.bodySmall,
                  modifier = Modifier.padding(top = 8.dp),
                )
              }

              Spacer(modifier = Modifier.weight(1f))

              // Live captions directly on main screen with soft top fade-out mask (tap to enter live chat stream)
              if (!pureVoice && (voiceCall.userText.isNotBlank() || voiceCall.assistantText.isNotBlank())) {
                Column(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 168.dp)
                    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                    .drawWithContent {
                      drawContent()
                      drawRect(
                        brush = Brush.verticalGradient(
                          0f to Color.Transparent,
                          0.22f to Color.Black,
                          1f to Color.Black,
                        ),
                        blendMode = BlendMode.DstIn,
                      )
                    }
                    .verticalScroll(transcriptScroll)
                    .clickable { onExpandedChange(false) }
                    .padding(start = 4.dp, end = 4.dp, top = 16.dp, bottom = 6.dp),
                  verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  if (voiceCall.userText.isNotBlank()) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                      Text(
                        stringResource(R.string.voice_transcript_you),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = scheme.onSurfaceVariant,
                      )
                      Text(
                        voiceCall.userText,
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                        modifier = Modifier.testTag("voice-user-transcript"),
                      )
                    }
                  }
                  if (voiceCall.assistantText.isNotBlank()) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                      Text(
                        stringResource(R.string.voice_transcript_assistant),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = scheme.primary,
                      )
                      MarkdownContent(
                        voiceCall.assistantText,
                        modifier = Modifier.testTag("voice-assistant-transcript"),
                      )
                    }
                  }
                }
              }
            }
          }

          // Contextual Action Slot (ONLY visible when paused or actively speaking/running task)
          val stopEnabled = voiceCall.phase == "connected" &&
            (if (voiceCall.taskId.isNotBlank()) !voiceCall.taskCancelling else voiceCall.hasReply)
          if (voiceCall.phase == "paused" && activeVoiceConversationId != null) {
            Button(
              onClick = {
                voiceScope.launch { voiceCall.start(requireNotNull(activeVoiceConversationId)) }
              },
              shape = CircleShape,
              modifier = Modifier.padding(top = 6.dp, bottom = 12.dp).testTag("voice-retry"),
            ) {
              Text(stringResource(R.string.voice_retry))
            }
          } else if (stopEnabled) {
            Surface(
              onClick = { voiceCall.stopReply() },
              shape = CircleShape,
              color = scheme.surface,
              modifier = Modifier.padding(top = 6.dp, bottom = 12.dp).testTag("voice-stop-reply"),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
              ) {
                Icon(
                  painter = painterResource(R.drawable.action_stop),
                  contentDescription = null,
                  tint = scheme.onSurface,
                  modifier = Modifier.size(14.dp),
                )
                Text(
                  text = stringResource(
                    if (voiceCall.taskId.isNotBlank()) R.string.voice_cancel_task else R.string.voice_stop_reply_short,
                  ),
                  style = MaterialTheme.typography.labelLarge,
                  fontWeight = FontWeight.Medium,
                  color = scheme.onSurface,
                )
              }
            }
          }

          // Bottom 4-Button Floating Dock: Photo · Mute · Chat Stream · End
          val chatBadgeCount = voiceCall.workspace.badgeCount
          Surface(
            shape = RoundedCornerShape(32.dp),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
              horizontalArrangement = Arrangement.SpaceEvenly,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              VoiceDockAction(
                label = R.string.voice_send_image,
                icon = R.drawable.action_photo,
                inverted = false,
                enabled = voiceCall.phase == "connected" && !voiceCall.attachmentSending,
                tag = "voice-send-image",
                modifier = Modifier.weight(1f),
              ) {
                voiceCall.updatePickingVisualMedia(true)
                voiceImagePicker.launch(
                  PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                )
              }

              VoiceDockAction(
                label = if (voiceCall.requestedMute) R.string.voice_muted_short else R.string.voice_mute,
                icon = if (voiceCall.requestedMute) R.drawable.action_microphone_off else R.drawable.action_microphone,
                inverted = voiceCall.requestedMute,
                enabled = voiceCall.phase == "connected",
                tag = "voice-mute",
                modifier = Modifier.weight(1f),
              ) {
                voiceCall.changeMuted(!voiceCall.requestedMute)
              }

              VoiceDockAction(
                label = R.string.voice_chat_tab,
                icon = R.drawable.chat_dock_conversations,
                inverted = false,
                enabled = voiceCall.phase != "idle",
                badgeCount = chatBadgeCount,
                badgeUrgent = voiceCall.pendingApprovals.isNotEmpty(),
                tag = "voice-open-chat",
                modifier = Modifier.weight(1f),
              ) {
                onExpandedChange(false)
              }

              Column(
                modifier = Modifier
                  .weight(1f)
                  .clickable { voiceScope.launch { voiceCall.stop() } }
                  .padding(vertical = 2.dp)
                  .testTag("voice-end"),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Box(
                  modifier = Modifier.size(54.dp).background(scheme.error, CircleShape),
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(
                    painter = painterResource(R.drawable.action_call),
                    contentDescription = stringResource(R.string.voice_end),
                    modifier = Modifier.size(22.dp).rotate(135f),
                    tint = scheme.onError,
                  )
                }
                Text(
                  stringResource(R.string.voice_hangup_short),
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.error,
                  fontWeight = FontWeight.Medium,
                  maxLines = 1,
                )
              }
            }
          }
        }
      }
    }
  }

  if (voiceCall.phase != "idle" && !voiceExpanded) Popup(
    alignment = Alignment.BottomCenter,
    offset = IntOffset(voiceMiniX.roundToInt(), voiceMiniY.roundToInt() - voiceMiniBottomOffsetPx),
    properties = PopupProperties(focusable = false),
  ) {
    val scheme = MaterialTheme.colorScheme
    Surface(
      onClick = { onExpandedChange(true) },
      shape = RoundedCornerShape(28.dp),
      color = scheme.surface,
      modifier = Modifier
        .widthIn(min = 264.dp, max = 368.dp)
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
        modifier = Modifier.padding(start = 10.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        VoiceCallOrb(
          speaking = voiceCall.speaking && !voiceCall.held,
          active = voiceCall.phase == "connected" && !voiceCall.requestedMute && !voiceCall.held,
          muted = voiceCall.requestedMute,
          hasError = voiceCall.error.isNotBlank(),
          diameter = 38.dp,
          showRipple = false,
        )
        Column(modifier = Modifier.weight(1f).padding(start = 4.dp, end = 2.dp)) {
          val timerSuffix = if (voiceCall.phase == "connected" || voiceCall.connectedDurationMs > 0L) {
            " · ${formatVoiceCallDuration(voiceCall.connectedDurationMs)}"
          } else ""
          Text(
            stringResource(R.string.voice_call_title) + timerSuffix,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            if (voiceCall.phase == "connected" && !voiceCall.requestedMute && !voiceCall.held && !voiceCall.speaking) {
              stringResource(R.string.voice_mini_return_hint)
            } else {
              voiceCallStatusLabel(voiceCall)
            },
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        IconButton(
          onClick = { voiceCall.changeMuted(!voiceCall.requestedMute) },
          enabled = voiceCall.phase == "connected",
          modifier = Modifier
            .size(44.dp)
            .testTag("voice-mini-mute"),
        ) {
          Box(
            modifier = Modifier
              .size(36.dp)
              .background(
                if (voiceCall.requestedMute) scheme.onSurface else scheme.surfaceContainerHigh,
                CircleShape,
              ),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(
                if (voiceCall.requestedMute) R.drawable.action_microphone_off else R.drawable.action_microphone,
              ),
              contentDescription = stringResource(if (voiceCall.requestedMute) R.string.voice_unmute else R.string.voice_mute),
              tint = if (voiceCall.requestedMute) scheme.surface else scheme.onSurface,
              modifier = Modifier.size(18.dp),
            )
          }
        }
        IconButton(
          onClick = { voiceScope.launch { voiceCall.stop() } },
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
              painter = painterResource(R.drawable.action_call),
              contentDescription = stringResource(R.string.voice_end),
              tint = scheme.onError,
              modifier = Modifier.size(18.dp).rotate(135f),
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
  bottomChromeInset: Dp,
  isTabActive: Boolean,
  onSearchOpenChange: (Boolean) -> Unit,
  searchDismissRevision: Int = 0,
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
    bottomChromeInset = bottomChromeInset,
    isTabActive = isTabActive,
    onSearchOpenChange = onSearchOpenChange,
    searchDismissRevision = searchDismissRevision,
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
  insets: PaddingValues = PaddingValues(),
  dockSearchQuery: String,
  bottomChromeInset: Dp,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onOpenHub: () -> Unit,
  onToggleBottomPin: (ai.xopc.mobile.gateway.SpaceSummary) -> Unit,
  onEditBottomTabs: () -> Unit,
  onRefreshSpaces: suspend () -> Unit,
  onOpenSpace: (String) -> Unit = {},
  onNavigatePath: (String) -> Unit = {},
  externalReloadToken: Int = 0,
) {
  val pinnedSpace = spaces.firstOrNull {
    it.extensionId == spaceTab.spaceId || it.id == spaceTab.spaceId
  }
  if (profile == null || spacesAccess == null || pinnedSpace == null) return
  SpaceContainerScreen(
    space = pinnedSpace,
    profile = profile,
    spacesAccess = spacesAccess,
    insets = insets,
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
    onOpenSpace = onOpenSpace,
    onNavigatePath = onNavigatePath,
    externalReloadToken = externalReloadToken,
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
private fun VoiceDockAction(
  label: Int,
  icon: Int,
  inverted: Boolean,
  enabled: Boolean,
  tag: String,
  modifier: Modifier = Modifier,
  badgeCount: Int = 0,
  badgeUrgent: Boolean = false,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Column(
    modifier = modifier
      .alpha(if (enabled) 1f else 0.42f)
      .clickable(enabled = enabled, onClick = onClick)
      .padding(vertical = 2.dp)
      .testTag(tag),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Box(contentAlignment = Alignment.TopEnd) {
      Box(
        modifier = Modifier
          .size(54.dp)
          .background(
            if (inverted) scheme.onSurface else scheme.surfaceContainerHigh,
            CircleShape,
          ),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(icon),
          contentDescription = stringResource(label),
          modifier = Modifier.size(21.dp),
          tint = if (inverted) scheme.surface else scheme.onSurface,
        )
      }
      if (badgeCount > 0) {
        Box(
          modifier = Modifier
            .offset(x = 3.dp, y = (-2).dp)
            .background(
              if (badgeUrgent) scheme.error else scheme.primary,
              CircleShape,
            )
            .padding(horizontal = 5.dp, vertical = 1.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = badgeCount.coerceAtMost(99).toString(),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = if (badgeUrgent) scheme.onError else scheme.onPrimary,
          )
        }
      }
    }
    Text(
      text = stringResource(label),
      style = MaterialTheme.typography.labelSmall,
      fontWeight = FontWeight.Medium,
      color = scheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun VoiceCallOrb(
  speaking: Boolean,
  active: Boolean,
  muted: Boolean,
  hasError: Boolean,
  diameter: Dp = 192.dp,
  showRipple: Boolean = true,
) {
  val motionAllowed = rememberMotionAllowed()
  val scheme = MaterialTheme.colorScheme
  val tint = when {
    hasError -> scheme.error
    muted || !active -> scheme.onSurfaceVariant
    else -> scheme.primary
  }
  val haloTint = if (muted || !active) scheme.surfaceContainerHigh else scheme.primaryContainer
  val animate = active && motionAllowed

  val phase = if (animate) {
    val transition = rememberInfiniteTransition(label = "voice-call-orb")
    val animated by transition.animateFloat(
      initialValue = 0f,
      targetValue = (PI * 2).toFloat(),
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = if (speaking) 2400 else 4600, easing = LinearEasing),
        repeatMode = RepeatMode.Restart,
      ),
      label = "voice-call-orb-phase",
    )
    animated
  } else 0f

  val rippleProgress = if (animate && showRipple && diameter >= 120.dp) {
    val transition = rememberInfiniteTransition(label = "voice-call-ripple")
    val animated by transition.animateFloat(
      initialValue = 0f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = if (speaking) 1900 else 3400, easing = LinearEasing),
        repeatMode = RepeatMode.Restart,
      ),
      label = "voice-call-ripple-progress",
    )
    animated
  } else 0f

  val breathe = if (animate) ((sin(phase.toDouble()) + 1.0) * 0.5).toFloat() else 0f

  Box(
    modifier = Modifier.size(diameter),
    contentAlignment = Alignment.Center,
  ) {
    Canvas(modifier = Modifier.fillMaxSize()) {
      val cx = size.width / 2f
      val cy = size.height / 2f
      val radius = minOf(cx, cy)

      // Atmospheric soft halo
      val haloScale = if (animate) 0.94f + breathe * (if (speaking) 0.12f else 0.06f) else 0.96f
      val haloRadius = radius * 0.94f * haloScale
      drawCircle(
        brush = Brush.radialGradient(
          colors = listOf(
            haloTint.copy(alpha = if (muted || !active) 0.58f else if (speaking) 0.92f else 0.72f),
            haloTint.copy(alpha = 0f),
          ),
          center = Offset(cx, cy),
          radius = haloRadius,
        ),
        radius = haloRadius,
        center = Offset(cx, cy),
      )

      // Expanding acoustic ripple ring
      if (animate && !muted && showRipple && diameter >= 120.dp) {
        val rippleR = radius * (0.54f + rippleProgress * 0.42f)
        drawCircle(
          color = tint.copy(alpha = (1f - rippleProgress) * (if (speaking) 0.34f else 0.18f)),
          radius = rippleR,
          center = Offset(cx, cy),
          style = Stroke(width = 1.5.dp.toPx()),
        )
      }

      // Organic layered fluid blobs
      val amp = radius * when {
        muted || !active -> 0.015f
        speaking -> 0.065f
        else -> 0.032f
      }
      val baseR = radius * (0.54f + breathe * (if (speaking) 0.045f else 0.02f))

      fun buildBlobPath(rBase: Float, ampVal: Float, phaseVal: Float): Path {
        val path = Path()
        val steps = 64
        for (i in 0..steps) {
          val theta = (i.toDouble() / steps) * PI * 2.0
          val w1 = sin(theta * 3.0 + phaseVal) * ampVal
          val w2 = cos(theta * 2.0 - phaseVal * 0.72) * ampVal * 0.6
          val r = rBase + (w1 + w2).toFloat()
          val x = cx + (cos(theta) * r).toFloat()
          val y = cy + (sin(theta) * r).toFloat()
          if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        path.close()
        return path
      }

      val outerBlob = buildBlobPath(baseR * 1.12f, amp * 1.15f, phase * 0.85f + 0.5f)
      drawPath(
        path = outerBlob,
        color = tint.copy(alpha = if (muted || !active) 0.22f else if (speaking) 0.34f else 0.22f),
      )

      val innerBlob = buildBlobPath(baseR, amp * 0.82f, -phase * 1.05f + 2.1f)
      val highlightCenter = Offset(
        x = cx - radius * 0.16f + cos(phase * 0.6f) * radius * 0.04f,
        y = cy - radius * 0.18f + sin(phase * 0.7f) * radius * 0.04f,
      )
      drawPath(
        path = innerBlob,
        brush = Brush.radialGradient(
          colors = listOf(
            Color.White.copy(alpha = if (muted || !active) 0.24f else 0.62f),
            tint.copy(alpha = if (muted || !active) 0.44f else if (speaking) 0.88f else 0.78f),
            tint.copy(alpha = if (muted || !active) 0.60f else 0.96f),
          ),
          center = highlightCenter,
          radius = baseR * 1.15f,
        ),
      )
    }

    if (muted) {
      Icon(
        painter = painterResource(R.drawable.action_microphone_off),
        contentDescription = null,
        tint = scheme.onSurfaceVariant,
        modifier = Modifier.size((diameter.value * 0.20f).coerceAtLeast(14f).dp).alpha(0.85f),
      )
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
    shape = themedCorners(XopcDesignTokens.RadiusLg),
    color = scheme.surface,
    modifier = Modifier.fillMaxWidth().testTag("voice-approval-card-${approval.requestId}"),
  ) {
    Column(
      modifier = Modifier.padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Surface(
          shape = CircleShape,
          color = badgeBg,
          modifier = Modifier.testTag("voice-approval-risk-${approval.riskLevel}"),
        ) {
          Text(
            text = stringResource(riskRes),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = badgeFg,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp),
          )
        }
        if (approval.operation.isNotBlank()) {
          Text(
            text = approval.operation,
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 8.dp),
          )
        }
      }
      Text(
        text = approval.title.ifBlank { stringResource(R.string.voice_approval_needed) },
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = scheme.onSurface,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      if (approval.summary.isNotBlank()) {
        Text(
          text = approval.summary,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
        )
      }
      if (approval.target.isNotBlank() || approval.impact.isNotBlank()) {
        Surface(
          shape = themedCorners(XopcDesignTokens.RadiusSm),
          color = scheme.surfaceContainerHigh,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            if (approval.target.isNotBlank()) {
              Text(
                text = stringResource(R.string.voice_approval_target, approval.target),
                style = MaterialTheme.typography.labelSmall,
                color = scheme.onSurface,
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
          }
        }
      }
      Surface(
        shape = themedCorners(XopcDesignTokens.RadiusXs),
        color = if (approval.requiresExplicitTap) scheme.errorContainer else scheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text(
          text = stringResource(
            if (approval.requiresExplicitTap) R.string.voice_approval_tap_required
            else R.string.voice_approval_voice_allowed,
          ),
          style = MaterialTheme.typography.labelSmall,
          fontWeight = FontWeight.Medium,
          color = if (approval.requiresExplicitTap) scheme.onErrorContainer else scheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        )
      }
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Surface(
          onClick = { if (!busy) onDeny() },
          shape = themedCorners(XopcDesignTokens.RadiusSm),
          color = scheme.surfaceContainerHigh,
          modifier = Modifier
            .weight(1f)
            .height(40.dp)
            .alpha(if (busy) 0.42f else 1f)
            .testTag("voice-approval-deny"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            Text(
              stringResource(R.string.voice_approval_deny),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
              color = scheme.onSurface,
            )
          }
        }
        Surface(
          onClick = { if (!busy) onApprove() },
          shape = themedCorners(XopcDesignTokens.RadiusSm),
          color = if (approval.riskLevel == "high") scheme.error else scheme.primary,
          modifier = Modifier
            .weight(1.25f)
            .height(40.dp)
            .alpha(if (busy) 0.42f else 1f)
            .testTag("voice-approval-allow"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            Text(
              stringResource(R.string.voice_approval_allow),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
              color = if (approval.riskLevel == "high") scheme.onError else scheme.onPrimary,
            )
          }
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
      shape = themedCorners(XopcDesignTokens.RadiusLg),
      color = scheme.surface,
      modifier = Modifier.fillMaxWidth().testTag("voice-artifact-card-${artifact.artifactId}"),
      content = contentSlot,
    )
  } else {
    Surface(
      shape = themedCorners(XopcDesignTokens.RadiusLg),
      color = scheme.surface,
      modifier = Modifier.fillMaxWidth().testTag("voice-artifact-card-${artifact.artifactId}"),
      content = contentSlot,
    )
  }
}

