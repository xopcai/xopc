package ai.xopc.mobile.ui.main

import org.json.JSONObject

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.themedGroupItemCorners
import ai.xopc.mobile.theme.CHAT_MESSAGE_WIDTH
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretSubmission

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.ProgressTaskEdit

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.Settings
import android.text.format.DateFormat
import android.widget.Toast
import java.net.URI
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationTaskChild
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.GeneratedMediaItem
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.GeneratedMediaScope
import ai.xopc.mobile.playback.MusicPhase
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.PairingProtocol
import ai.xopc.mobile.gateway.PairingQrScanner
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.time.YearMonth
import java.util.Locale
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive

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
  val skeletonAlpha = rememberSkeletonAlpha()
  Column(modifier = Modifier.fillMaxWidth().padding(16.dp).alpha(skeletonAlpha).testTag("assistant-history-skeleton"),
    verticalArrangement = Arrangement.spacedBy(16.dp)) {
    repeat(4) { index ->
      Box(modifier = Modifier.fillMaxWidth(if (index % 2 == 0) 0.9f else 0.7f)
        .height(64.dp).background(MaterialTheme.colorScheme.surface, themedCorners(12)))
    }
  }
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
internal fun VoiceCallOverlay(
  voiceCall: RealtimeVoiceController,
  voiceScope: kotlinx.coroutines.CoroutineScope,
  voiceExpanded: Boolean,
  onExpandedChange: (Boolean) -> Unit,
  activeVoiceConversationId: String?,
  voicePermissionDenied: Boolean,
) {
  var voiceMiniX by remember(voiceCall) { mutableStateOf(0f) }
  var voiceMiniY by remember(voiceCall) { mutableStateOf(0f) }
  val miniDensity = LocalDensity.current
  val miniConfiguration = LocalConfiguration.current
  val voiceMiniMaxX = with(miniDensity) { miniConfiguration.screenWidthDp.dp.toPx() * 0.05f }
  val voiceMiniMaxY = with(miniDensity) { miniConfiguration.screenHeightDp.dp.toPx() * 0.75f }
  LaunchedEffect(voiceCall.phase) { if (voiceCall.phase == "idle") onExpandedChange(true) }
  if (voiceCall.phase != "idle" && voiceExpanded) AlertDialog(
    onDismissRequest = { onExpandedChange(false) },
    modifier = Modifier.testTag("voice-call-dialog"),
    title = { Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(if (voiceCall.mode == "natural")
        R.string.assistant_action_voice_natural else R.string.assistant_action_voice_assistant))
      TextButton(onClick = { onExpandedChange(false) }, modifier = Modifier.testTag("voice-minimize")) {
        Text(stringResource(R.string.voice_minimize))
      }
    } },
    text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Text(when (voiceCall.phase) {
        "connecting" -> stringResource(R.string.voice_connecting)
        "recovering" -> stringResource(R.string.voice_reconnecting)
        "connected" -> stringResource(if (voiceCall.requestedMute) R.string.voice_muted_status
          else if (voiceCall.speaking) R.string.voice_speaking
          else if (voiceCall.activity.isNotBlank() || voiceCall.taskId.isNotBlank()) R.string.voice_working
          else R.string.voice_listening)
        else -> stringResource(R.string.voice_paused)
      }, style = MaterialTheme.typography.titleMedium)
      if (voiceCall.phase == "paused") {
        Text(
          stringResource(R.string.voice_paused_hint),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      if (voiceCall.userText.isNotBlank()) Text(voiceCall.userText,
        modifier = Modifier.testTag("voice-user-transcript"))
      if (voiceCall.assistantText.isNotBlank()) MarkdownContent(voiceCall.assistantText,
        modifier = Modifier.testTag("voice-assistant-transcript"))
      voiceCall.clarification?.let { pending ->
        ClarificationCard(pending, voiceCall.clarificationBusy, voiceCall.error.ifBlank { null },
          onCommand = { command -> voiceScope.launch { voiceCall.answerClarification(command) } }, modifier = Modifier.fillMaxWidth())
      }
      voiceCall.approval?.let { approval ->
        Text(stringResource(R.string.voice_approval_needed),
          style = MaterialTheme.typography.titleSmall)
        Text(approval.actionId)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(onClick = { voiceScope.launch { voiceCall.answerApproval(true) } },
            enabled = !voiceCall.approvalBusy,
            modifier = Modifier.testTag("voice-approval-allow")) {
            Text(stringResource(R.string.voice_approval_allow))
          }
          OutlinedButton(onClick = { voiceScope.launch { voiceCall.answerApproval(false) } },
            enabled = !voiceCall.approvalBusy,
            modifier = Modifier.testTag("voice-approval-deny")) {
            Text(stringResource(R.string.voice_approval_deny))
          }
        }
      }
      if (voiceCall.error.isNotBlank()) Text(stringResource(when (voiceCall.error) {
        "NETWORK", "route_lost", "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED" ->
          R.string.voice_error_network
        "CAPTURE_FAILED", "CAPTURE_INTERRUPTED" -> R.string.voice_error_microphone
        "PLAYBACK_FAILED", "PLAYBACK_STALLED", "AUDIO_QUEUE_FULL" -> R.string.voice_error_playback
        "NO_RESPONSE_AUDIO" -> R.string.voice_reply_text_only
        "RESPONSE_FAILED" -> R.string.voice_reply_interrupted
        "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE" -> R.string.voice_repeat_input
        "INPUT_DROPPED" -> if (voiceCall.phase == "connected") R.string.voice_repeat_input else R.string.voice_error_input_dropped
        "ROUTE_CHANGE_FAILED" -> R.string.voice_error_route
        "TIME_LIMIT" -> R.string.voice_error_time_limit
        "background" -> R.string.voice_error_background
        else -> R.string.voice_error_generic
      }),
        color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("voice-call-error"))
      if (voiceCall.phase == "paused" && activeVoiceConversationId != null)
        Button(onClick = { voiceScope.launch {
          voiceCall.start(requireNotNull(activeVoiceConversationId), voiceCall.mode)
        } }, modifier = Modifier.testTag("voice-retry")) {
          Text(stringResource(R.string.voice_retry))
        }
      if (voicePermissionDenied) Text(stringResource(R.string.voice_permission_denied),
        color = MaterialTheme.colorScheme.error)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        VoiceCallToggle(R.string.voice_mute, R.drawable.action_microphone, voiceCall.requestedMute, voiceCall.phase == "connected", "voice-mute") {
          voiceCall.changeMuted(!voiceCall.requestedMute)
        }
        VoiceCallToggle(R.string.voice_speaker, R.drawable.action_speaker, voiceCall.speaker, voiceCall.phase == "connected", "voice-speaker") {
          voiceCall.changeSpeaker(!voiceCall.speaker)
        }
        TextButton(onClick = voiceCall::stopReply,
          enabled = voiceCall.phase == "connected" &&
            (if (voiceCall.taskId.isNotBlank()) !voiceCall.taskCancelling else voiceCall.hasReply),
          modifier = Modifier.testTag("voice-stop-reply")) {
          Text(stringResource(if (voiceCall.taskId.isNotBlank()) R.string.voice_cancel_task
            else R.string.voice_stop_reply))
        }
      }
    } },
    confirmButton = { TextButton(onClick = { voiceScope.launch { voiceCall.stop() } },
      modifier = Modifier.testTag("voice-end")) { Text(stringResource(R.string.voice_end)) } })
  if (voiceCall.phase != "idle" && !voiceExpanded) Popup(
    alignment = Alignment.BottomCenter,
    offset = IntOffset(voiceMiniX.roundToInt(), voiceMiniY.roundToInt() - 110),
    properties = PopupProperties(focusable = false)) {
    Card(onClick = { onExpandedChange(true) },
      modifier = Modifier.fillMaxWidth(0.9f).navigationBarsPadding()
        .pointerInput(voiceCall) { detectDragGestures { change, drag ->
          change.consume()
          voiceMiniX = (voiceMiniX + drag.x).coerceIn(-voiceMiniMaxX, voiceMiniMaxX)
          voiceMiniY = (voiceMiniY + drag.y).coerceIn(-voiceMiniMaxY, 0f)
        } }.testTag("voice-call-mini")) {
      Row(modifier = Modifier.fillMaxWidth().padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text("◉", color = MaterialTheme.colorScheme.primary)
        Column(modifier = Modifier.weight(1f)) {
          Text(stringResource(if (voiceCall.mode == "natural")
            R.string.assistant_action_voice_natural else R.string.assistant_action_voice_assistant),
            maxLines = 1)
          Text(stringResource(when (voiceCall.phase) {
            "connecting" -> R.string.voice_connecting
            "recovering" -> R.string.voice_reconnecting
            "paused" -> R.string.voice_paused
            else -> if (voiceCall.requestedMute) R.string.voice_muted_status
              else if (voiceCall.speaking) R.string.voice_speaking else R.string.voice_listening
          }), style = MaterialTheme.typography.bodySmall)
        }
        TextButton(onClick = { voiceScope.launch { voiceCall.stop() } },
          modifier = Modifier.testTag("voice-mini-end")) { Text(stringResource(R.string.voice_end)) }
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
    if (click == null || connection.gatewayProfiles.none { it.gatewayId == click.gatewayId } &&
      click.gatewayId != gatewayId) {
      inbox.forget(context, route)
      return@LaunchedEffect
    }
    if (click.gatewayId != gatewayId) {
      onActivateGateway(click.gatewayId)
      return@LaunchedEffect
    }
    while (true) {
      try {
        val target = mobilePush.acknowledge(click)
        onCloseSidebar()
        when (target?.optString("kind")) {
          "task" -> {
            val tid = target.getString("taskId")
            navState.openPushTarget(PushNavTarget.TaskDetail(tid))
            onOpenProgressTask(tid)
          }
          "task_chat" -> {
            val tid = target.getString("taskId")
            navState.openPushTarget(PushNavTarget.TaskChat(tid))
          }
          "chat", "browser_takeover" -> {
            val cid = target.getString("conversationId")
            if (target.isBrowserTakeoverTarget()) refreshBrowserPreview(cid)
            if (cid == assistantConversationId) {
              navState.openPushTarget(PushNavTarget.AdaHome)
              onOpenAssistant()
            } else {
              navState.openPushTarget(PushNavTarget.OrdinaryChat(cid))
              onSelectConversation(cid)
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
      delay(5_000)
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

